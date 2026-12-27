// A card let go over a conversation becomes an attachment there and goes back to its place; the attachment shows which card it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (a, b) => { const i = source.indexOf(a), j = source.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return source.slice(i, j); };

function desk({ attachable = true, preparing = false } = {}) {
  const thread = { id: 't1', preparingInput: preparing, inputSources: [] }, flights = [], order = [];
  const tray = { dataset: { threadId: 't1' } };
  const input = { value: '이 카드 봐 줘', focus() {}, dispatchEvent() {}, closest: () => ({ querySelector: () => tray }) };
  const chat = { classList: { contains: () => false }, querySelector: () => input };
  const card = { id: 'card-1', isConnected: true, dataset: {}, classList: { contains: () => false }, _egdCancelDrag: () => order.push('cancel') };
  const chips = () => thread.inputSources.map(item => ({ dataset: { sourceId: item.id }, getBoundingClientRect: () => ({ width: 80 }) }));
  const scope = {
    state: { codex: {}, setCanvasPanTarget: pan => order.push(`slide ${pan.x},${pan.y}`), codexBridge: { addInputSources: (_id, list) => { thread.inputSources = InputContext.addInputSources(thread.inputSources, list); } } },
    window: {}, InputContext, document: { querySelectorAll: chips }, getCodexThreadById: (_codex, id) => (id === 't1' ? thread : null),
    chatInputSourceForView: view => (attachable ? { id: `input-${thread.inputSources.length}`, kind: 'browser', label: '문서', sourceRef: { viewId: view.id, uri: 'https://example.invalid/' } } : null),
    userSelectedChatSources: (_id, list) => list, buildCanvasCardChatPrompt: () => '[메모: 견적]',
    cardIntoChat: (point, landing, marked) => { flights.push([point, landing(), marked]); },
    cardTravel: cards => { order.push('look'); return () => order.push(`back ${cards[0].id}`); },
    applyPersistentEntityGeometry: (_card, at) => order.push(`place ${Object.values(at).join()}`),
    cancelPendingDragMoveRaf() {}, flushPendingDragMove() {}, setCanvasChatDropHighlight() {}, setDraggedCardOverChat() {}, isEligibleForChatDrop: () => true,
    edgePanLoop: null, dragSnapPreview: null,
  };
  const api = new Function(...Object.keys(scope), `let activeDrag = null;
    ${between('    const resolveChatComposerForTarget =', '    const evaluateDragSnap =')}
    ${between('    const endCardDrag =', '    const onPointerDown =')}
    return { discuss: discussCanvasCardInChat, drop: drag => { activeDrag = drag; endCardDrag({ type: 'pointerup' }); } };`)(...Object.values(scope));
  const drop = (more = {}) => api.drop({ card, moved: true, start: { x: 10, y: 20, width: 300, height: 200 }, chatDropTarget: chat, members: [], lastClientX: 300, lastClientY: 200, ...more });
  return { api, thread, input, chat, card, flights, order, drop, document: scope.document, state: scope.state };
}

test('카드를 대화에 놓으면 글이 아니라 붙임이 되고, 놓은 자리에서 그 붙임으로 간다', () => {
  const d = desk();
  d.drop();
  assert.deepEqual(d.thread.inputSources.map(item => item.sourceRef.viewId), ['card-1']);
  assert.equal(d.input.value, '이 카드 봐 줘', 'what was being written stays as it is');
  assert.deepEqual([d.flights[0][0], d.flights[0][1].dataset.sourceId], [{ x: 300, y: 200 }, 'input-0']);
  d.drop();
  assert.equal(d.thread.inputSources.length, 1, 'handed over twice, attached once');
  assert.equal(d.flights[1][1].dataset.sourceId, 'input-0');
  assert.deepEqual(d.flights.map(flight => flight[2]), [false, true], 'the end is marked only when no new attachment comes up there');
});

test('놓은 카드는 원래 자리에 서고, 그림만 놓은 자리에서 돌아간다', () => {
  const d = desk();
  d.drop();
  assert.deepEqual(d.order, ['look', 'cancel', 'place 10,20', 'back card-1'], 'its size is left alone: put back as measured it would grow a little each time');
  // Past the edge of the window on the way to the side panel the Desk slid along: it slides back too.
  d.order.length = 0; d.drop({ edgePanned: true, startPan: { x: -300, y: 40 } });
  assert.deepEqual(d.order, ['look', 'cancel', 'place 10,20', 'slide -300,40', 'back card-1']);
});

test('끄는 중에 Esc를 누르면 카드는 함께 끌던 카드와 같이 제자리로 돌아간다. 움직이기 전이면 그대로 있다', () => {
  for (const moved of [true, false]) {
    const order = [], node = id => ({ id, isConnected: true, style: {}, classList: { remove() {} }, _egdCancelDrag: () => order.push('cancel') });
    const card = node('card-1'), mate = node('mate');
    const scope = { cancelPendingDragMoveRaf() {}, setCanvasChatDropHighlight: () => null, setDraggedCardOverChat() {}, edgePanLoop: null, dragSnapPreview: null, state: {},
      cardTravel: cards => { order.push(`look ${cards.map(item => item.id)}`); return () => order.push(`back ${card.style.left} ${mate.style.left}`); } };
    const press = new Function(...Object.keys(scope), 'drag', `let activeDrag = drag;\n${between('    const onKeyEvent = (ev) => {', "    window.addEventListener('pointerdown', onPointerDown, true);")}\nreturn onKeyEvent;`)(...Object.values(scope),
      { card, moved, start: { x: 10, y: 20 }, members: [mate], memberStarts: [{ node: mate, start: { x: 50, y: 60 } }] });
    press({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(order, moved ? ['look card-1,mate', 'cancel', 'back 10px 50px'] : ['cancel']);
  }
});

test('붙임이 될 수 없는 카드나 보낼 준비 중인 대화에는 지금처럼 글로 들어간다', () => {
  for (const options of [{ attachable: false }, { preparing: true }]) {
    const d = desk(options);
    d.drop();
    assert.equal(d.input.value, '이 카드 봐 줘\n[메모: 견적]');
    assert.deepEqual(d.thread.inputSources, []);
    assert.deepEqual(d.flights[0].slice(1), [d.input, true]);
  }
});

test('붙임에 포인터를 올린 동안만 책상 위 그 카드에 테두리가 선다', () => {
  const listeners = new Map(), marks = new Set();
  const part = (key, extra = {}) => ({ setAttribute: () => marks.add(key), removeAttribute: () => marks.delete(key), ...extra });
  const card = part('card'), dots = [part('dot', { dataset: { targetId: 'card-1' } }), part('other dot', { dataset: { targetId: 'card-2' } })];
  const window = { addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); } };
  const show = new Function('window', 'document', `${between('  let attachmentPointedAt = null;', '  function buildChatInputTray(')}\nreturn showAttachedCard;`)(
    window, { getElementById: id => (id === 'card-1' ? card : null), querySelectorAll: () => dots });
  const chip = () => { const node = { isConnected: true, contains: target => target === node, addEventListener: (_type, fn) => { node.enter = fn; } }; show(node, 'card-1'); return node; };
  const first = chip();
  first.enter();
  listeners.get('pointermove')({ type: 'pointermove', target: first });
  assert.deepEqual([...marks], ['card', 'dot'], 'off the screen, its dot at the edge says where it is');
  first.isConnected = false; // drawn again under the pointer
  const again = chip();
  again.enter();
  assert.equal(marks.size, 2);
  listeners.get('pointermove')({ type: 'pointermove', target: {} });
  assert.deepEqual([marks.size, listeners.size], [0, 0]);
  // An answer laid on the Desk: its card is looked for when it is pointed at, and the answer wears the same line. Without a card nothing happens.
  let laid = null;
  const answer = part('answer', { isConnected: true, addEventListener: (_type, fn) => { answer.enter = fn; } });
  show(answer, () => laid);
  answer.enter(); assert.equal(marks.size, 0);
  laid = 'card-1'; answer.enter(); assert.deepEqual([...marks], ['card', 'answer', 'dot']);
});

test('메모, 위젯, 답 카드도 붙임이 된다. 보낼 때 카드에 있는 그대로 나가고, 빈 메모와 터미널은 전처럼 글로 들어간다', async () => {
  const card = (kind, more = {}) => { const view = { id: `${kind}-1`, isConnected: true, dataset: {}, classList: { contains: name => name === `egd-${kind}-card` }, querySelector: () => null, ...more }; return view; };
  const memo = card('memo', { _memoRecord: { text: '저장된 글' }, querySelector: () => ({ value: '바다산업 담당자\n전화하기' }) });
  const widget = card('widget', { _widgetRecord: { widgetType: 'chart', title: '업체별 견적' }, querySelector: () => ({ textContent: '업체별 견적' }) });
  const answer = card('result', { _resultRecord: { text: '**바다산업**이 낮아요' }, querySelector: () => ({ textContent: '견적 비교' }) });
  const views = { [memo.id]: memo, [widget.id]: widget, [answer.id]: answer };
  const { sourceOf, capture } = new Function('state', 'chatBindingNonce', 'cardLabelForViewportRail', 'document', 'InputContext', 'persistentEntityGeometry',
    `${between('  function chatInputSourceForView(', '  // Files picked in the native picker')}
     ${between('  function captureChatInputs(', '  // Every source a person picks')}
     return { sourceOf: chatInputSourceForView, capture: captureChatInputs };`)(
    { boards: { projections: {} } }, () => 'n', () => '카드', { getElementById: id => views[id] || null }, InputContext, () => ({ x: 1, y: 2, width: 3, height: 4 }));
  const sources = [memo, widget, answer].map(sourceOf);
  assert.deepEqual(sources.map(item => [item.kind, item.label, item.sourceRef]), [['board-element', '메모 · 바다산업 담당자', { viewId: 'memo-1', boardId: null }],
    ['board-element', '업체별 견적', { viewId: 'widget-1', boardId: null }], ['board-element', '견적 비교', { viewId: 'result-1', boardId: null }]], 'the kinds and fields that are saved already');
  const taken = await capture(InputContext.addInputSources([], sources.map((item, n) => ({ ...item, id: `input-${n}` }))));
  assert.deepEqual(taken.map(item => [item.content.mime, item.content.text]), [['text/plain', '바다산업 담당자\n전화하기'], ['application/json', JSON.stringify(widget._widgetRecord)], ['text/plain', '**바다산업**이 낮아요']]);
  delete views[memo.id];
  await assert.rejects(capture([sources[0]]), /첨부한 요소를 찾을 수 없습니다/);
  for (const view of [card('memo', { _memoRecord: { text: '  ' } }), card('terminal'), card('ontology'), { ...memo, dataset: { jointManaged: 'true' } }]) assert.equal(sourceOf(view), null);
});

test('책상 요소도 끌어 대화에 놓으면 붙임이 되고 제자리로 돌아간다. 대화가 아닌 곳에 놓으면 전처럼 옮겨진다', () => {
  const windowOn = {}, on = {}, steps = [], lit = [], chat = { id: 'chat', closest: () => null, getBoundingClientRect: () => ({ left: 500, top: 0, right: 900, bottom: 600 }) };
  let from = 100, at = { left: 5, top: 5, right: 15, bottom: 15 };
  const shape = { id: 's', dataset: { shapeType: 'rect' }, style: { left: '100px', top: '50px' }, getBoundingClientRect: () => { const dx = parseFloat(shape.style.left) - from; return { ...at, left: at.left + dx, right: at.right + dx }; }, addEventListener: (type, run) => { on[type] = run; } };
  const hand = { findChatDropTarget: ({ clientX }) => (clientX > 500 ? chat : null), setChatDropHighlight: (_was, next) => { lit.push(next); return next; }, discussCardInChat: (...given) => steps.push(given) };
  const deps = { state: { cardDragToChat: hand, canvasLayoutHistory: { record: step => steps.push(step.label) } }, window: { addEventListener: (type, run) => { windowOn[type] = run; }, removeEventListener() {} },
    setActiveEntity() {}, beginCanvasLabelEdit() {}, canvasZoom: () => 1, cardZ: 0, cardTravel: () => () => steps.push('back'), markAgendaDirty() {},
    persistentEntityGeometry: () => ({ x: parseFloat(shape.style.left), y: parseFloat(shape.style.top), width: 10, height: 10 }), applyPersistentEntityGeometry: (_shape, at) => { shape.style.left = `${at.x}px`; shape.style.top = `${at.y}px`; } };
  new Function(...Object.keys(deps), 'shape', `${between('  function installShapeInteractions(', '  const spawnOntologyMapCard =')} installShapeInteractions(shape);`)(...Object.values(deps), shape);
  const drag = x => { from = parseFloat(shape.style.left); on.mousedown({ button: 0, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} }); windowOn.mousemove({ clientX: x, clientY: 10 }); windowOn.mouseup({ clientX: x, clientY: 10 }); };
  drag(600);
  assert.deepEqual([steps, shape.style.left], [[[shape, chat, { from: { x: 600, y: 10 } }], 'back'], '100px']);
  steps.length = 0; drag(40);
  assert.deepEqual([steps, shape.style.left], [['move'], '130px']);
  // Drawn on that conversation: it is only moved about there.
  steps.length = 0; at = { left: 480, top: 5, right: 520, bottom: 15 }; drag(600);
  assert.deepEqual([steps, shape.style.left], [['move'], '720px'], 'an arrow that reaches into it is on it too');
  chat.closest = () => ({}); steps.length = 0; drag(600);
  assert.deepEqual(steps.length, 2, 'nothing lies on a conversation in the side panel');
  // Alt keeps it out, held from the start or pressed on the way, as for a card.
  chat.closest = () => null; at = { left: 5, top: 5, right: 15, bottom: 15 };
  const press = () => { from = parseFloat(shape.style.left); on.mousedown({ button: 0, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} }); };
  const let_go = () => { steps.length = 0; windowOn.mouseup({ clientX: 600, clientY: 10 }); return steps; };
  press(); windowOn.mousemove({ clientX: 600, clientY: 10, altKey: true }); assert.deepEqual(let_go(), ['move']);
  press(); windowOn.mousemove({ clientX: 600, clientY: 10 }); assert.equal(lit.at(-1), chat);
  windowOn.keydown({ type: 'keydown', key: 'Alt' }); assert.equal(lit.at(-1), null); assert.deepEqual(let_go(), ['move']);
  press(); windowOn.mousemove({ clientX: 600, clientY: 10, altKey: true }); windowOn.keyup({ type: 'keyup', key: 'Alt' }); assert.equal(let_go().length, 2);
});

test('손 대신 카드 머리의 메뉴로도 대화에 첨부한다: 열린 대화가 없으면 대화를 먼저 연다', () => {
  assert.match(source, /target && state\.cardDragToChat\?\.canAttach\?\.\(target\) \? item\('대화에 첨부', '이 카드를 대화에 첨부합니다', 'placement-attach-chat', \(\) => state\.cardDragToChat\.attachHere\(target\)\) : null,/);
  const body = between('      canAttach: card =>', '    cardDragSnapRuntime = {').replace(/\};\s*$/, '}');
  const given = [], opened = [];
  let composer = null;
  const api = new Function('isEligibleForChatDrop', 'contextResolverKindForView', 'chatInputCardContent', 'resolveChatComposerForTarget', 'openChatForAgentChip', 'discussCanvasCardInChat', 'window', `return { ${body};`)(
    card => card.ok, card => card.kind || null, card => card.content || null, () => composer, () => { opened.push(1); composer = {}; return true; }, (...args) => given.push(args), { requestAnimationFrame: run => run() });
  assert.deepEqual([{ ok: true, kind: 'browser' }, { ok: true, content: {} }, { ok: true }, { ok: false, kind: 'file' }].map(api.canAttach), [true, true, false, false]);
  const card = { isConnected: true, getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 60 }) };
  api.attachHere(card); api.attachHere(card);
  assert.deepEqual([opened.length, given], [1, [[card, null, { from: { x: 60, y: 50 } }], [card, null, { from: { x: 60, y: 50 } }]]]);
});

test('Shift+F10 opens the menu of the card whose bar is in focus, or of the chosen card while nothing else is', () => {
  const body = between("    window.addEventListener('keydown', ev => {\n      const header = ev.target;\n      // The menu of a card's bar", "      if (ev.defaultPrevented || !header?.matches?.(MOVE_KEY_TARGET_SELECTOR)) return;");
  const layer = {}, root = {}, opened = [], card = { id: 'memo-1', parentNode: layer, classList: { contains: name => name === 'egd-canvas-card' }, getBoundingClientRect: () => ({ left: 100, top: 50 }) };
  const bar = { matches: () => true }, field = { matches: () => false }, state = { activeEntityId: 'memo-1' };
  let keydown;
  new Function('window', 'document', 'MOVE_KEY_TARGET_SELECTOR', 'cardOf', 'state', 'layer', 'isCardFullscreen', 'openPlacementMenu', `${body}});`)(
    { addEventListener: (_type, run) => { keydown = run; } }, { documentElement: root, body: {}, getElementById: id => (id === card.id ? card : null) }, '', () => card, state, layer, () => false, (...at) => opened.push(at));
  const press = (target, more = {}) => { const ev = { key: 'F10', shiftKey: true, target, preventDefault() { ev.taken = true; }, stopPropagation() {}, ...more }; keydown(ev); return !!ev.taken; };
  assert.deepEqual([press(bar), press(root), press(root, { key: 'ContextMenu', shiftKey: false })], [true, true, true]);
  assert.deepEqual(opened[0], [124, 82, card]);
  assert.deepEqual([press(field), press(root, { shiftKey: false }), press(root, { defaultPrevented: true })], [false, false, false], 'a text field keeps its own menu');
  state.activeEntityId = null; assert.equal(press(root), false);
  assert.equal(opened.length, 3);
});

test('대화 카드에 놓은 것은 그 대화로만 간다. 그 카드에 쓸 입력칸이 없으면 다른 대화로 넘어가지 않는다', () => {
  for (const kind of ['egd-chat-card', 'egd-side-dock-stack-item']) {
    const d = desk(), open = d.input, target = { id: 'other', classList: { contains: name => name === kind }, querySelector: () => ({ ...open, disabled: true }) };
    d.document.getElementById = () => d.chat; d.document.querySelector = () => open; d.state.codex.chatCardEntityId = 'open';
    assert.equal(d.api.discuss(d.card, target), false, kind);
    assert.deepEqual([d.thread.inputSources, open.value, d.flights], [[], '이 카드 봐 줘', []], kind);
    assert.equal(d.api.discuss(d.card, null), true, 'from the menu of the card: the conversation that is open');
    assert.equal(d.thread.inputSources.length, 1);
  }
});

test('옆 패널에 대화가 여럿이면 지금 보이는 대화에만 붙는다', () => {
  const d = desk(), opened = [], pane = input => ({ querySelector: () => input });
  // The first tab's conversation comes first in the panel; only the pane on view is asked.
  const other = { value: '', focus() {}, dispatchEvent() {}, closest: () => ({ querySelector: () => ({ dataset: { threadId: 'other' } }) }) };
  const panel = shown => ({ id: 'egd-side-dock', classList: { contains: () => false }, querySelector: selector => (selector === '.egd-side-dock-active-pane' ? shown && pane(shown) : other) });
  d.state.sideDock = { setCollapsed() {}, listEntries: () => [{ id: 'other', kind: 'chat' }, { id: 't1', kind: 'chat' }], selectTab: id => opened.push(id) };
  assert.equal(d.api.discuss(d.card, panel(d.input)), true);
  assert.deepEqual([d.thread.inputSources.length, other.value, opened], [1, '', []], 'no other tab is opened or written in');
  d.document.querySelector = () => other; d.document.getElementById = () => null;
  assert.equal(d.api.discuss(d.card, panel({ ...d.input, disabled: true })), false, 'on view but not to be written in: nowhere else');
  assert.equal(other.value, '');
});
