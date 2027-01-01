import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeBoardTopography,
  resolveContextualPlacement,
} from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import { findResultCardMessage } from '../overlay/resources/EGDeskChatState.sys.mjs';
import { isUntouchedStartBrowserOnly } from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as ChangeReview from '../overlay/resources/EGDeskChangeReview.mjs';
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_PATH = path.join(HERE, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_PATH, 'utf8');

function extractBalancedBlock(source, startMarker, braceFromOffset = 0) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found: ${startMarker}`);
  const braceStart = source.indexOf('{', start + braceFromOffset);
  assert.ok(braceStart >= 0, `opening brace not found after: ${startMarker}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (!inDouble && !inTemplate && ch === "'") { inSingle = !inSingle; continue; }
    if (!inSingle && !inTemplate && ch === '"') { inDouble = !inDouble; continue; }
    if (!inSingle && !inDouble && ch === '`') { inTemplate = !inTemplate; continue; }
    if (inSingle || inDouble || inTemplate) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated block for ${startMarker}`);
}

test('C1-1/C1-2/C1-4: overlapping-token topic conflict, update-existing conflict, and whitespace explicit id do not overwrite wrong card', () => {
  const cards = [
    { id: 'card-anchor', kind: 'file', x: 80, y: 120, width: 320, height: 220, title: 'Data' },
    {
      id: 'widget-sales',
      kind: 'widget',
      x: 460,
      y: 120,
      width: 340,
      height: 220,
      title: '2026 Q3 Sales Report',
      topic: '2026 q3 sales report',
      anchorIds: ['card-anchor'],
    },
  ];
  const topo = computeBoardTopography({
    cards,
    connectors: [{ id: 'c1', from: 'card-anchor', to: 'widget-sales', kind: 'causal' }],
    viewport: { x: 0, y: 0, width: 1600, height: 900, zoom: 1 },
  });

  // C1-1: Jaccard = 3/5 = 0.6 ("2026", "q3", "report") must still be a topic conflict
  const autoConflict = resolveContextualPlacement(topo, {
    anchorIds: ['card-anchor'],
    title: '2026 Q3 Sales Report',
    topic: '2026 q3 hiring report',
    relation: 'auto',
    size: { width: 340, height: 220 },
  });
  assert.equal(autoConflict.action, 'place');
  assert.notEqual(autoConflict.updateExistingCandidate?.reason, 'topic-and-anchor-match');

  // C1-2: relation update-existing without explicit ID must not overwrite a conflicting explicit topic
  const forcedConflict = resolveContextualPlacement(topo, {
    anchorIds: ['card-anchor'],
    topic: 'hiring',
    title: 'Hiring Summary',
    relation: 'update-existing',
    size: { width: 340, height: 220 },
  });
  assert.equal(forcedConflict.action, 'place');

  // C1-4: whitespace-only explicit updateExistingCandidate must not fall back to auto-matching another card
  const whitespaceId = resolveContextualPlacement(topo, {
    anchorIds: ['card-anchor'],
    topic: '2026 q3 sales report',
    title: '2026 Q3 Sales Report',
    relation: 'auto',
    updateExistingCandidate: '   ',
    size: { width: 340, height: 220 },
  });
  assert.equal(whitespaceId.action, 'place');
  assert.equal(whitespaceId.updateExistingCandidate, null);
});

test('C2-1: openPublishedOutput rejects late response if room was deleted and recreated with same threadId but new conversationId', async () => {
  const openSig = 'async openPublishedOutput(threadId, messageId, output, options = {}) {';
  const fnSrc = extractBalancedBlock(surfaceSource, openSig, openSig.length - 1);
  let resolveFetch = null;
  const spawned = [];
  const state = {
    codex: {
      threads: [{
        id: 'room-1',
        conversationId: 'conv-OLD',
        messages: [{ id: 'msg-1', role: 'assistant', outputs: [{ id: 'out-1', outputKey: 'k1' }] }],
      }],
    },
    resultCardPlacement: null,
  };
  const runOpen = new Function(
    'state', 'getCodexThreadById', 'ChatState', 'fetchJson', 'codexMessageAuthorLabel', 'spawnResultCard',
    `const bridge = { ${fnSrc} }; return bridge;`,
  );
  const bridge = runOpen(
    state,
    (codex, id) => codex.threads.find(t => t.id === id) || null,
    {
      publishedOutputRecord: (o) => ({ id: o.id, outputKey: o.outputKey || 'k1', conversationId: o.conversationId || '' }),
      chatContextRequestScope: () => ({ engineId: 'codex' }),
      publishedOutputCardRecord: (thread, message, out, markdown) => ({ title: out.id, text: markdown, threadId: thread.id, conversationId: thread.conversationId }),
    },
    () => new Promise(resolve => { resolveFetch = resolve; }),
    () => 'Codex',
    (args) => { spawned.push(args); return { id: 'card-1' }; },
  );

  const pending = bridge.openPublishedOutput('room-1', 'msg-1', { id: 'out-1', outputKey: 'k1' });
  // Simulate room deletion + recreation with the same threadId and a new conversationId
  state.codex.threads = [{
    id: 'room-1',
    conversationId: 'conv-NEW',
    messages: [{ id: 'msg-1', role: 'assistant', outputs: [{ id: 'out-1', outputKey: 'k1' }] }],
  }];
  resolveFetch({ output: { id: 'out-1' }, markdown: 'stale body' });
  const card = await pending;
  assert.equal(card, null);
  assert.equal(spawned.length, 0);
});

test('C2-2: findResultCardMessage prefers assistant outputId message over a user message matching source.messageId', () => {
  const userMsg = { id: 'shared-id', role: 'user', text: 'question' };
  const assistantMsg = { id: 'asst-1', role: 'assistant', answerId: 'ans-1', outputs: [{ id: 'out-1', versions: [] }] };
  const thread = { id: 't1', conversationId: 'c1', messages: [userMsg, assistantMsg] };
  const found = findResultCardMessage([thread], {
    threadId: 't1',
    conversationId: 'c1',
    messageId: 'shared-id',
    outputId: 'out-1',
  });
  assert.equal(found?.message, assistantMsg);
});

test('C4-1/C4-2/C4-3: collapsed widget update syncs restore size without mutating collapsed inline size or clobbering 96x96, and undo restores it', () => {
  const updateStart = surfaceSource.indexOf("existingCard.classList?.toggle?.('egd-widget-card-artboard', chromeless);");
  assert.ok(updateStart > 0);
  const updateSlice = surfaceSource.slice(updateStart, updateStart + 4200);
  // C4-2: collapsed card must not call applyPersistentEntityGeometry directly when expanding recommended size
  assert.match(updateSlice, /if\s*\(\s*canExpand\s*\)\s*\{[\s\S]*?egd-card-collapsed/);
  // C4-1: must gate restore geometry sync on whether expansion/repair actually happened
  assert.match(updateSlice, /collapsedRestoreTarget|geomExpandedOrRepaired|didExpand|syncCollapsedCardRestoreSize/);
  // C4-3: updatedWidgets snapshot & applyAtomicUndoGroup must preserve restore geometry for collapsed widgets
  const undoFn = extractBalancedBlock(surfaceSource, 'state.applyAtomicUndoGroup = (payload) => {');
  assert.match(undoFn, /restoreGeometry|restoreSize/);
});

test('C5-1/C5-2: getTitle respects selector priority order and widget update + atomic undo sync edgeContextBar', () => {
  const match = surfaceSource.match(/getTitle:\s*\(card\)\s*=>\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(match);
  const getTitle = new Function('card', match[1]);

  const cardWithNestedCardTitle = {
    id: 'egd-widget-card-2',
    querySelector(sel) {
      if (sel === '.egd-widget-card-title') return { textContent: '위젯 실제 제목' };
      if (sel === '.egd-card-title') return { textContent: '하위 내부 라벨' };
      // Simulate DOM-order bug: comma selector returns inner .egd-card-title first
      if (sel.includes(',')) return { textContent: '하위 내부 라벨' };
      return null;
    },
  };
  assert.equal(getTitle(cardWithNestedCardTitle), '위젯 실제 제목');

  const updateMarkIdx = surfaceSource.indexOf("markAgendaDirty('widget-update', existingCard);");
  assert.ok(updateMarkIdx > 0);
  assert.match(surfaceSource.slice(updateMarkIdx, updateMarkIdx + 240), /state\.edgeContextBar\?\.sync\?\.\(\)/);

  const undoFn = extractBalancedBlock(surfaceSource, 'state.applyAtomicUndoGroup = (payload) => {');
  assert.match(undoFn, /state\.edgeContextBar\?\.sync\?\.\(\)/);
});

test('C6-1: isUntouchedStartBrowserOnly returns false when boardProjections has entries', () => {
  const session = {
    surface: { hasEnteredDesk: false },
    cards: [{ id: 'b1', kind: 'browser', url: 'about:blank' }],
    boardProjections: { projections: { 'board-1': { id: 'p1' } } },
  };
  assert.equal(isUntouchedStartBrowserOnly(session), false);
});

test('C6-2: expandToSpatialCanvas failure while brief A is already expanded does not restore side dock', () => {
  const restoreCalls = [];
  let expandResult = true;
  const dock = {
    isPinned: () => true,
    setTabHidden: (id, hidden) => restoreCalls.push(['hide', id, hidden]),
    setStackItemCollapsed: (id, collapsed) => restoreCalls.push(['stack', id, collapsed]),
    setCollapsed: (collapsed) => restoreCalls.push(['collapsed', collapsed]),
    selectTab: (id) => restoreCalls.push(['select', id]),
  };
  const host = createVisualBriefHost({
    enabled: true,
    hostMode: 'side-dock',
    getSideDock: () => dock,
    onSpatialExpand: () => expandResult,
  });

  // Expand brief A first (succeeds)
  assert.equal(host.expandToSpatialCanvas({ id: 'brief-A', blocks: [] }), true);
  restoreCalls.length = 0;

  // Attempt to expand brief B (fails) while A is already expanded
  expandResult = false;
  assert.equal(host.expandToSpatialCanvas({ id: 'brief-B', blocks: [] }), false);
  const unhidden = restoreCalls.filter(c => (c[0] === 'hide' && c[2] === false) || (c[0] === 'collapsed' && c[1] === false));
  assert.equal(unhidden.length, 0, 'must not restore side dock when brief A remains expanded');
});

test('C6-3: delayed first-run URL focus aborts when user clicked empty canvas (document.body) after initial focus', () => {
  const startMarker = 'let card = document.getElementById(state.surface.browserCardId)';
  const endMarker = 'if (!focusInitialBrowser)';
  const startIdx = surfaceSource.indexOf(startMarker);
  const endIdx = surfaceSource.indexOf(endMarker, startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const block = surfaceSource.slice(startIdx, endIdx).replace(/\}\s*$/, '');

  let focusCalls = 0;
  const timers = [];
  const body = { id: 'body' };
  const urlInput = { value: 'chrome://userchrome/content/egdesk-start.html', placeholder: '', focus() { focusCalls += 1; } };
  const browserCard = { id: 'egd-browser-card-1', isConnected: true, querySelector: (sel) => (sel === '.egd-card-url' ? urlInput : null) };
  const state = { surface: { browserCardId: 'egd-browser-card-1', initialBrowserFocus: true } };
  const doc = {
    body,
    documentElement: { id: 'html' },
    activeElement: urlInput,
    hasFocus: () => true,
    getElementById: (id) => (id === 'egd-browser-card-1' ? browserCard : null),
    querySelector: () => browserCard,
  };
  const runBranch = new Function(
    'document', 'window', 'state', 'launchPlan', 'EGDESK_START_URI', 'spawnBrowserCard', 'focusInitialBrowserCard',
    block,
  );
  runBranch(doc, { setTimeout: (fn) => timers.push(fn) }, state, null, 'chrome://userchrome/content/egdesk-start.html', () => browserCard, () => true);
  // User clicks empty canvas, moving focus from urlInput to document.body
  doc.activeElement = body;
  timers.shift()();
  assert.equal(focusCalls, 0);
});

test('C6-3b: first-run URL focus still lands when launch itself dropped the focus from the hidden Firefox address bar to the page', () => {
  const startIdx = surfaceSource.indexOf('let card = document.getElementById(state.surface.browserCardId)');
  const endIdx = surfaceSource.indexOf('if (!focusInitialBrowser)', startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const block = surfaceSource.slice(startIdx, endIdx).replace(/\}\s*$/, '');
  const run = (initialActive, laterActive, cardHolds = []) => {
    let focusCalls = 0;
    const timers = [];
    const body = { id: 'body' };
    const html = { id: 'html' };
    const urlInput = { value: 'chrome://userchrome/content/egdesk-start.html', placeholder: '', focus() { focusCalls += 1; } };
    const pick = (what) => ({ body, html, urlInput })[what] || what;
    const browserCard = {
      id: 'egd-browser-card-1', isConnected: true,
      querySelector: (sel) => (sel === '.egd-card-url' ? urlInput : null),
      contains: (node) => node === urlInput || cardHolds.includes(node),
    };
    const doc = {
      body, documentElement: html, activeElement: pick(initialActive), hasFocus: () => true,
      getElementById: (id) => (id === 'egd-browser-card-1' ? browserCard : null), querySelector: () => browserCard,
    };
    const state = { surface: { browserCardId: 'egd-browser-card-1', initialBrowserFocus: true } };
    new Function('document', 'window', 'state', 'launchPlan', 'EGDESK_START_URI', 'spawnBrowserCard', 'focusInitialBrowserCard', block)(
      doc, { setTimeout: (fn) => timers.push(fn) }, state, null, 'chrome://userchrome/content/egdesk-start.html', () => browserCard, () => true,
    );
    doc.activeElement = pick(laterActive);
    timers.shift()();
    return focusCalls;
  };
  const firefoxUrlbar = { id: 'urlbar-input' };
  const cardButton = { id: 'card-button' };
  const memo = { id: 'memo-textarea' };
  assert.equal(run(firefoxUrlbar, 'body'), 1, 'launch drops the hidden Firefox address bar focus to body');
  assert.equal(run(firefoxUrlbar, 'html'), 1, 'launch drops the hidden Firefox address bar focus to the root');
  assert.equal(run(firefoxUrlbar, firefoxUrlbar), 1, 'focus never moved');
  assert.equal(run(firefoxUrlbar, memo), 0, 'a person started typing somewhere else');
  assert.equal(run('urlInput', 'body'), 0, 'a person left the address field for the empty Desk');
  assert.equal(run(cardButton, 'body', [cardButton]), 0, 'a person left this card for the empty Desk');
});

test('C8-1: openVerifiedRunReview ignores relative diff Moved to path and falls back to absolute row.path', async (t) => {
  const temp = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'egd-merge-widget-c8-')));
  t.after(async () => { await fs.promises.rm(temp, { recursive: true, force: true }); });
  const rootDir = path.join(temp, 'proj');
  await fs.promises.mkdir(rootDir);
  const oldFile = path.join(rootDir, 'old.txt');
  await fs.promises.writeFile(oldFile, 'hello\n');

  const adapter = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(temp, 'drafts'),
    localOwnerScope: 'r1220-merge-local',
    resolveRootSelection: async () => rootDir,
  });
  const attached = await adapter.dispatch({
    method: 'POST',
    pathname: EGDESK_FILE_ENDPOINTS.attachProject,
    body: { boardId: 'b1', selectionId: 'pick-1' },
    ownerScope: 'r1220-merge-local',
  });
  assert.equal(attached.status, 200);
  const ws = await adapter.resolveProjectWorkspace({ ownerScope: 'r1220-merge-local', boardId: 'b1' });
  const originRes = await adapter.resolveRunProjectOrigin({
    ownerScope: 'r1220-merge-local',
    origin: {
      project: {
        projectId: ws.projectId,
        source: 'board',
        boardId: ws.boardId,
        roomId: ws.roomId,
        fileOwnerScope: 'r1220-merge-local',
        startCwd: ws.absolutePath,
        fsIdentity: ws.identity,
      },
    },
  });
  const target = { conversationId: 'conv-m1', runId: 'run-m1', itemId: 'item-m1' };
  const readOrigin = async () => ({ protocolVersion: 1, ...target, ...originRes });

  const cards = new Map();
  class El {
    constructor(doc, tag) {
      this.ownerDocument = doc; this.tagName = tag; this.children = []; this.parentElement = null;
      this.attributes = {}; this.listeners = new Map(); this.dataset = {}; this.style = {};
      this.className = ''; this.value = ''; this.hidden = false; this.disabled = false; this.ownText = '';
    }
    get isConnected() { return this === this.ownerDocument.body || !!this.parentElement?.isConnected; }
    set textContent(v) { this.replaceChildren(); this.ownText = String(v); }
    get textContent() { return this.ownText + this.children.map(c => c.textContent).join(''); }
    append(...xs) { for (const x of xs) { if (x.parentElement) x.remove(); x.parentElement = this; this.children.push(x); } }
    appendChild(x) { this.append(x); return x; }
    replaceChildren(...xs) { for (const c of this.children) c.parentElement = null; this.children = []; this.ownText = ''; this.append(...xs); }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); this.parentElement = null; }
    setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'id') this.id = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
    addEventListener(type, fn) { const s = this.listeners.get(type) || new Set(); s.add(fn); this.listeners.set(type, s); }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    matches(sel) { return sel.startsWith('.') ? this.className.split(' ').includes(sel.slice(1)) : this.tagName === sel; }
    closest(sel) { for (let n = this; n; n = n.parentElement) if (n.matches(sel)) return n; return null; }
    contains(node) { for (let n = node; n; n = n.parentElement) if (n === this) return true; return false; }
    querySelectorAll(sel) { return this.children.flatMap(c => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const doc = { createElement: (tag) => new El(doc, tag), activeElement: null };
  doc.body = doc.createElement('body');
  doc.getElementById = (id) => cards.get(id) || null;
  doc.querySelectorAll = () => [...cards.values()];
  const el = (tag, props = {}, ...children) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'data') Object.assign(n.dataset, v);
      else if (k === 'style') Object.assign(n.style, v);
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'hidden' || k === 'id') n[k] = v;
      else n.setAttribute(k, v);
    }
    for (const ch of children) if (typeof ch === 'string') n.ownText += ch; else if (ch) n.append(ch);
    return n;
  };
  let seq = 0;
  const createService = () => FileView.createEGDeskFileServiceCallbacks({
    request: async (pathname, body) => (await adapter.dispatch({ method: 'POST', pathname, body, ownerScope: 'r1220-merge-local' })).body,
  });
  const saved = { document: globalThis.document, window: globalThis.window, ChromeUtils: globalThis.ChromeUtils, formatErrorText: globalThis.formatErrorText };
  globalThis.document = doc;
  globalThis.window = { AbortController, setTimeout, clearTimeout };
  globalThis.ChromeUtils = {
    importESModule: (url = '') => (String(url).includes('ChangeReview') ? ChangeReview : {
      ...FileView,
      createEGDeskFileServiceCallbacks: createService,
      createEGDeskNativeFilePickers: () => ({ chooseRoot: async () => null }),
    }),
  };
  globalThis.formatErrorText = (e) => String(e?.message || e || '');
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  });
  const zone = createFileCardZone({
    FileCardState,
    state: { boards: { projections: {} } },
    el,
    allocCardSeq: () => ++seq,
    cloneJson: (v) => JSON.parse(JSON.stringify(v)),
    bridgeUrl: () => 'http://127.0.0.1:0',
    chatBindingNonce: () => 'nonce',
    chatInputSourceForView: () => null,
    getCodexThreadById: () => null,
    getProjectTarget: () => null,
    openChatInputPanel: () => {},
    spawnTerminalCard: () => null,
    spawnDeskWindowShell: (opts) => {
      const root = el('article', { id: opts.id, class: opts.className });
      const identity = el('div', {});
      const actions = el('div', {});
      const content = el('div', {});
      root.append(identity, actions, content);
      doc.body.append(root);
      cards.set(root.id, root);
      return { root, slots: { identity, actions, content }, controls: { setCloseGuard() {} }, setCloseGuard() {}, requestClose() { root.remove(); } };
    },
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 640, height: 480 }),
    revealPlacedCanvasCard: () => {},
    focusCanvasCard: () => {},
    markAgendaDirty: () => {},
    boardNotice: () => {},
  });

  const res = await zone.openVerifiedRunReview({
    target,
    changes: [{
      path: oldFile,
      kind: 'update',
      diff: '@@ -1 +1 @@\n-a\n+b\nMoved to: relative/new.txt\n',
    }],
    readOrigin,
    isCurrent: () => true,
  });
  assert.equal(res.status, 'opened');
  const card = doc.getElementById(res.cardId);
  assert.ok(card?._fileView?.snapshot()?.fileId, 'absolute row.path must be opened when diff Moved to is relative');
});

test('C8-2: executeRailSearchResult keeps query and panel open when any result type returns false', () => {
  const fnSrc = extractBalancedBlock(surfaceSource, 'function executeRailSearchResult(resultOrKey) {');
  const input = { value: 'keep-me' };
  let closed = 0;
  const state = { railSearch: { query: 'keep-me' } };
  const exec = new Function(
    'state', 'document', 'buildRailSearchResults', 'firstRunCalmOnRailSearchExecuted', 'closeRailSearchPanel',
    `${fnSrc}; return executeRailSearchResult;`,
  )(
    state,
    { querySelector: () => input },
    () => [],
    undefined,
    () => { closed += 1; },
  );

  const ok = exec({ key: 'quick:vpc', type: 'action', execute: () => false });
  assert.equal(ok, false);
  assert.equal(input.value, 'keep-me');
  assert.equal(state.railSearch.query, 'keep-me');
  assert.equal(closed, 0);
});
