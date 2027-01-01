// Where a closed card goes, and where it comes back.
// - The hand or the focus is on a closing cross: over the Dock stands the button that will bring the card back, with the card's name, in a dashed edge.
// - The hand or the focus is on that button, or on a name in the list it opens: on the Desk stands the card where it was, a memo with its words, in a
//   dashed edge. A place that is out of sight, or in the side panel, is not drawn; the Desk does not move for it.
// Both are pictures of what a press will do. Nothing is changed by them, nothing in them can be pressed or read out, and they go with the hand.
// What a control closes or brings back is asked of the window (closing, returning); this module only decides when and what is drawn.
export const REOPEN_SEAT_CLASS = 'egd-reopen-seat';
export const REOPEN_PLACE_CLASS = 'egd-reopen-place';
export const REOPEN_PLACE_WORDS = 600; // letters of a memo; what does not fit its paper is cut there anyway
export const REOPEN_GONE_MS = 260; // the time the styles take to let a picture go, and a little

const finite = value => typeof value === 'number' && Number.isFinite(value);
/** A place on the Desk that can be drawn: { x, y, width, height } with a size. */
export const isPlace = rect => !!rect && [rect.x, rect.y, rect.width, rect.height].every(finite) && rect.width > 0 && rect.height > 0;
/** Is any of the place in sight? seen: { left, top, right, bottom } of the Desk. */
export const placeInSight = (rect, seen) => isPlace(rect) && !!seen && rect.x < seen.right && rect.y < seen.bottom && rect.x + rect.width > seen.left && rect.y + rect.height > seen.top;

/**
 * createReopenPreview({ el, dock, layer, chip, icon, again, seen, closing, returning, setTimer, clearTimer }) → { over, focus, pressed, clear }
 * - closing(node) → { control, name } or null; returning(node) → { control, kind, name, words, rect, folded } or null.
 * - over(node): what the hand is on now, null when it left the window. focus(node): what the keyboard is on, null when it is on nothing.
 * - pressed(): the control does now what the picture showed.
 */
export function createReopenPreview({ el, dock, layer, chip, icon, again = '', seen, closing, returning, setTimer, clearTimer } = {}) {
  let hand = null, keyboard = null, shown = null;
  const pictures = { seat: null, place: null }, going = { seat: 0, place: 0 };
  const letGo = which => {
    const node = pictures[which];
    if (!node || going[which]) return;
    node.removeAttribute('data-shown');
    going[which] = setTimer(() => { going[which] = 0; pictures[which] = null; node.remove(); }, REOPEN_GONE_MS);
  };
  const put = (which, host, node) => {
    if (going[which]) { clearTimer(going[which]); going[which] = 0; }
    pictures[which]?.remove();
    pictures[which] = node;
    host.appendChild(node);
    void node.offsetWidth; // from nothing, so that it comes in the time of every tool
    node.setAttribute('data-shown', '');
  };
  const drawSeat = ({ name }) => {
    const host = dock?.();
    if (!host) return false;
    const node = el('span', { class: REOPEN_SEAT_CLASS, 'aria-hidden': 'true' }, icon?.() || null, name ? el('span', { class: 'egd-reopen-chip-name' }, name) : null, el('span', { class: 'egd-reopen-chip-again' }, again));
    // Beside a card closed before, whose button stays where it is.
    const under = chip?.()?.offsetHeight || 0;
    if (under) node.style.setProperty('--egdv-reopen-under', `${under + 4}px`);
    put('seat', host, node);
    return true;
  };
  const drawPlace = ({ kind, name, words, rect, folded }) => {
    const host = layer?.();
    if (!host || !placeInSight(rect, seen?.())) return false;
    const text = String(words || '').slice(0, REOPEN_PLACE_WORDS);
    const node = el('div', { class: REOPEN_PLACE_CLASS, 'aria-hidden': 'true', data: { kind: kind || 'card', ...(folded ? { folded: 'true' } : {}) },
      style: { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, ...(folded ? {} : { height: `${rect.height}px` }) } },
    text.trim() && !folded ? el('div', { class: 'egd-reopen-place-words' }, text) : el('strong', { class: 'egd-reopen-place-name' }, name || ''));
    put('place', host, node);
    return true;
  };
  const same = (a, b) => a === b || (!!a && !!b && a.control === b.control && a.name === b.name && a.rect === b.rect);
  const look = () => {
    let next = null;
    for (const node of [hand, keyboard]) {
      if (!node) continue;
      const close = closing(node), back = close ? null : returning(node);
      if (close || back) { next = close ? { ...close, which: 'seat' } : { ...back, which: 'place' }; break; }
    }
    if (same(next, shown)) return;
    const drawn = next && (next.which === 'seat' ? drawSeat(next) : drawPlace(next)) ? next.which : null;
    shown = next;
    for (const which of ['seat', 'place']) if (which !== drawn) letGo(which);
  };
  const clear = () => { hand = keyboard = shown = null; for (const which of ['seat', 'place']) letGo(which); };
  return {
    over(node) { hand = node; look(); },
    focus(node) { keyboard = node; look(); },
    pressed: clear,
    clear,
  };
}

/** Hears the hand and the keyboard of one window for a preview. isOn(): is there a button that brings cards back at all? */
export function watchReopenPreview(window, preview, isOn) {
  const opts = { capture: true, passive: true };
  const said = act => ev => { try { if (isOn()) act(ev); else preview.clear(); } catch { preview.clear(); } };
  window.addEventListener('pointerover', said(ev => { if (ev.pointerType !== 'touch') preview.over(ev.target?.closest ? ev.target : null); }), opts);
  window.addEventListener('pointerout', said(ev => { if (!ev.relatedTarget) preview.over(null); }), opts);
  window.addEventListener('focusin', said(ev => preview.focus(ev.target?.matches?.(':focus-visible') ? ev.target : null)), opts);
  window.addEventListener('focusout', said(() => preview.focus(null)), opts);
  window.addEventListener('click', said(() => preview.pressed()), opts);
}
