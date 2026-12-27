// Heads begin where the words under them begin, what the hand brings comes at the other end, and a room of several is one press from the list and from a new conversation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
const icon = cls => `<svg class="${cls}" viewBox="0 0 24 24"></svg>`;
const chat = `<div id="chat" class="egd-canvas-card egd-desk-window egd-chat-card" style="position:absolute;left:660px;top:60px;width:420px;height:400px">
  <div class="egd-chat-card-head"><div class="egd-chat-card-header"><div class="egd-chat-card-title-group"><span class="egd-window-grip">${icon('egd-ui-icon')}</span></div></div></div>
  <div class="egd-chat-card-body"><div class="egd-codex-conversation-pane"><div class="egd-codex-conversation-hud-head" data-kind="dm"><button class="egd-codex-conversation-back">${icon('egd-ui-icon')}</button>
  <div class="egd-codex-conversation-hud-center"><h2 class="egd-codex-conversation-hud-title">견적 두 개 비교해 줘</h2></div><button class="egd-codex-conversation-menu-trigger" aria-expanded="false">${icon('egd-ui-icon')}</button></div></div></div></div>`;
const several = `<div class="egd-canvas-card egd-desk-window egd-chat-card" style="position:absolute;left:660px;top:480px;width:420px;height:200px"><div class="egd-chat-card-head"></div><div class="egd-chat-card-body"><div class="egd-codex-conversation-pane"><div class="egd-codex-thread-active-head">
  ${['free', 'bound'].map(kind => `<button id="${kind}" class="egd-codex-result-chip egd-codex-board-bind-chip${kind === 'bound' ? ' egd-codex-board-bind-chip-bound' : ''}"><span class="egd-codex-result-label">보드</span></button>`).join('')}
  <div class="egd-codex-thread-members-row"><div class="egd-codex-thread-members"></div></div><button class="egd-codex-conversation-menu-trigger">m</button></div></div></div></div>`;
const web = `<div id="web" class="egd-canvas-card egd-desk-window egd-browser-card" data-egd-browser-presentation="web" style="position:absolute;left:30px;top:60px;width:600px;height:400px"><div class="egd-card-header">
  <div class="egd-desk-window-titlebar" style="display:flex"><span class="egd-window-grip">${icon('egd-ui-icon')}</span><div class="egd-desk-window-identity">${icon('egd-window-kind-icon')}<span class="egd-card-page-title">하늘테크 견적서</span></div></div>
  <div class="egd-desk-window-toolbar" style="display:flex"><div class="egd-card-nav" style="display:flex"><button class="egd-card-nav-btn">b</button><button class="egd-card-nav-btn">f</button><button class="egd-card-nav-btn">r</button></div>
  <div class="egd-card-omnibox"><input class="egd-card-url" value="https://a.example/quote"></div><button class="egd-card-menu">m</button></div></div></div>`;
const page = `<!doctype html><html class="egd-design-virtual" data-egd-edge-context-bar="1" data-egd-card-chrome-layer="1" data-egd-chat-header-single-line="1"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html{margin:0;height:100%}#egd-canvas-layer{position:absolute;inset:0}</style></head><body><div id="egd-canvas-layer">${web}${chat}${several}</div></body></html>`;

test('the head of a conversation and the address of a page begin at the edge, at rest and with the tools out, and nothing in them moves', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-head-front-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 700);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call(async () => {
        const settle = () => new Promise(done => setTimeout(done, 350));
        const look = () => Object.fromEntries(Object.entries({ card: '#chat', back: '#chat .egd-codex-conversation-back', grip: '#chat .egd-window-grip', name: 'h2', web: '#web', title: '.egd-card-page-title', url: '.egd-card-url', nav: '.egd-card-nav', menu: '.egd-card-menu' })
          .map(([key, selector]) => { const box = document.querySelector(selector).getBoundingClientRect(); return [key, [box.left, box.top, box.right].map(Math.round)]; }));
        await settle();
        const rest = look();
        document.querySelector('#chat .egd-codex-conversation-menu-trigger').focus({ focusVisible: true, preventScroll: true }); await settle();
        const chatHand = look();
        document.querySelector('.egd-card-menu').focus({ focusVisible: true, preventScroll: true }); await settle();
        const webHand = look();
        return { rest, chatHand, webHand, chips: ['free', 'bound'].map(id => document.getElementById(id).getClientRects().length) };
      });
    }, { prefix: 'egdesk-head-front-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const { rest } = seen;
  assert.deepEqual(seen.chips, [0, 1], 'the head names the Board a room is tied to and carries no button for a room that has none');
  assert.deepEqual([seen.chatHand, seen.webHand], [rest, rest]);
  assert.ok(rest.back[0] - rest.card[0] <= 12, `the way back stands at the edge (${rest.back[0] - rest.card[0]})`);
  assert.ok(rest.name[0] - rest.card[0] <= 45, `the name too (${rest.name[0] - rest.card[0]})`);
  assert.ok(rest.grip[0] >= rest.card[0] && rest.grip[2] <= rest.back[0] + 7, 'what it is held by is in the margin, not over the arrow');
  assert.ok(rest.url[0] <= rest.title[0], `the address begins no further in than the name over it (${rest.url[0]}, ${rest.title[0]})`);
  assert.ok(rest.nav[0] >= rest.url[2] && rest.menu[0] >= rest.nav[2], `back, forward and reload stand at the other end, before the menu (${rest.url}, ${rest.nav}, ${rest.menu})`);
});

function rooms(threads, { seat = {} } = {}) {
  const calls = [], state = { codex: { threads, activeThreadId: threads[0]?.id || null, threadDrafts: { a: '내일 납품 일정' }, draft: '' } };
  const bridge = new Function('state', 'getCodexThreadById', 'getActiveCodexThread', 'updateThreadById', 'emit', 'document', 'chatInputSourceForView', 'userSelectedChatSources', 'chatRoomProjectState', `return { ${cut('      cardsForNewThread(thread) {', '      canMoveDraftToNewThread(threadId)')} ${cut('      createRoomOfSeveral(fromId = null) {', '      setThreadMemberRole(threadId, memberName, nextRole) {')} };`)(
    state, (codex, id) => codex.threads.find(row => row.id === id) || null, codex => codex.threads.find(row => row.id === codex.activeThreadId),
    (id, update) => { state.codex.threads = state.codex.threads.map(row => (row.id === id ? update(row) : row)); }, () => calls.push(['emit']),
    { querySelectorAll: () => [{ ...seat, getClientRects: () => [1] }], querySelector: () => ({ focus: () => calls.push(['focus']) }), getElementById: id => (id === 'gone' ? null : { id }) },
    view => ({ id: `new-${view.id}`, sourceRef: { viewId: view.id } }), (_id, sources) => sources, thread => thread.roomProject || null);
  const inputs = (id, change) => { state.codex.threads = state.codex.threads.map(row => (row.id === id ? { ...row, inputSources: change(row.inputSources || []) } : row)); };
  Object.assign(bridge, { addInputSources: (id, more) => inputs(id, rows => [...rows, ...more]), removeInputSource: (id, source) => inputs(id, rows => rows.filter(row => row.id !== source)) });
  bridge.createThread = (type, options) => { state.codex.threads = [{ id: 'new', type, title: '대화 9', messages: [], ...options }, ...state.codex.threads]; state.codex.activeThreadId = 'new'; };
  bridge.toggleInviteMenu = (id, anchor, options) => calls.push(['invite list', id, !!anchor, options.newRoom]);
  return { state, bridge, calls };
}
const dm = (fields = {}) => ({ id: 'a', type: 'dm', title: 'Codex 3', messages: [], profileEnabled: true, agentProfileId: 'p1', engineId: 'claude', ...fields });

test('a room of several opens with the list of who can be asked in', () => {
  const h = rooms([dm()]);
  assert.equal(h.bridge.createRoomOfSeveral(), true);
  assert.deepEqual(h.state.codex.threads.map(row => row.id), ['new', 'a'], 'from the list, nothing else changes');
  assert.deepEqual(h.calls.filter(call => call[0] !== 'emit'), [['invite list', 'new', true, true]], 'the keys stay in the composer beside the open list');
});

test('from a new conversation it takes the Agent and the words along, and only an empty sheet does not stay', () => {
  const h = rooms([dm()]);
  h.bridge.createRoomOfSeveral('a');
  assert.deepEqual(h.state.codex.threads.map(row => [row.id, row.type, row.agentProfileId, row.engineId]), [['new', 'group', 'p1', 'claude']]);
  assert.deepEqual([h.state.codex.threadDrafts.new, h.state.codex.draft], ['내일 납품 일정', '내일 납품 일정']);
  for (const kept of [{ title: '납품' }, { pinned: true }, { conversationId: 'c' }, { messages: [{}] }]) {
    const keep = rooms([dm(kept)]);
    keep.bridge.createRoomOfSeveral('a');
    assert.deepEqual(keep.state.codex.threads.map(row => row.id), ['new', 'a'], JSON.stringify(kept));
  }
});

test('what was chosen for the conversation goes into the room of several too, or nothing goes', () => {
  const h = rooms([dm({ startStateless: true, model: 'm', effort: 'high', inputSources: [{ id: 'i1', sourceRef: { viewId: 'v1' } }] })]);
  h.bridge.createRoomOfSeveral('a');
  const [room, ...rest] = h.state.codex.threads;
  assert.deepEqual([room.startStateless, room.model, room.effort, room.inputSources.map(row => row.id)], [true, 'm', 'high', ['new-v1']], 'started without a record, it goes on without one');
  assert.deepEqual(rest, []);
  const plain = rooms([dm()]);
  plain.bridge.createRoomOfSeveral('a');
  assert.equal('startStateless' in plain.state.codex.threads[0], false);
  for (const held of [{ briefingInputs: [{}] }, { requestProjectTarget: {} }, { roomProject: { status: 'ready', value: { source: 'room' } } }, { roomProject: { status: 'saving', value: null } }, { preparingInput: true }, { inputSources: [{ id: 'f', sourceRef: { path: '/x' } }] }, { inputSources: [{ id: 'g', sourceRef: { viewId: 'gone' } }] }]) {
    const kept = rooms([dm(held)]);
    assert.equal(kept.bridge.canAskOthersIn('a'), false, JSON.stringify(held));
    assert.equal(kept.bridge.createRoomOfSeveral('a'), false);
    assert.deepEqual([kept.state.codex.threads.map(row => row.id), kept.state.codex.threadDrafts, kept.calls], [['a'], { a: '내일 납품 일정' }, []]);
  }
  for (const free of [{}, { roomProject: { status: 'ready', value: { source: null } } }, { roomProject: { status: 'loading', value: null } }]) assert.equal(rooms([dm(free)]).bridge.canAskOthersIn('a'), true, JSON.stringify(free));
  assert.match(surface, /mode !== 'hud' && codexBridge\.canAskOthersIn\?\.\(activeThread\.id\) !== false && activeThread\.type === 'dm'/, 'the Chat window has no list to ask from, so it does not offer it');
  assert.match(surface, /const listFoot = mode !== 'hud' && isHudListView \? [^\n]*;[^]*?if \(listFoot && !query\) listFoot\.appendChild\(el\('button', \{[^\n]*\n        class: 'egd-codex-thread-home-several'/);
});

test('a new room is written in next: the list that opened with it gives the keys to the composer', () => {
  const composer = { name: 'composer' }, trigger = { name: '초대', dataset: { focusKey: 'thread-invite' } }, seen = [];
  for (const node of [composer, trigger]) node.focus = () => seen.push(node.name);
  const wire = room => new Function('newRoomInvite', 'activeThread', 'body', 'codexBridge', 'document', `${cut('          const focusMemberControl = (key)', '          const memberFace = ')}\nreturn { focusMemberControl, keys: memberMenuKeydown('thread-invite') };`)(
    room, { id: 'r' }, { querySelector: () => composer, querySelectorAll: () => [trigger] }, { closeMemberMenu: () => seen.push('closed') }, { activeElement: null });
  const press = (keys, key, more = {}) => { const ev = { key, currentTarget: { querySelectorAll: () => [] }, prevented: false, preventDefault() { ev.prevented = true; }, stopPropagation() {}, ...more }; keys(ev); return ev.prevented; };
  const fresh = wire('r'), old = wire(null);
  assert.equal(press(fresh.keys, 'Escape'), true);
  assert.deepEqual(seen.splice(0), ['closed', 'composer']);
  press(fresh.keys, 'c', { metaKey: true }); press(fresh.keys, ' '); press(old.keys, 'a');
  assert.deepEqual(seen, [], 'a shortcut, the press of a row and a letter leave the list as it was');
  press(old.keys, 'Escape');
  assert.deepEqual(seen, ['closed', '초대']);
  for (const way of ["openNewRoom(() => codexBridge.createThread('dm', { openConversation: true }))", 'openNewRoom(() => codexBridge.createRoomOfSeveral(activeThread.id))',
    'openNewRoom(() => codexBridge.continueInNewThread(thread.id))', 'openNewRoom(() => codexBridge.continueInNewThread(activeThread.id))']) assert.ok(surface.includes(way), way);
});

test('refused for its web card, the words and the cards go to a new conversation as one press, read only, and nothing is sent', () => {
  const views = { v1: { id: 'v1' }, v2: { id: 'v2' } }, notices = [], removed = [];
  const old = [{ id: 'i1', kind: 'browser', browserToolPermission: 'interact', sourceRef: { viewId: 'v1' } }, { id: 'i2', kind: 'board-element', sourceRef: { viewId: 'v2' } }];
  const desk = (fields = {}) => {
    const state = { codex: { threads: [{ id: 'a', type: 'dm', messages: [{}], engineId: 'codex', model: 'm', effort: 'high', profileEnabled: true, agentProfileId: 'p', inputSources: old, sendError: '거절', webCardRefused: '거절', ...fields }], activeThreadId: 'a', threadDrafts: { a: '이 표 읽어 줘' } } };
    const find = id => state.codex.threads.find(row => row.id === id) || null, update = (id, change) => { state.codex.threads = state.codex.threads.map(row => (row.id === id ? change(row) : row)); };
    const bridge = new Function('state', 'getCodexThreadById', 'getActiveCodexThread', 'getCodexThreadDraft', 'updateThreadById', 'threadBusy', 'ChatState', 'document', 'chatInputSourceForView', 'userSelectedChatSources', 'emit', 'boardDoneNotice', 'chatRoomProjectState',
      `return { ${cut('      goesOnStateless(thread) {', "      // CHAT-09: '기록 없이 시작'")} };`)(
      state, (codex, id) => find(id), codex => find(codex.activeThreadId), (codex, id) => codex.threadDrafts[id] || '', update, () => false, { chatSessionKind: row => row.kind || null, nativeBindingHeld: () => false }, { getElementById: id => views[id] || null },
      view => ({ id: `new-${view.id}`, kind: view.id === 'v1' ? 'browser' : 'board-element', sourceRef: { viewId: view.id } }), (id, sources) => sources.map(source => ({ ...source, browserToolPermission: 'observe' })), () => {}, text => notices.push(text), thread => thread.roomProject || null);
    Object.assign(bridge, { createThread: (type, options) => { state.codex.threads = [{ id: 'b', type, messages: [], inputSources: [], ...options }, ...state.codex.threads]; state.codex.activeThreadId = 'b'; },
      addInputSources: (id, sources) => update(id, row => ({ ...row, inputSources: [...row.inputSources, ...sources] })), setDraft: (text, id) => { state.codex.threadDrafts[id] = text; },
      removeInputSource: (id, source) => { removed.push(source); update(id, row => ({ ...row, inputSources: row.inputSources.filter(item => item.id !== source) })); } });
    return { state, bridge, find };
  };
  const h = desk();
  assert.equal(h.bridge.moveDraftToNewThread('a'), true);
  assert.deepEqual(h.find('b').inputSources.map(row => [row.id, row.browserToolPermission]), [['new-v1', 'observe'], ['new-v2', 'observe']], 'a permission given in the old room does not come along');
  assert.deepEqual([h.find('b').model, h.find('b').effort, h.find('b').agentProfileId], ['m', 'high', 'p']);
  assert.deepEqual(h.state.codex.threadDrafts, { a: '', b: '이 표 읽어 줘' });
  assert.deepEqual([h.find('a').inputSources, h.find('a').sendError, h.find('a').messages.length, removed], [[], null, 1, ['i1', 'i2']]);
  assert.equal(notices.length, 1);
  assert.equal('startStateless' in h.find('b'), false);
  const once = desk({ kind: 'stateless' });
  once.bridge.moveDraftToNewThread('a');
  assert.equal(once.find('b').startStateless, true, 'a conversation without a record goes on without one');
  for (const [fields, goesOn] of [[{ kind: 'stateless' }, true], [{ startStateless: true }, true], [{}, undefined]]) { // '새 대화로 이어가기' in 'AI 설정' and under an answer that stopped
    const next = desk(fields);
    next.bridge.continueInNewThread('a');
    assert.equal(next.find('b').startStateless, goesOn, JSON.stringify(fields));
  }
  assert.match(surface, /if \(options\.startStateless === true\) thread\.startStateless = true;/);
  for (const held of [{ inputSources: [...old, { id: 'f', kind: 'file', sourceRef: { path: '/x' } }] }, { inputSources: [{ id: 'gone', sourceRef: { viewId: 'v9' } }] }, { inputSources: [] }, { briefingInputs: [{}] }, { requestProjectTarget: {} }, { roomProject: { status: 'ready', value: { source: 'board' } } }, { type: 'group' }]) {
    const kept = desk(held);
    assert.equal(kept.bridge.canMoveDraftToNewThread('a'), false, JSON.stringify(held));
    assert.equal(kept.bridge.moveDraftToNewThread('a'), false);
    assert.equal(kept.state.codex.threads.length, 1);
  }
});

test('the words brought into a new room are gone on with at their end, and the down arrow goes on into the open list', () => {
  const heard = [], seen = [], row = { focus: () => seen.push('row') };
  const input = { value: '내일 납품', selectionStart: 5, focus: () => seen.push('composer'), setSelectionRange: (...at) => seen.push(at), addEventListener: (_type, fn) => heard.push(fn) };
  const run = (codex, room) => new Function('focusOpenedRoom', 'codex', 'focusState', 'newRoomInvite', 'activeThread', 'newInput', 'restoreChatFocus', 'body', cut("      // The '초대' list the keys were in is gone", "      // CHAT-04 '채팅에서 보기'"))(
    false, codex, { key: 'thread-invite-p1' }, room, { id: 'r' }, input, (_body, key) => seen.push(key.key), { querySelector: () => row });
  run({ memberMenu: null }, 'r');
  assert.deepEqual(seen.splice(0), ['composer', [5, 5]]);
  run({ memberMenu: null }, null);
  assert.deepEqual(seen.splice(0), ['thread-invite']);
  assert.equal(heard.length, 0);
  run({ memberMenu: { newRoom: true } }, 'r');
  const down = (more = {}) => { let stopped = false; heard[0]({ key: 'ArrowDown', preventDefault() { stopped = true; }, ...more }); return stopped; };
  assert.equal(down(), true); assert.deepEqual(seen.splice(0), ['row']);
  assert.equal(down({ isComposing: true }), false);
  input.selectionStart = 2;
  assert.equal(down(), false, 'inside the words the arrow moves the cursor');
  assert.deepEqual(seen, []);
});

test('the way to it stands in the list and in a conversation that has not begun', () => {
  assert.match(surface, /onclick: \(\) => openNewRoom\(\(\) => codexBridge\.createRoomOfSeveral\(\)\),/);
  assert.match(surface, /activeThread\.type === 'dm' && !activeThread\.messages\?\.length && !activeThread\.conversationId && codexBridge\.createRoomOfSeveral \?/);
});

test('the kinds are told apart from the second room of several on', () => {
  const shown = new Function('threadFilter', 'threadsList', 'threadTop', 'filterRow', cut('      const severalRooms = ', '      if (manyRooms) threadRail'));
  const row = (kinds, filter = 'all') => { const put = []; shown(filter, kinds.map(type => ({ type })), { appendChild: node => put.push(node) }, 'row'); return put.length; };
  assert.deepEqual([row(['dm', 'dm', 'group']), row(['dm', 'group', 'group']), row(['group', 'group']), row(['dm', 'dm'])], [0, 1, 0, 0]);
  assert.equal(row(['dm', 'dm'], 'group'), 1, 'a list that is narrowed can always be widened');
});

test('the list of conversations needs no bar over its card: it is closed in its head and the rest is under the other button', () => {
  const bar = (zoom, has, folded = false) => new Function('state', `${cut('const headHoldsActions = (card)', 'state.edgeContextBar = mod')}\nreturn headHoldsActions;`)({ zoom })({
    classList: { contains: name => name === 'egd-chat-card' || (folded && name === 'egd-card-collapsed') }, querySelector: selector => (selector.includes(has) ? {} : null) });
  assert.equal(bar(1, '.egd-codex-thread-rail'), true, 'the list');
  assert.equal(bar(1, '.egd-codex-conversation-menu-trigger'), true, 'an open conversation');
  assert.equal(bar(.5, '.egd-codex-thread-rail'), false, 'from far away the bar helps');
  assert.equal(bar(1, '.egd-codex-thread-rail', true), false, 'a folded card keeps the bar');

  const did = [], card = { classList: { contains: name => name === 'egd-chat-card' }, _deskWindowShell: { setCollapsed: value => did.push(['fold', value]) } };
  const rows = (barShown, hudView = 'list') => new Function('state', 'chatHeadCard', 'contextBarShowsCard', 'toggleCardFocusView', 'sendChatCardToSideStack', 'ProcedureView', 'quietEmptyProcedureCount', 'foldFromMenu',
    `${cut('  function chatListMenuRows(card) {', '\n  }\n')}\n  }\nreturn chatListMenuRows;`)({ codex: { hudView } }, node => node, () => barShown, () => did.push('focus'), () => did.push('side'), {}, 0, one => one._deskWindowShell.setCollapsed(true))(card).filter(Boolean);
  assert.deepEqual(rows(false).slice(0, 3).map(row => row.label), ['집중 보기', '최소화', '사이드 패널에 고정']);
  rows(false).slice(0, 3).forEach(row => row.run());
  assert.deepEqual(did, ['focus', ['fold', true], 'side']);
  assert.equal(rows(true).some(row => row.label === '최소화'), false, 'the bar has them while it is shown');
  assert.deepEqual(rows(false, 'conversation'), []);
});
