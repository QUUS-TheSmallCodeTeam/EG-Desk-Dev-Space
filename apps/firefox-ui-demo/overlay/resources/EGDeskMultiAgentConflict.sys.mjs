// Z-S6 (G2-14; flag EGDESK_MULTI_AGENT_CONFLICT, capability multiAgentConflict, default off):
// Pure state model and dependency-injected DOM controller for multi-agent same-card contention
// (P16 multi-agent on-site presence + P5 quiet when idle or single agent).
// Pure logic: no direct global DOM access; timers/elements are injected by eg-desk-surface.uc.js.
// Zero user-visible technical IDs, zero English abbreviations, zero em-dashes.

export const MULTI_AGENT_CONFLICT_FLAG = 'EGDESK_MULTI_AGENT_CONFLICT';
export const MULTI_AGENT_CONFLICT_CAPABILITY = 'multiAgentConflict';
export const MULTI_AGENT_CONFLICT_ROOT_ATTR = 'data-egd-multi-agent-conflict';
export const MULTI_AGENT_CONFLICT_ROOT_DATASET_KEY = 'egdMultiAgentConflict';
export const MULTI_AGENT_CONFLICT_CLASS = 'egd-multi-agent-conflict';
export const MULTI_AGENT_CONFLICT_BADGE_CLASS = 'egd-multi-agent-conflict-badge';
export const MULTI_AGENT_CONFLICT_LINE_CLASS = 'egd-multi-agent-conflict-line';
export const MULTI_AGENT_CONFLICT_CARD_ATTR = 'data-egd-multi-agent-conflict-state';
export const MULTI_AGENT_CONFLICT_SIG_ATTR = 'data-egd-multi-agent-conflict-sig';
export const MULTI_AGENT_CONFLICT_TESTID = 'card-multi-agent-conflict';

export const MULTI_AGENT_CONFLICT_TEXT = Object.freeze({
  badge: '동시 작업 충돌',
  waitingSuffix: '대기 중',
  afterSuffix: '작업 후 이어짐',
});

export const multiAgentConflictFlagOn = (value) => value === 'on';

export function multiAgentConflictEnabled(bridgeState) {
  return bridgeState?.capabilities?.[MULTI_AGENT_CONFLICT_CAPABILITY] === true;
}

const HANGUL_START = 0xAC00;
const HANGUL_END = 0xD7A3;
const TRAILING_IGNORED_CHAR = /[\s)\]}>'".,!?·…]/u;
function stripTrailingIgnored(value) {
  let end = value.length;
  while (end > 0 && TRAILING_IGNORED_CHAR.test(value[end - 1])) end--;
  return value.slice(0, end);
}
const DIGIT_BATCHIM = new Set(['0', '1', '3', '6', '7', '8']);
const LETTER_BATCHIM = new Set(['L', 'M', 'N', 'R']);

const cleanName = (value, max = 36) => {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const chars = [...clean];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean;
};

const cleanKey = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '');

/** True when the last spoken syllable of `word` ends with a final consonant (받침). */
export function hasBatchim(word) {
  const text = stripTrailingIgnored(String(word ?? ''));
  const last = [...text].at(-1);
  if (!last) return false;
  const code = last.codePointAt(0);
  if (code >= HANGUL_START && code <= HANGUL_END) {
    return (code - HANGUL_START) % 28 !== 0;
  }
  if (/[0-9]/.test(last)) return DIGIT_BATCHIM.has(last);
  if (/[A-Za-z]/.test(last)) return LETTER_BATCHIM.has(last.toUpperCase());
  return false;
}

/** Attach Korean subject particle 이/가 matching final consonant rules. */
export function withSubjectParticle(word) {
  const text = cleanName(word);
  if (!text) return '';
  return `${text}${hasBatchim(text) ? '이' : '가'}`;
}

function freezeAgent(agent) {
  return Object.freeze({
    agentKey: agent.agentKey,
    name: agent.name,
    permission: agent.permission,
    startedAt: agent.startedAt,
    lastBeatAt: agent.lastBeatAt,
    runs: Object.freeze([...agent.runs]),
  });
}

function freezeState(state) {
  return Object.freeze({
    active: state.active ? freezeAgent(state.active) : null,
    waiting: Object.freeze(state.waiting.map(freezeAgent)),
    generation: state.generation,
  });
}

/** Empty idle contention state for a single card. */
export function createCardContention() {
  return Object.freeze({ active: null, waiting: Object.freeze([]), generation: 0 });
}

function normalizeEntry(entry, now = 0) {
  if (!entry || typeof entry !== 'object') return null;
  const name = cleanName(entry.name || entry.agentName || '');
  if (!name) return null;
  const agentKey = cleanKey(entry.agentKey || entry.profileId || entry.agentId || name);
  if (!agentKey) return null;
  const runKey = cleanKey(entry.runKey || entry.runId || entry.taskKey || entry.threadId || agentKey);
  const permission = entry.permission === 'observe' ? 'observe' : 'interact';
  const fallbackNow = Number.isFinite(now) ? now : 0;
  const startedAt = Number.isFinite(entry.startedAt) ? entry.startedAt : fallbackNow;
  const lastBeatAt = Number.isFinite(entry.lastBeatAt) ? entry.lastBeatAt : fallbackNow;
  return { agentKey, name, runKey, permission, startedAt, lastBeatAt };
}

function mergeRun(agent, norm) {
  const runs = agent.runs.includes(norm.runKey) ? agent.runs : [...agent.runs, norm.runKey];
  const permission = agent.permission === 'interact' || norm.permission === 'interact' ? 'interact' : 'observe';
  return {
    agentKey: agent.agentKey,
    name: norm.name || agent.name,
    permission,
    startedAt: agent.startedAt,
    lastBeatAt: Math.max(agent.lastBeatAt, norm.lastBeatAt),
    runs,
  };
}

/**
 * Record an agent joining or beating on a card.
 * Same agent joining again updates its run set without creating a self-conflict.
 * A second distinct agent enters the waiting queue in FIFO order.
 */
export function contendJoin(state, entry, now = 0) {
  const current = state && typeof state === 'object' ? state : createCardContention();
  const norm = normalizeEntry(entry, now);
  if (!norm) return current;

  if (!current.active) {
    return freezeState({
      active: {
        agentKey: norm.agentKey,
        name: norm.name,
        permission: norm.permission,
        startedAt: norm.startedAt,
        lastBeatAt: norm.lastBeatAt,
        runs: [norm.runKey],
      },
      waiting: [],
      generation: (current.generation || 0) + 1,
    });
  }

  if (current.active.agentKey === norm.agentKey) {
    return freezeState({
      active: mergeRun(current.active, norm),
      waiting: [...(current.waiting || [])],
      generation: current.generation || 1,
    });
  }

  const waiting = [...(current.waiting || [])];
  const idx = waiting.findIndex((item) => item.agentKey === norm.agentKey);
  if (idx >= 0) {
    waiting[idx] = mergeRun(waiting[idx], norm);
  } else {
    waiting.push({
      agentKey: norm.agentKey,
      name: norm.name,
      permission: norm.permission,
      startedAt: norm.startedAt,
      lastBeatAt: norm.lastBeatAt,
      runs: [norm.runKey],
    });
  }
  return freezeState({
    active: current.active,
    waiting,
    generation: current.generation || 1,
  });
}

function removeFromAgent(agent, matcher) {
  if (!agent) return null;
  if (typeof matcher === 'string') {
    if (agent.agentKey === matcher) return null;
    const runs = agent.runs.filter((key) => key !== matcher);
    return runs.length ? { ...agent, runs } : null;
  }
  if (!matcher || typeof matcher !== 'object') return agent;
  const targetAgent = cleanKey(matcher.agentKey || matcher.profileId || matcher.agentId || '');
  const targetRun = cleanKey(matcher.runKey || matcher.runId || matcher.taskKey || matcher.threadId || '');
  if (targetAgent && agent.agentKey === targetAgent && !targetRun) return null;
  if (targetRun && (!targetAgent || agent.agentKey === targetAgent)) {
    const runs = agent.runs.filter((key) => key !== targetRun);
    return runs.length ? { ...agent, runs } : null;
  }
  return agent;
}

/**
 * Remove an agent or one of its runs from the card.
 * If the active agent finishes, the first waiting agent immediately becomes active.
 */
export function contendLeave(state, matcher) {
  const current = state && typeof state === 'object' ? state : createCardContention();
  if (!current.active && (!current.waiting || current.waiting.length === 0)) return current;

  const nextActive = removeFromAgent(current.active, matcher);
  const nextWaiting = (current.waiting || []).map((item) => removeFromAgent(item, matcher)).filter(Boolean);

  if (nextActive) {
    return freezeState({
      active: nextActive,
      waiting: nextWaiting,
      generation: current.generation || 1,
    });
  }
  if (nextWaiting.length > 0) {
    const [promoted, ...rest] = nextWaiting;
    return freezeState({
      active: promoted,
      waiting: rest,
      generation: (current.generation || 0) + 1,
    });
  }
  return freezeState({
    active: null,
    waiting: [],
    generation: current.generation || 0,
  });
}

/** Reset a card's contention state to idle. */
export function contendClear(state) {
  const generation = Number.isInteger(state?.generation) ? state.generation : 0;
  return Object.freeze({ active: null, waiting: Object.freeze([]), generation });
}

/**
 * Declarative sync from a snapshot list of live participants on the same card.
 * Preserves the previous active holder when still present to avoid flicker; otherwise
 * prefers interact permission, then prior waiting order, then snapshot order.
 */
export function contendSyncParticipants(prevState, participants, now = 0) {
  const prev = prevState && typeof prevState === 'object' ? prevState : createCardContention();
  const list = Array.isArray(participants) ? participants : [];
  if (!list.length) return contendClear(prev);

  const byKey = new Map();
  for (const raw of list) {
    const norm = normalizeEntry(raw, now);
    if (!norm) continue;
    const existing = byKey.get(norm.agentKey);
    if (existing) {
      byKey.set(norm.agentKey, mergeRun(existing, norm));
    } else {
      byKey.set(norm.agentKey, {
        agentKey: norm.agentKey,
        name: norm.name,
        permission: norm.permission,
        startedAt: norm.startedAt,
        lastBeatAt: norm.lastBeatAt,
        runs: [norm.runKey],
      });
    }
  }
  if (byKey.size === 0) return contendClear(prev);

  const ordered = [];
  if (prev.active && byKey.has(prev.active.agentKey)) {
    const kept = byKey.get(prev.active.agentKey);
    ordered.push({ ...kept, startedAt: prev.active.startedAt });
    byKey.delete(prev.active.agentKey);
  }
  for (const item of prev.waiting || []) {
    if (!byKey.has(item.agentKey)) continue;
    const kept = byKey.get(item.agentKey);
    ordered.push({ ...kept, startedAt: item.startedAt });
    byKey.delete(item.agentKey);
  }
  const newcomers = [...byKey.values()];
  if (ordered.length === 0) {
    newcomers.sort((a, b) => Number(b.permission === 'interact') - Number(a.permission === 'interact'));
  }
  ordered.push(...newcomers);

  const [active, ...waiting] = ordered;
  const generation = prev.active?.agentKey === active.agentKey ? (prev.generation || 1) : (prev.generation || 0) + 1;
  return freezeState({ active, waiting, generation });
}

const HIDDEN_EMPTY_VIEW = Object.freeze({
  visible: false,
  conflict: false,
  activeAgent: null,
  waitingAgents: Object.freeze([]),
  waitingCount: 0,
  totalAgents: 0,
  badgeText: '',
  waitLine: '',
  ariaLabel: '',
  signature: '',
});

/**
 * Pure display view for a card's contention state (or raw participant array).
 * P5 strict: 0 or 1 agent always produces visible: false and empty copy.
 * 2+ distinct agents produce the conflict badge, concise Korean 1-line wait status,
 * and grammatically matched Korean aria-label.
 */
export function buildMultiAgentConflictView(stateOrParticipants) {
  const st = Array.isArray(stateOrParticipants)
    ? contendSyncParticipants(createCardContention(), stateOrParticipants)
    : (stateOrParticipants && typeof stateOrParticipants === 'object' ? stateOrParticipants : createCardContention());

  const active = st.active || null;
  const waiting = Array.isArray(st.waiting) ? st.waiting.filter((w) => w && w.agentKey !== active?.agentKey && cleanName(w.name)) : [];

  if (!active || !cleanName(active.name)) return HIDDEN_EMPTY_VIEW;

  const activeSummary = Object.freeze({ agentKey: active.agentKey, name: cleanName(active.name) });
  if (waiting.length === 0) {
    return Object.freeze({
      visible: false,
      conflict: false,
      activeAgent: activeSummary,
      waitingAgents: Object.freeze([]),
      waitingCount: 0,
      totalAgents: 1,
      badgeText: '',
      waitLine: '',
      ariaLabel: '',
      signature: '',
    });
  }

  const waitingSummaries = Object.freeze(waiting.map((item) => Object.freeze({ agentKey: item.agentKey, name: cleanName(item.name) })));
  const firstWaiting = waitingSummaries[0].name;
  const extraCount = waitingSummaries.length - 1;
  const badgeText = MULTI_AGENT_CONFLICT_TEXT.badge;
  const waitingLead = extraCount > 0 ? `${firstWaiting} 외 ${extraCount}명` : firstWaiting;
  const waitLine = `${waitingLead} ${MULTI_AGENT_CONFLICT_TEXT.waitingSuffix} · ${activeSummary.name} ${MULTI_AGENT_CONFLICT_TEXT.afterSuffix}`;

  const activeSubject = withSubjectParticle(activeSummary.name);
  const waitingSubject = extraCount > 0 ? `${firstWaiting} 외 ${extraCount}명이` : withSubjectParticle(firstWaiting);
  const ariaLabel = `${badgeText}: ${activeSubject} 작업 중이며 ${waitingSubject} 대기 중입니다. ${activeSummary.name} 작업이 끝나면 이어서 진행합니다.`;

  const signature = [
    activeSummary.agentKey,
    activeSummary.name,
    ...waitingSummaries.map((item) => `${item.agentKey}:${item.name}`),
  ].join('\u0000');

  return Object.freeze({
    visible: true,
    conflict: true,
    activeAgent: activeSummary,
    waitingAgents: waitingSummaries,
    waitingCount: waitingSummaries.length,
    totalAgents: 1 + waitingSummaries.length,
    badgeText,
    waitLine,
    ariaLabel,
    signature,
  });
}

/**
 * Dependency-injected DOM controller for multi-agent card contention indicators.
 * When isOn() is false: creates zero DOM nodes and drops any previously mounted node.
 * When isOn() is true: mounts/updates only when 2+ distinct agents contend on the same card (P5).
 */
export function createMultiAgentConflictController({ isOn, make, update } = {}) {
  const states = new Map(); // card -> contention state
  const nodes = new Map(); // card -> mounted status element

  const enabled = () => {
    try { return typeof isOn === 'function' && isOn() === true; } catch { return false; }
  };

  const findExisting = (card) => {
    try {
      return [...(card?.children || [])].find((child) => child?.classList?.contains?.(MULTI_AGENT_CONFLICT_CLASS)) || null;
    } catch {
      return null;
    }
  };

  const unmount = (card) => {
    if (!card) return false;
    let removed = false;
    const mounted = nodes.get(card);
    if (mounted) {
      try { mounted.remove(); } catch { /* gone */ }
      nodes.delete(card);
      removed = true;
    }
    const stray = findExisting(card);
    if (stray) {
      try { stray.remove(); } catch { /* gone */ }
      removed = true;
    }
    try {
      if (card.hasAttribute?.(MULTI_AGENT_CONFLICT_CARD_ATTR)) {
        card.removeAttribute(MULTI_AGENT_CONFLICT_CARD_ATTR);
      }
    } catch { /* ignore */ }
    return removed;
  };

  const pruneDisconnected = () => {
    for (const card of new Set([...states.keys(), ...nodes.keys()])) {
      if (card?.isConnected === false) {
        unmount(card);
        states.delete(card);
      }
    }
  };

  const renderCard = (card, nextState) => {
    if (!enabled()) {
      unmount(card);
      return HIDDEN_EMPTY_VIEW;
    }
    pruneDisconnected();
    if (!card || card.isConnected === false || typeof card.appendChild !== 'function') {
      unmount(card);
      states.delete(card);
      return HIDDEN_EMPTY_VIEW;
    }
    const view = buildMultiAgentConflictView(nextState);
    if (!view.visible) {
      unmount(card);
      return view;
    }
    const existing = nodes.get(card) || findExisting(card);
    if (existing && existing.getAttribute?.(MULTI_AGENT_CONFLICT_SIG_ATTR) === view.signature) {
      nodes.set(card, existing);
      if (card.getAttribute?.(MULTI_AGENT_CONFLICT_CARD_ATTR) !== 'conflict') {
        card.setAttribute?.(MULTI_AGENT_CONFLICT_CARD_ATTR, 'conflict');
      }
      return view;
    }
    if (existing && typeof update === 'function') {
      try {
        update(existing, view);
        existing.setAttribute?.('aria-label', view.ariaLabel);
        existing.setAttribute?.(MULTI_AGENT_CONFLICT_SIG_ATTR, view.signature);
        card.setAttribute?.(MULTI_AGENT_CONFLICT_CARD_ATTR, 'conflict');
        nodes.set(card, existing);
        return view;
      } catch { /* fall through to recreate */ }
    }
    if (typeof make !== 'function') return view;
    try {
      const elNode = make(view);
      if (!elNode || typeof elNode.setAttribute !== 'function') return view;
      if (!elNode.getAttribute?.('role')) elNode.setAttribute('role', 'status');
      if (!elNode.getAttribute?.('aria-live')) elNode.setAttribute('aria-live', 'polite');
      if (!elNode.getAttribute?.('aria-atomic')) elNode.setAttribute('aria-atomic', 'true');
      elNode.setAttribute('aria-label', view.ariaLabel);
      elNode.setAttribute(MULTI_AGENT_CONFLICT_SIG_ATTR, view.signature);
      if (typeof update === 'function') update(elNode, view);
      if (existing) {
        try { existing.remove(); } catch { /* gone */ }
      }
      card.appendChild(elNode);
      card.setAttribute?.(MULTI_AGENT_CONFLICT_CARD_ATTR, 'conflict');
      nodes.set(card, elNode);
    } catch { /* display only */ }
    return view;
  };

  return {
    join(card, entry, now = Date.now()) {
      if (!enabled() || !card) {
        if (card) unmount(card);
        return HIDDEN_EMPTY_VIEW;
      }
      const next = contendJoin(states.get(card) || createCardContention(), entry, now);
      states.set(card, next);
      return renderCard(card, next);
    },

    leave(card, matcher) {
      if (!card) return HIDDEN_EMPTY_VIEW;
      const prev = states.get(card);
      if (!prev) {
        unmount(card);
        return HIDDEN_EMPTY_VIEW;
      }
      const next = contendLeave(prev, matcher);
      if (!next.active && next.waiting.length === 0) states.delete(card);
      else states.set(card, next);
      return renderCard(card, next);
    },

    syncParticipants(card, participants, now = Date.now()) {
      if (!enabled() || !card) {
        if (card) unmount(card);
        return HIDDEN_EMPTY_VIEW;
      }
      const next = contendSyncParticipants(states.get(card) || createCardContention(), participants, now);
      if (!next.active && next.waiting.length === 0) states.delete(card);
      else states.set(card, next);
      return renderCard(card, next);
    },

    viewFor(card) {
      if (!enabled() || !card) return HIDDEN_EMPTY_VIEW;
      return buildMultiAgentConflictView(states.get(card) || createCardContention());
    },

    dropCard(card) {
      if (!card) return false;
      states.delete(card);
      return unmount(card);
    },

    clearAll() {
      for (const card of new Set([...states.keys(), ...nodes.keys()])) {
        unmount(card);
      }
      states.clear();
      nodes.clear();
    },

    dispose() {
      this.clearAll();
    },
  };
}
