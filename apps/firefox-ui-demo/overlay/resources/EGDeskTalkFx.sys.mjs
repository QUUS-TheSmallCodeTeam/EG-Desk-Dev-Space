// Round n design ninth pass (lane TALKFX; user 12-01 22:33 "the visual interaction matters"). A change made by talking (card's Board,
// a Board Thread's Board, answer effort, procedure, MemBrain record) left one receipt line under the answer and nothing on the thing
// that changed. With the canonical look on, the changed thing is marked once for a short time (TALKFX_PULSE_CLASS) and a receipt
// line made in this window comes in softly once (TALKFX_IN_CLASS); the V9-TALKFX CSS block paints both. Look off: every call
// returns false before any write. Pure: no DOM lookups, no words; timers are handed in by the window (none of this scope's own).
export const TALKFX_PULSE_CLASS = 'egd-talkfx-pulse';
export const TALKFX_QUIET_PULSE_CLASS = 'egd-talkfx-quiet-pulse';
export const TALKFX_IN_CLASS = 'egd-talkfx-in';
// Lane FXSTRONG: a Board name in a window head that changed. The class is on for the pulse time; the old name (if one was shown)
// rides in the attribute so the V9-FXSTRONG CSS block can let it leave upward while the new one comes up. Both are taken off together.
export const TALKFX_NAME_CLASS = 'egd-talkfx-name';
export const TALKFX_NAME_WAS_ATTR = 'data-egd-fx-was';
export const TALKFX_NAME_SWAP_MS = 240; // the CSS block's swap time
export const TALKFX_FADE_MS = 1200; // the CSS block's ring and ground fade time (the class stays for TALKFX_PULSE_MS)
export const TALKFX_PULSE_MS = 1300; // the CSS block's pulse time (kept equal by the lane test)
export const TALKFX_IN_MS = 320; // the CSS block's fade time
export const TALKFX_WAIT_MS = 5000; // how long a mark waits for the redraw that shows its target
const SEEN_MAX = 400;

/**
 * createTalkFx({ isOn, setTimer, clearTimer, now }) → { mark, paint, pulse, name, enter, once }.
 * - mark(id): the change named id was applied now; the next paint(element, id) starts the pulse there.
 * - paint(element, id): called by every draw of the target. Starts the pulse on the first draw after mark and continues it
 *   (same point in time, by a negative animation delay) on an element drawn again while it runs. Nothing marked: a read, no write.
 * - pulse(element): an element that stays in the page (a card, a Board's name row, the procedure opener) is marked now.
 * - enter(element, id): a receipt line drawn for the first time comes in; drawn again while that runs, it continues. Later draws: no write.
 * - once(id): true the first time the id is asked, if the look is on then (a change seen through a draw, with no apply callback of its own).
 */
export function createTalkFx({ isOn, setTimer, clearTimer, now = () => Date.now() } = {}) {
  const on = () => { try { return typeof isOn === 'function' && isOn() === true; } catch { return false; } };
  const canTime = typeof setTimer === 'function';
  const marks = new Map(); // id → { at, shownAt }
  const entered = new Map(); // receipt id → first draw time (null: first drawn with the look off, never comes in)
  const asked = new Set();
  const running = new WeakMap(); // element → { timer, className, attribute }
  const cap = (store) => { while (store.size > SEEN_MAX) store.delete(store.keys().next().value); };
  function show(element, className, elapsed, total, attribute = null) {
    if (!element?.classList || !canTime || !Number.isFinite(elapsed) || !Number.isFinite(total)) return false; // without a timer the mark could never be taken off again
    const safeElapsed = Math.max(0, elapsed);
    const left = Math.max(0, total - safeElapsed);
    if (left <= 0) return false;
    let entry;
    try {
      const earlier = running.get(element);
      if (earlier !== undefined) {
        if (typeof clearTimer === 'function') clearTimer(earlier.timer);
        if (earlier.className !== className) element.classList.remove(earlier.className);
        if (earlier.attribute && earlier.attribute !== attribute) element.removeAttribute?.(earlier.attribute);
      }
      element.classList.add(className);
      if (safeElapsed > 0) element.style?.setProperty?.('animation-delay', `-${Math.round(safeElapsed)}ms`);
      else element.style?.removeProperty?.('animation-delay');
      entry = { timer: undefined, className, attribute };
      running.set(element, entry);
      entry.timer = setTimer(() => {
        try {
          if (running.get(element) !== entry) return;
          running.delete(element);
          element.classList.remove(className);
          element.style?.removeProperty?.('animation-delay');
          if (attribute) element.removeAttribute?.(attribute);
        } catch { /* the element is gone */ }
      }, left);
      return true;
    } catch {
      if (entry && running.get(element) === entry && entry.timer === undefined) running.delete(element);
      return false;
    }
  }
  return {
    mark(id) {
      if (!on() || !id) return false;
      const t = now();
      if (!Number.isFinite(t)) return false;
      marks.delete(id); marks.set(id, { at: t, shownAt: null }); cap(marks);
      return true;
    },
    paint(element, id) {
      if (!on() || !id) return false;
      const found = marks.get(id);
      if (!found) return false;
      const t = now();
      if (!Number.isFinite(t)) return false;
      if (found.shownAt === null) {
        if (t - found.at > TALKFX_WAIT_MS) { marks.delete(id); return false; }
        if (!element?.classList || !canTime) return false;
        found.shownAt = t;
      }
      const elapsed = t - found.shownAt;
      if (elapsed >= TALKFX_PULSE_MS) { marks.delete(id); return false; }
      return show(element, TALKFX_PULSE_CLASS, elapsed, TALKFX_PULSE_MS);
    },
    pulse(element, { quiet = false } = {}) {
      if (!on()) return false;
      return show(element, quiet ? TALKFX_QUIET_PULSE_CLASS : TALKFX_PULSE_CLASS, 0, TALKFX_PULSE_MS);
    },
    // name(element, was): the Board name element of a window head is about to show another name; was is the name shown until now ('': none).
    name(element, was = '') {
      if (!on() || !element?.classList || !canTime) return false;
      try {
        if (typeof was === 'string' && was) element.setAttribute?.(TALKFX_NAME_WAS_ATTR, was);
        else element.removeAttribute?.(TALKFX_NAME_WAS_ATTR);
      } catch { return false; }
      return show(element, TALKFX_NAME_CLASS, 0, TALKFX_PULSE_MS, TALKFX_NAME_WAS_ATTR);
    },
    enter(element, id) {
      if (!id) return false;
      const lookOn = on();
      const t = lookOn ? now() : null;
      if (lookOn && !Number.isFinite(t)) return false;
      if (!entered.has(id)) { entered.set(id, lookOn ? t : null); cap(entered); }
      const since = entered.get(id);
      if (!lookOn || since === null) return false;
      const elapsed = t - since;
      if (elapsed >= TALKFX_IN_MS) return false;
      return show(element, TALKFX_IN_CLASS, elapsed, TALKFX_IN_MS);
    },
    once(id) {
      if (!id || asked.has(id)) return false;
      asked.add(id); cap(asked);
      return on(); // first asked with the look off: remembered, so turning the look on later does not mark an old change
    },
  };
}
