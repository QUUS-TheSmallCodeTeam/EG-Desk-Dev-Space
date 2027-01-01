// Documents in the File card and on a chat message, and pictures to Antigravity (EGDESK_MULTIMODAL_DOCS, default off), from the button on the card to what
// leaves for the bridge. The real card, file view, attach, capture and send code of the desk run here against the real file service and context store of the
// helper, over a workbook made on the spot. No engine, no window and no network. Every name and number is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { createEGDeskFileService } from '../helper/egdesk-file-service.mjs';
import { ATTACHED_DOCUMENT_LIMITS, ImmutableContextStore } from '../helper/egdesk-context-store.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as ChatComposer from '../overlay/resources/EGDeskChatComposer.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import * as FileDocument from '../overlay/resources/EGDeskFileDocument.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const between = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i + from.length); assert.ok(i >= 0 && j > i, `missing in the surface: ${from}`); return source.slice(i, j); };
const plain = value => JSON.parse(JSON.stringify(value));
const settle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const until = async (done, what) => { for (let i = 0; i < 400 && !done(); i++) await settle(5); assert.ok(done(), what); };

// ---- a workbook, packed by hand ----
function xlsx(sheets) {
  const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"', names = Object.keys(sheets), REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet';
  const files = { '[Content_Types].xml': '<Types/>',
    'xl/workbook.xml': `<workbook ${NS}><sheets>${names.map((name, at) => `<sheet name="${name}" sheetId="${at + 1}" r:id="rId${at + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${names.map((_, at) => `<Relationship Id="rId${at + 1}" Type="${REL}" Target="worksheets/sheet${at + 1}.xml"/>`).join('')}</Relationships>`,
    ...Object.fromEntries(names.map((name, at) => [`xl/worksheets/sheet${at + 1}.xml`, `<worksheet ${NS}><sheetData>${sheets[name].map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="inlineStr"><is><t>${cell}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`])) };
  const parts = [], central = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text), label = Buffer.from(name), head = Buffer.alloc(30), row = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc32(body), 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(body.length, 22); head.writeUInt16LE(label.length, 26);
    row.writeUInt32LE(0x02014b50, 0); row.writeUInt16LE(20, 4); row.writeUInt16LE(20, 6); row.writeUInt32LE(crc32(body), 16); row.writeUInt32LE(body.length, 20); row.writeUInt32LE(body.length, 24); row.writeUInt16LE(label.length, 28); row.writeUInt32LE(at, 42);
    parts.push(head, label, body); central.push(row, label); at += 30 + label.length + body.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, directory, end]);
}
const BOOK = { 견적내역: [['품목', '금액'], ['서버 랙', '4200000']], 거래처: [['이름', '담당'], ['바다산업', '구매팀']] };

// ---- a small page ----
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
class Element {
  constructor(document, tag) {
    Object.assign(this, { ownerDocument: document, tagName: tag, children: [], parentElement: null, attributes: {}, listeners: [], dataset: {}, style: {}, className: '', id: '', value: '', title: '', disabled: false, hidden: false, scrollTop: 0, scrollLeft: 0, own: '' });
    const names = () => this.className.split(' ').filter(Boolean);
    this.classList = { contains: name => names().includes(name), add: name => { this.className = [...new Set([...names(), name])].join(' '); }, remove: name => { this.className = names().filter(one => one !== name).join(' '); },
      toggle: (name, on = !names().includes(name)) => (on ? this.classList.add(name) : this.classList.remove(name)) };
  }
  get textContent() { return this.own + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.replaceChildren(); this.own = String(text); }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentElement?.isConnected; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node); } }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this.own = ''; this.append(...nodes); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
  setAttribute(name, value) { this.attributes[name] = String(value); if (['id', 'title'].includes(name)) this[name] = String(value); if (name === 'disabled') this.disabled = true; if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? (name.startsWith('data-') ? this.dataset[camel(name.slice(5))] ?? null : null); }
  removeAttribute(name) { delete this.attributes[name]; if (name === 'disabled') this.disabled = false; }
  addEventListener(type, callback) { this.listeners.push({ type, callback }); }
  matches(selector) {
    return selector.split(',').some(one => {
      const parts = one.trim().match(/^[a-z][a-z0-9]*|[.#][\w-]+|\[[^\]]+\]/gi) || [];
      return parts.length > 0 && !/[\s>+~]/.test(one.trim()) && parts.every(part => {
        if (part[0] === '.') return this.classList.contains(part.slice(1));
        if (part[0] === '#') return this.id === part.slice(1);
        if (part[0] !== '[') return this.tagName === part;
        const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part), held = name === 'hidden' ? (this.hidden ? '' : null) : this.getAttribute(name);
        return value === undefined ? held !== null : held === value;
      });
    });
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  contains(other) { for (let node = other; node; node = node.parentElement) if (node === this) return true; return false; }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400 }; }
  focus() { this.ownerDocument.activeElement = this; }
  fire(type, fields = {}) { const event = { type, target: this, preventDefault() {}, stopPropagation() { this.stopped = true; }, ...fields }; for (let node = this; node && !event.stopped; node = node.parentElement) for (const one of node.listeners) if (one.type === type) one.callback(event); }
  click() { if (!this.disabled) this.fire('click'); }
}
function page() {
  const document = { activeElement: null, hidden: false, addEventListener() {} };
  document.createElement = tag => new Element(document, tag.toLowerCase());
  document.body = document.createElement('body'); document.documentElement = document.body;
  document.getElementById = id => document.body.querySelector(`#${id}`);
  document.querySelector = selector => document.body.querySelector(selector);
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  return document;
}

const BRIDGE = { on: { capabilities: { chat: ['send', 'stream'], chatPictures: true, multimodalDocs: true } }, off: { capabilities: { chat: ['send', 'stream'], chatPictures: true } } };
const AUTH = { isLoggedIn: true, authMode: 'chatgpt', accountId: 'made-up-account', accountEmail: 'made-up-login' };
const engine = id => ({ id, status: 'ready', profiles: [{ id: `${id}-default`, status: 'available', active: true, owned: false, auth: { status: 'signedIn', account: 'made-up-login' } }] });
const bridgeFields = new Function('ChatState', `${between('  function bridgeSessionFields(bridgeState) {', '  // a1 (L1):')}\nreturn bridgeSessionFields;`)(ChatState);

/** One desk with one File card on a folder that holds 내역.xlsx and 메모.txt, and one conversation with the engine named. */
async function desk(t, { on = true, engineId = 'antigravity', type = 'dm', live = false } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-docs-ui-'))), folder = path.join(root, 'work');
  await fs.mkdir(folder); await fs.writeFile(path.join(folder, '내역.xlsx'), xlsx(BOOK)); await fs.writeFile(path.join(folder, '메모.txt'), '전화하기\n');
  const drafts = new Map(), draftStore = { async create(record) { drafts.set(record.id, structuredClone(record)); }, async get(id) { return structuredClone(drafts.get(id) || null); }, async compareAndSwap(id, _head, next) { drafts.set(id, structuredClone(next)); return structuredClone(next); } };
  const helper = createEGDeskFileService({ draftStore, multimodalDocs: on }), registered = await helper.registerRoot(folder);
  const store = new ImmutableContextStore({ dataDir: path.join(root, 'context'), allowedRoots: [folder], multimodalDocs: on, managedFileView: { resolveCaptureSource: ({ captureRef }) => helper.resolveCaptureSource(captureRef) } });
  const document = page(), notices = [], calls = [], flown = [];
  const thread = { id: 'room', type, title: '방', engineId, profileEnabled: false, messages: [], unreadCount: 0, inputSources: [], briefingInputs: [] };
  const protocol = ChatState.createChatProtocolState();
  const codex = { threads: [thread], activeThreadId: 'room', authStatus: AUTH, codexAccountKey: ChatState.codexAccountKey(AUTH), connected: true, threadDrafts: {}, threadDraftRevisions: {}, draft: '', liveRevision: 0, chatProtocol: protocol, messageThreadMap: {}, activityRoomGeneration: 0,
    ...bridgeFields(on ? BRIDGE.on : BRIDGE.off), engines: ['codex', 'claude', 'antigravity'].map(engine), profileEngines: new Map() };
  const state = { codex, boards: { projections: {} }, contextSuggest: { byThread: {} }, canvasGroups: [] };
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value; else if (key === 'data') Object.assign(node.dataset, value); else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'style' || key === 'hidden') node[key] = value; else node.setAttribute(key, value);
    }
    for (const child of children) { if (typeof child === 'string') node.own += child; else if (child) node.append(child); }
    return node;
  };
  const service = { ...helper, gitStatus: async () => ({ available: false }), openProject: async () => ({ source: null, project: null }) };
  const globals = { document, window: { AbortController, setTimeout, clearTimeout, requestAnimationFrame: run => run(), innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {} }, ResizeObserver: class { observe() {} disconnect() {} },
    ChromeUtils: { importESModule: url => (/EGDeskFileDocument/.test(url) ? FileDocument : { ...FileView, createEGDeskFileServiceCallbacks: () => service }) } };
  const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  let nonce = 0, answer = null;
  const epochScope = ChatState.createChatEpochScope();
  const scope = { Date, Math, state, protocol, document, window: globals.window, ChatState, BoardThread, ChatComposer, InputContext, el, epochScope, SELF_MEMBER: '나', chatBindingNonce: () => `n${++nonce}`, cardLabelForViewportRail: () => '카드', persistentEntityGeometry: () => ({ x: 0, y: 0, width: 1, height: 1 }),
    cloneJson: plain, findThreadIndexById: id => codex.threads.findIndex(item => item.id === id), memoReadWatches: new Map(), observeMemoReadWatch() {}, markUserMessagesReadBy() {}, attachMemoRepliesFromRun() {}, memoAskSendReservations: new Map(), clearMemoManualSendNotice: () => false, showMemoManualSendNotice() {},
    watchMemoRead: () => ({ current: () => true, release() {} }), scheduleDeskSessionSave() {}, boardNotice: words => notices.push(words), rootSseReady: () => ({ sourceReady: true, browserTransportId: 'transport' }), requireClaudeContext: async (_thread, token) => { token.expectedContextScope = 'scope'; },
    expireContextSuggestions() {}, ensureNativeReadyForSend: async () => true, postScreenSnapshot: null, boardEarlyEvents: null, acceptBoardSend() {}, chatRequestProjectDisplays: new Map(), chatRoomProjectSendBlock: () => null, chatRoomProjectState: () => null, normalizeChatRoomProjectDefault: value => value, snapshotChatRoomProjectExpectation: () => undefined,
    CHAT_REQUEST_PROJECT_INVALID: 'x', CHAT_REQUEST_PROJECT_RESELECT: 'x', CHAT_ROOM_PROJECT_UNAVAILABLE: 'x', createAcceptedReceiptWatch: () => ({ current: () => false, dispose() {} }), rememberAcceptedInputReceipt() {}, codexThreadRuntimeConfig: item => ({ threadId: item.id }), codexThreadAgentProfile: () => null,
    boardComposerInputState: () => null, chatSendEngineId: room => room.engineId, boardBrowserSourcesKey: () => '', browserToolSelectedSources: (_id, inputs) => inputs.filter(input => input.kind === 'browser'), browserToolOperateStands: () => false, browserCardState: () => null, focusCanvasCard: card => flown.push(card.id),
    buildCanvasCardChatPrompt: () => '[파일 카드: 내역.xlsx]', userSelectedChatSources: (_id, list) => list, attachChatPictures: () => assert.fail('no picture here'), chatPictureBlock: () => null, cardIntoChat() {},
    emit() {}, console: { error() {}, warn() {} },
    fetchJson: async (pathname, options) => {
      const body = JSON.parse(options.body); calls.push({ pathname, body });
      if (pathname === '/context/captures') {
        if (body.engineId === 'antigravity') throw Object.assign(new Error('Selected attachments are unsupported for this engine'), { status: 409, code: 'CONTEXT_ENGINE_UNSUPPORTED', accepted: false });
        return { captures: await store.captureAttachments('owner', body) };
      }
      if (answer) return answer(body);
      return { accepted: true, requestId: body.requestId, clientThreadId: body.clientThreadId, conversationId: 'c1', runId: 'run-1', status: 'running', engineId: body.engineId, engineProfileId: body.engineProfileId };
    } };
  const core = new Function(...Object.keys(scope), [
    between('  function chatInputSourceForView(view) {', '  // ---- pictures on a message ----'), between('  const pickedChatFiles = new Map();', '  // Every source a person picks'), between('  const liveCardsSent = new Map();', '  // What went with a message stands under its words'),
    between('  function contextResolverKindForView(view) {', '  // The helper returns refs only;'), between('  function getCodexThreadById(', '  function withCodexThread('), between('  function codexRuns(', '  // Chat status view model'), between('  function createCodexMessage(', '  function installCodexBridge('),
    between('    function sendContext() {', '    const protocol = state.codex.chatProtocol;'), between('    const updateThreadById = (threadId, updater) => {', '    const resetThreadConversations ='), between('    function threadBusy(', '    async function requireClaudeContext('),
    between('    // S10: only an observe-only live draft', '    // CTX-03: ask the helper which sources fit'), between('  function detachedChatSend(', '  function toggleHUD('), between('  function buildChatInputTray(thread, bridge) {', "  // CTX-04: the room's change index"),
    between('    const showsFileWithoutText = card => {', '    const buildFileCardChatPrompt ='), between('    const resolveChatComposerForTarget =', '    const evaluateDragSnap ='),
    'const openChatInputPanel = () => {}, buildChatRequestProjectControl = () => null, buildPictureChip = () => null;',
    `const hand = { ${between('      attachHere: (card) => {', '    };\n\n    cardDragSnapRuntime')} };`,
    `const bridge = { subscribe() { return () => {}; }, closeMessageMenu() {}, prepareRoomProjectSend: async () => ({ ok: true }), addInputSources(id, list) { updateThreadById(id, room => ({ ...room, inputSources: InputContext.addInputSources(room.inputSources, list) })); },
      ${between('      removeInputSource(threadId, sourceId) {', '      async captureInputs(').replace(/browserToolUserSelections[^\n]*\n/g, '\n')} ${between('      cardsForNewThread(thread) {', '      canAskOthersIn(')} ${between('      setDraft(draft,', '      captureManualSendOwner(')} ...codexMessageSender(sendContext()) };`,
    'return { bridge, hand, sourceOf: chatInputSourceForView, kindOf: contextResolverKindForView, pickedChatFiles, tray: thread => buildChatInputTray(thread, bridge), whatWentWith, same: sameChatSource, attach: attachCardToChat, captureThreadInputs };',
  ].join('\n'))(...Object.values(scope));
  state.codexBridge = core.bridge; state.cardDragToChat = core.hand;

  const attachTargetListeners = new Set();
  const moveAttachTarget = (id, publish = true) => {
    state.codex.activeThreadId = id;
    if (publish) for (const listener of attachTargetListeners) listener(state.codex);
  };
  core.bridge.subscribe = listener => { attachTargetListeners.add(listener); listener(state.codex); return () => attachTargetListeners.delete(listener); };
  const footer = el('div', { class: 'egd-codex-footer' }), composer = el('textarea', { class: 'egd-codex-input' });
  footer.append(el('div', { data: { testid: 'chat-attachments', threadId: 'room' } }), composer); document.body.append(footer);
  footer.children[0].attributes['data-testid'] = 'chat-attachments';
  const zone = createFileCardZone({ FileCardState, allocCardSeq: () => 1, boardNotice: words => notices.push(words), chatBindingNonce: () => 'card', chatInputSourceForView: core.sourceOf, cloneJson: structuredClone, el, focusCanvasCard() {}, getCodexThreadById: (from, id) => from.threads.find(item => item.id === id) || null,
    roomShownName: thread => thread.title, getProjectTarget: () => null, markAgendaDirty() {}, openChatInputPanel: (...given) => flown.push(['panel', ...given]), resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 600, height: 400 }), revealPlacedCanvasCard() {}, spawnTerminalCard() {}, state,
    spawnDeskWindowShell: options => { const node = el('article', { class: options.className, id: options.id }), slots = { identity: el('header'), actions: el('nav'), content: el('main') }; node.append(slots.identity, slots.actions, slots.content); document.body.append(node); return { root: node, slots }; } });
  const card = zone.spawnFileCard({ openMode: 'new', record: { root: { ...registered, name: 'work' } } });
  t.after(async () => {
    await card._fileView?.close(); card.remove();
    for (const [key, held] of saved) { if (held) Object.defineProperty(globalThis, key, held); else delete globalThis[key]; }
    await fs.rm(root, { recursive: true, force: true });
  });
  assert.equal(await card._fileReady, true);
  const room = () => codex.threads[0];
  return { ...core, card, codex, state, document, notices, calls, flown, room, store, composer, folder, moveAttachTarget,
    open: async name => { const { entries } = await helper.listDirectory({ directoryId: registered.directoryId }); assert.equal(await card._fileView.openFile(entries.find(entry => entry.name === name).id, null, { relativePath: name }), true); return card._fileView.snapshot(); },
    press: name => card.querySelector(`.egdesk-file-doc-${name}`).click(), turn: label => card.querySelectorAll('.egdesk-file-doc-tab').find(tab => tab.textContent === label).click(), head: () => card.querySelector('.egd-file-chat-attach'),
    chips: () => room().inputSources.map(input => input.label), sources: () => room().inputSources.map(input => plain(input.sourceRef)), put: (...list) => { room().inputSources = InputContext.addInputSources(room().inputSources, list); },
    answerWith: next => { answer = next; }, send: async words => { core.bridge.setDraft(words, 'room'); return core.bridge.sendMessage(); }, posts: () => calls.filter(call => call.pathname === '/chat/send').map(call => call.body), captured: () => calls.filter(call => call.pathname === '/context/captures').map(call => call.body) };
}

// ---- (a) switch off ----

test('off: what the bridge says of itself reaches the chat as before, and only its own yes adds the documents', () => {
  const before = bridgeState => { const chat = bridgeState?.capabilities?.chat; return Array.isArray(chat) ? [...chat.filter(name => typeof name === 'string'), ...(bridgeState.capabilities.chatPictures === true ? ['pictures'] : [])] : null; };
  const off = [undefined, null, {}, { capabilities: null }, { capabilities: { chat: null, multimodalDocs: true } }, BRIDGE.off, ...[false, 'true', 1, 'on', {}, null].map(multimodalDocs => ({ capabilities: { chat: ['send', 7], chatPictures: true, multimodalDocs } }))];
  for (const bridgeState of off) assert.deepEqual(bridgeFields(bridgeState).chatCapabilities, before(bridgeState), JSON.stringify(bridgeState));
  assert.deepEqual(bridgeFields(BRIDGE.on).chatCapabilities, ['send', 'stream', 'pictures', 'multimodal-docs']);
});

test('off: a document in the card is a file that cannot be edited here; nothing of it can be put on a message', async t => {
  const h = await desk(t, { on: false });
  const shown = await h.open('내역.xlsx');
  assert.deepEqual([shown.document, h.card.querySelector('.egdesk-file-doc-head'), h.card.querySelector('.egdesk-file-viewer').dataset.document, h.head().disabled, h.head().title], [null, null, undefined, true, '현재 작업사본을 ‘방’ 대화에 첨부']);
  assert.deepEqual([h.sourceOf(h.card), h.kindOf(h.card), h.attach(h.card, null)], [null, null, null]);
  h.hand.attachHere(h.card);
  assert.deepEqual([h.composer.value, h.room().inputSources], ['[파일 카드: 내역.xlsx] ', []], 'let go on the conversation it goes in as words, as before');
  // A text beside it is a working copy, as ever.
  await h.open('메모.txt');
  assert.deepEqual([h.head().disabled, h.kindOf(h.card), h.sourceOf(h.card).label, Object.keys(h.sourceOf(h.card).sourceRef)], [false, 'file', '메모.txt · 작업사본', ['viewId', 'boardId', 'fileId', 'draftId']]);
});

test('off: a bridge that takes no documents (any more) gets none, whatever the card still shows', async t => {
  const h = await desk(t); await h.open('내역.xlsx');
  const chip = h.sourceOf(h.card); h.put(chip);
  Object.assign(h.codex, bridgeFields(BRIDGE.off));
  assert.deepEqual([h.sourceOf(h.card), h.kindOf(h.card)], [null, null]);
  h.press('attach');
  assert.deepEqual([h.chips().length, h.notices.length, h.composer.value], [1, 1, ''], 'the button says so and writes nothing');
  await h.send('봐 줘');
  assert.deepEqual([h.calls, h.codex.threadDrafts.room, h.room().inputSources.length], [[], '봐 줘', 1]);
  assert.match(h.room().sendError, /지금은 문서를 함께 보낼 수 없습니다/);
});

test('off: a file, a web card and a picture leave for Antigravity as they always did', async t => {
  const file = { id: 'pick', kind: 'file', label: '견적.md', sourceRef: { path: '/work/견적.md' } }, h = await desk(t, { on: false });
  h.pickedChatFiles.set('pick', Promise.resolve('selection')); h.put(file);
  await h.send('봐 줘');
  assert.deepEqual(h.calls.map(call => call.pathname), ['/context/captures']);
  assert.deepEqual(h.calls[0].body.attachments.map(item => [item.id, item.pickedFileId]), [['pick', 'selection']]);
  h.room().inputSources = []; await h.send('안녕');
  assert.deepEqual([Object.hasOwn(h.posts()[0], 'documentRefs'), h.room().messages.some(message => Object.hasOwn(message, 'inputSourceIds'))], [false, false]);
  assert.equal(ChatState.pictureSendBlock('antigravity', h.codex.chatCapabilities), '이 대화의 AI 엔진에는 그림을 보낼 수 없습니다. 그림은 Codex나 Claude 대화에서 보낼 수 있습니다.');
});

// ---- (b) pictures to Antigravity, and what is said when something is refused ----

test('on: Antigravity takes pictures, and a refusal is told in Korean', () => {
  const { chatCapabilities } = bridgeFields(BRIDGE.on);
  for (const id of ['codex', 'claude', 'antigravity']) assert.equal(ChatState.pictureSendBlock(id, chatCapabilities), null, id);
  assert.match(ChatState.pictureSendBlock('antigravity', bridgeFields({ capabilities: { chat: ['send'], multimodalDocs: true } }).chatCapabilities), /지금은 그림을 보낼 수 없습니다/, 'a bridge without pictures takes none');
  for (const code of ['ANTIGRAVITY_IMAGE_REJECTED', 'ANTIGRAVITY_INPUT_TOO_LARGE', 'ACP_WRITE_TOO_LARGE', 'INVALID_DOCUMENT_REFS', 'DOCUMENT_REFS_ENGINE', 'DOCUMENT_REFS_NOT_NOW']) {
    const said = ChatState.bridgeErrorDisplayText({ code, message: 'refused' }, { chatCapabilities });
    assert.match(said || '', /[가-힣].*(?:주세요|보낼 수 있습니다)\.$/, code);
    assert.doesNotMatch(said, /[\u2013\u2014]|[A-Z]+_[A-Z]+/, code);
    assert.equal(ChatState.bridgeErrorDisplayText({ code, message: '이미 우리말로 온 까닭입니다.' }), null, 'the bridge said it already');
  }
  const said = words => ChatState.chatOperationalNotice(`자료를 준비하지 못해 전송하지 않았습니다: ${words}`).text;
  assert.match(said('The document changed; attach it again'), /문서가 바뀌었습니다.*다시 첨부해 주세요/);
  assert.match(said('The chosen page or sheet is not in this document'), /시트나 쪽.*다시 첨부해 주세요/);
});

// ---- (c) from the card to the message ----

test('the file header names the receiving room and does not use a different or missing room', async t => {
  const h = await desk(t);
  await h.open('메모.txt');
  const button = h.head();
  assert.equal(button.textContent, '‘방’\u00A0대화에 첨부');
  assert.equal(button.getAttribute('aria-label'), '현재 작업사본을 ‘방’ 대화에 첨부');
  h.codex.threads.push({ id: 'next', title: '다음 작업' });
  h.moveAttachTarget('next');
  assert.equal(button.textContent, '‘다음 작업’\u00A0대화에 첨부');
  button.click();
  assert.deepEqual(h.flown.at(-1), ['panel', 'next', { viewIds: [h.card.id] }]);
  h.moveAttachTarget('room', false);
  button.click();
  assert.equal(h.flown.length, 1, 'a change not shown yet does not attach to the new room');
  assert.equal(button.textContent, '‘방’\u00A0대화에 첨부');
  h.moveAttachTarget(null);
  assert.equal(button.textContent, '대화 선택 필요');
  button.click();
  assert.equal(h.flown.length, 1);
  assert.match(h.notices.at(-1), /대화를 먼저 선택해 주세요/);
});

test('on: the button over the document puts it on the conversation: the whole of it, or the sheet looked at; two sheets stand side by side', async t => {
  const h = await desk(t, { engineId: 'codex' }), { document } = await h.open('내역.xlsx');
  assert.deepEqual([document.sectionCount, h.head().disabled, h.head().title, h.kindOf(h.card)], [2, false, '현재 문서를 ‘방’ 대화에 첨부', 'file']);
  h.press('attach');
  assert.deepEqual([h.chips(), h.composer.value], [['내역.xlsx · 전체'], ''], 'a chip, not words');
  assert.deepEqual(h.sources(), [{ viewId: h.card.id, boardId: null, fileId: document.fileId, documentMode: true, sha256: document.sha256, diskRevision: document.diskRevision }]);
  h.press('attach'); assert.equal(h.chips().length, 1, 'the same thing twice is one');
  h.press('only'); h.press('attach'); h.turn('거래처'); h.press('attach');
  assert.deepEqual([h.chips(), h.sources().map(ref => ref.range)], [['내역.xlsx · 전체', '내역.xlsx · 견적내역', '내역.xlsx · 거래처'], [undefined, { sheets: [1] }, { sheets: [2] }]]);
  // The chips say which part they are, also where the card's own name is at hand.
  assert.deepEqual(h.tray(h.room()).querySelectorAll('.egd-chat-chip-inspect').map(node => node.textContent), h.chips());
  // The button in the head of the card opens the attach window on this card, as for a working copy; without a conversation it says so.
  h.head().click(); assert.deepEqual(h.flown.at(-1), ['panel', 'room', { viewIds: [h.card.id] }]);
  // Moved to a new conversation they stay the parts they were, whatever sheet the card shows by now.
  assert.deepEqual(plain(h.bridge.cardsForNewThread(h.room())), plain(h.room().inputSources));
});

test('on: a document saved again takes the place of its old chip; another part stays, and another file makes the old ones go', async t => {
  const h = await desk(t, { engineId: 'codex' }); await h.open('내역.xlsx');
  h.press('only'); h.press('attach'); h.turn('거래처'); h.press('attach');
  const [one, two] = plain(h.room().inputSources);
  await fs.writeFile(path.join(h.folder, '내역.xlsx'), xlsx({ ...BOOK, 거래처: [['이름', '담당'], ['하늘테크', '영업팀']] }));
  assert.equal(await h.card._fileView.recheckOpenFile(), true);
  const now = h.card._fileView.shownDocument();
  assert.deepEqual([now.sectionLabel, now.sha256 === two.sourceRef.sha256], ['거래처', false], 'the card follows the disk and stays on its sheet');
  assert.equal(h.same(two, h.sourceOf(h.card)), false); assert.equal(h.same(two, two), true);
  h.press('attach');
  const after = plain(h.room().inputSources), again = after.find(input => input.sourceRef.range.sheets[0] === 2);
  assert.deepEqual([after.length, again.sourceRef.sha256, again.id === two.id, after.find(input => input.id === one.id)], [2, now.sha256, false, one]);
  // The sheet that was put on before the change is named when it is sent, not swapped in silence.
  await h.send('비교해 줘');
  assert.deepEqual(h.calls, []); assert.match(h.room().sendError, /‘내역\.xlsx · 견적내역’.*바뀌었습니다.*다시 첨부해 주세요/);
  await h.open('메모.txt'); h.hand.attachHere(h.card);
  assert.deepEqual(h.chips(), ['메모.txt · 작업사본']);
  await h.open('내역.xlsx'); h.hand.attachHere(h.card);
  assert.deepEqual(h.chips(), ['내역.xlsx · 전체']);
});

for (const engineId of ['codex', 'claude']) test(`on: ${engineId} reads a document as a capture, with the sheet the chip was made for`, async t => {
  const h = await desk(t, { engineId }); await h.open('내역.xlsx');
  h.press('only'); h.press('attach'); const ref = h.sources()[0];
  h.turn('거래처'); // looked at since: the chip keeps its own sheet
  assert.equal((await h.send('금액이 얼마야?'))?.accepted, true, h.room().sendError);
  const [{ attachments }] = h.captured(), [post] = h.posts();
  assert.deepEqual(attachments.map(item => item.managedFileView), [{ fileId: ref.fileId, mode: 'document', sha256: ref.sha256, diskRevision: ref.diskRevision, range: { sheets: [1] } }]);
  assert.deepEqual([Object.hasOwn(post, 'documentRefs'), post.contextSnapshotIds.length], [false, 1]);
  const { text } = await h.store.readProjection('owner', post.contextSnapshotIds[0]);
  assert.match(text, /서버 랙/); assert.doesNotMatch(text, /바다산업/);
  assert.deepEqual(h.room().messages.find(message => message.role === 'user').inputReferences.map(row => row.localSource.label), ['내역.xlsx · 견적내역']);
});

test('on: Antigravity gets the documents in the message itself, and the helper takes them as they come', async t => {
  const h = await desk(t); await h.open('내역.xlsx');
  h.press('only'); h.press('attach'); h.turn('거래처'); h.press('attach');
  const [one, two] = h.sources(), ids = h.room().inputSources.map(input => input.id);
  h.pickedChatFiles.set('pick', Promise.resolve('selection'));
  h.put({ id: 'pick', kind: 'file', label: '계약.docx', sourceRef: { path: '/work/계약.docx' } });
  assert.equal((await h.send('정리해 줘'))?.accepted, true, h.room().sendError);
  const [post] = h.posts(), named = ({ fileId, sha256, diskRevision, range }) => ({ fileId, mode: 'document', sha256, diskRevision, range });
  assert.deepEqual(h.captured(), [], 'nothing is captured');
  assert.deepEqual(post.documentRefs, [{ id: ids[0], managedFileView: named(one), name: '내역.xlsx · 견적내역' }, { id: ids[1], managedFileView: named(two), name: '내역.xlsx · 거래처' }, { id: 'pick', pickedFileId: 'selection', path: '/work/계약.docx', name: '계약.docx' }]);
  assert.deepEqual([post.message, post.contextSnapshotIds, post.attachments, post.engineId], ['정리해 줘', [], undefined, 'antigravity']);
  const block = await h.store.attachedDocuments(post.clientThreadId, post.documentRefs.slice(0, 2));
  assert.match(block, /서버 랙[\s\S]*바다산업/);
  await assert.rejects(h.store.attachedDocuments(post.clientThreadId, post.documentRefs), error => error.code !== 'INVALID_DOCUMENT_REFS', 'the pick is in the agreed shape too');
  // The message says what went, and is never sent again without it.
  const message = h.room().messages.find(row => row.role === 'user');
  assert.deepEqual([message.inputSourceIds, h.whatWentWith(message).map(row => row.localSource.label), ChatState.resendCarried(message).wordsOnly], [[...ids, 'pick'], ['내역.xlsx · 견적내역', '내역.xlsx · 거래처', '계약.docx'], false]);
  assert.deepEqual([h.room().inputSources, h.codex.threadDrafts.room], [[], '']);
  // The next one has none.
  Object.values(h.codex.chatProtocol.runs)[0].status = 'completed'; await h.send('고마워');
  assert.equal(h.posts().length, 2); assert.equal(Object.hasOwn(h.posts()[1], 'documentRefs'), false);
});

test('on: what Antigravity cannot take stops the message before it leaves, and words and files stay', async t => {
  const h = await desk(t); await h.open('내역.xlsx');
  const stays = async (want, count) => { const posts = h.posts().length; await h.send('봐 줘'); assert.equal(h.posts().length, posts); assert.match(h.room().sendError, want); assert.deepEqual([h.codex.threadDrafts.room, h.room().inputSources.length], ['봐 줘', count]); };
  const picks = Array.from({ length: ATTACHED_DOCUMENT_LIMITS.count + 1 }, (_, at) => ({ id: `p${at}`, kind: 'file', label: `${at}.pdf`, sourceRef: { path: `/work/${at}.pdf` } }));
  for (const { id } of picks) h.pickedChatFiles.set(id, Promise.resolve(id));
  h.put(...picks); await stays(new RegExp(`한 번에 ${ATTACHED_DOCUMENT_LIMITS.count}개까지`), picks.length);
  h.room().inputSources = [picks[0]]; h.pickedChatFiles.set('p0', Promise.resolve(null)); await stays(/‘0\.pdf’.*다시 골라/, 1);
  h.pickedChatFiles.clear(); await stays(/‘0\.pdf’.*다시 골라/, 1);
  h.room().inputSources = []; h.press('attach'); await h.open('메모.txt'); await stays(/지금 파일 카드에 열린 파일과 맞지 않습니다/, 1);
  await h.open('내역.xlsx'); h.room().inputSources = []; h.press('attach'); h.card.remove(); await stays(/카드가 닫혔습니다/, 1);
  // Refused by the helper: the chips are back too.
  h.document.body.append(h.card); h.answerWith(() => { throw Object.assign(new Error('문서 파일이 손상되어 내용을 읽을 수 없습니다.'), { status: 422, code: 'DOC_CORRUPT', accepted: false }); });
  assert.equal((await h.send('봐 줘')).accepted, false);
  assert.deepEqual([h.posts().length, h.codex.threadDrafts.room, h.chips()], [1, '봐 줘', ['내역.xlsx · 전체']]); assert.match(h.room().sendError, /손상되어/);
});

test('on: a memo or a room with several goes the way it went, and a web card shown live keeps being shown live', async t => {
  const h = await desk(t); await h.open('내역.xlsx'); h.press('attach');
  h.document.body.append(Object.assign(h.document.createElement('div'), { id: 'memo-1', className: 'egd-memo-card', _memoRecord: { text: '전화하기' } }));
  const memo = { id: 'memo', kind: 'board-element', label: '메모', sourceRef: { viewId: 'memo-1' } }; h.put(memo);
  await h.send('봐 줘');
  assert.deepEqual(h.captured().map(body => body.attachments.map(item => item.id)), [['memo']]); assert.deepEqual(h.posts(), []);
  const seen = ChatState.chatOperationalNotice(h.room().sendError).text; assert.match(seen, /이 AI는 첨부를 받지 못합니다/);

  const web = { id: 'web', kind: 'browser', label: '시세', selectedByUser: true, browserToolPermission: 'observe', browserToolSelection: { token: 'x' }, browserIdentity: { privateBrowsingId: 0, userContextId: 0 }, sourceRef: { viewId: 'web-1', uri: 'https://example.invalid/' } };
  h.codex.engines = h.codex.engines.map(row => (row.id === 'antigravity' ? { ...row, runtime: { mcp: { live: { enabled: true } } } } : row));
  h.room().inputSources = h.room().inputSources.filter(input => input.id !== 'memo'); h.put(web); h.calls.length = 0;
  const alone = ChatState.claudeBrowserSendPlan({ engineId: 'antigravity', antigravityLive: true, selectedInputs: [web], briefingInputs: 0 }).live;
  assert.equal(alone, true, 'the web card alone goes live');
  assert.equal((await h.send('시세와 견줘 줘'))?.accepted, true, h.room().sendError);
  const [post] = h.posts();
  assert.deepEqual([h.captured().length, post.documentRefs.length, post.selectedSources.map(item => item.id), Object.hasOwn(post, 'contextSnapshotIds')], [0, 1, ['web'], false]);
  assert.deepEqual(h.whatWentWith(h.room().messages.find(row => row.requestId === post.requestId && row.role === 'user')).map(row => row.localSource.label), ['시세', '내역.xlsx · 전체'], 'both are named under the words');

  const group = await desk(t, { type: 'group' }); await group.open('내역.xlsx'); group.press('attach');
  await assert.rejects(group.captureThreadInputs(group.room(), group.room().inputSources, { ...ChatState.createChatEpochScope().begin('antigravity', 'antigravity-default') }), { code: 'CONTEXT_ENGINE_UNSUPPORTED' });
});

test('on: a press on the chip shows the card for Antigravity, which has no capture to look at; the others open theirs', async t => {
  const h = await desk(t); await h.open('내역.xlsx'); h.press('attach');
  const press = async () => { h.tray(h.room()).querySelector('.egd-chat-chip-inspect').click(); await settle(); };
  h.bridge.captureInputs = async (_id, list) => { h.flown.push(['capture', list.length]); return []; };
  await press(); assert.deepEqual(h.flown, [h.card.id]);
  h.room().engineId = 'codex'; await press(); assert.deepEqual(h.flown, [h.card.id, ['capture', 1]]);
  h.room().engineId = 'antigravity'; h.room().inputSources = [{ id: 'pick', kind: 'file', label: '계약.docx', sourceRef: { path: '/work/계약.docx' } }];
  await press(); assert.equal(h.flown.length, 2); assert.match(h.notices.at(-1), /‘계약\.docx’/);
});

// ---- (d) the five small things found in the review of the parts ----

function viewerOf(options = {}) {
  const document = page(), viewer = document.createElement('div'); document.body.append(viewer);
  return { viewer, view: FileDocument.createEGDeskFileDocument({ document, viewer, timers: { setTimeout: () => 1, clearTimeout() {} }, ...options }) };
}
const SHA = 'a'.repeat(64);

test('a sheet or a list of sheets of any length is drawn, not run out of stack', () => {
  const { viewer, view } = viewerOf(), rows = Array.from({ length: 200000 }, (_, at) => (at === 150000 ? ['a', 'b', 'c'] : ['a']));
  view.show({ kind: 'document', name: '긴 표.xlsx', document: { format: 'xlsx', sections: [{ kind: 'sheet', label: '표', rows }] } });
  assert.equal(viewer.querySelector('tr').children.length, 3, 'the widest row far down still sets the width');
  assert.doesNotMatch(readFileSync(new URL('../overlay/resources/EGDeskFileDocument.sys.mjs', import.meta.url), 'utf8'), /Math\.max\([^)]*\.\.\.|append\(\.\.\.parts\.tabs/);
});

async function viewOf(options = {}, read = {}) {
  const document = page(), kind = { ...{ fileId: 'doc', name: '내역.xlsx', kind: 'document', text: '', size: 1, sha256: SHA, diskRevision: 'r1', stamp: 's', document: { format: 'xlsx', sections: [{ kind: 'sheet', label: '가', rows: [['1']] }, { kind: 'sheet', label: '나', rows: [['2']] }] } }, ...read };
  const service = { listDirectory: async () => ({ entries: [{ id: 'doc', name: kind.name, kind: 'file' }], nextCursor: null }), readFile: async () => kind };
  for (const name of ['search', 'searchContents', 'createDraft', 'updateDraft', 'saveDraft', 'saveAs', 'diffDraft']) service[name] = async () => ({ matches: [] });
  const view = FileView.createEGDeskFileView({ document, service, loadCodeEditor: async () => null, ...options });
  document.body.append(view.element); await view.openRoot({ rootId: 'root', directoryId: 'dir', name: '폴더' });
  return { view, document, viewer: view.element.querySelector('.egdesk-file-viewer'), press: name => view.element.querySelector(`.egdesk-file-doc-${name}`).click() };
}

test('who takes the document gets it as the card has it: with its handle and its place in the folder', async () => {
  const given = [], h = await viewOf({ onAttachDocument: shown => given.push(shown) });
  await h.view.openFile('doc', null, { relativePath: '견적/내역.xlsx' }); h.press('only'); h.press('attach');
  assert.equal(given.length, 1); assert.deepEqual(plain(given[0]), plain(h.view.shownDocument()));
  assert.deepEqual([given[0].fileId, given[0].relativePath, given[0].selectedRange], ['doc', '내역.xlsx', { sheets: [1] }]);
});

test('a chip of the whole document stays the whole document, whatever is chosen on the card now', async () => {
  const h = await viewOf({ onAttachDocument() {} }); await h.view.openFile('doc'); h.press('only');
  const range = (...given) => h.view.documentCaptureRef(...given)?.range;
  assert.deepEqual([range(), range({}), range(null)], Array(3).fill({ sheets: [1] }), 'nothing named: the part chosen on the card');
  assert.deepEqual([range({ range: undefined }), range({ range: null })], [undefined, undefined], 'named, and it is the whole of it');
  assert.deepEqual(range({ range: { sheets: [2] } }), { sheets: [2] });
});

test('a part with holes in it, or a reading in another shape, is no document', () => {
  const ref = (more = {}) => ({ viewId: 'card', fileId: 'doc', documentMode: true, sha256: SHA, diskRevision: 'r', ...more }), capture = (more = {}) => ({ fileId: 'doc', mode: 'document', sha256: SHA, diskRevision: 'r', ...more });
  const take = (a, b) => InputContext.captureAttachment({ id: 'i', kind: 'file', label: 'x', sourceRef: a }, null, 1, b);
  assert.equal(take(ref(), capture()).managedFileView.fileId, 'doc');
  const holes = Array(3); holes[1] = 2; // eslint-disable-line no-sparse-arrays
  const bad = [[ref({ range: { pages: holes } }), capture({ range: { pages: holes } })], [ref({ range: { pages: Array(2) } }), capture({ range: { pages: Array(2) } })], [ref(), capture({ range: null })], [ref({ viewId: 7 }), capture()], [ref({ viewId: {} }), capture()],
    [ref({ fileId: 7 }), capture({ fileId: 7 })], [ref({ sha256: [SHA] }), capture({ sha256: [SHA] })]];
  for (const [a, b] of bad) assert.throws(() => take(a, b), /다시 첨부해 주세요/);
});

test('a document viewer that does not come, or is not one, leaves the file as one that cannot be edited here', async () => {
  const error = { kind: 'document-error', documentError: { code: 'DOC_CORRUPT', message: 'x' } };
  for (const fileDocument of [{}, { createEGDeskFileDocument: 'no' }, { createEGDeskFileDocument: () => { throw new Error('broken'); }, fileDocumentErrorText: () => 'x' }, { createEGDeskFileDocument: () => ({}) }, Promise.reject(new Error('not there'))]) {
    if (fileDocument instanceof Promise) fileDocument.catch(() => {});
    for (const read of [{}, error]) {
      const h = await viewOf({ parts: { fileDocument } }, read);
      assert.equal(await h.view.openFile('doc'), true);
      assert.deepEqual([h.viewer.dataset.document, h.view.snapshot().document, h.view.documentCaptureRef()], [undefined, null, null]);
      assert.match(h.view.element.textContent, /이 형식은 편집할 수 없습니다/);
    }
  }
});

// ---- the look ----

test('the look of a document is one block of its own after everything that was there, in the approved words only', () => {
  const from = '/* EGD-DESIGN-V9-STEP4VISFIX-END */\n\n/* EGD-DESIGN-V9-MULTIMODALDOCS-BEGIN */\n', to = '\n/* EGD-DESIGN-V9-MULTIMODALDOCS-END */\n', i = css.indexOf(from), j = css.indexOf(to);
  // A later block of its own may follow, and then the end of the approved look.
  assert.ok(i > 0 && j > i, 'after everything that was there');
  assert.match(css.slice(j + to.length), /^(?:\n\/\* (EGD-DESIGN-V9-\w+(?:-\w+)*)-BEGIN \*\/\n[\s\S]*?\n\/\* \1-END \*\/\n)*\n\/\* ==== EGD-DESIGN-VIRTUAL-END ==== \*\/\s*$/);
  const block = css.slice(i + from.length, j), rules = readCssRules(block);
  assert.ok(rules.length > 10);
  // Nothing outside a document is touched: every selector asks for what only a card that shows one has.
  for (const { selectors } of rules) for (const selector of selectors) assert.match(selector, /^:root\.egd-design-virtual \.egd-file-card \.egdesk-file-viewer\[data-document="true"\] (?::is\(\.egdesk-file-doc-|\.egdesk-file-doc-|\[data-doc-highlight)/);
  assert.doesNotMatch(block, /:has\(|!important|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|[\u2013\u2014]/i);
  const known = new Set([...css.slice(0, i).matchAll(/(--egdv?-[\w-]+)\s*:/g)].map(match => match[1]));
  for (const [, name] of block.matchAll(/var\((--[\w-]+)/g)) assert.ok(known.has(name), name);
  // Line breaks inside a paragraph and a cell are the document's own.
  assert.match(block, /:is\([^)]*\.egdesk-file-doc-paragraph[^)]*\.egdesk-file-doc-cell[^)]*\) \{[^}]*white-space: pre-wrap/);
  assert.match(block, /\[data-doc-highlight="true"\]/);
  const well = readCssRules(css).filter(rule => !rule.media.length && rule.selectors.includes(':root.egd-design-virtual')).flatMap(rule => rule.declarations).filter(([name]) => name === '--egdv-well');
  assert.equal(well.length, 1);
  for (const scheme of ['light', 'dark']) {
    const props = { ...readRootProperties(css, { scheme }), ...Object.fromEntries(well) }, colour = value => resolveColor(value, props);
    for (const [words, ground] of [['--egd-warning-ink', '--egdv-well'], ['--egd-warning-ink', '--egd-surface-elevated'], ['--egd-danger-ink', '--egd-surface-elevated'], ['--egd-on-surface', '--egd-primary-container'], ['--egd-on-surface', '--egdv-well'], ['--egd-on-surface-variant', '--egd-surface-elevated']]) {
      assert.ok(contrastRatio(colour(`var(${words})`), colour(`var(${ground})`)) >= 4.5, `${scheme}: ${words} on ${ground}`);
    }
  }
  const drawn = new Set([...readFileSync(new URL('../overlay/resources/EGDeskFileDocument.sys.mjs', import.meta.url), 'utf8').matchAll(/'(egdesk-file-doc-(?!\$)[a-z]+)'/g)].map(match => match[1]));
  for (const [, name] of block.matchAll(/\.(egdesk-file-doc-[a-z]+)/g)) assert.ok(drawn.has(name), `${name} is drawn by the viewer`);
});

test('the surface still parses', () => { assert.doesNotThrow(() => new Function(source)); });
