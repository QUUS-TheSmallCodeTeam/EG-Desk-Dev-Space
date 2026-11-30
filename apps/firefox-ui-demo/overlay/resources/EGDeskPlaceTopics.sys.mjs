// Round j (L70, flag EGDESK_PLACE_TOPICS, default off): the screen side of place topics (cards on a Board region). The bridge lists capabilities.placeTopics only while
// the flag is on; an older bridge or the flag off never does. The same words as helper/egdesk-place-topics.mjs (a test keeps the two equal).
export const PLACE_TOPICS_FLAG = 'EGDESK_PLACE_TOPICS';
export function placeTopicsEnabled(bridgeState) { return bridgeState?.capabilities?.placeTopics === true; }
export const PLACE_TOPIC_TEXT = Object.freeze({
  groupLabel: '이 장소의 주제',
  chipHint: '온톨로지에서 열기',
  slices: Object.freeze({ past: '과거', present: '현재', planned: '계획', hypothetical: '가정', unknown: '시점 불명' }),
});
export const PLACE_TOPIC_REFRESH_MS = 20000;
export const PLACE_TOPIC_SHOWN = 4;
/** A finished turn is the moment its topics were written (recordPlaceTopics runs before run.completed is sent): read again now, only while the flag is on. */
export function shouldRefreshTopics(flagOn, eventName) { return flagOn === true && eventName === 'run.completed'; }
/** Marks every cached Board entry stale; an entry whose read is already in flight reads once more when it lands (that read may predate the write). Returns how many. */
export function markTopicsStale(cache) {
  let count = 0;
  for (const entry of cache?.values?.() ?? []) { entry.at = 0; if (entry.pending) entry.again = true; count++; }
  return count;
}
export function sliceLabel(slice) { return PLACE_TOPIC_TEXT.slices[slice] || PLACE_TOPIC_TEXT.slices.unknown; }
/** What the bridge sent, made safe to draw: [{ id, conceptId, title, slice, label }] */
export function topicChips(list, limit = PLACE_TOPIC_SHOWN) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const id = typeof item?.id === 'string' ? item.id : '';
    if (!id.startsWith('ontology:') || id.length <= 9 || out.length >= limit) continue;
    const title = (typeof item.title === 'string' && item.title.trim()) || id.slice(9);
    const slice = PLACE_TOPIC_TEXT.slices[item.timeSlice] ? item.timeSlice : 'unknown';
    out.push({ id, conceptId: id.slice(9), title, slice, label: sliceLabel(slice) });
  }
  return out;
}
