// CHAT-10: several Agents answering in one Board Thread.
// - Where a Board Thread message goes (D-M2): only the Agents the person
//   @mentioned answer; with no mention only the room's Lead does. A mention or
//   an Agent Lead goes through POST /chat/board/send (each member answers in a
//   conversation of its own with the Board block); a plain-Codex Lead with no
//   mention keeps the ordinary /chat/send (the same single answer).
// - Each member's run as the room shows it (작업 중 · 막힘 · 완료), from the
//   board send answer and the run.board attribution of run.started.
// - The room's members as the chat store keeps them (GET/POST
//   /chat/board/members, chat-store v3 room_members) and back.
// Pure: no DOM, no fetch. The helper shares the same recipient classifier.
import { isChatWorkNote, awaitResumeMessageView, bridgeErrorDisplayText, bridgeReasonText, chatModelSendErrorText, chatOperationalNotice, clientThreadBinding, displayProfileAvatar, fillHistoryAnswerIds, isProfileId, isRunBusy, onItsWay, profileSendErrorText } from './EGDeskChatState.sys.mjs';

export const BOARD_SEND_PATH = '/chat/board/send';
export const BOARD_MEMBERS_PATH = '/chat/board/members';
const SELF_NAME = '나';
const MAX_RECENT = 12;
const MAX_RECENT_TEXT = 4000;
const MAX_LABEL = 80;
const ROLES = ['owner', 'admin', 'member'];
export const BOARD_ADDRESS_START = /[,;:\s([{"'“‘]/u;
const AFTER_MENTION = /[\s.,!?;:)\]}"'”’·…]/u;
// A new field on a DM request is private to that path until explicitly reviewed for Board use.
// The engine, target, persona, revision and conversation are resolved separately.
const BOARD_TURN_FIELDS = ['message', 'cwd', 'model', 'effort', 'projectTarget', 'expectedRoomProject', 'boardId', 'placeBoardId', 'roomId', 'engineProfileId',
  'attachments', 'pictures', 'selectedSources', 'contextSnapshotIds', 'expectedContextScope', 'contextResolution', 'contextCapabilities', 'heldAsksShown', 'heldAnswer'];
export function boardTurnFields(input) {
  return Object.fromEntries(BOARD_TURN_FIELDS.filter(key => own(input, key)).map(key => [key, input[key]]));
}

const BOARD_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const BOARD_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const BOARD_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BOARD_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|Cookie|Set-Cookie|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|비밀번호|패스워드|암호|시크릿|토큰|키|[\u1100-\u11ff])/i;
const BOARD_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const BOARD_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const BOARD_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const BOARD_SECRET_COOKIE_RE = /\b((?:set-)?cookie)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+(?:;\s*(?:[A-Za-z0-9_.-]+(?:=[^\s,;]*)?))*)/gi;
const BOARD_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const BOARD_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const BOARD_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const BOARD_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀번호|패스워드|암호|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|시크릿\s*키|비밀\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

function safeBoardStr(value) {
  if (value === null || value === undefined || typeof value === 'symbol') return '';
  if (typeof value === 'string') return value;
  try { return String(value); } catch { return ''; }
}

function sliceBoardUtf16Safe(str, max) {
  if (typeof str !== 'string' || !str || !(max > 0)) return '';
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function redactBoardSecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !BOARD_SECRET_QUICK_RE.test(value)) return typeof value === 'string' ? value : '';
  return coverBoardSecrets(value, placeholder);
}
function coverBoardSecrets(value, placeholder) {
  let out = value
    .replace(BOARD_SECRET_PEM_RE, placeholder)
    .replace(BOARD_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(BOARD_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(BOARD_SECRET_COOKIE_RE, `$1$2 ${placeholder}`)
    .replace(BOARD_SECRET_JWT_RE, placeholder)
    .replace(BOARD_SECRET_TOKEN_RE, placeholder)
    .replace(BOARD_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(BOARD_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(BOARD_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}
/**
 * Does this text carry something a Board send covers? The send refuses a card named so, and the filter of the open cards leaves it out by the same answer.
 * Without the quick look of redactBoardSecrets, which takes seconds over a long line in one piece: a page chooses its own title.
 */
export const boardTextHasSecret = value => typeof value === 'string' && coverBoardSecrets(value, '') !== value;

function sanitizeBoardBody(value, max = 0) {
  if (typeof value !== 'string' || !value) return '';
  const cleaned = redactBoardSecrets(
    value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g, '').replace(BOARD_LONE_SURROGATE_RE, ''),
  );
  const sliced = max > 0 ? sliceBoardUtf16Safe(cleaned, max) : cleaned;
  return sliced.trim();
}

const text = value => (typeof value === 'string' ? value.trim() : '');
const cleanTitle = value => (typeof value === 'string'
  ? redactBoardSecrets(value.replace(BOARD_UNSAFE_CTRL_RE, ' ').replace(BOARD_LONE_SURROGATE_RE, '')).replace(/\s+/g, ' ').trim()
  : '');
const own = (object, key) => !!object && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key);
const ownNfcGet = (object, key) => {
  if (!object || typeof object !== 'object' || typeof key !== 'string') return undefined;
  if (own(object, key)) return object[key];
  if (BOARD_FORBIDDEN_KEYS.has(key)) return undefined;
  const target = key.normalize('NFC');
  if (own(object, target)) return object[target];
  for (const k of Object.keys(object)) {
    if (!BOARD_FORBIDDEN_KEYS.has(k) && k.normalize('NFC') === target) return object[k];
  }
  return undefined;
};
const isPlainMap = value => !!value && typeof value === 'object' && !Array.isArray(value);
const label = value => Array.from(redactBoardSecrets(text(value).normalize('NFC').replace(BOARD_UNSAFE_CTRL_RE, ' ').replace(BOARD_LONE_SURROGATE_RE, ''))).slice(0, MAX_LABEL).join('').trim();
const namesOf = thread => Array.from(new Set((Array.isArray(thread?.participants) ? thread.participants : []).filter(name => text(name))));
const linksOf = thread => (thread?.participantAgents && typeof thread.participantAgents === 'object' && !Array.isArray(thread.participantAgents) ? thread.participantAgents : {});

export const isBoardRoom = thread => thread?.type === 'group';

/** The room's Agents as { name, profileId } (profileId null for the plain Codex or an earlier name). */
export function boardAgents(thread, { selfName = SELF_NAME } = {}) {
  const links = linksOf(thread);
  return namesOf(thread).filter(name => name !== selfName)
    .map(name => {
      const link = ownNfcGet(links, name);
      return { name, profileId: isProfileId(link?.profileId) ? link.profileId : null };
    });
}

/** Ordered, normalized roster identity. It is an observation, not authority. */
export function boardRosterIdentity(members) {
  if (!Array.isArray(members)) return [];
  const keys = new Set();
  return members.flatMap(member => {
    const kind = member?.kind;
    if (kind !== 'agent' && kind !== 'user') return [];
    const profileId = kind === 'agent' && isProfileId(member.profileId) ? member.profileId : null;
    const name = kind === 'agent' ? label(member.label) || null : null;
    if (kind === 'agent' && !profileId && !name) return [];
    const role = ROLES.includes(member.role) ? member.role : kind === 'user' ? 'owner' : 'member';
    const key = kind === 'user' ? 'user' : profileId ? `agent:${profileId}` : `name:${name}`;
    if (keys.has(key)) return [];
    keys.add(key);
    return [[kind, profileId, name, role]];
  });
}

const HANDLE = /@(?:[\p{L}\p{N}_]|-+[\p{L}\p{N}_])[\p{L}\p{N}\p{M}_-]*(?:\.[\p{L}\p{N}\p{M}_-]+)*/uy;
const RESERVED = /@(all|everyone)(?![\p{L}\p{N}\p{M}_-])/iuy;
const QUOTED_AT_DOMAIN = /[\p{L}\p{N}_.-]+/uy;
const URL_BODY = /[^\s<>"'`]+/uy;
const isAsciiAlpha = code => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isSchemeChar = code => isAsciiAlpha(code) || (code >= 48 && code <= 57) || code === 43 || code === 45 || code === 46;
const startsWithCI = (value, offset, lowerLiteral) => {
  if (offset + lowerLiteral.length > value.length) return false;
  for (let i = 0; i < lowerLiteral.length; i++) {
    let ch = value.charCodeAt(offset + i);
    if (ch >= 65 && ch <= 90) ch += 32;
    if (ch !== lowerLiteral.charCodeAt(i)) return false;
  }
  return true;
};
// Single-pass linear O(N) replacement for INLINE_LITERALS / BOARD_SPANS:
// matches <...>, "..."@domain, [...](https?://...), scheme://... / www....,
// and (when includeAgentLinks) [...]{0,200}(agent://...) without backtracking.
function scanBoardLiterals(source, { includeAgentLinks = false } = {}, onMatch = null) {
  const len = source.length;
  let out = '';
  let last = 0;
  let quoteFailUntil = -1;
  let schemeFailEnd = -1;
  let parenSearchPos = -1;
  let parenFoundPos = -1;
  let parenLineEnd = -1;
  const findCloseParenOnLine = pos => {
    if (pos < parenLineEnd && parenFoundPos >= pos) return parenFoundPos;
    if (pos < parenLineEnd && parenFoundPos === -1 && pos >= parenSearchPos) return -1;
    parenSearchPos = pos;
    for (let k = pos; k < len; k++) {
      const ch = source.charCodeAt(k);
      if (ch === 41) {
        parenFoundPos = k;
        if (parenLineEnd <= k) parenLineEnd = len;
        return k;
      }
      if (ch === 10) {
        parenFoundPos = -1;
        parenLineEnd = k;
        return -1;
      }
    }
    parenFoundPos = -1;
    parenLineEnd = len;
    return -1;
  };
  let i = 0;
  while (i < len) {
    const ch = source.charCodeAt(i);
    let end = -1;
    let agentUrl = null;
    if (ch === 60) { // '<'
      for (let k = i + 1; k < len; k++) {
        const c = source.charCodeAt(k);
        if (c === 62) { end = k + 1; break; }
        if (c === 60 || c === 10) break;
      }
    } else if (ch === 34 && i >= quoteFailUntil) { // '"'
      let k = i + 1;
      while (k < len) {
        const c = source.charCodeAt(k);
        if (c === 92) { // '\\'
          if (k + 1 < len) {
            const next = source.charCodeAt(k + 1);
            if (next !== 10 && next !== 13) { k += 2; continue; }
          }
          quoteFailUntil = k;
          break;
        }
        if (c === 34) { // '"'
          if (k + 1 < len && source.charCodeAt(k + 1) === 64) {
            QUOTED_AT_DOMAIN.lastIndex = k + 2;
            const domain = QUOTED_AT_DOMAIN.exec(source);
            if (domain) { end = k + 2 + domain[0].length; break; }
          }
          quoteFailUntil = k;
          break;
        }
        if (c === 10 || c === 13) { quoteFailUntil = k; break; }
        k++;
      }
      if (k >= len && end === -1) quoteFailUntil = len;
    } else if (ch === 91) { // '['
      let j = i + 1;
      while (j < len) {
        const c = source.charCodeAt(j);
        if (c === 93 || c === 91 || c === 10) break;
        j++;
      }
      if (j < len && source.charCodeAt(j) === 93 && j + 1 < len && source.charCodeAt(j + 1) === 40) {
        if (startsWithCI(source, j + 2, 'http://') || startsWithCI(source, j + 2, 'https://')) {
          const close = findCloseParenOnLine(j + 2);
          if (close !== -1) end = close + 1;
        } else if (includeAgentLinks && (j - i - 1) <= 200 && startsWithCI(source, j + 2, 'agent://')) {
          const close = findCloseParenOnLine(j + 2);
          if (close !== -1) { end = close + 1; agentUrl = source.slice(j + 2, close); }
        }
      }
    } else if (isAsciiAlpha(ch)) {
      if (i >= schemeFailEnd) {
        let k = i + 1;
        while (k < len && isSchemeChar(source.charCodeAt(k))) k++;
        if (k + 2 < len && source.charCodeAt(k) === 58 && source.charCodeAt(k + 1) === 47 && source.charCodeAt(k + 2) === 47) {
          URL_BODY.lastIndex = k + 3;
          const body = URL_BODY.exec(source);
          if (body) end = k + 3 + body[0].length;
          else schemeFailEnd = k;
        } else {
          schemeFailEnd = k;
        }
      }
      if (end === -1 && (ch === 119 || ch === 87) && startsWithCI(source, i, 'www.')) {
        URL_BODY.lastIndex = i + 4;
        const body = URL_BODY.exec(source);
        if (body) end = i + 4 + body[0].length;
      }
    }
    if (end !== -1) {
      if (onMatch) onMatch(source.slice(i, end), agentUrl, i);
      out += source.slice(last, i) + mask(end - i);
      last = end;
      i = end;
    } else {
      i++;
    }
  }
  return last === 0 ? source : out + source.slice(last);
}
const escaped = (value, index) => {
  let start = index;
  while (start > 0 && value[start - 1] === '\\') start--;
  return (index - start) % 2 !== 0;
};
const mask = length => '\0'.repeat(length);

// Deliberately smaller than a Markdown parser: line fences (even unclosed)
// and equal-length backtick spans. Masking preserves offsets and cannot make
// a name span quoted code or add a boundary where none existed in the source.
function boardCodeMasked(raw) {
  const value = typeof raw === 'string' ? raw : '';
  const maskInline = span => {
    const runs = [...span.matchAll(/`+/gu)];
    const nextAt = new Map(), closes = [];
    for (let i = runs.length - 1; i >= 0; i--) {
      closes[i] = nextAt.get(runs[i][0].length);
      nextAt.set(runs[i][0].length, i);
    }
    let at = 0, output = '';
    for (let i = 0; i < runs.length; i++) {
      const open = runs[i], closeIndex = closes[i];
      if (closeIndex === undefined || escaped(span, open.index)) continue;
      const close = runs[closeIndex], end = close.index + close[0].length;
      output += span.slice(at, open.index) + mask(end - open.index);
      at = end;
      i = closeIndex;
    }
    return output + span.slice(at);
  };
  let fence = null, offset = 0, start = 0, result = '';
  for (const line of value.split('\n')) {
    const marker = /^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/u.exec(line.replace(/\r$/u, ''));
    const end = Math.min(value.length, offset + line.length + 1);
    if (fence || marker) {
      result += maskInline(value.slice(start, offset)) + mask(end - offset);
      start = end;
      const closes = fence && marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && /^\s*$/u.test(marker[2]);
      fence = closes ? null : fence || marker[1];
    }
    offset = end;
  }
  return result + maskInline(value.slice(start));
}

export const boardLiteralMasked = value => scanBoardLiterals(boardCodeMasked(value));

/** Both the composer and helper classify addresses; neither rewrites message text. */
export function boardAddresses(message, members) {
  const agents = boardRosterIdentity(members).filter(([kind]) => kind === 'agent').map(([, profileId, name]) => ({ profileId, name }));
  const value = typeof message === 'string' ? message.normalize('NFC') : '';
  const found = new Map();
  let invalid = false;
  const note = (agent, index) => {
    const key = agent.profileId ? 'agent:' + agent.profileId : 'name:' + agent.name;
    if (!found.has(key) || found.get(key).index > index) found.set(key, { agent, index });
  };
  const masked = scanBoardLiterals(boardCodeMasked(value), { includeAgentLinks: true }, (link, url, index) => {
    if (!url) return;
    if (link.includes('\0') || escaped(value, index)) return;
    const id = url.slice('agent://'.length).split(/[/?#]/)[0];
    const agent = /^[^\s]+$/u.test(url) && agents.find(candidate => candidate.profileId === id);
    if (agent) note(agent, index); else invalid = true;
  });
  const before = at => at === 0 || BOARD_ADDRESS_START.test(value[at - 1]);
  const after = at => (at === value.length || AFTER_MENTION.test(value[at])) && !(value[at] === '.' && /[\p{L}\p{N}\p{M}_-]/u.test(value.slice(at + 1, at + 3)));
  const names = [...new Set(agents.map(agent => agent.name).filter(name => name && !name.includes('@')))].sort((a, b) => b.length - a.length);
  for (let at = masked.indexOf('@'); at !== -1; at = masked.indexOf('@', at + 1)) {
    if (!before(at)) continue;
    RESERVED.lastIndex = at;
    const reserved = RESERVED.exec(masked);
    if (reserved && after(at + reserved[0].length)) { invalid = true; continue; }
    HANDLE.lastIndex = at;
    const handle = HANDLE.exec(masked);
    if (!handle) continue;
    const name = names.find(name => masked.startsWith('@' + name, at) && after(at + 1 + name.length));
    if (name) {
      if (name === SELF_NAME) { invalid = true; continue; }
      const matches = agents.filter(agent => agent.name === name);
      if (matches.length === 1) note(matches[0], at); else invalid = true;
      at += name.length;
      continue;
    }
    // Unknown addresses use a bounded single handle. No inference from @,
    // punctuation-only strings or the several words of an unrecognized label.
    if (after(at + handle[0].length)) invalid = true;
  }
  return { invalid, mentioned: [...found.values()].sort((a, b) => a.index - b.index).map(entry => entry.agent) };
}

export function boardMentions(message, thread, { selfName = SELF_NAME } = {}) {
  return boardAddresses(message, boardStoreMembers(thread, { selfName })).mentioned;
}

/** The room's members as chat-store room_members inputs, in the room's order. */
export function boardStoreMembers(thread, { selfName = SELF_NAME } = {}) {
  if (!isBoardRoom(thread)) return [];
  const links = linksOf(thread);
  const roles = thread.participantRoles && typeof thread.participantRoles === 'object' ? thread.participantRoles : {};
  const members = [], keys = new Set();
  for (const name of namesOf(thread)) {
    const clean = label(name);
    if (!clean) continue;
    const self = name === selfName || clean === selfName;
    const rawRole = ownNfcGet(roles, name);
    const role = ROLES.includes(rawRole) ? rawRole : self ? 'owner' : 'member';
    const link = !self ? ownNfcGet(links, name) : null;
    const profileId = !self && isProfileId(link?.profileId) ? link.profileId : null;
    const alias = ownNfcGet(thread.boardRosterAliases, name) ?? null;
    const storedLabel = alias?.profileId === profileId && own(alias, 'label') ? label(alias.label) || null : clean;
    const key = self ? 'user' : profileId ? `agent:${profileId}` : `label:${storedLabel}`;
    if (keys.has(key) || (self && keys.has('user'))) continue;
    keys.add(key);
    members.push(self ? { kind: 'user', role } : profileId ? { kind: 'agent', profileId, ...(storedLabel !== null ? { label: storedLabel } : {}), role } : { kind: 'agent', label: storedLabel, role });
  }
  return members;
}

/**
 * Thread fields (participants, participantRoles, participantAgents) from the
 * store's members, or null when the room already shows exactly these. Faces
 * captured at invite are kept; the person reads as `selfName`.
 */
export function threadFieldsFromStoreMembers(thread, members, { selfName = SELF_NAME } = {}) {
  if (!isBoardRoom(thread) || !Array.isArray(members)) return null;
  const roster = boardRosterIdentity(members);
  const before = linksOf(thread);
  const avatarFor = (name, profileId) => {
    const sameName = own(before, name) ? before[name] : null;
    const match = profileId
      ? (sameName?.profileId === profileId ? sameName : Object.values(before).find(link => link?.profileId === profileId))
      : (sameName?.profileId ? null : sameName);
    return displayProfileAvatar(match?.avatar) || null;
  };
  const participants = [], roles = [], agents = [], aliases = [], counts = new Map();
  for (const [kind, , name] of roster) {
    if (kind === 'agent' && name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  // The native store keys profiles by ID, not label. The presenter needs
  // unique string keys; give collisions/nameless rows display aliases only.
  // Keep the canonical labels separately so strict roster equality and
  // address resolution never mistake an alias for a new routable name.
  const occupied = new Set([selfName, ...counts.keys()]);
  for (const [kind, profileId, storedLabel, role] of roster) {
    const self = kind === 'user';
    let name = self ? selfName : storedLabel;
    if (!self && (!name || name === selfName || counts.get(name) > 1)) {
      const base = (storedLabel || 'Agent') + ' · ' + (profileId || '이전 멤버');
      name = base;
      for (let n = 2; occupied.has(name); n++) name = base + ' (' + n + ')';
      occupied.add(name);
      aliases.push([name, { profileId, label: storedLabel }]);
    }
    participants.push(name);
    roles.push([name, role]);
    if (!self) agents.push([name, { profileId, avatar: avatarFor(storedLabel ?? name, profileId) }]);
  }
  const next = { participants, participantRoles: Object.fromEntries(roles), participantAgents: Object.fromEntries(agents) };
  if (aliases.length || own(thread, 'boardRosterAliases')) next.boardRosterAliases = Object.fromEntries(aliases);
  const same = JSON.stringify(thread.participants ?? []) === JSON.stringify(participants)
    && JSON.stringify(boardRosterIdentity(boardStoreMembers(thread, { selfName }))) === JSON.stringify(roster)
    && (participants.length || (!Object.keys(thread.participantRoles ?? {}).length && !Object.keys(before).length && !Object.keys(thread.boardRosterAliases ?? {}).length));
  return same ? null : next;
}

/** Reconcile an authoritative roster or seed a room whose roster was never saved. */
export function boardMembersSync(thread, answer, { selfName = SELF_NAME, legacySavedIsThreadExistence = false } = {}) {
  if (!isBoardRoom(thread) || !Array.isArray(answer?.members)) return null;
  const saved = answer.members;
  const authoritative = saved.length || answer.rosterSaved === true
    || (answer.rosterSaved !== false && answer.saved === true && !legacySavedIsThreadExistence);
  if (authoritative) {
    const restore = threadFieldsFromStoreMembers(thread, saved, { selfName });
    return restore ? { restore } : null;
  }
  if (answer.saved !== false && answer.rosterSaved !== false) return null;
  const members = boardStoreMembers(thread, { selfName });
  return members.length ? { save: members } : null;
}

/** POST /chat/board/members body for the room as it is now. */
export function boardMembersRequest(thread, clientThreadId, { selfName = SELF_NAME } = {}) {
  return { clientThreadId, members: boardStoreMembers(thread, { selfName }) };
}

/** Only finished speech from this room, not a draft, activity, or the private XML behind a system line. */
export function boardRecentMessages(thread) {
  const rows = [];
  for (const message of Array.isArray(thread?.messages) ? thread.messages : []) {
    if (!message || typeof message !== 'object') continue;
    if (isChatWorkNote(message) || !['user', 'assistant'].includes(message.role) || !(['complete', 'completed'].includes(message.status) || (message.role === 'user' && message.status === 'accepted')) || awaitResumeMessageView(message)) continue;
    const body = sanitizeBoardBody(message.content, MAX_RECENT_TEXT);
    if (!body) continue;
    // The recipient is not the person whose screen calls them '나'. Never invent an author for an old answer.
    const author = message.role === 'assistant' ? label(message.authorName || message.author) : null;
    rows.push({ role: message.role === 'user' ? 'user' : 'agent', text: body, ...(author ? { author } : {}) });
  }
  return rows.slice(-MAX_RECENT);
}

export const BOARD_PROJECT_DISCLOSURE = '연결된 프로젝트와 기존 대화, 실행 설정에 따른 자료가 답변에 추가로 사용될 수 있습니다.';
// A picture is part of the words: it goes to whichever Agents they call, and opens nothing else of this room to them.
const hasInput = value => value != null && (!Array.isArray(value) || value.some(item => item?.kind !== 'picture'));

/** An empty suggestion response is only a room-scoped acknowledgement. */
export const boardEmptyResolution = value => value != null && typeof value.resolutionId === 'string' && Array.isArray(value.chosen) && value.chosen.length === 0;
export function boardHasScopedResources(input) {
  if (!input || typeof input !== 'object') return false;
  return ['contextSnapshotIds', 'expectedContextScope', 'attachments', 'selectedSources', 'selectedResources', 'acceptedContextResources']
    .some(key => hasInput(input[key])) || (hasInput(input.contextResolution) && !boardEmptyResolution(input.contextResolution));
}

// ── EGDESK_BOARD_MULTI_COLLAB (bridge capability boardMultiCollab, default off): one message to Agents of different engines ──
// Every function here acts only when its caller passes boardMultiCollab: true. The bridge decides again who may see what; these are the shapes it takes.
export const boardMultiCollabEnabled = bridgeState => bridgeState?.capabilities?.boardMultiCollab === true;
const ENGINE_LABELS = Object.freeze({ codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity' });
/** 'Codex' · 'Claude' · 'Antigravity', or null for anything else. */
export const boardEngineLabel = id => (typeof id === 'string' && own(ENGINE_LABELS, id) ? ENGINE_LABELS[id] : null);
const engineOr = (id, other = null) => (boardEngineLabel(id) ? id : other);
/** The engine an Agent answers with in this room: its own, else the one it already answered with here, else the room's. The bridge refuses an Agent whose own engine differs from its earlier answers. */
export function boardMemberEngineId(thread, profileId, { profiles = null, engine = null } = {}) {
  const saved = Array.isArray(profiles) ? profiles.find(profile => profile?.id === profileId)?.engine : null;
  const route = own(thread?.boardRoutes || {}, profileId) ? thread.boardRoutes[profileId] : null;
  const answered = ['started', 'completed', 'ended'].includes(route?.status) ? route.engineId : null;
  return engineOr(saved) ?? engineOr(answered) ?? engineOr(engine) ?? engineOr(thread?.engineId, 'codex');
}

export const BOARD_SHARED_ATTACHMENT_LIMIT = 16;
export const BOARD_SHARED_CARD_LIMIT = 12;
export const BOARD_CARD_KINDS = Object.freeze(['browser', 'file', 'widget', 'memo', 'terminal', 'brief', 'result', 'document']);
const BOARD_CARDS_SOURCES = Object.freeze(['board-consent', 'one-shot']);
export const boardCardIsFile = kind => kind === 'file' || kind === 'document';
const CAPTURE_FIELDS = ['id', 'kind', 'label', 'capturedAt', 'sourceRef', 'captureScope', 'managedFileView', 'content', 'pickedFileId'];
const CARD_FIELDS = ['cardId', 'kind', 'title', 'status', 'host', 'widgetType', 'projectId'];
const ATTACHMENT_KINDS = Object.freeze(['file', 'browser', 'board']); // as captureAttachment makes them and the bridge takes them
const CARD_FIELD_KINDS = Object.freeze({ host: ['browser'], widgetType: ['widget'], projectId: ['file', 'document'] });
const PUBLIC_HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const shortText = (value, max) => typeof value === 'string' && !!value.trim() && value.length <= max;
const onlyFields = (object, fields) => Object.keys(object).every(key => fields.includes(key));

/** Captures (EGDeskInputContext captureAttachment, a picked file with its pickedFileId) as the bridge takes them: copies, in order. null: something in them is not a capture. */
export function boardAttachmentsForSend(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > BOARD_SHARED_ATTACHMENT_LIMIT) return null;
  const captured = row => isPlainMap(row) && onlyFields(row, CAPTURE_FIELDS) && ['id', 'label'].every(key => shortText(row[key], 4096)) && ATTACHMENT_KINDS.includes(row.kind)
    && isPlainMap(row.sourceRef) && isPlainMap(row.captureScope) && (row.managedFileView === undefined || isPlainMap(row.managedFileView))
    && (row.content === undefined ? row.kind === 'file' : isPlainMap(row.content) && typeof row.content.text === 'string')
    && (row.pickedFileId === undefined || shortText(row.pickedFileId, 512));
  try { return value.every(captured) ? JSON.parse(JSON.stringify(value)) : null; } catch { return null; }
}

/** Summaries of open cards (EGDeskBoardMultiCollabView filterBoardCardsForContext) as the bridge takes them. null: a field, kind or length that is not in the agreed seven. */
export function boardCardsForSend(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > BOARD_SHARED_CARD_LIMIT) return null;
  const ids = new Set(), rows = [];
  for (const card of value) {
    if (!isPlainMap(card) || !onlyFields(card, CARD_FIELDS) || !shortText(card.cardId, 512) || ids.has(card.cardId) || !BOARD_CARD_KINDS.includes(card.kind) || !shortText(card.title, 80)
        || boardTextHasSecret(card.title) || boardTextHasSecret(card.status) || (card.status !== undefined && (typeof card.status !== 'string' || card.status.length > 40))
        || Object.entries(CARD_FIELD_KINDS).some(([key, kinds]) => card[key] !== undefined && (!kinds.includes(card.kind) || !shortText(card[key], 253)))
        || (card.host !== undefined && !PUBLIC_HOST.test(card.host))) return null;
    ids.add(card.cardId);
    rows.push(Object.fromEntries(CARD_FIELDS.filter(key => card[key] !== undefined).map(key => [key, card[key]])));
  }
  return rows;
}

// What a capture made for the room's own conversation and account leaves on a request. It opens nothing for another Agent, so it never travels to one.
const ROOM_CAPTURE_FIELDS = ['attachments', 'selectedSources', 'contextSnapshotIds', 'expectedContextScope', 'contextResolution', 'contextCapabilities'];

/** Shared route classification from concrete room inputs, not authentication. */
export function classifyBoardDelivery({ message, members = [], leadProfileId = null, engine = 'codex', browserBounded = false, stateless = false, claudeBoard = false } = {}) {
  const memberList = (Array.isArray(members) ? members : []).filter(member => member && typeof member === 'object');
  const roomEngine = engine === 'claude' ? 'Claude' : engine === 'antigravity' ? 'Antigravity' : 'Codex';
  const candidates = memberList.some(member => member.label === roomEngine) ? memberList : [...memberList, { kind: 'agent', label: roomEngine }];
  const { mentioned, invalid } = boardAddresses(message, candidates);
  const named = mentioned.filter(agent => agent.profileId);
  const unlinked = mentioned.filter(agent => !agent.profileId);
  const explicitEngine = !leadProfileId && unlinked.length === 1 && !named.length && unlinked[0].name === roomEngine;
  if (invalid || (unlinked.length && !explicitEngine)) return { code: 'BOARD_UNRESOLVED_ADDRESS' };
  if (named.length && browserBounded) return { code: 'BOARD_BROWSER_BOUNDED' };
  // Round k (L80, flag EGDESK_CLAUDE_BOARD, bridge capability 'claude-board'): a Claude room routes @Agent and its Lead like a Codex/Antigravity room; off, Codex and Antigravity do.
  if ((named.length || leadProfileId) && engine !== 'codex' && engine !== 'antigravity' && !(engine === 'claude' && claudeBoard === true)) return { code: 'BOARD_ENGINE_UNSUPPORTED' };
  const route = !browserBounded && (named.length || leadProfileId) ? 'board' : 'room';
  if (route === 'board' && stateless) return { code: 'BOARD_STATELESS_UNSUPPORTED' };
  return { route, reason: named.length ? 'mentions' : leadProfileId ? 'lead' : 'room-engine', explicitEngine,
    recipientIds: named.length ? named.map(agent => agent.profileId) : leadProfileId ? [leadProfileId] : [] };
}

/** Words said to one Agent of the room: its name first, as a person calls it; the exact link where the name alone would not reach it. null: no words here reach it alone. */
export function boardWordsTo(thread, profileId, words, { selfName = SELF_NAME } = {}) {
  const members = isBoardRoom(thread) ? boardStoreMembers(thread, { selfName }) : [];
  const member = isProfileId(profileId) ? members.find(row => row.profileId === profileId) : null;
  if (!member) return null;
  return [...(member.label ? [`@${member.label}`] : []), `[@${member.label || 'Agent'}](agent://${profileId})`].map(name => `${name} ${words}`).find(said => {
    const { mentioned, invalid } = boardAddresses(said, members);
    return !invalid && mentioned.length === 1 && mentioned[0].profileId === profileId;
  }) || null;
}

/** The recipient preview and preflight; wire builders use this same result. */
export function boardDeliveryIntent(thread, message, options = {}) {
  if (!isBoardRoom(thread)) return null;
  const selfName = options.selfName ?? SELF_NAME;
  const clientThreadId = options.clientThreadId ?? clientThreadBinding(thread);
  const engine = options.engine ?? options.engineId ?? thread.engineId ?? 'codex';
  const profileEnabled = options.profileEnabled ?? thread.profileEnabled;
  const candidate = own(options, 'profileId') ? options.profileId : thread.agentProfileId;
  const leadProfileId = profileEnabled === true && isProfileId(candidate) ? candidate : null;
  const members = boardStoreMembers(thread, { selfName });
  const browserBounded = !!(options.browserScope || options.executionPolicy);
  const stateless = options.stateless === true;
  const collab = options.boardMultiCollab === true;
  const plan = classifyBoardDelivery({ message, members, leadProfileId, engine, browserBounded, stateless, claudeBoard: options.claudeBoard === true || collab });
  const selected = options.selectedResources ?? options.acceptedContextResources ?? [];
  const selectedResources = (Array.isArray(selected) ? selected : []).flatMap(resource => {
    const name = label(resource?.label ?? resource?.title ?? resource?.name ?? resource);
    return name ? [{ label: name, kind: label(resource?.kind) || '자료' }] : [];
  });
  let code = plan.code ?? null;
  const tooMany = !code && members.length > MAX_ROOM_MEMBERS;
  if (tooMany) code = 'INVALID_BOARD_MEMBERS';
  if (!code && plan.route === 'board' && options.supportsBoardDelivery === false) code = 'BOARD_DELIVERY_UNAVAILABLE';
  const leadAlone = !!leadProfileId && plan.recipientIds?.length === 1 && plan.recipientIds[0] === leadProfileId;
  // With the switch on, material goes to every Agent as captures the bridge checks for each of them; only what was already captured for the room stays the room's.
  if (!code && plan.route === 'board' && !leadAlone && (collab ? hasInput(options.contextSnapshotIds) : boardHasScopedResources(options))) code = 'BOARD_CONTEXT_SCOPE';
  const sharedCards = collab && !code && plan.route === 'board' ? boardCardsForSend(options.boardCards) : [];
  if (!sharedCards) code = 'INVALID_BOARD_CARDS';
  else if (sharedCards.length && !boundBoardId(thread)) code = 'BOARD_CARDS_BIND_REQUIRED';
  if (collab && !code && plan.route === 'board' && !boardAttachmentsForSend(options.boardAttachments)) code = 'INVALID_BOARD_ATTACHMENTS';
  const recipients = (plan.recipientIds ?? []).map(profileId => ({ profileId, engine: collab ? boardMemberEngineId(thread, profileId, { profiles: options.profiles, engine }) : engine, kind: 'agent',
    label: members.find(member => member.profileId === profileId)?.label || label(options.profiles?.find?.(profile => profile?.id === profileId)?.name) || (profileId === leadProfileId && label(options.roomAgentName)) || 'Agent' }));
  if (!code && !recipients.length) recipients.push({ profileId: null, engine, kind: 'room-engine', label: engine === 'claude' ? 'Claude' : engine === 'antigravity' ? 'Antigravity' : 'Codex' });
  const roomBlock = !code && plan.route === 'board' ? { memberCount: members.filter(member => member.kind === 'user' || member.profileId).length + (leadProfileId && !members.some(member => member.profileId === leadProfileId) ? 1 : 0), recentTurnCount: boardRecentMessages(thread).length } : null;
  const expectedBoardDelivery = !code && options.supportsBoardDelivery !== false ? {
    version: 1, clientThreadId, engine, route: plan.route, reason: plan.reason, leadProfileId,
    recipientIds: plan.recipientIds, roster: boardRosterIdentity(members),
    // Version 2 names each Agent's engine and the cards told about. The ordinary send of the room itself has neither and stays version 1, which the bridge takes in both states.
    ...(collab && plan.route === 'board' && { version: 2, recipientEngines: recipients.map(recipient => [recipient.profileId, recipient.engine]), sharedCardIds: sharedCards.map(card => card.cardId) }),
  } : null;
  return { ok: !code, code, error: tooMany ? BOARD_MEMBER_LIMIT_TEXT : boardSendErrorText(code), route: plan.route ?? null, reason: plan.reason ?? null,
    recipients, roomBlock, selectedResources, projectDisclosure: BOARD_PROJECT_DISCLOSURE, expectedBoardDelivery };
}

/** The plan calls Agents by name and not the room's own one: nothing of it goes into the room's own conversation. */
export const planCallsOnlyMembers = plan => !!plan?.mentioned?.length && !plan.mentioned.includes(plan.body?.leadProfileId);

/** null = ordinary /chat/send; Board preparation never silently falls back. */
export function boardSendPlan(thread, chatRequest, options = {}) {
  if (!isBoardRoom(thread) || !chatRequest || typeof chatRequest.message !== 'string') return null;
  const selfName = options.selfName ?? SELF_NAME;
  const wanted = { ...options, ...chatRequest };
  const intent = boardDeliveryIntent(thread, chatRequest.message, wanted);
  if (!intent.ok) return { error: intent.code };
  if (options.intent && JSON.stringify(options.intent.expectedBoardDelivery) !== JSON.stringify(intent.expectedBoardDelivery)) return { error: 'BOARD_DELIVERY_CHANGED' };
  if (intent.route !== 'board') return null;
  const body = { ...boardTurnFields(chatRequest), clientThreadId: chatRequest.clientThreadId, requestId: chatRequest.requestId };
  if (!intent.recipients.some(recipient => recipient.profileId === intent.expectedBoardDelivery.leadProfileId)) delete body.engineProfileId;
  if (options.boardMultiCollab === true) {
    const leadAlone = intent.recipients.length === 1 && intent.recipients[0].profileId === intent.expectedBoardDelivery.leadProfileId;
    const captures = wanted.boardAttachments ?? (leadAlone || !Array.isArray(chatRequest.attachments) ? null : chatRequest.attachments.filter(item => item?.kind !== 'picture'));
    const boardAttachments = boardAttachmentsForSend(captures);
    if (!boardAttachments) return { error: 'INVALID_BOARD_ATTACHMENTS' };
    if (!leadAlone) {
      // Material the person picked never drops out unseen: without its captures the message does not go.
      if (!boardAttachments.length && boardHasScopedResources({ ...wanted, expectedContextScope: null })) return { error: 'BOARD_CONTEXT_SCOPE' };
      for (const key of ROOM_CAPTURE_FIELDS) delete body[key];
    }
    const boardCards = boardCardsForSend(wanted.boardCards);
    if (boardAttachments.length) body.boardAttachments = boardAttachments;
    if (boardCards.length) {
      body.boardCards = boardCards;
      // On whose word they go, the Board's own permission or the person's for this message alone, and on which Board the person saw them. The bridge asks both again.
      if (BOARD_CARDS_SOURCES.includes(wanted.boardCardsSource)) body.boardCardsSource = wanted.boardCardsSource;
      if (boardIdText(wanted.boardCardsBoardId)) body.boardCardsBoardId = wanted.boardCardsBoardId;
    }
  }
  body.engineId = intent.expectedBoardDelivery.engine;
  body.expectedBoardDelivery = intent.expectedBoardDelivery;
  body.members = boardStoreMembers(thread, { selfName });
  const lead = intent.expectedBoardDelivery.leadProfileId;
  body.leadProfileId = lead;
  if (lead) {
    body.profileId = lead;
    if (Number.isSafeInteger(chatRequest.profileRevision)) body.profileRevision = chatRequest.profileRevision;
  }
  const recent = boardRecentMessages(thread);
  if (recent.length) body.recentMessages = recent;
  return { path: BOARD_SEND_PATH, body, mentioned: intent.reason === 'mentions' ? intent.expectedBoardDelivery.recipientIds : [] };
}

// What the bridge says of one Agent beside its state (EGDESK_BOARD_MULTI_COLLAB): its engine, and the material it may not have.
function deniedOf(row) {
  return (Array.isArray(row?.deniedAttachments) ? row.deniedAttachments : []).slice(0, BOARD_SHARED_ATTACHMENT_LIMIT)
    .flatMap(item => (label(item?.label) ? [{ label: label(item.label), code: typeof item.code === 'string' ? item.code : null }] : []));
}
function memberFacts(row) {
  const deniedAttachments = deniedOf(row);
  return { ...(boardEngineLabel(row?.engineId) && { engineId: row.engineId }), ...(deniedAttachments.length && { deniedAttachments }) };
}
// Nobody knows whether the Agent took it: the same question for the answer of a send and for the news that comes after it.
const dispatchUnknown = row => row.status === 'unknown' || row.dispatchStatus === 'unknown' || row.resumeRequired === true;
const dispatchFacts = row => ({ ...(typeof row.dispatchStatus === 'string' ? { dispatchStatus: row.dispatchStatus } : {}), ...(typeof row.resumeRequired === 'boolean' ? { resumeRequired: row.resumeRequired } : {}) });

// EGDESK_BOARD_MULTI_COLLAB: what the bridge calls the conversation and the request of an Agent other than the Lead (boardMemberThreadId and boardMemberRequestId there).
// Both are made of the room, the message and the Agent alone, so one of another room or of another Agent is told from its own. sha256Hex is handed in: nothing is loaded
// for it while the switch is off. The request of a message with a name of more than 200 characters is made in another way; this screen makes none.
export const boardMemberThreadName = (roomClientThreadId, profileId, sha256Hex) => `${MEMBER_THREAD_PREFIX}${sha256Hex(`${roomClientThreadId}\0${profileId}`).slice(0, 40)}`;
export const boardMemberRequestName = (requestId, profileId, sha256Hex) => `${requestId}~${sha256Hex(profileId).slice(0, 16)}`;

/**
 * EGDESK_BOARD_MULTI_COLLAB: the Agents whose row in the answer of a send is not this message's. It names another message, conversation or engine than the one each was
 * asked with, an Agent nobody asked, or the work of two at once; or, with sha256Hex, what the bridge made for another room or another Agent. Whatever such a row says,
 * that Agent's own outcome is not known. A refusal starts nothing and is told as it is: the engine it names may be the very reason. recipients: whom the message was sent to ({ profileId, engine }); leadProfileId: the one that answers in the room itself.
 */
export function boardStrayRows(answer, { requestId, clientThreadId, recipients = [], leadProfileId = null, sha256Hex = null } = {}) {
  const rows = (Array.isArray(answer?.recipients) ? answer.recipients : []).filter(row => isPlainMap(row) && isProfileId(row.profileId));
  const other = (value, own) => typeof value === 'string' && value !== own;
  const whole = other(answer?.requestId, requestId) || other(answer?.clientThreadId, clientThreadId), strays = new Set();
  const twice = key => new Set(rows.map(row => row[key]).filter((value, at, all) => typeof value === 'string' && all.indexOf(value) !== at));
  const agents = twice('profileId'), requests = twice('requestId'), threads = twice('clientThreadId');
  // With sha256Hex, every member conversation and request must match this Agent in this room.
  const foreign = row => typeof sha256Hex === 'function' && (
    (row.clientThreadId != null && row.clientThreadId !== boardMemberThreadName(clientThreadId, row.profileId, sha256Hex))
    || (row.requestId != null && row.requestId !== boardMemberRequestName(requestId, row.profileId, sha256Hex)));
  for (const row of rows) {
    const asked = recipients.find(recipient => recipient?.profileId === row.profileId), started = row.status === 'started';
    const lead = row.profileId === leadProfileId;
    const its = lead ? row.requestId === requestId : memberRequestOf(row.requestId, requestId);
    const place = lead ? row.clientThreadId === clientThreadId : isBoardMemberThreadId(row.clientThreadId);
    if (whole || !asked || agents.has(row.profileId) || requests.has(row.requestId) || threads.has(row.clientThreadId)
        || started && (!its || !place || (engineOr(row.engineId) ?? 'codex') !== asked.engine)
        || row.status === 'deferred' && (row.requestId != null && !its || row.clientThreadId != null && !place || engineOr(row.engineId) && row.engineId !== asked.engine)
        || !lead && (started || row.status === 'deferred') && foreign(row)) strays.add(row.profileId);
  }
  return strays;
}

/**
 * A /chat/board/send answer split for the screen: `lead` is a /chat/send-like
 * answer for the Lead's run in the room's own conversation (null when the
 * Lead did not start), `members` the other recipients, `routes` every
 * recipient's outcome kept on the room for its chips.
 */
export function boardSendOutcome(result, requestId, { now = Date.now() } = {}) {
  const rows = Array.isArray(result?.recipients) ? result.recipients.filter(row => row && typeof row === 'object' && isProfileId(row.profileId)) : [];
  const room = typeof result?.clientThreadId === 'string' ? result.clientThreadId : null;
  const leadRow = rows.find(row => row.status === 'started' && row.requestId === requestId && (!room || row.clientThreadId === room)) || null;
  const lead = leadRow && leadRow.conversationId && leadRow.runId ? {
    accepted: true, requestId, clientThreadId: leadRow.clientThreadId, conversationId: leadRow.conversationId, runId: leadRow.runId,
    ...(leadRow.duplicate ? { duplicate: true } : {}), ...(boardEngineLabel(leadRow.engineId) && { engineId: leadRow.engineId }),
  } : null;
  const members = rows.filter(row => row !== leadRow && row.status === 'started' && row.conversationId && row.runId && typeof row.requestId === 'string');
  const routes = Object.create(null);
  for (const row of rows) {
    routes[row.profileId] = { status: dispatchUnknown(row) ? 'unknown' : ['started', 'deferred', 'failed', 'cancelled'].includes(row.status) ? row.status : 'failed', ...dispatchFacts(row),
      reason: row.reason === 'mentioned' ? 'mentioned' : 'lead', requestId: typeof row.requestId === 'string' ? row.requestId : null,
      code: typeof row.code === 'string' ? row.code : null, at: now, ...memberFacts(row) };
  }
  return { accepted: result?.accepted === true && rows.some(row => row.status === 'started'), lead, members, routes,
    unknown: rows.find(dispatchUnknown) || null, failure: rows.find(row => row.status !== 'started' && !dispatchUnknown(row)) || null };
}

/** The pending request a member's answer is shown under: in this room, as that Agent. */
export function boardMemberRequest(row, roomThread, { profiles = [] } = {}) {
  const safeRow = row && typeof row === 'object' ? row : {};
  const safeRoom = roomThread && typeof roomThread === 'object' ? roomThread : {};
  const profile = (Array.isArray(profiles) ? profiles : []).find(candidate => candidate?.id === safeRow.profileId) || null;
  const links = linksOf(safeRoom);
  const name = Object.keys(links).find(key => links[key]?.profileId === safeRow.profileId) || null;
  const authorName = text(safeRow.label) || text(profile?.name) || name || 'Agent';
  const authorAvatar = displayProfileAvatar(profile?.avatar) || displayProfileAvatar(name ? links[name]?.avatar : null) || null;
  return { requestId: safeRow.requestId, clientThreadId: safeRow.clientThreadId, localThreadId: safeRoom.id, conversationId: safeRow.conversationId,
    authorName, ...(authorAvatar ? { authorAvatar } : {}) };
}

/** Marks a run as one Board member's (from the send answer or run.started details.board). */
export function noteBoardRun(run, board, { member = false } = {}) {
  if (!run || !board || typeof board !== 'object' || !isProfileId(board.profileId)) return run;
  run.board = { profileId: board.profileId, ...(label(board.label) ? { label: label(board.label) } : {}), reason: board.reason === 'mentioned' ? 'mentioned' : 'lead',
    roomClientThreadId: typeof board.roomClientThreadId === 'string' ? board.roomClientThreadId : run.board?.roomClientThreadId || null };
  if (member) run.boardMember = true;
  return run;
}

// L124 (EGDESK_CLAUDE_BOARD_PEERS): a member held for the earlier member's turn (code BOARD_PEER_TURN_WAIT) starts after the send answer.
// Its run.started names the room and the member's own request; it is that held route's start, not a stranger's event.
export const BOARD_PEER_TURN_WAIT = 'BOARD_PEER_TURN_WAIT';
/**
 * Is the run of this route still to come? Its turn is awaited, or a board.route.updated already told that it started (the code stays until the run's own start
 * clears it). With requestId: and is it that request's run? Every place that takes a run.started for a held Agent asks this one question.
 */
export const boardRouteAwaitsRun = (route, requestId = route?.requestId) => (route?.status === 'deferred' || route?.status === 'started') && route.code === BOARD_PEER_TURN_WAIT && route.requestId === requestId;
/**
 * { room, row } when this run.started is a held peer-turn member beginning (row = a boardSendOutcome member row), else null. With boardMultiCollab the Lead named
 * after another Agent is told too: it runs in the room's own conversation under the message's own request, and its row says `lead`. A start on another engine than
 * the one the Agent waits with is not its start, and with sha256Hex neither is one in the conversation of another room or Agent.
 */
export function lateBoardMemberStart(event, threads, bindingOf, { boardMultiCollab = false, sha256Hex = null } = {}) {
  const board = event?.details?.board;
  if (event?.event !== 'run.started' || !board || !isProfileId(board.profileId) || typeof board.roomClientThreadId !== 'string'
      || typeof event.requestId !== 'string' || typeof event.conversationId !== 'string' || typeof event.runId !== 'string'
      || !(isBoardMemberThreadId(event.clientThreadId) || boardMultiCollab === true && event.clientThreadId === board.roomClientThreadId && !roomRequestOf(event.requestId))) return null;
  const room = (Array.isArray(threads) ? threads : []).find(thread => thread?.type === 'group' && bindingOf(thread) === board.roomClientThreadId);
  const route = room && own(room.boardRoutes || {}, board.profileId) ? room.boardRoutes[board.profileId] : null;
  if (!boardRouteAwaitsRun(route, event.requestId) || boardMultiCollab === true && engineOr(route.engineId, event.engineId) !== event.engineId) return null;
  if (boardMultiCollab === true && typeof sha256Hex === 'function' && isBoardMemberThreadId(event.clientThreadId)
      && event.clientThreadId !== boardMemberThreadName(board.roomClientThreadId, board.profileId, sha256Hex)) return null;
  return { room, row: { profileId: board.profileId, label: label(board.label) || null, reason: 'mentioned', clientThreadId: event.clientThreadId,
    requestId: event.requestId, conversationId: event.conversationId, runId: event.runId, status: 'started',
    ...(boardMultiCollab === true && { engineId: engineOr(event.engineId) ?? engineOr(route.engineId), ...(!isBoardMemberThreadId(event.clientThreadId) && { lead: true }) }) } };
}
// EGDESK_BOARD_MULTI_COLLAB: why one of the things attached could not go, by the bridge's own code for it and in the bridge's own words.
const DENIED_TEXT = Object.freeze({
  PROJECT_WITHDRAWN: '회수된 프로젝트 자료가 포함돼 보내지 않았습니다.',
  BOARD_SCOPE_MISMATCH: '다른 보드의 카드이거나 함께 볼 수 없는 카드가 포함돼 보내지 않았습니다.',
  SOURCE_UNAVAILABLE: '보호된 파일이거나 지금 열 수 없는 파일이 포함돼 보내지 않았습니다.',
  SOURCE_OUTSIDE_ROOT: '이 대화에서 고른 파일인지 확인하지 못해 보내지 않았습니다.',
  SOURCE_CHANGED: '붙인 뒤에 파일이 바뀌어 보내지 않았습니다.',
  CAPTURE_STALE: '붙인 뒤에 작업사본이 바뀌어 보내지 않았습니다.',
  UNKNOWN_DRAFT: '붙인 작업사본을 찾지 못해 보내지 않았습니다.',
  FILE_TOO_LARGE: '붙인 파일이 너무 커서 보내지 않았습니다.',
  CAPTURE_LIMIT: '이 Agent가 한 번에 받을 수 있는 자료보다 많거나 커서 보내지 않았습니다.',
  UNSUPPORTED_SOURCE_FORMAT: '이 Agent의 엔진이 읽을 수 없는 형식의 파일이 포함돼 보내지 않았습니다.',
  CONTEXT_CAPTURE_INCOMPLETE: '일부만 담긴 웹 페이지가 포함돼 이 Agent에게 보내지 않았습니다.',
  CONTEXT_ENGINE_UNSUPPORTED: '지금 이 Agent의 엔진 연결에서는 붙인 자료를 읽을 수 없어 보내지 않았습니다.',
});
const DENIED_UNKNOWN = '이 자료를 보낼 수 없어요';
const deniedText = code => (own(DENIED_TEXT, code) ? DENIED_TEXT[code] : null);
const firstSentence = words => words.split(/(?<=[.!?])\s/)[0].replace(/\.$/, '');
/**
 * Why one Agent did not take a message: one short Korean sentence for the place beside its name, or null when no Korean reason is known. The steps that follow it are left
 * out. What it could not have (deniedAttachments) stands by name after the reason it was refused for, each reason once: '까닭: 이름, 이름 / 다른 까닭: 이름'.
 */
export function boardRefusalReason(row) {
  const code = row?.code, error = { code, message: row?.error }, said = chatOperationalNotice(row?.error);
  const words = boardSendErrorText(code) || profileSendErrorText(code) || chatModelSendErrorText(code) || bridgeErrorDisplayText(error) || bridgeReasonText(error)
    || (said && !said.detail ? said.text : null);
  const groups = new Map();
  for (const item of deniedOf(row)) {
    const why = firstSentence((item.code && item.code !== code ? boardSendErrorText(item.code) : words) || deniedText(item.code || code) || DENIED_UNKNOWN);
    groups.set(why, [...(groups.get(why) || []), item.label]);
  }
  if (groups.size) return [...groups].map(([why, names]) => `${why}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}개` : ''}`).join(' / ');
  return words ? firstSentence(words) : null;
}
/**
 * '접수: 솔빛 · 거절: 물결 (까닭)' from [group, names] pairs and the recipients that carry a `why`. Names refused for one reason stand together before it, and a
 * name without a known reason comes last, so no reason reads as another's. When everyone was refused for one reason, the refusal of the message says it
 * (sayWhy: nothing else says it).
 */
export function boardOutcomeText(groups, recipients = [], { sayWhy = false } = {}) {
  const reasons = new Map();
  for (const entry of Array.isArray(recipients) ? recipients : []) {
    if (entry?.group === '거절') reasons.set(entry.why || null, [...(reasons.get(entry.why || null) || []), entry.label]);
  }
  const unsaid = reasons.get(null) || [];
  reasons.delete(null);
  const plain = !reasons.size || !sayWhy && groups.length === 1 && reasons.size === 1 && !unsaid.length;
  return groups.map(([group, names]) => `${group}: ${group !== '거절' || plain ? names.join(', ')
    : [...[...reasons].map(([why, refused]) => `${refused.join(', ')} (${why})`), ...unsaid].join(', ')}`).join(' · ');
}
// More were called than answer to one message: those past the last one do not wait for a turn, for none will come. They are called again.
export const BOARD_LEFT_OUT = '인원 초과로 미실행';
// What a notice adds after its names.
const noticeSuffix = groups => (groups.some(([g]) => g === 'CPU 포화로 미실행') ? ' · 자동으로 시작하지 않습니다. CPU 사용량이 줄면 미실행 Agent만 다시 @로 불러 주세요.' : '')
  + (groups.some(([g]) => g === '접수 미확인') ? ' · 같은 요청을 다시 보내기 전에 활동 기록을 확인하세요.' : '')
  + (groups.some(([g]) => g === BOARD_LEFT_OUT) ? ` · ${SEND_ERROR_TEXT.BOARD_CHAIN_LIMIT}` : '');
/** The room's submit notice after one held member or Lead started: only that recipient leaves the '보류' group (the notice goes away when only '접수' is left). */
export function boardNoticeAfterLateStart(notice, memberRequestId, name, profileId = null) {
  if (!notice || !Array.isArray(notice.groups)) return notice;
  const sameRequest = typeof memberRequestId === 'string' && typeof notice.requestId === 'string' && notice.requestId && memberRequestId === notice.requestId;
  if (!sameRequest && !memberRequestOf(memberRequestId, notice.requestId)) return notice;
  if (Array.isArray(notice.recipients) && isProfileId(profileId)) {
    let matched = false;
    const recipients = notice.recipients.map(entry => {
      if (!matched && entry && entry.profileId === profileId && entry.group === '보류') {
        matched = true;
        return { ...entry, group: '접수' };
      }
      return entry;
    });
    if (!matched) return notice;
    const grouped = new Map();
    for (const entry of recipients) {
      if (!entry || typeof entry.group !== 'string' || typeof entry.label !== 'string') continue;
      if (!grouped.has(entry.group)) grouped.set(entry.group, []);
      grouped.get(entry.group).push(entry.label);
    }
    const groups = [...grouped];
    if (groups.length === 1 && groups[0][0] === '접수') return null;
    return { ...notice, recipients, groups, text: boardOutcomeText(groups, recipients) + noticeSuffix(groups) };
  }
  let matched = false;
  const groups = notice.groups
    .filter(entry => Array.isArray(entry) && typeof entry[0] === 'string' && Array.isArray(entry[1]))
    .map(([groupLabel, names]) => {
      const next = [...names];
      if (!matched && groupLabel === '보류') {
        const idx = next.indexOf(name);
        if (idx >= 0) {
          matched = true;
          next.splice(idx, 1);
        }
      }
      return [groupLabel, next];
    })
    .filter(([, names]) => names.length);
  if (!matched) return notice;
  const started = groups.find(([groupLabel]) => groupLabel === '접수');
  if (!started) groups.unshift(['접수', [name]]); else started[1].push(name);
  if (groups.length === 1 && groups[0][0] === '접수') return null;
  let recipientSynced = false;
  const nextRecipients = Array.isArray(notice.recipients)
    ? notice.recipients.map(entry => {
      if (!recipientSynced && entry && entry.label === name && entry.group === '보류') {
        recipientSynced = true;
        return { ...entry, group: '접수' };
      }
      return entry;
    })
    : undefined;
  return { ...notice, ...(nextRecipients ? { recipients: nextRecipients } : {}), groups, text: boardOutcomeText(groups, nextRecipients) + noticeSuffix(groups) };
}

// board.route.updated (EGDESK_BOARD_MULTI_COLLAB): what became of an Agent that waited for its turn, also when no run of it will ever start.
export const BOARD_ROUTE_UPDATED = 'board.route.updated';
// A route only moves forward: a replayed or late event never puts a member back to waiting, nor takes back an answer that ended.
// 'unknown' comes after the wait, for the turn did come, and gives way to whatever is known then.
const ROUTE_STEP = Object.freeze({ deferred: 0, unknown: 1, started: 2, failed: 3, cancelled: 3, completed: 3, ended: 3 });
const routeStep = status => (typeof status === 'string' && own(ROUTE_STEP, status) ? ROUTE_STEP[status] : -1);
const routeGroup = route => (route.status === 'deferred' ? route.code === 'local-host-pressure' ? 'CPU 포화로 미실행' : route.code === 'BOARD_CHAIN_LIMIT' ? BOARD_LEFT_OUT : '보류'
  : ({ failed: '거절', cancelled: '중지됨', unknown: '접수 미확인' })[route.status] ?? '접수');
function noticeAfterRoutes(thread, routes, requestId, changed) {
  const notice = thread.boardSubmitNotice ?? null;
  if (notice && notice.requestId !== requestId) return notice;
  const names = new Map(boardStoreMembers(thread).filter(member => member.profileId).map(member => [member.profileId, member.label]));
  const entryOf = (profileId, row = null) => {
    const route = routes[profileId], group = routeGroup(route), why = group === '거절' ? boardRefusalReason(row ?? route) : null;
    return { profileId, label: names.get(profileId) || label(row?.label) || 'Agent', group, ...(why && { why }), ...(group === '보류' && route.code && { code: route.code }) };
  };
  const entries = Array.isArray(notice?.recipients) ? notice.recipients.filter(entry => entry && typeof entry.group === 'string' && typeof entry.label === 'string')
    : notice ? Object.keys(routes).filter(id => routes[id]?.requestId === requestId || memberRequestOf(routes[id]?.requestId, requestId)).map(id => entryOf(id)) : [];
  for (const [profileId, row] of changed) {
    const at = entries.findIndex(entry => entry.profileId === profileId), next = entryOf(profileId, row);
    if (at >= 0) entries[at] = { ...next, label: entries[at].label };
    else entries.push(next);
  }
  const groups = new Map();
  for (const entry of entries) groups.set(entry.group, [...(groups.get(entry.group) || []), entry.label]);
  if ([...groups.keys()].every(group => group === '접수')) return null;
  const list = [...groups];
  return { ...notice, unknown: groups.has('접수 미확인'), requestId, text: boardOutcomeText(list, entries, { sayWhy: true }) + noticeSuffix(list), groups: list, recipients: entries };
}
/**
 * The room after a board.route.updated of its own message: the routes behind each Agent's chip and the submit notice. The same object when the event is another
 * room's or message's, names an Agent this message did not go to, or says nothing new.
 */
export function applyBoardRouteUpdate(thread, event, { clientThreadId = thread ? clientThreadBinding(thread) : null, now = Date.now() } = {}) {
  const details = event?.event === BOARD_ROUTE_UPDATED && isPlainMap(event.details) ? event.details : null;
  if (!details || !isBoardRoom(thread) || !clientThreadId || event.clientThreadId !== clientThreadId || (details.roomClientThreadId ?? clientThreadId) !== clientThreadId) return thread;
  const requestId = details.requestId ?? event.requestId;
  if (typeof requestId !== 'string' || !requestId || (event.requestId ?? requestId) !== requestId || !Array.isArray(details.recipients)) return thread;
  const routes = { ...thread.boardRoutes }, changed = new Map();
  for (const row of details.recipients.slice(0, MAX_ROOM_MEMBERS)) {
    const route = isProfileId(row?.profileId) && own(routes, row.profileId) ? routes[row.profileId] : null;
    if (!route || !['started', 'failed', 'cancelled', 'deferred', 'unknown'].includes(row.status) || route.requestId !== row.requestId
        || (row.requestId !== requestId && !memberRequestOf(row.requestId, requestId))) continue;
    const status = dispatchUnknown(row) ? 'unknown' : row.status;
    const code = status === 'started' ? BOARD_PEER_TURN_WAIT : typeof row.code === 'string' ? row.code : null;
    // Told that it started, and then that nobody knows: as long as no run of it is here, that is news too.
    const from = status === 'unknown' && boardRouteAwaitsRun(route) ? 0 : routeStep(route.status), to = routeStep(status);
    if (to < from || (to === from && (to > 0 || route.code === code))) continue;
    const { dispatchStatus: _sent, resumeRequired: _resume, deniedAttachments: _denied, ...rest } = route;
    routes[row.profileId] = { ...rest, status, code, at: now, ...(status === 'unknown' && dispatchFacts(row)), ...memberFacts(row) };
    changed.set(row.profileId, row);
  }
  return changed.size ? { ...thread, boardRoutes: routes, boardSubmitNotice: noticeAfterRoutes(thread, routes, requestId, changed) } : thread;
}

/** An answer of a member other than the Lead: it never rebinds the room's own conversation. */
export const isBoardMemberRun = run => run?.boardMember === true;

/**
 * One member's state in the room: the last run attributed to that Agent
 * (run.board), else the last board send's outcome for it. null = nothing to say.
 */
export function boardMemberState(profileId, { runs = [], routes = {}, connectedRunView = null } = {}) {
  if (!isProfileId(profileId)) return null;
  const run = (Array.isArray(runs) ? runs : []).findLast(candidate => candidate?.board?.profileId === profileId) || null;
  const route = own(routes, profileId) ? routes[profileId] : null;
  const routeNewer = route && run && route.requestId && run.requestId !== route.requestId && (!['started', 'completed', 'ended'].includes(route.status) || boardRouteAwaitsRun(route));
  if (run && !routeNewer) {
    if (isRunBusy(run)) {
      const working = typeof connectedRunView === 'function' ? connectedRunView(run) : { state: 'working' };
      if (!working) return null;
      if (working?.state === 'approval') return { kind: 'waiting', label: '승인 대기' };
      if (working?.state === 'question') return { kind: 'waiting', label: '답변 대기' };
      if (working?.state === 'stopping') return { kind: 'active', label: '중지하는 중' };
      return { kind: 'active', label: '작업 중' };
    }
    if (run.status === 'completed') return { kind: 'done', label: '완료' };
    if (['failed', 'interrupted', 'cancelled', 'unavailable'].includes(run.status)) return { kind: 'blocked', label: '막힘' };
    return null;
  }
  if (!route) return null;
  if (route.status === 'unknown') return { kind: 'waiting', label: '접수 미확인' };
  if (route.status === 'deferred' && route.code === 'local-host-pressure') return { kind: 'waiting', label: 'CPU 포화로 미실행' };
  if (route.status === 'deferred' && route.code === 'BOARD_CHAIN_LIMIT') return { kind: 'blocked', label: BOARD_LEFT_OUT };
  if (route.status === 'deferred') return { kind: 'waiting', label: '차례 대기' };
  if (route.status === 'failed') return { kind: 'blocked', label: '막힘' };
  if (route.status === 'cancelled') return { kind: 'blocked', label: '중지됨' };
  if (route.status === 'started') return { kind: 'active', label: '작업 중' };
  if (route.status === 'completed') return { kind: 'done', label: '완료' };
  return null;
}

// The store holds at most this many people and Agents in one room (egdesk-chat-store MAX_ROOM_MEMBERS). Owner approval pending.
const MAX_ROOM_MEMBERS = 64;
export const BOARD_MEMBER_LIMIT_TEXT = `한 방에는 ${MAX_ROOM_MEMBERS}명까지 넣을 수 있습니다. 몇을 빼고 다시 보내 주세요.`;
const SEND_ERROR_TEXT = Object.freeze({
  CHAT_CHANNEL_CHANGED: '이 대화의 답변 목적지가 바뀌었습니다. 대화방과 받는 사람을 확인한 뒤 다시 보내 주세요.',
  BOARD_DELIVERY_CHANGED: '보드 참여자나 전송 대상이 바뀌었습니다. 대화방을 다시 열고 전송 대상을 확인해 주세요.',
  BOARD_UNRESOLVED_ADDRESS: '확인할 수 없는 @대상이 있습니다. 대화방에 연결된 Agent를 다시 선택해 주세요. @all 또는 @everyone으로는 보낼 수 없습니다.',
  BOARD_ENGINE_UNSUPPORTED: '현재 Claude 보드에서는 @로 Agent를 부르거나 대화방의 대표 Agent에게 보낼 수 없습니다. 기본 Claude를 선택해 @없이 보내거나 Codex 보드에서 다시 확인해 주세요.',
  BOARD_AGENT_ENGINE_MISMATCH: '이 Agent는 Codex 엔진으로 저장되어 있어 Claude 보드에서 부를 수 없습니다. Agent의 답할 엔진을 Claude로 바꾸거나 Codex 보드에서 불러 주세요.',
  BOARD_DELIVERY_UNAVAILABLE: '현재 연결은 보드 전송 대상을 검증할 수 없습니다. EG-Desk 연결을 업데이트하고 다시 열어 주세요.',
  BOARD_SPEAKER_CHANGED: '이전 답변과 같은 Agent인지 확인할 수 없어 대화를 이어가지 않았습니다. 다른 Agent는 @로 부르거나 새 보드 대화에서 시작해 주세요.',
  BOARD_STATELESS_UNSUPPORTED: '기록 없이 시작할 때는 보드 Agent에게 따로 보낼 수 없습니다. 기록 없이 시작을 끄거나 대화방의 기본 엔진으로 보내 주세요.',
  BOARD_CONTEXT_SCOPE: '선택한 자료는 이 대화방의 대화에서만 사용할 수 있습니다. 자료를 빼거나 대화방의 대표 Agent 한 명만 선택해 주세요.',
  BOARD_NO_RECIPIENT: '이 보드 스레드에서 답할 Agent가 없습니다. @로 Agent를 부르거나 대화방의 Agent를 정해 주세요.',
  BOARD_MEMBERS_REQUIRED: '이 보드 스레드의 참여자를 확인하지 못했습니다. 다시 보내 주세요.',
  INVALID_BOARD_MEMBERS: '이 보드 스레드의 참여자 정보가 올바르지 않습니다. 참여자를 확인해 주세요.',
  INVALID_BOARD_MESSAGES: '최근 대화를 함께 보내지 못했습니다. 다시 보내 주세요.',
  INVALID_BOARD_SEND: '이 보드 스레드 메시지를 보낼 수 없습니다. 다시 보내 주세요.',
  'local-host-pressure': '이 컴퓨터의 CPU 사용량이 높아 시작하지 않았습니다. 사용량이 줄면 보류된 Agent만 다시 @로 불러 주세요.',
  BOARD_CONCURRENCY_LIMIT: '이 보드 스레드에서는 Agent 2명까지 동시에 일합니다. 앞 작업이 끝난 뒤 다시 보내 주세요.',
  BOARD_BROWSER_BOUNDED: '브라우저 조작을 맡긴 메시지는 보드 스레드의 한 Agent에게만 보낼 수 있습니다. @부름을 빼고 보내 주세요.',
  // EGDESK_BOARD_MULTI_COLLAB: the same words the bridge answers with.
  BOARD_MEMBER_ENGINE_DRIFT: '이 Agent의 엔진 설정이 이 보드 방의 이전 답변과 달라 보내지 않았습니다. 새 보드 대화를 열거나 Agent 엔진을 원래대로 맞춰 주세요.',
  BOARD_ATTACHMENT_ACCESS_DENIED: '이 Agent에게 맡기지 않은 프로젝트 파일이 포함돼 보내지 않았습니다.',
  BOARD_ATTACHMENT_CEILING_DENIED: '이 Agent의 도구 제한 때문에 첨부한 자료를 볼 수 없어 보내지 않았습니다.',
  BOARD_ATTACHMENT_OPAQUE: '로그인이나 사생활 보호 화면은 보드 대화에 첨부할 수 없습니다.',
  BOARD_CARDS_BIND_REQUIRED: '보드를 먼저 묶으면 그 보드의 열린 카드 요약을 함께 보낼 수 있습니다.',
  BOARD_CHAIN_LIMIT: '한 번에 최대 6명까지 차례로 답할 수 있습니다. 나머지는 다시 @로 불러 주세요.',
  BOARD_CHAIN_STOPPED: '중지 요청으로 아직 시작하지 않은 멤버의 차례를 취소했습니다.',
  INVALID_BOARD_CARDS: '열린 카드 요약 형식이 올바르지 않아 보내지 않았습니다.',
  INVALID_BOARD_ATTACHMENTS: '보드 첨부 자료 형식이 올바르지 않아 보내지 않았습니다.',
});
/** Korean text for a refused Board Thread send, or null for other codes. */
export const boardSendErrorText = code => (own(SEND_ERROR_TEXT, code) ? SEND_ERROR_TEXT[code] : null);

// CHAT-10 robustness (a): a member's run events can arrive before the HTTP
// answer of /chat/board/send names its run. The bridge names a member's
// request `${roomRequestId}~<hash>`, so while that send is pending its
// members' events are held (bounded per send, short TTL) and replayed once
// the runs are registered. Anything else is not held.
// EGDESK_BOARD_MULTI_COLLAB: the room's own Agent called after another one (`lead`) begins on its own turn, and that too can come before the answer. Its events wait
// in the same line, or its answer would stand before the first one's and the answer of the send would put it back to waiting. They are its only copy: none of them is
// dropped, and when no answer of the send ever comes they are handed back (`left`).
const EARLY_EVENTS_MAX = 64;
const EARLY_EVENTS_TTL_MS = 15000;
const memberRequestOf = (requestId, roomRequestId) => typeof requestId === 'string' && typeof roomRequestId === 'string' && roomRequestId
  && requestId.startsWith(`${roomRequestId.slice(0, 200)}~`);

const EARLY_PENDING_MAX = 128;

export function createBoardEarlyEvents({ max = EARLY_EVENTS_MAX, ttlMs = EARLY_EVENTS_TTL_MS, now = () => Date.now() } = {}) {
  const safeMax = Number.isFinite(max) && max > 0 ? Math.floor(max) : EARLY_EVENTS_MAX;
  const safeTtlMs = Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : EARLY_EVENTS_TTL_MS;
  const safeNow = () => { try { const t = Number(now()); return Number.isFinite(t) ? t : Date.now(); } catch { return Date.now(); } };
  const pending = new Map();  // room requestId → [{ event, at }]
  const leads = new Map();    // room requestId → what takes the Lead's events when the send ends without an answer
  const drop = requestId => { pending.delete(requestId); leads.delete(requestId); };
  const prune = rows => { const cutoff = safeNow() - safeTtlMs; while (rows.length && rows[0].at < cutoff) rows.shift(); return rows; };
  return {
    open(requestId, { lead = false } = {}) {
      if (typeof requestId !== 'string' || !requestId) return;
      if (!pending.has(requestId)) {
        while (pending.size >= EARLY_PENDING_MAX) drop(pending.keys().next().value);
        pending.set(requestId, []);
      }
      if (lead === true) leads.set(requestId, null);
    },
    /** true when the event was kept for a pending board send. left(event): where an event of the Lead goes when that send ends without an answer. */
    hold(event, left = null) {
      for (const [requestId, rows] of pending) {
        // A route update names the message itself, not one member of it.
        const lead = leads.has(requestId);
        if (!memberRequestOf(event?.requestId, requestId) && !(event?.requestId === requestId && (lead || event.event === BOARD_ROUTE_UPDATED))) continue;
        if (lead) leads.set(requestId, left);
        (lead ? rows : prune(rows)).push({ event, at: safeNow() });
        if (!lead && rows.length > safeMax) rows.splice(0, rows.length - safeMax);
        return true;
      }
      return false;
    },
    /** The held events of this send in arrival order (expired ones dropped); the send is no longer pending. */
    release(requestId) { const rows = pending.get(requestId) || [], lead = leads.has(requestId); drop(requestId); return (lead ? rows : prune(rows)).map(row => row.event); },
    close(requestId) {
      const rows = pending.get(requestId) || [], left = leads.get(requestId);
      drop(requestId);
      if (typeof left === 'function') for (const { event } of rows) if (event.requestId === requestId && event.event !== BOARD_ROUTE_UPDATED) left(event);
    },
    size(requestId) { return pending.has(requestId) ? (leads.has(requestId) ? pending.get(requestId) : prune(pending.get(requestId))).length : 0; },
    clear() { pending.clear(); leads.clear(); },
    dispose() { pending.clear(); leads.clear(); },
  };
}

// CHAT-10 robustness (b): after a restart the other members' answers live
// only in their own conversations (board-member:…). The room's history keeps
// a 'board.routed' line naming each member's conversation; those answers are
// read back from the local store and shown in the room again.
const MEMBER_THREAD_PREFIX = 'board-member:';
export const isBoardMemberThreadId = id => typeof id === 'string' && id.startsWith(MEMBER_THREAD_PREFIX);

/** memberClientThreadId → { profileId, label } from a room's 'board.routed' history events. */
export function boardRoutedMembers(events) {
  const found = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.event !== 'board.routed') continue;
    for (const row of Array.isArray(event.details?.recipients) ? event.details.recipients : []) {
      if (!row || !isBoardMemberThreadId(row.clientThreadId) || !isProfileId(row.profileId) || row.status !== 'started') continue;
      found.set(row.clientThreadId, { profileId: row.profileId, label: label(row.label) || null });
    }
  }
  return found;
}

// Acceptance is a transport fact, not proof that an inference observed it. The
// historical renderer reconstructs only this enum, never arbitrary stored detail.
export function boardPeerReceipt(id, status, timing = null) {
  if (typeof id !== 'string' || !/^egdesk-peer:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || !['completed', 'declined', 'unknown'].includes(status)) return null;
  const order = status === 'completed' && ['sentAfterPublication', 'ackAfterPublication'].includes(timing) ? timing : null;
  const text = order === 'sentAfterPublication' ? '이 Agent가 답변을 공개한 뒤에 상대 발언을 보냈고, 입력으로 접수됐습니다. 이후 답변에 반영됐는지는 확인되지 않았습니다.'
    : order === 'ackAfterPublication' ? '입력은 이 Agent의 답변 공개 전에 보냈고, 접수 확인은 공개 뒤에 도착했습니다. 답변에 반영됐는지는 확인되지 않았습니다.'
    : status === 'completed' ? '이 턴의 입력으로 접수됨. 답변에 반영됐는지는 확인되지 않았습니다.'
    : status === 'declined' ? '이 턴이 입력을 받지 않았습니다. 다시 보내지 않습니다.' : '이 턴의 입력 접수 여부를 확인하지 못했습니다. 다시 보내지 않습니다.';
  return { id, kind: 'boardPeerInput', title: '보드 발언 전달', status, detail: { text, ...(order ? { timing: order } : {}) }, sourceRefs: [] };
}

// Read-only projection for the owning Board's activity panel. A route alone is
// not proof of a particular run. Join a stored answer to its exact member run;
// never merge a member's tool history, sources, inputs, messages or permissions.
export function foldBoardMemberWork(room, messages, runs, member, scope) {
  const current = Array.isArray(room?.localRuns) ? room.localRuns : [];
  if (!isBoardRoom(room) || room.id !== member?.roomId || !isProfileId(member.profileId)
      || !isBoardMemberThreadId(scope?.clientThreadId) || !scope.localConversationId) return current;
  const msgList = Array.isArray(messages) ? messages : [];
  const result = [...current];
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || typeof r !== 'object') continue;
    if (r.localHistory !== true || !r.localRunId || !r.runId || !r.conversationId || r.answerId !== r.conversationId + '/' + r.runId
        || r.localConversationId !== scope.localConversationId || r.clientThreadId !== scope.clientThreadId
        || r.board?.roomClientThreadId !== room.id || r.board.profileId !== member.profileId
        || (r.profileBinding && r.profileBinding.profileId !== member.profileId)) continue;
    if (!msgList.some(m => m && typeof m === 'object' && m.role === 'assistant' && !isChatWorkNote(m) && ['complete', 'completed'].includes(m.status)
        && m.localMessageId && m.localRunId === r.localRunId && m.runId === r.runId && m.conversationId === r.conversationId && m.answerId === r.answerId)) continue;
    const notes = (Array.isArray(r.activities) ? r.activities : []).filter(a => a?.kind === 'workNote' && a.status === 'completed' && typeof a.id === 'string'
      && a.id.startsWith('work-note:') && typeof a.detail?.text === 'string').slice(-100)
      .map(a => ({ id: a.id, kind: 'workNote', title: '작업 메모', status: 'completed', detail: { text: sanitizeBoardBody(a.detail.text, 4000) }, sourceRefs: [] }));
    const receipts = (Array.isArray(r.activities) ? r.activities : []).filter(a => a?.kind === 'boardPeerInput').slice(-1).map(a => boardPeerReceipt(a.id, a.status, a.detail?.timing)).filter(Boolean);
    if (!notes.length && !receipts.length) continue;
    const view = { memberWorkHistory: true, localHistory: true, localThreadId: room.id, clientThreadId: scope.clientThreadId,
      localConversationId: scope.localConversationId, localRunId: r.localRunId, conversationId: r.conversationId, runId: r.runId, answerId: r.answerId,
      status: ['completed', 'failed', 'interrupted', 'cancelled'].includes(r.status) ? r.status : 'unavailable',
      board: { profileId: member.profileId, roomClientThreadId: room.id }, activities: [...notes, ...receipts] };
    const index = result.findIndex(other => other && typeof other === 'object' && other.memberWorkHistory && other.localConversationId === view.localConversationId
      && other.localRunId === view.localRunId && other.conversationId === view.conversationId && other.runId === view.runId);
    if (index < 0) result.push(view); else result[index] = view;
  }
  return result;
}

/**
 * The room's routes with one member's stored runs told: a route only says the Agent started, and after a restart no live run
 * is left to say that it finished. `ended`: the store cannot tell how.
 */
export function settleBoardRoutes(room, runs, member) {
  const routes = room?.boardRoutes, route = own(routes || {}, member?.profileId) ? routes[member.profileId] : null;
  if (route?.status !== 'started' || !route.requestId) return routes;
  const status = (Array.isArray(runs) ? runs : []).findLast(run => run?.requestId === route.requestId)?.status;
  const settled = status === 'completed' ? 'completed' : ['failed', 'interrupted', 'cancelled', 'unavailable'].includes(status) ? 'failed' : status === 'unknown' ? 'ended' : null;
  return settled ? { ...routes, [member.profileId]: { ...route, status: settled } } : routes;
}

const timeOf = value => (typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN);
const MESSAGE_IDENTITY_FIELDS = ['providerItemId', 'runId', 'conversationId', 'boardMemberProfileId'];
function sameMessage(a, b) {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return false;
  // One member turn can contain multiple published items. Once both
  // records identify their stored item, a shared run must not override that identity.
  if (a.localMessageId && b.localMessageId) return a.localMessageId === b.localMessageId;
  // Legacy rows may lack a store ID. Do not infer equality across known different
  // items, runs, member conversations or authors (provider item IDs are not global).
  if (MESSAGE_IDENTITY_FIELDS.some(key => a[key] && b[key] && a[key] !== b[key])) return false;
  if (a.id && a.id === b.id) return true;
  return !!(a.runId && a.runId === b.runId && a.role === b.role && a.boardMemberProfileId && a.boardMemberProfileId === b.boardMemberProfileId);
}

// The room's own request ID inside a member's (helper boardMemberRequestId: `<room request>~<16 hex>`); the shortened form of a very long ID names no request.
const roomRequestOf = id => (typeof id === 'string' && !/~[0-9a-f]{16}~[0-9a-f]{16}$/.test(id) && /^(.+)~[0-9a-f]{16}$/.exec(id)?.[1]) || null;
const placeByTime = (messages, row) => {
  const at = timeOf(row.createdAt);
  let index = messages.length;
  if (Number.isFinite(at)) { const after = messages.findIndex(message => message && timeOf(message.createdAt) > at); if (after >= 0) index = after; }
  messages.splice(index, 0, row);
};

// What the called Agents did with a question still marked as on its way: one took it, it got through; every one it names refused it,
// it did not. Each Agent's word is kept, because they are read one by one, also while the send is still going out to the next one:
// a refusal is only shown once none of them can have it, or the person would send it again to one that does.
function withMemberOutcome(room, message, profileId, known) {
  const mark = message.memberOutcomes;
  if (!known || !onItsWay(message) && !(mark && message.status === 'failed')) return message;
  const { memberOutcomes: _mark, refused: _refused, ...asked } = message;
  if (known === 'taken') return { ...asked, status: 'accepted' };
  const memberOutcomes = { ...mark, [profileId]: known };
  // Its Lead was asked too: the room's own store says what became of it.
  if (Number.isSafeInteger(message.localSeq)) return message;
  const named = known === 'refused' ? boardAddresses(message.content, boardStoreMembers(room)).mentioned.flatMap(agent => agent.profileId || []) : [];
  return [...named.map(id => memberOutcomes[id]), ...Object.values(memberOutcomes)].every(word => word === 'refused') ? { ...asked, memberOutcomes, refused: true, status: 'failed' }
    : { ...asked, memberOutcomes, status: message.status === 'failed' ? 'unconfirmed' : message.status };
}

/**
 * The room's messages with one member's stored answers folded in: only that
 * member's finished answers, under its own name and face, placed by time,
 * never twice. A message that only called members is stored in their
 * conversations alone, so the person's words come back from there too,
 * unless the room already shows that request. `outcomes` (questionOutcomes of
 * the member's events) tells which of them a member took.
 */
export function foldBoardMemberAnswers(roomThread, memberMessages, member, { profiles = [], outcomes = null } = {}) {
  const current = Array.isArray(roomThread?.messages) ? roomThread.messages : [];
  if (!member || !isProfileId(member.profileId)) return current;
  const who = boardMemberRequest({ profileId: member.profileId, label: member.label }, roomThread || {}, { profiles });
  const messages = [...current];
  for (const stored of Array.isArray(memberMessages) ? memberMessages : []) {
    const asked = stored?.role === 'user' && text(stored.content) ? roomRequestOf(stored.requestId) : null;
    const shown = asked ? messages.findIndex(message => message?.role === 'user' && message.requestId === asked) : -1;
    if (shown >= 0) messages[shown] = withMemberOutcome(roomThread, messages[shown], member.profileId, outcomes?.get(stored.requestId));
    // The room's own store counts it when its Lead was asked too; else its place is its time, also after the room's messages are merged again.
    if (shown >= 0 && !Number.isSafeInteger(messages[shown].localSeq) && messages[shown].boardMembersOnly !== true) {
      placeByTime(messages, { ...messages.splice(shown, 1)[0], boardMembersOnly: true });
    } else if (asked && shown < 0 && stored.refused !== true) { // refused: it never went, and its text is still in the composer
      const { localSeq: _order, seq: _seq, clientId: _client, conversationId: _conversation, runId: _run, localRunId: _localRun, answerId: _answer, ...mine } = stored;
      placeByTime(messages, { ...mine, requestId: asked, localHistory: true, boardMembersOnly: true });
    }
    if (!stored || typeof stored !== 'object' || isChatWorkNote(stored) || stored.role !== 'assistant' || !['complete', 'completed'].includes(stored.status ?? 'complete') || !text(stored.content)) continue;
    const { localSeq: _seq, ...rest } = stored;
    const answer = { ...rest, authorName: who.authorName, ...(who.authorAvatar ? { authorAvatar: who.authorAvatar } : {}),
      boardMemberProfileId: member.profileId, localHistory: true };
    const match = messages.findIndex(message => sameMessage(answer, message));
    if (match >= 0) {
      const previous = messages[match];
      // An earlier page (or its Desk copy) may predate the run checkpoint.
      // Enrich only the very same member, stored item and local run; never
      // replace the visible row, its author, or its cache/history provenance.
      if (previous?.boardMemberProfileId === member.profileId && previous.localMessageId && previous.localMessageId === answer.localMessageId
          && previous.localRunId && previous.localRunId === answer.localRunId) messages[match] = fillHistoryAnswerIds(previous, answer);
      continue;
    }
    placeByTime(messages, answer);
  }
  return messages;
}

// ── Round k (L77): a Board Thread bound to a Board (flag EGDESK_BOARD_THREAD_BIND, default off) ──
// The bridge's chat store keeps the Board id (GET/POST /chat/board/members, field boardId); the screen mirrors it on the
// thread as `boundBoardId`. Every new phrase of this feature is in BOARD_BIND_TEXT.
export function cleanDuplicateBoardThreadTitle(title) {
  const clean = safeBoardStr(title).normalize('NFC').replace(BOARD_UNSAFE_CTRL_RE, ' ').replace(BOARD_LONE_SURROGATE_RE, '').trim();
  if (!clean) return clean;
  // Collapse duplicated trailing "Board Board" / "보드 보드" / "Board 보드" (with optional "대화")
  // into a single D2 "보드" without touching valid single-word titles like "물류 Board 대화".
  // Scan right-to-left in O(N) so repeated " board" tokens before a non-matching tail never backtrack.
  const isWs = ch => /\s/u.test(ch);
  let end = clean.length;
  let suffix = '';
  if (clean.endsWith('대화')) {
    let wsStart = clean.length - 2;
    while (wsStart > 0 && isWs(clean[wsStart - 1])) wsStart--;
    if (wsStart < clean.length - 2) {
      suffix = clean.slice(wsStart);
      end = wsStart;
    }
  }
  let count = 0;
  let cut = end;
  while (cut > 0) {
    let wordStart = -1;
    if (cut >= 5 && clean.slice(cut - 5, cut).toLowerCase() === 'board') wordStart = cut - 5;
    else if (cut >= 2 && clean.slice(cut - 2, cut) === '보드') wordStart = cut - 2;
    if (wordStart <= 0) break;
    let wsStart = wordStart;
    while (wsStart > 0 && isWs(clean[wsStart - 1])) wsStart--;
    if (wsStart === wordStart) break;
    count++;
    cut = wsStart;
  }
  return count >= 2 ? `${clean.slice(0, cut)} 보드${suffix}` : clean;
}

export const BOARD_BIND_TEXT = Object.freeze({
  chipNone: '보드 묶기',
  chipUnknown: '묶인 보드',
  chipTitleNone: '이 보드 스레드를 한 보드에 묶으면 그 보드가 기준 보드가 됩니다',
  chipTitleBound: title => `${title}에 묶인 보드 스레드입니다. 눌러서 다른 보드로 바꾸거나 풀 수 있습니다`,
  pickTitle: '어느 보드에 묶을까요?',
  clear: '보드 묶기 풀기',
  none: '고를 수 있는 저장된 보드가 없습니다',
  menuOpen: '보드 대화',
  menuOpenTitle: '이 보드에 묶인 보드 대화를 엽니다. 없으면 새로 만듭니다',
  // A Board whose name already ends in Board/보드 is named once (avoids duplicate "Board Board" / "보드 보드"). New titles only.
  newThreadTitle: title => {
    const clean = cleanDuplicateBoardThreadTitle(title);
    return /(?:board|보드)$/iu.test(clean) ? `${clean} 대화` : `${clean} 보드 대화`;
  },
  listBoard: title => `보드 · ${title}`,
  saveFailed: '보드 묶기를 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  close: '닫기',
});

export const boardThreadBindEnabled = bridgeState => bridgeState?.capabilities?.boardThreadBind === true;

const boardIdText = value => (typeof value === 'string' && value.trim() && value.length <= 512 && !value.includes('\0') ? value : null);

/** The Board a Board Thread is bound to, or null (a DM never is). */
export const boundBoardId = (thread, on = true) => (on === true && isBoardRoom(thread) ? boardIdText(thread.boundBoardId) : null);

/** Where a turn starts: the room's own Board first (also from the right panel), then the Board the chat card sits on. */
export function turnOriginBoard({ on = false, thread = null, cardBoardId = null } = {}) {
  return boundBoardId(thread, on) ?? boardIdText(cardBoardId);
}

/** The Board a new Board Thread is bound to: the DM card's Board, else the Board being worked on. */
export function boardForNewThread({ on = false, cardBoardId = null, workingBoardId = null } = {}) {
  return on === true ? (boardIdText(cardBoardId) ?? boardIdText(workingBoardId)) : null;
}

/** The Board Thread bound to a Board (the most recently updated one), or null. */
export function boardThreadForBoard(threads, boardId, on = true) {
  const id = boardIdText(boardId);
  if (!on || !id) return null;
  const rank = value => { const t = timeOf(value); return Number.isFinite(t) ? t : 0; };
  return (Array.isArray(threads) ? threads : []).filter(thread => boundBoardId(thread) === id)
    .sort((a, b) => rank(b.updatedAt) - rank(a.updatedAt))[0] ?? null;
}

/** The chip in a Board Thread's head: { label, title, bound }, or null for a DM or while the flag is off. */
export function boardBindChip(thread, boardTitles, on = true) {
  if (on !== true || !isBoardRoom(thread)) return null;
  const id = boundBoardId(thread);
  if (!id) return { label: BOARD_BIND_TEXT.chipNone, title: BOARD_BIND_TEXT.chipTitleNone, bound: false, boardId: null };
  const title = isPlainMap(boardTitles) && own(boardTitles, id) ? cleanTitle(boardTitles[id]) : '';
  return { label: title || BOARD_BIND_TEXT.chipUnknown, title: BOARD_BIND_TEXT.chipTitleBound(title || BOARD_BIND_TEXT.chipUnknown), bound: true, boardId: id };
}

// Flag EGDESK_BOARD_BIND_BY_TALK (bridge capability boardBindByTalk, default off): the chip and its menu hide; the Board changes by talking.
// The once-per-turn asker lives beside the other talk controllers (the bridge's ontology route and its profile marker).
export { createBoardBindTalkController } from './EGDeskMembrainOntology.sys.mjs';
export const boardBindTalkEnabled = bridgeState => bridgeState?.capabilities?.boardBindByTalk === true && boardThreadBindEnabled(bridgeState);

/** The connected Board's name as plain words in a Board Thread's head: { title, boardId }, or null (no Board, a Board without a saved name, a DM). */
export function boardBindHeadName(thread, boardTitles, on = true) {
  const id = on === true ? boundBoardId(thread) : null;
  const title = id && isPlainMap(boardTitles) && own(boardTitles, id) ? cleanTitle(boardTitles[id]) : '';
  return title ? { title, boardId: id } : null;
}

/** The request for a finished turn of a Board Thread: the person's message and the saved Boards' ids and names; null when there is nothing to ask. */
export function boardBindTalkRequest({ run, thread, clientThreadId, boardTitles } = {}) {
  if (!run || run.status !== 'completed' || !run.runId || !isBoardRoom(thread) || !text(clientThreadId)) return null;
  const user = (Array.isArray(thread.messages) ? thread.messages : []).filter(m => m?.role === 'user').at(-1);
  const message = safeBoardStr(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  const boards = isPlainMap(boardTitles)
    ? Object.entries(boardTitles).filter(([id, title]) => boardIdText(id) && cleanTitle(title)).map(([id, title]) => ({ id, title: cleanTitle(title) }))
    : [];
  return { message, clientThreadId, boards, turn: { ...(run.conversationId ? { conversationId: run.conversationId } : {}), runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
}

/** The Board's name beside a Board Thread in the chat list, or null. */
export function boardListLabel(thread, boardTitles, on = true) {
  const id = boundBoardId(thread, on);
  const title = id && isPlainMap(boardTitles) && own(boardTitles, id) ? cleanTitle(boardTitles[id]) : '';
  return title ? BOARD_BIND_TEXT.listBoard(title) : null;
}

/** Boards to choose from: the saved ones, the bound one marked. */
export function boardBindChoices(thread, boardTitles) {
  const current = boundBoardId(thread);
  return isPlainMap(boardTitles)
    ? Object.entries(boardTitles).filter(([id, title]) => boardIdText(id) && cleanTitle(title))
      .map(([id, title]) => ({ id, title: cleanTitle(title), current: id === current }))
    : [];
}

/** POST /chat/board/members body that binds (or, with null, unbinds) the room's Board. */
export const boardBindRequest = (clientThreadId, boardId) => ({ clientThreadId, boardId: boardIdText(boardId) });

/** What the store says about the room's Board: undefined (no field, flag off or an older bridge), null (unbound) or the id. */
export function boardIdFromAnswer(answer) {
  if (!answer || typeof answer !== 'object' || !Object.hasOwn(answer, 'boardId')) return undefined;
  return boardIdText(answer.boardId);
}
