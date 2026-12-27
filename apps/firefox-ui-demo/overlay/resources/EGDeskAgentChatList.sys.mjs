// The list of conversations as people. Flag EGDESK_AGENT_CHAT_LIST (default off): one row per Agent, however many rooms were had with it, one row for what is
// asked without an Agent, and the talks of several apart. Grouping and order only (no DOM, no storage): no room is moved, joined or changed by any of this.

export const AGENT_CHAT_LIST_FLAG = 'EGDESK_AGENT_CHAT_LIST';
// The bridge lists capabilities.agentChatList = true while the flag is on; an older bridge, or the flag off, never does.
export function agentChatListEnabled(bridgeState) { return bridgeState?.capabilities?.agentChatList === true; }

// The words of this list, in one place.
export const AGENT_CHAT_LIST_TEXT = Object.freeze({
  title: '대화', find: '이름, 하는 일, 나눈 말 찾기',
  direct: '바로 묻기', directNote: '단위 계산, 번역처럼 맡긴 일과 상관없는 물음',
  boards: '보드 대화', boardsNote: '그 보드의 여럿과 함께',
  create: 'Agent 만들기', archived: '보관함', past: '지난 대화', pastDoing: '지난 대화에서', pastDraft: '지난 대화에 초안', draft: '초안',
});

// When it was last spoken in. Pinning a room or giving it another name touches it too (updatedAt), and that does not make it the talk had last.
const time = thread => (thread?.messages || []).findLast(message => Number.isFinite(message?.createdAt))?.createdAt || thread?.updatedAt || 0;
const latest = (a, b) => time(b) - time(a);
const pinnedAt = row => Math.min(...row.rooms.filter(thread => thread.pinned).map(thread => thread.createdAt || 0));

/** The Agent a room is with; null for a room without one, and for a room of several. */
export function agentIdOf(thread) {
  return thread && thread.type !== 'group' && thread.profileEnabled === true ? thread.agentProfileId || null : null;
}

// What is so of the talks the row does not open, in the words that say where it is: work going on, else words written there and not sent.
const asideOf = (busy, draft) => (busy ? `${AGENT_CHAT_LIST_TEXT.pastDoing} ${busy.word}` : draft ? AGENT_CHAT_LIST_TEXT.pastDraft : '');

// One row. A press opens the room that waits for an answer, then the one with something new, then the talk had last; an empty sheet only when there is no talk.
function rowOf(key, profileId, profile, rooms, { doingOf, unsaid, written }) {
  const sorted = [...rooms].sort(latest), said = sorted.filter(thread => !unsaid(thread)), doing = new Map(sorted.map(thread => [thread, doingOf(thread) || null]));
  const waits = sorted.find(thread => doing.get(thread)?.waits), open = waits || sorted.find(thread => thread.unreadCount > 0) || said[0] || sorted[0] || null;
  const others = sorted.filter(thread => thread !== open);
  return { key, profileId, profile, rooms: sorted, open, spoken: said.length > 0,
    unread: sorted.reduce((sum, thread) => sum + (thread.unreadCount > 0 ? thread.unreadCount : 0), 0),
    pinned: sorted.some(thread => thread.pinned), updatedAt: time(said[0]),
    // What a room is doing is said beside its own words only. At work in a room the row does not open, the Agent is said to be at work in a past talk; what went wrong there is not said.
    doing: doing.get(open) || null,
    aside: asideOf(others.map(thread => doing.get(thread)).find(item => item && !item.waits && !item.over), others.some(written)) };
}

// What waits for the person, then pinned, something new, the latest.
const rowOrder = (a, b) => Number(!!b.doing?.waits) - Number(!!a.doing?.waits) || Number(b.spoken) - Number(a.spoken) || Number(b.pinned) - Number(a.pinned)
  || (a.pinned ? pinnedAt(a) - pinnedAt(b) : Number(b.unread > 0) - Number(a.unread > 0) || b.updatedAt - a.updatedAt);

/**
 * { agents, codex, boards, archived }. `ready`: the saved Agents were read; until then an Agent is known by its rooms only and nobody is said to be gone.
 * `written`: words stand in the room that were not sent yet. `builtIn`: the examples that came with the app ({ id, name, summary }); one nobody changed or spoke to does not stand here.
 */
export function agentChatRows({ threads = [], profiles = [], ready = false, builtIn = [], doingOf = () => null, unsaid = () => false, written = () => false } = {}) {
  const rooms = new Map(), known = new Map(ready ? profiles.map(profile => [profile.id, profile]) : []), how = { doingOf, unsaid, written };
  for (const thread of threads) { const id = agentIdOf(thread); if (id) rooms.set(id, [...(rooms.get(id) || []), thread]); }
  const example = profile => builtIn.some(item => item.id === profile.id && item.name === profile.name && item.summary === profile.role);
  const agents = [], archived = [];
  for (const id of new Set([...known.keys(), ...rooms.keys()])) {
    const profile = known.get(id) || null, row = rowOf(`agent:${id}`, id, profile, rooms.get(id) || [], how);
    if (row.spoken) (ready && (!profile || profile.lifecycle === 'archived') && !row.doing?.waits ? archived : agents).push(row); // an answer is given where it is seen
    else if (profile?.lifecycle === 'active' && !example(profile)) agents.push(row);
  }
  const boards = threads.filter(thread => thread.type === 'group').map(thread => rowOf(thread.id, null, null, [thread], { ...how, unsaid: () => false }));
  return { agents: agents.sort(rowOrder), archived: archived.sort(latest),
    codex: rowOf('codex', null, null, threads.filter(thread => thread.type !== 'group' && !agentIdOf(thread)), how), boards: boards.sort(rowOrder).map(row => row.open) };
}

/**
 * The other talks with the one a room is with (an Agent, or nobody), each with its day, the latest first: [{ thread, at }]. A day is that of the last words said.
 * An empty sheet is no talk.
 */
export function pastTalks(thread, threads = [], unsaid = () => false) {
  if (!thread || thread.type === 'group') return [];
  return threads.filter(room => room.id !== thread.id && room.type !== 'group' && agentIdOf(room) === agentIdOf(thread) && !unsaid(room))
    .map(room => ({ thread: room, at: time(room) })).sort((a, b) => b.at - a.at);
}

/** The rows in the order drawn before, for as long as the pointer is over them; what is new goes last. */
export function heldOrder(keys, rows) {
  if (!keys?.length) return rows;
  const at = row => { const index = keys.indexOf(row.key); return index < 0 ? keys.length : index; };
  return rows.map((row, index) => ({ row, index })).sort((a, b) => at(a.row) - at(b.row) || a.index - b.index).map(item => item.row);
}

/**
 * What an Agent asks leave for, in one line: its own reason where it gave one, else the thing itself. `approval`: a request of its engine, `files`: what that changes;
 * `held`: what EG-Desk's own tools stopped; `plan`: a plan that waits for a yes.
 */
export function askedWords({ approval = null, reason = '', files = [], held = null, plan = null } = {}) {
  const host = approval?.networkApprovalContext?.host, name = path => String(path || '').split(/[\\/]/).filter(Boolean).at(-1) || '';
  const words = approval ? (host ? reason.replace(/^Network access: \S+ \S+ \(this request\)\.\s*/, '') || `${host}에 연결` : reason)
      || approval.command || (files.length ? `${name(files[0])}${files.length > 1 ? ` 외 ${files.length - 1}개` : ''} 변경` : '')
    : held ? { command: held.text, delete: `${name(held.text)} 지우기`, overwrite: `${name(held.text)} 통째로 바꾸기`, press: `${held.text} 누르기` }[held.kind]
      : plan?.title;
  const line = String(words || '').replace(/\s+/g, ' ').trim();
  return line.length > 70 ? `${line.slice(0, 69)}…` : line;
}

/** '승인 대기: 무엇을 묻는지', where the last words stand; '' while nothing waits for the person. */
export function waitLine(doing) {
  return doing?.waits ? [doing.word, doing.asked].filter(Boolean).join(': ') : '';
}

/** A table as the words in it, a row a line. */
export function withoutTableLines(text) {
  if (!text.includes('|')) return text;
  return text.split('\n').flatMap(line => {
    const row = line.trim();
    if (!(row.length > 1 && row.startsWith('|') && row.endsWith('|'))) return [line];
    return /^[ \t|:-]+$/.test(row) ? [] : [row.split('|').map(cell => cell.trim()).filter(Boolean).join(' · ')];
  }).join('\n');
}

// One line that begins a few words before what was looked for. It may be spaced another way there, and its last letter may still be on its way (RailSearchView.textMatch).
function wordsNear(text, query) {
  const line = text.normalize('NFC').replace(/\s+/g, ' ').trim(), low = line.toLowerCase(), wanted = query.normalize('NFC').toLowerCase().trim();
  let at = low.indexOf(wanted);
  if (at < 0) {
    const spots = [];
    for (let index = 0; index < low.length; index += 1) if (low[index] !== ' ') spots.push(index);
    at = spots[low.replaceAll(' ', '').indexOf(wanted.replace(/\s+/g, '').slice(0, -1))] ?? 0;
  }
  const word = at > 8 ? line.indexOf(' ', at - 9) + 1 : 0, from = at > 8 ? (word > 0 && word <= at ? word : at) : 0, end = from + 69;
  return `${from ? '…' : ''}${line.slice(from, end)}${line.length > end ? '…' : ''}`;
}

/**
 * Where the words looked for were said in a talk, the latest first: one line that begins near them, '' when they were not. Every message is looked through, not only the last.
 * `textOf`: a message as it is read on the screen; `holds`: does a text hold the words.
 */
export function wordsFound(messages, query, { textOf, holds }) {
  for (let at = (messages?.length || 0) - 1; at >= 0; at -= 1) {
    const text = textOf(messages[at]);
    if (text && holds(text, query)) return `${messages[at].role === 'user' ? '나: ' : ''}${wordsNear(text, query)}`;
  }
  return '';
}
