// The search through everything said with one Agent, and past words put on the next message (flag EGDESK_AGENT_MULTI_SEARCH, design 4.5).
// Pure state only: no DOM, no storage, no browser globals; the screen gives the clock and the call to the bridge.
// For text the helper decides what may be found and quoted (GET /chat/history/search). Attachments use only loaded messages and lead back to the original, never to a quote.
import { clientThreadBinding } from './EGDeskChatState.sys.mjs';
import { dayKey, dayLabel } from './EGDeskChatHistoryView.sys.mjs';
import { DIRECT_TALK, isStreamRoom, replyProjectForMessage } from './EGDeskAgentTalkStream.sys.mjs';
import { textMatch } from './EGDeskRailSearchView.sys.mjs';

export const TALK_SEARCH_DELAY_MS = 180; // how long the hand rests before the bridge is asked
export const TALK_SEARCH_MAX_QUERY = 200; // the helper takes no more
export const MAX_QUOTED_TALK = 3; // nor more than this on one message
const PAGE = 30, LOADED = 50, BEFORE = 40, AFTER = 80;

export const AGENT_TALK_SEARCH_TEXT = Object.freeze({
  field: '나눈 말에서 찾기',
  speaker: '말한 사람',
  speakers: Object.freeze({ all: '전체', user: '내가 쓴 말', assistant: 'AI 답변' }),
  speakerFound: (count, more) => more ? `불러온 대화에서 조건에 맞는 최근 ${count}개` : `불러온 대화에서 조건에 맞는 말 ${count}개를 찾았습니다`,
  speakerNone: '불러온 대화에 조건에 맞는 말이 없습니다',
  loadedMore: '불러온 대화에서 더 보기',
  speakerPartial: count => count ? `지금까지 조건에 맞는 말 ${count}개를 찾았습니다` : '지금까지 찾은 말 중에는 조건에 맞는 말이 없습니다',
  day: '날짜',
  clearDay: '날짜 해제',
  dayFound: (count, more) => more ? `불러온 대화에서 그날 나눈 말 중 최근 ${count}개` : `불러온 대화에서 그날 나눈 말 ${count}개를 찾았습니다`,
  dayNone: '불러온 대화에 그날 나눈 말이 없습니다',
  dayNoneYet: '지금까지 찾은 말 중에는 그날 나눈 말이 없습니다',
  dayMore: '그날 나눈 말 더 보기',
  attachments: '첨부',
  attachmentsOnly: '첨부가 있는 말만 찾기',
  attachmentField: '자료 이름이나 나눈 말',
  attachmentFound: (count, more) => more ? `불러온 대화에서 찾은 최근 ${count}개` : `불러온 대화에서 첨부가 있는 말 ${count}개를 찾았습니다`,
  attachmentNone: '불러온 대화에서 첨부를 찾지 못했습니다',
  attachmentMore: '이전 첨부 더 보기',
  otherAttachments: count => ` 외 ${count}개`,
  close: '찾기 닫기',
  looking: '찾는 중…',
  found: count => `${count}개를 찾았습니다`,
  none: '찾은 말이 없습니다',
  noneYet: '최근에 나눈 말에는 없습니다',
  onlyLoaded: '지금은 이 화면에 불러온 말에서만 찾았습니다',
  noneLoaded: '찾은 말이 없습니다. 지금은 이 화면에 불러온 말에서만 찾았습니다',
  retry: '다시 찾기',
  more: '더 이전 말에서 찾기',
  moreFailed: '더 이전 말을 찾지 못했습니다',
  me: '나',
  otherAgent: '다른 Agent',
  go: '그 자리로 가기',
  quote: '이번 말에 붙이기',
  quoted: '붙였습니다',
  full: `한 번에 ${MAX_QUOTED_TALK}개까지 붙일 수 있습니다`,
  held: Object.freeze({
    forgotten: '잊어 달라고 하신 말이라 붙일 수 없습니다',
    otherAgent: '다른 Agent와 나눈 말이라 붙일 수 없습니다',
    notStored: '아직 저장되지 않아 붙일 수 없습니다',
    unknown: '지금은 붙일 수 없는 말입니다',
  }),
  quotes: count => `이번 말에 붙인 지난 말 ${count}개`,
  quotesHead: '이번 말에 붙임',
  unquote: words => `붙인 말 빼기: ${words}`,
});

const flat = value => value.normalize('NFC').toLowerCase().replace(/\s+/g, '');

/** What is typed, as it is looked for. `key`: the same for the same words, however they are spaced or cased; '' when there are none. */
export function talkQuery(value) {
  const query = String(value ?? '').replaceAll('\0', '').normalize('NFC').replace(/\s+/g, ' ').trim()
    .slice(0, TALK_SEARCH_MAX_QUERY).replace(/[\ud800-\udbff]$/, '').trimEnd();
  return { query, key: flat(query) };
}

// ---- the words the screen has loaded: found and shown as the helper does it with the stored ones (helper/egdesk-agent-talk-search.mjs talkMatcher, talkSnippet)

const LEADS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
/** Finds the key in words without spaces: [from, to], or null. A last Korean letter still being typed finds what it can become ("전ㅎ", "전호" on the way to "전화"). */
function finder(key) {
  const last = key.at(-1), korean = /[ㄱ-ㅣ가-힣]/.test(last), syllable = last.charCodeAt(0) - 0xac00;
  const lead = syllable >= 0 ? Math.floor(syllable / 588) : LEADS.indexOf(last);
  const same = lead < 0 ? '' : `${String.fromCharCode(0xac00 + lead * 588)}-${String.fromCharCode(0xac00 + lead * 588 + 587)}`;
  const place = korean ? new RegExp(`${key.slice(0, -1).replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')}[ㄱ-ㅣ${same}]`, 'g') : null;
  return (words) => {
    const at = words.indexOf(key);
    if (at >= 0) return [at, at + key.length];
    if (!place) return null;
    place.lastIndex = 0;
    for (let hit; (hit = place.exec(words)); place.lastIndex = hit.index + 1) {
      const end = hit.index + hit[0].length;
      if (textMatch(`\u0001${words.slice(end - 1, end + 5)}`, `\u0001${last}`)) return [hit.index, end];
    }
    return null;
  };
}

/** One line of the words around what was found, and where it stands in that line. */
function piece(value, find) {
  const text = value.normalize('NFC'), from = [];
  let letters = '', at = 0;
  for (const letter of text) {
    if (!/\s/.test(letter)) for (const unit of letter.toLowerCase().split('')) { letters += unit; from.push([at, at + letter.length]); }
    at += letter.length;
  }
  const hit = find(letters);
  if (!hit) return null;
  const start = from[hit[0]][0], end = from[hit[1] - 1][1], line = part => part.replace(/\s+/g, ' ');
  const half = place => place > 0 && place < text.length && /[\udc00-\udfff]/.test(text[place]) && /[\ud800-\udbff]/.test(text[place - 1]);
  let first = Math.max(0, start - BEFORE), last = Math.min(text.length, end + AFTER);
  if (half(first)) first += 1;
  if (half(last)) last -= 1;
  const lead = `${first > 0 ? '…' : ''}${line(text.slice(first, start)).trimStart()}`, found = line(text.slice(start, end));
  return { snippet: `${lead}${found}${line(text.slice(end, last)).trimEnd()}${last < text.length ? '…' : ''}`, match: { start: lead.length, end: lead.length + found.length } };
}

// Nobody said these, or not yet (helper/egdesk-chat-store.mjs spokenWords).
const UNSAID = new Set(['streaming', 'submitting', 'unconfirmed', 'failed', 'error', 'interrupted', 'cancelled']);
const spoken = message => Boolean(message && ['user', 'assistant'].includes(message.role) && !UNSAID.has(message.status)
  && message.presentation !== 'notice' && message.kind !== 'workNote' && message.phase !== 'commentary');
const speakerOf = value => value === 'user' || value === 'assistant' ? value : '';
const keyOf = (...place) => JSON.stringify(place);
const flats = new WeakMap(); // message → { text, words }: at every key all loaded words are looked through

// Only the names shown under the original message. Never search the source path, contents or ids.
const nameOr = (value, fallback) => (typeof value === 'string' && value.trim()) || fallback;
function attachmentNames(message, references) {
  const names = [];
  for (const ref of Array.isArray(references) ? references : []) {
    if (ref?.localSource || ref?.snapshotId || ref?.sourceId) names.push(nameOr(ref.localSource?.label, '브리핑 근거'));
  }
  if (message.role === 'user' && Array.isArray(message.pictures)) {
    for (const picture of message.pictures) if (picture?.pictureId || picture?.name) names.push(nameOr(picture.name, '그림'));
  }
  return names;
}

function preview(value) {
  const line = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  return { snippet: line.length > AFTER ? `${line.slice(0, AFTER).replace(/[\ud800-\udbff]$/, '')}…` : line, match: null };
}

/**
 * The loaded messages of the ordinary talks with this Agent that hold the words, newest first.
 * { speaker, day, attachments, query, limit } filters by role, local day and attachment (also by name), even without words.
 * textOf(message): its words as the screen shows them; referencesOf(message): inputs shown under the message; skip(message): what the screen itself put there.
 * attachable: null where only the helper can say (it looks again before it sends), false for words that are not stored yet and so have no place to name. A message without any id cannot be told from another: it is left out.
 */
export function loadedTalkResults(rooms, value, { agentId, textOf, referencesOf = message => message.inputReferences, skip = () => false, limit = LOADED }) {
  const attachments = value?.attachments === true, day = value?.day, speaker = speakerOf(value?.speaker);
  const { key } = talkQuery(typeof value === 'object' ? value?.query : value), found = [];
  if (!key && !attachments && !day && !speaker) return found;
  const find = key ? finder(key) : null;
  for (const room of Array.isArray(rooms) ? rooms : []) {
    if (!room?.id || !isStreamRoom(room, agentId) || !Array.isArray(room.messages)) continue;
    for (const message of room.messages) {
      if (!spoken(message) || !(message.localMessageId || message.id)) continue;
      if (speaker && message.role !== speaker) continue;
      if (day && dayKey(message.createdAt) !== day) continue;
      if (skip(message)) continue;
      let names = attachments ? attachmentNames(message, referencesOf(message)) : null;
      if (attachments && !names.length) continue;
      const text = textOf(message) || '';
      // A picture sent on its own still has a place on that day. Never draw an empty row.
      if (!attachments && !find && !text.trim()) {
        names = attachmentNames(message, referencesOf(message));
        if (!names.length) continue;
      }
      const byName = find && names?.find(name => find(flat(name)));
      if (find && !byName) {
        if (!text) continue;
        let kept = flats.get(message);
        if (kept?.text !== text) flats.set(message, kept = { text, words: flat(text) });
        if (!find(kept.words)) continue;
      }
      found.push({ room, message, text, names, byName, ts: Number.isFinite(message.createdAt) ? message.createdAt : 0 });
    }
  }
  const take = Number.isInteger(value?.limit) ? value.limit : limit;
  return found.sort((a, b) => b.ts - a.ts).slice(0, take).flatMap(({ room, message, text, names, byName, ts }) => {
    const shown = find && !byName ? piece(text, find) : preview(text);
    if (!shown) return [];
    if (names) {
      const label = (byName && piece(byName, find)) || preview(byName || names[0]);
      if (names.length > 1) label.snippet += AGENT_TALK_SEARCH_TEXT.otherAttachments(names.length - 1);
      shown.attachment = label;
    }
    const clientThreadId = message.boundSeq?.key || clientThreadBinding(room), localMessageId = message.localMessageId || null, messageId = message.id || localMessageId;
    const project = agentId === DIRECT_TALK ? null : replyProjectForMessage(room, message, { named: true }); // one on a talk without an Agent is left from the Agent that was taken off it
    return [{ key: localMessageId ? keyOf(clientThreadId, localMessageId) : keyOf(clientThreadId, null, messageId), clientThreadId, localMessageId, threadId: room.id, messageId,
      role: message.role, ...shown, ts, project, agentId: null, attachable: localMessageId && !names ? null : false, heldBack: localMessageId ? null : 'notStored' }];
  });
}

// ---- together with what the helper found

const isPlace = value => typeof value === 'string' && value.trim() !== '' && value.length <= 300 && !value.includes('\0');
function storedResult(row) {
  if (!isPlace(row?.clientThreadId) || !isPlace(row.localMessageId) || !['user', 'assistant'].includes(row.role) || typeof row.snippet !== 'string') return [];
  const { start, end } = row.match ?? {}, { projectId, title } = row.project ?? {};
  return [{ key: keyOf(row.clientThreadId, row.localMessageId), clientThreadId: row.clientThreadId, localMessageId: row.localMessageId, threadId: null, messageId: row.localMessageId, role: row.role, snippet: row.snippet,
    match: Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= row.snippet.length ? { start, end } : null, ts: Number.isFinite(row.ts) ? row.ts : 0,
    project: typeof projectId === 'string' && typeof title === 'string' ? { projectId, title } : null, agentId: typeof row.agentId === 'string' ? row.agentId : null,
    attachable: row.attachable === true, heldBack: row.attachable === true ? null : ['forgotten', 'otherAgent'].includes(row.heldBack) ? row.heldBack : 'unknown' }];
}

/**
 * One list, newest first, each message (clientThreadId + localMessageId) once. The helper says what may be done with it; the loaded one knows where it stands on the screen (threadId, messageId).
 * complete: the helper looked through everything. What it does not have then, it would refuse as a quote.
 */
export function mergeTalkResults({ loaded = [], stored = [], complete = false } = {}) {
  const rows = new Map();
  for (const row of stored.flatMap(storedResult)) if (!rows.has(row.key)) rows.set(row.key, row);
  for (const row of loaded) {
    const same = rows.get(row.key);
    rows.set(row.key, same ? { ...same, threadId: row.threadId, messageId: row.messageId } : complete && row.attachable !== false ? { ...row, attachable: false, heldBack: 'unknown' } : row);
  }
  return [...rows.values()].sort((a, b) => b.ts - a.ts);
}

/** When it was said: '오늘 · 오전 9:41', '어제 오후 3:00', '11월 16일 오후 3:00'. */
export function talkWhen(at, now, { formatTime } = {}) {
  const options = formatTime ? { formatTime } : undefined, day = dayLabel(at, now, options), today = dayLabel(at, at, options);
  return !day || day === today ? day : `${day} ${today.slice(today.indexOf(' · ') + 3)}`;
}

/**
 * The search of one Agent's talk. fetchPage({ agentId, query, limit, cursor }) → GET /chat/history/search; findLoaded(query) → loadedTalkResults; setTimer(run, ms) → id; clearTimer(id); changed(): draw again.
 * view().status: 'idle' (no words), 'searching' (the loaded words stand there, the bridge is asked), 'ready', 'local' (the bridge did not answer: only the loaded words).
 * Attachment search and filters without words are local only. A filter object distinguishes scopes when the screen restores the scroll position.
 * An answer counts only for the words that stand in the field now, whatever order the answers come in.
 */
export function createTalkSearch({ agentId, fetchPage, findLoaded = () => [], setTimer, clearTimer, changed = () => {}, delayMs = TALK_SEARCH_DELAY_MS, limit = PAGE }) {
  const IDLE = Object.freeze({ status: 'idle', query: '', key: '', loaded: [], stored: [], cursor: null, loadingMore: false, moreFailed: false });
  const empty = { ...talkQuery(''), attachments: false, day: '', speaker: '' };
  let shown = IDLE, rows = [], text = '', wanted = empty, timer = null, turn = 0;
  const put = (next) => {
    shown = next;
    rows = mergeTalkResults({ loaded: next.loaded, stored: next.stored, complete: next.status === 'ready' && !next.cursor });
    if (next.speaker) rows = rows.filter(row => row.role === next.speaker);
    if (next.day) rows = rows.filter(row => dayKey(row.ts) === next.day);
  };
  const stopTimer = () => { if (timer !== null) clearTimer(timer); timer = null; };
  const localOnly = () => wanted.attachments || Boolean((wanted.day || wanted.speaker) && !wanted.key);
  const currentQuery = () => wanted.attachments || wanted.day || wanted.speaker ? wanted : wanted.query;
  const showLoaded = (base = { ...IDLE, status: 'searching' }) => {
    const query = currentQuery();
    put({ ...base, ...wanted, query, loaded: findLoaded(query) });
    changed();
  };
  const showLocal = (take = LOADED) => {
    const loaded = findLoaded({ ...wanted, limit: take + 1 });
    // With words but no bridge, keep local paging and the retry action together.
    const status = wanted.attachments ? 'attachments' : wanted.key ? 'local' : wanted.day ? 'day' : 'speaker';
    put({ ...IDLE, ...wanted, query: currentQuery(), status, loaded: loaded.slice(0, take), take, hasMore: loaded.length > take });
    changed();
  };
  async function read(cursor) {
    try {
      const page = await fetchPage({ agentId, query: wanted.query, limit, cursor });
      return Array.isArray(page?.results) ? { stored: page.results, cursor: page.hasMore === true && typeof page.nextCursor === 'string' && page.nextCursor || null } : null;
    } catch { return null; }
  }
  const sameSearch = (a, b) => a.key === b.key && a.attachments === b.attachments && a.day === b.day && a.speaker === b.speaker;
  async function ask() {
    stopTimer();
    if (localOnly()) return showLocal();
    if (!sameSearch(shown, wanted) || shown.status !== 'searching') showLoaded();
    const mine = turn, page = await read(null);
    if (mine !== turn) return;
    if (!page) return showLocal();
    put({ ...shown, ...page, status: 'ready' });
    changed();
  }
  async function readMore() {
    put({ ...shown, loadingMore: true, moreFailed: false });
    changed();
    const mine = turn, page = await read(shown.cursor);
    if (mine !== turn) return;
    put(page ? { ...shown, stored: [...shown.stored, ...page.stored], cursor: page.cursor, loadingMore: false } : { ...shown, loadingMore: false, moreFailed: true });
    changed();
  }

  const api = {
    view: () => ({ text, query: shown.query, status: shown.status, rows, hasMore: shown.hasMore || shown.cursor !== null, loadingMore: shown.loadingMore, moreFailed: shown.moreFailed }),
    /** The field holds these words now. composing: the last syllable is still being made, so nothing runs until the hand rests; what was found stays until then. */
    type(value, { composing = false, attachments = false, day = '', speaker = '' } = {}) {
      text = String(value ?? '');
      const next = { ...talkQuery(text), attachments, day, speaker: speakerOf(speaker) };
      if (sameSearch(next, wanted)) {
        if (!composing && timer !== null && localOnly()) void ask();
        else if (!composing && timer !== null && !sameSearch(shown, wanted)) showLoaded();
        return;
      }
      // The bridge searches words only. Keep its pages (and pending answer) when the day or speaker changes.
      const sameWords = next.key && next.key === wanted.key && next.key === shown.key && !attachments && !wanted.attachments && !shown.attachments;
      wanted = next;
      if (sameWords && !composing) return shown.status === 'local' ? showLocal() : showLoaded(shown);
      turn += 1;
      stopTimer();
      if (localOnly() && !composing) { showLocal(); return; }
      if (!next.key && !localOnly()) { put(IDLE); changed(); return; }
      timer = setTimer(ask, delayMs);
      if (!composing) showLoaded();
    },
    /** Enter: what waits for the hand to rest runs now. */
    submit() { if (timer === null) return api.retry(); void ask(); return true; },
    /** Once more after the bridge did not answer. */
    retry() { if (shown.status !== 'local' || timer !== null) return false; turn += 1; void ask(); return true; },
    /** The next older page. */
    more() {
      if (timer !== null) return false;
      if (shown.hasMore) { showLocal(shown.take + LOADED); return true; }
      if (shown.status !== 'ready' || !shown.cursor || shown.loadingMore) return false;
      void readMore(); return true;
    },
    close() { turn += 1; stopTimer(); text = ''; wanted = empty; put(IDLE); },
  };
  return api;
}

/**
 * The past words put on the next message, each talk (threadId) on its own. Only their places leave the screen: what they say is read again by the helper.
 * add → 'added', 'already', 'full' (MAX_QUOTED_TALK), 'unavailable'.
 */
export function createQuotedTalk() {
  const byThread = new Map();
  const of = threadId => byThread.get(threadId) ?? [];
  const put = (threadId, rows) => { if (rows.length) byThread.set(threadId, rows); else byThread.delete(threadId); };
  const has = (threadId, row) => of(threadId).some(quote => quote.key === keyOf(row?.clientThreadId, row?.localMessageId));
  return {
    list: threadId => [...of(threadId)],
    has,
    full: threadId => of(threadId).length >= MAX_QUOTED_TALK,
    add(threadId, row) {
      if (!threadId || !isPlace(row?.clientThreadId) || !isPlace(row.localMessageId) || row.attachable === false) return 'unavailable';
      if (has(threadId, row)) return 'already';
      if (of(threadId).length >= MAX_QUOTED_TALK) return 'full';
      put(threadId, [...of(threadId), { ...row, key: keyOf(row.clientThreadId, row.localMessageId) }]);
      return 'added';
    },
    remove(threadId, key) {
      const kept = of(threadId).filter(quote => quote.key !== key), gone = kept.length < of(threadId).length;
      put(threadId, kept);
      return gone;
    },
    /** sent: what referencedTalk gave for the message that went out; what was put on since then stays. */
    clear(threadId, sent = null) { put(threadId, sent ? of(threadId).filter(quote => !sent.some(one => keyOf(one.clientThreadId, one.localMessageId) === quote.key)) : []); },
    /** The field `referencedTalk` of POST /chat/send. Empty: leave the field out. */
    referencedTalk: threadId => of(threadId).map(({ clientThreadId, localMessageId }) => ({ clientThreadId, localMessageId })),
  };
}
