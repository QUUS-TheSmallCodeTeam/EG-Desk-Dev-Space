// Round i (L65): Agents placed on a Board. Flag EGDESK_BOARD_AGENTS (default off). The Board is a place, and the place decides
// which Agents are there; one Agent can be on several Boards. Who owns an Agent (profile.owner) is separate from this.
// Pure rules only (no DOM, no storage): the surface calls these, then saves the body through its normal Board save path.
// Body shape (the data contract, checked by the Desk store): body.agenda.agents = [{ profileId, scope }], one entry per profileId.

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
  scopeLabels: Object.freeze({ board: '이 Board만', up: '상위까지', down: '하위까지', tree: '위아래 모두' }),
  scopeMenuTitle: '볼 수 있는 범위',
  remove: '이 Board에서 빼기',
  dragHint: 'Board 영역으로 끌어다 놓으면 그곳에 둡니다',
  railTitle: 'Agent 두기',
  stripLabel: 'Board에 있는 Agent',
  ownerLabel: '소유',
  ownerPlaceholder: '예: A사, 개인',
  ownerError: '소유는 한 줄, 40자 이하로 적어 주세요.',
  duplicate: '이미 이 Board에 있는 Agent입니다.',
  added: 'Agent를 Board에 두었습니다.',
  saveFailed: 'Agent를 Board에 두지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
});

const isProfileId = value => typeof value === 'string' && value.length > 0 && value.length <= 128;
const isScope = value => BOARD_AGENT_SCOPES.includes(value);

/** A valid, de-duplicated list: first entry of a profileId wins, a missing or unknown scope reads as 'board', junk is dropped. */
export function normalizeAgents(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || !isProfileId(item.profileId) || seen.has(item.profileId)) continue;
    seen.add(item.profileId);
    out.push({ profileId: item.profileId, scope: isScope(item.scope) ? item.scope : DEFAULT_SCOPE });
  }
  return out;
}

export function agentsOf(body) { return normalizeAgents(body?.agenda?.agents); }

// Every change returns { changed, body, reason }; the input body is never modified. A body without an agenda object is refused.
function withAgents(body, agents) {
  return { ...body, agenda: { ...body.agenda, agents } };
}
function refuse(body, reason) { return { changed: false, body, reason }; }
const hasAgenda = body => !!body && typeof body === 'object' && !!body.agenda && typeof body.agenda === 'object' && !Array.isArray(body.agenda);

export function addAgent(body, profileId, scope = DEFAULT_SCOPE) {
  if (!hasAgenda(body) || !isProfileId(profileId) || !isScope(scope)) return refuse(body, 'invalid');
  const agents = agentsOf(body);
  if (agents.some(item => item.profileId === profileId)) return refuse(body, 'duplicate');
  return { changed: true, body: withAgents(body, [...agents, { profileId, scope }]), reason: 'added' };
}

export function setAgentScope(body, profileId, scope) {
  if (!hasAgenda(body) || !isScope(scope)) return refuse(body, 'invalid');
  const agents = agentsOf(body);
  const found = agents.find(item => item.profileId === profileId);
  if (!found) return refuse(body, 'missing');
  if (found.scope === scope) return refuse(body, 'same');
  return { changed: true, body: withAgents(body, agents.map(item => item.profileId === profileId ? { profileId, scope } : item)), reason: 'scope' };
}

export function removeAgent(body, profileId) {
  if (!hasAgenda(body)) return refuse(body, 'invalid');
  const agents = agentsOf(body);
  if (!agents.some(item => item.profileId === profileId)) return refuse(body, 'missing');
  return { changed: true, body: withAgents(body, agents.filter(item => item.profileId !== profileId)), reason: 'removed' };
}

/**
 * Which Board region a drop point is in. regions: [{ id, boardId, x, y, width, height }] in the same coordinates as point.
 * The smallest region containing the point wins (a child region drawn inside its parent is the one meant); a tie keeps the later one
 * (drawn on top). Returns the region or null.
 */
export function regionAtPoint(point, regions) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Array.isArray(regions)) return null;
  let best = null, bestArea = Infinity;
  for (const region of regions) {
    if (!region || ![region.x, region.y, region.width, region.height].every(Number.isFinite) || region.width <= 0 || region.height <= 0) continue;
    if (point.x < region.x || point.x > region.x + region.width || point.y < region.y || point.y > region.y + region.height) continue;
    const area = region.width * region.height;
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
  const first = Array.from(String(name || '').trim())[0];
  return first ? first.toLocaleUpperCase() : '?';
}
