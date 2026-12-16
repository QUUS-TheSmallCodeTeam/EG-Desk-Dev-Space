// Round n design ninth pass (lane INSECURE, CRIT2-n #8; philosophy P7, P9). At a far zoom the words beside a Browser title
// were cut by an ellipsis: "보안되지 않음" read "보안…", the opposite of the fact. With the canonical look on, the words of a
// loaded page that is not secure become two children of the same element: the warning picture (the address row's own icon,
// display none inline) and the whole words. The V9-INSECURE CSS block shows the picture always and the words only whole:
// in a compact tile head, or when the row is too narrow for all of them, the words leave the screen (still in the
// accessibility tree) and the picture stays. The element's title and aria-label say the words in every case.
// Look off: an element that never had the mark is only read. The label is the Browser chrome view model's own
// (EGDeskBrowserChrome SECURITY_LABELS.insecure); this file holds no words. Pure: no DOM lookups, no timers.
export const INSECURE_HEAD_ATTR = 'data-egd-insecure-head';
/** Mark values: the words may show when they fit whole / the picture alone (compact tile head). */
export const INSECURE_HEAD_WORDS = 'words';
export const INSECURE_HEAD_ICON = 'icon';
export const INSECURE_HEAD_ICON_CLASS = 'egd-insecure-head-icon';
export const INSECURE_HEAD_TEXT_CLASS = 'egd-insecure-head-text';
/** The security kind (EGDeskBrowserChrome.browserSecurityKind) this lane marks. */
export const INSECURE_HEAD_KIND = 'insecure';

/** Only with the look on, on a loaded page (not the start page) whose connection is not secure. Loading keeps "불러오는 중" as before. */
export function insecureHeadWanted(options = {}) {
  try {
    const { designOn, security, loading, startPage } = options && typeof options === 'object' ? options : {};
    return designOn === true && security === INSECURE_HEAD_KIND && loading !== true && startPage !== true;
  } catch { return false; }
}

/**
 * want: the element's children become [picture, words], and the mark (INSECURE_HEAD_ICON when compact, else
 * INSECURE_HEAD_WORDS), title and aria-label are set (label = the words).
 * not want: an element that carries the mark loses the mark and the aria-label; its text and title are the caller's (the
 * surface writes them just before). An element without the mark is not written at all. makeIcon() returns the picture child
 * (a span with INSECURE_HEAD_ICON_CLASS, display none inline, aria-hidden), makeText(label) the words child. Returns whether the mark is on.
 */
export function applyInsecureHead(statusEl, want, options = {}) {
  try {
    if (!statusEl || typeof statusEl.setAttribute !== 'function') return false;
    const { label, makeIcon, makeText, compact } = options && typeof options === 'object' ? options : {};
    const validLabel = typeof label === 'string' && label.trim() ? label.toWellFormed() : '';
    if (want === true && validLabel) {
      const icon = typeof makeIcon === 'function' ? makeIcon() : null;
      const text = typeof makeText === 'function' ? makeText(validLabel) : null;
      if (!icon || !text) return false;
      statusEl.replaceChildren(icon, text);
      const mark = compact === true ? INSECURE_HEAD_ICON : INSECURE_HEAD_WORDS;
      if (statusEl.getAttribute(INSECURE_HEAD_ATTR) !== mark) statusEl.setAttribute(INSECURE_HEAD_ATTR, mark);
      statusEl.title = validLabel;
      statusEl.setAttribute('aria-label', validLabel);
      return true;
    }
    if (statusEl.hasAttribute?.(INSECURE_HEAD_ATTR)) {
      statusEl.removeAttribute(INSECURE_HEAD_ATTR);
      statusEl.removeAttribute('aria-label');
    }
    return false;
  } catch { return false; }
}

/** The tile head changed (zoom): an element that carries the mark follows it; one without the mark is not written. Returns whether a write happened. */
export function applyInsecureHeadCompact(statusEl, compact) {
  try {
    if (!statusEl?.hasAttribute?.(INSECURE_HEAD_ATTR)) return false;
    const mark = compact === true ? INSECURE_HEAD_ICON : INSECURE_HEAD_WORDS;
    if (statusEl.getAttribute(INSECURE_HEAD_ATTR) === mark) return false;
    statusEl.setAttribute(INSECURE_HEAD_ATTR, mark);
    return true;
  } catch { return false; }
}
