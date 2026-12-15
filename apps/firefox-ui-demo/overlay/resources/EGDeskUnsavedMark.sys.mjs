// Round n design ninth pass (lane UNSAVED; critique CRIT2-n #2, philosophy P5, P7). '저장 안 됨' was said three times for one
// Board: the amber pill in the top bar, the words on the Board's name row, the dot on the left rail. With the canonical look on,
// the name row of the Board in use keeps its dot and puts the words in a title, but only while the top bar is saying the same
// fact in words. The rule here decides that; the V9-UNSAVED CSS block does the drawing and also keeps the words whenever the top
// bar is not on screen. The mark's text is never changed, so a reader of the page still gets the words. Look off: a mark that
// never had the attribute is only read. Pure: no DOM lookups, no timers, no new words.
export const UNSAVED_DOT_ATTR = 'data-egd-unsaved-dot';
/** The only value written: the words are being said by the top bar. */
export const UNSAVED_DOT_BAR = 'bar';

/**
 * The name row may rest as a dot only when all hold: the look is on, this is the Board in use, it has unsaved changes, and the
 * top bar's own '저장 안 됨' is in the page and not hidden (barBadgeShown is read from that element, not from state).
 */
export function unsavedDotWanted({ designOn, active, dirty, barBadgeShown } = {}) {
  return designOn === true && active === true && dirty === true && barBadgeShown === true;
}

/** True when the top bar's badge element exists, is not hidden and carries words. */
export function barBadgeShown(badge) {
  try { return !!badge && badge.hidden !== true && String(badge.textContent || '').trim().length > 0; } catch { return false; }
}

/**
 * Writes or removes the attribute and the title on the name row's mark; writes only on a change. The title is the mark's own
 * words. A title is removed only if this rule put it there. Returns whether the mark rests as a dot now.
 */
export function applyUnsavedDot(mark, want) {
  try {
    if (!mark || typeof mark.setAttribute !== 'function') return false;
    const has = mark.getAttribute(UNSAVED_DOT_ATTR) === UNSAVED_DOT_BAR;
    if (want === true) {
      const words = String(mark.textContent || '').trim();
      if (!words) {
        if (has) {
          mark.removeAttribute(UNSAVED_DOT_ATTR);
          mark.removeAttribute('title');
        }
        return false;
      }
      if (!has) mark.setAttribute(UNSAVED_DOT_ATTR, UNSAVED_DOT_BAR);
      if (mark.getAttribute('title') !== words) mark.setAttribute('title', words);
      return true;
    }
    if (has) {
      mark.removeAttribute(UNSAVED_DOT_ATTR);
      mark.removeAttribute('title');
    }
    return false;
  } catch { return false; }
}
