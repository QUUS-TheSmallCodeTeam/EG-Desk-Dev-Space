// Round n design ninth pass (lane FLY; philosophy P17, gaps V1/V2): where a result went is shown by a short flight, not by a sentence.
// A card that joins a Board sends a small token from its head's Board label to that Board's entry in the left rail (the other way when it
// leaves); an automatic MemBrain record sends a dot from its receipt line to the place where the memory is read. The token is a fixed overlay
// made by the window; nothing on the Desk moves (no card, no camera, no scroll). Either end off screen: no flight. Reduced motion: no flight,
// only the mark at the far end. Look off: every call returns false before any read of a place or any write.
// Pure: geometry from rects, no DOM lookups, no words; timers are handed in by the window (none of this scope's own).
export const FLY_MIN_MS = 280;
export const FLY_MAX_MS = 620;
export const FLY_REMOVE_MAX_MS = 700; // a token never outlives this
export const FLY_BASE_MS = 200; // the time of a flight of no length, before the clamp
export const FLY_MS_PER_PX = 0.5;
export const FLY_ARRIVE_MS = 600; // the CSS block's time of the mark at the far end (kept equal by the lane test)
export const FLY_TOKEN_CLASS = 'egd-flyfx-token';
export const FLY_ARRIVE_CLASS = 'egd-flyfx-arrive';
export const FLY_EDGE_INSET = 6; // px: where a flight toward an off screen end stops, inside the safe area
export const FLY_KINDS = Object.freeze(['board', 'memory']);

const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const round1 = value => Math.round(value * 10) / 10;

/** The middle of a rect ({ left, top, width, height }), or null when it is not a rect with a size. */
export function rectCentre(rect) {
  const left = num(rect?.left), top = num(rect?.top), width = num(rect?.width), height = num(rect?.height);
  if (left === null || top === null || width === null || height === null || width <= 0 || height <= 0) return null;
  return { x: left + width / 2, y: top + height / 2 };
}

/** True when the rect has a size and its middle lies inside the viewport ({ width, height }). A hidden element (no size) is never on screen. */
export function rectOnScreen(rect, viewport) {
  const centre = rectCentre(rect), width = num(viewport?.width), height = num(viewport?.height);
  if (!centre || width === null || height === null || width <= 0 || height <= 0) return false;
  return centre.x >= 0 && centre.y >= 0 && centre.x <= width && centre.y <= height;
}

/** The time of a flight over `distance` px: longer for a longer way, never under FLY_MIN_MS, never over FLY_MAX_MS. */
export function flyDuration(distance) {
  const d = num(distance);
  if (d === null || d <= 0) return FLY_MIN_MS;
  return Math.min(FLY_MAX_MS, Math.max(FLY_MIN_MS, Math.round(FLY_BASE_MS + d * FLY_MS_PER_PX)));
}

/**
 * flightPlan({ from, to, viewport, reduced }) → null (either end off screen: nothing at all) or
 * { x, y, dx, dy, ms, moves }: the start point, the way to the end point, the time, and whether a token flies (false with reduced motion).
 */
export function flightPlan({ from, to, viewport, reduced = false } = {}) {
  if (!rectOnScreen(from, viewport) || !rectOnScreen(to, viewport)) return null;
  const a = rectCentre(from), b = rectCentre(to);
  const dx = b.x - a.x, dy = b.y - a.y;
  return { x: round1(a.x), y: round1(a.y), dx: round1(dx), dy: round1(dy), ms: flyDuration(Math.hypot(dx, dy)), moves: reduced !== true };
}

/**
 * edgePointToward(from, target, safe, inset) -> { x, y } or null: from the middle of `from` on the straight line to the middle of `target`, the point where the line
 * leaves `safe` ({ left, top, right, bottom }, shrunk by inset). null when the source is not inside it, the target is inside it (no edge to show), or either is not a rect.
 */
export function edgePointToward(from, target, safe, inset = FLY_EDGE_INSET) {
  const a = rectCentre(from), b = rectCentre(target);
  const l = num(safe?.left), t = num(safe?.top), r = num(safe?.right), bt = num(safe?.bottom), pad = Math.max(0, num(inset) ?? 0);
  if (!a || !b || l === null || t === null || r === null || bt === null) return null;
  const left = l + pad, top = t + pad, right = r - pad, bottom = bt - pad;
  if (right <= left || bottom <= top) return null;
  const inside = p => p.x >= left && p.x <= right && p.y >= top && p.y <= bottom;
  if (!inside(a) || inside(b)) return null;
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  let k = 1;
  if (dx > 0) k = Math.min(k, (right - a.x) / dx); else if (dx < 0) k = Math.min(k, (left - a.x) / dx);
  if (dy > 0) k = Math.min(k, (bottom - a.y) / dy); else if (dy < 0) k = Math.min(k, (top - a.y) / dy);
  return { x: round1(a.x + dx * k), y: round1(a.y + dy * k) };
}

/** When the token is taken off: with the end of its flight, never later than FLY_REMOVE_MAX_MS. */
export const removeAfter = ms => Math.min(FLY_REMOVE_MAX_MS, Math.max(0, num(ms) ?? FLY_REMOVE_MAX_MS));

/**
 * createFlyFx({ isOn, isReduced, viewport, makeToken, setTimer, clearTimer }) → { fly }.
 * fly({ from, to, kind, pulse, arriveAt, maxMs }) → true when something was shown.
 * - from / to: an element or a list of elements; the first one that is on screen is the end of the flight.
 * - edge(): a safe rect (or null). Only when no end of `to` is on screen: the flight ends at edgePointToward the first `to` that has a size (no mark at landing).
 * - pulse (default true): the far end is marked once with FLY_ARRIVE_CLASS for FLY_ARRIVE_MS when the token lands (at once with reduced motion).
 * - arriveAt(): the element to mark at landing, when the far end may have been drawn again meanwhile (falls back to the far end).
 * - maxMs: optional shorter flight limit, down to FLY_MIN_MS.
 * - makeToken(plan, kind) → an object with remove(): the window makes the fixed overlay; this module only decides if and for how long.
 */
export function createFlyFx({ isOn, isReduced, viewport, makeToken, setTimer, clearTimer } = {}) {
  const on = () => { try { return typeof isOn === 'function' && isOn() === true; } catch { return false; } };
  const canTime = typeof setTimer === 'function';
  const marked = new WeakMap(); // element → timer id
  const rectOf = element => { try { return element?.getBoundingClientRect?.() || null; } catch { return null; } };
  const pick = (ends, view) => {
    for (const element of Array.isArray(ends) ? ends : [ends]) {
      const rect = element ? rectOf(element) : null;
      if (rect && rectOnScreen(rect, view)) return { element, rect };
    }
    return null;
  };
  const mark = element => {
    try {
      if (!element?.classList) return false;
      const earlier = marked.get(element);
      if (earlier?.id !== undefined && typeof clearTimer === 'function') {
        try { clearTimer(earlier.id); } catch { /* already gone */ }
      }
      const token = {};
      element.classList.add(FLY_ARRIVE_CLASS);
      let id;
      try {
        id = setTimer(() => {
          try {
            if (marked.get(element)?.token !== token) return;
            marked.delete(element);
            element.classList.remove(FLY_ARRIVE_CLASS);
          } catch { /* the element is gone */ }
        }, FLY_ARRIVE_MS);
      } catch {
        try { element.classList.remove(FLY_ARRIVE_CLASS); } catch { /* already gone */ }
        marked.delete(element);
        return false;
      }
      marked.set(element, { id, token });
      return true;
    } catch { return false; }
  };
  return {
    fly({ from, to, kind = 'board', pulse = true, arriveAt = null, edge = null, maxMs = FLY_MAX_MS } = {}) {
      if (!on() || !canTime || !FLY_KINDS.includes(kind)) return false; // without a timer the token could never be taken off again
      try {
        const view = typeof viewport === 'function' ? viewport() : null;
        const a = pick(from, view);
        let b = a ? pick(to, view) : null;
        if (a && !b && typeof edge === 'function') {
          let safe = null;
          try { safe = edge(); } catch { safe = null; }
          const far = (Array.isArray(to) ? to : [to]).map(rectOf).find(rect => rectCentre(rect));
          const point = far ? edgePointToward(a.rect, far, safe) : null;
          if (point) { b = { element: null, rect: { left: point.x - 0.5, top: point.y - 0.5, width: 1, height: 1 } }; pulse = false; }
        }
        if (!a || !b) return false;
        let reduced = true;
        try { reduced = typeof isReduced === 'function' ? isReduced() === true : false; } catch { reduced = true; }
        const plan = flightPlan({ from: a.rect, to: b.rect, viewport: view, reduced });
        if (!plan) return false;
        plan.ms = Math.min(plan.ms, Math.max(FLY_MIN_MS, num(maxMs) ?? FLY_MAX_MS));
        const land = () => {
          if (pulse !== true) return false;
          let end = null;
          try { end = typeof arriveAt === 'function' ? arriveAt() : null; } catch { end = null; }
          return mark(end || b.element);
        };
        if (!plan.moves) return land();
        const token = typeof makeToken === 'function' ? makeToken(plan, kind) : null;
        if (!token) return land();
        try {
          setTimer(() => { try { token.remove?.(); } catch { /* already gone */ } land(); }, removeAfter(plan.ms));
        } catch {
          try { token.remove?.(); } catch { /* already gone */ }
          return false;
        }
        return true;
      } catch { return false; }
    },
  };
}
