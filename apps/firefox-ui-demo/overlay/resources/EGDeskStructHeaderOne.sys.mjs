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
