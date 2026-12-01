// Round n design ninth pass (lane FOCUSHEAD; person: "사용자는 대화로 퀄리티 피드백을 하는 것이지 직접 configure는 안 하는 방향",
// philosophy P1, P5, P7). The seventh pass rests the setting-like controls of a window head while the card rests, but on the
// card in use they are still words: '소속 없음 ⌄' and '절차'. With the canonical look on, a control that holds no value shows one
// small picture instead of words: the Board control of a card that is in no Board, and the '절차' opener until a saved procedure
// is known. A value (the Board name, a known saved procedure) stays words. The button, its title, its aria-label and its press
// handler are never touched: the rule adds or removes one child and one attribute, and the V9-FOCUSHEAD CSS block
// shows the child and takes the words out. The child says display none inline, so if the look goes off before the next sync the button
// looks as it did. Look off: a button that never had the child is only read. Pure: no DOM lookups, no timers, no words.
export const HEAD_GLYPH_ATTR = 'data-egd-head-glyph';
export const HEAD_GLYPH_CLASS = 'egd-head-glyph';
/** deskIcon names: the Board picture, and a listed sheet for saved procedures. */
export const HEAD_GLYPH_ICONS = Object.freeze({ board: 'board', procedure: 'result' });

/** The Board control shows the picture only with the look on and a card recorded in no Board ('owned' and 'unknown' never). */
export function boardGlyphWanted({ designOn, owned } = {}) {
  return designOn === true && owned === 'none';
}

/** The '절차' opener shows the picture with the look on until a list with at least one saved procedure has been read. */
export function procedureGlyphWanted({ designOn, knownCount } = {}) {
  return designOn === true && !(Number.isInteger(knownCount) && knownCount > 0);
}

/**
 * Puts or removes the picture child (first in the button) and the attribute; writes only on a change. makeGlyph() returns the
 * child (the host builds it: a span, display none inline, with class HEAD_GLYPH_CLASS around a deskIcon). Returns whether the picture is in now.
 */
export function applyHeadGlyph(button, want, makeGlyph) {
  try {
    if (!button || typeof button.setAttribute !== 'function') return false;
    const glyph = button._egdHeadGlyph || null;
    if (want === true) {
      if (glyph && glyph.parentNode === button) return true;
      const made = typeof makeGlyph === 'function' ? makeGlyph() : null;
      if (!made) return false;
      button.insertBefore(made, button.firstChild);
      button._egdHeadGlyph = made;
      button.setAttribute(HEAD_GLYPH_ATTR, 'true');
      return true;
    }
    if (glyph) {
      try { glyph.remove(); } catch {}
      button._egdHeadGlyph = null;
      button.removeAttribute(HEAD_GLYPH_ATTR);
    }
    return false;
  } catch { return false; }
}
