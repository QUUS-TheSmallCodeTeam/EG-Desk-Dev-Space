// EGDeskCanvasMarquee.sys.mjs — 임시 이름
// Pure pointer-routing and marquee-selection helpers for the EG-Desk Canvas.

const SPATIAL_FRAME_EXCLUDED_SELECTOR = // 임시 이름
  '.egd-brief-spatial-frame, .egd-brief-spatial-frame-header, .egd-brief-spatial-frame-head, .egd-brief-spatial-node, .egd-brief-spatial-port';

const SPATIAL_FRAME_EXCLUDED_CLASSES = [ // 임시 이름
  'egd-brief-spatial-frame',
  'egd-brief-spatial-frame-header',
  'egd-brief-spatial-frame-head',
  'egd-brief-spatial-node',
  'egd-brief-spatial-port',
];

// 임시 이름
export function isSpatialFrameTarget(target) {
  if (!target || typeof target !== 'object') return false;
  try {
    if (typeof target.closest === 'function' && target.closest(SPATIAL_FRAME_EXCLUDED_SELECTOR)) {
      return true;
    }
    const classList = target.classList;
    if (classList && typeof classList.contains === 'function') {
      for (const cls of SPATIAL_FRAME_EXCLUDED_CLASSES) {
        if (classList.contains(cls)) return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

// 임시 이름
export function isEmptyDeskTarget(target, opts = {}) {
  if (!target || isSpatialFrameTarget(target)) return false;
  const { viewport = null, layer = null } = opts && typeof opts === 'object' ? opts : {};
  try {
    return target === viewport
      || target === layer
      || !!target.classList?.contains?.('egd-board-region');
  } catch {
    return false;
  }
}

// 임시 이름 (Lane LEFTDRAG, 기본 꺼짐): 켬일 때 빈 캔버스 왼쪽 누름이 돌려주는 값. 바로 이동하지 않고,
// 누른 점에서 LEFT_DRAG_PAN_THRESHOLD_PX 를 넘게 움직였을 때만 캔버스 이동이 된다(그 안에서 놓으면 클릭).
export const LEFT_DRAG_PAN_PENDING_ACTION = 'pending-pan'; // 임시 이름

// 임시 이름 (Lane LEFTDRAG): 켬일 때 선택 사각형을 여는 수정키 = Shift 단독(Alt·Ctrl·⌘ 없이).
// 카드 머리줄의 Shift+클릭 선택(uc.js shiftSelect)과 같은 조건이다.
export function isLeftDragMarqueeModifier(ev) {
  return !!ev && typeof ev === 'object' && ev.shiftKey === true && !ev.altKey && !ev.ctrlKey && !ev.metaKey;
}

// 임시 이름
export function resolveEmptyCanvasMouseDownAction(ev, ctx = {}) {
  if (!ev || typeof ev !== 'object') return 'ignore';
  const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
  if (ev.button === 1) return 'pan';
  if (ev.button !== 0) return 'ignore';
  if (safeCtx.boardDrawHandled) return 'board-draw';
  if (safeCtx.placeOntologyHandled) return 'place-ontology-board-draw';
  if (ev.metaKey) return 'pan';
  const tool = safeCtx.activeTool || 'select';
  // 임시 이름 (Lane LEFTDRAG, 기본 꺼짐): 켬(ctx.leftDragPan === true)이고 선택 도구일 때만 맨 끌기와 Shift 끌기의 역할을 맞바꾼다.
  // Shift 단독 = 선택 사각형, Space(panModifier, Shift 없이) = 지금처럼 바로 이동, 그 밖의 왼쪽 누름 = 끌면 이동.
  // 손·글상자·연필·도형 도구, 가운데 버튼, ⌘, 보드 그리기는 위아래의 지금 규칙 그대로다.
  if (safeCtx.leftDragPan === true && tool === 'select' && !safeCtx.isShapeTool) {
    if (isLeftDragMarqueeModifier(ev)) return 'marquee';
    return safeCtx.panModifier ? 'pan' : LEFT_DRAG_PAN_PENDING_ACTION;
  }
  if (safeCtx.panModifier || tool === 'hand') return 'pan';
  if (tool === 'label') return 'label';
  if (tool === 'pencil') return 'pencil';
  if (safeCtx.isShapeTool) return 'shape';
  return 'marquee';
}

// 임시 이름 (Lane LEFTDRAG): 클릭과 끌기를 가르는 거리(px). 선택 사각형 minDragPx, 카드 Shift+클릭(uc.js shiftPick),
// 보드 이동(boardMoveApply)이 쓰는 4px 와 같은 값이고, 같은 '넘으면 끌기' 규칙(> 4)이다.
export const LEFT_DRAG_PAN_THRESHOLD_PX = 4; // 임시 이름

// 임시 이름 (Lane LEFTDRAG): 누른 점(startX, startY)에서 지금 점(x, y)까지 임계값을 넘게 움직였는지.
export function hasLeftDragPanMoved(startX, startY, x, y, opts = {}) {
  const { thresholdPx = LEFT_DRAG_PAN_THRESHOLD_PX } = opts && typeof opts === 'object' ? opts : {};
  if (![startX, startY, x, y].every(Number.isFinite)) return false;
  const limit = Number.isFinite(thresholdPx) && thresholdPx >= 0 ? thresholdPx : LEFT_DRAG_PAN_THRESHOLD_PX;
  const dist = Math.hypot(x - startX, y - startY);
  return Number.isFinite(dist) && dist > limit;
}

// 임시 이름
export function computeMarqueeRect(startX, startY, endX, endY, { minDragPx = 4 } = {}) {
  const sx = Number.isFinite(startX) ? startX : 0;
  const sy = Number.isFinite(startY) ? startY : 0;
  const ex = Number.isFinite(endX) ? endX : sx;
  const ey = Number.isFinite(endY) ? endY : sy;
  const threshold = Number.isFinite(minDragPx) && minDragPx >= 0 ? minDragPx : 4;
  const left = Math.min(sx, ex);
  const top = Math.min(sy, ey);
  const right = Math.max(sx, ex);
  const bottom = Math.max(sy, ey);
  const width = right - left;
  const height = bottom - top;
  const finiteDims = Number.isFinite(width) && Number.isFinite(height);
  return {
    left,
    top,
    right,
    bottom,
    width: finiteDims ? width : 0,
    height: finiteDims ? height : 0,
    hasArea: finiteDims && width > threshold && height > threshold,
  };
}

// 임시 이름
export function collectMarqueeHits(marqueeRect, candidates, options = {}) {
  if (!marqueeRect || typeof marqueeRect !== 'object' || !marqueeRect.hasArea || !Array.isArray(candidates)) return [];
  const { left: mLeft, top: mTop, right: mRight, bottom: mBottom } = marqueeRect;
  if (![mLeft, mTop, mRight, mBottom].every(Number.isFinite) || mRight <= mLeft || mBottom <= mTop) return [];
  const {
    layer = null,
    isCardFullscreen = null,
    isHiddenAnnotation = null,
  } = options && typeof options === 'object' ? options : {};
  const hits = [];
  for (const entity of candidates) {
    try {
      if (!entity || entity.isConnected === false || entity.hidden === true) continue;
      if (entity.classList?.contains?.('egd-side-dock-card')) continue;
      if (layer && entity.parentNode && entity.parentNode !== layer) {
        const isNestedCanvasShape = !!entity.classList?.contains?.('egd-canvas-shape')
          && typeof layer.contains === 'function'
          && layer.contains(entity)
          && !entity.closest?.('.egd-canvas-card, .egd-side-dock-card');
        if (!isNestedCanvasShape) continue;
      }
      if (entity.classList?.contains?.('egd-card-fullscreen')) continue;
      if (typeof isCardFullscreen === 'function' && isCardFullscreen(entity)) continue;
      if (typeof isHiddenAnnotation === 'function' && isHiddenAnnotation(entity)) continue;
      if (typeof entity.getBoundingClientRect !== 'function') continue;
      const rect = entity.getBoundingClientRect();
      if (!rect || ![rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)) continue;
      const w = Number.isFinite(rect.width) ? rect.width : (rect.right - rect.left);
      const h = Number.isFinite(rect.height) ? rect.height : (rect.bottom - rect.top);
      if (!(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)) continue;
      if (rect.right >= mLeft && rect.left <= mRight
        && rect.bottom >= mTop && rect.top <= mBottom) {
        hits.push(entity);
      }
    } catch { continue; }
  }
  return hits;
}

// 임시 이름
export function isMarqueeCancelKey(ev) {
  if (!ev || typeof ev !== 'object') return false;
  try {
    if (ev.isComposing === true || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return false;
    return ev.key === 'Escape' || ev.code === 'Escape';
  } catch {
    return false;
  }
}

// 임시 이름
export function snapshotMarqueeSelection(doc, activeEntityId = null) {
  let raw = [];
  try { raw = Array.from(doc?.querySelectorAll?.('.egd-entity-selected') || []); } catch { raw = []; }
  const entities = [];
  const seen = new Set();
  for (const node of raw) {
    try {
      if (!node || node.isConnected === false || seen.has(node)) continue;
      seen.add(node);
      entities.push(node);
    } catch {}
  }
  let active = null;
  const safeActiveId = typeof activeEntityId === 'string' && activeEntityId ? activeEntityId : null;
  if (safeActiveId && typeof doc?.getElementById === 'function') {
    try {
      const byId = doc.getElementById(safeActiveId);
      if (byId && byId.isConnected !== false) active = byId;
    } catch {}
  }
  if (!active && typeof doc?.querySelector === 'function') {
    try {
      const byClass = doc.querySelector('.egd-entity-active');
      if (byClass && byClass.isConnected !== false) active = byClass;
    } catch {}
  }
  if (!active && safeActiveId) {
    active = entities.find((n) => { try { return n.id === safeActiveId; } catch { return false; } }) || null;
  }
  if (!active) {
    active = entities.find((n) => { try { return Boolean(n.classList?.contains?.('egd-entity-active')); } catch { return false; } }) || null;
  }
  if (active && !seen.has(active)) {
    seen.add(active);
    entities.push(active);
  }
  return { entities, active };
}

// 임시 이름
export function restoreMarqueeSelectionSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return { entities: [], active: null };
  const entities = [];
  const seen = new Set();
  for (const node of Array.isArray(snapshot.entities) ? snapshot.entities : []) {
    try {
      if (!node || node.isConnected === false || seen.has(node)) continue;
      seen.add(node);
      entities.push(node);
    } catch {}
  }
  let active = null;
  try {
    active = snapshot.active && snapshot.active.isConnected !== false && seen.has(snapshot.active)
      ? snapshot.active
      : (entities[0] || null);
  } catch {
    active = entities[0] || null;
  }
  return { entities, active };
}

// 임시 이름 (Lane MARQUEESHAPE, 결정 '추가 28' 대안, 기본 꺼짐): flag and pref names.
export const MARQUEE_SHAPE_FOLLOW_FLAG = 'EGDESK_MARQUEE_SHAPE_FOLLOW'; // 임시 이름
export const MARQUEE_SHAPE_FOLLOW_PREF = 'egdesk.marqueeShapeFollow'; // 임시 이름

function parseShapeFollowToken(value) { // 임시 이름
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value !== 'string') return null;
  const norm = value.trim().toLowerCase();
  if (!norm) return null;
  if (norm === 'on' || norm === 'true' || norm === '1' || norm === 'yes' || norm === 'enabled') return true;
  if (norm === 'off' || norm === 'false' || norm === '0' || norm === 'no' || norm === 'disabled') return false;
  return null;
}

// 임시 이름 (Lane MARQUEESHAPE): default OFF. Env EGDESK_MARQUEE_SHAPE_FOLLOW overrides pref egdesk.marqueeShapeFollow
// when explicitly set; anything unreadable or unset stays off.
export function isMarqueeShapeFollowEnabled(opts = {}) {
  const { env = null, prefs = null, readPref = null } = opts && typeof opts === 'object' ? opts : {};
  try {
    if (env && typeof env.get === 'function') {
      const envParsed = parseShapeFollowToken(env.get(MARQUEE_SHAPE_FOLLOW_FLAG));
      if (envParsed !== null) return envParsed;
    }
  } catch { /* ignore env read error */ }
  try {
    if (typeof readPref === 'function') {
      const prefParsed = parseShapeFollowToken(readPref(MARQUEE_SHAPE_FOLLOW_PREF));
      if (prefParsed !== null) return prefParsed;
    }
  } catch { /* ignore pref read error */ }
  try {
    if (prefs) {
      const boolType = Number.isInteger(prefs.PREF_BOOL) ? prefs.PREF_BOOL : 128;
      const strType = Number.isInteger(prefs.PREF_STRING) ? prefs.PREF_STRING : 32;
      const type = typeof prefs.getPrefType === 'function' ? prefs.getPrefType(MARQUEE_SHAPE_FOLLOW_PREF) : 0;
      if (type === boolType && typeof prefs.getBoolPref === 'function') {
        return prefs.getBoolPref(MARQUEE_SHAPE_FOLLOW_PREF, false) === true;
      }
      if ((type === strType || type === 0) && typeof prefs.getStringPref === 'function') {
        const prefParsed = parseShapeFollowToken(prefs.getStringPref(MARQUEE_SHAPE_FOLLOW_PREF, ''));
        if (prefParsed !== null) return prefParsed;
      }
    }
  } catch { /* ignore pref read error */ }
  return false;
}

// 임시 이름 (Lane LEFTDRAG, 기본 꺼짐): 빈 캔버스 왼쪽 버튼 끌기 = 캔버스 이동, 선택 사각형 = Shift 끌기.
export const LEFT_DRAG_PAN_FLAG = 'EGDESK_LEFT_DRAG_PAN'; // 임시 이름
export const LEFT_DRAG_PAN_PREF = 'egdesk.leftDragPan'; // 임시 이름

// 임시 이름 (Lane LEFTDRAG): 기본 꺼짐. 읽는 순서와 값 해석은 isMarqueeShapeFollowEnabled 와 같다
// (env 가 읽히는 값이면 env, 아니면 pref; on/true/1/yes/enabled = 켬, 읽을 수 없거나 없으면 꺼짐).
export function isLeftDragPanEnabled(opts = {}) {
  const { env = null, prefs = null, readPref = null } = opts && typeof opts === 'object' ? opts : {};
  try {
    if (env && typeof env.get === 'function') {
      const envParsed = parseShapeFollowToken(env.get(LEFT_DRAG_PAN_FLAG));
      if (envParsed !== null) return envParsed;
    }
  } catch { /* ignore env read error */ }
  try {
    if (typeof readPref === 'function') {
      const prefParsed = parseShapeFollowToken(readPref(LEFT_DRAG_PAN_PREF));
      if (prefParsed !== null) return prefParsed;
    }
  } catch { /* ignore pref read error */ }
  try {
    if (prefs) {
      const boolType = Number.isInteger(prefs.PREF_BOOL) ? prefs.PREF_BOOL : 128;
      const strType = Number.isInteger(prefs.PREF_STRING) ? prefs.PREF_STRING : 32;
      const type = typeof prefs.getPrefType === 'function' ? prefs.getPrefType(LEFT_DRAG_PAN_PREF) : 0;
      if (type === boolType && typeof prefs.getBoolPref === 'function') {
        return prefs.getBoolPref(LEFT_DRAG_PAN_PREF, false) === true;
      }
      if ((type === strType || type === 0) && typeof prefs.getStringPref === 'function') {
        const prefParsed = parseShapeFollowToken(prefs.getStringPref(LEFT_DRAG_PAN_PREF, ''));
        if (prefParsed !== null) return prefParsed;
      }
    }
  } catch { /* ignore pref read error */ }
  return false;
}

// 임시 이름 (Lane MARQUEESHAPE, default off): the canvas shapes that ride along when `card` is dragged.
// Same rule as resolveMoveSeedIds: only when the dragged card is itself part of the selection, and only selected,
// live, on-canvas shapes (not inside a card or the side dock, not hidden, not being drawn or typed into).
export function resolveFollowShapes(card, selectedShapes = [], opts = {}) {
  const { layer = null } = opts && typeof opts === 'object' ? opts : {};
  try {
    if (!card?.id || !card.classList?.contains?.('egd-entity-selected')) return [];
  } catch { return []; }
  if (!Array.isArray(selectedShapes) || !selectedShapes.length) return [];
  const out = [];
  const seen = new Set();
  for (const shape of selectedShapes) {
    try {
      if (!shape?.id || shape === card || seen.has(shape)) continue;
      if (shape.isConnected === false || shape.hidden === true) continue;
      const cls = shape.classList;
      if (!cls?.contains?.('egd-canvas-shape') || !cls.contains('egd-entity-selected')) continue;
      if (cls.contains('egd-canvas-shape-drawing') || shape.dataset?.editing === 'true') continue;
      if (shape.closest?.('.egd-canvas-card, .egd-side-dock-card')) continue;
      if (layer && typeof layer.contains === 'function' && !layer.contains(shape)) continue;
      seen.add(shape);
      out.push(shape);
    } catch { continue; }
  }
  return out;
}

// 임시 이름
export function resolveMoveSeedIds(card, selectedCardIds = []) {
  let cardId;
  let isSelected = false;
  try {
    cardId = card?.id;
    if (!cardId) return [];
    isSelected = Boolean(card.classList?.contains?.('egd-entity-selected'));
  } catch { return []; }
  if (!isSelected || !Array.isArray(selectedCardIds) || !selectedCardIds.length) {
    return [cardId];
  }
  const seen = new Set([cardId]);
  const seeds = [cardId];
  for (const id of selectedCardIds) {
    if (typeof id === 'string' && id && !seen.has(id)) {
      seen.add(id);
      seeds.push(id);
    }
  }
  return seeds;
}
