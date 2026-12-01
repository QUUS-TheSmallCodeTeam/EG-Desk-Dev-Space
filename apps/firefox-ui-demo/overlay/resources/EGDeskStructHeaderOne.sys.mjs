// Round n (lane HDR, plan docs/design/NEXT_CONVERSATION_FIRST_PLAN.md B1): one-line card head behind the developer flag
// EGDESK_DESIGN_HEADER_ONE (default off). The bridge lists capabilities.designHeaderOne only while the flag is 'on'; the screen
// then puts one class on the window root, and every rule of the change sits under that class in eg-desk-surface.uc.css
// (before the look's block, next to the fold rules). Off: the root is never touched and no rule matches.
// Pure: takes a root element; no DOM lookups, no timers, no words.
export const STRUCT_HEADER_ONE_CLASS = 'egd-struct-header-one';

/** Only an explicit true turns it on (an older bridge, an unset flag, or any other value is off). */
export function headerOneOn(capability) {
  return capability === true;
}

/**
 * Puts or removes the one class. Returns true when the class changed (so the caller can lay open cards out once more).
 * Off on a root that never had the class touches nothing.
 */
export function applyHeaderOne(rootEl, capability) {
  const next = headerOneOn(capability);
  try {
    const has = rootEl?.classList?.contains(STRUCT_HEADER_ONE_CLASS) === true;
    if (next === has) return false;
    if (next) rootEl.classList.add(STRUCT_HEADER_ONE_CLASS);
    else rootEl.classList.remove(STRUCT_HEADER_ONE_CLASS);
    return true;
  } catch { return false; }
}

// Lane HDR2: the Chat one-line head. The window bar lies over the conversation's own head row and keeps only its two ends
// (CSS block EGDESK_DESIGN_HEADER_ONE, rule 4). The row keeps room for those ends through two variables on the card; the screen
// measures them from the bar's real parts, so no width is a guess and a longer Board name or the '절차' button simply moves the edge.
export const HEAD_START_VAR = '--egd-h1-start';
export const HEAD_END_VAR = '--egd-h1-end';
/** The conversation head row of an open (not folded, not maximized) Chat window: where a press may drag the window while the class is on. */
export const HEAD_ONE_DRAG_ROW_SELECTOR = '.egd-chat-card:not(.egd-card-collapsed, .egd-card-fullscreen) .egd-codex-conversation-hud-head';
/** What never starts a drag inside that row (the bar's own list, plus links and fields). */
export const HEAD_ONE_NO_DRAG_SELECTOR = 'input, button, textarea, select, a, [role="button"], [role="menu"], .egd-card-dot, [data-no-window-drag]';

/**
 * Room for the bar's two ends, in layout px (whole numbers, rounded up).
 * rects are screen px (they follow the canvas zoom); barWidth is the bar's layout width, which gives the zoom back.
 * Returns null when anything is missing or not a sane number.
 */
export function headEnds({ barLeft, barRight, startRight, endLeft, barWidth } = {}) {
  const values = [barLeft, barRight, startRight, endLeft, barWidth];
  if (!values.every(value => typeof value === 'number' && Number.isFinite(value))) return null;
  const screenWidth = barRight - barLeft;
  if (!(screenWidth > 0) || !(barWidth > 0)) return null;
  const scale = screenWidth / barWidth;
  const start = Math.ceil((startRight - barLeft) / scale - 0.01);
  const end = Math.ceil((barRight - endLeft) / scale - 0.01);
  if (!(start >= 0) || !(end >= 0) || start + end > barWidth) return null;
  return { start, end };
}

/**
 * Writes the two variables on the card while the root has the class; removes them (only if they were set) when it has not.
 * read() is called only while the class is on. Returns true when a variable changed.
 */
export function applyHeadEnds(cardEl, rootEl, read) {
  try {
    const style = cardEl?.style;
    if (!style) return false;
    const had = style.getPropertyValue(HEAD_START_VAR) !== '' || style.getPropertyValue(HEAD_END_VAR) !== '';
    if (rootEl?.classList?.contains(STRUCT_HEADER_ONE_CLASS) !== true) {
      if (!had) return false;
      style.removeProperty(HEAD_START_VAR); style.removeProperty(HEAD_END_VAR);
      return true;
    }
    const ends = headEnds(read?.());
    if (!ends) return false;
    const start = `${ends.start}px`, end = `${ends.end}px`;
    if (style.getPropertyValue(HEAD_START_VAR) === start && style.getPropertyValue(HEAD_END_VAR) === end) return false;
    style.setProperty(HEAD_START_VAR, start); style.setProperty(HEAD_END_VAR, end);
    return true;
  } catch { return false; }
}

/**
 * The head row a press on target may drag the window by, or null. Null whenever the class is off, the press is on a control,
 * or the row is not in an open Chat window. The caller starts the same drag the bar starts.
 */
export function headOneDragRow(target, rootEl) {
  try {
    if (rootEl?.classList?.contains(STRUCT_HEADER_ONE_CLASS) !== true) return null;
    const row = target?.closest?.(HEAD_ONE_DRAG_ROW_SELECTOR) || null;
    if (!row || target.closest(HEAD_ONE_NO_DRAG_SELECTOR)) return null;
    return row;
  } catch { return null; }
}
