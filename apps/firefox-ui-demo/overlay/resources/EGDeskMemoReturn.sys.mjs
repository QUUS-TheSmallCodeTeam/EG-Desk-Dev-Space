// Coming back to a memo one was writing in. A press on the head of a card takes the card in hand. On a memo that was left in the middle of the
// words, to read something else, the same press also puts the cursor back where it stood, in sight, and the next key goes on with the words.
// - It comes back with the press and not with the first key: a Korean letter is put together only where the cursor already stands.
// - Escape and a press on the bare Desk put the pen down. After either, and on a memo nobody was writing in, a press on the head takes the card
//   alone, and Delete closes it. So does one more press on the head once the cursor is back.
// - The bare paper beside and under the words looks like a place to write. A press there puts the cursor at the end of them, on any memo.
// The words, the place of the card and the Desk stay as they are. No timers, no words of its own.

/** createMemoReturn(card, field) → { leave, putDown, back, atEnd }: field is the one the words of this memo are written in. */
export function createMemoReturn(card, field) {
  let left = null; // the writing was broken off: how far down the words were
  // Seen from far away a card shows its large name over words too small to read.
  const seenFromFar = () => { const name = card.querySelector?.('.egd-card-far-name'); return !!name && !name.hidden && name.dataset?.near !== 'true'; };
  field.addEventListener('focus', () => { left = null; });
  return {
    /** The cursor goes somewhere else. To be called before the words are drawn from their top again. */
    leave() { left = { top: Number(field.scrollTop) || 0 }; },
    /** The writing is over. */
    putDown() { left = null; },
    /** A press on the head has let go where it went down; before: what had the cursor as it went down. True when the cursor is back in the words. */
    back(before = null) {
      const place = left;
      if (!place || field.isConnected === false || field.readOnly || field.disabled || card.contains(before) || card.dataset?.memoResolved === 'true') return false;
      if (seenFromFar() || !field.getClientRects().length) return false;
      field.focus({ preventScroll: true });
      if (field.ownerDocument?.activeElement !== field) return false;
      field.scrollTop = place.top;
      return true;
    },
    /** A press on the bare paper around the words. True when the cursor is at the end of them. */
    atEnd() {
      if (field.isConnected === false || field.readOnly || field.disabled || !field.getClientRects().length) return false;
      // The last syllable of Korean may still be being put together where the cursor stands.
      try { field.editor?.forceCompositionEnd?.(); } catch {}
      field.focus({ preventScroll: true });
      if (field.ownerDocument?.activeElement !== field) return false;
      field.setSelectionRange(field.value.length, field.value.length);
      field.scrollTop = field.scrollHeight;
      return true;
    },
  };
}
