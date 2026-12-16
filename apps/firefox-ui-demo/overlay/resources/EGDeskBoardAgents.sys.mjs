// Round i (L65): Agents placed on a Board. Flag EGDESK_BOARD_AGENTS (default off). The Board is a place, and the place decides
// which Agents are there; one Agent can be on several Boards. Who owns an Agent (profile.owner) is separate from this.
// Pure rules only (no DOM, no storage): the surface calls these, then saves the body through its normal Board save path.
// Body shape (the data contract, checked by the Desk store): body.agenda.agents = [{ profileId, scope }], one entry per profileId.

import { boundBoardId, boardThreadForBoard } from './EGDeskBoardThread.sys.mjs';

// The flag reaches the screen the way the Browser procedures flag does: the bridge lists capabilities.boardAgents = true
// while EGDESK_BOARD_AGENTS=on. An older bridge, or the flag off, never lists it.
export const BOARD_AGENTS_FLAG = 'EGDESK_BOARD_AGENTS';
export function boardAgentsEnabled(bridgeState) { return bridgeState?.capabilities?.boardAgents === true; }

// How far an Agent on a Board may see (the Agent's permission setting decides; the code never picks for it).
export const BOARD_AGENT_SCOPES = Object.freeze(['board', 'up', 'down', 'tree']);
export const DEFAULT_SCOPE = 'board';
export const BOARD_AGENT_DRAG_TYPE = 'application/x-egdesk-board-agent';

// New words people see (not approved yet): all of them live here, so the final report can list them.
export const BOARD_AGENT_TEXT = Object.freeze({
  scopeLabels: Object.freeze({ board: '이 보드만', up: '상위까지', down: '하위까지', tree: '위아래 모두' }),
  scopeMenuTitle: '볼 수 있는 범위',
  remove: '이 보드에서 빼기',
  dragHint: '보드 영역으로 끌어다 놓으면 그곳에 둡니다',
  railTitle: 'Agent 두기',
  stripLabel: '보드에 있는 Agent',
  ownerLabel: '소유',
  ownerPlaceholder: '예: A사, 개인',
  ownerError: '소유는 한 줄, 40자 이하로 적어 주세요.',
  duplicate: '이미 이 보드에 있는 Agent입니다.',
  added: 'Agent를 보드에 두었습니다.',
  saveFailed: 'Agent를 보드에 두지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
});

const FORBIDDEN_AGENT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_AGENT_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const isProfileId = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !!value.trim()
  && !FORBIDDEN_AGENT_KEYS.has(value) && !UNSAFE_AGENT_CHARS.test(value) && !LONE_SURROGATE.test(value);
const normKey = value => (typeof value === 'string' ? value.normalize('NFC') : null);
const sameId = (a, b) => typeof a === 'string' && typeof b === 'string' && a.normalize('NFC') === b.normalize('NFC');
const isScope = value => BOARD_AGENT_SCOPES.includes(value);

/** A valid, de-duplicated list: first entry of a profileId wins, a missing or unknown scope reads as 'board', junk is dropped. */
export function normalizeAgents(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    let pid, scope;
    try {
      if (!item || typeof item !== 'object') continue;
      pid = item.profileId;
      scope = item.scope;
    } catch { continue; }
    if (!isProfileId(pid)) continue;
    const key = normKey(pid);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ profileId: pid, scope: isScope(scope) ? scope : DEFAULT_SCOPE });
  }
  return out;
}

export function agentsOf(body) {
  try { return normalizeAgents(body?.agenda?.agents); } catch { return []; }
}

// Every change returns { changed, body, reason }; the input body is never modified. A body without an agenda object is refused.
function withAgents(body, agents) {
  return { ...body, agenda: { ...body.agenda, agents } };
}
function refuse(body, reason) { return { changed: false, body, reason }; }
const hasAgenda = body => {
  try { return !!body && typeof body === 'object' && !Array.isArray(body) && !!body.agenda && typeof body.agenda === 'object' && !Array.isArray(body.agenda); }
  catch { return false; }
};

export function addAgent(body, profileId, scope = DEFAULT_SCOPE) {
  if (!hasAgenda(body) || !isProfileId(profileId) || !isScope(scope)) return refuse(body, 'invalid');
  const agents = agentsOf(body);
  if (agents.some(item => sameId(item.profileId, profileId))) return refuse(body, 'duplicate');
  return { changed: true, body: withAgents(body, [...agents, { profileId, scope }]), reason: 'added' };
}

export function setAgentScope(body, profileId, scope) {
  if (!hasAgenda(body) || !isProfileId(profileId) || !isScope(scope)) return refuse(body, 'invalid');
  const agents = agentsOf(body);
  const found = agents.find(item => sameId(item.profileId, profileId));
  if (!found) return refuse(body, 'missing');
  if (found.scope === scope) return refuse(body, 'same');
  return { changed: true, body: withAgents(body, agents.map(item => sameId(item.profileId, profileId) ? { profileId: item.profileId, scope } : item)), reason: 'scope' };
}

export function removeAgent(body, profileId) {
  if (!hasAgenda(body) || !isProfileId(profileId)) return refuse(body, 'invalid');
  const agents = agentsOf(body);
  if (!agents.some(item => sameId(item.profileId, profileId))) return refuse(body, 'missing');
  return { changed: true, body: withAgents(body, agents.filter(item => !sameId(item.profileId, profileId))), reason: 'removed' };
}

/**
 * Which Board region a drop point is in. regions: [{ id, boardId, x, y, width, height }] in the same coordinates as point.
 * The smallest region containing the point wins (a child region drawn inside its parent is the one meant); a tie keeps the later one
 * (drawn on top). Returns the region or null.
 */
export function regionAtPoint(point, regions) {
  let px, py;
  try {
    if (!point || !Array.isArray(regions)) return null;
    px = point.x; py = point.y;
  } catch { return null; }
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  let best = null, bestArea = Infinity;
  for (const region of regions) {
    let rx, ry, rw, rh;
    try {
      if (!region || typeof region !== 'object') continue;
      rx = region.x; ry = region.y; rw = region.width; rh = region.height;
    } catch { continue; }
    if (![rx, ry, rw, rh].every(Number.isFinite) || rw <= 0 || rh <= 0) continue;
    if (px < rx || px > rx + rw || py < ry || py > ry + rh) continue;
    const area = rw * rh;
    if (area <= bestArea) { best = region; bestArea = area; }
  }
  return best;
}

/** The drag payload for one Agent, or the profile id read back from a drop (null when it is not ours). */
export function dragPayload(profileId) { return JSON.stringify({ kind: 'egdesk-board-agent', profileId }); }
export function readDragPayload(text) {
  try {
    const value = JSON.parse(text);
    return value?.kind === 'egdesk-board-agent' && isProfileId(value.profileId) ? value.profileId : null;
  } catch { return null; }
}

/** First-letter circle text for an Agent with no avatar of its own. */
export function agentInitial(name) {
  const cleaned = String(name || '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\uD800-\uDFFF]/gu, '')
    .trim();
  const first = Array.from(cleaned)[0];
  return first ? first.toLocaleUpperCase() : '?';
}

/**
 * Philosophy #9 (Agent Personhood > Board Place):
 * Resolve a Board's lead Agent from its saved `agenda.agents` list or explicit `leadAgentId`.
 */
export function resolveBoardLeadAgent(board) {
  if (!board || typeof board !== 'object') return null;
  try {
    const rawExplicit = typeof board.leadAgentId === 'string' && board.leadAgentId.trim()
      ? board.leadAgentId.trim()
      : (typeof board.agenda?.leadAgentId === 'string' && board.agenda.leadAgentId.trim()
        ? board.agenda.leadAgentId.trim()
        : null);
    const explicit = rawExplicit && isProfileId(rawExplicit) ? rawExplicit : null;
    const list = board.source && typeof board.source === 'object' && board.source.agenda ? agentsOf(board.source) : agentsOf(board);
    if (explicit) {
      const matched = list.find(item => sameId(item.profileId, explicit));
      return { profileId: explicit, scope: matched?.scope || DEFAULT_SCOPE };
    }
    return list.length > 0 ? { profileId: list[0].profileId, scope: list[0].scope } : null;
  } catch { return null; }
}

function boardIdentity(board) {
  if (!board || typeof board !== 'object') return null;
  try {
    for (const candidate of [board.boardId, board.id, board.agenda?.id]) {
      if (typeof candidate === 'string' && candidate.trim() && !FORBIDDEN_AGENT_KEYS.has(candidate) && !UNSAFE_AGENT_CHARS.test(candidate)) {
        return candidate;
      }
    }
  } catch {}
  return null;
}

/**
 * Philosophy #9 (Board-Switch Agent Unity & Cross-Agent POV Isolation):
 * - Same lead Agent across Board A -> Board B: keep Side-Space chat & memory unified.
 * - Different lead Agent on Board B: retain Board A's thread on A and switch to Board B's Agent POV/ACL without cross-board peeking.
 * - Target Board with no assigned Agent: keep personal DM Agent intact; detach any board-scoped thread belonging to a different board.
 */
export function resolveBoardSwitchAgentContinuity(options = {}) {
  const {
    fromBoard = null,
    toBoard = null,
    currentAgentId = null,
    currentThreadScope = 'dm',
  } = options && typeof options === 'object' ? options : {};
  const fromLead = resolveBoardLeadAgent(fromBoard);
  const toLead = resolveBoardLeadAgent(toBoard);
  const fromId = boardIdentity(fromBoard);
  const toId = boardIdentity(toBoard);
  const cleanCurrentAgent = typeof currentAgentId === 'string' && isProfileId(currentAgentId.trim()) ? currentAgentId.trim() : null;
  const effectiveFromAgent = fromLead?.profileId || cleanCurrentAgent;
  const boardChanged = Boolean(fromId && !sameId(fromId, toId));

  if (toLead?.profileId) {
    if (effectiveFromAgent && sameId(effectiveFromAgent, toLead.profileId)) {
      return {
        continuity: 'unified-agent',
        activeAgentId: toLead.profileId,
        aclBoardScope: toLead.scope,
        fromBoardId: fromId,
        toBoardId: toId,
        keepSideSpaceChat: true,
        keepMemoryScope: true,
        isolatePreviousBoardThread: false,
        previousBoardThreadRetainedOn: null,
        crossBoardPeekBlocked: false,
        notice: '같은 에이전트가 대화를 이어갑니다.',
      };
    }
    return {
      continuity: 'switch-agent-pov',
      activeAgentId: toLead.profileId,
      aclBoardScope: toLead.scope,
      fromBoardId: fromId,
      toBoardId: toId,
      keepSideSpaceChat: false,
      keepMemoryScope: false,
      isolatePreviousBoardThread: boardChanged,
      previousBoardThreadRetainedOn: boardChanged ? fromId : null,
      crossBoardPeekBlocked: true,
      notice: '이 보드의 담당 에이전트 시점으로 전환했습니다.',
    };
  }

  const detachOldBoardThread = currentThreadScope === 'board' && boardChanged;
  return {
    continuity: detachOldBoardThread ? 'detach-board-thread' : 'keep-personal-agent',
    activeAgentId: effectiveFromAgent,
    aclBoardScope: DEFAULT_SCOPE,
    fromBoardId: fromId,
    toBoardId: toId,
    keepSideSpaceChat: !detachOldBoardThread,
    keepMemoryScope: !detachOldBoardThread,
    isolatePreviousBoardThread: detachOldBoardThread,
    previousBoardThreadRetainedOn: detachOldBoardThread ? fromId : null,
    crossBoardPeekBlocked: detachOldBoardThread,
    notice: detachOldBoardThread ? '이전 보드 스레드는 해당 보드에 그대로 두었습니다.' : '',
  };
}

// A saved group uses boundBoardId, including an explicit null after unbinding.
// Only older rooms without that field use the legacy boardId.
export function threadBoardId(thread) {
  try {
    return thread?.type === 'group' && Object.hasOwn(thread, 'boundBoardId')
      ? boundBoardId(thread) : thread?.boardId || null;
  } catch { return null; }
}

/**
 * Philosophy #9 concrete Side-Space thread transition planner:
 * - Same Agent across Board A -> B keeps active Side-Space thread unified.
 * - Different lead Agent or board-bound thread leaving Board A switches to Board B's
 *   thread / lead-Agent thread, or isolates back to a personal DM so Board A's thread
 *   never peeks into Board B.
 */
export function planBoardSwitchThreadTransition(options = {}) {
  const {
    continuity = null,
    threads = [],
    activeThreadId = null,
    toBoardId = null,
    fromBoardId = null,
    boardThreadBindUi = false,
  } = options && typeof options === 'object' ? options : {};
  const safeThreads = Array.isArray(threads) ? threads.filter((t) => {
    try { return !!t && typeof t === 'object' && !t.archived; } catch { return false; }
  }) : [];
  const activeThread = safeThreads.find((t) => { try { return t.id === activeThreadId; } catch { return false; } }) || null;
  if (!continuity || continuity.keepSideSpaceChat === true) {
    return {
      action: 'keep-unified',
      targetThreadId: activeThread?.id || activeThreadId || null,
      shouldSwitch: false,
    };
  }
  if (continuity.isolatePreviousBoardThread !== true) {
    return {
      action: 'metadata-only',
      targetThreadId: activeThread?.id || null,
      shouldSwitch: false,
    };
  }
  if (boardThreadBindUi === true && toBoardId) {
    const boardBound = boardThreadForBoard(safeThreads, toBoardId)
      || safeThreads.find((t) => {
        try { return (t.type === 'group' || t.type === 'board') && sameId(threadBoardId(t), toBoardId); }
        catch { return false; }
      });
    if (boardBound) {
      return {
        action: 'switched-to-board-thread',
        targetThreadId: boardBound.id,
        shouldSwitch: boardBound.id !== activeThread?.id,
      };
    }
  }
  if (continuity.activeAgentId && continuity.continuity !== 'detach-board-thread') {
    const agentMatch = safeThreads.find((t) => {
      try {
        return sameId(t.agentProfileId, continuity.activeAgentId)
          && t.type === 'dm' && !threadBoardId(t);
      } catch { return false; }
    });
    if (agentMatch) {
      return {
        action: 'switched-to-board-agent',
        targetThreadId: agentMatch.id,
        shouldSwitch: agentMatch.id !== activeThread?.id,
      };
    }
  }
  const activeBoardId = threadBoardId(activeThread);
  if (activeBoardId && (sameId(activeBoardId, fromBoardId) || (toBoardId && !sameId(activeBoardId, toBoardId)))) {
    const personalDm = safeThreads.find((t) => { try { return t.type === 'dm' && !threadBoardId(t); } catch { return false; } });
    if (personalDm) {
      return {
        action: 'isolated-to-dm',
        targetThreadId: personalDm.id,
        shouldSwitch: personalDm.id !== activeThread.id,
      };
    }
    return {
      action: 'detach-board-thread',
      targetThreadId: null,
      shouldSwitch: false,
      clearActiveBoardThread: true,
    };
  }
  return {
    action: 'metadata-only',
    targetThreadId: activeThread?.id || null,
    shouldSwitch: false,
  };
}
