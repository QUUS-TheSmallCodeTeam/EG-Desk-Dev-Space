// Round n canonical design, lane RESTORE (CRIT-n #13; philosophy P7: the fact stays, in a person's words).
// The Board member check card (.egd-board-missing) is what a saved card becomes when it cannot be reopened. With the
// look on, its title is something a person can read (the saved title, else the address with percent-encoding undone,
// host and path, cut short) and its sentence is one short line; the original sentence and the full address stay
// reachable (title attribute and the "저장된 참조 보기" fold). Pure: no DOM, no timers, no globals. The surface calls
// restoreCardView only while the look is on; off never reaches this file.

import { CARD_KIND_LABELS } from './EGDeskDockLayout.sys.mjs';

/** Every new word this lane shows. Approval pending. */
export const RESTORE_CARD_TEXT = Object.freeze({
  identityMissing: '원래 분리 환경을 찾지 못해, 다른 환경으로 대신 열지 않았습니다.',
  addressMissing: '저장된 주소가 없어 열지 못했습니다.',
  fileMissing: '파일을 찾지 못했습니다. 원래 자리에 돌려놓고 다시 확인하세요.',
  terminalEnded: '이전 터미널 연결은 이어지지 않았습니다. 이전 명령은 다시 실행하지 않습니다.',
  needsCheck: '연결을 확인한 뒤 열 수 있습니다.',
  failed: '지금은 열지 못했습니다. 다시 확인해 보세요.',
  untitled: '이름 없는 카드',
  detailAddress: '주소',
  detailReason: '사유',
});

/** Closed reason codes (I-8 / M4-2) used for code-first matching so wording edits never silently fall back to `failed`. */
export const RESTORE_CARD_REASON_CODES = Object.freeze({
  needsCheck: 'needsCheck',
  addressMissing: 'addressMissing',
  fileMissing: 'fileMissing',
  identityMissing: 'identityMissing',
  terminalEnded: 'terminalEnded',
  failed: 'failed',
});

export const TERMINAL_RESTORE_REASON = '저장된 터미널 배치입니다. 이전 터미널 연결은 확인되지 않았습니다. 새 세션을 직접 열 수 있으며 이전 명령은 재실행하지 않습니다.';

/** The sentences the surface writes today (mountBoardMember, restoreCardFromState, spawnBrowserCard), by the short line that replaces them on screen. A sentence not listed here reads as `failed`; the sentence itself always stays in the detail. */
export const RESTORE_CARD_REASONS = Object.freeze({
  '이 구성원은 연결 상태를 확인한 뒤 열 수 있습니다.': RESTORE_CARD_REASON_CODES.needsCheck,
  '저장된 주소가 없습니다.': RESTORE_CARD_REASON_CODES.addressMissing,
  '파일을 찾을 수 없습니다. 원래 위치에 복구한 뒤 다시 확인하세요.': RESTORE_CARD_REASON_CODES.fileMissing,
  '저장된 분리 환경의 연결 정보가 없어 안전하게 열 수 없습니다.': RESTORE_CARD_REASON_CODES.identityMissing,
  '저장된 분리 환경을 확인할 수 없어 기본 환경으로 열지 않았습니다.': RESTORE_CARD_REASON_CODES.identityMissing,
  '분리 환경을 안전하게 열 수 없어 기본 환경으로 전환하지 않았습니다.': RESTORE_CARD_REASON_CODES.identityMissing,
  [TERMINAL_RESTORE_REASON]: RESTORE_CARD_REASON_CODES.terminalEnded,
});

export const RESTORE_CARD_TITLE_MAX = 48;

const text = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
// Characters that must not come out of an encoded address into a title: controls, bidi overrides and isolates,
// zero-width and other invisible format characters, line separators, and spaces other than the plain one.
const UNSAFE = /[\u0000-\u001f\u007f-\u00a0\u00ad\u061c\u115f\u1160\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufeff\ufff9-\ufffd]/u;

/** Percent-decoding for display. Reserved characters (/ ? # & = and the like) stay encoded, a broken sequence or one that hides an unsafe character keeps the text as it was. */
export function decodeForDisplay(value) {
  const raw = typeof value === 'string' ? value : '';
  if (!raw.includes('%')) return raw;
  return raw.split('/').map(part => {
    try { const decoded = decodeURI(part); return UNSAFE.test(decoded) ? part : decoded; } catch { return part; }
  }).join('/');
}

function cut(value, max) {
  const chars = Array.from(value);
  return chars.length <= max ? value : `${chars.slice(0, Math.max(1, max - 1)).join('')}…`;
}

/** An address as a person reads it: no scheme for http(s), no sign-in part, no query or fragment, decoded path. `full` keeps the query and fragment. file: addresses give the file name. Anything else comes back trimmed. */
export function readableAddress(uri, { max = RESTORE_CARD_TITLE_MAX } = {}) {
  const raw = text(uri);
  if (!raw) return { short: '', full: '' };
  const match = raw.match(/^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)([\s\S]*)$/i);
  if (!match) return { short: cut(decodeForDisplay(raw), max), full: decodeForDisplay(raw) };
  const scheme = match[1].toLowerCase(), host = match[2].slice(match[2].lastIndexOf('@') + 1).toLowerCase();
  const pathPart = decodeForDisplay(match[3]), rest = decodeForDisplay(match[4]);
  if (scheme === 'file') {
    const name = pathPart.split('/').filter(Boolean).pop() || pathPart || raw;
    return { short: cut(name, max), full: pathPart || raw };
  }
  const web = scheme === 'http' || scheme === 'https';
  const head = web ? host : `${scheme}://${host}`;
  let trimEnd = pathPart.length;
  while (trimEnd > 0 && pathPart.charCodeAt(trimEnd - 1) === 47) trimEnd--;
  const trimmed = pathPart === '/' ? '' : pathPart.slice(0, trimEnd);
  // The scheme stays in the full form when it is not https, so "not secure" is never dropped from what can be read.
  return { short: cut(`${head}${trimmed}`, max), full: `${scheme === 'https' ? '' : `${scheme}://`}${host}${pathPart}${rest}` };
}

/** A saved path as its last name; the whole path is the full form. */
export function readablePath(value, { max = RESTORE_CARD_TITLE_MAX } = {}) {
  const raw = text(value);
  if (!raw) return { short: '', full: '' };
  const name = raw.split(/[\\/]/).filter(Boolean).pop() || raw;
  return { short: cut(name, max), full: raw };
}

/** The title of the check card: the saved title if there is one, else the path or the address in readable form, else what the card showed before (the type). */
export function restoreCardTitle(record, { max = RESTORE_CARD_TITLE_MAX } = {}) {
  const ref = record?.sourceRef || {};
  const where = text(ref.path) ? readablePath(ref.path, { max }) : readableAddress(ref.uri || record?.runtimeState?.uri, { max });
  const saved = [record?.title, record?.runtimeState?.title, ref.title].map(text).find(Boolean) || '';
  // A saved title that is itself an address (a page that never got a title) is read as an address.
  const savedIsAddress = /^[a-z][a-z0-9+.-]*:\/\//i.test(saved);
  const rawType = text(record?.type);
  const typeKey = rawType.toLowerCase();
  const typeLabel = (Object.hasOwn(CARD_KIND_LABELS, typeKey) ? CARD_KIND_LABELS[typeKey] : '') || rawType;
  const title = saved && !savedIsAddress ? cut(saved, max) : where.short || (savedIsAddress ? readableAddress(saved, { max }).short : '') || typeLabel || RESTORE_CARD_TEXT.untitled;
  return { title, full: where.full || (savedIsAddress ? readableAddress(saved).full : '') };
}

function resolveReasonCode(candidate) {
  return typeof candidate === 'string' && Object.hasOwn(RESTORE_CARD_REASON_CODES, candidate)
    ? RESTORE_CARD_REASON_CODES[candidate] : '';
}

/** Which short line stands for a reason code or sentence. Code matching runs first to prevent silent fallback when wording changes. */
export function restoreCardReasonKey(reason, reasonCode = null) {
  const byCode = resolveReasonCode(reasonCode)
    || (reason && typeof reason === 'object' ? resolveReasonCode(reason.reasonCode) : '');
  if (byCode) return byCode;
  const raw = reason && typeof reason === 'object' ? reason.message : reason;
  const normalized = text(raw);
  const key = Object.hasOwn(RESTORE_CARD_REASONS, normalized) ? RESTORE_CARD_REASONS[normalized] : '';
  return key || RESTORE_CARD_REASON_CODES.failed;
}

/**
 * What the check card shows while the look is on.
 * title/titleHint: the strong line and its tooltip (the full readable address, when there is one).
 * line: one short sentence. detail: the original sentence, for the tooltip of the line.
 * detailLines: lines for the fold, above the saved reference (the address in full, the original sentence).
 */
export function restoreCardView(record, reason, options = null) {
  const { title, full } = restoreCardTitle(record);
  const raw = reason && typeof reason === 'object' ? reason.message : reason;
  const original = text(raw);
  const code = resolveReasonCode(options?.reasonCode)
    || (reason && typeof reason === 'object' ? resolveReasonCode(reason.reasonCode) : '')
    || resolveReasonCode(record?.restoreReasonCode);
  const line = RESTORE_CARD_TEXT[restoreCardReasonKey(original, code || null)];
  const detailLines = [];
  if (full && full !== title) detailLines.push(`${RESTORE_CARD_TEXT.detailAddress}: ${full}`);
  if (original && original !== line) detailLines.push(`${RESTORE_CARD_TEXT.detailReason}: ${original}`);
  return { title, titleHint: full && full !== title ? full : '', line, detail: original && original !== line ? original : '', detailLines };
}
