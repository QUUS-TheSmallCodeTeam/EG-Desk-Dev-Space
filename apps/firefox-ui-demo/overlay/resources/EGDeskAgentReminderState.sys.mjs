// What a person asked an Agent to say again at a time they named (flag EGDESK_AGENT_REMINDERS, default off): when the screen asks about it, what it sends, and what it knows of what waits.
// Pure state only: no DOM, no storage, no calls and no browser globals. How it is drawn is EGDeskAgentReminderView.sys.mjs.
// The helper decides (helper/egdesk-agent-reminder-http.mjs, egdesk-agent-reminders.mjs): POST /chat/reminders/propose reads the words and keeps nothing, and only a press on '그날로 잡기', or on a time of one's own, sends POST /chat/reminders.
import { agentIdOf } from './EGDeskAgentChatList.sys.mjs';
import { clientThreadBinding } from './EGDeskChatState.sys.mjs';
import { withSubjectParticle } from './EGDeskMultiAgentConflict.sys.mjs';

// The bridge lists capabilities.agentReminders = true while the flag is on; an older bridge, or the flag off, never does.
export function agentRemindersEnabled(bridgeState) { return bridgeState?.capabilities?.agentReminders === true; }

const who = agentLabel => withSubjectParticle(agentLabel) || 'Agent가';
export const AGENT_REMINDER_TEXT = Object.freeze({
  card: '약속 확인',
  prompt: '아직 잡지는 않았어요. 그날로 잡을까요?', // while the helper sends no words of its own
  confirm: '그날로 잡기',
  other: '다른 때로',
  dismiss: '안 잡기',
  close: '닫기',
  when: '언제 다시 말씀드릴까요?',
  keepAt: '이때로 잡기',
  moveTo: '이때로 바꾸기',
  leave: '그대로 두기',
  whenMissing: '날짜와 시각을 모두 골라 주세요.',
  whenPassed: '이미 지난 때예요. 앞으로 올 날짜와 시각을 골라 주세요.',
  saved: (dueLabel, agentLabel) => `${dueLabel}에 ${who(agentLabel)} 다시 말씀드릴게요.`,
  notKept: '약속을 잡지 않았어요. 날짜와 시각을 적어 다시 말씀해 주세요.',
  chip: count => `약속 ${count}`,
  chipLabel: count => `잡아 둔 약속 ${count}개`,
  list: '잡아 둔 약속',
  empty: '잡아 둔 약속이 없어요.',
  change: '시간 변경',
  open: '그 대화로',
  cancel: '취소',
  bothStand: '새로 고른 때로 잡았지만 앞의 약속을 취소하지 못했어요. 필요 없으면 아래에서 취소해 주세요.',
  lost: summary => `‘${summary}’ 약속을 잡지 못했어요. 필요하면 다시 말씀해 주세요.`, // the person is somewhere else by now
  notMoved: summary => `‘${summary}’ 약속의 시간을 바꾸지 못했어요. 앞서 잡은 때에 말씀드릴게요.`,
  quiet: agentLabel => `${who(agentLabel)} 약속하신 이야기를 남겼어요.`,
  failed: Object.freeze({
    other: '약속을 잡지 못했어요. 잠시 뒤 다시 눌러 주세요.',
    REMINDER_DUE_IN_PAST: '그사이 지난 때가 되어 잡지 못했어요. 앞으로 올 날짜와 시각으로 다시 말씀해 주세요.',
    REMINDER_DUE_TOO_SOON: '너무 가까운 때라 잡지 못했어요. 조금 뒤의 시각으로 다시 말씀해 주세요.',
    REMINDER_DUE_TOO_FAR: '1년 안의 약속만 받을 수 있어 잡지 못했어요.',
    REMINDER_LIMIT_REACHED: '기다리는 약속이 가득 차서 잡지 못했어요. 잡아 둔 약속을 하나 취소한 뒤 다시 눌러 주세요.',
    PRIVATE_WORKFLOW_DATA: '비밀번호나 인증키처럼 남기지 않는 값이 들어 있어 잡지 않았어요. 그 값을 빼고 다시 말씀해 주세요.',
    INVALID_REMINDER: '약속으로 적을 수 없는 내용이라 잡지 못했어요. 날짜와 시각을 적어 다시 말씀해 주세요.',
    CONVERSATION_NOT_FOUND: '이 대화가 아직 저장되지 않아 잡지 못했어요. 잠시 뒤 다시 눌러 주세요.',
    REMINDER_ROOM_UNSUPPORTED: '여럿이 있는 대화에는 약속을 잡을 수 없어요.',
    REMINDER_AGENT_MISMATCH: '이 대화를 맡은 Agent가 바뀌어 잡지 못했어요.',
    REMINDER_AGENT_UNAVAILABLE: '사용 중지했거나 보관한 Agent라 잡지 못했어요. 다시 쓸 수 있게 한 뒤 눌러 주세요.',
    REMINDER_PROJECT_MISMATCH: '이 대화의 프로젝트가 달라 잡지 못했어요.',
    PROJECT_WITHDRAWN: '거둔 프로젝트의 대화라 약속을 잡을 수 없어요.',
  }),
  cancelFailed: Object.freeze({
    other: '취소하지 못했어요. 잠시 뒤 다시 눌러 주세요.',
    REMINDER_NOT_PENDING: '이미 말씀드렸거나 취소된 약속이에요.',
    REMINDER_NOT_FOUND: '이미 없어진 약속이에요.',
  }),
});

// ---- when to ask, and what is sent

const MAX_TEXT = 16_000; // of longer words the helper reads none, and far longer ones do not fit its door
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,79}$/; // as the store of the Agents names them: 'direct:' and the like are none
const said = value => typeof value === 'string' && value.trim() !== '';
const isOffset = value => Number.isInteger(value) && Math.abs(value) <= 840; // no clock on earth is further from UTC, and the store takes no other

/** The room as the helper knows it; null unless it is a talk with one Agent. A room of the screen, or { agentId, clientThreadId, projectId, conversationId }. */
function roomOf(room) {
  if (!room || room.type === 'group') return null;
  const agentId = room.agentId ?? agentIdOf(room), clientThreadId = room.clientThreadId ?? clientThreadBinding(room);
  if (!AGENT_ID.test(agentId ?? '') || !said(clientThreadId)) return null;
  return { agentId, clientThreadId, projectId: room.projectId ?? room.project?.projectId, conversationId: room.conversationId };
}

/** Is POST /chat/reminders/propose worth a call for these words of the person? */
export function shouldProposeReminder({ capabilities, room, text } = {}) {
  return agentRemindersEnabled({ capabilities }) && said(text) && text.length <= MAX_TEXT && roomOf(room) !== null;
}

/**
 * The body of POST /chat/reminders for what the person just confirmed, with no field the helper does not take; null where there is nothing to keep.
 * sourceMessageId: the message that asked; the same one confirmed twice is one reminder. The offset is that of the time on the card; tzOffsetMin stands in where the proposal has none.
 * capabilities: given, the project goes along only while Agents have projects. Without them the helper knows of none and refuses the name, and with them it finds the room's own anyway.
 */
export function createReminderRequestBody({ proposal, room, sourceMessageId, tzOffsetMin, capabilities = null } = {}) {
  const from = roomOf(room), offset = [proposal?.tzOffsetMin, tzOffsetMin].find(isOffset);
  if (!from || !Number.isSafeInteger(proposal?.dueAt) || !said(proposal.summary)) return null;
  const { agentId, clientThreadId, projectId, conversationId } = from;
  return {
    agentId,
    ...(said(projectId) && (!capabilities || capabilities.agentProjects === true) ? { projectId } : {}),
    clientThreadId,
    ...(said(conversationId) ? { conversationId } : {}),
    dueAt: proposal.dueAt,
    ...(offset === undefined ? {} : { tzOffsetMin: offset }),
    summary: proposal.summary,
    ...(said(sourceMessageId) && sourceMessageId.length <= 256 ? { sourceMessageId } : {}),
  };
}

// Pressing again would only be refused again: the time has gone by, or the room or the words cannot hold it.
const FINAL = new Set(['REMINDER_DUE_IN_PAST', 'REMINDER_DUE_TOO_SOON', 'REMINDER_DUE_TOO_FAR', 'PRIVATE_WORKFLOW_DATA', 'INVALID_REMINDER', 'REMINDER_ROOM_UNSUPPORTED', 'REMINDER_AGENT_MISMATCH', 'REMINDER_PROJECT_MISMATCH', 'PROJECT_WITHDRAWN',
  'REMINDER_NOT_PENDING', 'REMINDER_NOT_FOUND']);
const ABOUT_TIME = new Set(['REMINDER_DUE_IN_PAST', 'REMINDER_DUE_TOO_SOON', 'REMINDER_DUE_TOO_FAR']);
/** What a refusal ({ code }) or a lost connection means to the person, and whether the same press may still work. what: 'keep' or 'cancel'. */
export function reminderFailure(error, what = 'keep') {
  const words = what === 'cancel' ? AGENT_REMINDER_TEXT.cancelFailed : AGENT_REMINDER_TEXT.failed, code = error?.code;
  return { text: Object.hasOwn(words, code) ? words[code] : words.other, retry: !FINAL.has(code) };
}
/** Refused for its time alone: another time may still be kept. */
export function reminderNeedsOtherTime(error) { return ABOUT_TIME.has(error?.code); }
/** Called off already, said already, or gone: there is nothing left to call off. */
export function reminderIsOver(error) { return error?.code === 'REMINDER_NOT_PENDING' || error?.code === 'REMINDER_NOT_FOUND'; }

/** '12월 30일 오전 9:00', the year only when it is another one: the time as the card said it (dueLabel of the proposal), for a reminder that has only its dueAt. */
export function reminderDueLabel(dueAt, { tzOffsetMin = null, now = Date.now() } = {}) {
  const clock = ms => {
    if (!Number.isInteger(tzOffsetMin)) { const d = new Date(ms); return [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]; }
    const d = new Date(ms - tzOffsetMin * 60_000);
    return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()];
  };
  const [year, month, day, hour, minute] = clock(dueAt);
  return `${year === clock(now)[0] ? '' : `${year}년 `}${month + 1}월 ${day}일 ${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}:${String(minute).padStart(2, '0')}`;
}

/** A time as a field for a date and a time holds it ('2026-12-30T09:00'), by the clock of this computer, as the person reads it there. */
export function reminderFieldValue(at) {
  const d = new Date(at), two = value => String(value).padStart(2, '0');
  return `${String(d.getFullYear()).padStart(4, '0')}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
/** What stands in that field as a time: { dueAt, tzOffsetMin }, or { error }, the words that say what is wrong with it. A moment that has gone by is said here, before anything is asked of the helper. */
export function reminderFieldTime(value, { now = Date.now() } = {}) {
  const found = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(value ?? ''), [year, month, day, hour, minute] = (found ?? []).slice(1).map(Number);
  const there = found && new Date(year, month - 1, day, hour, minute);
  if (!there || there.getMonth() !== month - 1 || there.getDate() !== day) return { error: AGENT_REMINDER_TEXT.whenMissing };
  return there.getTime() <= now ? { error: AGENT_REMINDER_TEXT.whenPassed } : { dueAt: there.getTime(), tzOffsetMin: there.getTimezoneOffset() };
}

// ---- what waits, room by room

const ENDED = 500; // more than can wait at once
/**
 * pending: room (clientThreadId) -> its waiting reminders, the earliest first. unread: room -> how many were said there while it was not open.
 * ended: those said or called off, by id. A reminder ends once, so an answer or event that comes late or twice changes nothing.
 * forgotten: the rooms deleted here, by name. A name is not given twice, so nothing that is still on its way brings one of them back.
 * Every change gives a new state and leaves the old one as it was.
 */
export function createReminderState() { return { pending: new Map(), unread: new Map(), ended: [], forgotten: [] }; }
const NONE = Object.freeze([]);
export function pendingReminders(state, clientThreadId) { return state?.pending.get(clientThreadId) ?? NONE; }
/** Is it still to be said? What was called off, said or moved is not, nor what was asked in a deleted room. */
export function reminderWaits(state, reminder) { return pendingReminders(state, reminder?.clientThreadId).some(row => row.reminderId === reminder.reminderId); }
export function reminderRoomForgotten(state, clientThreadId) { return state.forgotten.includes(clientThreadId); }
export function reminderUnread(state, clientThreadId) { return state?.unread.get(clientThreadId) ?? 0; }

/** The waiting ones among these, the earliest first. */
export function waitingReminders(reminders) {
  return [...(reminders ?? [])].filter(row => row?.status === 'pending').sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt);
}
function withRoom(rooms, clientThreadId, value, empty) {
  const next = new Map(rooms);
  if (empty) next.delete(clientThreadId); else next.set(clientThreadId, value);
  return next;
}
const withPending = (pending, clientThreadId, rows) => withRoom(pending, clientThreadId, rows, !rows.length);

/**
 * One event of the bridge (/events): agent.reminder.created, .cancelled or .fired. The answer to a press may be given in the same way, before or after its event.
 * isOpen(clientThreadId): does the person see that room now? What is said in any other counts as unread. The same state back: it was known already, so there is nothing to draw or to tell either.
 */
export function applyReminderSseEvent(state, event, { isOpen = () => false } = {}) {
  const reminder = event?.reminder, { reminderId, clientThreadId } = reminder ?? {};
  if (!said(reminderId) || !said(clientThreadId) || state.ended.includes(reminderId) || reminderRoomForgotten(state, clientThreadId)) return state;
  const rows = pendingReminders(state, clientThreadId), known = rows.some(row => row.reminderId === reminderId);
  if (event.type === 'agent.reminder.created') {
    return known || reminder.status !== 'pending' ? state : { ...state, pending: withPending(state.pending, clientThreadId, waitingReminders([...rows, reminder])) };
  }
  if (event.type !== 'agent.reminder.cancelled' && event.type !== 'agent.reminder.fired') return state;
  const next = { ...state, ended: [...state.ended, reminderId].slice(-ENDED) };
  if (known) next.pending = withPending(state.pending, clientThreadId, rows.filter(row => row.reminderId !== reminderId));
  if (event.type === 'agent.reminder.fired' && !isOpen(clientThreadId)) next.unread = withRoom(state.unread, clientThreadId, reminderUnread(state, clientThreadId) + 1);
  return next;
}

/**
 * What GET /chat/reminders?clientThreadId=&status=pending answered for one room. asked: the state when it was asked. What came by event since then stays;
 * what was known then and is not in the answer ended while nobody listened.
 */
export function applyReminderList(state, { clientThreadId, reminders, asked = state }) {
  if (!Array.isArray(reminders) || reminderRoomForgotten(state, clientThreadId)) return state;
  const listed = waitingReminders(reminders).filter(row => row.clientThreadId === clientThreadId && !state.ended.includes(row.reminderId));
  const known = new Set([...listed, ...pendingReminders(asked, clientThreadId)].map(row => row.reminderId));
  const since = pendingReminders(state, clientThreadId).filter(row => !known.has(row.reminderId));
  return { ...state, pending: withPending(state.pending, clientThreadId, waitingReminders([...listed, ...since])) };
}

/** All that waits with one Agent, whichever of its rooms it was asked in, the earliest first. */
export function agentPendingReminders(state, agentId) { return waitingReminders([...(state?.pending.values() ?? [])].flat().filter(row => row.agentId === agentId)); }

/** The same as applyReminderList for all the rooms of one Agent at once: what GET /chat/reminders?agentId=&status=pending answered. */
export function applyAgentReminderList(state, { agentId, reminders, asked = state }) {
  if (!Array.isArray(reminders)) return state;
  const own = reminders.filter(row => row?.agentId === agentId && said(row.clientThreadId));
  const rooms = new Set(own.map(row => row.clientThreadId));
  for (const { pending } of [asked, state]) for (const [room, rows] of pending) if (rows.some(row => row.agentId === agentId)) rooms.add(room);
  let next = state;
  for (const clientThreadId of rooms) {
    const others = pendingReminders(state, clientThreadId).filter(row => row.agentId !== agentId); // the room had another Agent before: of those this answer says nothing
    next = applyReminderList(next, { clientThreadId, asked, reminders: [...own.filter(row => row.clientThreadId === clientThreadId), ...others] });
  }
  return next;
}

/** The room is gone, and with it what waited there and what is still on its way. */
export function forgetReminderRoom(state, clientThreadId) {
  if (reminderRoomForgotten(state, clientThreadId)) return state;
  return { ...state, pending: withPending(state.pending, clientThreadId, []), unread: withRoom(state.unread, clientThreadId, 0, true), forgotten: [...state.forgotten, clientThreadId].slice(-ENDED) };
}

export function clearReminderUnread(state, clientThreadId) {
  return state.unread.has(clientThreadId) ? { ...state, unread: withRoom(state.unread, clientThreadId, 0, true) } : state;
}

// ---- what was said

/** The words of agent.reminder.fired as a message of the room, with the names it has in the stored talk, so that reading the talk again finds it there; null for anything else. */
export function firedReminderMessage(event) {
  const { message, reminder } = event?.type === 'agent.reminder.fired' ? event : {}, key = message?.localMessageId;
  if (!said(key) || !said(message.clientThreadId) || typeof message.text !== 'string' || !said(reminder?.reminderId)) return null;
  return { id: key, messageId: key, localMessageId: key, role: 'assistant', content: message.text, phase: 'reminder', status: 'complete', createdAt: reminder.firedAt,
    reminderId: reminder.reminderId, agentId: reminder.agentId, dueAt: reminder.dueAt, missed: message.missed === true };
}

/** Do the words of this event go into the talk of this room (clientThreadId, its messages)? Not when they belong to another room, nor when they stand there already, under whichever of its names. */
export function shouldAppendFiredMessage({ event, clientThreadId, messages }) {
  const words = firedReminderMessage(event);
  if (!words || event.message.clientThreadId !== clientThreadId) return false;
  const names = [words.localMessageId, event.reminder.deliveryKey].filter(said);
  return !(messages ?? []).some(row => row && (row.reminderId === words.reminderId || [row.localMessageId, row.messageId, row.id, row.deliveryKey].some(name => names.includes(name))));
}

/** One line for words said in a room the person does not see; null when they see it. Words only: it takes no focus, moves nothing and opens nothing. */
export function buildQuietReminderNotice({ event, agentLabel, isOpen = () => false }) {
  if (!firedReminderMessage(event) || isOpen(event.message.clientThreadId)) return null;
  const { agentId, reminderId } = event.reminder;
  return { text: AGENT_REMINDER_TEXT.quiet(agentLabel), clientThreadId: event.message.clientThreadId, agentId, reminderId };
}
