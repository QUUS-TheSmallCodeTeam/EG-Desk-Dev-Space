// Reading what lies under the memo one is writing in. A memo comes to the front to be written in and may cover the words one is writing from.
// While the cursor is in the memo and the hand rests on a card under it, the part of the memo that lies on that card lets it show through.
// - Nothing is moved, raised or put aside: the memo stays in front with the cursor in it, and is whole again as the hand leaves.
// - It goes on while one writes, for that is what it is for. Only where the cursor itself stands in that part are the letters needed more: there the
//   memo is whole from the first key until the hand moves again.
// - A press ends it, whatever it falls on. With the keyboard alone a covered card is seen by choosing it, which brings it to the front.
export const SEE_THROUGH_REST_MS = 200; // a hand that only passes over changes nothing
export const SEE_THROUGH_GONE_MS = 240; // the time the styles take to close it, and a little
export const SEE_THROUGH_ATTRIBUTE = 'data-egd-see-through';
const SIDES = ['x', 'y', 'width', 'height'];

/** Where `over` lies on `under` ({ left, top, right, bottom } both), with the place measured from the corner of `over` in its own px. null: they do not meet. */
export function overlapOf(over, under, scale = 1) {
  if (!over || !under) return null;
  const left = Math.max(over.left, under.left), top = Math.max(over.top, under.top), right = Math.min(over.right, under.right), bottom = Math.min(over.bottom, under.bottom);
  if (!(right - left >= 2 && bottom - top >= 2)) return null;
  const by = scale > 0 ? scale : 1;
  return { left, top, right, bottom, x: (left - over.left) / by, y: (top - over.top) / by, width: (right - left) / by, height: (bottom - top) / by };
}
const holds = (box, x, y) => !!box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/**
 * createSeeThrough({ caret, setTimer, clearTimer }) → { writing, hand, typed, stop }
 * - writing(memo): the memo the cursor is in, null when it is in none. hand(card, x, y): the hand moved, over this card or over none.
 * - typed(): a key was pressed in the memo. stop(): a press. caret(): the place of the cursor, null when it cannot be told.
 */
export function createSeeThrough({ caret, setTimer, clearTimer } = {}) {
  let memo = null, under = null, open = false, resting = 0, closing = 0;
  const overlap = () => {
    if (!memo?.isConnected || !under?.isConnected) return null;
    const box = memo.getBoundingClientRect();
    return overlapOf(box, under.getBoundingClientRect(), memo.offsetWidth ? box.width / memo.offsetWidth : 1);
  };
  const clearWait = () => { if (resting) clearTimer(resting); resting = 0; };
  const whole = node => { node.removeAttribute(SEE_THROUGH_ATTRIBUTE); for (const side of SIDES) node.style.removeProperty(`--egdv-see-${side}`); };
  const close = (atOnce = false) => {
    clearWait();
    const node = memo;
    if (closing) { clearTimer(closing); closing = 0; if (atOnce && node) whole(node); }
    if (!open || !node) return;
    open = false;
    if (atOnce) { whole(node); return; }
    node.setAttribute(SEE_THROUGH_ATTRIBUTE, 'out');
    closing = setTimer(() => { closing = 0; if (!open) whole(node); }, SEE_THROUGH_GONE_MS);
  };
  const begin = () => {
    resting = 0;
    const box = overlap();
    if (!box) return;
    if (closing) { clearTimer(closing); closing = 0; }
    for (const side of SIDES) memo.style.setProperty(`--egdv-see-${side}`, `${Math.round(box[side] * 10) / 10}px`);
    memo.setAttribute(SEE_THROUGH_ATTRIBUTE, 'in');
    open = true;
  };
  return {
    writing(node) {
      if (node === memo) return;
      close(true);
      memo = node || null; under = null;
    },
    hand(card, x, y) {
      if (!memo) return;
      // Over the part that is seen through the hand is on what shows there.
      const on = card && card !== memo ? card : open && holds(overlap(), x, y) ? under : null;
      if (on !== under) { close(); under = on; }
      if (on && !open && !resting) resting = setTimer(begin, SEE_THROUGH_REST_MS);
    },
    typed() {
      if (!open && !resting) return;
      const at = caret?.(memo), box = overlap();
      if (box && (!at || holds(box, at.left, (at.top + at.bottom) / 2))) close(true);
    },
    stop() { close(true); under = null; },
  };
}

/** Hears one window for it. memoOf(node): the memo on the Desk whose words this is, or null. cardOf(node): the card on the Desk it stands in, or null. */
export function watchSeeThrough(window, seeThrough, { memoOf, cardOf }) {
  const opts = { capture: true, passive: true };
  // How much shows through is a number the styles can run up and down. Where it cannot be told so, it changes at once.
  try { window.CSS?.registerProperty?.({ name: '--egdv-see', syntax: '<percentage>', inherits: false, initialValue: '0%' }); } catch { /* told before */ }
  const moved = ev => { if (ev.pointerType !== 'touch' && !ev.buttons) seeThrough.hand(cardOf(ev.target), ev.clientX, ev.clientY); };
  window.addEventListener('focusin', ev => {
    const memo = memoOf(ev.target);
    seeThrough.writing(memo);
    // The hand is followed only while there is something to be seen through.
    window[memo ? 'addEventListener' : 'removeEventListener']('pointermove', moved, opts);
  }, opts);
  window.addEventListener('focusout', () => { seeThrough.writing(null); window.removeEventListener('pointermove', moved, opts); }, opts);
  for (const type of ['input', 'keyup']) window.addEventListener(type, () => seeThrough.typed(), opts);
  window.addEventListener('pointerdown', () => seeThrough.stop(), opts);
}
