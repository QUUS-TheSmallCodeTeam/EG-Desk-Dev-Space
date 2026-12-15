// Round j (L70, flag EGDESK_PLACE_TOPICS, default off): the screen side of place topics (cards on a Board region). The bridge lists capabilities.placeTopics only while
// the flag is on; an older bridge or the flag off never does. The same words as helper/egdesk-place-topics.mjs (a test keeps the two equal).
export const PLACE_TOPICS_FLAG = 'EGDESK_PLACE_TOPICS';
export function placeTopicsEnabled(bridgeState) { return bridgeState?.capabilities?.placeTopics === true; }
export const TIME_SLICE_LABELS = Object.freeze({
  past: '과거',
  present: '현재',
  planned: '계획',
  hypothetical: '가정',
});
export const PLACE_TOPIC_TEXT = Object.freeze({
  groupLabel: '이 보드의 주제',
  chipHint: '기억 지도에서 열기',
  slices: Object.freeze({ ...TIME_SLICE_LABELS, unknown: '시점 불명' }),
});
export const PLACE_TOPIC_REFRESH_MS = 20000;
export const PLACE_TOPIC_SHOWN = 4;
/** Round j (Main, iso restart): in the first seconds after a restart the Desk store link is not ready and a read returns unavailable.
 *  Such a read is tried again after 2 s, 4 s, … up to PLACE_TOPIC_RETRY_MAX times; then the next region sync reads it. Null: stop. */
export const PLACE_TOPIC_RETRY_MAX = 5;
export function topicRetryDelay(retries) {
  return Number.isSafeInteger(retries) && retries >= 1 && retries <= PLACE_TOPIC_RETRY_MAX ? 2000 * retries : null;
}
/** A finished turn is the moment its topics were written (recordPlaceTopics runs before run.completed is sent): read again now, only while the flag is on. */
export function shouldRefreshTopics(flagOn, eventName) { return flagOn === true && eventName === 'run.completed'; }
/** Marks every cached Board entry stale; an entry whose read is already in flight reads once more when it lands (that read may predate the write). Returns how many. */
export function markTopicsStale(cache) {
  let count = 0;
  for (const entry of cache?.values?.() ?? []) { entry.at = 0; if (entry.pending) entry.again = true; count++; }
  return count;
}
export function sliceLabel(slice) {
  return typeof slice === 'string' && Object.hasOwn(PLACE_TOPIC_TEXT.slices, slice) ? PLACE_TOPIC_TEXT.slices[slice] : PLACE_TOPIC_TEXT.slices.unknown;
}
// Round j (L74): ontology snapshots (`ontology-snapshot:company-server@present`) are topics too; the same tail rule as helper/egdesk-place-topics.mjs (a test keeps them equal).
const SNAPSHOT_PREFIX = 'ontology-snapshot:';
const SNAPSHOT_TAIL = /\s*[·・]\s*(?:과거|현재|미래|계획|가정|시점 불명|past|present|future|planned|hypothetical)\s*$/i;
/** What the bridge sent, made safe to draw: [{ id, kind, conceptId, snapshotId, title, slice, label }]. A snapshot is drawn once as `<name> · <time>` (its title's own time tail is dropped);
 *  an unknown time draws no label. A concept card whose name a snapshot card already carries is left out (display only), so the room goes to the snapshot. Never more than `limit`. */
export function topicChips(list, limit = PLACE_TOPIC_SHOWN) {
  const all = [];
  for (const item of Array.isArray(list) ? list : []) {
    const id = typeof item?.id === 'string' ? item.id : '';
    const snapshot = id.startsWith(SNAPSHOT_PREFIX) && id.length > SNAPSHOT_PREFIX.length;
    const concept = id.startsWith('ontology:') && id.length > 9;
    if (!snapshot && !concept) continue;
    const raw = (typeof item.title === 'string' && item.title.trim()) || id.slice(snapshot ? SNAPSHOT_PREFIX.length : 9);
    const slice = typeof item.timeSlice === 'string' && Object.hasOwn(PLACE_TOPIC_TEXT.slices, item.timeSlice) ? item.timeSlice : 'unknown';
    // Round j (Main, iso): a snapshot's own document node also arrives as an `ontology:` item with its time ('회사 서버 · 현재', present); its tail is not said twice either.
    const title = snapshot || slice !== 'unknown' ? (raw.replace(SNAPSHOT_TAIL, '').trim() || raw) : raw;
    all.push({ id, kind: snapshot ? 'snapshot' : 'concept', conceptId: snapshot ? '' : id.slice(9), snapshotId: snapshot ? id.slice(SNAPSHOT_PREFIX.length) : '',
      title, slice, label: slice === 'unknown' ? '' : sliceLabel(slice) });
  }
  // A name already shown with its time leaves out the same name without one; the same name and time is one card (the snapshot item kept when both came).
  const timedNames = new Set(all.filter(chip => chip.kind === 'snapshot' || chip.slice !== 'unknown').map(chip => chip.title));
  const kept = new Map();
  for (const chip of all) {
    if (chip.kind !== 'snapshot' && chip.slice === 'unknown' && timedNames.has(chip.title)) continue;
    const key = `${chip.title}\u0000${chip.slice}`;
    const seen = kept.get(key);
    if (!seen || (seen.kind !== 'snapshot' && chip.kind === 'snapshot')) kept.set(key, chip); // an existing key keeps its place in a Map
  }
  return [...kept.values()].slice(0, limit);
}
