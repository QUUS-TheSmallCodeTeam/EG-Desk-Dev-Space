// What waits unread in a Chat card of the Side Panel: counted while its place there cannot be seen, gone when the place is seen again. Real panel, real lines of the Surface.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ErrorText from '../overlay/resources/EGDeskErrorText.sys.mjs';

const text = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const source = text('../overlay/JS/eg-desk-surface.uc.js'), panelTest = text('./egdesk-side-dock-focus-stage.test.mjs');
const cut = (from, to, of = source) => {
  const i = of.indexOf(from), j = of.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return of.slice(i, j);
};
const miniDOM = new Function(`${cut('function miniDOM()', '\ntest(', panelTest)}\nreturn miniDOM;`)();
const counted = '            if (!alreadySeen && keys.length > 0 && !isViewed) unreadIncrement = 1;';
const lines = {
  cards: cut('  function chatCardsOnDesk() {', "  // The card that is 'this conversation' for a room:"),
  keep: cut('  function keepChatCardRoom(card) {', '  function focusChatCardComposer(card) {'),
  write: cut('  function writeInChatCard(card) {', '  // A press on a Chat card that is not written in is first of all a press'),
  arrives: cut("            const canvasOpen = state.codex.chatDockMode === 'canvas' || !!state.codex.chatCardEntityId;", counted) + counted,
  read: cut('    const markThreadRead = (threadId) => {', '    let preserveThreadUpdatedAt = false;'),
  bridge: cut('      leaveRooms() {', '      selectThread(threadId, options = {}) {'),
  layout: cut("        const reason = info?.reason || '';\n        if (info?.visible && (reason === 'select'", "        if (\n          info?.visible\n          && (reason === 'pin'"),
  leaves: cut('      onUnpinCard: (card, { ', '      onLayoutChange: (info = {}) => {'),
  comesOut: cut('  function sideDockReservedWidthNow() {', '  function transitionFocusForTargetCard(card) {'),
  large: cut('  function enterCardFullscreen(card) {', '  function exitCardFullscreen('),
  beside: cut('  function enterFocusSplit(', '  function exitFocusSplit('),
  apart: cut('  function exitFocusSplit(', '  function swapFocusSplit('),
  tidied: cut('  function focusStageCleanup(', '  function focusStageAnimateExit('),
  camera: cut('  function ensureFocusStageAnimator() {', '  function syncSideDockTriggers() {'),
  glidesBack: cut('  function focusStageAnimateExit(', '  function syncCardFullscreenLayout('),
  framed: cut('  function syncCardFullscreenLayout(', '  function closeAllAgentTimelines('),
  ended: cut('  function exitCardFullscreen(card = null', '  // 크게 보는 동안 사용자가 직접 열었거나'),
  cleared: cut('  async function clearCanvasEntitiesForRestore() {', '  function restoreCardFromState('),
  boardCloses: cut('  async function clearCurrentAgendaView(', '  // What closes with this Board'),
  twoAtOnce: cut('      onFocusSplit: (primaryCard, ', '      onCalloutEscapeLayerSync'),
};
const PAIR = ['room-1', 'room-2'];

// cards: [card id, room, 'list' when it shows its list, 'memo' for a card that is no Chat]. The first one is written in. `frame`: a card whose frame on the Desk is folded; `large`: the card shown large. `places`: where cards lie on the Desk, seen through a camera; without it nothing has a size.
function desk(cards, { on = true, stack = false, stream = false, frame = null, large = null, places = null } = {}) {
  const { doc, canvas, el } = miniDOM(), byId = new Map();
  for (const [id, room, view = 'conversation'] of cards) {
    const card = el('div', { id, class: view === 'memo' ? 'egd-canvas-card' : 'egd-canvas-card egd-chat-card' });
    Object.assign(card.style, { left: '100px', top: '100px', width: '300px', height: '300px' });
    if (room) card._chatRoom = { id: room, view, shown: room, read: true };
    if (places?.[id]) [card.style.left, card.style.top] = places[id].map(px => `${px}px`);
    if (places) card.getBoundingClientRect = () => {
      const [x, y, width, height] = ['left', 'top', 'width', 'height'].map(key => parseFloat(card.style[key]) * state.zoom);
      return { left: state.pan.x + x, top: state.pan.y + y, right: state.pan.x + x + width, bottom: state.pan.y + y + height, width, height };
    };
    canvas.appendChild(card); byId.set(id, card);
  }
  const first = byId.get(cards[0][0]), draws = { count: 0 };
  const state = { hudOpen: false, hudApp: 'chat', codex: { chatDockMode: 'canvas', chatCardEntityId: first.id, activeThreadId: first._chatRoom.id, hudView: first._chatRoom.view,
    threads: ['room-1', 'room-2', 'room-3'].map(id => ({ id, unreadCount: 0, messages: [], updatedAt: 1 })) } };
  Object.assign(state, { agenda: {}, sourceRefs: {}, boards: { projections: {}, activeProjectionId: null } });
  const camera = (x, y, zoom) => Object.assign(state, { pan: { x, y }, panTarget: { x, y }, zoom, zoomTarget: zoom });
  if (places) { camera(0, 0, 1); state.setCanvasViewportTarget = to => camera(to.pan.x, to.pan.y, to.zoom); }
  // Pictures are drawn when the test says so.
  let clock = 0, frames = [];
  const window = { innerWidth: 1440, innerHeight: 900, performance: { now: () => clock }, setTimeout() {}, cancelAnimationFrame: asked => { frames = frames.filter(frame => frame !== asked); }, requestAnimationFrame: draw => { const frame = { draw }; frames.push(frame); return frame; } };
  const picture = async () => { clock += 16; for (const frame of frames.splice(0)) frame.draw(clock); await null; };
  let onLayout = null, leaves = null;
  if (large) state.cardFullscreen = { cardId: large };
  const folded = { frameId: 'f', collapsed: true }, foldedAway = () => { if (frame) byId.get(frame).hidden = folded.collapsed; };
  state.entityFrames = { getFrameForCard: id => (id === frame ? folded : null), toggleCollapse: (id, value) => { folded.collapsed = value; }, syncAll: foldedAway };
  const dock = SideDock.createSideDock({ window: { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} }, document: doc, el, deskIcon: () => el('span'), onRequestCanvasHost: () => canvas,
    onLayoutChange: info => onLayout?.(info), onUnpinCard: (card, meta) => leaves.onUnpinCard(card, meta), onCardOnDesk: card => leaves.onCardOnDesk?.(card) });
  const same = (a, b) => a === b || on && stream && PAIR.includes(a) && PAIR.includes(b);
  const context = vm.createContext({ state, sideDockInstance: dock, draws, window, SurfaceState, ErrorText, toggleHUD() {}, ChatState: { clientThreadBinding: () => null },
    FocusStage, document: { documentElement: doc.documentElement, activeElement: null, getElementById: id => byId.get(id) || null, querySelectorAll: selector => (/^\.egd-(chat|canvas)-card$/.test(selector) ? [...byId.values()].filter(card => card.classList.contains(selector.slice(1)) && (selector === '.egd-chat-card' || card.isConnected)) : []) },
    focusCanvasCard() {}, revealOpenCanvasCard() {}, markAgendaDirty() {}, isCardFullscreen: card => state.cardFullscreen?.cardId === card.id,
    queueMicrotask, normalizeHudView: view => (view === 'list' ? 'list' : 'conversation'), agentProjectsOn: () => on, sameAgentStreamThreadIds: same,
    agentStreamActiveFor: thread => (on && stream && PAIR.includes(thread.id) ? 'p-jian' : null), agentStreamRooms: () => state.codex.threads.filter(thread => PAIR.includes(thread.id)),
    getCodexThreadById: (codex, id) => codex.threads.find(thread => thread.id === id) || null, findThreadIndexById: id => state.codex.threads.findIndex(thread => thread.id === id) });
  vm.runInContext(`
    const updateThreadById = (id, change) => { state.codex.threads = state.codex.threads.map(thread => (thread.id === id ? change(thread) : thread)); return getCodexThreadById(state.codex, id); };
    const withPreservedThreadUpdatedAt = run => run(), emit = () => { draws.count += 1; };
    ${lines.read}
    ${lines.cards}
    ${lines.keep}
    ${lines.write}
    state.codexBridge = { ${lines.bridge}
      selectThread(id, { openConversation = true } = {}) { setActiveThread(id, { markRead: openConversation }); if (openConversation) state.codex.hudView = 'conversation'; emit(); },
      setHudView(view) { state.codex.hudView = view; emit(); } };
    globalThis.onLayout = info => { ${lines.layout} };
    globalThis.leaves = { ${lines.leaves} };
    let cardZ = 1, sideDockStepRunning = false;
    state.surface = {};
    const getCardRect = () => ({}), setActiveEntity = () => {}, setHudPresentationHidden = () => {}, syncAllBrowserCardWheelLocks = () => {}, applyCardRect = () => {}, syncSideDockTriggers = () => {}, syncViewportAgendaRail = () => {},
      restoreHudAfterCardFullscreen = () => {}, safeViewportRect = () => null, focusStageSyncFrame = () => true, focusReducedMotionNow = () => false,
      boardNotice = () => {}, refreshBoardRegion = () => {}, unregisterSourceRefCard = () => {}, syncAllDeskWindowBoardMetadata = () => {}, markAgendaClosed = () => {}, closeAgendaCloseGuard = () => {}, scheduleDeskSessionSave = () => {}, invalidateReviewContext = () => {}, refreshDeskMinimap = () => {};
    let focusStageAnimator = null;
    ${lines.comesOut}
    ${lines.large}
    ${lines.beside}
    ${lines.apart}
    ${lines.camera}
    ${lines.tidied}
    ${lines.glidesBack}
    ${lines.framed}
    ${lines.ended}
    ${lines.cleared}
    ${lines.boardCloses}
    Object.assign(globalThis, { clearCanvasEntitiesForRestore, clearCurrentAgendaView, completeAgendaClose, ${lines.twoAtOnce} enterFocusSplit, exitFocusSplit, exitCardFullscreen, enterLarge: (card, mode = 'focus') => { if (mode === 'focus') state.cardFocusIntent = card.id; enterCardFullscreen(card); } });
    globalThis.answer = threadId => { const alreadySeen = false, keys = ['one']; let unreadIncrement = 0;
      ${lines.arrives}
      if (unreadIncrement) updateThreadById(threadId, thread => ({ ...thread, unreadCount: thread.unreadCount + 1 })); };
  `, context);
  onLayout = context.onLayout; leaves = context.leaves;
  if (stack) dock.setLayoutMode('stack');
  for (const [id] of [...cards].reverse()) assert.ok(dock.pinCard(byId.get(id)), id);
  // The Board that these cards belong to is closed. `slow`: cards that take a moment to go, as a File does.
  const board = (ids, slow, goes = true) => {
    state.boards.projections.b = { id: 'b', boardId: 'board', members: ids.map(viewId => ({ viewId })) };
    for (const id of ids) byId.get(id).dataset.projectionId = 'b';
    for (const id of slow) byId.get(id)._beforeClose = async () => goes;
    return context.completeAgendaClose({ projectionId: 'b' });
  };
  // Until nothing is waited for any more.
  const rest = async () => { for (let i = 0; frames.length && i < 100; i += 1) await picture(); assert.equal(frames.length, 0, 'the wait ends'); };
  return { dock, state, draws, camera, picture, pass: ms => { clock += ms; }, rest, frames: () => frames.length, board, clearDesk: context.clearCanvasEntitiesForRestore, clearView: context.clearCurrentAgendaView, card: id => byId.get(id), onDesk: id => byId.get(id).parentNode === canvas, enterLarge: (id, mode) => context.enterLarge(byId.get(id), mode), putBeside: id => context.enterFocusSplit(byId.get(id)), showTwo: (id, other) => context.onFocusSplit(byId.get(id), byId.get(other)),
    // One press each, and what comes after it has run.
    endLarge: async options => { assert.equal(context.exitCardFullscreen(null, options), true); await null; }, endSplit: async () => { assert.equal(context.exitFocusSplit(), true); await null; },
    press: testid => doc.documentElement.querySelectorAll(`[data-testid="${testid}"]`).find(node => node.dataset.stackId === 'c1').dispatch('click'), answer: context.answer, unread: id => state.codex.threads.find(thread => thread.id === id).unreadCount };
}

test('a folded Side Panel counts what arrives, and unfolding it leaves nothing unread', () => {
  const at = desk([['c1', 'room-1']]);
  at.answer('room-1');
  assert.equal(at.unread('room-1'), 0, 'seen as it came');
  at.dock.setCollapsed(true); at.answer('room-1'); at.answer('room-1');
  assert.equal(at.unread('room-1'), 2);
  at.dock.setCollapsed(false);
  assert.equal(at.unread('room-1'), 0);
  const drawn = at.draws.count;
  at.dock.setCollapsed(true); at.dock.setCollapsed(false);
  assert.equal(at.draws.count, drawn, 'nothing waited: nothing is drawn again');
});

test('tabs: the chosen tab is the one seen, also when its card was the one written in all along', () => {
  for (const other of [null, 'room-2']) {
    const at = desk([['c1', 'room-1'], ['c2', other]]);
    at.dock.selectTab('c2');
    if (other) { at.state.codex.chatCardEntityId = 'c1'; at.state.codex.activeThreadId = 'room-1'; }
    at.answer('room-1');
    assert.equal(at.unread('room-1'), 1, 'behind another tab');
    at.dock.selectTab('c1');
    assert.equal(at.unread('room-1'), 0);
  }
});

test('stacked: a folded place and a place beyond the ones shown count as unseen, and are seen once they open', () => {
  const folded = desk([['c1', 'room-1'], ['c2', null]], { stack: true });
  folded.dock.setStackItemCollapsed('c1', true); folded.answer('room-1');
  assert.equal(folded.unread('room-1'), 1);
  folded.dock.setStackItemCollapsed('c1', false);
  assert.equal(folded.unread('room-1'), 0);

  const far = desk([['c1', 'room-1'], ['c2', null], ['c3', null], ['c4', null]], { stack: true });
  far.dock.selectTab('c4');
  const hidden = ['c1', 'c2', 'c3', 'c4'].filter(id => !far.dock.getStackVisibleIds().includes(id));
  assert.ok(hidden.includes('c1'), `hidden: ${hidden}`);
  far.answer('room-1');
  assert.equal(far.unread('room-1'), 1);
  far.dock.selectTab('c1');
  assert.equal(far.unread('room-1'), 0);

  // Two conversations side by side: both are seen when the whole panel is unfolded, not only the one written in.
  const both = desk([['c1', 'room-1'], ['c2', 'room-2']], { stack: true });
  both.dock.setCollapsed(true); both.answer('room-1'); both.answer('room-2');
  assert.deepEqual([both.unread('room-1'), both.unread('room-2')], [1, 1]);
  both.dock.setCollapsed(false);
  assert.deepEqual([both.unread('room-1'), both.unread('room-2')], [0, 0]);
});

test('one Agent log over two conversations: unfolding it has shown both', () => {
  const at = desk([['c1', 'room-1']], { stream: true });
  at.dock.setCollapsed(true); at.answer('room-2');
  assert.equal(at.unread('room-2'), 1);
  at.dock.setCollapsed(false);
  assert.equal(at.unread('room-2'), 0);
});

test('a card that shows its list has not shown the conversation: what waits there goes on waiting', () => {
  for (const stack of [false, true]) {
    const at = desk([['c1', 'room-1', 'list']], { stack });
    at.dock.setCollapsed(true); at.answer('room-1');
    assert.equal(at.unread('room-1'), 1);
    at.dock.setCollapsed(false);
    assert.equal(at.unread('room-1'), 1, stack ? 'stacked' : 'tabs');
  }
  const two = desk([['c1', 'room-1'], ['c2', 'room-2', 'list']], { stack: true });
  two.dock.setCollapsed(true); two.answer('room-1'); two.answer('room-2');
  two.dock.setCollapsed(false);
  assert.deepEqual([two.unread('room-1'), two.unread('room-2')], [0, 1]);
});

test('taken out of the panel without unfolding its place first: on the Desk it is seen, and nothing goes on waiting', () => {
  for (const testid of ['side-dock-pop-to-canvas', 'side-dock-stack-unpin']) {
    const at = desk([['c1', 'room-1'], ['c2', 'room-2']], { stack: true });
    at.dock.setStackItemCollapsed('c1', true); at.answer('room-1'); at.dock.setStackItemCollapsed('c2', true); at.answer('room-2');
    assert.deepEqual([at.unread('room-1'), at.unread('room-2')], [1, 1]);
    at.press(testid);
    assert.equal(at.onDesk('c1'), true, `${testid} puts the card on the Desk, it does not close it`);
    assert.deepEqual([at.unread('room-1'), at.unread('room-2')], [0, 1], 'only the one that came out');
  }
  const tab = desk([['c1', 'room-1'], ['c2', 'room-2']]);
  tab.dock.selectTab('c2'); tab.answer('room-1');
  assert.equal(tab.unread('room-1'), 1);
  tab.dock.unpinCard(tab.card('c1'), { focus: false });
  assert.equal(tab.unread('room-1'), 0, 'from behind another tab');
});

test('out of the panel but not to be seen, or not showing the conversation: it goes on waiting', () => {
  const folded = (options, cards = [['c1', 'room-1'], ['c2', null]]) => { const at = desk(cards, { stack: true, ...options }); at.dock.setStackItemCollapsed('c1', true); at.answer('room-1'); assert.equal(at.unread('room-1'), 1); return at; };
  const list = folded({}, [['c1', 'room-1', 'list'], ['c2', null]]);
  list.press('side-dock-pop-to-canvas'); assert.equal(list.unread('room-1'), 1, 'its list');
  const framed = folded({ frame: 'c1' });
  framed.press('side-dock-stack-unpin'); assert.deepEqual([framed.card('c1').hidden, framed.unread('room-1')], [true, 1], 'back in its folded frame');
  const opened = folded({ frame: 'c1' });
  opened.press('side-dock-pop-to-canvas'); assert.deepEqual([opened.card('c1').hidden, opened.unread('room-1')], [false, 0], 'taken out for good, the frame opens');
  const small = folded(); small.card('c1').classList.add('egd-card-collapsed');
  small.press('side-dock-stack-unpin'); assert.equal(small.unread('room-1'), 1, 'folded to its title');
  const behind = folded({ large: 'c2' });
  behind.press('side-dock-stack-unpin'); assert.equal(behind.unread('room-1'), 1, 'behind the card shown large');
  const gone = folded(); gone.dock.removeTab('c1');
  assert.deepEqual([gone.onDesk('c1'), gone.unread('room-1')], [false, 1], 'not put on the Desk');
  const quit = folded(); quit.dock.dispose();
  assert.equal(quit.unread('room-1'), 1, 'the window goes away: nobody has seen anything');
  // A card that is no Chat has no conversation, whichever one is written in.
  const memo = folded({}, [['c1', 'room-1'], ['c2', null, 'memo']]);
  memo.dock.unpinCard(memo.card('c2'), { focus: true }); assert.equal(memo.unread('room-1'), 1);
});

// Two conversations wait in folded places of the panel, and a card with none is there to be shown large.
const waiting = (options, view) => {
  const at = desk([['c1', 'room-1', view], ['c2', 'room-2'], ['c3', null], ['c4', null]], { stack: true, ...options });
  for (const [id, room] of [['c1', 'room-1'], ['c2', 'room-2']]) { at.dock.setStackItemCollapsed(id, true); at.state.codex.threads.find(thread => thread.id === room).unreadCount = 1; }
  return at;
};
const unread = at => [at.unread('room-1'), at.unread('room-2')];

test('put beside the card shown large, a conversation is seen, whichever way it gets there', () => {
  const ways = {
    'chosen for the second place': at => { at.enterLarge('c3'); return at.putBeside('c1'); },
    'both named, the first one is large already': at => { at.enterLarge('c3'); return at.showTwo('c3', 'c1'); },
    'both named, another card is large': at => { at.enterLarge('c4'); return at.showTwo('c3', 'c1'); },
    'both named, none is large': at => at.showTwo('c3', 'c1'),
    'it is the first of the two, another card is large': at => { at.enterLarge('c4'); return at.showTwo('c1', 'c3'); },
    'it was on the Desk behind the large card': at => { at.enterLarge('c3'); at.press('side-dock-stack-unpin'); assert.deepEqual(unread(at), [1, 1], 'not seen there'); return at.putBeside('c1'); },
    'it was folded to its title': at => { at.card('c1').classList.add('egd-card-collapsed'); at.press('side-dock-stack-unpin'); assert.deepEqual(unread(at), [1, 1], 'not seen there'); at.enterLarge('c3'); return at.putBeside('c1'); },
  };
  for (const [way, go] of Object.entries(ways)) {
    const at = waiting();
    assert.equal(go(at), true, way);
    assert.deepEqual([at.state.cardFullscreen.cardId, at.state.cardFullscreen.split.cardId].sort(), ['c1', 'c3'], way);
    assert.deepEqual(unread(at), [0, 1], `${way}: only the one in sight`);
  }
});

test('shown large from the panel while another card is large, a conversation is seen', () => {
  for (const mode of ['maximized', 'focus']) {
    const at = waiting();
    at.enterLarge('c3', mode); at.enterLarge('c1', mode);
    assert.deepEqual([at.state.cardFullscreen.cardId, at.state.cardFullscreen.mode, ...unread(at)], ['c1', mode, 0, 1]);
    const behind = waiting();
    behind.enterLarge('c3', mode); behind.press('side-dock-stack-unpin');
    assert.deepEqual(unread(behind), [1, 1], 'behind the large card');
    behind.enterLarge('c1', mode);
    assert.deepEqual(unread(behind), [0, 1], 'and large itself');
  }
});

test('large or beside it, what is not in sight goes on waiting', () => {
  const list = waiting({}, 'list');
  list.enterLarge('c3'); list.putBeside('c1'); assert.deepEqual(unread(list), [1, 1], 'its list, beside');
  list.enterLarge('c1'); assert.deepEqual(unread(list), [1, 1], 'its list, large');
  // Only the focus view has a second place: otherwise the card stays in the panel.
  const no = waiting();
  no.enterLarge('c3', 'maximized'); assert.equal(no.putBeside('c1'), false);
  assert.deepEqual([no.onDesk('c1'), ...unread(no)], [false, 1, 1]);
  // Two are in sight already: a third one taken out lies behind them.
  const third = waiting();
  third.enterLarge('c3'); third.putBeside('c2'); third.press('side-dock-stack-unpin');
  assert.deepEqual([third.onDesk('c1'), ...unread(third)], [true, 1, 0]);
});

// Taken out of the panel while c3 is large: it lies on the Desk behind that card, and waits.
const behindLarge = (options, view, mode) => { const at = waiting(options, view); at.enterLarge('c3', mode); at.press('side-dock-stack-unpin'); assert.deepEqual([at.onDesk('c1'), ...unread(at)], [true, 1, 1]); return at; };

test('the large view ends and the Desk is there again: what stood behind it has been seen, what is still folded in the panel has not', async () => {
  for (const mode of ['maximized', 'focus']) for (const options of [{}, { immediate: true }, { preserveCamera: true, skipFocusRestore: true }]) {
    const at = behindLarge({}, undefined, mode);
    await at.endLarge(options);
    assert.deepEqual([at.state.cardFullscreen, ...unread(at)], [null, 0, 1], `${mode} ${JSON.stringify(options)}`);
  }
  // The whole panel is folded: its card stands in it as before, and nobody sees it.
  const folded = desk([['c1', 'room-1'], ['c2', null]]);
  folded.dock.unpinCard(folded.card('c2'), { focus: false }); folded.dock.setCollapsed(true); folded.answer('room-1'); folded.enterLarge('c2');
  await folded.endLarge();
  assert.deepEqual([folded.card('c1').hidden, folded.unread('room-1')], [false, 1]);
});

test('two shown side by side: one leaves and the other is still large, so what stands behind waits until that one ends too', async () => {
  const at = behindLarge();
  at.putBeside('c4');
  await at.endSplit();
  assert.deepEqual([at.state.cardFullscreen.cardId, at.state.cardFullscreen.split, ...unread(at)], ['c3', null, 1, 1]);
  await at.endLarge();
  assert.deepEqual(unread(at), [0, 1]);
  // Both end in one press.
  const both = behindLarge();
  both.putBeside('c4');
  await both.endLarge();
  assert.deepEqual([both.state.cardFullscreen, ...unread(both)], [null, 0, 1]);
  // The large one of the two is gone from the Desk: parting them leaves no large card.
  const gone = behindLarge();
  gone.putBeside('c4'); gone.card('c3').remove();
  await gone.endSplit();
  assert.deepEqual([gone.state.cardFullscreen, ...unread(gone)], [null, 0, 1]);
});

test('the large view ends, but the conversation is not in sight: it goes on waiting', async () => {
  const list = behindLarge({}, 'list');
  await list.endLarge(); assert.deepEqual(unread(list), [1, 1], 'its list');
  const small = behindLarge(); small.card('c1').classList.add('egd-card-collapsed');
  await small.endLarge(); assert.deepEqual(unread(small), [1, 1], 'folded to its title');
  const framed = behindLarge({ frame: 'c1' });
  await framed.endLarge(); assert.deepEqual([framed.card('c1').hidden, ...unread(framed)], [true, 1, 1], 'in its folded frame');
  // One large card gives way to another in the same press: the Desk was never there.
  const next = behindLarge();
  next.enterLarge('c4'); await null;
  assert.deepEqual([next.state.cardFullscreen.cardId, ...unread(next)], ['c4', 1, 1]);
  await next.endLarge(); assert.deepEqual(unread(next), [0, 1]);
});

test('a Board closes, or the Desk is put away for another one: what stood behind the large card was on its way out, and goes on waiting', async () => {
  // One card after another goes, and one of them takes a moment: the conversation still stands there meanwhile.
  const closed = behindLarge(), closing = closed.board(['c3', 'c4', 'c1'], ['c4']);
  assert.equal(await closing, true); await closed.rest();
  assert.deepEqual([closed.state.cardFullscreen, closed.onDesk('c1'), ...unread(closed)], [null, false, 1, 1]);
  const put = async (at, away) => {
    for (const id of ['c1', 'c4']) at.card(id)._beforeClose = async () => true;
    assert.equal(await away(), true); await at.rest();
    assert.deepEqual([at.state.cardFullscreen, at.onDesk('c1'), ...unread(at)], [null, false, 1, 1]);
  };
  const view = behindLarge(); await put(view, () => view.clearView());
  const another = behindLarge(); another.state.surface.restoring = true;
  await put(another, async () => { const gone = await another.clearDesk(); another.state.surface.restoring = false; return gone; });
});

test('a Board closes and the conversation behind its large card stays on the Desk: it is seen once the last card has gone', async () => {
  const other = behindLarge(), closing = other.board(['c3', 'c4'], ['c4']);
  await null; assert.deepEqual(unread(other), [1, 1], 'cards are still going');
  assert.equal(await closing, true); await other.rest();
  assert.deepEqual([other.onDesk('c1'), ...unread(other)], [true, 0, 1]);
  // A card that cannot go keeps the Board open, and with it the conversation.
  const kept = behindLarge();
  assert.equal(await kept.board(['c3', 'c4', 'c1'], ['c4'], false), false); await kept.rest();
  assert.deepEqual([kept.state.cardFullscreen, kept.onDesk('c1'), ...unread(kept)], [null, true, 0, 1]);
});

// Where the cards lie: c3 is shown large, and c1 comes out of the panel to its place on the Desk.
const lies = (c1, options) => ({ places: { c1, c2: [0, 0], c3: [100, 100], c4: [100, 500] }, ...options });

test('the large view ends, but the conversation lies outside the window or under the Side Panel: it goes on waiting', async () => {
  for (const [where, c1, seen] of [['beside it', [500, 100], true], ['its edge is in the window', [-280, 100], true], ['far to the right', [2000, 100], false], ['to the left', [-400, 100], false], ['above', [100, -400], false], ['below', [100, 950], false], ['under the Side Panel', [1100, 100], false]]) {
    const at = behindLarge(lies(c1));
    await at.endLarge();
    assert.deepEqual(unread(at), [seen ? 0 : 1, 1], where);
  }
});

test('the large view ends far out, where a conversation is only a sheet with its name or a dot: it goes on waiting', async () => {
  for (const [level, seen] of [['outline', false], ['marker', false], ['detail', true]]) for (const options of [{}, lies([500, 100])]) {
    const at = behindLarge(options); at.card('c1').dataset.egdSemanticLevel = level;
    await at.endLarge();
    assert.deepEqual(unread(at), [seen ? 0 : 1, 1], level);
  }
  // Large itself or beside the large one it is there to be read, whatever it was on the Desk a moment ago.
  const large = behindLarge(lies([2000, 100])); large.card('c1').dataset.egdSemanticLevel = 'marker';
  large.enterLarge('c1'); assert.deepEqual(unread(large), [0, 1]);
  const beside = behindLarge(lies([2000, 100])); beside.card('c1').dataset.egdSemanticLevel = 'marker';
  beside.putBeside('c1'); assert.deepEqual(unread(beside), [0, 1]);
});

test('the camera glides back from the large card: what is in sight where it comes to rest has been seen, and nothing before', async () => {
  for (const [c1, seen] of [[[500, 100], true], [[2000, 100], false]]) {
    const at = behindLarge(lies(c1));
    at.state.cardFullscreen._focusStageApplied = true;
    at.camera(-450, -450, 4.5); // onto c3: everything beside it is outside the window
    await at.endLarge({});
    assert.deepEqual([at.state._focusStageTransitionInFlight, ...unread(at)], [true, 1, 1], 'on its way');
    await at.picture(); assert.deepEqual(unread(at), [1, 1]);
    await at.rest();
    assert.deepEqual([at.state.zoom, ...unread(at)], [1, seen ? 0 : 1, 1]);
  }
  // Another card is shown large before the camera is back: the Desk was never there.
  const next = behindLarge(lies([500, 100]));
  next.state.cardFullscreen._focusStageApplied = true; next.camera(-450, -450, 4.5);
  await next.endLarge({}); await next.picture(); next.enterLarge('c4'); await next.rest();
  assert.deepEqual(unread(next), [1, 1]);
});

test('taken out of the panel to a place outside the window, a conversation waits; brought into sight, it is seen when the camera rests', async () => {
  const out = options => { const at = waiting(lies([2000, 100], options)); at.dock.unpinCard(at.card('c1'), { focus: false }); assert.equal(at.onDesk('c1'), true); return at; };
  const away = out(); await away.rest();
  assert.deepEqual(unread(away), [1, 1]);
  const at = waiting(lies([2000, 100]));
  at.state.panTarget = { x: -1500, y: 0 }; // the camera has begun to go there
  at.dock.unpinCard(at.card('c1'), { focus: false }); await at.picture();
  assert.deepEqual(unread(at), [1, 1], 'on its way');
  at.camera(-1500, 0, 1); await at.rest();
  assert.deepEqual(unread(at), [0, 1]);
});

test('however many wait for the Desk to rest, it is looked at once a picture, and each conversation is seen when it does', async () => {
  const at = waiting(lies([500, 100]));
  at.state.surface.restoring = true; // the Desk is being laid out again
  for (const id of ['c1', 'c2']) at.dock.unpinCard(at.card(id), { focus: false });
  at.enterLarge('c3'); await at.endLarge({ immediate: true, preserveCamera: true });
  at.enterLarge('c3'); await at.endLarge({ immediate: true, preserveCamera: true });
  assert.deepEqual([at.frames(), ...unread(at)], [1, 1, 1]);
  await at.picture(); assert.deepEqual([at.frames(), ...unread(at)], [1, 1, 1], 'still being laid out');
  at.state.surface.restoring = false; const drawn = at.draws.count; await at.picture();
  assert.deepEqual([at.frames(), ...unread(at), at.draws.count - drawn], [0, 0, 0, 2], 'each one once');
});

test('a Desk that does not come to rest is waited for ten seconds and no longer: nothing counts as seen, and the next time it is waited for anew', async () => {
  const pictures = async (at, seconds) => { for (let i = 0; i < seconds * 1000 / 16; i += 1) await at.picture(); };
  const at = waiting(lies([500, 100]));
  at.state.surface.restoring = true; at.dock.unpinCard(at.card('c1'), { focus: false });
  await pictures(at, 9); assert.deepEqual([at.frames(), ...unread(at)], [1, 1, 1], 'waited for');
  at.dock.unpinCard(at.card('c2'), { focus: false }); // this one has its own ten seconds
  await pictures(at, 2); assert.deepEqual([at.frames(), ...unread(at)], [1, 1, 1]);
  await pictures(at, 9); assert.deepEqual([at.frames(), ...unread(at)], [0, 1, 1], 'given up');
  at.state.surface.restoring = false; await pictures(at, 1);
  assert.deepEqual(unread(at), [1, 1], 'nobody looks any more');
  at.enterLarge('c3'); await at.endLarge({ immediate: true, preserveCamera: true });
  assert.deepEqual(unread(at), [0, 0]);
  // The window was put away meanwhile and no picture was drawn: the Desk rests at the first one, however late it is.
  const late = waiting(lies([500, 100]));
  late.state.surface.restoring = true; late.dock.unpinCard(late.card('c1'), { focus: false }); await late.picture();
  late.state.surface.restoring = false; late.pass(60000); await late.picture();
  assert.deepEqual([late.frames(), ...unread(late)], [0, 0, 1]);
});

test('with the switch off, large and beside it change nothing that waits', async () => {
  const at = waiting({ on: false }), drawn = at.draws.count;
  at.enterLarge('c4'); at.showTwo('c3', 'c1'); at.enterLarge('c2');
  assert.deepEqual([...unread(at), at.draws.count], [1, 1, drawn]);
  await at.endLarge();
  const behind = behindLarge({ on: false }); behind.putBeside('c4'); await behind.endSplit(); await behind.endLarge();
  // Nor is anything waited for.
  const going = waiting(lies([500, 100], { on: false })); going.state.panTarget = { x: -900, y: 0 };
  going.dock.unpinCard(going.card('c1'), { focus: false }); going.enterLarge('c3'); await going.endLarge({ immediate: true, preserveCamera: true });
  assert.deepEqual([going.frames(), ...unread(going)], [0, 1, 1]);
  assert.deepEqual([...unread(at), at.draws.count, ...unread(behind), behind.draws.count], [1, 1, drawn, 1, 1, drawn]);
});

test('with the switch off nothing of this happens: the open conversation is counted as before', () => {
  for (const stack of [false, true]) {
    const at = desk([['c1', 'room-1'], ['c2', null]], { on: false, stack });
    at.state.codex.threads[1].unreadCount = 3;
    at.dock.setCollapsed(true); at.answer('room-1');
    const drawn = at.draws.count;
    at.dock.setCollapsed(false);
    assert.deepEqual([at.unread('room-1'), at.unread('room-2'), at.draws.count], [0, 3, drawn]);
    at.state.codex.threads[0].unreadCount = 2; at.dock.unpinCard(at.card('c1'), { focus: true });
    assert.deepEqual([at.unread('room-1'), at.draws.count], [2, drawn]);
  }
});
