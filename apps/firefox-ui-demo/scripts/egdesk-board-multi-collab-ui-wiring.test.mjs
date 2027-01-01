// One message in a Board Thread to Agents of different engines, with what the person attached and the names of the cards open on the Board (EGDESK_BOARD_MULTI_COLLAB,
// default off), from the composer of the desk to the answer on the screen. The desk's own delivery, preview, capture, send, event and menu code runs here against the
// real chat runtime, chat store, file service, context store and HTTP handler of the helper. The engines are made up: no window, no network, no account. So is every name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createChatHttpHandler } from '../helper/codex-bridge-http.mjs';
import { boardMemberThreadId } from '../helper/codex-chat-runtime.mjs';
import { multiOn, ROOM, settle, sourcesWorld, TEAM, withEnv } from '../helper/egdesk-board-multi.support.mjs';
import * as BoardConsent from '../overlay/resources/EGDeskBoardConsent.sys.mjs';
import * as BoardMultiCollabView from '../overlay/resources/EGDeskBoardMultiCollabView.sys.mjs';
import * as PlanSingleApproval from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as ChatComposer from '../overlay/resources/EGDeskChatComposer.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as ThreadMembers from '../overlay/resources/EGDeskThreadMembers.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const between = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i + from.length); assert.ok(i >= 0 && j > i, `missing in the surface: ${from}`); return source.slice(i, j); };
const plain = value => JSON.parse(JSON.stringify(value));

// ---- a small page ----
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
class Element {
  constructor(document, tag) {
    Object.assign(this, { ownerDocument: document, tagName: tag, children: [], parentElement: null, attributes: {}, listeners: [], dataset: {}, style: {}, className: '', id: '', value: '', title: '', disabled: false, hidden: false, offsetTop: 0, offsetHeight: 0, scrollTop: 0, clientHeight: 0, own: '' });
    const names = () => this.className.split(' ').filter(Boolean);
    this.classList = { contains: name => names().includes(name) };
  }
  get textContent() { return this.own + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.replaceChildren(); this.own = String(text); }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentElement?.isConnected; }
  append(...nodes) { for (const node of nodes) { if (typeof node === 'string') { this.own += node; continue; } node.remove(); node.parentElement = this; this.children.push(node); } }
  appendChild(node) { this.append(node); return node; }
  prepend(node) { node.remove(); node.parentElement = this; this.children.unshift(node); }
  replaceChildren(...nodes) {
    // As a browser does it: a focused element that leaves the page is focused no more.
    if (this.ownerDocument.activeElement && this.ownerDocument.activeElement !== this && this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
    for (const child of this.children) child.parentElement = null;
    this.children = []; this.own = ''; this.append(...nodes);
  }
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
        const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part), held = this.getAttribute(name);
        return value === undefined ? held !== null : held === value;
      });
    });
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  contains(other) { for (let node = other; node; node = node.parentElement) if (node === this) return true; return false; }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400 }; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  focus() { this.ownerDocument.activeElement = this; }
  fire(type, fields = {}) {
    const event = { type, target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...fields };
    for (let node = this; node && !event.stopped; node = node.parentElement) { event.currentTarget = node; if (type === 'click') node.onclick?.(event); for (const one of node.listeners) if (one.type === type) one.callback(event); }
    return event;
  }
  click() { if (!this.disabled) this.fire('click'); }
}
function page() {
  const document = { activeElement: null };
  document.createElement = tag => new Element(document, tag.toLowerCase());
  document.body = document.createElement('body'); document.documentElement = document.body; document.activeElement = document.body;
  document.getElementById = id => document.body.querySelector(`#${id}`);
  document.querySelector = selector => document.body.querySelector(selector);
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  return document;
}

const AUTH = { isLoggedIn: true, authMode: 'chatgpt', accountId: 'made-up-account', accountEmail: 'made-up-login', identityStatus: 'known' };
const BOARD = 'board-harbor', OTHER_BOARD = 'board-meadow';
const boardBody = (features = []) => ({ version: 1, agenda: { id: BOARD, title: '항구 견적', ...(features.length ? { consent: { features, grantedAt: 1 } } : {}) }, cards: [], shapes: [] });
const BRIDGE = { capabilities: { boardMultiCollab: true, boardThreadBind: true, boardConsent: true } };
const bridgeField = () => new Function('state', 'BoardThread', `${between('  function bridgeBoardMultiCollabField(bridgeState) {', '\n  }\n')}\n  }\nreturn bridgeBoardMultiCollabField;`);

/**
 * One Board Thread with 지안(codex) · 도윤(claude) · 서연(antigravity). on: what the bridge says of the feature. bound: the room is bound to a Board; consent: what that Board allows.
 * lead: the room's own Agent; engineId: the room's engine. Everything the desk sends goes through the helper's own HTTP handler, and everything it emits comes back as an event.
 */
async function desk(t, { on = true, engineId = 'codex', lead = null, bound = false, consent = [], projects = false, team = TEAM, capabilities = ['send', 'stream', 'claude-board'], more = {} } = {}) {
  const saved = { [BOARD]: boardBody(consent) };
  const w = await sourcesWorld(t, { team, projects, ...(bound ? { runtime: { decisionContext: { mode: () => 'off', placeSource: () => ({ board: id => (saved[id] ? { head: { body: saved[id] } } : null) }) } } } : {}) });
  if (bound) w.store.setRoomBoard({ clientThreadId: ROOM, boardId: BOARD, ts: 1 });
  const handler = createChatHttpHandler(w.chat, async () => {}), calls = [], notices = [], reminders = [], hooks = { fetch: null, answered: null };
  const http = async (url, init = {}) => {
    const pathname = url.replace('http://127.0.0.1:39218', ''), body = init.body ?? null;
    calls.push({ pathname, body: body ? JSON.parse(body) : null });
    const made = await hooks.fetch?.(pathname, body ? JSON.parse(body) : null);
    let status = made?.status ?? 0, raw = made ? JSON.stringify(made.body) : '';
    if (!made) {
      const req = Object.assign((async function* () { if (body) yield Buffer.from(body); })(), { method: init.method || 'GET', url: pathname, headers: { host: '127.0.0.1:39218', ...(body ? { 'content-type': 'application/json' } : {}) }, socket: { remoteAddress: '127.0.0.1' } });
      await handler(req, { setHeader() {}, writeHead(code) { status = code; }, end(data) { raw = String(data || ''); } }, new URL(`http://127.0.0.1:39218${pathname}`));
    }
    await hooks.answered?.(pathname, JSON.parse(raw));
    return { ok: status < 400, status, statusText: '', text: async () => raw, json: async () => JSON.parse(raw) };
  };

  const document = page(), browserToolUserSelections = new Map();
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value; else if (key === 'data') Object.assign(node.dataset, value); else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'style' || key === 'hidden') node[key] = key === 'hidden' ? value === 'true' || value === true : value; else node.setAttribute(key, value);
    }
    for (const child of children) if (child) node.append(child);
    return node;
  };
  const agents = Object.entries(team);
  const thread = { id: ROOM, type: 'group', title: '항구 회의', engineId, participants: ['나', ...agents.map(([, agent]) => agent.label)], participantRoles: { 나: 'owner', ...Object.fromEntries(agents.map(([, agent]) => [agent.label, 'member'])) },
    participantAgents: Object.fromEntries(agents.map(([profileId, agent]) => [agent.label, { profileId }])), profileEnabled: !!lead, agentProfileId: lead, messages: [], unreadCount: 0, inputSources: [], briefingInputs: [], ...(bound ? { boundBoardId: BOARD } : {}) };
  const protocol = ChatState.createChatProtocolState();
  const engine = id => ({ id, status: 'ready', models: [], profiles: [{ id: `${id}-default`, status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'chatgpt', account: 'made-up-login' } }] });
  const codex = { threads: [thread], activeThreadId: ROOM, authStatus: AUTH, codexAccountKey: ChatState.codexAccountKey(AUTH), connected: true, threadDrafts: {}, threadDraftRevisions: {}, draft: '', liveRevision: 0, chatProtocol: protocol, messageThreadMap: {},
    activityRoomGeneration: 0, boardDeliverySupported: true, boardThreadBindUi: bound, boardConsentUi: bound, authCardEntityId: null, chatCapabilities: capabilities, engines: ['codex', 'claude', 'antigravity'].map(engine), profileEngines: new Map(), ...more };
  const state = { codex, boards: { projections: { 'region-1': { id: 'region-1', boardId: BOARD, title: '항구 견적', source: saved[BOARD] }, 'region-2': { id: 'region-2', boardId: OTHER_BOARD, title: '들판' }, 'region-3': { id: 'region-3', boardId: BOARD, jointAccess: 'made-up' } } }, contextSuggest: { byThread: {} }, canvasGroups: [] };
  const agenda = { agendas: saved, meta: {} };
  if (on) Object.assign(codex, bridgeField()(state, BoardThread)(BRIDGE));

  let nonce = 0;
  const stop = what => () => assert.fail(what), codexProfileCatalog = { status: 'ready', profiles: agents.map(([id, agent]) => ({ id, name: agent.label, engine: agent.engine, lifecycle: 'active', activeRevision: 1, headRevision: 1, avatar: null })) };
  const scope = { Date, Math, URL, state, protocol, document, window: { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }, console: { warn: (...said) => notices.push(['warn', ...said.map(String)]), error() {} }, TAG: 'desk', ChatState, BoardThread, ChatComposer, InputContext, BoardConsent, ThreadMembers,
    // Switched off, nothing of the view may even be looked at.
    ...Object.fromEntries(Object.entries({ BoardMultiCollabView, PlanSingleApproval }).map(([name, module]) => [name, on ? module : new Proxy({}, { get: (_, key) => assert.fail(`used while off: ${name}.${String(key)}`) })])),
    el, epochScope: ChatState.createChatEpochScope(), SELF_MEMBER: '나', fetch: http, bridgeUrl: url => url, chatBindingNonce: () => `n${++nonce}`, cloneJson: plain, codexProfileCatalog,
    findThreadIndexById: id => codex.threads.findIndex(item => item.id === id), memoReadWatches: new Map(), observeMemoReadWatch() {}, markUserMessagesReadBy() {}, attachMemoRepliesFromRun() {}, memoAskSendReservations: new Map(), clearMemoManualSendNotice: () => false,
    showMemoManualSendNotice() {}, watchMemoRead: () => ({ current: () => true, release() {} }), scheduleDeskSessionSave() {}, boardNotice: words => notices.push(words), boardDoneNotice: words => notices.push(words), emit() {}, rootSseReady: () => ({ sourceReady: true, browserTransportId: 'transport' }),
    requireClaudeContext: async (_thread, token) => { token.expectedContextScope = 'scope'; }, expireContextSuggestions() {}, ensureNativeReadyForSend: async () => true, postScreenSnapshot: null, chatRequestProjectDisplays: new Map(), chatRoomProjectSendBlock: () => null, chatRoomProjectState: () => null,
    normalizeChatRoomProjectDefault: value => value, snapshotChatRoomProjectExpectation: () => undefined, CHAT_REQUEST_PROJECT_INVALID: 'x', CHAT_REQUEST_PROJECT_RESELECT: 'x', CHAT_ROOM_PROJECT_UNAVAILABLE: 'x', createAcceptedReceiptWatch: () => ({ current: () => false, dispose() {} }), rememberAcceptedInputReceipt() {},
    codexThreadRuntimeConfig: room => ({ threadId: room.id, ...(room.profileEnabled && room.agentProfileId ? { profileId: room.agentProfileId, profileRevision: 1, agentProfile: { name: team[room.agentProfileId]?.label } } : {}) }), codexThreadAgentProfile: room => (room.agentProfileId ? { id: room.agentProfileId, name: team[room.agentProfileId]?.label } : null),
    persistentEntityGeometry: () => ({ x: 0, y: 0, width: 1, height: 1 }), documentInputSource: stop('no document here'), browserCardState: view => view._browserControls?.getState?.() ?? null, serializeShapeState: stop('no shape here'), boardProjectService: stop('no picker here'),
    browserToolRefreshSelection: (_id, chip) => chip, browserToolSelectionStands: () => true, browserToolOperateStands: () => true, browserToolUserSelections, browserChipNow: (_id, chip) => ({ name: chip.label, url: chip.sourceRef.uri }), browserVisibleAddress: url => url, attachChatPictures: stop('no picture here'),
    codexMessageAvatarFace: (_avatar, name) => ({ text: name.slice(0, 1), toneClass: '' }), deskIcon: () => null, CANVAS_SHAPE_TITLES: {}, cardLabelForViewportRail: () => '카드', markThreadRead() {}, withPreservedThreadUpdatedAt: fn => fn(), buildThreadSubtitle: () => '', codexSendHeldReason: () => null, focusCanvasCard() {},
    coerceAgendaStore: () => agenda, writeAgendaStoreAndSync: () => true, ensureAgendaMeta: (_store, id) => (agenda.meta[id] ??= { title: '항구 견적' }), followBoardRename() {}, syncBoardToStore: async () => {}, resolveFloatingMenuPlacement: () => ({ left: 0, top: 0 }), closeBoardRegionMenu() { document.querySelector('.egd-board-menu')?.remove(); },
    planProposalFrame() {}, endedBrowserRuns: new WeakSet(), browserTaskOwners: new WeakMap(), browserTaskOwner: () => null, refreshContextSources() {},
    // The step after a send (EGDESK_AGENT_REMINDERS) and the name of a stored message (EGDESK_AGENT_MULTI_SEARCH) are asked for on every message that was taken.
    askAgentReminder: (threadId, words, requestId) => { reminders.push([threadId, words, requestId]); }, agentMultiOn: () => true,
  };
  const core = new Function(...Object.keys(scope), [
    'let boardRegionMenu = null;', between('  function chatInputSourceForView(view) {', '  // EGDESK_MULTIMODAL_DOCS (default off): a document has no working copy.'), between('  function chatInputCardContent(view) {', '  function chatInputSources(viewIds) {'), between('  const pickedChatFiles = new Map();', '  let chatFilePickers = null;'), between('  async function captureDocumentInput(', '  // Every source a person picks'), between('  const liveCardsSent = new Map();', '  // What went with a message stands under its words'),
    between('  function getCodexThreadById(', '  function withCodexThread('), between('  function codexRuns(', '  // Chat status view model'), between('  function createCodexMessage(', '  function installCodexBridge('), between('    function sendContext() {', '    const protocol = state.codex.chatProtocol;'),
    between('    const updateThreadById = (threadId, updater) => {', '    const resetThreadConversations ='), between('    function threadBusy(', '    async function requireClaudeContext('), between('    // S10: only an observe-only live draft', '    // CTX-03: ask the helper which sources fit'),
    between('    const fetchJson = async (path, options = {}) => {', '    // Round m (L162): flag on only.'), between('  function chatSendEngineId(thread, codex) {', '  // R1: ephemeral composer supplement.'), between('  function minimapEntityTitle(entity) {', '  // Presses on the map are read from its model'),
    between('  function boardConsentOn() {', '  function boardAgentDropped('), between('  function browserToolSelectedSources(', '  // An unspent one-time token'), between('  function forgetLeftOutCards(', '  // Whether a word sent now could operate'),
    between('    const setActiveThread = (threadId', '    let preserveThreadUpdatedAt = false;'), between('    const boardMembersChecked = new Set()', '    // One catalog read at a time;'), between('  function detachedChatSend(', '  function toggleHUD('),
    `function handleEvent(event) { switch (event.type) { ${between("        case 'chat.event': {", "        case 'auth-status':")} } }`,
    `const bridge = { subscribe() { return () => {}; }, prepareRoomProjectSend: async () => ({ ok: true }), ${between('      setDraft(draft,', '      captureManualSendOwner(')} ${between('      async bindBoard(threadId, boardId) {', '      // The Board menu item that opens the room:')} ...codexMessageSender(sendContext()) };`,
    'return { bridge, handleEvent, pickedChatFiles, whatWentWith, boardComposerDelivery, boardComposerInputState, mountBoardComposerDestination, mountComposerMention, openBoardConsentMenu, commitBoardConsent, updateThreadById, setActiveThread, syncBoardMembers, choose: chatInputSourceForView, looks: typeof boardCollabRoom === "function" ? boardCollabRoom : null };',
  ].join('\n'))(...Object.values(scope));
  state.codexBridge = core.bridge;
  const push = w.events.push.bind(w.events);
  w.events.push = event => { push(event); core.handleEvent(structuredClone(event)); return w.events.length; };

  const room = () => codex.threads[0], change = fields => { codex.threads = [{ ...room(), ...fields }]; };
  /** The composer as it is drawn: what stands beside the send button, painted for these words. */
  const composer = (words = '') => {
    let destination = null, view = null;
    const draw = () => { if (codex.boardMultiCollabUi === true) core.looks(room(), codex, true); view = destination.paint(core.boardComposerDelivery(room(), words, codex)); return view; };
    destination = core.mountBoardComposerDestination(room(), draw);
    document.body.replaceChildren(...document.body.children.filter(node => node.dataset.testid !== 'footer'));
    const footer = el('div', { class: 'egd-codex-footer', data: { testid: 'footer' } }, el('textarea', { class: 'egd-codex-input' }), destination.node, destination.answering);
    document.body.append(footer); draw();
    return { get view() { return view; }, draw, footer, write(next) { words = next; return draw(); }, text: () => destination.answering.textContent, find: selector => destination.answering.querySelector(selector), all: selector => destination.answering.querySelectorAll(selector),
      toggle: () => destination.answering.querySelector('.egd-board-collab-cards-toggle'), correction: () => destination.node.textContent, hidden: () => destination.answering.hidden };
  };
  const card = (kind, id, fields = {}, { region = 'region-1', title = '' } = {}) => {
    const node = el('article', { class: `egd-canvas-card egd-${kind}-card`, id, ...(region && { data: { projectionId: region, boardId: state.boards.projections[region].boardId } }) }, el('strong', { class: 'egd-card-page-title' }, title));
    const { memo, ...rest } = fields; // a memo's words
    document.body.append(Object.assign(node, rest, memo === undefined ? {} : { _memoRecord: { text: memo } }));
    return node;
  };
  return { ...core, w, codex, state, document, el, calls, notices, reminders, hooks, saved, room, change, composer, card, protocol, scope,
    attach: (...chips) => change({ inputSources: [...room().inputSources, ...chips] }),
    /** A file as the native picker gives it to the room. */
    async pick(name, words, folder = 'work') { const file = await w.file(path.join(folder, name), words), picked = await w.pick(file); core.pickedChatFiles.set(picked.id, Promise.resolve(picked.pickedFileId)); return { id: picked.id, kind: 'file', label: name, sourceRef: { path: file } }; },
    web(id, url, words, { permission = 'observe', title = '선적 일정' } = {}) {
      card('browser', id, { _browserControls: { getState: () => ({ cardId: id, uri: url, title }), toolBinding: () => ({}), captureInput: async () => ({ text: words, mime: 'text/plain', boundary: 'body', url }) } }, { title });
      browserToolUserSelections.set(`token-${id}`, { sourceId: `chip-${id}` });
      return { id: `chip-${id}`, kind: 'browser', label: title, selectedByUser: true, browserToolPermission: permission, sourceRef: { viewId: id, uri: url }, browserToolSelection: { token: `token-${id}` } };
    },
    /** Written in the composer and sent with the button beside it, as far as the press itself goes. */
    async say(words, { preview = true } = {}) { core.bridge.setDraft(words, ROOM); const key = preview ? composer(words).view.key : null; return core.bridge.sendMessage(key === null ? {} : { boardPreviewKey: key }); },
    boardSends: () => calls.filter(call => call.pathname === '/chat/board/send').map(call => call.body), lastBody: () => calls.findLast(call => call.pathname === '/chat/board/send')?.body ?? null, paths: () => calls.map(call => call.pathname),
    note: () => room().boardSubmitNotice?.text ?? null, route: id => room().boardRoutes?.[id] ?? null, asked: () => room().messages.findLast(message => message.role === 'user'),
    said: () => room().messages.filter(message => message.role === 'assistant').map(message => [message.authorName, message.content]),
    states: () => ThreadMembers.memberChipViews(room(), { profiles: codexProfileCatalog.profiles, runs: Object.values(protocol.runs).filter(run => run.localThreadId === ROOM), limit: 8 }).chips.filter(chip => chip.profileId).map(chip => [chip.name, chip.status?.label ?? null]) };
}
const both = (values, fn) => multiOn(() => withEnv(values, fn));
const BOUND = { EGDESK_BOARD_THREAD_BIND: 'on', EGDESK_BOARD_CONSENT: 'on' };
const only = fn => both({ EGDESK_BOARD_THREAD_BIND: undefined, EGDESK_BOARD_CONSENT: undefined }, fn);

// ---- (a) switch off ----

test('off: only the bridge\'s own yes turns it on, and without it the state of the chat has no new name in it', () => {
  const field = (bridgeState, codex = {}) => bridgeField()({ codex }, BoardThread)(bridgeState);
  for (const bridgeState of [undefined, null, {}, { capabilities: null }, ...[false, 'true', 1, 'on', {}, null].map(boardMultiCollab => ({ capabilities: { boardMultiCollab } }))]) assert.deepEqual(field(bridgeState), {}, JSON.stringify(bridgeState));
  assert.deepEqual([field(BRIDGE), field({}, { boardMultiCollabUi: true }), field({}, { boardMultiCollabUi: false })], [{ boardMultiCollabUi: true }, { boardMultiCollabUi: false }, { boardMultiCollabUi: false }], 'once it was on, going off is said');
  // Both places where the bridge's state is read say it.
  assert.equal(source.split("...(typeof bridgeBoardMultiCollabField === 'function' ? bridgeBoardMultiCollabField(bridgeState) : {})").length - 1, 2);
  assert.match(source, /ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskBoardMultiCollabView\.sys\.mjs'\)/);
});

test('off: the same words leave with the same body, the same preview and the same keys as before, and no card is looked at', t => withEnv({ EGDESK_BOARD_MULTI_COLLAB: undefined, ...BOUND }, async () => {
  const h = await desk(t, { on: false, bound: true, consent: ['evidenceRead'], team: Object.fromEntries(Object.entries(TEAM).slice(0, 1)) });
  h.card('memo', 'memo-1', {}, { title: '납기 메모' });
  const looked = []; const query = h.document.querySelectorAll; h.document.querySelectorAll = selector => { looked.push(selector); return query(selector); };
  const c = h.composer('@지안 정리해 줘');
  assert.deepEqual([c.toggle(), c.find('.egd-board-collab'), Object.keys(c.view).sort()], [null, null, ['browserSourcesKey', 'hasDraft', 'inheritedBounded', 'intent', 'key', 'options', 'routeKey']]);
  const sent = await h.say('@지안 정리해 줘');
  assert.equal(sent?.accepted, true, h.room().sendError);
  const body = h.lastBody();
  assert.deepEqual([body.expectedBoardDelivery.version, 'recipientEngines' in body.expectedBoardDelivery, 'boardCards' in body, 'boardAttachments' in body], [1, false, false, false]);
  assert.ok(!looked.some(selector => selector.includes('.egd-memo-card')), 'the cards of the Board are not read');
  assert.equal(h.route('p-jian').engineId, undefined);
  // A key that says "off" and a key that is not there read the same.
  const keys = [undefined, false].map(value => { if (value === undefined) delete h.codex.boardMultiCollabUi; else h.codex.boardMultiCollabUi = value; return h.boardComposerDelivery(h.room(), '@지안 다시', h.codex); });
  assert.deepEqual([keys[0].key, keys[0].routeKey, plain(keys[0].options)], [keys[1].key, keys[1].routeKey, plain(keys[1].options)]);
}));

test('off: a waiting Agent\'s news is not read, and a Claude room, a web card and a file go the way they went', t => withEnv({ EGDESK_BOARD_MULTI_COLLAB: undefined }, async () => {
  const h = await desk(t, { on: false });
  h.change({ boardRoutes: { 'p-doyun': { status: 'deferred', code: 'BOARD_PEER_TURN_WAIT', requestId: 'req-1~0011223344556677', reason: 'mentioned' } } });
  const before = h.room();
  h.handleEvent({ type: 'chat.event', event: 'board.route.updated', clientThreadId: ROOM, requestId: 'req-1', details: { roomClientThreadId: ROOM, requestId: 'req-1', recipients: [{ profileId: 'p-doyun', requestId: 'req-1~0011223344556677', status: 'cancelled' }] } });
  assert.equal(h.room(), before);
  const refusal = chips => { h.change({ inputSources: chips }); const { intent } = h.boardComposerDelivery(h.room(), '@지안 봐 줘', h.codex); return intent.code; };
  assert.deepEqual([refusal([h.web('web-1', 'https://example.com/', '글')]), refusal([{ id: 'f', kind: 'file', label: '메모.txt', sourceRef: { path: '/work/메모.txt' } }])], ['BOARD_BROWSER_BOUNDED', 'BOARD_CONTEXT_SCOPE']);
  h.change({ inputSources: [], engineId: 'claude' }); h.codex.chatCapabilities = ['send', 'stream'];
  assert.equal(h.boardComposerDelivery(h.room(), '@도윤 봐 줘', h.codex).intent.code, 'BOARD_ENGINE_UNSUPPORTED');
  assert.deepEqual(h.paths(), []);
}));

// ---- (b) Agents of three engines ----

test('one message to three Agents of three engines: each answers in turn under its own name, and the line about who waits follows', t => only(async () => {
  const h = await desk(t), c = h.composer('@지안 @도윤 @서연 납기를 정리해 주세요');
  assert.deepEqual(c.all('.egd-board-collab-member').map(item => [item.dataset.engine, item.textContent]), [['codex', '지안Codex'], ['claude', '도윤Claude'], ['antigravity', '서연Antigravity']]);
  const sent = await h.say('@지안 @도윤 @서연 납기를 정리해 주세요');
  assert.equal(sent?.accepted, true, h.room().sendError);
  const { expectedBoardDelivery: said, engineId } = h.lastBody();
  assert.deepEqual([said.version, said.recipientEngines, said.sharedCardIds, engineId], [2, [['p-jian', 'codex'], ['p-doyun', 'claude'], ['p-seoyeon', 'antigravity']], [], 'codex']);
  assert.deepEqual([h.note(), h.states()], ['접수: 지안 · 보류: 도윤, 서연', [['지안', '작업 중'], ['도윤', '차례 대기'], ['서연', '차례 대기']]]);
  assert.deepEqual(['p-jian', 'p-doyun', 'p-seoyeon'].map(id => h.route(id).engineId), ['codex', 'claude', 'antigravity']);
  await h.w.answer(h.w.started('p-jian'), '지안: 납기는 15일입니다.');
  const second = await h.w.next('p-doyun');
  assert.deepEqual([h.note(), h.states()], ['접수: 지안, 도윤 · 보류: 서연', [['지안', '완료'], ['도윤', '작업 중'], ['서연', '차례 대기']]]);
  await h.w.answer(second, '도윤: 포장은 하루 걸립니다.');
  await h.w.answer(await h.w.next('p-seoyeon'), '서연: 두 말이 맞습니다.');
  assert.deepEqual([h.note(), h.states()], [null, [['지안', '완료'], ['도윤', '완료'], ['서연', '완료']]]);
  assert.deepEqual(h.said(), [['지안', '지안: 납기는 15일입니다.'], ['도윤', '도윤: 포장은 하루 걸립니다.'], ['서연', '서연: 두 말이 맞습니다.']]);
  const runs = Object.values(h.protocol.runs);
  assert.deepEqual(runs.map(run => [run.engineId, run.boardMember, run.status]), [['codex', true, 'completed'], ['claude', true, 'completed'], ['antigravity', true, 'completed']]);
  // Nobody spoke in the room's own conversation: it is still free, on the engine it had, and nothing says that something went wrong.
  assert.deepEqual([h.room().conversationId ?? null, h.room().engineId, h.room().sendError, h.asked().status, h.asked().boardMembersOnly], [null, 'codex', null, 'complete', true]);
  assert.deepEqual(h.notices, []);
}));

test('what becomes of a waiting Agent before the answer of the send is there is kept and shown after it', t => only(async () => {
  const h = await desk(t);
  h.hooks.answered = async pathname => {
    if (pathname !== '/chat/board/send') return;
    h.hooks.answered = null;
    // Between the bridge's answer and the desk's reading of it, 지안 finishes, 도윤 starts and 서연 is taken out of the room's projects of engines.
    h.w.auth = null;
    await h.w.answer(h.w.started('p-jian'), '지안: 끝냈습니다.');
    const second = await h.w.next('p-doyun');
    h.w.team['p-seoyeon'].engine = 'claude'; // her engine is another one now than the one the person saw
    await h.w.answer(second, '도윤: 저도요.');
    for (let i = 0; i < 200 && !h.w.updates().length; i++) await settle(1);
  };
  const sent = await h.say('@지안 @도윤 @서연 정리해 줘');
  await settle();
  assert.equal(sent?.accepted, true, h.room().sendError);
  assert.equal(h.w.updates().length, 1);
  assert.deepEqual(h.states().slice(0, 2), [['지안', '완료'], ['도윤', '완료']]);
  assert.match(h.note(), /^접수: 지안, 도윤 · 거절: 서연/);
  assert.equal(h.route('p-seoyeon').status, 'failed');
  assert.deepEqual(h.said().map(([name]) => name), ['지안', '도윤']);
}));

test('a stop while the first one answers: those that still waited are told as stopped', t => only(async () => {
  const h = await desk(t);
  await h.say('@지안 @도윤 @서연 정리해 줘');
  const first = h.w.started('p-jian');
  await h.w.chat.interrupt({ clientThreadId: first.clientThreadId, conversationId: first.conversationId, runId: first.runId });
  await h.w.answer(first, '', 'interrupted');
  assert.deepEqual([h.note(), h.states()], ['접수: 지안 · 중지됨: 도윤, 서연', [['지안', '막힘'], ['도윤', '중지됨'], ['서연', '중지됨']]]);
}));

test('more than six at once: the seventh is said to have been left out, with what to do', t => only(async () => {
  const team = Object.fromEntries(['하나', '두리', '세모', '네모', '다솔', '여울', '일곱'].map((label, at) => [`p-${at}`, { label, engine: ['codex', 'claude', 'antigravity'][at % 3] }]));
  const h = await desk(t, { team }), words = `${Object.values(team).map(agent => `@${agent.label}`).join(' ')} 정리해 줘`, c = h.composer(words);
  assert.match(c.text(), /한 번에 최대 6명까지/);
  await h.say(words);
  assert.match(h.note(), /^접수: 하나 · 보류: 두리, 세모, 네모, 다솔, 여울 · 인원 초과로 미실행: 일곱 · 한 번에 최대 6명까지 .*다시 @로 불러 주세요\.$/);
  assert.deepEqual(h.states().slice(-2), [['여울', '차례 대기'], ['일곱', '인원 초과로 미실행']], 'it does not wait for a turn that will never come');
}));

test('the room\'s own Agent on another engine than the room: it answers in the room\'s conversation, the room follows it, and no warning is shown', t => only(async () => {
  for (const [engineId, lead, words, name] of [['codex', 'p-doyun', '납기를 알려 주세요', '도윤'], ['claude', 'p-jian', '납기를 알려 주세요', '지안'], ['codex', 'p-seoyeon', '납기를 알려 주세요', '서연'], ['claude', 'p-doyun', '납기를 알려 주세요', '도윤']]) {
    const h = await desk(t, { engineId, lead }), own = TEAM[lead].engine;
    const sent = await h.say(words);
    assert.deepEqual([sent.accepted, h.room().sendError, h.note()], [true, null, null], `${name}: ${h.room().sendError}`);
    const run = Object.values(h.protocol.runs)[0];
    assert.deepEqual([run.engineId, run.boardMember, h.room().engineId, h.room().conversationId, h.asked().status], [own, undefined, own, run.conversationId, 'complete'], name);
    await h.w.answer(h.w.started(lead), `${name}: 15일입니다.`);
    assert.deepEqual(h.said(), [[name, `${name}: 15일입니다.`]]);
    // The next words go on in the same conversation, on the same engine.
    const next = await h.say('고마워요');
    assert.deepEqual([next.accepted, h.lastBody().engineId, h.room().sendError, h.room().engineId], [true, own, null, own], `${name}: ${h.room().sendError}`);
  }
}));

test('the room\'s own Agent called after another one waits its turn, and its late start takes the room to its engine', t => only(async () => {
  const h = await desk(t, { lead: 'p-doyun' });
  const sent = await h.say('@지안 @도윤 정리해 줘');
  assert.deepEqual([sent.accepted, h.note(), h.room().engineId, h.room().conversationId ?? null], [true, '접수: 지안 · 보류: 도윤', 'codex', null], h.room().sendError);
  await h.w.answer(h.w.started('p-jian'), '지안: 다 됐습니다.');
  const late = await h.w.next('p-doyun');
  assert.deepEqual([h.note(), h.room().engineId, h.room().conversationId, h.states()], [null, 'claude', late.conversationId, [['지안', '완료'], ['도윤', '작업 중']].concat([['서연', null]])]);
  await h.w.answer(late, '도윤: 저도 끝냈습니다.');
  assert.deepEqual(h.said(), [['지안', '지안: 다 됐습니다.'], ['도윤', '도윤: 저도 끝냈습니다.']]);
  assert.equal(h.asked().boardMembersOnly, undefined, 'the room\'s own Agent answered it too');
  assert.equal(Object.values(h.protocol.runs).find(run => run.engineId === 'claude').boardMember, undefined);
}));

test('an answer that names another engine than the one asked for is not taken as the answer of this message', t => only(async () => {
  const h = await desk(t, { lead: 'p-doyun' });
  h.hooks.fetch = (pathname, body) => (pathname === '/chat/board/send' ? { status: 202, body: { accepted: true, requestId: body.requestId, clientThreadId: ROOM, recipients: [{ profileId: 'p-doyun', label: '도윤', reason: 'lead', clientThreadId: ROOM, requestId: body.requestId, status: 'started', conversationId: 'made-up', runId: 'run', engineId: 'antigravity' }] } } : null);
  const sent = await h.say('정리해 줘');
  assert.deepEqual([sent.accepted, sent.status, h.room().conversationId ?? null, Object.keys(h.protocol.runs)], [false, 'unconfirmed', null, []]);
  assert.match(h.room().sendError, /엔진 또는 계정 연결이 요청과 일치하지 않습니다/);
}));

// ---- (c) what goes along ----

test('a file and a web page go to every Agent called, once each, and stand under the words by name', t => only(async () => {
  const h = await desk(t), file = await h.pick('메모.txt', '전화는 두 시에'), web = h.web('web-1', 'https://example.com/ship', '배는 열흘 뒤에 떠납니다');
  h.attach(file, web);
  const c = h.composer('@지안 @도윤 @서연 읽어 줘');
  assert.deepEqual([c.view.intent.ok, c.view.shares, c.all('.egd-board-collab-resource').map(item => item.textContent)], [true, true, ['메모.txt', '선적 일정']]);
  assert.doesNotMatch(c.text(), /선택한 자료:/, 'the names stand once');
  const sent = await h.say('@지안 @도윤 @서연 읽어 줘');
  assert.equal(sent?.accepted, true, h.room().sendError);
  const body = h.lastBody();
  assert.deepEqual(body.boardAttachments.map(item => [item.id, item.kind, item.label, typeof item.pickedFileId, item.content?.text]), [['in-메모.txt', 'file', '메모.txt', 'string', undefined], ['chip-web-1', 'browser', '선적 일정', 'undefined', '배는 열흘 뒤에 떠납니다']]);
  assert.deepEqual(['attachments', 'selectedSources', 'contextSnapshotIds', 'contextResolution', 'contextCapabilities', 'expectedContextScope', 'executionPolicy'].filter(key => key in body), []);
  assert.deepEqual(h.paths(), ['/chat/board/send'], 'nothing is captured for the room\'s own conversation');
  // Each Agent's own copy: Codex and Claude as captures of their conversation, Antigravity as text.
  assert.deepEqual(h.w.captured(h.w.turnOf('p-jian')).map(item => item.label), ['메모.txt', '선적 일정']);
  await h.w.answer(h.w.started('p-jian'), '지안: 읽었습니다.');
  await h.w.answer(await h.w.next('p-doyun'), '도윤: 읽었습니다.');
  await h.w.next('p-seoyeon');
  assert.match(JSON.stringify(h.w.turnOf('p-seoyeon').params), /전화는 두 시에/);
  // The composer is empty again, the message says what went with it, and sending it again without them is not possible unsaid.
  assert.deepEqual([h.room().inputSources, h.codex.threadDrafts[ROOM]], [[], '']);
  assert.deepEqual(h.whatWentWith(h.asked()).map(item => item.localSource.label), ['메모.txt', '선적 일정']);
  assert.deepEqual(h.asked().inputSourceIds, ['in-메모.txt', 'chip-web-1']);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(h.scope.browserToolUserSelections.size, 0, 'the one-time permission of the web card that was read is spent');
}));

test('a working copy and a document of a File card and a memo go as they are at the press', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, capabilities: ['send', 'stream', 'claude-board', 'multimodal-docs'] });
  const doc = { fileId: 'file-doc', sha256: 'a'.repeat(64), diskRevision: 'rev-1' }, held = { ...doc, mode: 'document' };
  h.card('file', 'card-doc', { _fileReady: Promise.resolve(true), _fileView: { snapshot: () => ({ document: { relativePath: '견적.xlsx' } }), documentCaptureRef: ({ range }) => ({ ...held, ...(range ? { range } : {}) }) } }, { title: '견적.xlsx' });
  h.card('file', 'card-text', { _fileReady: Promise.resolve(true), _fileView: { snapshot: () => ({ fileId: 'file-text', draftId: 'draft-1' }), captureRef: async () => ({ fileId: 'file-text', draftId: 'draft-1', head: 'head-1', revision: 3 }) } }, { title: '계획.md' });
  h.card('memo', 'card-memo', { memo: '두 시에 전화' }, { title: '메모' });
  h.attach({ id: 'doc', kind: 'file', label: '견적.xlsx', sourceRef: { viewId: 'card-doc', documentMode: true, ...doc } }, { id: 'text', kind: 'file', label: '계획.md · 작업사본', sourceRef: { viewId: 'card-text', fileId: 'file-text', draftId: 'draft-1' } },
    { id: 'memo', kind: 'board-element', label: '메모', sourceRef: { viewId: 'card-memo' } });
  h.hooks.fetch = (pathname, body) => ({ status: 202, body: { accepted: true, requestId: body.requestId, clientThreadId: ROOM, recipients: body.expectedBoardDelivery.recipientEngines.map(([profileId, engineId], at) => ({ profileId, label: TEAM[profileId].label, reason: 'mentioned', clientThreadId: boardMemberThreadId(ROOM, profileId), requestId: BoardThread.boardMemberRequestName(body.requestId, profileId, PlanSingleApproval.sha256Hex),
    engineId, ...(at ? { status: 'deferred', code: 'BOARD_PEER_TURN_WAIT' } : { status: 'started', conversationId: 'c-1', runId: 'r-1' }) })) } });
  const sent = await h.say('@지안 @서연 확인해 줘');
  assert.equal(sent?.accepted, true, h.room().sendError);
  const rows = h.lastBody().boardAttachments;
  assert.deepEqual(rows.map(item => [item.id, item.kind, item.managedFileView ?? null, item.content?.text ?? null]), [['doc', 'file', held, null], ['text', 'file', { fileId: 'file-text', draftId: 'draft-1', head: 'head-1', revision: 3 }, null], ['memo', 'board', null, '두 시에 전화']]);
  // One that changed after it was attached stops the whole message, by name.
  h.attach({ id: 'doc', kind: 'file', label: '견적.xlsx', sourceRef: { viewId: 'card-doc', documentMode: true, ...doc, sha256: 'b'.repeat(64) } });
  h.change({ boardRoutes: {}, messages: [], boardSubmitNotice: null }); h.protocol.runs = {}; // the first one is over
  const before = h.calls.length, refused = await h.say('@지안 @서연 다시 확인해 줘');
  assert.deepEqual([refused?.accepted ?? null, h.calls.length, h.codex.threadDrafts[ROOM], h.room().inputSources.length], [null, before, '@지안 @서연 다시 확인해 줘', 1]);
  assert.match(h.room().sendError, /‘견적\.xlsx’ 문서가 붙인 뒤에 바뀌었습니다/);
}));

test('the room\'s own Agent alone on another engine, or on Antigravity: what is attached goes with the message, for a room\'s capture would not open for it', t => only(async () => {
  for (const [engineId, lead, page] of [['codex', 'p-doyun', true], ['codex', 'p-seoyeon', true], ['claude', 'p-jian', true], ['claude', 'p-doyun', true], ['antigravity', 'p-seoyeon', true], ['antigravity', 'p-seoyeon', false]]) {
    const h = await desk(t, { engineId, lead }), said = `${engineId} ${lead} ${page}`;
    h.attach(await h.pick('메모.txt', '전화는 두 시에'), ...(page ? [h.web('web-1', 'https://example.com/ship', '배는 열흘 뒤에 떠납니다')] : []));
    const sent = await h.say('읽어 줘');
    assert.equal(sent?.accepted, true, `${said}: ${h.room().sendError}`);
    assert.deepEqual([h.paths(), h.lastBody().boardAttachments.map(item => item.id), h.room().engineId, h.room().inputSources], [['/chat/board/send'], ['in-메모.txt', ...(page ? ['chip-web-1'] : [])], TEAM[lead].engine, []], said);
    await h.w.answer(h.w.started(lead), '읽었습니다.');
    assert.deepEqual([h.said().map(([, words]) => words), h.room().sendError], [['읽었습니다.'], null], said);
  }
}));

test('a card to be operated goes to one Agent only, whatever the engine of the room', t => only(async () => {
  for (const engineId of ['codex', 'claude', 'antigravity']) {
    const h = await desk(t, { engineId });
    h.attach(h.web('web-1', 'https://example.com/ship', '글', { permission: 'interact' }));
    const c = h.composer('@지안 @도윤 눌러 줘');
    assert.deepEqual([c.view.intent.code, c.view.shares, c.hidden()], ['BOARD_BROWSER_BOUNDED', false, true], engineId);
    assert.match(c.correction(), /한 Agent에게만/);
  }
}));

test('more than sixteen things, or one that cannot be read, stop the message with the words still there', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true });
  h.card('memo', 'memo-1', { memo: '글' });
  h.change({ inputSources: Array.from({ length: 17 }, (_, at) => ({ id: `m-${at}`, kind: 'board-element', label: `메모 ${at}`, sourceRef: { viewId: 'memo-1' } })) });
  await h.say('@지안 @도윤 읽어 줘');
  assert.match(h.room().sendError, /최대 16개/);
  h.change({ inputSources: [{ id: 'gone', kind: 'board-element', label: '닫힌 메모', sourceRef: { viewId: 'memo-9' } }] });
  await h.say('@지안 @도윤 읽어 줘');
  assert.match(h.room().sendError, /첨부한 요소를 찾을 수 없습니다/);
  assert.deepEqual([h.calls, h.codex.threadDrafts[ROOM], h.room().messages], [[], '@지안 @도윤 읽어 줘', []]);
}));

test('the names of the cards open on the room\'s Board: only after the person says so, only of that Board, and what is private is a number', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true });
  h.card('memo', 'memo-1', { memo: '두 시에 전화' }, { title: '납기 메모' });
  h.web('web-1', 'https://example.com/ship', '글', { title: '선적 일정' });
  h.web('web-2', 'https://accounts.google.com/signin', '글', { title: '로그인' });
  h.card('file', 'file-1', { _fileView: { snapshot: () => ({ document: { relativePath: '견적.xlsx' }, relativePath: '견적.xlsx' }) } }, { title: '견적.xlsx' });
  h.card('memo', 'memo-2', { memo: '글' }, { title: '들판의 비밀 이름', region: 'region-2' });
  h.card('memo', 'memo-3', { memo: '글' }, { title: '함께 쓰는 보드의 이름', region: 'region-3' });
  h.card('memo', 'memo-4', { memo: '글' }, { title: '어느 보드에도 없는 이름', region: null });
  const c = h.composer('@지안 @도윤 정리해 줘');
  assert.deepEqual([c.toggle().getAttribute('aria-pressed'), c.toggle().disabled, c.all('.egd-board-collab-card')], ['false', false, []], 'nothing goes along by itself');
  await h.say('@지안 @도윤 정리해 줘');
  assert.deepEqual(['boardCards' in h.lastBody(), h.lastBody().expectedBoardDelivery.sharedCardIds], [false, []]);
  await h.w.answer(h.w.started('p-jian'), '지안: 네'); await h.w.answer(await h.w.next('p-doyun'), '도윤: 네');

  const d = h.composer('@지안 @도윤 카드도 봐 줘');
  d.toggle().focus(); d.toggle().click();
  assert.deepEqual([d.toggle().getAttribute('aria-pressed'), h.document.activeElement === d.toggle()], ['true', true], 'the keyboard stays where it was');
  assert.deepEqual(d.all('.egd-board-collab-card').map(item => [item.dataset.kind, item.children[0].textContent]), [['memo', '납기 메모'], ['browser', '선적 일정'], ['document', '견적.xlsx']]);
  assert.match(d.text(), /4장은 이름도 보내지 않습니다/);
  assert.doesNotMatch(d.text(), /들판의|함께 쓰는 보드의|어느 보드에도|로그인$/);
  h.bridge.setDraft('@지안 @도윤 카드도 봐 줘', ROOM);
  const sent = await h.bridge.sendMessage({ boardPreviewKey: d.view.key });
  assert.equal(sent?.accepted, true, h.room().sendError);
  const body = h.lastBody();
  assert.deepEqual(body.boardCards.map(row => [row.cardId, row.kind, row.title, row.host ?? null]), [['memo-1', 'memo', '납기 메모', null], ['web-1', 'browser', '선적 일정', 'example.com'], ['file-1', 'document', '견적.xlsx', null]]);
  assert.deepEqual(body.expectedBoardDelivery.sharedCardIds, ['memo-1', 'web-1', 'file-1']);
  assert.match(JSON.stringify(h.w.turnOf('p-jian').params), /납기 메모/);
  assert.doesNotMatch(JSON.stringify([body, h.w.turns]), /들판의 비밀 이름|두 시에 전화/);
  // It was for that message: the next one asks again.
  assert.equal(h.composer('@지안 또').toggle().getAttribute('aria-pressed'), 'false');
}));

test('a card that was closed or turned private between the preview and the send is not told about: nothing goes, and the preview shows what is left', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, consent: ['evidenceRead'] });
  h.card('memo', 'memo-1', {}, { title: '납기 메모' });
  const second = h.card('memo', 'memo-2', {}, { title: '포장 메모' });
  const c = h.composer('@지안 @도윤 정리해 줘');
  assert.deepEqual([c.toggle().getAttribute('aria-pressed'), c.all('.egd-board-collab-card').length], ['true', 2], 'the Board already allows it');
  second.dataset.egdPrivate = '1';
  h.bridge.setDraft('@지안 @도윤 정리해 줘', ROOM);
  const sent = await h.bridge.sendMessage({ boardPreviewKey: c.view.key });
  assert.deepEqual([sent.accepted, h.calls, h.codex.threadDrafts[ROOM]], [false, [], '@지안 @도윤 정리해 줘']);
  assert.match(h.room().sendError, /답변 대상이나 포함 범위가 바뀌어/);
  assert.deepEqual(h.composer('@지안 @도윤 정리해 줘').all('.egd-board-collab-card').map(item => item.children[0].textContent), ['납기 메모']);
  assert.equal((await h.say('@지안 @도윤 정리해 줘')).accepted, true, h.room().sendError);
  assert.deepEqual(h.lastBody().boardCards.map(row => row.cardId), ['memo-1']);
}));

test('a card opened while the message is on its way changes nothing of it, and neither does the switch', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, consent: ['evidenceRead'] });
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
  h.attach({ id: 'memo', kind: 'board-element', label: '납기 메모', sourceRef: { viewId: 'memo-1' } });
  let meanwhile = 0;
  const c = h.composer('@지안 @도윤 정리해 줘'), key = c.view.key;
  h.bridge.setDraft('@지안 @도윤 정리해 줘', ROOM);
  const sending = h.bridge.sendMessage({ boardPreviewKey: key });
  assert.ok(h.codex.boardSends[ROOM]);
  h.card('memo', 'memo-9', {}, { title: '막 연 메모' }); c.draw(); c.toggle().click(); meanwhile = c.all('.egd-board-collab-card').length;
  const sent = await sending;
  assert.deepEqual([sent.accepted, meanwhile, h.lastBody().boardCards.map(row => row.cardId)], [true, 1, ['memo-1']], h.room().sendError);
}));

test('a room bound to no Board says why no card can go, and the switch cannot be pressed', t => only(async () => {
  const h = await desk(t);
  h.card('memo', 'memo-1', {}, { title: '납기 메모' });
  const c = h.composer('@지안 @도윤 정리해 줘');
  assert.equal(c.toggle().disabled, true);
  assert.match(c.text(), /보드를 먼저 묶으면/);
  c.toggle().click(); await h.say('@지안 @도윤 정리해 줘');
  assert.equal('boardCards' in h.lastBody(), false);
}));

test('the Board\'s own menu allows it in one press, the switch follows, and what was shared then goes on to the next message', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true }), anchor = h.document.body.appendChild(h.el('button'));
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
  const menu = h.openBoardConsentMenu(anchor, h.state.boards.projections['region-1']);
  const line = menu.children.find(item => item.dataset.testid === 'board-consent-evidenceRead');
  assert.deepEqual([line.textContent, line.getAttribute('aria-checked'), /1:1 개인 대화 기억이나 가림 카드는 포함하지 않습니다/.test(line.title)], ['　보드 열린 카드와 공유 자료 참고', 'false', true]);
  assert.equal(h.composer('@지안').toggle().getAttribute('aria-pressed'), 'false');
  line.onclick({ stopPropagation() {} });
  assert.deepEqual([line.getAttribute('aria-checked'), h.saved[BOARD].agenda.consent.features, h.composer('@지안').toggle().getAttribute('aria-pressed')], ['true', ['evidenceRead'], 'true']);
  // The person can still leave the cards out of one message.
  const c = h.composer('@지안 정리해 줘'); c.toggle().click();
  assert.deepEqual([c.toggle().getAttribute('aria-pressed'), c.view.intent.expectedBoardDelivery.sharedCardIds], ['false', []]);
  // Shared material reaches the later message's Agent although it was not called then.
  h.attach(await h.pick('메모.txt', '전화는 두 시에'));
  assert.equal((await h.say('@지안 읽어 줘')).accepted, true, h.room().sendError);
  await h.w.answer(h.w.started('p-jian'), '지안: 읽었습니다.');
  assert.equal((await h.say('@도윤 이어서 해 줘')).accepted, true, h.room().sendError);
  assert.equal('boardAttachments' in h.lastBody(), false);
  assert.deepEqual(h.w.captured(h.w.turnOf('p-doyun')).map(item => item.label), ['메모.txt']);
}));

test('off: the Board\'s menu has the lines it had', t => withEnv({ EGDESK_BOARD_MULTI_COLLAB: undefined, ...BOUND }, async () => {
  const h = await desk(t, { on: false, bound: true }), menu = h.openBoardConsentMenu(h.document.body.appendChild(h.el('button')), h.state.boards.projections['region-1']);
  assert.deepEqual(menu.children.map(item => item.dataset.testid), ['board-consent-nunchiBrowser', 'board-consent-decisionFirst', 'board-consent-pastSpeech']);
  assert.deepEqual(h.commitBoardConsent(h.state.boards.projections['region-1'], 'evidenceRead', true).changed, false);
}));

// ---- (d) refused material ----

test('one Agent may not see a file: it is named with the file and the reason, at once or when its turn comes, and the others answer', t => only(async () => {
  // At once: the first one called has no right to the project the file is in.
  const h = await desk(t, { projects: true });
  await h.w.entrust('p-jian', 'harbor', '항구 견적');
  h.attach(await h.pick('단가.txt', '한 개에 삼천', 'harbor'));
  const sent = await h.say('@도윤 @지안 읽어 줘');
  assert.equal(sent?.accepted, true, h.room().sendError);
  assert.match(h.note(), /거절: 도윤 \(이 Agent에게 맡기지 않은 프로젝트 파일이 포함돼 보내지 않았습니다: 단가\.txt\)/);
  assert.match(h.note(), /접수: 지안/);
  assert.deepEqual([h.states().slice(0, 2), h.route('p-doyun').deniedAttachments], [[['지안', '작업 중'], ['도윤', '막힘']], [{ label: '단가.txt', code: 'BOARD_ATTACHMENT_ACCESS_DENIED' }]]);
}));

test('the same when the right is taken back while it waits: the line says it as soon as the bridge does', t => only(async () => {
  const h = await desk(t, { projects: true });
  const projectId = await h.w.entrust('p-jian', 'harbor', '항구 견적'); await h.w.entrust('p-doyun', 'harbor', '항구 견적');
  h.attach(await h.pick('단가.txt', '한 개에 삼천', 'harbor'));
  assert.equal((await h.say('@지안 @도윤 읽어 줘')).accepted, true, h.room().sendError);
  assert.equal(h.note(), '접수: 지안 · 보류: 도윤');
  await h.w.withdraw('p-doyun', projectId);
  await h.w.answer(h.w.started('p-jian'), '지안: 읽었습니다.');
  for (let i = 0; i < 200 && !h.w.updates().length; i++) await settle(1);
  assert.match(h.note(), /^접수: 지안 · 거절: 도윤 \(.+: 단가\.txt\)$/);
  assert.deepEqual([h.route('p-doyun').status, h.route('p-doyun').deniedAttachments.map(item => item.label), h.states()[1]], ['failed', ['단가.txt'], ['도윤', '막힘']]);
}));

test('nobody may see it: nothing goes, the message comes back with what was attached, and the line names the file and why', t => only(async () => {
  // Every one called is refused for it (202 with no one started).
  const h = await desk(t, { projects: true });
  await h.w.entrust('p-seoyeon', 'harbor', '항구 견적');
  h.attach(await h.pick('단가.txt', '한 개에 삼천', 'harbor'));
  const sent = await h.say('@지안 @도윤 읽어 줘');
  assert.deepEqual([sent.accepted, sent.status, h.codex.threadDrafts[ROOM], h.room().inputSources.length, h.room().messages], [false, 'failed', '@지안 @도윤 읽어 줘', 1, []]);
  assert.match(h.room().sendError, /맡기지 않은 프로젝트 파일이 포함돼 보내지 않았습니다: 단가\.txt/);
}));

test('everyone refused: the switch for the open cards stands as it was pressed, beside the words that came back', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, projects: true });
  await h.w.entrust('p-seoyeon', 'harbor', '항구 견적');
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
  h.attach(await h.pick('단가.txt', '한 개에 삼천', 'harbor'));
  const c = h.composer('@지안 @도윤 읽어 줘'); c.toggle().click();
  h.bridge.setDraft('@지안 @도윤 읽어 줘', ROOM);
  const sent = await h.bridge.sendMessage({ boardPreviewKey: c.view.key });
  assert.deepEqual([sent.accepted, h.lastBody().boardCards.map(row => row.cardId), h.codex.threadDrafts[ROOM]], [false, ['memo-1'], '@지안 @도윤 읽어 줘']);
  assert.equal(h.composer('@지안 @도윤 읽어 줘').toggle().getAttribute('aria-pressed'), 'true');
}));

test('a message sent again without its preview takes the open cards only where the Board itself allows it', t => both(BOUND, async () => {
  for (const consent of [[], ['evidenceRead']]) {
    const h = await desk(t, { bound: true, consent });
    h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
    const c = h.composer('다른 말'); if (!consent.length) c.toggle().click();
    assert.equal(c.toggle().getAttribute('aria-pressed'), 'true');
    assert.equal((await h.say('@지안 다시 보내는 말', { preview: false }))?.accepted, true, h.room().sendError);
    assert.deepEqual(h.lastBody().boardCards?.map(row => row.cardId) ?? [], consent.length ? ['memo-1'] : []);
  }
}));

test('the whole message is stopped (an error answer): the file and the reason of each are read from the answer', t => only(async () => {
  const h = await desk(t);
  h.attach(h.web('web-1', 'https://accounts.google.com/signin', '비밀', { title: '로그인 화면' }));
  const sent = await h.say('@지안 @도윤 읽어 줘');
  assert.deepEqual([sent?.accepted ?? h.room().sendError, sent?.status, h.boardSends().length], [false, 'failed', 1]);
  assert.match(h.room().sendError, /로그인이나 사생활 보호 화면은 보드 대화에 첨부할 수 없습니다: 로그인 화면/);
  assert.deepEqual([h.codex.threadDrafts[ROOM], h.room().inputSources.length, h.room().messages, h.note()], ['@지안 @도윤 읽어 줘', 1, [], null]);
  // A reason nobody has Korean words for still names the file, and never shows the bridge's own words.
  h.hooks.fetch = (pathname, body) => ({ status: 409, body: { accepted: false, requestId: body.requestId, code: 'MADE_UP_CODE', error: 'internal words', deniedAttachments: [{ label: '로그인 화면', code: 'MADE_UP_CODE' }] } });
  await h.say('@지안 @도윤 읽어 줘');
  assert.match(h.room().sendError, /로그인 화면/); assert.doesNotMatch(h.room().sendError, /internal|MADE_UP/);
}));

// ---- (e) beside the other steps of a send ----

test('the steps around a send go on: the reminder is asked once, the message has its request, and a direct talk is as it was', t => only(async () => {
  const h = await desk(t, { capabilities: ['send', 'stream', 'claude-board', 'multimodal-docs'] });
  h.attach(await h.pick('메모.txt', '전화는 두 시에'));
  const sent = await h.say('@지안 @도윤 내일 두 시에 알려 줘');
  await settle(2);
  assert.deepEqual(h.reminders, [[ROOM, '@지안 @도윤 내일 두 시에 알려 줘', sent.requestId]]);
  // A direct talk with Antigravity: its files go with the message itself (documentRefs), and nothing of a Board is on it.
  const file = await h.pick('계획.txt', '다음 주');
  h.codex.threads = [{ id: 'talk', type: 'dm', title: '서연', engineId: 'antigravity', profileEnabled: false, messages: [], unreadCount: 0, inputSources: [file], briefingInputs: [] }, ...h.codex.threads]; h.codex.activeThreadId = 'talk';
  h.hooks.fetch = (pathname, body) => (pathname === '/chat/send' ? { status: 202, body: { accepted: true, requestId: body.requestId, clientThreadId: 'talk', conversationId: 'c-9', runId: 'r-9', engineId: 'antigravity', localMessageId: 'stored-1' } } : null);
  h.bridge.setDraft('이것도 봐 줘', 'talk');
  const direct = await h.bridge.sendMessage();
  assert.equal(direct.accepted, true, h.codex.threads[0].sendError);
  const body = h.calls.at(-1).body;
  assert.deepEqual([h.calls.at(-1).pathname, body.documentRefs.map(item => item.name), 'boardAttachments' in body, 'boardCards' in body, 'expectedBoardDelivery' in body], ['/chat/send', ['계획.txt'], false, false, false]);
  assert.equal(h.codex.threads[0].messages.find(message => message.role === 'user').localMessageId, 'stored-1', 'the name it is stored under');
  await settle(2);
  assert.equal(h.reminders.length, 2);
}));

test('a room of one engine and its own Agent alone still captures for its own conversation', t => only(async () => {
  const h = await desk(t, { lead: 'p-jian' }), file = await h.pick('메모.txt', '전화는 두 시에');
  h.attach(file);
  h.hooks.fetch = (pathname, body) => (pathname === '/context/captures' ? { status: 200, body: { captures: body.attachments.map(item => ({ id: item.id, sourceId: 'src-1', snapshotId: 'src-1', hash: 'h', kind: 'file', label: item.label, capturedAt: 1, captureScope: { type: 'file' } })) } } : null);
  assert.equal(h.composer('읽어 줘').view.shares, false);
  await h.say('읽어 줘');
  assert.equal(h.paths()[0], '/context/captures');
}));

test('the words of a refused message sent again go out alone, and say so when something was attached to them', t => only(async () => {
  const h = await desk(t);
  h.attach(await h.pick('메모.txt', '전화는 두 시에'));
  await h.say('@지안 @도윤 읽어 줘');
  const asked = h.asked();
  assert.deepEqual(ChatState.resendCarried(asked).wordsOnly, false);
  assert.ok(ChatState.resendLacksInput(asked, h.room()));
}));

// ---- (f) what is private, or another Board's, stays where it is ----

/** A memo whose words tell when they are looked at. */
const watchedMemo = (h, id, words, fields = {}, place = {}) => {
  const read = [], record = { ...fields.record, get text() { read.push(id); return words; } };
  const card = h.card('memo', id, { _memoRecord: record }, { title: '메모', ...place });
  return { card, read };
};

test('a memo of another Board, a private one and one of a shared Board: not a word is read or sent, and the line does not repeat it', t => both(BOUND, async () => {
  const marks = [['region-2', {}], ['region-1', { data: { egdPrivate: '1' } }], ['region-1', { data: { egdOpaque: 'true' } }], ['region-1', { data: { egdAuthOpaque: '1' } }], ['region-1', { data: { egdPrivateDm: '1' } }], ['region-1', { record: { sensitive: true } }],
    ['region-3', {}], [null, {}]];
  for (const [region, { data = {}, record }] of marks) {
    const h = await desk(t, { bound: true }), said = JSON.stringify([region, data, record]);
    const { card, read } = watchedMemo(h, 'memo-1', '인사 비밀 첫 줄\n둘째 줄', { record }, { region });
    h.attach(h.choose(card)); // picked while nothing was wrong with it yet
    assert.match(h.room().inputSources[0].label, /인사 비밀 첫 줄/, said);
    Object.assign(card.dataset, data); read.length = 0;
    const c = h.composer('@지안 @서연 읽어 줘');
    assert.deepEqual([c.view.intent.ok, c.hidden()], [false, true], said);
    assert.match(c.correction(), /1번째 첨부\(메모\)/, said);
    const sent = await h.say('@지안 @서연 읽어 줘');
    assert.deepEqual([sent?.accepted ?? false, h.calls, read, h.codex.threadDrafts[ROOM], h.room().inputSources.length, h.room().messages], [false, [], [], '@지안 @서연 읽어 줘', 1, []], said);
    assert.match(h.room().sendError, region === 'region-1' || region === 'region-3' ? /가려 두었거나 비공개인 카드/ : /이 대화방에 묶인 보드의 카드만/, said);
    assert.doesNotMatch(`${h.room().sendError} ${c.correction()} ${JSON.stringify(h.notices)}`, /인사 비밀|둘째 줄/, said);
  }
  // One of the room's own Board goes to both, and the bridge is told which Board it lies on.
  const h = await desk(t, { bound: true }), { card } = watchedMemo(h, 'memo-1', '납기는 15일');
  h.attach(h.choose(card));
  assert.equal((await h.say('@지안 @서연 읽어 줘')).accepted, true, h.room().sendError);
  assert.deepEqual(h.lastBody().boardAttachments.map(item => [item.kind, item.sourceRef.viewId, item.sourceRef.boardId, item.content.text]), [['board', 'memo-1', BOARD, '납기는 15일']]);
  await h.w.answer(h.w.started('p-jian'), '지안: 읽었습니다.');
  await h.w.next('p-seoyeon');
  assert.match(JSON.stringify(h.w.turnOf('p-seoyeon').params), /납기는 15일/);
}));

test('every mark that keeps a card off the list of open cards keeps it from going when it is attached by hand, wherever the mark stands', t => both(BOUND, async () => {
  const onCard = fields => ({ card }) => Object.assign(card, fields), onData = data => ({ card }) => Object.assign(card.dataset, data), onRecord = fields => ({ card }) => Object.assign(card._memoRecord, fields);
  const marks = [onCard({ hidden: true }), onCard({ userExcluded: true }), onCard({ _contextUserExcluded: true }), onData({ egdExcluded: 'true' }), onData({ userExcluded: '1' }), onData({ _contextUserExcluded: 'true' }), onData({ hidden: 'true' }), onData({ closeState: 'closing' }),
    onRecord({ hidden: true }), onRecord({ hidden: 1 }), onRecord({ userExcluded: true }), onRecord({ userExcluded: '1' }), onRecord({ _contextUserExcluded: true }), onRecord({ private: 'true' }),
    ...['hidden', 'userExcluded', '_contextUserExcluded', 'private'].flatMap(name => [({ source }) => { source[name] = true; }, ({ source }) => { source.sourceRef[name] = true; }])];
  for (const mark of marks) {
    const h = await desk(t, { bound: true }), said = String(mark), { card, read } = watchedMemo(h, 'memo-1', '인사 비밀 첫 줄'), source = h.choose(card);
    mark({ card, source }); h.attach(source); read.length = 0;
    const c = h.composer('@지안 @서연 읽어 줘'), sent = await h.say('@지안 @서연 읽어 줘');
    assert.deepEqual([c.view.intent.ok, sent?.accepted ?? false, h.calls, read, h.codex.threadDrafts[ROOM], h.room().inputSources.length], [false, false, [], [], '@지안 @서연 읽어 줘', 1], `${marks.indexOf(mark)} ${said}`);
    assert.match(h.room().sendError, /가려 두었거나 비공개인 카드.+1번째 첨부\(메모\)/, said);
    assert.doesNotMatch(`${h.room().sendError} ${c.correction()} ${JSON.stringify(h.notices)}`, /인사 비밀/, said);
  }
  // A page kept in the side panel is beside the Board, not covered: the person can still hand it over.
  const h = await desk(t, { bound: true }), page = h.web('web-1', 'https://example.com/ship', '배는 열흘 뒤에');
  const docked = h.document.getElementById('web-1'); docked.dataset.sideDockPinned = 'true'; docked.className += ' egd-side-dock-card';
  h.attach(page);
  assert.equal((await h.say('@지안 @서연 읽어 줘')).accepted, true, h.room().sendError);
  assert.deepEqual(h.lastBody().boardAttachments.map(item => item.content.text), ['배는 열흘 뒤에']);
}));

test('a card that turns private, or moves to another Board, while the message is being made ready stops it, before or after its words were read', t => both(BOUND, async () => {
  for (const change of [h => { h.document.getElementById('memo-1').dataset.egdPrivate = '1'; }, h => { h.document.getElementById('memo-1').dataset.projectionId = 'region-2'; }]) for (const memoFirst of [false, true]) {
    const h = await desk(t, { bound: true }), { card, read } = watchedMemo(h, 'memo-1', '인사 비밀 첫 줄');
    const memo = h.choose(card), file = await h.pick('메모.txt', '전화는 두 시에'), picked = await h.pickedChatFiles.get(file.id);
    let go; h.pickedChatFiles.set(file.id, new Promise(resolve => { go = () => resolve(picked); }));
    h.attach(...(memoFirst ? [memo, file] : [file, memo]));
    read.length = 0;
    const sending = h.say('@지안 @도윤 읽어 줘');
    await settle(2); change(h); go();
    const sent = await sending;
    assert.deepEqual([sent?.accepted ?? false, h.boardSends(), h.codex.threadDrafts[ROOM], h.room().inputSources.length, h.room().messages], [false, [], '@지안 @도윤 읽어 줘', 2, []], `${memoFirst}`);
    assert.equal(read.length, memoFirst ? 1 : 0);
    // What is written beside the talk is that what the person saw no longer holds; the composer says which one it is.
    assert.match(h.room().sendError, /포함 범위가 바뀌어/); assert.match(h.composer('@지안 @도윤 읽어 줘').correction(), /번째 첨부\(메모\)/);
    assert.doesNotMatch(h.room().sendError, /인사 비밀/);
  }
}));

test('a room bound to no Board: a page goes, a memo does not wherever it lies, and a private page never does', t => only(async () => {
  const h = await desk(t), free = watchedMemo(h, 'memo-1', '빈 곳의 메모', {}, { region: null }), placed = watchedMemo(h, 'memo-2', '보드 위의 메모');
  h.attach(h.web('web-1', 'https://example.com/ship', '배는 열흘 뒤에'));
  assert.equal((await h.say('@지안 @도윤 읽어 줘')).accepted, true, h.room().sendError);
  assert.deepEqual(h.lastBody().boardAttachments.map(item => [item.kind, item.sourceRef.boardId ?? null]), [['browser', BOARD]]);
  h.change({ boardRoutes: {}, messages: [], boardSubmitNotice: null }); h.protocol.runs = {};
  const before = h.calls.length;
  for (const memo of [free, placed]) {
    h.change({ inputSources: [h.choose(memo.card)] });
    const reads = memo.read.length;
    await h.say('@지안 @도윤 이것도');
    assert.deepEqual([h.calls.length, memo.read.length], [before, reads]); assert.match(h.room().sendError, /이 대화방에 묶인 보드의 카드만/);
    assert.doesNotMatch(h.room().sendError, /빈 곳|보드 위/);
  }
  const web = h.web('web-2', 'https://example.com/mine', '몰래 보는 글');
  h.change({ inputSources: [web] });
  h.document.getElementById('web-2')._xulBrowser = { browsingContext: { originAttributes: { privateBrowsingId: 1 } } };
  await h.say('@지안 @도윤 이것도');
  assert.equal(h.calls.length, before); assert.match(h.room().sendError, /비공개인 카드.+1번째 첨부\(웹페이지\)/);
}));

// ---- (g) the Board's permission, and the Board itself ----

const allowCards = (h, on) => h.commitBoardConsent(h.state.boards.projections['region-1'], 'evidenceRead', on);

test('the permission is taken back in the Board\'s menu: the open composer shows it at once, and a press on what it showed before sends nothing', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, consent: ['evidenceRead'] });
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
  const c = h.composer('@지안 @도윤 정리해 줘'), key = c.view.key;
  assert.equal(c.toggle().getAttribute('aria-pressed'), 'true');
  h.bridge.setDraft('@지안 @도윤 정리해 줘', ROOM);
  allowCards(h, false);
  assert.deepEqual([c.toggle().getAttribute('aria-pressed'), c.all('.egd-board-collab-card').length], ['false', 0], 'drawn again without a letter being typed');
  const sent = await h.bridge.sendMessage({ boardPreviewKey: key });
  assert.deepEqual([sent?.accepted ?? false, h.calls, h.codex.threadDrafts[ROOM]], [false, [], '@지안 @도윤 정리해 줘']);
  assert.equal((await h.bridge.sendMessage({ boardPreviewKey: c.view.key })).accepted, true, h.room().sendError);
  assert.deepEqual(['boardCards', 'boardCardsSource', 'boardCardsBoardId'].filter(name => name in h.lastBody()), []);
  allowCards(h, true);
  assert.equal(c.toggle().getAttribute('aria-pressed'), 'true');
}));

test('the permission taken back while the files are read, or in another window, stops the cards too', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, consent: ['evidenceRead'] });
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
  const file = await h.pick('메모.txt', '전화는 두 시에'), picked = await h.pickedChatFiles.get(file.id);
  let go; h.pickedChatFiles.set(file.id, new Promise(resolve => { go = () => resolve(picked); }));
  h.attach(file);
  const sending = h.say('@지안 @도윤 정리해 줘');
  await settle(2); allowCards(h, false); go();
  assert.deepEqual([(await sending)?.accepted ?? false, h.boardSends(), h.codex.threadDrafts[ROOM]], [false, [], '@지안 @도윤 정리해 줘']);
  // Another window saves it: the answer kept for five seconds runs out, and the key of the old preview fits no more.
  allowCards(h, true); h.change({ inputSources: [] });
  const c = h.composer('@지안 @도윤 정리해 줘'), now = Date.now();
  assert.equal(c.toggle().getAttribute('aria-pressed'), 'true');
  h.saved[BOARD].agenda.consent = undefined;
  t.mock.method(Date, 'now', () => now + 6000);
  const sent = await h.bridge.sendMessage({ boardPreviewKey: c.view.key });
  t.mock.restoreAll();
  assert.deepEqual([sent?.accepted ?? false, h.boardSends()], [false, []]);
}));

test('the bridge is told whose word the cards go on, the Board\'s or the person\'s for this message, and which Board was shown', t => both(BOUND, async () => {
  for (const [consent, press, expected] of [[['evidenceRead'], 0, 'board-consent'], [[], 1, 'one-shot'], [['evidenceRead'], 2, 'board-consent'], [[], 0, undefined], [['evidenceRead'], 1, undefined]]) {
    const h = await desk(t, { bound: true, consent }), said = JSON.stringify([consent, press]);
    h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
    const c = h.composer('@지안 @도윤 정리해 줘');
    for (let i = 0; i < press; i++) c.toggle().click();
    h.bridge.setDraft('@지안 @도윤 정리해 줘', ROOM);
    assert.equal((await h.bridge.sendMessage({ boardPreviewKey: c.view.key })).accepted, true, `${said} ${h.room().sendError}`);
    const body = h.lastBody();
    assert.deepEqual([body.boardCardsSource, body.boardCardsBoardId, 'boardCards' in body], [expected, expected && BOARD, !!expected], said);
    assert.deepEqual(Object.keys(body.expectedBoardDelivery).sort(), ['clientThreadId', 'engine', 'leadProfileId', 'reason', 'recipientEngines', 'recipientIds', 'roster', 'route', 'sharedCardIds', 'version'], 'the ten keys it had');
  }
}));

test('while the Board of a room is being saved no card goes, and a save that failed puts the screen back on the Board the bridge has', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, consent: ['evidenceRead'] });
  h.saved[OTHER_BOARD] = { ...boardBody(['evidenceRead']), agenda: { ...boardBody(['evidenceRead']).agenda, id: OTHER_BOARD, title: '들판' } };
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' }); h.card('memo', 'memo-2', { memo: '글' }, { title: '들판 메모', region: 'region-2' });
  const c = h.composer('@지안 @도윤 정리해 줘'), members = path => path.startsWith('/chat/board/members');
  let answer; const slow = new Promise(resolve => { answer = resolve; });
  h.hooks.fetch = (pathname, body) => (members(pathname) && body ? slow : null);
  const saving = h.bridge.bindBoard(ROOM, OTHER_BOARD);
  await settle();
  c.draw();
  assert.deepEqual([h.room().boundBoardId, c.toggle().disabled, c.view.intent.expectedBoardDelivery.sharedCardIds], [OTHER_BOARD, true, []]);
  answer({ status: 503, body: { error: 'made up' } });
  h.hooks.fetch = null;
  assert.equal(await saving, false);
  await settle(5);
  assert.deepEqual([h.room().boundBoardId, h.w.store.getRoomBoard(ROOM)], [BOARD, BOARD]);
  assert.ok(h.notices.includes(BoardThread.BOARD_BIND_TEXT.saveFailed));
  assert.deepEqual([c.toggle().disabled, c.all('.egd-board-collab-card').map(item => item.children[0].textContent)], [false, ['납기 메모']], 'the Board was read back and the preview follows');
  // Saved: the cards of the new Board are offered.
  assert.equal(await h.bridge.bindBoard(ROOM, OTHER_BOARD), true);
  assert.deepEqual([c.toggle().disabled, c.all('.egd-board-collab-card').map(item => item.children[0].textContent)], [false, ['들판 메모']]);
  // Two in a row, the first one refused: the last one counts.
  let refuse = true;
  h.hooks.fetch = (pathname, body) => { if (!members(pathname) || !body || !refuse) return null; refuse = false; return { status: 503, body: { error: 'made up' } }; };
  const both = [h.bridge.bindBoard(ROOM, null), h.bridge.bindBoard(ROOM, BOARD)];
  assert.deepEqual([await Promise.all(both), h.room().boundBoardId, h.w.store.getRoomBoard(ROOM)], [[false, true], BOARD, BOARD]);
}));

test('the bridge cannot be asked after a failed save: the cards stay at home until it can', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, consent: ['evidenceRead'] });
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
  const c = h.composer('@지안 @도윤 정리해 줘');
  h.hooks.fetch = pathname => (pathname.startsWith('/chat/board/members') ? { status: 503, body: { error: 'made up' } } : null);
  assert.equal(await h.bridge.bindBoard(ROOM, null), false);
  await settle(5); c.draw();
  assert.deepEqual([h.room().boundBoardId, c.toggle().disabled], [BOARD, true]);
  assert.equal((await h.say('@지안 @도윤 정리해 줘')).accepted, true, h.room().sendError);
  assert.equal('boardCards' in h.lastBody(), false);
  h.hooks.fetch = null;
  const later = h.composer('다음 말'), asks = () => h.paths().filter(path => path.includes('/chat/board/members?')).length, before = asks();
  later.draw(); await settle(5);
  assert.deepEqual([asks(), later.toggle().disabled], [before, true], 'not at every letter');
  const now = Date.now(); t.mock.method(Date, 'now', () => now + 6000);
  later.draw(); t.mock.restoreAll(); await settle(5);
  assert.deepEqual([asks(), later.toggle().disabled], [before + 1, false], 'asked again while the person writes on');
}));

test('the bridge has another Board than the one shown: nothing goes, and the room is shown on the Board it is really bound to', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true, consent: ['evidenceRead'] });
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
  const c = h.composer('@지안 @도윤 정리해 줘');
  h.w.store.setRoomBoard({ clientThreadId: ROOM, boardId: OTHER_BOARD, ts: 2 }); // by another window
  h.hooks.fetch = (pathname, body) => (pathname === '/chat/board/send' && body.boardCardsBoardId !== h.w.store.getRoomBoard(ROOM)
    ? { status: 409, body: { accepted: false, requestId: body.requestId, code: 'BOARD_SCOPE_MISMATCH', error: '다른 보드의 카드이거나 함께 볼 수 없는 카드가 포함돼 보내지 않았습니다.' } } : null);
  h.bridge.setDraft('@지안 @도윤 정리해 줘', ROOM);
  const sent = await h.bridge.sendMessage({ boardPreviewKey: c.view.key });
  assert.deepEqual([sent.accepted, sent.status, h.codex.threadDrafts[ROOM], h.room().messages], [false, 'failed', '@지안 @도윤 정리해 줘', []]);
  assert.match(h.room().sendError, /다른 보드의 카드/);
  await settle(5);
  assert.deepEqual([h.room().boundBoardId, c.all('.egd-board-collab-card').length], [OTHER_BOARD, 0]);
}));

test('the switch for one message does not outlive it: another room or another draft puts it back, writing on does not', t => both(BOUND, async () => {
  const h = await desk(t, { bound: true });
  h.card('memo', 'memo-1', { memo: '글' }, { title: '납기 메모' });
  h.codex.threads = [...h.codex.threads, { id: 'talk', type: 'dm', title: '서연', messages: [], inputSources: [], briefingInputs: [] }];
  const c = h.composer(''), pressed = () => c.draw() && c.toggle().getAttribute('aria-pressed'), write = words => { h.bridge.setDraft(words, ROOM); c.write(words); };
  c.toggle().click(); assert.equal(pressed(), 'true');
  for (const words of ['@', '@지안', '@지안 ㅈ', '@지안 정', '@지안 정리해 줘', '@지안 @도윤 정리해 줘', '@지안 @도윤 잘 정리해 줘']) { write(words); assert.equal(pressed(), 'true', words); }
  write('@도윤 배는 언제 떠나나요'); assert.equal(pressed(), 'false', 'other words');
  c.toggle().click(); assert.equal(pressed(), 'true');
  write(''); assert.equal(pressed(), 'false', 'the words were taken away');
  write('@지안 정리해 줘'); c.toggle().click(); assert.equal(pressed(), 'true');
  h.setActiveThread('talk'); h.setActiveThread(ROOM);
  assert.equal(pressed(), 'false', 'back from another room');
  c.toggle().click(); h.setActiveThread(ROOM); assert.equal(pressed(), 'true', 'the same room is no other room');
}));

// ---- (h) news in any order, and answers that are not this message's ----

const leadBefore = async (t, moment) => {
  const h = await desk(t, { lead: 'p-doyun' });
  h.hooks.answered = async pathname => {
    if (pathname !== '/chat/board/send') return;
    h.hooks.answered = null;
    if (moment === 'nothing') return;
    await h.w.answer(h.w.started('p-jian'), '지안: 끝냈습니다.');
    const late = await h.w.next('p-doyun');
    if (moment === 'done') await h.w.answer(late, '도윤: 저도요.');
  };
  const sent = await h.say('@지안 @도윤 정리해 줘');
  await settle();
  assert.equal(sent?.accepted, true, `${moment}: ${h.room().sendError}`);
  if (moment === 'nothing') await h.w.answer(h.w.started('p-jian'), '지안: 끝냈습니다.');
  if (moment !== 'done') await h.w.answer(await h.w.next('p-doyun'), '도윤: 저도요.');
  await settle();
  return h;
};

test('the room\'s own Agent begins, or is done, before the answer of the send is read: the same end as when it is not', t => only(async () => {
  for (const moment of ['nothing', 'started', 'done']) {
    const h = await leadBefore(t, moment);
    assert.deepEqual([h.note(), h.route('p-doyun').status, h.asked().boardMembersOnly, h.asked().status, h.room().engineId], [null, 'started', undefined, 'complete', 'claude'], moment);
    assert.deepEqual(h.said(), [['지안', '지안: 끝냈습니다.'], ['도윤', '도윤: 저도요.']], moment);
    assert.deepEqual(h.states().slice(0, 2), [['지안', '완료'], ['도윤', '완료']], moment);
    assert.equal(Object.values(h.protocol.runs).length, 2, moment);
  }
}));

test('the answer of the send is lost after the room\'s own Agent began: what it says is still shown', t => only(async () => {
  const h = await desk(t, { lead: 'p-doyun' });
  h.hooks.answered = async pathname => {
    if (pathname !== '/chat/board/send') return;
    h.hooks.answered = null;
    await h.w.answer(h.w.started('p-jian'), '지안: 끝냈습니다.');
    await h.w.answer(await h.w.next('p-doyun'), '도윤: 저도요.');
    throw new TypeError('made-up network failure');
  };
  await h.say('@지안 @도윤 정리해 줘');
  await settle();
  assert.deepEqual([h.said(), h.boardSends().length], [[['도윤', '도윤: 저도요.']], 1]);
}));

const forged = (rows, more = {}) => (pathname, body) => (pathname === '/chat/board/send' ? { status: 202, body: { accepted: true, requestId: body.requestId, clientThreadId: ROOM, ...more,
  recipients: rows(body).map(row => ({ label: TEAM[row.profileId]?.label ?? '모르는 이', reason: 'mentioned', clientThreadId: boardMemberThreadId(ROOM, row.profileId), requestId: BoardThread.boardMemberRequestName(body.requestId, row.profileId, PlanSingleApproval.sha256Hex), conversationId: `c-${row.profileId}`, runId: `r-${row.profileId}`, status: 'started', ...row })) } } : null);

test('an answer for one Agent that is of another engine, room, message or Agent is not taken: nobody knows what became of it', t => only(async () => {
  const wrong = [['another engine', { engineId: 'antigravity' }], ['no engine named', { engineId: undefined }], ['another message', { engineId: 'claude', requestId: 'made-up~00000000000000aa' }], ['another room', { engineId: 'claude', clientThreadId: 'room-of-others' }]];
  for (const [said, row] of wrong) {
    const h = await desk(t);
    h.hooks.fetch = forged(() => [{ profileId: 'p-doyun', ...row }]);
    const sent = await h.say('@도윤 정리해 줘');
    assert.deepEqual([sent.accepted, sent.status, Object.keys(h.protocol.runs), h.note()?.startsWith('접수 미확인: 도윤'), h.route('p-doyun').status, h.room().boardSubmitNotice.unknown], [false, 'unconfirmed', [], true, 'unknown', true], said);
  }
  // One of two is right: it is taken, the other is not. An Agent that was not called, or the same one twice, is no answer either.
  const h = await desk(t);
  h.hooks.fetch = forged(body => [{ profileId: 'p-jian', engineId: 'codex' }, { profileId: 'p-doyun', engineId: 'antigravity', requestId: `${body.requestId}~00000000000000bb` }, { profileId: 'p-stranger', engineId: 'codex', requestId: `${body.requestId}~00000000000000cc` }]);
  const sent = await h.say('@지안 @도윤 정리해 줘');
  assert.deepEqual([sent.accepted, Object.values(h.protocol.runs).map(run => run.board.profileId), h.route('p-stranger')], [true, ['p-jian'], null]);
  assert.match(h.note(), /^접수: 지안 · 접수 미확인: 도윤 · 같은 요청을 다시 보내기 전에/);
  const twice = await desk(t);
  twice.hooks.fetch = forged(body => [{ profileId: 'p-jian', engineId: 'codex', requestId: `${body.requestId}~00000000000000aa` }, { profileId: 'p-doyun', engineId: 'claude', requestId: `${body.requestId}~00000000000000aa` }]);
  await twice.say('@지안 @도윤 정리해 줘');
  assert.deepEqual(Object.keys(twice.protocol.runs), [], 'one request cannot be the work of two');
  // The whole answer is another room's or another message's.
  for (const more of [{ clientThreadId: 'room-of-others' }, { requestId: 'made-up' }]) {
    const other = await desk(t);
    other.hooks.fetch = forged(() => [{ profileId: 'p-jian', engineId: 'codex' }], more);
    const got = await other.say('@지안 정리해 줘');
    assert.deepEqual([got.accepted, got.status, Object.keys(other.protocol.runs)], [false, 'unconfirmed', []], JSON.stringify(more));
  }
}));

test('an answer that names the conversation of another room, or the request of another Agent, in the bridge\'s own form is not taken', t => only(async () => {
  // What the bridge itself answers with is what is looked for here.
  const real = await desk(t);
  let answer = null; real.hooks.answered = (pathname, body) => { if (pathname === '/chat/board/send') answer = body; };
  await real.say('@지안 @도윤 @서연 정리해 줘');
  const name = (body, profileId) => BoardThread.boardMemberRequestName(body.requestId, profileId, PlanSingleApproval.sha256Hex);
  assert.deepEqual(answer.recipients.map(row => [row.clientThreadId, row.requestId]), ['p-jian', 'p-doyun', 'p-seoyeon'].map(id => [boardMemberThreadId(ROOM, id), name(answer, id)]));
  assert.deepEqual(answer.recipients.map(row => row.clientThreadId), ['p-jian', 'p-doyun', 'p-seoyeon'].map(id => BoardThread.boardMemberThreadName(ROOM, id, PlanSingleApproval.sha256Hex)));
  const own = (body, profileId, engineId, more = {}) => ({ profileId, engineId, clientThreadId: boardMemberThreadId(ROOM, profileId), requestId: name(body, profileId), ...more });
  const wrong = [
    ['another room', () => ({ clientThreadId: boardMemberThreadId('room-of-others', 'p-doyun') })],
    ['another Agent of the room', () => ({ clientThreadId: boardMemberThreadId(ROOM, 'p-seoyeon') })],
    ['a malformed short member id', () => ({ clientThreadId: 'board-member:short' })],
    ['the request of another Agent', body => ({ requestId: name(body, 'p-seoyeon') })],
    ['the request of an Agent that was called too', body => ({ requestId: name(body, 'p-jian'), clientThreadId: 'board-member:made-up' })],
  ];
  for (const [said, more] of wrong) for (const status of ['started', 'deferred']) {
    const h = await desk(t);
    h.hooks.fetch = forged(body => [own(body, 'p-doyun', 'claude', { status, ...(status === 'deferred' && { code: 'BOARD_PEER_TURN_WAIT' }), ...more(body) })]);
    // The other Agent called: not in the answer, so its state is not known either.
    const sent = await h.say('@지안 @도윤 정리해 줘');
    assert.deepEqual([sent.accepted, sent.status, Object.keys(h.protocol.runs), h.route('p-doyun').status], [false, 'unconfirmed', [], 'unknown'], `${said} ${status}`);
    assert.match(h.note(), /^접수 미확인: 지안, 도윤/, `${said} ${status}`);
  }
  // Beside a right one, only the wrong one is left; one conversation cannot be the work of two.
  const h = await desk(t);
  h.hooks.fetch = forged(body => [own(body, 'p-jian', 'codex'), own(body, 'p-doyun', 'claude', { clientThreadId: boardMemberThreadId('room-of-others', 'p-doyun') })]);
  assert.equal((await h.say('@지안 @도윤 정리해 줘')).accepted, true);
  assert.deepEqual([Object.values(h.protocol.runs).map(run => run.board.profileId), h.route('p-doyun').status], [['p-jian'], 'unknown']);
  assert.match(h.note(), /^접수: 지안 · 접수 미확인: 도윤/);
  const twice = await desk(t);
  twice.hooks.fetch = forged(body => [own(body, 'p-jian', 'codex', { clientThreadId: 'board-member:made-up' }), own(body, 'p-doyun', 'claude', { clientThreadId: 'board-member:made-up' })]);
  await twice.say('@지안 @도윤 정리해 줘');
  assert.deepEqual(Object.keys(twice.protocol.runs), []);
}));

test('a turn that begins later in the conversation of another room is not taken; the one it waits for still is', t => only(async () => {
  const h = await desk(t);
  await h.say('@지안 @도윤 정리해 줘');
  const route = h.route('p-doyun'), before = h.room(), runs = Object.keys(h.protocol.runs);
  for (const bogusThreadId of [boardMemberThreadId('room-of-others', 'p-doyun'), 'board-member:short']) {
    h.handleEvent({ v: 2, type: 'chat.event', streamId: 'made-up', seq: 1, event: 'run.started', engineId: 'claude', requestId: route.requestId, clientThreadId: bogusThreadId, conversationId: 'c-9', runId: 'r-9',
      details: { board: { profileId: 'p-doyun', label: '도윤', reason: 'mentioned', roomClientThreadId: ROOM } } });
    assert.deepEqual([Object.keys(h.protocol.runs), h.room() === before], [runs, true], bogusThreadId);
  }
  await h.w.answer(h.w.started('p-jian'), '지안: 네'); await h.w.answer(await h.w.next('p-doyun'), '도윤: 네');
  assert.deepEqual([h.said(), h.note()], [[['지안', '지안: 네'], ['도윤', '도윤: 네']], null]);
}));

test('a turn that begins later on another engine than the one asked for is not taken, a member\'s or the room\'s own Agent\'s', t => only(async () => {
  for (const lead of [null, 'p-doyun']) {
    const h = await desk(t, { lead });
    await h.say('@지안 @도윤 정리해 줘');
    const route = h.route('p-doyun'), before = h.room(), runs = Object.keys(h.protocol.runs);
    const base = { v: 2, type: 'chat.event', streamId: 'made-up', engineId: 'antigravity', requestId: route.requestId, clientThreadId: lead ? ROOM : 'board-member:made-up', conversationId: 'c-9', runId: 'r-9' };
    const board = { profileId: 'p-doyun', label: '도윤', reason: 'mentioned', roomClientThreadId: ROOM };
    h.handleEvent({ ...base, seq: 1, event: 'run.started', details: { board } });
    h.handleEvent({ ...base, seq: 2, event: 'message.started', details: { messageId: 'm-9' } });
    h.handleEvent({ ...base, seq: 3, event: 'message.completed', details: { messageId: 'm-9', text: '엉뚱한 답' } });
    assert.deepEqual([Object.keys(h.protocol.runs), h.room().engineId, h.room().conversationId ?? null, h.route('p-doyun'), h.note()], [runs, 'codex', null, route, '접수: 지안 · 보류: 도윤'], String(lead));
    assert.equal(h.room(), before, String(lead));
    if (lead) { // the right engine, but another Agent's name on the room's own work
      h.handleEvent({ ...base, seq: 4, engineId: 'claude', event: 'run.started', details: { board: { ...board, profileId: 'p-seoyeon' } } });
      assert.deepEqual([Object.keys(h.protocol.runs), h.room().engineId], [runs, 'codex']);
    }
    // The real one is still taken.
    await h.w.answer(h.w.started('p-jian'), '지안: 네');
    await h.w.answer(await h.w.next('p-doyun'), '도윤: 네');
    assert.deepEqual([h.said(), h.note(), h.room().engineId], [[['지안', '지안: 네'], ['도윤', '도윤: 네']], null, lead ? 'claude' : 'codex'], String(lead));
  }
}));

test('it is not known whether a waiting Agent took the message: the line says so with the way to look, as when the first one\'s is not known', t => only(async () => {
  const h = await desk(t);
  await h.say('@지안 @도윤 정리해 줘');
  const row = { profileId: 'p-doyun', label: '도윤', requestId: h.route('p-doyun').requestId, engineId: 'claude' };
  const tell = more => h.handleEvent({ type: 'chat.event', event: 'board.route.updated', clientThreadId: ROOM, requestId: h.asked().requestId, details: { roomClientThreadId: ROOM, requestId: h.asked().requestId, recipients: [{ ...row, ...more }] } });
  tell({ status: 'failed', code: 'CLAUDE_CONNECTION_LOST', dispatchStatus: 'unknown', resumeRequired: true });
  assert.match(h.note(), /^접수: 지안 · 접수 미확인: 도윤 · 같은 요청을 다시 보내기 전에 활동 기록을 확인하세요\.$/);
  assert.deepEqual([h.room().boardSubmitNotice.unknown, h.states()[1], h.route('p-doyun').status, h.route('p-doyun').dispatchStatus, h.route('p-doyun').resumeRequired], [true, ['도윤', '접수 미확인'], 'unknown', 'unknown', true]);
  tell({ status: 'deferred', code: 'BOARD_PEER_TURN_WAIT' }); // an older word for it does not put it back in the line
  assert.equal(h.route('p-doyun').status, 'unknown');
  tell({ status: 'failed', code: 'CLAUDE_NOT_READY' });
  assert.deepEqual([h.route('p-doyun').status, h.room().boardSubmitNotice.unknown, 'dispatchStatus' in h.route('p-doyun')], ['failed', false, false]);
  // The button beside the line is drawn by that one word.
  assert.match(source, /activeThread\.boardSubmitNotice\.unknown \? el\('button', \{[^}]+data: \{ testid: 'board-chat-check-status'/);
}));

test('several things refused for several reasons: each reason stands with its own names, in the line, in the news and when all of it is stopped', t => only(async () => {
  const denied = [{ label: '단가.txt', code: 'BOARD_ATTACHMENT_ACCESS_DENIED' }, { label: '기사', code: 'BOARD_ATTACHMENT_CEILING_DENIED' }, { label: '원가.txt', code: 'BOARD_ATTACHMENT_ACCESS_DENIED' }, { label: '표', code: 'MADE_UP_CODE' }];
  const words = '이 Agent에게 맡기지 않은 프로젝트 파일이 포함돼 보내지 않았습니다: 단가.txt, 원가.txt / 이 Agent의 도구 제한 때문에 첨부한 자료를 볼 수 없어 보내지 않았습니다: 기사 / 이 자료를 보낼 수 없어요: 표';
  const h = await desk(t);
  h.hooks.fetch = forged(body => [{ profileId: 'p-jian', engineId: 'codex' }, { profileId: 'p-doyun', engineId: 'claude', status: 'failed', requestId: `${body.requestId}~00000000000000bb`, code: 'BOARD_ATTACHMENT_ACCESS_DENIED', deniedAttachments: denied }]);
  await h.say('@지안 @도윤 읽어 줘');
  assert.equal(h.note(), `접수: 지안 · 거절: 도윤 (${words})`);
  const all = await desk(t);
  all.hooks.fetch = (pathname, body) => ({ status: 409, body: { accepted: false, requestId: body.requestId, code: 'BOARD_ATTACHMENT_ACCESS_DENIED', error: 'internal words', deniedAttachments: denied } });
  await all.say('@지안 @도윤 읽어 줘');
  assert.equal(all.room().sendError, words);
  // A name the bridge let through with a secret or with marks that turn a line around is cleaned here as well.
  const raw = await desk(t);
  raw.hooks.fetch = (pathname, body) => ({ status: 409, body: { accepted: false, requestId: body.requestId, code: 'MADE_UP_CODE', error: 'internal words', deniedAttachments: [{ label: `sk-proj-${'a1'.repeat(12)}\u202efdp.txt`, code: 'MADE_UP_CODE' }] } });
  await raw.say('@지안 @도윤 읽어 줘');
  assert.match(raw.room().sendError, /^이 자료를 보낼 수 없어요: /);
  assert.doesNotMatch(raw.room().sendError, /a1a1a1|\u202e|internal|MADE_UP/);
}));

// ---- names, faces, forms ----

test('the @ list, the faces over the talk and the Agent form say which engine answers', t => only(async () => {
  const h = await desk(t, { engineId: 'claude', capabilities: ['send', 'stream'] });
  const input = h.document.createElement('textarea'), { menu } = h.mountComposerMention(h.document.body.appendChild(input), h.room(), {});
  input.value = '@'; input.setSelectionRange(1, 1); input.focus(); input.fire('input');
  assert.deepEqual(menu.children.map(option => [option.children[0].textContent, /Codex|Claude|Antigravity/.exec(option.children[1].textContent)?.[0]]), [['@지안', 'Codex'], ['@도윤', 'Claude'], ['@서연', 'Antigravity']]);
  const chips = room => new Function('ThreadMembers', 'activeThread', 'codexProfileCatalog', 'codexRuns', 'memberRoomProfile', 'activeEngine', 'codex', 'SELF_MEMBER', 'el', 'codexMessageAvatarFace', 'deskIcon', 'state', [
    between('          const memberView = ThreadMembers.memberChipViews(activeThread, {', '          const focusMemberControl = '), between('          const memberFace = (avatar, name, className) => {', '          const memberMenuPlacement = '),
    'const made = []; for (const chipView of memberView.chips) {', between('            const member = chipView.name;', '            if (canManageMember) {'), 'made.push(chip); } return made;'].join('\n'))(ThreadMembers, room, h.scope.codexProfileCatalog, () => [], null, { engineId: 'claude', ready: true }, h.codex, '나', h.el, h.scope.codexMessageAvatarFace, () => null, h.state);
  const engines = () => chips(h.room()).map(chip => chip.querySelector('.egd-codex-thread-member-engine')).map(node => (node ? [node.dataset.engine, node.textContent] : null));
  assert.deepEqual(engines().slice(0, 4), [null, ['codex', 'Codex'], ['claude', 'Claude'], ['antigravity', 'Antigravity']]);
  h.codex.boardMultiCollabUi = false;
  assert.deepEqual(engines().filter(Boolean), []);
}));

test('an Agent can be set to Antigravity where that engine is listed; it has no account to choose, and off there is no such choice', () => {
  const editor = (codex, form) => {
    const document = page(), agents = { busy: false }, state = { codex: { engines: ['codex', 'claude', 'antigravity'].map(id => ({ id, status: 'ready', models: [{ id: `${id}-model`, displayName: `${id} 모델` }], profiles: [{ id: `${id}-default`, status: 'available', active: true, auth: { status: 'signedIn' } }] })), authStatus: AUTH, connected: true, ...codex } };
    const el = (tag, props = {}, ...children) => { const node = document.createElement(tag); for (const [key, value] of Object.entries(props || {})) { if (value == null) continue; if (key === 'class') node.className = value; else if (key === 'data') Object.assign(node.dataset, value); else if (key.startsWith('on')) node[key] = value; else node.setAttribute(key, value); } for (const child of children) if (child) node.append(child); return node; };
    const { mount, refresh } = new Function('state', 'ChatState', 'el', 'agents', 'document', 'fieldId', 'form', 'field', `${between('    const agentModelContext = () => ({', '    const renderAgentForm = () => {')}\nreturn { mount: renderAgentModelEditor(form, field), refresh: () => refreshAgentModelEditor() };`)(state, ChatState, el, agents, document, key => `f-${key}`, form, (key, label, control) => el('div', { data: { field: key } }, control));
    document.body.append(mount);
    return { codex: state.codex, refresh, options: () => mount.querySelectorAll('[data-testid="settings-agent-engine-option"]').map(node => node.dataset.engine), press: id => mount.querySelectorAll('[data-testid="settings-agent-engine-option"]').find(node => node.dataset.engine === id).click(), pick: name => mount.querySelector(`[data-testid="settings-agent-${name}"]`), text: () => mount.textContent };
  };
  const form = { model: null }, on = editor({ boardMultiCollabUi: true }, form);
  assert.deepEqual(on.options(), ['none', 'codex', 'claude', 'antigravity']);
  on.press('antigravity');
  assert.deepEqual([form.model, on.pick('engineProfileId'), on.pick('effort'), !!on.pick('modelId')], [{ engine: 'antigravity', modelId: null, effort: null }, null, null, true]);
  assert.match(on.text(), /Antigravity/);
  on.press('claude'); assert.ok(on.pick('engineProfileId'));
  assert.deepEqual(editor({ boardMultiCollabUi: true, engines: [] }, { model: null }).options(), ['none', 'codex', 'claude'], 'an engine this computer does not have is not offered');
  assert.deepEqual(editor({ boardMultiCollabUi: true, engines: [] }, { model: { engine: 'antigravity', modelId: null, effort: null } }).options().at(-1), 'antigravity', 'one that was saved stays shown');
  // The form that is open follows the switch and the list of engines, also while no engine is chosen in it.
  const open = editor({}, { model: null }), engines = open.codex.engines, seen = [];
  for (const fields of [{ boardMultiCollabUi: true }, { engines: engines.slice(0, 2) }, { engines }, { boardMultiCollabUi: false }]) { Object.assign(open.codex, fields); open.refresh(); seen.push(open.options().includes('antigravity')); }
  assert.deepEqual(seen, [true, false, true, false]);
  // The settings window asks it to when either of them changed.
  const watched = new Function('codex', 'auth', 'catalog', `${between("      const signature = JSON.stringify([codex.connected, codex.bridgeFailures,", '      if (codex.connected && localQuotas.offline')} return signature;`);
  assert.equal(new Set([{}, { boardMultiCollabUi: true }, { boardMultiCollabUi: true, engines: [] }].map(codex => watched(codex, {}, null))).size, 3);
  const off = editor({}, { model: { engine: 'antigravity', modelId: null, effort: null } });
  assert.deepEqual([off.options(), off.pick('modelId')], [['none', 'codex', 'claude'], null]);
});

// ---- the look ----

test('the look: one block of its own after every other, only in the approved look, with the approved colours, and readable in both', () => {
  const END = '/* EGD-DESIGN-V9-MULTIMODALDOCS-END */\n', BEGIN = '\n/* EGD-DESIGN-V9-BOARDMULTICOLLAB-BEGIN */\n', CLOSE = '\n/* EGD-DESIGN-V9-BOARDMULTICOLLAB-END */\n';
  const at = css.indexOf(END) + END.length, begin = css.indexOf(BEGIN), close = css.indexOf(CLOSE);
  assert.ok(at > END.length && begin === at && close > begin, 'right after the block before it');
  assert.match(css.slice(close + CLOSE.length), /^(?:\n\/\* (EGD-DESIGN-V9-\w+(?:-\w+)*)-BEGIN \*\/\n[\s\S]*?\n\/\* \1-END \*\/\n)*\n\/\* ==== EGD-DESIGN-VIRTUAL-END ==== \*\/\s*$/, 'and only named blocks before the end');
  const block = css.slice(begin, close), rules = readCssRules(block);
  assert.ok(rules.length > 5);
  for (const rule of rules) for (const selector of rule.selectors) assert.match(selector, /^:root\.egd-design-virtual (?:button)?(?::is\()?\.egd-(?:board-collab|codex-thread-member-engine)/);
  assert.doesNotMatch(block, /:has\(|!important|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\u2014|\u2013/i);
  for (const [, name] of block.matchAll(/var\((--[\w-]+)/g)) assert.ok(css.slice(0, begin).includes(`${name}:`), `${name} is one of the approved`);
  for (const name of ['egd-board-collab', 'egd-board-collab-member', 'egd-board-collab-engine', 'egd-board-collab-cards-toggle', 'egd-board-collab-card', 'egd-board-collab-card-state', 'egd-board-collab-note', 'egd-codex-thread-member-engine']) assert.ok(block.includes(`.${name}`), name);
  assert.ok(!css.slice(0, begin).includes('egd-board-collab'), 'nothing of it stands anywhere else');
  // Every word on what it stands on: the note, a name's own ground and the switch that is on.
  const well = readCssRules(css).filter(rule => !rule.media.length && rule.selectors.includes(':root.egd-design-virtual')).flatMap(rule => rule.declarations).filter(([name]) => name === '--egdv-well');
  for (const scheme of ['light', 'dark']) {
    const props = { ...readRootProperties(css, { scheme }), ...Object.fromEntries(well) }, colour = name => resolveColor(`var(${name})`, props);
    for (const [words, ground] of [['--egd-on-surface', '--egd-window-alt'], ['--egd-on-surface-variant', '--egd-window-alt'], ['--egd-on-surface', '--egdv-well'], ['--egd-on-surface', '--egd-primary-container'], ['--egd-on-surface-variant', '--egd-surface-elevated']]) {
      assert.ok(contrastRatio(colour(words), colour(ground)) >= 4.5, `${scheme}: ${words} on ${ground}`);
    }
  }
});
