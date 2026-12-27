// Pure view models for the Canvas view bar and the off-screen edge dots:
// where the dots sit and how many fold into "+N", what a typed zoom means,
// which earlier view [돌아가기] returns to, and how the snap toggle reads.
// No DOM, no state: the surface script owns drawing and the camera.

import { withRo } from './EGDeskPlaceNav.sys.mjs';

export const ZOOM_STEP = 1.25;
export const ZOOM_PERCENT_MIN = 1;
export const ZOOM_PERCENT_MAX = 400;
export const EDGE_DOTS_PER_SIDE = 3;
export const EDGE_DOT_GAP_PX = 24;
export const EDGE_DOT_TARGET_LIMIT = 200;

const SIDES = ['top', 'right', 'bottom', 'left'];
const SIDE_LABELS = Object.freeze({ top: '위쪽', right: '오른쪽', bottom: '아래쪽', left: '왼쪽' });
const finite = (...values) => values.every(Number.isFinite);
const BIDI_AND_CONTROL_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const MAX_AVOID_STEPS = 4096;

function stripLoneSurrogates(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += str[i] + str[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += str[i];
  }
  return out;
}

function safeString(value) {
  if (value === null || value === undefined || typeof value === 'symbol') return '';
  if (typeof value === 'string') return value;
  try { return String(value); } catch { return ''; }
}

// ---------------------------------------------------------------------------
// Zoom typed into the view bar. "150", "150%", " 85.5 % " are accepted; a
// value outside 1–400% is an error the user sees, never silently clamped.

export function parseZoomPercentInput(text, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const min = Number.isFinite(safeOpts.min) && safeOpts.min > 0 ? safeOpts.min : ZOOM_PERCENT_MIN;
  const max = Number.isFinite(safeOpts.max) && safeOpts.max >= min ? safeOpts.max : Math.max(min, ZOOM_PERCENT_MAX);
  const raw = safeString(text).normalize('NFKC').trim().replace(/\s*%$/, '').trim();
  if (!raw) return { ok: false, reason: 'empty', message: '배율을 숫자로 입력하세요.' };
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return { ok: false, reason: 'not-number', message: '배율을 숫자로 입력하세요.' };
  const percent = Number(raw);
  if (!Number.isFinite(percent) || percent < min || percent > max) {
    return { ok: false, reason: 'out-of-range', message: `${min}~${max}% 사이로 입력하세요.` };
  }
  return { ok: true, percent, zoom: percent / 100 };
}

// The camera that keeps the same screen point (the anchor) over the same
// world point while the zoom changes to the typed value.
export function zoomCameraAt(opts = {}) {
  const { pan, zoom, nextZoom, anchor } = opts && typeof opts === 'object' ? opts : {};
  if (!finite(pan?.x, pan?.y, zoom, nextZoom, anchor?.x, anchor?.y) || !(zoom > 0) || !(nextZoom > 0)) return null;
  const ratio = nextZoom / zoom;
  const nextX = anchor.x - (anchor.x - pan.x) * ratio;
  const nextY = anchor.y - (anchor.y - pan.y) * ratio;
  if (!finite(ratio, nextX, nextY)) return null;
  return { pan: { x: nextX, y: nextY }, zoom: nextZoom };
}

// ---------------------------------------------------------------------------
// [돌아가기]: one remembered view, taken just before 전체 보기 · 미니맵 · 찾기
// moves the camera. A later explicit move replaces it; returning clears it.

const toCamera = value => (finite(value?.pan?.x, value?.pan?.y, value?.zoom) && value.zoom > 0
  ? { pan: { x: value.pan.x, y: value.pan.y }, zoom: value.zoom } : null);

export function sameCamera(a, b, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const panTolerance = Number.isFinite(safeOpts.panTolerance) && safeOpts.panTolerance >= 0 ? safeOpts.panTolerance : 0.5;
  const zoomTolerance = Number.isFinite(safeOpts.zoomTolerance) && safeOpts.zoomTolerance >= 0 ? safeOpts.zoomTolerance : 0.0005;
  const left = toCamera(a);
  const right = toCamera(b);
  return !!left && !!right && Math.abs(left.pan.x - right.pan.x) <= panTolerance
    && Math.abs(left.pan.y - right.pan.y) <= panTolerance && Math.abs(left.zoom - right.zoom) <= zoomTolerance;
}

export function createReturnView() {
  let saved = null;
  let trail = null; // where the last chained move left the camera
  return {
    remember(camera) {
      const next = toCamera(camera);
      if (!next) return false;
      saved = next;
      trail = null;
      return true;
    },
    // Called after the move: a press that did not move the camera (전체 보기
    // twice in a row) must not overwrite the view the user can still return to.
    // Chained moves (⌘Z pressed again and again) are one trip: until the person
    // moves the camera, the way back leads to where the first one started.
    rememberIfMoved(before, after, opts) {
      const from = toCamera(before);
      if (!from || sameCamera(from, after)) return false;
      const chain = opts?.chain === true;
      const going = chain && !!saved && sameCamera(trail, from);
      trail = chain ? toCamera(after) : null;
      if (going) return false;
      saved = from;
      return true;
    },
    // The app moved the camera on its own in the middle of such a trip.
    follow(from, to) { if (sameCamera(trail, from)) trail = toCamera(to); },
    // A view equal to where the camera already is gives nothing to return to.
    available(current) { return !!saved && !sameCamera(saved, current); },
    peek() { return saved ? { pan: { ...saved.pan }, zoom: saved.zoom } : null; },
    take(current) {
      trail = null;
      if (!saved || sameCamera(saved, current)) { saved = null; return null; }
      const out = saved;
      saved = null;
      return out;
    },
    clear() { saved = null; trail = null; },
  };
}

export const RETURN_BUTTON_COPY = Object.freeze({
  availableTitle: '이동하기 전에 보던 자리로 돌아가기',
  disabledTitle: '돌아갈 자리가 없습니다. 전체 보기·미니맵·찾기로 이동한 뒤에 쓸 수 있습니다.',
});

export function returnButtonView(available) {
  return available
    ? { disabled: false, title: RETURN_BUTTON_COPY.availableTitle }
    : { disabled: true, title: RETURN_BUTTON_COPY.disabledTitle };
}

// ---------------------------------------------------------------------------
// Snap toggle wording, shared by the view bar button and the placement menu.

export function snapToggleView(enabled) {
  const on = enabled !== false;
  return {
    pressed: on ? 'true' : 'false',
    label: '맞춤',
    title: on
      ? '격자·안내선 맞춤 켬 — 눌러서 끄기 (끄는 동안 Option/Alt를 누르면 잠깐 꺼집니다)'
      : '격자·안내선 맞춤 끔 — 눌러서 켜기',
    menuLabel: on ? '격자 맞춤 끄기' : '격자 맞춤 켜기',
    menuTitle: on
      ? '창을 끌거나 크기를 바꿀 때 24px 격자와 안내선에 맞추지 않습니다'
      : '창을 끌거나 크기를 바꿀 때 24px 격자와 안내선에 맞춥니다',
  };
}

// ---------------------------------------------------------------------------
// Moving a View from the keyboard (the 이동 dialog's [방향키로 옮기기]):
// one arrow press is 16px, with Shift 128px.

export const NUDGE_STEP_PX = 16;
export const NUDGE_STEP_LARGE_PX = 128;
const NUDGE_DIRECTIONS = Object.freeze({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] });

export function nudgeDelta(key, opts = {}) {
  const { shift = false } = opts && typeof opts === 'object' ? opts : {};
  const direction = typeof key === 'string' && Object.hasOwn(NUDGE_DIRECTIONS, key) ? NUDGE_DIRECTIONS[key] : null;
  if (!direction) return null;
  const step = shift ? NUDGE_STEP_LARGE_PX : NUDGE_STEP_PX;
  return { dx: direction[0] * step || 0, dy: direction[1] * step || 0 };
}

export function nudgeView() {
  return {
    label: '방향키로 옮기기',
    title: `방향키로 ${NUDGE_STEP_PX}px, Shift+방향키로 ${NUDGE_STEP_LARGE_PX}px씩 옮깁니다 — Enter 적용, Esc 취소`,
    hint: `방향키 ${NUDGE_STEP_PX}px · Shift+방향키 ${NUDGE_STEP_LARGE_PX}px. Enter 적용 · Esc 취소`,
  };
}

export function nudgeStatus(pos = {}) {
  const { x, y } = pos && typeof pos === 'object' ? pos : {};
  const sx = Number.isFinite(x) ? Math.round(x) : 0;
  const sy = Number.isFinite(y) ? Math.round(y) : 0;
  return `x ${sx}, y ${sy} — Enter 적용 · Esc 취소`;
}

// Shift+press on a View bar: an unselected View joins the selection and
// becomes the active one; a selected View leaves it. `pressedIds` is the
// pressed View first, then its group mates (a group comes and goes whole).
// The selection is never emptied this way.
export function shiftClickSelection(selectedIds = [], pressedIds = [], activeId = null) {
  const unique = list => Array.from(new Set((Array.isArray(list) ? list : []).filter(id => id != null && id !== '')));
  const selected = unique(selectedIds);
  const pressed = unique(pressedIds);
  const activeIn = ids => (ids.includes(activeId) ? activeId : ids[0] ?? null);
  if (!pressed.length) return { ids: selected, activeId: activeIn(selected) };
  if (!selected.includes(pressed[0])) {
    const ids = [...selected, ...pressed.filter(id => !selected.includes(id))];
    return { ids, activeId: pressed[0] };
  }
  const rest = selected.filter(id => !pressed.includes(id));
  if (!rest.length) return { ids: selected, activeId: activeIn(selected) };
  return { ids: rest, activeId: activeIn(rest) };
}

// ---------------------------------------------------------------------------
// Edge dots. Input: the points from EGDeskCanvasLayout.edgeIndicators (one per
// off-screen View, on the visible area's edge). Per side the nearest Views
// keep their own dot; the rest fold into one "+N" dot that leads to the
// nearest of them. Dots on one side are spread so they never stack.

// priority(id): 0 for the window a Briefing is reading, 1 for a window an
// Agent is working in, 2 (default) for the rest (UX-05). On each side those
// keep their own dot first; distance orders Views of the same rank.
export function edgeDotModel(indicators = [], opts = {}) {
  const {
    perSide = EDGE_DOTS_PER_SIDE, gap = EDGE_DOT_GAP_PX, titles = null, bounds = null, priority = null,
  } = opts && typeof opts === 'object' ? opts : {};
  const rankOf = id => {
    if (typeof priority !== 'function') return 2;
    try {
      const value = Number(priority(id));
      return Number.isFinite(value) ? value : 2;
    } catch { return 2; }
  };
  // The caller's Map is made in the window, another global than this module,
  // where `instanceof Map` is false; it is read by its get method instead.
  const windowOf = id => {
    let value;
    try {
      if (typeof titles?.get === 'function') value = titles.get(id);
      else if (titles && typeof titles === 'object' && (typeof id === 'string' || typeof id === 'number') && Object.hasOwn(titles, id)) {
        value = titles[id];
      }
    } catch { value = undefined; }
    const text = stripLoneSurrogates(safeString(value))
      .replace(BIDI_AND_CONTROL_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '이름 없는 카드';
    return text === '카드' || /\s카드$/.test(text) ? text : `${text} 카드`;
  };
  const keep = Number.isFinite(perSide) ? Math.max(1, Math.floor(perSide) || 1) : EDGE_DOTS_PER_SIDE;
  const safeGap = Number.isFinite(gap) ? gap : EDGE_DOT_GAP_PX;
  const out = [];
  for (const side of SIDES) {
    const list = (Array.isArray(indicators) ? indicators : [])
      .filter(item => item?.side === side && item.id != null && finite(item.x, item.y))
      .map((item, index) => ({
        item,
        index,
        rank: rankOf(item.id),
        dist: Number.isFinite(item.distance) ? item.distance : Infinity,
      }))
      .sort((a, b) => a.rank - b.rank || a.dist - b.dist || a.index - b.index)
      .map(entry => entry.item);
    if (!list.length) continue;
    const single = list.length <= keep ? list : list.slice(0, keep - 1);
    const rest = list.length <= keep ? [] : list.slice(keep - 1);
    const dots = single.map(item => ({
      key: `view:${item.id}`, type: 'view', side, x: item.x, y: item.y, id: item.id, ids: [item.id], count: 1,
      text: '', label: `${SIDE_LABELS[side]} 화면 밖 · ${withRo(windowOf(item.id))} 이동`,
    }));
    if (rest.length) {
      const nearest = rest[0];
      dots.push({
        key: `more:${side}`, type: 'more', side, x: nearest.x, y: nearest.y, id: nearest.id,
        ids: rest.map(item => item.id), count: rest.length, text: `+${rest.length}`,
        label: `${SIDE_LABELS[side]} 화면 밖 카드 ${rest.length}개 더 · 가장 가까운 ${withRo(windowOf(nearest.id))} 이동`,
      });
    }
    out.push(...spreadAlongSide(dots, side, safeGap, bounds));
  }
  return out;
}

function spreadAlongSide(dots, side, gap, bounds) {
  const axis = side === 'left' || side === 'right' ? 'y' : 'x';
  const low = axis === 'y' ? bounds?.top : bounds?.left;
  const high = axis === 'y' ? bounds?.bottom : bounds?.right;
  const sorted = dots.map(dot => ({ ...dot })).sort((a, b) => a[axis] - b[axis]);
  if (!Number.isFinite(gap) || !(gap > 0) || sorted.length < 2) return sorted;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i][axis] - sorted[i - 1][axis] < gap) sorted[i][axis] = sorted[i - 1][axis] + gap;
  }
  if (Number.isFinite(high) && sorted[sorted.length - 1][axis] > high) {
    sorted[sorted.length - 1][axis] = high;
    for (let i = sorted.length - 2; i >= 0; i--) {
      if (sorted[i + 1][axis] - sorted[i][axis] < gap) sorted[i][axis] = sorted[i + 1][axis] - gap;
    }
  }
  if (Number.isFinite(low) && sorted[0][axis] < low) {
    // More dots than the side can hold at this gap: keep them on screen, evenly.
    const span = Number.isFinite(high) ? Math.max(0, high - low) : gap * (sorted.length - 1);
    const step = sorted.length > 1 ? span / (sorted.length - 1) : 0;
    sorted.forEach((dot, index) => { dot[axis] = low + step * index; });
  }
  return sorted;
}

// Dots are hidden while something else already shows where everything is
// (the minimap) or while the Canvas itself is not what the user is looking at.
export function edgeDotsVisible(opts = {}) {
  const { minimapOpen = false, fullscreen = false, browserFocus = false, restoring = false } = opts && typeof opts === 'object' ? opts : {};
  return !minimapOpen && !fullscreen && !browserFocus && !restoring;
}

// c35 (UX-2): the dots for Views below the visible area sat on the safe area's bottom edge, right above the dock, on top of the words of the card behind them. The bottom-side dots go
// to the dock's own band (its vertical middle), beside the dock (never over it), spread so they never overlap. Other sides are untouched.
export function edgeDotsBesideDock(dots = [], opts = {}) {
  const { dock = null, viewport = null, step = 26, margin = 16 } = opts && typeof opts === 'object' ? opts : {};
  const list = Array.isArray(dots) ? dots : [];
  if (!dock || !viewport || ![dock.left, dock.right, dock.top, dock.height, viewport.width].every(Number.isFinite)
    || !(dock.height > 0) || !(viewport.width > 0)) return list;
  const safeStep = Number.isFinite(step) && step > 0 ? step : 26;
  const safeMargin = Math.min(Number.isFinite(margin) && margin >= 0 ? margin : 16, viewport.width / 2);
  const y = Math.round(dock.top + dock.height / 2);
  const bottom = list.filter(dot => dot?.side === 'bottom' && Number.isFinite(dot.x));
  if (!bottom.length) return list;
  const lo = dock.left - safeMargin, hi = dock.right + safeMargin;
  const place = new Map();
  for (const dot of bottom) {
    let x = dot.x;
    if (x > lo && x < hi) x = (x - lo) < (hi - x) ? lo : hi; // the nearer side of the dock
    place.set(dot, Math.min(Math.max(x, safeMargin), viewport.width - safeMargin));
  }
  // spread dots that would touch: keep order along the edge, push apart on the side they are on
  const sorted = [...bottom].sort((a, b) => place.get(a) - place.get(b));
  const left = sorted.filter(dot => place.get(dot) <= lo), right = sorted.filter(dot => place.get(dot) >= hi);
  for (let i = left.length - 1, edge = lo; i >= 0; i--) { place.set(left[i], Math.min(place.get(left[i]), edge)); edge = place.get(left[i]) - safeStep; }
  for (let i = 0, edge = hi; i < right.length; i++) { place.set(right[i], Math.max(place.get(right[i]), edge)); edge = place.get(right[i]) + safeStep; }
  const out = new Map(bottom.map(dot => [dot, { ...dot, x: Math.min(Math.max(place.get(dot), safeMargin), viewport.width - safeMargin), y }]));
  return list.map(dot => out.get(dot) ?? dot);
}

// u1 (item 5): c35 moved only the BOTTOM dots (beside the dock). The dots of the other sides, and a bottom dot beside a dock that a card reaches, still sat on whatever card (or card text) was under
// them at the edge. No dot may cover a card: each is slid along its own edge to the nearest spot whose hit box (the 22 px button, wider for a "+N" dot) touches no card; when the whole edge is
// covered it goes to the outer gutter (a few px from the window's edge) and, failing that, to the spot that covers the least card area. Dots keep `gap` px apart and keep their order.
// `cards`: client rects ({left, top, right, bottom}) of the Views on screen. Pure; dots that already touch no card are returned unchanged.
export function edgeDotsAvoidCards(dots = [], opts = {}) {
  const { cards = [], viewport = null, gutter = 8, step = 6, gap = 26 } = opts && typeof opts === 'object' ? opts : {};
  const list = Array.isArray(dots) ? dots : [];
  if (!viewport || !finite(viewport.width, viewport.height) || !(viewport.width > 0) || !(viewport.height > 0) || !list.length) return list;
  const boxes = (Array.isArray(cards) ? cards : []).filter(c => c && [c.left, c.top, c.right, c.bottom].every(Number.isFinite) && c.right > c.left && c.bottom > c.top);
  if (!boxes.length) return list;
  const safeGutter = Number.isFinite(gutter) && gutter >= 0 ? gutter : 8;
  const safeGap = Number.isFinite(gap) && gap >= 0 ? gap : 26;
  const half = dot => ({ w: dot.type === 'more' || dot.count > 1 ? 22 : 12, h: 12 });
  const area = (w, h, x, y) => {
    let sum = 0;
    for (let i = 0; i < boxes.length; i += 1) {
      const c = boxes[i];
      const ox = Math.min(x + w, c.right) - Math.max(x - w, c.left);
      if (ox <= 0) continue;
      const oy = Math.min(y + h, c.bottom) - Math.max(y - h, c.top);
      if (oy > 0) sum += ox * oy;
    }
    return sum;
  };
  const vertical = dot => dot.side === 'left' || dot.side === 'right';
  const maxDelta = Math.max(viewport.width, viewport.height);
  const rawStep = Number.isFinite(step) && step > 0 ? step : 6;
  const safeStep = Math.max(rawStep, maxDelta / MAX_AVOID_STEPS);
  const placed = [];
  const out = new Map();
  const validDots = list.filter(dot => dot && typeof dot === 'object' && finite(dot.x, dot.y));
  const order = [...validDots].sort((a, b) => (vertical(a) ? a.y : a.x) - (vertical(b) ? b.y : b.x));
  for (let oi = 0; oi < order.length; oi += 1) {
    const dot = order[oi];
    const { w, h } = half(dot);
    // Dots that already touch no card stay untouched (avoids O(viewport/step * cards) scan).
    if (area(w, h, dot.x, dot.y) === 0) {
      placed.push(dot);
      out.set(dot, dot);
      continue;
    }
    const isVert = vertical(dot);
    const low = safeGutter + (isVert ? h : w);
    const high = (isVert ? viewport.height : viewport.width) - low;
    const homeAlong = isVert ? dot.y : dot.x;
    const acrossHome = isVert ? dot.x : dot.y;
    const acrossGutter = isVert
      ? (dot.side === 'left' ? safeGutter + w : viewport.width - safeGutter - w)
      : (dot.side === 'top' ? safeGutter + h : viewport.height - safeGutter - h);
    const hasDistinctGutter = acrossGutter !== acrossHome;
    const apart = value => {
      for (let pi = 0; pi < placed.length; pi += 1) {
        const other = placed[pi];
        if (other.side === dot.side && Math.abs((isVert ? other.y : other.x) - value) < safeGap) return false;
      }
      return true;
    };

    let bestZeroX = 0, bestZeroY = 0, bestZeroScore = Infinity, bestZeroRank = 2;
    let bestAnyX = 0, bestAnyY = 0, bestAnyCov = Infinity, bestAnyScore = Infinity, bestAnyRank = 2;
    let hasZero = false, hasAny = false;

    for (let iter = 0, delta = 0; delta <= maxDelta && iter <= MAX_AVOID_STEPS; iter += 1, delta += safeStep) {
      if (hasZero && delta > bestZeroScore) break;
      const signCount = delta === 0 ? 1 : 2;
      for (let rank = 0; rank < (hasDistinctGutter ? 2 : 1); rank += 1) {
        const score = delta + rank;
        if (hasZero && score > bestZeroScore) continue;
        const perp = rank === 0 ? acrossHome : acrossGutter;
        for (let si = 0; si < signCount; si += 1) {
          const value = homeAlong + (si === 0 ? delta : -delta);
          if (value < low || value > high) continue;
          if (!apart(value)) continue;
          const cx = isVert ? perp : value;
          const cy = isVert ? value : perp;
          const cov = area(w, h, cx, cy);
          if (cov === 0) {
            if (!hasZero || score < bestZeroScore || (score === bestZeroScore && rank < bestZeroRank)) {
              hasZero = true;
              bestZeroX = cx; bestZeroY = cy; bestZeroScore = score; bestZeroRank = rank;
            }
          } else if (!hasZero) {
            if (!hasAny || cov < bestAnyCov || (cov === bestAnyCov && (score < bestAnyScore || (score === bestAnyScore && rank < bestAnyRank)))) {
              hasAny = true;
              bestAnyX = cx; bestAnyY = cy; bestAnyCov = cov; bestAnyScore = score; bestAnyRank = rank;
            }
          }
        }
      }
    }

    const hasBest = hasZero || hasAny;
    const bestX = hasZero ? bestZeroX : bestAnyX;
    const bestY = hasZero ? bestZeroY : bestAnyY;
    const moved = hasBest && (bestX !== dot.x || bestY !== dot.y) ? { ...dot, x: bestX, y: bestY } : dot;
    placed.push(moved);
    out.set(dot, moved);
  }
  return list.map(dot => out.get(dot) ?? dot);
}
