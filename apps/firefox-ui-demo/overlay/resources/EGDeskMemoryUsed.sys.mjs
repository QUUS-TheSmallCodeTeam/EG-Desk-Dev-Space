// Flag EGDESK_MEMORY_USED_MARK (bridge capability memoryUsedMark, default off): under the newest answer of an Agent DM a quiet mark says
// that memory rows were delivered to that answer. Facts only: the bridge's '/memory-evidence/state' names the row delivered to the
// conversation's last finished answer (recentId); this module counts it and remembers one read per finished answer. No words are judged.

// The same words the '기억 근거' panel shows on its own button for that row (EGDeskMemoryEvidence.sys.mjs).
export const MEMORY_USED_LABEL = '직전 답에 전달된 근거';
export const MEMORY_USED_GLYPH = '\u25C6';
export const MEMORY_USED_CLASS = 'egd-codex-message-memused';

export const memoryUsedEnabled = bridgeState => bridgeState?.capabilities?.memoryUsedMark === true;

// The answer the bridge's "last answer" can be about: the conversation's very last message, an Agent answer that is no longer being written,
// while nothing is being sent. Anything else (a newer message of the person, an answer still streaming): null.
export function latestFinishedAnswer(thread, busy = false) {
  const list = Array.isArray(thread?.messages) ? thread.messages : [];
  const last = list.length ? list[list.length - 1] : null;
  if (busy === true || !last || last.role !== 'assistant' || last.status === 'streaming'
      || typeof last.answerId !== 'string' || !last.answerId || typeof last.id !== 'string' || !last.id) return null;
  return last;
}

// How many permitted rows the state names as delivered to the last answer (the panel's own rule: a row with an id and a label).
export function recentRowCount(state) {
  if (!state || typeof state.recentId !== 'string' || !state.recentId || !Array.isArray(state.rows)) return 0;
  return state.rows.filter(row => row && row.id === state.recentId && typeof row.label === 'string' && !!row.label.trim()).length;
}

export const memoryUsedName = count => `${MEMORY_USED_LABEL} ${count}`;

// One fact per conversation: the newest finished answer and how many rows it received (null until its one read answered).
// A newer answer replaces the older one, so an older answer never keeps the mark.
export function createMemoryUsed({ max = 200 } = {}) {
  const facts = new Map();
  const held = (conversationId, answerId) => {
    const fact = facts.get(conversationId);
    return fact && fact.answerId === answerId ? fact : null;
  };
  return {
    // True exactly once per (conversation, answer): the caller then reads the state once. A failed read is not repeated.
    claim(conversationId, answerId) {
      if (typeof conversationId !== 'string' || !conversationId || typeof answerId !== 'string' || !answerId) return false;
      if (held(conversationId, answerId)) return false;
      facts.delete(conversationId);
      if (facts.size >= max) facts.delete(facts.keys().next().value);
      facts.set(conversationId, { answerId, count: null });
      return true;
    },
    settle(conversationId, answerId, count) {
      const fact = held(conversationId, answerId);
      if (!fact || fact.count !== null) return false;
      fact.count = Number.isSafeInteger(count) && count > 0 ? count : 0;
      return fact.count > 0;
    },
    count(conversationId, answerId) { return held(conversationId, answerId)?.count || 0; },
  };
}
