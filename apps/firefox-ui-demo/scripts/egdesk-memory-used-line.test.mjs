// Under an answer, in words: what it was given from ('기억 2개와 파일 1개를 보고 답했습니다'); the press unfolds which ones, when each was said and which file it is
// (flag EGDESK_MEMORY_USED_FACTS, capability memoryUsedFacts, default off: the older mark and the older line stay as they were). No window, no bridge, no model; made-up sentences.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../overlay/resources/EGDeskMemoryUsed.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const js = read('overlay/JS/eg-desk-surface.uc.js'), css = read('overlay/CSS/eg-desk-surface.uc.css');
const JS_BEGIN = '  // EGD-DESIGN-V9-MEMUSED-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-MEMUSED-JS-END\n';
const section = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END) + JS_END.length);
const wait = () => new Promise(resolve => setImmediate(resolve));

const DAY = 86400000, NOW = new Date(2026, 11, 25, 15, 0).getTime();
const item = (id, title, source) => ({ id, time: '현재', title, ...(source ? { source } : {}) });
const fact = id => item(`ontology:${id}`, `${id} · 사실`, `ontology/facts/${id}.md`);
const row = (items, detail = {}) => ({ id: 'decision-context-x', kind: 'decisionContext', status: 'completed', detail: { attached: true, mode: 'on', items, ...detail } });
const run = (n, activities, extra = {}) => ({ answerId: `a${n}`, runId: `r${n}`, conversationId: 'conv', cwdPublic: '/work', activities, ...extra });
const logRow = (id, at, extra = {}) => ({ changeId: `c-${id}`, at: new Date(at).toISOString(), kind: 'fact_note', provenance: { auto: true, turn: { conversationId: 'conv', answerId: 'a0' }, ...extra.provenance }, added: [{ collection: 'nodes', key: id, record: { type: 'fact' } }], ...extra.row });
const GRAPH = { correctedValues: { on: true }, nodes: [
  { id: 'now', type: 'fact', about: 'install', value: '설치비는 48만 원이야' }, { id: 'was', type: 'fact', about: 'install', value: '설치비는 52만 원이야', supersededBy: 'now' },
  { id: 'hand', type: 'fact', about: 'ship', value: '운송비는 10만 원', humanDecision: true }, { id: 'agent', type: 'fact', about: 'ship', value: '배송은 이틀 걸린다' }, { id: 'install', type: 'concept_handle', label: '설치비' }],
membrainLog: [logRow('was', NOW - 7 * DAY), logRow('now', NOW - DAY), logRow('hand', NOW - 2 * DAY, { provenance: { turn: undefined, auto: undefined, humanDecision: true } }), logRow('agent', NOW - 3 * DAY, { provenance: { turn: undefined, source: 'vpc' } })] };

test('the line says in words what the answer was given from, by kind and number; nothing given, nothing said', () => {
  const text = (...lists) => M.usedLineText(M.usedItemsOfRun(run(1, lists.map(list => row(list)))));
  assert.equal(text([fact('a'), fact('b'), item('workspace:견적/견적서.xlsx', '견적/견적서.xlsx')]), '기억 2개와 파일 1개를 보고 답했습니다');
  assert.equal(text([item('said:q1', '이 대화에서 하신 말씀'), fact('a')]), '하신 말씀 1개와 기억 1개를 보고 답했습니다');
  assert.equal(text([item('workspace:a.txt', 'a.txt')]), '파일 1개를 보고 답했습니다');
  assert.equal(text([fact('a'), item('workspace:a.txt', 'a.txt'), item('board:b1', '하늘테크'), item('selected:s1', '공지 화면'), item('elsewhere', 'x')]), '기억 1개, 파일 1개, 보드 1개, 첨부 1개, 자료 1개를 보고 답했습니다');
  // every attached row of the turn counts, the same item once; what was only recorded, or a confirmation, was not given to it
  assert.equal(text([fact('a')], [fact('a'), item('page-7', '정리한 글')]), '기억 1개와 자료 1개를 보고 답했습니다');
  assert.equal(M.usedLineText(M.usedItemsOfRun(run(1, [row([item('page-7', '정리한 글')], { feature: 'turnMemory' })]))), '기억 1개를 보고 답했습니다');
  for (const bad of [run(1, [row([fact('a')], { attached: false })]), run(1, [row([])]), run(1, [{ kind: 'plan' }, null]), {}, null, undefined]) { assert.deepEqual(M.usedItemsOfRun(bad), []); }
  assert.equal(M.usedLineText([]), ''); assert.doesNotMatch(text([fact('a')]), /[\u25C6]/);
});

test('unfolded: the words that were remembered, when they were said, what they were before; a file by its name and folder', () => {
  const items = M.usedItemsOfRun(run(1, [row([fact('now'), fact('hand'), fact('agent'), fact('gone'), item('ontology:install', '설치비', 'ontology/concepts/install.md'), item('workspace:견적/견적서.xlsx', '견적/견적서.xlsx'), item('workspace:메모.txt', '메모.txt'),
    item('board:b1', '하늘테크'), item('selected:s1', '공지 화면'), item('memory-lookup:0', '이 대화에서 허용한 기억')])]));
  const rows = M.usedRows(items, { graph: GRAPH, now: NOW, cwd: '/work' });
  assert.equal(M.usedRows(items, { graph: { ...GRAPH, correctedValues: undefined }, now: NOW, cwd: '/work' })[0].where, '어제 오후 3:00에 하신 말씀', 'the store did not mark the graph (EGDESK_MEMBRAIN_CORRECTED_VALUES off)');
  assert.deepEqual(rows.map(r => [r.what, r.where]), [
    ['설치비는 48만 원이야', '어제 오후 3:00에 하신 말씀 · 전에는: 설치비는 52만 원이야'],
    ['운송비는 10만 원', '12월 23일 오후 3:00에 적으신 기억'],
    ['배송은 이틀 걸린다', '12월 22일 오후 3:00에 적은 기억'],
    ['지금은 기억에 없습니다', ''],
    ['설치비', '기억 지도'],
    ['견적서.xlsx', '파일 · 견적'], ['메모.txt', '파일'], ['하늘테크', '보드'], ['공지 화면', '첨부'], ['이 대화에서 허용한 기억', '기억 근거']]);
  assert.deepEqual(rows[0].open, { type: 'answer', conversationId: 'conv', answerId: 'a0', factId: 'now' }); assert.deepEqual(rows[1].open, { type: 'fact', factId: 'hand' });
  assert.equal(rows[3].open, null); assert.deepEqual(rows[5].open, { type: 'file', path: '/work/견적/견적서.xlsx' });
  // a fact that was given then and corrected since says so; one of today says today
  const since = M.usedRows(M.usedItemsOfRun(run(1, [row([fact('was')])])), { graph: GRAPH, now: NOW - 7 * DAY })[0];
  assert.deepEqual([since.what, since.where], ['설치비는 52만 원이야', '오늘 오후 3:00에 하신 말씀 · 그 뒤에 바뀌었습니다']);
  // before the memory was read nothing is guessed; when it cannot be read the name stays and the row says so
  assert.deepEqual(M.usedRows(items, { now: NOW }).slice(0, 1).map(r => [r.what, r.where, r.open]), [['…', '', null]]);
  assert.deepEqual(M.usedRows(items, { graph: null, now: NOW }).slice(0, 1).map(r => [r.what, r.where]), [['now · 사실', '기억 지도 저장소를 불러오지 못했습니다']]);
  // no folder known, or a path that leaves it: the name only
  assert.equal(M.usedRows(M.usedItemsOfRun(run(1, [row([item('workspace:a.txt', 'a.txt')])])), { graph: GRAPH, now: NOW })[0].open, null);
  assert.equal(M.usedRows([{ id: 'workspace:../a.txt', kind: 'file', title: '../a.txt' }], { graph: GRAPH, now: NOW, cwd: '/work' })[0].open, null);
});

test('what was said in this very conversation is shown from the conversation, by its request or its answer', () => {
  const messages = [{ id: 'u1', role: 'user', requestId: 'q1', content: '설치비는 48만 원이야', createdAt: NOW - 60000 }, { id: 'm1', role: 'assistant', answerId: 'a1', content: '네' }, { id: 'u2', role: 'user', requestId: 'q2', content: '총액은?', createdAt: NOW }];
  const rows = M.usedRows(M.usedItemsOfRun(run(2, [row([item('said:q1', '이 대화에서 하신 말씀'), item('said:a1', '이 대화에서 하신 말씀'), item('said:zz', '이 대화에서 하신 말씀')])])), { graph: null, messages, now: NOW });
  assert.deepEqual(rows.map(r => [r.what, r.where, r.open]), [['설치비는 48만 원이야', '이 대화에서 오늘 오후 2:59에 하신 말씀', { type: 'message', id: 'u1' }], ['설치비는 48만 원이야', '이 대화에서 오늘 오후 2:59에 하신 말씀', { type: 'message', id: 'u1' }], ['이 대화에서 하신 말씀', '', null]]);
});

// a small element: what the section uses of one
class Node {
  constructor(tag, props, children) { this.tag = tag; this.props = props || {}; this.children = []; this.parentNode = null; this.isConnected = true; this.attributes = {}; this.dataset = { ...(this.props.data || {}) }; children.flat().filter(c => c !== null && c !== undefined && c !== false).forEach(c => this.appendChild(c)); }
  appendChild(node) { node?.remove?.(); if (node instanceof Node) node.parentNode = this; this.children.push(node); return node; }
  prepend(node) { node.remove(); node.parentNode = this; this.children.unshift(node); }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null; } }
  replaceWith(node) { const list = this.parentNode.children; node.parentNode = this.parentNode; list[list.indexOf(this)] = node; this.parentNode = null; }
  setAttribute(k, v) { this.attributes[k] = v; this.props[k] = v; }
  get text() { return this.children.map(c => (c instanceof Node ? c.text : String(c))).join(''); }
  all() { return [this, ...this.children.flatMap(c => (c instanceof Node ? c.all() : []))]; }
  id(testid) { return this.all().filter(n => n.dataset.testid === testid); }
}
const el = (tag, props, ...children) => new Node(tag, props, children);
const answer = (n, extra = {}) => ({ id: `m${n}`, role: 'assistant', answerId: `a${n}`, runId: `r${n}`, status: 'complete', conversationId: 'conv', ...extra });
function world({ facts = true, quiet = false, runs = [], graph = GRAPH, type = 'dm', origin = { verified: true, status: 'verified' }, opening = null, gone = false } = {}) {
  const thread = { id: 'room', type, conversationId: 'conv', messages: [{ id: 'u1', role: 'user', status: 'complete' }, answer(1)] };
  const state = { codex: { isSending: false, threads: [thread] } };
  const calls = { graph: 0, answers: [], files: [], web: 0, origins: [], notices: [], shown: [], ontology: 0, scrolled: [], evidence: 0, cleared: 0, asked: 0, takenDown: [] };
  const fileCards = new Map();
  const card = { _ontologyState: {}, _ontologyRender() {} };
  const names = { codexRuns: () => runs, recordChatCard: () => null, recordWindowPlacement: () => null, spawnOntologyMapCard: () => { calls.ontology += 1; return card; }, ontologyRecordLinks: { module: () => ({ recordCardShown: () => true }) },
    persistentEntityGeometry: () => ({}), safeViewportWorldRect: () => ({}), revealOpenCanvasCard: () => {}, document: { querySelectorAll: () => [], getElementById: id => fileCards.get(id) ?? null }, memoryQuiet: () => quiet, revealChatAnswer: source => { calls.answers.push(source); return true; },
    // a web card takes no file of this computer: opened that way it stands there empty
    openChatFileReference: () => { calls.web += 1; return true; }, spawnBrowserCard: () => { calls.web += 1; }, railSearchNsFileFromPath: () => ({ exists: () => !gone }), boardNotice: text => { calls.notices.push(text); }, clearFileOpenNotice: asked => { calls.cleared += 1; calls.takenDown.push(asked); }, fileOpenAsked: () => calls.asked,
    focusCanvasCard: card => { calls.shown.push(card.id); }, transitionFocusForTargetCard: () => false,
    openVerifiedRunFile: async request => { calls.files.push(request); if (opening) return opening(request); const seen = await request.readOrigin(request.target); if (seen?.verified !== true) return { status: 'unavailable' };
      const id = `file-${fileCards.size + 1}`; fileCards.set(id, { id, isConnected: true, dataset: {}, _fileView: { snapshot: () => ({ fileId: 'f1' }) } }); return { status: 'opened', cardId: id }; },
    surfaceZones: { ontology: { spawnOntologyMapCard: { readGraph: async () => { calls.graph += 1; if (graph instanceof Error) throw graph; return graph; } } } } };
  // the screen's own bridge is state.codexBridge (bare codexBridge is not in scope where memUsedMark lives)
  state.codexBridge = {
    canOpenMemoryEvidence: () => false, openMemoryEvidence: () => { calls.evidence += 1; }, readMemoryUsed: () => false,
    readRunOrigin: async (threadId, target) => { calls.origins.push([threadId, target.conversationId, target.runId]); if (origin instanceof Error) throw origin; return origin; },
  };
  const fns = new Function('ChromeUtils', 'TAG', 'state', 'MemoryEvidence', 'getCodexThreadById', 'el', ...Object.keys(names),
    `${section}\nreturn { bridgeMemoryUsedField, memUsedMark, memUsedUnder };`)({ importESModule: () => M }, 't', state, { evidenceRoute: () => null }, () => thread, el, ...Object.values(names));
  Object.assign(state.codex, fns.bridgeMemoryUsedField({ capabilities: { memoryUsedMark: true, ...(facts ? { memoryUsedFacts: true } : {}) } }));
  const draw = () => thread.messages.map(message => { const time = el('span', { class: 'egd-codex-message-time' }, '오후 3:00'), meta = el('div', { class: 'egd-codex-message-meta' }, time); fns.memUsedMark(meta, message, thread, { name: 'body' }); return meta; });
  return { thread, state, calls, fns, draw };
}
const press = button => button.props.onclick({ stopPropagation() {}, currentTarget: button });

test('the newest answer carries the line first in its time line; older answers keep theirs for the hand; it shows also while memory drawings are quiet', async () => {
  const w = world({ quiet: true, runs: [run(1, [row([fact('now')])]), run(2, [row([fact('now'), item('workspace:a.txt', 'a.txt')])])] });
  w.thread.messages.push({ id: 'u2', role: 'user' }, answer(2));
  const drawn = w.draw(), lines = drawn.map(meta => meta.id('chat-answer-used')[0] ?? null);
  assert.deepEqual(lines.map(line => line?.text ?? null), [null, '기억 1개를 보고 답했습니다', null, '기억 1개와 파일 1개를 보고 답했습니다']);
  assert.deepEqual([lines[1].dataset.latest, lines[3].dataset.latest], ['false', 'true']); assert.equal(drawn[3].children[0], lines[3], 'before the time');
  assert.equal(lines[3].tag, 'button'); assert.equal(lines[3].props['aria-expanded'], 'false'); assert.doesNotMatch(lines[3].text, /\u25C6/); assert.equal(w.calls.graph, 0, 'nothing is read before the press');
  // an answer still being written, one of a run that gave nothing, and an earlier part of the same run have none
  w.thread.messages.push(answer(3, { status: 'streaming' })); await wait();
  assert.equal(w.draw().at(-1).id('chat-answer-used').length, 0); assert.equal(w.draw()[3].id('chat-answer-used')[0].dataset.latest, 'false');
  const parts = world({ runs: [run(1, [row([fact('now')])])] }); parts.thread.messages = [answer(1, { id: 'part' }), answer(1, { id: 'whole' })];
  assert.deepEqual(parts.draw().map(meta => meta.id('chat-answer-used').length), [0, 1]);
});

test('the press unfolds the list under the line, a redraw keeps it open, the next press folds it; each row goes to its source', async () => {
  const w = world({ runs: [run(1, [row([fact('now'), fact('hand'), item('workspace:견적/견적서.xlsx', '견적/견적서.xlsx')])])] });
  const meta = w.draw()[1], button = meta.id('chat-answer-used')[0];
  press(button); assert.equal(button.attributes['aria-expanded'], 'true'); assert.equal(w.calls.graph, 1);
  assert.equal(meta.id('chat-answer-used-list').length, 1); await wait(); await wait();
  const rows = meta.id('chat-answer-used-row'); assert.deepEqual(rows.map(r => r.children[0].text), ['설치비는 48만 원이야', '운송비는 10만 원', '견적서.xlsx']);
  assert.match(rows[0].children[1].text, /에 하신 말씀 · 전에는: 설치비는 52만 원이야$/);
  rows.forEach(press); assert.deepEqual(w.calls.answers, [{ conversationId: 'conv', answerId: 'a0' }]); assert.equal(w.calls.ontology, 1); assert.deepEqual(w.calls.files.map(request => request.location.path), ['/work/견적/견적서.xlsx']); assert.equal(w.calls.web, 0);
  const map = meta.id('chat-answer-used-map')[0]; assert.equal(map.text, '기억 지도에서 보기'); press(map); assert.equal(w.calls.ontology, 2);
  const again = w.draw()[1]; assert.equal(again.id('chat-answer-used')[0].props['aria-expanded'], 'true'); assert.equal(again.id('chat-answer-used-row')[0].children[0].text, '설치비는 48만 원이야', 'without another empty moment'); assert.equal(w.calls.graph, 1);
  press(again.id('chat-answer-used')[0]); assert.equal(again.id('chat-answer-used-list').length, 0); await wait(); assert.equal(w.draw()[1].id('chat-answer-used-list').length, 0);
  // the screen is drawn again while the memory is being read: the words come to the list that stands there now
  const early = world({ runs: [run(1, [row([fact('now')])])] }); press(early.draw()[1].id('chat-answer-used')[0]); const second = early.draw()[1];
  assert.equal(second.id('chat-answer-used-row')[0].children[0].text, '\u2026'); await wait(); await wait(); assert.equal(second.id('chat-answer-used-row')[0].children[0].text, '설치비는 48만 원이야'); assert.equal(early.calls.graph, 1);
  // the memory cannot be read: the rows stay and say so
  const broken = world({ graph: new Error('offline'), runs: [run(1, [row([fact('now')])])] }), line = broken.draw()[1]; press(line.id('chat-answer-used')[0]); await wait(); await wait();
  assert.match(line.id('chat-answer-used-row')[0].text, /불러오지 못했습니다/);
});

test('a file row opens that file in a File card, the way a file named in the work record opens; what cannot be opened is said, and no web card stands there empty', async () => {
  const given = { runs: [run(1, [row([item('workspace:견적 비교.md', '견적 비교.md')])])] };
  const rowOf = async w => { const meta = w.draw()[1]; press(meta.id('chat-answer-used')[0]); await wait(); return meta.id('chat-answer-used-row')[0]; };
  const settle = async () => { for (let i = 0; i < 6; i++) await wait(); };
  const w = world(given), file = await rowOf(w); assert.equal(file.dataset.opens, 'file');
  press(file); await settle();
  const [request] = w.calls.files; assert.deepEqual(request.target, { conversationId: 'conv', runId: 'r1', itemId: 'a1' }); assert.deepEqual(request.location, { path: '/work/견적 비교.md', line: 1, given: true });
  assert.deepEqual(w.calls.origins, [['room', 'conv', 'r1']], 'the folder is the one this answer worked in, as it can be confirmed now'); assert.equal(request.isCurrent(), true);
  assert.deepEqual([w.calls.web, w.calls.notices, w.calls.shown], [0, [], []]);
  // pressed again: the card that shows it comes forward; closed or showing another file, it is opened anew
  press(file); await settle(); assert.equal(w.calls.files.length, 1); assert.deepEqual(w.calls.shown, ['file-1']);
  assert.equal(w.calls.cleared, 1, 'the older words about a file that did not open go with it (a card opened anew takes them down itself)');
  w.state.codex.memoryUsedFactsUi = false; assert.equal(request.isCurrent(), false); w.state.codex.memoryUsedFactsUi = true; w.thread.conversationId = 'other'; assert.equal(request.isCurrent(), false);
  // two presses while it is being opened are one
  const slow = world({ ...given, opening: async () => { await wait(); return { status: 'opened', cardId: 'x' }; } }), once = await rowOf(slow); press(once); slow.calls.asked = 3; press(once); await settle(); assert.equal(slow.calls.files.length, 1);
  assert.deepEqual(slow.calls.takenDown, [3], 'the words about a file that did not open: those that stood at the last press go');
  for (const [extra, said] of [[{ origin: { verified: false, status: 'unknown' } }, '이 파일은 연결된 폴더 밖에 있어 열지 않습니다.'], [{ gone: true }, '참조된 파일을 열 수 없습니다. 경로와 접근 권한을 확인해 주세요.'],
    [{ origin: new Error('offline'), }, '파일을 열지 못했습니다 · 견적 비교.md'], [{ opening: async () => { throw new Error('broken'); } }, '파일을 열지 못했습니다 · 견적 비교.md'], [{ opening: async () => ({ status: 'stale' }) }, null]]) {
    const other = world({ ...given, ...extra }); press(await rowOf(other)); await settle();
    assert.deepEqual(other.calls.notices, said ? [said] : []); assert.equal(other.calls.web, 0);
  }
});

test('the list of the newest answer comes out from under the input box; the line itself stays in sight, and nothing but the conversation moves', async () => {
  const w = world({ runs: [run(1, [row([fact('now')])])] }), log = el('div', { class: 'egd-codex-messages' }), meta = w.draw()[1], line = meta.id('chat-answer-used')[0]; log.appendChild(meta);
  let list = 300; const box = (top, bottom) => () => ({ top, bottom, height: bottom - top });
  Object.assign(log, { scrollTop: 40, offsetHeight: 200, getBoundingClientRect: box(100, 500) }); line.getBoundingClientRect = box(440, 488); // drawn at twice its size
  Node.prototype.closest = function (selector) { let node = this; while (node && node.props.class !== selector.slice(1)) node = node.parentNode; return node; };
  Node.prototype.getBoundingClientRect = function () { return { top: 490, bottom: 490 + list, height: list }; };
  try {
    press(line); assert.equal(log.scrollTop, 40 + 290 / 2); await wait(); await wait();
    // a list longer than the conversation is tall: up to the line and no further
    log.scrollTop = 40; press(line); list = 900; press(line); assert.equal(log.scrollTop, 40 + 340 / 2);
    // it already stands in sight: nothing moves; folding moves nothing
    log.scrollTop = 40; press(line); list = 5; press(line); assert.equal(log.scrollTop, 40); await wait();
  } finally { delete Node.prototype.closest; delete Node.prototype.getBoundingClientRect; }
});

test('in a room of several the newest answer has it under the words, not beside the name', () => {
  const w = world({ type: 'group', runs: [run(1, [row([fact('now')])])] }), stack = el('div', { class: 'egd-codex-message-stack' }), meta = w.draw()[1];
  w.fns.memUsedUnder(stack, meta, w.thread); assert.equal(stack.id('chat-answer-used').length, 1); assert.equal(meta.id('chat-answer-used').length, 0);
  const dm = world({ runs: [run(1, [row([fact('now')])])] }), kept = dm.draw()[1]; dm.fns.memUsedUnder(stack, kept, dm.thread); assert.equal(kept.id('chat-answer-used').length, 1);
  // the conversation of the message itself: in one line of talks it is not always the open one
  assert.match(js, /if \(typeof memUsedUnder === 'function'\) memUsedUnder\(messageStack, meta, thread\);/);
});

test('conversations drawn in turn, answer by answer, look for their runs once each, not once per answer; the next draw looks again', async () => {
  const COUNT = 60, room = n => ({ id: `room-${n}`, type: 'dm', conversationId: `conv-${n}`, messages: Array.from({ length: COUNT }, (_, i) => answer(i, { conversationId: `conv-${n}` })) });
  // every conversation keeps its own runs: the same run and answer ids, another file each
  let looked = 0; const runs = Array.from({ length: 40 }, (_, n) => Array.from({ length: COUNT }, (_, i) => run(i, [row(Array.from({ length: n % 3 + 1 }, (_, k) => item(`workspace:${n}-${k}.txt`, 'x')))], { conversationId: `conv-${n}` }))).flat();
  runs.forEach = function (each) { looked += 1; return Array.prototype.forEach.call(this, each); };
  const w = world({ runs }), rooms = Array.from({ length: 40 }, (_, n) => room(n));
  const line = (thread, i) => { const meta = el('div', { class: 'egd-codex-message-meta' }); w.fns.memUsedMark(meta, thread.messages[i], thread, {}); return meta.id('chat-answer-used')[0]?.text; };
  for (let i = 0; i < COUNT; i++) for (const n of [0, 1, 2]) assert.equal(line(rooms[n], i), `파일 ${n + 1}개를 보고 답했습니다`);
  assert.equal(looked, 3, 'three conversations, three looks');
  // the draw is over: what is drawn next is read anew
  await wait(); line(rooms[0], 0); assert.equal(looked, 4);
  // it does not grow without end: of forty conversations in one draw the ones drawn last are kept
  await wait(); looked = 0; rooms.forEach(thread => line(thread, 0)); assert.equal(looked, 40);
  line(rooms[39], 1); line(rooms[20], 1); assert.equal(looked, 40); line(rooms[0], 1); assert.equal(looked, 41);
});

test('flag off: no line, no list, no read; the older used-memory line steps aside only while the flag is on', () => {
  const off = world({ facts: false, runs: [run(1, [row([fact('now')])])] }); assert.equal('memoryUsedFactsUi' in off.state.codex, false);
  assert.deepEqual(off.draw().map(meta => meta.children.length), [1, 1]); assert.equal(off.calls.graph, 0);
  assert.match(js, /if \(!ontologyWorldLoopOn\(\) \|\| state\.codex\?\.memoryUsedFactsUi === true \|\| !messageStack/);
});

test('the look: a target of 24 px, quiet beside the time, older ones only with the hand; every rule in the last block and for the canonical look only', () => {
  const block = css.slice(css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-BEGIN */'), css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */'));
  const rules = [...css.matchAll(/^[^\n{}]*egd-codex-used[^\n{]*\{[^}]*\}/gm)].map(match => match[0]); assert.ok(rules.length >= 5);
  rules.forEach(rule => { assert.ok(block.includes(rule), rule); assert.match(rule.trim(), /^:root\.egd-design-virtual/); assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'tokens only, so a dark desk reads it too'); });
  const line = rules.find(rule => /button\.egd-codex-used \{/.test(rule)); assert.match(line, /min-height: 24px/); assert.match(line, /min-width: 24px/);
  assert.match(rules.find(rule => /egd-codex-used-row \{/.test(rule)), /min-height: 24px/);
  assert.match(block, /\.egd-codex-used:not\(\[data-latest="true"\]\)/);
});
