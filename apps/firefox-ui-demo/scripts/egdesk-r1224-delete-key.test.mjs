// Delete and Backspace close the selected cards together, one undo brings them all back, and a key pressed while writing never reaches a card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import { createMemoReturn } from '../overlay/resources/EGDeskMemoReturn.sys.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const line = start => { const i = source.indexOf(start); assert.ok(i >= 0, start); return source.slice(i, source.indexOf('\n', i)); };
const cut = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return source.slice(i, j); };

function desk() {
  const nodes = new Map(), notices = [], selected = () => [...nodes.values()].filter(node => node.classes.has('egd-entity-selected'));
  const document = { documentElement: {}, body: {}, activeElement: null, getElementById: id => nodes.get(id) || null, querySelector: () => null,
    querySelectorAll: q => (q === '.egd-entity-selected' ? selected() : [...nodes.values()].filter(node => node.classes.has('egd-canvas-card'))) };
  const window = { addEventListener() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {}, setTimeout: () => 0, clearTimeout() {} };
  const history = CanvasLayout.createLayoutHistory();
  const state = { codex: {}, agenda: {}, surface: {}, canvasGroups: [], canvasLayoutHistory: history,
    recordAtomicUndoGroup: (token, extra) => history.record({ label: 'atomic', token: `${token}#1`, extra: { before: { shapes: extra.before.createdShapes }, after: { shapes: [] } } }) };
  const open = (record, kind = 'egd-canvas-card') => {
    const node = { id: record.id, record, classes: new Set([kind]), dataset: {}, isConnected: true, contains: () => false,
      classList: { contains: name => node.classes.has(name) }, remove() { node.isConnected = false; nodes.delete(node.id); } };
    nodes.set(node.id, node);
    return node;
  };
  // As on the Desk: closing the active card takes the selection mark off every other one as well.
  const setActiveEntity = () => { if (nodes.get(state.activeEntityId)?.contains(document.activeElement)) document.activeElement = document.body; for (const node of nodes.values()) node.classes.delete('egd-entity-selected'); state.activeEntityId = null; };
  const deps = { document, window, state, CanvasLayout, MutationObserver: class { observe() {} disconnect() {} }, setActiveEntity,
    serializeCardState: card => ({ id: card.id, type: 'memo' }), restoreCardFromState: open, serializeShapeState: shape => ({ id: shape.id }), persistentEntityGeometry: () => ({ x: 0, y: 0, width: 10, height: 10 }),
    safeViewportWorldRect: () => ({ left: -99, top: -99, right: 99, bottom: 99 }), memoCards: () => [], markAgendaDirty() {}, isCardFullscreen: () => false, unregisterSourceRefCard() {},
    syncOntologyPresentationState() {}, boardNotice: text => notices.push(text), ErrorText: { extractErrorText: () => '' }, console, TAG: '' };
  const api = new Function(...Object.keys(deps), `
    ${cut('  // EGD-DESIGN-V9-REOPEN-JS-BEGIN', '  // EGD-DESIGN-V9-REOPEN-JS-END')}
    ${cut('  function closeCanvasCard(card, cleanup) {', '  // CU-05: Ctrl+Alt+Shift+.')}
    ${cut('  function deleteSelectedEntities() {', '  function clampNumber(')}
    bridgeReopenClosedField({ capabilities: { reopenClosed: true } });
    ${cut('  const cardFold = card =>', '  // Rows of the room menu that stand')}
    return { reopenTogether, reopenBatchRun, reopenHistoryStep, deleteSelectedEntities, reopenNewest, reopenPress, cardMenuRows };`)(...Object.values(deps));
  const step = redo => {
    const result = redo ? history.redo() : history.undo();
    if (result.status === 'empty') return false;
    if (result.status === 'stale') { notices.push('stale'); return true; }
    if (!result.extra.shapes) return api.reopenHistoryStep(result, '');
    if (result.extra.shapes.length) for (const shape of result.extra.shapes) open(shape, 'egd-canvas-shape'); else nodes.get('mark')?.remove();
    return true;
  };
  return { nodes, notices, history, api, open, document, ids: () => [...nodes.keys()].sort().join(' '),
    add: (...ids) => ids.map(id => open({ id })), mark: () => open({ id: 'mark' }, 'egd-canvas-shape'),
    remove(...ids) { for (const id of ids) nodes.get(id).classes.add('egd-entity-selected'); state.activeEntityId = ids[0]; api.reopenTogether(() => api.deleteSelectedEntities(), selected()); },
    undo: () => api.reopenBatchRun(false, () => step(false)), redo: () => api.reopenBatchRun(true, () => step(true)) };
}

test('what one press closed comes back with one undo, drawn marks too, and one redo closes it again', () => {
  const w = desk(); w.add('a', 'b', 'c', 'd'); w.mark();
  w.remove('d'); w.remove('a', 'b', 'c', 'mark');
  assert.equal(w.ids(), '');
  for (let i = 0; i < 2; i += 1) {
    assert.ok(w.undo()); assert.equal(w.ids(), 'a b c mark');
    assert.ok(w.redo()); assert.equal(w.ids(), '');
  }
  w.undo(); w.undo(); assert.equal(w.ids(), 'a b c d mark', 'the card closed before by another press takes a press of its own');
  assert.deepEqual(w.notices, []);
});

test('the button that opens a closed card again brings back all that went with it, as one step', () => {
  const w = desk(); w.add('a', 'b', 'c', 'd'); w.remove('d'); w.remove('a', 'b', 'c');
  assert.ok(w.api.reopenPress(() => w.api.reopenNewest())); assert.equal(w.ids(), 'a b c');
  assert.ok(w.redo()); assert.equal(w.ids(), '');
  assert.ok(w.undo()); assert.equal(w.ids(), 'a b c');
  assert.ok(w.undo()); assert.equal(w.ids(), 'a b c d', 'undo goes on to the card closed before');
  assert.ok(w.redo()); assert.ok(w.api.reopenPress(() => w.api.reopenNewest())); assert.equal(w.ids(), 'a b c d');
});

test('more than ten cards closed by one press all come back', () => {
  const w = desk(), many = Array.from({ length: 24 }, (_, i) => `card${i}`); w.add(...many);
  w.remove(...many); assert.equal(w.ids(), '');
  w.undo(); assert.equal(w.nodes.size, 24); assert.deepEqual(w.notices, []);
});

test('선택 N개 닫기 closes any number of cards as one step', () => {
  const w = desk(), many = Array.from({ length: 14 }, (_, i) => `card${i}`), cards = w.add(...many);
  for (const card of cards) card.querySelector = () => null;
  w.api.cardMenuRows(cards[0], cards).find(row => row.label === '선택 14개 닫기').run();
  assert.equal(w.ids(), '');
  assert.ok(w.undo()); assert.equal(w.nodes.size, 14, 'one ⌘Z brings back all of them');
  assert.ok(w.redo()); assert.equal(w.ids(), '');
  assert.deepEqual(w.notices, []);
});

test('a card that asks first stays until the answer; the others close and come back without it', async () => {
  for (const answer of [false, true]) {
    const w = desk(), [, asks] = w.add('a', 'asks', 'c'); let reply;
    asks._beforeClose = () => new Promise(done => { reply = done; });
    w.remove('a', 'asks', 'c'); await null; await null;
    assert.equal(w.ids(), 'asks');
    reply(answer); for (let i = 0; i < 8; i += 1) await null;
    assert.equal(w.ids(), answer ? '' : 'asks');
    w.undo(); assert.equal(w.ids(), 'a asks c');
    assert.deepEqual(w.notices, []);
  }
});

test('sixty cards closed by one press all come back, and what was done before them can still be undone', () => {
  const w = desk(), many = Array.from({ length: 60 }, (_, i) => `card${i}`); w.add('first', ...many); w.remove('first');
  w.remove(...many); assert.equal(w.ids(), '');
  w.undo(); assert.equal(w.nodes.size, 60, 'one press, one step'); w.undo(); assert.equal(w.nodes.size, 61, 'the step before it is still there');
  assert.deepEqual(w.notices, []);
});

test('fifty presses are kept, whatever each closed, and the oldest goes as a whole', () => {
  const history = CanvasLayout.createLayoutHistory({ limit: 3 }), step = (token, batch) => history.record({ label: 'close-card', token, batch, extra: { before: { closed: false }, after: { closed: true } } });
  const [one, two] = [new Set(), new Set()];
  step('a1', one); step('a2', one); step('a3', one); step('a4', one); step('b', null); step('c1', two); step('c2', two);
  assert.equal(history.top().token, 'c2');
  step('d', null);
  const left = []; for (let result = history.undo(); result.status !== 'empty'; result = history.undo()) left.push(result.token);
  assert.deepEqual(left, ['d', 'c2', 'c1', 'b'], 'no half of what one press closed is left behind');
});

test('a running terminal that asks first keeps the focus in its question, so Enter and Escape answer it', () => {
  const w = desk(), [shell] = w.add('shell', 'memo'), cancel = {};
  shell.contains = node => node === cancel;
  shell._deskWindowShell = { requestClose() { w.document.activeElement = cancel; } };
  w.remove('shell', 'memo');
  assert.equal(w.ids(), 'shell'); assert.equal(w.document.activeElement, cancel);
});

// Where a press never makes the key close a card: what a card holds, and all that is not a card. [name, where it stands, what is under the hand]
const STAY = [
  ['the text of a chat being written', 'chat', '.egd-codex-input'], ['the row around that text', 'chat', '.egd-codex-input-row'], ['the messages above it', 'chat', '.egd-codex-messages'],
  ['the row of attachments', 'chat', '.egd-chat-input-tray'], ['the send button', 'chat', '.egd-codex-send'], ['a button in the head of a chat', 'chat', '.egd-chat-card-header button'],
  ['the text of a memo', 'memo', '.egd-memo-text'], ['the edge of a memo', 'memo', null], ['a button in the head of a memo', 'memo', '.egd-card-header button'], ['the answer line of a memo', 'memo', '.egd-memo-reply-input'],
  ['a field of the settings', 'settings', '.egd-settings-field input'], ['the space beside it', 'settings', '.egd-settings-field'], ['the words that explain it', 'settings', '.egd-settings-form-hint'],
  ['a page', 'web', 'browser'], ['a page still covered: resting, picked with others, or seen from far', 'web', '.egd-card-body-capture'], ['a page an Agent holds', 'web', '.egd-card-lease-shield'],
  ['the address', 'web', '.egd-card-url'], ['the space beside the address', 'web', '.egd-desk-window-toolbar'],
  ['a terminal', 'terminal', '.egd-terminal-body'], ['the picture of a chart', 'chart', '.egd-card-body'],
  ['a button beside the name of an open conversation', 'chat', '.egd-codex-conversation-menu-trigger'], ['its name while it is written anew', 'chat', '.egd-codex-room-name-input'],
  ['the panel at the right', null, '#egd-hud'], ['the name of a conversation there', null, '#egd-hud .egd-codex-thread-active-title'],
  ['the name of a conversation kept in the side panel', 'kept', '.egd-codex-thread-active-title'], ['the head of a card kept there', 'kept', '.egd-card-header'], ['a button of the Dock', null, '#egd-dock button'], ['the name of a group', null, '.egd-entity-frame'],
];
const GO = [['the head of a chat', 'chat', '.egd-chat-card-header'], ['the name of an open conversation', 'chat', '.egd-codex-thread-active-title'], ['the row around that name', 'chat', '.egd-codex-thread-active-head'],
  ['the name in the head with one row', 'chat', '.egd-codex-conversation-hud-title'], ['the large name of a card seen from far', 'memo', '.egd-card-far-name'], ['the name in the head of a memo', 'memo', '.egd-card-page-title'], ['the head of a page', 'web', '.egd-desk-window-titlebar'],
  ['the bar of a card', null, '.egd-card-chrome-bar'], ['the handle on it', null, '.egd-card-chrome-grip'], ['a drawing', null, '.egd-canvas-shape']];

const setUp = () => {
  const make = markup => document.importNode(new DOMParser().parseFromString(markup, 'text/html').body.firstElementChild, true);
  const viewport = document.documentElement.appendChild(make('<div id="egd-canvas-viewport" tabindex="-1" style="position:fixed;inset:0;z-index:99999;background:#ddd"><div id="egd-canvas-layer"></div></div>'));
  const layer = viewport.firstElementChild;
  const card = (id, inside) => layer.appendChild(make(`<div id="${id}" class="egd-canvas-card">${inside}</div>`));
  const T = window.T = { nap: ms => new Promise(done => setTimeout(done, ms)), closed: 0, said: [], viewport, layer };
  card('chat', '<div class="egd-chat-card-header" tabindex="0">대화<button>뒤로</button></div><div class="egd-chat-card-body"><div class="egd-codex-thread-active-head"><div class="egd-codex-thread-active-title">견적 비교</div><button class="egd-codex-conversation-menu-trigger">메뉴</button></div><div class="egd-codex-conversation-hud-head"><div class="egd-codex-conversation-hud-title">견적 비교</div></div><input class="egd-codex-room-name-input"/><div class="egd-codex-messages">말</div><div class="egd-codex-footer"><div class="egd-chat-input-tray">첨부</div><div class="egd-codex-input-row"><textarea class="egd-codex-input"></textarea><button class="egd-codex-send">보내기</button></div></div></div>');
  card('memo', '<div class="egd-card-header" tabindex="0"><span class="egd-card-page-title">메모</span><button>펼치기</button></div><div class="egd-card-body"><textarea class="egd-memo-text"></textarea><input class="egd-memo-reply-input"/></div><div class="egd-card-far-name">메모</div>');
  card('settings', '<div class="egd-card-header" tabindex="0">설정</div><div class="egd-card-body"><div class="egd-settings-field">이름<input/></div><p class="egd-settings-form-hint">안내</p></div>');
  const web = card('web', '<div class="egd-card-header" tabindex="0"><div class="egd-desk-window-titlebar">쪽</div><div class="egd-desk-window-toolbar"><input class="egd-card-url"/></div></div><div class="egd-card-body"><div class="egd-card-body-capture">덮개</div><div class="egd-card-lease-shield">덮개</div></div>');
  const page = web.lastElementChild.appendChild(document.createXULElement('browser')); page.setAttribute('type', 'content'); page.style.cssText = 'width:80px;height:30px'; page.tabIndex = 0;
  card('file', '<div class="egd-card-header" tabindex="0">파일</div><div class="egd-card-body"><div class="cm-content" contenteditable="true"></div></div>');
  document.querySelector('.cm-content').addEventListener('keydown', ev => { if (ev.key === 'Backspace') { ev.preventDefault(); ev.target.textContent = ev.target.textContent.slice(0, -1); } }); // CodeMirror deletes by itself
  card('terminal', '<div class="egd-card-header" tabindex="0">터미널</div><div class="egd-card-body"><div class="egd-terminal-body" tabindex="0">$</div></div>');
  card('chart', '<div class="egd-card-header" tabindex="0">표</div><div class="egd-card-body">그림</div>');
  layer.appendChild(make('<div id="mark" class="egd-canvas-shape">선</div>'));
  card('kept', '<div class="egd-card-header" tabindex="0">대화</div><div class="egd-chat-card-body"><div class="egd-codex-thread-active-head"><div class="egd-codex-thread-active-title">발주 확인</div></div><textarea class="egd-codex-input"></textarea></div>').classList.add('egd-side-dock-card');
  for (const other of ['<div id="egd-hud"><div class="egd-codex-thread-active-head"><div class="egd-codex-thread-active-title">견적 비교</div></div></div>', '<div id="egd-dock"><button>웹</button></div>', '<div class="egd-entity-frame">묶음</div>',
    '<div class="egd-card-chrome-item" data-card-id="chart"><div class="egd-card-chrome-bar">표<span class="egd-card-chrome-grip" role="button" tabindex="0">::</span><button>닫기</button></div></div>']) viewport.appendChild(make(other));
  const state = T.state = { canvasSelectionRevision: 0, expandCanvasSelection: nodes => nodes }, placementMenu = null, placementDialog = null, gesture = null, reopenSession = {};
  const cardChromeLayerModule = { resolveCardFromChromeTarget: (node, doc) => ({ card: doc.getElementById(node.closest('.egd-card-chrome-item')?.dataset.cardId) }) };
  const serializeCardState = node => (node.dataset.lost ? null : { id: node.id }), serializeShapeState = serializeCardState, boardNotice = text => T.said.push(text);
  const escapeLayers = { top: () => T.open || null }, keyStatus = {}, isCardFullscreen = card => card === T.full;
  const selectedCards = () => [...document.querySelectorAll('.egd-canvas-card.egd-entity-selected')], setSelectedEntities = nodes => T.choose(...nodes.map(node => node.id));
  const CanvasLayout = { expandCanvasGroupSelection: (groups, ids) => ids }, ViewportExtras = { shiftClickSelection: (ids, pressed) => ({ ids: [...new Set([...ids, ...pressed])] }) };
  const deleteSelectedEntities = () => { T.closed += document.querySelectorAll('.egd-entity-selected').length; }, reopenTogether = close => close();
  // A second conversation, where words were begun, beside the one being written in.
  card('beside', '<div class="egd-chat-card-header" tabindex="0">대화</div><div class="egd-chat-card-body"><div class="egd-codex-thread-active-head"><div class="egd-codex-thread-active-title">납품 일정</div></div><div class="egd-codex-conversation-hud-head"><div class="egd-codex-conversation-hud-title">납품 일정</div></div><div class="egd-codex-messages">말</div><textarea class="egd-codex-input"></textarea></div><div class="egd-card-far-name">납품 일정</div>');
  state.codex = { chatCardEntityId: 'chat' }; const writeInChatCard = card => { state.codex.chatCardEntityId = card.id; };
  /* the code of the desk */
  for (const id of ['chat', 'beside', 'kept']) { const card = document.getElementById(id); card._chatRoom = { id }; bindChatCardHand(card); }
  T.shiftSpace = id => { const card = document.getElementById(id), action = { type: 'select-toggle' }; card.querySelector('[tabindex]').focus(); (() => { /* Shift+Space on a head */ })(); };
  const typing = Cc['@mozilla.org/text-input-processor;1'].createInstance(Ci.nsITextInputProcessor);
  T.key = (key, keyCode = 0, flags = {}) => {
    typing.beginInputTransactionForTests(window);
    const event = new KeyboardEvent('', { key, code: '', keyCode, ...flags });
    typing.keydown(event); typing.keyup(event);
  };
  T.held = (held, keyCode, act) => { const event = new KeyboardEvent('', { key: held, code: '', keyCode }); typing.beginInputTransactionForTests(window); typing.keydown(event); act(); typing.beginInputTransactionForTests(window); typing.keyup(event); };
  T.compose = (...steps) => {
    typing.beginInputTransactionForTests(window);
    for (const step of steps) { typing.setPendingCompositionString(step); typing.appendClauseToPendingComposition(step.length, typing.ATTR_RAW_CLAUSE); typing.setCaretInPendingComposition(step.length); typing.flushPendingComposition(); }
  };
  T.finish = () => typing.commitComposition();
  T.choose = (...ids) => { document.querySelectorAll('.egd-entity-selected').forEach(node => node.classList.remove('egd-entity-selected')); for (const id of ids) document.getElementById(id).classList.add('egd-entity-selected'); state.canvasSelectionRevision += 1; };
  T.find = (home, query) => (home ? document.getElementById(home) : viewport).querySelector(query || ':scope') || document.getElementById(home);
  // A press by hand: what is under it, what gets selected meanwhile, and where Firefox leaves the focus.
  T.press = async (node, meanwhile = () => {}, button = 0) => {
    node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button })); meanwhile();
    const own = node.closest('textarea, input, browser, [tabindex]'); (own || viewport).focus({ preventScroll: true });
    // The menu of the other button opens on the way down, and what opens it lets nobody else hear of it.
    if (button === 2) { node.addEventListener('contextmenu', ev => ev.stopPropagation(), { once: true }); node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button })); await T.nap(4); return; }
    node.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button })); node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button }));
    await T.nap(4);
  };
  T.pick = async id => { await T.press(document.getElementById(id).querySelector('.egd-card-header, .egd-chat-card-header'), () => T.choose(id)); viewport.focus({ preventScroll: true }); };
  T.count = act => { T.closed = 0; act(); return T.closed; };
  T.back = () => T.count(() => T.key('Backspace', 8));
  window.focus();
};

const deskCode = () => [cut('  function focusChatCardComposer(card) {', '  function writeInChatCard(card) {'), cut('  function bindChatCardHand(card) {', '  // What the drawing of a Chat card reads.'), line('    const HEADER_SELECTOR ='), line('    const VIEW_BAR_FOCUS_SELECTOR ='), line('    const NO_DRAG_SELECTOR ='), cut('    const cardOf = node => {', '    // An unfocused card body leaves'),
  cut('    const viewBarHasFocus = () => {', '    const closeDockHasFocus ='), cut('    // --- Delete and Backspace close what is selected ---', '    // --- [선택 N개 겹침 없이 정리] ---')].join('\n');
const inBrowser = session => async (fn, arg = null) => {
  const { value } = await session.send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [String(fn), arg], script: `const done = arguments[arguments.length - 1];
    const win = Services.wm.getMostRecentWindow('navigator:browser');
    const box = win.testBox ||= new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: win, wantXrays: false });
    Promise.resolve().then(() => Cu.evalInSandbox('(' + arguments[0] + ')', box)(Cu.cloneInto(arguments[1], box))).then(value => done({ value }), error => done({ error: String(error) + error.stack }));` });
  assert.equal(value.error, undefined);
  return value.value;
};
const openDesk = run => run(String(setUp).replace('/* the code of the desk */', deskCode).replace('/* Shift+Space on a head */', () => cut("      if (action.type === 'select-toggle') {", '      const start = rectOf(card);')));

test('real keys: only a hand that picked cards as cards closes them; every other press and every key typed keeps them', { timeout: 120000 }, async t => {
  for (const [, , query] of [...STAY, ...GO]) for (const [, name] of (query || '').matchAll(/\.(egd-[a-z-]+)/g)) assert.ok(source.includes(name), `${name} is a part of the desk`);
  try {
    await withHeadlessGecko(async session => {
      await session.send('Marionette:SetContext', { value: 'chrome' });
      const run = inBrowser(session);
      await openDesk(run);
      const presses = rows => run(async rows => {
        const seen = {};
        for (const [name, home, query] of rows) {
          const node = T.find(home, query), own = node.closest('.egd-canvas-shape')?.id || home || 'chart';
          await T.pick(own === 'mark' ? 'chart' : own); // picked first, so only the press that follows can say no
          await T.press(node, () => T.choose(own)); seen[name] = T.back();
        }
        return seen;
      }, rows);
      const all = (rows, count) => Object.fromEntries(rows.map(([name]) => [name, count]));
      assert.deepEqual(await presses(STAY), all(STAY, 0), 'places where a press leaves every card');
      assert.deepEqual(await presses(GO), all(GO, 1), 'places that pick a card as a card');
      assert.deepEqual(await run(async () => {
        const seen = {}, { viewport, layer, state } = T;
        await T.press(viewport, () => T.choose('chat', 'memo')); seen.drag = T.back();
        await T.press(document.getElementById('chat').querySelector('.egd-codex-messages'), () => T.choose('chat')); await T.press(layer); seen.deskMoved = T.back();
        await T.pick('memo'); seen.held = T.count(() => T.key('Backspace', 8, { repeat: true })); seen.both = [T.back(), T.count(() => T.key('Delete', 46))];
        await T.pick('memo'); T.choose('chart'); seen.selectedByAnother = T.back(); T.choose('memo', 'chart'); seen.oneMoreByAnother = T.back();
        const text = document.querySelector('.egd-codex-input');
        for (const last of ['a', 'Escape', 'Tab', 'Enter']) { await T.pick('chat'); text.focus(); T.key('a'); T.key(last, { Escape: 27, Tab: 9, Enter: 13 }[last]); viewport.focus(); seen['typed, then ' + last] = T.back(); }
        await T.pick('chat'); text.focus(); T.compose('ㅎ', '하'); seen.composing = T.count(() => { T.key('Backspace', 8); T.key('Process', 229); }); T.finish();
        await T.pick('chat'); text.focus(); T.key('a'); text.remove(); seen.fieldGone = T.back(); // Firefox leaves the focus on the page itself
        await T.pick('chat'); seen.pickedAgain = T.back();
        return seen;
      }), { drag: 2, deskMoved: 0, held: 0, both: [1, 1], selectedByAnother: 0, oneMoreByAnother: 0, 'typed, then a': 0, 'typed, then Escape': 0, 'typed, then Tab': 0, 'typed, then Enter': 0, composing: 0, fieldGone: 0, pickedAgain: 1 });
      assert.deepEqual(await run(async () => {
        const seen = {}, { viewport } = T, name = document.querySelector('#chat .egd-codex-thread-active-title'), head = id => document.getElementById(id).querySelector('.egd-card-header');
        // The menu under the other button: nothing closes while it is open, and once Escape has closed it the card it was opened on is still picked.
        const menu = async (node, meanwhile, back) => { await T.press(node, meanwhile, 2); T.open = { kind: 'menu' }; const open = T.back(); T.open = null; back.focus(); return [open, T.back()]; };
        await T.press(viewport); seen.head = await menu(head('memo'), () => T.choose('memo'), head('memo'));
        seen.conversation = await menu(name, () => T.choose('chat'), document.querySelector('.egd-codex-conversation-menu-trigger'));
        await T.press(viewport, () => T.choose('chat', 'memo', 'chart')); seen.several = await menu(head('memo'), () => T.choose('chat', 'memo', 'chart'), head('memo'));
        await T.press(viewport, () => T.choose('chat', 'memo')); seen.desk = await menu(viewport, () => {}, viewport);
        seen.messages = await menu(document.querySelector('.egd-codex-messages'), () => T.choose('chat'), viewport);
        await T.pick('memo'); await T.press(document.querySelector('.egd-codex-conversation-menu-trigger')); seen.itsOwnButton = T.back();
        await T.pick('memo'); document.getElementById('memo').classList.add('egd-side-dock-card'); seen.sentToSidePanel = T.back(); document.getElementById('memo').classList.remove('egd-side-dock-card');
        T.choose(); await T.press(viewport); T.shiftSpace('memo'); T.shiftSpace('chart'); seen.keyboard = T.back();
        T.shiftSpace('chart'); document.querySelector('.egd-memo-text').focus(); T.key('a'); viewport.focus(); seen.keyboardThenTyped = T.back();
        return seen;
      }), { head: [0, 1], conversation: [0, 1], several: [0, 3], desk: [0, 2], messages: [0, 0], itsOwnButton: 0, sentToSidePanel: 0, keyboard: 2, keyboardThenTyped: 0 }, 'picked with the other button or by the keyboard');
      const kept = '금요일 오전', pressed = await run(async () => {
        const seen = {}, { viewport, state } = T, field = id => document.getElementById(id).querySelector('.egd-codex-input');
        const hand = async (query, act, id = 'beside') => { const text = field(id); state.codex.chatCardEntityId = 'chat'; text.value = '금요일 오전'; await T.press(document.getElementById(id).querySelector(query), () => T.choose(id)); await T.nap(4); return [act(), text.value, document.activeElement === text]; };
        const keys = (...list) => T.count(() => { for (const key of list) T.key(key, key === 'Backspace' ? 8 : 0); });
        for (const query of ['.egd-codex-thread-active-title', '.egd-codex-conversation-hud-title', '.egd-chat-card-header', '.egd-card-far-name']) seen[query] = await hand(query, T.back);
        seen.messages = await hand('.egd-codex-messages', T.back);
        // Words typed right after the press are written in that conversation, and from then on the key is theirs.
        seen.typed = await hand('.egd-codex-thread-active-title', () => keys('a', 'b', 'Backspace'));
        seen.space = await hand('.egd-codex-thread-active-title', () => keys(' '));
        seen.shortcut = await hand('.egd-codex-thread-active-title', () => T.count(() => T.held('Control', 17, () => T.key('e', 69))));
        seen.inPanel = await hand('.egd-codex-thread-active-title', T.back, 'kept'); seen.typedInPanel = await hand('.egd-codex-thread-active-title', () => keys('a'), 'kept');
        // As on the Desk: the press on a head moves no focus, so the cursor is still in the words when the hand lets go.
        const write = T.write = async (id, query, act, moved = 0) => { const card = document.getElementById(id), text = card.querySelector(query), name = card.querySelector('.egd-codex-thread-active-title, .egd-card-header'); if (card._chatRoom) state.codex.chatCardEntityId = id;
          text.focus(); if (text.setSelectionRange) { text.value = '금요일 오전'; text.setSelectionRange(6, 6); } else { text.textContent = '금요일 오전'; getSelection().collapse(text.firstChild, 6); }
          if (act.before) act.before();
          name.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 9, clientY: 9 })); T.choose(id); for (const [Kind, type] of [[PointerEvent, 'pointerup'], [MouseEvent, 'mouseup']]) name.dispatchEvent(new Kind(type, { bubbles: true, clientX: 9 + moved, clientY: 9 })); await T.nap(4);
          return [act(), text.value ?? text.textContent, document.activeElement === text]; };
        const writing = (act, id = 'beside', moved = 0) => write(id, '.egd-codex-input', act, moved);
        seen.writing = await writing(T.back); seen.writingOn = await writing(() => keys('a', 'Backspace', 'Backspace')); seen.writingMoved = await writing(T.back, 'beside', 40); seen.writingInPanel = await writing(() => keys('Backspace', 'Backspace'), 'kept');
        const others = async (...ids) => { const text = field('beside'); text.value = '금요일 오전'; await T.press(viewport, () => T.choose(...ids)); return [keys('a'), text.value, document.activeElement === text]; };
        seen.withAnother = await others('beside', 'memo'); seen.memo = await others('memo');
        return { ...seen };
      });
      assert.deepEqual(pressed, { '.egd-codex-thread-active-title': [1, kept, false], '.egd-codex-conversation-hud-title': [1, kept, false], '.egd-chat-card-header': [1, kept, false], '.egd-card-far-name': [1, kept, false],
        messages: [0, kept.slice(0, -1), true], typed: [0, `${kept}a`, true], space: [0, kept, false], shortcut: [0, kept, false], inPanel: [0, kept, false], typedInPanel: [0, `${kept}a`, true],
        writing: [1, kept, false], writingOn: [0, kept.slice(0, -1), true], writingMoved: [0, kept.slice(0, -1), true], writingInPanel: [0, kept, true], withAnother: [0, kept, false], memo: [0, kept, false] }, 'the name of a conversation with words begun in it');
      const on = `${kept}a`, less = kept.slice(0, -1);
      assert.deepEqual(await run(async () => {
        const seen = {}, seenBy = () => document.querySelectorAll('[data-egd-cursor-waits]').length, held = (key, code) => () => T.count(() => T.held(key, code, () => T.key('Backspace', 8)));
        // Every card words are written on, its head pressed while they are: the key closes the card and no letter goes; any other key goes on with them.
        for (const [name, id, query] of [['memo', 'memo', '.egd-memo-text'], ['answer', 'memo', '.egd-memo-reply-input'], ['address', 'web', '.egd-card-url'], ['file', 'file', '.cm-content'], ['settings', 'settings', 'input'], ['chat', 'beside', '.egd-codex-input']]) {
          const go = (act, moved) => T.write(id, query, act, moved);
          seen[name] = [await go(T.back), await go(() => { const waits = seenBy(); T.key('a'); return [waits, seenBy()]; }), await go(T.back, 40)];
        }
        const memo = act => T.write('memo', '.egd-memo-text', act);
        for (const [key, code] of [['Meta', 91], ['Alt', 18], ['Control', 17], ['Shift', 16]]) seen[key] = await memo(held(key, code));
        seen.heldDown = await memo(() => T.count(() => { for (let i = 0; i < 3; i += 1) T.key('Backspace', 8, { repeat: i > 0 }); }));
        seen.enter = await T.write('beside', '.egd-codex-input', () => { let sent = 0; const text = document.querySelector('#beside .egd-codex-input'), send = ev => { sent += ev.key === 'Enter'; ev.preventDefault(); }; text.addEventListener('keydown', send); T.key('Enter', 13); const first = [sent, seenBy()]; T.key('Enter', 13); text.removeEventListener('keydown', send); return [...first, sent]; });
        // The last syllable is still being put together as the head is pressed: it stays whole, and the key is for the card.
        const syllable = (id, query) => { const act = () => T.back(); act.before = () => T.compose('ㅎ', '하'); return T.write(id, query, act); };
        seen.syllable = [await syllable('memo', '.egd-memo-text'), await syllable('beside', '.egd-codex-input'), await syllable('file', '.cm-content')];
        seen.next = await memo(() => { T.compose('ㅎ', '하'); T.finish(); return T.back(); });
        T.full = document.getElementById('memo'); seen.shownLarge = await memo(T.back); T.full = null;
        seen.elsewhere = await memo(() => { document.querySelector('#settings input').focus(); return [seenBy(), T.back()]; });
        const shell = document.querySelector('.egd-terminal-body'), head = document.querySelector('#terminal .egd-card-header'); shell.focus();
        for (const type of ['pointerdown', 'pointerup']) { head.dispatchEvent(new PointerEvent(type, { bubbles: true })); T.choose('terminal'); } await T.nap(4); seen.terminal = [T.back(), document.activeElement === shell, seenBy()];
        return seen;
      }), { ...Object.fromEntries(['memo', 'answer', 'address', 'file', 'settings', 'chat'].map(name => [name, [[1, kept, false], [[1, 0], on, true], [0, less, true]]])),
        Meta: [0, kept, true], Alt: [0, kept, true], Control: [0, kept, true], Shift: [0, kept, true], heldDown: [1, kept, false], enter: [[0, 0, 1], kept, true],
        syllable: [[1, `${kept}하`, false], [1, `${kept}하`, false], [1, `${kept}하`, false]], next: [0, kept, true], shownLarge: [0, less, true], elsewhere: [[0, 0], kept, false], terminal: [0, true, 0] },
      'the head of a card is pressed while words are being written on it');
      // A memo left in the middle of the words, to read another card: its head brings the cursor back where it was, and the key is for the words again.
      assert.deepEqual(await run(String(async () => {
        const seen = {}, { viewport } = T, memo = document.getElementById('memo'), text = memo.querySelector('.egd-memo-text'), head = memo.querySelector('.egd-card-header'), wasKept = [T.choose, memo.className];
        /* the memo that is come back to */
        const farName = memo.querySelector('.egd-card-far-name'); farName.dataset.near = 'true'; memo.classList.add('egd-memo-card'); memo._memoReturn = createMemoReturn(memo, text); text.addEventListener('blur', () => memo._memoReturn.leave());
        const look = () => [T.closed, text.value, document.activeElement === text];
        const left = async (away, back = () => T.press(head, () => T.choose('memo'))) => { T.closed = 0; text.value = '금요일 오전'; text.focus(); text.setSelectionRange(3, 3); await away(); await back(); };
        const page = () => T.press(document.querySelector('#chart .egd-card-body'), () => T.choose('chart'));
        // As on the Desk: the press on a head moves no focus.
        const hand = async (moved = 0, flags = {}) => { for (const [Kind, type, dx] of [[PointerEvent, 'pointerdown', 0], [PointerEvent, 'pointerup', moved], [MouseEvent, 'mouseup', moved]]) { head.dispatchEvent(new Kind(type, { bubbles: true, clientX: 9 + dx, clientY: 9, ...flags })); T.choose('memo'); } await T.nap(4); };
        await left(page); seen.back = [text.selectionStart, ...look()]; T.compose('ㅎ', '하'); T.finish(); seen.goesOn = look(); T.key('Backspace', 8); seen.backspace = look();
        await left(page); await hand(); T.key('Backspace', 8); seen.pressedAgain = look();
        await left(() => T.press(viewport, () => T.choose())); T.key('Backspace', 8); seen.bareDesk = look();
        await left(page, () => T.press(head, () => T.choose('memo', 'chart'), 2)); seen.otherButton = look();
        await left(page, () => hand(40)); seen.moved = look(); await left(page, () => hand(0, { shiftKey: true })); seen.withShift = look();
        // From far away only its large name can be read.
        delete farName.dataset.near; await left(page); seen.fromFar = look();
        memo.className = wasKept[1]; delete memo._memoReturn; viewport.focus();
        return seen;
      }).replace('/* the memo that is come back to */', () => String(createMemoReturn))), { back: [3, 0, kept, true], goesOn: [0, '금요일하 오전', true], backspace: [0, kept, true],
        pressedAgain: [1, kept, false], bareDesk: [1, kept, false], otherButton: [0, kept, false], moved: [0, kept, false], withShift: [0, kept, false], fromFar: [0, kept, false] }, 'a memo that is come back to');
      assert.deepEqual(await run(async () => {
        const seen = [], chart = document.getElementById('chart'), memo = document.getElementById('memo');
        chart.dataset.lost = '1'; await T.pick('chart'); seen.push(T.back());
        await T.press(T.viewport, () => T.choose('chart', 'memo')); seen.push(T.back());
        delete chart.dataset.lost; memo._egdWriting = () => true; seen.push(T.back()); memo._egdWriting = () => false; seen.push(T.back());
        return [seen, T.said];
      }), [[0, 0, 0, 2], [...Array(2).fill('⌘Z로 되돌릴 수 없는 카드가 있어 치우지 않았습니다. 그 카드는 닫기 단추로 닫아 주세요.'), '저장하지 않은 글을 편집 중인 카드가 있어 치우지 않았습니다. 글을 저장하거나, 그 카드를 닫기 단추로 닫아 주세요.']],
      'a card that could not come back, or holds words kept nowhere else, keeps every card picked with it, and the Desk says why');
    }, { prefix: 'delete-key-', timeoutMs: 60000 });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});

// What a second press opens to be written: a name in the head of its card, the words of a mark on the Desk.
const setUpNames = () => {
  const T = window.T, { layer, state } = T, make = markup => document.importNode(new DOMParser().parseFromString(markup, 'text/html').body.firstElementChild, true);
  const markAgendaDirty = () => {}, setActiveEntity = () => {}, scheduleDeskSessionSave = () => {}, recordWidgetRewrite = () => {}, serializeShapeState = () => null, toggleCardFocusView = () => {};
  const SurfaceState = { normalizeCanvasLabelText: value => String(value || '').trim() }, ChatState = {}, chatHeadCard = row => row.closest('.egd-canvas-card');
  /* the edits of the desk */
  const place = (at, markup) => { const node = layer.appendChild(make(markup)); node.style.cssText += `;position:fixed;left:500px;top:${at}px;width:300px;z-index:9;background:#fff;font:16px sans-serif`; return node; };
  const row = '<div class="egd-codex-thread-active-head"><div class="egd-codex-thread-active-title" style="width:max-content">금요일 납품</div></div>';
  const talk = place(20, `<div id="talk" class="egd-canvas-card egd-chat-card">${row}<textarea class="egd-codex-input"></textarea><textarea class="egd-task-answer-text"></textarea><textarea data-testid="chat-choice-option"></textarea></div>`);
  const widget = place(160, '<div id="widget" class="egd-canvas-card"><div class="egd-card-header" tabindex="0"><span class="egd-widget-card-title">금요일 납품</span></div><div class="egd-card-body"><input class="egd-widget-approval-reason"/></div></div>');
  bindChatHeadGestures(talk.querySelector('.egd-codex-thread-active-head'), { id: 't1', title: '금요일 납품' }, { renameThread: (id, { title }) => { T.name = title; } });
  ((card, codexBridge) => { /* the words of a conversation */ })(talk, { taskAnswerUnsent: () => !!talk.querySelector('.egd-task-answer-text').value.trim() });
  widget._widgetRecord = { title: '금요일 납품', status: 'pending' };
  ((shell, titleEl) => { /* the title of a widget */ })({ root: widget, slots: { header: widget.firstElementChild, identity: widget.firstElementChild } }, widget.querySelector('.egd-widget-card-title'));
  for (const [at, id, type] of [[300, 'label', 'label'], [380, 'highlight', 'highlight']]) {
    const shape = place(at, `<div id="${id}" class="egd-canvas-shape egd-canvas-shape-${type}" style="padding:12px"><span class="egd-canvas-shape-label-text" style="display:inline-block;min-width:9px;white-space:pre-wrap">금요일 납품</span></div>`);
    shape.dataset.shapeType = type; shape._labelText = '금요일 납품';
    shape.addEventListener('dblclick', ev => { if (shape.dataset.editing !== 'true') { ev.preventDefault(); beginCanvasLabelEdit(shape); } });
  }
  // As on the Desk: a press picks what it falls on and moves no cursor, but for one in a field.
  layer.addEventListener('mousedown', ev => { const node = ev.target.closest('.egd-canvas-shape, .egd-canvas-card'); if (!node || ev.target.closest('input, textarea') || node.dataset.editing) return; ev.preventDefault(); T.choose(node.id); });
  T.at = ([query, dx]) => { const box = document.querySelector(query).getBoundingClientRect(); return [Math.round(box.x + dx), Math.round(box.y + 8)]; };
  window.NAMES = ':is(#talk, #widget, #label, #highlight) > :is(.egd-codex-room-name-input, .egd-canvas-shape-label-input), #widget .egd-widget-title-input';
  const field = () => (document.activeElement?.matches?.('input, textarea') ? document.activeElement : null);
  T.look = () => ({ closed: T.closed, field: field()?.value ?? null, unseen: document.querySelectorAll('[data-egd-cursor-waits]').length });
};

test('a name or the words of a mark opened by a second press: Backspace is for the letters, and one Enter keeps them', { timeout: 120000 }, async t => {
  const edits = [cut('  function el(tag, props', '  function svgEl('), cut('  function beginCanvasLabelEdit(', '  function finishCanvasLabelEdits('), cut('  function bindChatHeadGestures(', '  // Who is in a room is one step')].join('\n');
  const title = cut('    let titleEditInput = null;', '    shell.slots.identity.appendChild(badgeEl);') + line('    shell.root._egdWriting = '), words = line('      card._egdWriting = () => (card.id');
  try {
    await withHeadlessGecko(async session => {
      await session.send('WebDriver:SetWindowRect', { width: 1000, height: 700 });
      await session.send('Marionette:SetContext', { value: 'chrome' });
      const run = inBrowser(session);
      await openDesk(run);
      await run(String(setUpNames).replace('/* the edits of the desk */', () => edits).replace('/* the title of a widget */', () => title).replace('/* the words of a conversation */', () => words));
      // The mouse of the browser itself, so that the release, the second press and what waits behind them come in their own order.
      const mouse = async (query, times, dx = 20) => {
        const [x, y] = await run(at => T.at(at), [query, dx]), click = [{ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }];
        await session.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x, y, duration: 0, origin: 'viewport' }, ...Array(times).fill(click).flat()] }] });
        await session.send('WebDriver:ReleaseActions', {});
        await run(() => T.nap(20));
      };
      const names = { conversation: '#talk .egd-codex-thread-active-title', widget: '#widget .egd-widget-card-title', label: '#label', highlight: '#highlight' };
      const seen = {};
      for (const [name, query] of Object.entries(names)) {
        const writing = query === names.conversation ? '#talk .egd-codex-input' : null;
        for (const words of writing ? [null, writing] : [null]) {
          await run(words => { T.closed = 0; T.viewport.focus(); if (words) { document.querySelector(words).focus(); T.key('a'); } }, words);
          await mouse(query, 2);
          const opened = await run(() => T.look());
          const back = await run(() => { document.activeElement.setSelectionRange?.(6, 6); T.key('Backspace', 8); return T.look(); });
          const enter = await run(async () => { T.key('Enter', 13); await T.nap(4); const { closed, field } = T.look(); return [closed, field, document.querySelectorAll(NAMES).length]; });
          await mouse(query, 2);
          const atOnce = await run(async () => { T.key('Enter', 13); await T.nap(4); return document.querySelectorAll(NAMES).length; });
          seen[words ? `${name}, words begun` : name] = { opened, back, enter, atOnce };
        }
      }
      const each = { opened: { closed: 0, field: '금요일 납품', unseen: 0 }, back: { closed: 0, field: '금요일 납', unseen: 0 }, enter: [0, null, 0], atOnce: 0 };
      assert.deepEqual(seen, { conversation: each, 'conversation, words begun': { ...each, enter: [0, 'a', 0] }, widget: each, label: each, highlight: each });
      // A second press on the rest of a head makes the card large or small again; that is no press for the key, and the words go on under the cursor.
      const sized = async times => { await run(() => { T.closed = 0; const field = document.querySelector('#talk .egd-codex-input'); field.value = '금요일 오전'; field.focus(); field.setSelectionRange(6, 6); }); await mouse('#talk .egd-codex-thread-active-head', times, 200); return run(() => { T.key('Backspace', 8); return [T.closed, document.querySelector('#talk .egd-codex-input').value]; }); };
      assert.deepEqual([await sized(2), await sized(1)], [[0, '금요일 오'], [1, '금요일 오전']], 'pressed twice, and once');
      // While they are being written a press beside them, on the same head or mark, leaves the cursor where it is, or ends the writing.
      const beside = {};
      for (const [name, query, edge] of [['conversation', names.conversation, '#talk .egd-codex-thread-active-head'], ['widget', names.widget, '#widget .egd-card-header'], ['label', names.label, '#label']]) {
        await run(() => { T.closed = 0; T.viewport.focus(); }); await mouse(query, 2);
        beside[name] = await run(async edge => {
          const field = document.activeElement, node = document.querySelector(edge); field.value = '금요일 납품'; field.setSelectionRange(2, 2);
          for (const [Kind, type] of [[PointerEvent, 'pointerdown'], [PointerEvent, 'pointerup'], [MouseEvent, 'mouseup']]) node.dispatchEvent(new Kind(type, { bubbles: true, clientX: 9, clientY: 9 }));
          T.choose(node.closest('.egd-canvas-card, .egd-canvas-shape').id); await T.nap(4);
          T.key('Backspace', 8); const seen = [T.look(), document.activeElement === field]; T.key('Escape', 27); return seen;
        }, edge);
      }
      const still = [{ closed: 0, field: '금일 납품', unseen: 0 }, true];
      assert.deepEqual(beside, { conversation: still, widget: still, label: still });
      // Words that would go with the card: the head is pressed while they are written, or later, and the key takes neither the card nor them.
      const unsent = await run(async () => {
        const seen = {}, { viewport, state } = T, notice = '저장하지 않은 글을 편집 중인 카드가 있어 치우지 않았습니다. 글을 저장하거나, 그 카드를 닫기 단추로 닫아 주세요.';
        for (const [name, id, query] of [['answer', 'talk', '.egd-task-answer-text'], ['choice', 'talk', '[data-testid="chat-choice-option"]'], ['reason', 'widget', '.egd-widget-approval-reason']]) {
          state.codex.chatCardEntityId = 'talk'; T.said.length = 0;
          const field = document.getElementById(id).querySelector(query), head = document.querySelector(id === 'talk' ? '#talk .egd-codex-thread-active-title' : '#widget .egd-card-header'), press = [];
          field.value = '금요일 오전'; field.focus();
          for (const type of ['pointerdown', 'pointerup']) { head.dispatchEvent(new PointerEvent(type, { bubbles: true })); T.choose(id); }
          await T.nap(4); press.push(T.back(), document.activeElement === field);
          await T.press(head, () => T.choose(id)); viewport.focus(); press.push(T.back(), field.value);
          press.push(T.said.length === 2 && T.said.every(text => text === notice)); field.value = ' '; press.push(T.back()); field.value = ''; seen[name] = press;
        }
        const reason = document.querySelector('#widget .egd-widget-approval-reason'), widget = document.getElementById('widget');
        await T.press(widget.firstElementChild, () => T.choose('widget')); widget.firstElementChild.focus(); reason.value = '단가 다름'; widget._widgetRecord.status = 'cancelled'; seen.answered = T.back();
        return seen;
      });
      const stays = [0, true, 0, '금요일 오전', true, 1];
      assert.deepEqual(unsent, { answer: stays, choice: stays, reason: stays, answered: 1 });
    }, { prefix: 'double-press-', timeoutMs: 60000 });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});

test('the settings while an Agent is edited and a memo with an unsent answer say they hold words', () => {
  const card = {}, fields = [{ value: '' }, { value: ' ' }], agents = { mode: 'list' };
  card.querySelectorAll = query => { for (const name of query.match(/egd-[a-z-]+/g)) assert.ok(source.includes(`class: '${name}'`), `${name} is a field of the settings`); return fields; };
  new Function('card', 'agents', line('    card._egdWriting = () => agents.mode'))(card, agents);
  assert.equal(card._egdWriting(), false); fields[1].value = '거래처 계정'; assert.equal(card._egdWriting(), true, 'the name of a new account is kept nowhere yet');
  fields[1].value = ''; agents.mode = 'edit'; assert.equal(card._egdWriting(), true);
  assert.match(source, /root\._egdWriting = \(\) => !!\(replyInput\.value\.trim\(\) \|\| question\.value\.trim\(\)\);/);
});
