// Unified chronological talk stream for an Agent across its rooms (flag EGDESK_AGENT_PROJECTS, design 4.1 & 3.3).
// Pure grouping, turn pairing, boundary markers, and reply project tag rules: no DOM, no storage, no browser globals.
// Rooms and messages are never moved, merged in storage, or mutated; stitching exists only for display.
import { dayDivider, dayLabel } from './EGDeskChatHistoryView.sys.mjs';
import { agentIdOf } from './EGDeskAgentChatList.sys.mjs';

export const AGENT_TALK_STREAM_TEXT = Object.freeze({
  roomBoundary: '이전 대화 내용은 자동으로 옮겨지지 않습니다',
  projectBoundary: '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다',
  loadOlder: '지난 대화 더 보기',
  loadNewer: '이후 대화 더 보기',
  loadingOlder: '불러오는 중…',
  reaskTitle: '어느 프로젝트 일로 보낼까요?',
  reaskAction: title => `${title} · 다른 프로젝트에서 다시 묻기`,
  reaskHint: '먼저 나온 답은 남고, 고른 프로젝트에서 같은 말을 다시 묻습니다.',
  changedFilesNote: files => `먼저 바뀐 파일은 그대로 남습니다: ${files.join(', ')}`,
  separatedForked: '분기됨',
  separatedStateless: '일회성',
});

const together = value => String(value ?? '').normalize('NFC');
const cleanTitle = value => together(value).replace(/\s+/g, ' ').trim();

/** 'stateless' for one-time rooms, 'forked' for branched rooms, null for ordinary rooms. */
export function separatedKind(thread) {
  if (!thread || typeof thread !== 'object') return null;
  if (thread.stateless === true || thread.startStateless === true) return 'stateless';
  if (thread.forkedFrom && (typeof thread.forkedFrom === 'string' || typeof thread.forkedFrom === 'object')) return 'forked';
  return null;
}

/** True for rooms kept out of the unified stream (branched or started without record). */
export function isSeparatedRoom(thread) {
  return separatedKind(thread) !== null;
}

/** The partner of every 1:1 talk without an Agent. Codex, Claude and Antigravity are one partner here, as they are one row in the list. */
export const DIRECT_TALK = 'direct:';

/** Who a 1:1 talk is with: its Agent, or DIRECT_TALK. null for a room of several. */
export function talkPartnerOf(thread) {
  if (!thread || typeof thread !== 'object' || thread.type === 'group') return null;
  return agentIdOf(thread) || DIRECT_TALK;
}

/** True when `thread` is an ordinary 1:1 room with `agentId` (an Agent, or DIRECT_TALK) that joins the unified stream. */
export function isStreamRoom(thread, agentId) {
  return Boolean(agentId && talkPartnerOf(thread) === agentId && !isSeparatedRoom(thread));
}

/** True when two threads are ordinary 1:1 stream rooms with the same partner. */
export function sameAgentStream(threadA, threadB) {
  const id = talkPartnerOf(threadA);
  return Boolean(id && isStreamRoom(threadA, id) && isStreamRoom(threadB, id));
}

/** Timestamp of the latest dated message in a room, else updatedAt / createdAt. */
export function roomLastTime(thread) {
  const msgs = Array.isArray(thread?.messages) ? thread.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (Number.isFinite(msgs[i]?.createdAt) && msgs[i].createdAt > 0) return msgs[i].createdAt;
  }
  return (Number.isFinite(thread?.updatedAt) && thread.updatedAt > 0 ? thread.updatedAt : null)
    ?? (Number.isFinite(thread?.createdAt) && thread.createdAt > 0 ? thread.createdAt : 0);
}

/** Timestamp of the earliest dated message in a room, else createdAt / updatedAt. */
export function roomFirstTime(thread) {
  const msgs = Array.isArray(thread?.messages) ? thread.messages : [];
  for (let i = 0; i < msgs.length; i += 1) {
    if (Number.isFinite(msgs[i]?.createdAt) && msgs[i].createdAt > 0) return msgs[i].createdAt;
  }
  return (Number.isFinite(thread?.createdAt) && thread.createdAt > 0 ? thread.createdAt : null)
    ?? (Number.isFinite(thread?.updatedAt) && thread.updatedAt > 0 ? thread.updatedAt : 0);
}

const byOldestRoom = (a, b) => roomLastTime(a) - roomLastTime(b)
  || (a.createdAt || 0) - (b.createdAt || 0)
  || String(a.id || '').localeCompare(String(b.id || ''));

const wordsIn = room => (Array.isArray(room?.messages) ? room.messages.length : 0);
/** A sheet nothing was said on yet: no words, and none that are only not read. */
const isBlankSheet = room => !wordsIn(room) && !room.localConversationId && !room.conversationId;

/**
 * All ordinary 1:1 rooms of `agentId` eligible for the unified stream, ordered oldest -> newest.
 * Keeps `activeThreadId` even when empty; skips other unsaid/empty rooms.
 * The open room stands last while it is a blank sheet, however long ago it was made: what is said on it is said now.
 */
export function streamRoomsForAgent(threads = [], agentId, { activeThreadId = null, unsaid = () => false } = {}) {
  if (!agentId || !Array.isArray(threads)) return [];
  return threads
    .filter(room => isStreamRoom(room, agentId)
      && (room.id === activeThreadId || !unsaid(room) || (Array.isArray(room.messages) && room.messages.length > 0)))
    .sort((a, b) => Number(a.id === activeThreadId && isBlankSheet(a)) - Number(b.id === activeThreadId && isBlankSheet(b)) || byOldestRoom(a, b));
}

/**
 * Other talks with the same Agent for '지난 대화'.
 * When `splitSeparated` is true (flag EGDESK_AGENT_PROJECTS), ordinary talks come first (newest -> oldest)
 * and forked / stateless talks always stand at the very bottom (newest -> oldest).
 */
export function pastTalksForAgent(thread, threads = [], { unsaid = () => false, splitSeparated = false } = {}) {
  if (!thread || thread.type === 'group') return [];
  const targetAgent = agentIdOf(thread);
  const rows = (Array.isArray(threads) ? threads : [])
    .filter(room => room && room.id !== thread.id && room.type !== 'group' && agentIdOf(room) === targetAgent && !unsaid(room))
    .map(room => ({ thread: room, at: roomLastTime(room), separatedKind: separatedKind(room) }));
  if (!splitSeparated) return rows.sort((a, b) => b.at - a.at);
  const ordinary = rows.filter(row => !row.separatedKind).sort((a, b) => b.at - a.at);
  const separated = rows.filter(row => !!row.separatedKind).sort((a, b) => b.at - a.at);
  return [...ordinary, ...separated];
}

/**
 * Project metadata to show above an assistant reply (or waiting approval bubble).
 * Returns null when nothing has to be told apart (`named`, see streamNamesProjects), when the room has no project,
 * or when the message predates the room's project binding (`setAt`) so old answers never gain a label.
 */
export function replyProjectForMessage(room, message = null, { entrustedCount = 0, named = entrustedCount >= 2 } = {}) {
  if (!named) return null;
  const project = room?.project;
  if (!project || typeof project.projectId !== 'string' || !project.projectId) return null;
  const title = cleanTitle(project.title);
  if (!title) return null;
  const setAt = Number.isFinite(project.setAt) && project.setAt > 0 ? project.setAt : 0;
  if (setAt > 0 && message) {
    const live = message.status === 'streaming';
    const createdAt = Number.isFinite(message.createdAt) && message.createdAt > 0 ? message.createdAt : 0;
    if (!live && (createdAt === 0 || createdAt < setAt)) return null;
  }
  return { projectId: project.projectId, title };
}

const defaultVisibleAssistant = message => Boolean(
  message && message.role === 'assistant' && !(message.status === 'streaming' && !message.content)
);

/**
 * Whether the answers of a stream have to say whose project they are: two or more projects are entrusted now, or answers of
 * another project than the one left stand here (a project taken back keeps its answers, and they must not pass for the other's).
 * Every room of the stream counts, also one not drawn yet, so names never come and go while older talk is loaded above.
 * A talk without an Agent has no projects: one written on such a room is left from the Agent that was taken off it.
 */
export function streamNamesProjects(rooms = [], {
  entrustedIds = [],
  entrustedCount = entrustedIds.length,
  busyThreadIds = new Set(),
  unsaid = () => false,
  skipUser = () => false,
  isSystemNotice = () => false,
  isVisibleAssistant = defaultVisibleAssistant,
} = {}) {
  if (entrustedCount >= 2) return true;
  const ids = new Set(entrustedIds);
  for (const room of rooms) {
    const id = room?.project?.projectId;
    if (!id || ids.has(id) || talkPartnerOf(room) === DIRECT_TALK) continue;
    const said = Array.isArray(room.messages) ? room.messages : [];
    const answers = said.length
      ? busyThreadIds.has(room.id) || said.some(message => isVisibleAssistant(message) && !skipUser(message) && !isSystemNotice(message)
        && replyProjectForMessage(room, message, { named: true }))
      : !unsaid(room); // talked in, its words not read yet
    if (answers) ids.add(id);
    if (ids.size >= 2) return true;
  }
  return false;
}

/**
 * Groups messages of one room into atomic question->answer turns so an answer always stays right below
 * the user message that asked it, even when two rooms run concurrently and finish out of order.
 */
export function buildRoomTurns(room, {
  runs = [],
  skipUser = () => false,
  isSystemNotice = () => false,
  roomOrder = 0,
} = {}) {
  const list = Array.isArray(room?.messages) ? room.messages : [];
  const turns = [];
  const turnByRunId = new Map();
  const turnByRequestId = new Map();
  let currentTurn = null;

  const registerKeys = (turn, item) => {
    if (item?.runId) {
      turn.runIds.add(item.runId);
      if (!turnByRunId.has(item.runId)) turnByRunId.set(item.runId, turn);
    }
    const reqKey = item?.requestId || item?.clientId || '';
    if (reqKey) {
      turn.requestIds.add(reqKey);
      if (!turnByRequestId.has(reqKey)) turnByRequestId.set(reqKey, turn);
    }
  };

  for (let i = 0; i < list.length; i += 1) {
    const message = list[i];
    if (!message) continue;
    const isAsk = message.role === 'user' && !skipUser(message) && !isSystemNotice(message);
    if (isAsk) {
      const turn = {
        thread: room,
        threadId: room.id,
        roomOrder,
        localIndex: turns.length,
        anchorAt: Number.isFinite(message.createdAt) && message.createdAt > 0 ? message.createdAt : 0,
        userMessage: message,
        messages: [{ message, rawIndex: i }],
        runIds: new Set(),
        requestIds: new Set(),
        runs: [],
      };
      registerKeys(turn, message);
      turns.push(turn);
      currentTurn = turn;
      continue;
    }

    const matched = (message.runId && turnByRunId.get(message.runId))
      || (message.requestId && turnByRequestId.get(message.requestId))
      || currentTurn;

    if (matched) {
      matched.messages.push({ message, rawIndex: i });
      registerKeys(matched, message);
      if (!matched.anchorAt && Number.isFinite(message.createdAt) && message.createdAt > 0) {
        matched.anchorAt = message.createdAt;
      }
    } else {
      const leading = {
        thread: room,
        threadId: room.id,
        roomOrder,
        localIndex: turns.length,
        anchorAt: Number.isFinite(message.createdAt) && message.createdAt > 0 ? message.createdAt : 0,
        userMessage: null,
        messages: [{ message, rawIndex: i }],
        runIds: new Set(),
        requestIds: new Set(),
        runs: [],
      };
      registerKeys(leading, message);
      turns.push(leading);
      currentTurn = leading;
    }
  }

  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run) continue;
    const matched = (run.runId && turnByRunId.get(run.runId))
      || (run.requestId && turnByRequestId.get(run.requestId))
      || null;
    if (matched) {
      matched.runs.push(run);
    } else {
      const runAt = (Number.isFinite(run.startedAt) && run.startedAt > 0 ? run.startedAt : null)
        ?? (Number.isFinite(run.createdAt) && run.createdAt > 0 ? run.createdAt : null)
        ?? roomLastTime(room);
      const orphan = {
        thread: room,
        threadId: room.id,
        roomOrder,
        localIndex: turns.length,
        anchorAt: runAt,
        userMessage: null,
        messages: [],
        runIds: new Set(run.runId ? [run.runId] : []),
        requestIds: new Set(run.requestId ? [run.requestId] : []),
        runs: [run],
      };
      registerKeys(orphan, run);
      turns.push(orphan);
    }
  }

  const fallbackAt = roomFirstTime(room);
  for (const turn of turns) {
    if (!turn.anchorAt) turn.anchorAt = fallbackAt;
  }
  return turns;
}

/** Whether the room right before `lo` was still talked in when one of the rooms lo..hi had begun. */
function overlapsRoomBefore(list, lo, hi) {
  let first = Infinity;
  for (let i = lo; i <= hi; i += 1) {
    const at = wordsIn(list[i]) ? roomFirstTime(list[i]) : 0;
    if (at > 0 && at < first) first = at;
  }
  const last = lo > 0 ? roomLastTime(list[lo - 1]) : 0;
  return Number.isFinite(first) && last > 0 && last >= first;
}

/**
 * Selects which chronological slice of `allRooms` (oldest -> newest) is currently loaded in the stream,
 * plus the remaining `unloadedOlderRooms` that load progressively as the reader scrolls upward.
 * Always includes:
 * - `activeThreadId` and any room newer than it
 * - any room in `busyThreadIds` or `unreadThreadIds`
 * - any room whose time span overlaps the loaded slice (so concurrent turns are never hidden)
 * - any room already expanded via `loadedRoomIds`
 * - the last room before them that has words, where they have none
 * Only where that is more than `maxRooms` rooms or `maxMessages` messages, a window is drawn instead (streamWindow); what it leaves out after
 * its first room is `unloadedNewerRooms`.
 * A room of `missedRoomIds` was asked for and could not be read. Unless it is open, waits or is new, it is not drawn as if it were empty, nor is it one that
 * came after: wherever it belongs, it stays among the `unloadedOlderRooms`, which can be asked for.
 */
export function selectLoadedStreamRooms(allRooms = [], { missedRoomIds = new Set(), ...options } = {}) {
  const all = Array.isArray(allRooms) ? allRooms : [];
  const { activeThreadId = null, busyThreadIds = new Set(), unreadThreadIds = new Set() } = options;
  const missed = new Set(all.filter(room => missedRoomIds.has(room?.id) && !wordsIn(room) && room.id !== activeThreadId && !busyThreadIds.has(room.id) && !unreadThreadIds.has(room.id)));
  if (!missed.size) return selectReadRooms(all, options);
  const chosen = selectReadRooms(all.filter(room => !missed.has(room)), options), older = new Set(chosen.unloadedOlderRooms);
  return { ...chosen, unloadedOlderRooms: all.filter(room => missed.has(room) || older.has(room)) };
}

function selectReadRooms(list, {
  activeThreadId = null,
  loadedRoomIds = null,
  busyThreadIds = new Set(),
  unreadThreadIds = new Set(),
  initialCount = 1,
  maxRooms = Infinity,
  maxMessages = Infinity,
}) {
  if (!list.length) return { loadedRooms: [], unloadedOlderRooms: [], unloadedNewerRooms: [] };

  const expanded = typeof loadedRoomIds?.has === 'function'
    ? loadedRoomIds
    : new Set(loadedRoomIds && typeof loadedRoomIds[Symbol.iterator] === 'function' ? loadedRoomIds : []);

  let startIdx = Math.max(0, list.length - Math.max(1, initialCount));
  for (let i = 0; i < list.length; i += 1) {
    const id = list[i]?.id;
    if (!id) continue;
    if (id === activeThreadId || expanded.has(id) || busyThreadIds.has(id) || unreadThreadIds.has(id)) {
      if (i < startIdx) startIdx = i;
    }
  }

  const tooMuch = () => list.length - startIdx > maxRooms
    || list.slice(startIdx).reduce((sum, room) => sum + wordsIn(room), 0) > maxMessages;
  // A new sheet alone shows nothing: the talk before it stands above.
  while (!tooMuch() && startIdx > 0 && !list.slice(startIdx).some(wordsIn)) startIdx -= 1;
  // Pull in any immediately preceding room whose messages overlap in time with the loaded slice.
  while (!tooMuch() && overlapsRoomBefore(list, startIdx, list.length - 1)) startIdx -= 1;

  if (tooMuch()) {
    return streamWindow(list, { activeThreadId, expanded, held: id => busyThreadIds.has(id) || unreadThreadIds.has(id), maxRooms, maxMessages });
  }
  return {
    loadedRooms: list.slice(startIdx),
    unloadedOlderRooms: list.slice(0, startIdx),
    unloadedNewerRooms: [],
  };
}

/**
 * The part of a long stream that is drawn: the open room, and up to the limits what came after it, then older rooms talked in at the same time.
 * A room where something waits or is new (`held`) stands there wherever it is. What was drawn or asked for with the open room stays, also beyond the limits;
 * after another room of the stream was opened, only what adjoins that room does.
 */
function streamWindow(list, { activeThreadId, expanded, held, maxRooms, maxMessages }) {
  const found = list.findIndex(room => room?.id === activeThreadId);
  const at = found < 0 ? list.length - 1 : found;
  const stays = expanded.has(list[at]?.id);
  let lo = at, hi = at;
  while (lo > 0 && expanded.has(list[lo - 1]?.id)) lo -= 1;
  while (hi < list.length - 1 && expanded.has(list[hi + 1]?.id)) hi += 1;

  const shown = new Set();
  list.forEach((room, i) => { if (i >= lo && i <= hi || held(room?.id) || stays && expanded.has(room?.id)) shown.add(i); });
  let words = [...shown].reduce((sum, i) => sum + wordsIn(list[i]), 0);
  const take = i => {
    if (shown.has(i)) return true;
    if (shown.size >= maxRooms || words + wordsIn(list[i]) > maxMessages) return false;
    shown.add(i);
    words += wordsIn(list[i]);
    return true;
  };
  while (hi < list.length - 1 && take(hi + 1)) hi += 1;
  while (words === 0 && lo > 0 && shown.size < maxRooms) { // the talk above a sheet with no words, however long it is
    lo -= 1;
    if (!shown.has(lo)) { shown.add(lo); words += wordsIn(list[lo]); }
  }
  while (overlapsRoomBefore(list, lo, hi) && take(lo - 1)) lo -= 1;

  const first = Math.min(...shown);
  return {
    loadedRooms: list.filter((_, i) => shown.has(i)),
    unloadedOlderRooms: list.slice(0, first),
    unloadedNewerRooms: list.filter((_, i) => i > first && !shown.has(i)),
  };
}

/** Where a room that is not drawn would stand among the `entries` of a stream: before the first turn asked after its last word, and before the line above that turn. */
export function streamPlaceOf(entries, room) {
  const until = roomLastTime(room);
  const at = entries.findIndex(entry => entry.kind === 'turn' && entry.anchorAt > until);
  if (at < 0) return entries.length;
  return entries[at - 1]?.kind === 'room-boundary' ? at - 1 : at;
}

/** Returns the next older room(s) from the end of `unloadedOlderRooms` (newest unloaded first). */
export function nextOlderRoomBatch(unloadedOlderRooms = [], count = 1) {
  const list = Array.isArray(unloadedOlderRooms) ? unloadedOlderRooms : [];
  if (!list.length) return [];
  const take = Math.max(1, Math.min(list.length, count));
  return list.slice(list.length - take);
}

const datedAt = message => (Number.isFinite(message?.createdAt) && message.createdAt > 0 ? message.createdAt : 0);

/** The project a turn was talked in: null in a room without one, and for a turn that ended before the room had its project. */
function turnProjectId(turn) {
  const project = turn?.thread?.project;
  if (!project?.projectId) return null;
  const setAt = Number.isFinite(project.setAt) && project.setAt > 0 ? project.setAt : 0;
  const lastAt = Math.max(turn.anchorAt || 0, ...(turn.messages || []).map(({ message }) => datedAt(message)));
  return lastAt >= setAt ? project.projectId : null;
}

// What the bridge does not count as words that were said (egdesk-chat-store.mjs, recentSpokenMessages).
const UNSAID_STATUS = new Set(['streaming', 'submitting', 'unconfirmed', 'failed', 'error', 'interrupted', 'cancelled']);
const wasSaid = message => ['user', 'assistant'].includes(message?.role) && Boolean(String(message.content ?? message.text ?? '').trim())
  && message.presentation !== 'notice' && message.kind !== 'workNote' && message.phase !== 'commentary' && !UNSAID_STATUS.has(message.status);

/** When something was last said in a room up to `until`, `besides` these messages; 0 when nothing was. A room whose words are not read from this computer yet goes by its own time. */
function lastSaidAt(room, until, besides = []) {
  const list = Array.isArray(room?.messages) ? room.messages : [];
  if (!list.length) return room?.localConversationId || room?.conversationId ? Math.min(roomLastTime(room), until) : 0;
  const undated = roomFirstTime(room);
  let last = 0;
  for (const message of list) {
    const at = datedAt(message) || undated;
    if (at > last && at <= until && wasSaid(message) && !besides.includes(message)) last = at;
  }
  return last;
}

/**
 * Whether words of other projects went along with the question of `turn`. The bridge sends the last few that were said in the Agent's
 * other project rooms after the last word of this one (codex-chat-runtime.mjs, recentOtherProjectTalk), whatever room was talked in
 * between; never those of a room without a project, nor of another room of the same project, and nothing goes along in a talk without an Agent.
 */
function otherProjectWordsGo(turn, rooms) {
  if (talkPartnerOf(turn?.thread) === DIRECT_TALK) return false;
  const projectId = turnProjectId(turn), since = lastSaidAt(turn.thread, turn.anchorAt, turn.messages.map(({ message }) => message));
  return rooms.some(room => {
    const project = room?.project;
    if (!project?.projectId || project.projectId === projectId || room.id === turn.threadId || talkPartnerOf(room) === DIRECT_TALK) return false;
    const at = lastSaidAt(room, turn.anchorAt);
    return at > since && at >= (Number.isFinite(project.setAt) ? project.setAt : 0);
  });
}

/**
 * The line between two turns of different rooms, saying what the Agent gets in the second of what was said before (otherProjectWordsGo).
 * `rooms`: all ordinary rooms of the Agent, also those not drawn yet. Where only the project changed within a day, the day is not said again.
 */
export function roomBoundaryBetween(from, to, { rooms = [from.thread, to.thread], now = Date.now(), formatTime = undefined } = {}) {
  const options = formatTime ? { formatTime } : undefined;
  const wordsGoOn = otherProjectWordsGo(to, rooms);
  const lastAt = (from.messages || []).reduce((at, { message }) => datedAt(message) || at, from.anchorAt);
  return {
    kind: 'room-boundary',
    fromThreadId: from.threadId,
    toThreadId: to.threadId,
    at: to.anchorAt,
    dateLabel: wordsGoOn && !dayDivider(lastAt, to.anchorAt, now, options) ? '' : dayLabel(to.anchorAt, now, options),
    text: wordsGoOn ? AGENT_TALK_STREAM_TEXT.projectBoundary : AGENT_TALK_STREAM_TEXT.roomBoundary,
  };
}

/**
 * Composes the display-only unified stream for an Agent across its loaded ordinary rooms.
 * Emits room-boundary items (roomBoundaryBetween) whenever the room changes,
 * keeps concurrent answers directly beneath their asking user messages, and computes reply project tags
 * (only when streamNamesProjects says so, never on old/pre-`setAt` answers, and only when differing from the previous answer).
 * `namesProjects`: what the rest of the stream was drawn with, for a part of it composed alone.
 * In a talk without an Agent the line also stands at the end, over a new sheet nothing was said on yet.
 * `newerGapAt`: the place among the entries where the first of the `unloadedNewerRooms` is missing; null when none is.
 */
export function composeAgentStream({
  threads = [],
  agentId,
  activeThreadId = null,
  runsByThreadId = new Map(),
  busyThreadIds = new Set(),
  unreadThreadIds = new Set(),
  entrustedIds = [],
  entrustedCount = entrustedIds.length,
  namesProjects = null,
  loadedRoomIds = null,
  missedRoomIds = new Set(),
  initialCount = 1,
  maxRooms = Infinity,
  maxMessages = Infinity,
  unsaid = () => false,
  skipUser = () => false,
  isSystemNotice = () => false,
  isVisibleAssistant = defaultVisibleAssistant,
  now = Date.now(),
  formatTime = undefined,
} = {}) {
  const allRooms = streamRoomsForAgent(threads, agentId, { activeThreadId, unsaid });
  const { loadedRooms, unloadedOlderRooms, unloadedNewerRooms } = selectLoadedStreamRooms(allRooms, {
    activeThreadId, loadedRoomIds, missedRoomIds, busyThreadIds, unreadThreadIds, initialCount, maxRooms, maxMessages,
  });

  const named = agentId === DIRECT_TALK ? false : namesProjects ?? streamNamesProjects(allRooms, {
    entrustedIds, entrustedCount, busyThreadIds, unsaid, skipUser, isSystemNotice, isVisibleAssistant,
  });

  const turns = [];
  for (let i = 0; i < loadedRooms.length; i += 1) {
    const room = loadedRooms[i];
    const roomRuns = typeof runsByThreadId?.get === 'function'
      ? (runsByThreadId.get(room.id) || [])
      : (runsByThreadId?.[room.id] || []);
    turns.push(...buildRoomTurns(room, { runs: roomRuns, skipUser, isSystemNotice, roomOrder: i }));
  }

  turns.sort((a, b) => a.anchorAt - b.anchorAt || a.roomOrder - b.roomOrder || a.localIndex - b.localIndex);

  const entries = [];
  let prevTurn = null;
  let lastReplyProjectId = undefined;

  for (const turn of turns) {
    const hasRenderable = turn.messages.length > 0 || turn.runs.length > 0;
    if (!hasRenderable) continue;

    if (prevTurn && prevTurn.threadId !== turn.threadId) entries.push(roomBoundaryBetween(prevTurn, turn, { rooms: allRooms, now, formatTime }));

    let turnSawVisibleAssistant = false;
    const annotatedMessages = turn.messages.map(({ message, rawIndex }) => {
      let replyProject = null;
      let showProjectTag = false;
      if (isVisibleAssistant(message) && !skipUser(message) && !isSystemNotice(message)) {
        turnSawVisibleAssistant = true;
        replyProject = replyProjectForMessage(turn.thread, message, { named });
        const pid = replyProject?.projectId ?? null;
        showProjectTag = Boolean(replyProject && pid !== lastReplyProjectId);
        lastReplyProjectId = pid;
      }
      return { message, rawIndex, replyProject, showProjectTag };
    });

    const annotatedRuns = turn.runs.map(run => {
      const replyProject = replyProjectForMessage(turn.thread, { createdAt: now, status: 'streaming' }, { named });
      const pid = replyProject?.projectId ?? null;
      const showProjectTag = !turnSawVisibleAssistant && Boolean(replyProject && pid !== lastReplyProjectId);
      if (showProjectTag) lastReplyProjectId = pid;
      return { run, replyProject, showProjectTag };
    });

    entries.push({
      kind: 'turn',
      thread: turn.thread,
      threadId: turn.threadId,
      anchorAt: turn.anchorAt,
      userMessage: turn.userMessage,
      messages: annotatedMessages,
      runs: annotatedRuns,
    });
    prevTurn = turn;
  }

  const sheet = agentId === DIRECT_TALK && prevTurn ? loadedRooms.find(room => room.id === activeThreadId) : null;
  if (sheet && isBlankSheet(sheet) && !turns.some(turn => turn.threadId === sheet.id)) {
    // One that has waited since another day, or while the talk above went on (also in vain), begins when something is said on it.
    const above = turns.reduce((last, turn) => turn.messages.reduce((at, { message }) => Math.max(at, datedAt(message)), Math.max(last, turn.anchorAt || 0)), 0);
    const next = sheet.createdAt > above && new Date(sheet.createdAt).toDateString() === new Date(now).toDateString();
    const at = next ? sheet.createdAt : now;
    entries.push({
      kind: 'room-boundary', fromThreadId: prevTurn.threadId, toThreadId: sheet.id, at,
      dateLabel: dayLabel(at, now, formatTime ? { formatTime } : undefined), text: AGENT_TALK_STREAM_TEXT.roomBoundary,
    });
  }

  return {
    agentId,
    allRooms,
    loadedRooms,
    unloadedOlderRooms,
    unloadedNewerRooms,
    loadedRoomIds: loadedRooms.map(room => room.id),
    newerGapAt: unloadedNewerRooms.length ? streamPlaceOf(entries, unloadedNewerRooms[0]) : null,
    namesProjects: named,
    entries,
  };
}

/**
 * Project ID of the bottom-most turn rendered right above the composer in an Agent's unified stream.
 * Matches composeAgentStream's turn ordering so opening an older room via '지난 대화' never silently routes
 * a nameless follow-up away from the newest reply standing directly above the composer.
 */
export function streamTailProjectId(threads = [], agentId, {
  activeThreadId = null,
  unsaid = () => false,
  skipUser = () => false,
  isSystemNotice = () => false,
} = {}) {
  if (agentId === DIRECT_TALK) return null;
  const rooms = streamRoomsForAgent(threads, agentId, { activeThreadId, unsaid });
  if (!rooms.length) return null;
  let lastTurn = null;
  for (let i = 0; i < rooms.length; i += 1) {
    const turns = buildRoomTurns(rooms[i], { skipUser, isSystemNotice, roomOrder: i });
    for (const turn of turns) {
      if (!turn.messages.length) continue;
      if (!lastTurn
          || turn.anchorAt > lastTurn.anchorAt
          || (turn.anchorAt === lastTurn.anchorAt && (turn.roomOrder > lastTurn.roomOrder
            || (turn.roomOrder === lastTurn.roomOrder && turn.localIndex > lastTurn.localIndex)))) {
        lastTurn = turn;
      }
    }
  }
  if (lastTurn) return lastTurn.thread.project?.projectId ?? null;
  const active = activeThreadId ? rooms.find(r => r.id === activeThreadId) : null;
  return active?.project?.projectId ?? rooms[rooms.length - 1]?.project?.projectId ?? null;
}

/** Finds the asking user message and text that elicited an assistant answer `message` in `thread`. */
export function questionTextForReply(thread, message, { skipUser = () => false, isSystemNotice = () => false } = {}) {
  const list = Array.isArray(thread?.messages) ? thread.messages : [];
  if (!message || !list.length) return null;
  const isUserAsk = m => Boolean(
    m && m.role === 'user' && typeof m.content === 'string' && m.content.trim()
    && !skipUser(m) && !isSystemNotice(m)
  );
  if (message.runId) {
    const byRun = list.find(m => isUserAsk(m) && m.runId === message.runId);
    if (byRun) return { text: byRun.content.trim(), userMessage: byRun };
  }
  if (message.requestId) {
    const byReq = list.find(m => isUserAsk(m) && (m.requestId === message.requestId || m.clientId === message.requestId));
    if (byReq) return { text: byReq.content.trim(), userMessage: byReq };
  }
  const at = list.findIndex(m => m === message || (message.id && m?.id === message.id));
  const start = at >= 0 ? at - 1 : list.length - 1;
  for (let i = start; i >= 0; i -= 1) {
    if (isUserAsk(list[i])) return { text: list[i].content.trim(), userMessage: list[i] };
  }
  return null;
}

const basenameOf = filePath => together(filePath).split(/[\\/]/).filter(Boolean).at(-1) || '';

/** Extracts changed file basenames from the run that produced `message` (design 3.3: prior file edits do not revert). */
export function changedFilesForReply(thread, message, runs = []) {
  if (!message) return [];
  const list = Array.isArray(runs) ? runs : [];
  const run = list.find(item => item && message.runId && item.runId === message.runId
    && (!message.conversationId || !item.conversationId || item.conversationId === message.conversationId)) || null;
  if (!run) return [];

  const seen = new Set();
  const addPath = p => {
    const name = basenameOf(p);
    if (name && seen.size < 6) seen.add(name);
  };
  for (const act of Array.isArray(run.activities) ? run.activities : []) {
    if (!act || act.kind !== 'fileChange' || act.status === 'declined' || act.status === 'cancelled') continue;
    for (const p of Array.isArray(act.paths) ? act.paths : []) addPath(p);
    for (const ch of Array.isArray(act.changes) ? act.changes : []) addPath(ch?.path || ch);
    for (const p of Array.isArray(act.detail?.paths) ? act.detail.paths : []) addPath(p);
    for (const ch of Array.isArray(act.detail?.changes) ? act.detail.changes : []) addPath(ch?.path || ch);
  }
  for (const app of Array.isArray(run.pendingApprovals) ? run.pendingApprovals : []) {
    if (!app || app.kind !== 'fileChange') continue;
    if (!['accepted', 'approved', 'completed'].includes(app.status) && !['accept', 'acceptForSession'].includes(app.decision)) continue;
    for (const ch of Array.isArray(app.changes) ? app.changes : []) addPath(ch?.path || ch);
    for (const p of Array.isArray(app.paths) ? app.paths : []) addPath(p);
  }
  for (const art of Array.isArray(run.artifacts) ? run.artifacts : []) {
    if (art && (art.kind === 'fileChange' || art.changed === true) && art.path) addPath(art.path);
  }
  return [...seen];
}
