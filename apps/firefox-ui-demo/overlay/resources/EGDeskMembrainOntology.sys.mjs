import { explicitBridgePort, rebaseBridgeUrl } from './EGDeskBridgePort.sys.mjs';
// Round j (L71, flag EGDESK_MEMBRAIN_ONTOLOGY, default off): the small confirmation line under an answer when the person reported that
// a plan is done or dropped ("회사 서버를 서버 랙으로 옮겼어"). Pure rules and a controller with injected fetch; the screen
// (eg-desk-surface.uc.js) only draws the chip and passes plain values in.
//
// When the line appears is the decision model's call: the bridge marks the turn's decisionContext activity with detail.timelineUpdate
// only when the turn-context answer_type was 'timeline_update'. No word matching here. The line's sentence is the bridge's fixed
// planTimelineTransition sentence; this module adds only the words below.

// Every new person-facing word of this flow. '확인' '닫기' '되돌리기' and the failure sentence are existing words;
// the two marked [new] have no earlier use (not approved yet).
export const MEMBRAIN_TEXT = Object.freeze({
  confirm: '확인',
  dismiss: '닫기',
  undo: '되돌리기',
  running: '반영 중…',                                // [new] (pattern of '로그인 중…')
  done: '반영했습니다',                                // [new]
  failed: '저장하지 못했습니다. 다시 시도하세요.',      // existing wording
  promote: '공통으로 올리기',                         // [new] round l (L104): shown only for an Agent-only proposal (flag EGDESK_ONTOLOGY_AGENT_SCOPE); same word as helper AGENT_SCOPE_TEXT.promote
});

export const BRIDGE_BASE = rebaseBridgeUrl('http://127.0.0.1:39218', explicitBridgePort(globalThis.Services?.prefs)); // pref egdesk.bridge.port, default 39218
export const JOB_POLL_MS = 600;
export const JOB_POLL_MAX = 200;
const MARKER_URL = 'chrome://userchrome/content/egdesk-ontology-binding.json';
const HEX = /^[a-f0-9]{64}$/;

/** True only while the bridge lists the capability (EGDESK_MEMBRAIN_ONTOLOGY=on). */
/** True only while the bridge lists the creation capability (EGDESK_MEMBRAIN_CREATE=on besides the ontology flag). */
export const membrainCreateEnabled = bridgeState => bridgeState?.capabilities?.membrainCreate === true;

export const membrainUiEnabled = bridgeState => bridgeState?.capabilities?.membrainOntology === true;

/** The decisionContext activity the bridge marked for a plan-change report, or null. */
export function timelineUpdateActivity(run) {
  return (run?.activities || []).find(a => a?.kind === 'decisionContext' && a.detail?.timelineUpdate === true) || null;
}

/** What to send to propose for this run: the person's last message and the turn identity. Null unless the finished run was marked. */
// Round l (L101, create: the bridge lists capabilities.membrainCreate): every finished turn may be a creation report, so the mark is not needed; the decision model still decides there.
export function proposeRequest({ run, messages, create = false } = {}) {
  if (!run || run.status !== 'completed' || (create !== true && !timelineUpdateActivity(run))) return null;
  if (!run.conversationId || !run.runId || !run.answerId) return null;
  const user = (messages || []).filter(m => m?.role === 'user').at(-1);
  const message = String(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  return { message, turn: { conversationId: run.conversationId, runId: run.runId, answerId: run.answerId } };
}

// Flag EGDESK_MEMBRAIN_AUTO: the bridge already confirmed (result.auto) or reverted by the person's words; the chip is a one-line receipt, never a question.
const receiptText = result => (typeof result?.receiptText === 'string' && result.receiptText ? result.receiptText : '');
export const entryFromPropose = result => (result?.auto === true && result.jobId && receiptText(result) ? { status: 'auto', jobId: result.jobId, text: receiptText(result) }
  : result?.status === 'reverted' && receiptText(result) ? { status: 'receipt', text: receiptText(result) }
  : result?.status === 'proposal' && result.proposalId && typeof result.confirmText === 'string'
  ? { status: 'proposal', proposalId: result.proposalId, text: result.confirmText, ...(result.scope === 'agent' ? { scope: 'agent' } : {}) } : { status: 'none' });

/** The chip's content for an entry: { text, tone, buttons: [{ id, label }] } or null when nothing is shown. */
export function chipView(entry) {
  switch (entry?.status) {
    case 'proposal': return { text: entry.text, tone: 'ask', buttons: [{ id: 'confirm', label: MEMBRAIN_TEXT.confirm }, ...(entry.scope === 'agent' ? [{ id: 'promote', label: MEMBRAIN_TEXT.promote }] : []), { id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
    case 'receipt': return { text: entry.text, tone: 'done', buttons: [] };
    case 'running': return { text: MEMBRAIN_TEXT.running, tone: 'working', buttons: [] };
    case 'done': return { text: typeof entry.doneText === 'string' && entry.doneText ? entry.doneText : MEMBRAIN_TEXT.done, tone: 'done', buttons: entry.changeId ? [{ id: 'undo', label: MEMBRAIN_TEXT.undo }, { id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] : [{ id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
    case 'failed': return { text: MEMBRAIN_TEXT.failed, tone: 'error', buttons: [{ id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
    default: return null;
  }
}

/**
 * createMembrainController({ fetch, invalidate, refreshOntology, sleep? })
 *   invalidate(): redraw the chat; refreshOntology(): reload the open ontology windows.
 */
/**
 * makeSleep(scope?) → ms => Promise. A .sys.mjs has no window, and a bare setTimeout is undefined in Firefox's system scope
 * (round j iso run: the first job poll threw, so every confirmation looked failed while the bridge job went on and wrote).
 * Node and windows have scope.setTimeout; Firefox's system scope gets the timer from Timer.sys.mjs; with neither it resolves at once.
 */
export function makeSleep(scope = globalThis) {
  return ms => new Promise(resolve => {
    let timer = typeof scope?.setTimeout === 'function' ? scope.setTimeout.bind(scope) : null;
    if (!timer) { try { timer = scope?.ChromeUtils?.importESModule?.('resource://gre/modules/Timer.sys.mjs')?.setTimeout ?? null; } catch { timer = null; } }
    if (typeof timer === 'function') timer(resolve, ms); else resolve();
  });
}

export const RECEIPT_RETRY_MS = 5000;

// Round n: every quiet receipt of one answer (automatic record, talk-made setting) sits in ONE block right under the answer bubble, above the suggestion buttons.
/** receiptLines({ membrain, talk, liveMembrain, liveTalk }) → [{ testid, text, state }]: the stored line wins over the live one of the same kind; no text, no line. */
export function receiptLines({ membrain = null, talk = null, liveMembrain = null, liveTalk = null } = {}) {
  const line = (testid, found, state) => (found && typeof found.text === 'string' && found.text ? { testid, text: found.text, state } : null);
  return [
    line('chat-membrain-receipt', membrain, membrain?.state || 'recorded') || line('chat-membrain-receipt', liveMembrain, 'live'),
    line('chat-settings-talk-receipt', talk, 'stored') || line('chat-settings-talk-receipt', liveTalk, 'live'),
  ].filter(Boolean);
}
/**
 * placeReceipts(stack, lines, { el, after, answerId }) → the block element or null. The block goes right after `after` (the last row that belongs to the bubble itself);
 * rows added to the stack later that must sit directly under the bubble are inserted before the block by their own code. No lines: nothing is added.
 */
export function placeReceipts(stack, lines, { el, after = null, answerId = '' } = {}) {
  if (!stack || typeof el !== 'function' || !Array.isArray(lines) || !lines.length) return null;
  const block = el('div', { class: 'egd-codex-receipts', data: { testid: 'chat-receipts', answerId, count: String(lines.length) } },
    ...lines.map(item => el('div', { class: 'egd-codex-run-status', role: 'status', data: { testid: item.testid, answerId, state: item.state } }, el('span', {}, item.text))));
  stack.insertBefore(block, after && after.parentNode === stack ? after.nextSibling : stack.firstChild);
  return block;
}

export function createMembrainController({ fetch: doFetch, invalidate = () => {}, refreshOntology = () => {}, sleep = makeSleep(), now = Date.now } = {}) {
  const entries = new Map();
  const receiptSlots = new Map(); // conversationId → { loading, failedAt, byAnswer: Map(answerId → { state, text, changeId }) }
  let markerPromise = null;
  const set = (key, entry) => { entries.set(key, entry); try { invalidate(); } catch { /* drawing only */ } };
  async function headers() {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  }
  async function call(method, path, body) {
    const response = await doFetch(`${BRIDGE_BASE}/ontology/transitions/${path}`, { method, cache: 'no-store', credentials: 'omit', headers: await headers(), ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw Object.assign(new Error('bridge'), { status: response.status });
    return response.json();
  }
  return {
    entry: key => entries.get(key) || null,
    /** Asks the bridge once per run (the decision model picks the plan there). Nothing is shown unless it proposes. */
    async ensure(key, request) {
      if (entries.has(key) || !request) return;
      entries.set(key, { status: 'proposing' });
      try {
        const next = entryFromPropose(await call('POST', 'propose', request));
        set(key, next);
        if (next.status === 'auto') await this.waitAuto(key, next, request?.turn?.conversationId);
        else if (next.status === 'receipt') { try { refreshOntology(); } catch { /* later */ } void this.loadReceipts(request?.turn?.conversationId); }
      } catch { set(key, { status: 'none' }); }
    },
    // The bridge is writing on its own: nothing shows until the job is done, then one receipt line without buttons; a failure stays silent (nothing to confirm or retry).
    async waitAuto(key, entry, conversationId) {
      try {
        for (let i = 0; i < JOB_POLL_MAX; i++) {
          await sleep(JOB_POLL_MS);
          const job = await call('GET', `jobs/${encodeURIComponent(entry.jobId)}`);
          if (job?.status === 'done') { set(key, { status: 'receipt', text: typeof job.receiptText === 'string' && job.receiptText ? job.receiptText : entry.text }); try { refreshOntology(); } catch { /* later */ } void this.loadReceipts(conversationId); return; }
          if (job?.status === 'failed') return set(key, { status: 'none' });
        }
      } catch { /* silent */ }
      set(key, { status: 'none' });
    },
    // Flag EGDESK_MEMBRAIN_AUTO: the persisted receipt of an answer (read from the bridge's change log, once per conversation), or null. Asking never blocks drawing.
    receiptFor(conversationId, answerId) {
      if (!conversationId || !answerId) return null;
      const slot = receiptSlots.get(conversationId);
      if (slot?.off) return null; // 404: the bridge has no receipts route (AUTO off); never asked again in this window
      if (!slot || (!slot.loading && slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(conversationId); return slot?.byAnswer.get(answerId) || null; }
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(conversationId) {
      if (!conversationId) return;
      const slot = receiptSlots.get(conversationId) || { loading: false, failedAt: 0, byAnswer: new Map() };
      receiptSlots.set(conversationId, slot);
      if (slot.loading || slot.off) return;
      slot.loading = true;
      try {
        const found = await call('GET', `receipts?conversationId=${encodeURIComponent(conversationId)}`);
        const next = new Map();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) {
          if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text && (row.state === 'recorded' || row.state === 'reverted')) next.set(row.answerId, { state: row.state, text: row.text, changeId: row.changeId || null });
        }
        const changed = JSON.stringify([...next]) !== JSON.stringify([...slot.byAnswer]);
        slot.byAnswer = next; slot.failedAt = 0;
        if (changed) { try { invalidate(); } catch { /* drawing only */ } }
      } catch (error) { if (error?.status === 404) slot.off = true; else slot.failedAt = now(); } finally { slot.loading = false; }
    },
    // scope 'common' (the promote button, Agent-only proposals only): write to the common layer instead of the Agent's own record
    promote(key, turn) { return this.confirm(key, turn, 'common'); },
    async confirm(key, turn, scope) {
      const entry = entries.get(key);
      if (entry?.status !== 'proposal') return;
      set(key, { status: 'running', proposalId: entry.proposalId });
      try {
        const started = await call('POST', 'confirm', { proposalId: entry.proposalId, turn, ...(scope === 'common' && entry.scope === 'agent' ? { scope: 'common' } : {}) });
        if (started?.status !== 'running' || !started.jobId) return set(key, { status: 'failed', reason: started?.status || 'bridge' });
        for (let i = 0; i < JOB_POLL_MAX; i++) {
          await sleep(JOB_POLL_MS);
          const job = await call('GET', `jobs/${encodeURIComponent(started.jobId)}`);
          if (job?.status === 'done') { set(key, { status: 'done', changeId: job.changeId || null, ...(typeof job.doneText === 'string' && job.doneText ? { doneText: job.doneText } : {}) }); try { refreshOntology(); } catch { /* the window reloads itself later */ } return; }
          if (job?.status === 'failed') return set(key, { status: 'failed', reason: job.reason || 'failed' });
        }
        set(key, { status: 'failed', reason: 'timeout' });
      } catch { set(key, { status: 'failed', reason: 'bridge' }); }
    },
    async undo(key) {
      const entry = entries.get(key);
      if (entry?.status !== 'done' || !entry.changeId) return;
      try {
        const result = await call('POST', 'revert', { changeId: entry.changeId });
        if (result?.status !== 'reverted') return set(key, { status: 'failed', reason: result?.reason || 'revert' });
        set(key, { status: 'dismissed' }); try { refreshOntology(); } catch { /* later */ }
      } catch { set(key, { status: 'failed', reason: 'bridge' }); }
    },
    dismiss(key) { set(key, { status: 'dismissed' }); },
  };
}

// Flag EGDESK_CHAT_SETTINGS_BY_TALK (bridge capability chatSettingsTalk): a finished turn's message may ask this conversation to answer more carefully
// or faster. The bridge asks the decision model once per turn and answers { status: 'raise'|'lower', effort, receiptText, apply }; the screen applies
// the effort through the same setter the AI settings panel uses and shows the receipt as one quiet line (no buttons).
export const chatSettingsTalkEnabled = bridgeState => bridgeState?.capabilities?.chatSettingsTalk === true;
/** The request for a finished turn: the person's message and the current setting (engine name, effort, offered efforts low to high); null when there is nothing to ask. */
export function settingsTalkRequest({ run, messages, engine, effort, levels } = {}) {
  if (!run || run.status !== 'completed' || !run.conversationId || !run.runId) return null;
  if (typeof engine !== 'string' || typeof effort !== 'string' || !Array.isArray(levels) || levels.length < 2 || !levels.includes(effort)) return null;
  const user = (messages || []).filter(m => m?.role === 'user').at(-1);
  const message = String(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  return { message, engine, effort, levels, turn: { conversationId: run.conversationId, runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
}
/** controller: ask once per turn; apply(effort) is called only for a fresh change; entry(key) is { text } for the receipt line. */
export function createSettingsTalkController({ fetch: doFetch, apply = () => {}, invalidate = () => {} } = {}) {
  const entries = new Map();
  const slots = new Map();
  let markerPromise = null;
  const headers = async () => {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  };
  return {
    entry: key => entries.get(key) || null,
    // The persisted receipt of an answer (read once per conversation), or null; asking never blocks drawing.
    receiptFor(conversationId, answerId) {
      if (!conversationId || !answerId) return null;
      const slot = slots.get(conversationId);
      if (!slot) { void this.loadReceipts(conversationId); return null; }
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(conversationId) {
      if (!conversationId || slots.has(conversationId)) return;
      const slot = { byAnswer: new Map() };
      slots.set(conversationId, slot);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/chat-settings-receipts?conversationId=${encodeURIComponent(conversationId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text) slot.byAnswer.set(row.answerId, { text: row.text, effort: row.effort || null });
        if (slot.byAnswer.size) { try { invalidate(); } catch { /* drawing only */ } }
      } catch { slots.delete(conversationId); }
    },
    async ensure(key, request, threadId) {
      if (entries.has(key) || !request) return;
      entries.set(key, { status: 'asking' });
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/chat-settings-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const changed = (result?.status === 'raise' || result?.status === 'lower') && typeof result.effort === 'string' && typeof result.receiptText === 'string' && result.receiptText;
        if (changed) {
          if (result.apply === true) apply(result.effort, threadId);
          entries.set(key, { status: 'receipt', text: result.receiptText });
          slots.delete(request?.turn?.conversationId);
        } else entries.set(key, { status: 'none' });
      } catch { entries.set(key, { status: 'none' }); }
      try { invalidate(); } catch { /* drawing only */ }
    },
  };
}

// Flag EGDESK_BOARD_BIND_BY_TALK (bridge capability boardBindByTalk): a finished turn's message of a Board Thread may ask to connect it to a Board,
// disconnect it or take that back. The bridge asks the decision model once per turn and answers { status: 'bind'|'clear'|'undo', boardId, receiptText, apply };
// the screen saves the Board through the same path the Board menu used and shows the receipt as one quiet line (no buttons).
/** controller: ask once per turn; apply(boardId, threadId) is called only for a fresh change; entry(key) is { text } for the receipt line. */
export function createBoardBindTalkController({ fetch: doFetch, apply = () => {}, invalidate = () => {} } = {}) {
  const entries = new Map();
  const slots = new Map();
  let markerPromise = null;
  const headers = async () => {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  };
  const CHANGES = ['bind', 'clear', 'undo'];
  return {
    entry: key => entries.get(key) || null,
    // The persisted receipt of an answer (read once per Board Thread), or null; asking never blocks drawing.
    receiptFor(clientThreadId, answerId) {
      if (!clientThreadId || !answerId) return null;
      const slot = slots.get(clientThreadId);
      if (!slot) { void this.loadReceipts(clientThreadId); return null; }
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(clientThreadId) {
      if (!clientThreadId || slots.has(clientThreadId)) return;
      const slot = { byAnswer: new Map() };
      slots.set(clientThreadId, slot);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-bind-receipts?clientThreadId=${encodeURIComponent(clientThreadId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text) slot.byAnswer.set(row.answerId, { text: row.text, action: row.action || null });
        if (slot.byAnswer.size) { try { invalidate(); } catch { /* drawing only */ } }
      } catch { slots.delete(clientThreadId); }
    },
    async ensure(key, request, threadId) {
      if (entries.has(key) || !request) return;
      entries.set(key, { status: 'asking' });
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-bind-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const changed = CHANGES.includes(result?.status) && (result.boardId === null || typeof result.boardId === 'string') && typeof result.receiptText === 'string' && result.receiptText;
        if (changed) {
          if (result.apply === true) apply(result.boardId, threadId);
          entries.set(key, { status: 'receipt', text: result.receiptText });
          slots.delete(request?.clientThreadId);
        } else entries.set(key, { status: 'none' });
      } catch { entries.set(key, { status: 'none' }); }
      try { invalidate(); } catch { /* drawing only */ }
    },
  };
}
