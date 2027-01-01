// Saved procedures that keep themselves in shape, on the screen (EGDESK_BROWSER_PROCEDURE_AUTO, default off): the numbers and the worn-out mark in the
// list, the shorter path that is offered, a draft from a recorded demonstration, and the badge of a task in Chat that ran from a saved one.
// The desk's real panel, bridge methods and request code run here against the helper's real routes, store and recording reader, over a folder made on
// the spot. No engine, no window and no network. Every name, address and number is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createProcedureHttp } from '../helper/egdesk-browser-procedure-http.mjs';
import { createProcedureService } from '../helper/egdesk-browser-procedure-service.mjs';
import { createRecordingDrafts, MAX_TIMELINE_READ_BYTES } from '../helper/egdesk-recording-to-procedure.mjs';
import { openWorkflowStore } from '../helper/egdesk-workflow-store.mjs';
import * as BrowserStepsView from '../overlay/resources/EGDeskBrowserStepsView.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as ProcedureAutoView from '../overlay/resources/EGDeskProcedureAutoView.sys.mjs';
import * as ProcedureView from '../overlay/resources/EGDeskProcedureView.sys.mjs';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const between = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i + from.length); assert.ok(i >= 0 && j > i, `missing in the surface: ${from}`); return source.slice(i, j); };
const { AUTO_COPY } = ProcedureAutoView, { AUTO_DRAFT_COPY, AUTO_REFUSED_COPY, COPY } = ProcedureView;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const until = async (done, what) => { for (let i = 0; i < 400 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 2)); assert.ok(done(), what); };

const PARTS = {
  panel: between('  // Flag EGDESK_BROWSER_PROCEDURE_AUTO (default off; codex.procedureAutoUi): what the procedure panel adds', '  function renderCodexActivityPanel() {'),
  el: between('  function el(tag, props = {}, ...children) {', '  function svgEl('),
  fields: between('  function bridgeProceduresField(bridgeState) {', '  // Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK (capability boardMembershipByTalk'),
  request: between('    const fetchJson = async (path, options = {}) => {', '    // Round m (L162): flag on only.'),
  bridge: between('      procedureUi() { return state.codex.proceduresUi', '      // CHAT-08: a folded long answer opened in place'),
  steps: between('            const browserStepBlocks = codex.browserStepsUi === true', '            const appendControlNotices ='),
};
const ADDED = [between('  // Flag EGDESK_BROWSER_PROCEDURE_AUTO (default off; codex.procedureAutoUi): what the procedure panel adds', '  // Round g (L61): the procedure panel (list, editor, run form)'),
  between("      // Flag EGDESK_BROWSER_PROCEDURE_AUTO (default off): the list's numbers", '      // CHAT-08: a folded long answer opened in place')];

// ---- a small page ----
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
class Node {
  constructor(document, tag, own = '') {
    Object.assign(this, { ownerDocument: document, tagName: tag, own, childNodes: [], parentNode: null, attributes: {}, listeners: [], dataset: {}, style: {}, className: '', scrollTop: 0, shown: 0 });
    const names = () => this.className.split(' ').filter(Boolean);
    this.classList = { contains: name => names().includes(name), add: name => { this.className = [...new Set([...names(), name])].join(' '); } };
  }
  get children() { return this.childNodes.filter(node => node.tagName !== '#text'); }
  get textContent() { return this.own + this.childNodes.map(node => node.textContent).join(''); }
  set innerHTML(_) { assert.fail('nothing here is written as markup'); }
  get value() { return this.typed ?? this.attributes.value ?? ''; }
  set value(text) { this.typed = text; }
  appendChild(node) { node.remove(); node.parentNode = this; this.childNodes.push(node); return node; }
  replaceChildren(...nodes) { for (const node of [...this.childNodes]) node.remove(); for (const node of nodes) this.appendChild(node); }
  replaceWith(node) { const home = this.parentNode, at = home.childNodes.indexOf(this); this.remove(); node.parentNode = home; home.childNodes.splice(at, 0, node); }
  remove() {
    if (!this.parentNode) return;
    if (this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body; // a browser gives the place up with the node
    this.parentNode.childNodes = this.parentNode.childNodes.filter(node => node !== this); this.parentNode = null;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); }
  getAttribute(name) { return this.attributes[name] ?? (name.startsWith('data-') ? this.dataset[camel(name.slice(5))] ?? null : null); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, run) { this.listeners.push([type, run]); }
  matches(selector) {
    return selector.split(',').some(one => (one.trim().match(/^[a-z]+|\.[\w-]+|\[[^\]]+\]/g) || []).every(part => {
      if (part[0] === '.') return this.classList.contains(part.slice(1));
      if (part[0] !== '[') return this.tagName === part;
      const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part), held = this.getAttribute(name);
      return value === undefined ? held !== null : held === value;
    }));
  }
  closest(selector) { for (let node = this; node; node = node.parentNode) if (node.matches(selector)) return node; return null; }
  contains(other) { for (let node = other; node; node = node.parentNode) if (node === this) return true; return false; }
  querySelectorAll(selector) { return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() { this.shown += 1; }
  setSelectionRange(from, to) { this.selectionStart = from; this.selectionEnd = to; }
  fire(type, event = {}) { for (const [name, run] of this.listeners) if (name === type) run({ target: this, stopPropagation() {}, ...event }); }
  /** A press as a person makes it: the button takes the keyboard's place, and a disabled one does nothing. */
  press() { assert.ok(this.parentNode, 'it is on the page'); this.focus(); if (this.getAttribute('disabled') === null) this.fire('click'); }
  /** What a reader of the page gets, without what is not there. */
  outline() { return this.tagName === '#text' ? this.own : [this.tagName, { ...(this.className && { class: this.className }), ...this.attributes, ...Object.fromEntries(Object.entries(this.dataset).map(([key, value]) => [`data ${key}`, value])) }, ...this.childNodes.map(node => node.outline())]; }
}
function page() {
  const document = {};
  document.createElement = tag => new Node(document, tag);
  document.createTextNode = text => new Node(document, '#text', String(text));
  document.body = document.documentElement = document.activeElement = document.createElement('body');
  document.getElementById = id => document.body.querySelectorAll(`[id="${id}"]`)[0] || null;
  return document;
}

// ---- a folder of recordings, and saved procedures ----
const HOST = 'http://127.0.0.1:8770', T0 = 1_790_000_000_000;
const REC = 'rec-20261226101500-a1b2c3', OTHER = 'rec-20261226111500-a1b2c3';
const step = (id, label) => ({ id, op: 'click', target: { label } });
const raw = (labels = ['메뉴', '주문', '조회'], name = '주문 조회') => ({ name, start: { url: `${HOST}/orders` }, params: [], steps: labels.map((label, index) => step(`s${index + 1}`, label)) });

/** A recording as its lines: per card, what the person touched there. */
function lines(id, cards, { from = 0 } = {}) {
  const line = (at, source, kind, data, more = {}) => JSON.stringify({ tMs: at, wallMs: T0 + from + at, source, cardId: null, kind, data, ...more });
  const touched = cards.flatMap(([cardId, url, touches], c) => [line(5 + c, 'browser', 'network.request', { channelId: `${c}`, method: 'GET', url, queryRedacted: false, resourceType: 'document', isTopDocument: true }, { cardId }),
    ...touches.flatMap((data, n) => { const at = 1000 * (c * 20 + n * 2 + 1), stepId = `step-${c}-${n}`; return [line(at, 'desk', 'step.start', { actor: 'human' }, { cardId, stepId }), line(at + 1, 'browser', 'input.element', { sensitiveField: false, selectorHint: data.label, ...data }, { cardId, stepId })]; })]);
  return [line(0, 'desk', 'recording.start', { recordingId: id, startedAtMs: T0 + from }), ...touched, line(900_000, 'desk', 'recording.stop', { recordingId: id })];
}
const FIELD = label => ({ eventType: 'change', tag: 'input', inputType: 'text', label }), PRESS = label => ({ eventType: 'click', tag: 'button', label });
const SECRET = label => ({ eventType: 'change', tag: 'input', inputType: 'password', sensitiveField: true, label });

/** One desk with the panel, over the helper's real procedure routes. on: whether the bridge has the switch. */
function desk(t, { on = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-auto-ui-')), dir = path.join(root, 'recordings');
  fs.mkdirSync(dir);
  const store = openWorkflowStore({ directory: path.join(root, 'store') });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  let clock = 1000, live = null;
  // fail: held or refused before the bridge has it. late: the bridge has done it, and its answer is still on the way.
  const h = { on, calls: [], fail: () => null, late: () => null, notices: [], document: page() };
  const service = createProcedureService({ store, journal: null, now: () => ++clock, auto: () => h.on });
  const recordings = createRecordingDrafts({ recordingsDir: () => dir, activeRecordingId: () => live });
  const http = createProcedureHttp({ service, enabled: () => true, auto: () => h.on, recordings: () => recordings });
  const fetch = async (url, { method = 'GET', body } = {}) => {
    const { pathname, search } = new URL(url);
    h.calls.push([method, pathname + search, ...(body === undefined ? [] : [JSON.parse(body)])]);
    const failed = await h.fail(method, pathname);
    if (failed) throw failed;
    // A press names the offer the person read. The helper compares the two in its own lane; until it is here, one that no longer waits is answered as the two agreed.
    const [, own] = /^\/v1\/procedures\/([^/]+)\/suggestion\/(?:accept|dismiss)$/.exec(pathname) || [], named = own && body && JSON.parse(body).suggestionId, waiting = own && service.getAutoMeta(own)?.suggestion?.id;
    if (named && waiting && named !== waiting) { const text = JSON.stringify({ ok: false, status: 'suggestion-changed', error: 'the offer has changed' }); return { ok: false, status: 409, statusText: '', text: async () => text, json: async () => JSON.parse(text) }; }
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]), res = { setHeader() {}, writeHead(status) { this.status = status; }, end(text) { this.text = text; this.writableEnded = true; } };
    Object.assign(req, { method, url: pathname + search, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } });
    await http.handle(req, res, new URL(url));
    const lost = await h.late(method, pathname);
    if (lost) throw lost;
    return { ok: res.status < 400, status: res.status, statusText: '', text: async () => res.text, json: async () => JSON.parse(res.text) };
  };
  // Switched off, the view of it may not even be looked at, but for the one question whether it is on.
  const watched = (module, own) => new Proxy({}, { get: (_, key) => { if (!h.on && own.test(String(key))) assert.fail(`used while off: ${String(key)}`); return module[key]; } });
  const state = { codex: { threads: [{ id: 'dm' }] } }, sent = [];
  const scope = { document: h.document, state, fetch, bridgeUrl: url => url, ChatState, ProcedureView: watched(ProcedureView, /auto|recordingsview/i), ProcedureAutoView: watched(ProcedureAutoView, /^(?!procedureAutoEnabled$)/),
    boardDoneNotice: text => h.notices.push(text), getActiveCodexThread: () => state.codex.threads[0], threadBusy: () => false, getCodexThreadDraft: () => '' };
  const core = new Function(...Object.keys(scope), `let quietEmptyProcedureCount = null, procedureUiState = null, procedureToken = 0;
    const emit = () => renderProcedurePanel();
    ${PARTS.el} ${PARTS.fields} ${PARTS.panel} ${PARTS.request}
    const bridge = { ${PARTS.bridge} };
    return { bridge, renderProcedurePanel, bridgeProceduresField, bridgeProcedureTalkField, bridgeProcedureAutoField, el, ui: () => procedureUiState, count: () => quietEmptyProcedureCount };`)(...Object.values(scope));
  Object.assign(core.bridge, { setDraft: (...args) => sent.push(args), sendMessage: async () => ({ accepted: true }) });
  state.codexBridge = core.bridge;
  const connect = capabilities => Object.assign(state.codex, core.bridgeProceduresField({ capabilities }), core.bridgeProcedureTalkField({ capabilities }), core.bridgeProcedureAutoField({ capabilities }));
  connect({ browserProcedures: true, ...(on ? { browserProcedureAuto: true } : {}) });
  // The switch while the desk runs: the bridge no longer offers it (or does again), and the desk draws what came of that.
  h.turn = (next, more = {}) => { h.on = next; connect({ browserProcedures: true, ...more, ...(next ? { browserProcedureAuto: true } : {}) }); core.renderProcedurePanel(); };
  const panel = () => h.document.getElementById('egd-proc-panel');
  const all = (testid, within = panel()) => within.querySelectorAll(`[data-testid="${testid}"]`);
  return Object.assign(h, core, { state, service, store, dir, sent, connect, panel, all,
    one(testid, within) { const found = all(testid, within); assert.equal(found.length, 1, `one ${testid}`); return found[0]; },
    /** What belongs to one procedure, or to one card of a recording: its row and what stands under it. */
    of: (own, testid) => all(testid).filter(node => { const at = node.closest('[data-procedure-id], [data-recording-id]')?.dataset; return at && (at.procedureId ?? `${at.recordingId} ${at.cardId ?? ''}`.trim()) === own; })[0] || null,
    setLive: id => { live = id; },
    record: (id, cards, more) => fs.writeFileSync(path.join(dir, `${id}.timeline.jsonl`), `${lines(id, cards, more).join('\n')}\n`),
    label: (id, label) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ schema: 'egdesk-screen-recording/1', id, label })),
    read: () => until(() => core.ui()?.recordings && !core.ui().recordings.loading, 'the recordings are read'),
    async open() { await core.bridge.procedureOpenList(); if (h.on) await h.read(); h.calls.length = 0; },
    place: () => { const at = h.document.activeElement; return at === h.document.body ? null : at.dataset.testid; },
  });
}
/** Holds the requests that match until it is let go, or refused with what it is let go with. at: 'fail' (before the bridge has them) or 'late' (after). */
function hold(h, method, end, at = 'fail') {
  let release; const wait = new Promise(resolve => { release = resolve; }), before = h[at];
  h[at] = async (used, pathname) => { if (used !== method || !pathname.endsWith(end)) return before(used, pathname); h.held = (h.held || 0) + 1; return wait; };
  return async (refusal = null) => { h[at] = before; release(refusal); await pause(); };
}
/** What a hand does in a field: it holds the words, and says so. */
const typeIn = (field, value) => { field.focus(); field.typed = value; field.fire('input', { target: field }); };
const pause = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));
const offer = (h, id, labels) => { assert.equal(h.service.proposeShortcut({ id, clientThreadId: 'ui-1', candidateMs: 900, candidate: raw(labels) }).ok, true); return h.service.getAutoMeta(id).suggestion.id; };
/** A saved procedure; idea: with a two-step path waiting for the person's word. */
function saved(h, { name = '주문 조회', idea = false, runs = [] } = {}) {
  const { procedure } = h.service.save(raw(undefined, name));
  for (const run of runs) h.service.recordRun({ id: procedure.id, ...run });
  if (idea) assert.equal(h.service.proposeShortcut({ id: procedure.id, clientThreadId: 'ui-1', candidateMs: 900, candidate: raw(['주문', '조회'], name) }).ok, true);
  return procedure.id;
}
const DONE = ms => ({ status: 'done', done: ['s1', 's2', 's3'], elapsedMs: ms }), LOST = { status: 'cannot_proceed', done: ['s1'], stepId: 's2', code: 'target_not_found', elapsedMs: 700 };

// ---- the switch ----

test('the switch: on only with the name the bridge really gives, beside the procedures themselves; off, no key is added', () => {
  const field = codex => new Function('ProcedureView', 'ProcedureAutoView', 'state', `${PARTS.fields}\nreturn bridgeProcedureAutoField;`)(ProcedureView, ProcedureAutoView, { codex });
  assert.match(fs.readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8'), /\.\.\.\(procedureAutoOn\(\) \? \{ browserProcedureAuto: true \} : \{\}\),/);
  assert.deepEqual(field({})({ capabilities: { browserProcedures: true, browserProcedureAuto: true } }), { procedureAutoUi: true });
  for (const capabilities of [undefined, {}, { browserProcedures: true }, { browserProcedureAuto: true }, { browserProcedures: true, browserProcedureAuto: 'true' }, { browserProcedures: true, procedureAuto: true }]) assert.deepEqual(field({})({ capabilities }), {});
  assert.deepEqual(field({ procedureAutoUi: true })({ capabilities: { browserProcedures: true } }), { procedureAutoUi: false }, 'once it was on, a later off is written');
  assert.equal(source.split("...(typeof bridgeProcedureAutoField === 'function' ? bridgeProcedureAutoField(bridgeState) : {}),").length - 1, 2, 'both state updates carry it');
});

test('off: the list, an editor and a run are what they were, with the same requests, and nothing of the switch is looked at', async t => {
  const h = desk(t, { on: false });
  assert.equal('procedureAutoUi' in h.state.codex, false);
  const id = saved(h);
  h.record(REC, [['card-b1', `${HOST}/orders`, [FIELD('주문번호'), PRESS('조회')]]]);
  await h.bridge.procedureOpenList(); await settle();
  assert.deepEqual(h.calls, [['GET', '/v1/procedures'], ['GET', '/v1/procedures/runs?days=14']]);
  const when = h.ui().rows[0].updatedText, button = (testid, text, primary = '') => ['button', { class: `egd-proc-btn${primary}`, type: 'button', 'data testid': testid }, text];
  assert.deepEqual(h.panel().outline(), ['div', { class: 'egd-proc-panel', id: 'egd-proc-panel', role: 'dialog', 'aria-label': '저장한 절차', 'data testid': 'procedure-panel', 'data mode': 'list' },
    ['div', { class: 'egd-proc-body', 'data testid': 'procedure-list' },
      ['div', { class: 'egd-proc-head' }, ['span', { class: 'egd-proc-title' }, '저장한 절차'], ['button', { class: 'egd-proc-btn', type: 'button', 'aria-label': '닫기', 'data testid': 'procedure-close' }, '닫기']],
      ['div', { class: 'egd-proc-row', 'data testid': 'procedure-row', 'data procedureId': id },
        ['div', { class: 'egd-proc-row-main' }, ['span', { class: 'egd-proc-row-name' }, '주문 조회'], ['span', { class: 'egd-proc-row-meta' }, `127.0.0.1:8770 · 3단계 · ${when}`]],
        ['div', { class: 'egd-proc-row-actions' }, button('procedure-run', '실행', ' egd-proc-primary'), button('procedure-edit', '편집'), button('procedure-delete', '삭제')]],
      ['div', { class: 'egd-proc-section', 'data testid': 'procedure-recent-title' }, '최근 실행'],
      ['div', { class: 'egd-proc-note', 'data testid': 'procedure-recent-empty' }, COPY.recentEmpty]]]);
  assert.equal('_auto' in h.panel(), false);
  h.calls.length = 0;
  const b = h.bridge, ui = h.ui();
  for (const press of [() => b.procedureReadRecordings(), () => b.procedureFromRecording(REC, 'card-b1'), () => b.procedureAcceptSuggestion(id), () => b.procedureDismissSuggestion(id), () => b.procedureClearStale(id), () => b.procedureAutoAct(id, 'stale/clear', {})]) await press();
  assert.deepEqual([h.calls, h.ui() === ui], [[], true], 'pressed by hand they ask nothing and change nothing');
  h.one('procedure-edit').press(); await until(() => h.ui().mode === 'editor', 'the editor opens');
  assert.equal(h.all('procedure-recording-notices').length, 0);
  assert.deepEqual(h.panel().querySelector('.egd-proc-body').children.map(node => node.className), ['egd-proc-head', 'egd-proc-field', 'egd-proc-field', 'egd-proc-field-label', 'egd-proc-steps', 'egd-proc-messages', 'egd-proc-actions']);
  await b.procedureOpenList(); await settle();
  h.one('procedure-run').press(); await until(() => h.ui().mode === 'run', 'the run form opens');
  h.one('procedure-run-go').press(); await settle();
  assert.deepEqual([h.sent, h.ui()], [[['‘주문 조회’ 절차를 실행해 주세요.', 'dm']], null]);
});

// ---- the list ----

test('the list says how each procedure is doing, which one rests and why, and the path it is offered', async t => {
  const h = desk(t);
  const fresh = saved(h, { name: '재고 확인' }), good = saved(h, { runs: [DONE(1400), DONE(1200), DONE(1600), LOST], idea: true }), worn = saved(h, { name: '송장 입력', runs: [LOST, LOST] });
  await h.bridge.procedureOpenList();
  assert.deepEqual([h.of(fresh, 'procedure-stats').textContent, h.of(good, 'procedure-stats').textContent, h.of(worn, 'procedure-stats').textContent], ['실행 기록 없음', '4회 실행 · 성공률 75% · 중앙 1.4초', '낡음 2회 실행 · 성공률 0%']);
  assert.deepEqual(h.all('procedure-stale-badge').map(node => node.closest('[data-procedure-id]').dataset.procedureId), [worn]);
  assert.equal(h.of(worn, 'procedure-stale').textContent, `${AUTO_COPY.staleHint}다시 활성화`);
  assert.deepEqual(h.all('procedure-suggestion').map(node => [node.dataset.procedureId, node.textContent]), [[good, '더 짧은 경로 제안3단계 -> 2단계로 줄인 경로가 검증되었습니다.제안 적용무시']]);
  assert.equal(h.of(good, 'procedure-suggestion-accept').getAttribute('aria-label'), '제안 적용: 주문 조회', 'which one is said, also where the row is not seen');
  assert.deepEqual(h.all('procedure-run').length, 3, 'a worn-out one is still run by hand');
});

test('"제안 적용" makes the next version, "무시" and "다시 활성화" leave the procedure as it is; the person stays where they pressed', async t => {
  const h = desk(t), id = saved(h, { idea: true, runs: [DONE(2000), LOST, LOST] }), other = saved(h, { name: '송장 입력', idea: true });
  await h.open();
  h.panel().scrollTop = 40;
  const [first, second] = [id, other].map(own => h.service.getAutoMeta(own).suggestion.id);
  const accept = h.of(id, 'procedure-suggestion-accept');
  accept.press(); accept.press(); h.of(id, 'procedure-suggestion-accept').press(); h.of(other, 'procedure-suggestion-dismiss').press(); // a quick hand
  assert.deepEqual([h.of(id, 'procedure-suggestion-accept').getAttribute('aria-disabled'), h.of(id, 'procedure-suggestion-accept').getAttribute('disabled')], ['true', null], 'it waits without giving up the keyboard');
  h.of(id, 'procedure-suggestion-accept').focus();
  await until(() => !h.ui().autoBusy, 'it is answered');
  assert.deepEqual(h.calls, [['POST', `/v1/procedures/${id}/suggestion/accept`, { suggestionId: first }], ['GET', '/v1/procedures']], 'one press, one answer, for the offer that was read');
  assert.deepEqual([h.service.get(id).revision, h.service.get(id).steps.map(item => item.target.label), h.service.get(id).name], [2, ['주문', '조회'], '주문 조회']);
  assert.deepEqual([h.of(id, 'procedure-suggestion'), h.of(id, 'procedure-stale'), h.of(id, 'procedure-stale-badge')], [null, null, null]);
  const note = h.of(id, 'procedure-auto-note');
  assert.deepEqual([note.textContent, note.getAttribute('role'), note.shown, h.place()], [AUTO_COPY.suggestionAccepted, 'status', 1, 'procedure-auto-note'], 'the button is gone: what came of it has the place, and is in sight');
  assert.equal(h.panel().scrollTop, 40);
  assert.ok(h.of(other, 'procedure-suggestion'), 'the other one still waits');
  h.renderProcedurePanel(); assert.equal(h.of(id, 'procedure-auto-note').shown, 1, 'drawn again for something else it is not scrolled to again');

  h.calls.length = 0;
  h.of(other, 'procedure-suggestion-dismiss').press(); await until(() => !h.ui().autoBusy, 'answered');
  assert.deepEqual(h.calls, [['POST', `/v1/procedures/${other}/suggestion/dismiss`, { suggestionId: second }], ['GET', '/v1/procedures']]);
  assert.deepEqual([h.of(other, 'procedure-suggestion'), h.all('procedure-auto-note').length, h.place(), h.service.get(other).steps.length, h.service.get(other).revision ?? 1], [null, 0, 'procedure-run', 3, 1]);

  for (let n = 0; n < 2; n++) h.service.recordRun({ id: other, ...LOST });
  await h.open();
  h.of(other, 'procedure-stale-clear').press(); await until(() => !h.ui().autoBusy, 'answered');
  assert.deepEqual(h.calls, [['POST', `/v1/procedures/${other}/stale/clear`], ['GET', '/v1/procedures']]);
  assert.deepEqual([h.of(other, 'procedure-stale'), h.of(other, 'procedure-stats').textContent, h.service.getAutoMeta(other).stale], [null, '2회 실행 · 성공률 0%', false]);
});

test('what the bridge does not do is said in words under that procedure, and the list stands', async t => {
  const h = desk(t), id = saved(h, { idea: true });
  const press = async (testid, before) => { await h.open(); before?.(); h.of(id, testid).press(); await until(() => !h.ui().autoBusy, 'answered'); return h.of(id, 'procedure-auto-note'); };
  h.fail = (method, at) => (at.endsWith('/suggestion/accept') ? new Error('소켓이 닫힘') : null);
  let note = await press('procedure-suggestion-accept');
  assert.deepEqual([note.getAttribute('role'), note.children[0].textContent, h.one('procedure-error-detail', note).textContent.includes('소켓이 닫힘'), h.place()], ['alert', AUTO_COPY.suggestionFailed, true, 'procedure-suggestion-accept'], 'it can be pressed again');
  h.fail = (method, at) => (at.endsWith('/suggestion/dismiss') ? new Error('x') : null);
  note = await press('procedure-suggestion-dismiss'); assert.equal(note.children[0].textContent, AUTO_REFUSED_COPY.dismissFailed);
  // Done, but the list could not be read again: the row goes by the answer to the press, and no number from before stands beside the word that it is done.
  for (let n = 0; n < 2; n++) h.service.recordRun({ id, ...DONE(5000) });
  let read = 0; h.fail = (method, at) => (method === 'GET' && at === '/v1/procedures' && read++ ? new Error('x') : null);
  note = await press('procedure-suggestion-accept', () => assert.match(h.of(id, 'procedure-row').textContent, /3단계.*중앙 5\.0초/));
  assert.deepEqual([note.textContent, h.of(id, 'procedure-suggestion'), h.all('procedure-row').length], [AUTO_COPY.suggestionAccepted, null, 1]);
  assert.match(h.of(id, 'procedure-row').textContent, /주문 조회127\.0\.0\.1:8770 · 2단계 · .*2회 실행 · 성공률 100%실행/);
  h.fail = () => null;
  // Another window was faster.
  assert.equal(h.service.proposeShortcut({ id, clientThreadId: 'ui-1', candidateMs: 900, candidate: raw(['조회']) }).ok, true);
  note = await press('procedure-suggestion-accept', () => h.service.dismissSuggestion(id));
  assert.deepEqual([note.textContent, h.of(id, 'procedure-suggestion')], [AUTO_REFUSED_COPY.suggestionGone, null]);
  for (let n = 0; n < 2; n++) h.service.recordRun({ id, ...LOST, done: [], stepId: 's1' });
  h.fail = (method, at) => (at.endsWith('/stale/clear') ? new Error('x') : null);
  note = await press('procedure-stale-clear'); assert.equal(note.children[0].textContent, AUTO_REFUSED_COPY.staleClearFailed);
  h.fail = () => null;
  await press('procedure-stale-clear', () => h.service.remove(id));
  assert.deepEqual([h.all('procedure-row').length, h.panel().querySelector('.egd-proc-error').textContent], [0, AUTO_REFUSED_COPY.procedureGone]);
});

// ---- a recorded demonstration ----

const SHOWN = [['card-b1', `${HOST}/orders`, [FIELD('주문번호'), SECRET('비밀번호'), PRESS('조회')]], ['card-b2', 'http://127.0.0.1:8771/stock', [PRESS('재고')]]];

test('recordings: one row for each card, read after the list stands; the draft opens in the editor with its notes and is saved only by the person', async t => {
  const h = desk(t);
  h.record(REC, SHOWN); h.label(REC, '주문 시연');
  h.record(OTHER, [['card-b1', `${HOST}/orders`, [PRESS('조회')]]], { from: 3_600_000 });
  await h.bridge.procedureOpenList();
  assert.deepEqual(h.calls, [['GET', '/v1/procedures'], ['GET', '/v1/procedures/runs?days=14'], ['GET', '/v1/procedures/recordings?limit=20']]);
  assert.deepEqual([h.one('procedure-recordings-title').textContent, h.panel().textContent.endsWith(COPY.listLoading)], ['시연에서 절차 만들기', true], 'the list does not wait for them');
  await h.read();
  const rows = h.all('procedure-recording-row');
  assert.deepEqual(rows.map(row => [row.dataset.recordingId, row.dataset.cardId, row.querySelector('.egd-proc-row-name').textContent]), [[OTHER, 'card-b1', '127.0.0.1:8770'], [REC, 'card-b1', '주문 시연'], [REC, 'card-b2', '주문 시연']]);
  assert.match(rows[1].textContent, /^주문 시연카드 1 · 127\.0\.0\.1:8770 · 3단계 · [^·]+절차 초안 만들기$/);
  assert.match(rows[0].textContent, /^127\.0\.0\.1:87701단계 · /, 'a site that is the title is not said twice');

  h.calls.length = 0;
  const button = h.of(`${REC} card-b1`, 'procedure-recording-convert');
  button.press(); h.of(`${REC} card-b2`, 'procedure-recording-convert').press();
  assert.deepEqual([h.panel().textContent.includes(AUTO_COPY.recordingConverting), h.all('procedure-recording-convert').map(node => node.getAttribute('aria-disabled'))], [true, ['true', 'true', 'true']]);
  await until(() => h.ui().mode === 'editor', 'the editor opens');
  assert.deepEqual(h.calls, [['POST', '/v1/procedures/from-recording', { recordingId: REC, cardId: 'card-b1' }]]);
  assert.deepEqual([h.service.list(), h.place()], [[], 'procedure-name'], 'nothing is saved yet, and the name is where to begin');
  assert.deepEqual(h.one('procedure-recording-notices').children.map(node => node.textContent), ['직접 해야 하는 단계 1개: 2번째 ‘비밀번호’']);
  assert.deepEqual([h.all('procedure-step').length, h.one('procedure-start').textContent, h.one('procedure-sensitive').textContent], [3, `${HOST}/orders`, COPY.sensitiveValue]);
  h.one('procedure-name').fire('input', { target: { value: '주문 찾기' } });
  h.one('procedure-step-delete', h.all('procedure-step')[2]).press();
  assert.equal(h.one('procedure-recording-notices').children.length, 1, 'the notes stay while it is worked on');
  h.fail = method => (method === 'POST' ? new Error('x') : null);
  h.one('procedure-save').press(); await until(() => h.ui().error, 'refused');
  assert.deepEqual([h.all('procedure-step').length, h.one('procedure-name').value, h.all('procedure-recording-notices').length], [2, '주문 찾기', 1], 'a draft that could not be saved is still there');
  h.fail = () => null;
  h.one('procedure-save').press(); await until(() => h.ui().mode === 'list' && !h.ui().loading, 'saved');
  assert.deepEqual(h.service.list().map(({ name, stepCount }) => [name, stepCount]), [['주문 찾기', 2]]);
});

test('a recording without a card of its own is asked for without one, and an empty or unread list says so', async t => {
  const h = desk(t);
  await h.open();
  assert.deepEqual([h.one('procedure-recordings-empty').textContent, h.all('procedure-recording-row').length], [AUTO_COPY.recordingsEmpty, 0]);
  h.fail = (method, at) => (at.endsWith('/recordings') ? new Error('읽지 못함') : null);
  saved(h); await h.open();
  assert.deepEqual([h.all('procedure-recordings-empty').length, h.panel().querySelector('.egd-proc-error').children[0].textContent, h.all('procedure-row').length], [0, AUTO_REFUSED_COPY.recordingsUnread, 1], 'the saved ones are there all the same');
  h.fail = () => null;
  h.record(REC, SHOWN); await h.open();
  await h.bridge.procedureFromRecording(REC, '');
  assert.deepEqual(h.calls, [['POST', '/v1/procedures/from-recording', { recordingId: REC }]]);
  assert.equal(h.ui().mode, 'editor');
});

test('a recording that gives no draft says why in plain words; the list stays as it was, and the next press works', async t => {
  const h = desk(t), id = saved(h, { idea: true }), file = path.join(h.dir, `${REC}.timeline.jsonl`), good = lines(REC, SHOWN), words = AUTO_REFUSED_COPY.recording;
  const cases = {
    corrupt: [422, () => fs.writeFileSync(file, `${[good[0], '{"half', ...good.slice(1)].join('\n')}\n`), words.corrupt],
    'too-large': [413, () => fs.truncateSync(file, MAX_TIMELINE_READ_BYTES + 1), words['too-large']],
    'recording-active': [409, () => h.setLive(REC), words['recording-active']],
    'cut off': [409, () => fs.writeFileSync(file, `${good.slice(0, -1).join('\n')}\n`), words['recording-active']],
    empty: [409, () => fs.writeFileSync(file, `${[good[0], good.at(-1)].join('\n')}\n`), words['no-safe-steps']],
    gone: [404, () => fs.rmSync(file), words['not-found']],
  };
  for (const [name, [status, spoil, said]] of Object.entries(cases)) {
    h.setLive(null); h.record(REC, SHOWN); await h.open();
    const before = { ...h.ui() };
    spoil();
    h.of(`${REC} card-b1`, 'procedure-recording-convert').press();
    await until(() => !h.ui().autoBusy, name);
    const { autoNote, autoBusy, ...after } = h.ui();
    assert.deepEqual([autoNote.text, autoNote.detail], [said, ''], name);
    const note = h.of(`${REC} card-b1`, 'procedure-auto-note');
    assert.deepEqual([note.textContent, note.getAttribute('role'), h.all('procedure-auto-note').length, h.place()], [said, 'alert', 1, 'procedure-recording-convert'], `${name}: under that card, with the button still in hand`);
    assert.doesNotMatch(note.textContent, /[{}"]|\d{3}/, 'no code of the bridge');
    assert.deepEqual(after, { ...before, errorDetail: '' }, `${name}: the rows, the runs and the recordings stand (${status})`);
    assert.ok(h.of(id, 'procedure-suggestion'));
  }
  // Something without words of its own: said in general, with what it was behind '기술 정보'.
  h.record(REC, SHOWN); await h.open();
  h.fail = (method, at) => (at.endsWith('/from-recording') ? new Error('연결이 끊김') : null);
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await until(() => !h.ui().autoBusy, 'answered');
  assert.deepEqual([h.ui().autoNote.text, h.one('procedure-error-detail').textContent.includes('연결이 끊김')], [AUTO_COPY.recordingConvertFailed, true]);
  h.fail = () => null;
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await until(() => h.ui().mode === 'editor', 'and then it works');
  assert.equal(h.ui().autoNote, undefined);
});

test('the bridge\'s own words for a refusal are all known, and the request carries them only for a recording and an offer', async t => {
  const routes = fs.readFileSync(new URL('../helper/egdesk-browser-procedure-http.mjs', import.meta.url), 'utf8');
  for (const [status, word] of [[413, 'too-large'], [422, 'corrupt'], [409, 'recording-active']]) {
    assert.ok(routes.includes(word), word);
    assert.deepEqual(ProcedureView.procedureRecordingRefusal({ status, message: 'x', answer: { status: word } }), { text: AUTO_REFUSED_COPY.recording[word], detail: '' });
  }
  for (const reason of ['no-safe-steps', 'no-safe-start-url']) assert.equal(ProcedureView.procedureRecordingRefusal({ status: 409, answer: { status: 'empty', reason } }).text, AUTO_REFUSED_COPY.recording[reason]);
  assert.deepEqual([413, 422].map(status => ProcedureView.procedureRecordingRefusal({ status }).text), ['too-large', 'corrupt'].map(word => AUTO_REFUSED_COPY.recording[word]), 'without a body the number says it');
  for (const odd of [null, undefined, {}, { status: 409 }, { answer: { status: 'constructor' } }, { status: 500, answer: { status: 'error' } }]) assert.equal(ProcedureView.procedureRecordingRefusal(odd).text, AUTO_COPY.recordingConvertFailed);
  const h = desk(t);
  await h.open();
  assert.equal(PARTS.request.match(/error\.answer/g).length, 1);
  const carried = new RegExp(/if \(\/(.+)\/\.test\(path\)\) error\.answer = /.exec(PARTS.request)[1]);
  for (const path of ['/v1/procedures/from-recording', '/v1/procedures/proc-0123456789ab/suggestion/accept', '/v1/procedures/proc-0123456789ab/suggestion/dismiss']) assert.match(path, carried);
  for (const path of ['/chat/send', '/v1/procedures', '/v1/procedures/proc-0123456789ab', '/v1/procedures/proc-0123456789ab/stale/clear', '/v1/procedures/a/b/suggestion/accept', '/x/v1/procedures/from-recording']) assert.doesNotMatch(path, carried);
});

test('an answer that comes when the list is gone opens and changes nothing', async t => {
  const h = desk(t), id = saved(h, { idea: true });
  h.record(REC, SHOWN);
  const held = async (testid, own, leave) => {
    await h.open();
    let release; const wait = new Promise(resolve => { release = resolve; });
    h.fail = async method => { if (method === 'POST') await wait; return null; };
    h.of(own, testid).press(); await settle();
    await leave(); const ui = h.ui(); release(); await new Promise(resolve => setTimeout(resolve, 30)); h.fail = () => null;
    return [ui, h.ui()];
  };
  const CONVERT = ['procedure-recording-convert', `${REC} card-b1`];
  assert.deepEqual(await held(...CONVERT, () => h.one('procedure-close').press()), [null, null], 'closed: it does not come back');
  let [before, after] = await held(...CONVERT, async () => { h.of(id, 'procedure-run').press(); await until(() => h.ui().mode === 'run', 'a run form'); });
  assert.equal(before, after, 'something else was opened: it stays');
  [, after] = await held(...CONVERT, () => h.bridge.procedureOpenList().then(h.read));
  assert.deepEqual([after.mode, after.autoBusy], ['list', undefined], 'opened again: the new list does not wait for the old press');
  // Something pressed in the same list does not lose the answer, nor leave the list waiting for ever.
  [, after] = await held('procedure-suggestion-dismiss', id, () => h.of(id, 'procedure-delete').press());
  assert.deepEqual([after.confirmDeleteId, after.autoBusy, h.of(id, 'procedure-suggestion')], [id, null, null]);
  // Switched off meanwhile: no editor, and the list is the plain one.
  [, after] = await held(...CONVERT, () => h.turn(false));
  assert.deepEqual([after.mode, after.autoBusy, h.all('procedure-recordings-title').length, h.all('procedure-stats').length], ['list', undefined, 0, 0]);
});

// ---- what comes in another order than it was pressed ----

test('an offer is answered as the person read it: when another one took its place, that one is shown and nothing is changed', async t => {
  const h = desk(t), id = saved(h, { idea: true });
  for (const act of ['accept', 'dismiss']) {
    await h.open();
    const read = h.service.getAutoMeta(id).suggestion.id, next = act === 'accept' ? offer(h, id, ['조회']) : null;
    if (!next) { h.service.dismissSuggestion(id); offer(h, id, ['주문', '조회']); }
    const now = h.service.getAutoMeta(id).suggestion.id;
    h.of(id, `procedure-suggestion-${act}`).press(); await until(() => !h.ui().autoBusy, 'answered');
    assert.deepEqual(h.calls, [['POST', `/v1/procedures/${id}/suggestion/${act}`, { suggestionId: read }], ['GET', '/v1/procedures']]);
    assert.deepEqual([h.service.get(id).steps.length, h.service.get(id).revision ?? 1, h.service.getAutoMeta(id).suggestion.id], [3, 1, now], `${act}: neither the procedure nor the new offer is touched`);
    assert.match(h.of(id, 'procedure-suggestion').textContent, act === 'accept' ? /3단계 -> 1단계/ : /3단계 -> 2단계/, 'the one that waits now');
    assert.deepEqual([h.of(id, 'procedure-auto-note').textContent, h.place(), h.ui().rows[0].suggestion.id], [AUTO_REFUSED_COPY.suggestionChanged, `procedure-suggestion-${act}`, now]);
  }
  // The list cannot be read again: the old offer goes, and the words do not point to a new one that is not there.
  const old = h.service.getAutoMeta(id).suggestion.id; let read = 0;
  h.fail = (method, at) => (method === 'GET' && at === '/v1/procedures' && read++ ? new Error('x') : null);
  await h.open(); h.service.dismissSuggestion(id); assert.notEqual(offer(h, id, ['주문', '조회']), old);
  h.of(id, 'procedure-suggestion-accept').press(); await until(() => !h.ui().autoBusy, 'answered');
  assert.deepEqual([h.of(id, 'procedure-suggestion'), h.of(id, 'procedure-auto-note').textContent], [null, AUTO_REFUSED_COPY.suggestionChangedUnread]);
  h.fail = () => null;
  await h.open(); h.of(id, 'procedure-suggestion-accept').press(); await until(() => !h.ui().autoBusy, 'answered');
  assert.deepEqual([h.service.get(id).steps.length, h.service.get(id).revision], [2, 2], 'read and pressed again it is done');
});

test('an editor that was still to open does not come over an offer that was pressed after it', async t => {
  const h = desk(t), id = saved(h, { idea: true });
  await h.open();
  const release = hold(h, 'GET', id, 'late');
  h.of(id, 'procedure-edit').press(); await until(() => h.held, 'the old version is on its way');
  h.of(id, 'procedure-suggestion-accept').press(); await until(() => h.ui().autoNote, 'done');
  await release();
  assert.deepEqual([h.ui().mode, h.of(id, 'procedure-auto-note').textContent, h.service.get(id).steps.length], ['list', AUTO_COPY.suggestionAccepted, 2]);
});

test('"편집" and "실행" pressed while an offer is being applied open the new version; saved under another name it keeps the new steps', async t => {
  for (const [testid, mode] of [['procedure-edit', 'editor'], ['procedure-run', 'run']]) {
    const h = desk(t), id = saved(h, { idea: true });
    await h.open();
    const release = hold(h, 'POST', '/suggestion/accept');
    h.of(id, 'procedure-suggestion-accept').press(); await until(() => h.held, 'on its way');
    h.of(id, testid).press(); await pause();
    assert.deepEqual([h.ui().mode, h.calls.length], ['list', 1], 'it waits for the change');
    await release(); await until(() => h.ui().mode === mode, 'and opens after it');
    assert.equal(h.ui().procedure.steps.length, 2);
    if (mode === 'run') continue;
    h.one('procedure-name').fire('input', { target: { value: '새 이름' } });
    h.one('procedure-save').press(); await until(() => h.ui().mode === 'list' && !h.ui().loading, 'saved');
    assert.deepEqual([h.service.get(id).name, h.service.get(id).steps.length, h.service.get(id).revision], ['새 이름', 2, 2]);
  }
});

test('closed and opened again while an offer is being applied: its buttons wait, and the list is read again when it is over', async t => {
  const h = desk(t), id = saved(h, { idea: true }), other = saved(h, { name: '송장 입력', idea: true });
  await h.open();
  let release = hold(h, 'POST', '/suggestion/accept');
  h.of(id, 'procedure-suggestion-accept').press(); await until(() => h.held, 'on its way');
  h.one('procedure-close').press(); await h.bridge.procedureOpenList(); await h.read(); h.calls.length = 0;
  assert.match(h.of(id, 'procedure-row').textContent, /3단계/, 'not done yet');
  h.of(id, 'procedure-suggestion-dismiss').press(); await pause();
  assert.deepEqual([h.calls, h.of(id, 'procedure-suggestion-dismiss').getAttribute('aria-disabled'), h.of(other, 'procedure-suggestion-dismiss').getAttribute('aria-disabled')], [[], 'true', null], 'nothing else is asked of that one; the other is free');
  await release(); await until(() => h.ui().autoNote, 'over');
  assert.deepEqual([h.calls, h.of(id, 'procedure-suggestion'), h.of(id, 'procedure-auto-note').textContent], [[['GET', '/v1/procedures']], null, AUTO_COPY.suggestionAccepted]);
  assert.match(h.of(id, 'procedure-row').textContent, /2단계/);
  // Opened again just before it is over: what was read before that is not shown.
  await h.open(); h.held = 0;
  release = hold(h, 'POST', '/suggestion/accept'); h.of(other, 'procedure-suggestion-accept').press(); await until(() => h.held, 'on its way');
  h.one('procedure-close').press();
  h.held = 0; const slow = hold(h, 'GET', '/v1/procedures', 'late'), opened = h.bridge.procedureOpenList(); await until(() => h.held, 'read, and on its way');
  await release(); await slow(); await opened; await h.read();
  assert.match(h.of(other, 'procedure-row').textContent, /2단계/);
  assert.equal(h.of(other, 'procedure-suggestion'), null);
});

test('a later press is not undone by an earlier one: an editor stays when a recording\'s draft or a delete is answered late', async t => {
  const h = desk(t), id = saved(h), gone = saved(h, { name: '송장 입력' });
  h.record(REC, SHOWN); await h.open();
  // The recording is pressed first, "편집" after it, and the recording is answered first.
  const convert = hold(h, 'POST', '/from-recording'), load = hold(h, 'GET', id);
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await settle();
  h.of(id, 'procedure-edit').press(); await settle();
  assert.equal(h.all('procedure-recording-convert')[0].getAttribute('aria-disabled'), null, 'nothing waits for it any more');
  await convert(); assert.equal(h.ui().mode, 'list');
  await load(); await until(() => h.ui().mode === 'editor', 'what was pressed last');
  assert.deepEqual([h.ui().isNew, h.ui().procedure.id], [false, id]);
  // A delete that is answered when a draft is already being worked on.
  await h.open(); h.held = 0;
  const remove = hold(h, 'DELETE', gone);
  h.of(gone, 'procedure-delete').press(); const yes = h.of(gone, 'procedure-delete-yes'); yes.press(); await until(() => h.held, 'on its way'); h.of(gone, 'procedure-delete-yes').press();
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await until(() => h.ui().mode === 'editor', 'the draft');
  typeIn(h.one('procedure-name'), '쓰던 초안');
  await remove();
  assert.deepEqual([h.ui().mode, h.one('procedure-name').value, h.ui().procedure.name, h.service.get(gone), h.calls.filter(([method]) => method === 'DELETE').length], ['editor', '쓰던 초안', '쓰던 초안', null, 1]);
});

test('a delete keeps the list in place, says when it was not done, and the count behind the menu goes along', async t => {
  const h = desk(t), id = saved(h), other = saved(h, { name: '송장 입력', idea: true });
  await h.open(); assert.equal(h.count(), 2);
  h.fail = method => (method === 'DELETE' ? new Error('x') : null);
  h.of(id, 'procedure-delete').press(); h.of(id, 'procedure-delete-yes').press(); await until(() => h.ui().error, 'refused');
  assert.deepEqual([h.panel().querySelector('.egd-proc-error').children[0].textContent, h.ui().confirmDeleteId, h.all('procedure-row').length], [COPY.deleteFailed, '', 2]);
  h.fail = () => null; h.calls.length = 0; h.panel().scrollTop = 30;
  h.of(id, 'procedure-delete').press(); h.of(id, 'procedure-delete-yes').press(); await until(() => h.ui().rows.length === 1, 'gone');
  assert.deepEqual([h.calls, h.panel().scrollTop, h.count()], [[['DELETE', `/v1/procedures/${id}`], ['GET', '/v1/procedures']], 30, 1]);
  h.service.remove(other); // in another window
  h.of(other, 'procedure-suggestion-dismiss').press(); await until(() => !h.ui().autoBusy, 'answered');
  assert.deepEqual([h.all('procedure-auto-note').map(node => node.textContent), h.count()], [[AUTO_REFUSED_COPY.procedureGone], 0]);
});

// ---- the draft while it is being saved, and while it is typed ----

test('while a draft is being saved nothing in it changes; refused, it is there as it was sent and can be worked on and saved again', async t => {
  const h = desk(t);
  h.record(REC, SHOWN); await h.open();
  h.connect({ browserProcedures: true, browserProcedureAuto: true, procedureByTalk: true });
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await until(() => h.ui().mode === 'editor', 'a draft');
  const name = value => h.one('procedure-name').fire('input', { target: { value } });
  name('가');
  let release = hold(h, 'POST', '/v1/procedures'); const save = h.one('procedure-save');
  save.press(); await until(() => h.held, 'on its way');
  assert.deepEqual([h.one('procedure-saving').textContent, h.one('procedure-save').getAttribute('aria-disabled'), h.place()], [AUTO_DRAFT_COPY.saving, 'true', 'procedure-save']);
  h.one('procedure-advanced').press(); // the steps may be looked at meanwhile
  const steps = h.all('procedure-step'), locked = [...h.all('procedure-up'), ...h.all('procedure-down'), ...h.all('procedure-step-delete'), ...h.all('procedure-confirm')];
  assert.deepEqual([steps.length, h.one('procedure-name').getAttribute('readonly'), h.all('procedure-default').map(node => node.getAttribute('readonly')), locked.every(node => node.getAttribute('disabled') === 'true'), locked.length > 8], [3, 'true', ['true'], true, true]);
  name('나'); h.all('procedure-step-delete')[0].fire('click'); h.all('procedure-confirm')[0].fire('change'); h.one('procedure-save').press();
  h.bridge.procedureEdit({ ...h.ui().procedure, name: '다' }, []);
  assert.deepEqual([h.ui().procedure.name, h.ui().procedure.steps.length, h.calls.filter(([method, at]) => method === 'POST' && at === '/v1/procedures').length], ['가', 3, 1], 'also when something reaches past the lock');
  await release(new Error('x')); await until(() => h.ui().error, 'refused');
  assert.deepEqual([h.ui().busy, h.ui().saving, h.ui().procedure.name, h.all('procedure-step').length, h.one('procedure-name').getAttribute('readonly'), h.one('procedure-save').getAttribute('disabled'), h.all('procedure-saving').length], [false, null, '가', 3, null, null, 0]);
  name('나'); assert.equal(h.panel().querySelectorAll('.egd-proc-error').length, 0, 'typing on, the old refusal is gone');
  h.one('procedure-step-delete', h.all('procedure-step')[2]).press();
  h.one('procedure-save').press(); await until(() => h.ui().mode === 'list' && !h.ui().loading, 'saved');
  assert.deepEqual(h.service.list().map(({ name: saved, stepCount }) => [saved, stepCount]), [['나', 2]]);
});

test('left while it is being saved, a procedure\'s editor does not come back, and the list is read again when the save is over', async t => {
  const h = desk(t), id = saved(h);
  for (const [name, refuse] of [['새 이름', false], ['더 새 이름', true]]) {
    await h.open();
    h.of(id, 'procedure-edit').press(); await until(() => h.ui().mode === 'editor', 'the editor');
    h.one('procedure-name').fire('input', { target: { value: name } });
    h.held = 0; const release = hold(h, 'PUT', id);
    h.one('procedure-save').press(); await until(() => h.held, 'on its way');
    h.one('procedure-cancel').press(); await until(() => h.ui().mode === 'list' && !h.ui().loading, 'the list');
    assert.equal(h.ui().rows[0].name, refuse ? '새 이름' : '주문 조회');
    if (refuse) h.late = method => (method === 'PUT' ? new Error('x') : null);
    await release(); h.late = () => null;
    assert.deepEqual([h.ui().mode, h.ui().rows[0].name, h.ui().error], ['list', name, refuse ? COPY.saveFailed : '']);
  }
});

test('typing in a draft: the same field stays under the hand whatever else is drawn, also in the middle of a syllable', async t => {
  const h = desk(t);
  h.record(REC, SHOWN); await h.open();
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await until(() => h.ui().mode === 'editor', 'a draft');
  const field = h.one('procedure-name'); assert.ok(h.document.activeElement === field);
  const type = value => typeIn(field, value);
  type('주'); h.renderProcedurePanel(); type('주문'); h.renderProcedurePanel(); h.renderProcedurePanel();
  assert.deepEqual([h.one('procedure-name') === field, h.document.activeElement === field, h.ui().procedure.name], [true, true, '주문']);
  type(''); h.renderProcedurePanel(); assert.deepEqual([h.panel().querySelector('.egd-proc-messages').textContent, h.one('procedure-save').getAttribute('disabled')], [COPY.msgNameEmpty, 'true']);
  // Turned off while a syllable is being put together: the panel waits for it, then stands there without what the switch had added, with the same words and the same place in them.
  type('주무'); h.panel().fire('compositionstart'); h.turn(false);
  assert.ok(h.one('procedure-name') === field, 'not cut');
  h.panel().fire('compositionend'); type('주문'); field.setSelectionRange(1, 2); await pause(5);
  const now = h.one('procedure-name');
  assert.deepEqual([now === field, now.value, h.document.activeElement === now, now.selectionStart, now.selectionEnd, h.all('procedure-recording-notices').length, h.all('procedure-step').length], [false, '주문', true, 1, 2, 0, 3]);
  // With the switch off typing is as it always was.
  assert.equal(now.fire('input', { target: { value: '주문 조회' } }), undefined); assert.equal(h.ui().procedure.name, '주문 조회');
});

// ---- the switch, turned while the panel is open ----

test('turned off after a press nothing more is asked; turned on again the list is read anew and nothing old comes back', async t => {
  const h = desk(t), id = saved(h, { idea: true });
  h.record(REC, SHOWN); await h.open();
  const release = hold(h, 'POST', '/suggestion/dismiss');
  h.of(id, 'procedure-suggestion-dismiss').press(); await until(() => h.held, 'on its way');
  h.turn(false); await release();
  assert.deepEqual([h.calls.length, h.ui().mode, h.all('procedure-row').length, h.all('procedure-suggestion').length, h.all('procedure-recordings-title').length], [1, 'list', 1, 0, 0]);
  assert.deepEqual(['autoBusy', 'autoNote', 'recordings'].filter(key => key in h.ui()), []);
  offer(Object.assign(h, { on: true }), id, ['조회']); h.turn(true); // (made while it was off, as a bridge that restarted would)
  assert.equal(h.all('procedure-suggestion').length, 0, 'what the list knew before is not shown again');
  await h.read();
  assert.match(h.of(id, 'procedure-suggestion').textContent, /3단계 -> 1단계/);
  assert.deepEqual(h.calls.slice(1), [['GET', '/v1/procedures'], ['GET', '/v1/procedures/runs?days=14'], ['GET', '/v1/procedures/recordings?limit=20']]);
  // A recording being turned into a draft: off and on again its answer opens nothing.
  h.held = 0; const convert = hold(h, 'POST', '/from-recording');
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await until(() => h.held, 'on its way');
  h.turn(false); h.turn(true); await convert(); await h.read();
  assert.deepEqual([h.ui().mode, h.ui().autoBusy], ['list', undefined]);
  // What only the switch could say goes with it.
  h.service.remove(id); h.of(id, 'procedure-suggestion-accept').press(); await until(() => h.all('procedure-auto-note').length, 'gone');
  h.turn(false); assert.equal(h.panel().textContent.includes(AUTO_REFUSED_COPY.procedureGone), false);
  // Turned off while the list is still being read: it is read the plain way and does not wait for ever.
  h.turn(true); await h.read(); const slow = hold(h, 'GET', '/v1/procedures'); void h.bridge.procedureOpenList(); await settle();
  h.turn(false); await slow(); await until(() => !h.ui().loading, 'read');
  assert.equal(h.ui().mode, 'list');
});

test('a draft and its save outlive the switch', async t => {
  const h = desk(t);
  h.record(REC, SHOWN); await h.open();
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await until(() => h.ui().mode === 'editor', 'a draft');
  h.one('procedure-name').fire('input', { target: { value: '쓰던 초안' } });
  h.turn(false); assert.deepEqual([h.ui().procedure.name, h.all('procedure-recording-notices').length], ['쓰던 초안', 0]);
  h.turn(true); assert.deepEqual([h.one('procedure-name').value, h.all('procedure-recording-notices').length], ['쓰던 초안', 1]);
  const release = hold(h, 'POST', '/v1/procedures');
  h.one('procedure-save').press(); await until(() => h.held, 'on its way');
  h.turn(false); assert.equal(h.one('procedure-name').getAttribute('readonly'), 'true', 'still what was sent');
  await release(); await until(() => h.ui().mode === 'list' && !h.ui().loading, 'saved');
  assert.deepEqual(h.service.list().map(({ name }) => name), ['쓰던 초안']);
});

// ---- telling things apart ----

test('two cards of one recording are told apart, also by ear; that a person has steps to do is said once for the recording, not on a card that has none', async t => {
  const h = desk(t);
  h.record(REC, SHOWN); h.label(REC, '주문 시연');
  h.record(OTHER, [['card-b1', `${HOST}/orders`, [SECRET('비밀번호'), PRESS('조회')]]], { from: 3_600_000 }); h.label(OTHER, '로그인 시연');
  await h.open();
  const labels = h.all('procedure-recording-convert').map(node => node.getAttribute('aria-label'));
  assert.equal(new Set(labels).size, 3);
  assert.match(labels[1], /^절차 초안 만들기: 주문 시연, 카드 1, 127\.0\.0\.1:8770, 3단계, /); assert.match(labels[2], /^절차 초안 만들기: 주문 시연, 카드 2, 127\.0\.0\.1:8771, 1단계, /);
  const rows = h.all('procedure-recording-row').map(row => row.textContent);
  assert.deepEqual(rows.map(text => text.includes(AUTO_REFUSED_COPY.recordingHasPerson)), [true, false, false], 'a recording with one card says it there');
  assert.deepEqual(h.all('procedure-recording-person').map(node => node.textContent), [AUTO_DRAFT_COPY.recordingHasPersonSomewhere('주문 시연')]);
  h.of(`${REC} card-b2`, 'procedure-recording-convert').press(); await until(() => h.ui().mode === 'editor', 'a draft');
  assert.equal(h.all('procedure-recording-notices').length, 0, 'the second card has none');
  const row = { recordingId: REC, title: '시연', site: 'a.example', cardId: 'x', stepsText: '2단계', timeText: '오늘 10:15', hasSensitiveSteps: false };
  assert.deepEqual(ProcedureView.procedureRecordingRowsNamed([row, { ...row, recordingId: OTHER }]).map(one => one.spokenName), ['시연, a.example, 2단계, 오늘 10:15', '시연, a.example, 2단계, 오늘 10:15, 같은 이름 중 2번째']);
  assert.deepEqual(ProcedureView.procedureRecordingRowsNamed(null), []);
});

test('a draft says which steps the person does and which a run asks about, without opening the step list, and as the draft stands now', async t => {
  const h = desk(t);
  h.record(REC, [['card-b1', `${HOST}/orders`, [FIELD('주문번호'), SECRET('비밀번호'), PRESS('로그인'), PRESS('조회'), PRESS('결제')]]]);
  await h.open();
  h.connect({ browserProcedures: true, browserProcedureAuto: true, procedureByTalk: true });
  h.of(`${REC} card-b1`, 'procedure-recording-convert').press(); await until(() => h.ui().mode === 'editor', 'a draft');
  const said = () => h.all('procedure-recording-notices').flatMap(box => box.children.map(node => node.textContent));
  assert.deepEqual([h.all('procedure-step').length, said()], [0, ['직접 해야 하는 단계 2개: 2번째 ‘비밀번호’, 3번째 ‘로그인’', '실행 때 확인할 단계 1개: 5번째 ‘결제’']]);
  h.one('procedure-advanced').press();
  const steps = h.all('procedure-step');
  assert.deepEqual(steps.map(step => h.all('procedure-step-person', step).length), [0, 0, 1, 0, 0], 'a press left to the person says so; a field already does');
  assert.equal(h.one('procedure-step-person').textContent, COPY.personStep);
  h.one('procedure-step-delete', steps[1]).press();
  assert.deepEqual(said(), ['직접 해야 하는 단계 1개: 2번째 ‘로그인’', '실행 때 확인할 단계 1개: 4번째 ‘결제’']);
  h.one('procedure-confirm', h.all('procedure-step')[3]).fire('change'); h.one('procedure-step-delete', h.all('procedure-step')[1]).press();
  assert.deepEqual(said(), []);
  // What the conversion left out or guessed is not undone by an edit; many steps are counted, the first ones placed.
  const many = { name: 'x', start: { url: HOST }, params: [], steps: Array.from({ length: 7 }, (_, index) => ({ ...step(`s${index + 1}`, index ? '가'.repeat(50) : ''), person: true })) };
  const { notices } = ProcedureView.procedureAutoDraftModel(many, { isNew: true, recordingStats: { personSteps: 1, skippedOpaqueEvents: 2, startUrlInferredFromOrigin: true } });
  assert.equal(notices.length, 3); assert.match(notices[0], /^직접 해야 하는 단계 7개: 1번째, 2번째 ‘가{40}…’, .* 외 2개$/);
  assert.deepEqual(notices.slice(1), [AUTO_COPY.recordingOpaqueNote(2), AUTO_COPY.recordingOriginNote]);
  assert.deepEqual(ProcedureView.procedureAutoDraftModel(many, { isNew: false }).notices, []);
});

test('with no saved procedure the menus still lead to the list, where the recordings are; off, they do not', () => {
  for (const part of [between("onDesk ? item('최소화', 'chat-minimize'", '    ];\n'), between("testid: 'placement-chat-board',", '    ].filter(Boolean);')]) {
    const condition = /(?:^|\n)\s+((?:state\.)?codex\.proceduresUi === true && \(.*?\)) \?/.exec(part)?.[1];
    assert.ok(condition, 'the condition of the menu row');
    const shows = (count, codex) => new Function('state', 'codex', 'quietEmptyProcedureCount', `return ${condition};`)({ codex }, codex, count);
    assert.deepEqual([null, 0, 2].map(count => shows(count, { proceduresUi: true })), [true, false, true]);
    assert.deepEqual([null, 0, 2].map(count => shows(count, { proceduresUi: true, procedureAutoUi: true })), [true, true, true]);
    assert.equal(shows(0, { procedureAutoUi: true }), false);
  }
});

// ---- the task in Chat ----

test('Chat: a task that ran from a saved procedure says so under its summary; any other, and with the switch off, is as before', () => {
  const taken = (codex, steps) => {
    const document = page(), target = document.createElement('div');
    new Function('document', 'codex', 'steps', 'BrowserStepsView', 'ProcedureView', 'ChatState', 'thread', 'roomRuns', 'roomEngine', 'codexBridge', 'deskIcon', 'target', `${PARTS.el}\n${PARTS.steps}\nappendBrowserSteps(target);`)(
      document, { browserStepsUi: true, proceduresUi: true, browserSteps: steps, ...codex }, steps, BrowserStepsView, ProcedureView, { clientThreadBinding: thread => thread.id }, { id: 'dm' }, [], { engineId: 'codex' }, {}, () => null, target);
    return target;
  };
  const step = (seq, more = {}) => ({ clientThreadId: 'dm', taskId: 'task-1', cardId: 'card-1', seq, op: 'click', target: '조회', ok: true, ms: 300, by: 'decision', ts: 1000 + seq, ...more });
  const saved = { via: 'procedure', procedureId: 'proc-0123456789ab', procedureName: '배송 <b>조회</b>' }, steps = [step(1, saved), step(2, saved)].map(one => BrowserStepsView.normalizeBrowserStep(one));
  const on = taken({ procedureAutoUi: true }, steps), badge = on.querySelector('[data-testid="chat-browser-steps-procedure-badge"]');
  assert.equal(badge.textContent, '기억한 절차로 진행');
  assert.deepEqual([badge.parentNode.className, badge.parentNode.textContent, badge.parentNode.children[1].getAttribute('title')], ['egd-proc-auto-run', '기억한 절차로 진행 배송 조회', '배송 조회']);
  assert.deepEqual(on.children[0].children.map(node => node.className), ['egd-codex-browser-steps-head', 'egd-proc-auto-run', 'egd-codex-browser-steps-list']);
  const plain = steps.map(({ via, procedureId, procedureName, ...rest }) => rest), before = taken({}, plain).outline();
  assert.deepEqual(taken({ procedureAutoUi: true }, plain).outline(), before, 'steps the Agent chose itself');
  for (const codex of [{}, { procedureAutoUi: false }]) assert.deepEqual(taken(codex, steps).outline(), before, 'off');
});

// ---- words, and the look ----

test('names go in as text, whatever they hold', async t => {
  const h = desk(t), markup = '<img src=x onerror=alert(1)>';
  const { procedure } = h.service.save(raw(undefined, markup)); // written as markup it would run; the page here fails on any markup
  h.record(REC, SHOWN); h.label(REC, `시연 ${markup}`);
  await h.open();
  assert.equal(h.of(procedure.id, 'procedure-row').querySelector('.egd-proc-row-name').textContent, h.service.get(procedure.id).name);
  assert.equal(h.panel().querySelectorAll('img').length, 0);
  for (const part of ADDED) assert.doesNotMatch(part, /innerHTML|outerHTML|insertAdjacentHTML|DOMParser|createContextualFragment/);
  for (const part of ADDED) assert.doesNotMatch(part.replace(/^\s*\/\/.*$/gm, ''), /[가-힣]/, 'every word a person reads is in the view modules');
  const said = [AUTO_REFUSED_COPY.recording, AUTO_REFUSED_COPY, AUTO_DRAFT_COPY].flatMap(copy => Object.values(copy)).filter(value => typeof value !== 'object').map(value => (typeof value === 'function' ? value(2, '이름') : value));
  for (const text of said) assert.doesNotMatch(text, /[\u2013\u2014]|\p{Extended_Pictographic}/u);
});

test('the look: one block of its own, only in the approved look, with the approved colours, and readable in both', () => {
  const BEGIN = '/* EGD-DESIGN-V9-BOARDMULTICOLLAB-END */\n\n/* EGD-DESIGN-V9-PROCEDUREAUTO-BEGIN */\n', END = '\n/* EGD-DESIGN-V9-PROCEDUREAUTO-END */\n', begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.ok(begin > 0 && end > begin && css.split('PROCEDUREAUTO').length === 3, 'once, right after the block before it');
  assert.match(css.slice(end + END.length), /^(?:\n\/\* (EGD-DESIGN-V9-\w+(?:-\w+)*)-BEGIN \*\/\n[\s\S]*?\n\/\* \1-END \*\/\n)*\n\/\* ==== EGD-DESIGN-VIRTUAL-END ==== \*\/\s*$/, 'only named blocks may follow');
  const block = css.slice(begin + BEGIN.length, end), rules = readCssRules(block);
  assert.ok(rules.length > 8);
  for (const { selectors } of rules) for (const selector of selectors) assert.match(selector, /^:root\.egd-design-virtual \.egd-proc-(?:stats|stale-badge|auto-|btn\[aria-disabled="true"\]:not\(:focus-visible\)$|input\[readonly\]$)/);
  assert.doesNotMatch(block, /:has\(|!important|backdrop-filter|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|[\u2013\u2014]/i);
  for (const [, name] of block.matchAll(/var\((--[\w-]+)/g)) assert.ok(css.slice(0, begin).includes(`${name}:`), `${name} is one of the approved`);
  const drawn = [PARTS.panel, PARTS.steps].join('\n');
  for (const [, name] of block.matchAll(/\.(egd-proc-[\w-]+)/g)) assert.ok(drawn.includes(name), `${name} is drawn`);
  const well = readCssRules(css).filter(rule => !rule.media.length && rule.selectors.includes(':root.egd-design-virtual')).flatMap(rule => rule.declarations).filter(([name]) => name === '--egdv-well');
  assert.equal(well.length, 1);
  for (const scheme of ['light', 'dark']) {
    const props = { ...readRootProperties(css, { scheme }), ...Object.fromEntries(well) }, colour = name => resolveColor(`var(${name})`, props);
    for (const [words, ground] of [['--egd-warning-ink', '--egd-surface-elevated'], ['--egd-on-surface', '--egdv-well'], ['--egd-on-surface', '--egd-primary-container'], ['--egd-on-surface-variant', '--egd-surface-elevated'], ['--egd-on-primary', '--egd-primary']]) {
      assert.ok(contrastRatio(colour(words), colour(ground)) >= 4.5, `${scheme}: ${words} on ${ground}`);
    }
  }
});

test('the surface still parses', () => { assert.doesNotThrow(() => new Function(source)); });
