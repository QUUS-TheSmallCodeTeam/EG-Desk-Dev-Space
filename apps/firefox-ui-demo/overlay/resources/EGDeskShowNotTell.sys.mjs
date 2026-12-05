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

// W12 (EGDESK_FIRST_RUN_CALM_ONBOARDING, default off): V10/P14 calm placeholder
// classification and shared shape spec for Board, Memo, Search, Ontology, and Chat.
// Pure: no copy, no timers, no DOM lookups; facts and errors never collapse into empty.
export const CALM_STATE_ATTR = 'data-egd-calm-state';
export const CALM_PLACE_ATTR = 'data-egd-calm-place';
export const CALM_EMPTY_PLACES = Object.freeze(['board', 'memo', 'search', 'ontology', 'chat']);
export const CALM_PLACEHOLDER_STATES = Object.freeze(['empty', 'loading', 'error']);

export const CALM_EMPTY_SPEC = Object.freeze([
  Object.freeze({ place: 'board', shape: 'frame', selector: '.egd-agenda-switch-empty' }),
  Object.freeze({ place: 'memo', shape: 'note', selector: '.egd-memo-thread > .egd-memo-thread-empty' }),
  Object.freeze({ place: 'search', shape: 'lens', selector: '.egd-rail-search-empty, .egd-minimap-empty' }),
  Object.freeze({ place: 'ontology', shape: 'nodes', selector: '.egd-ontology-empty, .egd-ontology-human-empty' }),
  Object.freeze({ place: 'chat', shape: 'bubble', selector: '.egd-codex-empty-state[data-egd-calm-state="empty"], .egd-codex-thread-empty' }),
]);

export function calmEmptyShapeFor(place) {
  const row = CALM_EMPTY_SPEC.find(item => item.place === place);
  return row ? row.shape : 'frame';
}

export function classifyCalmPlaceholderState({
  loading = false,
  connecting = false,
  error = false,
  failed = false,
  unavailable = false,
  disconnected = false,
  permissionDenied = false,
  authNeeded = false,
  needsLogin = false,
  bindingBlocked = false,
  projectBlock = false,
  recoveryNeeded = false,
  empty = false,
} = {}) {
  // P7 & P14: factual failure, disconnect, auth, permission, or recovery issues are never shown as empty.
  if (error || failed || unavailable || disconnected || permissionDenied
      || authNeeded || needsLogin || bindingBlocked || projectBlock || recoveryNeeded) {
    return 'error';
  }
  if (loading === true || connecting === true) return 'loading';
  if (empty === true) return 'empty';
  return 'content';
}

export function applyCalmPlaceholderState(node, stateKind, place = null) {
  try {
    if (!node || typeof node.getAttribute !== 'function') return '';
    const wantState = CALM_PLACEHOLDER_STATES.includes(stateKind) ? stateKind : '';
    const hasState = node.getAttribute(CALM_STATE_ATTR) || '';
    if (wantState) {
      if (hasState !== wantState) node.setAttribute(CALM_STATE_ATTR, wantState);
    } else if (hasState) {
      node.removeAttribute(CALM_STATE_ATTR);
    }
    const wantPlace = wantState && CALM_EMPTY_PLACES.includes(place) ? place : '';
    const hasPlace = node.getAttribute(CALM_PLACE_ATTR) || '';
    if (wantPlace) {
      if (hasPlace !== wantPlace) node.setAttribute(CALM_PLACE_ATTR, wantPlace);
    } else if (hasPlace) {
      node.removeAttribute(CALM_PLACE_ATTR);
    }
    return wantState;
  } catch { return ''; }
}
