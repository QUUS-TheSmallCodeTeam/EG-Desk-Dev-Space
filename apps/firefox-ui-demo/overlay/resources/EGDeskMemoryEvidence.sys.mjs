import { decisionProviderOf } from './EGDeskAccountSettingsView.sys.mjs';
import { COMMON_STATUS_COPY, canResumeNativeThread, chatSessionKind, clientThreadBinding, nativeBindingHeld } from './EGDeskChatState.sys.mjs';

const FORBIDDEN_ROUTE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_MEM_CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const BLOCKED_MEM_STATUSES = new Set(['forbidden', 'tombstone', 'tombstoned', 'revoked', 'deleted']);
const isSafeRouteId = value => typeof value === 'string' && !!value.trim() && !FORBIDDEN_ROUTE_KEYS.has(value) && !UNSAFE_MEM_CTRL.test(value);
const isBlockedMemoryItem = item => !item || typeof item !== 'object'
  || item.forbidden === true || item.doNotRemember === true
  || item.tombstone === true || item.tombstoned === true
  || item.revoked === true || item.deleted === true
  || item.permitted === false
  || (typeof item.status === 'string' && BLOCKED_MEM_STATUSES.has(item.status.toLowerCase()));

const MEM_KO_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키'];
const MEM_KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const MEM_KO_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${MEM_KO_COUNT_UNIT})?)(?:${[...new Set(MEM_KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|redacted|REDACTED)\\])\\S+`,
  'g',
);
const MEM_SECRET_PATTERNS = [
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
  ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi],
  ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
  ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
  ['[token]', MEM_KO_SECRET_RE],
];
function redactMemoryText(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  let out = raw
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
  for (const [mark, re] of MEM_SECRET_PATTERNS) out = out.replace(re, mark);
  return out;
}

// Routing hints only. The local helper verifies every operation against the signed-in owner.
export function evidenceRoute(thread, codex) {
  try {
    if (!thread || !codex || typeof thread !== 'object' || typeof codex !== 'object'
        || thread.type !== 'dm' || thread.id !== codex.activeThreadId || codex.hudView !== 'conversation'
        || !codex.connected || thread.profileEnabled !== true || !isSafeRouteId(thread.agentProfileId)
        || !isSafeRouteId(thread.conversationId) || !clientThreadBinding(thread) || nativeBindingHeld(thread) || chatSessionKind(thread)
        || !canResumeNativeThread(thread, codex.authStatus, codex)) return null;
    return { clientThreadId: clientThreadBinding(thread), conversationId: thread.conversationId, expectedProfileId: thread.agentProfileId };
  } catch { return null; }
}

const RELATIONS = new Map(Object.entries({ counted: '집계', posted: '전표 반영', coverage: '적용 범위', scheduled: '예정',
  recorded: '기록', copied: '그대로 인용', derived: '계산·도출' }));
const actions = new Set(['state', 'preview', 'bind', 'read', 'revoke', 'speech-enable', 'speech-disable', 'topic-enable', 'topic-disable']);
export function scopedEvidenceRequest({ fetchJson, route, signal, current }) {
  const pinnedRoute = Object.freeze({
    clientThreadId: route?.clientThreadId,
    conversationId: route?.conversationId,
    expectedProfileId: route?.expectedProfileId,
  });
  return async (action, fields = {}) => {
    if (!actions.has(action) || signal?.aborted || !current()) throw new Error('닫힌 근거 패널');
    const cleanFields = {};
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
      for (const key of Object.keys(fields)) {
        if (!FORBIDDEN_ROUTE_KEYS.has(key)) cleanFields[key] = fields[key];
      }
    }
    const value = await fetchJson(`/memory-evidence/${action}`, { method: 'POST', signal, body: JSON.stringify({ ...cleanFields, ...pinnedRoute }) });
    if (signal?.aborted || !current()) throw new Error('닫힌 근거 패널');
    return value;
  };
}
// Lane MEMSOURCE2 (flag EGDESK_MEMORY_SOURCE_LINK, one new word, not approved yet): hover/assistive name of the quiet link from a row to the answer that received it.
export const MEMORY_SOURCE_LINK_TEXT = '이 근거를 받은 답으로';
export const MEMORY_SOURCE_LINK_GLYPH = '\u2197';
// The one source a row may carry: both ids are plain non-empty strings. Anything else is no source.
export const rowSource = row => (isSafeRouteId(row?.source?.conversationId) && isSafeRouteId(row?.source?.answerId)
  ? { conversationId: row.source.conversationId, answerId: row.source.answerId } : null);
const positive = n => Number.isSafeInteger(n) && n > 0;
const text = value => typeof value === 'string' && !!value.trim();
const termsOf = value => [...new Set(value.split(/[,，\n]/u).map(t => t.trim()).filter(Boolean))];
const marker = key => ({ data: { egMemory: key } });

// One chrome-local panel. It owns its DOM, drafts and replies, not ChatState or the transcript.
export function mountEvidencePanel({ el, host, request, current, close, agentName, openSource, openCard }) {
  const button = (key, title, onclick) => el('button', { type: 'button', ...marker(key), onclick }, title);
  const field = (name, input) => el('label', { class: 'egd-memory-field' }, el('span', {}, name), input);
  const option = (value, title) => el('option', { value: String(value) }, title);
  const control = (tag, key, name, extra = {}) => el(tag, { ...marker(key), 'aria-label': name, ...extra });
  const status = el('p', { ...marker('status'), role: 'status' });
  const note = el('p', { ...marker('mode') });
  const speech = el('section', { ...marker('speech'), 'aria-label': '이 DM의 대화 발언' });
  const topic = el('section', { ...marker('topic'), 'aria-label': '이 DM의 주제 기억' });
  const rows = el('section', { ...marker('rows'), 'aria-label': '허용한 행' });
  const trace = el('section', { ...marker('trace'), 'aria-label': '고정된 근거' });
  const form = el('section', { ...marker('form'), 'aria-label': '새 행 등록' });
  const exit = button('close', '닫기', () => close(true));
  const panel = el('section', { id: 'egd-memory-evidence', ...marker('panel'), role: 'dialog', 'aria-label': '기억 근거' },
    el('header', {}, el('strong', {}, '기억 근거'), exit),
    el('div', { class: 'egd-codex-input-panel-body' }, status, note, speech, topic, rows, trace, form));
  const alive = () => panel.isConnected && current();
  panel.addEventListener('mousedown', ev => ev.stopPropagation());
  panel.addEventListener('keydown', ev => { if (ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229) return; if (ev.key === 'Escape') { ev.stopPropagation(); close(true); } });
  host.appendChild(panel); exit.focus();
  let captures = [], readEpoch = 0, formEpoch = 0;

  const cardJumpLink = (item, fallback) => {
    if (typeof openCard !== 'function' || typeof openCard.resolve !== 'function') return null;
    const target = openCard.resolve(item) || (fallback ? openCard.resolve(fallback) : null);
    if (!target?.cardId) return null;
    const go = ev => {
      try { ev?.stopPropagation?.(); ev?.preventDefault?.(); } catch { /* a plain call */ }
      if (!alive()) return;
      try {
        const res = openCard(target, { statusEl: status });
        if (res?.ok === true) close(false);
        else if (res?.statusText) status.textContent = res.statusText;
      } catch { /* stay in panel without throwing */ }
    };
    const link = el('span', {
      class: 'egd-codex-receipt-link egd-receipt-card-jump-link',
      role: 'link',
      tabindex: '0',
      title: target.title || target.ariaLabel,
      'aria-label': target.ariaLabel,
      data: { egMemory: 'card-jump', testid: 'memory-evidence-card-jump', cardId: target.cardId, cardKind: target.kind || '' },
    }, MEMORY_SOURCE_LINK_GLYPH);
    link.addEventListener('click', go);
    link.addEventListener('keydown', ev => { if (ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229) return; if (ev.key === 'Enter' || ev.key === ' ') go(ev); });
    return link;
  };
  const tracePart = (name, pin) => {
    if (!pin || isBlockedMemoryItem(pin) || typeof pin.text !== 'string' || !text(pin.sourceId) || !text(pin.revision) || !positive(pin.startLine)
        || !positive(pin.endLine) || pin.endLine < pin.startLine) throw new Error('invalid trace');
    const doc = captures.find(cap => cap.sourceId === pin.sourceId && cap.revision === pin.revision);
    const jump = cardJumpLink(pin, doc);
    return el('div', { class: 'egd-memory-pin' }, el('strong', {}, `${name} · ${redactMemoryText(doc?.label || '') || '고정 문서'} · ${pin.startLine === pin.endLine ? pin.startLine : `${pin.startLine}~${pin.endLine}`}줄`, ...(jump ? [' ', jump] : [])),
      el('small', {}, `캡처 ${pin.sourceId} · 리비전 ${pin.revision}`), el('pre', {}, redactMemoryText(pin.text)));
  };
  const read = async row => {
    if (!alive()) return;
    const seq = ++readEpoch; trace.replaceChildren(); status.textContent = '허용 상태와 고정된 줄을 확인하는 중…';
    try {
      const { trace: t } = await request('read', { id: row.id });
      if (!alive() || seq !== readEpoch) return;
      if (!t || isBlockedMemoryItem(t) || t.version !== 1 || !Array.isArray(t.sources) || !t.sources.length || t.sources.length > 6) throw new Error('invalid trace');
      const parts = [tracePart('장부 행', t.ledger), ...t.sources.map(pin => tracePart(`근거 · ${RELATIONS.get(pin.relation) || '기타'}`, pin))];
      trace.replaceChildren(el('h3', {}, redactMemoryText(row.label)), ...parts, button('revoke', '허용 철회', async ev => {
        if (!alive() || seq !== readEpoch) return;
        ev.currentTarget.disabled = true;
        try {
          if ((await request('revoke', { id: row.id }))?.revoked !== true) throw new Error('not revoked');
          if (alive()) await load('이 행의 재사용 허용을 철회했습니다.');
        } catch { if (alive()) await load('철회 여부를 확인할 수 없어 목록을 다시 확인했습니다.'); }
      }));
      status.textContent = '등록 당시의 줄만 표시합니다.';
    } catch { if (alive() && seq === readEpoch) await load('이 행을 열 수 없습니다. 현재 허용 목록을 다시 확인했습니다.'); }
  };

  const buildForm = () => {
    if (!captures.length) { form.replaceChildren(el('h3', {}, '등록할 캡처가 없습니다'), el('p', {},
      '이 DM에서 ＋ 첨부 → 파일 선택…으로 장부와 근거 문서를 첨부하세요. 자료를 담은 메시지를 보낸 뒤 이 패널을 다시 열면 캡처에서 줄을 고를 수 있습니다.')); return; }
    const stamp = formEpoch, editors = [];
    const label = control('input', 'label', '행 이름', { maxlength: '80', placeholder: '예: 3월 재고 정산' });
    const terms = control('input', 'terms', '찾을 말', { maxlength: '240', placeholder: '예: 재고 차이, 3월 정산' });
    const consent = control('input', 'consent', '이 DM에서 이 Agent의 재사용 허용', { type: 'checkbox' });
    consent.checked = false;
    const sources = el('div', { ...marker('sources') });
    const add = button('add-source', '근거 추가', () => appendSource());
    const busy = el('fieldset', { class: 'egd-memory-form-fields' });
    const bind = button('bind', '재사용 허용하고 등록', async () => {
      if (!alive() || stamp !== formEpoch || busy.disabled || !ready()) return;
      const fields = { consent: true, label: label.value.trim(), terms: termsOf(terms.value), ledger: ledger.pin(),
        sources: editors.map(item => ({ ...item.pin(), relation: item.relation.value })) };
      busy.disabled = true; consent.checked = false; update();
      status.textContent = '선택한 줄을 등록하는 중…';
      try {
        if (!text((await request('bind', fields))?.id)) throw new Error('not registered');
        if (alive()) await load('이 DM에서 찾을 수 있는 행으로 등록했습니다.');
      } catch { if (alive() && stamp === formEpoch) { busy.disabled = false; update(); status.textContent = '등록을 확인하지 못했습니다. 같은 줄을 중복 선택하지 않았는지 확인하고, 다시 시도하기 전에 허용 목록을 확인하세요.'; } }
    });
    const ready = () => consent.checked && text(label.value) && termsOf(terms.value).length > 0 && [ledger, ...editors].every(item => item.previewed());
    const update = () => { bind.disabled = !ready(); add.disabled = editors.length >= 6; for (const item of editors) item.remove.disabled = editors.length === 1; };
    const changed = () => { consent.checked = false; update(); };
    const editor = (isLedger, initial) => {
      const name = isLedger ? '장부 행' : '근거', box = el('fieldset', marker(isLedger ? 'ledger' : 'source'));
      const cap = control('select', 'capture', `${name} 캡처`);
      cap.append(...captures.map((c, i) => option(i, `${c.label} · ${c.lineCount}줄 · ${c.revision.slice(0, 8)}`))); cap.value = String(initial);
      let doc = captures[initial], first = !isLedger && captures.length === 1 && doc.lineCount > 1 ? 2 : 1, last = first, version = 0, seen = -1;
      const title = el('legend', {}, name);
      const lines = el('div', { class: 'egd-memory-lines' });
      const output = el('pre', marker('text'));
      const pin = () => ({ sourceId: doc.sourceId, revision: doc.revision, startLine: first, endLine: last });
      const invalidate = () => { version++; seen = -1; output.textContent = ''; changed(); };
      // A document can contain many lines. Two native selects keep each line accessible without mounting an option per line.
      const picker = (key, caption, value, set) => {
        const select = control('select', key, `${name} ${caption}`), block = Math.floor((value - 1) / 100);
        const fill = n => { const low = n * 100 + 1; select.replaceChildren(...Array.from({ length: Math.min(100, doc.lineCount - low + 1) }, (_, i) => option(low + i, String(low + i)))); };
        fill(block); select.value = String(value); select.addEventListener('change', () => set(Number(select.value)));
        const group = el('div', {}, field(caption, select));
        if (doc.lineCount > 100) {
          // Number input pages even exceptionally large captures without allocating a second huge option list.
          const max = Math.ceil(doc.lineCount / 100), page = control('input', `${key}-page`, `${name} ${caption} 구간 (100줄씩)`, { type: 'number', min: '1', max: String(max), value: String(block + 1) });
          page.addEventListener('change', () => { const n = Number(page.value); if (positive(n) && n <= max) set((n - 1) * 100 + 1); else page.value = String(block + 1); });
          group.append(field(`100줄씩 · 구간 1~${max}`, page));
        }
        return group;
      };
      const drawLines = () => { lines.replaceChildren(picker('start', isLedger ? '줄 번호' : '시작 줄', first, n => {
        first = n; last = isLedger ? n : Math.max(last, n); invalidate(); drawLines(); }));
        if (!isLedger) lines.append(picker('end', '끝 줄', last, n => { last = n; first = Math.min(first, n); invalidate(); drawLines(); })); };
      const relation = isLedger ? null : control('select', 'relation', '근거 관계');
      if (relation) { relation.append(...[...RELATIONS].map(([id, title]) => option(id, title))); relation.addEventListener('change', changed); }
      const remove = button('remove-source', '근거 삭제', () => { const at = editors.findIndex(e => e.box === box); if (at < 0 || editors.length === 1) return;
        editors.splice(at, 1); box.remove(); changed(); });
      const preview = button('preview', '선택한 줄 미리보기', async () => {
        if (!alive() || !box.isConnected) return;
        const ticket = ++version; seen = -1; output.textContent = '줄을 확인하는 중…'; changed();
        try { const result = await request('preview', { pin: pin() });
          if (!alive() || !box.isConnected || ticket !== version) return;
          if (isBlockedMemoryItem(result) || typeof result?.text !== 'string') throw new Error('invalid preview');
          output.textContent = redactMemoryText(result.text); seen = ticket; update();
        } catch { if (alive() && box.isConnected && ticket === version) output.textContent = '이 줄을 확인할 수 없습니다. 범위를 줄이거나 다른 줄을 선택하세요.'; }
      });
      cap.addEventListener('change', () => { const next = captures[Number(cap.value)]; if (!next) return; doc = next; first = last = 1; invalidate(); drawLines(); });
      drawLines(); box.append(title, field('캡처', cap), lines); if (relation) box.append(field('관계', relation), remove); box.append(preview, output);
      return { box, pin, previewed: () => seen === version, relation, remove };
    };
    const ledger = editor(true, 0);
    const appendSource = () => { if (editors.length >= 6) return; const item = editor(false, Math.min(editors.length + 1, captures.length - 1)); editors.push(item); sources.append(item.box); changed(); };
    appendSource(); label.addEventListener('input', changed); terms.addEventListener('input', changed); consent.addEventListener('change', update);
    busy.append(ledger.box, sources, add, field('행 이름', label), field('찾을 말 (쉼표로 구분)', terms), el('label', { class: 'egd-memory-consent' }, consent,
      el('span', {}, `이 DM에서 ${agentName} Agent가 찾을 말에 맞는 요청을 받으면, 선택한 줄을 다시 사용할 수 있도록 허용합니다.`)), bind);
    form.replaceChildren(el('h3', {}, '새 행 등록'), el('p', {}, '장부 한 줄과 근거 1~6개를 고르고 각각 미리보세요.'), busy); update();
  };
  const drawTopic = (state, stamp, returnFocus) => {
    if (typeof state.topicSupported !== 'boolean') return;
    const allowed = state.topicAllowed, revoke = allowed !== false, supported = state.topicSupported;
    const modeOn = state.decisionMode === 'on', count = state.topicStored;
    const full = Number.isSafeInteger(count) && count === 96;
    // The company the older messages would go to; not known: no company is named.
    const company = decisionProviderOf({ model: state.decisionModel });
    const keyOf = company ? company.name : '결정 모델의', project = !company ? '결정 모델의 API' : company.provider === 'openai' ? 'OpenAI Decisions/API' : `${company.name} API`;
    const action = revoke ? 'topic-disable' : 'topic-enable';
    const title = el('h3', { tabindex: '-1' }, '이 DM의 주제 기억');
    const toggle = button(action, revoke ? '주제 기억 철회 및 삭제' : '다음 대화부터 주제 기억 허용', async ev => {
      if (!alive() || stamp !== formEpoch || ev.currentTarget.disabled) return;
      ev.currentTarget.disabled = true;
      try {
        const result = await request(action, revoke ? {} : { consent: true });
        if (result?.topicAllowed !== !revoke) throw new Error('unconfirmed');
        if (alive() && stamp === formEpoch) await load(revoke ? '주제 기억 허용을 철회하고 이 DM의 주제 기억을 삭제했습니다.' : '이 DM의 다음 대화부터 주제 기억을 허용합니다.', true);
      } catch { if (alive() && stamp === formEpoch) await load('주제 기억 변경을 확인하지 못했습니다. 현재 상태를 확인한 뒤 다시 시도하세요.', true); }
    });
    toggle.disabled = !revoke && (!supported || !modeOn);
    let guidance;
    if (allowed !== true && allowed !== false) guidance = '허용 상태를 확인할 수 없습니다. 기존 허용과 기억을 삭제하려면 철회 및 삭제를 선택해 주세요.';
    else if (allowed && state.topicCurrent === false) guidance = '이전 허용이 현재 전송 대상 또는 대화와 일치하지 않습니다. 계속하려면 철회 및 삭제한 뒤 다시 허용하세요.';
    else if (!supported) guidance = `확인된 Codex DM에서 ${keyOf} API 키가 설정되어야 사용할 수 있습니다. Claude에서는 지원하지 않습니다.`;
    else if (!modeOn) guidance = '문맥 설정을 켜짐(on)으로 바꿔야 주제 기억을 사용할 수 있습니다.';
    else if (allowed && full) guidance = '96쌍을 모두 저장해 이 구간의 주제 선별을 멈췄습니다. 새 대화부터 다시 시작하려면 철회 및 삭제한 뒤 다시 허용하세요.';
    else if (allowed && state.topicPaused === true) guidance = '중간 대화의 연결을 확인할 수 없어 이전 주제 기억 사용을 멈췄습니다. 필요한 내용을 직접 적거나 철회 및 삭제한 뒤 다시 허용하세요.';
    else if (allowed) guidance = '이 DM에서 주제 기억을 허용했습니다.';
    else guidance = '이 DM에서 주제 기억을 허용하지 않았습니다.';
    topic.replaceChildren(title,
      el('p', {}, '최근 발언 재사용이나 파일 근거 허용과는 별도입니다. 이 DM에서 다음 대화부터 사용자 메시지와 Agent의 최종 답변을 한 쌍으로 묶어 이 컴퓨터에 최대 96쌍의 원문 위치와 주제 연결을 저장합니다. 기존 허용으로는 켜지지 않으며, 이전 대화는 소급해서 저장하지 않습니다.'),
      el('p', {}, `새 주제와 필요한 근거를 고르기 위해 현재 메시지뿐 아니라 이전 사용자 메시지와 최종 답변의 원문도 설정된 ${project} 프로젝트로 보낼 수 있습니다. 이때 허용 이후 저장한 대화쌍 전체가 대상입니다. 발언에 직접 인용한 내용도 포함됩니다. API 사용량이 발생합니다.`),
      el('p', {}, '철회하면 이 DM의 주제 기억을 삭제합니다. 이미 API나 대화 엔진에 전달한 내용은 회수할 수 없습니다.'),
      el('p', {}, guidance),
      ...(revoke && Number.isSafeInteger(count) && count >= 0 && count <= 96 ? [el('p', {}, `저장한 대화: ${count}/96쌍`)] : []), toggle);
    if (returnFocus) (toggle.disabled ? title : toggle).focus();
  };
  // MEMSOURCE2: a row whose answer is known gets one quiet link after it (text with the link role, Enter or Space). No source or no opener: the row as it was.
  const sourceRow = (row, main) => {
    const source = typeof openSource === 'function' ? rowSource(row) : null;
    const cardLink = cardJumpLink(row, null);
    if (!source && !cardLink) return main;
    const extras = [];
    if (source) {
      const go = ev => { try { ev.stopPropagation(); ev.preventDefault(); } catch { /* a plain call */ } if (!alive()) return; close(false); try { openSource(source); } catch { /* the answer may be gone; the panel is closed either way */ } };
      const link = el('span', { class: 'egd-codex-receipt-link egd-memory-source-link', role: 'link', tabindex: '0', title: MEMORY_SOURCE_LINK_TEXT, 'aria-label': MEMORY_SOURCE_LINK_TEXT, ...marker('source') }, MEMORY_SOURCE_LINK_GLYPH);
      link.addEventListener('click', go);
      link.addEventListener('keydown', ev => { if (ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229) return; if (ev.key === 'Enter' || ev.key === ' ') go(ev); });
      extras.push(link);
    }
    if (cardLink) extras.push(cardLink);
    return el('span', { class: 'egd-memory-source-row' }, main, ...extras);
  };
  async function load(message = '', focusTopic = false) {
    const stamp = ++formEpoch; ++readEpoch; speech.replaceChildren(); topic.replaceChildren(); trace.replaceChildren(); rows.replaceChildren(); form.replaceChildren(); note.textContent = ''; captures = [];
    status.textContent = '이 대화에 허용된 자료를 확인하는 중…';
    try {
      const state = await request('state'); if (!alive() || stamp !== formEpoch) return;
      if (!Array.isArray(state?.captures) || !Array.isArray(state.rows)) throw new Error('invalid state');
      captures = state.captures.filter(c => !isBlockedMemoryItem(c) && text(c?.sourceId) && text(c.revision) && text(c.label) && positive(c.lineCount));
      const permitted = state.rows.filter(row => !isBlockedMemoryItem(row) && text(row?.id) && text(row.label));
      const recent = permitted.find(row => row.id === state.recentId);
      rows.replaceChildren(...(recent ? [button('read-latest', '직전 답에 전달된 근거', () => read(recent))] : []), el('h3', {}, '현재 허용한 행'), ...(permitted.length ? permitted.map(row => sourceRow(row, button('read', redactMemoryText(row.label), () => read(row)))) : [el('p', {}, '아직 허용한 행이 없습니다.')]));
      if (['off', 'advisory'].includes(state.decisionMode)) note.textContent = '현재 문맥 설정에서는 등록한 근거가 자동 첨부되지 않습니다. 문맥 설정이 켜짐(on)일 때만 첨부됩니다.';
      if (typeof state.speechAllowed === 'boolean' || state.speechAllowed === null) {
        // An unreadable grant must not be presented as a clean opt-out. Offer only a verified removal.
        const enabled = state.speechAllowed !== false, action = enabled ? 'speech-disable' : 'speech-enable';
        const toggle = button(action, state.speechAllowed === null ? '상태 미확인 · 허용 철회' : enabled ? '대화 발언 허용 철회' : '이 DM의 다음 발언부터 허용', async ev => {
          if (!alive() || stamp !== formEpoch || ev.currentTarget.disabled) return;
          ev.currentTarget.disabled = true;
          try {
            const result = await request(action, enabled ? {} : { consent: true });
            if (result?.speechAllowed !== !enabled) throw new Error('unconfirmed');
            if (alive()) await load(enabled ? '최근 발언의 재사용 허용을 철회했습니다.' : '이제부터 이 DM에서 주고받는 발언을 사용할 수 있습니다.');
          } catch { if (alive()) await load('변경 여부를 확인할 수 없어 현재 설정을 다시 읽었습니다.'); }
        });
        toggle.disabled = !enabled && state.decisionMode !== 'on';
        speech.replaceChildren(el('h3', {}, '이 DM의 대화 발언'), el('p', {},
          '허용하면 이후 보내는 메시지의 출처·시점을 판정 모델이 분류합니다. 이 Agent만 이 DM의 최근 발언을 다시 받습니다. 이전 대화나 작업 메모는 가져오지 않습니다. 철회해도 이미 보낸 대화는 삭제되지 않습니다.'), toggle);
      }
      drawTopic(state, stamp, focusTopic);
      buildForm(); status.textContent = message;
    } catch { if (alive() && stamp === formEpoch) { status.textContent = '이 대화의 허용 목록을 확인하지 못했습니다.'; const retry = button('retry', COMMON_STATUS_COPY.recheck, () => load()); rows.replaceChildren(retry); if (focusTopic) retry.focus(); } }
  }
  void load(); return panel;
}
