import { BRIDGE_BASE } from './EGDeskMembrainOntology.sys.mjs';

// Flag EGDESK_BOARD_OPEN_BY_TALK (bridge capability boardOpenByTalk, default off; round p lane BOARDOPEN): in a DM the person's words may ask to open or
// switch to a saved Board ("물류 Board 열어줘", "방금 Board로 돌아가줘"). The bridge asks the decision model once per finished turn and answers
// { status: 'open'|'back', boardId, apply }. This is the screen's part as pure rules plus the once-per-turn asker. The Board is opened by the surface's
// switchAgenda, the function the left rail's Board chip calls; no receipt sentence exists (the rail's current mark and the top bar name are the result).
const MARKER_URL = 'chrome://userchrome/content/egdesk-ontology-binding.json';
const HEX = /^[a-f0-9]{64}$/;
export const OPEN_MAX_BOARDS = 40;
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : '');

export const boardOpenEnabled = bridgeState => bridgeState?.capabilities?.boardOpenByTalk === true;

/**
 * The facts of the rail: { boards: [{ id, title }], currentBoardId } from the rail's own rows ({ id, label, current }), the same Boards in the same order.
 * Only names and the one in view; no card, no memo.
 */
export function boardOpenFacts(rows) {
  const boards = [];
  const seen = new Set();
  let currentBoardId = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = text(row?.id);
    const title = text(row?.label) || text(row?.title);
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    if (row.current === true) currentBoardId = id;
    boards.push({ id, title });
    if (boards.length >= OPEN_MAX_BOARDS) break;
  }
  return { boards, currentBoardId: boards.some(board => board.id === currentBoardId) ? currentBoardId : null };
}

/** The request for a finished turn of a DM: the person's message and the Boards; null when there is nothing to ask. */
export function boardOpenRequest(options = null) {
  const { run, thread, dm = false, clientThreadId, facts } = options && typeof options === 'object' ? options : {};
  const cleanThreadId = text(clientThreadId);
  if (!run || run.status !== 'completed' || !run.runId || dm !== true || !cleanThreadId || !Array.isArray(facts?.boards) || !facts.boards.length) return null;
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  const user = messages.filter(m => m?.role === 'user').at(-1);
  const rawMessage = typeof user?.text === 'string' ? user.text : typeof user?.content === 'string' ? user.content : '';
  const message = rawMessage.trim();
  if (!message || message.length > 4000) return null;
  return { message, clientThreadId: cleanThreadId, boards: facts.boards, currentBoardId: facts.currentBoardId ?? null, turn: { ...(run.conversationId ? { conversationId: run.conversationId } : {}), runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
}

/** controller: watch(key) while the turn runs, ensure(key, request) once finished; apply({ boardId }) is called only for a fresh answer. */
export function createBoardOpenTalkController(options = null) {
  const { fetch: doFetch, apply = () => {} } = options && typeof options === 'object' ? options : {};
  const MAX_TRACKED = 400;
  const entries = new Map();
  const watched = new Set();
  const setEntry = (key, value) => {
    entries.delete(key);
    entries.set(key, value);
    while (entries.size > MAX_TRACKED) entries.delete(entries.keys().next().value);
  };
  let markerPromise = null;
  const headers = async () => {
    if (typeof doFetch !== 'function') throw new Error('fetch');
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || typeof m.profileId !== 'string' || !HEX.test(m.profileId) || typeof m.token !== 'string' || !HEX.test(m.token)) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  };
  return {
    watch(key) { if (key && !watched.has(key)) { watched.add(key); if (watched.size > MAX_TRACKED) watched.delete(watched.values().next().value); } },
    /** May this finished turn be asked now: seen running in this window and not asked yet. */
    due: key => watched.has(key) && !entries.has(key),
    skip(key) { if (key && !entries.has(key)) setEntry(key, { status: 'none' }); },
    entry: key => entries.get(key) ?? null,
    async ensure(key, request) {
      if (!watched.has(key) || entries.has(key) || !request) return;
      setEntry(key, { status: 'asking' });
      try {
        if (typeof doFetch !== 'function') throw new Error('fetch');
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-open-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        if ((result?.status === 'open' || result?.status === 'back') && typeof result.boardId === 'string' && result.boardId) {
          setEntry(key, { status: result.status });
          if (result.apply === true) { try { apply({ boardId: result.boardId }); } catch { /* the Board is simply not opened */ } }
        } else setEntry(key, { status: 'none' });
      } catch { setEntry(key, { status: 'none' }); }
    },
  };
}
