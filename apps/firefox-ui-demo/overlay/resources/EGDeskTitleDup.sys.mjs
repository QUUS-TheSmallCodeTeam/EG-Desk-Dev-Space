// Round n design ninth pass (lane TITLEDUP; critique n #3, philosophy P5, P7). A Chat card on a conversation said its name
// twice: in the window bar and, right under it, in the conversation head. With the canonical look on, while the conversation
// head of an Agent DM is drawn with the same name as the window bar, the bar's name and its kind picture are not painted. They
// keep their box, their text, their title and their place in the bar, so the bar is the same handle for moving the window and
// for the double press. The room list, a Board Thread (it has no such head) and a head with another name are left as they
// are. The rule writes one attribute on the bar and nothing else; the V9-TITLEDUP CSS block reads it under the look's root
// class. Look off: a bar that never had the attribute is only read. Pure: no DOM lookups, no timers, no words.
export const TITLE_DUP_ATTR = 'data-egd-title-dup';

const text = value => (typeof value === 'string' ? value.trim() : '');

/**
 * frameTitle: what the window bar says. conversation: the bar names an open conversation (not the room list).
 * headTitle: the name the conversation head shows now (null when no such head is drawn). headKind: that head's data-kind.
 */
export function titleDupWanted({ designOn, conversation, frameTitle, headTitle, headKind } = {}) {
  if (designOn !== true || conversation !== true || headKind !== 'dm') return false;
  const frame = text(frameTitle);
  return frame !== '' && frame === text(headTitle);
}

/** Puts or removes the attribute on the bar; writes only on a change. Returns whether the attribute is on now. */
export function applyTitleDup(bar, want) {
  try {
    if (!bar || typeof bar.getAttribute !== 'function') return false;
    const has = bar.getAttribute(TITLE_DUP_ATTR) !== null;
    if (want === true) {
      if (!has) bar.setAttribute(TITLE_DUP_ATTR, 'true');
      return true;
    }
    if (has) bar.removeAttribute(TITLE_DUP_ATTR);
    return false;
  } catch { return false; }
}
