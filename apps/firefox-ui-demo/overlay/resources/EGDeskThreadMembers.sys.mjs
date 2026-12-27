// CHAT-10: who is in a Board Thread, as the member row draws it. A member is
// still keyed by its name in thread.participants (rooms saved earlier read as
// they are); an invited Agent adds thread.participantAgents[name] =
// { profileId, avatar } — profileId null for the plain Codex. Pure display
// models and thread fields: no DOM, no fetch. Inviting starts no run.
import { agentWorkingView, displayProfileAvatar, isProfileId, isRunBusy, profileRunnable } from './EGDeskChatState.sys.mjs';
import { boardEngineLabel, boardMemberEngineId, boardMemberState } from './EGDeskBoardThread.sys.mjs';

export const BASE_AGENT_NAME = 'Codex';
const ENGINE_NAMES = new Set([BASE_AGENT_NAME, 'Claude', 'Antigravity']);
const SELF_NAME = '나';
const MAX_THREAD_MEMBERS = 200;
const ROLE_LABELS = Object.freeze({ owner: '소유자', admin: '관리자', member: '멤버' });
const FORBIDDEN_MEMBER_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value, maxLen = 120) => (typeof value === 'string'
  ? value.toWellFormed().normalize('NFC').replace(UNSAFE_TEXT_RE, '').trim().slice(0, maxLen).toWellFormed().trim()
  : '');
const safeInviteName = value => {
  const cleaned = text(value);
  return cleaned && !FORBIDDEN_MEMBER_NAMES.has(cleaned) ? cleaned : '';
};
const own = (object, key) => isPlainObject(object) && Object.prototype.hasOwnProperty.call(object, key);
const lookupOwn = (object, name) => {
  if (!isPlainObject(object)) return undefined;
  if (own(object, name)) return object[name];
  for (const key of Object.keys(object)) {
    if (text(key) === name) return object[key];
  }
  return undefined;
};
const namesOf = thread => {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(thread?.participants) ? thread.participants : []) {
    const name = text(raw);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= MAX_THREAD_MEMBERS) break;
  }
  return out;
};
const cleanRoles = (rawRoles, activeNames, extraName = null, extraRole = null) => {
  const roles = {};
  const allowed = new Set(activeNames);
  if (isPlainObject(rawRoles)) {
    for (const [rawKey, rawVal] of Object.entries(rawRoles)) {
      const key = text(rawKey);
      if (!key || !allowed.has(key) || !own(ROLE_LABELS, rawVal)) continue;
      Object.defineProperty(roles, key, { value: rawVal, enumerable: true, writable: true, configurable: true });
    }
  }
  if (extraName && own(ROLE_LABELS, extraRole)) {
    Object.defineProperty(roles, extraName, { value: extraRole, enumerable: true, writable: true, configurable: true });
  }
  return roles;
};

/** The Agent links of the members still in the room: { name: { profileId, avatar } }. */
export function memberAgentLinks(thread) {
  const saved = isPlainObject(thread?.participantAgents) ? thread.participantAgents : {};
  const links = {};
  for (const name of namesOf(thread)) {
    if (!own(saved, name) || !saved[name] || typeof saved[name] !== 'object') {
      const entry = lookupOwn(saved, name);
      if (!entry || typeof entry !== 'object') continue;
      Object.defineProperty(links, name, {
        value: { profileId: isProfileId(entry.profileId) ? entry.profileId : null, avatar: displayProfileAvatar(entry.avatar) },
        enumerable: true,
        writable: true,
        configurable: true,
      });
      continue;
    }
    Object.defineProperty(links, name, {
      value: { profileId: isProfileId(saved[name].profileId) ? saved[name].profileId : null, avatar: displayProfileAvatar(saved[name].avatar) },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return links;
}

/**
 * The '초대' list of a Board Thread: the room's own engine (`baseName`; another
 * one never answers in it) and every saved Agent that can answer now, minus whoever is already in the room (by Agent, or by an
 * earlier name-only member holding that name). `note` says why the list is
 * short; 'Agent 만들기' is always offered.
 */
export function inviteMenuView(thread, options = {}) {
  const { profiles = [], catalogStatus = 'ready', selfName = SELF_NAME, baseName = BASE_AGENT_NAME } = isPlainObject(options) ? options : {};
  const engine = ENGINE_NAMES.has(baseName) ? baseName : BASE_AGENT_NAME;
  const self = text(selfName) || SELF_NAME;
  const base = { choices: [], note: null, createLabel: 'Agent 만들기' };
  if (thread?.type !== 'group') return base;
  const names = new Set(namesOf(thread));
  const links = memberAgentLinks(thread);
  const joined = new Set(Object.values(links).map(link => link.profileId).filter(Boolean));
  const saved = catalogStatus === 'ready' ? (Array.isArray(profiles) ? profiles : []).filter(profileRunnable) : [];
  const choices = [];
  if (names.size < MAX_THREAD_MEMBERS && !names.has(engine) && engine !== self) {
    choices.push({ key: engine.toLowerCase(), profileId: null, name: engine, role: `기본 ${engine}`, avatar: null });
  }
  if (names.size < MAX_THREAD_MEMBERS) {
    for (const profile of saved) {
      const name = safeInviteName(profile?.name);
      if (!name || name === self || name === BASE_AGENT_NAME || name === engine || !isProfileId(profile?.id)) continue;
      if (joined.has(profile.id) || names.has(name) || choices.some(choice => choice.name === name)) continue;
      choices.push({ key: `agent:${profile.id}`, profileId: profile.id, name, role: text(profile.role), avatar: displayProfileAvatar(profile.avatar) });
      if (choices.length >= MAX_THREAD_MEMBERS) break;
    }
  }
  const note = catalogStatus === 'loading' || catalogStatus === 'idle' ? 'Agent 목록을 불러오는 중입니다.'
    : catalogStatus !== 'ready' ? 'Agent 목록을 불러오지 못했습니다.'
      : saved.length === 0 ? '아직 만든 Agent가 없습니다.'
        : choices.length === 0 ? '초대할 수 있는 Agent가 모두 참여 중입니다.' : null;
  return { ...base, choices, note };
}

/** Thread fields after inviting `choice` (from inviteMenuView), or null when nothing changes. */
export function invitedThreadFields(thread, choice, options = {}) {
  const { selfName = SELF_NAME } = isPlainObject(options) ? options : {};
  const self = text(selfName) || SELF_NAME;
  if (thread?.type !== 'group' || !isPlainObject(choice)) return null;
  const name = safeInviteName(choice.name);
  const profileId = choice.profileId === null || choice.profileId === undefined ? null : choice.profileId;
  if (!name || name === self || (profileId !== null && !isProfileId(profileId))) return null;
  if (profileId === null && !ENGINE_NAMES.has(name)) return null;
  const names = namesOf(thread);
  if (names.length >= MAX_THREAD_MEMBERS) return null;
  const links = memberAgentLinks(thread);
  if (names.includes(name) || (profileId && Object.values(links).some(link => link.profileId === profileId))) return null;
  const participants = [...names, name];
  const participantAgents = { ...links };
  Object.defineProperty(participantAgents, name, {
    value: { profileId, avatar: displayProfileAvatar(choice.avatar) },
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return {
    participants,
    participantRoles: cleanRoles(thread.participantRoles, participants, name, 'member'),
    participantAgents,
  };
}

/** Thread fields after `name` leaves, or null when it cannot (the person, a stranger, or the last two). */
export function removedThreadFields(thread, rawName, options = {}) {
  const { selfName = SELF_NAME } = isPlainObject(options) ? options : {};
  const self = text(selfName) || SELF_NAME;
  const name = text(rawName);
  if (thread?.type !== 'group' || !name || name === self) return null;
  const names = namesOf(thread);
  if (!names.includes(name) || names.length - 1 < 2) return null;
  const participants = names.filter(member => member !== name);
  const participantRoles = cleanRoles(thread.participantRoles, participants);
  const participantAgents = memberAgentLinks({ ...thread, participants });
  return { participants, participantRoles, participantAgents };
}

// The last run that Agent spoke as in this room; a run without a captured
// author is the room Agent's. Only what the run itself says is shown.
function memberStatus(runs, labels, { roomAgentName, connected }) {
  const run = (Array.isArray(runs) ? runs : []).findLast((candidate) => {
    const author = text(candidate?.authorName) || roomAgentName;
    return !!candidate && labels.includes(author);
  });
  if (!run) return null;
  if (isRunBusy(run)) {
    const working = agentWorkingView(run, { connected });
    if (!working) return null;
    if (working.state === 'approval') return { kind: 'waiting', label: '승인 대기' };
    if (working.state === 'question') return { kind: 'waiting', label: '답변 대기' };
    if (working.state === 'stopping') return { kind: 'active', label: '중지하는 중' };
    return { kind: 'active', label: '작업 중' };
  }
  if (run.status === 'failed') return { kind: 'blocked', label: '막힘' };
  if (run.status === 'completed') return { kind: 'done', label: '완료' };
  return null;
}

/**
 * The member chips of a Board Thread: face (the saved Agent's, else the one
 * captured at invite, else the name's letter), name, role, and a status only
 * when a run of that Agent in this room says so: first a run the bridge
 * attributed to that Agent (run.board) or the last Board send's outcome for
 * it (thread.boardRoutes: '차례 대기' when deferred, '막힘' when refused), else
 * the last run it spoke as. `more` counts the members past `limit`.
 * boardMultiCollab (EGDESK_BOARD_MULTI_COLLAB): each chip also says the engine that
 * Agent answers with (engineId, engineLabel; null for the person and an earlier name).
 */
export function memberChipViews(thread, options = {}) {
  const { profiles = [], runs = [], roomAgentName = BASE_AGENT_NAME, connected = true, selfName = SELF_NAME, limit = 4, boardMultiCollab = false, engineId: roomEngineId = null } =
    isPlainObject(options) ? options : {};
  const selfNameClean = text(selfName) || SELF_NAME;
  if (thread?.type !== 'group') return { chips: [], more: 0 };
  const names = namesOf(thread);
  const max = limit === Number.POSITIVE_INFINITY ? names.length : (Number.isInteger(limit) && limit >= 0 ? limit : 4);
  const links = memberAgentLinks(thread);
  const catalog = Array.isArray(profiles) ? profiles : [];
  const routes = isPlainObject(thread.boardRoutes) ? thread.boardRoutes : {};
  const chips = names.slice(0, max).map((name) => {
    const self = name === selfNameClean;
    const link = own(links, name) ? links[name] : null;
    const profile = link?.profileId ? catalog.find(row => row?.id === link.profileId) || null : null;
    const label = text(profile?.name) || name;
    const given = lookupOwn(thread.participantRoles, name);
    const role = own(ROLE_LABELS, given) && (self || given !== 'owner') ? given : self ? 'owner' : 'member';
    const boardStatus = self || !link?.profileId ? null : boardMemberState(link.profileId, {
      runs, routes, connectedRunView: run => agentWorkingView(run, { connected }) });
    const status = self ? null : boardStatus || memberStatus(runs, label === name ? [name] : [name, label], { roomAgentName: text(roomAgentName) || BASE_AGENT_NAME, connected });
    const manageable = !self;
    const engineId = boardMultiCollab !== true || self ? null : link?.profileId ? boardMemberEngineId(thread, link.profileId, { profiles: catalog, engine: roomEngineId })
      : ENGINE_NAMES.has(name) ? name.toLowerCase() : null;
    const engineLabel = boardEngineLabel(engineId);
    return {
      name, label, self, role, roleLabel: ROLE_LABELS[role], manageable,
      profileId: link?.profileId || null,
      avatar: displayProfileAvatar(profile?.avatar) || link?.avatar || null,
      status,
      ...(boardMultiCollab === true && { engineId, engineLabel }),
      title: [label, ROLE_LABELS[role], engineLabel, status?.label, manageable ? '멤버 관리' : null].filter(Boolean).join(' · '),
    };
  });
  return { chips, more: Math.max(0, names.length - max) };
}

/**
 * CHAT-10: the member row in the floating Chat's head. The Agents only (the
 * person is always there): up to `limit` faces with their status dots, how
 * many more, and one line naming who is working, waiting, blocked or done.
 * The full chips, roles and '초대' stay in the Chat window's member row.
 */
export function hudMemberRowView(thread, rawOptions = {}) {
  const { limit = 5, ...options } = isPlainObject(rawOptions) ? rawOptions : {};
  const selfName = text(options.selfName) || SELF_NAME;
  const { chips } = memberChipViews(thread, { ...options, selfName, limit: Number.POSITIVE_INFINITY });
  const agents = chips.filter(chip => !chip.self);
  if (!agents.length) return null;
  const max = Number.isInteger(limit) && limit >= 1 ? limit : 5;
  const faces = agents.slice(0, max);
  const summary = agents.filter(chip => chip.status).map(chip => `${chip.label} ${chip.status.label}`).join(' · ');
  return { faces, more: agents.length - faces.length, summary: summary || null, label: `참여 Agent ${agents.length}명` };
}
