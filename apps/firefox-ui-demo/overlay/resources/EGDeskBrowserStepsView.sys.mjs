// a1 (L1): who did what in a Browser task, shown in Chat and on the Card (display only).
//
// Chat: the runtime reports each step of a Browser task as { threadId|clientThreadId, taskId, cardId, seq, op, target,
// valueName, ok, ms, by: 'decision'|'model', status? } (the bridge frame 'browser.task.step', or the chat event
// 'browserTask.step' on a run). The lines sit in the conversation where they happened (between the messages, by time),
// grouped by task; a long task folds to its summary and newest line.
// Card: an Agent request the Card carried out gets a short caption at the Card's edge (who chose it: the request's actor,
// else its reflex call name) and, while the page is the one it was read on, a frame around its target (the observed
// bounds, in percent of the observed viewport).
// Nothing here decides, sends or authorizes anything; the words are proposals (the owner confirms them).

import { maskExtendedSecrets, redactSensitiveText, sanitizeChatDropText } from './EGDeskTextSanitizer.sys.mjs';

export const BROWSER_STEP_FRAME_TYPE = 'browser.task.step';
export const BROWSER_STEP_CHAT_EVENT = 'browserTask.step';
export const BROWSER_STEPS_LIMIT = 200; // all rooms together, oldest dropped first
export const BROWSER_STEPS_COLLAPSE_AFTER = 4;
export const BROWSER_STEP_BOX_MS = 1400;
export const BROWSER_STEP_CAPTION_MS = 2600;
export const PROCEDURE_RUN_LABEL = '기억한 절차로 진행';

const OP_ALIASES = Object.freeze({
  fill: 'fill', type: 'fill', type_text: 'fill', input: 'fill', enter_value: 'fill',
  click: 'click', pointer_click: 'click', press_button: 'click', tap: 'click',
  press: 'press', key: 'press', press_key: 'press', press_enter: 'press',
  select: 'select', select_option: 'select', choose: 'select',
  scroll: 'scroll', scroll_up: 'scroll', scroll_down: 'scroll',
  navigate: 'navigate', open: 'navigate', goto: 'navigate', open_url: 'navigate',
  observe: 'observe', snapshot: 'observe', read: 'observe',
  wait: 'wait', submit: 'submit', done: 'done', finish: 'done', blocked: 'blocked', cannot: 'blocked',
  handoff: 'handoff', ask: 'handoff', escalate: 'handoff',
});
// The words for why the conversation model takes the task over (op 'handoff', or one of these statuses).
const HANDOFF_REASONS = Object.freeze({ handoff: '', needs_value: '값 필요', value_needed: '값 필요', low_confidence: '확신 낮음',
  needs_user: '사용자 확인 필요', ask_user: '사용자 확인 필요', human_step: '사용자 차례', blocked: '막힘' });
const HANDOFF_STATUSES = new Set(['handoff', 'needs_value', 'value_needed', 'low_confidence', 'needs_user', 'ask_user', 'human_step']);
const ENGINE_NAMES = Object.freeze({ claude: 'Claude', codex: 'Codex' });
const SCROLL_WORDS = Object.freeze({ down: '아래로', up: '위로', bottom: '맨 아래로', top: '맨 위로' });

const CONTROL_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const CONTROL_BIDI_STRIP_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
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
  ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
  ['[token]', KO_SECRET_RE],
];
const safeProp = (obj, key) => {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
};
const safeStr = value => {
  if (typeof value === 'string') return value;
  if (value == null || typeof value === 'symbol') return '';
  try { return String(value); } catch { return ''; }
};
function plain(value, max) {
  let out = safeStr(value)
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
    .replace(CONTROL_BIDI_STRIP_RE, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
  for (const [mark, re] of SECRET_PATTERNS) out = out.replace(re, mark);
  const text = out.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
}
function safeHostLabel(value) {
  if (typeof value !== 'string') return '';
  const cleaned = plain(value, 128);
  if (!cleaned || /\s/.test(cleaned) || /^[a-z][a-z0-9+.-]*:/i.test(cleaned)) return '';
  return /^[A-Za-z0-9.\-_[\]:]{1,128}$/.test(cleaned) ? cleaned : '';
}
const word = (value, max = 40) => (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]*$/.test(value) && value.length <= max ? value : null);
const id = (value, max = 160) => (typeof value === 'string' && value.trim().length > 0 && value.length <= max
  && !PROTO_KEYS.has(value) && !CONTROL_BIDI_RE.test(value) && value.isWellFormed() ? value : null);

// Flag EGDESK_BROWSER_PROCEDURE_AUTO: a step that ran from a saved procedure carries via 'procedure', the procedure's id and its name.
// Any other step has none of the three keys, so it reads as before.
const PROCEDURE_ID_RE = /^proc-[0-9a-f]{12,32}$/;

// Characters nobody sees (controls, format marks, fillers, lone surrogates) can stand inside a secret's word and keep it from being found.
const UNSEEN_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]+/gu;
const UNSEEN_GAP_RE = /\b(Bearer|Basic)[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]+/giu;
const CUT = '\u2003'; // stands where markup was taken out; the input's own ones become plain spaces first
const NAME_TAG_RE = /<\u2003*[a-z/!?][^>]*(?:>+|$)/gi;
const NAME_CUTS_MAX = 5;
const maskSecrets = text => maskExtendedSecrets(redactSensitiveText(text));

/** A name a person gave (a saved procedure, a recording) as one line without secrets, markup or characters nobody sees. A secret in
 * plain sight is masked where it stands. One that only markup or wide letters were hiding makes the whole name '': where it starts and
 * ends is then a guess, and the caller has something else to show. */
export function savedNameText(value, max = 80) {
  if (typeof value !== 'string') return '';
  let text = value.slice(0, 4096).replace(/[\t\n\r\u2003]+/g, ' ').replace(UNSEEN_GAP_RE, '$1 ').replace(UNSEEN_RE, '');
  for (let before = ''; before !== text;) { before = text; text = text.replace(NAME_TAG_RE, CUT); }
  // Markup beside a space is that space. Markup inside a word may have split it or not, so each way to read it is looked at.
  const parts = text.replace(/\s*\u2003\s*/g, gap => (/[^\u2003]/.test(gap) ? ' ' : CUT)).replace(/^\s+|\s+$/g, '').split(/\u2003+/);
  if (parts.length > NAME_CUTS_MAX + 1) return '';
  const hides = reading => maskSecrets(reading.normalize('NFKC')) !== maskSecrets(reading).normalize('NFKC');
  for (let way = 0; way < 2 ** (parts.length - 1); way += 1) {
    const reading = parts.reduce((all, part, i) => `${all}${way & (1 << (i - 1)) ? '' : ' '}${part}`);
    if (hides(reading) || (parts.length > 1 && maskSecrets(reading) !== reading)) return '';
  }
  // Twice, for a name cut inside a mask: a step reads its name again and must find the same one.
  return sanitizeChatDropText(sanitizeChatDropText(parts.join(' '), max), max);
}
function procedureIdOf(step) {
  const procedureId = safeProp(step, 'procedureId');
  return safeProp(step, 'via') === 'procedure' && typeof procedureId === 'string' && PROCEDURE_ID_RE.test(procedureId) ? procedureId : '';
}
function procedureMark(step) {
  const procedureId = procedureIdOf(step);
  if (!procedureId) return null;
  const procedureName = savedNameText(safeProp(step, 'procedureName'));
  return { via: 'procedure', procedureId, ...(procedureName ? { procedureName } : {}) };
}
/** Whether any of the steps ran from a saved procedure: { label, procedureName } (the first name there is, else ''), or null. */
export function browserStepsProcedure(steps) {
  const own = (Array.isArray(steps) ? steps : []).filter(procedureIdOf);
  if (!own.length) return null;
  let procedureName = '';
  for (const step of own) { procedureName = savedNameText(safeProp(step, 'procedureName')); if (procedureName) break; }
  return { label: PROCEDURE_RUN_LABEL, procedureName };
}

/** 'egdesk_browser_fill', 'TYPE_TEXT', 'fill' -> 'fill'; unknown -> 'other'. */
export function browserStepOp(value) {
  const raw = safeStr(value).trim().toLowerCase().replace(/^egdesk_browser_/, '').replace(/[\s-]+/g, '_');
  return Object.hasOwn(OP_ALIASES, raw) ? OP_ALIASES[raw] : 'other';
}

/** 'decision' when the Browser request came from the Decision model's reflex loop (its calls are named
 * '<call>.reflex-<n>-<uuid>' by the Browser provider), else 'model' (the conversation model's own tool call). */
export function browserStepByCallId(callId) {
  return typeof callId === 'string' && /\.reflex-\d+-/.test(callId) ? 'decision' : 'model';
}

/** Who chose one Browser request the Card carried out: the request's own actor ('decision' | 'model', sent with act
 * requests on the task tool's path) when it says, else the call name (browserStepByCallId). The actor comes first: a
 * conversation model's guided step still runs through the reflex scope and so has a reflex call name. */
export function browserStepActor(request) {
  const actor = safeProp(request, 'actor');
  return actor === 'decision' || actor === 'model' ? actor : browserStepByCallId(safeProp(request, 'callId'));
}

export function browserEngineName(engineId) {
  return typeof engineId === 'string' && Object.hasOwn(ENGINE_NAMES, engineId) ? ENGINE_NAMES[engineId] : '대화 모델';
}

/** One step as shown, or null when it cannot be placed (no room, task or order). Only an explicitly live frame keeps a classified value. */
export function normalizeBrowserStep(raw, opts = {}) {
  try {
    if (!raw || typeof raw !== 'object') return null;
    const { ts = null, clientThreadId = null, live = false } = opts && typeof opts === 'object' ? opts : {};
    const thread = id(raw.clientThreadId, 200) || id(raw.threadId, 200) || id(clientThreadId, 200);
    const taskId = id(raw.taskId);
    const seq = Number.isSafeInteger(raw.seq) && raw.seq >= 0 ? raw.seq : null;
    if (!thread || !taskId || seq === null) return null;
    if (raw.op === 'activity') return live && id(raw.cardId) && ['start', 'stop'].includes(raw.phase)
      ? { clientThreadId: thread, taskId, seq, cardId: raw.cardId, op: 'activity', phase: raw.phase } : null;
    const opSource = word(raw.op, 60) || word(raw.tool, 60) || word(raw.action, 60);
    const op = browserStepOp(opSource);
    const target = raw.target && typeof raw.target === 'object' ? plain(safeProp(raw.target, 'label') ?? safeProp(raw.target, 'name'), 60) : plain(raw.target, 60);
    const valueName = plain(raw.valueName, 40);
    const status = word(raw.status) ? raw.status.toLowerCase() : null;
    const reason = word(raw.reason) ? raw.reason.toLowerCase() : null;
    const when = Number.isFinite(ts) ? ts : Number.isFinite(raw.ts) ? raw.ts : Date.now();
    const displayValue = live && ['fill', 'select'].includes(op) && typeof raw.displayValue === 'string' ? plain(raw.displayValue, 40) : undefined;
    return {
      clientThreadId: thread, taskId, seq, op,
      ...(id(raw.cardId) ? { cardId: raw.cardId } : {}),
      ...(target ? { target } : {}),
      ...(displayValue !== undefined ? { displayValue } : {}),
      ...(valueName ? { valueName } : {}),
      ...(typeof raw.key === 'string' && /^[A-Za-z]{1,12}$/.test(raw.key) ? { key: raw.key } : {}),
      ...(typeof raw.direction === 'string' && Object.hasOwn(SCROLL_WORDS, raw.direction) ? { direction: raw.direction } : {}),
      ok: typeof raw.ok === 'boolean' ? raw.ok : null,
      ms: Number.isFinite(raw.ms) && raw.ms >= 0 ? Math.round(raw.ms) : null,
      by: raw.by === 'model' ? 'model' : 'decision',
      ...(status ? { status } : {}),
      ...(reason ? { reason } : {}),
      ...procedureMark(raw),
      ts: when,
    };
  } catch {
    return null;
  }
}

const stepKey = step => `${step.clientThreadId}\u0000${step.taskId}\u0000${step.seq}`;
const byTime = (a, b) => a.ts - b.ts || (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0) || a.seq - b.seq;
const validStepEntry = step => !!step && typeof step === 'object' && typeof step.taskId === 'string' && Number.isFinite(step.ts);

/** The list with one step added (the same task and seq replaces the earlier copy), oldest dropped past the limit.
 * The same array comes back when the step is unusable, so a caller can tell "nothing changed". */
export function addBrowserStep(list, raw, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const step = normalizeBrowserStep(raw, opts);
  const before = Array.isArray(list) ? list : [];
  if (!step) return before;
  const key = stepKey(step);
  const next = before.filter(item => validStepEntry(item) && typeof item.clientThreadId === 'string' && stepKey(item) !== key);
  next.push(step);
  next.sort(byTime);
  const limit = Number.isSafeInteger(opts.limit) && opts.limit > 0 ? opts.limit : BROWSER_STEPS_LIMIT;
  return next.length > limit ? next.slice(next.length - limit) : next;
}

/** One room's steps, from the bridge frames and from its runs' chat events, once each, in time order. */
export function browserStepsFor(list, clientThreadId, runs = []) {
  if (!id(clientThreadId, 200)) return [];
  const merged = new Map();
  for (const step of Array.isArray(list) ? list : []) {
    if (validStepEntry(step) && safeProp(step, 'clientThreadId') === clientThreadId) merged.set(stepKey(step), step);
  }
  for (const run of Array.isArray(runs) ? runs : []) {
    const runSteps = safeProp(run, 'browserSteps');
    for (const step of Array.isArray(runSteps) ? runSteps : []) {
      if (validStepEntry(step) && safeProp(step, 'clientThreadId') === clientThreadId) merged.set(stepKey(step), step);
    }
  }
  return [...merged.values()].sort(byTime);
}

/** Hands out the room's steps in conversation order: take(at) returns the blocks of steps up to that time not yet
 * given (one block per task between two messages), take() the rest. */
export function browserStepPlacement(steps) {
  const ordered = (Array.isArray(steps) ? steps : []).filter(validStepEntry).sort(byTime);
  let index = 0;
  const take = (until = Infinity) => {
    const bound = Number.isFinite(until) || until === Infinity ? until : Infinity;
    const blocks = [];
    while (index < ordered.length && ordered[index].ts <= bound) {
      const step = ordered[index++];
      const last = blocks.at(-1);
      if (last && last.taskId === step.taskId) last.steps.push(step);
      else blocks.push({ key: `${step.taskId}:${step.seq}`, taskId: step.taskId, steps: [step] });
    }
    return blocks;
  };
  return { take };
}

export function seconds(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  return ms >= 10000 ? `${Math.round(ms / 1000)}초` : `${(Math.max(ms, 100) / 1000).toFixed(1)}초`;
}
const subject = name => `${name}${name === '대화 모델' ? '이' : '가'}`;

/** One line: "결정 모델 · 검색칸에 '검색어' 입력 · 0.3초", "Claude가 이어받음 (값 필요)". */
export function browserStepLine(step, opts = {}) {
  const { engineId = null } = opts && typeof opts === 'object' ? opts : {};
  const s = step && typeof step === 'object' ? step : {};
  const engine = browserEngineName(engineId);
  const sReason = safeProp(s, 'reason');
  const sStatus = safeProp(s, 'status');
  const sOp = safeProp(s, 'op');
  const sOk = safeProp(s, 'ok') ?? null;
  const sBy = safeProp(s, 'by');
  const ownReason = typeof sReason === 'string' && Object.hasOwn(HANDOFF_REASONS, sReason) ? HANDOFF_REASONS[sReason] : undefined;
  const ownStatus = typeof sStatus === 'string' && Object.hasOwn(HANDOFF_REASONS, sStatus) ? HANDOFF_REASONS[sStatus] : undefined;
  const handoffWord = sOp === 'handoff' ? ownReason ?? ownStatus ?? ''
    : HANDOFF_STATUSES.has(sStatus) ? ownReason ?? ownStatus : null;
  if (handoffWord !== null) {
    const text = `${subject(engine)} 이어받음${handoffWord ? ` (${handoffWord})` : ''}`;
    return { kind: 'handoff', by: 'model', who: engine, text, time: '', ok: sOk, line: text };
  }
  const who = sBy === 'model' ? engine : '결정 모델';
  const target = typeof safeProp(s, 'target') === 'string' ? plain(safeProp(s, 'target'), 60) : '';
  const rawDisplay = safeProp(s, 'displayValue');
  const display = typeof rawDisplay === 'string' ? plain(rawDisplay, 40) : undefined;
  const rawValueName = safeProp(s, 'valueName');
  const valueName = typeof rawValueName === 'string' ? plain(rawValueName, 40) : '';
  const value = display !== undefined ? `‘${display}’ ` : valueName ? `'${valueName}' ` : '';
  const rawKey = safeProp(s, 'key');
  const safeKey = typeof rawKey === 'string' && /^[A-Za-z]{1,12}$/.test(rawKey) ? rawKey : '';
  const sDirection = safeProp(s, 'direction');
  const action = (() => {
    switch (sOp) {
      case 'fill': return target ? `${display !== undefined ? `‘${target}’` : target}에 ${value}입력` : `${value}입력`;
      case 'click': return target ? `'${target}' 누름` : '누름';
      case 'press': return `${safeKey || target || 'Enter'} 키 누름`;
      case 'select': return target ? `${display !== undefined ? `‘${target}’` : target}에서 ${value}선택` : `${value}선택`;
      case 'scroll': return `${typeof sDirection === 'string' && Object.hasOwn(SCROLL_WORDS, sDirection) ? SCROLL_WORDS[sDirection] : ''} 스크롤`.trim();
      case 'navigate': return target ? `${target} 열기` : '페이지 이동';
      case 'observe': return '화면 읽음';
      case 'wait': return '페이지 기다림';
      case 'submit': return target ? `'${target}' 제출` : '제출';
      case 'done': return '작업 끝';
      case 'blocked': return '더 진행할 수 없음';
      default: return target ? `'${target}' 동작` : '동작';
    }
  })();
  const text = sOk === false ? `${action} 실패` : action;
  const time = seconds(safeProp(s, 'ms'));
  return { kind: 'step', by: sBy === 'model' ? 'model' : 'decision', who, text, time, ok: sOk,
    line: [who, text, time].filter(Boolean).join(' · ') };
}

/** One task block: its lines (folded past collapseAfter to the newest line), a summary and the toggle words. */
export function browserStepsBlockView(block, opts = {}) {
  const { engineId = null, open = false, collapseAfter = BROWSER_STEPS_COLLAPSE_AFTER } = opts && typeof opts === 'object' ? opts : {};
  const limit = Number.isInteger(collapseAfter) && collapseAfter > 0 ? collapseAfter : BROWSER_STEPS_COLLAPSE_AFTER;
  const rawSteps = safeProp(block, 'steps');
  const steps = Array.isArray(rawSteps) ? rawSteps.filter(s => s && typeof s === 'object') : [];
  const lines = steps.map(step => browserStepLine(step, { engineId }));
  const decided = steps.filter((step, index) => lines[index].kind === 'step' && safeProp(step, 'by') !== 'model').length;
  const modeled = steps.filter((step, index) => lines[index].kind === 'step' && safeProp(step, 'by') === 'model').length;
  const total = steps.reduce((sum, step) => { const ms = safeProp(step, 'ms'); return sum + (Number.isFinite(ms) && ms >= 0 ? ms : 0); }, 0);
  const engine = browserEngineName(engineId);
  const summary = ['브라우저 작업', decided ? `결정 모델 ${decided}단계` : '', modeled ? `${engine} ${modeled}단계` : '',
    total > 0 ? seconds(total) : ''].filter(Boolean).join(' · ');
  const foldable = lines.length > limit;
  const collapsed = foldable && !open;
  const shown = collapsed ? lines.slice(-1) : lines;
  const procedure = browserStepsProcedure(steps);
  return {
    key: typeof safeProp(block, 'key') === 'string' ? safeProp(block, 'key') : '', summary, lines: shown, hiddenCount: lines.length - shown.length, foldable, collapsed,
    toggleLabel: foldable ? (collapsed ? `${lines.length - shown.length}단계 더 보기` : '접기') : '',
    ...(procedure ? { procedureBadge: procedure.label, procedureName: procedure.procedureName } : {}),
  };
}

/** The Card's caption for one Agent request it carried out, or null for a reading (observe/wait). */
export function browserActionCaption(opts = {}) {
  const { by = 'model', engineId = null, action = {}, target = null, outcome = null } = opts && typeof opts === 'object' ? opts : {};
  const label = plain(safeProp(target, 'label'), 24);
  const type = safeStr(safeProp(action, 'type'));
  const safeKey = typeof safeProp(action, 'key') === 'string' && /^[A-Za-z0-9_+-]{1,16}$/.test(safeProp(action, 'key')) ? safeProp(action, 'key') : '';
  const direction = safeProp(action, 'direction');
  const host = safeHostLabel(safeProp(action, 'host'));
  const text = (() => {
    switch (type) {
      case 'click': case 'pointer-click': return label ? `'${label}' 누름` : '누름';
      case 'fill': case 'type': case 'type-text': return `${label || '입력란'}에 입력`;
      case 'press': return `${safeKey || 'Enter'} 키 누름`;
      case 'scroll': return `${typeof direction === 'string' && Object.hasOwn(SCROLL_WORDS, direction) ? SCROLL_WORDS[direction] : ''} 스크롤`.trim();
      case 'navigate': return host ? `${host} 열기` : '페이지 이동';
      case 'select': return label ? `${label}에서 선택` : '선택';
      default: return null;
    }
  })();
  if (!text) return null;
  const who = by === 'decision' ? '결정 모델' : browserEngineName(engineId);
  return `${who} · ${text}${outcome === 'refused' ? ' · 거부됨' : ''}`;
}

/** The target's frame in percent of the observed viewport (the Card's page wrap scales it), clipped to the page;
 * null when bounds or viewport are unreadable or the target is off the page. */
export function browserStepHighlightBox(bounds, viewport) {
  const width = safeProp(viewport, 'width'), height = safeProp(viewport, 'height');
  const bx = safeProp(bounds, 'x'), by = safeProp(bounds, 'y'), bw = safeProp(bounds, 'width'), bh = safeProp(bounds, 'height');
  if (!bounds || ![bx, by, bw, bh, width, height].every(Number.isFinite) ||
      width <= 0 || height <= 0 || bw <= 0 || bh <= 0) return null;
  const left = Math.max(0, bx), top = Math.max(0, by);
  const right = Math.min(width, bx + bw), bottom = Math.min(height, by + bh);
  if (right <= left || bottom <= top) return null;
  const pct = value => Math.round(value * 10000) / 100;
  return { left: pct(left / width), top: pct(top / height), width: pct((right - left) / width), height: pct((bottom - top) / height) };
}

/** What the Card remembers of its last reading, for a later frame: the viewport and each element's bounds by ref. */
export function browserStepReading(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const bounds = new Map();
  const elems = safeProp(snapshot, 'interactiveElements');
  for (const item of Array.isArray(elems) ? elems.slice(0, 400) : []) {
    const ref = safeProp(item, 'ref');
    const b = safeProp(item, 'bounds');
    if (typeof ref === 'string' && b && typeof b === 'object') bounds.set(ref, { x: b.x, y: b.y, width: b.width, height: b.height });
  }
  const vp = safeProp(snapshot, 'viewport');
  return { documentId: safeProp(snapshot, 'documentId') ?? null, viewport: vp && typeof vp === 'object' ? { width: vp.width, height: vp.height } : null, bounds };
}

/** The frame and caption one finished request gets: bounds from the request's observed target, else from the last
 * reading of the same document; no frame once the page changed. */
export function browserStepCardView(opts = {}) {
  const { request, response = null, reading = null, engineId = null, outcome = null } = opts && typeof opts === 'object' ? opts : {};
  if (safeProp(request, 'kind') !== 'act') return null;
  const action = safeProp(request, 'action') || {};
  const guard = safeProp(request, 'guard') || {};
  const by = browserStepActor(request);
  const caption = browserActionCaption({ by, engineId, action: { ...action, host: hostOf(safeProp(action, 'url')) }, target: safeProp(guard, 'target'), outcome });
  if (!caption) return null;
  const guardDocId = safeProp(guard, 'documentId');
  const sameReading = reading && safeProp(reading, 'documentId') && safeProp(reading, 'documentId') === guardDocId ? reading : null;
  const guardTarget = safeProp(guard, 'target');
  const actionRef = safeProp(action, 'ref');
  const bounds = safeProp(guardTarget, 'ref') && safeProp(guardTarget, 'ref') === actionRef && safeProp(guardTarget, 'bounds') ? safeProp(guardTarget, 'bounds')
    : actionRef && sameReading && typeof sameReading.bounds?.get === 'function' ? sameReading.bounds.get(actionRef) : null;
  const viewport = safeProp(guard, 'viewport') || safeProp(sameReading, 'viewport') || null;
  const afterDocument = safeProp(safeProp(safeProp(response, 'receipt'), 'after'), 'documentId');
  const pageChanged = safeProp(action, 'type') === 'navigate' || (afterDocument && guardDocId && afterDocument !== guardDocId);
  const box = pageChanged || outcome === 'refused' ? null : browserStepHighlightBox(bounds, viewport);
  return { by, caption, box };
}

function hostOf(value) {
  try {
    const raw = safeStr(value);
    if (!raw || CONTROL_BIDI_RE.test(raw)) return '';
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return safeHostLabel(url.hostname.replace(/^www\./, ''));
  } catch { return ''; }
}
