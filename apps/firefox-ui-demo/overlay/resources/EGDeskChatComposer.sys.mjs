// EG-Desk Chat composer: the '@' list (CHAT-03, D-M2).
//
// In a Board Thread the person calls an Agent by name; only the Agents named
// answer. EGDeskThreadRouting reads '@이름' out of a sent bubble; this module is
// the writing side: which names the room offers, which '@…' the caret is in,
// what the list shows and what choosing a row puts in the draft. Pure — the
// surface script owns the textarea and the list element.
import { BOARD_ADDRESS_START, boardAddresses, boardEngineLabel, boardLiteralMasked, boardMemberEngineId, boardStoreMembers } from './EGDeskBoardThread.sys.mjs';
import { profileRunnable } from './EGDeskChatState.sys.mjs';

export const MENTION_LIST_LABEL = '부를 대상';
export const MAX_MENTION_QUERY = 40;
export const ATTACHMENT_CHIP_REMOVE_GLYPH = '×';
const AGENT_HINT = 'Agent';
const CONTROL_BIDI_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const KO_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키'];
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const KO_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(?:${[...new Set(KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|redacted|REDACTED)\\])\\S+`,
  'g',
);
const SECRET_PATTERNS = [
  ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g],
  ['[key]', /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi],
  ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g],
  ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g],
  ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/g],
  ['[key]', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi],
  ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@[^\s)"'`,]*/gi],
  ['[token]', /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi],
  ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
  ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
  ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*(?:[A-Za-z0-9_.-]+=[^\s;"']*(?:;[ \t]*[A-Za-z0-9_.-]+=[^\s;"']*)*|[^\s;"'\r\n]+)/gi],
  ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
  ['[token]', /([?&](?:code|token|access_token|refresh_token|id_token|api_key|apikey|secret|password|passwd|auth|key)=)[^&#\s"'<>]+/gi],
  ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
  ['[token]', KO_SECRET_RE],
];
const safeProp = (obj, key) => {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
};
const sanitizeChipText = value => {
  if (typeof value !== 'string') return '';
  let out = value
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
    .replace(CONTROL_BIDI_RE, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
  for (const [mark, re] of SECRET_PATTERNS) {
    out = mark === '[token]' && re.source.startsWith('([?&]')
      ? out.replace(re, '$1[token]')
      : out.replace(re, mark);
  }
  return out;
};
const fold = value => {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC').toLocaleLowerCase();
};
const ALLOWED_SEND_SCOPE_ORIGINS = new Set(['attached', 'briefing', 'changed']);

const GENERIC_ATTACHMENT_LABELS = new Set([
  '브라우저',
  'browser',
  '파일',
  'file',
  '메모',
  'memo',
  '카드',
  'card',
  '웹페이지',
  'page',
  '새 탭',
  'new tab',
  'about:blank',
]);

function isGenericAttachmentLabel(value) {
  const clean = typeof value === 'string' ? value.trim() : '';
  return !clean || GENERIC_ATTACHMENT_LABELS.has(fold(clean));
}

function firstReadableLine(value, maxChars = 36) {
  if (typeof value !== 'string') return '';
  const line = sanitizeChipText(value.slice(0, 2048))
    .split(/\r?\n/)
    .map(part => part.replace(/\s+/g, ' ').trim())
    .find(Boolean) || '';
  if (!line) return '';
  const cps = [...line];
  return cps.length > maxChars ? `${cps.slice(0, maxChars - 1).join('').trimEnd()}…` : line;
}

function stripAttachmentNoise(label) {
  let clean = firstReadableLine(label, 64);
  if (!clean) return '';
  if (clean.endsWith(' · 작업사본')) {
    const trimmed = clean.slice(0, -' · 작업사본'.length).trim();
    if (trimmed) clean = trimmed;
  }
  if (clean.startsWith('브라우저 · ')) {
    const trimmed = clean.slice('브라우저 · '.length).trim();
    if (trimmed) clean = trimmed;
  }
  return clean;
}

function extractAttachmentRefTitle(source) {
  const ref = safeProp(source, 'sourceRef');
  const rawPath = safeProp(ref, 'path') ?? safeProp(source, 'path');
  const pathVal = typeof rawPath === 'string' ? sanitizeChipText(rawPath).trim() : '';
  if (pathVal) {
    const leaf = pathVal.split(/[\\/]/).filter(Boolean).pop();
    if (leaf && !isGenericAttachmentLabel(leaf)) return leaf;
  }
  const rawUri = safeProp(ref, 'uri') ?? safeProp(ref, 'url') ?? safeProp(source, 'uri') ?? safeProp(source, 'url');
  const uriVal = typeof rawUri === 'string' ? rawUri.trim() : '';
  if (uriVal) {
    try {
      const parsed = new URL(uriVal);
      if (parsed.protocol === 'file:') {
        const rawLeaf = parsed.pathname.split('/').filter(Boolean).pop() || '';
        let decoded = rawLeaf;
        try { decoded = decodeURIComponent(rawLeaf); } catch {}
        decoded = firstReadableLine(decoded, 64);
        if (decoded && !isGenericAttachmentLabel(decoded)) return decoded;
      } else if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        const host = firstReadableLine(parsed.hostname.replace(/^www\./i, ''), 64);
        if (host === '127.0.0.1' || host === 'localhost') {
          const seg = parsed.pathname.split('/').filter(Boolean).pop() || '';
          let decodedSeg = seg;
          try { decodedSeg = decodeURIComponent(seg); } catch {}
          decodedSeg = firstReadableLine(decodedSeg, 64);
          if (decodedSeg && !isGenericAttachmentLabel(decodedSeg)) return decodedSeg;
          return firstReadableLine(parsed.host || host, 64);
        }
        if (host && !isGenericAttachmentLabel(host)) return host;
      }
    } catch {
      /* ignore unparseable uri */
    }
  }
  return '';
}

function resolveAttachmentDisplayTitle(source, fallbackHint = '') {
  const rawLabel = stripAttachmentNoise(safeProp(source, 'label'));
  const hint = stripAttachmentNoise(fallbackHint);
  const explicitTitle = stripAttachmentNoise(
    safeProp(source, 'title') || safeProp(source, 'pageTitle') || safeProp(source, 'fileName') || safeProp(source, 'memoTitle') || safeProp(source, 'memoText') || '',
  );
  if (rawLabel && !isGenericAttachmentLabel(rawLabel)) return rawLabel;
  if (hint && !isGenericAttachmentLabel(hint)) return hint;
  if (explicitTitle && !isGenericAttachmentLabel(explicitTitle)) return explicitTitle;
  const fromRef = extractAttachmentRefTitle(source);
  if (fromRef) return fromRef;
  const kind = safeProp(source, 'kind');
  if (kind === 'memo') {
    const viewId = safeProp(safeProp(source, 'sourceRef'), 'viewId') ?? safeProp(source, 'id');
    const numMatch = typeof viewId === 'string' || typeof viewId === 'number' ? /(\d+)$/.exec(String(viewId)) : null;
    if (numMatch) return `메모 #${numMatch[1]}`;
    return '메모';
  }
  if (kind === 'ontology') return '기억 지도';
  if (rawLabel) return rawLabel;
  if (kind === 'browser') return '브라우저';
  if (kind === 'file') return '파일';
  return '';
}

// Compact composer attachment chip copy: keeps the card's real human title crisp
// on the pill while preserving unsent context for the accessible title tooltip.
// operateEnded: the person allowed operating and that is over; the chip keeps saying which of the two it is.
export function formatAttachmentChipLabel(source, fallbackHint = '', { operateEnded = false } = {}) {
  const label = resolveAttachmentDisplayTitle(source, fallbackHint);
  const interact = safeProp(source, 'kind') === 'browser' && safeProp(source, 'browserToolPermission') === 'interact';
  return `${label}${interact ? ` · 조작 허용${operateEnded ? ' 끝남' : ''}` : ''}`;
}

export function formatAttachmentChipTitle(source, location = '', fallbackHint = '') {
  const loc = typeof location === 'string' ? sanitizeChipText(location).replace(/\s+/g, ' ').trim() : '';
  const resolved = resolveAttachmentDisplayTitle(source, fallbackHint);
  const base = loc
    ? (resolved && !isGenericAttachmentLabel(resolved) && !fold(loc).includes(fold(resolved))
      ? `${resolved} · ${loc}`
      : loc)
    : resolved;
  return base ? `${base} · 미전송` : '미전송';
}

// Offer only selections that produce a single explicit profile address. The
// room-engine fallback is not a person to call; nor are self or legacy names.
// engineId: the AI a word sent now goes to. A room with no AI chosen yet carries none itself, and its list then offered names that the send refused.
export function mentionNames(thread, selfMember = '나', opts = {}) {
  const { profiles, claudeBoard = false, engineId = null, boardMultiCollab = false } = opts && typeof opts === 'object' ? opts : {};
  // Round k (L80, EGDESK_CLAUDE_BOARD): a Claude room offers its Agents like a Codex room; off, it offers none. EGDESK_BOARD_MULTI_COLLAB: a room of any engine offers Agents of every engine.
  if (thread?.type !== 'group' || ((engineId || thread.engineId) === 'claude' && claudeBoard !== true && boardMultiCollab !== true)) return [];
  const members = boardStoreMembers(thread, { selfName: selfMember });
  const runnable = Array.isArray(profiles) ? new Set(profiles.filter(profileRunnable).map(profile => profile.id)) : null;
  return members.flatMap(({ profileId, label: name }) => {
    if (!profileId || !name || name === selfMember || (runnable && !runnable.has(profileId))) return [];
    const { invalid, mentioned } = boardAddresses('@' + name, members);
    return !invalid && mentioned.length === 1 && mentioned[0].profileId === profileId ? [name] : [];
  });
}

// EGDESK_BOARD_MULTI_COLLAB: the engine each offered name answers with ({ '솔빛': 'Codex' }), for the hints of nextMention. null with the switch off.
export function mentionEngineHints(thread, selfMember = '나', opts = {}) {
  if (opts?.boardMultiCollab !== true) return null;
  const hints = Object.create(null), offered = new Set(mentionNames(thread, selfMember, opts));
  for (const { profileId, label } of offered.size ? boardStoreMembers(thread, { selfName: selfMember }) : []) {
    if (profileId && offered.has(label)) hints[label] = boardEngineLabel(boardMemberEngineId(thread, profileId, { profiles: opts.profiles, engine: opts.engineId }));
  }
  return hints;
}

// Names that start with the query first, then names that contain it.
export function mentionMatches(names, query) {
  const wanted = fold(typeof query === 'string' ? query : '');
  const list = Array.isArray(names) ? names.filter(name => typeof name === 'string' && name.length > 0) : [];
  if (!wanted) return list;
  const starts = list.filter(name => fold(name).startsWith(wanted));
  return [...starts, ...list.filter(name => !starts.includes(name) && fold(name).includes(wanted))];
}

// The '@…' the caret is typing on its own line: { start, end, query } or null.
// A name may hold a space ('디자인 리뷰어'), so a space continues the query only
// while the text so far still starts one of the names.
export function mentionQueryAt(text, caret, names = []) {
  const source = typeof text === 'string' ? text : '';
  const end = Math.max(0, Math.min(Number.isInteger(caret) ? caret : source.length, source.length));
  if (!end) return null;
  const lineStart = source.lastIndexOf('\n', end - 1) + 1;
  const start = source.lastIndexOf('@', end - 1);
  if (start < lineStart) return null;
  if (start > 0 && !BOARD_ADDRESS_START.test(source[start - 1])) return null;
  const query = source.slice(start + 1, end);
  if ([...query].length > MAX_MENTION_QUERY) return null;
  const nameList = Array.isArray(names) ? names : [];
  if (/\s/u.test(query) && !nameList.some(name => typeof name === 'string' && name && fold(name).startsWith(fold(query)))) return null;
  if (boardLiteralMasked(source)[start] !== '@') return null;
  return { start, end, query };
}

export const emptyMention = () => ({ open: false, start: null, end: null, query: '', items: [], index: 0, dismissedStart: null });

// The list after the text or the caret changed. `active` is false while the
// composer is not the focused control (the list hides but remembers its row).
// A list never opens while a Korean syllable is being composed; one already
// open keeps narrowing with it. An '@' closed with Escape stays closed until
// the caret leaves it.
export function nextMention(prev, opts = {}) {
  const { names = [], text = '', caret = 0, selectionEnd = null, active = true, composing = false, hints = null } = opts && typeof opts === 'object' ? opts : {};
  const before = prev && typeof prev === 'object' ? prev : emptyMention();
  if (!active) return { ...before, open: false, items: [] };
  const nameList = Array.isArray(names) ? names : [];
  const collapsed = selectionEnd == null || selectionEnd === caret;
  const mention = nameList.length && collapsed ? mentionQueryAt(text, caret, nameList) : null;
  if (!mention) return emptyMention();
  const dismissedStart = before.dismissedStart === mention.start ? before.dismissedStart : null;
  const matches = mentionMatches(nameList, mention.query);
  const open = dismissedStart === null && matches.length > 0 && (before.open || !composing);
  const sameQuery = before.start === mention.start && before.query === mention.query;
  const priorIndex = Number.isInteger(before.index) ? before.index : 0;
  return {
    open, ...mention, dismissedStart,
    items: open ? matches.map(name => ({ name, kind: 'agent', label: `@${name}`, hint: hints && Object.hasOwn(hints, name) && hints[name] || AGENT_HINT })) : [],
    index: sameQuery ? Math.max(0, Math.min(priorIndex, Math.max(0, matches.length - 1))) : 0,
  };
}

// ↑↓ on an open list; the ends wrap.
export function moveMention(state, delta) {
  const count = state?.open && Array.isArray(state.items) ? state.items.length : 0;
  if (!count || !Number.isInteger(delta)) return state;
  const current = Number.isInteger(state.index) ? state.index : 0;
  return { ...state, index: (((current + delta) % count) + count) % count };
}

// Escape: this '@' stays closed while it is still being typed.
export const dismissMention = state => ({ ...(state || emptyMention()), open: false, items: [], dismissedStart: state?.start ?? null });

// Choosing a name: '@이름' and one space replace the typed '@…'; the caret lands after the space.
export function applyMention(text, state, name) {
  const source = typeof text === 'string' ? text : '';
  if (!state || typeof name !== 'string' || !name
      || !Number.isInteger(state.start) || state.start < 0 || state.start > source.length
      || !Number.isInteger(state.end) || state.end < state.start || state.end > source.length) {
    return { text: source, caret: source.length };
  }
  const head = `${source.slice(0, state.start)}@${name}`, tail = source.slice(state.end);
  return { text: `${head}${/^[^\S\n]/u.test(tail) ? '' : ' '}${tail}`, caret: head.length + 1 };
}

// What a key does to an open list: 'next' | 'prev' | 'pick' | 'close', or null
// when the key is the editor's (no list, a syllable in composition, a modifier).
export function mentionKeyAction(event, open) {
  if (!open || !event || typeof event !== 'object') return null;
  const isComposing = safeProp(event, 'isComposing') === true
    || safeProp(event, 'keyCode') === 229
    || safeProp(event, 'which') === 229
    || safeProp(event, 'key') === 'Process';
  if (isComposing || safeProp(event, 'ctrlKey') || safeProp(event, 'metaKey') || safeProp(event, 'altKey')) return null;
  const key = safeProp(event, 'key');
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'prev';
  if (key === 'Escape') return 'close';
  if ((key === 'Enter' || key === 'Tab') && !safeProp(event, 'shiftKey')) return 'pick';
  return null;
}

// ── CTX-04 pre-send scope preview ──
// One <details> above the input: what this send gives the Agent (its chip in
// the tray takes it off), and earlier sources that changed since they were sent
// (pressing one attaches it again). The model is EGDeskInputContext
// sendScopePreview; the host owns attaching. textContent only.
export function renderSendScope(opts = {}) {
  const { document, model, open = false, onAdd, onToggle } = opts && typeof opts === 'object' ? opts : {};
  if (!document?.createElement) throw new TypeError('renderSendScope requires a document');
  if (!model || typeof model !== 'object') return null;
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const details = make('details', 'egd-chat-send-scope');
  details.setAttribute('data-testid', 'chat-send-scope');
  details.setAttribute('data-count', String(Number.isFinite(model.sentCount) ? model.sentCount : 0));
  details.setAttribute('data-changed', String(Number.isFinite(model.changedCount) ? model.changedCount : 0));
  if (open) details.open = true;
  const summary = make('summary', 'egd-chat-send-scope-summary', sanitizeChipText(model.summary));
  details.append(summary);
  if (typeof onToggle === 'function') details.addEventListener('toggle', () => onToggle(details.open === true));
  const list = make('ul', 'egd-chat-send-scope-list');
  list.setAttribute('aria-label', '이번에 볼 자료');
  for (const item of Array.isArray(model.items) ? model.items : []) {
    if (!item || typeof item !== 'object') continue;
    const origin = ALLOWED_SEND_SCOPE_ORIGINS.has(item.origin) ? item.origin : 'attached';
    const label = sanitizeChipText(item.label) || '자료';
    const note = typeof item.note === 'string' ? sanitizeChipText(item.note) : '';
    const row = make('li', `egd-chat-send-scope-item egd-chat-send-scope-${origin}`);
    row.setAttribute('data-testid', 'chat-send-scope-item');
    row.setAttribute('data-origin', origin);
    const again = item.action === 'add' && typeof onAdd === 'function';
    const text = make(again ? 'button' : 'span', again ? 'egd-chat-send-scope-text egd-chat-send-scope-add' : 'egd-chat-send-scope-text');
    if (again) {
      text.type = 'button';
      text.title = '다시 붙이기';
      text.setAttribute('data-testid', 'chat-send-scope-add');
      text.setAttribute('aria-label', [`${label} 다시 붙이기`, item.changed ? '바뀜' : '', note].filter(Boolean).join(' · '));
      text.addEventListener('click', () => onAdd(item));
    }
    text.append(make('span', 'egd-chat-send-scope-label', label));
    if (item.changed) {
      const chip = make('span', 'egd-chat-source-changed', '바뀜');
      chip.setAttribute('data-testid', 'chat-send-scope-changed');
      text.append(chip);
    }
    if (note) text.append(make('span', 'egd-chat-send-scope-note', note));
    row.append(text);
    list.append(row);
  }
  details.append(list, make('p', 'egd-chat-send-scope-boundary', sanitizeChipText(model.boundary)));
  if (model.changedNote) details.append(make('p', 'egd-chat-send-scope-boundary', sanitizeChipText(model.changedNote)));
  return details;
}
