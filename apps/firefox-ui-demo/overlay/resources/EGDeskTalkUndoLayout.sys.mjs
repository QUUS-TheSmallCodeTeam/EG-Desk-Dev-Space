import { BRIDGE_BASE } from './EGDeskMembrainOntology.sys.mjs';

// Flag EGDESK_TALK_UNDO_LAYOUT (bridge capability talkUndoLayout, default off; round z+ Z-S4 / G2-10):
// After a finished DM turn, the bridge asks the decision model whether the person asked to undo or redo
// the most recent manual card placement. This module provides pure rules and the once-per-turn controller
// for the surface; the surface executes the shared state.undoCanvasLayout / state.redoCanvasLayout stack.
const MARKER_URL = 'chrome://userchrome/content/egdesk-ontology-binding.json';
const HEX = /^[a-f0-9]{64}$/;
const LABELS = Object.freeze(['move', 'resize', 'arrange', 'group']);
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : '');
const safeLabel = value => (typeof value === 'string' && LABELS.includes(value) ? value : null);

export const TALK_UNDO_LAYOUT_TEXT = Object.freeze({
  undone: '최근 카드 배치를 되돌렸습니다.',
  redone: '되돌린 카드 배치를 다시 실행했습니다.',
  emptyUndo: '되돌릴 최근 배치 기록이 없습니다.',
  emptyRedo: '다시 실행할 최근 배치 기록이 없습니다.',
  staleUndo: '되돌릴 배치가 그 뒤에 바뀌어서 건너뛰었습니다.',
  staleRedo: '다시 실행할 배치가 그 뒤에 바뀌어서 건너뛰었습니다.',
});

export const talkUndoLayoutEnabled = bridgeState => bridgeState?.capabilities?.talkUndoLayout === true;

/** Closed layout-history facts for the decision request: never card names, IDs, URLs, or coordinates. */
export function talkUndoLayoutFacts(history) {
  return {
    canUndo: history?.canUndo?.() === true,
    canRedo: history?.canRedo?.() === true,
    lastLabel: safeLabel(history?.top?.()?.label),
  };
}

/** Build the once-per-turn request for a finished DM turn, or null when nothing should be asked. */
export function talkUndoLayoutRequest({ run, thread, dm = false, clientThreadId, facts = null } = {}) {
  if (!run || run.status !== 'completed' || !run.runId || dm !== true || !text(clientThreadId)) return null;
  const user = (thread?.messages || []).filter(m => m?.role === 'user').at(-1);
  const message = String(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  const lastLabel = safeLabel(facts?.lastLabel);
  return {
    message,
    clientThreadId,
    canUndo: facts?.canUndo === true,
    canRedo: facts?.canRedo === true,
    ...(lastLabel ? { lastLabel } : {}),
    turn: {
      ...(run.conversationId ? { conversationId: run.conversationId } : {}),
      runId: run.runId,
      ...(run.answerId ? { answerId: run.answerId } : {}),
    },
  };
}

/** Normalize a structured bridge response into an actionable target, or null when no action is requested. */
export function talkUndoLayoutTarget(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.status === 'undo_layout') {
    return { status: 'undo_layout', action: 'undo_layout', receiptText: text(result.receiptText) || TALK_UNDO_LAYOUT_TEXT.undone };
  }
  if (result.status === 'redo_layout') {
    return { status: 'redo_layout', action: 'redo_layout', receiptText: text(result.receiptText) || TALK_UNDO_LAYOUT_TEXT.redone };
  }
  if (result.status === 'empty' && (result.action === 'undo_layout' || result.action === 'redo_layout')) {
    const fallback = result.action === 'redo_layout' ? TALK_UNDO_LAYOUT_TEXT.emptyRedo : TALK_UNDO_LAYOUT_TEXT.emptyUndo;
    return { status: 'empty', action: result.action, message: text(result.message) || fallback };
  }
  return null;
}

/** Once-per-turn controller: watch(key) while running, ensure(key, request) when completed; apply(target) runs only when bridge answers apply=true. */
export function createTalkUndoLayoutController({ fetch: doFetch, apply = () => ({ ok: false, status: 'none' }), invalidate = () => {} } = {}) {
  const entries = new Map();
  const watched = new Set();
  const keepEntry = (key, value) => {
    entries.set(key, value);
    if (entries.size > 400) entries.delete(entries.keys().next().value);
  };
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
    watch(key) {
      if (key && !watched.has(key)) {
        watched.add(key);
        if (watched.size > 400) watched.delete(watched.values().next().value);
      }
    },
    due: key => watched.has(key) && !entries.has(key),
    skip(key) { if (key && !entries.has(key)) keepEntry(key, { status: 'none' }); },
    async ensure(key, request) {
      if (!watched.has(key) || entries.has(key) || !request) return;
      keepEntry(key, { status: 'asking' });
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/talk-undo-layout-intent`, {
          method: 'POST',
          cache: 'no-store',
          credentials: 'omit',
          headers: await headers(),
          body: JSON.stringify(request),
        });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const target = talkUndoLayoutTarget(result);
        if (target) {
          let outcome = null;
          if (result.apply === true) {
            try { outcome = apply(target); } catch { outcome = { ok: false, status: 'error', action: target.action, message: '' }; }
          }
          const finalStatus = outcome?.status || (target.status === 'undo_layout' ? 'undone' : target.status === 'redo_layout' ? 'redone' : target.status);
          const finalMessage = text(outcome?.message) || text(target.receiptText) || text(target.message);
          keepEntry(key, { status: finalStatus, action: target.action, message: finalMessage });
        } else {
          keepEntry(key, { status: 'none' });
        }
      } catch {
        keepEntry(key, { status: 'none' });
      }
      try { invalidate(); } catch { /* drawing only */ }
    },
  };
}
