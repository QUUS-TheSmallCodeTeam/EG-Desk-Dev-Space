// 'From this conversation' ends on the answer that was asked for: the conversation log is drawn and takes its place in the next frame, and the answer is shown after that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
import * as AgentChatList from '../overlay/resources/EGDeskAgentChatList.sys.mjs';
import * as AgentTalkStream from '../overlay/resources/EGDeskAgentTalkStream.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return source.slice(i, j);
};
// The real lines: asking for the answer, opening its conversation, keeping the reading place over a draw, and taking it in the next frame.
const reveal = cut('  function revealChatAnswer(source) {', '  // What the ontology window gets for this lane');
const openRoom = cut('  function openCodexThreadFromRailSearch(threadId) {', '  // Chosen by name from so far away');
const stream = cut('  function agentStreamActiveFor(', '  function openAgentProjectReask(');
const keepPlace = cut('      const messageState = pendingMessageScroll?.element === oldMessages', '      composerObserver?.disconnect();\n      composerObserver = null;\n      const focusState');
const takePlace = cut('      const msgEl = body.querySelector(".egd-codex-messages");', '      else pendingMessageScroll = null; // no log drawn');

const ROW = 120, HEIGHT = 560;
const room = (id, conversationId, base) => ({ id, type: 'dm', conversationId, profileEnabled: true, agentProfileId: 'p-jian', messages: Array.from({ length: 10 }, (_, i) => (
  { id: `${id}-m${i}`, role: i % 2 ? 'assistant' : 'user', answerId: i % 2 ? `${id}-a${i}` : undefined, conversationId, createdAt: base + i * 10, content: 'x' })) });

function desk({ on, beside = false, offscreen = false, later = false, startTop = null, openFails = false }) {
  let now = 1000, log = null, openedAt = null;
  const frames = [], timers = [], kept = [], threads = [room('room-sky', 'conv-sky', 100), room('room-sea', 'conv-sea', 105)];
  const sea = threads[1], unread = sea.messages;
  if (later) sea.messages = [];
  const state = { hudOpen: false, hudApp: 'chat', panTarget: { x: 0, y: 0 }, zoomTarget: 1,
    codex: { activeThreadId: 'room-sky', hudView: 'conversation', chatDockMode: 'canvas', chatCardEntityId: 'card-1', threads } };
  const drawLog = () => {
    const open = threads.find(item => item.id === state.codex.activeThreadId);
    const said = (on ? threads : [open]).flatMap(item => item.messages.map(message => ({ message, room: item }))).sort((a, b) => a.message.createdAt - b.message.createdAt);
    const last = role => open.messages.filter(item => item.role === role).at(-1)?.id || '';
    const node = { isConnected: true, clientHeight: HEIGHT, offsetHeight: HEIGHT, scrollHeight: Math.max(HEIGHT, said.length * ROW), top: 0,
      get scrollTop() { return this.top; }, set scrollTop(value) { this.top = Math.max(0, Math.min(this.scrollHeight - HEIGHT, Number(value) || 0)); },
      getBoundingClientRect: () => ({ top: 0, bottom: HEIGHT, height: HEIGHT, left: 0, right: 400, width: 400 }),
      dataset: { threadId: open.id, lastUserMessageId: last('user'), lastAnswerId: last('assistant') }, appendChild() {}, addEventListener() {}, querySelector: () => null, _egdOpenedAt: openedAt };
    node.rows = said.map(({ message, room: of }, index) => {
      const stack = { dataset: {}, classList: { add() {}, remove() {} }, scrollIntoView: () => { if (node.isConnected) node.scrollTop = index * ROW + ROW / 2 - HEIGHT / 2; } };
      return { dataset: on ? { messageId: message.id, threadId: of.id } : { messageId: message.id }, stack, closest: () => null, querySelector: selector => (selector.includes('message-stack') ? stack : null),
        getBoundingClientRect: () => ({ top: index * ROW - node.top, bottom: (index + 1) * ROW - node.top, height: ROW }) };
    });
    node.querySelectorAll = () => node.rows;
    return node;
  };
  const card = id => ({ id, isConnected: true, dataset: {} });
  const context = vm.createContext({ state, ChatHistoryView, AgentChatList, AgentTalkStream, Date: { now: () => now },
    body: { querySelector: selector => (selector === '.egd-codex-messages' ? log : null) },
    document: { querySelectorAll: selector => (selector === '[data-testid="chat-message"]' ? [...kept, log].flatMap(item => item.rows) : []), getElementById: id => (id === state.codex.chatCardEntityId ? card(id) : null) },
    getCodexThreadById: (codex, id) => codex.threads.find(item => item.id === id) || null, agentRoomEmpty: () => false, agentProjectsOn: () => on, agentListOn: () => on,
    recordChatCard: () => card('card-1'), spawnCodexChatCard: () => card('card-1'), revealRecordChatCard: () => offscreen, transitionFocusForTargetCard: () => true, revealOpenCanvasCard() {},
    chatCardShowing: () => { if (openFails) throw new Error('no card'); return null; }, writeInChatCard() {}, goToChatCard() {},
    // A conversation from elsewhere opens on a card of its own beside the one written in, which keeps its log.
    chatRoomBeside: () => (beside ? () => { kept.push(context.oldLog); state.codex.chatCardEntityId = 'card-2'; log = null; context.draw(); } : null),
    ontologyRecordLinks: { answerFlashMs: () => 1200 }, requestAnimationFrame: run => frames.push(run), window: { setTimeout: (run, ms) => timers.push({ at: now + ms, run }) },
    newLog: () => { if (log) log.isConnected = false; log = drawLog(); }, oldLog: null });
  vm.runInContext(`
    let pendingMessageScroll = null, newMessageNotice = null;
    ${stream}
    ${reveal}
    ${openRoom}
    globalThis.draw = () => {
      const activeThread = getCodexThreadById(state.codex, state.codex.activeThreadId);
      const oldMessages = body.querySelector('.egd-codex-messages');
      ${keepPlace}
      newLog();
      ${takePlace}
    };
    state.codexBridge = { redrawForRunProjectTalk() { draw(); }, selectThread(id) { state.codex.activeThreadId = id; draw(); } };
    globalThis.ask = source => revealChatAnswer(source);
    globalThis.waiting = () => revealChatAnswer.pending || null;
  `, context);
  const frame = () => {
    for (const run of frames.splice(0)) run();
    now += 16;
    for (const due of timers.filter(item => item.at <= now)) { timers.splice(timers.indexOf(due), 1); due.run(); }
  };
  context.draw(); frame(); frame();
  if (startTop !== null) log.scrollTop = startTop;
  context.oldLog = log;
  return { log: () => log, frame, opened: (place) => { openedAt = place; }, open: id => state.codexBridge.selectThread(id), draw: () => context.draw(), waiting: () => context.waiting(), arrive: () => { sea.messages = unread; context.draw(); },
    ask: (roomId, i) => context.ask({ conversationId: threads.find(item => item.id === roomId).conversationId, answerId: `${roomId}-a${i}` }) };
}
// The asked answer is in view, marked, and nothing waits any more; `frames` later it still is.
function shows(at, id) {
  const row = at.log().rows.find(item => item.dataset.messageId === id), rect = row.getBoundingClientRect();
  return { inView: rect.top >= 0 && rect.bottom <= HEIGHT, marked: row.stack.dataset.fromRecord === 'true', waiting: !!at.waiting() };
}
const SHOWN = { inView: true, marked: true, waiting: false };

test('an answer of another conversation in the same Agent log stays in view after the log has taken its place', () => {
  for (const startTop of [null, 900]) {
    const at = desk({ on: true, startTop });
    assert.equal(shows(at, 'room-sea-m1').inView, false, 'it starts out of view');
    assert.equal(at.ask('room-sea', 1), true);
    at.frame();
    assert.deepEqual(shows(at, 'room-sea-m1'), SHOWN, `from ${startTop ?? 'the end'}`);
    for (let i = 0; i < 60; i++) at.frame();
    assert.equal(shows(at, 'room-sea-m1').inView, true, 'nothing moves it back');
  }
});

test('draws that fall in the same frame do not take the answer away, and a Chat brought in from off screen shows it when the camera has arrived', () => {
  const busy = desk({ on: true });
  busy.ask('room-sea', 1); busy.draw(); busy.draw(); busy.frame();
  assert.deepEqual(shows(busy, 'room-sea-m1'), SHOWN);
  const away = desk({ on: true, offscreen: true });
  away.ask('room-sea', 1); away.frame();
  assert.equal(shows(away, 'room-sea-m1').marked, false, 'not while the camera is on its way');
  for (let i = 0; i < 40; i++) away.frame();
  assert.deepEqual(shows(away, 'room-sea-m1'), SHOWN);
});

test('with the Agent list off: another conversation opened in the same card, and on a card of its own beside it, both end on the answer', () => {
  for (const beside of [false, true]) {
    const at = desk({ on: false, beside });
    assert.equal(at.ask('room-sea', 1), true);
    at.frame();
    assert.deepEqual(shows(at, 'room-sea-m1'), SHOWN, beside ? 'a card of its own' : 'the same card');
    for (let i = 0; i < 60; i++) at.frame();
    assert.equal(shows(at, 'room-sea-m1').inView, true);
  }
  const at = desk({ on: false, later: true });
  at.ask('room-sea', 1); at.frame();
  assert.equal(!!at.waiting(), true, 'its words are not here yet: the request waits');
  at.arrive(); at.frame();
  assert.deepEqual(shows(at, 'room-sea-m1'), SHOWN);
});

test('an answer of the conversation already open is shown at once, and a conversation that could not be opened leaves the request to the next draw', () => {
  for (const on of [true, false]) {
    const at = desk({ on });
    at.ask('room-sky', 1);
    assert.deepEqual(shows(at, 'room-sky-m1'), SHOWN, 'no draw is on its way: nothing to wait for');
  }
  const failed = desk({ on: false, openFails: true });
  assert.equal(failed.ask('room-sea', 1), true);
  assert.equal(!!failed.waiting(), true);
});

test('an older talk opened in a long log is shown where it ends; being read or written in, the log keeps its own place', () => {
  const at = desk({ on: true });
  const open = (id, opened) => { at.opened(opened); at.open(id); at.frame(); };
  const top = id => at.log().rows.find(row => row.dataset.messageId === id).getBoundingClientRect();
  // In the test's log the rooms are said in turn: 'room-sky-m4' is followed by twelve other messages.
  open('room-sea', { id: 'room-sky-m4', threadId: 'room-sky', end: true });
  assert.ok(Math.abs(top('room-sky-m4').bottom - HEIGHT) <= 12, `its last words stand at the foot: ${top('room-sky-m4').bottom}`);
  const place = at.log().scrollTop;
  at.opened(null); at.draw(); at.frame();
  assert.equal(at.log().scrollTop, place, 'drawn again it stays there');
  open('room-sky', null);
  assert.equal(at.log().scrollTop, at.log().scrollHeight - HEIGHT, 'a talk that ends the log is shown at its foot');
});
