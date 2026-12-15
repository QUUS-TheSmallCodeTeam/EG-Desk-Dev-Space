// Round n design ninth pass (lane ONTOFX; user 12-01: "ontology and UI/UX go on together", "the visual interaction matters", "show the
// result and its movement instead of a sentence that explains"). An automatic MemBrain record (flag EGDESK_MEMBRAIN_AUTO) left one receipt
// line under the answer and nothing on the place where the memory is read. With the canonical look on, the '기억 근거' button in the chat
// head is marked once when the record is written (MEMFX_GAIN_CLASS: the same edge the TALKFX lane uses for a thing changed by talking) and
// dims once when the record is taken back (MEMFX_FADE_CLASS); the V9-ONTOFX CSS block paints both. A room without that button: the mark
// waits MEMFX_WAIT_MS and is dropped, nothing is written. Look off: every call returns false before any write.
// Pure: no DOM lookups, no words; timers are handed in by the window (none of this scope's own).
// Kept apart from EGDeskTalkFx.sys.mjs (lane TALKFX, not in this base) with names of its own, so the two can be joined at merge:
// mark(id, kind) + paint(element, id) are that module's mark(id) + paint(element, id) with a second kind.
export const MEMFX_GAIN_CLASS = 'egd-memfx-gain';
export const MEMFX_FADE_CLASS = 'egd-memfx-fade';
export const MEMFX_GAIN_MS = 1300; // the CSS block's time of the edge (kept equal by the lane test; the TALKFX pulse time)
export const MEMFX_FADE_MS = 900; // the CSS block's time of the dimming
export const MEMFX_WAIT_MS = 5000; // how long a mark waits for the draw that shows its button
export const MEMFX_KINDS = Object.freeze({ recorded: { className: MEMFX_GAIN_CLASS, ms: MEMFX_GAIN_MS }, reverted: { className: MEMFX_FADE_CLASS, ms: MEMFX_FADE_MS } });
const SEEN_MAX = 200;

/** The id of a conversation's memory mark, or '' when the conversation is not known. */
export const memoryFxId = conversationId => (typeof conversationId === 'string' && conversationId ? `memory/${conversationId}` : '');

/**
 * createMemoryFx({ isOn, setTimer, clearTimer, now }) → { mark, waiting, paint }.
 * - mark(id, kind): the memory of id grew ('recorded') or lost its newest record ('reverted') now. A later mark replaces an earlier one.
 * - waiting(id): a read. True while a mark of id may still be shown (the surface looks for the button only then).
 * - paint(element, id): called by every draw of the button. Starts the mark on the first draw after mark() and continues it (same point
 *   in time, by a negative animation delay) on a button drawn again while it runs. Shown once: after its time the mark is gone.
 */
export function createMemoryFx(options = null) {
  const { isOn, setTimer, clearTimer, now = () => Date.now() } = options && typeof options === 'object' ? options : {};
  const on = () => { try { return typeof isOn === 'function' && isOn() === true; } catch { return false; } };
  const readNow = () => {
    try {
      const t = typeof now === 'function' ? now() : Date.now();
      return typeof t === 'number' && Number.isFinite(t) ? t : null;
    } catch { return null; }
  };
  const canTime = typeof setTimer === 'function';
  const marks = new Map(); // id → { kind, at, shownAt }
  const running = new WeakMap(); // element → { id, gen }
  let genSeq = 0;
  const live = (id, t) => {
    if (t === null) return null;
    const found = marks.get(id);
    if (!found) return null;
    if (found.shownAt === null ? t - found.at > MEMFX_WAIT_MS : t - found.shownAt >= MEMFX_KINDS[found.kind].ms) { marks.delete(id); return null; }
    return found;
  };
  return {
    mark(id, kind) {
      if (!on() || !id || !Object.hasOwn(MEMFX_KINDS, kind)) return false;
      const t = readNow();
      if (t === null) return false;
      marks.delete(id); marks.set(id, { kind, at: t, shownAt: null });
      while (marks.size > SEEN_MAX) marks.delete(marks.keys().next().value);
      return true;
    },
    waiting(id) { return on() && !!id && !!live(id, readNow()); },
    paint(element, id) {
      if (!on() || !id) return false;
      const t = readNow();
      const found = live(id, t);
      if (!found || !element?.classList || !canTime) return false; // without a timer the mark could never be taken off again
      const wasUnshown = found.shownAt === null;
      const shownAt = wasUnshown ? t : found.shownAt;
      const { className, ms } = MEMFX_KINDS[found.kind];
      const elapsed = Math.max(0, t - shownAt);
      const left = Math.max(0, ms - elapsed);
      const gen = ++genSeq;
      try {
        const earlier = running.get(element);
        if (earlier !== undefined && typeof clearTimer === 'function') {
          try { clearTimer(earlier.id); } catch { /* generation token guards stale timer */ }
        }
        const timerId = setTimer(() => {
          try {
            if (running.get(element)?.gen !== gen) return;
            running.delete(element);
            element.classList.remove(className);
            element.style?.removeProperty?.('animation-delay');
          } catch { /* the element is gone */ }
        }, left);
        if (wasUnshown) found.shownAt = shownAt;
        running.set(element, { id: timerId, gen });
        for (const other of Object.values(MEMFX_KINDS)) if (other.className !== className) element.classList.remove(other.className);
        element.classList.add(className);
        if (elapsed > 0) element.style?.setProperty?.('animation-delay', `-${Math.round(elapsed)}ms`);
        else element.style?.removeProperty?.('animation-delay');
        return true;
      } catch {
        return false;
      }
    },
  };
}
