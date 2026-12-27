import { CARD_KIND_LABELS } from './EGDeskDockLayout.sys.mjs';

// EG-Desk Canvas layout math (UX-02, UX-05, UX-06, CNV-01, CNV-02, CNV-03).
// Pure functions: no DOM, no Services, no storage, no logging. The screen file
// (eg-desk-surface.uc.js) measures rects, calls these, and applies the result.
//
// World rects are { x, y, width, height } in Canvas px (the same shape
// persistentEntityGeometry returns). Client boxes are { left, top, right,
// bottom } in window px (the same shape safeViewportRect returns). A client
// point is world * zoom + pan.
//
// Portions are adapted from MIT-licensed projects:
//   opencove  - Copyright (c) 2026 DeadWaveWave
//               https://github.com/DeadWaveWave/opencove (e10604b9)
//               workspaceSnap.ts:26-308 (snap candidates, axis pick),
//               workspaceArrange.flowPacking.ts:14-101 (flow packing),
//               canvasCollapseArrange.snapshot.ts:121-172 (undo only when the
//               current geometry still equals the recorded one),
//               spaceContainment.ts:32-86 (clamp, innermost region),
//               useSpaceOwnership.drop.helpers.ts:60-101 (one owner per view),
//               useSpaceDrag.ts:93-140 (snap the frame, move members by delta),
//               canvasCollapse.ts:37-90 (collapsed id list, display size).
//   excalidraw - Copyright (c) 2020 Excalidraw
//               https://github.com/excalidraw/excalidraw
//               snapping.ts:41-49 (8px snap distance divided by zoom),
//               SearchMenu.tsx:194-255, :792-887 (frames first, sorted by y,
//               first visible match focused, scale-down fit).
//   xyflow    - Copyright (c) 2019-2025 webkid GmbH
//               https://github.com/xyflow/xyflow
//               MiniMap.tsx:78-90, :155-185 (viewBox and mask path).
//
//   Permission is hereby granted, free of charge, to any person obtaining a
//   copy of this software and associated documentation files (the
//   "Software"), to deal in the Software without restriction, including
//   without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to permit
//   persons to whom the Software is furnished to do so, subject to the
//   following conditions: The above copyright notice and this permission
//   notice shall be included in all copies or substantial portions of the
//   Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
//   EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
//   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
//   NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
//   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
//   USE OR OTHER DEALINGS IN THE SOFTWARE.
//
// Patterns only, no code copied (license does not allow it):
//   tldraw (tldraw license) SnapManager.ts:60-100 (only on-screen siblings),
//     HistoryManager.ts:260-312 (one gesture = one undo step),
//     DragAndDropManager.ts:14-15, :86-125 (re-check ownership on an interval);
//   driftwm (GPL-3.0) snap.rs:127-183 (dock with a gap, no alignment to an
//     overlapping neighbour), auto_placement.rs:79-200 (place beside the
//     focused window, aligned first, then sliding along the edge);
//   collab-public (FSL-1.1) edge-indicators.js:8-60 (off-screen dot on the
//     viewport edge along the ray from the centre).

import { fitSurfaceCamera, nearestFreeCanvasSpot } from './EGDeskSurfaceState.sys.mjs';

export const CANVAS_GRID_PX = 24;
export const CANVAS_GAP_PX = 24;
// Screen px; the world threshold is this divided by the camera zoom.
export const CANVAS_SNAP_SCREEN_PX = 8;
export const CANVAS_SNAP_MAX_CANDIDATES = 96;
const SNAP_SEARCH_PADDING_PX = 288;
// A collapsed View keeps its top-left (where its header is) and shows as a
// title tile of this size; the stored geometry keeps the full size.
export const COLLAPSED_VIEW_SIZE = Object.freeze({ width: 240, height: 48 });
// Board ownership under a dragged View is re-checked on an interval, slower
// when many Views move together.
export const REGION_RECHECK_MS = 60;
export const REGION_RECHECK_SLOW_MS = 320;
export const MINIMAP_ROW_LIMIT = 200;
export const MINIMAP_QUERY_MAX = 100;
export const LAYOUT_HISTORY_LIMIT = 50;

export const VIEW_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/;
const LABEL_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

const finite = (...values) => values.every(Number.isFinite);
const MAX_WORLD_COORD = 1e7;
const MAX_WORLD_EXTENT = 2e7;
const MAX_PLACEMENT_GAP_PX = 2400;
const MAX_PLACEMENT_SIZE_PX = 100000;
const viewId = value => typeof value === 'string' && VIEW_ID_PATTERN.test(value) ? value : null;

function isSafeWorldRect(rect) {
  if (!rect || !finite(rect.x, rect.y, rect.width, rect.height)) return false;
  if (rect.width < 0 || rect.height < 0) return false;
  if (Math.abs(rect.x) > MAX_WORLD_COORD || Math.abs(rect.y) > MAX_WORLD_COORD) return false;
  if (rect.width > MAX_WORLD_EXTENT || rect.height > MAX_WORLD_EXTENT) return false;
  const r = rect.x + rect.width;
  const b = rect.y + rect.height;
  return Number.isFinite(r) && Number.isFinite(b)
    && Math.abs(r) <= MAX_WORLD_EXTENT && Math.abs(b) <= MAX_WORLD_EXTENT;
}

// Accepts { x, y, width, height }, { left, top, width, height } or
// { left, top, right, bottom }; null when it is not a usable rect.
export function toWorldRect(value) {
  if (!value || typeof value !== 'object') return null;
  let rect = null;
  if (finite(value.x, value.y, value.width, value.height)) {
    rect = { x: value.x, y: value.y, width: value.width, height: value.height };
  } else if (finite(value.left, value.top, value.width, value.height)) {
    rect = { x: value.left, y: value.top, width: value.width, height: value.height };
  } else if (finite(value.left, value.top, value.right, value.bottom)) {
    rect = { x: value.left, y: value.top, width: value.right - value.left, height: value.bottom - value.top };
  }
  return isSafeWorldRect(rect) ? rect : null;
}

const toBox = value => {
  const rect = toWorldRect(value);
  return rect && rect.width > 0 && rect.height > 0
    ? { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height } : null;
};
const right = rect => rect.x + rect.width;
const bottom = rect => rect.y + rect.height;
const sameRect = (a, b, tolerance = 0.5) => !!a && !!b
  && Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance
  && Math.abs(a.width - b.width) <= tolerance && Math.abs(a.height - b.height) <= tolerance;
const intersectsBox = (rect, box) => rect.x < box.right && right(rect) > box.left
  && rect.y < box.bottom && bottom(rect) > box.top;
const plainRect = rect => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });

export function unionRect(rects) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, count = 0;
  for (const raw of Array.isArray(rects) ? rects : []) {
    const rect = toWorldRect(raw);
    if (!rect) continue;
    const r = right(rect), b = bottom(rect);
    if (!Number.isFinite(r) || !Number.isFinite(b)) return null;
    if (rect.x < minX) minX = rect.x;
    if (rect.y < minY) minY = rect.y;
    if (r > maxX) maxX = r;
    if (b > maxY) maxY = b;
    count += 1;
  }
  if (!count) return null;
  const width = maxX - minX, height = maxY - minY;
  return Number.isFinite(width) && Number.isFinite(height) ? { x: minX, y: minY, width, height } : null;
}

// ---------------------------------------------------------------------------
// UX-05 snapping: 24px grid, other Views' edges and centres, and docking a
// gap away from a side-by-side neighbour. Option/Alt (`free`) turns it off.

const AXES = Object.freeze({
  x: Object.freeze({ lo: rect => rect.x, size: rect => rect.width, plo: rect => rect.y, psize: rect => rect.height }),
  y: Object.freeze({ lo: rect => rect.y, size: rect => rect.height, plo: rect => rect.x, psize: rect => rect.width }),
});

function axisDistance(moving, other, axis) {
  const A = AXES[axis];
  const a = [A.lo(moving), A.lo(moving) + A.size(moving) / 2, A.lo(moving) + A.size(moving)];
  const b = [A.lo(other), A.lo(other) + A.size(other) / 2, A.lo(other) + A.size(other)];
  let best = Infinity;
  for (const left of a) for (const value of b) best = Math.min(best, Math.abs(left - value));
  return best;
}

function snapCandidates(rect, candidates, { viewport, excludeIds, threshold }) {
  const box = viewport ? toBox(viewport) : null;
  const isSetLike = Boolean(excludeIds && typeof excludeIds[Symbol.iterator] === 'function' && Object.prototype.toString.call(excludeIds) === '[object Set]');
  const excluded = new Set(Array.isArray(excludeIds) || isSetLike ? excludeIds : []);
  const list = (Array.isArray(candidates) ? candidates : []).filter(item => !(item?.id != null && excluded.has(item.id)))
    .map(toWorldRect).filter(other => other && other.width > 0 && other.height > 0 && (!box || intersectsBox(other, box)));
  if (list.length <= CANVAS_SNAP_MAX_CANDIDATES) return list;
  const reach = threshold + SNAP_SEARCH_PADDING_PX;
  const grown = { left: rect.x - SNAP_SEARCH_PADDING_PX, top: rect.y - SNAP_SEARCH_PADDING_PX,
    right: right(rect) + SNAP_SEARCH_PADDING_PX, bottom: bottom(rect) + SNAP_SEARCH_PADDING_PX };
  return list.map(other => {
    const distance = Math.min(axisDistance(rect, other, 'x'), axisDistance(rect, other, 'y'));
    return { other, distance, area: other.width * other.height, near: distance <= reach || intersectsBox(other, grown) };
  }).filter(item => item.near)
    .sort((a, b) => a.distance - b.distance || a.area - b.area)
    .slice(0, CANVAS_SNAP_MAX_CANDIDATES).map(item => item.other);
}

function axisSnap(rect, others, axis, sources, { threshold, grid, gap, enableGrid, enableObject }) {
  const A = AXES[axis];
  const lo = A.lo(rect);
  const line = { low: lo, center: lo + A.size(rect) / 2, high: lo + A.size(rect) };
  const plo = A.plo(rect);
  const phi = plo + A.psize(rect);
  const found = [];
  if (enableGrid && Number.isFinite(grid) && grid > 0) {
    // Moving snaps its leading edge to the grid; resizing snaps the dragged edge.
    const source = sources.includes('low') ? 'low' : sources.includes('high') ? 'high' : null;
    if (source) {
      const delta = Math.round(line[source] / grid) * grid - line[source];
      if (Math.abs(delta) <= threshold) found.push({ type: 'grid', delta, source });
    }
  }
  if (enableObject) {
    for (const other of others) {
      const olo = A.lo(other);
      const ohi = olo + A.size(other);
      const oplo = A.plo(other);
      const ophi = oplo + A.psize(other);
      const sideBySide = phi > oplo && ophi > plo;
      if (sideBySide) {
        // Lining up with a neighbour that shares the perpendicular span would
        // only stack the two; dock a gap away instead.
        if (sources.includes('high')) {
          const delta = olo - gap - line.high;
          if (Math.abs(delta) <= threshold) found.push({ type: 'dock', delta, source: 'high', contact: olo, other });
        }
        if (sources.includes('low')) {
          const delta = ohi + gap - line.low;
          if (Math.abs(delta) <= threshold) found.push({ type: 'dock', delta, source: 'low', contact: ohi, other });
        }
        continue;
      }
      for (const [source, target, reason] of [['low', olo, 'edge'], ['center', olo + A.size(other) / 2, 'center'], ['high', ohi, 'edge']]) {
        if (!sources.includes(source)) continue;
        const delta = target - line[source];
        if (Math.abs(delta) <= threshold) found.push({ type: 'align', delta, source, target, reason, other });
      }
    }
  }
  let best = null;
  for (const candidate of found) {
    const size = Math.abs(candidate.delta);
    const bestSize = best ? Math.abs(best.delta) : Infinity;
    if (size < bestSize || (size === bestSize && best?.type === 'grid' && candidate.type !== 'grid')) best = candidate;
  }
  return best;
}

function snapGuide(best, axis, rect) {
  if (!best || best.type === 'grid') return null;
  const other = best.other;
  if (best.type === 'align') {
    return axis === 'x'
      ? { kind: 'v', x: best.target, y1: Math.min(rect.y, other.y), y2: Math.max(bottom(rect), bottom(other)), reason: best.reason }
      : { kind: 'h', y: best.target, x1: Math.min(rect.x, other.x), x2: Math.max(right(rect), right(other)), reason: best.reason };
  }
  const edge = best.source === 'high' ? (axis === 'x' ? right(rect) : bottom(rect)) : (axis === 'x' ? rect.x : rect.y);
  const A = AXES[axis];
  const overlapLow = Math.max(A.plo(rect), A.plo(other));
  const overlapHigh = Math.min(A.plo(rect) + A.psize(rect), A.plo(other) + A.psize(other));
  return { kind: 'gap', axis, start: Math.min(edge, best.contact), end: Math.max(edge, best.contact), at: (overlapLow + overlapHigh) / 2 };
}

// `rect` is where the pointer would put the View (or Board region). With
// `edges` ({ left, right, top, bottom } booleans) only the dragged edges snap
// and the size changes instead, never below minWidth/minHeight.
export function snapCanvasRect({
  rect, candidates = [], excludeIds = [], zoom = 1, grid = CANVAS_GRID_PX, gap = CANVAS_GAP_PX,
  threshold = null, free = false, viewport = null, edges = null, minWidth = 0, minHeight = 0,
  enableGrid = true, enableObject = true,
} = {}) {
  const base = toWorldRect(rect);
  if (!base) return null;
  const unchanged = { ...base, dx: 0, dy: 0, guides: [], snappedX: null, snappedY: null };
  const limit = Number.isFinite(threshold) ? threshold : CANVAS_SNAP_SCREEN_PX / (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
  if (free || !Number.isFinite(limit) || !(limit > 0) || (!enableGrid && !enableObject)) return unchanged;
  const others = enableObject ? snapCandidates(base, candidates, { viewport, excludeIds, threshold: limit }) : [];
  const resize = !!edges && typeof edges === 'object';
  const sourcesX = resize ? (edges.right ? ['high'] : edges.left ? ['low'] : []) : ['low', 'center', 'high'];
  const sourcesY = resize ? (edges.bottom ? ['high'] : edges.top ? ['low'] : []) : ['low', 'center', 'high'];
  const options = { threshold: limit, grid, gap, enableGrid, enableObject };
  let bestX = sourcesX.length ? axisSnap(base, others, 'x', sourcesX, options) : null;
  let bestY = sourcesY.length ? axisSnap(base, others, 'y', sourcesY, options) : null;
  const next = { ...base };
  if (!resize) {
    next.x += bestX?.delta || 0;
    next.y += bestY?.delta || 0;
  } else {
    if (bestX) {
      const width = bestX.source === 'high' ? base.width + bestX.delta : base.width - bestX.delta;
      if (width < minWidth || width <= 0) bestX = null;
      else { next.width = width; if (bestX.source === 'low') next.x = base.x + bestX.delta; }
    }
    if (bestY) {
      const height = bestY.source === 'high' ? base.height + bestY.delta : base.height - bestY.delta;
      if (height < minHeight || height <= 0) bestY = null;
      else { next.height = height; if (bestY.source === 'low') next.y = base.y + bestY.delta; }
    }
  }
  const guides = [snapGuide(bestX, 'x', next), snapGuide(bestY, 'y', next)].filter(Boolean);
  return {
    ...next, dx: next.x - base.x, dy: next.y - base.y, guides,
    snappedX: bestX?.type || null, snappedY: bestY?.type || null,
  };
}

// The guide lines a snap returned, as screen boxes: a thin line for 'v'/'h'
// alignment and a bar across the 24px gap for 'gap'. The screen file draws
// them as fixed elements, so they never scale with the camera.
export function snapGuideScreenBoxes(guides = [], { pan, zoom, thickness = 1 } = {}) {
  if (!finite(pan?.x, pan?.y, zoom) || !(zoom > 0)) return [];
  const sx = x => x * zoom + pan.x;
  const sy = y => y * zoom + pan.y;
  const size = Number.isFinite(thickness) && thickness > 0 ? thickness : 1;
  const half = size / 2;
  const out = [];
  const push = box => {
    if (finite(box.left, box.top, box.width, box.height)) out.push(box);
  };
  for (const guide of Array.isArray(guides) ? guides : []) {
    if (!guide || typeof guide !== 'object') continue;
    if (guide.kind === 'v' && finite(guide.x, guide.y1, guide.y2)) {
      push({ kind: 'v', reason: guide.reason || null, left: sx(guide.x) - half,
        top: sy(Math.min(guide.y1, guide.y2)), width: size, height: Math.abs(guide.y2 - guide.y1) * zoom });
    } else if (guide.kind === 'h' && finite(guide.y, guide.x1, guide.x2)) {
      push({ kind: 'h', reason: guide.reason || null, left: sx(Math.min(guide.x1, guide.x2)),
        top: sy(guide.y) - half, width: Math.abs(guide.x2 - guide.x1) * zoom, height: size });
    } else if (guide.kind === 'gap' && finite(guide.start, guide.end, guide.at)) {
      const length = Math.abs(guide.end - guide.start) * zoom;
      if (guide.axis === 'x') push({ kind: 'gap', axis: 'x', left: sx(Math.min(guide.start, guide.end)), top: sy(guide.at) - half, width: length, height: size });
      else push({ kind: 'gap', axis: 'y', left: sx(guide.at) - half, top: sy(Math.min(guide.start, guide.end)), width: size, height: length });
    }
  }
  return out;
}

// CNV-01: dragging a Board's title row moves the region; its member Views
// follow by the same (snapped) delta.
export function moveRegionWithMembers({ region, members = [], dx = 0, dy = 0, snap = null } = {}) {
  const frame = toWorldRect(region);
  if (!frame || !finite(dx, dy)) return null;
  const desired = { ...frame, x: frame.x + dx, y: frame.y + dy };
  if (!isSafeWorldRect(desired)) return null;
  const memberIds = (Array.isArray(members) ? members : []).map(member => member?.id).filter(id => id != null);
  const snapped = snap && typeof snap === 'object'
    ? snapCanvasRect({ ...snap, rect: desired, edges: null, excludeIds: [...(snap.excludeIds || []), ...memberIds] })
    : { ...desired, guides: [] };
  if (!snapped) return null;
  const moveX = snapped.x - frame.x;
  const moveY = snapped.y - frame.y;
  const movedMembers = [];
  for (const member of Array.isArray(members) ? members : []) {
    const rect = toWorldRect(member?.rect);
    if (member?.id == null || !rect) continue;
    const next = { id: member.id, ...rect, x: rect.x + moveX, y: rect.y + moveY };
    if (!isSafeWorldRect(next)) return null;
    movedMembers.push(next);
  }
  return {
    region: { ...frame, x: snapped.x, y: snapped.y },
    members: movedMembers,
    dx: moveX, dy: moveY, guides: snapped.guides,
  };
}

// ---------------------------------------------------------------------------
// UX-05 layout undo. One gesture (a drag, a resize, an arrange) is one step.
// A step is undone only while every View still has the rect the step left it
// with; a View moved, resized or closed since makes the step stale and it is
// dropped instead of overwriting the newer geometry. A step may also carry
// the group list before and after ([그룹으로 묶기]/[그룹 해제]); undo and redo
// hand back the list to restore.

const historyItems = (items, field) => (Array.isArray(items) ? items : []).map(item => {
  const id = viewId(item?.id);
  const rect = toWorldRect(item?.[field] ?? item?.rect);
  return id && rect ? { id, rect: plainRect(rect) } : null;
}).filter(Boolean);

export function createLayoutHistory({ limit = LAYOUT_HISTORY_LIMIT, tolerance = 0.5 } = {}) {
  const max = Number.isInteger(limit) && limit > 0 ? limit : LAYOUT_HISTORY_LIMIT;
  const tol = Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : 0.5;
  let undos = [];
  let redos = [];

  // `extra` ({before, after}, plain JSON owned by the host: e.g. stacking and camera of an arrangement), `token` (host identity of
  // the step) and `guard(expect)` (host check that the extra is still as the step left it) let one history carry a step whose
  // effect is more than rects. The history never interprets them.
  function record({ label = 'move', items = [], groups = null, extra = null, token = null, guard = null, replaceToken = null, batch = null } = {}) {
    const byId = new Map();
    for (const item of Array.isArray(items) ? items : []) {
      const id = viewId(item?.id);
      const before = toWorldRect(item?.before);
      const after = toWorldRect(item?.after);
      if (!id || !before || !after) continue;
      const known = byId.get(id);
      const tie = item.tie ? { tie: JSON.parse(JSON.stringify(item.tie)) } : known?.tie ? { tie: known.tie } : {};
      byId.set(id, { id, before: known ? known.before : plainRect(before), after: plainRect(after), ...tie });
    }
    const changed = [...byId.values()].filter(item => !sameRect(item.before, item.after, 0));
    const groupStep = groups && typeof groups === 'object'
      ? { before: normalizeCanvasGroups(groups.before), after: normalizeCanvasGroups(groups.after) } : null;
    const groupsChanged = !!groupStep && JSON.stringify(groupStep.before) !== JSON.stringify(groupStep.after);
    const hostExtra = extra && typeof extra === 'object' && extra.before && extra.after ? JSON.parse(JSON.stringify({ before: extra.before, after: extra.after })) : null;
    if (!changed.length && !groupsChanged && !hostExtra) return false;
    if (replaceToken != null) undos = undos.filter(entry => entry.token !== replaceToken);
    undos.push({ label: typeof label === 'string' && LABEL_PATTERN.test(label) ? label : 'move', items: changed, groups: groupsChanged ? groupStep : null,
      extra: hostExtra, token: token ?? null, guard: typeof guard === 'function' ? guard : null, batch });
    // What one press did together counts as one step, and leaves as one.
    const press = entry => entry.batch ?? entry;
    while (undos.length > max && new Set(undos.map(press)).size > max) { const oldest = press(undos[0]); undos = undos.filter(entry => press(entry) !== oldest); }
    redos = [];
    return true;
  }

  function step(from, to, expect, apply, readRect, done) {
    const entry = from.pop();
    if (!entry) return { status: 'empty', label: null, rects: [], staleIds: [], groups: null };
    const read = typeof readRect === 'function' ? readRect : () => null;
    const staleIds = entry.items.filter(item => !sameRect(toWorldRect(read(item.id, entry.extra?.[expect], { ...item[expect] })), item[expect], tol)).map(item => item.id);
    if (staleIds.length) return { status: 'stale', label: entry.label, rects: [], staleIds, groups: null };
    let guarded = true;
    try { guarded = !entry.guard || entry.guard(expect) === true; } catch { guarded = false; }
    if (!guarded) return { status: 'stale', label: entry.label, rects: [], staleIds: [], groups: null };
    to.push(entry);
    const tied = entry.items.filter(item => item.tie);
    return {
      ...(tied.length ? { ties: JSON.parse(JSON.stringify(Object.fromEntries(tied.map(item => [item.id, item.tie[apply]])))) } : {}),
      status: done, label: entry.label, rects: entry.items.map(item => ({ id: item.id, ...item[apply] })), staleIds: [],
      extra: entry.extra ? JSON.parse(JSON.stringify(entry.extra[apply])) : null, token: entry.token,
      groups: entry.groups ? entry.groups[apply].map(group => ({ id: group.id, viewIds: [...group.viewIds], ...(group.groupIds ? { groupIds: [...group.groupIds] } : {}) })) : null,
    };
  }

  return {
    record,
    // Capture rects at pointer-down, commit at pointer-up. A gesture that
    // ends where it started records nothing.
    startGesture(label, items = []) {
      const before = historyItems(items, 'rect');
      let open = true;
      return {
        commit(afterItems = []) {
          if (!open) return false;
          open = false;
          const after = new Map(historyItems(afterItems, 'rect').map(item => [item.id, item.rect]));
          return record({ label, items: before.filter(item => after.has(item.id))
            .map(item => ({ id: item.id, before: item.rect, after: after.get(item.id) })) });
        },
        cancel() { open = false; },
      };
    },
    undo(readRect) { return step(undos, redos, 'after', 'before', readRect, 'undone'); },
    redo(readRect) { return step(redos, undos, 'before', 'after', readRect, 'redone'); },
    // Identity of the newest undoable step, so a host can tell whether its own step is the latest one.
    top(redo = false) {
      const entry = (redo ? redos : undos).at(-1);
      return entry ? { label: entry.label, token: entry.token } : null;
    },
    // The newest step was part of what `batch` (any host identity) did together.
    batchTop(batch) { const entry = undos.at(-1); if (entry) entry.batch = batch; },
    // What a drop changed besides rects belongs to the move it ended, so one undo takes both back.
    extendTop(label, extra) {
      const entry = undos.at(-1);
      if (!entry || entry.label !== label || entry.extra || !extra?.before || !extra?.after) return false;
      entry.extra = JSON.parse(JSON.stringify({ before: extra.before, after: extra.after }));
      return true;
    },
    // What the host tied a View of this step to, before and after. With `at`, only for a View a move left right there; its first `before` stays.
    tieTop(id, tie, at = null) {
      const entry = undos.at(-1);
      const item = entry && (!at || entry.label === 'move') ? entry.items.find(row => row.id === id) : null;
      if (!item || !tie?.before || !tie?.after) return false;
      if (at && !(Math.abs(item.after.x - at.x) <= tol && Math.abs(item.after.y - at.y) <= tol)) return false;
      item.tie = JSON.parse(JSON.stringify({ before: (at && item.tie?.before) || tie.before, after: tie.after }));
      return true;
    },
    // The host took this step back by itself, wherever it stands: redo does it again, and undo goes on with the others in their order.
    undone(token) {
      const at = token == null ? -1 : undos.findLastIndex(entry => entry.token === token);
      if (at < 0) return false;
      redos.push(...undos.splice(at, 1));
      return true;
    },
    drop(token) {
      if (token == null) return false;
      const n = undos.length + redos.length;
      undos = undos.filter(entry => entry.token !== token); redos = redos.filter(entry => entry.token !== token);
      return undos.length + redos.length !== n;
    },
    // A View that closed itself: the steps that held nothing else have nothing left to undo.
    dropView(id) {
      const holdsMore = entry => !!entry.groups || !!entry.extra || !entry.items.length || entry.items.some(item => item.id !== id);
      undos = undos.filter(holdsMore); redos = redos.filter(holdsMore);
    },
    inRedo: token => token != null && redos.some(entry => entry.token === token),
    canUndo: () => undos.length > 0,
    canRedo: () => redos.length > 0,
    size: () => ({ undo: undos.length, redo: redos.length }),
    clear() { undos = []; redos = []; },
  };
}

// ---------------------------------------------------------------------------
// UX-05 [겹침 없이 정리]: chosen Views keep their sizes and reading order
// (top to bottom, then left to right) and are packed in rows from the
// grid-aligned top-left of their current bounds. A block that would cover
// another View or Board region moves to the closest free spot as a whole.

const snapDown = (value, grid) => {
  const step = Number.isFinite(grid) && grid > 0 ? grid : 1;
  return Math.floor(value / step) * step;
};

export function arrangeWithoutOverlap({
  items = [], gap = CANVAS_GAP_PX, rowGap = null, grid = CANVAS_GRID_PX, wrapWidth = null, aspect = 16 / 9, obstacles = [], start = null, bounds: searchBounds = null,
} = {}) {
  const seen = new Set();
  const list = [];
  for (const item of Array.isArray(items) ? items : []) {
    const id = viewId(item?.id);
    const rect = toWorldRect(item?.rect ?? item);
    if (!id || !rect || !(rect.width > 0 && rect.height > 0) || seen.has(id)) continue;
    seen.add(id);
    list.push({ id, rect: plainRect(rect) });
  }
  if (!list.length) return { placements: [], bounds: null, changed: false };
  list.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const safeGap = Number.isFinite(gap) && gap >= 0 ? gap : CANVAS_GAP_PX;
  const safeRowGap = Number.isFinite(rowGap) && rowGap >= safeGap ? rowGap : safeGap;
  const bounds = unionRect(list.map(item => item.rect));
  const origin = finite(start?.x, start?.y) ? { x: start.x, y: start.y } : { x: snapDown(bounds.x, grid), y: snapDown(bounds.y, grid) };
  const widest = Math.max(...list.map(item => item.rect.width));
  const area = list.reduce((sum, item) => sum + (item.rect.width + safeGap) * (item.rect.height + safeRowGap), 0);
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const wrap = Math.max(widest, Number.isFinite(wrapWidth) && wrapWidth > 0 ? wrapWidth : snapDown(Math.sqrt(area * ratio), grid));
  const placed = [];
  let cursorX = origin.x;
  let cursorY = origin.y;
  let rowHeight = 0;
  for (const item of list) {
    if (cursorX !== origin.x && cursorX + item.rect.width > origin.x + wrap) {
      cursorX = origin.x;
      cursorY += rowHeight + safeRowGap;
      rowHeight = 0;
    }
    placed.push({ id: item.id, x: cursorX, y: cursorY, width: item.rect.width, height: item.rect.height });
    cursorX += item.rect.width + safeGap;
    rowHeight = Math.max(rowHeight, item.rect.height);
  }
  let block = unionRect(placed);
  if (!block) return { placements: [], bounds: null, unplaced: true, changed: false };
  const blockers = (Array.isArray(obstacles) ? obstacles : []).filter(item => !(item?.id != null && seen.has(item.id)))
    .map(toWorldRect).filter(rect => rect && rect.width > 0 && rect.height > 0);
  const extraY = safeRowGap - safeGap;
  const grownBlock = { left: block.x - safeGap, top: block.y - safeRowGap, right: right(block) + safeGap, bottom: bottom(block) + safeRowGap };
  let unplaced = false;
  if (blockers.some(rect => intersectsBox(rect, grownBlock))) {
    const paddedBlockers = extraY > 0
      ? blockers.map(rect => ({ x: rect.x, y: rect.y - extraY, width: rect.width, height: rect.height + extraY * 2 }))
      : blockers;
    // With `bounds` the search stays inside them; a null result then means no free spot there.
    const spot = nearestFreeCanvasSpot({ width: block.width, height: block.height, target: { x: block.x, y: block.y }, occupied: paddedBlockers, gap: safeGap,
      ...(searchBounds ? { bounds: searchBounds } : {}) });
    if (!spot) unplaced = true;
    if (spot) {
      const moveX = spot.x - block.x;
      const moveY = spot.y - block.y;
      for (const item of placed) { item.x += moveX; item.y += moveY; }
      block = unionRect(placed);
    }
  }
  const original = new Map(list.map(item => [item.id, item.rect]));
  return { placements: placed, bounds: block, unplaced, changed: placed.some(item => !sameRect(item, original.get(item.id), 0)) };
}

// One free spot per block inside the area: near its own place, else stacked from
// the corner, in reading order and then largest first. Failing that, a block
// whose own place is free stays there and the others may pass the right or
// bottom edge with their title row in view. Null when that fails too.
function spreadBlocks(blocks, obstacles, { box, minTop, pad, gap, rowGap }) {
  const rows = blocks.map((block, index) => ({ id: `b${index}`, rect: plainRect(block.rect) }));
  const reading = [...rows].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const largest = [...reading].sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);
  const bounds = { left: box.left + pad, top: minTop + pad, right: box.right - pad, bottom: box.bottom - pad };
  const extraY = rowGap - gap;
  const solid = obstacles.filter(rect => rect.width > 0 && rect.height > 0);
  const own = rect => ({ x: rect.x, y: rect.y });
  const corner = () => ({ x: bounds.left, y: bounds.top });
  const tries = [[reading, own], [largest, own], [reading, corner], [largest, corner]];
  for (const [order, target, stay] of [...tries, ...tries.slice(0, 2).map(entry => [...entry, true])]) {
    const taken = [...solid];
    const spots = new Map();
    for (const { id, rect } of order) {
      const occupied = extraY > 0 && !stay ? taken.map(other => ({ ...other, y: other.y - extraY, height: other.height + extraY * 2 })) : taken;
      const free = stay && intersectsBox(rect, box) && !taken.some(other => intersectsBox(rect, toBox(other)));
      const reach = stay ? { ...bounds, right: bounds.right + rect.width / 2, bottom: bounds.bottom + Math.max(0, rect.height - COLLAPSED_VIEW_SIZE.height) } : bounds;
      const spot = free ? rect : nearestFreeCanvasSpot({ width: rect.width, height: rect.height, target: target(rect), occupied, gap, bounds: reach, perfBoardScale: true }); // same answer, without trying every pair of edges
      if (!spot) break;
      spots.set(id, { x: spot.x, y: spot.y });
      taken.push({ ...rect, x: spot.x, y: spot.y });
    }
    if (spots.size === rows.length) return spots;
  }
  return null;
}

// [선택 N개 겹침 없이 정리] inside the visible area (world box of the safe
// area). The block starts at the grid-aligned top-left of the selection,
// pulled inside the visible area when it is outside, and wraps at the visible
// area's right edge. A group whose member is chosen moves as one block that
// keeps its inner layout; Views not chosen and Board regions are obstacles.
export function arrangeInVisibleArea({
  items = [], groups = [], visible = null, obstacles = [], gap = CANVAS_GAP_PX, rowGap = null, chromeTopInset = 0, zoom = null, grid = CANVAS_GRID_PX, margin = CANVAS_GAP_PX,
} = {}) {
  const empty = { placements: [], bounds: null, changed: false, start: null, wrapWidth: null };
  const views = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const id = viewId(item?.id);
    const rect = toWorldRect(item?.rect ?? item);
    if (!id || !rect || !(rect.width > 0 && rect.height > 0) || seen.has(id)) continue;
    seen.add(id);
    views.push({ id, rect: plainRect(rect) });
  }
  if (!views.length) return empty;
  // One block per group (its members' union) or per ungrouped View.
  const blocks = [];
  const blockOf = new Map();
  for (const view of views) {
    const group = canvasRootGroup(groups, canvasGroupOf(groups, view.id));
    const key = group ? `group:${group.id}` : view.id;
    let block = blockOf.get(key);
    if (!block) {
      block = { key, members: [] };
      blockOf.set(key, block);
      blocks.push(block);
    }
    block.members.push(view);
  }
  for (const block of blocks) block.rect = unionRect(block.members.map(member => member.rect));
  const bounds = unionRect(blocks.map(block => block.rect));
  const step = Number.isFinite(grid) && grid > 0 ? grid : 1;
  const pad = Number.isFinite(margin) && margin >= 0 ? margin : CANVAS_GAP_PX;
  const baseGap = Number.isFinite(gap) && gap >= 0 ? gap : CANVAS_GAP_PX;
  const rawTopInset = Number.isFinite(chromeTopInset) && chromeTopInset > 0
    ? chromeTopInset
    : (Number.isFinite(visible?.chromeTopInset) && visible.chromeTopInset > 0 ? visible.chromeTopInset : 0);
  const scaleZoom = Number.isFinite(zoom) && zoom > 0 && zoom < 1 ? Math.max(0.25, zoom) : 1;
  const topInset = rawTopInset > 0 && scaleZoom < 1 ? Math.ceil(rawTopInset / scaleZoom) : rawTopInset;
  const effectiveRowGap = Math.max(
    baseGap,
    Number.isFinite(rowGap) && rowGap >= 0 ? rowGap : 0,
    topInset > 0 ? baseGap + topInset : 0,
  );
  const box = visible ? toBox(visible) : null;
  const minTop = box ? box.top + topInset : null;
  let x = snapDown(bounds.x, step);
  let y = snapDown(bounds.y, step);
  let wrapWidth = null;
  if (box) {
    const left = Math.ceil((box.left + pad) / step) * step;
    const top = Math.ceil((minTop + pad) / step) * step;
    if (x < left || x >= box.right - pad) x = left;
    if (y < top || y >= box.bottom - pad) y = top;
    wrapWidth = Math.max(step, box.right - pad - x);
  }
  // Filter obstacles against real selected View ids and strip ids so no obstacle
  // named b0, b1, ... can collide with internal block ids inside arrangeWithoutOverlap.
  const cleanObstacles = (Array.isArray(obstacles) ? obstacles : [])
    .filter(item => !(item?.id != null && seen.has(item.id)))
    .map(toWorldRect)
    .filter(Boolean);
  const packed = arrangeWithoutOverlap({
    items: blocks.map((block, index) => ({ id: `b${index}`, rect: block.rect })),
    gap, ...(effectiveRowGap > baseGap ? { rowGap: effectiveRowGap } : {}), grid, obstacles: cleanObstacles, start: { x, y }, wrapWidth,
    bounds: box ? { left: box.left + pad, top: minTop + pad, right: box.right - pad, bottom: box.bottom - pad } : null,
  });
  // A chosen View never leaves the visible area: when no free spot inside it
  // exists for the whole set, the blocks are spread below. A single block
  // already fully inside stays where it is; the rest move together the least
  // that puts the whole set inside (a set larger than the area in one
  // direction keeps its start and its gaps there; it is never squeezed).
  const placedById = new Map(packed.placements.map(item => [item.id, { ...item }]));
  if (box) {
    const clampInto = item => {
      const maxX = Math.max(box.left, box.right - item.width);
      const maxY = Math.max(minTop, box.bottom - item.height);
      item.x = Math.min(maxX, Math.max(box.left, item.x));
      item.y = Math.min(maxY, Math.max(minTop, item.y));
    };
    const inside = rect => rect.x >= box.left && rect.y >= minTop && right(rect) <= box.right && bottom(rect) <= box.bottom;
    if (blocks.length === 1 && packed.unplaced && inside(blocks[0].rect)) {
      Object.assign(placedById.get('b0'), plainRect(blocks[0].rect));
    } else {
      const all = unionRect([...placedById.values()]);
      if (!inside(all)) {
        const shift = { x: all.x, y: all.y, width: all.width, height: all.height };
        clampInto(shift);
        // Whole px toward the inside keep the gaps between the blocks exact; the
        // exact amount is used only when whole px would pass the opposite edge.
        const whole = (delta, floor, ceil) => {
          const px = delta > 0 ? Math.ceil(delta) : Math.floor(delta);
          return px < 0 ? Math.max(px, floor) : Math.min(px, ceil);
        };
        const dx = all.width > box.right - box.left ? 0 : whole(shift.x - all.x, box.left - all.x, box.right - right(all) > 0 ? box.right - right(all) : Infinity);
        const dy = all.height > box.bottom - minTop ? 0 : whole(shift.y - all.y, minTop - all.y, box.bottom - bottom(all) > 0 ? box.bottom - bottom(all) : Infinity);
        for (const item of placedById.values()) { item.x += dx; item.y += dy; }
      }
    }
  }
  // The set did not fit as one block: rather than cover a View that was not
  // chosen, each block goes to the free spot nearest its own place, or stays.
  // A single View keeps the rule above.
  const covers = list => list.some(item => cleanObstacles.some(rect => rect.width > 0 && rect.height > 0 && intersectsBox(item, toBox(rect))));
  if (box && blocks.length > 1 && covers([...placedById.values()])) {
    const spread = spreadBlocks(blocks, cleanObstacles, { box, minTop, pad, gap: baseGap, rowGap: effectiveRowGap });
    if (spread) for (const [id, spot] of spread) Object.assign(placedById.get(id), spot);
  }
  const placements = [];
  packed.placements.forEach(source => {
    const placed = placedById.get(source.id);
    const block = blocks[Number(placed.id.slice(1))];
    if (!block) return;
    const dx = placed.x - block.rect.x;
    const dy = placed.y - block.rect.y;
    for (const member of block.members) placements.push({ id: member.id, ...member.rect, x: member.rect.x + dx, y: member.rect.y + dy });
  });
  const original = new Map(views.map(view => [view.id, view.rect]));
  return {
    placements, bounds: unionRect(placements), start: { x, y }, wrapWidth,
    changed: placements.some(item => !sameRect(item, original.get(item.id), 0)),
  };
}

// ---------------------------------------------------------------------------
// Group and View identities inhabit different namespaces. Legacy flat
// records remain valid; parent links are typed explicitly as groupIds.
export const CANVAS_GROUP_MAX_VIEWS = 200;
export const CANVAS_GROUP_MAX_DEPTH = 8;

export function normalizeCanvasGroups(value) {
  const initial = [];
  const seenIds = new Set();
  for (const item of Array.isArray(value) ? value : []) {
    const id = viewId(item?.id);
    if (!id || seenIds.has(id) || initial.length >= 1000) continue;
    seenIds.add(id);
    const viewIds = [...new Set((Array.isArray(item.viewIds) ? item.viewIds : []).map(viewId).filter(Boolean))].slice(0, CANVAS_GROUP_MAX_VIEWS);
    const groupIds = [...new Set((Array.isArray(item.groupIds) ? item.groupIds : []).map(viewId).filter(Boolean))].slice(0, CANVAS_GROUP_MAX_VIEWS);
    if (viewIds.length + groupIds.length >= 2) initial.push({ id, viewIds, groupIds });
  }
  const dead = new Set();
  for (let pass = 0; pass <= initial.length; pass += 1) {
    const byId = new Map(), ownedViews = new Set(), parent = new Map();
    for (const item of initial) {
      if (!dead.has(item.id)) byId.set(item.id, { id: item.id, viewIds: [...item.viewIds], groupIds: [...item.groupIds] });
    }
    for (const group of byId.values()) {
      if (group.viewIds.filter(id => !ownedViews.has(id)).length + group.groupIds.length < 2) {
        byId.delete(group.id); continue;
      }
      group.viewIds = group.viewIds.filter(id => !ownedViews.has(id));
      group.viewIds.forEach(id => ownedViews.add(id));
    }
    for (const group of byId.values()) {
      group.groupIds = group.groupIds.slice(0, CANVAS_GROUP_MAX_VIEWS - group.viewIds.length).filter(id => {
        if (!byId.has(id) || id === group.id || parent.has(id)) return false;
        let above = 1, cursor = group.id;
        while (parent.has(cursor)) { cursor = parent.get(cursor); above++; }
        if (cursor === id) return false;
        // Inspect only already accepted links, not raw (possibly cyclic) input.
        let below = 1;
        const pending = [[id, 1]];
        while (pending.length) {
          const [node, depth] = pending.pop(); below = Math.max(below, depth);
          for (const child of byId.get(node).groupIds) if (parent.get(child) === node) pending.push([child, depth + 1]);
        }
        if (above + below > CANVAS_GROUP_MAX_DEPTH) return false;
        parent.set(id, group.id); return true;
      });
    }
    // Collapse groups with fewer than two direct children. Their remaining
    // children become independent, never dragged or repositioned implicitly.
    let changed;
    let collapsedOwned = false;
    do {
      changed = false;
      for (const group of byId.values()) {
        group.groupIds = group.groupIds.filter(id => byId.has(id));
        if (group.viewIds.length + group.groupIds.length < 2) {
          if (group.viewIds.length > 0) collapsedOwned = true;
          dead.add(group.id);
          byId.delete(group.id);
          changed = true;
        }
      }
    } while (changed);
    if (!collapsedOwned) {
      return [...byId.values()].map(({ id, viewIds, groupIds }) => ({ id, viewIds, ...(groupIds.length ? { groupIds } : {}) }));
    }
  }
  return [];
}

export function canvasGroupOf(groups, id) {
  const key = viewId(id);
  if (!key) return null;
  return (Array.isArray(groups) ? groups : []).find(group => group.viewIds?.includes(key)) || null;
}

export function canvasRootGroup(groups, group) {
  if (!group || !Array.isArray(groups)) return null;
  const seen = new Set();
  while (!seen.has(group.id)) {
    seen.add(group.id);
    const parent = groups.find(item => item.groupIds?.includes(group.id));
    if (!parent) return group;
    group = parent;
  }
  return null;
}

export function canvasGroupLeaves(groups, groupId) {
  if (!Array.isArray(groups)) return [];
  const byId = new Map(groups.map(group => [group.id, group]));
  const seen = new Set(), leaves = new Set();
  const visit = (id, depth) => {
    if (seen.has(id) || depth > CANVAS_GROUP_MAX_DEPTH) return;
    const group = byId.get(id);
    if (!group) return;
    seen.add(id);
    for (const view of group.viewIds || []) leaves.add(view);
    for (const child of group.groupIds || []) visit(child, depth + 1);
  };
  visit(groupId, 1);
  return [...leaves];
}

export function expandCanvasGroupSelection(groups, ids) {
  const out = new Set(), roots = new Set();
  for (const raw of Array.isArray(ids) ? ids : []) {
    const key = viewId(raw);
    if (!key) continue;
    out.add(key);
    const group = canvasRootGroup(groups, canvasGroupOf(groups, key));
    if (group && !roots.has(group.id)) {
      roots.add(group.id);
      for (const member of canvasGroupLeaves(groups, group.id)) out.add(member);
    }
  }
  return [...out];
}

export function createCanvasGroup(groups, ids, { id = null, groupIds = [] } = {}) {
  const current = normalizeCanvasGroups(groups);
  const members = [...new Set((Array.isArray(ids) ? ids : []).map(viewId).filter(Boolean))].slice(0, CANVAS_GROUP_MAX_VIEWS);
  const taken = new Set(current.map(group => group.id));
  const reject = { groups: current, group: null, changed: false };
  if (groupIds != null && !Array.isArray(groupIds)) return reject;
  const childGroupIds = Array.isArray(groupIds) ? groupIds : [];
  if (new Set(childGroupIds).size !== childGroupIds.length || childGroupIds.some(key => !taken.has(key) || key === id
      || current.some(group => group.groupIds?.includes(key)))) return reject;
  if (members.length + childGroupIds.length < 2 || members.length + childGroupIds.length > CANVAS_GROUP_MAX_VIEWS) return reject;
  if (childGroupIds.length && members.some(key => canvasGroupOf(current, key))) return reject;
  let groupId = viewId(id) && !taken.has(id) ? id : null;
  for (let n = 1; !groupId; n += 1) {
    const candidate = `egd-group-${n}`;
    if (!taken.has(candidate)) groupId = candidate;
  }
  const memberSet = new Set(members);
  const kept = current.map(group => ({ ...group, viewIds: group.viewIds.filter(key => !memberSet.has(key)) }));
  const next = normalizeCanvasGroups([...kept, { id: groupId, viewIds: members, groupIds: childGroupIds }]);
  const group = next.find(item => item.id === groupId);
  if (!group || (group.groupIds?.length || 0) !== childGroupIds.length) return reject;
  return { groups: next, group, changed: true };
}

export function changeCanvasGroupParent(groups, childId, parentId, { remove = false } = {}) {
  const current = normalizeCanvasGroups(groups);
  const fail = { groups: current, changed: false };
  const parent = current.find(group => group.id === parentId);
  if (!parent || childId === parentId || !current.some(group => group.id === childId)) return fail;
  const owner = current.find(group => group.groupIds?.includes(childId));
  if (remove ? owner !== parent : !!owner) return fail;
  if (!remove && canvasGroupLeaves(current, childId).length === 0) return fail;
  const descendants = [childId];
  while (descendants.length) {
    const id = descendants.pop();
    if (!remove && id === parentId) return fail;
    descendants.push(...(current.find(group => group.id === id)?.groupIds || []));
  }
  const next = normalizeCanvasGroups(current.map(group => group === parent ? { ...group, groupIds: remove
    ? group.groupIds.filter(id => id !== childId) : [...(group.groupIds || []), childId] } : group));
  if (!remove && (!next.find(group => group.id === parentId)?.groupIds?.includes(childId)
      || current.some(group => group.groupIds?.some(id => !next.find(item => item.id === group.id)?.groupIds?.includes(id))))) return fail;
  return { groups: next, changed: true };
}

export function dissolveCanvasGroups(groups, ids, { groupIds = [] } = {}) {
  const current = normalizeCanvasGroups(groups);
  const keys = new Set((Array.isArray(ids) ? ids : []).map(viewId).filter(Boolean));
  const explicit = new Set(Array.isArray(groupIds) ? groupIds : []);
  const dissolved = current.filter(group => explicit.has(group.id) || group.viewIds.some(key => keys.has(key))).map(group => group.id);
  if (!dissolved.length) return { groups: current, dissolved: [], changed: false };
  return { groups: normalizeCanvasGroups(current.filter(group => !dissolved.includes(group.id))), dissolved, changed: true };
}

export function pruneCanvasGroups(groups, liveIds) {
  const live = new Set((Array.isArray(liveIds) ? liveIds : []).map(viewId).filter(Boolean));
  const current = normalizeCanvasGroups(groups);
  const next = normalizeCanvasGroups(current.map(group => ({ ...group, viewIds: group.viewIds.filter(key => live.has(key)) })));
  return { groups: next, changed: JSON.stringify(next) !== JSON.stringify(current) };
}

export function remapCanvasGroups(groups, idMap, mapGroupId = id => id) {
  const lookup = key => {
    try { return Map.prototype.get.call(idMap, key); }
    catch { return idMap && Object.hasOwn(idMap, key) ? idMap[key] : undefined; }
  };
  return normalizeCanvasGroups(normalizeCanvasGroups(groups).map(group => ({
    id: mapGroupId(group.id), viewIds: group.viewIds.map(key => lookup(key) ?? key),
    groupIds: (group.groupIds || []).map(mapGroupId),
  })));
}

export function canvasGroupFrames(groups, rectById, { padding = 8 } = {}) {
  let read = typeof rectById === 'function' ? rectById : id => rectById?.[id];
  try {
    Map.prototype.has.call(rectById, null);
    read = id => Map.prototype.get.call(rectById, id);
  } catch {}
  const pad = Number.isFinite(padding) && padding >= 0 ? padding : 8;
  const valid = normalizeCanvasGroups(groups);
  const out = [];
  for (const group of valid) {
    const rects = canvasGroupLeaves(valid, group.id).map(id => toWorldRect(read(id))).filter(Boolean);
    const union = unionRect(rects);
    if (!union || rects.length < 2) continue;
    // An outer frame has a larger margin than its child frames.
    const depth = (id) => 1 + Math.max(0, ...(valid.find(item => item.id === id)?.groupIds || []).map(depth));
    const margin = pad * depth(group.id);
    out.push({ id: group.id, count: rects.length, x: union.x - margin, y: union.y - margin, width: union.width + margin * 2, height: union.height + margin * 2 });
  }
  return out;
}

// [이동]/[크기] numeric input: integers in Canvas px, applied as typed (no
// snapping). Width and height never go below the View's minimum. A field
// left empty keeps its current value; a field that is not a number names
// itself in `field`.
export function parsePlacementInput(values = {}, { minWidth, minHeight, width, height, maxAbs = 1e6 } = {}) {
  const safeMaxAbs = Number.isFinite(maxAbs) && maxAbs > 0 ? maxAbs : 1e6;
  const number = raw => {
    if (typeof raw === 'number') return Number.isFinite(raw) && Math.abs(raw) <= safeMaxAbs ? raw : null;
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
    const value = Number(text);
    return Number.isFinite(value) && Math.abs(value) <= safeMaxAbs ? value : null;
  };
  const floorW = Math.max(1, Number.isFinite(minWidth) ? minWidth : (Number.isFinite(width) ? width : 1));
  const floorH = Math.max(1, Number.isFinite(minHeight) ? minHeight : (Number.isFinite(height) ? height : 1));
  const rect = {};
  for (const field of ['x', 'y', 'width', 'height']) {
    const raw = values?.[field];
    if (raw == null || raw === '') continue;
    const value = number(raw);
    if (value === null) return { ok: false, field, rect: null };
    if ((field === 'width' || field === 'height') && value <= 0) return { ok: false, field, rect: null };
    rect[field] = Math.round(value);
  }
  if (!Object.keys(rect).length) return { ok: false, field: null, rect: null };
  if (rect.width != null) rect.width = Math.max(floorW, rect.width);
  if (rect.height != null) rect.height = Math.max(floorH, rect.height);
  return { ok: true, field: null, rect };
}

// ---------------------------------------------------------------------------
// CNV-02: a View opened from a Chat (or another View) opens beside it, a gap
// away: right, left, below, above. Each side first tries the opener's top
// (or left) line, then slides along that side past whatever is in the way
// while still facing the opener. Sides inside `safe` (world box of the
// visible area) win. Null means no side has room; the caller then uses
// placeCanvasView.

export function placeBesideOpener({
  opener, size, occupied = [], gap = CANVAS_GAP_PX, safe = null, sides = ['right', 'left', 'below', 'above'],
} = {}) {
  const anchor = toWorldRect(opener);
  const width = size?.width;
  const height = size?.height;
  if (!anchor || !finite(width, height, gap) || !(width > 0 && height > 0)) return null;
  const view = safe ? toBox(safe) : null;
  const blocks = (Array.isArray(occupied) ? occupied : []).map(toWorldRect)
    .filter(rect => rect && rect.width > 0 && rect.height > 0)
    .map(rect => ({ left: rect.x - gap - width, right: right(rect) + gap, top: rect.y - gap - height, bottom: bottom(rect) + gap, rect }));
  const free = (x, y) => blocks.every(block => x <= block.left || x >= block.right || y <= block.top || y >= block.bottom);
  const order = (Array.isArray(sides) ? sides : []).filter(side => ['right', 'left', 'below', 'above'].includes(side));
  const found = [];
  order.forEach((side, sideIndex) => {
    const horizontal = side === 'right' || side === 'left';
    const fixed = side === 'right' ? right(anchor) + gap
      : side === 'left' ? anchor.x - gap - width
        : side === 'below' ? bottom(anchor) + gap : anchor.y - gap - height;
    const start = horizontal ? anchor.y : anchor.x;
    const length = horizontal ? height : width;
    const spanLow = horizontal ? anchor.y : anchor.x;
    const spanHigh = spanLow + (horizontal ? anchor.height : anchor.width);
    const slides = new Set([start]);
    for (const block of blocks) {
      if (horizontal) { slides.add(block.bottom); slides.add(block.top); } else { slides.add(block.right); slides.add(block.left); }
    }
    for (const along of slides) {
      // Still facing the opener: the new View's span overlaps the opener's.
      if (!(along < spanHigh && along + length > spanLow)) continue;
      const x = horizontal ? fixed : along;
      const y = horizontal ? along : fixed;
      if (!free(x, y)) continue;
      const inView = !!view && x >= view.left && y >= view.top && x + width <= view.right && y + height <= view.bottom;
      found.push({ x, y, side, inView, aligned: along === start, rank: [view && !inView ? 1 : 0, sideIndex, Math.abs(along - start)] });
    }
  });
  if (!found.length) return null;
  found.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2]);
  const best = found[0];
  return { x: Math.round(best.x), y: Math.round(best.y), width, height, side: best.side, inView: best.inView, aligned: best.aligned };
}

// ---------------------------------------------------------------------------
// UX-02 off-screen indicators: a Briefing target or an Agent's working View
// outside the visible area shows as a dot on the area's edge, on the line
// from the area's centre to the View's centre.

export function edgeIndicatorPoint({ rect, viewport, pan, zoom, inset = 8 } = {}) {
  const world = toWorldRect(rect);
  const box = toBox(viewport);
  if (!world || !box || !finite(pan?.x, pan?.y, zoom) || !(zoom > 0)) return null;
  const left = world.x * zoom + pan.x;
  const top = world.y * zoom + pan.y;
  const screen = { left, top, right: left + world.width * zoom, bottom: top + world.height * zoom };
  const offscreen = screen.right <= box.left || screen.left >= box.right || screen.bottom <= box.top || screen.top >= box.bottom;
  if (!offscreen) return null;
  const cx = (box.left + box.right) / 2;
  const cy = (box.top + box.bottom) / 2;
  const tx = (screen.left + screen.right) / 2;
  const ty = (screen.top + screen.bottom) / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  const safeInset = Number.isFinite(inset) && inset >= 0 ? inset : 8;
  const room = Math.max(0, Math.min(safeInset, (box.right - box.left) / 2, (box.bottom - box.top) / 2));
  const hx = (box.right - box.left) / 2 - room;
  const hy = (box.bottom - box.top) / 2 - room;
  const sx = dx === 0 ? Infinity : hx / Math.abs(dx);
  const sy = dy === 0 ? Infinity : hy / Math.abs(dy);
  const scale = Math.min(sx, sy);
  if (!Number.isFinite(scale)) return null;
  const x = cx + dx * scale;
  const y = cy + dy * scale;
  return {
    x, y,
    side: sx <= sy ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top'),
    angle: Math.atan2(dy, dx) * 180 / Math.PI,
    distance: Math.hypot(tx - x, ty - y),
  };
}

export function edgeIndicators(targets = [], { viewport, pan, zoom, inset = 8, limit = 12 } = {}) {
  const out = [];
  for (const target of Array.isArray(targets) ? targets : []) {
    if (out.length >= limit) break;
    if (target?.id == null) continue;
    const point = edgeIndicatorPoint({ rect: target.rect, viewport, pan, zoom, inset });
    if (point) out.push({ id: target.id, kind: typeof target.kind === 'string' ? target.kind : 'view', ...point });
  }
  return out;
}

// ---------------------------------------------------------------------------
// UX-02 minimap list with search. Boards first, then Views, each from top to
// bottom; the first match already on screen gets focus. Titles are matched
// case-insensitively after NFC normalisation, so Korean input compares as
// typed. Only titles are used; Board or View contents are never searched.

const searchText = value => String(value ?? '').normalize('NFC').toLocaleLowerCase();
const sliceSafe = (text, max) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};
const findMatchRange = (title, needle) => {
  if (!needle) return null;
  const lower = title.toLocaleLowerCase();
  const at = lower.indexOf(needle);
  if (at < 0) return null;
  if (lower.length === title.length) return { start: at, length: needle.length };
  const targetEnd = at + needle.length;
  let pos = 0;
  let start = -1;
  let end = title.length;
  for (let i = 0; i < title.length; i += 1) {
    const step = title[i].toLocaleLowerCase().length;
    if (start < 0 && pos + step > at) start = i;
    pos += step;
    if (pos >= targetEnd) { end = i + 1; break; }
  }
  return start >= 0 ? { start, length: Math.max(1, end - start) } : { start: 0, length: 0 };
};

export function minimapSearchRows({
  query = '', boards = [], views = [], viewport = null, activeId = null, limit = MINIMAP_ROW_LIMIT,
} = {}) {
  const needle = sliceSafe(searchText(query).trim(), MINIMAP_QUERY_MAX);
  const box = viewport ? toBox(viewport) : null;
  const order = (a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x;
  // A View's Board is named only from the open Boards passed in here; a saved
  // Board that is not on the Desk is never resolved.
  const boardTitles = new Map((Array.isArray(boards) ? boards : [])
    .filter(board => board?.id != null).map(board => [board.id, sliceSafe(String(board.title || 'Board').normalize('NFC'), 200)]));
  const collect = (list, kind) => (Array.isArray(list) ? list : []).map(item => {
    const rect = toWorldRect(item?.rect);
    if (item?.id == null || !rect) return null;
    const title = sliceSafe(String(item.title ?? '').normalize('NFC'), 200);
    const match = needle ? findMatchRange(title, needle) : null;
    if (needle && !match) return null;
    const projectionId = kind === 'view' ? item.projectionId ?? null : null;
    return {
      id: item.id, kind, title, rect,
      viewKind: kind === 'view' && typeof item.kind === 'string' ? item.kind : null,
      projectionId,
      boardTitle: projectionId != null ? boardTitles.get(projectionId) ?? null : null,
      match,
      visible: !!box && intersectsBox(rect, box),
      active: item.id === activeId,
    };
  }).filter(Boolean).sort(order);
  const all = [...collect(boards, 'board'), ...collect(views, 'view')];
  const max = Number.isInteger(limit) && limit > 0 ? limit : MINIMAP_ROW_LIMIT;
  const rows = all.slice(0, max).map(({ rect, ...row }) => row);
  let focusIndex;
  if (needle) {
    const visible = rows.findIndex(row => row.visible);
    focusIndex = visible >= 0 ? visible : rows.length ? 0 : -1;
  } else {
    focusIndex = rows.findIndex(row => row.active);
  }
  return { rows, focusIndex, total: all.length, truncated: all.length > rows.length };
}

// What a minimap row is, in the words the Desk already uses for its Views
// (the edge indicators say the same). The current Board stays '현재 Board'; a
// current View reads '활성 브라우저', '활성 대화' …; an unknown kind is '화면'.
export const MINIMAP_VIEW_KIND_LABELS = Object.freeze({
  browser: CARD_KIND_LABELS.browser, chat: CARD_KIND_LABELS.chat, file: CARD_KIND_LABELS.file, terminal: CARD_KIND_LABELS.terminal, settings: CARD_KIND_LABELS.settings,
  ontology: CARD_KIND_LABELS.ontology, 'input-evidence': CARD_KIND_LABELS['input-evidence'], result: CARD_KIND_LABELS.result, memo: CARD_KIND_LABELS.memo, shape: '도형',
});
export function minimapRowKindLabel({ kind = 'view', viewKind = null, current = false } = {}) {
  if (kind === 'board') return current ? '현재 보드' : '보드';
  const type = typeof viewKind === 'string' && Object.hasOwn(MINIMAP_VIEW_KIND_LABELS, viewKind)
    ? MINIMAP_VIEW_KIND_LABELS[viewKind] : CARD_KIND_LABELS.card;
  return current ? `활성 ${type}` : type;
}

// Choosing a row moves the camera only when the target is not already fully
// inside the safe area (client box): centred, zooming out to fit if needed,
// never zooming in. Null means leave the camera where it is.
export function minimapFocusCamera({ rect, safe, pan, zoom, padding = 24 } = {}) {
  const world = toWorldRect(rect);
  const box = toBox(safe);
  if (!world || !box || !finite(pan?.x, pan?.y, zoom) || !(zoom > 0)) return null;
  const left = world.x * zoom + pan.x;
  const top = world.y * zoom + pan.y;
  if (left >= box.left && top >= box.top && left + world.width * zoom <= box.right && top + world.height * zoom <= box.bottom) return null;
  const pad = Math.max(0, Math.min(Number.isFinite(padding) ? padding : 0, (box.right - box.left) / 4, (box.bottom - box.top) / 4));
  return fitSurfaceCamera(world, {
    left: box.left + pad, top: box.top + pad, width: box.right - box.left - pad * 2, height: box.bottom - box.top - pad * 2,
  }, zoom);
}

// A world-coordinate SVG minimap: the shapes keep world rects and only the
// viewBox and the mask path change when the camera moves. `content` is the
// union of everything drawn, `view` the visible world rect; `width`/`height`
// the SVG's px size.
const svgNumber = value => Math.round(value * 100) / 100;
export function minimapViewBox({ content = null, view, width, height, offsetScale = 5 } = {}) {
  const visible = toWorldRect(view);
  if (!visible || !finite(width, height) || !(width > 0 && height > 0)) return null;
  const bounds = unionRect([content, visible].filter(Boolean));
  const scale = Math.max(bounds.width / width, bounds.height / height);
  if (!(scale > 0)) return null;
  const viewWidth = scale * width;
  const viewHeight = scale * height;
  const offset = (Number.isFinite(offsetScale) && offsetScale >= 0 ? offsetScale : 5) * scale;
  const x = bounds.x - (viewWidth - bounds.width) / 2 - offset;
  const y = bounds.y - (viewHeight - bounds.height) / 2 - offset;
  const w = viewWidth + offset * 2;
  const h = viewHeight + offset * 2;
  const n = svgNumber;
  return {
    x: n(x), y: n(y), width: n(w), height: n(h), scale,
    viewBox: `${n(x)} ${n(y)} ${n(w)} ${n(h)}`,
    maskPath: `M${n(x - offset)},${n(y - offset)}h${n(w + offset * 2)}v${n(h + offset * 2)}h${n(-w - offset * 2)}z`
      + ` M${n(visible.x)},${n(visible.y)}h${n(visible.width)}v${n(visible.height)}h${n(-visible.width)}z`,
  };
}

// ---------------------------------------------------------------------------
// UX-06 collapse (the yellow dot). Collapsed Views are a list of View ids, not
// an object keyed by them, so a stored Desk record never carries ids as keys.

export function normalizeCollapsedIds(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => typeof item === 'string' ? item.trim() : null).map(viewId).filter(Boolean))];
}

export function setCollapsedId(list, id, collapsed) {
  const ids = normalizeCollapsedIds(list);
  const key = viewId(id);
  if (!key) return ids;
  if (collapsed) return ids.includes(key) ? ids : [...ids, key];
  return ids.filter(item => item !== key);
}

export function isCollapsedId(list, id) {
  return Array.isArray(list) && viewId(id) != null && list.includes(id);
}

// The rect shown (and used for snapping, arranging and free-spot search)
// while the stored geometry keeps the full size.
export function displayRect(rect, { collapsed = false, collapsedSize = COLLAPSED_VIEW_SIZE } = {}) {
  const world = toWorldRect(rect);
  if (!world) return null;
  if (!collapsed) return world;
  const width = Number.isFinite(collapsedSize?.width) && collapsedSize.width > 0 ? collapsedSize.width : COLLAPSED_VIEW_SIZE.width;
  const height = Number.isFinite(collapsedSize?.height) && collapsedSize.height > 0 ? collapsedSize.height : COLLAPSED_VIEW_SIZE.height;
  return { x: world.x, y: world.y, width, height };
}

// Keep a View inside a container (a Board region or the visible area),
// shrinking it only when it cannot fit.
export function clampViewRect(rect, container, { padding = 12 } = {}) {
  const view = toWorldRect(rect);
  const area = toWorldRect(container);
  if (!view || !area) return null;
  const pad = Number.isFinite(padding) && padding >= 0 ? padding : 12;
  const width = Math.min(view.width, Math.max(1, area.width - pad * 2));
  const height = Math.min(view.height, Math.max(1, area.height - pad * 2));
  const minX = area.x + pad;
  const minY = area.y + pad;
  const maxX = right(area) - pad - width;
  const maxY = bottom(area) - pad - height;
  return {
    x: Math.min(Math.max(view.x, minX), Math.max(minX, maxX)),
    y: Math.min(Math.max(view.y, minY), Math.max(minY, maxY)),
    width, height,
  };
}

// ---------------------------------------------------------------------------
// CNV-03 Board regions and membership. One View belongs to one Board at most
// (D-V1 recommendation). Regions are [{ id, rect, parentId? }].

export function innermostRegionAt(regions = [], point) {
  if (!finite(point?.x, point?.y)) return null;
  const list = (Array.isArray(regions) ? regions : []).map((region, index) => ({ region, index, rect: toWorldRect(region?.rect) }))
    .filter(item => item.region?.id != null && item.rect);
  const byId = new Map(list.map(item => [item.region.id, item]));
  const depth = item => {
    let count = 0;
    const visited = new Set([item.region.id]);
    let parentId = item.region.parentId ?? null;
    while (parentId != null && byId.has(parentId) && !visited.has(parentId)) {
      visited.add(parentId);
      count += 1;
      parentId = byId.get(parentId).region.parentId ?? null;
    }
    return count;
  };
  const hits = list.filter(({ rect }) => point.x >= rect.x && point.x <= right(rect) && point.y >= rect.y && point.y <= bottom(rect));
  if (!hits.length) return null;
  hits.sort((a, b) => depth(b) - depth(a) || a.rect.width * a.rect.height - b.rect.width * b.rect.height || b.index - a.index);
  return hits[0].region;
}

export function regionRecheckInterval(movingCount = 1) {
  return movingCount > 10 ? REGION_RECHECK_SLOW_MS : REGION_RECHECK_MS;
}

// A View dropped inside a Board region it does not belong to gets a
// suggestion ('[이름]에 추가'); nothing changes until the person accepts it
// (D-V2, D-V3 recommendations). `point` is the pointer (world px); without it
// the View's centre is used.
export function regionDropSuggestion({ viewRect, point = null, regions = [], ownerId = null } = {}) {
  const rect = toWorldRect(viewRect);
  const at = finite(point?.x, point?.y) ? point : rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null;
  if (!at) return null;
  const region = innermostRegionAt(regions, at);
  if (!region || region.id === ownerId) return null;
  return { projectionId: region.id, action: ownerId != null ? 'move' : 'add', fromId: ownerId ?? null };
}

const projectionList = projections => Array.isArray(projections)
  ? projections.filter(item => item?.id != null)
  : projections && typeof projections === 'object' ? Object.values(projections).filter(item => item?.id != null) : [];

const rebuildProjections = (projections, replaced) => {
  if (Array.isArray(projections)) return projections.map(item => replaced.get(item?.id) || item);
  const next = {};
  for (const [key, item] of Object.entries(projections || {})) next[key] = replaced.get(item?.id) || item;
  return next;
};

const hasMember = (projection, id) => Array.isArray(projection?.members) && projection.members.some(member => member?.viewId === id);

// View id -> unambiguous projection id, from recorded member lists only.
// Conflicting legacy records are left untouched and have no displayed owner.
export function owningProjectionByView(projections) {
  const list = projectionList(projections);
  const owners = new Map();
  const conflicts = new Set();
  const projectionIds = new Map();
  for (const projection of list) {
    projectionIds.set(projection.id, (projectionIds.get(projection.id) || 0) + 1);
  }
  for (const projection of list) {
    for (const member of Array.isArray(projection.members) ? projection.members : []) {
      const id = member?.viewId;
      if (typeof id !== 'string' || !id || typeof projection.id !== 'string' || !projection.id) continue;
      if (projectionIds.get(projection.id) > 1 || (owners.has(id) && owners.get(id) !== projection.id)) {
        owners.delete(id);
        conflicts.add(id);
      } else if (!conflicts.has(id)) owners.set(id, projection.id);
    }
  }
  return owners;
}

function withoutMember(projection, id) {
  const members = projection.members.filter(member => member?.viewId !== id);
  const idMap = Object.fromEntries(Object.entries(projection.idMap || {}).filter(([, value]) => value !== id));
  return { ...projection, members, idMap };
}

// Binds an existing View to a Board as it is: the View keeps its id and no
// copy opens (bindExisting). It leaves any other Board first. `record` is the
// View's serialized state in Desk coordinates; its geometry is stored relative
// to the projection's offset, as serializeAgendaSnapshot does on save.
export function addProjectionMember(projections, { projectionId, viewId: id, kind = 'card', record = null } = {}) {
  const list = projectionList(projections);
  const target = list.find(item => item.id === projectionId);
  const key = viewId(id);
  if (!target || !key || !Array.isArray(target.members)) return { projections, changed: false, from: null, to: null, member: null };
  const replaced = new Map();
  let from = null;
  for (const projection of list) {
    if (projection.id === target.id || !hasMember(projection, key)) continue;
    from ??= projection.id;
    replaced.set(projection.id, withoutMember(projection, key));
  }
  let member = target.members.find(item => item?.viewId === key) || null;
  if (!member) {
    const taken = new Set([...target.members.map(item => item?.sourceId), ...Object.keys(target.idMap || {})]);
    let sourceId = key;
    for (let n = 2; taken.has(sourceId); n += 1) sourceId = `${key}-${n}`;
    const stored = record && typeof record === 'object' ? JSON.parse(JSON.stringify(record)) : { type: 'missing' };
    stored.id = sourceId;
    if (stored.geometry && typeof stored.geometry === 'object') {
      const ox = Number.isFinite(target.offset?.x) ? target.offset.x : 0;
      const oy = Number.isFinite(target.offset?.y) ? target.offset.y : 0;
      if (Number.isFinite(stored.geometry.x)) stored.geometry.x -= ox;
      if (Number.isFinite(stored.geometry.y)) stored.geometry.y -= oy;
    }
    member = { sourceId, viewId: key, kind: kind === 'shape' ? 'shape' : 'card', record: stored };
    replaced.set(target.id, { ...target, members: [...target.members, member], idMap: { ...(target.idMap || {}), [sourceId]: key } });
  }
  if (!replaced.size) return { projections, changed: false, from: null, to: target.id, member };
  return { projections: rebuildProjections(projections, replaced), changed: true, from, to: target.id, member };
}

// Takes a View out of its Board ('Board에서 제외'). The View stays on the
// Canvas; the screen clears its dataset.projectionId/boardId/memberId. Context
// bindings that point at it are left as they are.
export function removeProjectionMember(projections, { viewId: id, projectionId = null } = {}) {
  const key = viewId(id);
  const owner = key ? projectionList(projections).find(item => (projectionId == null || item.id === projectionId) && hasMember(item, key)) : null;
  if (!owner) return { projections, changed: false, from: null, member: null };
  const member = owner.members.find(item => item?.viewId === key);
  return {
    projections: rebuildProjections(projections, new Map([[owner.id, withoutMember(owner, key)]])),
    changed: true, from: owner.id, member,
  };
}

// ---------------------------------------------------------------------------
// Whole-Board-Aware Contextual Placement Engine
//
// Core philosophy: "Briefing is a Principle, Not a detached zone" and
// "모델은 좌표를 직접 찍지 않는다". Callers specify semantic anchor intent,
// and this pure spatial solver reads the whole board (cards + 32px Layer 2
// chrome bars, Entity Frames, magnetic connectors, HUD safe viewport) to find
// natural, 0px²-overlap contextual pockets right beside the relevant work —
// without ever mutating or moving any existing card.

export const BOARD_CHROME_BAR_HEIGHT_PX = 32;
export const DEFAULT_HUD_SAFE_INSETS = Object.freeze({ top: 64, left: 96, right: 84, bottom: 84 });
export const CONTEXTUAL_PLACEMENT_GAP_PX = 48;

const PLACEMENT_CLUSTER_PROXIMITY_PX = 120;
const PLACEMENT_DEFAULT_SIZE = Object.freeze({ width: 420, height: 240 });
const PLACEMENT_EPS = 1e-6;
const PLACEMENT_ARTIFACT_KINDS = new Set([
  'widget', 'visual-widget', 'artboard', 'memo',
  'diagram', 'compare', 'chart', 'approval',
  'brief', 'briefing', 'visual-brief', 'note', 'sticky',
]);
const PLACEMENT_RELATION_ALIASES = Object.freeze({
  auto: 'auto',
  'update-existing': 'update-existing',
  'explain-beside': 'explain-beside',
  'extend-flow': 'extend-flow',
  'annotate-near': 'annotate-near',
  'explain-anchor': 'explain-beside',
  'compare-with': 'explain-beside',
  standalone: 'auto',
});
const PLACEMENT_PREFERRED_SIDES = new Set(['right', 'below', 'left', 'above']);
function normalizePlacementRelation(raw) {
  if (typeof raw !== 'string') return 'auto';
  const key = raw.trim().toLowerCase();
  return Object.hasOwn(PLACEMENT_RELATION_ALIASES, key) ? PLACEMENT_RELATION_ALIASES[key] : 'auto';
}
function normalizePreferredSide(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return PLACEMENT_PREFERRED_SIDES.has(key) ? key : null;
}
const PLACEMENT_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'onto',
  'of', 'to', 'in', 'on', 'at', 'by', 'is', 'are', 'be', 'a', 'an',
]);
const CJK_OR_HANGUL_RE = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const STRATEGY_ORDER = Object.freeze([
  'beside-right', 'below-aligned', 'beside-left', 'above-aligned',
  'cluster-flank-right', 'cluster-flank-below', 'cluster-flank-left', 'cluster-flank-above',
  'spiral-open-pocket', 'empty-board-center', 'empty-board-origin', 'update-existing',
]);

const round2 = value => {
  const rounded = Math.round(value * 100) / 100;
  return Math.abs(rounded) < PLACEMENT_EPS ? 0 : rounded;
};
const round3 = value => {
  const rounded = Math.round(value * 1000) / 1000;
  return Math.abs(rounded) < PLACEMENT_EPS ? 0 : rounded;
};
const round4 = value => {
  const rounded = Math.round(value * 10000) / 10000;
  return Math.abs(rounded) < PLACEMENT_EPS ? 0 : rounded;
};

function cleanPlacementId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanPlacementIdList(value) {
  if (typeof value === 'string') {
    const single = cleanPlacementId(value);
    return single ? [single] : [];
  }
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const id = cleanPlacementId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function normPlacementText(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function tokenizePlacementText(value) {
  const normalized = normPlacementText(value);
  if (!normalized) return [];
  const parts = normalized.split(/[^\p{L}\p{N}]+/u);
  const out = [];
  const seen = new Set();
  for (const part of parts) {
    if (!part || seen.has(part)) continue;
    if (part.length === 1 && !CJK_OR_HANGUL_RE.test(part)) continue;
    if (PLACEMENT_STOPWORDS.has(part)) continue;
    seen.add(part);
    out.push(part);
  }
  return out;
}

function tokenJaccard(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let inter = 0;
  for (const token of setA) if (setB.has(token)) inter += 1;
  if (inter === 0) return 0;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function rectOverlapArea(a, b) {
  if (!a || !b) return 0;
  const xOverlap = Math.min(right(a), right(b)) - Math.max(a.x, b.x);
  if (!(xOverlap > PLACEMENT_EPS)) return 0;
  const yOverlap = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
  if (!(yOverlap > PLACEMENT_EPS)) return 0;
  const area = xOverlap * yOverlap;
  return area > PLACEMENT_EPS ? area : 0;
}

function rectEdgeDistance(a, b) {
  const dx = Math.max(0, a.x - right(b), b.x - right(a));
  const dy = Math.max(0, a.y - bottom(b), b.y - bottom(a));
  return Math.hypot(dx, dy);
}

function segmentIntersectsRect(x1, y1, x2, y2, rect) {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const checks = [
    [-dx, x1 - rect.x],
    [dx, right(rect) - x1],
    [-dy, y1 - rect.y],
    [dy, bottom(rect) - y1],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function normalizeHudInsets(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_HUD_SAFE_INSETS };
  const pick = (key) => {
    const val = raw[key];
    return typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= MAX_WORLD_COORD
      ? val
      : DEFAULT_HUD_SAFE_INSETS[key];
  };
  return { top: pick('top'), left: pick('left'), right: pick('right'), bottom: pick('bottom') };
}

function normalizeCamera(raw) {
  const rawZoom = raw?.zoom;
  const zoom = typeof rawZoom === 'number' && Number.isFinite(rawZoom) && rawZoom >= 1e-4 && rawZoom <= 1e4
    ? rawZoom
    : 1;
  const validPan = val => typeof val === 'number' && Number.isFinite(val) && Math.abs(val) <= MAX_WORLD_COORD;
  const panX = validPan(raw?.pan?.x) ? raw.pan.x
    : validPan(raw?.panX) ? raw.panX
      : validPan(raw?.x) ? raw.x : 0;
  const panY = validPan(raw?.pan?.y) ? raw.pan.y
    : validPan(raw?.panY) ? raw.panY
      : validPan(raw?.y) ? raw.y : 0;
  return { pan: { x: panX, y: panY }, zoom };
}

function normalizeViewportScreenBox(viewport) {
  if (!viewport || typeof viewport !== 'object') return null;
  if (
    viewport.x == null && viewport.left == null
    && finite(viewport.width, viewport.height)
    && viewport.width > 0 && viewport.height > 0
  ) {
    return toBox({ x: 0, y: 0, width: viewport.width, height: viewport.height });
  }
  return toBox(viewport);
}

function extractConnectorEndpointId(endpoint) {
  if (typeof endpoint === 'string') return cleanPlacementId(endpoint);
  if (!endpoint || typeof endpoint !== 'object') return null;
  return cleanPlacementId(endpoint.id ?? endpoint.cardId ?? endpoint.viewId ?? endpoint.frameId);
}

function inferDominantAxis(cardList, connectorList) {
  if (!Array.isArray(cardList) || cardList.length < 2) return 'balanced';
  let minCx = Infinity, maxCx = -Infinity, minCy = Infinity, maxCy = -Infinity;
  for (const card of cardList) {
    const cx = card.rect.x + card.rect.width / 2;
    const cy = card.rect.y + card.rect.height / 2;
    if (cx < minCx) minCx = cx;
    if (cx > maxCx) maxCx = cx;
    if (cy < minCy) minCy = cy;
    if (cy > maxCy) maxCy = cy;
  }
  const spanX = Math.max(0, maxCx - minCx);
  const spanY = Math.max(0, maxCy - minCy);
  const spreadTotal = spanX + spanY;
  const sx = spreadTotal > 0 ? spanX / spreadTotal : 0.5;
  const sy = spreadTotal > 0 ? spanY / spreadTotal : 0.5;

  let connAbsDx = 0;
  let connAbsDy = 0;
  for (const conn of Array.isArray(connectorList) ? connectorList : []) {
    if (!finite(conn?.dx, conn?.dy)) continue;
    connAbsDx += Math.abs(conn.dx);
    connAbsDy += Math.abs(conn.dy);
  }
  const connTotal = connAbsDx + connAbsDy;
  let scoreX = sx;
  let scoreY = sy;
  if (connTotal > 0) {
    const cx = connAbsDx / connTotal;
    const cy = connAbsDy / connTotal;
    scoreX = 0.45 * sx + 0.55 * cx;
    scoreY = 0.45 * sy + 0.55 * cy;
  }
  if (scoreX > scoreY * 1.25) return 'horizontal';
  if (scoreY > scoreX * 1.25) return 'vertical';
  return 'balanced';
}

function effectiveChromeTop(chromeless, zoom = 1) {
  if (chromeless) return 0;
  const rawZoom = Number(zoom);
  const safeZoom = Number.isFinite(rawZoom) && rawZoom > 0 ? Math.max(0.1, rawZoom) : 1;
  return Math.max(BOARD_CHROME_BAR_HEIGHT_PX, Math.ceil(BOARD_CHROME_BAR_HEIGHT_PX / safeZoom));
}

function footprintOfRect(rect, chromeless, zoom = 1) {
  const chromeTop = effectiveChromeTop(chromeless, zoom);
  return { x: rect.x, y: rect.y - chromeTop, width: rect.width, height: rect.height + chromeTop };
}

function computeViewportFitRatio(footprint, safeRect) {
  if (!safeRect) return null;
  const totalArea = footprint.width * footprint.height;
  if (!(totalArea > 0)) return 0;
  const inside = rectOverlapArea(footprint, safeRect);
  return round4(Math.min(1, Math.max(0, inside / totalArea)));
}

function resolveViewportWorldRect(topography, safeRect = null) {
  const explicit = topography?.viewportWorldRect ? toWorldRect(topography.viewportWorldRect) : null;
  if (explicit && explicit.width > 0 && explicit.height > 0) return explicit;
  const safe = safeRect || (topography?.viewportWorldSafeRect ? toWorldRect(topography.viewportWorldSafeRect) : null);
  if (!safe || !(safe.width > 0 && safe.height > 0)) return null;
  const insets = normalizeHudInsets(topography?.hudInsets);
  const zoom = normalizeCamera(topography?.camera).zoom;
  return toWorldRect({
    x: safe.x - insets.left / zoom,
    y: safe.y - insets.top / zoom,
    width: safe.width + (insets.left + insets.right) / zoom,
    height: safe.height + (insets.top + insets.bottom) / zoom,
  });
}

function computeHudOverlapPx2(footprint, topography) {
  const safeRect = topography?.viewportWorldSafeRect ? toWorldRect(topography.viewportWorldSafeRect) : null;
  if (!safeRect || !(safeRect.width > 0 && safeRect.height > 0)) return 0;
  const vpRect = resolveViewportWorldRect(topography, safeRect);
  if (!vpRect) return 0;
  const inViewport = rectOverlapArea(footprint, vpRect);
  if (!(inViewport > 0)) return 0;
  const inSafe = rectOverlapArea(footprint, safeRect);
  return round2(Math.max(0, inViewport - inSafe));
}

function totalObstacleOverlapPx2(footprint, obstacles) {
  let total = 0;
  for (const obs of obstacles) total += rectOverlapArea(footprint, obs.footprint);
  return round2(total);
}

function hasMinGapClearance(footprint, obstacles, minGap) {
  const gap = Math.max(0, minGap);
  const fRight = right(footprint);
  const fBottom = bottom(footprint);
  for (const obs of obstacles) {
    const o = obs.footprint;
    const hitX = footprint.x < right(o) + gap - PLACEMENT_EPS && fRight > o.x - gap + PLACEMENT_EPS;
    const hitY = footprint.y < bottom(o) + gap - PLACEMENT_EPS && fBottom > o.y - gap + PLACEMENT_EPS;
    if (hitX && hitY) return false;
  }
  return true;
}

export function computeBoardTopography(rawInput = {}) {
  const {
    cards = [],
    frames = [],
    connectors = [],
    viewport = null,
    camera = null,
    hudInsets = DEFAULT_HUD_SAFE_INSETS,
  } = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const safeInsets = normalizeHudInsets(hudInsets);
  const safeCamera = normalizeCamera(camera);
  const normalizedCards = [];
  const cardById = new Map();
  for (const raw of Array.isArray(cards) ? cards : []) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.visible === false || raw.hidden === true || raw.minimized === true) continue;
    const id = cleanPlacementId(raw.id ?? raw.cardId ?? raw.viewId);
    if (!id || cardById.has(id)) continue;
    const baseRect = toWorldRect(raw.rect ?? raw.geometry ?? raw);
    if (!baseRect || !(baseRect.width > 0 && baseRect.height > 0)) continue;
    const rect = raw.collapsed === true ? plainRect(displayRect(baseRect, { collapsed: true })) : plainRect(baseRect);
    const kind = typeof (raw.kind ?? raw.type) === 'string' && (raw.kind ?? raw.type).trim()
      ? (raw.kind ?? raw.type).trim().toLowerCase() : 'card';
    const title = typeof (raw.title ?? raw.label ?? raw.name) === 'string'
      ? (raw.title ?? raw.label ?? raw.name).trim() : '';
    const topic = typeof raw.topic === 'string' && raw.topic.trim() ? raw.topic.trim() : null;
    const anchorIds = cleanPlacementIdList(raw.anchorIds ?? raw.anchors);
    const chromeless = typeof raw.chromeless === 'boolean'
      ? raw.chromeless
      : (kind === 'artboard' || raw.variant === 'artboard' || raw.widgetVariant === 'artboard');
    const chromeTop = effectiveChromeTop(chromeless, safeCamera.zoom);
    const footprint = { x: rect.x, y: rect.y - chromeTop, width: rect.width, height: rect.height + chromeTop };
    const isArtifact = typeof raw.isArtifact === 'boolean'
      ? raw.isArtifact
      : (PLACEMENT_ARTIFACT_KINDS.has(kind) || Boolean(raw.widgetType) || raw.variant === 'artboard' || raw.widgetVariant === 'artboard');
    const frameId = cleanPlacementId(raw.frameId ?? raw.entityFrameId ?? raw.projectionId ?? raw.boardId);
    const active = raw.active === true || raw.focused === true;
    const card = {
      id, kind, title, topic, anchorIds, rect, footprint,
      chromeTop, chromeless, isArtifact, frameId, active,
    };
    normalizedCards.push(card);
    cardById.set(id, card);
  }

  // Normalize Entity Frames and resolve membership (explicit memberIds, card.frameId, geometric containment).
  const normalizedFrames = [];
  const frameById = new Map();
  for (const raw of Array.isArray(frames) ? frames : []) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.visible === false || raw.hidden === true) continue;
    const id = cleanPlacementId(raw.id ?? raw.frameId ?? raw.entityId);
    if (!id || frameById.has(id)) continue;
    const rawMemberIds = [];
    for (const candidate of [raw.memberIds, raw.cardIds, raw.viewIds]) {
      if (Array.isArray(candidate)) rawMemberIds.push(...cleanPlacementIdList(candidate));
    }
    if (Array.isArray(raw.members)) {
      for (const m of raw.members) {
        const mid = typeof m === 'string' ? cleanPlacementId(m) : cleanPlacementId(m?.viewId ?? m?.cardId ?? m?.id);
        if (mid) rawMemberIds.push(mid);
      }
    }
    const memberSet = new Set(rawMemberIds.filter(mid => cardById.has(mid)));
    let rect = toWorldRect(raw.rect ?? raw.geometry ?? raw);
    if (rect && !(rect.width > 0 && rect.height > 0)) rect = null;
    if (!rect && memberSet.size > 0) {
      const union = unionRect([...memberSet].map(mid => cardById.get(mid).footprint));
      if (union) rect = { x: union.x - 24, y: union.y - 24, width: union.width + 48, height: union.height + 48 };
    }
    if (!rect) continue;
    const title = typeof (raw.title ?? raw.label ?? raw.name) === 'string'
      ? (raw.title ?? raw.label ?? raw.name).trim() : '';
    const collapsed = raw.collapsed === true;
    const rawDisplayRect = toWorldRect(raw.displayRect);
    const collapsedCandidate = collapsed
      && raw.collapsedSize
      && Number.isFinite(raw.collapsedSize.width)
      && Number.isFinite(raw.collapsedSize.height)
      ? toWorldRect({
          x: rect.x,
          y: rect.y,
          width: Math.max(120, raw.collapsedSize.width),
          height: Math.max(48, raw.collapsedSize.height),
        })
      : null;
    const displayRect = rawDisplayRect && rawDisplayRect.width > 0 && rawDisplayRect.height > 0
      ? plainRect(rawDisplayRect)
      : (collapsedCandidate && collapsedCandidate.width > 0 && collapsedCandidate.height > 0
        ? plainRect(collapsedCandidate)
        : plainRect(rect));
    const reservedRect = collapsed ? (unionRect([rect, displayRect]) || plainRect(rect)) : plainRect(rect);
    const frame = {
      id,
      title,
      rect: plainRect(rect),
      ...(collapsed ? { collapsed: true, displayRect, reservedRect } : {}),
      memberIds: [...memberSet],
    };
    normalizedFrames.push(frame);
    frameById.set(id, frame);
  }

  // Reconcile card -> frame membership via explicit card.frameId and geometric center containment.
  const frameMemberSets = new Map(normalizedFrames.map(frame => [frame.id, new Set(frame.memberIds)]));
  const frameRegionsForLookup = normalizedFrames.map(frame => ({ id: frame.id, rect: frame.rect }));
  for (const card of normalizedCards) {
    if (card.frameId && frameMemberSets.has(card.frameId)) {
      frameMemberSets.get(card.frameId).add(card.id);
      continue;
    }
    const alreadyOwned = normalizedFrames.find(frame => frameMemberSets.get(frame.id).has(card.id));
    if (alreadyOwned) {
      card.frameId = alreadyOwned.id;
      continue;
    }
    const center = { x: card.rect.x + card.rect.width / 2, y: card.rect.y + card.rect.height / 2 };
    const hit = innermostRegionAt(frameRegionsForLookup, center);
    if (hit && frameMemberSets.has(hit.id)) {
      frameMemberSets.get(hit.id).add(card.id);
      card.frameId = hit.id;
    }
  }
  for (const frame of normalizedFrames) {
    frame.memberIds = [...frameMemberSets.get(frame.id)];
  }

  // Normalize Connectors and compute flow vectors.
  const endpointCenter = id => {
    const card = cardById.get(id);
    if (card) return { x: card.rect.x + card.rect.width / 2, y: card.rect.y + card.rect.height / 2 };
    const frame = frameById.get(id);
    if (frame) return { x: frame.rect.x + frame.rect.width / 2, y: frame.rect.y + frame.rect.height / 2 };
    return null;
  };
  const normalizedConnectors = [];
  let flowDx = 0;
  let flowDy = 0;
  for (const raw of Array.isArray(connectors) ? connectors : []) {
    if (!raw || typeof raw !== 'object') continue;
    const fromId = extractConnectorEndpointId(raw.from ?? raw.fromId ?? raw.source ?? raw.sourceId ?? raw.fromCardId);
    const toId = extractConnectorEndpointId(raw.to ?? raw.toId ?? raw.target ?? raw.targetId ?? raw.toCardId);
    if (!fromId || !toId || fromId === toId) continue;
    const id = cleanPlacementId(raw.id) ?? `${fromId}->${toId}`;
    const kind = typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim().toLowerCase() : 'flow';
    const label = typeof raw.label === 'string' ? raw.label.trim() : '';
    const direction = raw.direction === 'bidirectional' ? 'bidirectional' : 'forward';
    const p1 = endpointCenter(fromId);
    const p2 = endpointCenter(toId);
    const dx = p1 && p2 ? round2(p2.x - p1.x) : null;
    const dy = p1 && p2 ? round2(p2.y - p1.y) : null;
    let axis = 'balanced';
    if (dx !== null && dy !== null) {
      if (Math.abs(dx) > Math.abs(dy) * 1.15) axis = 'horizontal';
      else if (Math.abs(dy) > Math.abs(dx) * 1.15) axis = 'vertical';
      if (direction === 'forward') {
        flowDx += dx;
        flowDy += dy;
      }
    }
    normalizedConnectors.push({ id, fromId, toId, kind, label, direction, dx, dy, axis });
  }

  // Connected components (clusters) by Entity Frame membership OR proximity <= 120px OR connector edges.
  const count = normalizedCards.length;
  const indexById = new Map(normalizedCards.map((card, idx) => [card.id, idx]));
  const parent = Array.from({ length: count }, (_, idx) => idx);
  const find = idx => {
    let cur = idx;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // 1) Entity Frame membership edges
  for (const frame of normalizedFrames) {
    const indices = frame.memberIds.map(id => indexById.get(id)).filter(idx => idx !== undefined);
    for (let i = 1; i < indices.length; i += 1) unite(indices[0], indices[i]);
  }
  // 2) Connector edges (card-to-card, plus frame endpoints mapped to their member cards)
  const endpointCardIndex = id => {
    const direct = indexById.get(id);
    if (direct !== undefined) return direct;
    const frame = frameById.get(id);
    if (frame && frame.memberIds.length > 0) return indexById.get(frame.memberIds[0]);
    return undefined;
  };
  for (const conn of normalizedConnectors) {
    const a = endpointCardIndex(conn.fromId);
    const b = endpointCardIndex(conn.toId);
    if (a !== undefined && b !== undefined) unite(a, b);
  }
  // 3) Proximity <= 120px edges
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      if (find(i) === find(j)) continue;
      if (rectEdgeDistance(normalizedCards[i].footprint, normalizedCards[j].footprint) <= PLACEMENT_CLUSTER_PROXIMITY_PX + PLACEMENT_EPS) {
        unite(i, j);
      }
    }
  }

  const componentMap = new Map();
  for (let i = 0; i < count; i += 1) {
    const root = find(i);
    let bucket = componentMap.get(root);
    if (!bucket) {
      bucket = [];
      componentMap.set(root, bucket);
    }
    bucket.push(normalizedCards[i]);
  }

  const rawClusters = [];
  for (const members of componentMap.values()) {
    members.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const memberIdSet = new Set(members.map(card => card.id));
    const frameIds = [];
    const seenFrames = new Set();
    for (const frame of normalizedFrames) {
      if (frame.memberIds.some(mid => memberIdSet.has(mid)) && !seenFrames.has(frame.id)) {
        seenFrames.add(frame.id);
        frameIds.push(frame.id);
      }
    }
    const bounds = unionRect(members.map(card => card.footprint));
    if (!bounds) continue;
    const rectBounds = unionRect(members.map(card => card.rect)) || plainRect(bounds);
    const frameRects = frameIds.map(fid => frameById.get(fid)?.rect).filter(Boolean);
    const frameBounds = (frameRects.length ? unionRect([bounds, ...frameRects]) : null) || plainRect(bounds);
    const internalConnectors = normalizedConnectors.filter(c => memberIdSet.has(c.fromId) && memberIdSet.has(c.toId));
    rawClusters.push({
      cardIds: members.map(card => card.id),
      frameIds,
      bounds,
      rectBounds,
      frameBounds,
      dominantAxis: inferDominantAxis(members, internalConnectors),
      hasActiveCard: members.some(card => card.active),
    });
  }
  rawClusters.sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x
    || (a.cardIds[0] < b.cardIds[0] ? -1 : a.cardIds[0] > b.cardIds[0] ? 1 : 0));
  const clusters = rawClusters.map((cluster, idx) => ({ id: `cluster-${idx + 1}`, ...cluster }));

  // Existing visual artifacts with normalized title/topic tokens & connected anchor IDs.
  const existingArtifacts = [];
  for (const card of normalizedCards) {
    if (!card.isArtifact) continue;
    const connected = new Set(card.anchorIds);
    for (const conn of normalizedConnectors) {
      if (conn.fromId === card.id && cardById.has(conn.toId)) connected.add(conn.toId);
      else if (conn.toId === card.id && cardById.has(conn.fromId)) connected.add(conn.fromId);
    }
    connected.delete(card.id);
    const titleTokens = tokenizePlacementText(card.title);
    const topicTokens = tokenizePlacementText(card.topic);
    const tokens = [...new Set([...titleTokens, ...topicTokens])];
    existingArtifacts.push({
      cardId: card.id,
      id: card.id,
      kind: card.kind,
      title: card.title,
      topic: card.topic,
      titleTokens,
      topicTokens,
      tokens,
      anchorIds: [...connected],
      rect: plainRect(card.rect),
      footprint: plainRect(card.footprint),
      chromeless: card.chromeless,
    });
  }

  // Viewport world safe rect (visible screen minus hudInsets, projected via camera).
  const screenBox = normalizeViewportScreenBox(viewport);
  let viewportWorldRect = null;
  let viewportWorldSafeRect = null;
  if (screenBox) {
    const screenWidth = screenBox.right - screenBox.left;
    const screenHeight = screenBox.bottom - screenBox.top;
    const { pan, zoom } = safeCamera;
    const rawVpRect = toWorldRect({
      x: round2((screenBox.left - pan.x) / zoom),
      y: round2((screenBox.top - pan.y) / zoom),
      width: Math.max(0.01, round2(screenWidth / zoom)),
      height: Math.max(0.01, round2(screenHeight / zoom)),
    });
    viewportWorldRect = rawVpRect && rawVpRect.width > 0 && rawVpRect.height > 0 ? rawVpRect : null;
    let sLeft = screenBox.left + safeInsets.left;
    let sTop = screenBox.top + safeInsets.top;
    let sRight = screenBox.right - safeInsets.right;
    let sBottom = screenBox.bottom - safeInsets.bottom;
    if (sRight <= sLeft) {
      const midX = (screenBox.left + screenBox.right) / 2;
      sLeft = midX - 0.5;
      sRight = midX + 0.5;
    }
    if (sBottom <= sTop) {
      const midY = (screenBox.top + screenBox.bottom) / 2;
      sTop = midY - 0.5;
      sBottom = midY + 0.5;
    }
    const rawSafeRect = toWorldRect({
      x: round2((sLeft - pan.x) / zoom),
      y: round2((sTop - pan.y) / zoom),
      width: Math.max(0.01, round2((sRight - sLeft) / zoom)),
      height: Math.max(0.01, round2((sBottom - sTop) / zoom)),
    });
    viewportWorldSafeRect = rawSafeRect && rawSafeRect.width > 0 && rawSafeRect.height > 0 ? rawSafeRect : null;
  }

  const collapsedFrameBoxes = normalizedFrames
    .filter(frame => frame.collapsed === true)
    .map(frame => frame.reservedRect || frame.rect);
  const boardBounds = (normalizedCards.length || collapsedFrameBoxes.length)
    ? unionRect([...normalizedCards.map(card => card.footprint), ...collapsedFrameBoxes])
    : null;
  const dominantAxis = inferDominantAxis(normalizedCards, normalizedConnectors);

  return {
    cards: normalizedCards,
    frames: normalizedFrames,
    connectors: normalizedConnectors,
    boardBounds,
    dominantAxis,
    flowVector: { dx: round2(flowDx), dy: round2(flowDy) },
    clusters,
    existingArtifacts,
    viewportWorldSafeRect,
    viewportWorldRect,
    camera: safeCamera,
    hudInsets: safeInsets,
  };
}

function isCanonicalPositiveRect(r) {
  return Boolean(
    r && typeof r === 'object'
    && finite(r.x, r.y, r.width, r.height)
    && r.width > 0 && r.height > 0
    && isSafeWorldRect(r)
  );
}

function ensureBoardTopography(topography) {
  if (
    topography && typeof topography === 'object'
    && Array.isArray(topography.cards)
    && Array.isArray(topography.clusters)
    && Array.isArray(topography.existingArtifacts)
    && topography.cards.every((c) => (
      c && typeof c === 'object'
      && typeof c.id === 'string' && c.id.length > 0
      && isCanonicalPositiveRect(c.rect)
      && isCanonicalPositiveRect(c.footprint)
    ))
    && (topography.frames == null || (Array.isArray(topography.frames) && topography.frames.every((f) => (
      f && typeof f === 'object'
      && typeof f.id === 'string' && f.id.length > 0
      && isCanonicalPositiveRect(f.rect)
      && Array.isArray(f.memberIds)
      && (f.collapsed !== true || f.reservedRect == null || isCanonicalPositiveRect(f.reservedRect))
    ))))
  ) {
    return topography;
  }
  return computeBoardTopography(topography && typeof topography === 'object' ? topography : {});
}

function findUpdateExistingCandidate(topo, intent, excludeSet) {
  const reqAnchors = cleanPlacementIdList(intent.anchorIds);
  const intentTitleTokens = tokenizePlacementText(intent.title);
  const intentTopicTokens = tokenizePlacementText(intent.topic);
  const intentAllTokens = [...new Set([...intentTitleTokens, ...intentTopicTokens])];
  const normIntentTopic = normPlacementText(intent.topic);
  const normIntentTitle = normPlacementText(intent.title);

  if (!reqAnchors.length && !intentAllTokens.length && !normIntentTopic && !normIntentTitle) return null;

  const matches = [];
  for (const artifact of topo.existingArtifacts) {
    const cid = artifact.cardId ?? artifact.id;
    if (!cid || excludeSet.has(cid)) continue;

    const artAnchors = cleanPlacementIdList(artifact.anchorIds);
    const anchorOverlap = tokenJaccard(reqAnchors, artAnchors);
    const exactAnchorMatch = reqAnchors.length > 0 && artAnchors.length > 0
      && reqAnchors.length === artAnchors.length && anchorOverlap >= 1 - PLACEMENT_EPS;
    const anchorsMatch = reqAnchors.length > 0 && artAnchors.length > 0 && (exactAnchorMatch || anchorOverlap >= 0.6);

    const artTitleTokens = Array.isArray(artifact.titleTokens) ? artifact.titleTokens : tokenizePlacementText(artifact.title);
    const artTopicTokens = Array.isArray(artifact.topicTokens) ? artifact.topicTokens : tokenizePlacementText(artifact.topic);
    const artAllTokens = Array.isArray(artifact.tokens) ? artifact.tokens : [...new Set([...artTitleTokens, ...artTopicTokens])];

    const allOverlap = tokenJaccard(intentAllTokens, artAllTokens);
    const topicOverlap = tokenJaccard(intentTopicTokens, artTopicTokens);
    const titleOverlap = tokenJaccard(intentTitleTokens, artTitleTokens);
    const textOverlap = Math.max(allOverlap, topicOverlap, titleOverlap);

    const normArtTopic = normPlacementText(artifact.topic);
    const rawTopicBag = (norm) => norm.split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');
    const artTopicBag = normArtTopic.length > 0 ? rawTopicBag(normArtTopic) : '';
    const intentTopicBag = normIntentTopic.length > 0 ? rawTopicBag(normIntentTopic) : '';
    const explicitTopicConflict = normIntentTopic.length > 0 && normArtTopic.length > 0
      && normArtTopic !== normIntentTopic && (!artTopicBag || artTopicBag !== intentTopicBag);

    const exactTopicMatch = normIntentTopic.length > 0 && normArtTopic === normIntentTopic;
    const exactTitleMatch = normIntentTitle.length > 0 && normPlacementText(artifact.title) === normIntentTitle;
    const effectiveTextScore = explicitTopicConflict
      ? 0
      : Math.max(textOverlap, exactTopicMatch || exactTitleMatch ? 1 : 0);
    const highTextOverlap = !explicitTopicConflict && effectiveTextScore >= 0.6;

    if (!anchorsMatch && !highTextOverlap) continue;

    let reason;
    let matchScore;
    let tier;
    if (anchorsMatch && highTextOverlap) {
      reason = 'topic-and-anchor-match';
      matchScore = round3(Math.min(1, 0.5 * anchorOverlap + 0.5 * effectiveTextScore));
      tier = 2;
    } else if (highTextOverlap) {
      reason = exactTopicMatch ? 'exact-topic-match' : 'topic-title-overlap';
      matchScore = round3(effectiveTextScore);
      tier = 1;
    } else {
      reason = 'same-anchors';
      matchScore = round3(anchorOverlap);
      tier = 0;
    }
    matches.push({ cardId: cid, reason, matchScore, tier, anchorsMatch, highTextOverlap, explicitTopicConflict });
  }

  if (!matches.length) return null;
  matches.sort((a, b) => Number(a.explicitTopicConflict) - Number(b.explicitTopicConflict)
    || b.tier - a.tier || b.matchScore - a.matchScore
    || (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0));
  return matches[0];
}

function resolveAnchorFlowDirection(anchorCardIds, anchorCluster, topo) {
  const anchorSet = new Set(anchorCardIds);
  let dx = 0;
  let dy = 0;
  let count = 0;
  for (const conn of topo.connectors || []) {
    if (!finite(conn.dx, conn.dy)) continue;
    if (anchorSet.has(conn.fromId) || anchorSet.has(conn.toId)) {
      if (conn.direction === 'forward') {
        dx += conn.dx;
        dy += conn.dy;
        count += 1;
      }
    }
  }
  if (count === 0 && topo.flowVector && (topo.flowVector.dx !== 0 || topo.flowVector.dy !== 0)) {
    dx = topo.flowVector.dx;
    dy = topo.flowVector.dy;
  }
  const axis = anchorCluster && anchorCluster.dominantAxis && anchorCluster.dominantAxis !== 'balanced'
    ? anchorCluster.dominantAxis
    : (topo.dominantAxis || 'balanced');

  if (Math.abs(dx) > Math.abs(dy) * 1.2 && Math.abs(dx) > 1) return dx >= 0 ? 'right' : 'left';
  if (Math.abs(dy) > Math.abs(dx) * 1.2 && Math.abs(dy) > 1) return dy >= 0 ? 'below' : 'above';
  if (axis === 'vertical') return 'below';
  if (axis === 'horizontal') return 'right';
  return 'right';
}

function strategyDirection(strategy, candRect, anchorRect) {
  if (strategy === 'beside-right' || strategy === 'cluster-flank-right') return 'right';
  if (strategy === 'below-aligned' || strategy === 'cluster-flank-below') return 'below';
  if (strategy === 'beside-left' || strategy === 'cluster-flank-left') return 'left';
  if (strategy === 'above-aligned' || strategy === 'cluster-flank-above') return 'above';
  const dx = (candRect.x + candRect.width / 2) - (anchorRect.x + anchorRect.width / 2);
  const dy = (candRect.y + candRect.height / 2) - (anchorRect.y + anchorRect.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
  return dy >= 0 ? 'below' : 'above';
}

function scoreContextualCandidate({
  strategy,
  rect,
  footprint,
  anchorRect,
  anchorFootprint,
  anchorFrameIds,
  frames,
  connectorSegments,
  dominantAxis,
  flowDir,
  relation,
  preferredSide,
  gap,
  preferViewportVisible,
  viewportWorldSafeRect,
  hudOverlapPx2,
  viewportFitRatio,
}) {
  const dir = strategyDirection(strategy, rect, anchorRect);
  const isImmediate = strategy === 'beside-right' || strategy === 'below-aligned'
    || strategy === 'beside-left' || strategy === 'above-aligned';
  const isClusterFlank = strategy.startsWith('cluster-flank-');

  // 1) Strategy + dominantAxis + relation alignment score
  let axisScore = 0;
  if (relation === 'explain-beside') {
    const table = { right: 36, below: 24, left: 20, above: 12 };
    axisScore = (table[dir] ?? 10) + (isImmediate ? 4 : isClusterFlank ? 0 : -12);
  } else if (relation === 'extend-flow') {
    const primary = flowDir;
    const secondary = (primary === 'right' || primary === 'left') ? 'below' : 'right';
    const opposite = primary === 'right' ? 'left' : primary === 'left' ? 'right' : primary === 'below' ? 'above' : 'below';
    if (dir === primary) axisScore = 38;
    else if (dir === secondary) axisScore = 22;
    else if (dir === opposite) axisScore = 10;
    else axisScore = 14;
    axisScore += isImmediate ? 4 : isClusterFlank ? 1 : -10;
  } else if (relation === 'annotate-near') {
    const table = { right: 32, below: 30, above: 26, left: 24 };
    axisScore = (table[dir] ?? 10) + (isImmediate ? 6 : isClusterFlank ? -2 : -14);
  } else {
    // 'auto' (and fallback)
    if (dominantAxis === 'vertical') {
      const table = { below: 34, right: 28, left: 18, above: 14 };
      axisScore = (table[dir] ?? 10) + (isImmediate ? 4 : isClusterFlank ? 0 : -12);
    } else if (dominantAxis === 'horizontal') {
      const table = { right: 36, below: 24, left: 18, above: 14 };
      axisScore = (table[dir] ?? 10) + (isImmediate ? 4 : isClusterFlank ? 0 : -12);
    } else {
      const table = { right: 34, below: 30, left: 20, above: 14 };
      axisScore = (table[dir] ?? 10) + (isImmediate ? 4 : isClusterFlank ? 0 : -12);
    }
  }

  // Honor explicit preferredSide hint when specified by caller.
  if (preferredSide && dir === preferredSide) axisScore += 18;

  // Clean visual edge alignment bonus (top-aligned horizontally or left-aligned vertically)
  if ((dir === 'right' || dir === 'left') && Math.abs(rect.y - anchorRect.y) <= 2) axisScore += 5;
  if ((dir === 'below' || dir === 'above') && Math.abs(rect.x - anchorRect.x) <= 2) axisScore += 5;

  // 2) Proximity to anchor cluster
  const edgeDist = rectEdgeDistance(footprint, anchorFootprint);
  const extraDist = Math.max(0, edgeDist - gap);
  const centerDist = Math.hypot(
    (rect.x + rect.width / 2) - (anchorRect.x + anchorRect.width / 2),
    (rect.y + rect.height / 2) - (anchorRect.y + anchorRect.height / 2),
  );
  let proximityScore = (32 / (1 + extraDist / 240)) + (8 / (1 + centerDist / 800));
  if (extraDist > 1200) proximityScore -= Math.min(20, (extraDist - 1200) / 120);

  // 3) Viewport safe fit & HUD avoidance
  let viewportScore = 0;
  if (viewportWorldSafeRect && viewportFitRatio !== null) {
    const fpArea = Math.max(1, footprint.width * footprint.height);
    const hudRatio = Math.min(1, hudOverlapPx2 / fpArea);
    if (preferViewportVisible) {
      const hudPenalty = hudOverlapPx2 > 0 ? (28 + hudRatio * 24) : 0;
      viewportScore = viewportFitRatio * 48 - hudPenalty;
    } else {
      viewportScore = viewportFitRatio * 2;
    }
  }

  // 4) Entity Frame cleanliness (never intrude into unrelated frames or straddle frame borders)
  let frameScore = 0;
  const fpArea = Math.max(1, footprint.width * footprint.height);
  for (const frame of frames) {
    const overlap = rectOverlapArea(footprint, frame.rect);
    const isAnchorFrame = anchorFrameIds.has(frame.id);
    if (overlap > 0) {
      const ratio = overlap / fpArea;
      if (!isAnchorFrame) {
        // Intruding into or straddling an unrelated Entity Frame
        frameScore -= 48 + 16 * ratio;
      } else if (ratio < 1 - 1e-3) {
        // Straddling the anchor's own Entity Frame border
        frameScore -= 28;
      } else {
        // Cleanly contained inside anchor's own Entity Frame
        frameScore += 2;
      }
    } else if (!isAnchorFrame && rectEdgeDistance(footprint, frame.rect) < gap * 0.5) {
      frameScore -= 3;
    }
  }

  // 5) Strong connector-crossing avoidance (crossing pockets lose cleanly to crossing-free pockets)
  let crossingPenalty = 0;
  for (const seg of connectorSegments) {
    if (segmentIntersectsRect(seg.x1, seg.y1, seg.x2, seg.y2, footprint)) {
      crossingPenalty += 28;
      if (crossingPenalty >= 84) break;
    }
  }

  return {
    edgeDist,
    score: round4(axisScore + proximityScore + viewportScore + frameScore - crossingPenalty),
  };
}

export function resolveContextualPlacement(topography, intent = {}) {
  const topo = ensureBoardTopography(topography);
  const warnings = [];
  const safeIntent = intent && typeof intent === 'object' ? intent : {};
  const relation = normalizePlacementRelation(safeIntent.relation);
  const preferredSide = normalizePreferredSide(safeIntent.preferredSide);
  const minGap = typeof safeIntent.minGap === 'number' && Number.isFinite(safeIntent.minGap) && safeIntent.minGap >= 0
    ? Math.min(MAX_PLACEMENT_GAP_PX, safeIntent.minGap)
    : CONTEXTUAL_PLACEMENT_GAP_PX;
  const preferViewportVisible = safeIntent.preferViewportVisible !== false;
  const kind = typeof safeIntent.kind === 'string' && safeIntent.kind.trim() ? safeIntent.kind.trim().toLowerCase() : null;
  const chromeless = typeof safeIntent.chromeless === 'boolean' ? safeIntent.chromeless : kind === 'artboard';
  const topoZoom = normalizeCamera(topo?.camera).zoom;
  const newChromeTop = effectiveChromeTop(chromeless, topoZoom);
  const excludeSet = new Set(cleanPlacementIdList(safeIntent.excludeCardIds));

  let width = safeIntent.size?.width;
  let height = safeIntent.size?.height;
  if (!(typeof width === 'number' && Number.isFinite(width) && width > 0 && typeof height === 'number' && Number.isFinite(height) && height > 0)) {
    width = PLACEMENT_DEFAULT_SIZE.width;
    height = PLACEMENT_DEFAULT_SIZE.height;
    warnings.push('invalid-size-defaulted');
  } else if (width > MAX_PLACEMENT_SIZE_PX || height > MAX_PLACEMENT_SIZE_PX) {
    width = Math.min(MAX_PLACEMENT_SIZE_PX, width);
    height = Math.min(MAX_PLACEMENT_SIZE_PX, height);
    warnings.push('oversized-size-clamped');
  }
  width = Math.max(1, Math.round(width));
  height = Math.max(1, Math.round(height));

  const cardById = new Map(topo.cards.map(card => [card.id, card]));
  const frameById = new Map((topo.frames || []).map(frame => [frame.id, frame]));
  // Collapsed Entity Frames hide their member cards in the live DOM, so treat their reserved
  // bounds (union of collapsed pill + expanded bounds) as hard 0px² obstacles. Placing beside a
  // collapsed frame then guarantees 0px² overlap both while collapsed AND after expanding back.
  const collapsedFrameObstacles = (topo.frames || [])
    .filter(frame => frame.collapsed === true && !excludeSet.has(frame.id))
    .map(frame => {
      const box = plainRect(frame.reservedRect || frame.rect);
      return {
        id: frame.id,
        isFrame: true,
        rect: box,
        footprint: box,
      };
    });
  const obstacles = [
    ...topo.cards.filter(card => !excludeSet.has(card.id)),
    ...collapsedFrameObstacles,
  ];

  // Resolve requested anchorIds (cards AND Entity Frame IDs, preserving order, noting missing IDs).
  const requestedAnchors = cleanPlacementIdList(safeIntent.anchorIds);
  const foundAnchorCards = [];
  const foundAnchorFrames = [];
  let resolvedRequestedCount = 0;
  for (const id of requestedAnchors) {
    const card = cardById.get(id);
    if (card) {
      foundAnchorCards.push(card);
      resolvedRequestedCount += 1;
      continue;
    }
    const frame = frameById.get(id);
    if (frame) {
      foundAnchorFrames.push(frame);
      resolvedRequestedCount += 1;
    }
  }
  if (requestedAnchors.length > 0 && resolvedRequestedCount < requestedAnchors.length) {
    warnings.push(resolvedRequestedCount === 0 ? 'anchors-not-found' : 'some-anchors-not-found');
  }

  // Step A: Anti-Duplication / Update-In-Place Check
  const hasExplicitUpdateId = typeof safeIntent.updateExistingCandidate === 'string'
    && safeIntent.updateExistingCandidate.length > 0;
  const explicitUpdateId = cleanPlacementId(safeIntent.updateExistingCandidate);
  let updateMatch = null;
  if (relation !== 'extend-flow') {
    if (hasExplicitUpdateId) {
      if (explicitUpdateId && !excludeSet.has(explicitUpdateId) && cardById.has(explicitUpdateId)) {
        updateMatch = {
          cardId: explicitUpdateId,
          reason: 'explicit-update-candidate',
          matchScore: 1,
          tier: 3,
          anchorsMatch: true,
          highTextOverlap: true,
          explicitTopicConflict: false,
        };
      }
    } else {
      updateMatch = findUpdateExistingCandidate(topo, safeIntent, excludeSet);
    }
  }
  const updateExistingCandidate = updateMatch
    ? { cardId: updateMatch.cardId, reason: updateMatch.reason, matchScore: updateMatch.matchScore }
    : null;

  const shouldUpdateInPlace = Boolean(updateMatch)
    && (relation === 'update-existing'
      ? !updateMatch.explicitTopicConflict
      : (updateMatch.anchorsMatch && updateMatch.highTextOverlap));

  if (shouldUpdateInPlace) {
    const matchedCard = cardById.get(updateMatch.cardId);
    const matchedArtifact = topo.existingArtifacts.find(a => (a.cardId ?? a.id) === updateMatch.cardId) || null;
    if (matchedCard) {
      const geometry = plainRect(matchedCard.rect);
      const otherObstacles = obstacles.filter(card => card.id !== matchedCard.id);
      const overlapPx2 = totalObstacleOverlapPx2(matchedCard.footprint, otherObstacles);
      if (overlapPx2 > 0) warnings.push('existing-artifact-has-overlap');
      const viewportFitRatio = computeViewportFitRatio(matchedCard.footprint, topo.viewportWorldSafeRect);
      const hudOverlapPx2 = computeHudOverlapPx2(matchedCard.footprint, topo);
      const anchorIdsResolved = foundAnchorCards.length
        ? foundAnchorCards.map(c => c.id)
        : cleanPlacementIdList(matchedArtifact?.anchorIds ?? matchedCard.anchorIds).filter(id => cardById.has(id));
      return {
        action: 'update-existing',
        strategy: 'update-existing',
        geometry,
        overlapPx2,
        viewportFitRatio,
        anchorIdsResolved,
        candidates: [{
          strategy: 'update-existing',
          geometry: plainRect(geometry),
          overlapPx2,
          viewportFitRatio,
          hudOverlapPx2,
          distanceToAnchor: 0,
          score: 1000,
        }],
        updateExistingCandidate,
        warnings,
      };
    }
  } else if (relation === 'update-existing') {
    warnings.push('no-matching-artifact-for-update');
  }

  // Step B: Anchor Cluster Resolution
  // Subcase: Empty board (or all existing cards & collapsed frames excluded)
  if (obstacles.length === 0 && foundAnchorCards.length === 0 && foundAnchorFrames.length === 0) {
    const safeRect = topo.viewportWorldSafeRect ? toWorldRect(topo.viewportWorldSafeRect) : null;
    let geometry;
    let strategy;
    if (safeRect) {
      const fpHeight = height + newChromeTop;
      const x = safeRect.width >= width
        ? Math.round(safeRect.x + (safeRect.width - width) / 2)
        : Math.round(safeRect.x);
      const fpTop = safeRect.height >= fpHeight
        ? Math.round(safeRect.y + (safeRect.height - fpHeight) / 2)
        : Math.round(safeRect.y);
      geometry = { x, y: fpTop + newChromeTop, width, height };
      strategy = 'empty-board-center';
    } else {
      geometry = { x: DEFAULT_HUD_SAFE_INSETS.left, y: DEFAULT_HUD_SAFE_INSETS.top + newChromeTop, width, height };
      strategy = 'empty-board-origin';
    }
    const fp = footprintOfRect(geometry, chromeless, topoZoom);
    const viewportFitRatio = computeViewportFitRatio(fp, safeRect);
    const hudOverlapPx2 = computeHudOverlapPx2(fp, topo);
    if (hudOverlapPx2 > 0) warnings.push('target-exceeds-safe-viewport');
    return {
      action: 'place',
      strategy,
      geometry,
      overlapPx2: 0,
      viewportFitRatio,
      anchorIdsResolved: [],
      candidates: [{
        strategy,
        geometry: plainRect(geometry),
        overlapPx2: 0,
        viewportFitRatio,
        hudOverlapPx2,
        distanceToAnchor: 0,
        score: hudOverlapPx2 > 0 ? Math.max(40, round2(100 - Math.min(50, hudOverlapPx2 / 1000))) : 100,
      }],
      updateExistingCandidate,
      warnings,
    };
  }

  let anchorCards = [...foundAnchorCards];
  const anchorFrames = [...foundAnchorFrames];
  let primaryCluster = null;
  if (anchorCards.length > 0 || anchorFrames.length > 0) {
    const anchorSetInit = new Set(anchorCards.map(c => c.id));
    const anchorFrameIdInit = new Set(anchorFrames.map(f => f.id));
    primaryCluster = topo.clusters.find(
      cl => cl.cardIds.some(id => anchorSetInit.has(id)) || cl.frameIds.some(fid => anchorFrameIdInit.has(fid)),
    ) || null;
  } else {
    // Fallback to active / viewport-closest / primary cluster (ignoring fully excluded clusters)
    const safeRect = topo.viewportWorldSafeRect ? toWorldRect(topo.viewportWorldSafeRect) : null;
    const activeClusters = topo.clusters.filter(cl => cl.cardIds.some(id => !excludeSet.has(id)));
    const rankedClusters = [...activeClusters].sort((a, b) => {
      if (a.hasActiveCard !== b.hasActiveCard) return a.hasActiveCard ? -1 : 1;
      if (safeRect) {
        const aOv = rectOverlapArea(a.bounds, safeRect);
        const bOv = rectOverlapArea(b.bounds, safeRect);
        if (Math.abs(aOv - bOv) > 1) return bOv - aOv;
        const scx = safeRect.x + safeRect.width / 2;
        const scy = safeRect.y + safeRect.height / 2;
        const aDist = Math.hypot((a.bounds.x + a.bounds.width / 2) - scx, (a.bounds.y + a.bounds.height / 2) - scy);
        const bDist = Math.hypot((b.bounds.x + b.bounds.width / 2) - scx, (b.bounds.y + b.bounds.height / 2) - scy);
        if (Math.abs(aDist - bDist) > 1) return aDist - bDist;
      }
      return b.cardIds.length - a.cardIds.length || a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x;
    });
    primaryCluster = rankedClusters[0] || null;
    anchorCards = primaryCluster
      ? primaryCluster.cardIds.filter(id => !excludeSet.has(id)).map(id => cardById.get(id)).filter(Boolean)
      : obstacles;
  }

  const anchorIdsResolved = [
    ...anchorCards.map(c => c.id),
    ...anchorFrames.map(f => f.id).filter(fid => !anchorCards.some(c => c.id === fid)),
  ];
  const anchorFrameBoxes = anchorFrames.map(f => plainRect(f.reservedRect || f.rect));
  const anchorRect = unionRect([...anchorCards.map(c => c.rect), ...anchorFrameBoxes]);
  const anchorFootprint = unionRect([...anchorCards.map(c => c.footprint), ...anchorFrameBoxes]);
  if (!anchorRect || !anchorFootprint) {
    const geometry = { x: DEFAULT_HUD_SAFE_INSETS.left, y: DEFAULT_HUD_SAFE_INSETS.top + newChromeTop, width, height };
    const fp = footprintOfRect(geometry, chromeless, topoZoom);
    const fallbackSafe = topo.viewportWorldSafeRect ? toWorldRect(topo.viewportWorldSafeRect) : null;
    const viewportFitRatio = computeViewportFitRatio(fp, fallbackSafe);
    const hudOverlapPx2 = computeHudOverlapPx2(fp, topo);
    warnings.push('anchor-bounds-unavailable');
    return {
      action: 'place',
      strategy: 'empty-board-origin',
      geometry,
      overlapPx2: 0,
      viewportFitRatio,
      anchorIdsResolved: [],
      candidates: [{
        strategy: 'empty-board-origin',
        geometry: plainRect(geometry),
        overlapPx2: 0,
        viewportFitRatio,
        hudOverlapPx2,
        distanceToAnchor: 0,
        score: 100,
      }],
      updateExistingCandidate,
      warnings,
    };
  }

  // Collect enclosing clusters and Entity Frames for anchor cards/frames
  const anchorSet = new Set(anchorIdsResolved);
  const anchorFrameIds = new Set(anchorFrames.map(f => f.id));
  for (const frame of topo.frames || []) {
    if (frame.memberIds.some(id => anchorSet.has(id))) anchorFrameIds.add(frame.id);
  }
  const anchorClusters = topo.clusters.filter(
    cl => cl.cardIds.some(id => anchorSet.has(id)) || cl.frameIds.some(fid => anchorFrameIds.has(fid)),
  );
  const anchorFrameRects = (topo.frames || [])
    .filter(frame => anchorFrameIds.has(frame.id))
    .map(frame => frame.reservedRect || frame.rect);
  const flankBox = unionRect([
    anchorFootprint,
    ...anchorClusters.map(cl => cl.frameBounds || cl.bounds),
    ...anchorFrameRects,
  ]) || anchorFootprint;

  // Precompute connector segments for crossing check
  const connectorSegments = [];
  for (const conn of topo.connectors || []) {
    const fromCard = cardById.get(conn.fromId);
    const toCard = cardById.get(conn.toId);
    if (!fromCard || !toCard) continue;
    connectorSegments.push({
      x1: fromCard.rect.x + fromCard.rect.width / 2,
      y1: fromCard.rect.y + fromCard.rect.height / 2,
      x2: toCard.rect.x + toCard.rect.width / 2,
      y2: toCard.rect.y + toCard.rect.height / 2,
    });
  }

  const safeRect = topo.viewportWorldSafeRect ? toWorldRect(topo.viewportWorldSafeRect) : null;
  const vpWorldRect = safeRect ? resolveViewportWorldRect(topo, safeRect) : null;
  const flowDir = resolveAnchorFlowDirection(anchorIdsResolved, primaryCluster, topo);
  const dominantAxis = primaryCluster && primaryCluster.dominantAxis && primaryCluster.dominantAxis !== 'balanced'
    ? primaryCluster.dominantAxis : (topo.dominantAxis || 'balanced');

  // Step C: Candidate Pocket Generation
  const rawCandidates = [];
  const seenCoords = new Map();
  const addCandidate = (strategy, rawX, rawY) => {
    if (!finite(rawX, rawY)) return;
    const x = Math.round(rawX);
    const y = Math.round(rawY);
    const key = `${x},${y}`;
    const existing = seenCoords.get(key);
    if (existing !== undefined) {
      // Keep higher-priority semantic strategy label at identical coordinates
      const curRank = STRATEGY_ORDER.indexOf(rawCandidates[existing].strategy);
      const nextRank = STRATEGY_ORDER.indexOf(strategy);
      if (nextRank >= 0 && (curRank < 0 || nextRank < curRank)) rawCandidates[existing].strategy = strategy;
      return;
    }
    seenCoords.set(key, rawCandidates.length);
    rawCandidates.push({ strategy, x, y });
  };

  const clampYIntoSafe = y => {
    if (!safeRect) return null;
    const minY = Math.ceil(safeRect.y + newChromeTop);
    const maxY = Math.floor(bottom(safeRect) - height);
    if (maxY < minY) return minY;
    return Math.min(maxY, Math.max(minY, Math.round(y)));
  };
  const clampXIntoSafe = x => {
    if (!safeRect) return null;
    const minX = Math.ceil(safeRect.x);
    const maxX = Math.floor(right(safeRect) - width);
    if (maxX < minX) return minX;
    return Math.min(maxX, Math.max(minX, Math.round(x)));
  };

  const anchorYs = [...new Set([
    Math.round(anchorRect.y),
    Math.round(anchorRect.y + (anchorRect.height - height) / 2),
    Math.round(bottom(anchorRect) - height),
    ...anchorCards.map(c => Math.round(c.rect.y)),
  ])];
  const anchorXs = [...new Set([
    Math.round(anchorRect.x),
    Math.round(anchorRect.x + (anchorRect.width - width) / 2),
    Math.round(right(anchorRect) - width),
    ...anchorCards.map(c => Math.round(c.rect.x)),
  ])];

  // 1) beside-right
  const rightX = Math.ceil(right(anchorRect) + minGap);
  for (const y of anchorYs) addCandidate('beside-right', rightX, y);
  const safeRightY = clampYIntoSafe(anchorRect.y);
  if (safeRightY !== null) addCandidate('beside-right', rightX, safeRightY);
  if (vpWorldRect && rightX < right(vpWorldRect) && rightX + width > right(safeRect)) {
    const hudClearRightX = Math.max(rightX, Math.ceil(right(vpWorldRect) + 1));
    for (const y of anchorYs) addCandidate('beside-right', hudClearRightX, y);
    if (safeRightY !== null) addCandidate('beside-right', hudClearRightX, safeRightY);
  }
  for (const obs of obstacles) {
    if (rightX < right(obs.footprint) + minGap && rightX + width > obs.footprint.x - minGap) {
      const belowObsY = Math.ceil(bottom(obs.footprint) + minGap + newChromeTop);
      const aboveObsY = Math.floor(obs.footprint.y - minGap - height);
      if (belowObsY < bottom(anchorRect) + minGap && belowObsY + height > anchorRect.y) {
        addCandidate('beside-right', rightX, belowObsY);
        const clampedBelow = clampYIntoSafe(belowObsY);
        if (clampedBelow !== null) addCandidate('beside-right', rightX, clampedBelow);
      }
      if (aboveObsY < bottom(anchorRect) && aboveObsY + height > anchorRect.y - minGap) {
        addCandidate('beside-right', rightX, aboveObsY);
        const clampedAbove = clampYIntoSafe(aboveObsY);
        if (clampedAbove !== null) addCandidate('beside-right', rightX, clampedAbove);
      }
    }
  }

  // 2) below-aligned
  const belowY = Math.ceil(bottom(anchorRect) + minGap + newChromeTop);
  for (const x of anchorXs) addCandidate('below-aligned', x, belowY);
  const safeBelowX = clampXIntoSafe(anchorRect.x);
  if (safeBelowX !== null) addCandidate('below-aligned', safeBelowX, belowY);
  if (vpWorldRect && belowY - newChromeTop < bottom(vpWorldRect) && belowY + height > bottom(safeRect)) {
    const hudClearBelowY = Math.max(belowY, Math.ceil(bottom(vpWorldRect) + newChromeTop + 1));
    for (const x of anchorXs) addCandidate('below-aligned', x, hudClearBelowY);
    if (safeBelowX !== null) addCandidate('below-aligned', safeBelowX, hudClearBelowY);
  }
  for (const obs of obstacles) {
    if (belowY - newChromeTop < bottom(obs.footprint) + minGap && belowY + height > obs.footprint.y - minGap) {
      const rightObsX = Math.ceil(right(obs.footprint) + minGap);
      const leftObsX = Math.floor(obs.footprint.x - minGap - width);
      if (rightObsX < right(anchorRect) + minGap && rightObsX + width > anchorRect.x) {
        addCandidate('below-aligned', rightObsX, belowY);
        const clampedRight = clampXIntoSafe(rightObsX);
        if (clampedRight !== null) addCandidate('below-aligned', clampedRight, belowY);
      }
      if (leftObsX < right(anchorRect) && leftObsX + width > anchorRect.x - minGap) {
        addCandidate('below-aligned', leftObsX, belowY);
        const clampedLeft = clampXIntoSafe(leftObsX);
        if (clampedLeft !== null) addCandidate('below-aligned', clampedLeft, belowY);
      }
    }
  }

  // 3) beside-left
  const leftX = Math.floor(anchorRect.x - minGap - width);
  for (const y of anchorYs) addCandidate('beside-left', leftX, y);
  const safeLeftY = clampYIntoSafe(anchorRect.y);
  if (safeLeftY !== null) addCandidate('beside-left', leftX, safeLeftY);
  if (vpWorldRect && leftX + width > vpWorldRect.x && leftX < safeRect.x) {
    const hudClearLeftX = Math.min(leftX, Math.floor(vpWorldRect.x - width - 1));
    for (const y of anchorYs) addCandidate('beside-left', hudClearLeftX, y);
    if (safeLeftY !== null) addCandidate('beside-left', hudClearLeftX, safeLeftY);
  }
  for (const obs of obstacles) {
    if (leftX < right(obs.footprint) + minGap && leftX + width > obs.footprint.x - minGap) {
      const belowObsY = Math.ceil(bottom(obs.footprint) + minGap + newChromeTop);
      const aboveObsY = Math.floor(obs.footprint.y - minGap - height);
      if (belowObsY < bottom(anchorRect) + minGap && belowObsY + height > anchorRect.y) {
        addCandidate('beside-left', leftX, belowObsY);
        const clampedBelow = clampYIntoSafe(belowObsY);
        if (clampedBelow !== null) addCandidate('beside-left', leftX, clampedBelow);
      }
      if (aboveObsY < bottom(anchorRect) && aboveObsY + height > anchorRect.y - minGap) {
        addCandidate('beside-left', leftX, aboveObsY);
        const clampedAbove = clampYIntoSafe(aboveObsY);
        if (clampedAbove !== null) addCandidate('beside-left', leftX, clampedAbove);
      }
    }
  }

  // 4) above-aligned
  const aboveY = Math.floor(anchorFootprint.y - minGap - height);
  for (const x of anchorXs) addCandidate('above-aligned', x, aboveY);
  const safeAboveX = clampXIntoSafe(anchorRect.x);
  if (safeAboveX !== null) addCandidate('above-aligned', safeAboveX, aboveY);
  if (vpWorldRect && aboveY + height > vpWorldRect.y && aboveY - newChromeTop < safeRect.y) {
    const hudClearAboveY = Math.min(aboveY, Math.floor(vpWorldRect.y - height - 1));
    for (const x of anchorXs) addCandidate('above-aligned', x, hudClearAboveY);
    if (safeAboveX !== null) addCandidate('above-aligned', safeAboveX, hudClearAboveY);
  }
  for (const obs of obstacles) {
    if (aboveY - newChromeTop < bottom(obs.footprint) + minGap && aboveY + height > obs.footprint.y - minGap) {
      const rightObsX = Math.ceil(right(obs.footprint) + minGap);
      const leftObsX = Math.floor(obs.footprint.x - minGap - width);
      if (rightObsX < right(anchorRect) + minGap && rightObsX + width > anchorRect.x) addCandidate('above-aligned', rightObsX, aboveY);
      if (leftObsX < right(anchorRect) && leftObsX + width > anchorRect.x - minGap) addCandidate('above-aligned', leftObsX, aboveY);
    }
  }

  // 5) cluster-flank-right / cluster-flank-below / cluster-flank-left / cluster-flank-above
  const flankRightX = Math.ceil(right(flankBox) + minGap);
  const flankBelowY = Math.ceil(bottom(flankBox) + minGap + newChromeTop);
  const flankLeftX = Math.floor(flankBox.x - minGap - width);
  const flankAboveY = Math.floor(flankBox.y - minGap - height);
  const flankTopY = Math.round(flankBox.y + newChromeTop);

  for (const y of [...anchorYs, flankTopY, safeRightY].filter(v => v !== null)) {
    addCandidate('cluster-flank-right', flankRightX, y);
    addCandidate('cluster-flank-left', flankLeftX, y);
  }
  for (const x of [...anchorXs, Math.round(flankBox.x), Math.round(flankBox.x + (flankBox.width - width) / 2), safeBelowX].filter(v => v !== null)) {
    addCandidate('cluster-flank-below', x, flankBelowY);
    addCandidate('cluster-flank-above', x, flankAboveY);
  }

  const unrelatedFrames = (topo.frames || []).filter(frame => !anchorFrameIds.has(frame.id));

  // Evaluate contextual candidates first; run spiral-open-pocket when needed to ensure >= 5 strong pockets.
  const evaluatePool = (pool) => {
    const valid = [];
    for (const item of pool) {
      const rect = { x: item.x, y: item.y, width, height };
      const footprint = footprintOfRect(rect, chromeless, topoZoom);
      const overlapPx2 = totalObstacleOverlapPx2(footprint, obstacles);
      if (overlapPx2 > 0) continue;
      const frameClean = unrelatedFrames.length === 0
        || unrelatedFrames.every(frame => rectOverlapArea(footprint, frame.rect) === 0);
      const gapClear = hasMinGapClearance(footprint, obstacles, minGap);
      const comfortGapThreshold = Math.min(minGap, Math.max(32, Math.ceil(minGap * 0.75)));
      const comfortableGap = gapClear || hasMinGapClearance(footprint, obstacles, comfortGapThreshold);
      const viewportFitRatio = computeViewportFitRatio(footprint, safeRect);
      const hudOverlapPx2 = computeHudOverlapPx2(footprint, topo);
      const { edgeDist, score } = scoreContextualCandidate({
        strategy: item.strategy,
        rect,
        footprint,
        anchorRect,
        anchorFootprint,
        anchorFrameIds,
        frames: topo.frames || [],
        connectorSegments,
        dominantAxis,
        flowDir,
        relation,
        preferredSide,
        gap: minGap,
        preferViewportVisible,
        viewportWorldSafeRect: safeRect,
        hudOverlapPx2,
        viewportFitRatio,
      });
      valid.push({
        strategy: item.strategy,
        geometry: rect,
        overlapPx2: 0,
        frameClean,
        gapClear,
        comfortableGap,
        viewportFitRatio,
        hudOverlapPx2,
        distanceToAnchor: round2(edgeDist),
        score: round2(score + (gapClear ? 10 : comfortableGap ? 4 : 0)),
      });
    }
    return valid;
  };

  let evaluated = evaluatePool(rawCandidates);
  const gapClearInitial = evaluated.filter(c => c.gapClear && c.frameClean);
  const clearCount = gapClearInitial.length;
  const hasViewportClean = !preferViewportVisible || !safeRect
    || gapClearInitial.some(c => c.viewportFitRatio >= 1 - 1e-3 && c.hudOverlapPx2 === 0);
  const hasFrameClean = unrelatedFrames.length === 0 || gapClearInitial.length > 0;

  // 6) spiral-open-pocket (guaranteed 0px² fallback when immediate pockets are tight, offscreen, or frame-blocked)
  if (clearCount < 5 || !hasViewportClean || !hasFrameClean) {
    const spiralPool = [];
    const addSpiral = (rawX, rawY) => {
      if (!finite(rawX, rawY)) return;
      const x = Math.round(rawX);
      const y = Math.round(rawY);
      const key = `${x},${y}`;
      if (seenCoords.has(key)) return;
      seenCoords.set(key, -1);
      spiralPool.push({ strategy: 'spiral-open-pocket', x, y });
    };

    // 6a) Obstacle & unrelated-frame boundary aligned pockets (sorted closest to anchor)
    const nearbyBoxes = [
      ...obstacles.map(o => o.footprint),
      ...(topo.frames || []).map(f => f.rect),
    ].sort((a, b) => rectEdgeDistance(a, anchorFootprint) - rectEdgeDistance(b, anchorFootprint)).slice(0, 28);

    for (const box of nearbyBoxes) {
      const bxR = Math.ceil(right(box) + minGap);
      const bxL = Math.floor(box.x - minGap - width);
      const byB = Math.ceil(bottom(box) + minGap + newChromeTop);
      const byT = Math.floor(box.y - minGap - height);
      addSpiral(bxR, anchorRect.y);
      addSpiral(bxR, box.y + newChromeTop);
      addSpiral(bxL, anchorRect.y);
      addSpiral(bxL, box.y + newChromeTop);
      addSpiral(anchorRect.x, byB);
      addSpiral(box.x, byB);
      addSpiral(anchorRect.x, byT);
      addSpiral(box.x, byT);
      if (safeRect) {
        addSpiral(bxR, clampYIntoSafe(anchorRect.y));
        addSpiral(bxR, clampYIntoSafe(box.y + newChromeTop));
        addSpiral(bxL, clampYIntoSafe(anchorRect.y));
        addSpiral(bxL, clampYIntoSafe(box.y + newChromeTop));
        addSpiral(clampXIntoSafe(anchorRect.x), byB);
        addSpiral(clampXIntoSafe(box.x), byB);
        addSpiral(clampXIntoSafe(anchorRect.x), byT);
        addSpiral(clampXIntoSafe(box.x), byT);
      }
    }

    // 6b) Deterministic concentric spiral rings around anchor
    const stepX = Math.max(48, Math.round((width + minGap) * 0.5));
    const stepY = Math.max(48, Math.round((height + newChromeTop + minGap) * 0.5));
    let foundSpiralClear = 0;
    let foundSpiralViewportClear = 0;
    for (let ring = 1; ring <= 20; ring += 1) {
      const ringCandidates = [];
      const pushRing = (gx, gy) => {
        const x = Math.round(anchorRect.x + gx * stepX);
        const y = Math.round(anchorRect.y + gy * stepY);
        const key = `${x},${y}`;
        if (seenCoords.has(key)) return;
        seenCoords.set(key, -1);
        ringCandidates.push({ strategy: 'spiral-open-pocket', x, y });
      };
      // Deterministic reading order: right flank, bottom flank, left flank, top flank
      for (let gy = -ring; gy <= ring; gy += 1) pushRing(ring, gy);
      for (let gx = ring - 1; gx >= -ring; gx -= 1) pushRing(gx, ring);
      for (let gy = ring - 1; gy >= -ring; gy -= 1) pushRing(-ring, gy);
      for (let gx = -ring + 1; gx <= ring - 1; gx += 1) pushRing(gx, -ring);

      for (const item of ringCandidates) {
        const rect = { x: item.x, y: item.y, width, height };
        const fp = footprintOfRect(rect, chromeless, topoZoom);
        const ringFrameClean = unrelatedFrames.length === 0
          || unrelatedFrames.every(frame => rectOverlapArea(fp, frame.rect) === 0);
        if (ringFrameClean && totalObstacleOverlapPx2(fp, obstacles) === 0 && hasMinGapClearance(fp, obstacles, minGap)) {
          foundSpiralClear += 1;
          if (preferViewportVisible && safeRect && computeViewportFitRatio(fp, safeRect) >= 0.99 && computeHudOverlapPx2(fp, topo) === 0) {
            foundSpiralViewportClear += 1;
          }
        }
        spiralPool.push(item);
      }
      if (foundSpiralClear >= 8 && (!preferViewportVisible || !safeRect || foundSpiralViewportClear >= 2 || ring >= 6)) break;
    }

    // 6c) Mathematically guaranteed exterior flanks of total board + frame bounds (plus HUD-clear viewport flanks)
    const totalBounds = unionRect([
      ...obstacles.map(o => o.footprint),
      ...(topo.frames || []).map(f => f.rect),
    ]);
    if (totalBounds) {
      const extRightX = Math.ceil(right(totalBounds) + minGap);
      const extLeftX = Math.floor(totalBounds.x - minGap - width);
      const extBelowY = Math.ceil(bottom(totalBounds) + minGap + newChromeTop);
      const extAboveY = Math.floor(totalBounds.y - minGap - height);
      addSpiral(extRightX, anchorRect.y);
      addSpiral(anchorRect.x, extBelowY);
      addSpiral(extLeftX, anchorRect.y);
      addSpiral(anchorRect.x, extAboveY);
      if (safeRect) {
        addSpiral(extRightX, clampYIntoSafe(anchorRect.y));
        addSpiral(clampXIntoSafe(anchorRect.x), extBelowY);
        addSpiral(extLeftX, clampYIntoSafe(anchorRect.y));
        addSpiral(clampXIntoSafe(anchorRect.x), extAboveY);
      }
      if (vpWorldRect) {
        const hudClearRightX = Math.max(extRightX, Math.ceil(right(vpWorldRect) + 1));
        const hudClearLeftX = Math.min(extLeftX, Math.floor(vpWorldRect.x - width - 1));
        const hudClearBelowY = Math.max(extBelowY, Math.ceil(bottom(vpWorldRect) + newChromeTop + 1));
        const hudClearAboveY = Math.min(extAboveY, Math.floor(vpWorldRect.y - height - 1));
        addSpiral(hudClearRightX, anchorRect.y);
        addSpiral(anchorRect.x, hudClearBelowY);
        addSpiral(hudClearLeftX, anchorRect.y);
        addSpiral(anchorRect.x, hudClearAboveY);
        if (safeRect) {
          addSpiral(hudClearRightX, clampYIntoSafe(anchorRect.y));
          addSpiral(clampXIntoSafe(anchorRect.x), hudClearBelowY);
          addSpiral(hudClearLeftX, clampYIntoSafe(anchorRect.y));
          addSpiral(clampXIntoSafe(anchorRect.x), hudClearAboveY);
        }
      }
    }

    evaluated = evaluated.concat(evaluatePool(spiralPool));
  }

  // Never intrude into an unrelated Entity Frame when frame-clean 0px² candidates exist
  // (guaranteed by Step 6c exterior flanks). Then prefer full minGap + HUD-safe viewport tiers.
  const frameCleanEvaluated = evaluated.filter(c => c.frameClean);
  const candidateUniverse = frameCleanEvaluated.length > 0 ? frameCleanEvaluated : evaluated;
  const gapClearCandidates = candidateUniverse.filter(c => c.gapClear);
  let finalPool;
  if (preferViewportVisible && safeRect) {
    // Tier 1: 100% visible inside HUD-safe viewport with full minGap clearance.
    const visibleFullGap = gapClearCandidates.filter(c => c.hudOverlapPx2 === 0 && (c.viewportFitRatio ?? 0) >= 0.99);
    // Tier 2: 100% visible inside HUD-safe viewport with comfortable (>=24px) clearance (never kick a card off-screen when a clean in-viewport pocket exists!).
    const visibleComfortGap = candidateUniverse.filter(c => c.comfortableGap && c.hudOverlapPx2 === 0 && (c.viewportFitRatio ?? 0) >= 0.99);
    // Tier 3: HUD-clear exterior pocket with full minGap clearance (when viewport is packed solid).
    const hudClearFullGap = gapClearCandidates.filter(c => c.hudOverlapPx2 === 0);
    // Tier 4: any HUD-clear pocket.
    const hudClearAny = candidateUniverse.filter(c => c.hudOverlapPx2 === 0);
    finalPool = visibleFullGap.length > 0
      ? visibleFullGap
      : visibleComfortGap.length > 0
        ? visibleComfortGap
        : hudClearFullGap.length > 0
          ? hudClearFullGap
          : hudClearAny.length > 0
            ? hudClearAny
            : (gapClearCandidates.length > 0 ? gapClearCandidates : candidateUniverse);
  } else {
    finalPool = gapClearCandidates.length > 0 ? gapClearCandidates : candidateUniverse;
  }

  finalPool.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (preferViewportVisible && a.viewportFitRatio !== null && b.viewportFitRatio !== null && b.viewportFitRatio !== a.viewportFitRatio) {
      return b.viewportFitRatio - a.viewportFitRatio;
    }
    if (a.distanceToAnchor !== b.distanceToAnchor) return a.distanceToAnchor - b.distanceToAnchor;
    const sa = STRATEGY_ORDER.indexOf(a.strategy);
    const sb = STRATEGY_ORDER.indexOf(b.strategy);
    if (sa !== sb) return sa - sb;
    return a.geometry.y - b.geometry.y || a.geometry.x - b.geometry.x;
  });

  const top5Candidates = finalPool.slice(0, 5).map(({ gapClear: _gc, comfortableGap: _cg, frameClean: _fc, ...entry }) => entry);
  const best = top5Candidates[0] || {
    strategy: 'empty-board-origin',
    geometry: { x: DEFAULT_HUD_SAFE_INSETS.left, y: DEFAULT_HUD_SAFE_INSETS.top + newChromeTop, width, height },
    overlapPx2: 0,
    viewportFitRatio: computeViewportFitRatio(
      footprintOfRect({ x: DEFAULT_HUD_SAFE_INSETS.left, y: DEFAULT_HUD_SAFE_INSETS.top + newChromeTop, width, height }, chromeless, topoZoom),
      safeRect,
    ),
    hudOverlapPx2: computeHudOverlapPx2(
      footprintOfRect({ x: DEFAULT_HUD_SAFE_INSETS.left, y: DEFAULT_HUD_SAFE_INSETS.top + newChromeTop, width, height }, chromeless, topoZoom),
      topo,
    ),
    distanceToAnchor: 0,
    score: 0,
  };

  if (best && preferViewportVisible && best.viewportFitRatio !== null && best.viewportFitRatio < 1) {
    warnings.push('partial-or-offscreen-viewport-fit');
  }

  return {
    action: 'place',
    strategy: best.strategy,
    geometry: plainRect(best.geometry),
    overlapPx2: 0,
    viewportFitRatio: best.viewportFitRatio,
    anchorIdsResolved,
    candidates: top5Candidates,
    updateExistingCandidate,
    warnings,
  };
}

export function validateExplicitGeometry(topography, geometry, options = {}) {
  const {
    chromeless = false,
    excludeCardIds = [],
    minGap = CONTEXTUAL_PLACEMENT_GAP_PX,
  } = options && typeof options === 'object' ? options : {};
  const topo = ensureBoardTopography(topography);
  const rect = toWorldRect(geometry);
  if (!rect || !(rect.width > 0 && rect.height > 0)) {
    return { ok: false, collisions: [], hudOverlapPx2: 0, repairSuggestion: null };
  }
  const excludeSet = new Set(cleanPlacementIdList(excludeCardIds));
  const topoZoom = normalizeCamera(topo?.camera).zoom;
  const footprint = footprintOfRect(rect, Boolean(chromeless), topoZoom);
  const collisions = [];
  for (const card of topo.cards) {
    if (excludeSet.has(card.id)) continue;
    const overlap = rectOverlapArea(footprint, card.footprint);
    if (overlap > 0) collisions.push({ cardId: card.id, overlapPx2: round2(overlap) });
  }
  for (const frame of topo.frames || []) {
    if (frame.collapsed !== true || excludeSet.has(frame.id)) continue;
    const frameBox = frame.reservedRect || frame.rect;
    const overlap = rectOverlapArea(footprint, frameBox);
    if (overlap > 0) collisions.push({ cardId: frame.id, overlapPx2: round2(overlap) });
  }
  collisions.sort((a, b) => b.overlapPx2 - a.overlapPx2 || (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0));

  const hudOverlapPx2 = computeHudOverlapPx2(footprint, topo);
  const ok = collisions.length === 0 && hudOverlapPx2 === 0;
  if (ok) {
    return { ok: true, collisions: [], hudOverlapPx2: 0, repairSuggestion: null };
  }

  let repairAnchors = collisions.map(c => c.cardId);
  if (!repairAnchors.length && topo.cards.length > 0) {
    const nearest = [...topo.cards]
      .filter(card => !excludeSet.has(card.id))
      .sort((a, b) => rectEdgeDistance(footprint, a.footprint) - rectEdgeDistance(footprint, b.footprint))[0];
    if (nearest) repairAnchors = [nearest.id];
  }

  const repairSuggestion = resolveContextualPlacement(topo, {
    anchorIds: repairAnchors,
    relation: 'explain-beside',
    size: { width: rect.width, height: rect.height },
    minGap,
    preferViewportVisible: true,
    chromeless: Boolean(chromeless),
    excludeCardIds: [...excludeSet],
  });

  return { ok: false, collisions, hudOverlapPx2, repairSuggestion };
}

export const STORYLINE_LAYOUT_PATTERNS = Object.freeze([
  'row',
  'grid',
  'hub-and-spoke',
  'compare-pair',
  'swimlane',
  'hero-grid',
]);

function readLaneLookup(laneMap, id) {
  if (!laneMap || !id) return '';
  try {
    if (typeof laneMap.get === 'function') {
      const v = laneMap.get(id);
      return typeof v === 'string' ? v.trim() : (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
    }
    if (typeof laneMap === 'object' && Object.hasOwn(laneMap, id)) {
      const v = laneMap[id];
      return typeof v === 'string' ? v.trim() : (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
    }
  } catch {}
  return '';
}

function buildLocalStorylineFormation(normItems, pattern, safeGap, { heroPosition = 'top' } = {}) {
  const n = normItems.length;
  const placed = [];
  const editorialGap = Math.max(48, safeGap);

  if (pattern === 'row') {
    const maxChrome = normItems.reduce((m, it) => Math.max(m, it.chromeTop), 0);
    let cursorX = 0;
    for (const it of normItems) {
      placed.push({ item: it, x: Math.round(cursorX), y: Math.round(maxChrome), width: it.width, height: it.height });
      cursorX += it.width + safeGap;
    }
    return { placed, lanes: null };
  }

  if (pattern === 'grid') {
    const cols = normItems._cols;
    const rows = Math.ceil(n / cols);
    const colWidths = Array.from({ length: cols }, () => 0);
    const rowHeights = Array.from({ length: rows }, () => 0);
    const rowChromes = Array.from({ length: rows }, () => 0);
    for (let i = 0; i < n; i += 1) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      colWidths[c] = Math.max(colWidths[c], normItems[i].width);
      rowHeights[r] = Math.max(rowHeights[r], normItems[i].height);
      rowChromes[r] = Math.max(rowChromes[r], normItems[i].chromeTop);
    }
    const colX = [];
    let cx = 0;
    for (let c = 0; c < cols; c += 1) {
      colX.push(cx);
      cx += colWidths[c] + editorialGap;
    }
    const rowY = [];
    let cy = rowChromes[0] || 0;
    for (let r = 0; r < rows; r += 1) {
      if (r > 0) cy += rowHeights[r - 1] + editorialGap + rowChromes[r];
      rowY.push(cy);
    }
    for (let i = 0; i < n; i += 1) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      // Align row baselines and column tracks cleanly so rows never have ragged bottoms.
      placed.push({
        item: normItems[i],
        x: Math.round(colX[c]),
        y: Math.round(rowY[r]),
        width: Math.round(colWidths[c]),
        height: Math.round(rowHeights[r]),
      });
    }
    return { placed, lanes: null };
  }

  if (pattern === 'swimlane') {
    // Group cards by explicit chapter/lane/laneMap preserving first-seen order, or evenly into 2-3 horizontal lanes.
    const hasExplicitLane = normItems.some(it => Boolean(it.lane));
    const laneGroups = [];
    const laneIndex = new Map();
    if (hasExplicitLane) {
      for (const it of normItems) {
        const key = it.lane || '기본';
        let idx = laneIndex.get(key);
        if (idx === undefined) {
          idx = laneGroups.length;
          laneIndex.set(key, idx);
          laneGroups.push({ name: key, items: [] });
        }
        laneGroups[idx].items.push(it);
      }
    } else {
      const laneCount = n <= 1 ? 1 : (n <= 6 ? 2 : 3);
      const perLane = Math.ceil(n / laneCount);
      for (let l = 0; l < laneCount; l += 1) {
        const slice = normItems.slice(l * perLane, (l + 1) * perLane);
        if (slice.length > 0) laneGroups.push({ name: `Lane ${l + 1}`, items: slice });
      }
    }

    const maxCols = laneGroups.reduce((m, g) => Math.max(m, g.items.length), 1);
    const colWidths = Array.from({ length: maxCols }, () => 0);
    for (const g of laneGroups) {
      for (let c = 0; c < g.items.length; c += 1) {
        colWidths[c] = Math.max(colWidths[c], g.items[c].width);
      }
    }
    const colX = [];
    let cx = 0;
    for (let c = 0; c < maxCols; c += 1) {
      colX.push(cx);
      cx += colWidths[c] + editorialGap;
    }

    const lanesMeta = [];
    let cy = 0;
    for (let r = 0; r < laneGroups.length; r += 1) {
      const g = laneGroups[r];
      const laneH = g.items.reduce((m, it) => Math.max(m, it.height), 0);
      const laneChrome = g.items.reduce((m, it) => Math.max(m, it.chromeTop), 0);
      if (r === 0) cy = laneChrome;
      else cy += editorialGap + laneChrome;
      for (let c = 0; c < g.items.length; c += 1) {
        placed.push({
          item: g.items[c],
          x: Math.round(colX[c]),
          y: Math.round(cy),
          width: Math.round(colWidths[c]),
          height: Math.round(laneH),
        });
      }
      lanesMeta.push({
        name: g.name,
        y: Math.round(cy),
        height: Math.round(laneH),
        cardIds: g.items.map(it => it.id),
      });
      cy += laneH;
    }
    return { placed, lanes: lanesMeta };
  }

  if (pattern === 'hero-grid') {
    const hero = normItems[0];
    const sup = normItems.slice(1);
    if (sup.length === 0) {
      placed.push({ item: hero, x: 0, y: Math.round(hero.chromeTop), width: hero.width, height: hero.height });
      return { placed, lanes: null };
    }
    const isLeftHero = heroPosition === 'left';
    if (isLeftHero) {
      const supCols = normItems._explicitCols
        ? Math.min(normItems._explicitCols, sup.length)
        : (sup.length <= 2 ? 1 : 2);
      const supRows = Math.ceil(sup.length / supCols);
      const cellW = sup.reduce((m, it) => Math.max(m, it.width), 0);
      const rowHeights = Array.from({ length: supRows }, () => 0);
      const rowChromes = Array.from({ length: supRows }, () => 0);
      for (let i = 0; i < sup.length; i += 1) {
        const r = Math.floor(i / supCols);
        rowHeights[r] = Math.max(rowHeights[r], sup[i].height);
        rowChromes[r] = Math.max(rowChromes[r], sup[i].chromeTop);
      }
      const topChrome = Math.max(hero.chromeTop, rowChromes[0] || 0);
      let gridH = 0;
      const rowY = [];
      let curY = topChrome;
      for (let r = 0; r < supRows; r += 1) {
        if (r > 0) curY += rowHeights[r - 1] + editorialGap + rowChromes[r];
        rowY.push(curY);
      }
      gridH = (rowY[supRows - 1] + rowHeights[supRows - 1]) - topChrome;
      const heroH = Math.max(hero.height, gridH);
      placed.push({ item: hero, x: 0, y: Math.round(topChrome), width: hero.width, height: Math.round(heroH) });
      const gridStartX = hero.width + editorialGap;
      for (let i = 0; i < sup.length; i += 1) {
        const r = Math.floor(i / supCols);
        const c = i % supCols;
        placed.push({
          item: sup[i],
          x: Math.round(gridStartX + c * (cellW + editorialGap)),
          y: Math.round(rowY[r]),
          width: Math.round(cellW),
          height: Math.round(rowHeights[r]),
        });
      }
      return { placed, lanes: null };
    }

    // Default: wide Hero summary/diagram card on top + evenly height-normalized supporting grid below.
    const supCols = normItems._explicitCols
      ? Math.min(normItems._explicitCols, sup.length)
      : (sup.length <= 3 ? sup.length : (sup.length <= 6 ? Math.ceil(sup.length / 2) : 3));
    const supRows = Math.ceil(sup.length / supCols);
    const maxSupW = sup.reduce((m, it) => Math.max(m, it.width), 0);
    const baseGridW = supCols * maxSupW + (supCols - 1) * editorialGap;
    const heroW = Math.max(hero.width, baseGridW);
    const cellW = Math.round((heroW - (supCols - 1) * editorialGap) / supCols);
    const alignedHeroW = cellW * supCols + (supCols - 1) * editorialGap;

    const rowHeights = Array.from({ length: supRows }, () => 0);
    const rowChromes = Array.from({ length: supRows }, () => 0);
    for (let i = 0; i < sup.length; i += 1) {
      const r = Math.floor(i / supCols);
      rowHeights[r] = Math.max(rowHeights[r], sup[i].height);
      rowChromes[r] = Math.max(rowChromes[r], sup[i].chromeTop);
    }

    const heroY = Math.round(hero.chromeTop);
    placed.push({ item: hero, x: 0, y: heroY, width: alignedHeroW, height: hero.height });

    let curY = heroY + hero.height + editorialGap + (rowChromes[0] || 0);
    for (let r = 0; r < supRows; r += 1) {
      if (r > 0) curY += rowHeights[r - 1] + editorialGap + rowChromes[r];
      for (let c = 0; c < supCols; c += 1) {
        const idx = r * supCols + c;
        if (idx >= sup.length) break;
        placed.push({
          item: sup[idx],
          x: Math.round(c * (cellW + editorialGap)),
          y: Math.round(curY),
          width: cellW,
          height: Math.round(rowHeights[r]),
        });
      }
    }
    return { placed, lanes: null };
  }

  if (pattern === 'compare-pair') {
    let cursorY = 0;
    let firstPairW = 0;
    for (let i = 0; i < n; i += 2) {
      const leftItem = normItems[i];
      const rightItem = normItems[i + 1] || null;
      const pairChrome = Math.max(leftItem.chromeTop, rightItem ? rightItem.chromeTop : 0);
      if (i === 0) cursorY = pairChrome;
      else cursorY += safeGap + pairChrome;
      if (rightItem) {
        const pairW = leftItem.width + safeGap + rightItem.width;
        if (i === 0) firstPairW = pairW;
        placed.push({ item: leftItem, x: 0, y: Math.round(cursorY), width: leftItem.width, height: leftItem.height });
        placed.push({ item: rightItem, x: Math.round(leftItem.width + safeGap), y: Math.round(cursorY), width: rightItem.width, height: rightItem.height });
        cursorY += Math.max(leftItem.height, rightItem.height);
      } else {
        const centerX = firstPairW > leftItem.width ? Math.round((firstPairW - leftItem.width) / 2) : 0;
        placed.push({ item: leftItem, x: centerX, y: Math.round(cursorY), width: leftItem.width, height: leftItem.height });
        cursorY += leftItem.height;
      }
    }
    return { placed, lanes: null };
  }

  // 'hub-and-spoke': item 0 is hub at (0, 0).
  // <= 4 spokes use cardinal clockwise slots; > 4 spokes use a clean 3x3 perimeter ring in clockwise
  // reading order (12:00 -> 1:30 -> 3:00 -> 4:30 -> 6:00 -> 7:30 -> 9:00 -> 10:30) with zero diagonal overlaps.
  const hub = normItems[0];
  const hubEntry = {
    item: hub,
    x: 0,
    y: 0,
    width: hub.width,
    height: hub.height,
    fp: { x: 0, y: -hub.chromeTop, width: hub.width, height: hub.height + hub.chromeTop },
  };
  placed.push(hubEntry);

  const placedFps = [hubEntry.fp];
  const spokes = normItems.slice(1);
  const spokeCount = spokes.length;

  const findCollider = (fp) => placedFps.find((other) => (
    rectOverlapArea(
      { x: fp.x - safeGap + 1, y: fp.y - safeGap + 1, width: fp.width + (safeGap - 1) * 2, height: fp.height + (safeGap - 1) * 2 },
      other,
    ) > 0
  ));
  const collidesPlaced = (fp) => Boolean(findCollider(fp));

  if (spokeCount <= 4) {
    const cardinalDirs = [
      { name: 'right', dx: 1, dy: 0 },
      { name: 'below', dx: 0, dy: 1 },
      { name: 'left', dx: -1, dy: 0 },
      { name: 'above', dx: 0, dy: -1 },
    ];
    for (let i = 0; i < spokeCount; i += 1) {
      const sp = spokes[i];
      const dir = cardinalDirs[i];
      let sx;
      let sy;
      if (dir.name === 'right') {
        sx = hub.width + safeGap;
        sy = Math.round((hub.height - sp.height) / 2);
      } else if (dir.name === 'left') {
        sx = -safeGap - sp.width;
        sy = Math.round((hub.height - sp.height) / 2);
      } else if (dir.name === 'below') {
        sx = Math.round((hub.width - sp.width) / 2);
        sy = hub.height + safeGap + sp.chromeTop;
      } else {
        sx = Math.round((hub.width - sp.width) / 2);
        sy = -hub.chromeTop - safeGap - sp.height;
      }
      const stepX = Math.max(48, Math.round((sp.width + safeGap) * 0.5));
      const stepY = Math.max(48, Math.round((sp.height + sp.chromeTop + safeGap) * 0.5));
      for (let tries = 0; tries < 24; tries += 1) {
        const candFp = { x: sx, y: sy - sp.chromeTop, width: sp.width, height: sp.height + sp.chromeTop };
        if (!collidesPlaced(candFp)) break;
        sx += dir.dx * stepX;
        sy += dir.dy * stepY;
      }
      const finalFp = { x: Math.round(sx), y: Math.round(sy) - sp.chromeTop, width: sp.width, height: sp.height + sp.chromeTop };
      placedFps.push(finalFp);
      placed.push({ item: sp, x: Math.round(sx), y: Math.round(sy), width: sp.width, height: sp.height });
    }
    return { placed: placed.map(({ item, x, y, width, height }) => ({ item, x, y, width, height })), lanes: null };
  }

  // > 4 spokes: true clockwise reading order around aligned 3x3 perimeter tracks so corners never overlap cardinals.
  const clockwiseRing = [
    { name: 'above', dx: 0, dy: -1 },
    { name: 'top-right', dx: 1, dy: -1 },
    { name: 'right', dx: 1, dy: 0 },
    { name: 'bottom-right', dx: 1, dy: 1 },
    { name: 'below', dx: 0, dy: 1 },
    { name: 'bottom-left', dx: -1, dy: 1 },
    { name: 'left', dx: -1, dy: 0 },
    { name: 'top-left', dx: -1, dy: -1 },
  ];
  // Compute symmetric envelope bands so top/bottom/left/right tracks clear every neighbor cleanly.
  const maxSpokeW = spokes.reduce((m, s) => Math.max(m, s.width), 0);
  const maxSpokeH = spokes.reduce((m, s) => Math.max(m, s.height), 0);
  const maxSpokeChrome = spokes.reduce((m, s) => Math.max(m, s.chromeTop), 0);
  const midBandTop = Math.min(-hub.chromeTop, Math.round((hub.height - maxSpokeH) / 2) - maxSpokeChrome);
  const midBandBottom = Math.max(hub.height, Math.round((hub.height + maxSpokeH) / 2));
  const centerBandLeft = Math.min(0, Math.round((hub.width - maxSpokeW) / 2));
  const centerBandRight = Math.max(hub.width, Math.round((hub.width + maxSpokeW) / 2));

  for (let i = 0; i < spokeCount; i += 1) {
    const sp = spokes[i];
    const ringIdx = Math.floor(i / clockwiseRing.length);
    const dir = clockwiseRing[i % clockwiseRing.length];
    let sx;
    let sy;
    if (dir.name === 'above') {
      sx = Math.round((hub.width - sp.width) / 2);
      sy = midBandTop - safeGap - sp.height;
    } else if (dir.name === 'top-right') {
      sx = centerBandRight + safeGap;
      sy = midBandTop - safeGap - sp.height;
    } else if (dir.name === 'right') {
      sx = centerBandRight + safeGap;
      sy = Math.round((hub.height - sp.height) / 2);
    } else if (dir.name === 'bottom-right') {
      sx = centerBandRight + safeGap;
      sy = midBandBottom + safeGap + sp.chromeTop;
    } else if (dir.name === 'below') {
      sx = Math.round((hub.width - sp.width) / 2);
      sy = midBandBottom + safeGap + sp.chromeTop;
    } else if (dir.name === 'bottom-left') {
      sx = centerBandLeft - safeGap - sp.width;
      sy = midBandBottom + safeGap + sp.chromeTop;
    } else if (dir.name === 'left') {
      sx = centerBandLeft - safeGap - sp.width;
      sy = Math.round((hub.height - sp.height) / 2);
    } else {
      sx = centerBandLeft - safeGap - sp.width;
      sy = midBandTop - safeGap - sp.height;
    }

    const stepX = Math.max(48, Math.round(sp.width + safeGap));
    const stepY = Math.max(48, Math.round(sp.height + sp.chromeTop + safeGap));
    if (ringIdx > 0) {
      sx += dir.dx * ringIdx * stepX;
      sy += dir.dy * ringIdx * stepY;
    }
    const maxTries = placedFps.length * 4 + 24;
    for (let tries = 0; tries < maxTries; tries += 1) {
      const candFp = { x: sx, y: sy - sp.chromeTop, width: sp.width, height: sp.height + sp.chromeTop };
      const hit = findCollider(candFp);
      if (!hit) break;
      const minStepX = Math.max(48, Math.round(stepX * 0.5));
      const minStepY = Math.max(48, Math.round(stepY * 0.5));
      if (dir.dx > 0) sx = Math.max(sx + minStepX, Math.ceil(right(hit) + safeGap));
      else if (dir.dx < 0) sx = Math.min(sx - minStepX, Math.floor(hit.x - safeGap - sp.width));
      if (dir.dy > 0) sy = Math.max(sy + minStepY, Math.ceil(bottom(hit) + safeGap + sp.chromeTop));
      else if (dir.dy < 0) sy = Math.min(sy - minStepY, Math.floor(hit.y - safeGap - sp.height));
    }
    const finalFp = { x: Math.round(sx), y: Math.round(sy) - sp.chromeTop, width: sp.width, height: sp.height + sp.chromeTop };
    placedFps.push(finalFp);
    placed.push({ item: sp, x: Math.round(sx), y: Math.round(sy), width: sp.width, height: sp.height });
  }

  return { placed: placed.map(({ item, x, y, width, height }) => ({ item, x, y, width, height })), lanes: null };
}

/**
 * planStorylineSequenceLayout({ items, pattern = 'row', template, topography, anchorId, gap = 48, laneMap, heroPosition })
 *
 * Plans a cohesive multi-card editorial storyline formation
 * ('row' | 'grid' | 'hub-and-spoke' | 'compare-pair' | 'swimlane' | 'hero-grid')
 * anchored cleanly on the live board with exact 0px² collision against existing cards, Entity Frames
 * (both expanded & collapsed), HUD safe insets, and pairwise between planned items.
 */
export function planStorylineSequenceLayout({
  items = [],
  pattern = null,
  template = null,
  topography = null,
  anchorId = null,
  anchorIds = null,
  gap = CONTEXTUAL_PLACEMENT_GAP_PX,
  columns = null,
  laneMap = null,
  heroPosition = 'top',
  excludeCardIds = [],
} = {}) {
  const warnings = [];
  const chosenRaw = pattern !== null && pattern !== undefined
    ? pattern
    : (template !== null && template !== undefined ? template : 'row');
  const rawPattern = typeof chosenRaw === 'string' ? chosenRaw.trim().toLowerCase() : 'row';
  const normalizedPattern = STORYLINE_LAYOUT_PATTERNS.includes(rawPattern) ? rawPattern : 'row';
  if (rawPattern && !STORYLINE_LAYOUT_PATTERNS.includes(rawPattern)) {
    warnings.push('unknown-pattern-defaulted');
  }
  const safeGap = typeof gap === 'number' && Number.isFinite(gap) && gap >= 0
    ? Math.min(MAX_PLACEMENT_GAP_PX, Math.round(gap))
    : CONTEXTUAL_PLACEMENT_GAP_PX;
  const effectiveGap = (normalizedPattern === 'grid' || normalizedPattern === 'swimlane' || normalizedPattern === 'hero-grid')
    ? Math.max(48, safeGap)
    : safeGap;
  const safeHeroPos = heroPosition === 'left' ? 'left' : 'top';

  const topo = ensureBoardTopography(topography);
  const topoZoom = normalizeCamera(topo?.camera).zoom;

  const seenIds = new Set();
  const normItems = [];
  const rawList = Array.isArray(items) ? items.slice(0, 32) : [];
  rawList.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    const rawId = cleanPlacementId(raw.id ?? raw.cardId ?? `story-item-${idx + 1}`) || `story-item-${idx + 1}`;
    let id = rawId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${rawId}-${suffix}`;
      suffix += 1;
    }
    seenIds.add(id);
    const rawW = raw.width ?? raw.size?.width ?? PLACEMENT_DEFAULT_SIZE.width;
    const rawH = raw.height ?? raw.size?.height ?? PLACEMENT_DEFAULT_SIZE.height;
    const width = Number.isFinite(rawW) && rawW > 0
      ? Math.max(120, Math.min(MAX_PLACEMENT_SIZE_PX, Math.round(rawW)))
      : PLACEMENT_DEFAULT_SIZE.width;
    const height = Number.isFinite(rawH) && rawH > 0
      ? Math.max(80, Math.min(MAX_PLACEMENT_SIZE_PX, Math.round(rawH)))
      : PLACEMENT_DEFAULT_SIZE.height;
    const kind = typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim().toLowerCase() : 'widget';
    const chromeless = typeof raw.chromeless === 'boolean' ? raw.chromeless : kind === 'artboard';
    const chromeTop = effectiveChromeTop(chromeless, topoZoom);
    const rawLane = raw.lane ?? raw.chapter ?? readLaneLookup(laneMap, id);
    const lane = typeof rawLane === 'string'
      ? rawLane.trim().slice(0, 64)
      : (typeof rawLane === 'number' && Number.isFinite(rawLane) ? String(rawLane) : '');
    normItems.push({ id, width, height, chromeless, chromeTop, kind, lane });
  });

  if (!normItems.length) {
    return {
      ok: true,
      pattern: normalizedPattern,
      placements: [],
      bounds: null,
      footprintBounds: null,
      overlapPx2: 0,
      hudOverlapPx2: 0,
      anchorId: null,
      warnings,
    };
  }

  normItems._explicitCols = Number.isInteger(columns) && columns >= 1 ? Math.min(columns, normItems.length) : null;
  normItems._cols = normItems._explicitCols
    ?? (normItems.length <= 2 ? normItems.length : (normItems.length <= 4 ? 2 : Math.ceil(Math.sqrt(normItems.length))));

  // 1. Build cohesive relative formation and normalize its footprint origin to (0, 0).
  const { placed: localPlaced, lanes: localLanes } = buildLocalStorylineFormation(
    normItems,
    normalizedPattern,
    effectiveGap,
    { heroPosition: safeHeroPos },
  );
  const localFps = localPlaced.map(({ item, x, y, width, height }) => ({
    x,
    y: y - item.chromeTop,
    width: width ?? item.width,
    height: (height ?? item.height) + item.chromeTop,
  }));
  const localBounds = unionRect(localFps);
  const relEntries = localPlaced.map(({ item, x, y, width, height }) => ({
    item,
    rx: Math.round(x - localBounds.x),
    ry: Math.round(y - localBounds.y),
    width: Math.round(width ?? item.width),
    height: Math.round(height ?? item.height),
  }));
  const formW = Math.ceil(localBounds.width);
  const formH = Math.ceil(localBounds.height);

  // 2. Collect ALL board obstacles: existing cards + ALL Entity Frames (expanded & collapsed).
  const excludeSet = new Set([
    ...cleanPlacementIdList(excludeCardIds),
    ...normItems.map(it => it.id),
  ]);
  const cardById = new Map(topo.cards.map(c => [c.id, c]));
  const frameById = new Map((topo.frames || []).map(f => [f.id, f]));
  const cardObstacles = topo.cards
    .filter(c => !excludeSet.has(c.id))
    .map(c => ({ id: c.id, footprint: plainRect(c.footprint) }));
  const frameObstacles = (topo.frames || [])
    .filter(f => !excludeSet.has(f.id))
    .map(f => ({ id: f.id, isFrame: true, footprint: plainRect(f.reservedRect || f.rect) }));
  const allObstacles = [...cardObstacles, ...frameObstacles];

  // 3. Resolve anchor reference rect (if provided or active cluster).
  const reqAnchorIds = cleanPlacementIdList(
    Array.isArray(anchorIds) ? anchorIds : (anchorId ? [anchorId] : []),
  );
  const anchorBoxes = [];
  let resolvedAnchorId = null;
  for (const aid of reqAnchorIds) {
    const ac = cardById.get(aid);
    if (ac) {
      if (!resolvedAnchorId) resolvedAnchorId = ac.id;
      anchorBoxes.push(plainRect(ac.footprint));
      continue;
    }
    const af = frameById.get(aid);
    if (af) {
      if (!resolvedAnchorId) resolvedAnchorId = af.id;
      anchorBoxes.push(plainRect(af.reservedRect || af.rect));
    }
  }
  if (!anchorBoxes.length && allObstacles.length > 0) {
    const activeCluster = topo.clusters.find(cl => cl.hasActiveCard) || topo.clusters[0] || null;
    if (activeCluster?.bounds) anchorBoxes.push(plainRect(activeCluster.frameBounds || activeCluster.bounds));
  }
  const anchorBox = anchorBoxes.length ? unionRect(anchorBoxes) : null;
  const totalObsBounds = allObstacles.length ? unionRect(allObstacles.map(o => o.footprint)) : null;

  const safeRect = topo.viewportWorldSafeRect ? toWorldRect(topo.viewportWorldSafeRect) : null;
  const vpWorldRect = safeRect ? resolveViewportWorldRect(topo, safeRect) : null;

  // 4. Generate candidate footprint top-left origins (ox, oy).
  const rawOrigins = [];
  const seenOrigins = new Set();
  const pushOrigin = (ox, oy) => {
    if (!finite(ox, oy)) return;
    const rx = Math.round(ox);
    const ry = Math.round(oy);
    const key = `${rx},${ry}`;
    if (seenOrigins.has(key)) return;
    seenOrigins.add(key);
    rawOrigins.push({ x: rx, y: ry });
  };

  if (safeRect) {
    const centerX = safeRect.width >= formW ? safeRect.x + (safeRect.width - formW) / 2 : safeRect.x;
    const centerY = safeRect.height >= formH ? safeRect.y + (safeRect.height - formH) / 2 : safeRect.y;
    pushOrigin(centerX, centerY);
    pushOrigin(safeRect.x, safeRect.y);
  } else {
    pushOrigin(DEFAULT_HUD_SAFE_INSETS.left, DEFAULT_HUD_SAFE_INSETS.top);
  }

  if (anchorBox) {
    pushOrigin(right(anchorBox) + effectiveGap, anchorBox.y);
    pushOrigin(anchorBox.x, bottom(anchorBox) + effectiveGap);
    pushOrigin(anchorBox.x - effectiveGap - formW, anchorBox.y);
    pushOrigin(anchorBox.x, anchorBox.y - effectiveGap - formH);
    if (safeRect) {
      pushOrigin(right(anchorBox) + effectiveGap, safeRect.y);
      pushOrigin(safeRect.x, bottom(anchorBox) + effectiveGap);
    }
  }

  if (totalObsBounds) {
    const rX = Math.ceil(right(totalObsBounds) + effectiveGap);
    const bY = Math.ceil(bottom(totalObsBounds) + effectiveGap);
    const lX = Math.floor(totalObsBounds.x - effectiveGap - formW);
    const tY = Math.floor(totalObsBounds.y - effectiveGap - formH);
    const refY = anchorBox ? anchorBox.y : (safeRect ? safeRect.y : totalObsBounds.y);
    const refX = anchorBox ? anchorBox.x : (safeRect ? safeRect.x : totalObsBounds.x);
    pushOrigin(rX, refY);
    pushOrigin(refX, bY);
    pushOrigin(lX, refY);
    pushOrigin(refX, tY);
    pushOrigin(rX, totalObsBounds.y);
    pushOrigin(totalObsBounds.x, bY);
    if (safeRect) {
      pushOrigin(rX, safeRect.y);
      pushOrigin(safeRect.x, bY);
    }
  }

  // Concentric spiral pockets around anchor or safe origin
  const spiralCenter = anchorBox
    ? { x: right(anchorBox) + effectiveGap, y: anchorBox.y }
    : (safeRect ? { x: safeRect.x, y: safeRect.y } : { x: DEFAULT_HUD_SAFE_INSETS.left, y: DEFAULT_HUD_SAFE_INSETS.top });
  const stepX = Math.max(64, Math.round(Math.min(formW, 420) * 0.5));
  const stepY = Math.max(64, Math.round(Math.min(formH, 320) * 0.5));
  for (let ring = 1; ring <= 10; ring += 1) {
    for (let gy = -ring; gy <= ring; gy += 1) pushOrigin(spiralCenter.x + ring * stepX, spiralCenter.y + gy * stepY);
    for (let gx = ring - 1; gx >= -ring; gx -= 1) pushOrigin(spiralCenter.x + gx * stepX, spiralCenter.y + ring * stepY);
    for (let gy = ring - 1; gy >= -ring; gy -= 1) pushOrigin(spiralCenter.x - ring * stepX, spiralCenter.y + gy * stepY);
    for (let gx = -ring + 1; gx <= ring - 1; gx += 1) pushOrigin(spiralCenter.x + gx * stepX, spiralCenter.y - ring * stepY);
  }

  // Mathematically guaranteed HUD-clear AND obstacle-clear exterior flanks
  const hardUnion = unionRect([
    ...allObstacles.map(o => o.footprint),
    ...(vpWorldRect ? [vpWorldRect] : []),
  ]);
  if (hardUnion) {
    const extR = Math.ceil(right(hardUnion) + effectiveGap);
    const extB = Math.ceil(bottom(hardUnion) + effectiveGap);
    const extL = Math.floor(hardUnion.x - effectiveGap - formW);
    const extT = Math.floor(hardUnion.y - effectiveGap - formH);
    const baseY = anchorBox ? anchorBox.y : (safeRect ? safeRect.y : hardUnion.y);
    const baseX = anchorBox ? anchorBox.x : (safeRect ? safeRect.x : hardUnion.x);
    pushOrigin(extR, baseY);
    pushOrigin(baseX, extB);
    pushOrigin(extL, baseY);
    pushOrigin(baseX, extT);
    pushOrigin(extR, extB);
  }

  // 5. Score candidate origins enforcing strict 0px² obstacle & HUD overlap.
  const evaluateOrigin = (ox, oy) => {
    let obsOverlap = 0;
    let hudOverlap = 0;
    let gapClear = true;
    const itemFps = [];
    for (const entry of relEntries) {
      const rect = { x: ox + entry.rx, y: oy + entry.ry, width: entry.width, height: entry.height };
      const fp = { x: rect.x, y: rect.y - entry.item.chromeTop, width: rect.width, height: rect.height + entry.item.chromeTop };
      obsOverlap += totalObstacleOverlapPx2(fp, allObstacles);
      if (obsOverlap > 0) return null;
      hudOverlap += computeHudOverlapPx2(fp, topo);
      if (gapClear && !hasMinGapClearance(fp, allObstacles, effectiveGap)) gapClear = false;
      itemFps.push(fp);
    }
    const fpUnion = unionRect(itemFps);
    const viewportFit = computeViewportFitRatio(fpUnion, safeRect) ?? 0;
    const dist = anchorBox
      ? rectEdgeDistance(fpUnion, anchorBox)
      : (safeRect ? Math.hypot(fpUnion.x - safeRect.x, fpUnion.y - safeRect.y) : 0);
    return { ox, oy, hudOverlap: round2(hudOverlap), gapClear, viewportFit, dist };
  };

  const valid = [];
  for (const cand of rawOrigins) {
    const res = evaluateOrigin(cand.x, cand.y);
    if (res) valid.push(res);
  }

  const tier1 = valid.filter(c => c.hudOverlap === 0 && c.gapClear);
  const tier2 = valid.filter(c => c.hudOverlap === 0);
  const pool = tier1.length > 0 ? tier1 : (tier2.length > 0 ? tier2 : valid);
  pool.sort((a, b) => {
    if (b.viewportFit !== a.viewportFit) return b.viewportFit - a.viewportFit;
    if (a.dist !== b.dist) return a.dist - b.dist;
    return a.oy - b.oy || a.ox - b.ox;
  });

  const best = pool[0] || {
    ox: hardUnion ? Math.ceil(right(hardUnion) + effectiveGap) : DEFAULT_HUD_SAFE_INSETS.left,
    oy: anchorBox ? Math.round(anchorBox.y) : DEFAULT_HUD_SAFE_INSETS.top,
    hudOverlap: 0,
  };

  const placements = relEntries.map(({ item, rx, ry, width, height }) => ({
    id: item.id,
    cardId: item.id,
    x: Math.round(best.ox + rx),
    y: Math.round(best.oy + ry),
    width,
    height,
  }));
  const footprints = placements.map((p, idx) => ({
    x: p.x,
    y: p.y - relEntries[idx].item.chromeTop,
    width: p.width,
    height: p.height + relEntries[idx].item.chromeTop,
  }));

  const lanes = localLanes
    ? localLanes.map(ln => ({
        name: ln.name,
        y: Math.round(best.oy + (ln.y - localBounds.y)),
        height: ln.height,
        cardIds: [...ln.cardIds],
      }))
    : undefined;

  let actualOverlapPx2 = 0;
  for (let i = 0; i < footprints.length; i += 1) {
    actualOverlapPx2 += totalObstacleOverlapPx2(footprints[i], allObstacles);
    for (let j = i + 1; j < footprints.length; j += 1) {
      actualOverlapPx2 += rectOverlapArea(footprints[i], footprints[j]);
    }
  }
  actualOverlapPx2 = round2(actualOverlapPx2);

  return {
    ok: actualOverlapPx2 === 0,
    pattern: normalizedPattern,
    placements,
    bounds: unionRect(placements),
    footprintBounds: unionRect(footprints),
    overlapPx2: actualOverlapPx2,
    hudOverlapPx2: round2(best.hudOverlap || 0),
    anchorId: resolvedAnchorId,
    ...(lanes ? { lanes } : {}),
    warnings,
  };
}

/**
 * planJointCardCollisionRepair(cards, opts)
 *
 * Jointly resolves multi-card overlaps and near-misalignment across an entire card set
 * via iterative constraint separation + collision-safe baseline alignment & grid/gutter snapping
 * so repairing Card A NEVER pushes Card A into Card B's repaired slot.
 */
export function planJointCardCollisionRepair(cards = [], opts = {}) {
  const {
    gap = CONTEXTUAL_PLACEMENT_GAP_PX,
    grid = CANVAS_GRID_PX,
    zoom = 1,
    includeChrome = true,
    maxIterations = 64,
    pinnedIds = [],
    alignThreshold = 16,
    snapToGrid = true,
    bounds = null,
  } = opts && typeof opts === 'object' ? opts : {};

  const safeGap = typeof gap === 'number' && Number.isFinite(gap) && gap >= 0
    ? Math.min(MAX_PLACEMENT_GAP_PX, Math.round(gap))
    : CONTEXTUAL_PLACEMENT_GAP_PX;
  const safeGrid = snapToGrid && typeof grid === 'number' && Number.isFinite(grid) && grid > 0
    ? Math.round(grid)
    : 0;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const safeIters = Number.isInteger(maxIterations) && maxIterations >= 1 ? Math.min(256, maxIterations) : 64;
  const safeAlign = typeof alignThreshold === 'number' && Number.isFinite(alignThreshold) && alignThreshold >= 0 ? alignThreshold : 16;
  const pinnedSet = new Set(cleanPlacementIdList(pinnedIds));

  const seen = new Set();
  const list = [];
  for (let idx = 0; idx < (Array.isArray(cards) ? cards.length : 0); idx += 1) {
    const raw = cards[idx];
    if (!raw || typeof raw !== 'object') continue;
    const id = cleanPlacementId(raw.id ?? raw.cardId ?? `repair-card-${idx + 1}`);
    const rect = toWorldRect(raw.rect ?? raw);
    if (!id || !rect || !(rect.width > 0 && rect.height > 0) || seen.has(id)) continue;
    seen.add(id);
    const chromeless = !includeChrome || raw.chromeless === true || String(raw.kind || '').toLowerCase() === 'artboard';
    const chromeTop = effectiveChromeTop(chromeless, safeZoom);
    const pinned = Boolean(raw.pinned || raw.locked || pinnedSet.has(id));
    list.push({
      id,
      origX: Math.round(rect.x),
      origY: Math.round(rect.y),
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
      chromeTop,
      pinned,
    });
  }

  if (!list.length) {
    return {
      ok: true,
      placements: [],
      movedCount: 0,
      iterations: 0,
      residualCollisions: 0,
      overlapPx2: 0,
      bounds: null,
      changed: false,
    };
  }

  const fpOf = (c, x = c.x, y = c.y) => ({
    x,
    y: y - c.chromeTop,
    width: c.width,
    height: c.height + c.chromeTop,
  });

  const pairViolation = (fa, fb) => {
    const ox = Math.min(fa.x + fa.width, fb.x + fb.width) + safeGap - Math.max(fa.x, fb.x);
    const oy = Math.min(fa.y + fa.height, fb.y + fb.height) + safeGap - Math.max(fa.y, fb.y);
    return ox > 0 && oy > 0 ? { ox, oy } : null;
  };

  const countViolations = () => {
    let count = 0;
    for (let i = 0; i < list.length; i += 1) {
      const fa = fpOf(list[i]);
      for (let j = i + 1; j < list.length; j += 1) {
        if (pairViolation(fa, fpOf(list[j]))) count += 1;
      }
    }
    return count;
  };

  const hasAnyViolationFor = (idx, candX, candY) => {
    const fa = fpOf(list[idx], candX, candY);
    for (let j = 0; j < list.length; j += 1) {
      if (j === idx) continue;
      if (pairViolation(fa, fpOf(list[j]))) return true;
    }
    return false;
  };

  // Phase 1: Joint iterative minimum-translation-vector separation (Gauss-Seidel).
  let iterations = 0;
  for (let iter = 0; iter < safeIters; iter += 1) {
    let movedThisIter = false;
    iterations = iter + 1;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        const fa = fpOf(a);
        const fb = fpOf(b);
        const viol = pairViolation(fa, fb);
        if (!viol) continue;
        if (a.pinned && b.pinned) continue;

        const aCx = fa.x + fa.width * 0.5;
        const aCy = fa.y + fa.height * 0.5;
        const bCx = fb.x + fb.width * 0.5;
        const bCy = fb.y + fb.height * 0.5;
        const dxCenter = bCx - aCx;
        const dyCenter = bCy - aCy;

        // Deterministic separation axis: choose smaller penetration; break exact ties cleanly along reading order.
        let pushHorizontal;
        if (Math.abs(viol.ox - viol.oy) > 1) {
          pushHorizontal = viol.ox < viol.oy;
        } else if (Math.abs(dxCenter) !== Math.abs(dyCenter)) {
          pushHorizontal = Math.abs(dxCenter) >= Math.abs(dyCenter);
        } else {
          pushHorizontal = ((i + j) % 2) === 1;
        }

        if (pushHorizontal) {
          const push = Math.ceil(viol.ox);
          const dir = dxCenter > 0 ? 1 : (dxCenter < 0 ? -1 : 1);
          if (a.pinned) {
            b.x += dir * push;
          } else if (b.pinned) {
            a.x -= dir * push;
          } else {
            const halfA = Math.floor(push * 0.5);
            const halfB = push - halfA;
            a.x -= dir * halfA;
            b.x += dir * halfB;
          }
        } else {
          const push = Math.ceil(viol.oy);
          const dir = dyCenter > 0 ? 1 : (dyCenter < 0 ? -1 : 1);
          if (a.pinned) {
            b.y += dir * push;
          } else if (b.pinned) {
            a.y -= dir * push;
          } else {
            const halfA = Math.floor(push * 0.5);
            const halfB = push - halfA;
            a.y -= dir * halfA;
            b.y += dir * halfB;
          }
        }
        movedThisIter = true;
      }
    }
    if (!movedThisIter) break;
  }

  // Phase 2: Collision-safe near-row & near-column alignment cleanup.
  const pinnedAlignedX = new Set();
  const pinnedAlignedY = new Set();
  if (safeAlign > 0 && list.length >= 2) {
    const alignAxis = (prop) => {
      const alignedSet = prop === 'x' ? pinnedAlignedX : pinnedAlignedY;
      const order = list.map((c, idx) => ({ idx, val: c[prop] })).sort((u, v) => u.val - v.val);
      let start = 0;
      while (start < order.length) {
        let end = start + 1;
        while (end < order.length && (order[end].val - order[start].val) <= safeAlign) end += 1;
        if (end - start >= 2) {
          const group = order.slice(start, end);
          const pinnedMember = group.find(g => list[g.idx].pinned);
          const rawTarget = pinnedMember
            ? list[pinnedMember.idx][prop]
            : Math.round(group.reduce((s, g) => s + g.val, 0) / group.length);
          // Preserve a pinned anchor's exact coordinate rather than grid-snapping away from it.
          const target = pinnedMember
            ? rawTarget
            : (safeGrid > 0 ? Math.round(rawTarget / safeGrid) * safeGrid : rawTarget);
          for (const g of group) {
            const c = list[g.idx];
            if (c.pinned) continue;
            if (c[prop] === target) {
              if (pinnedMember) alignedSet.add(g.idx);
              continue;
            }
            const nx = prop === 'x' ? target : c.x;
            const ny = prop === 'y' ? target : c.y;
            if (!hasAnyViolationFor(g.idx, nx, ny)) {
              c.x = nx;
              c.y = ny;
              if (pinnedMember) alignedSet.add(g.idx);
            }
          }
        }
        start = end;
      }
    };
    alignAxis('y');
    alignAxis('x');
  }

  // Phase 3: Collision-safe grid snapping.
  if (safeGrid > 0) {
    for (let i = 0; i < list.length; i += 1) {
      const c = list[i];
      if (c.pinned) continue;
      const sx = pinnedAlignedX.has(i) ? c.x : Math.round(c.x / safeGrid) * safeGrid;
      const sy = pinnedAlignedY.has(i) ? c.y : Math.round(c.y / safeGrid) * safeGrid;
      if ((sx !== c.x || sy !== c.y) && !hasAnyViolationFor(i, sx, sy)) {
        c.x = sx;
        c.y = sy;
      }
    }
  }

  // Phase 4: Deterministic fallback parking if any non-pinned pair still violates safeGap after iterations.
  if (countViolations() > 0) {
    const settled = [];
    // Lock pinned cards first so unpinned cards always clear every pinned anchor.
    const settleOrder = [
      ...list.filter(c => c.pinned),
      ...list.filter(c => !c.pinned),
    ];
    for (let i = 0; i < settleOrder.length; i += 1) {
      const c = settleOrder[i];
      const fp = fpOf(c);
      const hitsSettled = settled.some(prev => Boolean(pairViolation(fp, prev)));
      if (!hitsSettled || c.pinned) {
        settled.push(fp);
        continue;
      }
      const spot = nearestFreeCanvasSpot({
        width: fp.width,
        height: fp.height,
        target: { x: fp.x, y: fp.y },
        occupied: settled,
        gap: safeGap,
      });
      if (spot) {
        const exactX = Math.round(spot.x);
        const exactY = Math.round(spot.y) + c.chromeTop;
        let finalX = exactX;
        let finalY = exactY;
        if (safeGrid > 0) {
          const snapX = Math.round(exactX / safeGrid) * safeGrid;
          const snapY = Math.round(exactY / safeGrid) * safeGrid;
          const snappedFp = fpOf(c, snapX, snapY);
          if (!settled.some(prev => Boolean(pairViolation(snappedFp, prev)))) {
            finalX = snapX;
            finalY = snapY;
          }
        }
        c.x = finalX;
        c.y = finalY;
        settled.push(fpOf(c));
      } else {
        const env = unionRect(settled);
        c.x = Math.ceil((env ? right(env) : 0) + safeGap);
        settled.push(fpOf(c));
      }
    }
  }

  // Phase 5: Optional min-bounds shift (preserving all relative gutters after fallback parking).
  const boundBox = bounds ? toBox(bounds) : null;
  if (boundBox) {
    const curFpUnion = unionRect(list.map(c => fpOf(c)));
    if (curFpUnion && !list.some(c => c.pinned)) {
      const shiftX = curFpUnion.x < boundBox.left ? Math.ceil(boundBox.left - curFpUnion.x) : 0;
      const shiftY = curFpUnion.y < boundBox.top ? Math.ceil(boundBox.top - curFpUnion.y) : 0;
      if (shiftX > 0 || shiftY > 0) {
        const snapShiftX = safeGrid > 0 ? Math.ceil(shiftX / safeGrid) * safeGrid : shiftX;
        const snapShiftY = safeGrid > 0 ? Math.ceil(shiftY / safeGrid) * safeGrid : shiftY;
        for (const c of list) {
          c.x += snapShiftX;
          c.y += snapShiftY;
        }
      }
    }
  }

  // Measure final pairwise residual collisions & overlap area.
  let residualCollisions = 0;
  let overlapPx2 = 0;
  for (let i = 0; i < list.length; i += 1) {
    const fa = fpOf(list[i]);
    for (let j = i + 1; j < list.length; j += 1) {
      const fb = fpOf(list[j]);
      const ov = rectOverlapArea(fa, fb);
      if (ov > 0) overlapPx2 += ov;
      if (pairViolation(fa, fb)) residualCollisions += 1;
    }
  }

  let movedCount = 0;
  const placements = list.map((c) => {
    const dx = c.x - c.origX;
    const dy = c.y - c.origY;
    const moved = dx !== 0 || dy !== 0;
    if (moved) movedCount += 1;
    return {
      id: c.id,
      cardId: c.id,
      x: c.x,
      y: c.y,
      width: c.width,
      height: c.height,
      dx,
      dy,
      moved,
    };
  });

  return {
    ok: residualCollisions === 0 && overlapPx2 === 0,
    placements,
    movedCount,
    iterations,
    residualCollisions,
    overlapPx2: round2(overlapPx2),
    bounds: unionRect(placements),
    changed: movedCount > 0,
  };
}
