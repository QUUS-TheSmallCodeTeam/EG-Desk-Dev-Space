// Round g (L61): Browser procedures in the UI, pure view logic (no DOM, no network).
// A procedure is the JSON of the round-g contract (section 1): { id, name, start, params, steps, ... }.
// This module builds the list rows, the editor model, the edit ops (each returns a NEW procedure plus
// validation messages), the parameter form and the chat message that runs a procedure.
// A sensitive parameter is never shown with a value and never goes into the message.
// All visible words are PROPOSALS (the owner confirms them) and live in COPY below, in one place.

import { COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';
import { AUTO_COPY, formatProcedureStats, procedureStaleView, procedureSuggestionView, recordingDraftNotices, recordingListRows } from './EGDeskProcedureAutoView.sys.mjs';

export const COPY = Object.freeze({
  saveButton: '절차로 저장',
  saveButtonTitle: '이 브라우저 작업을 다시 쓸 수 있는 절차로 저장',
  toolbarButton: '절차',
  toolbarTitle: '저장한 절차 보기',
  listTitle: '저장한 절차',
  listEmpty: '저장한 절차가 없습니다. 브라우저 작업 뒤에 \'절차로 저장\'을 눌러 만들 수 있습니다.',
  listLoading: COMMON_STATUS_COPY.loading,
  recentTitle: '최근 실행',
  recentEmpty: '최근 14일 안에 절차로 저장할 수 있는 브라우저 작업이 없습니다.',
  recentSave: '절차로 저장',
  actionRun: '실행',
  actionEdit: '편집',
  actionDelete: '삭제',
  deleteConfirm: '삭제할까요?',
  deleteYes: '삭제',
  deleteNo: '취소',
  editorTitleNew: '절차 저장',
  editorTitleEdit: '절차 편집',
  nameLabel: '이름',
  startLabel: '시작 주소',
  stepsLabel: '단계',
  confirmToggle: '실행 때 확인',
  stepDelete: '삭제',
  stepUp: '위로',
  stepDown: '아래로',
  sensitiveValue: '실행 중 직접 입력',
  personStep: '직접 해야 하는 단계',
  save: '저장',
  cancel: '취소',
  close: '닫기',
  runTitle: '절차 실행',
  runNoParams: '입력할 값이 없습니다.',
  run: '실행',
  siteUnknown: '사이트 미상',
  stepCount: (n) => `${n}단계`,
  today: '오늘',
  capturing: '단계를 정리하는 중…',
  captureFailed: '절차로 만들지 못했습니다.',
  saveFailed: '저장하지 못했습니다.',
  deleteFailed: '삭제하지 못했습니다.',
  loadFailed: '불러오지 못했습니다.',
  runSent: '실행 요청을 대화로 보냈습니다.',
  runBusy: '대화가 작업 중이라 지금은 실행을 보내지 않았습니다.',
  runNoRoom: '실행을 보낼 대화를 찾지 못했습니다.',
  runDraftBusy: '입력 중인 내용이 있어 보내지 않았습니다. 입력창을 비운 뒤 다시 시도해 주세요.',
  msgNameEmpty: '이름을 입력해 주세요.',
  msgNameLong: (max) => `이름은 ${max}자 이하여야 합니다.`,
  msgNoSteps: '단계가 하나 이상 있어야 저장할 수 있습니다.',
  msgTooManySteps: (max) => `단계는 ${max}개까지 저장할 수 있습니다.`,
  msgSensitiveDefault: '민감한 값은 저장하지 않습니다.',
  msgParamDropped: (name) => `'${name}' 값은 더 이상 쓰는 단계가 없어 뺐습니다.`,
  runMessage: (name) => `‘${name}’ 절차를 실행해 주세요.`,
});

export const PROCEDURE_NAME_MAX = 80;
export const PROCEDURE_STEPS_MAX = 100;

const OP_LABELS = Object.freeze({
  fill: '입력', select: '선택', click: '누름', navigate: '이동', press: '키', scroll: '스크롤', history: '뒤로',
});
const HISTORY_LABELS = Object.freeze({ back: '뒤로', forward: '앞으로', reload: '새로고침' });
const ACT_OPS = new Set(Object.keys(OP_LABELS));

const text = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));
const oneLine = (value) => text(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const clone = (value) => JSON.parse(JSON.stringify(value));
const stepsOf = (p) => (Array.isArray(p?.steps) ? p.steps : []);
const paramsOf = (p) => (Array.isArray(p?.params) ? p.params : []);

/** 'fill' -> '입력', 'history' with action 'forward' -> '앞으로'; unknown ops -> the op text itself. */
export function opLabel(opOrStep) {
  const step = opOrStep && typeof opOrStep === 'object' ? opOrStep : { op: opOrStep };
  if (step.op === 'history') return HISTORY_LABELS[step.action] || OP_LABELS.history;
  return OP_LABELS[step.op] || oneLine(step.op) || '단계';
}

function timeText(ms, now) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const n = Number.isFinite(now) ? new Date(now) : new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return same ? `${COPY.today} ${hm}` : `${d.getMonth() + 1}월 ${d.getDate()}일 ${hm}`;
}

/** List rows from procedureSummary() results, newest update first. */
export function procedureListRows(summaries, { now } = {}) {
  const rows = (Array.isArray(summaries) ? summaries : [])
    .filter((s) => s && typeof s.id === 'string' && s.id)
    .map((s) => {
      const count = Number.isFinite(s.stepCount) ? s.stepCount : 0;
      return {
        id: s.id,
        name: oneLine(s.name) || s.id,
        site: oneLine(s.host) || COPY.siteUnknown,
        stepCount: count,
        stepsText: COPY.stepCount(count),
        paramNames: Array.isArray(s.paramNames) ? s.paramNames.map(oneLine).filter(Boolean) : [],
        updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : 0,
        updatedText: timeText(s.updatedAt, now),
        actions: [COPY.actionRun, COPY.actionEdit, COPY.actionDelete],
      };
    });
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Rows for recent runs (act journal on disk), newest first; the person picks which run to save. */
export function procedureRunRows(runs, { now } = {}) {
  const rows = (Array.isArray(runs) ? runs : [])
    .filter((r) => r && typeof r.runId === 'string' && r.runId)
    .map((r) => {
      const count = Number.isFinite(r.stepCount) ? r.stepCount : 0;
      const at = Number.isFinite(r.endedAt) ? r.endedAt : (Number.isFinite(r.startedAt) ? r.startedAt : 0);
      return {
        runId: r.runId,
        clientThreadId: oneLine(r.clientThreadId),
        cardId: oneLine(r.cardId),
        title: oneLine(r.title) || oneLine(r.host) || COPY.siteUnknown,
        site: oneLine(r.host) || COPY.siteUnknown,
        stepsText: COPY.stepCount(count),
        at,
        timeText: timeText(at || undefined, now),
        labelsText: (Array.isArray(r.labels) ? r.labels.map(oneLine).filter(Boolean) : []).slice(0, 4).join(', '),
      };
    });
  return rows.sort((a, b) => b.at - a.at).map(({ at, ...row }) => row);
}

/** Messages that say why the procedure cannot be saved as it is (empty when it can). */
export function validateProcedure(procedure) {
  const messages = [];
  const name = oneLine(procedure?.name);
  if (!name) messages.push(COPY.msgNameEmpty);
  else if ([...name].length > PROCEDURE_NAME_MAX) messages.push(COPY.msgNameLong(PROCEDURE_NAME_MAX));
  const count = stepsOf(procedure).length;
  if (count < 1) messages.push(COPY.msgNoSteps);
  if (count > PROCEDURE_STEPS_MAX) messages.push(COPY.msgTooManySteps(PROCEDURE_STEPS_MAX));
  return messages;
}

function sensitiveNames(procedure) {
  const names = new Set(paramsOf(procedure).filter((p) => p?.sensitive === true).map((p) => p.name));
  for (const step of stepsOf(procedure)) if (step?.person === true && step.value?.param) names.add(step.value.param);
  return names;
}

function stepTargetText(step) {
  if (step.op === 'navigate') return oneLine(step.url);
  if (step.op === 'scroll') return [{ up: '위', down: '아래', top: '맨 위', bottom: '맨 아래' }[step.direction] || '', Number.isFinite(step.amount) ? String(step.amount) : ''].filter(Boolean).join(' ');
  if (step.op === 'history') return '';
  if (step.op === 'press') return [oneLine(step.target?.label), oneLine(step.key)].filter(Boolean).join(' · ');
  return oneLine(step.target?.label);
}

/** The editor's view of a procedure: name, start, one row per step (with its param field), and validity. */
export function procedureEditorModel(procedure) {
  const steps = stepsOf(procedure);
  const sensitive = sensitiveNames(procedure);
  const byName = new Map(paramsOf(procedure).map((p) => [p.name, p]));
  const rows = steps.map((step, index) => {
    const paramName = step.value && typeof step.value.param === 'string' ? step.value.param : null;
    const isSensitive = step.person === true || (paramName != null && sensitive.has(paramName));
    let field = null;
    if (paramName != null) {
      const param = byName.get(paramName);
      field = isSensitive
        ? { param: paramName, sensitive: true, editable: false, value: null, placeholder: COPY.sensitiveValue }
        : { param: paramName, sensitive: false, editable: true, value: text(param?.default), placeholder: '' };
    }
    return {
      id: step.id,
      number: index + 1,
      op: step.op,
      opLabel: opLabel(step),
      targetLabel: stepTargetText(step),
      field,
      fixedText: step.value && typeof step.value.text === 'string' ? step.value.text : null,
      confirm: step.confirm || null,
      confirmOn: !!step.confirm,
      canConfirm: step.person !== true && ACT_OPS.has(step.op),
      person: step.person === true,
      canUp: index > 0,
      canDown: index < steps.length - 1,
    };
  });
  const messages = validateProcedure(procedure);
  return {
    id: procedure?.id || null,
    name: text(procedure?.name),
    startUrl: text(procedure?.start?.url),
    startHost: text(procedure?.start?.host),
    steps: rows,
    messages,
    valid: messages.length === 0,
  };
}

function dropUnusedParams(procedure, messages) {
  const used = new Set(stepsOf(procedure).map((s) => s.value?.param).filter(Boolean));
  const kept = [];
  for (const p of paramsOf(procedure)) {
    if (used.has(p.name)) kept.push(p);
    else messages.push(COPY.msgParamDropped(p.name));
  }
  procedure.params = kept;
}

function result(next, extra = []) {
  return { procedure: next, messages: [...extra, ...validateProcedure(next)] };
}

/** Rename. The typed name is kept as typed (the messages say when it is not savable yet). */
export function renameProcedure(procedure, name) {
  const next = clone(procedure);
  next.name = text(name);
  return result(next);
}

/** Set one parameter's default. A sensitive parameter keeps `default: null`. */
export function setParamDefault(procedure, paramName, value) {
  const next = clone(procedure);
  const param = paramsOf(next).find((p) => p.name === paramName);
  const extra = [];
  if (param) {
    if (param.sensitive === true || sensitiveNames(next).has(paramName)) { param.default = null; extra.push(COPY.msgSensitiveDefault); }
    else param.default = text(value);
  }
  return result(next, extra);
}

/** Toggle "실행 때 확인" on one step. Switching on keeps the earlier kind, else 'submit'. */
export function toggleStepConfirm(procedure, stepId, kind = 'submit') {
  const next = clone(procedure);
  const step = stepsOf(next).find((s) => s.id === stepId);
  if (step && step.person !== true) {
    if (step.confirm) delete step.confirm;
    else step.confirm = ['submit', 'payment', 'delete'].includes(kind) ? kind : 'submit';
  }
  return result(next);
}

/** Delete one step; a parameter no step uses any more is dropped with a message. */
export function deleteStep(procedure, stepId) {
  const next = clone(procedure);
  const before = stepsOf(next).length;
  next.steps = stepsOf(next).filter((s) => s.id !== stepId);
  const extra = [];
  if (next.steps.length !== before) dropUnusedParams(next, extra);
  return result(next, extra);
}

/** Move one step up (-1) or down (+1); at the ends nothing changes. */
export function moveStep(procedure, stepId, delta) {
  const next = clone(procedure);
  const steps = stepsOf(next);
  const from = steps.findIndex((s) => s.id === stepId);
  const to = from + (delta < 0 ? -1 : 1);
  if (from >= 0 && to >= 0 && to < steps.length) [steps[from], steps[to]] = [steps[to], steps[from]];
  return result(next);
}
export const moveStepUp = (procedure, stepId) => moveStep(procedure, stepId, -1);
export const moveStepDown = (procedure, stepId) => moveStep(procedure, stepId, 1);

/** The run form: one field per parameter, with its default; a sensitive one has no field ("실행 중 직접 입력"). */
export function procedureRunForm(procedure, overrides = {}) {
  const sensitive = sensitiveNames(procedure);
  const fields = paramsOf(procedure).map((p) => {
    if (p.sensitive === true || sensitive.has(p.name)) {
      return { name: p.name, sensitive: true, editable: false, value: null, placeholder: COPY.sensitiveValue };
    }
    const own = overrides && Object.prototype.hasOwnProperty.call(overrides, p.name) ? text(overrides[p.name]) : text(p.default);
    return { name: p.name, sensitive: false, editable: true, value: own, placeholder: '' };
  });
  return { title: COPY.runTitle, fields, empty: fields.length === 0, emptyText: COPY.runNoParams, runLabel: COPY.run };
}

/** The chat message that runs a procedure: ‘{name}’ 절차를 실행해 주세요. {param}: {value}, …
 * Sensitive parameters (and empty values) are left out. `values` overrides the defaults. */
export function procedureRunMessage(procedure, values = {}) {
  const form = procedureRunForm(procedure, values);
  const parts = form.fields
    .filter((f) => !f.sensitive && oneLine(f.value) !== '')
    .map((f) => `${oneLine(f.name)}: ${oneLine(f.value)}`);
  const head = COPY.runMessage(oneLine(procedure?.name));
  return parts.length ? `${head} ${parts.join(', ')}` : head;
}

/** Whether a finished Browser task block (browserStepPlacement block) can be saved as a procedure, and for which
 * (clientThreadId, cardId). Needs at least one successful act step, a card id, and no run still going. */
export function procedureSaveOffer(block, { busy = false } = {}) {
  if (busy) return null;
  const steps = Array.isArray(block?.steps) ? block.steps : [];
  const acted = steps.filter((s) => s && s.ok === true && ACT_OPS.has(String(s.op || '').replace(/^egdesk_browser_/, '')));
  if (!acted.length) return null;
  const last = steps.findLast((s) => typeof s?.cardId === 'string' && s.cardId && typeof s?.clientThreadId === 'string' && s.clientThreadId);
  if (!last) return null;
  return { clientThreadId: last.clientThreadId, cardId: last.cardId };
}

// Flag EGDESK_PROCEDURE_BY_TALK (default off; bridge capability procedureByTalk): a procedure is corrected by talking, the editor rests behind "고급".
// Every new person-facing word of that flow lives here, in one place (PROPOSED copy, not approved yet). The bridge's helper
// (helper/egdesk-procedure-talk.mjs) reads the same object, so a receipt and a question are worded once. A receipt never carries a value.
const CONFIRM_KIND_WORDS = Object.freeze({ submit: '제출', payment: '결제', delete: '삭제' });
export const TALK_COPY = Object.freeze({
  advanced: '고급',
  advancedTitle: '단계를 직접 고치기',
  receiptRemoved: (name, revision, n) => `절차 ${name} v${revision}: ${n}단계 삭제`,
  receiptConfirmOn: (name, revision, n) => `절차 ${name} v${revision}: ${n}단계 앞에서 한 번 묻기`,
  receiptConfirmOff: (name, revision, n) => `절차 ${name} v${revision}: ${n}단계 앞에서 묻지 않기`,
  receiptUndone: (name, revision) => `절차 ${name} v${revision}: 이전 내용으로 되돌림`,
  askRemove: (name, n, kind) => `절차 ${name}의 ${n}단계는 실행할 때 확인받는 단계(${Object.hasOwn(CONFIRM_KIND_WORDS, kind) ? CONFIRM_KIND_WORDS[kind] : CONFIRM_KIND_WORDS.submit})입니다. 정말 뺄까요?`,
  askConfirmOff: (name, n, kind) => `절차 ${name}의 ${n}단계(${Object.hasOwn(CONFIRM_KIND_WORDS, kind) ? CONFIRM_KIND_WORDS[kind] : CONFIRM_KIND_WORDS.submit})를 앞으로 묻지 않고 진행할까요?`,
  askYes: '그렇게 하기',
  askNo: '그대로 두기',
});
export const procedureTalkEnabled = (bridgeState) => {
  try { return bridgeState?.capabilities?.browserProcedures === true && bridgeState?.capabilities?.procedureByTalk === true; }
  catch { return false; }
};
const safeTalkString = (value) => {
  if (typeof value === 'string') return value.toWellFormed();
  if (value == null) return '';
  try { return String(value).toWellFormed(); } catch { return ''; }
};
/** The request for a finished turn: the person's last message and the turn's ids; null when there is nothing to ask. */
export function procedureTalkRequest(input = {}) {
  try {
    const { run, messages, clientThreadId } = input && typeof input === 'object' ? input : {};
    if (!run || run.status !== 'completed' || !run.conversationId || !run.runId || typeof clientThreadId !== 'string' || !clientThreadId) return null;
    const list = Array.isArray(messages) ? messages : [];
    const user = list.filter((m) => m && typeof m === 'object' && m.role === 'user').at(-1);
    const rawMsg = user?.text ?? user?.content ?? '';
    if (typeof rawMsg !== 'string' && typeof rawMsg !== 'number' && typeof rawMsg !== 'boolean') return null;
    const message = safeTalkString(rawMsg).trim();
    if (!message || message.length > 4000) return null;
    return { message, clientThreadId, turn: { conversationId: run.conversationId, runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
  } catch {
    return null;
  }
}
/**
 * controller: asks the bridge once per finished turn. request(path, init) -> parsed JSON (the bridge's own authenticated fetch).
 *   entry(key) -> null | { status: 'asking'|'none' } | { status: 'receipt', text } | { status: 'ask', text, yes, no, pendingId } | { status: 'answering' }
 *   answer(key, 'yes'|'no'): the buttons of the question; receiptFor(conversationId, answerId): the persisted line of an answer.
 */
// After a failed read of the receipts the next try waits this long (the same 5 s as the MemBrain controller).
export const RECEIPT_RETRY_MS = 5000;
const TALK_CACHE_CAP = 400;
const setBounded = (map, key, val) => {
  if (!map.has(key) && map.size >= TALK_CACHE_CAP) map.delete(map.keys().next().value);
  map.set(key, val);
};
export function createProcedureTalkController(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const request = typeof opts.request === 'function' ? opts.request : async () => { throw new Error('no request'); };
  const invalidate = typeof opts.invalidate === 'function' ? opts.invalidate : () => {};
  const rawNow = typeof opts.now === 'function' ? opts.now : Date.now;
  const safeNow = () => {
    try {
      const t = rawNow();
      return Number.isFinite(t) && t > 0 ? t : Date.now();
    } catch {
      return Date.now();
    }
  };
  const entries = new Map();
  const slots = new Map();
  const watched = new Set(); // turns this window saw running: only those are asked once finished (an old turn found after a restart is never judged)
  const redraw = () => { try { invalidate(); } catch { /* drawing only */ } };
  const read = (result) => {
    if (result?.status === 'changed' && typeof result.receiptText === 'string' && result.receiptText) return { status: 'receipt', text: result.receiptText.toWellFormed() };
    if (result?.status === 'ask' && typeof result.text === 'string' && result.text && typeof result.pendingId === 'string') return { status: 'ask', text: result.text.toWellFormed(), yes: safeTalkString(result.yes || TALK_COPY.askYes), no: safeTalkString(result.no || TALK_COPY.askNo), pendingId: result.pendingId };
    return { status: 'none' };
  };
  return {
    entry: (key) => entries.get(key) || null,
    watch(key) { if (key && !watched.has(key)) { watched.add(key); if (watched.size > TALK_CACHE_CAP) watched.delete(watched.values().next().value); } },
    /** May this finished turn be asked now: seen running in this window and not asked yet. */
    due: (key) => watched.has(key) && !entries.has(key),
    skip(key) { if (key && !entries.has(key)) setBounded(entries, key, { status: 'none' }); },
    receiptFor(conversationId, answerId) {
      if (!conversationId || !answerId) return null;
      const slot = slots.get(conversationId);
      if (!slot || (slot.failedAt && safeNow() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(conversationId); return slot?.byAnswer.get(answerId) || null; }
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(conversationId) {
      const prior = slots.get(conversationId);
      if (!conversationId || (prior && !(prior.failedAt && safeNow() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      setBounded(slots, conversationId, slot);
      try {
        const found = await request(`/v1/procedures/talk/receipts?conversationId=${encodeURIComponent(conversationId)}`, { method: 'GET' });
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text) slot.byAnswer.set(row.answerId, { text: row.text.toWellFormed() });
        if (slot.byAnswer.size) redraw();
      } catch { slot.failedAt = safeNow() || 1; }
    },
    async ensure(key, body) {
      if (!watched.has(key) || entries.has(key) || !body) return;
      setBounded(entries, key, { status: 'asking' });
      try {
        const entry = read(await request('/v1/procedures/talk', { method: 'POST', body: JSON.stringify(body) }));
        setBounded(entries, key, { ...entry, turn: body.turn });
        if (entry.status === 'receipt') slots.delete(body.turn?.conversationId);
      } catch { setBounded(entries, key, { status: 'none' }); }
      redraw();
    },
    async answer(key, answer) {
      const entry = entries.get(key);
      if (entry?.status !== 'ask' || (answer !== 'yes' && answer !== 'no')) return;
      setBounded(entries, key, { status: 'answering' }); redraw();
      try {
        const next = read(await request('/v1/procedures/talk/answer', { method: 'POST', body: JSON.stringify({ pendingId: entry.pendingId, answer, turn: entry.turn }) }));
        setBounded(entries, key, next.status === 'receipt' ? next : { status: 'none' });
        if (next.status === 'receipt') slots.delete(entry.turn?.conversationId);
      } catch { setBounded(entries, key, { status: 'none' }); }
      redraw();
    },
  };
}

// Flag EGDESK_BROWSER_PROCEDURE_AUTO (default off; EGDeskProcedureAutoView): what the panel draws while saved procedures keep themselves in
// shape. Without { procedureAuto: true } each of the three gives what the panel had before. They stand here and leave the functions above
// untouched because scripts/egdesk-design-v9-longtask.test.mjs holds that text byte for byte.
const optionsOf = (options) => (options !== null && typeof options === 'object' ? options : {});
/** procedureListRows(), and for a procedure with a record (auto): how it is doing, whether it is worn out, the path it is offered. */
export function procedureAutoListRows(summaries, options) {
  const { now, procedureAuto } = optionsOf(options);
  if (procedureAuto !== true) return procedureListRows(summaries, { now });
  // One summary at a time, so that a row and its record stay together even when two summaries share an id.
  return (Array.isArray(summaries) ? summaries : []).flatMap((summary) => procedureListRows([summary], { now }).map((row) => {
    const auto = summary.auto;
    if (!auto || typeof auto !== 'object' || Array.isArray(auto)) return row;
    return { ...row, auto, stats: formatProcedureStats(auto), stale: procedureStaleView(auto), suggestion: procedureSuggestionView(auto) };
  })).sort((a, b) => b.updatedAt - a.updatedAt);
}
/** The list's section of recorded demonstrations a procedure can be made from; null while the flag is off (no section). */
export function procedureRecordingsView(recordings, options) {
  const { now, procedureAuto } = optionsOf(options);
  if (procedureAuto !== true) return null;
  return { title: AUTO_COPY.recordingsTitle, emptyText: AUTO_COPY.recordingsEmpty, createLabel: AUTO_COPY.recordingCreateBtn, rows: recordingListRows(recordings, { now }) };
}
/** procedureEditorModel(), and for a draft made from a recording the notes to read before saving (recordingNotices). */
export function procedureAutoEditorModel(procedure, options) {
  const { procedureAuto, recordingStats } = optionsOf(options);
  const model = procedureEditorModel(procedure);
  const recordingNotices = procedureAuto === true ? recordingDraftNotices(recordingStats) : [];
  return recordingNotices.length ? { ...model, recordingNotices } : model;
}

// What the panel says when the bridge does not do what was pressed there. The keys of recording are the bridge's own words for it
// (POST /v1/procedures/from-recording in helper/egdesk-browser-procedure-http.mjs). PROPOSED copy, like the rest.
export const AUTO_REFUSED_COPY = Object.freeze({
  recording: Object.freeze({
    corrupt: '녹화 기록이 손상되어 절차를 만들지 못했습니다. 다른 녹화를 골라 주세요.',
    'too-large': '녹화가 너무 길어 절차를 만들지 못했습니다. 필요한 부분만 짧게 다시 녹화해 주세요.',
    'recording-active': '아직 끝나지 않은 녹화입니다. 녹화를 마친 뒤 다시 눌러 주세요.',
    'not-found': '녹화를 찾지 못했습니다. 이 창을 닫았다가 다시 열어 주세요.',
    'no-safe-steps': '이 녹화에는 절차로 만들 수 있는 단계가 없습니다.',
    'no-safe-start-url': '이 녹화에서는 안전한 시작 주소를 찾지 못했습니다.',
  }),
  recordingsUnread: '녹화 목록을 불러오지 못했습니다.',
  recordingHasPerson: '직접 입력할 단계 포함',
  dismissFailed: '제안을 무시하지 못했습니다.',
  staleClearFailed: '다시 활성화하지 못했습니다.',
  suggestionGone: '이미 적용했거나 사라진 제안입니다.',
  suggestionChanged: '그사이 제안이 바뀌어 처리하지 않았습니다. 새 제안을 확인한 뒤 다시 눌러 주세요.',
  suggestionChangedUnread: '그사이 제안이 바뀌어 처리하지 않았습니다. 이 창을 닫았다가 다시 열어 새 제안을 확인해 주세요.',
  procedureGone: '이미 삭제된 절차입니다.',
});
/** Why a recording gave no draft: { text, detail }. error: the failed request, with the bridge's words in error.answer { status, reason }.
 * detail is what a person is not expected to read: only for a failure that has no words of its own. */
export function procedureRecordingRefusal(error) {
  const { status, reason } = optionsOf(error?.answer), known = AUTO_REFUSED_COPY.recording;
  const word = [status === 'empty' ? reason : status, { 413: 'too-large', 422: 'corrupt' }[error?.status]].find((key) => typeof key === 'string' && Object.hasOwn(known, key));
  return word ? { text: known[word], detail: '' } : { text: AUTO_COPY.recordingConvertFailed, detail: text(error?.message) };
}
const offerRefused = (act, error) => act !== 'stale/clear' && error?.status === 409;
/** Why a press on a procedure of the list did nothing: { text, detail }. act: 'suggestion/accept', 'suggestion/dismiss' or 'stale/clear'.
 * offer: what the procedure is offered now that the list was read again (null: nothing); left out when it could not be read. */
export function procedureAutoRefusal(act, error, offer) {
  if (offerRefused(act, error)) {
    const changed = offer === undefined ? optionsOf(error.answer).status === 'suggestion-changed' && AUTO_REFUSED_COPY.suggestionChangedUnread : offer && AUTO_REFUSED_COPY.suggestionChanged;
    return { text: changed || AUTO_REFUSED_COPY.suggestionGone, detail: '' };
  }
  const failed = act === 'stale/clear' ? AUTO_REFUSED_COPY.staleClearFailed : act === 'suggestion/dismiss' ? AUTO_REFUSED_COPY.dismissFailed : AUTO_COPY.suggestionFailed;
  return { text: failed, detail: text(error?.message) };
}
/** The row of a procedure that was changed when the list could not be read again: by the answer to the change itself, so that no number from before stands beside
 * the word that it is done. Without a record in the answer the row says nothing of how it is doing. A refused offer goes, whatever took its place. */
export function procedureAutoAnsweredRow(row, act, options) {
  const { answer, error, now } = optionsOf(options);
  if (error) return offerRefused(act, error) ? { ...row, suggestion: null } : row;
  const { procedure, auto } = optionsOf(answer), { auto: before, stats, stale, suggestion, ...rest } = row;
  const plain = procedure && typeof procedure === 'object'
    ? { ...rest, ...procedureListRows([{ id: row.id, name: procedure.name, host: procedure.start?.host, stepCount: stepsOf(procedure).length, paramNames: paramsOf(procedure).map((param) => param?.name), updatedAt: procedure.updatedAt }], { now })[0] } : rest;
  if (!auto || typeof auto !== 'object' || Array.isArray(auto)) return plain;
  return { ...plain, auto, stats: formatProcedureStats(auto), stale: procedureStaleView(auto), suggestion: procedureSuggestionView(auto) };
}

// What a draft, and the recordings one can be made from, say beyond EGDeskProcedureAutoView. PROPOSED copy, like the rest.
export const AUTO_DRAFT_COPY = Object.freeze({
  personSteps: (n, places) => `직접 해야 하는 단계 ${n}개: ${places}`,
  confirmSteps: (n, places) => `실행 때 확인할 단계 ${n}개: ${places}`,
  stepPlace: (number, label) => (label ? `${number}번째 ‘${label}’` : `${number}번째`),
  more: (n) => `외 ${n}개`,
  saving: '저장하는 중입니다. 끝날 때까지 이 절차는 고칠 수 없습니다.',
  cardNumber: (n) => `카드 ${n}`,
  sameName: (name, n) => `${name}, 같은 이름 중 ${n}번째`,
  recordingHasPersonSomewhere: (title) => `‘${title}’ 녹화에는 직접 해야 하는 단계가 있습니다. 어느 카드에 있는지는 초안을 만들면 보입니다.`,
});
const PLACES_MAX = 5, PLACE_LABEL_MAX = 40;
function stepPlaces(rows) {
  const clip = (label) => { const letters = [...label]; return letters.length > PLACE_LABEL_MAX ? `${letters.slice(0, PLACE_LABEL_MAX).join('')}…` : label; };
  const places = rows.slice(0, PLACES_MAX).map((row) => AUTO_DRAFT_COPY.stepPlace(row.number, clip(row.targetLabel))).join(', ');
  return rows.length > PLACES_MAX ? `${places} ${AUTO_DRAFT_COPY.more(rows.length - PLACES_MAX)}` : places;
}
/** The editor's model while the switch is on. notices: what to know before saving. For a new draft first the steps the person does and the ones a run asks about,
 * counted and placed as the draft stands now (the step list may rest behind "고급"); then what the conversion of a recording left out or guessed, which no edit changes. */
export function procedureAutoDraftModel(procedure, options) {
  const { isNew, recordingStats } = optionsOf(options);
  const { recordingNotices = [], ...model } = procedureAutoEditorModel(procedure, { procedureAuto: true, recordingStats: { ...optionsOf(recordingStats), personSteps: 0 } });
  const person = isNew === true ? model.steps.filter((row) => row.person) : [], confirm = isNew === true ? model.steps.filter((row) => row.confirmOn && !row.person) : [];
  return { ...model, notices: [
    person.length ? AUTO_DRAFT_COPY.personSteps(person.length, stepPlaces(person)) : '',
    confirm.length ? AUTO_DRAFT_COPY.confirmSteps(confirm.length, stepPlaces(confirm)) : '',
    ...recordingNotices,
  ].filter(Boolean) };
}
/** recordingListRows() told apart: metaText to read and spokenName for a button, with the card's number where one recording gives several rows. That a person has steps
 * to do is known of the whole recording only, so with several cards it is said once (groupNote, on the first of them) and on none of the rows. */
export function procedureRecordingRowsNamed(rows) {
  const list = Array.isArray(rows) ? rows : [], spoken = new Map();
  return list.map((row) => {
    const cards = list.filter((one) => one.recordingId === row.recordingId), number = cards.indexOf(row) + 1, several = cards.length > 1;
    const about = [several ? AUTO_DRAFT_COPY.cardNumber(number) : '', row.site === row.title ? '' : row.site, row.stepsText, row.timeText].filter(Boolean);
    const name = [row.title, ...about].join(', '), times = (spoken.get(name) || 0) + 1;
    spoken.set(name, times);
    return {
      ...row,
      metaText: [...about, !several && row.hasSensitiveSteps ? AUTO_REFUSED_COPY.recordingHasPerson : ''].filter(Boolean).join(' · '),
      spokenName: times > 1 ? AUTO_DRAFT_COPY.sameName(name, times) : name,
      groupNote: several && number === 1 && row.hasSensitiveSteps ? AUTO_DRAFT_COPY.recordingHasPersonSomewhere(row.title) : '',
    };
  });
}
