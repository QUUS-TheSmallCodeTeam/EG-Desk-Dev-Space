// Round n design ninth pass (lane SHOWNOTTELL; user 12-01 23:05: "u don't explain something with a description, u rather explain
// through display and animation of some action's result"). With the canonical look on, a line that only explains what a place is
// or how to use it is not painted: the empty place itself, or one faint shape, stands there. The words stay in the document
// (the accessible name is the same sentence). A fact (connection, permission, error, waiting: P7) is never touched.
// Most targets need no script: the V9-SHOWNOTTELL CSS block reaches them by a class that only an explaining line carries.
// The first-message state of an Agent DM shares its classes with facts ("로그인 필요", the engine's reason, the project
// block), so the surface marks it with one attribute, only with the look on and only when none of those facts is drawn.
// Pure: no DOM lookups, no timers, no words of its own.
export const SHOW_ATTR = 'data-egd-show';

// What the lane changes. `mark` true: needs the attribute. The sentences are the ones already on screen (no new words).
export const SHOW_TARGETS = Object.freeze([
  Object.freeze({ id: 'dm-empty', mark: true, selector: '.egd-codex-empty-state-dm[data-egd-show]', shape: true }),
  Object.freeze({ id: 'board-thread-empty-sub', mark: false, selector: '.egd-codex-empty-state:not(.egd-codex-empty-state-dm) > .egd-codex-empty-sub', shape: false }),
  Object.freeze({ id: 'memo-thread-empty', mark: false, selector: '.egd-memo-thread > .egd-memo-thread-empty', shape: false }),
  Object.freeze({ id: 'context-suggest-hint', mark: false, selector: '.egd-context-suggest-actions > .egd-context-suggest-hint', shape: false }),
  Object.freeze({ id: 'file-empty-hint', mark: false, selector: '.egd-file-card .egdesk-file-empty > .egdesk-file-empty-hint', shape: false }),
  Object.freeze({ id: 'board-trash-empty', mark: false, selector: '.egd-agenda-switch-trash-list > .egd-agenda-switch-empty', shape: true }),
  Object.freeze({ id: 'browser-agent-empty', mark: false, selector: '.egd-browser-agent-row-empty', shape: true }),
]);

/**
 * The empty Agent DM explains ("첫 메시지를 보내세요" and the line under it) only when no fact is drawn in its place:
 * no login card, no login needed, the engine ready, the conversation's connection not held, no project block.
 */
export function dmEmptyExplains({ designOn, authCard, needsLogin, engineReady, bindingBlocked, projectBlock } = {}) {
  if (designOn !== true) return false;
  return !authCard && needsLogin === false && engineReady === true && !bindingBlocked && !projectBlock;
}

/** Puts or removes the attribute; writes only on a change. Returns whether the attribute is on now. */
export function applyShow(node, want) {
  try {
    if (!node || typeof node.getAttribute !== 'function') return false;
    const has = node.getAttribute(SHOW_ATTR) !== null;
    if (want === true) {
      if (!has) node.setAttribute(SHOW_ATTR, 'true');
      return true;
    }
    if (has) node.removeAttribute(SHOW_ATTR);
    return false;
  } catch { return false; }
}
