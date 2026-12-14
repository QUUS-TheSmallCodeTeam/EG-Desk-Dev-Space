// 임시 이름 (Lane D5A, 2026-12-15): flag EGDESK_DESIGN_DESK_CODE_WRAP (default off), bridge capability designDeskCodeWrap, root class
// egd-desk-code-wrap. 이 이름들은 대표님 결정 전의 자리 표시이며 새 기능 이름이 아닙니다.
// What it does: code lines inside a Desk card (CodeMirror) wrap at the card width instead of running past the right edge. The bridge lists
// capabilities.designDeskCodeWrap only while the flag is 'on'; the screen then puts one class on the window root, and every rule of the
// change sits under that class in the DESKCODEWRAP block of eg-desk-surface.uc.css (before EGD-DESIGN-VIRTUAL-END). Focus view and the
// side dock keep the unwrapped lines and their own horizontal scroll (the rule excludes both). Off: the root is never touched and no rule matches.
// CodeMirror's own wrapping setting (shouldSoftWrapLanguage in EGDeskCodeEditor.sys.mjs) is not changed; it reads the wrapped look from CSS at its next measure.
// Pure: takes a root element; no DOM lookups, no timers, no words.
export const DESK_CODE_WRAP_CLASS = 'egd-desk-code-wrap';
/** The window root class that Focus view and a maximized card put on the root (the rule leaves them out). */
export const DESK_CODE_WRAP_FULLSCREEN_CLASS = 'egd-card-fullscreen-active';

/** Only an explicit true turns it on (an older bridge, an unset flag, or any other value is off). */
export function deskCodeWrapOn(capability) {
  return capability === true;
}

/**
 * Puts or removes the one class. Returns true when the class changed.
 * Off on a root that never had the class touches nothing.
 */
export function applyDeskCodeWrap(rootEl, capability) {
  const next = deskCodeWrapOn(capability);
  try {
    const has = rootEl?.classList?.contains(DESK_CODE_WRAP_CLASS) === true;
    if (next === has) return false;
    if (next) rootEl.classList.add(DESK_CODE_WRAP_CLASS);
    else rootEl.classList.remove(DESK_CODE_WRAP_CLASS);
    return true;
  } catch { return false; }
}

/**
 * The two root states that decide whether code lines wrap: the flag class and Focus view / maximized. CodeMirror reads white-space only when it
 * measures and a flip changes no box it watches, so the screen asks the open editors to measure again when this text changes.
 */
export function deskCodeWrapSignature(rootEl) {
  try {
    const list = rootEl?.classList;
    return `${list?.contains(DESK_CODE_WRAP_CLASS) === true}|${list?.contains(DESK_CODE_WRAP_FULLSCREEN_CLASS) === true}`;
  } catch { return 'false|false'; }
}
