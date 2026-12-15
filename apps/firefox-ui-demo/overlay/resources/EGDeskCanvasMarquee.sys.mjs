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
  if (!target) return false;
  if (typeof target.closest === 'function' && target.closest(SPATIAL_FRAME_EXCLUDED_SELECTOR)) {
    return true;
  }
  const classList = target.classList;
  if (classList && typeof classList.contains === 'function') {
    for (const cls of SPATIAL_FRAME_EXCLUDED_CLASSES) {
      if (classList.contains(cls)) return true;
    }
  }
  return false;
}

// 임시 이름
export function isEmptyDeskTarget(target, { viewport = null, layer = null } = {}) {
  if (!target || isSpatialFrameTarget(target)) return false;
  return target === viewport
    || target === layer
    || !!target.classList?.contains?.('egd-board-region');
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
export function hasLeftDragPanMoved(startX, startY, x, y, { thresholdPx = LEFT_DRAG_PAN_THRESHOLD_PX } = {}) {
  if (![startX, startY, x, y].every(Number.isFinite)) return false;
  const limit = Number.isFinite(thresholdPx) && thresholdPx >= 0 ? thresholdPx : LEFT_DRAG_PAN_THRESHOLD_PX;
  return Math.hypot(x - startX, y - startY) > limit;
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
  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
    hasArea: width > threshold && height > threshold,
  };
}

// 임시 이름
export function collectMarqueeHits(marqueeRect, candidates, options = {}) {
  if (!marqueeRect || !marqueeRect.hasArea || !Array.isArray(candidates)) return [];
  const {
    layer = null,
    isCardFullscreen = null,
    isHiddenAnnotation = null,
  } = options && typeof options === 'object' ? options : {};
  const hits = [];
  for (const entity of candidates) {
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
    let rect = null;
    try { rect = entity.getBoundingClientRect(); } catch { continue; }
    if (!rect) continue;
    const w = Number.isFinite(rect.width) ? rect.width : (rect.right - rect.left);
    const h = Number.isFinite(rect.height) ? rect.height : (rect.bottom - rect.top);
    if (!(w > 0 && h > 0)) continue;
    if (rect.right >= marqueeRect.left && rect.left <= marqueeRect.right
      && rect.bottom >= marqueeRect.top && rect.top <= marqueeRect.bottom) {
      hits.push(entity);
    }
  }
  return hits;
}

// 임시 이름
export function isMarqueeCancelKey(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.isComposing === true || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return false;
  return ev.key === 'Escape' || ev.code === 'Escape';
}

// 임시 이름
export function snapshotMarqueeSelection(doc, activeEntityId = null) {
  const raw = Array.from(doc?.querySelectorAll?.('.egd-entity-selected') || []);
  const entities = [];
  const seen = new Set();
  for (const node of raw) {
    if (!node || node.isConnected === false || seen.has(node)) continue;
    seen.add(node);
    entities.push(node);
  }
  let active = null;
  if (activeEntityId && typeof doc?.getElementById === 'function') {
    const byId = doc.getElementById(activeEntityId);
    if (byId && byId.isConnected !== false) active = byId;
  }
  if (!active && typeof doc?.querySelector === 'function') {
    const byClass = doc.querySelector('.egd-entity-active');
    if (byClass && byClass.isConnected !== false) active = byClass;
  }
  if (!active && activeEntityId) {
    active = entities.find((n) => n.id === activeEntityId) || null;
  }
  if (!active) {
    active = entities.find((n) => n.classList?.contains?.('egd-entity-active')) || null;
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
    if (!node || node.isConnected === false || seen.has(node)) continue;
    seen.add(node);
    entities.push(node);
  }
  const active = snapshot.active && snapshot.active.isConnected !== false && seen.has(snapshot.active)
    ? snapshot.active
    : (entities[0] || null);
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
export function isMarqueeShapeFollowEnabled({ env = null, prefs = null, readPref = null } = {}) {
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
export function isLeftDragPanEnabled({ env = null, prefs = null, readPref = null } = {}) {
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
export function resolveFollowShapes(card, selectedShapes = [], { layer = null } = {}) {
  if (!card?.id || !card.classList?.contains?.('egd-entity-selected')) return [];
  if (!Array.isArray(selectedShapes) || !selectedShapes.length) return [];
  const out = [];
  const seen = new Set();
  for (const shape of selectedShapes) {
    if (!shape?.id || shape === card || seen.has(shape)) continue;
    if (shape.isConnected === false || shape.hidden === true) continue;
    const cls = shape.classList;
    if (!cls?.contains?.('egd-canvas-shape') || !cls.contains('egd-entity-selected')) continue;
    if (cls.contains('egd-canvas-shape-drawing') || shape.dataset?.editing === 'true') continue;
    if (shape.closest?.('.egd-canvas-card, .egd-side-dock-card')) continue;
    if (layer && typeof layer.contains === 'function' && !layer.contains(shape)) continue;
    seen.add(shape);
    out.push(shape);
  }
  return out;
}

// 임시 이름
export function resolveMoveSeedIds(card, selectedCardIds = []) {
  if (!card?.id) return [];
  if (!card.classList?.contains?.('egd-entity-selected') || !Array.isArray(selectedCardIds) || !selectedCardIds.length) {
    return [card.id];
  }
  const seen = new Set([card.id]);
  const seeds = [card.id];
  for (const id of selectedCardIds) {
    if (typeof id === 'string' && id && !seen.has(id)) {
      seen.add(id);
      seeds.push(id);
    }
  }
  return seeds;
}
