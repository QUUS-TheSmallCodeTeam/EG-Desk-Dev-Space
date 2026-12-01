// Flag EGDESK_DESIGN_QUIET_EMPTY (default off; bridge capability designQuietEmpty -> one class on the window root).
// On: a head cell that holds no value ('소속 없음', a never-connected '세션 없음', the idle shell line, the '절차' opener with no known
// procedure) is not shown while its card rests; pointing at the card, focusing it or tabbing into it brings the cell back.
// The cell stays in the DOM. visibility:hidden (CSS) takes it out of the Tab order and the accessibility tree while it rests,
// so no tabindex / aria attribute is changed. Facts (failed, lost, ended, needs a check, connecting) are never marked empty.
// Off: the root and every cell are left untouched (only reads). Pure: no DOM lookups, no timers, no words of its own.
export const QUIET_EMPTY_CLASS = 'egd-design-quiet-empty';
export const QUIET_EMPTY_ATTR = 'data-egd-empty';

/** Whether the root carries the class. */
export function quietEmptyOn(rootEl) {
  try { return rootEl?.classList?.contains?.(QUIET_EMPTY_CLASS) === true; } catch { return false; }
}

/** Puts or removes the one class; writes only when the state differs. Returns true when it changed. */
export function applyQuietEmpty(rootEl, on) {
  const next = on === true;
  try {
    const has = quietEmptyOn(rootEl);
    if (next === has) return false;
    if (next) rootEl.classList.add(QUIET_EMPTY_CLASS); else rootEl.classList.remove(QUIET_EMPTY_CLASS);
    return true;
  } catch { return false; }
}

/** Marks a cell as holding no value (on and empty), or takes the mark away. Writes only when the mark differs; off and unmarked is a read. */
export function markEmpty(node, empty, on) {
  try {
    if (!node?.hasAttribute) return false;
    const want = on === true && empty === true;
    const has = node.hasAttribute(QUIET_EMPTY_ATTR);
    if (want && !has) node.setAttribute(QUIET_EMPTY_ATTR, 'true');
    else if (!want && has) node.removeAttribute(QUIET_EMPTY_ATTR);
    return want;
  } catch { return false; }
}

/** The terminal bar's session cell is empty only when it says there is no session and none has been up in this window. Every other text is a fact. */
export function terminalSessionEmpty({ text, everConnected } = {}) {
  return text === '세션 없음' && everConnected !== true;
}

/** The shell line inside the terminal frame is empty only while the bar's session cell is empty and the line still holds its start text. */
export function terminalFrameLabelEmpty({ text, sessionEmpty } = {}) {
  return sessionEmpty === true && text === '연결 준비 중';
}

/** The '절차' opener holds a value only once a list with at least one saved procedure has been read. */
export function proceduresEmpty(knownCount) {
  return !(Number.isInteger(knownCount) && knownCount > 0);
}

/**
 * One terminal window: marks its session cell and, inside its frame, the shell line and the frame root class.
 * frameDocument() may throw or return null (frame not loaded). Returns { session, label } (what is marked now).
 */
export function syncTerminalQuietEmpty({ on, sessionEl, everConnected, frameDocument } = {}) {
  const active = on === true;
  const sessionEmpty = terminalSessionEmpty({ text: sessionEl?.textContent, everConnected });
  const session = markEmpty(sessionEl, sessionEmpty, active);
  let label = false;
  try {
    const doc = typeof frameDocument === 'function' ? frameDocument() : null;
    if (doc?.documentElement) {
      applyQuietEmpty(doc.documentElement, active);
      const labelEl = doc.getElementById?.('terminal-shell-label');
      label = markEmpty(labelEl, terminalFrameLabelEmpty({ text: labelEl?.textContent, sessionEmpty }), active);
    }
  } catch {}
  return { session, label };
}
