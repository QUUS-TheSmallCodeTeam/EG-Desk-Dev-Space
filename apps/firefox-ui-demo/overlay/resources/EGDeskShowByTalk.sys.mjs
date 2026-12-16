import { BRIDGE_BASE } from './EGDeskMembrainOntology.sys.mjs';

// Flag EGDESK_SHOW_BY_TALK (bridge capability showByTalk, default off; round o lane SHOWBYTALK): in a DM the person's words may ask to see a card that is on
// the Desk ("메모 카드 보여줘"). The bridge asks the decision model once per finished turn and answers { status: 'show', cardId, apply }. This is the
// screen's part as pure rules plus the once-per-turn asker. The camera plan is not made here: the surface asks SurfaceState.revealRectPan, the helper
// every reveal uses. No receipt sentence exists (the card coming into view is the result); nothing is recorded.
const MARKER_URL = 'chrome://userchrome/content/egdesk-ontology-binding.json';
const HEX = /^[a-f0-9]{64}$/;
export const SHOW_MAX_CARDS = 30;
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : '');

export const showTalkEnabled = bridgeState => { try { return bridgeState?.capabilities?.showByTalk === true; } catch { return false; } };

/** The open cards as the request carries them: [{ id, kind, focused, self }] (never a name), first SHOW_MAX_CARDS, ids once. */
export function showTalkCards(options = {}) {
  try {
    const { views = [], focusedId = null, selfId = null } = options && typeof options === 'object' ? options : {};
    const out = [];
    const seen = new Set();
    for (const view of Array.isArray(views) ? views : []) {
      const id = text(view?.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, kind: text(view.kind) || 'card', focused: id === focusedId, self: id === selfId });
      if (out.length >= SHOW_MAX_CARDS) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** The request for a finished turn of a DM: the person's message and the cards; null when there is nothing to ask. */
export function showTalkRequest(options = {}) {
  try {
    const { run, thread, dm = false, clientThreadId, cards } = options && typeof options === 'object' ? options : {};
    if (!run || run.status !== 'completed' || !run.runId || dm !== true || !text(clientThreadId) || !Array.isArray(cards) || !cards.length) return null;
    const list = Array.isArray(thread?.messages) ? thread.messages : [];
    const user = list.filter(m => m && typeof m === 'object' && m.role === 'user').at(-1);
    const rawMsg = user?.text ?? user?.content ?? '';
    if (typeof rawMsg !== 'string' && typeof rawMsg !== 'number' && typeof rawMsg !== 'boolean') return null;
    const message = String(rawMsg).toWellFormed().trim();
    if (!message || message.length > 4000) return null;
    return { message, clientThreadId, cards, turn: { ...(run.conversationId ? { conversationId: run.conversationId } : {}), runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
  } catch {
    return null;
  }
}

/**
 * showTalkPlan({ rect, safe, pan, zoom, revealRectPan }) → { pan, moved }: the camera the card needs, from the surface's own reveal helper (the smallest pan that
 * shows the whole card; zoom is never changed; a card that cannot fit follows the helper's rule). moved is false when the card is already wholly on screen.
 */
export function showTalkPlan(options = {}) {
  try {
    const { rect, safe, pan, zoom, revealRectPan } = options && typeof options === 'object' ? options : {};
    if (typeof revealRectPan !== 'function' || !pan || !Number.isFinite(pan.x) || !Number.isFinite(pan.y) || !Number.isFinite(zoom) || zoom <= 0) {
      return { pan: pan || null, moved: false };
    }
    const next = revealRectPan(rect, safe, { pan, zoom });
    if (!next || !Number.isFinite(next.x) || !Number.isFinite(next.y)) return { pan, moved: false };
    return { pan: next, moved: next.x !== pan.x || next.y !== pan.y };
  } catch {
    return { pan: null, moved: false };
  }
}

/** controller: watch(key) while the turn runs, ensure(key, request) once finished; apply({ cardId }) is called only for a fresh answer. */
export function createShowByTalkController(options = {}) {
  const { fetch: doFetch, apply = () => {} } = options && typeof options === 'object' ? options : {};
  const entries = new Map();
  const watched = new Set();
  const setEntry = (key, val) => {
    if (!entries.has(key) && entries.size >= 400) entries.delete(entries.keys().next().value);
    entries.set(key, val);
  };
  let markerPromise = null;
  const headers = async () => {
    if (typeof doFetch !== 'function') throw new Error('fetch');
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  };
  return {
    watch(key) { if (key && !watched.has(key)) { watched.add(key); if (watched.size > 400) watched.delete(watched.values().next().value); } },
    /** May this finished turn be asked now: seen running in this window and not asked yet. */
    due: key => watched.has(key) && !entries.has(key),
    skip(key) { if (key && !entries.has(key)) setEntry(key, { status: 'none' }); },
    async ensure(key, request) {
      if (!watched.has(key) || entries.has(key) || !request) return;
      setEntry(key, { status: 'asking' });
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/show-card-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        if (result?.status === 'show' && typeof result.cardId === 'string' && result.cardId) {
          setEntry(key, { status: 'shown' });
          if (result.apply === true) { try { apply({ cardId: result.cardId }); } catch { /* the card is simply not moved */ } }
        } else setEntry(key, { status: 'none' });
      } catch { setEntry(key, { status: 'none' }); }
    },
  };
}
