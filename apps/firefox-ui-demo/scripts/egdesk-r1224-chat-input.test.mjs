import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const start = surface.indexOf(from), end = surface.indexOf(to, start); assert.ok(start > 0 && end > start, from); return surface.slice(start, end); };

function el(tag, props = {}, ...children) {
  const node = { tag, ...props, dataset: { ...props.data }, children: [], listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
  for (const child of children.flat()) if (child != null) node.children.push(child);
  return node;
}

test('a message says by name what went with it, points at that card and opens what was sent', () => {
  const inspected = [], record = [], pointed = [];
  let current = true;
  const build = new Function('el', 'showAttachedCard', 'historyReadReferenceCurrent', 'state', 'openCodexActivityPanel', `${cut('  function buildSentInputs(thread, message) {', '  function buildChatInputTray(thread, bridge) {')}; return buildSentInputs;`)(
    el, (node, viewId) => pointed.push(viewId), () => current, { codexBridge: { inspectInput: (...args) => inspected.push(args) } }, (...args) => record.push(args));
  const card = { localSource: { label: '웹 · 바다산업 견적', sourceRef: { viewId: 'card-1' } } }, file = { localSource: { label: '파일 · 견적 비교.md', sourceRef: {} } };
  const row = build({ id: 'room' }, { requestId: 'r1', localMessageId: 'm1', conversationId: 'c1', runId: 'u1', answerId: 'a1', inputReferences: [card, file, {}] });
  assert.deepEqual(row.children.map(node => node.children[0]), ['웹 · 바다산업 견적', '파일 · 견적 비교.md', '브리핑 근거']);
  assert.deepEqual(pointed, ['card-1']);
  row.children[1].onclick();
  assert.equal(inspected[0][1], file);
  assert.equal(inspected[0][2].historyReceipt.answerId, 'a1');
  current = false; row.children[0].onclick();
  assert.deepEqual(record, [['room', { requestId: 'r1' }]]);
});

test('a web card sent to be operated is named under the words too; what is stored and compared stays as it was', () => {
  const { remember, went, build } = new Function('el', 'showAttachedCard', 'historyReadReferenceCurrent', 'state', 'openCodexActivityPanel',
    `${cut('  const liveCardsSent = new Map();', '  function buildChatInputTray(thread, bridge) {')}; return { remember: rememberLiveCardsSent, went: whatWentWith, build: buildSentInputs };`)(
    el, () => {}, () => false, {}, () => {});
  const live = (id, label, browserToolPermission) => ({ label, browserToolPermission, sourceRef: { viewId: id, url: 'https://example.com/?token=1' } });
  const message = { requestId: 'r1', inputReferences: [{ localSource: { label: '웹 · 견적', sourceRef: { viewId: 'w1' } } }] }, before = JSON.stringify(message);
  remember('r1', [live('w2', '웹 · 주문', 'interact'), live('w3', '웹 · 재고', 'read'), live('w1', '웹 · 견적', 'interact')]);
  const names = row => build({ id: 'room' }, row).children.map(node => node.children[0]);
  assert.deepEqual(names(message), ['웹 · 견적', '웹 · 주문 · 조작 허용', '웹 · 재고'], 'a card already named by what was captured is not named twice');
  assert.equal(JSON.stringify(message), before);
  assert.deepEqual(names({ requestId: 'r1' }).length, 3, 'only live cards went: they are named all the same');
  remember('r2', []);
  assert.deepEqual([went({ requestId: 'r2' }), went({ requestId: 'r9' }), went({})], [[], [], []]);
  assert.equal(JSON.stringify(went({ requestId: 'r1' })).includes('token'), false, 'the address is not kept');
  for (let i = 0; i < 300; i++) remember(`x${i}`, [live('w', '웹', 'read')]);
  assert.deepEqual([went({ requestId: 'r1' }).length, went({ requestId: 'x299' }).length], [0, 1]);
  assert.equal(surface.split('liveCardsSent').length - 1, 6, 'read nowhere but under the words');
  const carried = cut('  function rememberLiveCardsSent(', '  // What went with a message stands under its words');
  assert.doesNotMatch(carried, /saveBoard|updateThreadById|localStorage|fetch\(/);
});

test('a conversation read to its end stays at its end when the card gets lower', () => {
  const code = `${cut('            const resizeComposer = (preserveViewport = true) => {', '              const readiness = ChatState.chatThreadReadiness(activeThread, codex);')} }; return resizeComposer;`;
  const shrink = atEnd => {
    const style = { maxHeight: 'none', minHeight: '32px', paddingTop: '0', paddingBottom: '0', height: '32px' }, ownerDocument = { defaultView: { getComputedStyle: () => style } };
    let top = 0, room = 500;
    const log = { ownerDocument, scrollHeight: 900, _egdAtEnd: atEnd, get clientHeight() { return room; }, get scrollTop() { return top; }, set scrollTop(value) { top = Math.max(0, Math.min(value, 900 - room)); } };
    const pane = { children: [log], querySelector: () => log }, footer = { ownerDocument, offsetHeight: 40 }, main = { clientHeight: 600, dataset: {}, children: [pane, footer], querySelector: () => pane };
    const input = { isConnected: true, value: '', ownerDocument, style, scrollHeight: 32, offsetHeight: 32, closest: selector => (selector === '.egd-codex-chat-main' ? main : footer) };
    const resize = new Function('input', 'composerViewport', 'boardDestination', 'compositionInProgress', 'boardInputState', 'activeThread', 'codex', 'ChatState', 'ChatHistoryView', `let boardPreview; ${code}`)(
      input, { snapshot: () => null, resized() {} }, null, false, { composing: new Set() }, {}, {}, {}, { atLogBottom: node => node.scrollHeight - node.scrollTop - node.clientHeight <= 24 });
    log.scrollTop = atEnd ? 900 : 100; room = 300; resize();
    return log.scrollTop;
  };
  assert.equal(shrink(true), 600);
  assert.equal(shrink(false), 100);
});

test('a press on the send button that cannot send says why, as Enter does', () => {
  const say = (value, title) => {
    const blockedSend = { textContent: '' }, body = {};
    let sized = 0;
    new Function('input', 'sendButton', 'blockedSend', 'body', 'run', 'activeThread', 'ChatState', 'resizeComposer', `${cut('            const sayWhyNotSent = () => {', "            input.addEventListener('keyup', (ev) => {")}; sayWhyNotSent();`)(
      { value }, { title }, blockedSend, body, null, { id: 'room' }, { isRunBusy: () => false }, () => { sized += 1; });
    return [blockedSend.textContent, body._blockedSend?.value, sized];
  };
  assert.deepEqual(say('메일도 써 줘', '앞 업무가 끝나면 보낼 수 있습니다'), ['앞 업무가 끝나면 보낼 수 있습니다', '메일도 써 줘', 1]);
  assert.deepEqual(say('  ', '메시지를 입력하세요'), ['', undefined, 0]);
  assert.match(surface, /class: 'egd-codex-compose-actions', onpointerdown: ev => \{ if \(sendButton\.disabled/);
});
