// What EG-Desk's own tools stopped, under the Agent's words: exactly what a yes lets through, the two answers, and when it no longer waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { waitingAskCount } from '../overlay/resources/EGDeskChatStatusView.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as Attention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const section = (from, to) => {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return source.slice(i, j);
};
class Node {
  constructor(tag) { Object.assign(this, { tag, children: [], dataset: {}, attributes: {}, on: {}, hidden: false, disabled: false, className: '' }); }
  appendChild(node) { this.children.push(node); return node; }
  addEventListener(type, fn) { this.on[type] = fn; }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'disabled') this.disabled = true; }
  get all() { return this.children.flatMap(node => node instanceof Node ? [node, ...node.all] : []); }
  get textContent() { return this.children.map(node => node instanceof Node ? node.textContent : node).join(''); }
  set textContent(text) { this.children = [String(text)]; }
  press() { if (!this.disabled) this.on.click?.({ currentTarget: this, preventDefault() {} }); }
}
const el = vm.runInNewContext(`(${section('  function el(tag, props', '\n  function svgEl(').trim()})`, { document: { createElement: tag => new Node(tag), createTextNode: text => text } });

const held = (extra = {}) => ({ askId: 'held-1', state: 'waiting', kind: 'command', text: 'git push --force origin release', cwd: '/work', whole: true, ...extra });
const stateWith = run => ({ streamGeneration: 3, streams: { s: { generation: 3 } }, runs: { r: run }, requests: {} });
const runWith = (ask, extra = {}) => ({ runId: 'r', conversationId: 'c', streamId: 's', status: 'completed', pendingApprovals: [], pendingUserInputs: [], heldAsk: ask, ...extra });
const clock = { now: 10000 };
const draw = vm.runInNewContext(`${section('  const approvalAskShown = new Map();', '\n  // Sub-agent rows stay quietly')}; codexHeldAsk`, { ChatState, el, state: { codex: {} }, Date: { now: () => clock.now }, document: { querySelectorAll: () => [] } });
let n = 0;
function talk(ask, canAnswer = true, busy = false) {
  const run = runWith({ ...ask, askId: `held-${++n}` }), sent = [];
  const node = draw(run, ChatState.heldAskView(stateWith(run), run), { canAnswer, busy, onAnswer: answer => sent.push({ ...answer }) });
  return { node, sent, run, button: decision => node.all.find(item => item.dataset.decision === decision) };
}

test('under the words stands exactly what a yes lets through, and one press answers it', () => {
  const view = talk(held());
  for (const fact of ['실행해도 되는지 묻고 있습니다', 'git push --force origin release', '작업 위치: /work', '승인 범위: 이번 요청']) assert.ok(view.node.textContent.includes(fact), fact);
  assert.deepEqual(view.node.all.filter(node => node.tag === 'button').map(node => node.textContent), ['이번만 허용', '거절'], 'no wider yes is offered');
  clock.now += 100; view.button('accept').press();
  assert.equal(view.sent.length, 0, 'a press already on its way when it came up allows nothing');
  clock.now += 600; view.button('accept').press(); view.button('decline').press();
  assert.deepEqual(view.sent, [{ askId: view.run.heldAsk.askId, decision: 'accept', words: '이번만 허용' }, { askId: view.run.heldAsk.askId, decision: 'decline', words: '거절' }]);
  const away = talk(held(), false), busy = talk(held(), true, true); clock.now += 5000;
  for (const { button } of [away, busy]) { button('accept').press(); button('decline').press(); }
  assert.deepEqual([away.sent.length, busy.sent.length], [0, 0]);
  assert.deepEqual([busy.button('accept').attributes.title, view.button('accept').attributes.title], ['답이 끝난 뒤 보낼 수 있습니다.', undefined], 'while an answer is being written the press waits, and says so');
});

test('a file and a press on a page are asked about in their own words; what cannot be shown whole cannot be allowed here', () => {
  assert.match(talk(held({ kind: 'delete', text: '견적/메일 초안.txt' })).node.textContent, /이 파일을 지워도 되는지 묻고 있습니다견적\/메일 초안\.txt/);
  const over = talk(held({ kind: 'overwrite', text: '견적/단가.csv', detail: '-1,100\n+1,200' }));
  assert.match(over.node.textContent, /통째로 바꿔도 되는지/); assert.equal(over.node.all.find(node => node.tag === 'pre').textContent, '-1,100\n+1,200');
  assert.match(talk(held({ kind: 'press', text: '보내기', place: 'bada.example', cwd: undefined })).node.textContent, /웹 페이지에서 이것을 눌러도.*보내기웹 페이지: bada\.example/s);
  const cut = talk(held({ kind: 'overwrite', detail: '+x', whole: false })); clock.now += 5000;
  assert.equal(cut.button('accept').disabled, true); cut.button('accept').press(); assert.equal(cut.sent.length, 0);
  assert.match(cut.node.textContent, /끝까지 보여 드릴 수 없어서 여기서는 허용할 수 없습니다\. 거절하고 나누어 바꿔 달라고 해 주세요\./); cut.button('decline').press(); assert.equal(cut.sent.length, 1);
  assert.match(talk(held({ whole: false })).node.textContent, /허용할 수 없습니다\. 거절하고 나누어 실행해 달라고 해 주세요\./);
  assert.match(talk(held({ kind: 'delete', whole: false })).node.textContent, /여기서는 허용할 수 없습니다\.이번만 허용거절$/, 'there is nothing to divide');
});

test('what changes in a file is read at once: where, the lines that go and the lines that come, in the folded question too', () => {
  const name = '견적/하늘테크 견적.csv', said = '줄바꿈이 Windows 방식(CRLF)에서 Mac 방식(LF)으로 바뀝니다', names = `--- a/${name}\n+++ b/${name}`;
  const pre = detail => { const nodes = talk(held({ kind: 'overwrite', text: name, detail })).node.all; return { pre: nodes.find(node => node.tag === 'pre'), more: nodes.find(node => node.dataset.testid === 'chat-approval-command-all') }; };
  const parts = node => node.all.map(item => [item.className.replace('egd-codex-asked-', ''), item.textContent]);
  const rows = ' 부품 38,38000\n 부품 39,39000\n 부품 40,40000\n-설치비,1200000\n-합계,2020000\n+설치비,1000000\n+합계,1820000\n ';
  const quote = pre(`${said}\n${names}\n@@ -39,6 +39,6 @@\n${rows}`);
  assert.equal(quote.pre.textContent, `${said}\n39번째 줄부터\n${rows}`, 'the name stands above already');
  assert.deepEqual(parts(quote.pre), [['note', said], ['note', '39번째 줄부터'], ['gone', '-설치비,1200000'], ['gone', '-합계,2020000'], ['new', '+설치비,1000000'], ['new', '+합계,1820000']]);
  assert.equal(quote.more, undefined, 'nothing of it is folded away');
  assert.equal(pre(`${names.normalize('NFD')}\n@@ -1,1 +1,1 @@\n-가\n+나`).pre.textContent, '첫 줄부터\n-가\n+나');
  // Another name than the one above, and a line that only looks like a name, stay.
  assert.equal(pre(`--- a/다른.csv\n+++ b/${name}\n@@ -1,1 +1,1 @@\n--- a/${name}\n+나`).pre.textContent, `--- a/다른.csv\n첫 줄부터\n--- a/${name}\n+나`);
  // Several places of one file: each says where it is.
  const places = pre(`${names}\n@@ -1,2 +1,2 @@\n-가\n+나\n 다\n@@ -39,2 +39,2 @@\n 라\n-마\n+바\n@@ -120,1 +120,1 @@ function 합계() {\n-사\n+아`);
  assert.equal(places.pre.textContent, '첫 줄부터\n-가\n+나\n 다\n39번째 줄부터\n 라\n-마\n+바\n120번째 줄부터\n-사\n+아');
  assert.deepEqual(parts(places.pre).filter(([kind]) => kind === 'note'), [['note', '첫 줄부터'], ['note', '39번째 줄부터'], ['note', '120번째 줄부터']]);
  // A file that was empty has no line 0, and one that is emptied goes from its first line. With no line around it, what is put in says where it will stand.
  for (const [mark, words] of [['@@ -0,0 +1,2 @@', '첫 줄부터'], ['@@ -0,0 +1 @@', '첫 줄부터'], ['@@ -1,0 +1,2 @@', '첫 줄부터'], ['@@ -1,3 +0,0 @@', '첫 줄부터'], ['@@ -1 +0,0 @@', '첫 줄부터'], ['@@ -4,0 +5,2 @@', '5번째 줄부터'], ['@@ -10,3 +9,0 @@', '10번째 줄부터'], ['@@ -39 +39 @@', '39번째 줄부터']]) {
    assert.deepEqual(parts(pre(`${names}\n${mark}\n+가`).pre), [['note', words], ['new', '+가']], mark);
    assert.deepEqual(parts(pre(`${names}\n@@ -1,1 +1,1 @@\n-나\n${mark}\n+가`).pre), [['note', '첫 줄부터'], ['gone', '-나'], ['note', words], ['new', '+가']], `second: ${mark}`);
  }
  // Further down, what is no such mark is not taken for one.
  for (const odd of ['@@ 여기 @@', '@@ -39,6 +3', '@@ -가 +나 @@']) {
    const shown = pre(`${names}\n@@ -1,1 +1,1 @@\n-나\n${odd}\n+가`).pre;
    assert.equal(shown.textContent, `첫 줄부터\n-나\n${odd}\n+가`); assert.deepEqual(parts(shown), [['note', '첫 줄부터'], ['gone', '-나'], ['new', '+가']], odd);
  }
  // What only looks like such a line is a line of the file.
  assert.equal(pre(`${names}\n@@ -1,2 +1,2 @@\n-@@ -5 옛 표시\n+@@ -5 새 표시`).pre.textContent, '첫 줄부터\n-@@ -5 옛 표시\n+@@ -5 새 표시');
  assert.equal(pre(`${said}\n글자는 바뀌지 않습니다`).pre.textContent, `${said}\n글자는 바뀌지 않습니다`);
  const long = pre(`${names}\n@@ -1,20 +1,0 @@\n${Array.from({ length: 20 }, (_, i) => `-${i}`).join('\n')}`);
  assert.deepEqual([long.pre.dataset.long, long.more.textContent], ['cut', '전체 21줄 보기']);
});

test('once it no longer waits it says how it ended and has nothing to press', () => {
  for (const [state, words] of [['approved', '이번만 허용함'], ['declined', '거절함'], ['closed', '더는 기다리지 않음'], ['anything else', '더는 기다리지 않음']]) {
    const view = talk(held({ state }));
    assert.equal(view.node.all.filter(node => node.tag === 'button').length, 0, state);
    assert.ok(view.node.textContent.endsWith(words)); assert.match(view.node.textContent, /^실행하려던 명령git push/);
  }
});

test('only the bridge connected now can say that a question waits', () => {
  const run = runWith(held()), state = stateWith(run), view = (r, s = state) => ChatState.heldAskView(s, r);
  assert.equal(view(run).waiting, true);
  assert.equal(view({ ...run, localHistory: true }).outcome, 'closed', 'read back from storage');
  assert.equal(view(run, { ...state, streamGeneration: 4 }).outcome, 'closed', 'told by a bridge that is gone');
  assert.equal(view(run, { ...state, streams: {} }).outcome, 'closed');
  assert.equal(view({ ...run, heldAsk: undefined }), null);
  assert.equal(waitingAskCount([run]), 1); assert.equal(waitingAskCount([{ ...run, heldAsk: held({ state: 'closed' }) }]), 0);
});

test('the event puts it on its run and takes it back; the notice outside the talk follows', () => {
  const event = (state, seq) => ({ v: 2, type: 'chat.event', event: 'heldAsk.changed', conversationId: 'c', runId: 'r', seq, streamId: 's', details: { heldAsk: held({ state }) } });
  assert.match(section("        case 'chat.event': {", "        case 'auth-status':"), /ChatState\.reduceChatEvent\(protocol, event/);
  const reducer = readFileSync(new URL('../overlay/resources/EGDeskChatState.sys.mjs', import.meta.url), 'utf8');
  assert.match(reducer, /event\.event === 'heldAsk\.changed'\) \{\n\s+run\.heldAsk = copy\(details\.heldAsk\)/);
  const over = { event: 'run.completed', runId: 'r', conversationId: 'c', details: { status: 'completed' } }, ctx = { chatVisible: false, roomId: 't', agentName: 'Codex' };
  let model = Attention.noteChatEvent(Attention.emptyAttention(), over, { ...ctx, heldAsk: true });
  assert.match(Attention.attentionNotice(model).line, /승인/);
  assert.equal(Attention.attentionReason(over, { ...ctx, heldAsk: true, chatVisible: true }), null, 'seen in the talk, it is not told twice');
  assert.equal(Attention.attentionReason(over, ctx), 'finished');
  model = Attention.noteChatEvent(model, event('waiting', 1), ctx); assert.ok(Attention.attentionNotice(model));
  model = Attention.noteChatEvent(model, event('closed', 2), ctx); assert.equal(Attention.attentionNotice(model), null);
});

test('a chat card seen from far says that approval is waited for, and stops saying it', () => {
  const card = new Node('section'), body = new Node('div'); body.closest = () => card; card.querySelector = () => card.children[0] || null;
  Node.prototype.remove = function () { card.children = card.children.filter(node => node !== this); };
  let runs = [];
  const mark = vm.runInNewContext(`(${section('  function markChatWaits(body', '\n\n  // May what is typed').trim()})`, { ChatState, el, normalizeHudView: value => value, getCodexThreadById: () => ({ id: 't' }), codexRuns: () => runs });
  const codex = { hudView: 'conversation', activeThreadId: 't', planProposals: {}, taskBoard: null, chatProtocol: stateWith(null) };
  runs = [runWith(held())]; mark(body, codex); assert.equal(card.textContent, '승인 대기');
  runs = [runWith(held({ state: 'closed' }))]; mark(body, codex); assert.equal(card.children.length, 0);
});

test('a press reaches only the question it stood under', async () => {
  const run = runWith(held()), protocol = stateWith(run), thread = { id: 't', type: 'dm', conversationId: 'c' }, sent = [], notes = [];
  const state = { codex: { activeThreadId: 't', threads: [thread] } }, busy = { on: false };
  let answer = async () => ({ accepted: true });
  const bridge = vm.runInNewContext(`const heldAnswersOnWay = new Set(); ({ ${section('      async answerHeldAsk(', '      async replyApproval(')} sendMessage })`, { state, protocol, BoardThread, SELF_MEMBER: '나', emit() {}, codexSendHeldReason: () => null,
    ChatState: { ...ChatState, runsForThread: (p, t) => Object.values(p.runs).filter(row => row.conversationId === t.conversationId) }, threadBusy: () => busy.on, getCodexThreadById: (codex, id) => codex.threads.find(row => row.id === id) || null,
    updateThreadById: (id, change) => notes.push(change({}).sendError), sendMessage: options => { sent.push(JSON.parse(JSON.stringify(options))); return answer(); } });
  const press = (extra = {}) => bridge.answerHeldAsk({ threadId: 't', conversationId: 'c', askId: 'held-1', decision: 'accept', words: '이번만 허용', ...extra });
  await press(); assert.deepEqual(sent, [{ runProjectTalkDone: true, heldAnswer: { askId: 'held-1', decision: 'accept', words: '이번만 허용' } }]);
  sent.length = 0; run.heldAsk.kind = 'press'; await press(); assert.deepEqual(sent, [{ runProjectTalkDone: true, heldAnswer: { askId: 'held-1', decision: 'accept', words: '이번만 허용', page: true } }], 'about a web page: the web card goes along');
  run.heldAsk.kind = 'command'; sent.length = 0;
  await press({ askId: 'held-2' }); await press({ conversationId: 'other' }); await press({ threadId: 'u' }); await press({ decision: 'acceptForSession' });
  state.codex.activeThreadId = 'u'; await press(); state.codex.activeThreadId = 't';
  busy.on = true; await press(); busy.on = false;
  thread.type = 'group'; await press(); thread.type = 'dm';
  run.heldAsk.state = 'closed'; await press(); run.heldAsk.state = 'waiting';
  protocol.streamGeneration = 4; await press(); protocol.streamGeneration = 3;
  assert.deepEqual(sent, [], 'another question, room, conversation or a question that ended: nothing goes');
  let done; answer = () => new Promise(resolve => { done = resolve; });
  const first = press(); await press(); assert.equal(sent.length, 1, 'two presses are one answer'); done({ accepted: true }); await first;
  answer = async () => undefined; await press(); assert.equal(notes.at(-1), '아직 보낼 수 없습니다.', 'a press that went nowhere says so');
});

test('in a Board room the press calls the Agent that asked by name, and reaches no other', async () => {
  const thread = (extra = {}) => ({ id: 't', type: 'group', conversationId: 'c-lead', participants: ['나', '솔빛', '물결'], participantAgents: { 솔빛: { profileId: 'sol' }, 물결: { profileId: 'water' } }, messages: [], ...extra });
  const to = (profileId, room = thread()) => BoardThread.boardWordsTo(room, profileId, '이번만 허용', { selfName: '나' });
  assert.deepEqual([to('sol'), to('water')], ['@솔빛 이번만 허용', '@물결 이번만 허용']);
  for (const none of ['gone', '', null, undefined]) assert.equal(to(none), null, String(none));
  assert.equal(to('sol', { ...thread(), type: 'dm' }), null);
  const odd = thread({ participants: ['나', '솔@빛', '물결'], participantAgents: { '솔@빛': { profileId: 'sol' }, 물결: { profileId: 'water' } } }), said = to('sol', odd);
  assert.match(said, /\(agent:\/\/sol\) 이번만 허용$/, 'a name that cannot be called is linked');
  assert.deepEqual(BoardThread.boardMentions(said, odd).map(row => row.profileId), ['sol']);

  const mine = runWith(held(), { runId: 'r1', conversationId: 'c-water', board: { roomClientThreadId: 't', profileId: 'water' } });
  const other = runWith(held({ askId: 'held-2' }), { runId: 'r2', conversationId: 'c-lead', board: { roomClientThreadId: 't', profileId: 'sol' } });
  const nobody = runWith(held({ askId: 'held-3' }), { runId: 'r3', conversationId: 'c-old', board: { roomClientThreadId: 't', profileId: 'left' } });
  const protocol = { ...stateWith(mine), runs: { a: mine, b: other, c: nobody } }, sent = [], state = { codex: { activeThreadId: 't', threads: [thread()] } };
  const bridge = vm.runInNewContext(`const heldAnswersOnWay = new Set(); ({ ${section('      async answerHeldAsk(', '      async replyApproval(')} sendMessage })`, { state, protocol, BoardThread, SELF_MEMBER: '나', emit() {}, updateThreadById() {},
    ChatState: { ...ChatState, runsForThread: () => Object.values(protocol.runs) }, threadBusy: () => false, getCodexThreadById: () => state.codex.threads[0], sendMessage: async options => { sent.push(JSON.parse(JSON.stringify(options.heldAnswer))); return { accepted: true }; } });
  const press = (askId, conversationId) => bridge.answerHeldAsk({ threadId: 't', conversationId, askId, decision: 'accept', words: '이번만 허용' });
  await press('held-1', 'c-water'); await press('held-2', 'c-lead');
  assert.deepEqual(sent, [{ askId: 'held-1', decision: 'accept', words: '@물결 이번만 허용' }, { askId: 'held-2', decision: 'accept', words: '@솔빛 이번만 허용' }]);
  await press('held-1', 'c-lead'); await press('held-3', 'c-old'); assert.equal(sent.length, 2, 'not through another Agent\'s conversation, nor to an Agent no longer in the room');
  const row = section('            const heldAskRow = (targetEl, message) => {', '\n            };\n');
  assert.match(row, /thread\.type === 'group' \? !!BoardThread\.boardWordsTo\(thread, run\.board\?\.profileId,/);
  assert.match(row, /busy: roomRuns\.some\(ChatState\.isRunBusy\)/);
  const body = BoardThread.boardTurnFields({ message: 'm', heldAnswer: { askId: 'held-1', decision: 'accept' }, conversationId: 'c' });
  assert.deepEqual(body, { message: 'm', heldAnswer: { askId: 'held-1', decision: 'accept' } });
});

test('a written yes or no to a stopped command is told from other words', () => {
  const said = (text, kinds = ['command'], state = 'waiting') => ChatState.writtenToHeldCommand(text, () => kinds.map(kind => { const run = runWith(held({ kind, state })); return ChatState.heldAskView(stateWith(run), run); }));
  for (const yes of ['네', '넵!', '응 실행해 줘', '허용', '이번만 허용', '아니요', '안 돼', '하지 마세요.', 'OK', '@물결 네', '[@솔@빛](agent://sol) 응',
    '네 진행하세요', '네, 그렇게 해 주세요', '그대로 진행해 주세요', '네 부탁드립니다', '네 지우세요', '네 바꾸세요', '실행하세요', '네 계속해 주세요', '네네', '예 맞습니다', '네 이번만 허용할게요', '거절할게요', '그렇게 하세요']) assert.equal(said(yes), true, yes);
  for (const other of ['', '  ', '@물결', '네 그렇게 하고 이 주문도 열어 주세요', '이 카드에서 계속해 주세요', '네 그리고 이 카드에서 주문을 열어 줘', '왜?', '이 화면에서 눌러 줘', null]) assert.equal(said(other), false, String(other));
  assert.equal(said('네', ['delete']), true); assert.equal(said('네', ['press']), false); assert.equal(said('네', []), false); assert.equal(said('네', ['command'], 'closed'), false);
  assert.equal(ChatState.writtenToHeldCommand('안녕', () => assert.fail('the questions are looked at only for a yes or no')), false);
});

test('a message says which questions stood on the screen of its own conversation as it was written', () => {
  const log = (threadId, ids, isConnected = true) => ({ dataset: { threadId }, isConnected, querySelectorAll: q => { assert.match(q, /data-status="waiting"/); return ids.map(askId => ({ dataset: { askId } })); } });
  const on = vm.runInNewContext(`(${section('  function heldAsksOnScreen(threadId)', '\n\n  // Sub-agent rows').trim()})`, { document: { querySelectorAll: () => [log('a', ['h1']), log('b', ['h2']), log('a', ['h3'], false)] } });
  assert.deepEqual([...on('a')], ['h1']); assert.deepEqual([...on('b')], ['h2']); assert.deepEqual([...on('c')], []);
  assert.match(readFileSync(new URL('../overlay/resources/EGDeskBoardThread.sys.mjs', import.meta.url), 'utf8'), /BOARD_TURN_FIELDS = \[[^\]]*'heldAsksShown', 'heldAnswer'\]/, 'a Board passes it on');
  const send = section('      async sendMessage(options = {}) {', '\n      },\n');
  assert.ok(send.indexOf('heldAsksOnScreen(activeThread.id)') < send.indexOf('await '), 'read before anything is waited for');
  assert.match(send, /if \(held\) chatRequest\.heldAnswer = \{ askId: held\.askId, decision: held\.decision \};\n\s+if \(heldAsksShown\.length\) chatRequest\.heldAsksShown = heldAsksShown;/);
});

test('a command with masked words can be allowed only once its very words stand there; a written yes counts on the same condition', () => {
  const asks = [], bridge = { readApprovalText: (query, done) => asks.push({ query: { ...query }, done }) };
  const drawn = vm.runInNewContext(`${section('  const approvalAskShown = new Map();', '\n  // Sub-agent rows stay quietly')}; codexHeldAsk`, { ChatState, el, state: { codex: {}, codexBridge: bridge }, Date: { now: () => clock.now }, document: { querySelectorAll: () => [] } });
  const at = (ask, sent = []) => { const run = runWith(ask), node = drawn(run, ChatState.heldAskView(stateWith(run), run), { canAnswer: true, onAnswer: answer => sent.push(answer.decision) });
    return { node, sent, button: decision => node.all.find(item => item.dataset.decision === decision) }; };
  const masked = held({ askId: 'held-m', text: 'git push -u [REDACTED] main --force', masked: true });
  let view = at(masked); clock.now += 5000;
  assert.deepEqual(asks.map(row => row.query), [{ approvalId: 'held-m', conversationId: 'c', runId: 'r' }]);
  view.button('accept').press(); assert.equal(view.sent.length, 0); assert.equal(view.button('accept').disabled, true); assert.equal(view.button('decline').disabled, false);
  assert.match(view.node.textContent, /\[REDACTED\]로 가려진 원래 글을 불러오고 있습니다/); assert.doesNotMatch(view.node.textContent, /너무 길어/);
  assert.equal(view.node.dataset.unread, 'true');
  asks[0].done({ text: 'git push -u origin main --force', cwd: '/work/sk-telecom' });
  view = at(masked); assert.match(view.node.textContent, /git push -u origin main --force작업 위치: \/work\/sk-telecom/); assert.equal(view.node.dataset.unread, undefined);
  view.button('accept').press(); assert.equal(view.sent.length, 0, 'the words have only just come up'); clock.now += 700; view.button('accept').press(); assert.deepEqual(view.sent, ['accept']);
  assert.equal(asks.length, 1, 'read once');
  assert.match(at({ ...masked, state: 'approved' }).node.textContent, /\[REDACTED\]/, 'answered, it stands as it is kept');
  const lost = held({ askId: 'held-n', text: 'rm -rf /work/[redacted]', masked: true }); at(lost); asks[1].done(false); clock.now += 5000;
  view = at(lost); view.button('accept').press(); assert.deepEqual([view.sent.length, view.button('accept').disabled], [0, true]);
  assert.match(view.node.textContent, /\[REDACTED\]로 가려진 원래 글을 불러오지 못해 허용할 수 없습니다/);
  // a question whose words were never whole on the screen is not among those a written yes can mean
  const on = vm.runInNewContext(`(${section('  function heldAsksOnScreen(threadId)', '\n\n  // Sub-agent rows').trim()})`, { document: { querySelectorAll: () => [{ dataset: { threadId: 'a' }, isConnected: true, querySelectorAll: () => [{ dataset: { askId: 'h1', unread: 'true' } }, { dataset: { askId: 'h2' } }] }] } });
  assert.deepEqual([...on('a')], ['h2']);
  assert.deepEqual(ChatState.approvalTextParts({ approvalId: 'held-m', text: 'a', detail: 'b', place: 'c', cwd: '/d' }, 'held-m'), { cwd: '/d', text: 'a', detail: 'b', place: 'c' });
  assert.equal(ChatState.approvalTextParts({ approvalId: 'held-m', text: 3 }, 'held-m'), false);
});

test('what was allowed keeps saying that it was, and what came of it in plain words', () => {
  const says = (ask, words) => assert.ok(talk(held(ask)).node.textContent.endsWith(words), `${JSON.stringify(ask)}: ${talk(held(ask)).node.textContent}`);
  for (const [state, command, gone, over, press] of [
    ['done', '실행됨', '지워짐', '바뀜', '눌림'], ['unused', '실행되지 않음', '지워지지 않음', '바뀌지 않음', '눌리지 않음'],
    ['stopped', '실행하다 멈춤', '지우다 멈춤', '바꾸다 멈춤', '누르다 멈춤'],
    ['unknown', '실행됐는지 알 수 없음', '지워졌는지 알 수 없음', '바뀌었는지 알 수 없음', '눌렸는지 알 수 없음']]) {
    for (const [kind, words] of Object.entries({ command, delete: gone, overwrite: over, press })) says({ state, kind }, `이번만 허용함 · ${words}`);
  }
  // allowed, and the bridge that would have told the rest is gone
  const run = runWith(held({ state: 'approved' })), state = stateWith(run);
  assert.equal(ChatState.heldAskView(state, run).outcome, 'approved');
  assert.equal(ChatState.heldAskView({ ...state, streamGeneration: 4 }, run).outcome, 'unknown'); assert.equal(ChatState.heldAskView(state, { ...run, localHistory: true }).outcome, 'unknown');
});

test('while EG-Desk itself runs what was allowed, the room has a stop, and it reaches that command', async () => {
  const run = runWith(held({ state: 'approved', running: true })), protocol = stateWith(run), thread = { id: 't', conversationId: 'c' };
  assert.equal(ChatState.heldCommandRun(protocol, thread), run); assert.equal(ChatState.isRunBusy(run), false, 'the run that asked is over');
  for (const ask of [held({ state: 'approved' }), held({ running: true }), held({ state: 'stopped' })]) assert.equal(ChatState.heldCommandRun(stateWith(runWith(ask)), thread), null);
  assert.equal(ChatState.heldCommandRun({ ...protocol, streamGeneration: 4 }, thread), null, 'the bridge that ran it is gone');
  const calls = [], button = vm.runInNewContext(`${section('            const allowed = ', '            const run = codexCurrentRun(activeThread);')}; allowedStop`, { ChatState, el, codex: { chatProtocol: protocol }, activeThread: thread, codexBridge: { interrupt: id => calls.push(id) } });
  assert.equal(button.textContent, '중지'); assert.equal(button.dataset.testid, 'chat-stop'); button.press(); assert.deepEqual(calls, ['t']);
  assert.match(section("                  boardDestination?.answering,", 'choice.trigger,'), /stopButton \|\| allowedStop,/);
  const sent = [], said = [], room = { ...thread }; let answer = { accepted: true, stopRequested: true };
  const interrupt = vm.runInNewContext(`({ ${section('      async interrupt(threadId = ', '\n      subscribe(listener) {')} }).interrupt`, { ChatState, protocol, state: { codex: { activeThreadId: 't' } }, getCodexThreadById: () => room, revokeBrowserToolRunImmediately: () => assert.fail('the web cards the person lent are not touched by it'), emit() {},
    epochScope: { begin: () => ({}), valid: () => true, finish() {} }, updateThreadById: (id, change) => said.push(change(room).sendError), fetchJson: async (path, options) => { sent.push([path, JSON.parse(options.body), run.stopPending]); return answer; } });
  await interrupt(); assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['/chat/interrupt', { conversationId: 'c', runId: 'r' }, true]]); assert.deepEqual([run.stopPending, run.status, said.length], [false, 'completed', 0]);
  answer = { accepted: false, alreadyTerminal: true }; await interrupt(); assert.equal(said.length, 0, 'it ended by itself just before: nothing went wrong');
  answer = { accepted: false }; await interrupt(); assert.equal(said.length, 1);
  run.heldAsk = held({ state: 'stopped' }); assert.equal(await interrupt(), false);
});

test('a command that ran although the answer could not be begun is said first, with how it ended', () => {
  const say = (error, words) => ChatState.sendFailureText(error, words), ran = exitCode => ({ accepted: false, ranCommand: { command: 'git push', exitCode } });
  assert.equal(say({}, 'Codex에 연결하지 못했습니다.'), 'Codex에 연결하지 못했습니다.');
  const english = say(ran(0), 'connection refused by the engine process'), notice = ChatState.chatOperationalNotice(english);
  assert.equal(notice.text, '명령은 실행됐습니다(종료 코드 0). Agent의 답은 시작하지 못했습니다.'); assert.equal(notice.detail, 'connection refused by the engine process');
  assert.deepEqual(ChatState.chatOperationalNotice(say(ran(1), 'Codex에 연결하지 못했습니다.')), { text: '명령은 실행됐습니다(종료 코드 1). Agent의 답은 시작하지 못했습니다. Codex에 연결하지 못했습니다.', detail: null });
  assert.equal(say(ran(null), ''), '명령이 실행됐는지 알 수 없습니다. Agent의 답은 시작하지 못했습니다.', 'no exit code: it may never have started');
  const cut = { accepted: false, ranCommand: { command: 'git push', exitCode: null, stopped: true } };
  assert.equal(say(cut, ''), '명령은 실행하다 멈췄습니다. Agent의 답은 시작하지 못했습니다.');
  assert.equal(say({ ...cut, ranCommand: { ...cut.ranCommand, exitCode: 143 } }, ''), say(cut, ''), 'cut off by time it may still end with a code');
  for (const error of [ran(null), cut]) assert.deepEqual(ChatState.chatOperationalNotice(say(error, 'Codex에 연결하지 못했습니다.')), { text: say(error, 'Codex에 연결하지 못했습니다.'), detail: null });
  assert.match(say({ ...ran(0), dispatchStatus: 'unknown' }, '접수 여부를 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.'), /^명령은 실행됐습니다\(종료 코드 0\)\. 접수 여부를 확인하지 못했습니다\./, 'whether the answer began is not known: that is what it says');
  assert.match(section("        if (path === '/chat/send') {", '\n        }'), /error\.ranCommand = payload\?\.ranCommand;/);
  assert.match(section('      async sendMessage(options = {}) {', '\n      },\n'), /sendError: ChatState\.sendFailureText\(error, /);
});
