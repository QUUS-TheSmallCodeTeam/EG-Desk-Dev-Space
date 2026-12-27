import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const section = (from, to) => {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return source.slice(i, j);
};
// Just enough of a document for the real drawing functions.
class Node {
  constructor(tag) { Object.assign(this, { tag, children: [], dataset: {}, attributes: {}, on: {}, hidden: false, disabled: false, className: '', value: '', ownerDocument: { activeElement: null } }); }
  appendChild(node) { this.children.push(node); if (node instanceof Node) node.parent = this; return node; }
  addEventListener(type, fn) { this.on[type] = fn; }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'disabled') this.disabled = true; }
  remove() { this.parent.children = this.parent.children.filter(node => node !== this); }
  get type() { return this.attributes.type; }
  contains() { return false; } focus() { Node.focused = this; } setSelectionRange() {}
  closest(selector) { if (selector.startsWith('.')) return this.card || null; let node = this; while (node && node.tag !== selector) node = node.parent; return node || null; }
  querySelector(selector) { return selector.includes('egd-chat-waits') ? this.children.find(node => node.className === 'egd-chat-waits') || null : this.all.find(node => !node.hidden && selector.split(', ').some(part => part.startsWith(node.tag))) || null; }
  get all() { return this.children.flatMap(node => node instanceof Node ? [node, ...node.all] : []); }
  get textContent() { return this.children.map(node => node instanceof Node ? node.textContent : node).join(''); }
  set textContent(text) { this.children = [String(text)]; }
  press() { if (!this.disabled) this.on.click?.({ currentTarget: this, preventDefault() {} }); }
}
const el = vm.runInNewContext(`(${section('  function el(tag, props', '\n  function svgEl(').trim()})`, { document: { createElement: tag => new Node(tag), createTextNode: text => text } });
const id = (node, testid) => node.all.filter(item => item.dataset.testid === testid);
const shown = nodes => nodes.filter(node => !node.hidden);

const choice = (questionId, extra = {}) => ({ questionId, header: '', question: `${questionId}?`, options: [{ label: '바다산업' }, { label: '하늘테크' }], allowsOther: true, ...extra });
const words = (questionId, extra = {}) => ({ questionId, header: '', question: `${questionId}?`, options: null, allowsOther: false, ...extra });
const runWith = (questions, extra = {}) => ({ runId: 'r', conversationId: 'c', status: 'running', pendingApprovals: [], pendingUserInputs: [{ userInputId: 'u', status: 'pending', isBlocking: true, questions }], ...extra });
const question = vm.runInNewContext(`(${section('  function codexUserInputBlock(run', '\n\n  const approvalAskShown').trim()})`, { ChatState, el });
function ask(run, options = { talk: true, composer: true }, draft = null) {
  const sent = [], drafts = [];
  const block = question(run, run.pendingUserInputs[0], draft, { ...options, submit: answers => sent.push(answers), draft: answers => drafts.push(answers), skip: () => sent.push('skip') });
  return { block, sent, drafts, said: () => shown(id(block, 'chat-user-input-answered')).map(node => node.textContent), open: () => block.all.filter(node => node.tag === 'fieldset' && !node.hidden && node.dataset.settled !== 'true').length,
    request: () => ChatState.userInputRequestFor(run, 'u', sent.at(-1)).answers.map(answer => ({ ...answer })) };
}

test('an Agent question is answered by a press on a choice or by the words typed in the composer', () => {
  const pressed = ask(runWith([choice('업체')]));
  assert.equal(pressed.block.all.filter(node => node.tag === 'input').length, 0, 'the composer is the place to type; no second field');
  id(pressed.block, 'chat-user-input-option')[0].press();
  assert.deepEqual(pressed.request(), [{ questionId: '업체', optionIndex: 0 }]);
  const typed = ask(runWith([choice('업체')]));
  assert.equal(typed.block._takesWords(), true);
  assert.equal(typed.block._takeWords('둘 다 다시 물어봐 줘'), true);
  assert.deepEqual(typed.request(), [{ questionId: '업체', text: '둘 다 다시 물어봐 줘' }]);
  const fixed = ask(runWith([choice('업체', { allowsOther: false })]));
  assert.equal(fixed.block._takesWords(), false, 'a question that takes only its choices does not swallow words');
  assert.equal(fixed.block._takeWords('글'), false);
  assert.equal(fixed.sent.length, 0);
});

test('several questions come one at a time, each answer can be taken back, and all go together with the last', () => {
  const run = runWith([choice('받는 곳'), words('언제')]), talk = ask(run);
  assert.equal(talk.open(), 1);
  assert.equal(shown(talk.block.all.filter(node => node.className === 'egd-codex-user-input-more'))[0].textContent, '외 1건', 'how many more is said');
  id(talk.block, 'chat-user-input-option')[1].press();
  assert.equal(talk.sent.length, 0, 'nothing goes before the last answer');
  assert.deepEqual(talk.said(), ['하늘테크']);
  assert.equal(talk.open(), 1);
  // Another draw of the talk keeps the place.
  const again = ask(run, { talk: true, composer: true }, talk.drafts.at(-1));
  assert.deepEqual(again.said(), ['하늘테크']);
  shown(id(again.block, 'chat-user-input-answered'))[0].press();
  assert.deepEqual(again.said(), [], 'a press on my answer opens that question again');
  id(again.block, 'chat-user-input-option')[0].press();
  assert.equal(again.block._takeWords('금요일까지'), true);
  assert.equal(again.sent.length, 1);
  assert.deepEqual(again.request(), [{ questionId: '받는 곳', optionIndex: 0 }, { questionId: '언제', text: '금요일까지' }]);
});

test('a secret is never taken from the composer and its answer is not written in the talk', () => {
  const run = runWith([words('비밀번호', { isSecret: true })]), secret = ask(run);
  assert.equal(secret.block._takesWords(), false);
  assert.equal(secret.block._takeWords('open sesame'), false);
  const field = secret.block.all.find(node => node.tag === 'input');
  assert.equal(field.attributes.type, 'password');
  field.value = 'open sesame'; field.on.input({ target: field, currentTarget: field });
  shown(id(secret.block, 'chat-user-input-submit'))[0].press();
  assert.deepEqual(secret.said(), ['비공개 답변']);
  assert.doesNotMatch(secret.block.textContent, /sesame/);
  assert.equal(secret.request()[0].text, 'open sesame');
});

// A conversation as it stands: its composer (the real send, input and key handlers) with the Agent's questions drawn above it.
function room(run) {
  const activeThread = { id: 't', type: 'dm', inputSources: [], briefingInputs: [], requestProjectTarget: null, messages: [] };
  const kept = [], said = [], answered = [], drafts = {}, input = Object.assign(new Node('textarea'), { isConnected: true }), body = { blocks: [], isConnected: true, _activeComposerByThread: new Map([['t', input]]) };
  body.querySelectorAll = selector => (selector.endsWith(' input') ? body.blocks.flatMap(block => block.all.filter(node => node.tag === 'input')) : body.blocks);
  const userInputDrafts = new Map(), key = (row, inputId) => `${row.conversationId}/${row.runId}/${inputId}`, noop = () => {};
  const world = { ChatState, el, state: { codex: { activeThreadId: 't' } }, body, input, activeThread, thread: activeThread, roomRuns: [run], codexRuns: () => [run], userInputDrafts, userInputDraftKey: key, getCodexThreadDraft: (codex, threadId) => drafts[threadId] || '',
    codexUserInputBlock: question, rememberAsked: noop, codexApprovalAsk: noop, codexBridge: { setDraft: (text, threadId) => { drafts[threadId] = text; kept.push(text); }, sendMessage: () => { said.push(input.value); } },
    userInputActions: (row, asked) => ({ draft: answers => userInputDrafts.set(key(row, asked.userInputId), answers.map(answer => ({ ...answer }))), submit: answers => answered.push([asked.userInputId, ...ChatState.userInputRequestFor(row, asked.userInputId, answers).answers.map(answer => answer.text ?? answer.optionIndex)]), skip: noop }),
    composerViewport: { cancel: noop }, blockedSend: { textContent: '' }, choice: { sync: noop, reset: noop }, sendButton: { disabled: false }, resizeComposer: noop, manualOwner: null, boardDestination: null, Date };
  const hands = vm.runInNewContext(`let compositionInProgress = false, boardPreview = null, boardCompositionEnded = -Infinity, boardInputState = null, pendingMessageScroll = null, deferredCodex = null; const sayWhyNotSent = () => {};
    ${section('  const composerWasEmpty = new Map();', '\n  // A question that was answered here')}
    ${section('            input._egdOpenQuestion = () =>', "\n            const sendButton = el('button', {")}
    ${section("            input.addEventListener('input', ev => {", '\n            const sayWhyNotSent = ')}
    ${section('            const workingAskProps = (row, run) => {', '\n            const displayKey = ')}
    ({ ask: () => workingAskProps({ state: 'question' }, roomRuns[0]).asked, submitComposer })`, world);
  const draw = () => { body.blocks = [...hands.ask()]; return body.blocks; };
  draw();
  return { input, kept, said, answered, draw, blocks: () => body.blocks, press: hands.submitComposer, why: () => world.blockedSend.textContent,
    type(text) { input.value = text; input.on.input({ target: input }); }, key(name) { input.on.keydown({ key: name, preventDefault() {} }); },
    fields: () => body.blocks.map(block => block.all.filter(node => node.tag === 'input' && !node.parent.hidden && node.parent.dataset.settled !== 'true')) };
}
const write = (field, text) => { field.value = text; field.on.input({ target: field, currentTarget: field }); };

test('an id typed in the composer is followed by the masked field of the password; meanwhile the composer neither shows, keeps nor sends what is typed', () => {
  const run = runWith([words('아이디'), words('비밀번호', { isSecret: true })]), talk = room(run);
  Node.focused = talk.input;
  talk.type('boss'); talk.key('Enter');
  assert.equal(Node.focused.attributes.type, 'password', 'the hand goes on to the masked field');
  assert.deepEqual([talk.said, talk.answered, talk.input.value], [[], [], '']);
  // A hand that comes back to the composer.
  talk.type('open sesame');
  assert.equal(talk.input.value, ''); assert.equal(talk.why(), '비공개 답변은 물음 아래 칸에 입력해 주세요.');
  Node.focused = talk.input; talk.key('o'); assert.equal(Node.focused.attributes.type, 'password');
  talk.input.value = 'open sesame'; talk.key('Enter'); talk.press();
  assert.deepEqual(talk.said, [], 'it does not go out as ordinary words');
  assert.ok(talk.kept.every(text => !text.includes('sesame')), 'nor is it kept as a draft');
  talk.input.value = '';
  // Drawn again, it is the same; the masked field answers, and then the composer is free.
  talk.draw(); const [[field]] = talk.fields();
  assert.equal(field.attributes.type, 'password'); write(field, 'open sesame'); field.on.keydown({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(talk.answered, [['u', 'boss', 'open sesame']]);
  run.pendingUserInputs = [];
  talk.type('고마워'); talk.key('Enter'); assert.deepEqual([talk.kept.at(-1), talk.said], ['고마워', ['고마워']]);
});

test('two questions sent at once each have a place to write, and an answer goes only to its own', () => {
  const run = runWith([], { pendingUserInputs: [['u1', '받는 곳'], ['u2', '언제']].map(([userInputId, name]) => ({ userInputId, status: 'pending', isBlocking: true, questions: [name === '언제' ? words(name) : choice(name)] })) });
  const talk = room(run);
  assert.deepEqual(talk.fields().map(fields => fields.length), [1, 1]);
  const [, [when]] = talk.fields();
  write(when, '금요일까지'); when.on.keydown({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(talk.answered, [['u2', '금요일까지']]);
  run.pendingUserInputs = [run.pendingUserInputs[0]]; talk.draw();
  const [[where]] = talk.fields();
  assert.ok(where, 'the one that is left keeps its field');
  write(where, '하늘테크'); where.on.keydown({ key: 'Enter', preventDefault() {} }); assert.deepEqual(talk.answered.at(-1), ['u1', '하늘테크']);
});

test('changing my answer brings its words back to where they are changed; what is out of sight never goes out', () => {
  const run = runWith([words('담당자'), words('언제')]), talk = room(run), mine = () => shown(id(talk.blocks()[0], 'chat-user-input-answered'));
  talk.type('김과장'); talk.key('Enter');
  assert.deepEqual([mine()[0].textContent, talk.input.value], ['김과장', '']);
  mine()[0].press();
  assert.deepEqual([talk.input.value, talk.kept.at(-1), mine().length], ['김과장', '김과장', 0], 'the words stand in the composer');
  assert.equal(shown(id(talk.blocks()[0], 'chat-user-input-submit')).length, 0, 'and nowhere can the old words be sent unseen');
  talk.draw(); assert.equal(talk.fields()[0].length, 0, 'the composer is still the place');
  talk.type('이과장'); talk.key('Enter');
  // The composer holds something else now: the answer opens in a field of its own, with its words in it.
  talk.type('금요일');
  mine()[0].press();
  assert.equal(talk.input.value, '금요일');
  assert.deepEqual(talk.fields()[0].map(field => field.value), ['이과장']); assert.equal(Node.focused, talk.fields()[0][0]);
  talk.draw(); assert.deepEqual(talk.fields()[0].map(field => field.value), ['이과장'], 'another draw keeps it');
  write(talk.fields()[0][0], '박과장'); shown(id(talk.blocks()[0], 'chat-user-input-submit'))[0].press();
  assert.deepEqual(mine().map(node => node.textContent), ['박과장']);
  talk.key('Enter');
  assert.deepEqual([talk.answered, talk.said], [[['u', '박과장', '금요일']], []]);
});

test('the composer answers only when it was empty as the question came, in a talk with one Agent and nothing attached', () => {
  const drafts = {};
  const takes = vm.runInNewContext(`${section('  const composerWasEmpty = new Map();', '\n  // What a question does with its answers')}; composerTakesAnswer`, { state: { codex: {} }, getCodexThreadDraft: (codex, threadId) => drafts[threadId] || '' });
  const dm = threadId => ({ id: threadId, type: 'dm', inputSources: [], briefingInputs: [], requestProjectTarget: null });
  assert.equal(takes(dm('a'), 'k1'), true);
  drafts.a = '금요일'; assert.equal(takes(dm('a'), 'k1'), true, 'words typed after it came are the answer');
  drafts.b = '다른 이야기'; assert.equal(takes(dm('b'), 'k2'), false);
  drafts.b = ''; assert.equal(takes(dm('b'), 'k2'), false, 'the question keeps its own field once it has one');
  assert.equal(takes({ ...dm('a'), type: 'board' }, 'k3'), false);
  assert.equal(takes({ ...dm('a'), inputSources: [{}] }, 'k1'), false);
  assert.equal(takes(dm('c'), 'k4', true), false, 'of several at once each has its own field'); assert.equal(takes(dm('c'), 'k4'), false);
});

const approval = (extra = {}) => ({ approvalId: 'p', kind: 'commandExecution', status: 'pending', command: 'mv a b && rm c', cwd: '/work', reason: '파일을 옮깁니다', scope: 'request',
  choices: ['accept', 'acceptForSession', 'decline', 'cancel'], ...extra });
function permit(value, { now = 1000, allows = ['이 명령: mv a b && rm c'] } = {}) {
  const reads = [], texts = [], replies = [], records = [], clock = { now };
  const draw = vm.runInNewContext(`${section('  const approvalAskShown = new Map();', '\n  // Sub-agent rows stay quietly')}; codexApprovalAsk`, { ChatState, el, state: { codexBridge: { replyApproval: request => replies.push({ ...request }), readSessionAllows: (request, done) => reads.push({ request: { ...request }, done }) && allows !== null && done(allows), readApprovalText: (request, done) => { texts.push({ request: { ...request }, done }); } } }, Date: { now: () => clock.now } });
  const run = { runId: 'r', conversationId: 'c', status: 'running', pendingUserInputs: [], pendingApprovals: [value] };
  const redraw = () => draw(run, value, item => records.push(item));
  return { node: redraw(), redraw, value, reads, texts, replies, records, clock, button(decision) { return this.node.all.find(item => item.dataset.decision === decision); } };
}

test('a request for permission says all of what and how far, and answers with the same choices as the record', () => {
  const view = permit(approval());
  for (const fact of ['파일을 옮깁니다', 'mv a b && rm c', '/work 폴더에서 실행합니다']) assert.ok(view.node.textContent.includes(fact), fact);
  assert.equal(view.button('accept').textContent, '이번만 허용', 'how far a yes goes is what the button says');
  assert.doesNotMatch(view.node.textContent, /승인 범위|작업 위치:|요청 대상/, 'no form labels in the talk');
  const more = view.node.all.find(node => node.tag === 'details');
  assert.deepEqual(more.all.filter(node => node.tag === 'button').map(node => node.dataset.decision), ['acceptForSession', 'cancel'], 'the wider yes is one step further away');
  assert.match(more.textContent, /현재 실행 연결에만 적용됩니다/);
  view.clock.now += 100; view.button('accept').press();
  assert.equal(view.replies.length, 0, 'a press already on its way when it came up allows nothing');
  view.button('decline').press(); assert.equal(view.replies.at(-1).decision, 'decline', 'a no is taken at once');
  view.clock.now += 600; view.button('accept').press();
  assert.equal(view.replies.at(-1).decision, 'accept');
  view.value.status = 'replySent';
  assert.match(view.redraw().textContent, /이번만 허용 · 응답 전달됨 · 실행 상태 확인 중/, 'what I answered is said until it is known to have run');
  assert.equal(view.redraw().all.filter(node => node.tag === 'button').length, 0);
});

test('a change to files is allowed where the change is read, and an unknown scope cannot be allowed', () => {
  const file = permit(approval({ kind: 'fileChange', command: null }));
  assert.equal(file.button('accept'), undefined); assert.equal(file.button('acceptForSession'), undefined);
  assert.ok(file.button('decline'));
  id(file.node, 'chat-approval-ask-open')[0].press();
  assert.equal(file.records.length, 1);
  const unknown = permit(approval({ networkApprovalContext: { protocol: 'https' } }));
  unknown.clock.now += 5000;
  assert.equal(unknown.button('accept').disabled, true); assert.equal(unknown.button('acceptForSession').disabled, true);
  unknown.button('accept').press(); assert.equal(unknown.replies.length, 0);
  assert.match(unknown.node.textContent, /네트워크 대상: https · 호스트 미확인/);
  assert.match(unknown.node.textContent, /요청 범위를 확인하지 못해 허용할 수 없습니다/);
});

test('a command longer than its place says so before anyone allows it, and opens whole with one press', () => {
  const lines = [...Array.from({ length: 47 }, (_, i) => `cp a${i} b${i}`), 'rm -rf a'], view = permit(approval({ command: lines.join('\n') }));
  const at = () => ({ pre: view.node.all.find(node => node.tag === 'pre'), all: id(view.node, 'chat-approval-command-all')[0] });
  assert.equal(at().pre.textContent, lines.join('\n'), 'the whole command is there');
  assert.equal(at().pre.dataset.long, 'cut'); assert.equal(at().all.textContent, '전체 48줄 보기'); assert.equal(at().all.attributes['aria-expanded'], 'false');
  assert.equal(at().pre.parent, at().all.parent, 'inside the bubble, right under the command');
  at().all.press();
  assert.equal(at().pre.dataset.long, 'open'); assert.equal(at().all.textContent, '접기');
  view.node = view.redraw(); assert.equal(at().pre.dataset.long, 'open', 'another draw keeps it open');
  at().all.press(); assert.equal(at().pre.dataset.long, 'cut');
  const row = permit(approval({ command: `tar czf b.tgz ${'견적/1번.md '.repeat(60)}&& rm -rf 견적` }));
  assert.equal(id(row.node, 'chat-approval-command-all')[0].textContent, '전체 보기', 'one long line is told by its length');
  const short = permit(approval());
  assert.equal(id(short.node, 'chat-approval-command-all').length, 0); assert.equal(short.node.all.find(node => node.tag === 'pre').dataset.long, undefined);
  // Only the places marked long have a height; nothing else hides a part of a command.
  const rules = [...css.matchAll(/([^{}]*\.egd-codex-approval-(?:ask|pending)[^{}]*pre[^{}]*)\{([^}]*)\}/g)].filter(([, , body]) => /max-height/.test(body));
  assert.equal(rules.length, 2, 'a command, and the change of a file');
  for (const [, rule] of rules) assert.match(rule, /pre(?:\[data-asked="changes"\])?:is\(\[data-long="cut"\], \[data-long="fits"\]\)/);
  assert.match(section('  function renderCodexActivityPanel(', '  function closeCodexActivityPanel('), /codexAskedCommand\(approvalId, approval\.command\)/, 'the record shows it the same way');
});

test('a request that was partly masked is shown as it was asked before anyone can allow it', () => {
  const asked = () => permit(approval({ masked: true, command: 'mkdir -p [REDACTED]' })), view = asked();
  assert.deepEqual(view.texts.map(item => item.request), [{ approvalId: 'p', conversationId: 'c', runId: 'r' }]);
  view.clock.now += 5000;
  for (const decision of ['accept', 'acceptForSession']) { assert.equal(view.button(decision).disabled, true, decision); view.button(decision).press(); }
  assert.equal(view.replies.length, 0); assert.equal(view.button('decline').disabled, false);
  assert.match(view.node.textContent, /원래 글을 불러오고 있습니다/);
  view.texts[0].done({ command: 'mkdir -p src/견적', cwd: '/work/sk-1' }); view.node = view.redraw();
  view.button('accept').press(); assert.equal(view.replies.length, 0, 'the answers moved: a press already on its way allows nothing'); view.clock.now += 600;
  assert.equal(view.node.all.find(node => node.tag === 'pre').textContent, 'mkdir -p src/견적');
  assert.match(view.node.textContent, /\/work\/sk-1/); assert.doesNotMatch(view.node.textContent, /REDACTED/);
  assert.equal(view.value.command, 'mkdir -p [REDACTED]', 'what is kept stays masked');
  assert.equal(view.texts.length, 1); view.button('accept').press(); assert.equal(view.replies.at(-1).decision, 'accept');
  const failed = asked(); failed.clock.now += 5000; failed.texts[0].done(false); failed.node = failed.redraw();
  assert.equal(failed.button('accept').disabled, true); assert.match(failed.node.textContent, /불러오지 못해 허용할 수 없습니다/); assert.equal(failed.texts.length, 1);
  const cut = asked(); cut.texts[0].done(undefined); cut.redraw(); assert.equal(cut.texts.length, 2, 'a read that was cut off is tried again');
  assert.equal(permit(approval()).texts.length, 0, 'nothing is read when nothing was masked');
  assert.match(section('  function renderCodexActivityPanel(', '  function closeCodexActivityPanel('), /codexApprovalWhole\(run, asked\)[\s\S]*read\.whole \|\| !decision\.startsWith\('accept'\)/, 'the record waits the same way');
  const record = section('      for (const asked of run.pendingApprovals || []) {', '      for (const input of run.pendingUserInputs || []) {');
  assert.ok(record.indexOf("testid: 'chat-approval-choice'") < record.indexOf("testid: 'chat-approval-session-allows'"), 'words that grow later stand under the answers');
  const parts = value => ChatState.approvalTextParts({ approvalId: 'p', ...value }, 'p');
  assert.deepEqual(parts({ command: 'ls', changes: [{ path: '/a', kind: 'delete' }], extraFacts: ['x'] }), { command: 'ls', extraFacts: ['x'], changes: [{ path: '/a', kind: 'delete' }] });
  for (const bad of [{}, { command: '' }, { command: 1 }, { changes: [{}] }, { extraFacts: 'x' }]) assert.equal(parts(bad), false, JSON.stringify(bad));
  assert.equal(ChatState.approvalTextParts({ approvalId: 'q', command: 'ls' }, 'p'), false);
});

test('a file that leaves its place is not said to be edited', () => {
  assert.deepEqual(ChatState.approvalFileLines({ changes: [{ path: '/work/a', kind: 'move' }, { path: '/work/b', kind: 'update' }, { path: '/work/c', kind: 'update', movePath: '/x/c' }] }), ['이름 바꿈 · /work/a', '수정 · /work/b', '이름 바꿈 · /work/c → /x/c']);
});

test('why a request cannot be allowed is said once', () => {
  const held = '명령이 너무 길어 전부 보일 수 없습니다.', view = permit(approval({ acceptDisabledReason: held, reason: `파일을 옮깁니다\n${held}` }));
  assert.equal(view.node.textContent.split(held).length - 1, 1);
  assert.match(view.node.textContent, /^파일을 옮깁니다/);
  assert.equal(view.button('accept').disabled, true);
  assert.equal(ChatState.approvalReasonText(approval({ acceptDisabledReason: held, reason: held })), '');
  assert.equal(ChatState.approvalReasonText(approval({ reason: held })), held);
});

test('the wider yes can be pressed only once what it would allow stands beside it', () => {
  const view = permit(approval(), { allows: null }), wider = () => view.button('acceptForSession');
  assert.deepEqual(view.reads[0].request, { approvalId: 'p', conversationId: 'c', runId: 'r' });
  assert.equal(wider().disabled, true);
  assert.match(view.node.textContent, /확인하고 있습니다/);
  view.clock.now += 5000; wider().press(); assert.equal(view.replies.length, 0);
  view.reads[0].done(['이렇게 시작하는 모든 명령: npm run test', '모든 명령']); view.node = view.redraw();
  assert.equal(view.reads.length, 1, 'it is read once');
  assert.ok(view.node.textContent.includes('다음은 다시 묻지 않고 합니다.\n· 이렇게 시작하는 모든 명령: npm run test\n· 모든 명령\n현재 실행 연결에만'));
  wider().press(); assert.equal(view.replies.at(-1).decision, 'acceptForSession');
  const failed = permit(approval(), { allows: false });
  assert.equal(failed.button('acceptForSession').disabled, true);
  assert.match(failed.node.textContent, /확인하지 못해 누를 수 없습니다/);
  assert.equal(permit(approval({ choices: ['accept', 'decline', 'cancel'] })).reads.length, 0, 'nothing is read when it is not offered');
});

test('what the wider yes would allow is read again when the read was cut off, and once only when it failed', () => {
  const view = permit(approval(), { allows: null });
  view.reads[0].done(undefined); view.node = view.redraw(); assert.equal(view.reads.length, 2);
  view.reads[1].done(['모든 명령']); view.node = view.redraw(); assert.equal(view.button('acceptForSession').disabled, false);
  const failed = permit(approval(), { allows: false }); failed.redraw(); assert.equal(failed.reads.length, 1);
  // Both reads of the bridge: valid → what was read or false; cut off → undefined, and the talk is drawn again either way.
  const bridge = section('      async readSessionAllows({', '      async replyApproval({');
  assert.equal(bridge.match(/done\(epochScope\.valid\(token\) \? \w+ : undefined\);\n\s+epochScope\.finish\(token\); emit\(\);/g)?.length, 2);
});

test('every file of a change is named with what happens to it, and a long list folds and says how many more there are', () => {
  const change = (i, extra = {}) => ({ path: `/work/${i}.txt`, kind: 'delete', ...extra });
  const few = permit(approval({ kind: 'fileChange', command: null, changes: [change(1, { kind: 'add' }), change(2, { kind: 'update' }), change(3), change(4, { kind: 'update', movePath: '/work/old/4.txt' })] }));
  assert.ok(few.node.textContent.includes('/work 안의 파일 4개\n새 파일 · 1.txt\n수정 · 2.txt\n삭제 · 3.txt\n이름 바꿈 · 4.txt → old/4.txt'));
  assert.equal(id(few.node, 'chat-approval-files')[0].all.some(node => node.tag === 'details'), false);
  const many = permit(approval({ kind: 'fileChange', command: null, changes: Array.from({ length: 120 }, (_, i) => change(i)) }));
  const list = view => id(view, 'chat-approval-files')[0], fold = view => list(view).all.find(node => node.tag === 'details');
  assert.match(list(many.node).textContent, /파일 120개/);
  assert.equal(fold(many.node).all.find(node => node.tag === 'summary').textContent, '외 112개 더');
  assert.match(fold(many.node).textContent, /삭제 · 8\.txt[\s\S]*삭제 · 119\.txt/, 'the folded ones are named from the same folder');
  assert.equal(fold(many.node).attributes.open ?? null, null);
  fold(many.node).on.toggle({ currentTarget: { open: true } });
  assert.equal(fold(many.redraw()).attributes.open, '', 'what was unfolded stays unfolded');
});

test('the unfolded files stand whole, with no small scroll of their own that could keep some of them unseen', () => {
  const rules = css.split('\n').filter(line => line.includes('.egd-codex-approval-files'));
  assert.ok(rules.length); for (const rule of rules) assert.doesNotMatch(rule, /max-height|overflow: (?:auto|hidden|scroll)/);
});

test('lines and spaces of a request are drawn as they were written', () => {
  const rules = css.split('\n').filter(line => /\.egd-codex-approval-(?:pending|ask|files|session)/.test(line));
  const asWritten = ':root.egd-design-virtual :is(.egd-codex-approval-pending, .egd-codex-approval-ask) p { white-space: pre-wrap; }';
  assert.ok(rules.includes(asWritten));
  for (const rule of rules) assert.doesNotMatch(rule, /white-space: pre-line/);
  assert.ok(css.indexOf('.egd-codex-approval-pending :is(button, p) {') < css.indexOf(asWritten), 'it comes after the rule it corrects');
});

test('files of one folder name it once and whole; a path stays whole wherever the short one could mislead', () => {
  const told = (paths, home) => { const { head, lines } = ChatState.approvalFilesInTalk({ changes: paths.map(path => Array.isArray(path) ? { path: path[0], kind: 'update', movePath: path[1] } : { path, kind: 'update' }) }, home); return [head, ...lines]; };
  assert.deepEqual(told(['/d/견적/2026/1.md', '/d/견적/지난/2.md', ['/d/견적/2026/3.md', '/d/견적/보관/3.md']]),
    ['/d/견적 안의 파일 3개', '수정 · 2026/1.md', '수정 · 지난/2.md', '이름 바꿈 · 2026/3.md → 보관/3.md'], 'the nearest folder they share');
  assert.deepEqual(told(['/d/a/1.md', ['/d/a/2.md', '/d/b/2.md'], ['/d/a/3.md', '/d/a/../b/3.md'], ['/d/a/4.md', '/d/ab/4.md']]),
    ['/d/a 안의 파일 4개', '수정 · 1.md', '이름 바꿈 · /d/a/2.md → /d/b/2.md', '이름 바꿈 · /d/a/3.md → /d/a/../b/3.md', '이름 바꿈 · /d/a/4.md → /d/ab/4.md'], 'a move out of the folder is whole');
  assert.deepEqual(told(['/d/a/1.md', '/d/ab/2.md']), ['/d 안의 파일 2개', '수정 · a/1.md', '수정 · ab/2.md'], 'folders are compared by name, not by letters');
  for (const [paths, home] of [[['/a/1.md', '/b/2.md']], [['/\x55sers/me/a/1.md', '/\x55sers/me/b/2.md']], [['/\x55sers/me/a/1.md', '/\x55sers/you/b/2.md']], [['/vol/me/a/1.md', '/vol/me/b/2.md'], '/vol/me'], [['/vol/me/1.md', '/vol/you/2.md'], '/vol/me'],
    [['/d/a/1.md', '/d/a/../../etc/2.md']], [['/d/a/1.md', '/d/a//2.md']], [['/d/a/1.md', 'a/2.md']]])
    assert.deepEqual(told(paths, home), ['파일 2개', ...paths.map(path => `수정 · ${path}`)], paths.join(' '));
  assert.deepEqual(told(['/d/a/1.md']), ['', '수정 · /d/a/1.md'], 'one file needs no count');
  assert.deepEqual(ChatState.approvalFilesInTalk({ paths: ['/d/a/1.md', '/d/a/2.md'] }), { head: '/d/a 안의 파일 2개', lines: ['1.md', '2.md'] });
  // The record keeps every path whole.
  assert.deepEqual(ChatState.approvalFileLines({ changes: [{ path: '/d/a/1.md', kind: 'add' }] }), ['새 파일 · /d/a/1.md']);
  assert.match(section('  function renderCodexActivityPanel(', '  function closeCodexActivityPanel('), /codexApprovalFiles\(approval\)/);
});

test('a request that cannot be allowed does not say that it runs, and permissions beyond the command stand under one line', () => {
  const held = '작업 위치가 너무 길어 끝까지 보여 드릴 수 없어서 허용할 수 없습니다.', no = permit(approval({ choices: ['decline', 'cancel'], reason: held, acceptDisabledReason: held, extraFacts: ['실행할 환경: remote-1'] }));
  assert.ok(no.node.textContent.includes('작업 위치: /work\n실행할 환경: remote-1'));
  assert.doesNotMatch(no.node.textContent, /에서 실행합니다/);
  const more = '이 명령에 더 허용하는 것', one = permit(approval({ extraFacts: [`${more} · 네트워크 사용`] }));
  assert.ok(one.node.textContent.includes(`/work 폴더에서 실행합니다\n${more} · 네트워크 사용`));
  const many = permit(approval({ extraFacts: ['실행할 환경: remote-1', `${more} · 네트워크 사용`, `${more} · 쓰기: /work/보관 (폴더이면 그 안의 모든 파일)`] }));
  assert.ok(many.node.textContent.includes(`/work 폴더에서 실행합니다\nremote-1 환경에서 실행합니다\n${more}\n· 네트워크 사용\n· 쓰기: /work/보관 (폴더이면 그 안의 모든 파일)`));
});

test('a computer question says which answers a yes would give', () => {
  const card = { kind: 'computerElicitation', command: null, cwd: null, reason: '메모 앱을 써도 될까요?', choices: ['accept', 'decline'], fields: [
    { type: 'boolean', title: '화면 읽기', description: null, value: true, required: true }, { type: 'boolean', title: null, description: '파일 지우기', value: false, required: false },
    { type: 'enum', title: '창', description: null, options: [{ label: '앞 창' }, { label: '모든 창' }], choice: 1, required: true }, { type: 'enum', title: null, description: null, options: [{ label: 'a' }], choice: null, required: false }] };
  const view = permit(approval(card));
  assert.ok(view.node.textContent.includes('허용하면 이렇게 답합니다\n· 화면 읽기: 예\n· 파일 지우기: 아니요\n· 창: 모든 창\n· 물음 4: 고르지 않음'));
  assert.equal(view.button('accept').disabled, false);
  assert.doesNotMatch(permit(approval({ ...card, fields: [] })).node.textContent, /이렇게 답합니다/);
});

test('why a request cannot be allowed is said once, wherever the Agent put it', () => {
  const why = '작업 위치가 너무 길어 끝까지 보여 드릴 수 없어서 허용할 수 없습니다.';
  for (const reason of [why, `목록을 봅니다\n${why}`, '목록을 봅니다'])
    assert.equal(permit(approval({ choices: ['decline', 'cancel'], reason, acceptDisabledReason: why })).node.textContent.split(why).length, 2, reason);
});

test('what a yes would open besides is said with the other facts', () => {
  assert.ok(permit(approval({ cwdMoves: true })).node.textContent.includes('/work 폴더에서 실행합니다 (앞에서 다른 폴더로 옮겼다면 그 폴더)'));
  const view = permit(approval({ scope: 'session', extraFacts: ['실행할 환경: remote-1', '이번 연결 세션 동안 이 폴더 안의 모든 파일에 쓰기 허용: /work'] }));
  assert.ok(view.node.textContent.includes('/work 폴더에서 실행합니다\nremote-1 환경에서 실행합니다\n이번 연결 세션 동안 이 폴더 안의 모든 파일에 쓰기 허용: /work'));
  assert.doesNotMatch(view.node.textContent, /이번 요청/);
});

test('a request to the network says where once, in the words of the talk', () => {
  const view = permit(approval({ reason: 'Network access: https bada.example (this request). 단가표를 받으려고 합니다.', networkApprovalContext: { protocol: 'https', host: 'bada.example' } }));
  assert.doesNotMatch(view.node.textContent, /Network access/);
  assert.match(view.node.textContent, /단가표를 받으려고 합니다\./);
  assert.match(view.node.textContent, /bada\.example에 연결합니다 \(https\)/);
  assert.equal(view.button('accept').textContent, '이번만 허용');
});

test('a question answered here stays in the talk with my words, and a secret is only said to have gone', () => {
  const said = new Map(), run = runWith([choice('업체'), words('비밀번호', { isSecret: true })]);
  const h = vm.runInNewContext(`${section('  const askedInTalk = new Map();', '\n  // What a question does with its answers')}; ({ rememberAsked, answeredInTalk, answeredInTalkRow })`,
    { ChatState, el, userInputSaid: said, userInputDraftKey: (run, id) => `${run.conversationId}/${run.runId}/${id}`, Date });
  h.rememberAsked(run, run.pendingUserInputs[0]);
  said.set('c/r/u', { 업체: '하늘테크로 해 줘' });
  assert.equal(h.answeredInTalk([run]).length, 0, 'while it is open the question itself shows it');
  run.pendingUserInputs = [];
  assert.equal(h.answeredInTalk([{ ...run, runId: 'other' }]).length, 0);
  const text = h.answeredInTalkRow(h.answeredInTalk([run])[0]).textContent;
  assert.equal(text, '업체?하늘테크로 해 줘비밀번호?비공개 답변 전달됨');
  said.clear(); assert.equal(h.answeredInTalk([run]).length, 0, 'a skipped question leaves nothing');
});

test('a chat card seen from far or folded says that its Agent waits for me', () => {
  const card = new Node('section'), body = new Node('div'); body.card = card;
  let runs = [];
  const mark = vm.runInNewContext(`(${section('  function markChatWaits(body', '\n\n  // May what is typed').trim()})`, { ChatState, el, normalizeHudView: value => value, getCodexThreadById: () => ({ id: 't' }), codexRuns: () => runs });
  const codex = { hudView: 'conversation', activeThreadId: 't', planProposals: {}, taskBoard: null };
  mark(body, codex); assert.equal(card.children.length, 0);
  runs = [runWith([choice('업체')])]; mark(body, codex); assert.equal(card.textContent, '답변 대기');
  runs = [runWith([], { pendingUserInputs: [], pendingApprovals: [approval()] })]; mark(body, codex);
  assert.equal(card.textContent, '승인 대기'); assert.equal(card.children.length, 1);
  runs = []; mark(body, codex); assert.equal(card.children.length, 0, 'it goes when nothing waits');
  assert.match(css, /\[data-egd-pages-far\] #egd-canvas-layer > \.egd-chat-card > \.egd-chat-waits/);
  const [, past, inset] = css.match(/\.egd-chat-waits \{\n[^}]*right: calc\(-(\d+)px[^}]*padding: 0 (\d+)px;/);
  assert.ok(inset - past >= 4, 'the line round a chosen card, drawn over its edge, takes no letter');
});

test('in a small window the bottom bar never lies over the input line: only the drawn height gives way, never the place or the saved size', () => {
  const state = { zoom: 1, zoomTarget: 1, pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 } }, win = { innerHeight: 720, innerWidth: 1280, getComputedStyle: () => ({ minHeight: '420px', borderTopWidth: '1px', borderBottomWidth: '1px' }) };
  const dock = { left: 494, right: 787, top: 662, bottom: 708, width: 293, height: 46 }, root = { dataset: {} };
  const fit = vm.runInNewContext(`${section('  function chatFloorHeight(card', '\n  function spawnCodexChatCard(')}; fitCodexChatCardToReadableViewport`, { state, window: win, ZOOM_MAX: 2.5, CHAT_ZOOM_GAP: 8,
    document: { documentElement: root, getElementById: id => id === 'egd-dock' ? { getBoundingClientRect: () => dock } : null }, visibleChatZoomRect: () => null, parsePxNumber: (value, fallback = 0) => Number.parseFloat(value) || fallback });
  const card = { classList: { contains: () => false }, style: { left: '720px', top: '188px', width: '420px', height: '532px', maxHeight: '' },
    getBoundingClientRect() { const top = Number.parseFloat(this.style.top) * state.zoom, left = Number.parseFloat(this.style.left) * state.zoom; return { left, right: left + 422 * state.zoom, top }; } };
  const safe = { height: 532 }, bottom = () => Number.parseFloat(card.style.top) + 2 + Math.min(Number.parseFloat(card.style.height), Number.parseFloat(card.style.maxHeight) || Infinity);
  assert.equal(fit(card, safe, 14), true); assert.ok(bottom() <= dock.top - 8, 'it ends above the bar');
  assert.deepEqual([card.style.left, card.style.top, card.style.height], ['720px', '188px', '532px']);
  assert.equal(fit(card, safe, 14), false, 'and stays so');
  card.style.left = '820px'; fit(card, safe, 14); assert.ok(bottom() > dock.top && bottom() <= win.innerHeight - 8, 'beside the bar only the window edge counts');
  // While the Desk moves, or is looked at from far, a card does not change its height under the eye.
  card.style.left = '720px'; root.dataset.egdPanDragging = 'true'; const held = card.style.maxHeight; fit(card, safe, 14); assert.equal(card.style.maxHeight, held); delete root.dataset.egdPanDragging;
  state.zoom = state.zoomTarget = 0.45; fit(card, safe, 14); assert.equal(card.style.maxHeight, ''); state.zoom = state.zoomTarget = 1;
  // Too low on the Desk to stay usable above the bar: it keeps its size, as a person put it there.
  card.style.top = '300px'; fit(card, safe, 14); assert.equal(card.style.maxHeight, '');
  win.innerHeight = 900; dock.top = 842; card.style.top = '188px'; fit(card, safe, 14); assert.equal(card.style.maxHeight, '', 'a taller window gives the height back');
});

test('a request that ended before the answer reached it stays with the reason and nothing to press, and is no longer said to be waited for', () => {
  const why = '이 요청은 이미 끝나서 허용할 수 없습니다. 아직 필요하면 다시 해 달라고 적어 주세요.', value = approval({ masked: true, scope: undefined }), view = permit(value);
  assert.ok(view.button('accept'));
  Object.assign(value, { stale: true, error: why });
  const ended = view.redraw();
  assert.ok(ended.textContent.includes(value.command), 'what was asked is still read');
  assert.ok(ended.textContent.endsWith(why));
  assert.equal(ended.all.filter(node => node.tag === 'button').length, 0);
  assert.doesNotMatch(ended.textContent, /불러오고 있습니다|거절하거나 취소할 수/, 'nothing is promised that can no longer be done');
  assert.doesNotMatch(permit(approval({ reason: '', stale: true, error: why })).node.textContent, /묻고 있습니다/);

  const run = runWith([], { pendingUserInputs: [], pendingApprovals: [value] });
  const rows = vm.runInNewContext(`${section('            const workingAskProps = (row, run) => {', '\n            const displayKey = ')}; workingAskProps`,
    { ChatState, ChatStatusView: { waitingAsk: () => null, waitingMoreText: () => '' }, userInputActions: () => ({}), codexApprovalAsk: () => 'bubble', activeThread: { id: 't' }, thread: { id: 't' }, roomRuns: [run], codexBridge: {} });
  const working = ChatState.agentWorkingView(run);
  assert.equal(working.state, 'working', 'the Agent goes on: it does not wait for a yes any more');
  assert.deepEqual([rows(working, run).asked.length, !!rows(working, run).asking], [1, false], 'the reason stands in the talk, over the line that says the Agent works');
  run.pendingApprovals = [{ ...value, error: null }]; assert.equal(rows(working, run).asked.length, 0, 'one kept from an earlier run says nothing');
  const { label, count } = vm.runInNewContext(`${section('  function codexRunLabel(run) {', "\n  // The person's own message")}${section('  function codexActivityButtonLabel(run) {', '\n\n  const liveManualSendOwners')}; ({ label: codexRunLabel, count: codexActivityButtonLabel })`,
    { ChatState, state: { codex: { connected: true } } });
  assert.deepEqual([label(run), count(run)], ['응답 중', '활동 기록']);
  run.pendingApprovals.push(approval({ approvalId: 'next' }));
  assert.deepEqual([ChatState.agentWorkingView(run).state, label(run), count(run)], ['approval', '승인 대기', '활동 기록 · 승인 1건'], 'one that waits is still said');
});
