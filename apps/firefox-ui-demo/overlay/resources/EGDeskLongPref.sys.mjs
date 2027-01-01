// Firefox refuses a preference value over 1 MiB. A Desk record that grew past that goes on in pieces beside its own preference, which keeps the
// last value that fitted: an EG-Desk from before this file still opens what it knew.

// Twice what the bridge's Desk store takes for one Desk, so what that one refuses for its size still has a place.
export const LONG_PREF_BYTES = 8 * 1024 * 1024;
const PIECE = 340_000; // characters; no more than three bytes each, so a piece always fits

const noteOf = (prefs, key) => {
  try {
    const note = JSON.parse(prefs.getStringPref(`${key}.long`, '') || 'null');
    return note && typeof note.beside === 'string' && Number.isSafeInteger(note.pieces) ? note : null;
  } catch { return null; }
};
const pieceKey = (key, note, index) => `${key}.long.${note.turn}${index}`;
// The start of a Desk record holds the time it was saved: a value written since, by any EG-Desk, begins differently.
const startOf = value => (typeof value === 'string' ? value.slice(0, 200) : '');

function clearPieces(prefs, key, note) {
  if (!note) return;
  for (let index = 0; index < note.pieces; index += 1) prefs.clearUserPref(pieceKey(key, note, index));
}

/** `value` is what the preference itself holds. Returns the longer record kept beside it, while that one is the newer. */
export function readLongPref(prefs, key, value) {
  const note = noteOf(prefs, key);
  if (!note || note.beside !== startOf(value)) return value;
  try {
    let text = '';
    for (let index = 0; index < note.pieces; index += 1) text += prefs.getStringPref(pieceKey(key, note, index), '');
    return text.length === note.length ? text : value;
  } catch { return value; }
}

/** Writes the preference as ever. Only what Firefox refuses for its length is kept in pieces; anything else throws as before. */
export function writeLongPref(prefs, key, text) {
  try {
    prefs.setStringPref(key, text);
  } catch (error) {
    if (text.length <= PIECE || new TextEncoder().encode(text).length > LONG_PREF_BYTES) throw error;
    const last = noteOf(prefs, key), note = { turn: last?.turn === 'a' ? 'b' : 'a', pieces: 0, length: text.length, beside: startOf(prefs.getStringPref(key, '')) };
    // The pieces in use stay whole until the new ones are all there.
    for (let from = 0; from < text.length; note.pieces += 1) {
      let to = Math.min(from + PIECE, text.length);
      if (to < text.length && /[\uD800-\uDBFF]/.test(text[to - 1])) to -= 1; // both halves of one character stay together
      prefs.setStringPref(pieceKey(key, note, note.pieces), text.slice(from, to));
      from = to;
    }
    prefs.setStringPref(`${key}.long`, JSON.stringify(note));
    clearPieces(prefs, key, last);
    return;
  }
  // It fits again: the pieces are not read any more, and they are large.
  try {
    const note = noteOf(prefs, key);
    if (note) { clearPieces(prefs, key, note); prefs.clearUserPref(`${key}.long`); }
  } catch { /* Read past by their beginning. */ }
}

/** Names of the preferences the pieces belong to, each once. */
export const longPrefOwners = names => [...new Set(names.map(name => name.replace(/\.long(?:\.[ab]\d+)?$/, '')))];
