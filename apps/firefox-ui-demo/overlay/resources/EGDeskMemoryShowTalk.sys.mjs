import { BRIDGE_BASE } from './EGDeskMembrainOntology.sys.mjs';

// Flag EGDESK_MEMORY_SHOW_BY_TALK (bridge capability memoryShowByTalk, default off; round p lane MEMSHOW): in a DM the person's words may ask to see what is
// remembered about a thing ("회사 서버 메모리 기억 보여줘"). The bridge reads the ontology graph itself, asks the decision model once per finished turn which concept
// is meant and answers { status: 'show', conceptId, apply }. This is the screen's part as pure rules plus the once-per-turn asker. The window is opened by the
// surface's own record-link function and focuses the concept itself; no receipt sentence exists (the window is the result).
const MARKER_URL = 'chrome://userchrome/content/egdesk-ontology-binding.json';
const HEX = /^[a-f0-9]{64}$/;
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : '');

export const memoryShowEnabled = bridgeState => bridgeState?.capabilities?.memoryShowByTalk === true;

/** The request for a finished turn of a DM: the person's message only (the bridge holds the graph); null when there is nothing to ask. */
export function memoryShowRequest(options = null) {
  const { run, thread, dm = false, clientThreadId } = options && typeof options === 'object' ? options : {};
  const cleanThreadId = text(clientThreadId);
  if (!run || run.status !== 'completed' || !run.runId || dm !== true || !cleanThreadId) return null;
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  const user = messages.filter(m => m?.role === 'user').at(-1);
  const rawMessage = typeof user?.text === 'string' ? user.text : typeof user?.content === 'string' ? user.content : '';
  const message = rawMessage.trim();
  if (!message || message.length > 4000) return null;
  return { message, clientThreadId: cleanThreadId, turn: { ...(run.conversationId ? { conversationId: run.conversationId } : {}), runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
}

/** controller: watch(key) while the turn runs, ensure(key, request) once finished; apply({ conceptId }) is called only for a fresh answer. */
export function createMemoryShowTalkController(options = null) {
  const { fetch: doFetch, apply = () => {}, flow = false } = options && typeof options === 'object' ? options : {};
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
        const response = await doFetch(`${BRIDGE_BASE}/ontology/${flow ? 'memory-flow-intent' : 'memory-show-intent'}`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        if (flow) {
          setEntry(key, { status: result?.status === 'flow' ? 'flow' : 'none' });
          if (result?.status === 'flow' && result.apply === true && result.flow) {
            try { apply(result.flow, key); } catch { /* the flow is simply not shown */ }
          }
        } else if (result?.status === 'show' && typeof result.conceptId === 'string' && result.conceptId) {
          setEntry(key, { status: 'show' });
          if (result.apply === true) { try { apply({ conceptId: result.conceptId }); } catch { /* the window is simply not shown */ } }
        } else setEntry(key, { status: 'none' });
      } catch { setEntry(key, { status: 'none' }); }
    },
  };
}
