// The list of rooms says in the room's own row what its run is doing, so nothing lies over a name; and a run that waits for the person never says it is writing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as ThreadRouting from '../overlay/resources/EGDeskThreadRouting.sys.mjs';

const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a > 0 && b > a, from); return src.slice(a, b); };
const room = (id, last, more = {}) => ({ id, title: id, type: 'dm', messages: last ? [last] : [], unreadCount: 0, ...more });
const run = (threadId, more = {}) => ({ runId: `run-${threadId}`, conversationId: `c-${threadId}`, localThreadId: threadId, status: 'running', ...more });
const asks = (question, more = {}) => ({ pendingUserInputs: [{ userInputId: 'u1', status: 'pending', questions: [{ questionId: 'q1', question }], ...more }] });
const permit = (more = {}) => ({ pendingApprovals: [{ approvalId: 'a1', status: 'pending', ...more }] });
const mine = { role: 'user', content: '발주서 보내 줘' };

class Node {
  constructor(tag, props, children) { this.tag = tag; this.props = props || {}; this.children = children.filter(child => child != null); }
  addEventListener() {}
  appendChild(node) { this.children.push(node); return node; }
  append(...nodes) { this.children.push(...nodes); }
}
const all = node => typeof node === 'string' ? [] : [node, ...node.children.flatMap(all)];
const text = node => typeof node === 'string' ? node : node.children.map(text).join('');

// The rows as they are drawn, from the production source. `runs`: what the engines are doing.
function rows(threads, runs, codex = {}) {
  const state = { codex: { connected: true, threadMenu: null, threads, chatProtocol: { runs: Object.fromEntries(runs.map(item => [item.runId, item])) }, planProposals: null, ...codex } };
  const given = { state, codex: state.codex, ChatState: codex.ChatState || ChatState, ThreadRouting, stripMarkdown: value => value, codexThreadKindMeta: () => ({ emptyPreview: '아직 메시지가 없습니다' }),
    el: (tag, props, ...children) => new Node(tag, props, children), activeThread: null, codexBridge: {}, query: '', openRoomFromKeyboard() {}, renderThreadMenu() {}, formatRelativeTime: () => '방금',
    codexThreadAgentProfile: () => ({ label: 'Codex' }), engineContext: { engines: [] }, codexThreadSessionKey: () => 'fresh', buildCodexThreadKindBadge: () => null, buildCodexSessionBadge() {}, renderEngineBadge() {} };
  const section = new Function(...Object.keys(given), `${cut('  function codexThreadPreview(thread) {', '  // A room row is a div that holds its own menu button')}
    ${cut('  function codexRuns(thread) {', '  function codexCurrentRun(')}\nconst bindChatRoomRowKeys = () => {};
    ${cut('      const renderThreadSection = ', '\n\n      threadRail.appendChild(renderThreadSection(')}\nreturn renderThreadSection(null, codex.threads);`)(...Object.values(given));
  return all(section).filter(node => String(node.props.class).startsWith('egd-codex-thread-item ') || node.props.class === 'egd-codex-thread-item')
    .map(node => ({ line: text(all(node).find(child => child.props.class === 'egd-codex-thread-preview')), label: node.props['aria-label'], node }));
}

test('a room at work says so at the head of its last line, and one that waits for the person never says it is writing', () => {
  const [writing, waiting, allowing, still] = rows([room('발주', mine), room('업체', mine), room('메일', mine), room('조용한 방', mine)],
    [run('발주'), run('업체', asks('어느 업체로 할까요?')), run('메일', permit()), run('조용한 방', { status: 'completed' })]);
  assert.equal(writing.line, '답변 작성 중 · 나: 발주서 보내 줘');
  assert.match(waiting.line, /^답변 대기 · /);
  assert.match(allowing.line, /^승인 대기 · /);
  assert.equal(still.line, '나: 발주서 보내 줘');
  assert.match(waiting.label, /^업체 · 답변 대기 · /, 'a screen reader hears it too');
  assert.equal(still.label, '조용한 방 · 나: 발주서 보내 줘');
});

test('what is over, was answered or cannot be known is not said to be going on', () => {
  const line = (more, codex) => rows([room('방', mine)], [run('방', more)], codex)[0].line;
  assert.match(line(asks('?', { status: 'replySent' })), /^답변 작성 중 · /, 'answered: it writes again');
  assert.match(line(permit({ stale: true })), /^답변 작성 중 · /);
  for (const [more, codex] of [[{ localHistory: true }], [{ stopUnconfirmed: true }], [{}, { connected: false }],
    // The line to the engine was cut: what it waited with cannot be answered from here any more.
    [{ status: 'unknown', ...permit() }], [{ status: 'unknown' }]]) assert.equal(line(more, codex), '나: 발주서 보내 줘', JSON.stringify(more));
  assert.match(rows([room('둘', mine)], [run('둘'), { ...run('둘', asks('?')), runId: 'second' }])[0].line, /^답변 대기 · /, 'of two Agents at work the one that waits is said');
});

test('the room that waits for an answer shows the question, set apart by its ink only', () => {
  const [waiting, writing] = rows([room('업체', mine), room('발주', mine)], [run('업체', asks('어느 업체로\n보낼까요?')), run('발주')]);
  assert.equal(waiting.line, '답변 대기 · 어느 업체로 보낼까요?');
  assert.equal(waiting.label, '업체 · 답변 대기 · 어느 업체로 보낼까요?');
  const marked = item => all(item.node).filter(node => node.props.class === 'egd-codex-thread-waits').map(text);
  assert.deepEqual([marked(waiting), marked(writing)], [['답변 대기'], []]);
  assert.equal(rows([room('긴 물음', mine)], [run('긴 물음', asks('가'.repeat(300)))])[0].line.length, '답변 대기 · '.length + 70);
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  assert.match(css, /\.egd-codex-thread-preview > \.egd-codex-thread-waits \{ color: var\(--egd-on-surface\); font-weight: 600; \}/);
});

test('what waits for a yes after its run is over is said too, and is gone once it was answered', () => {
  const over = run('방', { status: 'completed' });
  const plan = status => ({ planProposals: { plans: [{ planId: 'p1', conversationId: 'c-방', status, order: 1 }] } });
  const line = codex => rows([room('방', mine, { conversationId: 'c-방' })], [over], codex)[0].line;
  assert.equal(line(plan('proposed')), '승인 대기 · 나: 발주서 보내 줘');
  assert.equal(line(plan('accepted')), '나: 발주서 보내 줘');
  const held = waiting => ({ ChatState: { ...ChatState, heldAskView: () => ({ waiting }) } });
  assert.deepEqual([line(held(true)), line(held(false))], ['승인 대기 · 나: 발주서 보내 줘', '나: 발주서 보내 줘']);
});

test('the tag of a run that waits for the person says that it waits, and writes again once it was answered', () => {
  const said = [], card = {};
  const state = { codex: { connected: true, chatProtocol: { runs: {} } } };
  const event = new Function('state', 'ChatState', 'AgentOn', 'SurfaceAttention', 'agentOnsitePresenceOn', 'agentOnsiteRunIdentity', 'agentOnsiteChatCardForRun', 'agentOnsiteSyncCardWithRun', 'agentOnsiteTerminalCardsForRun',
    `${cut('  // What a run is doing now', '  // The same for a room.')}\n${cut('  function agentOnsiteChatEvent(event, run) {', '\n  function ')}\nreturn agentOnsiteChatEvent;`)(
    state, ChatState, AgentOn, { onsiteRunSignal: value => value.signal || null }, () => true, () => ({ name: 'Codex', profileId: 'codex' }), () => card, (_, fact) => said.push(fact.statusText), () => []);
  const started = { signal: { runId: 'run-방', state: 'working' } };
  event(started, run('방'));
  event({}, run('방', asks('어느 업체로 할까요?')));
  event(started, run('방', asks('어느 업체로 할까요?')));
  event({}, run('방', permit()));
  event({}, run('방', asks('?', { status: 'replySent' })));
  event({ signal: { runId: 'run-방', state: 'failed' } }, run('방', asks('?')));
  assert.deepEqual(said, ['답변 작성 중', '답변 대기', '답변 대기', '승인 대기', '답변 작성 중', '작업 실패']);
});

test('over the list of rooms the tag is not seen; on a folded card it is', () => {
  const said = list => new Function('window', `${cut('  function agentOnsiteSaidInChat(card) {', '  function agentOnsiteSyncChatBadge(')}\nreturn agentOnsiteSaidInChat;`)({ innerWidth: 1440, innerHeight: 900 })({
    _egdOnsiteThreadId: '방', classList: { contains: name => name === 'egd-chat-card' },
    querySelector: selector => selector === '.egd-codex-thread-home-foot' ? { closest: () => ({ getBoundingClientRect: () => ({ left: 820, right: 1180, ...list, height: list.bottom - list.top }) }) } : null });
  assert.equal(said({ top: 110, bottom: 640 }), true);
  assert.equal(said({ top: 110, bottom: 1200 }), true, 'the names at the top of it are in view');
  assert.equal(said({ top: 0, bottom: 0 }), false, 'folded: there are no rows to say it');
});

test('a room whose last run ended with no answer says so until the next message, and one the person stopped does not', () => {
  const line = (...runs) => rows([room('방', mine)], runs)[0].line;
  assert.equal(line(run('방', { status: 'unavailable', ...asks('?') })), '연결 끊김 · 나: 발주서 보내 줘');
  assert.equal(line(run('방', { status: 'failed', error: { code: 'RUNTIME_LOST' } })), '연결 끊김 · 나: 발주서 보내 줘');
  assert.equal(line(run('방', { status: 'failed' })), '작업 실패 · 나: 발주서 보내 줘');
  for (const status of ['interrupted', 'cancelled', 'completed']) assert.equal(line(run('방', { status })), '나: 발주서 보내 줘', status);
  assert.equal(line(run('방', { status: 'failed', localHistory: true })), '나: 발주서 보내 줘', 'what was kept from another day is not news');
  assert.match(line(run('방', { status: 'failed' }), { ...run('방'), runId: 'again' }), /^답변 작성 중 · /, 'asked again: it writes');
  assert.equal(line(run('방', { status: 'failed' }), { ...run('방', { status: 'completed' }), runId: 'again' }), '나: 발주서 보내 줘');
});

test('a run on its way to stop says so, as the conversation itself does', () => {
  const line = more => rows([room('방', mine)], [run('방', more)])[0].line;
  for (const more of [{ stopRequested: true }, { stopPending: true }, { status: 'stopping' }]) assert.equal(line(more), '중지하는 중 · 나: 발주서 보내 줘', JSON.stringify(more));
  assert.match(line({ stopRequested: true, ...permit() }), /^승인 대기 · /, 'what waits for the person is said first, as inside');
});

test('of several questions the row shows the first one not answered yet', () => {
  const doing = saved => new Function('state', 'ChatState', 'userInputDrafts', 'userInputDraftKey', `${cut('  // What a run is doing now', '  // The same for a room.')}\nreturn codexRunDoing;`)(
    { codex: { connected: true } }, ChatState, new Map(saved ? [['k', saved]] : []), () => 'k')(run('방', { pendingUserInputs: [{ userInputId: 'u1', status: 'pending',
    questions: [{ questionId: 'q1', question: '어느 업체로 할까요?' }, { questionId: 'q2', question: '언제 받을까요?' }] }] })).asked;
  assert.equal(doing(null), '어느 업체로 할까요?');
  assert.equal(doing([{ questionId: 'q1', settled: true }, { questionId: 'q2' }]), '언제 받을까요?');
  assert.equal(doing([{ questionId: 'q1', choice: 0 }]), '어느 업체로 할까요?', 'chosen, not settled');
});

test('the old name of a conversation still finds every one of them, old and new, and no Board', () => {
  const found = (thread, query) => new Function('ChatState', 'RailSearchView', 'codexThreadAgentProfile', 'codexThreadKindLabel', 'codexThreadLongLabel', 'codexThreadSessionLabel', 'codexThreadToolMode', 'codexThreadPreview',
    `${cut('  function codexThreadMatchesQuery(thread, query) {', '\n  function normalizeThreadFilter(')}\nreturn codexThreadMatchesQuery;`)(ChatState, { textMatch: (text, q) => (text.toLowerCase().includes(q) ? 1 : 0) },
    () => ({ label: 'Codex' }), () => '대화', () => '대화', () => '', () => '', () => '')(thread, query);
  assert.deepEqual(['DM', 'agent dm'].map(query => found({ title: '발주', type: 'dm', subtitle: '대화 · Codex' }, query)), [1, 1]);
  assert.equal(found({ title: '주간', type: 'group', subtitle: '보드 스레드 · 멤버 2명' }, 'DM'), 0);
});
