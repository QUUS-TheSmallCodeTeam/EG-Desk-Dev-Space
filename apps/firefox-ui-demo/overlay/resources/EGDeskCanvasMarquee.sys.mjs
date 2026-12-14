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

// 임시 이름
export function resolveEmptyCanvasMouseDownAction(ev, ctx = {}) {
  if (!ev || typeof ev !== 'object') return 'ignore';
  if (ev.button === 1) return 'pan';
  if (ev.button !== 0) return 'ignore';
  if (ctx.boardDrawHandled) return 'board-draw';
  if (ctx.placeOntologyHandled) return 'place-ontology-board-draw';
  if (ev.metaKey) return 'pan';
  const tool = ctx.activeTool || 'select';
  if (ctx.panModifier || tool === 'hand') return 'pan';
  if (tool === 'label') return 'label';
  if (tool === 'pencil') return 'pencil';
  if (ctx.isShapeTool) return 'shape';
  return 'marquee';
}

// 임시 이름
export function computeMarqueeRect(startX, startY, endX, endY, { minDragPx = 4 } = {}) {
  const sx = Number.isFinite(startX) ? startX : 0;
  const sy = Number.isFinite(startY) ? startY : 0;
  const ex = Number.isFinite(endX) ? endX : sx;
  const ey = Number.isFinite(endY) ? endY : sy;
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
    hasArea: width > minDragPx && height > minDragPx,
  };
}

// 임시 이름
export function collectMarqueeHits(marqueeRect, candidates, options = {}) {
  if (!marqueeRect || !marqueeRect.hasArea || !Array.isArray(candidates)) return [];
  const {
    layer = null,
    isCardFullscreen = null,
    isHiddenAnnotation = null,
  } = options;
  const hits = [];
  for (const entity of candidates) {
    if (!entity || entity.isConnected === false || entity.hidden === true) continue;
    if (entity.classList?.contains?.('egd-side-dock-card')) continue;
    if (layer && entity.parentNode && entity.parentNode !== layer) continue;
    if (entity.classList?.contains?.('egd-card-fullscreen')) continue;
    if (typeof isCardFullscreen === 'function' && isCardFullscreen(entity)) continue;
    if (typeof isHiddenAnnotation === 'function' && isHiddenAnnotation(entity)) continue;
    if (typeof entity.getBoundingClientRect !== 'function') continue;
    const rect = entity.getBoundingClientRect();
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
