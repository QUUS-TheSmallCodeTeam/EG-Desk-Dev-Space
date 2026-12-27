// A connected browser loses its page on removal, including removal by appendChild.
// Run the actual card, close, workflow and pool code with only the window services stubbed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as BrowserGrant from '../overlay/resources/EGDeskBrowserGrant.sys.mjs';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as Pool from '../overlay/resources/EGDeskBrowserRuntimePool.sys.mjs';
import * as CardSleep from '../overlay/resources/EGDeskCardSleep.sys.mjs';
import * as BrowserChrome from '../overlay/resources/EGDeskBrowserChrome.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { createAwaitGateRouter, describeOpenBrowserAwaits } from '../helper/egdesk-await-router.mjs';
import { openTaskGraph } from '../helper/egdesk-task-graph.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const js = read('../overlay/JS/eg-desk-surface.uc.js');
const css = read('../overlay/CSS/eg-desk-surface.uc.css');
const helper = read('./egdesk-side-dock-focus-stage.test.mjs');
const miniDOM = new Function(helper.slice(helper.indexOf('function miniDOM()'), helper.indexOf('\ntest(')) + '\nreturn miniDOM')();
const between = (a, b) => {
  const start = js.indexOf(a), end = js.indexOf(b, start);
  assert.ok(start >= 0 && end > start, a);
  return js.slice(start, end);
};
const fn = name => between('  function ' + name + '(', '\n  }') + '\n  }\n';
const noop = () => {};
const origin = 'https://login.example';
const row = { graphId: 'g', taskId: 't', gateId: 'login', cardId: 'egd-browser-card-1', origin, pathPrefix: '/callback', expiresAt: null };
const graphOf = gate => ({ graphId: 'g', activated: true, tasks: [{ taskId: 't', status: 'queued', gates: [{ kind: 'oauth', status: 'waiting', ...gate }] }] });
const inspect = Symbol.for('nodejs.util.inspect.custom');
const words = n => [n.textContent, ...n.children.map(words)].join('');
const count = (node, type) => node.listeners.get(type)?.size || 0;

function world() {
  const { doc: document, canvas, el: make } = miniDOM();
  const Node = canvas.constructor, root = document.documentElement;
  Object.assign(Node.prototype, {
    [inspect]() { return '<' + this.tagName + '#' + this.id + '>'; },
    append(...nodes) { for (const n of nodes) this.appendChild(n); },
    prepend(n) { this.insertBefore(n, this.children[0]); },
    contains(n) { return n === this || !!n?.parentNode && this.contains(n.parentNode); },
    closest(selector) { return selector.split(', ').some(s => this.classList.contains(s.slice(1))) ? this : this.parentNode?.closest(selector); },
    getBoundingClientRect() { return { x: 24, y: 30, left: 24, top: 540, width: 360, height: 120, right: 384, bottom: 660 }; },
    insertBefore(n, ref) { n.parentNode?.removeChild(n); n.parentNode = this; this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, n); },
    hasAttribute(k) { return this.attrs.has(k); },
    toggleAttribute(k, on) { if (on) this.setAttribute(k, ''); else this.removeAttribute(k); },
    clientWidth: 0, clientHeight: 0,
  });
  document[inspect] = () => '<document>';
  document.querySelectorAll = s => s === '#egd-canvas-layer > .egd-canvas-card' ? canvas.querySelectorAll('.egd-canvas-card') : root.querySelectorAll(s);
  document.querySelector = s => document.querySelectorAll(s)[0] || null;
  const byId = id => document.getElementById(id);
  const byTest = id => root.querySelector('[data-testid="' + id + '"]');
  const el = (tag, props, ...kids) => {
    const n = make(tag, props, ...kids);
    if (typeof props?.style === 'string') n.style.cssText = props.style;
    return n;
  };
  const window = el('window'), dock = el('div', { id: 'egd-dock' });
  root.append(dock, el('div', { id: 'egd-canvas-viewport' }));
  const observers = new Set(), timers = new Set(), progress = new Set(), downloads = [], views = new Set();
  const notices = [], sent = [], revoked = [], log = { made: 0, reload: 0, keep: 0, skipped: 0, opened: 0, imported: 0, before: 0 };
  Object.assign(log, { activations: [], focus: [], reveals: 0, now: Date.now() });
  const granted = new Map(), runs = new Map(), cancelled = new Map();
  const schedule = cb => { timers.add(cb); return cb; };
  const cancel = cb => timers.delete(cb);
  Object.assign(window, { innerWidth: 900, innerHeight: 700, crypto: { randomUUID: () => 'test-graph' }, setTimeout: schedule, clearTimeout: cancel,
    DownloadsCommon: { getData: () => ({ _downloads: downloads, addView: v => views.add(v), removeView: v => views.delete(v) }) },
    BrowsingContext: { get: id => ({ top: [...browsers].find(b => b.browsingContext?.id === id)?.browsingContext }) } });
  const obs = { addObserver(cb, topic) { assert.equal(topic, 'quit-application-granted'); observers.add(cb); }, removeObserver: cb => observers.delete(cb) };
  const browsers = new Set();
  const remove = Node.prototype.removeChild;
  Node.prototype.removeChild = function (n) {
    for (const b of browsers) if (b.isConnected && n.contains(b)) { b.browsingContext = null; log.reload++; }
    return remove.call(this, n);
  };
  Node.prototype.moveBefore = function (n, ref) {
    if (!this.isConnected || !n.isConnected || log.fail === 'throw') throw new Error('HierarchyRequestError');
    const siblings = n.parentNode.children;
    siblings.splice(siblings.indexOf(n), 1);
    n.parentNode = null;
    this.insertBefore(n, ref);
    if (log.fail === 'changed') { n.browsingContext = { id: -1 }; log.fail = null; }
  };
  document.createXULElement = tag => {
    const b = el(tag);
    if (tag !== 'browser') return b;
    browsers.add(b);
    const listeners = new Set();
    Object.assign(b, { localName: tag, browsingContext: { id: ++log.made, originAttributes: { privateBrowsingId: 0, userContextId: 0 } },
      renderLayers: true, docShellIsActive: true, contentTitle: 'Page', currentURI: { spec: origin },
      webProgress: { addProgressListener(l) { listeners.add(l); progress.add(l); }, removeProgressListener(l) { listeners.delete(l); progress.delete(l); } },
      visit(spec) { b.currentURI.spec = spec; for (const l of [...listeners]) l.onLocationChange({}, null, { spec }); },
      loaded() { for (const l of [...listeners]) l.onStateChange({}, null, 3); } });
    b.browsingContext.currentWindowGlobal = {};
    return b;
  };
  const state = { sourceRefs: { defaultProfileId: 'profile' }, codex: { connected: true, threads: [], taskBoard: { graphs: [] } }, codexBridge: {
    reportBrowserLocation: (...a) => sent.push(['location', ...a]), reportBrowserLoaded: (...a) => sent.push(['loaded', ...a]),
    reportBrowserPopupClosed: (...a) => sent.push(['popup', ...a]),
  } };
  const shell = options => {
    log.activations.push(options.activate);
    const card = el('div', { id: options.id, class: 'egd-canvas-card egd-browser-card' }), cleanup = [];
    const slots = Object.fromEntries(['header', 'toolbar', 'topbar', 'content', 'identity', 'progress'].map(k => [k, el('div')]));
    card.append(slots.header, slots.content);
    slots.header.append(slots.topbar, slots.toolbar, slots.identity);
    canvas.append(card);
    card._sourceRef = options.sourceRef;
    Object.assign(card.style, options.style);
    card._cleanup = () => { for (const f of cleanup.splice(0).reverse()) f(); };
    return card._deskWindowShell = { root: card, slots, onResize: noop, registerCleanup: f => cleanup.push(f),
      requestClose: () => api.closeCanvasCard(card), isCollapsed: () => card.classList.contains('egd-card-collapsed'),
      setCollapsed: on => card.classList.toggle('egd-card-collapsed', on), focus: () => card.focus() };
  };
  const stub = () => ({ dispose: noop, invalidate: noop });
  const deps = {
    Date: class extends Date { static now() { return log.now; } },
    window, document, state, el, servicesRef: () => ({ obs, appinfo: {} }), CardSleep, ChatState, SurfaceState, BrowserChrome,
    ChromeUtils: { generateQI: () => noop, importESModule(path) {
      if (path.endsWith('EGDeskBrowserRuntimePool.sys.mjs')) {
        log.imported++;
        return { ...Pool, createBrowserRuntimePool: opts => Pool.createBrowserRuntimePool({ ...opts, schedule, cancel }) };
      }
      return { registerBrowserActionAuthorizer: () => noop, PrivateBrowsingUtils: { isWindowPrivate: () => false } };
    } },
    Ci: { nsIWebProgress: { NOTIFY_LOCATION: 1, NOTIFY_STATE_WINDOW: 2 }, nsIWebProgressListener: { STATE_STOP: 1, STATE_IS_WINDOW: 2 } },
    TAG: '', console: { warn: noop, error: noop }, boardNotice: msg => notices.push(msg), cardSleeper: null, cardSleepFrames: new Map(),
    resolveFloatingMenuPlacement: () => ({ left: 0, top: 0 }), browserToolGrantFor: () => null,
    browserToolAuthorityEpoch: 1, browserToolRoomKeyFor: () => 'account', browserToolAuthorizePhysicalAction: noop,
    BrowserGrant, browserToolThreadSites: new Map(), browserToolSiteForHost: () => null, browserCardState: card => card._browserState,
    emit: noop, update: noop, ForgetQueue: () => ({ enqueue: () => log.accepted }),
    syncDeskWindowBoardMetadata: noop, isCardFullscreen: () => false, markAgendaDirty: noop, unregisterSourceRefCard: noop, syncOntologyPresentationState: noop,
    reopenKeep: () => log.keep++, reopenSpawnUndone: () => log.skipped++, getCodexThreadById: (c, id) => c.threads.find(t => t.id === id), signinGuardOn: () => false,
    focusCanvasCard: c => { log.focus.push(state.browserBackgroundPool?.hasCardId(c.id) === true); c.focus(); },
    revealOpenCanvasCard: noop, revealPlacedCanvasCard: () => log.reveals++, setActiveEntity: noop,
    openUrlInBrowserCard: (_url, options) => { log.opened++; log.openMode = options.openMode; }, dismissTransientDeskPopovers: noop, buildCodexVerificationUrl: a => a.authUrl,
    browserToolThreadGrants: granted, browserToolRunBindings: runs, browserToolCancelledRuns: cancelled, browserToolStoppedRuns: new Set(),
    browserToolUserSelections: new Map(), browserToolPendingBindings: new Map(), browserToolGrantKey: (id, card) => id + card,
    revokeBrowserToolCard: id => revoked.push(id), browserToolActivityEnd: noop, browserToolTiming: noop, browserToolFixtureIdentity: () => null,
    spawnDeskWindowShell: shell, resolveBesideOpenerPlacement: () => ({}), resolveCanvasCardPlacement: () => ({}), persistentEntityGeometry: () => ({ x: 24, y: 30, width: 500, height: 400 }),
    browserSourceRef: (uri, fields) => ({ ...fields, uri }), browserSecurityKind: () => 'secure', browserVisibleAddress: x => x,
    normalizeOpenMode: x => x, normalizeBrowserNavigationUri: x => x, browserDisplayHost: () => 'login.example', bindCardSourceRef: noop,
    browserSecurityGlyph: () => el('i'), deskIcon: () => el('i'), ensureBrowserAgentActor: () => true, createBrowserAgentProjection: stub,
    browserToolProjectionCurrent: noop, cardLeaseFlagOn: () => false, guardCardForTools: noop,
    createBrowserPresentationCache: stub, closeBrowserCookieImportForCard: noop, BrowserToolbarFocus: { setItemDisabled: noop, bindToolbar: noop },
    guardUnsavedBrowserPage: c => Object.defineProperty(c, '_beforeClose', { get() { log.before++; return null; } }),
    EGDESK_START_URI: 'about:blank', CARD_LOGICAL_W: 1440, CARD_LOGICAL_H: 900,
  };
  const body = ['let cardSeq = 0, cardZ = 0;',
    between('  const REOPEN_TEXT = ', '  const reopenLook = '), fn('reopenNameChip'), fn('reopenBlocked'), fn('reopenClearChip'),
    between('// EGD-BROWSER-BG-LIVE-BEGIN', '// EGD-BROWSER-BG-LIVE-END'),
    between('  async function clearCanvasEntitiesForRestore()', '  function restoreCardFromState('),
    ...['retargetRestoredEntityId', 'chatInputSourceForView', 'getBrowserCardById', 'ensureCodexAuthBrowserCard', 'closeCanvasCard', 'spawnBrowserCard', 'browserToolGrantHolds',
      'chatInputSources', 'recordingMaskFrames', 'collectLiveDeskTopographyState', 'revokeBrowserToolGrants',
      'browserToolDialog', 'browserToolSameNativeBrowser', 'createBrowserToolDialogObserver', 'createChatTaskAnswers'].map(fn),
    'const epochScope = ChatState.createChatEpochScope(), taskAnswers = createChatTaskAnswers(() => state.codex, epochScope);',
    'function graphReader(fetchJson, browserWorkflow) { const taskStateReads = new Map();',
    between('    const readTaskGraph = (graphId) => {', '    const taskGraphFrame = '),
    'return readTaskGraph; }',
    // Exercise the real stream, task and account paths without a live bridge.
    `function accountBridge(fetchJson) {
      const protocol = state.codex.chatProtocol = ChatState.createChatProtocolState();
      let taskAnswers, source = null, streamReady = true, activityPanelComposing = false, activityPanelDeferred = false;
      let browserToolFixtureLastAction = null;
      const userInputDrafts = new Map(), userInputSaid = new Map(), refreshing = new Map(), forkingThreads = new Set();
      const browserToolFixtureAuthorizationByCard = new Map(), browserToolActionLeases = new Map(), resumedNativeBindings = new Set();
      const clearBrowserToolTransport = () => {}, forgetContextSuggestions = () => {}, normalizeThreads = () => {};
      const chatBindingNonce = () => 'binding', scheduleReconnect = () => {}, closeAnswerBriefing = () => {};`,
    between('    const update = (patch) => {', '    const findThreadIndexById'),
    between('    const resetThreadConversations = () => {', '    let procedureUiState = null;'),
    between('    // BRW-04: Browser card locations for workflow gates', '    // A plan gets its approval card;'),
    `return Object.assign(state.codexBridge, { update, readTaskGraph, reporter: () => browserWorkflow,
      sync: () => syncBrowserBackgroundAwaits(fetchJson, browserWorkflow),
      ready: () => browserBackgroundAwaitsReady(fetchJson, browserWorkflow),
      frame(graph) { browserWorkflow.graph(graph); taskGraphFrame(graph); },`,
    between('      reportBrowserLocation(cardId, url, options = {}) {', '      // A top-level load finished,'),
    between('      async continueTaskGate(', '      // An approval a task asked for:'),
    between('      async signOut() {', "      // '다시 시도' after a network failure:"),
    '}); }',
    between('  async function browserToolDispatchOnce(', '  function browserToolDispatch('),
    'return { accountBridge, showReopen(session) { reopenSession = session; reopenNameChip(session); }, graphReader, epochScope, taskAnswers, ready(fetchJson, reporter) { return browserBackgroundAwaitsReady(fetchJson, reporter); }, resetBrowserBackgroundAwaits, bumpAuthority() { browserToolAuthorityEpoch++; }, bridgeBrowserBackgroundLiveField, syncBrowserBackgroundAwaits, collectBrowserBackgroundSignals, isBrowserCardSleepExempt,',
    'retargetRestoredEntityId, detachBrowserCardToBackground, reattachBackgroundBrowser, closeCanvasCard, spawnBrowserCard, ensureCodexAuthBrowserCard,',
    'browserToolDispatchOnce, browserToolGrantHolds, chatInputSources, recordingMaskFrames, collectLiveDeskTopographyState, clearCanvasEntitiesForRestore,',
    between('      deleteThread(threadId) {', '        const deletedAt = Date.now();') + '},',
    between('      openTaskGateTarget(graphId, taskId, gateId) {', '      taskAnswerDraft('), '};'].join('\n');
  const api = new Function(...Object.keys(deps), body)(...Object.values(deps));
  const flag = on => Object.assign(state.codex, api.bridgeBrowserBackgroundLiveField({ capabilities: { browserBackgroundLive: on } }));
  const sync = (awaits = [], workflow, frame) => api.syncBrowserBackgroundAwaits(async path => {
    assert.equal(path, '/v1/workflow/browser-awaits');
    return { ok: true, awaits };
  }, workflow, frame);
  const create = opts => api.spawnBrowserCard(origin, opts);
  return { ...api, flag, sync, create, state, window, root, canvas, focused: () => document.activeElement, byId, byTest, log, sent, granted, runs, cancelled, revoked, notices,
    sites: deps.browserToolThreadSites, selections: deps.browserToolUserSelections,
    observers, timers, progress, downloads, views, Node, el };
}

test('off adds no capability, reads, listeners, UI or pool import, including on an existing card', async () => {
  const w = world();
  w.flag(false);
  w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
  w.openTaskGateTarget('g', 't', 'login');
  assert.equal(w.log.opened, 1);
  assert.equal('browserBackgroundLiveUi' in w.state.codex, false);
  let reads = 0;
  await w.syncBrowserBackgroundAwaits(() => reads++);
  const card = w.create();
  card._signinSessionId = 'terminal';
  card._deskWindowShell.requestClose();
  assert.equal(w.log.keep, 1);
  assert.equal(w.log.imported + w.observers.size + reads, 0);
  assert.equal(!!w.byId('egd-hidden-browser-host') || !!w.byId('egd-bg-browser-chip') || !!w.byTest('browser-close-confirm'), false);
  assert.equal((js.match(/bridgeBrowserBackgroundLiveField\(bridgeState\) : \{\}/g) || []).length, 2);
  assert.equal((js.match(/syncBrowserBackgroundAwaits\(fetchJson, browserWorkflow/g) || []).length, 3);
  assert.ok(js.includes('sleepExempt: () => browserBackgroundLiveOn() && isBrowserCardSleepExempt(card)'));
});

test('a shaped task gate missing cardId keeps its exact target, including null expiry and a popup', async () => {
  const w = world(), card = w.create();
  w.flag(true);
  const other = w.create();
  w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
  await w.sync([row]);
  assert.equal(w.isBrowserCardSleepExempt(card), true);
  assert.equal(w.isBrowserCardSleepExempt(other), false);
  other._popupOpenerCardId = card.id;
  assert.equal(w.isBrowserCardSleepExempt(other), true);
  w.state.codex.taskBoard = { graphs: [] };
  await w.sync([{ ...row, expiresAt: '2000-01-01T00:00:00Z' }]);
  assert.equal(w.isBrowserCardSleepExempt(card), false);
  w.state.codex.taskBoard = { graphs: [{ graph: graphOf({ ...row, cardId: null }) }] };
  assert.equal(w.isBrowserCardSleepExempt(other), true);
  w.state.codex.taskBoard.graphs[0].graph.cancelRequested = true;
  assert.equal(w.isBrowserCardSleepExempt(other), false);
  other._deskWindowShell.requestClose();
  assert.equal(other.isConnected, false);
});

test('both title buttons and shell ask on activity, keyboard stays inside, ordinary close keeps its history', async () => {
  const w = world(), card = w.create(), shell = card._deskWindowShell;
  w.flag(true);
  await w.sync([row]);
  shell.setCollapsed(true);
  for (const name of ['egd-card-dot-close', 'egd-card-head-close']) {
    const before = w.el('button');
    w.canvas.appendChild(before);
    before.focus();
    const ev = shell.slots.topbar.dispatch('click', { target: w.el('button', { class: name }) });
    assert.equal(ev.defaultPrevented, true);
    const bar = w.byTest('browser-close-confirm'), keep = w.byTest('browser-close-keep');
    assert.equal(shell.isCollapsed(), false);
    assert.equal(bar.getAttribute('role'), 'alertdialog');
    assert.match(words(bar), /로그인이 아직 끝나지 않았습니다\..*닫은 뒤에도 이 페이지를 유지할까요\?/);
    assert.doesNotMatch(words(bar), /최대|\d+분|남음/);
    assert.equal(w.byTest('browser-close-destroy').textContent, '종료하고 닫기');
    assert.equal(keep.textContent, '백그라운드 유지하고 닫기');
    assert.equal(w.focused() === keep, true);
    for (const extra of [{ isComposing: true }, { keyCode: 229 }]) bar.dispatch('keydown', { target: keep, key: 'Escape', ...extra });
    assert.equal(bar.isConnected, true);
    assert.equal(bar.dispatch('keydown', { target: keep, key: 'Enter', repeat: true }).defaultPrevented, true);
    bar.dispatch('keydown', { target: keep, key: 'Tab' });
    assert.equal(w.byTest('browser-close-cancel').focused > 0, true);
    bar.dispatch('keydown', { target: keep, key: 'Escape' });
    assert.equal(bar.isConnected, false);
    assert.equal(w.focused() === before, true);
  }
  shell.requestClose();
  w.byTest('browser-close-destroy').dispatch('click');
  assert.equal(card.isConnected, false);
  assert.equal(w.log.keep, 1);
});

function held(w, opts) {
  const card = w.create(opts), browser = card._xulBrowser, context = browser.browsingContext;
  card._egdToolBusy = 1;
  card._deskWindowShell.requestClose();
  const bar = w.byTest('browser-close-confirm');
  assert.match(words(bar), /AI는 이 페이지를 조작할 수 없습니다\..*유지할까요\?/);
  w.byTest('browser-close-keep').dispatch('click');
  assert.equal(card.isConnected, false);
  return { card, browser, context };
}

test('a live browser moves twice without a reload, extra listener, user popup close, or duplicate undo', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  const { card, browser, context } = held(w, { popupOpenerCardId: 'parent' });
  const host = w.byId('egd-hidden-browser-host');
  assert.equal(browser.parentNode.parentNode === host, true);
  assert.equal(browser.browsingContext === context && browser.docShellIsActive && !browser.renderLayers, true);
  assert.equal(card._xulBrowser === null, true);
  assert.equal(w.log.skipped, 1);
  assert.equal(w.log.keep + w.log.before + w.sent.length, 0);
  assert.equal(count(browser, 'wheel'), 0);
  assert.equal(w.progress.size, 1);
  assert.equal(host.getAttribute('aria-hidden'), 'true');
  assert.ok(host.hasAttribute('inert') && !host.hasAttribute('hidden'));
  for (const part of ['visibility: hidden', 'opacity: 0', 'pointer-events: none', 'left: -20000px']) assert.ok(host.style.cssText.includes(part));
  assert.doesNotMatch(host.style.cssText, /display:\s*none/);
  browser.visit(origin + '/next');
  browser.loaded();
  assert.equal(w.sent.map(x => x[0]).join(), 'location,loaded');
  assert.equal(w.sent[0][1], card.id);
  assert.equal(w.sent[1][3].openerCardId, 'parent');
  const chip = w.byTest('dock-bg-browsers');
  assert.equal(words(chip), '백그라운드 유지 1개');
  chip.dispatch('click');
  assert.equal(!!w.byTest('bg-browser-kill-all'), false);
  w.byTest('bg-browser-reattach').dispatch('click');
  const back = w.byId(card.id);
  assert.equal(back?._xulBrowser === browser && browser.parentNode === back._wrap, true);
  assert.equal(browser.browsingContext === context && browser.docShellIsActive && browser.renderLayers, true);
  assert.equal(w.log.made, 1);
  assert.equal(w.log.reload, 0);
  assert.equal(w.progress.size, 1);
  assert.equal(count(browser, 'DOMWindowClose'), 1);
  assert.equal(count(browser, 'wheel'), 1);
  assert.equal(back._browserState.uri, origin + '/next');
  assert.equal(back._browserState.history.at(-1), origin + '/next');
  assert.equal(back._browserState.loading, false);
  assert.equal(!!w.byTest('dock-bg-browsers') || !!w.byTest('bg-browser-popover') || !!w.byId('egd-hidden-browser-host'), false);
});

test('unsupported, throwing or context-changing moves never fall back to removing and appending', async () => {
  for (const fail of ['missing', 'throw', 'changed']) {
    const w = world();
    w.flag(true);
    await w.sync([row]);
    const card = w.create(), browser = card._xulBrowser;
    w.log.fail = fail;
    if (fail === 'missing') w.Node.prototype.moveBefore = undefined;
    card._deskWindowShell.requestClose();
    w.byTest('browser-close-keep').dispatch('click');
    assert.equal(card.isConnected && browser.parentNode === card._wrap, true, fail);
    assert.equal(w.log.reload + (w.state.browserBackgroundPool?.size() || 0), 0);
    assert.equal(w.progress.size, 1);
    assert.equal(w.revoked.includes(card.id), fail === 'changed');
    assert.ok(words(w.byTest('browser-close-confirm')).includes('카드는 닫지 않았습니다.'));
  }
});

test('failed reattachment rolls back into the original slot and can be retried', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  const { browser, card, context } = held(w);
  w.log.fail = 'throw';
  w.byTest('dock-bg-browsers').dispatch('click');
  w.byTest('bg-browser-reattach').dispatch('click');
  assert.equal(!!w.byId(card.id), false);
  assert.equal(w.state.browserBackgroundPool.size(), 1);
  assert.equal(browser.browsingContext === context && browser.isConnected, true);
  assert.ok(words(w.byTest('bg-browser-popover')).includes('백그라운드에는 그대로 있습니다.'));
  w.log.fail = null;
  const add = browser.webProgress.addProgressListener;
  browser.webProgress.addProgressListener = () => { throw new Error('Progress unavailable'); };
  w.byTest('bg-browser-reattach').dispatch('click');
  assert.equal(!!w.byId(card.id), false);
  assert.equal(browser.browsingContext === context && browser.isConnected, true);
  assert.equal(w.progress.size, 1);
  assert.equal(count(browser, 'wheel'), 0);
  browser.webProgress.addProgressListener = add;
  w.byTest('bg-browser-reattach').dispatch('click');
  assert.equal(w.byId(card.id)?._xulBrowser === browser, true);
  assert.equal(w.log.made, 1);
});

test('transient reverse movement on a failed return keeps the original entry available for another attempt', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  const { card, browser, context } = held(w), slot = browser.parentNode;
  let returns = 0;
  slot.moveBefore = function (child, next) {
    if (++returns === 1) throw new Error('return unavailable');
    w.Node.prototype.moveBefore.call(this, child, next);
  };
  const add = browser.webProgress.addProgressListener;
  browser.webProgress.addProgressListener = () => { throw new Error('listener unavailable'); };
  assert.equal(w.reattachBackgroundBrowser(card.id) === null, true);
  assert.equal(w.state.browserBackgroundPool.hasCardId(card.id), true);
  assert.equal(browser.parentNode === slot && browser.browsingContext === context, true);
  assert.equal(w.revoked.length + w.log.reload, 0);
  browser.webProgress.addProgressListener = add;
  assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
});

test('a replacement browsing context cannot inherit the original access or be offered for retry', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  const { card } = held(w);
  w.log.fail = 'changed';
  w.byTest('dock-bg-browsers').dispatch('click');
  w.byTest('bg-browser-reattach').dispatch('click');
  assert.equal(w.state.browserBackgroundPool.size() + w.progress.size, 0);
  assert.equal(!!w.byId(card.id) || !!w.byTest('dock-bg-browsers') || !!w.byId('egd-hidden-browser-host'), false);
  assert.equal(w.revoked.includes(card.id), true);
  assert.match(w.notices.at(-1), /유지도 종료되었습니다/);
});

function delayedRead(w, reporter, frame, post = assert.fail) {
  let done;
  const promise = w.syncBrowserBackgroundAwaits((path, options) => {
    if (path === '/events/browser') {
      assert.equal(options.method, 'POST');
      return post(JSON.parse(options.body));
    }
    assert.equal(path, '/v1/workflow/browser-awaits');
    if (done) return Promise.reject(new Error('unexpected second request'));
    return new Promise(resolve => { done = resolve; });
  }, reporter, frame);
  return awaits => { done({ ok: true, awaits }); return promise; };
}

for (const phase of ['hidden', 'visible', 'reattached', 'reattached popup', 'pending visible', 'pending hidden', 'pending popup']) {
  test('an await known only from a reconnect resumes once from a ' + phase + ' page', async () => {
    const w = world(), starts = [], bodies = [];
    const graph = await openTaskGraph({ execute: c => starts.push(c.binding.taskId), interrupt: noop, requestApproval: noop, verifyReceipt: () => false });
    const scope = { graphId: 'g', requestId: 'req', runId: 'run', parentTaskId: null, requestedBy: 'local-user' };
    await graph.submitGraph({ ...scope, tasks: [{ taskId: 't', ownerId: 'agent', sourceRef: 'source', dependsOn: [], approvalRequired: false,
      gates: [{ gateId: 'login', kind: 'oauth', origin, cardId: row.cardId, pathPrefix: row.pathPrefix, timeoutMs: 60000 }] }] });
    await graph.activateGraph(scope);
    const router = createAwaitGateRouter({ graph, bus: { subscribe: () => noop }, owner: 'local' });
    const post = body => {
      bodies.push(body);
      return router.route({ id: 'event-' + bodies.length, topic: 'browser.' + body.kind, at: new Date().toISOString(),
        payload: { cardId: body.cardId, openerCardId: body.openerCardId, ...SurfaceState.browserEventLocation(body.url) } });
    };
    const workflow = SurfaceState.createBrowserWorkflowReporter({ post });
    w.state.codexBridge.reportBrowserLocation = workflow.location;
    w.flag(true);
    const waits = describeOpenBrowserAwaits(graph.openGates());
    const finish = phase.startsWith('pending') && delayedRead(w, workflow, null, post);
    if (!finish) await w.sync(waits, workflow);
    const popup = phase.endsWith('popup');
    const card = popup ? w.create({ popupOpenerCardId: w.create().id }) : w.create();
    const browser = card._xulBrowser;
    if (!phase.endsWith('visible')) {
      if (finish) card._egdToolBusy = 1;
      card._deskWindowShell.requestClose();
      w.byTest('browser-close-keep').dispatch('click');
      assert.equal(w.state.browserBackgroundPool.stats().protectedCount, finish ? 0 : 1);
      if (!finish && phase !== 'hidden') {
        w.byTest('dock-bg-browsers').dispatch('click');
        w.byTest('bg-browser-reattach').dispatch('click');
        assert.equal(w.byId(card.id)?._xulBrowser === browser, true);
      }
    }
    browser.visit(origin + '/callback?code=discard#skip');
    if (finish) {
      if (popup) assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
      await finish(waits);
      await workflow.settled();
      assert.equal(bodies.filter(body => body.kind === 'oauthCompleted').length, 1);
      if (phase.endsWith('hidden')) assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
    }
    assert.equal(w.state._openBrowserAwaits[0].expiresAt, null);
    browser.visit(origin + '/callback?again=yes');
    await workflow.settled();
    assert.equal(bodies.filter(body => body.kind === 'navigated' && body.url === origin + '/callback').length, 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(starts.join(), 't');
    assert.equal(bodies.at(-1)?.kind, 'oauthCompleted');
    assert.equal(bodies.at(-1)?.url, origin + '/callback');
    assert.equal(bodies.filter(body => body.kind === 'oauthCompleted').length, 1);
    if (popup) assert.equal(bodies.at(-1)?.openerCardId, row.cardId);
    assert.equal(workflow.openGateCount(), 0);
    await w.sync([], workflow, graph.getGraph('g'));
    assert.equal(w.state.browserBackgroundPool?.stats().protectedCount || 0, 0);
    router.close();
  });
}

test('private, sign-in and auth entries stay out of the canvas, event stream, labels and addresses', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  w.state.codex.isStartingLogin = true;
  const ids = [];
  for (const type of ['private', 'auth', 'signin']) {
    const card = w.create({ popupOpenerCardId: 'parent' }), browser = card._xulBrowser;
    ids.push(card.id);
    card._browserState.title = 'private-title';
    if (type === 'private') { browser.browsingContext.originAttributes.privateBrowsingId = 1; card._egdToolBusy = 1; }
    if (type === 'auth') { card.dataset.codexRole = 'auth'; card.dataset.codexAuthSessionId = 'session'; }
    if (type === 'signin') card._signinSessionId = 'terminal';
    card._deskWindowShell.requestClose();
    w.byTest('browser-close-keep').dispatch('click');
    browser.visit(origin + '/redirect');
    browser.loaded();
  }
  assert.equal(w.root.querySelectorAll('.egd-browser-card, .egd-canvas-card').length, 0);
  assert.equal(w.collectLiveDeskTopographyState().cards.length + w.chatInputSources(ids).length + w.recordingMaskFrames().length, 0);
  w.byTest('dock-bg-browsers').dispatch('click');
  const pop = w.byTest('bg-browser-popover');
  assert.match(words(pop), /비공개 브라우저/);
  assert.match(words(pop), /로그인 진행 중/);
  assert.doesNotMatch(words(pop) + pop.querySelectorAll('.egd-bg-browser-row').map(n => n.children.map(x => [...x.attrs.values()])), /private-title|login\.example|redirect/);
  assert.equal(w.sent.length, 0);
  assert.equal(w.ensureCodexAuthBrowserCard(origin, 'session', true) === null, true);
  assert.equal(w.state.browserBackgroundPool.size(), 3);
  const back = w.ensureCodexAuthBrowserCard(origin, 'session');
  assert.equal(back?.id, ids[1]);
  assert.equal(back?.dataset.codexRole, 'auth');
  assert.equal(w.log.made, 3);
  for (const id of [ids[0], ids[2]]) {
    const visible = w.reattachBackgroundBrowser(id);
    visible._xulBrowser.visit(origin + '/private');
    visible._xulBrowser.loaded();
  }
  assert.equal(w.sent.length, 0);
});

for (const route of ['card', 'dock', 'all']) {
  test('an auth session ended from ' + route + ' waits for an explicit reopen, even after repeated status frames', async () => {
    const w = world();
    w.flag(true);
    await w.sync();
    w.state.codex.isStartingLogin = true;
    const auth = () => w.ensureCodexAuthBrowserCard(origin, 'first', true);
    const card = auth();
    card._deskWindowShell.requestClose();
    if (route === 'card') w.byTest('browser-close-destroy').dispatch('click');
    else {
      w.byTest('browser-close-keep').dispatch('click');
      if (route === 'all') held(w);
      w.byTest('dock-bg-browsers').dispatch('click');
      if (route === 'all') {
        w.byTest('bg-browser-kill-all').dispatch('click');
        w.byTest('bg-browser-kill-all').dispatch('click');
      } else w.byTest('bg-browser-kill').dispatch('click');
    }
    const made = w.log.made;
    assert.equal(card.isConnected || !!w.state.browserBackgroundPool?.size(), false);
    auth();
    auth();
    assert.equal(w.log.made, made);
    const opened = w.ensureCodexAuthBrowserCard(origin, 'first');
    assert.equal(opened?.isConnected, true);
    assert.equal(w.log.made, made + 1);
    opened._deskWindowShell.requestClose();
    w.byTest('browser-close-destroy').dispatch('click');
    const next = w.ensureCodexAuthBrowserCard(origin, 'next', true);
    assert.equal(next?.dataset.codexAuthSessionId, 'next');
    auth();
    assert.equal(next.dataset.codexAuthSessionId, 'next');
    assert.equal(w.log.made, made + 2);
  });
}

test('repeated auth notifications preserve the current document and focus before and after a Dock round trip', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  w.state.codex.isStartingLogin = true;
  const auth = () => w.ensureCodexAuthBrowserCard(origin, 'session', true);
  const card = auth(), browser = card._xulBrowser, set = browser.setAttribute.bind(browser);
  let loads = 0;
  browser.setAttribute = (k, v) => { if (k === 'src') loads++; set(k, v); };
  for (let step = 0; step < 2; step++) {
    const visible = w.byId(card.id), z = visible.style.zIndex;
    auth();
    assert.equal(loads, 0);
    assert.equal(visible.style.zIndex, z);
    assert.equal(w.ensureCodexAuthBrowserCard(origin, 'session') === visible, true);
    assert.equal(loads, 0);
    visible._deskWindowShell.requestClose();
    w.byTest('browser-close-keep').dispatch('click');
    auth();
    assert.equal(!!w.byId(card.id), false);
    w.byTest('dock-bg-browsers').dispatch('click');
    w.byTest('bg-browser-reattach').dispatch('click');
    assert.equal(w.byId(card.id)?._xulBrowser === browser, true);
  }
  assert.equal(w.log.made, 1);
  assert.equal(loads, 0);
});

// Run the terminal's actual link ownership and host message handlers. No PTY or network.
const terminalSource = read('../overlay/resources/surface/EGDeskSurfaceTerminal.mjs');
function terminalOwner(w, id) {
  const card = w.el('div'), frame = w.el('iframe'), terminalUrl = 'chrome://userchrome/test';
  w.canvas.append(card);
  card.append(frame);
  const hostEventKey = 'page-' + id;
  frame.contentDocument = { [inspect]: () => '<frame document>', documentURI: terminalUrl };
  frame.contentWindow = { [inspect]: () => '<frame window>', terminalAPI: { hostEventKey } };
  let resolveWatch, linked;
  w.state.watchClaudeSignedIn = () => new Promise(resolve => { resolveWatch = resolve; });
  const slice = (a, b) => {
    const first = terminalSource.indexOf(a), last = terminalSource.indexOf(b, first);
    assert.ok(first >= 0 && last > first);
    return terminalSource.slice(first, last);
  };
  const run = new Function('card', 'termBrowser', 'terminalUrl', 'state', 'spawnBrowserCard', 'sessionText', 'dismissCloseConfirm', [
    "const TAG = '', boardCloseRequests = new Set(), terminalDisposed = false, everConnected = true;",
    slice('  function terminalHostMessageMatches(', '  // Lost connectivity'),
    slice('    const openedUrls = new Map();', '    // ---- Result of a typed'),
    slice('    const onTerminalReady = ', "    window.addEventListener('message', onTerminalReady);"),
    'return onTerminalReady;'
  ].join('\n'));
  const handle = run(card, frame, terminalUrl, w.state, (url, opts) => (linked = w.spawnBrowserCard(url, opts)), w.el('span'), noop);
  const send = (type, source = frame.contentWindow) => handle({ origin: 'chrome://userchrome', source,
    data: { type, hostEventKey, sessionId: id, urls: [origin] } });
  send('terminal-open-url');
  assert.equal(linked?._signinSessionId, id);
  return { card, linked, send, signedIn: () => resolveWatch('signedIn') };
}

for (const finish of ['signedIn', 'terminal-exit-confirmed']) {
  for (const phase of ['visible', 'hidden', 'reattached']) {
    test(finish + ' releases only its own ' + phase + ' terminal sign-in page', async () => {
      const w = world();
      w.flag(true);
      await w.sync();
      const first = terminalOwner(w, 'one'), browser = first.linked._xulBrowser;
      const second = terminalOwner(w, 'two');
      const other = held(w);
      if (phase !== 'visible') {
        first.linked._deskWindowShell.requestClose();
        w.byTest('browser-close-keep').dispatch('click');
        if (phase === 'reattached') assert.equal(w.reattachBackgroundBrowser(first.linked.id)?._xulBrowser === browser, true);
      }
      first.send('terminal-exit-confirmed', w.el('iframe'));
      assert.equal(browser.isConnected, true);
      if (finish === 'signedIn') { first.signedIn(); await Promise.resolve(); }
      else first.send(finish);
      assert.equal(first.card._linkedSigninCount(), 0);
      assert.equal(browser.isConnected, false);
      assert.equal(!!w.byTest('browser-close-confirm') || !!w.byId(first.linked.id), false);
      assert.equal(w.state.browserBackgroundPool.size(), 1);
      assert.equal(w.state.browserBackgroundPool.hasCardId(other.card.id), true);
      assert.equal(second.linked.isConnected, true);
      assert.equal(w.sent.length, 0);
      second.send('terminal-disconnected');
      assert.equal(second.linked.isConnected, false);
      assert.equal(w.progress.size, 1);
    });
  }
}

test('a terminal with the background switch off keeps its existing close path', async () => {
  const w = world();
  w.flag(false);
  const owner = terminalOwner(w, 'one');
  assert.equal(typeof owner.linked._endLinkedSignin, 'undefined');
  owner.send('terminal-exit-confirmed');
  assert.equal(owner.linked.isConnected || !!w.byTest('browser-close-confirm'), false);
  assert.equal(w.log.imported + w.progress.size, 0);
});

test('terminal ownership survives a second move and turning the background switch off', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  const owner = terminalOwner(w, 'one'), browser = owner.linked._xulBrowser;
  for (let i = 0; i < 2; i++) {
    w.byId(owner.linked.id)._deskWindowShell.requestClose();
    w.byTest('browser-close-keep').dispatch('click');
    w.reattachBackgroundBrowser(owner.linked.id);
  }
  w.flag(false);
  owner.send('terminal-no-session');
  assert.equal(browser.isConnected, false);
  assert.equal(w.progress.size, 0);
});

test('a sensitive page title falls back to the site for sighted and screen reader users', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  const { browser } = held(w);
  browser.visit(origin + '/redirect?omit=yes#fragment');
  w.byTest('dock-bg-browsers').dispatch('click');
  for (const title of ['Page 123 456', 'Page ' + ['account', 'invalid.example'].join('@')]) {
    browser.contentTitle = title;
    browser.loaded();
    assert.equal(words(w.root.querySelector('.egd-bg-browser-row-title')), 'login.example');
    assert.equal(w.byTest('bg-browser-reattach').getAttribute('aria-label'), 'login.example 이어서 열기');
    assert.doesNotMatch(words(w.byTest('bg-browser-popover')), /Page|redirect|omit|fragment/);
  }
});

test('chat reattaches by id or origin, including a target lost by the public task shape', async () => {
  for (const cardId of [row.cardId, null]) {
    const w = world(), gate = { ...row, cardId };
    w.flag(true);
    await w.sync([gate]);
    const target = held(w);
    if (cardId) held(w);
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(gate));
    w.openTaskGateTarget('g', 't', 'login');
    assert.equal(w.byId(target.card.id)?._xulBrowser === target.browser, true);
    assert.equal(w.log.opened, 0);
  }
});

test('an ended gate target never takes over a different page on the same site', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
  const a = held(w);
  w.state.browserBackgroundPool.kill(a.card.id);
  const b = held(w);
  w.openTaskGateTarget('g', 't', 'login');
  assert.equal(w.state.browserBackgroundPool.hasCardId(b.card.id), true);
  assert.equal(!!w.byId(b.card.id), false);
  assert.equal(w.log.openMode, 'new');
  assert.equal(w.log.opened, 1);
  const popup = held(w, { popupOpenerCardId: row.cardId });
  w.openTaskGateTarget('g', 't', 'login');
  assert.equal(w.byId(popup.card.id)?._xulBrowser === popup.browser, true);
  assert.equal(w.state.browserBackgroundPool.hasCardId(b.card.id), true);
  assert.equal(w.log.opened, 1);
});

test('an unresolved targeted login cannot focus a same-site visible card', async () => {
  const w = world();
  w.flag(true);
  await w.sync([{ ...row, cardId: 'missing' }]);
  w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
  const other = w.create();
  w.openTaskGateTarget('g', 't', 'login');
  assert.equal(w.log.openMode, 'new');
  assert.equal(other.isConnected, true);
  assert.equal(w.focused() === other, false);
});

for (const fail of ['progress', 'close']) {
  test('a failed ' + fail + ' listener cannot evict one of four held pages', async () => {
    const w = world();
    w.flag(true);
    await w.sync();
    const prior = Array.from({ length: 4 }, () => held(w));
    const card = w.create(), browser = card._xulBrowser, context = browser.browsingContext;
    card._egdToolBusy = 1;
    card._deskWindowShell.requestClose();
    const target = fail === 'progress' ? browser.webProgress : browser;
    const method = fail === 'progress' ? 'addProgressListener' : 'addEventListener';
    const add = target[method];
    target[method] = (...args) => { add.apply(target, args); throw new Error('registration failed'); };
    w.byTest('browser-close-keep').dispatch('click');
    assert.equal(w.state.browserBackgroundPool.size(), 4);
    assert.equal(w.byId('egd-hidden-browser-host').children.length, 4);
    for (const page of prior) assert.equal(page.browser.isConnected && page.browser.browsingContext === page.context, true);
    assert.equal(card.isConnected && browser.parentNode === card._wrap && browser.browsingContext === context, true);
    assert.equal(w.progress.size, 5);
    assert.equal(count(browser, 'DOMWindowClose'), 1);
    assert.equal(w.notices.length + w.revoked.length, 0);
    target[method] = add;
    w.byTest('browser-close-keep').dispatch('click');
    assert.equal(w.state.browserBackgroundPool.hasCardId(card.id), true);
    assert.equal(w.state.browserBackgroundPool.size(), 4);
    assert.equal(w.progress.size, 4);
    assert.equal(w.notices.length, 1);
  });
}

test('failed registration with a broken return move leaves no orphan slot and allows retry', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  const card = w.create(), browser = card._xulBrowser, context = browser.browsingContext;
  const add = browser.webProgress.addProgressListener;
  let returns = 0;
  browser.webProgress.addProgressListener = () => { throw new Error('registration failed'); };
  card._wrap.moveBefore = () => { returns++; throw new Error('return failed'); };
  card._deskWindowShell.requestClose();
  w.byTest('browser-close-keep').dispatch('click');
  assert.equal(!!w.byId('egd-hidden-browser-host'), false);
  assert.equal(w.state.browserBackgroundPool?.size() || 0, 0);
  assert.equal(browser.parentNode === card._wrap && browser.browsingContext === context, true);
  assert.equal(w.log.reload, 0);
  assert.equal(w.progress.size, 1);
  assert.equal(returns, 0, 'registration must fail before moving the page');
  delete card._wrap.moveBefore;
  browser.webProgress.addProgressListener = add;
  w.byTest('browser-close-keep').dispatch('click');
  assert.equal(w.state.browserBackgroundPool.hasCardId(card.id), true);
  assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
});

for (const permanent of [false, true]) {
  test('a post-move power failure and ' + (permanent ? 'permanent' : 'transient') + ' return failure leave no unowned page', async () => {
    const w = world();
    w.flag(true);
    await w.sync();
    const other = held(w), card = w.create(), browser = card._xulBrowser, context = browser.browsingContext;
    let paints = true, attempted = 0, returns = 0;
    Object.defineProperty(browser, 'renderLayers', {
      get: () => paints,
      set(value) {
        if (!value && !attempted++) throw new Error('painting unavailable');
        paints = value;
      },
    });
    card._wrap.moveBefore = function (child, next) {
      if (++returns === 1 || permanent) throw new Error('return failed');
      w.Node.prototype.moveBefore.call(this, child, next);
    };
    card._egdToolBusy = 1;
    card._deskWindowShell.requestClose();
    w.byTest('browser-close-keep').dispatch('click');
    assert.equal(attempted, 1);
    assert.ok(returns > 0);
    assert.equal(w.byId('egd-hidden-browser-host').children.length, 1);
    assert.equal(w.state.browserBackgroundPool.size(), 1);
    assert.equal(other.browser.isConnected && other.browser.browsingContext === other.context, true);
    if (permanent) {
      assert.equal(card.isConnected || browser.isConnected || !!w.byTest('browser-close-confirm'), false);
      assert.match(w.notices.at(-1), /되돌릴 수 없어 종료/);
      assert.equal(w.revoked.join(), card.id);
      assert.equal(w.progress.size, 1);
    } else {
      assert.equal(card.isConnected && browser.parentNode === card._wrap && browser.browsingContext === context, true);
      assert.equal(w.revoked.length + w.log.reload, 0);
      w.byTest('browser-close-keep').dispatch('click');
      assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
    }
  });
}

test('a failed chat return never replaces the target with a same-site neighbor', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
  const target = held(w), other = held(w);
  w.log.fail = 'throw';
  w.openTaskGateTarget('g', 't', 'login');
  assert.equal(w.log.opened, 0);
  assert.equal(w.state.browserBackgroundPool.size(), 2);
  assert.equal(target.browser.isConnected && other.browser.isConnected, true);
  w.log.fail = null;
  w.openTaskGateTarget('g', 't', 'login');
  assert.equal(w.byId(target.card.id)?._xulBrowser === target.browser, true);
  assert.equal(w.state.browserBackgroundPool.hasCardId(other.card.id), true);
});

test('a named workflow cannot expose a private or terminal page through chat', async () => {
  for (const kind of ['private', 'terminal', 'auth']) {
    const w = world();
    w.flag(true);
    await w.sync([row]);
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    const card = w.create(), browser = card._xulBrowser;
    if (kind === 'private') browser.browsingContext.originAttributes.privateBrowsingId = 1;
    if (kind === 'terminal') card._signinSessionId = 'terminal';
    if (kind === 'auth') card.dataset.codexRole = 'auth';
    w.openTaskGateTarget('g', 't', 'login');
    assert.equal(w.focused() === card, false, kind);
    assert.equal(w.log.openMode, 'new');
    browser.visit(origin + '/callback');
    browser.loaded();
    assert.equal(w.sent.length, 0);
    card._deskWindowShell.requestClose();
    w.byTest('browser-close-keep').dispatch('click');
    w.openTaskGateTarget('g', 't', 'login');
    assert.equal(w.state.browserBackgroundPool.hasCardId(card.id), true);
    assert.equal(w.log.openMode, 'new');
  }
});

test('popup close is reported once by its page and then its runtime is released', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  const { browser } = held(w, { popupOpenerCardId: 'parent' });
  browser.dispatch('DOMWindowClose');
  browser.dispatch('DOMWindowClose');
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0][3].closedBy, 'page');
  assert.equal(w.state.browserBackgroundPool.size() + w.progress.size, 0);
});

test('a hidden page refuses physical requests and retains the grant until actual disposal', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  w.granted.set('room' + row.cardId, { cardId: row.cardId, clientThreadId: 'room' });
  const { card } = held(w);
  const result = await w.browserToolDispatchOnce({ version: 1, requestId: 'r', kind: 'observe', runId: 'run',
    clientThreadId: 'room', cardId: card.id, targetCardEpoch: 'generation', deadlineMs: Date.now() + 5000 }, 0);
  assert.equal(result.status, 'rejected');
  assert.match(result.error, /background-live/);
  assert.equal(!!w.browserToolGrantHolds('room', card.id, true), false);
  assert.equal(w.granted.size, 1);
  assert.equal(w.revoked.length, 0);
  w.state.browserBackgroundPool.disposeByThreadKeys(new Set(['room']));
  assert.equal(w.revoked.join(), card.id);
  assert.ok(js.includes("disposeByThreadKeys(deleteKeys, 'thread-forgotten')"));
  assert.ok(js.includes("disposeUnprotected('desk-restore')"));
});

test('off, window unload and application quit cancel observers, hidden listeners, pending reads and timers', async () => {
  for (const stop of ['off', 'unload', 'quit']) {
    const w = world();
    w.flag(true);
    await w.sync();
    const { browser } = held(w);
    w.byTest('dock-bg-browsers').dispatch('click');
    let resolve;
    const pending = w.syncBrowserBackgroundAwaits(() => new Promise(done => { resolve = done; }));
    if (stop === 'off') w.flag(false);
    if (stop === 'unload') w.window.dispatch('unload');
    if (stop === 'quit') [...w.observers][0]();
    resolve({ ok: true, awaits: [row] });
    await pending;
    await w.sync([row]);
    assert.equal(w.observers.size + w.progress.size + w.views.size + w.timers.size, 0, stop);
    assert.equal(count(browser, 'DOMWindowClose') + count(w.window, 'mousedown') + count(w.window, 'resize') + count(w.window, 'unload'), 0);
    assert.equal(browser.isConnected || !!w.byId('egd-hidden-browser-host') || !!w.byTest('dock-bg-browsers') || !!w.byTest('bg-browser-popover'), false);
    assert.equal('_openBrowserAwaits' in w.state, false);
  }
});

test('idle close stays immediate while the menu explicitly keeps a movable idle page', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  const idle = w.create();
  idle._deskWindowShell.requestClose();
  assert.equal(idle.isConnected || !!w.byTest('browser-close-confirm'), false);
  const card = w.create(), browser = card._xulBrowser;
  card._browserControls.menu();
  assert.equal(w.byTest('browser-menu-keep-background')?.textContent, '백그라운드 유지하고 닫기');
  w.byTest('browser-menu-keep-background').dispatch('click');
  assert.equal(card.isConnected || !!w.byTest('browser-close-confirm'), false);
  assert.equal(w.state.browserBackgroundPool.listPublic()[0].reason, 'manual');
  assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
});

test('only a closed browser gets a distinct reopen label while background pages are enabled', () => {
  const w = world(), chip = w.el('button', { class: 'egd-dock-btn egd-reopen-chip egd-reopen-chip-rest' });
  w.byId('egd-dock').appendChild(chip);
  const record = { id: 'closed', type: 'browser', runtimeState: { uri: origin } };
  const session = { chip, stack: [record], steps: new WeakMap(), batches: [], originals: new WeakMap(), names: new WeakMap() };
  session.names.set(record, '로컬 시험 cycle');
  w.showReopen(session);
  assert.equal(words(chip), '로컬 시험 cycle다시 열기');
  assert.equal(w.log.imported, 0);
  w.flag(true);
  assert.equal(words(chip), '닫은 카드 다시 열기 · 로컬 시험 cycle');
  assert.equal(chip.hasAttribute('data-closed-browser'), true);
  assert.equal(chip.getAttribute('aria-label'), '닫은 카드 다시 열기 · 로컬 시험 cycle (⌘⇧T)');
  session.names.set(record, '로컬 시험 choice');
  w.showReopen(session);
  assert.equal(words(chip), '닫은 카드 다시 열기 · 로컬 시험 choice');
  session.names.set(record, 'Page 123 456');
  w.showReopen(session);
  assert.doesNotMatch(words(chip) + chip.title + chip.getAttribute('aria-label'), /Page|123|456/);
  const original = { _xulBrowser: { browsingContext: { usePrivateBrowsing: true } } };
  session.originals.set(record, new WeakRef(original));
  session.names.set(record, 'private-title');
  w.showReopen(session);
  assert.equal(words(chip), '닫은 카드 다시 열기 · 비공개 브라우저');
  original._xulBrowser.browsingContext = null;
  w.showReopen(session);
  assert.doesNotMatch(words(chip) + chip.title + chip.getAttribute('aria-label'), /private-title|login\.example/);
  session.names.set(record, '');
  w.showReopen(session);
  assert.equal(words(chip), '닫은 카드 다시 열기');
  record.type = 'memo';
  session.names.set(record, '메모');
  w.showReopen(session);
  assert.equal(words(chip), '메모다시 열기');
  assert.equal(chip.hasAttribute('data-closed-browser'), false);
  record.type = 'browser';
  session.names.set(record, '로컬 시험 cycle');
  w.showReopen(session);
  w.flag(false);
  assert.equal(words(chip), '로컬 시험 cycle다시 열기');
  assert.equal(chip.hasAttribute('data-closed-browser'), false);
});

test('the browser menu reaches keep by keyboard, respects composition and returns to its anchor', async () => {
  const w = world();
  w.flag(true);
  await w.sync([]);
  const card = w.create(), anchor = w.el('button');
  w.canvas.appendChild(anchor);
  for (const action of ['cancel', 'keep']) {
    const menu = card._browserControls.menu(anchor, { focusFirst: true });
    const first = w.focused(), keep = w.byTest('browser-menu-keep-background');
    assert.equal(keep.getAttribute('role'), 'menuitem');
    assert.match(keep.getAttribute('title'), /AI는 이 페이지를 조작할 수 없습니다/);
    menu.dispatch('keydown', { key: 'End', isComposing: true });
    assert.equal(w.focused() === first, true);
    assert.equal(menu.dispatch('keydown', { key: 'End' }).defaultPrevented, true);
    assert.equal(w.focused() === keep, true);
    menu.dispatch('keydown', { key: 'Escape', keyCode: 229 });
    assert.equal(menu.isConnected, true);
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      assert.equal(menu.dispatch('keydown', { key: 'Enter', target: keep, ...extra }).defaultPrevented, true);
    }
    if (action === 'cancel') {
      menu.dispatch('keydown', { key: 'Escape' });
      assert.equal(w.focused() === anchor, true);
      assert.equal(card.isConnected, true);
    } else {
      menu.dispatch('keydown', { key: 'Home' });
      menu.dispatch('keydown', { key: 'ArrowUp' });
      assert.equal(w.focused() === keep, true);
      // Native buttons dispatch a click for an unconsumed Enter.
      if (!menu.dispatch('keydown', { key: 'Enter', target: keep }).defaultPrevented) keep.dispatch('click', { detail: 0 });
      assert.equal(w.state.browserBackgroundPool.hasCardId(card.id), true);
    }
    assert.equal(menu.isConnected, false);
  }
});

test('the menu excludes internal pages and keeps live downloads', async () => {
  const w = world();
  w.flag(true);
  await w.sync();
  const card = w.create(), controls = card._browserControls;
  w.downloads.push({ source: { browsingContextId: card._xulBrowser.browsingContext.id } });
  assert.equal(w.isBrowserCardSleepExempt(card), true);
  card._xulBrowser.currentURI.spec = 'about:preferences';
  controls.menu();
  assert.equal(!!w.byTest('browser-menu-keep-background'), false);
  controls.closeMenu();
  card._xulBrowser.currentURI.spec = origin;
  controls.menu();
  w.byTest('browser-menu-keep-background').dispatch('click');
  assert.equal(card.isConnected || !!w.byTest('browser-close-confirm'), false);
  const pool = w.state.browserBackgroundPool;
  assert.equal(pool.stats().protectedCount, 1);
  w.byTest('dock-bg-browsers').dispatch('click');
  const badge = () => words(w.root.querySelector('.egd-bg-browser-row-badge'));
  assert.equal(badge(), '내려받는 중 · 유지하는 중');
  w.downloads[0].stopped = true;
  for (const view of w.views) view.onDownloadChanged(w.downloads[0]);
  assert.equal(pool.stats().protectedCount, 0);
  assert.match(badge(), /^약 10분 유지 예정$/);
});

test('a bulk confirmation applies only to the listed pages and idle pages keep one-step close', async () => {
  for (const protectedPage of [false, true]) {
    const w = world();
    w.flag(true);
    await w.sync(protectedPage ? [row] : []);
    held(w);
    held(w);
    held(w);
    const pool = w.state.browserBackgroundPool;
    w.byTest('dock-bg-browsers').dispatch('click');
    w.byTest('bg-browser-kill-all').dispatch('click');
    if (protectedPage) {
      const stale = w.byTest('bg-browser-kill-all');
      assert.equal(stale.textContent, '3개 모두 종료');
      w.byTest('bg-browser-kill').dispatch('click');
      stale.dispatch('click');
      assert.equal(pool.size(), 2);
      assert.equal(w.byTest('bg-browser-kill-all').textContent, '모두 종료');
      w.byTest('bg-browser-kill-all').dispatch('click');
      assert.equal(w.focused() === w.byTest('bg-browser-cancel'), true);
      w.byTest('bg-browser-kill-all').dispatch('click');
    }
    assert.equal(pool.size(), 0);
  }
});

test('the Dock moves by row, ignores composition, returns focus and asks before ending protected pages together', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  held(w);
  held(w);
  const chip = w.byTest('dock-bg-browsers');
  assert.equal(words(chip), '백그라운드 유지 2개');
  chip.dispatch('click');
  const panel = w.byTest('bg-browser-popover');
  const entries = panel.querySelectorAll('[data-testid="bg-browser-reattach"]');
  assert.equal(w.focused() === entries[0], true);
  assert.match(words(panel), /^백그라운드 유지유지하는 동안 AI는 아래 페이지를 조작할 수 없습니다\./);
  const badges = panel.querySelectorAll('.egd-bg-browser-row-badge').map(words);
  assert.equal(badges[1], '로그인 대기 중 · 유지하는 중');
  assert.match(badges[0], /약 10분 유지 예정/);
  assert.doesNotMatch(words(panel), /최대|남음|Agent/);
  panel.dispatch('keydown', { target: entries[0], key: 'ArrowDown' });
  assert.equal(w.focused() === entries[1], true);
  panel.dispatch('keydown', { key: 'Escape', isComposing: true });
  panel.dispatch('keydown', { key: 'Escape', keyCode: 229 });
  assert.equal(panel.isConnected, true);
  panel.dispatch('keydown', { key: 'Escape' });
  assert.equal(!panel.isConnected && w.focused() === chip, true);
  for (const event of ['mousedown', 'resize']) {
    chip.dispatch('click');
    w.window.dispatch(event, { target: w.canvas });
    assert.equal(!!w.byTest('bg-browser-popover'), false);
  }
  chip.dispatch('click');
  w.byTest('bg-browser-kill-all').dispatch('click');
  assert.equal(w.state.browserBackgroundPool.size(), 2);
  const pop = w.byTest('bg-browser-popover'), cancel = w.byTest('bg-browser-cancel'), confirm = w.byTest('bg-browser-kill-all');
  assert.equal(words(pop.querySelector('.egd-bg-browser-footer')), '유지 중인 페이지 2개를 모두 종료할까요?2개 모두 종료취소');
  assert.equal(w.focused() === cancel, true);
  pop.dispatch('keydown', { key: 'Tab', target: cancel, shiftKey: true });
  assert.equal(w.focused() === confirm, true);
  pop.dispatch('keydown', { key: 'Tab', target: confirm });
  assert.equal(w.focused() === cancel, true);
  confirm.dispatch('click', { detail: 2 });
  assert.equal(w.state.browserBackgroundPool.size(), 2);
  cancel.dispatch('click');
  assert.equal(w.byTest('bg-browser-kill-all').textContent, '모두 종료');
  assert.equal(w.state.browserBackgroundPool.size(), 2);
  w.byTest('bg-browser-kill-all').dispatch('click');
  w.byTest('bg-browser-kill-all').dispatch('click');
  assert.equal(w.state.browserBackgroundPool.size(), 0);
  assert.equal(w.focused()?.id, 'egd-canvas-viewport');
  assert.equal(w.timers.size + w.progress.size, 0);
});

test('a full protected pool refuses a fifth page and later evicts only the oldest unprotected one', async () => {
  const w = world();
  w.flag(true);
  await w.sync([{ ...row, cardId: null }]);
  const pages = Array.from({ length: 4 }, () => held(w));
  const fifth = w.create();
  fifth._deskWindowShell.requestClose();
  w.byTest('browser-close-keep').dispatch('click');
  assert.equal(w.state.browserBackgroundPool.size(), 4);
  assert.equal(fifth._xulBrowser.isConnected, true);
  assert.match(words(w.byTest('browser-close-confirm')), /유지 중인 4개가 모두 작업 중입니다/);
  await w.sync([row]);
  w.byTest('browser-close-keep').dispatch('click');
  assert.equal(pages[0].browser.isConnected, true);
  assert.equal(pages[1].browser.isConnected, false);
  assert.equal(w.state.browserBackgroundPool.size(), 4);
  assert.match(w.notices.at(-1), /보호되지 않은 화면 중 가장 오래된/);
  w.byTest('dock-bg-browsers').dispatch('click');
  w.byTest('bg-browser-kill').dispatch('click');
  assert.equal(w.state.browserBackgroundPool.size(), 3);
  assert.equal(w.focused() === w.byTest('bg-browser-reattach'), true);
  assert.equal(await w.clearCanvasEntitiesForRestore(), true);
  assert.equal(w.state.browserBackgroundPool.size(), 1);
  assert.equal(pages[0].browser.isConnected, true);
});

test('forgetting a room closes its bound pages only after admission, even during a wait', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  w.state.codex.threads = [{ id: 'room', clientBindingId: 'bound' }, { id: 'next' }];
  w.runs.set('key', { clientThreadId: 'bound', binding: { cardId: row.cardId } });
  const card = w.create();
  assert.equal(w.collectBrowserBackgroundSignals(card).hasAgentWork, true);
  w.cancelled.set('key', true);
  assert.equal(w.collectBrowserBackgroundSignals(card).hasAgentWork, false);
  w.cancelled.clear();
  w.detachBrowserCardToBackground(card);
  held(w);
  w.log.accepted = false;
  w.deleteThread('room', { confirmed: true });
  assert.equal(w.state.browserBackgroundPool.size(), 2);
  w.log.accepted = true;
  w.deleteThread('room', { confirmed: true });
  assert.equal(w.state.browserBackgroundPool.size(), 1);
  assert.equal(w.state.browserBackgroundPool.hasCardId(card.id), false);
});

test('a restored card cannot take the id of a protected browser the desk kept', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  const { card, browser } = held(w);
  await w.clearCanvasEntitiesForRestore();
  const other = w.create();
  w.retargetRestoredEntityId(other, card.id);
  assert.notEqual(other.id, card.id);
  assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
  assert.equal(other.isConnected, true);
});

test('the same generation and valid standing grant return with the page, its size and the person-close guard', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  const card = w.create();
  const before = card._browserControls.toolBinding('account');
  const key = 'room' + card.id;
  card._personUsedPage = true;
  w.granted.set(key, { ...before, clientThreadId: 'room', site: origin, secure: true, grantedAt: w.log.now });
  assert.equal(!!w.browserToolGrantHolds('room', card.id, true), true);
  w.detachBrowserCardToBackground(card);
  assert.equal(!!w.browserToolGrantHolds('room', card.id, true), false);
  const restored = w.reattachBackgroundBrowser(card.id);
  assert.equal(restored._browserControls.toolBinding('account').cardEpoch, before.cardEpoch);
  assert.equal(!!w.browserToolGrantHolds('room', card.id, true), true);
  assert.equal(restored._personUsedPage, true);
  assert.equal([restored.style.left, restored.style.top, restored.style.width, restored.style.height].join(), '24px,30px,500px,400px');
});

test('SSE supersedes an older read and releases protection as soon as the graph is cancelled', async () => {
  const w = world();
  w.flag(true);
  let done;
  const old = w.syncBrowserBackgroundAwaits(() => new Promise(resolve => { done = resolve; }));
  await w.sync([row], null, graphOf(row));
  done({ ok: true, awaits: [] });
  await old;
  assert.equal(w.state._openBrowserAwaits.length, 1);
  const { card } = held(w);
  await w.syncBrowserBackgroundAwaits(() => Promise.reject(new Error('offline')), null, { ...graphOf(row), cancelRequested: true });
  assert.equal(w.state.browserBackgroundPool.stats().protectedCount, 0);
  assert.equal(w.state.browserBackgroundPool.hasCardId(card.id), true);
});

test('an omitted 65th wait never gives another window on the site its target, before or after the read', async () => {
  const open = Array.from({ length: 64 }, (_, i) => ({
    graphId: 'other-' + i, taskId: 't', gate: { ...row, kind: 'oauth', cardId: 'other-' + i },
  }));
  open.push({ graphId: 'g', taskId: 't', gate: { ...row, kind: 'oauth' } });
  const capped = describeOpenBrowserAwaits(open);
  assert.equal(capped.length, 64);
  for (const known of [true, false]) {
    const w = world();
    w.flag(true);
    await w.sync();
    const target = w.create(), other = held(w);
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    const finish = delayedRead(w, null, known ? graphOf(row) : undefined);
    for (const stage of ['reading', 'capped']) {
      if (stage === 'capped') await finish(capped);
      assert.equal(w.isBrowserCardSleepExempt(target), known, stage);
      assert.equal(w.state.browserBackgroundPool.stats().protectedCount, 0, stage);
      w.openTaskGateTarget('g', 't', 'login');
      assert.equal(w.focused() === target, known, stage);
      assert.equal(w.state.browserBackgroundPool.hasCardId(other.card.id), true, stage);
      assert.notEqual(w.log.openMode, 'focus-existing');
    }
    if (known) {
      w.closeCanvasCard(target);
      w.openTaskGateTarget('g', 't', 'login');
      assert.equal(w.state.browserBackgroundPool.hasCardId(other.card.id), true);
      assert.equal(w.log.openMode, 'new');
    }
  }
});

test('a previous site-only read does not claim a window while its binding is being refreshed', async () => {
  const w = world();
  w.flag(true);
  await w.sync([{ ...row, cardId: null }]);
  w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
  const other = held(w);
  const finish = delayedRead(w);
  w.openTaskGateTarget('g', 't', 'login');
  assert.equal(w.state.browserBackgroundPool.hasCardId(other.card.id), true);
  assert.equal(w.log.opened, 0);
  await finish([{ ...row, cardId: null }]);
  w.openTaskGateTarget('g', 't', 'login');
  assert.equal(w.byId(other.card.id)?._xulBrowser === other.browser, true);
});

test('a superseding read keeps the current arrival once, even across a failed return', async () => {
  const w = world(), events = [];
  const workflow = SurfaceState.createBrowserWorkflowReporter({ post: body => events.push(body.kind) });
  w.state.codexBridge.reportBrowserLocation = workflow.location;
  w.flag(true);
  await w.sync([], workflow);
  const { browser, card } = held(w);
  const stale = delayedRead(w, workflow);
  browser.visit(origin + '/callback');
  w.log.fail = 'throw';
  assert.equal(!!w.reattachBackgroundBrowser(card.id), false);
  const finish = delayedRead(w, workflow, null, body => events.push(body.kind));
  await stale([row]);
  await workflow.settled();
  assert.equal(events.join(), 'navigated');
  await finish([row]);
  w.log.fail = null;
  w.reattachBackgroundBrowser(card.id);
  await workflow.settled();
  assert.equal(events.join(), 'navigated,oauthCompleted');
});

test('a pending ordinary navigation still reports when a different login path is open', async () => {
  const w = world(), events = [];
  const workflow = SurfaceState.createBrowserWorkflowReporter({ post: body => events.push(body.kind) });
  w.state.codexBridge.reportBrowserLocation = workflow.location;
  w.flag(true);
  const graph = graphOf(row);
  w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graph);
  workflow.graph(graph);
  const finish = delayedRead(w, workflow, graph);
  const card = w.create();
  card._xulBrowser.visit(origin + '/elsewhere');
  await finish([row]);
  await workflow.settled();
  assert.equal(events.join(), 'navigated');
  assert.equal(workflow.openGateCount(), 1);
});

test('stale callback arrivals cannot be used after the page, authority or task changes', async () => {
  for (const change of ['off', 'private', 'auth', 'terminal', 'disconnected', 'account', 'authority', 'closed', 'context', 'away',
    'expired', 'cancelled', 'inactive', 'running', 'other', 'deleted', 'deleted-source', 'deleted-hidden']) {
    const w = world(), events = [];
    const workflow = SurfaceState.createBrowserWorkflowReporter({ post: body => events.push(body) });
    w.state.codexBridge.reportBrowserLocation = workflow.location;
    w.flag(true);
    if (change === 'account') w.state.codex.codexAccountKey = 'original';
    await w.sync([], workflow);
    const card = w.create(), browser = card._xulBrowser;
    if (change.startsWith('deleted')) {
      const room = { id: 'room', clientBindingId: 'bound' };
      w.state.codex.threads = [room, { id: 'other' }];
      if (change === 'deleted-source') room.inputSources = [{ sourceRef: { viewId: card.id } }];
      else w.runs.set('key', { clientThreadId: 'bound', binding: { cardId: row.cardId } });
      if (change === 'deleted-hidden') w.detachBrowserCardToBackground(card);
    }
    const finish = delayedRead(w, workflow, null, body => events.push(body));
    browser.visit(origin + '/callback?code=discard');
    await workflow.settled();
    assert.equal(events.map(body => body.kind).join(), 'navigated', change);
    events.length = 0;
    const gate = { ...row };
    if (change === 'off') w.flag(false);
    if (change === 'private') browser.browsingContext.usePrivateBrowsing = true;
    if (change === 'auth') card.dataset.codexRole = 'auth';
    if (change === 'terminal') card._signinSessionId = 'terminal';
    if (change === 'disconnected') w.state.codex.connected = false;
    if (change === 'account') w.state.codex.codexAccountKey = 'another';
    if (change === 'authority') w.bumpAuthority();
    if (change === 'closed') w.closeCanvasCard(card);
    if (change === 'context') browser.browsingContext = { id: 42 };
    if (change === 'away') browser.visit(origin + '/elsewhere');
    if (change === 'expired') gate.expiresAt = '2000-01-01T00:00:00Z';
    if (['cancelled', 'running', 'inactive'].includes(change)) {
      const graph = graphOf(row);
      if (change === 'cancelled') graph.cancelRequested = true;
      else if (change === 'inactive') graph.activated = false;
      else graph.tasks[0].status = 'running';
      w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graph);
      workflow.graph(graph);
    }
    if (change === 'other') gate.cardId = 'other';
    if (change.startsWith('deleted')) {
      w.log.accepted = true;
      w.deleteThread('room', { confirmed: true });
    }
    await finish([gate]);
    await workflow.settled();
    assert.equal(events.some(body => body.kind === 'oauthCompleted'), false, change);
    if (!['away', 'expired', 'cancelled', 'inactive', 'running', 'other'].includes(change)) assert.equal(events.length, 0, change);
    assert.equal(events.some(body => body.url.includes('discard')), false, change);
    assert.equal(workflow.openGateCount(), Number(change === 'inactive'), change);
  }
});

for (const phase of ['hidden', 'restored']) {
  test('an agent redirect remains guarded while ' + phase + ' and never broadens the grant', async () => {
    const w = world();
    w.flag(true);
    await w.sync([row]);
    const card = w.create(), browser = card._xulBrowser;
    const before = card._browserControls.toolBinding('account');
    w.granted.set('room' + card.id, { ...before, clientThreadId: 'room', site: origin, secure: true, grantedAt: w.log.now });
    const calls = [];
    let stopped = 0, permit = true;
    browser.stop = () => stopped++;
    card._browserControls.toolSetNavigationGuard({ fromUrl: origin, allowed: (to, from) => {
      calls.push(from);
      return { allowed: permit && to === origin + '/continue' };
    } });
    w.detachBrowserCardToBackground(card);
    let restored = phase === 'restored' && w.reattachBackgroundBrowser(card.id);
    browser.visit(origin + '/continue');
    assert.equal(calls.join(), origin);
    permit = false;
    browser.visit(origin + '/callback');
    assert.equal(stopped, 1);
    assert.equal(browser.getAttribute('src'), 'about:blank');
    if (!restored) restored = w.reattachBackgroundBrowser(card.id);
    assert.equal(restored._agentMoveBlocked, true);
    assert.equal(restored._browserState.uri, 'about:blank');
    assert.equal(restored._agentMoveBlockedUrl, origin + '/callback');
    assert.equal(w.sent.some(call => call[2] === origin + '/callback'), false);
    assert.equal(!!w.browserToolGrantHolds('room', card.id, true), true);
    assert.equal(!!w.browserToolGrantHolds('room', card.id), false);
    w.log.now += BrowserGrant.BROWSER_GRANT_IDLE_MS + 1;
    assert.equal(!!w.browserToolGrantHolds('room', card.id, true), false);
    assert.equal(w.granted.size, 0);
  });
}

test('a return does not extend or reset the original navigation guard deadline', async () => {
  const w = world();
  w.flag(true);
  await w.sync([row]);
  const card = w.create(), browser = card._xulBrowser;
  let calls = 0;
  card._browserControls.toolSetNavigationGuard({ fromUrl: origin, allowed() { calls++; return { allowed: true }; } });
  w.log.now += 19000;
  w.detachBrowserCardToBackground(card);
  browser.visit(origin + '/step');
  assert.equal(calls, 1);
  w.reattachBackgroundBrowser(card.id);
  w.log.now += 1001;
  browser.visit(origin + '/next');
  assert.equal(calls, 1);
});

test('a first identity resolved during startup causes one scoped read, never adoption of an unscoped response', async () => {
  for (const change of ['first', 'second', 'failed', 'switched', 'off', 'disconnected']) {
    const w = world(), reads = [];
    w.flag(true);
    if (change === 'switched') w.state.codex.codexAccountKey = 'first';
    const card = w.create();
    const request = w.syncBrowserBackgroundAwaits(async (path, { signal }) => {
      assert.equal(path, '/v1/workflow/browser-awaits');
      reads.push(w.state.codex.codexAccountKey);
      if (reads.length === 1) {
        w.state.codex.codexAccountKey = 'confirmed';
        if (change === 'off') w.flag(false);
        if (change === 'disconnected') w.state.codex.connected = false;
        return { ok: true, awaits: [{ ...row, cardId: 'old' }] };
      }
      assert.equal(signal.aborted, false);
      if (change === 'second') w.state.codex.codexAccountKey = 'different';
      if (change === 'failed') throw new Error('unavailable');
      return { ok: true, awaits: [row] };
    });
    await request;
    assert.equal(reads.length, ['first', 'second', 'failed'].includes(change) ? 2 : 1, change);
    assert.equal(w.state._openBrowserAwaits?.[0]?.cardId, change === 'first' ? row.cardId : undefined, change);
    if (change === 'first') {
      card._deskWindowShell.requestClose();
      assert.equal(!!w.byTest('browser-close-confirm'), true);
      w.byTest('browser-close-keep').dispatch('click');
      assert.equal(w.state.browserBackgroundPool.stats().protectedCount, 1);
    }
  }
});

test('an arrival survives the single ready retry after a failed startup read, never a later refresh', async () => {
  for (const phase of ['visible', 'held', 'after-failure', 'held-after-failure', 'refresh-after-failure',
    'still-failing', 'moved-on', 'account', 'reset']) {
    const w = world(), events = [], initial = Promise.withResolvers();
    w.flag(true);
    let reads = 0;
    const bridge = w.accountBridge(async (path, options) => {
      if (path === '/events/browser') return events.push(JSON.parse(options.body));
      assert.equal(path, '/v1/workflow/browser-awaits');
      if (++reads === 1) return initial.promise;
      if (reads === 2 && phase === 'still-failing') throw new Error('unavailable');
      return { ok: true, awaits: [row] };
    });
    const loading = bridge.sync();
    const browser = phase.startsWith('held') ? held(w).browser : w.create()._xulBrowser;
    const fail = async () => {
      initial.reject(new Error('unavailable'));
      await loading;
    };
    const afterFailure = phase.endsWith('after-failure');
    if (afterFailure) await fail();
    browser.visit(origin + '/callback?code=discard');
    await bridge.reporter().settled();
    assert.equal(events.map(event => event.kind).join(), 'navigated');
    if (!afterFailure) await fail();
    assert.equal(reads, 1);
    if (phase === 'moved-on') browser.visit(origin + '/away');
    if (phase === 'account') confirmFirstAccount(w.state.codex);
    if (phase === 'reset') w.resetBrowserBackgroundAwaits();
    if (phase === 'refresh-after-failure') await bridge.sync();
    await bridge.ready();
    await bridge.ready();
    assert.equal(reads, 2);
    if (phase === 'still-failing') await bridge.sync();
    if (phase !== 'moved-on') browser.visit(origin + '/callback?again=yes');
    await bridge.reporter().settled();
    const complete = ['visible', 'held', 'after-failure', 'held-after-failure'].includes(phase);
    assert.equal(events.map(event => event.kind).join(), complete ? 'navigated,oauthCompleted'
      : phase === 'moved-on' ? 'navigated,navigated' : 'navigated', phase);
    assert.equal(events.some(event => /[?#]/.test(event.url)), false);
  }
});

test('an unrelated frame or full graph cannot displace an arrival awaiting its first list', async () => {
  for (const source of ['frame', 'full']) {
    for (const change of ['site', 'path', 'card']) {
      const w = world(), events = [], initial = Promise.withResolvers();
      w.flag(true);
      const other = { ...row, graphId: 'other' };
      if (change === 'site') other.origin = 'https://other.example';
      if (change === 'path') other.pathPrefix = '/different';
      if (change === 'card') other.cardId = 'different';
      const graph = { ...graphOf(other), graphId: other.graphId };
      let reads = 0;
      const bridge = w.accountBridge(async (path, options) => {
        if (path === '/events/browser') return events.push(JSON.parse(options.body).kind);
        if (path === '/tasks/state?graphId=other') return { graph };
        assert.equal(path, '/v1/workflow/browser-awaits');
        if (++reads === 1) return initial.promise;
        return { ok: true, awaits: [row, other] };
      });
      const loading = bridge.sync();
      const browser = held(w).browser;
      browser.visit(origin + '/callback');
      if (source === 'frame') bridge.frame(graph);
      else await bridge.readTaskGraph('other');
      assert.equal(!!ChatState.taskBoardEntry(w.state.codex.taskBoard, 'other')?.graph, true, source);
      initial.resolve({ ok: true, awaits: [row, other] });
      await loading;
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(reads, source === 'frame' ? 2 : 1);
      browser.visit(origin + '/callback?again=yes');
      await bridge.reporter().settled();
      assert.equal(events.join(), 'navigated,oauthCompleted', source + ' ' + change);
    }
  }
});

test('a reconnect narrows two original task candidates without adopting or reviving another match', async () => {
  for (const phase of ['first', 'second', 'neither', 'empty', 'both', 'new', 'cancelled', 'authority', 'reset', 'capped', 'narrowed']) {
    const w = world(), events = [], initial = Promise.withResolvers();
    w.flag(true);
    const other = { ...row, graphId: 'other', cardId: 'different' };
    const board = ChatState.taskBoardWithGraph(null, graphOf(row));
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(board, { ...graphOf(other), graphId: other.graphId });
    assert.equal(w.state.codex.taskBoard.graphs.filter(({ graph }) => graph.tasks[0].gates[0].cardId === undefined).length, 2);
    let reads = 0;
    const bridge = w.accountBridge(async (path, options) => {
      if (path === '/events/browser') return events.push(JSON.parse(options.body));
      if (path === '/tasks/state?graphId=other') {
        const binding = phase === 'narrowed' ? { ...other, cardId: row.cardId } : other;
        return { graph: { ...graphOf(binding), graphId: other.graphId } };
      }
      if (path === '/tasks/state?graphId=g') return { graph: { ...graphOf(row), cancelRequested: phase === 'cancelled' } };
      assert.equal(path, '/v1/workflow/browser-awaits');
      if (++reads === 1) return initial.promise;
      return { ok: true, awaits: [row, other] };
    });
    const loading = bridge.sync();
    const browser = held(w).browser;
    browser.visit(origin + '/callback?code=discard');
    await bridge.reporter().settled();
    assert.equal(events.map(event => event.kind).join(), 'navigated', phase);
    let rows = [row, other];
    if (phase === 'second') rows = [{ ...row, cardId: 'different' }, { ...other, cardId: row.cardId }];
    if (phase === 'neither') rows = [{ ...row, cardId: 'different' }, other];
    if (phase === 'empty') rows = [];
    if (phase === 'both') rows = [row, { ...other, cardId: row.cardId }];
    if (phase === 'new') rows = [{ ...row, graphId: 'later' }, { ...row, cardId: 'different' }, other];
    if (phase === 'cancelled') bridge.frame({ ...graphOf(row), cancelRequested: true });
    if (phase === 'authority') w.bumpAuthority();
    if (phase === 'reset') w.resetBrowserBackgroundAwaits();
    if (phase === 'capped' || phase === 'narrowed') {
      rows = Array.from({ length: 64 }, (_, i) => ({ ...row, graphId: 'unrelated-' + i, cardId: 'different' }));
      if (phase === 'capped') rows[0] = row;
      else rows[0] = other;
    }
    initial.resolve({ ok: true, awaits: rows });
    await loading;
    if (phase === 'capped' || phase === 'narrowed') {
      assert.equal(events.length, 1);
      if (phase === 'capped') await bridge.readTaskGraph('other');
      else {
        // A rejected candidate cannot re-enter while its peer is unresolved.
        await bridge.readTaskGraph('other');
        await bridge.readTaskGraph('g');
      }
    }
    const expected = ['first', 'second', 'capped'].includes(phase) ? 'navigated,oauthCompleted' : 'navigated';
    assert.equal(events.map(event => event.kind).join(), expected, phase);
    await bridge.sync();
    browser.visit(origin + '/callback?again=yes');
    await bridge.reporter().settled();
    assert.equal(events.map(event => event.kind).join(), expected, phase);
    assert.equal(events.every(event => event.url === origin + '/callback'), true, phase);
  }
});

test('only a complete current read can exclude an unbound board gate absent from the list', async () => {
  for (const phase of ['one', 'near-limit', 'capped', 'queued', 'unrelated', 'old-list', 'partial', 'malformed',
    'changed-before-list', 'survivor-changed', 'changed-before-delivery', 'new-candidate', 'confirmed-conflict']) {
    const w = world(), events = [], listing = Promise.withResolvers(), navigation = Promise.withResolvers();
    w.flag(true);
    const other = { ...graphOf(row), graphId: 'other' };
    const codex = w.state.codex;
    codex.taskBoard = ChatState.taskBoardWithGraph(ChatState.taskBoardWithGraph(null, graphOf(row)), other);
    const open = Array.from({ length: phase === 'capped' ? 65 : phase === 'near-limit' ? 63 : 1 }, (_, i) => ({
      graphId: i ? 'different-' + i : row.graphId, taskId: row.taskId,
      gate: { ...row, kind: 'oauth', cardId: i ? 'different' : row.cardId },
    }));
    const awaits = describeOpenBrowserAwaits(open);
    assert.equal(awaits.length, phase === 'capped' ? 64 : open.length);
    const result = { ok: true, awaits };
    if (phase === 'partial') result.truncated = true;
    if (phase === 'malformed') awaits.push({ ...row, graphId: 'unknown', cardId: '' });
    let cached = phase === 'queued' || phase === 'old-list';
    const bridge = w.accountBridge(async (path, options) => {
      if (path === '/events/browser') {
        const event = JSON.parse(options.body);
        events.push(event.kind);
        if (event.kind === 'navigated') await navigation.promise;
        return;
      }
      if (path === '/tasks/state?graphId=other') return { graph: other };
      assert.equal(path, '/v1/workflow/browser-awaits');
      return cached ? result : listing.promise;
    });
    if (cached) await bridge.sync();
    cached = false;
    const loading = phase === 'old-list' ? null : bridge.sync();
    const browser = held(w).browser;
    browser.visit(origin + '/callback');
    if (phase === 'confirmed-conflict') await bridge.readTaskGraph('other');
    if (phase === 'changed-before-list') codex.taskBoard = ChatState.taskBoardWithGraph(codex.taskBoard, other);
    if (phase === 'survivor-changed') codex.taskBoard = ChatState.taskBoardWithGraph(codex.taskBoard, graphOf(row));
    if (phase === 'new-candidate' || phase === 'unrelated') {
      const incoming = phase === 'unrelated' ? { ...row, pathPrefix: '/elsewhere' } : row;
      codex.taskBoard = ChatState.taskBoardWithGraph(codex.taskBoard, { ...graphOf(incoming), graphId: 'later' });
    }
    listing.resolve(result);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.join(), 'navigated', phase);
    if (phase === 'changed-before-delivery') codex.taskBoard = ChatState.taskBoardWithGraph(codex.taskBoard, other);
    navigation.resolve();
    await loading;
    await bridge.reporter().settled();
    const complete = ['one', 'near-limit', 'queued', 'unrelated'].includes(phase);
    assert.equal(events.join(), complete ? 'navigated,oauthCompleted' : 'navigated', phase);
    if (['old-list', 'changed-before-list', 'survivor-changed'].includes(phase)) {
      await bridge.sync();
      assert.equal(events.join(), 'navigated,oauthCompleted', phase);
    }
  }
});

test('an older landing cannot complete a new or ambiguous task on the same card and path', async () => {
  for (const change of ['new-frame', 'known-plus-new', 'ambiguous-list', 'new-full-graph', 'new-board', 'during-delivery']) {
    const w = world(), events = [], completed = [], waiting = Promise.withResolvers(), delivery = Promise.withResolvers();
    w.flag(true);
    const next = { ...row, graphId: 'next' };
    const incoming = { ...graphOf(next), graphId: next.graphId };
    const rows = ['known-plus-new', 'ambiguous-list'].includes(change) ? [row, next] : [next];
    const router = createAwaitGateRouter({ owner: 'local', bus: { subscribe: () => noop }, graph: {
      openGates: () => rows.map(gate => ({ graphId: gate.graphId, taskId: gate.taskId, gate: { ...gate, kind: 'oauth' } })),
      satisfyGate: target => completed.push(target.graphId),
    } });
    let reads = 0;
    const bridge = w.accountBridge(async (path, options) => {
      if (path === '/events/browser') {
        const body = JSON.parse(options.body);
        events.push(body.kind);
        if (body.kind === 'navigated' && change === 'during-delivery') await delivery.promise;
        return router.route({ id: 'event-' + events.length, at: new Date().toISOString(), topic: 'browser.' + body.kind,
          payload: { cardId: body.cardId, ...SurfaceState.browserEventLocation(body.url) } });
      }
      if (path === '/tasks/state?graphId=next') return { graph: incoming };
      assert.equal(path, '/v1/workflow/browser-awaits');
      if (++reads === 1) return waiting.promise;
      return { ok: true, awaits: rows };
    });
    if (change === 'known-plus-new') w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    const loading = bridge.sync();
    const browser = held(w).browser;
    browser.visit(origin + '/callback');
    if (change === 'during-delivery') {
      waiting.resolve({ ok: true, awaits: [row] });
      await new Promise(resolve => setImmediate(resolve));
    }
    if (change === 'new-full-graph') await bridge.readTaskGraph('next');
    else if (change === 'new-board') w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, incoming);
    else if (change !== 'ambiguous-list') bridge.frame(incoming);
    waiting.resolve({ ok: true, awaits: rows });
    delivery.resolve();
    await loading;
    await new Promise(resolve => setImmediate(resolve));
    await bridge.reporter().settled();
    assert.equal(events.join(), 'navigated', change);
    assert.equal(completed.length, 0, change);
    if (change === 'new-frame') {
      browser.visit(origin + '/callback/fresh');
      await bridge.reporter().settled();
      assert.equal(completed.join(), 'next');
    }
    router.close();
  }
});

test('a completion queued behind navigation still belongs to that one task at delivery', async () => {
  for (const phase of ['unchanged', 'replaced', 'overlap', 'signed-out']) {
    const w = world(), events = [], release = Promise.withResolvers();
    w.flag(true);
    confirmFirstAccount(w.state.codex);
    let rows = [row];
    const bridge = w.accountBridge(async (path, options) => {
      if (path === '/events/browser') {
        const { kind } = JSON.parse(options.body);
        events.push(kind);
        if (kind === 'navigated') await release.promise;
        return;
      }
      if (path === '/auth/signout') return { isLoggedIn: false };
      assert.equal(path, '/v1/workflow/browser-awaits');
      return { ok: true, awaits: rows };
    });
    await bridge.sync();
    const reporter = bridge.reporter();
    w.create()._xulBrowser.visit(origin + '/callback');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.join(), 'navigated');
    if (phase === 'signed-out') await bridge.signOut();
    if (phase === 'replaced' || phase === 'overlap') {
      const next = { ...row, graphId: 'later' };
      rows = phase === 'overlap' ? [row, next] : [next];
      await bridge.sync();
    }
    release.resolve();
    await reporter.settled();
    assert.equal(events.join(), phase === 'unchanged' ? 'navigated,oauthCompleted' : 'navigated', phase);
  }
});

test('a site-wide completion survives either refresh order only for its original, unique wait', async () => {
  for (const phase of ['navigation-first', 'list-first', 'held', 'held-list-first', 'empty', 'other-card', 'replaced', 'overlap',
    'cancelled', 'authority', 'reset', 'private', 'held-private', 'list-first-private', 'held-list-first-private',
    'list-first-auth', 'context', 'closed', 'off', 'failed']) {
    const w = world(), events = [], navigation = Promise.withResolvers(), refresh = Promise.withResolvers();
    w.flag(true);
    const site = { ...row, cardId: null }, next = { ...site, graphId: 'next' };
    let reads = 0;
    const bridge = w.accountBridge(async (path, options) => {
      if (path === '/events/browser') {
        const event = JSON.parse(options.body);
        events.push(event);
        if (event.kind === 'navigated') await navigation.promise;
        return;
      }
      if (path === '/tasks/state?graphId=g') return { graph: { ...graphOf(site), cancelRequested: true } };
      assert.equal(path, '/v1/workflow/browser-awaits');
      if (++reads === 2) return refresh.promise;
      return { ok: true, awaits: [site] };
    });
    await bridge.sync();
    const card = phase.startsWith('held') ? null : w.create();
    const browser = card ? card._xulBrowser : held(w).browser;
    const context = browser.browsingContext;
    browser.visit(origin + '/callback?code=discard');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.map(event => event.kind).join(), 'navigated', phase);
    const updating = bridge.sync();
    const listFirst = phase.includes('list-first');
    if (listFirst) {
      refresh.resolve({ ok: true, awaits: [site] });
      await updating;
      assert.equal(events.length, 1, phase);
      if (phase.endsWith('private')) context.usePrivateBrowsing = true;
      if (phase === 'list-first-auth') card.dataset.codexRole = 'auth';
    }
    navigation.resolve();
    await bridge.reporter().settled();
    if (!listFirst) {
      assert.equal(events.length, 1, phase);
      if (phase === 'cancelled') bridge.frame({ ...graphOf(site), cancelRequested: true });
      if (phase === 'authority') w.bumpAuthority();
      if (phase === 'reset') w.resetBrowserBackgroundAwaits();
      if (phase.endsWith('private')) context.usePrivateBrowsing = true;
      if (phase === 'context') browser.browsingContext = { id: 42 };
      if (phase === 'closed') w.closeCanvasCard(card);
      if (phase === 'off') w.flag(false);
      const awaits = phase === 'empty' ? [] : phase === 'replaced' ? [next] : phase === 'overlap' ? [site, next]
        : phase === 'other-card' ? [{ ...site, cardId: 'different' }] : [site];
      refresh.resolve({ ok: phase !== 'failed', awaits });
      await updating;
    }
    if (phase.endsWith('private')) assert.equal(browser.browsingContext === context, true, phase);
    const complete = ['navigation-first', 'list-first', 'held', 'held-list-first'].includes(phase);
    const expected = complete ? 'navigated,oauthCompleted' : 'navigated';
    assert.equal(events.map(event => event.kind).join(), expected, phase);
    if (complete) browser.visit(origin + '/callback?again=yes');
    await bridge.sync();
    await bridge.reporter().settled();
    assert.equal(events.map(event => event.kind).join(), expected, phase);
    assert.equal(events.every(event => event.url === origin + '/callback'), true, phase);
  }
});

test('successful sign-out retires the old reporter, board, protections and replies before a new account connects', async () => {
  for (const mixed of [false, true]) {
    const w = world(), events = [], listing = Promise.withResolvers(), graphRead = Promise.withResolvers(), action = Promise.withResolvers();
    w.flag(true);
    const codex = w.state.codex;
    confirmFirstAccount(codex);
    if (mixed) codex.threads = [{ id: 'another-room', engineId: 'claude', messages: [] }];
    const payload = { graph: graphOf(row), native: { boardId: 'board', scope: {
      graphId: 'g', requestId: 'request', runId: 'run', parentTaskId: null, requestedBy: 'local-user',
    } } };
    codex.taskBoard = ChatState.taskBoardWithState(null, payload);
    let reads = 0, sent = 0, listSignal;
    const bridge = w.accountBridge(async (path, options) => {
      if (path === '/events/browser') return events.push(JSON.parse(options.body).kind);
      if (path === '/tasks/state?graphId=g') return graphRead.promise;
      if (path === '/tasks/continue') { sent++; return action.promise; }
      if (path === '/auth/signout') return { isLoggedIn: false };
      assert.equal(path, '/v1/workflow/browser-awaits');
      if (++reads === 2) { listSignal = options.signal; return listing.promise; }
      return { ok: true, awaits: reads === 1 ? [row] : [] };
    });
    const previous = bridge.reporter();
    previous.graph(payload.graph);
    // This graph has already aged out of the visible task board.
    previous.graph({ ...graphOf(row), graphId: 'older' });
    await bridge.sync();
    const { browser } = held(w);
    assert.equal(w.state.browserBackgroundPool.stats().protectedCount, 1);
    const loading = bridge.sync(), reading = bridge.readTaskGraph('g'), continuing = bridge.continueTaskGate('g', 't', 'login');
    assert.equal(sent, 1);
    browser.visit(origin + '/other');
    await previous.settled();
    await bridge.signOut();
    assert.equal(codex.codexAccountKey, null);
    assert.equal(codex.taskBoard.graphs.length, 0);
    assert.equal(codex.taskContinue, null);
    assert.equal(listSignal.aborted, true);
    assert.equal(w.state._openBrowserAwaits === undefined, true);
    assert.equal(w.state.browserBackgroundPool.stats().protectedCount, 0);
    assert.equal(bridge.reporter().openGateCount(), 0);
    bridge.update({ connected: true, authStatus: { isLoggedIn: true, accountId: 'secondary', authMode: 'oauth' } });
    await bridge.sync();
    listing.resolve({ ok: true, awaits: [row] });
    graphRead.resolve(payload);
    action.resolve(payload);
    await Promise.all([loading, reading, continuing]);
    assert.equal(codex.taskBoard.graphs.length, 0);
    assert.equal(bridge.reporter().openGateCount(), 0);
    assert.equal(w.state._openBrowserAwaits.length, 0);
    browser.visit(origin + '/other');
    browser.visit(origin + '/callback');
    await bridge.reporter().settled();
    assert.equal(events.join(), 'navigated,navigated,navigated');
  }
});

test('a failed sign-out and an off session keep their existing task state', async () => {
  for (const enabled of [true, false]) {
    const w = world();
    w.flag(enabled);
    confirmFirstAccount(w.state.codex);
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    const bridge = w.accountBridge(async path => {
      if (path === '/auth/signout') {
        if (enabled) throw new Error('unavailable');
        return { isLoggedIn: false };
      }
      assert.equal(path, '/v1/workflow/browser-awaits');
      return { ok: true, awaits: [row] };
    });
    bridge.reporter().graph(graphOf(row));
    if (enabled) await bridge.sync();
    await bridge.signOut();
    assert.equal(bridge.reporter().openGateCount(), 1);
    assert.equal(w.state.codex.taskBoard.graphs.length, 1);
    assert.equal(w.state._openBrowserAwaits?.length, enabled ? 1 : undefined);
  }
});

test('stream readiness recovers only a missing first list, once per connection', async () => {
  for (const phase of ['missing', 'empty', 'pending', 'failure-after-ready', 'still-failing', 'off', 'offline']) {
    const w = world();
    w.flag(true);
    let reads = 0, release;
    const fetchJson = async () => {
      reads++;
      if (reads === 1 && ['pending', 'failure-after-ready'].includes(phase)) await new Promise(done => { release = done; });
      if (phase === 'still-failing' || (reads === 1 && ['missing', 'failure-after-ready'].includes(phase))) throw new Error('unavailable');
      return { ok: true, awaits: phase === 'empty' ? [] : [row] };
    };
    if (phase === 'off') w.flag(false);
    if (phase === 'offline') w.state.codex.connected = false;
    if (!['off', 'offline'].includes(phase)) {
      const initial = w.syncBrowserBackgroundAwaits(fetchJson);
      if (release) {
        await w.ready(fetchJson);
        assert.equal(reads, 1, phase);
        release();
      }
      await initial;
    }
    await w.ready(fetchJson);
    await w.ready(fetchJson);
    if (phase === 'off' || phase === 'offline') assert.equal(reads, 0, phase);
    else {
      assert.equal(reads, ['missing', 'failure-after-ready', 'still-failing'].includes(phase) ? 2 : 1, phase);
      assert.equal(w.state._openBrowserAwaits?.length, phase === 'empty' ? 0 : phase === 'still-failing' ? undefined : 1, phase);
    }
  }
});

test('startup recovers once per cause when stream readiness and first identity overlap', async () => {
  for (const phase of ['ready-first', 'identity-first', 'still-failing', 'switched', 'off', 'disconnected']) {
    const w = world();
    w.flag(true);
    const card = w.create();
    let reads = 0, release;
    const fetchJson = async () => {
      reads++;
      if (reads === 1) await new Promise(resolve => { release = resolve; });
      if (reads === (phase === 'identity-first' ? 1 : 2)) {
        w.state.codex.codexAccountKey = 'confirmed';
        return { ok: true, awaits: [{ ...row, cardId: 'old' }] };
      }
      if (reads < 3 || phase === 'still-failing') throw new Error('unavailable');
      if (phase === 'switched') w.state.codex.codexAccountKey = 'different';
      if (phase === 'off') w.flag(false);
      if (phase === 'disconnected') w.state.codex.connected = false;
      return { ok: true, awaits: [row] };
    };
    const pending = w.syncBrowserBackgroundAwaits(fetchJson);
    await w.ready(fetchJson);
    release();
    await pending;
    await w.ready(fetchJson);
    assert.equal(reads, 3, phase);
    const recovered = phase.endsWith('-first');
    assert.equal(w.state._openBrowserAwaits?.[0]?.cardId, recovered ? row.cardId : undefined, phase);
    if (recovered) {
      card._deskWindowShell.requestClose();
      assert.equal(!!w.byTest('browser-close-confirm'), true, phase);
    }
  }
});

test('an opener navigation before a popup closes cannot become its follow-up when the wait read ends', async () => {
  for (const hidden of [false, true]) {
    const w = world(), events = [], satisfied = [];
    const gate = { kind: 'oauth', ...row };
    const graph = { openGates: () => [{ graphId: row.graphId, taskId: row.taskId, gate }],
      satisfyGate: args => satisfied.push(args.gateId) };
    const router = createAwaitGateRouter({ graph, bus: { subscribe: () => noop }, owner: 'local' });
    const post = body => {
      events.push(body.kind);
      return router.route({ id: 'event-' + events.length, seq: events.length, topic: 'browser.' + body.kind, at: new Date().toISOString(),
        payload: { cardId: body.cardId, openerCardId: body.openerCardId, closedBy: body.closedBy, ...SurfaceState.browserEventLocation(body.url) } });
    };
    const workflow = SurfaceState.createBrowserWorkflowReporter({ post });
    Object.assign(w.state.codexBridge, { reportBrowserLocation: workflow.location, reportBrowserPopupClosed: workflow.popupClosed });
    w.flag(true);
    await w.sync([], workflow);
    const opener = w.create(), browser = opener._xulBrowser;
    const popup = w.create({ popupOpenerCardId: opener.id }), child = popup._xulBrowser;
    if (hidden) {
      opener._egdToolBusy = popup._egdToolBusy = 1;
      w.detachBrowserCardToBackground(opener);
      w.detachBrowserCardToBackground(popup);
    }
    const finish = delayedRead(w, workflow, null, post);
    browser.visit(origin + '/before');
    child.dispatch('DOMWindowClose');
    await workflow.settled();
    assert.equal(events.join(), 'navigated,popupClosed');
    await finish([row]);
    await workflow.settled();
    assert.equal(events.join(), 'navigated,popupClosed');
    assert.equal(satisfied.length, 0);
    browser.visit(origin + '/after');
    await workflow.settled();
    assert.equal(satisfied.join(), 'login');
    router.close();
  }
});

test('held pages retire grants on the first disallowed landing, including expiry and authority changes', async () => {
  for (const change of ['site', 'port', 'downgrade', 'allowed', 'expired', 'authority', 'container', 'blocked']) {
    const w = world();
    w.flag(true);
    await w.sync([row]);
    const card = w.create(), browser = card._xulBrowser;
    const grant = { ...card._browserControls.toolBinding('account'), clientThreadId: 'room', site: origin, secure: true, grantedAt: w.log.now };
    const bound = { clientThreadId: 'room', binding: { cardId: card.id }, permission: 'interact' };
    w.granted.set('room' + card.id, grant);
    w.runs.set('active', bound);
    w.selections.set('unused', { threadId: 'room', cardId: card.id, permission: 'interact' });
    w.sites.set('room', new Set(['https://approved.example']));
    card._browserControls.toolSetNavigationGuard({ fromUrl: origin, allowed: () => ({ allowed: false }) });
    w.detachBrowserCardToBackground(card);
    if (change !== 'blocked') w.log.now += 20001;
    if (change === 'authority') w.bumpAuthority();
    if (change === 'container') browser.browsingContext.originAttributes.userContextId = 3;
    if (change === 'expired') w.log.now += BrowserGrant.BROWSER_GRANT_IDLE_MS;
    const urls = { site: 'https://outside.example', port: origin + ':8443', downgrade: 'http://login.example',
      allowed: 'https://approved.example', blocked: 'https://outside.example' };
    browser.visit(urls[change] || origin + '/step');
    const reason = { site: 'site-changed', port: 'site-changed', downgrade: 'site-changed', expired: 'idle',
      authority: 'account-changed', container: 'card-changed' }[change];
    assert.equal(bound.over, reason, change);
    assert.equal(w.selections.size, reason ? 0 : 1, change);
    assert.equal(w.granted.size, reason ? 0 : 1, change);
    browser.browsingContext.originAttributes.userContextId = 0;
    browser.visit(origin);
    w.reattachBackgroundBrowser(card.id);
    assert.equal(!!w.browserToolGrantHolds('room', card.id, true), !reason, change);
  }
});

test('a fresh full graph restores a named target beyond the reconnect cap, excluding stale reads', async () => {
  const cap = Array.from({ length: 64 }, (_, i) => ({ ...row, graphId: 'other-' + i, cardId: 'other-' + i }));
  for (const change of ['fresh', 'new-frame', 'wrong-account', 'disconnected', 'off']) {
    const w = world(), posted = [];
    const workflow = SurfaceState.createBrowserWorkflowReporter({ post: body => posted.push(body.kind) });
    w.state.codexBridge.reportBrowserLocation = workflow.location;
    w.flag(true);
    w.state.codex.codexAccountKey = 'signed-in';
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    await w.sync([row], workflow, graphOf(row));
    const first = held(w), second = held(w);
    w.resetBrowserBackgroundAwaits();
    await w.sync(cap, workflow);
    assert.equal(w.state.browserBackgroundPool.stats().protectedCount, 0);
    let respond;
    const read = w.graphReader(path => {
      assert.equal(path, '/tasks/state?graphId=g');
      return new Promise(resolve => { respond = resolve; });
    }, workflow);
    const pending = read('g');
    if (change === 'new-frame') w.state.codex.taskBoard = ChatState.taskBoardWithGraph(w.state.codex.taskBoard, graphOf(row));
    if (change === 'wrong-account') w.state.codex.codexAccountKey = 'changed';
    if (change === 'disconnected') w.state.codex.connected = false;
    if (change === 'off') w.flag(false);
    respond({ graph: graphOf(row) });
    await pending;
    assert.equal(w.state.browserBackgroundPool?.stats().protectedCount || 0, Number(change === 'fresh'), change);
    if (change === 'fresh') {
      first.browser.visit(origin + '/callback');
      await workflow.settled();
      assert.equal(posted.join(), 'navigated,oauthCompleted');
      w.openTaskGateTarget('g', 't', 'login');
      assert.equal(w.byId(first.card.id)?._xulBrowser === first.browser, true);
      assert.equal(w.state.browserBackgroundPool.hasCardId(second.card.id), true);
    }
  }
});

test('reconnect reports navigation despite old reporter gates and waits for the current card binding', async () => {
  for (const change of ['same', 'different', 'cancelled']) {
    const w = world(), events = [];
    const post = body => events.push(body.kind);
    const workflow = SurfaceState.createBrowserWorkflowReporter({ post });
    w.state.codexBridge.reportBrowserLocation = workflow.location;
    w.flag(true);
    workflow.graph(graphOf(row));
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    await w.sync([row], workflow, graphOf(row));
    const { browser } = held(w);
    w.state.codex.connected = false;
    w.resetBrowserBackgroundAwaits();
    w.state.codex.connected = true;
    const finish = delayedRead(w, workflow, null, post);
    browser.visit(origin + '/callback');
    await workflow.settled();
    assert.equal(events.join(), 'navigated', change);
    if (change === 'cancelled') w.resetBrowserBackgroundAwaits();
    await finish([{ ...row, cardId: change === 'different' ? 'other' : row.cardId }]);
    await workflow.settled();
    assert.equal(events.join(), change === 'same' ? 'navigated,oauthCompleted' : 'navigated', change);
  }
});

function confirmFirstAccount(codex) {
  codex.authStatus = { isLoggedIn: true, accountId: 'primary', authMode: 'oauth' };
  codex.codexAccountKey = ChatState.codexAccountKey(codex.authStatus);
}

test('first identity cannot restart a superseded graph read in another room, view or epoch', async () => {
  for (const change of ['room', 'binding', 'profile', 'epoch', 'view', 'new-frame', 'reset', 'offline', 'off']) {
    const w = world(), codex = w.state.codex;
    w.flag(true);
    await w.sync([]);
    codex.threads = [{ id: 'one', clientBindingId: 'original' }, { id: 'two' }];
    codex.activeThreadId = 'one';
    if (change === 'profile') {
      codex.roomAccountMode = 'on';
      codex.threads[0].engineProfileId = 'secondary';
      codex.engines = [{ id: 'codex', profiles: [{ id: 'secondary', auth: { status: 'signedIn' } }] }];
    }
    codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    let reads = 0, resolve;
    const read = w.graphReader(() => {
      if (++reads > 1) return Promise.resolve({ graph: graphOf(row) });
      return new Promise(done => { resolve = done; });
    }, SurfaceState.createBrowserWorkflowReporter({ post: assert.fail }));
    const pending = read('g');
    if (change === 'room') codex.activeThreadId = 'two';
    if (change === 'binding') codex.threads[0].clientBindingId = 'changed';
    if (change === 'profile') codex.engines[0].profiles[0].auth.status = 'signedOut';
    if (change === 'epoch') w.epochScope.reset('codex');
    if (change === 'view') w.taskAnswers.dispose();
    if (change === 'new-frame') codex.taskBoard = ChatState.taskBoardWithGraph(codex.taskBoard, graphOf(row));
    if (change === 'reset') w.resetBrowserBackgroundAwaits();
    if (change === 'offline') codex.connected = false;
    if (change === 'off') w.flag(false);
    confirmFirstAccount(codex);
    resolve({ graph: graphOf(row) });
    await pending;
    assert.equal(reads, 1, change);
  }
});

test('a held callback and a capped read meet a fresh full graph in either order, exactly once', async () => {
  for (const phase of ['first-identity', 'graph-first', 'list-first', 'after-list', 'off-before-delivery']) {
    const w = world(), events = [];
    const post = body => events.push(body);
    const workflow = SurfaceState.createBrowserWorkflowReporter({ post });
    w.state.codexBridge.reportBrowserLocation = workflow.location;
    w.flag(true);
    await w.sync([], workflow);
    const { browser, card } = held(w);
    w.state.codex.threads = [{ id: 'one', clientBindingId: 'original' }];
    w.state.codex.activeThreadId = 'one';
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    workflow.graph(graphOf(row));
    if (phase !== 'after-list') w.resetBrowserBackgroundAwaits();
    const cap = Array.from({ length: 64 }, (_, i) => ({ ...row, graphId: 'other-' + i, cardId: 'other-' + i }));
    let respond, reads = 0;
    const read = w.graphReader((path, options) => {
      if (path === '/events/browser') return post(JSON.parse(options.body));
      if (++reads === 1) return new Promise(resolve => { respond = resolve; });
      return Promise.resolve({ graph: graphOf(row) });
    }, workflow);
    const finish = delayedRead(w, workflow, null, post);
    const graph = read('g');
    if (phase === 'first-identity') {
      await finish(cap);
      confirmFirstAccount(w.state.codex);
    }
    if (phase === 'after-list') await finish(cap);
    browser.visit(origin + '/callback?code=discard');
    await workflow.settled();
    assert.equal(events.map(event => event.kind).join(), 'navigated');
    if (phase === 'list-first') await finish(cap);
    if (phase === 'off-before-delivery') w.flag(false);
    respond({ graph: graphOf(phase === 'first-identity' ? { ...row, cardId: 'old' } : row) });
    await graph;
    if (!['list-first', 'after-list', 'first-identity'].includes(phase)) await finish(cap);
    if (phase !== 'off-before-delivery') {
      assert.equal(reads, phase === 'first-identity' ? 2 : 1);
      assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
      await workflow.settled();
      assert.equal(events.map(event => event.kind).join(), 'navigated,oauthCompleted', phase);
      assert.equal(events[1].url, origin + '/callback');
    } else assert.equal(events.length, 1);
  }
});

test('a delayed callback cannot satisfy a different replacement gate or a malformed prefix', async () => {
  for (const change of ['replacement', 'invalid-prefix']) {
    const w = world(), events = [];
    const post = body => events.push(body.kind);
    const workflow = SurfaceState.createBrowserWorkflowReporter({ post });
    w.state.codexBridge.reportBrowserLocation = workflow.location;
    w.flag(true);
    await w.sync([], workflow);
    const { browser } = held(w);
    if (change === 'replacement') w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(row));
    const finish = delayedRead(w, workflow, null, post);
    browser.visit(origin + '/callback');
    const next = change === 'replacement' ? { ...row, gateId: 'other' } : { ...row, pathPrefix: '/' };
    w.state.codex.taskBoard = ChatState.taskBoardWithGraph(null, graphOf(next));
    await finish([next]);
    await workflow.settled();
    assert.equal(events.join(), 'navigated', change);
  }
});

const browserEvents = ['DOMWillOpenModalDialog', 'DOMModalDialogClosed', 'loadstart', 'DOMContentLoaded', 'load', 'pageshow', 'DOMTitleChanged', 'pagetitlechanged',
  'DOMWindowClose', 'FullZoomChange', 'TextZoomChange', 'wheel'];
for (const fail of browserEvents) {
  test('a partial ' + fail + ' registration rolls back and retries with one popup close listener', async () => {
    const w = world();
    w.flag(true);
    await w.sync([row]);
    const { card, browser, context } = held(w, { popupOpenerCardId: 'parent' });
    const add = browser.addEventListener, timers = w.timers.size;
    browser.addEventListener = function (type, ...args) {
      add.call(this, type, ...args);
      if (type === fail) throw new Error('registration failed');
    };
    assert.equal(!!w.reattachBackgroundBrowser(card.id), false);
    assert.equal(browser.isConnected && browser.browsingContext === context, true);
    assert.equal(w.state.browserBackgroundPool.hasCardId(card.id), true);
    assert.equal(w.progress.size, 1);
    assert.equal(w.timers.size, timers);
    for (const type of browserEvents) assert.equal(count(browser, type), Number(type === 'DOMWindowClose'), type);
    browser.addEventListener = add;
    assert.equal(w.reattachBackgroundBrowser(card.id)?._xulBrowser === browser, true);
    for (const type of browserEvents) assert.equal(count(browser, type), 1, type);
    browser.dispatch('DOMWindowClose');
    browser.dispatch('DOMWindowClose');
    assert.equal(w.sent.filter(call => call[0] === 'popup' && call[3].closedBy === 'page').length, 1);
    assert.equal(w.progress.size, 0);
  });
}

test('only browser tiles consult the live close policy, even when enabled after folding', async () => {
  const tileClose = new Function('root', 'kind', 'requestClose', 'syncCardMinimizedTile',
    'const next = true;\n' + between("      const syncTile = () => {\n        if (typeof syncCardMinimizedTile === 'function') {\n          syncCardMinimizedTile(root,",
      '      if (next) {\n        syncTile();') + 'syncTile();');
  const w = world();
  let close, confirmed = 0, original = 0;
  const capture = (_root, _next, options) => { close = options.onClose; };
  const terminal = w.el('div');
  terminal._deskWindowShell = { requestClose() { confirmed++; } };
  tileClose(terminal, 'terminal', () => original++, capture);
  close();
  assert.equal(original, 1);
  assert.equal(confirmed, 0);
  const card = w.create();
  tileClose(card, 'browser', card._deskWindowShell.requestClose, capture);
  w.flag(true);
  await w.sync([row]);
  close();
  assert.equal(!!w.byTest('browser-close-confirm'), true);
  w.flag(false);
  close();
  assert.equal(card.isConnected, false);
});

test('only a committed return takes focus and ordinary foreground and background activation stay distinct', async () => {
  const w = world();
  w.create();
  const card = w.create({ background: true });
  w.flag(true);
  await w.sync();
  w.detachBrowserCardToBackground(card);
  w.log.fail = 'throw';
  assert.equal(!!w.reattachBackgroundBrowser(card.id), false);
  assert.equal(w.log.focus.length, 0);
  w.log.fail = null;
  const restored = w.reattachBackgroundBrowser(card.id);
  assert.equal(w.log.activations.join(), 'true,false,false,false');
  assert.equal(w.log.reveals, 1);
  assert.equal(w.log.focus.join(), 'false');
  assert.equal(w.focused() === restored, true);
});

test('the only CSS addition follows the frozen authoring section and uses existing tokens', () => {
  const start = css.indexOf('/* EGD-DESIGN-V9-BROWSERBGLIVE-BEGIN */');
  const end = css.indexOf('/* EGD-DESIGN-V9-BROWSERBGLIVE-END */');
  const before = css.slice(0, start);
  // Include the complete integrated authoring section and the separator.
  assert.equal(Buffer.byteLength(before), 2344248);
  assert.equal(createHash('sha256').update(before).digest('hex'),
    '1a0d06859f9c1ad5627abbb6f49b10e5213c0e08cf38d6aed64810abc83cb514');
  assert.ok(before.trimEnd().endsWith('/* EGD-DESIGN-V9-DESKAUTHORING-END */'));
  assert.ok(end > start && css.slice(end).trim().endsWith('/* ==== EGD-DESIGN-VIRTUAL-END ==== */'));
  const block = css.slice(start, end);
  assert.doesNotMatch(block, /:has\(|!important|backdrop-filter|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  // The last action owns the same right column before and after confirmation.
  assert.match(block, /\.egd-bg-browser-footer:not\(:empty\)\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) [\d.]+em/);
  assert.match(block, /\.egd-bg-browser-footer > button:last-child\s*\{[^}]*grid-column: 2/);
  assert.match(block, /\.egd-bg-browser-footer > button:not\(:last-child\)\s*\{[^}]*grid-column: 1/);
  assert.match(block, /\[data-testid="bg-browser-reattach"\]\s*\{[^}]*background: var\(--egd-primary\)/);
  assert.match(block, /\[data-testid="bg-browser-kill"\]\s*\{[^}]*border-color: transparent/);
  assert.match(block, /\.egd-reopen-chip\[data-closed-browser\]\s*\{[^}]*width: max-content/);
  assert.match(block, /\[data-closed-browser\] > \.egd-reopen-chip-name\s*\{[^}]*display: block/);
  assert.match(block, /prefers-contrast: more/);
  assert.match(block, /data-egd-motion="reduce"/);
  assert.doesNotMatch(between('// EGD-BROWSER-BG-LIVE-BEGIN', '// EGD-BROWSER-BG-LIVE-END'), /innerHTML|window\.__egdesk/);
});
