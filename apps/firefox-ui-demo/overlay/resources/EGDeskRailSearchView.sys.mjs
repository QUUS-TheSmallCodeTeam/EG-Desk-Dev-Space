// Rail search view rules (UX-04): the scope chips under the field, the
// "ask an Agent" row that keeps the field's promise, and how a request joins a
// draft. Pure: no DOM and no Chat state is touched here.

export const RAIL_SEARCH_SCOPES = Object.freeze([
  Object.freeze({ id: 'all', label: '전체', title: '이 컴퓨터에서 먼저 찾습니다. 웹 검색이나 주소 이동은 해당 행을 열 때만 실행합니다.' }),
  Object.freeze({ id: 'canvas', label: '카드', title: '지금 캔버스에 열려 있는 카드에서만 찾기' }),
  Object.freeze({ id: 'boards', label: '저장한 보드', title: '저장한 보드와 그 안에 저장된 브라우저, 메모, 차트에서만 찾기' }),
]);

export function normalizeScope(scope) {
  return RAIL_SEARCH_SCOPES.some(entry => entry.id === scope) ? scope : 'all';
}

export function scopeLabel(scope) {
  const id = normalizeScope(scope);
  return RAIL_SEARCH_SCOPES.find(entry => entry.id === id).label;
}

// A row with `saved: false` is a Board that was never saved.
function scopeAllows(scope, result) {
  if (scope === 'canvas') return result.type === 'card';
  if (scope === 'boards') return result.type === 'history' || (result.type === 'agenda' && result.saved !== false);
  return true;
}

// Each letter as the keys that type it on a Korean keyboard, so a syllable still being typed can be compared key by key.
const LEAD_KEYS = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
const VOWEL_KEYS = 'ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅗㅏ ㅗㅐ ㅗㅣ ㅛ ㅜ ㅜㅓ ㅜㅔ ㅜㅣ ㅠ ㅡ ㅡㅣ ㅣ'.split(' ');
const TAIL_KEYS = ['', ...'ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ'.split(' ')];
const LONE_KEYS = { ㅘ: 'ㅗㅏ', ㅙ: 'ㅗㅐ', ㅚ: 'ㅗㅣ', ㅝ: 'ㅜㅓ', ㅞ: 'ㅜㅔ', ㅟ: 'ㅜㅣ', ㅢ: 'ㅡㅣ',
  ㄳ: 'ㄱㅅ', ㄵ: 'ㄴㅈ', ㄶ: 'ㄴㅎ', ㄺ: 'ㄹㄱ', ㄻ: 'ㄹㅁ', ㄼ: 'ㄹㅂ', ㄽ: 'ㄹㅅ', ㄾ: 'ㄹㅌ', ㄿ: 'ㄹㅍ', ㅀ: 'ㄹㅎ', ㅄ: 'ㅂㅅ' };
function typedKeys(text) {
  let keys = '';
  for (const char of text) {
    const n = char.charCodeAt(0) - 0xac00;
    keys += n >= 0 && n < 11172
      ? LEAD_KEYS[Math.floor(n / 588)] + VOWEL_KEYS[Math.floor(n / 28) % 21] + TAIL_KEYS[n % 28]
      : LONE_KEYS[char] || char;
  }
  return keys;
}

const searchable = value => String(value ?? '').normalize('NFC').toLowerCase();

// 2: the text holds the query. 1: it would, once the last Korean letter is typed to its end ("전ㅎ", "전호", "전활" on the way to "전화로"). 0: neither.
// Without the middle answer the rows come and go at every key. Korean words are spaced apart or not as people like, so spacing alone never hides one ("부품재고").
export function textMatch(value, query) {
  const text = searchable(value);
  const wanted = searchable(query);
  if (text.includes(wanted)) return 2;
  const last = wanted.at(-1);
  if (!/[ㄱ-ㅣ가-힣]/.test(last)) return 0;
  return nearText(text.replace(/\s+/g, ''), wanted.replace(/\s+/g, ''), last) ? 1 : 0;
}

function nearText(text, wanted, last) {
  const before = wanted.slice(0, -1);
  const keys = typedKeys(last);
  for (let at = text.indexOf(before); at >= 0; at = text.indexOf(before, at + 1)) {
    const next = at + before.length;
    if (next >= text.length) return false;
    if (typedKeys(text.slice(next, next + keys.length)).startsWith(keys)) return true;
  }
  return false;
}

const cleanText = value => String(value ?? '').replace(/\s+/g, ' ').trim();

// The recipient is never guessed: the conversation that is open on screen, or
// else the pinned Agent DM. With neither there is no request row.
export function askRecipient({ threads, activeThreadId, conversationOpen } = {}) {
  const list = (Array.isArray(threads) ? threads : []).filter(thread => thread && typeof thread.id === 'string' && thread.id);
  const open = conversationOpen ? list.find(thread => thread.id === activeThreadId) : null;
  const thread = open || list.find(item => item.pinned && item.type !== 'group') || null;
  if (!thread) return null;
  const name = cleanText(thread.title) || 'Agent';
  return {
    threadId: thread.id,
    name,
    label: thread.type === 'group' ? `${name} 대화에 요청` : `${name}에게 요청`,
    source: open ? 'open' : 'pinned',
  };
}

export function askRow(query, recipient) {
  const text = cleanText(query);
  if (!text || !recipient?.threadId) return null;
  return {
    key: `ask:${recipient.threadId}`,
    type: 'ask',
    section: 'Agent에게 요청',
    typeLabel: 'Agent',
    title: `${recipient.label}: ${text}`,
    subtitle: '대화 입력칸에 초안 넣기 · 보내기는 직접',
    help: `‘${recipient.name}’ 대화를 열고 이 글을 입력칸에 넣습니다. 보내기는 직접 누릅니다.`,
    hint: '⌘ Enter',
    active: false,
    threadId: recipient.threadId,
    text,
  };
}

// An existing draft is never replaced: the request goes on a new line, once.
export function mergeAskDraft(existing, text) {
  const current = typeof existing === 'string' ? existing : '';
  const add = String(text ?? '').trim();
  if (!add) return current;
  const body = current.replace(/\s+$/, '');
  if (!body.trim()) return add;
  if (body === add || body.endsWith(`\n${add}`)) return body;
  return `${body}\n${add}`;
}

// Found rows in their usual order, then the request row. The request row is
// last and is never cut by the limit; it is first only when it is alone.
export function composeResults({ scope, local = [], web = null, ask = null, navigation = false, limit = 14 } = {}) {
  const id = normalizeScope(scope);
  const found = (Array.isArray(local) ? local : []).filter(result => result && scopeAllows(id, result));
  const webRow = id === 'all' ? web : null;
  const ordered = webRow && navigation ? [webRow, ...found] : [...found, ...(webRow ? [webRow] : [])];
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 14;
  return ask ? [...ordered.slice(0, Math.max(0, safeLimit - 1)), ask] : ordered.slice(0, safeLimit);
}

// What the panel says when no row was found (the request row is not a found row).
export function emptyState({ scope, results = [] } = {}) {
  if ((Array.isArray(results) ? results : []).some(result => result && result.type !== 'ask')) return null;
  const id = normalizeScope(scope);
  return id === 'all'
    ? { message: '결과 없음', widenLabel: null }
    : { message: `'${scopeLabel(id)}' 범위에서 찾은 것이 없습니다`, widenLabel: '범위를 전체로' };
}

// The panel shows 6 rows at first and [더 보기] adds 6 more. The request row
// keeps its last place on every page (it counts as one of the rows).
export const RAIL_SEARCH_PAGE_ROWS = 6;
export function pageResults(results = [], visibleLimit = RAIL_SEARCH_PAGE_ROWS) {
  const limit = Number.isInteger(visibleLimit) && visibleLimit >= RAIL_SEARCH_PAGE_ROWS ? visibleLimit : RAIL_SEARCH_PAGE_ROWS;
  const list = Array.isArray(results) ? results.filter(Boolean) : [];
  const ask = list.find(result => result.type === 'ask') || null;
  const found = list.filter(result => result !== ask);
  const room = ask ? limit - 1 : limit;
  const rows = [...found.slice(0, room), ...(ask ? [ask] : [])];
  const hidden = Math.max(0, found.length - room);
  return { rows, hidden, moreLabel: hidden ? `더 보기 (${hidden}개)` : null };
}
export const nextVisibleLimit = visibleLimit =>
  (Number.isInteger(visibleLimit) && visibleLimit >= RAIL_SEARCH_PAGE_ROWS ? visibleLimit : RAIL_SEARCH_PAGE_ROWS) + RAIL_SEARCH_PAGE_ROWS;

// Korean (and other) IME: a key that belongs to the composition never runs a
// row. Gecko may deliver compositionend just before the committing Enter, so
// an Enter right after the composition ended is held too.
export const RAIL_SEARCH_IME_COMMIT_GUARD_MS = 80;
export function imeHoldsKey({ key, isComposing = false, keyCode = 0, composing = false, endedAt = 0, now = 0 } = {}) {
  if (isComposing || keyCode === 229 || composing) return true;
  return key === 'Enter' && Number.isFinite(endedAt) && endedAt > 0 && now - endedAt >= 0 && now - endedAt < RAIL_SEARCH_IME_COMMIT_GUARD_MS;
}

// Command Palette quick-jump actions (Cmd+K): searchable Korean & English
// commands that appear in 'all' scope when matching keywords (or browsing via `>`),
// without disturbing 'canvas' ('카드') or 'boards' ('저장한 보드') scopes.
export const RAIL_SEARCH_QUICK_ACTIONS = Object.freeze([
  Object.freeze({
    id: 'resource-utilization-brief',
    key: 'action:resource-utilization-brief',
    type: 'action',
    section: '빠른 실행',
    typeLabel: '실행',
    title: '자원 현황 브리프 열기',
    subtitle: '기기 CPU · 메모리 상태와 할당량 초기화 일정을 브리프로 엽니다',
    hint: 'Enter',
    keywords: Object.freeze(['자원', '현황', '브리프', '할당량', '메모리', 'CPU', 'resource']),
  }),
  Object.freeze({
    id: 'ontology-resource-timeline',
    key: 'action:ontology-resource-timeline',
    type: 'action',
    section: '빠른 실행',
    typeLabel: '실행',
    title: '기기·사용량과 최근 기억 보기',
    subtitle: '기억 지도의 기기·사용량 화면을 바로 엽니다',
    hint: 'Enter',
    keywords: Object.freeze(['기기', '사용량', '실물', '시간축', '온톨로지', '기억', '초기화', 'timeline']),
  }),
]);

function quickActionMatches(action, q) {
  if (!action || !q) return false;
  const title = cleanText(action.title).toLowerCase();
  const keywords = (Array.isArray(action.keywords) ? action.keywords : [])
    .map(kw => cleanText(kw).toLowerCase())
    .filter(Boolean);
  if (textMatch(title, q) || keywords.some(kw => textMatch(kw, q) === 1)) return true;
  if (keywords.some(kw => kw === q || q.includes(kw) || (q.length >= 3 && kw.includes(q)))) return true;
  const tokens = q.split(' ').filter(Boolean);
  if (tokens.length > 1) {
    return tokens.every(tok => tok.length >= 2 && (title.includes(tok) || keywords.some(kw => kw === tok || tok.includes(kw) || (tok.length >= 3 && kw.includes(tok)))));
  }
  return false;
}

export function matchQuickActions(query, { actions = RAIL_SEARCH_QUICK_ACTIONS, handlers = {} } = {}) {
  const raw = cleanText(query);
  if (!raw) return [];
  const list = Array.isArray(actions) ? actions.filter(Boolean) : [];
  if (!list.length) return [];

  const browseMode = raw.startsWith('>');
  const normalized = (browseMode ? cleanText(raw.slice(1)) : raw).toLowerCase();
  if (!browseMode && normalized.length < 2) return [];

  const matched = browseMode && !normalized
    ? list
    : list.filter(action => quickActionMatches(action, normalized));

  const handlerMap = handlers && typeof handlers === 'object' ? handlers : {};
  return matched.map(action => {
    const handler = Object.hasOwn(handlerMap, action.id) && typeof handlerMap[action.id] === 'function' ? handlerMap[action.id] : null;
    return {
      key: action.key || `action:${action.id}`,
      id: action.id,
      type: action.type || 'action',
      section: action.section || '빠른 실행',
      typeLabel: action.typeLabel || '실행',
      title: action.title,
      subtitle: action.subtitle || '',
      hint: action.hint || 'Enter',
      active: false,
      ...(handler ? { execute: () => handler(action) } : {}),
    };
  });
}
