// EGDeskEntityFrames: pure spatial model + DOM frame controller for live
// Ontology-on-Canvas Entity Group Frames (e.g. a subject frame wrapping live
// Browser/File/Terminal cards, drag-to-bind by card center hit-test, group
// movement, semantic tile collapse/expand, and JSON persistence snapshots).
// Pure ES module: cross-realm safe (no built-in instanceof checks, no DOM
// globals required for pure math/store helpers).

import { setSystemTimeout, clearSystemTimeout } from './EGDeskSystemTimer.sys.mjs';
import { SCREEN_LABELS_WORLD_FIXED_ATTR, frameNameBox } from './EGDeskScreenLabels.sys.mjs';

export const ENTITY_FRAME_STORAGE_VERSION = 1;
export const ENTITY_FRAME_EVENT_PROMOTE = ['egdesk', 'ontology', 'promote', 'frame'].join('-');
export const ENTITY_FRAME_EVENT_SYNC = ['egdesk', 'entity', 'frame', 'sync'].join('-');

export const ENTITY_FRAME_DEFAULT_PAD = Object.freeze({
  padX: 24,
  padTop: 64,
  padBottom: 24,
});

export const ENTITY_FRAME_CHROME_BAR_CLEARANCE = 32;

export const ENTITY_FRAME_SAFE_LEFT_INSET = 112;

export const ENTITY_FRAME_DEFAULT_EMPTY_SIZE = Object.freeze({
  width: 320,
  height: 180,
});

export const ENTITY_FRAME_COLLAPSED_SIZE = Object.freeze({
  width: 240,
  height: 84,
});

export const ENTITY_FRAME_COPY = Object.freeze({
  promoteButton: '관련 카드 묶기',
  promoteHint: '이 주제와 관련된 카드를 책상에 한 묶음으로 놓습니다',
  cardCountBadge: (count) => `${nonNegativeInt(count, 0)}개 카드`,
  factCountBadge: (count) => `사실 ${nonNegativeInt(count, 0)}건`,
  collapseLabel: '접기',
  expandLabel: '펼치기',
  expandHint: '클릭하여 하위 레이어 펼치기',
  inspectLabel: '기억',
  inspectTitle: '기억 지도에서 이 주제 보기',
  emptyHint: '카드를 끌어다 놓아 묶기',
  untitled: '이름 없는 주제',
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'symbol') return NaN;
  if (typeof value === 'string' && value.trim() === '') return NaN;
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
}

function finiteNumber(value, fallback) {
  const num = toFiniteNumber(value);
  return Number.isFinite(num) ? num : fallback;
}

function nonNegativeInt(value, fallback = 0) {
  const parsed = toFiniteNumber(value);
  if (!Number.isFinite(parsed)) return fallback;
  const num = Math.floor(parsed);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

const ENTITY_FRAME_LAYER_DESC_MAX_LEN = 280;

function cleanString(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
}

function cleanLayerDescription(value) {
  if (typeof value !== 'string') return '';
  const safe = typeof value.toWellFormed === 'function' ? value.toWellFormed() : value;
  const trimmed = safe.replace(/\r/g, '').trim();
  if (!trimmed) return '';
  return trimmed.length <= ENTITY_FRAME_LAYER_DESC_MAX_LEN
    ? trimmed
    : trimmed.slice(0, ENTITY_FRAME_LAYER_DESC_MAX_LEN).trimEnd();
}

function slugifyId(raw) {
  const safe = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9가-힣_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return safe || 'entity';
}

function uniqueStringIds(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const id = cleanString(String(raw ?? ''));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Normalizes a rect in { x, y, width, height }, { left, top, width, height },
 * or { left, top, right, bottom } form into a plain { x, y, width, height } rect.
 */
export function normalizeEntityRect(value) {
  if (!isPlainObject(value)) return null;
  let x;
  let y;
  let width;
  let height;
  const vx = toFiniteNumber(value.x);
  const vy = toFiniteNumber(value.y);
  const vw = toFiniteNumber(value.width);
  const vh = toFiniteNumber(value.height);
  const vl = toFiniteNumber(value.left);
  const vt = toFiniteNumber(value.top);
  const vr = toFiniteNumber(value.right);
  const vb = toFiniteNumber(value.bottom);
  if (
    Number.isFinite(vx)
    && Number.isFinite(vy)
    && Number.isFinite(vw)
    && Number.isFinite(vh)
  ) {
    x = vx;
    y = vy;
    width = vw;
    height = vh;
  } else if (
    Number.isFinite(vl)
    && Number.isFinite(vt)
    && Number.isFinite(vw)
    && Number.isFinite(vh)
  ) {
    x = vl;
    y = vt;
    width = vw;
    height = vh;
  } else if (
    Number.isFinite(vl)
    && Number.isFinite(vt)
    && Number.isFinite(vr)
    && Number.isFinite(vb)
  ) {
    x = vl;
    y = vt;
    width = vr - vl;
    height = vb - vt;
  } else {
    return null;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) return null;
  return { x, y, width, height };
}

/**
 * Computes the padded bounding rect around one or more card rects.
 * Accepts an array of rects or a Map / plain dictionary of { [cardId]: rect }.
 */
export function computeEntityFrameBounds(
  cardRects,
  {
    padX = ENTITY_FRAME_DEFAULT_PAD.padX,
    padTop = ENTITY_FRAME_DEFAULT_PAD.padTop,
    padBottom = ENTITY_FRAME_DEFAULT_PAD.padBottom,
    minWidth = 0,
    minHeight = 0,
    fallbackRect = null,
  } = {},
) {
  const rawList = [];
  if (Array.isArray(cardRects)) {
    rawList.push(...cardRects);
  } else if (cardRects && typeof cardRects.values === 'function') {
    for (const val of cardRects.values()) rawList.push(val);
  } else if (isPlainObject(cardRects)) {
    for (const val of Object.values(cardRects)) rawList.push(val);
  }

  const rects = rawList.map(normalizeEntityRect).filter(Boolean);
  if (!rects.length) {
    return normalizeEntityRect(fallbackRect);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }

  const px = Math.max(0, finiteNumber(padX, ENTITY_FRAME_DEFAULT_PAD.padX));
  const pt = Math.max(0, finiteNumber(padTop, ENTITY_FRAME_DEFAULT_PAD.padTop));
  const pb = Math.max(0, finiteNumber(padBottom, ENTITY_FRAME_DEFAULT_PAD.padBottom));
  const mw = Math.max(0, finiteNumber(minWidth, 0));
  const mh = Math.max(0, finiteNumber(minHeight, 0));

  return {
    x: minX - px,
    y: minY - pt,
    width: Math.max(mw, (maxX - minX) + px * 2),
    height: Math.max(mh, (maxY - minY) + pt + pb),
  };
}

/**
 * Shifts a frame bounding rect right when its left edge falls inside the left-rail
 * safe inset zone, returning the adjusted bounds and the horizontal delta applied.
 */
export function clampEntityFrameBoundsToSafeLeft(
  bounds,
  { minLeft = ENTITY_FRAME_SAFE_LEFT_INSET } = {},
) {
  const rect = normalizeEntityRect(bounds);
  if (!rect) return { bounds: null, shiftX: 0 };
  const safeMin = toFiniteNumber(minLeft);
  if (!Number.isFinite(safeMin) || rect.x >= safeMin) {
    return { bounds: { ...rect }, shiftX: 0 };
  }
  const shiftX = safeMin - rect.x;
  return {
    bounds: { ...rect, x: safeMin },
    shiftX,
  };
}

/**
 * Returns the center point { x, y } of a world rect, or null if invalid.
 */
export function rectCenter(rect) {
  const normalized = normalizeEntityRect(rect);
  if (!normalized) return null;
  const x = normalized.x + normalized.width / 2;
  const y = normalized.y + normalized.height / 2;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/**
 * Returns true if a point { x, y } lies inside rect (expanded by optional margin).
 */
export function isPointInsideRect(point, rect, margin = 0) {
  if (!isPlainObject(point)) return false;
  const px = toFiniteNumber(point.x);
  const py = toFiniteNumber(point.y);
  const normalized = normalizeEntityRect(rect);
  if (!Number.isFinite(px) || !Number.isFinite(py) || !normalized) return false;
  const m = finiteNumber(margin, 0);
  return (
    px >= normalized.x - m
    && px <= normalized.x + normalized.width + m
    && py >= normalized.y - m
    && py <= normalized.y + normalized.height + m
  );
}

/**
 * Returns the displayed world rect of a frame: anchored at top-left (bounds.x, bounds.y)
 * using collapsedSize when collapsed, or full bounds when expanded.
 */
export function resolveEntityFrameDisplayRect(frame) {
  if (!isPlainObject(frame)) return null;
  const bounds = normalizeEntityRect(frame.bounds);
  if (!bounds) return null;
  if (frame.collapsed === true) {
    const cw = Math.max(120, finiteNumber(frame.collapsedSize?.width, ENTITY_FRAME_COLLAPSED_SIZE.width));
    const ch = Math.max(48, finiteNumber(frame.collapsedSize?.height, ENTITY_FRAME_COLLAPSED_SIZE.height));
    return { x: bounds.x, y: bounds.y, width: cw, height: ch };
  }
  return { ...bounds };
}

/**
 * Finds the smallest (most specific) expanded Entity Frame whose bounds contain
 * (worldX, worldY) and that does NOT already contain excludeCardId.
 */
export function findEntityFrameAtPoint(frames, worldX, worldY, excludeCardId = null) {
  const px = toFiniteNumber(worldX);
  const py = toFiniteNumber(worldY);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const list = Array.isArray(frames) ? frames : [];
  const exclude = cleanString(excludeCardId);
  let best = null;
  let bestArea = Infinity;

  for (const frame of list) {
    if (!isPlainObject(frame)) continue;
    const fid = cleanString(frame.frameId || frame.id);
    if (!fid) continue;
    if (frame.collapsed === true) continue;
    if (exclude && Array.isArray(frame.cardIds) && frame.cardIds.includes(exclude)) continue;
    const displayRect = resolveEntityFrameDisplayRect(frame);
    if (!displayRect) continue;
    if (!isPointInsideRect({ x: px, y: py }, displayRect, 0)) continue;
    const area = displayRect.width * displayRect.height;
    if (area < bestArea || (area === bestArea && (frame.updatedAt || 0) >= (best?.updatedAt || 0))) {
      best = frame;
      bestArea = area;
    }
  }

  if (!best) return null;
  const resolvedId = cleanString(best.frameId || best.id);
  return {
    ...best,
    id: resolvedId,
    frameId: resolvedId,
  };
}

/**
 * Hit-tests a dragged card's center against a list of frames.
 * When multiple frames overlap the center, returns the smallest-area (innermost) frame.
 */
export function hitTestEntityFrameForCard(frames, cardRect, { excludeCollapsed = false, margin = 0 } = {}) {
  const center = rectCenter(cardRect);
  if (!center) return null;
  const list = Array.isArray(frames) ? frames : [];
  let best = null;
  let bestArea = Infinity;

  for (const frame of list) {
    if (!isPlainObject(frame) || !cleanString(frame.frameId)) continue;
    if (excludeCollapsed === true && frame.collapsed === true) continue;
    const displayRect = resolveEntityFrameDisplayRect(frame);
    if (!displayRect) continue;
    if (!isPointInsideRect(center, displayRect, margin)) continue;
    const area = displayRect.width * displayRect.height;
    if (area < bestArea || (area === bestArea && (frame.updatedAt || 0) >= (best?.updatedAt || 0))) {
      best = frame;
      bestArea = area;
    }
  }

  if (!best) return null;
  return {
    frame: best,
    frameId: best.frameId,
    subjectId: best.subjectId,
    center,
  };
}

function cloneFrame(frame) {
  if (!frame) return null;
  return {
    frameId: frame.frameId,
    subjectId: frame.subjectId,
    label: frame.label,
    cardIds: frame.cardIds.slice(),
    factCount: frame.factCount,
    factSummary: frame.factSummary,
    layerDescription: cleanLayerDescription(frame.layerDescription),
    bounds: { ...frame.bounds },
    collapsed: frame.collapsed === true,
    collapsedSize: { ...frame.collapsedSize },
    colorTone: frame.colorTone,
    createdAt: frame.createdAt,
    updatedAt: frame.updatedAt,
  };
}

function lookupCardRect(cardId, cardRects, getCardRect) {
  if (cardRects) {
    if (typeof cardRects.get === 'function') {
      const hit = normalizeEntityRect(cardRects.get(cardId));
      if (hit) return hit;
    } else if (isPlainObject(cardRects) && Object.hasOwn(cardRects, cardId)) {
      const hit = normalizeEntityRect(cardRects[cardId]);
      if (hit) return hit;
    }
  }
  if (typeof getCardRect === 'function') {
    const hit = normalizeEntityRect(getCardRect(cardId));
    if (hit) return hit;
  }
  return null;
}

/**
 * Pure spatial state store for live Canvas Entity Frames.
 * Enforces single-frame ownership per card, lossless bounds preservation on
 * collapse, group movement of bound cards, and versioned JSON snapshots.
 */
export function createEntityFrameStore(options = {}) {
  const getCardRect = typeof options.getCardRect === 'function' ? options.getCardRect : null;
  const setCardPosition = typeof options.setCardPosition === 'function' ? options.setCardPosition : null;
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const pad = {
    padX: Math.max(0, finiteNumber(options.pad?.padX, ENTITY_FRAME_DEFAULT_PAD.padX)),
    padTop: Math.max(0, finiteNumber(options.pad?.padTop, ENTITY_FRAME_DEFAULT_PAD.padTop)),
    padBottom: Math.max(0, finiteNumber(options.pad?.padBottom, ENTITY_FRAME_DEFAULT_PAD.padBottom)),
  };
  const getPadTop = typeof options.getPadTop === 'function' ? options.getPadTop : null;
  const resolvePad = () => {
    if (!getPadTop) return pad;
    try {
      const nextTop = finiteNumber(getPadTop(), pad.padTop);
      return nextTop >= 0 && nextTop !== pad.padTop ? { ...pad, padTop: nextTop } : pad;
    } catch {
      return pad;
    }
  };
  const emptySize = {
    width: Math.max(160, finiteNumber(options.emptySize?.width, ENTITY_FRAME_DEFAULT_EMPTY_SIZE.width)),
    height: Math.max(100, finiteNumber(options.emptySize?.height, ENTITY_FRAME_DEFAULT_EMPTY_SIZE.height)),
  };
  const defaultCollapsedSize = {
    width: Math.max(140, finiteNumber(options.collapsedSize?.width, ENTITY_FRAME_COLLAPSED_SIZE.width)),
    height: Math.max(56, finiteNumber(options.collapsedSize?.height, ENTITY_FRAME_COLLAPSED_SIZE.height)),
  };
  const getSafeMinLeft = typeof options.getSafeMinLeft === 'function' ? options.getSafeMinLeft : null;

  const resolveSafeMinLeft = () => {
    if (!getSafeMinLeft) return null;
    try {
      const val = Number(getSafeMinLeft());
      return Number.isFinite(val) ? val : null;
    } catch {
      return null;
    }
  };

  const nudgeFrameRightOfLeftRail = (frame, cardRects = null, extraCardId = null, extraCardRect = null) => {
    const minLeft = resolveSafeMinLeft();
    if (minLeft === null || !frame?.bounds) return 0;
    const { bounds: shifted, shiftX } = clampEntityFrameBoundsToSafeLeft(frame.bounds, { minLeft });
    if (!(shiftX > 0) || !shifted) return 0;
    frame.bounds = shifted;
    if (setCardPosition && frame.cardIds.length > 0) {
      for (const cid of frame.cardIds) {
        const curRect = (extraCardId && cid === extraCardId && extraCardRect)
          ? normalizeEntityRect(extraCardRect)
          : lookupCardRect(cid, cardRects, getCardRect);
        if (!curRect) continue;
        try {
          setCardPosition(cid, curRect.x + shiftX, curRect.y);
        } catch {
          /* isolate card move hook */
        }
      }
    }
    return shiftX;
  };

  const frames = new Map();
  let conceptLinks = [];
  // Authorization belongs to a live graph response, not the frame snapshot.
  // Keep its projection separate; do not emit a persistence change for it.
  let graphConceptLinks = [];

  const normalizeConceptLinks = (rawLinks) => {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(rawLinks) ? rawLinks : []) {
      if (!isPlainObject(raw)) continue;
      const fromFrameId = cleanString(raw.fromFrameId);
      const toFrameId = cleanString(raw.toFrameId);
      if (!fromFrameId || !toFrameId || fromFrameId === toFrameId) continue;
      const key = `${fromFrameId}->${toFrameId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: cleanString(raw.id) || key,
        fromFrameId,
        toFrameId,
        kind: ['causal', 'temporal', 'reference'].includes(raw.kind) ? raw.kind : 'causal',
        label: String(raw.label || '').trim().slice(0, 40),
      });
      if (out.length >= 64) break;
    }
    return out;
  };
  let seq = 0;

  const emit = (detail) => {
    if (!onChange) return;
    try {
      onChange(detail);
    } catch {
      /* listener isolation */
    }
  };

  const findInternalBySubject = (subjectId) => {
    const clean = cleanString(subjectId);
    if (!clean) return null;
    for (const frame of frames.values()) {
      if (frame.subjectId === clean) return frame;
    }
    return null;
  };

  const findInternalForCard = (cardId) => {
    const clean = cleanString(cardId);
    if (!clean) return null;
    for (const frame of frames.values()) {
      if (frame.cardIds.includes(clean)) return frame;
    }
    return null;
  };

  const nextFrameId = (subjectId, explicitFrameId) => {
    const explicit = cleanString(explicitFrameId);
    if (explicit) return explicit;
    const base = `eframe:${slugifyId(subjectId)}`;
    if (!frames.has(base)) return base;
    seq += 1;
    let candidate = `${base}-${seq}`;
    while (frames.has(candidate)) {
      seq += 1;
      candidate = `${base}-${seq}`;
    }
    return candidate;
  };

  const collectRectsForFrame = (frame, cardRects, extraCardId = null, extraCardRect = null) => {
    const out = [];
    for (const cid of frame.cardIds) {
      let rect = null;
      if (extraCardId && cid === extraCardId && extraCardRect) {
        rect = normalizeEntityRect(extraCardRect);
      }
      if (!rect) rect = lookupCardRect(cid, cardRects, getCardRect);
      if (rect) out.push(rect);
    }
    return out;
  };

  const detachCardFromOtherFrames = (cardId, keepFrameId, cardRects) => {
    let previousFrameId = null;
    for (const other of frames.values()) {
      if (other.frameId === keepFrameId) continue;
      const idx = other.cardIds.indexOf(cardId);
      if (idx < 0) continue;
      other.cardIds.splice(idx, 1);
      previousFrameId = other.frameId;
      const remainingRects = collectRectsForFrame(other, cardRects);
      if (remainingRects.length) {
        other.bounds = computeEntityFrameBounds(remainingRects, resolvePad());
      }
      other.updatedAt = now();
    }
    return previousFrameId;
  };

  const promoteSubjectToFrame = ({
    subjectId,
    label,
    cardIds = [],
    factCount,
    factSummary: rawFactSummary,
    summary,
    layerDescription: rawLayerDescription,
    cardRects = null,
    origin = null,
    bounds = null,
    frameId = null,
    colorTone = null,
    allowDuplicateSubject = false,
    skipLeftNudge = false,
  } = {}) => {
    const factSummary = typeof rawFactSummary === 'string'
      ? rawFactSummary
      : (typeof summary === 'string' ? summary : undefined);
    const cleanSubject = cleanString(subjectId);
    const cleanLabel = cleanString(label) || cleanSubject || ENTITY_FRAME_COPY.untitled;
    const normalizedSubject = cleanSubject || `subject:${slugifyId(cleanLabel)}`;
    const cleanCards = uniqueStringIds(cardIds);
    const ts = now();

    const existing = cleanString(frameId)
      ? (allowDuplicateSubject
          ? frames.get(cleanString(frameId))
          : (frames.get(cleanString(frameId)) || findInternalBySubject(normalizedSubject)))
      : findInternalBySubject(normalizedSubject);

    if (existing) {
      existing.label = cleanLabel;
      if (factCount !== undefined) existing.factCount = nonNegativeInt(factCount, existing.factCount);
      if (typeof factSummary === 'string') existing.factSummary = factSummary.trim();
      if (typeof rawLayerDescription === 'string') existing.layerDescription = cleanLayerDescription(rawLayerDescription);
      if (colorTone !== undefined && colorTone !== null) existing.colorTone = cleanString(colorTone, null);
      let addedAnyCard = false;
      for (const cid of cleanCards) {
        detachCardFromOtherFrames(cid, existing.frameId, cardRects);
        if (!existing.cardIds.includes(cid)) {
          existing.cardIds.push(cid);
          addedAnyCard = true;
        }
      }
      const explicitUpdateBounds = normalizeEntityRect(bounds);
      const rects = collectRectsForFrame(existing, cardRects);
      if (rects.length) {
        existing.bounds = computeEntityFrameBounds(rects, resolvePad());
        if (addedAnyCard && !explicitUpdateBounds && !skipLeftNudge) {
          nudgeFrameRightOfLeftRail(existing, cardRects);
        }
      } else if (explicitUpdateBounds) {
        existing.bounds = explicitUpdateBounds;
      }
      existing.updatedAt = ts;
      const snapshot = cloneFrame(existing);
      emit({ type: 'promote', created: false, frameId: existing.frameId, subjectId: existing.subjectId, frame: snapshot });
      return { frame: snapshot, created: false };
    }

    const id = nextFrameId(normalizedSubject, frameId);
    for (const cid of cleanCards) {
      detachCardFromOtherFrames(cid, id, cardRects);
    }

    const initialRects = [];
    for (const cid of cleanCards) {
      const r = lookupCardRect(cid, cardRects, getCardRect);
      if (r) initialRects.push(r);
    }
    const explicitBounds = normalizeEntityRect(bounds);
    const safeMinLeft = resolveSafeMinLeft();
    const rawOriginX = finiteNumber(origin?.x, 120);
    const defaultOriginX = (!explicitBounds && safeMinLeft !== null)
      ? Math.max(rawOriginX, safeMinLeft)
      : rawOriginX;
    const defaultOriginY = finiteNumber(origin?.y, 120);
    const fallback = explicitBounds || {
      x: defaultOriginX,
      y: defaultOriginY,
      width: emptySize.width,
      height: emptySize.height,
    };
    const computedBounds = initialRects.length
      ? computeEntityFrameBounds(initialRects, { ...resolvePad(), fallbackRect: fallback })
      : fallback;

    const record = {
      frameId: id,
      subjectId: normalizedSubject,
      label: cleanLabel,
      cardIds: cleanCards.slice(),
      factCount: nonNegativeInt(factCount, 0),
      factSummary: typeof factSummary === 'string' ? factSummary.trim() : '',
      layerDescription: typeof rawLayerDescription === 'string' ? cleanLayerDescription(rawLayerDescription) : '',
      bounds: computedBounds,
      collapsed: false,
      collapsedSize: { ...defaultCollapsedSize },
      colorTone: cleanString(colorTone, null),
      createdAt: ts,
      updatedAt: ts,
    };
    if (!explicitBounds && !skipLeftNudge) {
      nudgeFrameRightOfLeftRail(record, cardRects);
    }
    frames.set(id, record);
    const snapshot = cloneFrame(record);
    emit({ type: 'promote', created: true, frameId: id, subjectId: record.subjectId, frame: snapshot });
    return { frame: snapshot, created: true };
  };

  const bindCardToFrame = (
    frameId,
    cardId,
    { cardRect = null, cardRects = null, requireHitTest = false, margin = 0 } = {},
  ) => {
    const frame = frames.get(cleanString(frameId));
    const cleanCard = cleanString(cardId);
    if (!frame || !cleanCard) {
      return { bound: false, reason: !frame ? 'frame-not-found' : 'invalid-card-id', frame: null };
    }

    const resolvedRect = normalizeEntityRect(cardRect) || lookupCardRect(cleanCard, cardRects, getCardRect);
    if (requireHitTest === true) {
      const center = rectCenter(resolvedRect);
      const targetRect = resolveEntityFrameDisplayRect(frame);
      if (!center || !targetRect || !isPointInsideRect(center, targetRect, margin)) {
        return { bound: false, reason: 'outside-frame', frame: cloneFrame(frame) };
      }
    }

    const previousFrameId = detachCardFromOtherFrames(cleanCard, frame.frameId, cardRects);
    const alreadyBound = frame.cardIds.includes(cleanCard);
    if (!alreadyBound) frame.cardIds.push(cleanCard);

    const rects = collectRectsForFrame(frame, cardRects, cleanCard, resolvedRect);
    if (rects.length) {
      frame.bounds = computeEntityFrameBounds(rects, resolvePad());
      if (!alreadyBound) {
        nudgeFrameRightOfLeftRail(frame, cardRects, cleanCard, resolvedRect);
      }
    }
    frame.updatedAt = now();

    const snapshot = cloneFrame(frame);
    emit({
      type: 'bind',
      frameId: frame.frameId,
      subjectId: frame.subjectId,
      cardId: cleanCard,
      previousFrameId,
      alreadyBound,
      frame: snapshot,
    });
    return { bound: true, previousFrameId, alreadyBound, frame: snapshot };
  };

  const adoptCardIntoFrame = (frameId, cardId, options = {}) => {
    const cleanFrame = cleanString(frameId);
    const cleanCard = cleanString(cardId);
    const res = bindCardToFrame(cleanFrame, cleanCard, options);
    if (!res.bound) {
      return {
        adopted: false,
        frameId: cleanFrame || null,
        cardId: cleanCard || null,
        reason: res.reason || 'adopt-failed',
        frame: res.frame || null,
      };
    }
    return {
      adopted: true,
      frameId: res.frame.frameId,
      cardId: cleanCard,
      previousFrameId: res.previousFrameId || null,
      alreadyBound: res.alreadyBound === true,
      frame: res.frame,
    };
  };

  const unbindCardFromFrame = (frameId, cardId, { cardRects = null } = {}) => {
    const cleanCard = cleanString(cardId);
    const frame = cleanString(frameId) ? frames.get(cleanString(frameId)) : findInternalForCard(cleanCard);
    if (!frame || !cleanCard) {
      return { unbound: false, reason: !frame ? 'frame-not-found' : 'invalid-card-id', frame: null };
    }
    const idx = frame.cardIds.indexOf(cleanCard);
    if (idx < 0) {
      return { unbound: false, reason: 'card-not-bound', frame: cloneFrame(frame) };
    }
    frame.cardIds.splice(idx, 1);
    const rects = collectRectsForFrame(frame, cardRects);
    if (rects.length) {
      frame.bounds = computeEntityFrameBounds(rects, resolvePad());
    } else {
      frame.bounds = {
        x: frame.bounds.x,
        y: frame.bounds.y,
        width: Math.max(emptySize.width, Math.min(frame.bounds.width, emptySize.width)),
        height: Math.max(emptySize.height, Math.min(frame.bounds.height, emptySize.height)),
      };
    }
    frame.updatedAt = now();
    const snapshot = cloneFrame(frame);
    emit({
      type: 'unbind',
      frameId: frame.frameId,
      subjectId: frame.subjectId,
      cardId: cleanCard,
      frame: snapshot,
    });
    return { unbound: true, frame: snapshot };
  };

  const bindCardByDrop = (
    cardId,
    cardRect,
    { cardRects = null, margin = 0, excludeCollapsed = false, autoUnbindOutside = false } = {},
  ) => {
    const cleanCard = cleanString(cardId);
    if (!cleanCard) return { action: 'none', frameId: null, frame: null };
    if (!rectCenter(cardRect)) {
      const existingOwner = findInternalForCard(cleanCard);
      return {
        action: 'none',
        frameId: existingOwner ? existingOwner.frameId : null,
        frame: existingOwner ? cloneFrame(existingOwner) : null,
      };
    }
    const hit = hitTestEntityFrameForCard(Array.from(frames.values()), cardRect, { excludeCollapsed, margin });
    if (hit) {
      const res = bindCardToFrame(hit.frameId, cleanCard, { cardRect, cardRects });
      return {
        action: res.bound ? 'bound' : 'none',
        frameId: hit.frameId,
        previousFrameId: res.previousFrameId || null,
        frame: res.frame,
      };
    }
    const existingOwner = findInternalForCard(cleanCard);
    if (autoUnbindOutside === true && existingOwner) {
      const prevId = existingOwner.frameId;
      const res = unbindCardFromFrame(prevId, cleanCard, { cardRects });
      return {
        action: res.unbound ? 'unbound' : 'none',
        frameId: null,
        previousFrameId: prevId,
        frame: res.frame,
      };
    }
    return {
      action: 'none',
      frameId: existingOwner ? existingOwner.frameId : null,
      frame: existingOwner ? cloneFrame(existingOwner) : null,
    };
  };

  const moveFrameWithCards = (frameId, dx, dy, { cardRects = null } = {}) => {
    const frame = frames.get(cleanString(frameId));
    const deltaX = toFiniteNumber(dx);
    const deltaY = toFiniteNumber(dy);
    if (!frame || !Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
      return { moved: false, frame: frame ? cloneFrame(frame) : null, dx: 0, dy: 0, movedCards: [] };
    }
    if (deltaX === 0 && deltaY === 0) {
      return { moved: false, frame: cloneFrame(frame), dx: 0, dy: 0, movedCards: [] };
    }

    frame.bounds = {
      ...frame.bounds,
      x: frame.bounds.x + deltaX,
      y: frame.bounds.y + deltaY,
    };
    const movedCards = [];
    for (const cid of frame.cardIds) {
      const rect = lookupCardRect(cid, cardRects, getCardRect);
      const nextX = rect ? rect.x + deltaX : null;
      const nextY = rect ? rect.y + deltaY : null;
      movedCards.push({ cardId: cid, dx: deltaX, dy: deltaY, x: nextX, y: nextY });
      if (setCardPosition) {
        try {
          setCardPosition(cid, nextX, nextY, deltaX, deltaY);
        } catch {
          /* caller position setter isolation */
        }
      }
    }
    frame.updatedAt = now();
    const snapshot = cloneFrame(frame);
    emit({
      type: 'move',
      frameId: frame.frameId,
      subjectId: frame.subjectId,
      dx: deltaX,
      dy: deltaY,
      cardIds: snapshot.cardIds,
      movedCards,
      frame: snapshot,
    });
    return { moved: true, frame: snapshot, dx: deltaX, dy: deltaY, movedCards };
  };

  const toggleFrameCollapsed = (frameId, forceCollapsed = undefined) => {
    const frame = frames.get(cleanString(frameId));
    if (!frame) {
      return { toggled: false, collapsed: false, frame: null, displayRect: null, hiddenCardIds: [], revealedCardIds: [] };
    }
    const nextCollapsed = typeof forceCollapsed === 'boolean' ? forceCollapsed : !frame.collapsed;
    const changed = frame.collapsed !== nextCollapsed;
    frame.collapsed = nextCollapsed;
    if (changed) frame.updatedAt = now();
    const snapshot = cloneFrame(frame);
    const displayRect = resolveEntityFrameDisplayRect(snapshot);
    const hiddenCardIds = nextCollapsed ? snapshot.cardIds.slice() : [];
    const revealedCardIds = nextCollapsed ? [] : snapshot.cardIds.slice();
    if (changed) {
      emit({
        type: 'collapse',
        frameId: frame.frameId,
        subjectId: frame.subjectId,
        collapsed: nextCollapsed,
        cardIds: snapshot.cardIds,
        hiddenCardIds,
        revealedCardIds,
        displayRect,
        frame: snapshot,
      });
    }
    return {
      toggled: changed,
      collapsed: nextCollapsed,
      frame: snapshot,
      displayRect,
      hiddenCardIds,
      revealedCardIds,
    };
  };

  const setFrameBounds = (frameId, bounds) => {
    const frame = frames.get(cleanString(frameId));
    if (!frame || !bounds || typeof bounds !== 'object') return null;
    const x = toFiniteNumber(bounds.x);
    const y = toFiniteNumber(bounds.y);
    const width = toFiniteNumber(bounds.width);
    const height = toFiniteNumber(bounds.height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
    if (!(width > 0 && height > 0)) return null;
    const next = { x, y, width, height };
    const changed = (
      next.x !== frame.bounds.x
      || next.y !== frame.bounds.y
      || next.width !== frame.bounds.width
      || next.height !== frame.bounds.height
    );
    if (changed) {
      frame.bounds = next;
      frame.updatedAt = now();
      emit({ type: 'bounds', frameId: frame.frameId, subjectId: frame.subjectId, frame: cloneFrame(frame) });
    }
    return cloneFrame(frame);
  };

  const recomputeFrameBounds = (frameId, cardRects = null) => {
    const frame = frames.get(cleanString(frameId));
    if (!frame) return null;
    const rects = collectRectsForFrame(frame, cardRects);
    if (!rects.length) return cloneFrame(frame);
    const next = computeEntityFrameBounds(rects, resolvePad());
    const changed = (
      next.x !== frame.bounds.x
      || next.y !== frame.bounds.y
      || next.width !== frame.bounds.width
      || next.height !== frame.bounds.height
    );
    if (changed) {
      frame.bounds = next;
      frame.updatedAt = now();
      emit({ type: 'bounds', frameId: frame.frameId, subjectId: frame.subjectId, frame: cloneFrame(frame) });
    }
    return cloneFrame(frame);
  };

  const updateFrameMetadata = (frameId, { label, factCount, factSummary, layerDescription, colorTone } = {}) => {
    const frame = frames.get(cleanString(frameId));
    if (!frame) return null;
    let changed = false;
    const cleanLbl = cleanString(label);
    if (cleanLbl && cleanLbl !== frame.label) {
      frame.label = cleanLbl;
      changed = true;
    }
    if (factCount !== undefined) {
      const nextCount = nonNegativeInt(factCount, frame.factCount);
      if (nextCount !== frame.factCount) {
        frame.factCount = nextCount;
        changed = true;
      }
    }
    if (typeof factSummary === 'string') {
      const nextSummary = factSummary.trim();
      if (nextSummary !== frame.factSummary) {
        frame.factSummary = nextSummary;
        changed = true;
      }
    }
    if (typeof layerDescription === 'string') {
      const nextLayerDesc = cleanLayerDescription(layerDescription);
      if (nextLayerDesc !== frame.layerDescription) {
        frame.layerDescription = nextLayerDesc;
        changed = true;
      }
    }
    if (colorTone !== undefined) {
      const nextTone = cleanString(colorTone, null);
      if (nextTone !== frame.colorTone) {
        frame.colorTone = nextTone;
        changed = true;
      }
    }
    if (changed) {
      frame.updatedAt = now();
      emit({ type: 'metadata', frameId: frame.frameId, subjectId: frame.subjectId, frame: cloneFrame(frame) });
    }
    return cloneFrame(frame);
  };

  const removeFrame = (frameId) => {
    const id = cleanString(frameId);
    const existing = frames.get(id);
    if (!existing) return { removed: false, frame: null };
    frames.delete(id);
    conceptLinks = conceptLinks.filter((l) => l.fromFrameId !== id && l.toFrameId !== id);
    graphConceptLinks = graphConceptLinks.filter((l) => l.fromFrameId !== id && l.toFrameId !== id);
    const snapshot = cloneFrame(existing);
    emit({ type: 'remove', frameId: id, subjectId: existing.subjectId, frame: snapshot });
    return { removed: true, frame: snapshot };
  };

  // Provenance must survive spreading, structured cloning and JSON. Reserve
  // only the generated directional ID, not labels, kinds or legacy pair IDs.
  // A user-created replacement has a new ID (or omits it for the legacy default).
  const graphLinkId = link => 'ontology:auto:' + cleanString(link.fromFrameId) + '->' + cleanString(link.toFrameId);
  const manualLinks = links => normalizeConceptLinks((Array.isArray(links) ? links : [])
    .filter(l => isPlainObject(l) && cleanString(l.id) !== graphLinkId(l)));
  const listConceptLinks = () => normalizeConceptLinks([...conceptLinks, ...graphConceptLinks]);

  const setGraphConceptLinks = (nextLinks, frameId = null) => {
    // A promotion replaces just its incident edges. A reload replaces all of them.
    const targetFrameId = cleanString(frameId);
    const retained = targetFrameId ? graphConceptLinks.filter(l => l.fromFrameId !== targetFrameId && l.toFrameId !== targetFrameId) : [];
    const incoming = Array.isArray(nextLinks) ? nextLinks : [];
    graphConceptLinks = normalizeConceptLinks([...retained, ...incoming]).map(l => ({ ...l, id: graphLinkId(l) }));
  };

  const setConceptLinks = (nextLinks = []) => {
    conceptLinks = manualLinks(nextLinks);
    emit({ type: 'concept-links', count: conceptLinks.length });
    return listConceptLinks();
  };

  const serialize = () => ({
    version: ENTITY_FRAME_STORAGE_VERSION,
    frames: Array.from(frames.values()).map(cloneFrame),
    ...(conceptLinks.length > 0 ? { conceptLinks: conceptLinks.map(l => ({ ...l })) } : {}),
  });

  const hydrate = (input) => {
    let parsed = input;
    if (typeof input === 'string') {
      try {
        parsed = JSON.parse(input);
      } catch {
        return { ok: false, reason: 'invalid-json', count: frames.size, frames: listFrames() };
      }
    }
    if (!isPlainObject(parsed) || !Array.isArray(parsed.frames)) {
      return { ok: false, reason: 'invalid-snapshot', count: frames.size, frames: listFrames() };
    }
    frames.clear();
    const ownedCards = new Set();
    const ts = now();

    for (const raw of parsed.frames) {
      if (!isPlainObject(raw)) continue;
      const subjectId = cleanString(raw.subjectId);
      const label = cleanString(raw.label) || subjectId || ENTITY_FRAME_COPY.untitled;
      const normalizedSubject = subjectId || `subject:${slugifyId(label)}`;
      const rawExplicit = cleanString(raw.frameId);
      const id = (rawExplicit && frames.has(rawExplicit))
        ? nextFrameId(normalizedSubject, null)
        : nextFrameId(normalizedSubject, rawExplicit);
      const cardIds = uniqueStringIds(raw.cardIds).filter((cid) => {
        if (ownedCards.has(cid)) return false;
        ownedCards.add(cid);
        return true;
      });
      const bounds = normalizeEntityRect(raw.bounds) || {
        x: 120,
        y: 120,
        width: emptySize.width,
        height: emptySize.height,
      };
      const collapsedSize = {
        width: Math.max(120, finiteNumber(raw.collapsedSize?.width, defaultCollapsedSize.width)),
        height: Math.max(48, finiteNumber(raw.collapsedSize?.height, defaultCollapsedSize.height)),
      };
      frames.set(id, {
        frameId: id,
        subjectId: normalizedSubject,
        label,
        cardIds,
        factCount: nonNegativeInt(raw.factCount, 0),
        factSummary: typeof raw.factSummary === 'string' ? raw.factSummary.trim() : '',
        layerDescription: typeof raw.layerDescription === 'string' ? cleanLayerDescription(raw.layerDescription) : '',
        bounds,
        collapsed: raw.collapsed === true,
        collapsedSize,
        colorTone: cleanString(raw.colorTone, null),
        createdAt: finiteNumber(raw.createdAt, ts),
        updatedAt: finiteNumber(raw.updatedAt, ts),
      });
    }

    graphConceptLinks = [];
    conceptLinks = manualLinks(parsed.conceptLinks).filter((l) => frames.has(l.fromFrameId) && frames.has(l.toFrameId));

    const list = listFrames();
    emit({ type: 'hydrate', count: list.length, frames: list });
    return { ok: true, count: list.length, frames: list, conceptLinks: listConceptLinks() };
  };

  const buildOntologySyncPayload = (frameId) => {
    const frame = frames.get(cleanString(frameId));
    if (!frame) return null;
    return {
      kind: 'entity_frame_sync',
      version: ENTITY_FRAME_STORAGE_VERSION,
      frameId: frame.frameId,
      subjectId: frame.subjectId,
      label: frame.label,
      boundCardIds: frame.cardIds.slice(),
      factCount: frame.factCount,
      collapsed: frame.collapsed === true,
      bounds: { ...frame.bounds },
      updatedAt: frame.updatedAt,
    };
  };

  const remapCardIds = (idMap) => {
    if (!idMap || typeof idMap !== 'object') return 0;
    const lookup = typeof idMap.get === 'function'
      ? (k) => idMap.get(k)
      : (k) => (Object.prototype.hasOwnProperty.call(idMap, k) ? idMap[k] : undefined);
    const framePlans = [];
    const globalOwned = new Map();
    for (const frame of frames.values()) {
      if (!Array.isArray(frame.cardIds) || !frame.cardIds.length) continue;
      const entries = frame.cardIds.map((cid) => {
        const rawMapped = lookup(cid);
        const mapped = (typeof rawMapped === 'string' && rawMapped.trim()) ? rawMapped.trim() : cid;
        const pinned = mapped === cid;
        if (pinned && cid) globalOwned.set(cid, frame.frameId);
        return { cid, mapped, target: mapped, pinned };
      });
      framePlans.push({ frame, entries });
    }
    let rolledBack = true;
    while (rolledBack) {
      rolledBack = false;
      const claimed = new Map(globalOwned);
      for (const { frame, entries } of framePlans) {
        for (const entry of entries) {
          if (entry.pinned) continue;
          const owner = claimed.get(entry.target);
          if (owner && owner !== frame.frameId) {
            entry.target = entry.cid;
            entry.pinned = true;
            if (entry.cid) globalOwned.set(entry.cid, frame.frameId);
            rolledBack = true;
          } else if (entry.target) {
            claimed.set(entry.target, frame.frameId);
          }
        }
      }
    }
    let remapped = 0;
    for (const { frame, entries } of framePlans) {
      let changed = false;
      const next = [];
      const seen = new Set();
      for (const entry of entries) {
        if (!entry.pinned && entry.target !== entry.cid) {
          changed = true;
          remapped += 1;
        }
        if (entry.target && !seen.has(entry.target)) {
          seen.add(entry.target);
          next.push(entry.target);
        }
      }
      if (changed) frame.cardIds = next;
    }
    if (remapped > 0) emit({ type: 'remap', remapped });
    return remapped;
  };

  const getFrame = (frameId) => cloneFrame(frames.get(cleanString(frameId)) || null);
  const getFrameBySubject = (subjectId) => cloneFrame(findInternalBySubject(subjectId));
  const getFrameForCard = (cardId) => cloneFrame(findInternalForCard(cardId));
  const listFrames = () => Array.from(frames.values()).map(cloneFrame);

  return {
    promoteSubjectToFrame,
    bindCardToFrame,
    adoptCardIntoFrame,
    bindCardByDrop,
    unbindCardFromFrame,
    moveFrameWithCards,
    toggleFrameCollapsed,
    setFrameBounds,
    recomputeFrameBounds,
    updateFrameMetadata,
    removeFrame,
    remapCardIds,
    setConceptLinks,
    setGraphConceptLinks,
    listConceptLinks,
    getFrame,
    getFrameBySubject,
    getFrameForCard,
    listFrames,
    serialize,
    hydrate,
    buildOntologySyncPayload,
  };
}

/**
 * DOM controller managing live `div.egd-entity-frame` nodes on the canvas layer.
 * Keeps DOM synchronized with store state, handles collapse/expand toggles,
 * drop-target hover feedback, and pointer-based frame+cards group dragging.
 */
export const CONCEPT_ZOOM_THRESHOLDS = Object.freeze({
  macroEnter: 0.55,
  macroExit: 0.58,
  microEnter: 1.15,
});

const CARD_KIND_KOREAN_LABELS = Object.freeze({
  browser: '웹',
  file: '파일',
  memo: '메모',
  terminal: '터미널',
  chat: '대화',
  ontology: '기억',
  widget: '위젯',
  compare: '비교',
  chart: '차트',
  diagram: '도식',
  approval: '승인',
  card: '카드',
});

/**
 * Pure Concept-to-Card Semantic Zoom LOD resolver (Philosophy #3).
 * Uses hysteresis (0.55 enter / 0.58 exit) to eliminate threshold jitter,
 * and respects per-frame `pinOpen` override so pinned concepts never fold.
 */
export function resolveConceptZoomLod(zoom, { currentLod = 'meso', pinOpen = false } = {}) {
  const z = Number.isFinite(Number(zoom)) && Number(zoom) > 0 ? Number(zoom) : 1;
  if (z >= CONCEPT_ZOOM_THRESHOLDS.microEnter) return 'micro';
  if (pinOpen === true) return 'meso';
  if (currentLod === 'macro') {
    return z >= CONCEPT_ZOOM_THRESHOLDS.macroExit ? 'meso' : 'macro';
  }
  return z < CONCEPT_ZOOM_THRESHOLDS.macroEnter ? 'macro' : 'meso';
}

/**
 * Computes upward world-px offset for an expanded Entity Frame header pill at
 * low camera zoom so fixed-screen-height Layer-2 member chrome bars (32px / zoom)
 * never overlap or bury `.egd-entity-frame-header`.
 */
export function computeEntityFrameHeaderZoomOffset({
  frameTop,
  minMemberY,
  zoom = 1,
  headerBottomLocal = 44,
  chromeBarScreenPx = ENTITY_FRAME_CHROME_BAR_CLEARANCE,
  minClearanceScreenPx = 6,
} = {}) {
  const safeZoom = finiteNumber(zoom, 1);
  if (!(safeZoom > 0) || safeZoom >= 1) return 0;
  const clampedZoom = Math.max(0.2, safeZoom);
  const memberLocalY = Number.isFinite(frameTop) && Number.isFinite(minMemberY)
    ? (minMemberY - frameTop)
    : (ENTITY_FRAME_DEFAULT_PAD.padTop + chromeBarScreenPx);
  const chromeBarWorldTop = memberLocalY - (chromeBarScreenPx / clampedZoom);
  const minClearanceWorld = minClearanceScreenPx / clampedZoom;
  const requiredBottom = chromeBarWorldTop - minClearanceWorld;
  const shiftUp = Math.ceil(headerBottomLocal - requiredBottom);
  return shiftUp > 0 ? Math.min(240, shiftUp) : 0;
}

/**
 * Builds the Macro folded Concept Tile summary purely from REAL live cards
 * inside the frame (zero forced physical-object / cartoon metaphors).
 */
export function buildConceptMacroTileModel(frame, memberCards = []) {
  const safeCards = Array.isArray(memberCards) ? memberCards.filter(Boolean) : [];
  const counts = new Map();
  const previewCards = [];
  let pulseActive = false;

  for (const c of safeCards) {
    const rawKind = String(c.kind || c.cardKind || 'card').toLowerCase();
    const kind = Object.hasOwn(CARD_KIND_KOREAN_LABELS, rawKind) ? rawKind : 'card';
    counts.set(kind, (counts.get(kind) || 0) + 1);
    if (c.active || c.agentWriting) pulseActive = true;
    if (previewCards.length < 3) {
      previewCards.push({
        id: String(c.id || ''),
        kind,
        kindLabel: CARD_KIND_KOREAN_LABELS[kind],
        title: String(c.title || CARD_KIND_KOREAN_LABELS[kind]).trim().slice(0, 36),
      });
    }
  }

  const kindSummary = [...counts.entries()].map(([kind, count]) => ({
    kind,
    label: CARD_KIND_KOREAN_LABELS[kind] || '카드',
    count,
  }));

  return {
    frameId: frame?.frameId || '',
    subjectId: frame?.subjectId || '',
    title: String(frame?.label || '').trim(),
    cardCount: Math.max(safeCards.length, Array.isArray(frame?.cardIds) ? frame.cardIds.length : 0),
    kindSummary,
    previewCards,
    pulseActive,
    pinOpen: Boolean(frame?.pinOpen),
  };
}

// World pixels. Check the whole stroke corridor, not just its midpoint.
const FLOW_CLEARANCE = 10;
function flowBoxHits(x1, y1, x2, y2, box, pad = FLOW_CLEARANCE) {
  return Math.max(x1, x2) > box.x - pad && Math.min(x1, x2) < box.x + box.width + pad
    && Math.max(y1, y2) > box.y - pad && Math.min(y1, y2) < box.y + box.height + pad;
}

// Every cubic lies inside its control hull. Split only ambiguous bounds; at the
// depth limit a false positive is preferable to missing a thin obstacle.
function flowCurveHits([a, b, c, d], box, pad = FLOW_CLEARANCE, depth = 0) {
  if (!flowBoxHits(Math.min(a.x, b.x, c.x, d.x), Math.min(a.y, b.y, c.y, d.y),
    Math.max(a.x, b.x, c.x, d.x), Math.max(a.y, b.y, c.y, d.y), box, pad)) return false;
  if (depth >= 5) return true;
  const half = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  const ab = half(a, b); const bc = half(b, c); const cd = half(c, d);
  const left = half(ab, bc); const right = half(bc, cd); const center = half(left, right);
  return flowCurveHits([a, ab, left, center], box, pad, depth + 1)
    || flowCurveHits([center, right, cd, d], box, pad, depth + 1);
}

function flowCubic(x1, y1, cx, cy, ex, ey, x2, y2) {
  return {
    from: { x: x1, y: y1 }, to: { x: x2, y: y2 },
    curve: [{ x: x1, y: y1 }, { x: cx, y: cy }, { x: ex, y: ey }, { x: x2, y: y2 }],
    midpoint: { x: Math.round((x1 + 3 * cx + 3 * ex + x2) / 8), y: Math.round((y1 + 3 * cy + 3 * ey + y2) / 8) },
    d: `M ${x1} ${y1} C ${cx} ${cy}, ${ex} ${ey}, ${x2} ${y2}`,
  };
}

// Very close overlaps can expose two adjacent faces but no same-side ports.
// Round the outside corner without moving either endpoint into the other body.
function flowAroundCorner(a, b, obstacles) {
  for (const dy of [-1, 1]) {
    const face = dy < 0 ? (a.y <= b.y ? a : b) : (a.y + a.height >= b.y + b.height ? a : b);
    const side = face === a ? b : a;
    const dx = side.x + side.width / 2 >= face.x + face.width / 2 ? 1 : -1;
    const inset = Math.min(32, face.width / 2, side.height / 2);
    const x = Math.round(face.x + (dx > 0 ? face.width - inset : inset));
    const y = Math.round(face.y + (dy > 0 ? face.height : 0));
    const u = Math.round(side.x + (dx > 0 ? side.width : 0));
    const v = Math.round(side.y + (dy > 0 ? side.height - inset : inset));
    const route = face === a
      ? flowCubic(x, y, x, y + dy * 144, u + dx * 144, v, u, v)
      : flowCubic(u, v, u + dx * 144, v, x, y + dy * 144, x, y);
    if (!flowCurveHits(route.curve, a, -0.5) && !flowCurveHits(route.curve, b, -0.5)
      && !obstacles.some(rect => flowRouteHits(route, rect))) return route;
  }
  return null;
}

// Horizontal aisle (or its transpose). Both legs leave/enter the nearest
// facing border. Quadratic elbows stay inside the boxes of their endpoints.
function flowAisle(a, b, lane, vertical = false) {
  const port = (rect, other) => {
    const x = vertical ? rect.y : rect.x;
    const y = vertical ? rect.x : rect.y;
    const w = vertical ? rect.height : rect.width;
    const h = vertical ? rect.width : rect.height;
    if (lane > y - FLOW_CLEARANCE && lane < y + h + FLOW_CLEARANCE) return null;
    const border = Math.round(lane < y ? y : y + h);
    let center = Math.round(x + w / 2);
    // Overlapping endpoints can hide the preferred port. Use the wider exposed
    // part of the same edge, leaving space for the rounded elbow on approach.
    const ox = vertical ? other.y : other.x; const oy = vertical ? other.x : other.y;
    const ow = vertical ? other.height : other.width; const oh = vertical ? other.width : other.height;
    if (Math.max(lane, border) > oy - FLOW_CLEARANCE && Math.min(lane, border) < oy + oh + FLOW_CLEARANCE
      && center > ox - FLOW_CLEARANCE && center < ox + ow + FLOW_CLEARANCE) {
      const left = ox - x; const right = x + w - ox - ow;
      if (Math.max(left, right) < 2 * FLOW_CLEARANCE) return null;
      center = Math.round(left >= right ? x + left / 2 : x + w - right / 2);
    }
    return [center, border];
  };
  const from = port(a, b); const to = port(b, a);
  if (!from || !to) return null;
  const [x1, y1] = from; const [x2, y2] = to;
  const dx = Math.sign(x2 - x1); const dy = Math.sign(lane - y1); const end = Math.sign(y2 - lane);
  const span = Math.abs(x2 - x1);
  if (span < 1 && dy !== end) return null;
  const shortLeg = Math.min(Math.abs(lane - y1), Math.abs(lane - y2));
  const r = span < 8 ? Math.floor(span / 2)
    : Math.max(4, Math.min(18, Math.floor(shortLeg * 0.75), Math.floor(span * 0.35)));
  const point = (x, y) => vertical ? { x: y, y: x } : { x, y };
  const points = [point(x1, y1), point(x1, lane - dy * r), point(x1 + dx * r, lane),
    point(x2 - dx * r, lane), point(x2, lane + end * r), point(x2, y2)];
  // Test each elbow separately from its leg. The union's bounding box also
  // covers empty space between the rounded corner and the opposite frame.
  if (flowSegmentsHit(points, b, 0, 2) || flowSegmentsHit(points, a, 3, 5)) return null;
  const xy = p => p.x + ' ' + p.y;
  const [p, q, u, v, w, z] = points.map(xy);
  return {
    from: points[0], to: points[5], midpoint: point(Math.round((x1 + x2) / 2), lane),
    points, length: Math.abs(y1 - lane) + span + Math.abs(y2 - lane),
    d: 'M ' + p + ' L ' + q + ' Q ' + xy(point(x1, lane)) + ' ' + u + ' L ' + v
      + ' Q ' + xy(point(x2, lane)) + ' ' + w + ' L ' + z,
  };
}

function flowRouteHits(route, box) {
  return route.curve ? flowCurveHits(route.curve, box) : flowSegmentsHit(route.points, box);
}

function flowSegmentsHit(points, box, start = 0, end = points.length - 1) {
  for (let i = start + 1; i <= end; i++) {
    const p = points[i - 1]; const q = points[i];
    if (flowBoxHits(p.x, p.y, q.x, q.y, box)) return true;
  }
  return false;
}

// Try inner channels, nearby exterior lanes and the envelope of obstructing
// frames. The fixed candidate count avoids a visibility graph per drag tick.
function detourFlow(a, b, obstacles, exteriorOnly = false) {
  let best = null;
  for (const vertical of [false, true]) {
    const low = rect => vertical ? rect.x : rect.y;
    const high = rect => low(rect) + (vertical ? rect.width : rect.height);
    let min = Math.min(low(a), low(b)); let max = Math.max(high(a), high(b));
    let above = -Infinity; let below = Infinity;
    const top = min; const bottom = max;
    let topEdge = top; let bottomEdge = bottom;
    const lanes = new Set();
    const start = Math.min(high(a), high(b)); const gap = Math.max(low(a), low(b)) - start;
    if (!exteriorOnly && gap >= 2 * FLOW_CLEARANCE) {
      for (const t of [0.5, 0.25, 0.75]) lanes.add(Math.round(start + gap * t));
    }
    lanes.add(Math.floor(min - 64)); lanes.add(Math.ceil(max + 64));
    for (const rect of obstacles) {
      const crosses = vertical
        ? rect.y <= Math.max(a.y + a.height, b.y + b.height) && rect.y + rect.height >= Math.min(a.y, b.y)
        : rect.x <= Math.max(a.x + a.width, b.x + b.width) && rect.x + rect.width >= Math.min(a.x, b.x);
      if (!crosses) continue;
      min = Math.min(min, low(rect)); max = Math.max(max, high(rect));
      if (high(rect) <= top) above = Math.max(above, high(rect));
      else topEdge = Math.min(topEdge, low(rect));
      if (low(rect) >= bottom) below = Math.min(below, low(rect));
      else bottomEdge = Math.max(bottomEdge, high(rect));
    }
    // A fixed 64px bypass can land *inside* the next row. Probe the free
    // interval between the occupied band and its closest neighboring row.
    if (topEdge - above >= 2 * FLOW_CLEARANCE && Number.isFinite(above)) {
      lanes.add(Math.round(Math.max(topEdge - 64, (above + topEdge) / 2)));
    }
    if (below - bottomEdge >= 2 * FLOW_CLEARANCE && Number.isFinite(below)) {
      lanes.add(Math.round(Math.min(bottomEdge + 64, (bottomEdge + below) / 2)));
    }
    lanes.add(Math.floor(min - 64)); lanes.add(Math.ceil(max + 64));
    for (const lane of lanes) {
      const route = flowAisle(a, b, lane, vertical);
      if (!route || (best && best.length <= route.length)) continue;
      if (!obstacles.some(rect => flowRouteHits(route, rect))) best = route;
    }
  }
  return best;
}

// Match .egd-entity-frame-flow-label: translate(-50%, -100% - 10px)
// followed by inverse zoom about the border-box center, capped at 2x.
const flowLabelScale = zoom => Math.min(2, Math.max(1, 1 / zoom));
function placeFlowLabels(labels, boxes, routes, zoom) {
  const scale = flowLabelScale(zoom);
  const occupied = boxes.slice();
  for (const { node, size, route } of labels) {
    const width = size.width * scale; const height = size.height * scale;
    const gap = 10 + size.height / 2;
    const { x, y } = route.midpoint;
    const candidates = [{ x, y }];
    // Stay on the long straight portion of an aisle if the midpoint is busy.
    if (route.points) {
      const [, , a, b] = route.points;
      for (const t of [0.375, 0.625, 0.25, 0.75, 0.125, 0.875]) {
        candidates.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    // Opposite side, then either side of a vertical run. Never float far away.
    candidates.push({ x, y: y + 2 * gap },
      { x: x - width / 2 - 14, y: y + gap }, { x: x + width / 2 + 14, y: y + gap });
    // When zoomed out (scale > 1, e.g. Macro-Fold), adjacent horizontal frames can sit closer than
    // the inverse-scaled pill width; float the pill cleanly just above or below the frame band instead of hiding it.
    if (scale > 1) {
      const bandBoxes = boxes.filter(b => b.x <= x + width / 2 + 12 && b.x + b.width >= x - width / 2 - 12
        && b.y <= y + height + 24 && b.y + b.height >= y - height - 24);
      if (bandBoxes.length) {
        const bandTop = Math.min(...bandBoxes.map(b => b.y));
        const bandBottom = Math.max(...bandBoxes.map(b => b.y + b.height));
        candidates.push(
          { x, y: Math.floor(bandTop - 14 + gap - height / 2) },
          { x, y: Math.ceil(bandBottom + 14 + gap + height / 2) },
        );
      }
    }
    const anchor = candidates.find(p => {
      const left = p.x - width / 2; const top = p.y - gap - height / 2;
      // Include 1px for rounded offsetWidth/offsetHeight at inverse zoom.
      if (occupied.some(box => flowBoxHits(left, top, left + width, top + height, box, 9))) return false;
      const pill = { x: left, y: top, width, height };
      if (routes.some(other => other !== route && flowRouteHits(other, pill))) return false;
      occupied.push(pill);
      return true;
    });
    if (!node.style) continue;
    node.style.visibility = anchor ? '' : 'hidden';
    if (anchor) {
      node.style.left = anchor.x + 'px';
      node.style.top = anchor.y + 'px';
    }
  }
}

/** Computes directional cubic or rounded orthogonal Concept Frame edges. */
export function computeConceptFlowEdges(frames = [], links = []) {
  return planConceptFlowEdges(frames, links);
}

function planConceptFlowEdges(frames, links, routes = null) {
  const byId = new Map();
  for (const f of Array.isArray(frames) ? frames : []) {
    if (!f?.frameId) continue;
    const rect = resolveEntityFrameDisplayRect(f);
    if (rect) byId.set(f.frameId, { rect });
  }
  const allRects = Array.from(byId.values(), f => f.rect);
  const edges = [];
  for (const link of Array.isArray(links) ? links : []) {
    if (!link?.fromFrameId || !link?.toFrameId || link.fromFrameId === link.toFrameId) continue;
    const a = byId.get(link.fromFrameId);
    const b = byId.get(link.toFrameId);
    if (!a || !b) continue;
    const aCx = a.rect.x + a.rect.width / 2;
    const aCy = a.rect.y + a.rect.height / 2;
    const bCx = b.rect.x + b.rect.width / 2;
    const bCy = b.rect.y + b.rect.height / 2;
    const ltr = bCx >= aCx;
    const ttb = bCy >= aCy;
    const hGap = ltr
      ? (b.rect.x - (a.rect.x + a.rect.width))
      : (a.rect.x - (b.rect.x + b.rect.width));
    const vGap = ttb
      ? (b.rect.y - (a.rect.y + a.rect.height))
      : (a.rect.y - (b.rect.y + b.rect.height));

    let x1; let y1; let x2; let y2; let route;
    // Detect intermediate frames obstructing a multi-row wrap-around corridor (e.g. Row 1 Col 3 -> Row 2 Col 1)
    const spanMinX = Math.min(a.rect.x + a.rect.width, b.rect.x + b.rect.width);
    const spanMaxX = Math.max(a.rect.x, b.rect.x);
    const spanMinY = Math.min(a.rect.y, b.rect.y);
    const spanMaxY = Math.max(a.rect.y + a.rect.height, b.rect.y + b.rect.height);
    const obstacles = allRects.filter(rect => rect !== a.rect && rect !== b.rect);
    const horizontalBlocked = hGap >= 0 && vGap >= 24 && obstacles.some(o => {
      return o.x < spanMaxX && (o.x + o.width) > spanMinX && o.y < spanMaxY && (o.y + o.height) > spanMinY;
    });
    const preferHorizontal = !horizontalBlocked && ((hGap >= 0 && vGap >= 0)
      ? (hGap >= vGap || (hGap >= 24 && vGap < 24))
      : (hGap >= 0 && vGap < 0));
    if (horizontalBlocked) {
      const start = Math.round(ttb ? a.rect.y + a.rect.height : a.rect.y);
      const finish = Math.round(ttb ? b.rect.y : b.rect.y + b.rect.height);
      route = flowAisle(a.rect, b.rect, Math.round((start + finish) / 2));
    } else if (preferHorizontal) {
      x1 = Math.round(ltr ? a.rect.x + a.rect.width : a.rect.x);
      y1 = Math.round(aCy);
      x2 = Math.round(ltr ? b.rect.x : b.rect.x + b.rect.width);
      y2 = Math.round(bCy);
      const ctrl = Math.max(Math.min(40, Math.max(12, Math.abs(x2 - x1) * 0.45)), Math.min(180, Math.abs(x2 - x1) * 0.45));
      const c1x = Math.round(ltr ? x1 + ctrl : x1 - ctrl);
      const c2x = Math.round(ltr ? x2 - ctrl : x2 + ctrl);
      route = flowCubic(x1, y1, c1x, y1, c2x, y2, x2, y2);
    } else if (vGap >= 0) {
      x1 = Math.round(aCx);
      y1 = Math.round(ttb ? a.rect.y + a.rect.height : a.rect.y);
      x2 = Math.round(bCx);
      y2 = Math.round(ttb ? b.rect.y : b.rect.y + b.rect.height);
      const ctrl = Math.max(Math.min(40, Math.max(12, Math.abs(y2 - y1) * 0.45)), Math.min(180, Math.abs(y2 - y1) * 0.45));
      const c1y = Math.round(ttb ? y1 + ctrl : y1 - ctrl);
      const c2y = Math.round(ttb ? y2 - ctrl : y2 + ctrl);
      route = flowCubic(x1, y1, x1, c1y, x2, c2y, x2, y2);
    } else {
      // Overlapping frames: route overhead above both rectangles instead of stabbing backwards through frame bodies
      x1 = Math.round(aCx);
      y1 = Math.round(a.rect.y);
      x2 = Math.round(bCx);
      y2 = Math.round(b.rect.y);
      if (Math.abs(x2 - x1) < 24) {
        x1 = Math.round(aCx - 28);
        x2 = Math.round(bCx + 28);
      }
      const topArcY = Math.round(Math.min(a.rect.y, b.rect.y) - 56);
      route = flowCubic(x1, y1, x1, topArcY, x2, topArcY, x2, y2);
    }
    // Zero-area synthetic anchors have no visible frame surface.
    const pointPair = !a.rect.width && !b.rect.width;
    // Allow the half-pixel rounding error at a port, but never enter the
    // endpoint's interior or fold back at zero gap.
    const entersFrame = route?.curve && (flowCurveHits(route.curve, a.rect, -0.5)
      || flowCurveHits(route.curve, b.rect, -0.5)
      || (Math.abs(x1 - x2) < 12 && Math.abs(y1 - y2) < 12));
    const blocked = !route || entersFrame || (!pointPair && obstacles.some(rect => flowRouteHits(route, rect)));
    // Not even the pill padding fits in a sub-24px gap. Prefer a safe outer
    // lane here, but don't lose a valid stroke if all outer exits are blocked.
    const label = String(link.label || '').trim().slice(0, 40);
    const gap = Math.max(hGap, vGap);
    const narrow = Boolean(label) && gap >= 0 && gap < 24;
    if (blocked || narrow) {
      // Keep the established overhead direction for overlapping frames when
      // an exposed top port is reachable; otherwise try the other sides.
      const overhead = hGap < 0 && vGap < 0
        ? flowAisle(a.rect, b.rect, Math.floor(spanMinY - 56)) : null;
      const bypass = overhead && !obstacles.some(rect => flowRouteHits(overhead, rect))
        ? overhead : detourFlow(a.rect, b.rect, obstacles, narrow);
      if (bypass || blocked) route = bypass;
      if (!route && narrow && gap >= 2 * FLOW_CLEARANCE) route = detourFlow(a.rect, b.rect, obstacles);
      if (!route && hGap < 0 && vGap < 0) route = flowAroundCorner(a.rect, b.rect, obstacles);
      if (!route) continue; // retain the stored link, never draw through an occupied exit
    }
    routes?.push(route);
    edges.push({
      id: link.id || `${link.fromFrameId}->${link.toFrameId}`,
      fromFrameId: link.fromFrameId,
      toFrameId: link.toFrameId,
      kind: ['causal', 'temporal', 'reference'].includes(link.kind) ? link.kind : 'causal',
      label,
      d: route.d, from: route.from, to: route.to, midpoint: route.midpoint,
    });
  }
  return edges;
}

/**
 * Pure Philosophy #3 mapper: builds directional Concept Flow Links between promoted
 * Entity Frames from real Ontology graph relations/edges (zero invented links).
 */
export function buildConceptLinksFromOntologyGraph(frames = [], graph = null) {
  const bySubject = new Map();
  for (const f of Array.isArray(frames) ? frames : []) {
    if (f?.frameId && f?.subjectId) bySubject.set(String(f.subjectId), f.frameId);
  }
  if (bySubject.size < 2 || !graph || typeof graph !== 'object') return [];
  const rawEdges = Array.isArray(graph.edges)
    ? graph.edges
    : (Array.isArray(graph.relations) ? graph.relations : []);
  const out = [];
  const seen = new Set();
  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') continue;
    const fromSubj = String(edge.from || edge.source || edge.fromSubjectId || '').trim();
    const toSubj = String(edge.to || edge.target || edge.toSubjectId || '').trim();
    const fromFrameId = bySubject.get(fromSubj);
    const toFrameId = bySubject.get(toSubj);
    if (!fromFrameId || !toFrameId || fromFrameId === toFrameId) continue;
    const key = `${fromFrameId}->${toFrameId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rawKind = String(edge.kind || edge.relation || edge.type || '').toLowerCase();
    const kind = /next|after|before|follow|temporal|timeline|step|sequence/.test(rawKind)
      ? 'temporal'
      : /ref|mention|related|link|see/.test(rawKind)
        ? 'reference'
        : 'causal';
    const label = String(edge.label || edge.relationLabel || edge.predicate || '').trim().slice(0, 40);
    out.push({ id: edge.id || key, fromFrameId, toFrameId, kind, label });
    if (out.length >= 64) break;
  }
  return out;
}

export function createEntityFrameController(doc, options = {}) {
  const store = options.store || createEntityFrameStore(options);
  const container = options.container || null;
  const autoMacroFold = options.autoMacroFold === true;
  const onToggleCollapse = typeof options.onToggleCollapse === 'function' ? options.onToggleCollapse : null;
  const onCardVisibilityChange = typeof options.onCardVisibilityChange === 'function' ? options.onCardVisibilityChange : null;
  const onLayoutOrVisibilityChange = typeof options.onLayoutOrVisibilityChange === 'function' ? options.onLayoutOrVisibilityChange : null;
  const onFrameMove = typeof options.onFrameMove === 'function' ? options.onFrameMove : null;
  const onOpenSubject = typeof options.onOpenSubject === 'function' ? options.onOpenSubject : null;
  const onInspectSubject = typeof options.onInspectSubject === 'function'
    ? options.onInspectSubject
    : onOpenSubject;
  const onRename = typeof options.onRename === 'function' ? options.onRename : null;
  const readCardRectForHeader = typeof options.getCardRect === 'function' ? options.getCardRect : null;

  const firstCardTop = (frame) => {
    let minMemberY = Infinity;
    for (const cid of frame.cardIds) {
      let y = NaN;
      if (readCardRectForHeader) {
        try {
          const r = readCardRectForHeader(cid);
          if (r && Number.isFinite(r.y)) y = r.y;
        } catch {}
      }
      if (!Number.isFinite(y) && doc?.getElementById) {
        const cardEl = doc.getElementById(cid);
        if (cardEl && !cardEl.hidden) {
          const parsed = parseFloat(cardEl.style?.top);
          if (Number.isFinite(parsed)) y = parsed;
        }
      }
      if (Number.isFinite(y) && y < minMemberY) minMemberY = y;
    }
    return minMemberY;
  };

  const worldFixedCanvas = () => doc?.documentElement?.getAttribute?.(SCREEN_LABELS_WORLD_FIXED_ATTR) === '1';

  // World-fixed canvas: the stylesheet holds the name's size and place while the camera moves. It needs the room over the first card and whether
  // the buttons fit, so the cards are read once after they moved and not on every step of a zoom.
  const syncFrameName = (entry, frame, { isMacroFolded = false, cardsMoved = true } = {}) => {
    const { root } = entry;
    const on = Boolean(frame) && !isMacroFolded && worldFixedCanvas();
    const folded = frame?.collapsed === true;
    const setLength = (name, px) => {
      const value = px === null ? '' : `${Math.round(px * 100) / 100}px`;
      entry.nameLengths ||= {};
      if ((entry.nameLengths[name] || '') === value) return;
      entry.nameLengths[name] = value;
      if (value) root.style?.setProperty?.(name, value);
      else root.style?.removeProperty?.(name);
    };
    if (cardsMoved || !on || folded) entry.headRoom = null;
    if (on && !folded && entry.headRoom === null) {
      const top = firstCardTop(frame);
      entry.headRoom = Number.isFinite(top) && Number.isFinite(frame.bounds?.y) ? Math.max(0, top - frame.bounds.y) : undefined;
    }
    const name = on ? frameNameBox({ zoom: lastZoom, headRoom: entry.headRoom ?? undefined, room: entry.nameRoom, width: frame.bounds.width, folded, text: frame.label }) : null;
    setLength('--egd-frame-head', Number.isFinite(entry.headRoom) && (lastZoom < 1 || name?.fit) ? entry.headRoom : null);
    setLength('--egd-frame-wide', on && folded ? frame.bounds.width : null);
    const cut = Boolean(name?.cut);
    if (cut !== Boolean(entry.nameCut)) {
      entry.nameCut = cut;
      if (cut) root.setAttribute('data-egd-name-cut', 'true');
      else root.removeAttribute?.('data-egd-name-cut');
    }
    const nameOnly = Boolean(name?.nameOnly), fit = !name ? '' : entry.nameHidden ? 'none' : name.fit;
    if (fit !== (entry.nameFit || '')) {
      entry.nameFit = fit;
      if (fit) root.setAttribute('data-egd-name-fit', fit);
      else root.removeAttribute?.('data-egd-name-fit');
    }
    if (nameOnly === Boolean(entry.nameOnly)) return;
    entry.nameOnly = nameOnly;
    if (nameOnly) root.setAttribute('data-egd-name-only', 'true');
    else root.removeAttribute?.('data-egd-name-only');
  };

  const syncHeaderZoomOffset = (entry, frame, isMacroFolded, { cardsMoved = true } = {}) => {
    const headerEl = entry?.header;
    if (!headerEl || !headerEl.style) return;
    syncFrameName(entry, frame, { isMacroFolded, cardsMoved });
    if (!frame || frame.collapsed === true || isMacroFolded || !Array.isArray(frame.cardIds) || frame.cardIds.length === 0 || lastZoom >= 1 || worldFixedCanvas()) {
      if (headerEl.style.transform) headerEl.style.transform = '';
      if (headerEl.dataset?.egdZoomHeaderOffset) delete headerEl.dataset.egdZoomHeaderOffset;
      return;
    }
    const frameTop = Number.isFinite(frame.bounds?.y) ? frame.bounds.y : NaN;
    const minMemberY = firstCardTop(frame);
    // Use fixed CSS header height (34px) to avoid forced synchronous layout reflow during zoom/pan reprojection.
    const measuredH = 34;
    const shiftUp = computeEntityFrameHeaderZoomOffset({
      frameTop,
      minMemberY: Number.isFinite(minMemberY) ? minMemberY : NaN,
      zoom: lastZoom,
      headerBottomLocal: 10 + measuredH,
    });
    if (shiftUp > 0) {
      headerEl.style.transform = `translateY(-${shiftUp}px)`;
      if (headerEl.dataset) headerEl.dataset.egdZoomHeaderOffset = String(shiftUp);
    } else {
      if (headerEl.style.transform) headerEl.style.transform = '';
      if (headerEl.dataset?.egdZoomHeaderOffset) delete headerEl.dataset.egdZoomHeaderOffset;
    }
  };

  const nodes = new Map();
  const pinnedOpenIds = new Set();
  const lodByFrameId = new Map();
  const macroFoldedByFrame = new Map();
  const collapsedHiddenByFrame = new Map();
  const lastMacroRenderKeyByFrame = new Map();
  let conceptLinks = [];
  let flowSvg = null;
  let flowLabelsHost = null;
  let flowEdgesSyncedOnce = false;
  let positionFlowLabels = null;
  let pillSizes = new Map();
  let lastZoom = 1;
  let activeDropFrameId = null;
  let activePreziFrameId = null;
  let preziActiveTimer = null;
  let dragSession = null;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const createSvgEl = (tag, attrs = {}) => {
    const node = typeof doc?.createElementNS === 'function'
      ? doc.createElementNS(SVG_NS, tag)
      : doc?.createElement?.(tag);
    if (!node) return null;
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute?.(k, String(v));
    }
    return node;
  };

  const ensureFlowLayers = () => {
    if (!container || !doc) return false;
    if (!flowSvg) {
      flowSvg = createSvgEl('svg', {
        class: 'egd-entity-frame-flow-svg',
        'data-testid': 'entity-frame-flow-svg',
        'aria-hidden': 'true',
      });
      if (flowSvg) {
        const defs = createSvgEl('defs');
        const marker = createSvgEl('marker', {
          id: 'egd-entity-flow-arrow',
          viewBox: '0 0 10 10',
          refX: '8',
          refY: '5',
          markerWidth: '7',
          markerHeight: '7',
          orient: 'auto-start-reverse',
        });
        const arrowPath = createSvgEl('path', {
          d: 'M 1 1 L 9 5 L 1 9 z',
          class: 'egd-entity-frame-flow-arrow-head',
        });
        if (defs && marker && arrowPath) {
          marker.appendChild?.(arrowPath);
          defs.appendChild?.(marker);
          flowSvg.appendChild?.(defs);
        }
        container.appendChild?.(flowSvg);
      }
    }
    if (!flowLabelsHost && typeof doc.createElement === 'function') {
      flowLabelsHost = doc.createElement('div');
      flowLabelsHost.className = 'egd-entity-frame-flow-labels';
      flowLabelsHost.setAttribute?.('data-testid', 'entity-frame-flow-labels');
      container.appendChild?.(flowLabelsHost);
    }
    return Boolean(flowSvg);
  };

  const readActiveLinks = () => (
    typeof store.listConceptLinks === 'function'
      ? store.listConceptLinks()
      : conceptLinks.map((l) => ({ ...l }))
  );

  const measuredFrameSizes = new Map();
  const flowPathNodes = new Map();
  const flowLabelNodes = new Map();
  let lastFlowViewBoxKey = '';

  const detachChildNode = (parent, node) => {
    if (!node) return;
    if (typeof node.remove === 'function') node.remove();
    if (parent && node.parentNode === parent && typeof parent.removeChild === 'function') {
      parent.removeChild(node);
    }
  };

  const clearFlowEdgeNodes = () => {
    lastFlowViewBoxKey = '';
    for (const entry of flowPathNodes.values()) detachChildNode(flowSvg, entry.el);
    flowPathNodes.clear();
    for (const entry of flowLabelNodes.values()) detachChildNode(flowLabelsHost, entry.el);
    flowLabelNodes.clear();
    if (flowSvg) {
      flowSvg.hidden = true;
      for (const child of Array.from(flowSvg.querySelectorAll?.('.egd-entity-frame-flow-path') || [])) {
        detachChildNode(flowSvg, child);
      }
    }
    if (flowLabelsHost) {
      flowLabelsHost.hidden = true;
      if (flowLabelsHost.replaceChildren) flowLabelsHost.replaceChildren();
      else while (flowLabelsHost.firstChild) flowLabelsHost.removeChild(flowLabelsHost.firstChild);
    }
  };

  const syncFlowEdges = ({ skipLayoutReads = false } = {}) => {
    flowEdgesSyncedOnce = true;
    const activeLinks = readActiveLinks();
    if (!activeLinks.length) {
      positionFlowLabels = null;
      clearFlowEdgeNodes();
      if (!skipLayoutReads) pillSizes.clear();
      return [];
    }
    const allFrames = store.listFrames();
    const liveIds = new Set();
    const measuredFrames = allFrames.map((frame) => {
      if (frame?.frameId) liveIds.add(frame.frameId);
      if (!frame || frame.collapsed === true) return frame;
      const dom = nodes.get(frame.frameId);
      let liveW = 0;
      let liveH = 0;
      if (skipLayoutReads) {
        const cached = measuredFrameSizes.get(frame.frameId);
        if (cached) {
          liveW = cached.width;
          liveH = cached.height;
        }
      } else if (dom?.root) {
        liveW = Number(dom.root.offsetWidth) || 0;
        liveH = Number(dom.root.offsetHeight) || 0;
        measuredFrameSizes.set(frame.frameId, { width: liveW, height: liveH });
      }
      const baseW = Number(frame.bounds?.width) || 0;
      const baseH = Number(frame.bounds?.height) || 0;
      if (liveW > baseW || liveH > baseH) {
        return {
          ...frame,
          bounds: {
            ...frame.bounds,
            width: Math.max(baseW, liveW),
            height: Math.max(baseH, liveH),
          },
        };
      }
      return frame;
    });
    for (const cachedId of Array.from(measuredFrameSizes.keys())) {
      if (!liveIds.has(cachedId)) measuredFrameSizes.delete(cachedId);
    }
    const routes = [];
    // A zero-area synthetic anchor may describe a geometric curve but has no
    // visible surface to attach an arrow to.
    const displayed = measuredFrames.filter(f => f?.collapsed || (f?.bounds?.width > 0 && f.bounds.height > 0));
    const edges = planConceptFlowEdges(displayed, activeLinks, routes);
    positionFlowLabels = null;
    if (!edges.length) {
      clearFlowEdgeNodes();
      if (!skipLayoutReads) pillSizes.clear();
      return edges;
    }
    if (!ensureFlowLayers()) return edges;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const edge of edges) {
      const xs = [edge.from.x, edge.to.x, edge.midpoint.x];
      const ys = [edge.from.y, edge.to.y, edge.midpoint.y];
      for (const x of xs) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
      for (const y of ys) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const padPx = 80;
    const vx = Math.floor(minX - padPx);
    const vy = Math.floor(minY - padPx);
    const vw = Math.max(160, Math.ceil((maxX - minX) + padPx * 2));
    const vh = Math.max(120, Math.ceil((maxY - minY) + padPx * 2));
    const nextViewBoxKey = `${vx} ${vy} ${vw} ${vh}`;
    if (flowSvg.hidden) flowSvg.hidden = false;
    if (nextViewBoxKey !== lastFlowViewBoxKey) {
      lastFlowViewBoxKey = nextViewBoxKey;
      flowSvg.setAttribute?.('viewBox', nextViewBoxKey);
      if (flowSvg.style) {
        flowSvg.style.left = `${vx}px`;
        flowSvg.style.top = `${vy}px`;
        flowSvg.style.width = `${vw}px`;
        flowSvg.style.height = `${vh}px`;
      }
    }

    // Diff & update existing <path> and <span> nodes in place keyed by edge.id
    // (creating only new edges and removing only stale edges).
    const nextPathIds = new Set();
    const nextLabelIds = new Set();
    const labels = [];
    for (const [index, edge] of edges.entries()) {
      const edgeId = edge.id;
      nextPathIds.add(edgeId);
      let pathEntry = flowPathNodes.get(edgeId);
      if (pathEntry && pathEntry.el && pathEntry.el.parentNode === flowSvg) {
        if (pathEntry.d !== edge.d) {
          pathEntry.el.setAttribute?.('d', edge.d);
          pathEntry.d = edge.d;
        }
        if (pathEntry.fromFrameId !== edge.fromFrameId) {
          pathEntry.el.setAttribute?.('data-from-frame', edge.fromFrameId);
          pathEntry.fromFrameId = edge.fromFrameId;
        }
        if (pathEntry.toFrameId !== edge.toFrameId) {
          pathEntry.el.setAttribute?.('data-to-frame', edge.toFrameId);
          pathEntry.toFrameId = edge.toFrameId;
        }
        if (pathEntry.kind !== edge.kind) {
          pathEntry.el.setAttribute?.('data-flow-kind', edge.kind);
          pathEntry.kind = edge.kind;
        }
      } else {
        if (pathEntry?.el) detachChildNode(flowSvg, pathEntry.el);
        const pathEl = createSvgEl('path', {
          class: 'egd-entity-frame-flow-path',
          'data-testid': 'entity-frame-flow-edge',
          'data-edge-id': edgeId,
          'data-from-frame': edge.fromFrameId,
          'data-to-frame': edge.toFrameId,
          'data-flow-kind': edge.kind,
          d: edge.d,
          'marker-end': 'url(#egd-entity-flow-arrow)',
        });
        if (pathEl) {
          flowSvg.appendChild?.(pathEl);
          flowPathNodes.set(edgeId, {
            el: pathEl,
            fromFrameId: edge.fromFrameId,
            toFrameId: edge.toFrameId,
            kind: edge.kind,
            d: edge.d,
          });
        }
      }

      if (edge.label && flowLabelsHost && typeof doc?.createElement === 'function') {
        nextLabelIds.add(edgeId);
        const leftStr = `${edge.midpoint.x}px`;
        const topStr = `${edge.midpoint.y}px`;
        let labelEntry = flowLabelNodes.get(edgeId);
        if (labelEntry && labelEntry.el && labelEntry.el.parentNode === flowLabelsHost) {
          if (labelEntry.kind !== edge.kind) {
            labelEntry.el.setAttribute?.('data-flow-kind', edge.kind);
            labelEntry.kind = edge.kind;
          }
          if (labelEntry.text !== edge.label) {
            labelEntry.el.textContent = edge.label;
            labelEntry.text = edge.label;
          }
          if (labelEntry.el.style) {
            if (labelEntry.el.style.left !== leftStr) labelEntry.el.style.left = leftStr;
            if (labelEntry.el.style.top !== topStr) labelEntry.el.style.top = topStr;
          }
          labels.push({ node: labelEntry.el, route: routes[index] });
        } else {
          if (labelEntry?.el) detachChildNode(flowLabelsHost, labelEntry.el);
          const lbl = doc.createElement('span');
          lbl.className = 'egd-entity-frame-flow-label';
          lbl.setAttribute?.('data-testid', 'entity-frame-flow-label');
          lbl.setAttribute?.('data-edge-id', edgeId);
          lbl.setAttribute?.('data-flow-kind', edge.kind);
          lbl.textContent = edge.label;
          if (lbl.style) {
            lbl.style.left = leftStr;
            lbl.style.top = topStr;
          }
          flowLabelsHost.appendChild?.(lbl);
          flowLabelNodes.set(edgeId, {
            el: lbl,
            kind: edge.kind,
            text: edge.label,
          });
          labels.push({ node: lbl, route: routes[index] });
        }
      }
    }

    // Remove only stale path & label nodes (and any untracked stray children).
    for (const [eid, pEntry] of Array.from(flowPathNodes.entries())) {
      if (!nextPathIds.has(eid)) {
        detachChildNode(flowSvg, pEntry.el);
        flowPathNodes.delete(eid);
      }
    }
    for (const child of Array.from(flowSvg.children || [])) {
      const eid = child?.getAttribute?.('data-edge-id');
      if (!eid && !child?.classList?.contains?.('egd-entity-frame-flow-path')) continue;
      if (!eid || flowPathNodes.get(eid)?.el !== child) detachChildNode(flowSvg, child);
    }

    if (flowLabelsHost) {
      for (const [eid, lEntry] of Array.from(flowLabelNodes.entries())) {
        if (!nextLabelIds.has(eid)) {
          detachChildNode(flowLabelsHost, lEntry.el);
          flowLabelNodes.delete(eid);
        }
      }
      for (const child of Array.from(flowLabelsHost.children || [])) {
        const eid = child?.getAttribute?.('data-edge-id');
        if (!eid || flowLabelNodes.get(eid)?.el !== child) detachChildNode(flowLabelsHost, child);
      }
      flowLabelsHost.hidden = labels.length === 0;
      // Batch reads only for new text outside zoom/pan reprojection. Reuse cached
      // untransformed sizes during drag and re-position on inverse zoom changes
      // without forcing layout reads or rebuilding paths/labels.
      const sizes = new Map();
      for (const item of labels) {
        const text = item.node.textContent;
        const cached = pillSizes.get(text);
        let size;
        if (cached) {
          size = cached;
          sizes.set(text, size);
        } else if (skipLayoutReads) {
          size = {
            width: 26 + text.length * 12,
            height: 26,
          };
        } else {
          size = {
            width: item.node.offsetWidth || 26 + text.length * 12,
            height: item.node.offsetHeight || 26,
          };
          sizes.set(text, size);
        }
        item.size = size;
      }
      if (!skipLayoutReads) pillSizes = sizes;
      else if (sizes.size > 0) pillSizes = sizes;
      if (labels.length) {
        const boxes = displayed.map(resolveEntityFrameDisplayRect).filter(Boolean);
        positionFlowLabels = () => placeFlowLabels(labels, boxes, routes, lastZoom);
        positionFlowLabels();
      }
    }
    return edges;
  };

  const setConceptLinks = (nextLinks = []) => {
    if (typeof store.setConceptLinks === 'function') {
      store.setConceptLinks(nextLinks);
      conceptLinks = [];
    } else {
      conceptLinks = Array.isArray(nextLinks)
        ? nextLinks.filter((l) => l && typeof l === 'object' && l.fromFrameId && l.toFrameId).map((l) => ({ ...l }))
        : [];
    }
    return syncFlowEdges();
  };

  const getConceptLinks = () => readActiveLinks();

  const clearPreziActiveTimer = () => {
    if (preziActiveTimer !== null) {
      try { clearSystemTimeout(preziActiveTimer); } catch {}
      preziActiveTimer = null;
    }
  };

  const triggerInspectSubject = (frameId) => {
    const current = store.getFrame(frameId);
    if (!current || !onInspectSubject) return false;
    try {
      onInspectSubject(current);
      return true;
    } catch {
      return false;
    }
  };

  // Same keys as the connector label editor: Enter and an outside press save, Escape cancels, an IME Enter does neither.
  const openTitleEditor = (frameId) => {
    const frame = store.getFrame(frameId);
    const entry = frame ? nodes.get(frame.frameId) : null;
    if (!entry || !onRename || entry.titleEl.hidden) return false;
    const { titleEl } = entry;
    const view = doc.defaultView || null;
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'egd-conn-inline-input';
    input.value = frame.label;
    input.setAttribute('maxlength', '96');
    input.setAttribute('aria-label', `${frame.label} 이름 변경`);
    input.setAttribute('data-testid', 'entity-frame-title-input');
    let settled = false;
    let composing = false;
    let imeEndedAt = 0;
    const finish = (save, restoreFocus) => {
      if (settled) return;
      settled = true;
      view?.removeEventListener?.('pointerdown', onOutsidePress, true);
      const label = cleanString(input.value);
      input.remove?.();
      titleEl.hidden = false;
      const live = store.getFrame(frame.frameId);
      if (save && live && label && label !== frame.label) onRename(live, label);
      if (restoreFocus) entry.collapseBtn.focus?.({ preventScroll: true });
    };
    const onOutsidePress = (ev) => { if (ev.target !== input) finish(true, false); };
    // The header is a drag handle and a collapsed frame opens on click; presses in the field are neither.
    for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick']) input.addEventListener?.(type, (ev) => ev.stopPropagation());
    input.addEventListener?.('compositionstart', () => { composing = true; });
    input.addEventListener?.('compositionend', () => { composing = false; imeEndedAt = Date.now(); });
    input.addEventListener?.('keydown', (ev) => {
      ev.stopPropagation();
      if (composing || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
      if (ev.key === 'Enter') {
        if (imeEndedAt > 0 && Date.now() - imeEndedAt < 60) { imeEndedAt = 0; return; }
        ev.preventDefault();
        finish(true, true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        finish(false, true);
      }
    });
    input.addEventListener?.('keyup', (ev) => { if (ev.key === 'Enter') imeEndedAt = 0; });
    input.addEventListener?.('blur', () => finish(true, false));
    view?.addEventListener?.('pointerdown', onOutsidePress, true);
    titleEl.hidden = true;
    entry.header.insertBefore(input, titleEl);
    input.focus?.({ preventScroll: true });
    input.select?.();
    return true;
  };

  const createFrameElement = (frame) => {
    if (!doc || typeof doc.createElement !== 'function') return null;
    const root = doc.createElement('div');
    root.className = 'egd-entity-frame';
    root.setAttribute('data-testid', 'entity-frame');
    root.setAttribute('data-frame-id', frame.frameId);
    root.setAttribute('data-entity-id', frame.subjectId);
    root.setAttribute('data-collapsed', frame.collapsed ? 'true' : 'false');
    root.setAttribute('data-drop-active', 'false');
    root.setAttribute('data-prezi-active', 'false');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', frame.label);

    const header = doc.createElement('div');
    header.className = 'egd-entity-frame-header';
    header.setAttribute('data-testid', 'entity-frame-header');

    const titleEl = doc.createElement('span');
    titleEl.className = 'egd-entity-frame-title';
    titleEl.setAttribute('data-testid', 'entity-frame-title');
    // A double click that opened a collapsed frame was meant for opening, not for its name.
    let pressedCollapsed = false;
    titleEl.addEventListener?.('click', (ev) => {
      if (!(ev?.detail > 1)) pressedCollapsed = store.getFrame(frame.frameId)?.collapsed === true;
    });
    titleEl.addEventListener?.('dblclick', (ev) => {
      if (pressedCollapsed || isSuppressedAfterDrag()) return;
      if (openTitleEditor(frame.frameId)) ev?.stopPropagation?.();
    });
    header.appendChild(titleEl);

    const metaEl = doc.createElement('div');
    metaEl.className = 'egd-entity-frame-meta';

    const cardBadgeEl = doc.createElement('span');
    cardBadgeEl.className = 'egd-entity-frame-card-badge';
    cardBadgeEl.setAttribute('data-testid', 'entity-frame-card-count');
    metaEl.appendChild(cardBadgeEl);

    const factBadgeEl = doc.createElement('button');
    factBadgeEl.type = 'button';
    factBadgeEl.className = 'egd-entity-frame-fact-badge';
    factBadgeEl.setAttribute('data-testid', 'entity-frame-fact-count');
    factBadgeEl.setAttribute('title', ENTITY_FRAME_COPY.inspectTitle);
    factBadgeEl.setAttribute('aria-label', ENTITY_FRAME_COPY.inspectTitle);
    factBadgeEl.addEventListener?.('click', (ev) => {
      ev?.stopPropagation?.();
      triggerInspectSubject(frame.frameId);
    });
    metaEl.appendChild(factBadgeEl);

    const inspectBtn = doc.createElement('button');
    inspectBtn.type = 'button';
    inspectBtn.className = 'egd-entity-frame-inspect-btn';
    inspectBtn.setAttribute('data-testid', 'entity-frame-inspect-subject');
    inspectBtn.setAttribute('title', ENTITY_FRAME_COPY.inspectTitle);
    inspectBtn.setAttribute('aria-label', ENTITY_FRAME_COPY.inspectTitle);
    inspectBtn.textContent = ENTITY_FRAME_COPY.inspectLabel;
    inspectBtn.addEventListener?.('click', (ev) => {
      ev?.stopPropagation?.();
      triggerInspectSubject(frame.frameId);
    });
    metaEl.appendChild(inspectBtn);

    const pinOpenBtn = doc.createElement('button');
    pinOpenBtn.type = 'button';
    pinOpenBtn.className = 'egd-entity-frame-pin-open-btn';
    pinOpenBtn.setAttribute('data-testid', 'entity-frame-pin-open');
    pinOpenBtn.setAttribute('aria-pressed', 'false');
    pinOpenBtn.setAttribute('title', '축소 시에도 펼쳐 두기');
    pinOpenBtn.textContent = '펼쳐두기';
    pinOpenBtn.addEventListener?.('click', (ev) => {
      ev?.stopPropagation?.();
      togglePinOpen(frame.frameId);
    });
    metaEl.appendChild(pinOpenBtn);

    const collapseBtn = doc.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'egd-entity-frame-collapse-btn';
    collapseBtn.setAttribute('data-testid', 'entity-frame-collapse-toggle');
    collapseBtn.addEventListener?.('click', (ev) => {
      ev?.stopPropagation?.();
      const liveFrame = store.getFrame(frame.frameId) || frame;
      if (autoMacroFold && !liveFrame.collapsed && macroFoldedByFrame.has(frame.frameId)) {
        togglePinOpen(frame.frameId);
      } else {
        toggleCollapse(frame.frameId, undefined, {
          reason: liveFrame.collapsed ? 'action-expand' : 'action-collapse',
          byPerson: true,
        });
      }
    });
    metaEl.appendChild(collapseBtn);

    header.appendChild(metaEl);
    root.appendChild(header);

    const summaryEl = doc.createElement('div');
    summaryEl.className = 'egd-entity-frame-summary';
    summaryEl.setAttribute('data-testid', 'entity-frame-summary');
    root.appendChild(summaryEl);

    const expandHintEl = doc.createElement('div');
    expandHintEl.className = 'egd-entity-frame-expand-hint';
    expandHintEl.setAttribute('data-testid', 'entity-frame-expand-hint');
    expandHintEl.textContent = ENTITY_FRAME_COPY.expandHint;
    expandHintEl.hidden = true;
    root.appendChild(expandHintEl);

    const macroStackEl = doc.createElement('div');
    macroStackEl.className = 'egd-entity-frame-macro-stack';
    macroStackEl.setAttribute('data-testid', 'entity-frame-macro-stack');
    macroStackEl.hidden = true;
    root.appendChild(macroStackEl);

    const emptyEl = doc.createElement('div');
    emptyEl.className = 'egd-entity-frame-empty';
    emptyEl.setAttribute('data-testid', 'entity-frame-empty');
    emptyEl.textContent = ENTITY_FRAME_COPY.emptyHint;
    root.appendChild(emptyEl);

    const isInteractiveFrameControl = (target) => {
      if (!target) return false;
      const el = target.nodeType === 3 ? (target.parentElement || target.parentNode) : target;
      if (!el || el === root) return false;
      if (typeof el.closest === 'function') {
        const hit = el.closest('button, input, textarea, a');
        if (hit && hit !== root) return true;
      }
      let cur = el;
      let hops = 0;
      while (cur && cur !== root && hops < 12) {
        const tag = String(cur.tagName || cur.localName || '').toUpperCase();
        if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'A') return true;
        cur = cur.parentElement || cur.parentNode || null;
        hops += 1;
      }
      return false;
    };

    const isSuppressedAfterDrag = () => {
      const ds = root.dataset;
      if (!ds) return false;
      if (ds.egdJustDragged === '1') {
        if (ds.egdJustDraggedAt !== undefined) delete ds.egdJustDraggedAt;
        return true;
      }
      const draggedAt = Number(ds.egdJustDraggedAt || 0);
      if (Number.isFinite(draggedAt) && draggedAt > 0) {
        delete ds.egdJustDraggedAt;
        if (Date.now() - draggedAt < 260) return true;
      }
      return false;
    };

    const tryActionExpand = (ev, reason) => {
      const liveFrame = store.getFrame(frame.frameId);
      if (!liveFrame || liveFrame.collapsed !== true) return false;
      if (isSuppressedAfterDrag()) return false;
      if (isInteractiveFrameControl(ev?.target)) return false;
      ev?.stopPropagation?.();
      toggleCollapse(frame.frameId, false, { reason, byPerson: true });
      return true;
    };

    root.addEventListener?.('click', (ev) => {
      tryActionExpand(ev, 'action-expand-click');
    });
    root.addEventListener?.('dblclick', (ev) => {
      tryActionExpand(ev, 'action-expand-dblclick');
    });
    root.addEventListener?.('keydown', (ev) => {
      if (!ev) return;
      if (ev.isComposing === true || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'Spacebar') return;
      if (isInteractiveFrameControl(ev.target)) return;
      const liveFrame = store.getFrame(frame.frameId);
      if (!liveFrame || liveFrame.collapsed !== true) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      toggleCollapse(frame.frameId, false, { reason: 'action-expand-key', byPerson: true });
      const afterFrame = store.getFrame(frame.frameId);
      if (afterFrame && afterFrame.collapsed !== true) {
        const liveEntry = nodes.get(frame.frameId);
        try {
          (liveEntry?.collapseBtn || collapseBtn)?.focus?.({ preventScroll: true });
        } catch {}
      }
    });

    if (container && typeof container.appendChild === 'function') {
      container.appendChild(root);
    }

    const entry = { root, header, titleEl, cardBadgeEl, factBadgeEl, inspectBtn, pinOpenBtn, collapseBtn, summaryEl, expandHintEl, macroStackEl, emptyEl };
    nodes.set(frame.frameId, entry);
    return entry;
  };

  const applyFrameToDom = (frame) => {
    let entry = nodes.get(frame.frameId);
    if (!entry) entry = createFrameElement(frame);
    if (!entry) return null;

    const { root, titleEl, cardBadgeEl, factBadgeEl, inspectBtn, pinOpenBtn, collapseBtn, summaryEl, expandHintEl, emptyEl } = entry;
    const displayRect = resolveEntityFrameDisplayRect(frame);
    const wasCollapsed = root.getAttribute?.('data-collapsed') === 'true';
    const collapsed = frame.collapsed === true;
    const isDropActive = activeDropFrameId === frame.frameId;
    const isPreziActive = activePreziFrameId === frame.frameId;
    const layerText = cleanLayerDescription(frame.layerDescription) || frame.factSummary || '';
    const hasLayerDesc = Boolean(layerText);

    root.setAttribute('data-frame-id', frame.frameId);
    root.setAttribute('data-entity-id', frame.subjectId);
    root.setAttribute('data-collapsed', collapsed ? 'true' : 'false');
    root.setAttribute('data-has-layer-desc', (collapsed && hasLayerDesc) ? 'true' : 'false');
    root.setAttribute('data-card-count', String(frame.cardIds.length));
    root.setAttribute('data-fact-count', String(frame.factCount));
    root.setAttribute('data-drop-active', isDropActive ? 'true' : 'false');
    if (isDropActive) {
      root.setAttribute('data-drop-target', 'true');
    } else {
      root.removeAttribute?.('data-drop-target');
    }
    root.setAttribute('data-prezi-active', isPreziActive ? 'true' : 'false');
    root.setAttribute('aria-label', frame.label);
    if (collapsed) {
      root.setAttribute('tabindex', '0');
    } else {
      root.removeAttribute?.('tabindex');
    }
    if (frame.colorTone) {
      root.setAttribute('data-tone', frame.colorTone);
    } else {
      root.removeAttribute?.('data-tone');
    }

    root.classList?.toggle?.('egd-entity-frame-collapsed', collapsed);
    root.classList?.toggle?.('egd-entity-frame-drop-target', isDropActive);
    root.classList?.toggle?.('egd-entity-frame-prezi-active', isPreziActive);

    if (displayRect && root.style) {
      root.style.left = `${Math.round(displayRect.x)}px`;
      root.style.top = `${Math.round(displayRect.y)}px`;
      if (collapsed && hasLayerDesc) {
        root.style.width = '';
        root.style.height = '';
      } else {
        root.style.width = `${Math.round(displayRect.width)}px`;
        root.style.height = `${Math.round(displayRect.height)}px`;
      }
      // Folded, a frame is one thing in the pile and lies as high as the cards inside it. Open, it is the ground under them.
      if (root.style.zIndex === undefined) root.style.zIndex = '';
      if (!root.classList?.contains?.('egd-card-dragging-over-chat')) {
        if (collapsed) {
          const heights = [root, ...frame.cardIds.map((cid) => doc?.getElementById?.(cid))].map((node) => Number(node?.style?.zIndex) || 0);
          root.style.zIndex = String(Math.max(0, ...heights) || '');
        } else if (wasCollapsed) {
          root.style.zIndex = '';
        }
      }
    }

    titleEl.textContent = frame.label;
    cardBadgeEl.textContent = ENTITY_FRAME_COPY.cardCountBadge(frame.cardIds.length);
    factBadgeEl.textContent = ENTITY_FRAME_COPY.factCountBadge(frame.factCount);
    factBadgeEl.hidden = frame.factCount <= 0;
    inspectBtn.hidden = !onInspectSubject || frame.factCount > 0;
    const isMacroFolded = autoMacroFold && macroFoldedByFrame.has(frame.frameId);
    if (pinOpenBtn) pinOpenBtn.hidden = !autoMacroFold || collapsed || isMacroFolded;
    collapseBtn.textContent = (collapsed || isMacroFolded) ? ENTITY_FRAME_COPY.expandLabel : ENTITY_FRAME_COPY.collapseLabel;
    collapseBtn.setAttribute('aria-expanded', (collapsed || isMacroFolded) ? 'false' : 'true');

    summaryEl.textContent = layerText;
    summaryEl.hidden = !(collapsed || isMacroFolded) || !hasLayerDesc;
    if (expandHintEl) {
      expandHintEl.hidden = !collapsed || frame.cardIds.length === 0 || !hasLayerDesc;
    }

    emptyEl.hidden = collapsed || frame.cardIds.length > 0;
    syncHeaderZoomOffset(entry, frame, isMacroFolded);

    return root;
  };

  const releaseRemovedFrame = (frameId) => {
    const prevFolded = macroFoldedByFrame.get(frameId);
    const prevCollapsed = collapsedHiddenByFrame.get(frameId);
    macroFoldedByFrame.delete(frameId);
    collapsedHiddenByFrame.delete(frameId);
    lodByFrameId.delete(frameId);
    pinnedOpenIds.delete(frameId);
    lastMacroRenderKeyByFrame.delete(frameId);
    measuredFrameSizes.delete(frameId);
    if (onCardVisibilityChange) {
      const toCheck = new Set([...(prevFolded || []), ...(prevCollapsed || [])]);
      for (const cid of toCheck) {
        const otherOwner = store.getFrameForCard(cid);
        const stillHidden = Boolean(
          otherOwner && (otherOwner.collapsed === true || macroFoldedByFrame.get(otherOwner.frameId)?.has(cid))
        );
        if (!stillHidden) {
          try { onCardVisibilityChange(cid, false, null); } catch {}
        }
      }
    }
  };

  const syncFrame = (frameId) => {
    const id = cleanString(frameId);
    const frame = store.getFrame(id);
    if (!frame) {
      const existing = nodes.get(id);
      if (existing) {
        existing.root.remove?.();
        nodes.delete(id);
      }
      releaseRemovedFrame(id);
      syncFlowEdges();
      return null;
    }
    const dom = applyFrameToDom(frame);
    syncFlowEdges();
    return dom;
  };

  const syncAll = () => {
    const currentFrames = store.listFrames();
    const keepIds = new Set(currentFrames.map((f) => f.frameId));
    for (const [id, entry] of Array.from(nodes.entries())) {
      if (!keepIds.has(id)) {
        entry.root.remove?.();
        nodes.delete(id);
        releaseRemovedFrame(id);
      }
    }
    for (const id of Array.from(macroFoldedByFrame.keys())) {
      if (!keepIds.has(id)) releaseRemovedFrame(id);
    }
    for (const id of Array.from(collapsedHiddenByFrame.keys())) {
      if (!keepIds.has(id)) releaseRemovedFrame(id);
    }
    for (const id of Array.from(measuredFrameSizes.keys())) {
      if (!keepIds.has(id)) measuredFrameSizes.delete(id);
    }
    const desiredCollapsedHidden = new Map();
    const candidateUnhide = new Set();
    for (const frame of currentFrames) {
      applyFrameToDom(frame);
      const prevCollapsed = collapsedHiddenByFrame.get(frame.frameId);
      if (frame.collapsed === true) {
        const nextSet = new Set(frame.cardIds);
        collapsedHiddenByFrame.set(frame.frameId, nextSet);
        for (const cid of nextSet) desiredCollapsedHidden.set(cid, frame);
        if (prevCollapsed) {
          for (const cid of prevCollapsed) {
            if (!nextSet.has(cid)) candidateUnhide.add(cid);
          }
        }
      } else if (prevCollapsed && prevCollapsed.size > 0) {
        collapsedHiddenByFrame.delete(frame.frameId);
        for (const cid of prevCollapsed) candidateUnhide.add(cid);
      }
    }
    if (onCardVisibilityChange) {
      for (const cid of candidateUnhide) {
        if (desiredCollapsedHidden.has(cid)) continue;
        const owner = store.getFrameForCard(cid);
        const macroHidden = Boolean(owner && macroFoldedByFrame.get(owner.frameId)?.has(cid));
        if (!macroHidden) {
          try { onCardVisibilityChange(cid, false, owner || null); } catch {}
        }
      }
      for (const [cid, ownerFrame] of desiredCollapsedHidden.entries()) {
        try { onCardVisibilityChange(cid, true, ownerFrame); } catch {}
      }
    }
    syncFlowEdges();
    return currentFrames.length;
  };

  const setDropTarget = (frameId) => {
    const next = cleanString(frameId, null);
    if (next === activeDropFrameId) return activeDropFrameId;
    const prev = activeDropFrameId;
    activeDropFrameId = next;
    if (prev) syncFrame(prev);
    if (next) syncFrame(next);
    return activeDropFrameId;
  };

  const setDropHighlight = (frameIdOrNull) => setDropTarget(frameIdOrNull);

  const adoptCardIntoFrame = (frameId, cardId, options = {}) => {
    const cleanCard = cleanString(cardId);
    const result = store.adoptCardIntoFrame(frameId, cleanCard, options);
    if (result.adopted) {
      if (activeDropFrameId) activeDropFrameId = null;
      syncAll();
      if (result.frame?.collapsed === true && onCardVisibilityChange) {
        try { onCardVisibilityChange(cleanCard, true, result.frame); } catch {}
      }
      syncZoomLod(lastZoom);
    }
    return result;
  };

  const resolveFrameByRef = (ref) => {
    const raw = cleanString(ref);
    if (!raw) return null;
    const byId = store.getFrame(raw);
    if (byId) return byId;
    const bySubject = store.getFrameBySubject(raw);
    if (bySubject) return bySubject;
    const lower = raw.toLowerCase();
    const slug = slugifyId(raw);
    for (const frame of store.listFrames()) {
      if (String(frame.label || '').trim().toLowerCase() === lower) return frame;
      if (slugifyId(frame.label) === slug || slugifyId(frame.subjectId) === slug) return frame;
    }
    return null;
  };

  const setPreziActive = (frameOrRef, { durationMs = 2400 } = {}) => {
    clearPreziActiveTimer();
    const targetRef = typeof frameOrRef === 'object' && frameOrRef !== null
      ? (frameOrRef.frameId || frameOrRef.subjectId || frameOrRef.label || '')
      : frameOrRef;
    const resolved = targetRef ? resolveFrameByRef(targetRef) : null;
    const next = resolved ? resolved.frameId : null;
    const prev = activePreziFrameId;
    activePreziFrameId = next;
    if (prev && prev !== next) syncFrame(prev);
    if (next) syncFrame(next);
    const ms = Number(durationMs);
    if (next && Number.isFinite(ms) && ms > 0) {
      try {
        preziActiveTimer = setSystemTimeout(() => {
          preziActiveTimer = null;
          if (activePreziFrameId === next) {
            activePreziFrameId = null;
            syncFrame(next);
          }
        }, ms);
        preziActiveTimer?.unref?.();
      } catch {
        preziActiveTimer = null;
      }
    }
    return activePreziFrameId;
  };

  const toggleCollapse = (frameId, forceCollapsed = undefined, { reason, byPerson = false } = {}) => {
    const result = store.toggleFrameCollapsed(frameId, forceCollapsed);
    if (!result.frame) return result;
    const id = result.frame.frameId;
    const prevFolded = macroFoldedByFrame.get(id);
    macroFoldedByFrame.delete(id);
    if (result.collapsed) {
      collapsedHiddenByFrame.set(id, new Set(result.frame.cardIds));
    } else {
      collapsedHiddenByFrame.delete(id);
    }
    lastMacroRenderKeyByFrame.delete(id);
    const entry = nodes.get(id);
    if (entry) {
      entry.root.classList?.toggle?.('egd-entity-frame-macro-folded', false);
      if (entry.macroStackEl) entry.macroStackEl.hidden = true;
    }
    applyFrameToDom(result.frame);
    syncFlowEdges();
    if (onCardVisibilityChange) {
      const currentSet = new Set(result.frame.cardIds);
      if (prevFolded && prevFolded.size > 0) {
        for (const cid of prevFolded) {
          if (!currentSet.has(cid)) {
            try { onCardVisibilityChange(cid, false, null); } catch {}
          }
        }
      }
      for (const cid of result.frame.cardIds) {
        try {
          onCardVisibilityChange(cid, result.collapsed, result.frame);
        } catch {
          /* listener isolation */
        }
      }
    }
    if (onToggleCollapse) {
      const resolvedReason = cleanString(reason) || (result.collapsed ? 'action-collapse' : 'action-expand');
      try {
        onToggleCollapse(result.frame, result.collapsed, { reason: resolvedReason, ...(byPerson ? { byPerson } : {}) });
      } catch {
        /* listener isolation */
      }
    }
    if (onLayoutOrVisibilityChange) {
      try { onLayoutOrVisibilityChange({ reason: 'toggle-collapse', frameId: id, collapsed: result.collapsed }); } catch {}
    }
    return result;
  };

  const beginFrameDrag = (frameId, clientX, clientY) => {
    const frame = store.getFrame(frameId);
    const cx = toFiniteNumber(clientX);
    const cy = toFiniteNumber(clientY);
    if (!frame || !Number.isFinite(cx) || !Number.isFinite(cy)) {
      dragSession = null;
      return false;
    }
    dragSession = {
      frameId: frame.frameId,
      startClientX: cx,
      startClientY: cy,
      lastClientX: cx,
      lastClientY: cy,
      worldOffsetX: 0,
      worldOffsetY: 0,
      appliedDx: 0,
      appliedDy: 0,
    };
    return true;
  };

  const stepFrameDrag = (clientX, clientY, { zoom = 1, cardRects = null } = {}) => {
    if (!dragSession) return { moved: false, dx: 0, dy: 0, movedCards: [] };
    const cx = toFiniteNumber(clientX);
    const cy = toFiniteNumber(clientY);
    const parsedZoom = toFiniteNumber(zoom);
    const safeZoom = Number.isFinite(parsedZoom) && parsedZoom > 0 ? parsedZoom : 1;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
      return { moved: false, dx: 0, dy: 0, movedCards: [] };
    }
    dragSession.worldOffsetX += (cx - dragSession.lastClientX) / safeZoom;
    dragSession.worldOffsetY += (cy - dragSession.lastClientY) / safeZoom;
    dragSession.lastClientX = cx;
    dragSession.lastClientY = cy;
    const targetDx = Math.round(dragSession.worldOffsetX);
    const targetDy = Math.round(dragSession.worldOffsetY);
    const dx = targetDx - dragSession.appliedDx;
    const dy = targetDy - dragSession.appliedDy;
    dragSession.appliedDx = targetDx;
    dragSession.appliedDy = targetDy;
    const result = store.moveFrameWithCards(dragSession.frameId, dx, dy, { cardRects });
    if (result.frame) {
      applyFrameToDom(result.frame);
      syncFlowEdges({ skipLayoutReads: true });
    }
    if (result.moved && onFrameMove) {
      try {
        onFrameMove(result.frame, result.dx, result.dy, result.movedCards);
      } catch {
        /* listener isolation */
      }
    }
    return result;
  };

  const endFrameDrag = () => {
    const ended = dragSession ? dragSession.frameId : null;
    dragSession = null;
    return ended;
  };

  const destroy = () => {
    clearPreziActiveTimer();
    dragSession = null;
    activeDropFrameId = null;
    activePreziFrameId = null;
    const hiddenCardsToRelease = new Set();
    for (const set of macroFoldedByFrame.values()) {
      for (const cid of set) hiddenCardsToRelease.add(cid);
    }
    for (const set of collapsedHiddenByFrame.values()) {
      for (const cid of set) hiddenCardsToRelease.add(cid);
    }
    macroFoldedByFrame.clear();
    collapsedHiddenByFrame.clear();
    if (onCardVisibilityChange) {
      for (const cid of hiddenCardsToRelease) {
        try { onCardVisibilityChange(cid, false, null); } catch {}
      }
    }
    lodByFrameId.clear();
    pinnedOpenIds.clear();
    lastMacroRenderKeyByFrame.clear();
    flowEdgesSyncedOnce = false;
    positionFlowLabels = null;
    pillSizes.clear();
    measuredFrameSizes.clear();
    flowPathNodes.clear();
    flowLabelNodes.clear();
    lastFlowViewBoxKey = '';
    conceptLinks = [];
    flowSvg?.remove?.();
    flowSvg = null;
    flowLabelsHost?.remove?.();
    flowLabelsHost = null;
    for (const entry of nodes.values()) {
      entry.root.remove?.();
    }
    nodes.clear();
  };

    const togglePinOpen = (frameId, forcePin = undefined) => {
      const id = cleanString(frameId);
      if (!id) return false;
      const next = forcePin === undefined ? !pinnedOpenIds.has(id) : Boolean(forcePin);
      if (next) pinnedOpenIds.add(id);
      else pinnedOpenIds.delete(id);
      syncZoomLod(lastZoom);
      return next;
    };

    const resolveDomCardInfo = (cardId) => {
      const el = typeof doc?.getElementById === 'function' ? doc.getElementById(cardId) : null;
      if (!el) return { id: cardId, kind: 'card', title: cardId };
      const cls = String(el.className || '');
      const has = (name) => Boolean(el.classList?.contains?.(name) || cls.includes(name));
      const widgetSub = has('egd-widget-card') ? (el.dataset?.widgetType || el._widgetRecord?.widgetType || 'widget') : null;
      const kind = widgetSub && Object.hasOwn(CARD_KIND_KOREAN_LABELS, widgetSub) ? widgetSub
        : has('egd-widget-card') ? 'widget'
        : has('egd-browser-card') ? 'browser'
        : has('egd-memo-card') ? 'memo'
        : has('egd-file-card') ? 'file'
        : has('egd-terminal-card') ? 'terminal'
        : has('egd-ontology-card') ? 'ontology'
        : has('egd-chat-card') ? 'chat'
        : 'card';
      const kindLabel = CARD_KIND_KOREAN_LABELS[kind] || CARD_KIND_KOREAN_LABELS.card;
      let rawTitle = '';
      if (has('egd-widget-card')) {
        rawTitle = String(
          el._widgetRecord?.title
          || el.querySelector?.('.egd-widget-card-title')?.textContent
          || kindLabel
        ).trim();
      } else if (kind === 'browser') {
        rawTitle = String(
          el.querySelector?.('.egd-card-page-title, .egd-card-title')?.textContent
          || el._browserControls?.getState?.()?.title
          || '',
        ).trim();
      } else if (kind === 'memo') {
        const bodyText = String(el._memoRecord?.text || el.querySelector?.('.egd-memo-text, textarea')?.value || '').trim();
        const firstLine = bodyText.split(/\r?\n/)[0]?.trim() || '';
        rawTitle = firstLine || String(el.querySelector?.('.egd-memo-title')?.textContent || '').trim();
      } else if (kind === 'file') {
        rawTitle = String(el.querySelector?.('.egdesk-file-title, .egd-file-card-title')?.textContent || el._fileRecord?.root?.name || '').trim();
      } else if (kind === 'ontology') {
        rawTitle = String(el.querySelector?.('.egd-ontology-human-topic-title, .egd-ontology-title, .egd-desk-window-title')?.textContent || '기억 지도').trim();
      } else {
        rawTitle = String(el.querySelector?.('.egd-card-title, .egd-chat-card-title, .egd-terminal-title, .egd-desk-window-title')?.textContent || el.dataset?.title || '').trim();
      }
      if (!rawTitle || /^egd-[a-z-]+-\d+$/i.test(rawTitle)) {
        rawTitle = kind === 'browser' ? '시작 페이지' : kindLabel;
      }
      const title = rawTitle.startsWith('chrome://userchrome/content/egdesk-start.html') ? '시작 페이지' : rawTitle;
      const active = el.getAttribute?.('data-agent-writing') === 'true';
      return { id: cardId, kind, title, active };
    };

    const syncZoomLod = (zoom, { resolveMemberCards = null, force = false } = {}) => {
      const priorScale = flowLabelScale(lastZoom);
      if (Number.isFinite(Number(zoom)) && Number(zoom) > 0) lastZoom = Number(zoom);
      const summary = [];
      let anyLayoutOrLodChanged = false;
      const frames = store.listFrames();
      const liveIds = new Set(frames.map((f) => f.frameId));
      for (const staleId of Array.from(macroFoldedByFrame.keys())) {
        if (!liveIds.has(staleId)) {
          releaseRemovedFrame(staleId);
          anyLayoutOrLodChanged = true;
        }
      }
      for (const staleId of Array.from(collapsedHiddenByFrame.keys())) {
        if (!liveIds.has(staleId)) {
          releaseRemovedFrame(staleId);
          anyLayoutOrLodChanged = true;
        }
      }
      const desiredHiddenByCard = new Map();
      const newlyHiddenByCard = new Map();
      const candidateUnhideByCard = new Map();

      for (const frame of frames) {
        const entry = nodes.get(frame.frameId);
        if (!entry) continue;
        const pinOpen = pinnedOpenIds.has(frame.frameId);
        const hadPrevLod = lodByFrameId.has(frame.frameId);
        const prevLod = lodByFrameId.get(frame.frameId) || 'meso';
        const nextLod = autoMacroFold
          ? resolveConceptZoomLod(lastZoom, { currentLod: prevLod, pinOpen })
          : 'meso';
        lodByFrameId.set(frame.frameId, nextLod);
        const shouldMacroFold = autoMacroFold
          && nextLod === 'macro'
          && !frame.collapsed
          && !pinOpen
          && frame.cardIds.length > 0;
        const prevFolded = macroFoldedByFrame.get(frame.frameId);
        const wasMacroFolded = Boolean(prevFolded && prevFolded.size > 0);
        const lodChanged = !hadPrevLod || prevLod !== nextLod || wasMacroFolded !== shouldMacroFold;
        if (lodChanged) {
          measuredFrameSizes.delete(frame.frameId);
        }

        if (entry.root.getAttribute?.('data-zoom-lod') !== nextLod) {
          entry.root.setAttribute('data-zoom-lod', nextLod);
        }
        const pinAttr = pinOpen ? 'true' : 'false';
        if (entry.root.getAttribute?.('data-pin-open') !== pinAttr) {
          entry.root.setAttribute('data-pin-open', pinAttr);
        }
        entry.root.classList?.toggle?.('egd-entity-frame-macro-folded', shouldMacroFold);
        entry.pinOpenBtn?.setAttribute?.('aria-pressed', pinAttr);
        if (entry.pinOpenBtn) entry.pinOpenBtn.hidden = !autoMacroFold || frame.collapsed || shouldMacroFold;
        syncHeaderZoomOffset(entry, frame, shouldMacroFold, { cardsMoved: force });

        // Two-pass visibility reconciliation: compute desired hidden cards across ALL frames
        // so moving a card between macro-folded/collapsed frames never leaves it unhidden.
        let membershipFoldChanged = false;
        if (frame.collapsed) {
          for (const cid of frame.cardIds) desiredHiddenByCard.set(cid, frame);
        }
        if (shouldMacroFold) {
          const nextFolded = new Set(frame.cardIds);
          for (const cid of nextFolded) {
            desiredHiddenByCard.set(cid, frame);
            const liveCardEl = doc?.getElementById?.(cid) || null;
            const stillVisibleInDom = Boolean(liveCardEl && liveCardEl.hidden !== true);
            if (force || !prevFolded || !prevFolded.has(cid) || stillVisibleInDom) {
              membershipFoldChanged = true;
              newlyHiddenByCard.set(cid, frame);
            }
          }
          if (prevFolded) {
            for (const cid of prevFolded) {
              if (!nextFolded.has(cid)) {
                membershipFoldChanged = true;
                candidateUnhideByCard.set(cid, frame);
              }
            }
          }
          macroFoldedByFrame.set(frame.frameId, nextFolded);
        } else if (prevFolded && prevFolded.size > 0) {
          membershipFoldChanged = true;
          macroFoldedByFrame.delete(frame.frameId);
          const memberSet = new Set(frame.cardIds);
          for (const cid of prevFolded) {
            if (!frame.collapsed || !memberSet.has(cid)) {
              candidateUnhideByCard.set(cid, frame.collapsed ? null : frame);
            }
          }
        }

        if (lodChanged || membershipFoldChanged) {
          anyLayoutOrLodChanged = true;
        }

        if (entry.collapseBtn) {
          const effectivelyFolded = frame.collapsed || shouldMacroFold;
          entry.collapseBtn.textContent = effectivelyFolded ? ENTITY_FRAME_COPY.expandLabel : ENTITY_FRAME_COPY.collapseLabel;
          entry.collapseBtn.setAttribute('aria-expanded', effectivelyFolded ? 'false' : 'true');
        }
        const layerText = cleanLayerDescription(frame.layerDescription) || frame.factSummary || '';
        const hasLayerDesc = Boolean(layerText);
        if (entry.summaryEl) {
          entry.summaryEl.textContent = layerText;
          entry.summaryEl.hidden = !(frame.collapsed || shouldMacroFold) || !hasLayerDesc;
        }
        if (entry.expandHintEl) {
          entry.expandHintEl.hidden = !frame.collapsed || frame.cardIds.length === 0 || !hasLayerDesc;
        }
        if (entry.macroStackEl) {
          if (autoMacroFold && nextLod === 'macro' && !frame.collapsed) {
            const rawMembers = typeof resolveMemberCards === 'function'
              ? resolveMemberCards(frame)
              : frame.cardIds.map(resolveDomCardInfo);
            const members = Array.isArray(rawMembers) ? rawMembers.filter(Boolean) : [];
            const macroKey = `${pinOpen ? 1 : 0}|${frame.label || ''}|${members.map((m) => `${m.id}:${m.kind}:${m.title}:${m.active ? 1 : 0}`).join('|')}`;
            if (lastMacroRenderKeyByFrame.get(frame.frameId) !== macroKey || entry.macroStackEl.hidden) {
              lastMacroRenderKeyByFrame.set(frame.frameId, macroKey);
              const model = buildConceptMacroTileModel({ ...frame, pinOpen }, members);
              entry.macroStackEl.hidden = false;
              entry.macroStackEl.setAttribute('data-pulse', model.pulseActive ? 'true' : 'false');
              const badgeRow = doc.createElement('div');
              badgeRow.className = 'egd-entity-frame-macro-badges';
              for (const k of model.kindSummary) {
                const b = doc.createElement('span');
                b.className = 'egd-entity-frame-macro-badge';
                b.textContent = `${k.label} ${k.count}`;
                badgeRow.appendChild(b);
              }
              const previewNodes = [];
              if (Array.isArray(model.previewCards) && model.previewCards.length > 0) {
                const listEl = doc.createElement('div');
                listEl.className = 'egd-entity-frame-macro-previews';
                for (const pc of model.previewCards) {
                  const row = doc.createElement('div');
                  row.className = 'egd-entity-frame-macro-preview-row';
                  const kindTag = doc.createElement('span');
                  kindTag.className = 'egd-entity-frame-macro-preview-kind';
                  kindTag.textContent = pc.kindLabel || CARD_KIND_KOREAN_LABELS[pc.kind] || CARD_KIND_KOREAN_LABELS.card;
                  const titleSpan = doc.createElement('span');
                  titleSpan.className = 'egd-entity-frame-macro-preview-title';
                  titleSpan.textContent = pc.title || pc.id;
                  row.appendChild(kindTag);
                  row.appendChild(titleSpan);
                  listEl.appendChild(row);
                }
                previewNodes.push(listEl);
              }
              entry.macroStackEl.replaceChildren?.(badgeRow, ...previewNodes);
            }
          } else {
            lastMacroRenderKeyByFrame.delete(frame.frameId);
            entry.macroStackEl.hidden = true;
          }
        }
        summary.push({ frameId: frame.frameId, lod: nextLod, pinOpen, macroFolded: shouldMacroFold });
      }
      if (onCardVisibilityChange) {
        for (const [cid, ownerFrame] of candidateUnhideByCard.entries()) {
          if (!desiredHiddenByCard.has(cid)) {
            try { onCardVisibilityChange(cid, false, ownerFrame); } catch {}
          }
        }
        for (const [cid, ownerFrame] of newlyHiddenByCard.entries()) {
          try { onCardVisibilityChange(cid, true, ownerFrame); } catch {}
        }
      }
      if (anyLayoutOrLodChanged || !flowEdgesSyncedOnce) {
        syncFlowEdges({ skipLayoutReads: true });
        if (anyLayoutOrLodChanged && onLayoutOrVisibilityChange) {
          try { onLayoutOrVisibilityChange({ reason: 'zoom-lod', zoom: lastZoom }); } catch {}
        }
      } else if (priorScale !== flowLabelScale(lastZoom)) {
        positionFlowLabels?.();
      }
      return summary;
    };

    // The frames' names as they stand now, for whoever has to keep off them. Empty where a name shrinks with the camera.
    const nameOf = (frame, zoom = lastZoom) => {
      const entry = nodes.get(frame.frameId);
      if (!entry) return null;
      const macroFolded = Boolean(macroFoldedByFrame.get(frame.frameId)?.size);
      syncFrameName(entry, frame, { isMacroFolded: macroFolded, cardsMoved: false });
      const rect = macroFolded ? null : resolveEntityFrameDisplayRect(frame);
      return rect && {
        frameId: frame.frameId, zoom, headRoom: entry.headRoom ?? undefined, x: rect.x, y: rect.y, width: rect.width, height: rect.height,
        folded: frame.collapsed === true, room: entry.nameRoom, text: frame.label, cardIds: [...frame.cardIds],
      };
    };
    const listNames = (zoom = lastZoom) => (worldFixedCanvas() ? store.listFrames().map(frame => nameOf(frame, zoom)).filter(Boolean) : []);
    // From placeFrameNames, worked out where the camera rests: the room is kept, so that the name stands right at every zoom from there on.
    // Returns whether the name is drawn in another place now.
    const setNameFit = (frameId, { fit = '', room = Infinity } = {}) => {
      const id = cleanString(frameId), entry = nodes.get(id), frame = store.getFrame(id);
      if (!entry || !frame) return false;
      const was = `${entry.nameFit || ''} ${Boolean(entry.nameOnly)}`;
      entry.nameRoom = room;
      entry.nameHidden = fit === 'none';
      syncFrameName(entry, frame, { isMacroFolded: Boolean(macroFoldedByFrame.get(id)?.size), cardsMoved: false });
      return was !== `${entry.nameFit || ''} ${Boolean(entry.nameOnly)}`;
    };
    const getNameBox = (frameId) => {
      const frame = worldFixedCanvas() ? store.getFrame(cleanString(frameId)) : null;
      const name = frame ? nameOf(frame) : null;
      if (!name) return null;
      const box = frameNameBox(name);
      return { x: name.x + box.x, y: name.y + box.y, width: box.width, height: box.height };
    };

    return {
    store,
    syncAll,
    syncFrame,
    syncZoomLod,
    listNames,
    setNameFit,
    getNameBox,
    setConceptLinks,
    getConceptLinks,
    syncFlowEdges,
    togglePinOpen,
    isPinnedOpen: (frameId) => pinnedOpenIds.has(cleanString(frameId)),
    isMacroFolded: (frameId) => Boolean(macroFoldedByFrame.get(cleanString(frameId))?.size),
    getZoomLod: (frameId) => lodByFrameId.get(cleanString(frameId)) || 'meso',
    setDropTarget,
    setDropHighlight,
    adoptCardIntoFrame,
    setPreziActive,
    getPreziActive: () => activePreziFrameId,
    inspectSubject: (frameId) => triggerInspectSubject(frameId),
    toggleCollapse,
    beginFrameDrag,
    stepFrameDrag,
    endFrameDrag,
    getElement: (frameId) => nodes.get(cleanString(frameId))?.root || null,
    getDropTarget: () => activeDropFrameId,
    destroy,
  };
}
