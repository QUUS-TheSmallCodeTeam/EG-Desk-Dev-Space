// Task 2(f): local file references under chat answers ('참조된 파일'), activity log
// ('활동의 파일 열기'), and top bar search file results open in a File Card (sharing
// the 52e9f87cb openVerifiedRunFile / readRunOrigin path + connected File Card / Board
// project fallback) instead of spawning a blank about:blank Browser Card or silently
// doing nothing. Web URLs and non-file openings remain unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import { joinedOnDesk } from '../overlay/resources/surface/EGDeskSurfaceDeskLinks.mjs';
import { directCardRelations } from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import * as TalkRooms from '../overlay/resources/EGDeskTalkRooms.sys.mjs';
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function declaration(name) {
  const start = surfaceSource.indexOf(`  function ${name}(`);
  const end = start < 0 ? -1 : surfaceSource.indexOf('\n  }\n', start);
  assert.ok(start >= 0 && end > start, `${name} must exist`);
  return surfaceSource.slice(start, end + 4);
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };

// The one notice of the desk (#egd-board-notice): a newer one takes the place of the older, and it stands until something removes it.
function deskNotice() {
  const desk = { shown: null, text: () => desk.shown?.firstChild.textContent ?? null };
  // said: how many notices there were by then (boardNotice counts them)
  desk.say = (text, said) => { desk.shown = { _said: said, firstChild: { textContent: text }, remove() { if (desk.shown === this) desk.shown = null; } }; };
  return desk;
}

function refHarness({ origin = { verified: true, status: 'verified' }, openResult = null, boardProjectResult = { status: 'no-project' }, boardFolder = null, connectedCards = [], exists = true } = {}) {
  const calls = { browser: 0, verified: [], origins: [], boardProject: [], focused: [], revealed: [], notices: [], openAt: [] };
  const fileCards = new Map();
  for (const card of connectedCards) fileCards.set(card.id, card);
  const thread = { id: 'room-1', conversationId: 'conv-1', messages: [] };
  const state = {
    codex: { activeThreadId: 'room-1', threads: [thread] },
    codexBridge: {
      readRunOrigin: async (threadId, target) => {
        calls.origins.push([threadId, target.conversationId, target.runId]);
        if (origin instanceof Error) throw origin;
        return origin;
      },
    },
  };
  const desk = deskNotice();
  const doc = {
    getElementById: id => (id === 'egd-board-notice' ? desk.shown : fileCards.get(id) ?? null),
    querySelectorAll: sel => (sel === '.egd-file-card' ? [...fileCards.values()] : []),
  };
  const openVerifiedRunFile = async request => {
    calls.verified.push(request);
    if (openResult) return openResult(request);
    const seen = await request.readOrigin(request.target);
    if (seen?.verified !== true) return { status: 'unavailable' };
    const id = `file-card-${fileCards.size + 1}`;
    fileCards.set(id, { id, isConnected: true, dataset: {}, _fileView: { snapshot: () => ({ fileId: `fid-${id}`, rootId: 'r1', sourceConnection: 'connected' }) } });
    return { status: 'opened', cardId: id };
  };
  const openBoardProjectFileAt = async (loc, opts) => {
    calls.boardProject.push([loc, opts]);
    if (typeof boardProjectResult === 'function') return boardProjectResult(loc, opts, fileCards);
    return boardProjectResult;
  };
  const hasHelper = name => surfaceSource.includes(`  function ${name}(`);
  const snippet = [
    surfaceSource.includes('const chatRefFileCards = new Map();') ? 'const chatRefFileCards = new Map();' : '',
    hasHelper('fileOpenAsked') ? declaration('fileOpenAsked') : '',
    hasHelper('clearFileOpenNotice') ? declaration('clearFileOpenNotice') : '',
    hasHelper('localPathInsideRoot') ? declaration('localPathInsideRoot') : '',
    hasHelper('findConnectedFileCardForPath') ? declaration('findConnectedFileCardForPath') : '',
    hasHelper('revealExistingFileCard') ? declaration('revealExistingFileCard') : '',
    declaration('openChatFileReference'),
    declaration('openCodexResultLink'),
    declaration('openRailSearchFile'),
  ].filter(Boolean).join('\n');
  const boardNotice = msg => { calls.notices.push(msg); boardNotice.said = (boardNotice.said || 0) + 1; desk.say(msg, boardNotice.said); };
  const fns = new Function(
    'state', 'document', 'ChatState', 'railSearchNsFileFromPath', 'railSearchPathToFileUrl',
    'spawnBrowserCard', 'focusCanvasCard', 'revealOpenCanvasCard', 'transitionFocusForTargetCard',
    'boardNotice', 'openVerifiedRunFile', 'openBoardProjectFileAt', 'getCodexThreadById', 'openBoardProjectFile',
    `${snippet}\nreturn { openChatFileReference, openCodexResultLink, openRailSearchFile };`,
  )(
    state, doc,
    { usableArtifact: a => a?.type === 'file' && a?.status === 'available' && typeof a?.target?.path === 'string' && a.target.path.startsWith('/') },
    () => ({ exists: () => exists }),
    p => `file://${p}`,
    () => { calls.browser += 1; return { id: 'br-blank' }; },
    card => { calls.focused.push(card.id); },
    (card, opts) => { calls.revealed.push([card.id, opts]); },
    () => false,
    boardNotice,
    openVerifiedRunFile,
    openBoardProjectFileAt,
    (codex, id) => codex.threads.find(t => t.id === id) || null,
    boardFolder,
  );
  return { ...fns, calls, state, fileCards, desk, boardNotice };
}

test('Place 1 (참조된 파일): .md and .csv chips open in a File Card via openVerifiedRunFile + readRunOrigin, never a blank Browser Card', async () => {
  const h = refHarness();
  const opener = { id: 'chat-1', isConnected: true };
  for (const [id, filePath] of [['art-md', '/work/견적 비교.md'], ['art-csv', '/work/납품 일정.csv']]) {
    const artifact = {
      id, type: 'file', status: 'available', target: { path: filePath },
      conversationId: 'conv-1', runId: 'run-1', answerId: 'ans-1', sourceItemId: 'item-1',
    };
    assert.ok(h.openCodexResultLink(artifact, { opener }));
    await settle();
  }
  assert.equal(h.calls.browser, 0, 'must never spawn an about:blank browser card');
  assert.equal(h.calls.verified.length, 2);
  assert.deepEqual(h.calls.verified.map(r => r.location.path), ['/work/견적 비교.md', '/work/납품 일정.csv']);
  assert.deepEqual(h.calls.verified[0].target, { conversationId: 'conv-1', runId: 'run-1', itemId: 'item-1' });
  assert.equal(h.calls.verified[0].opener, opener);
  assert.deepEqual(h.calls.origins, [['room-1', 'conv-1', 'run-1'], ['room-1', 'conv-1', 'run-1']]);
  assert.deepEqual(h.calls.notices, []);
  // Clicking the same .md chip again brings its File Card forward without spawning a second card
  h.openCodexResultLink({ id: 'art-md', type: 'file', status: 'available', target: { path: '/work/견적 비교.md' }, conversationId: 'conv-1', runId: 'run-1', answerId: 'ans-1', sourceItemId: 'item-1' }, { opener });
  await settle();
  assert.equal(h.calls.verified.length, 2);
  assert.deepEqual(h.calls.focused, ['file-card-1']);
});

test('Place 1 fallback: unverified run origin opens via connected File Card or Board project (no picker), else notifies without blank web card', async () => {
  const openAtCalls = [];
  const connected = {
    id: 'file-open-1', isConnected: true, dataset: {},
    _fileConnectedRoot: { rootId: 'r-open', displayPath: '/work' },
    _fileView: {
      snapshot: () => ({ rootId: 'r-open', fileId: 'f-md', sourceConnection: 'connected' }),
      openAt: async loc => { openAtCalls.push(loc); return true; },
    },
  };
  const h1 = refHarness({ origin: { verified: false, status: 'unknown' }, connectedCards: [connected] });
  h1.openChatFileReference({ id: 'a1', type: 'file', target: { path: '/work/견적 비교.md' }, conversationId: 'conv-1', runId: 'run-1' });
  await settle();
  assert.equal(h1.calls.browser, 0);
  assert.deepEqual(openAtCalls, [{ path: '/work/견적 비교.md' }], 'nobody asked for a line');
  assert.deepEqual(h1.calls.focused, ['file-open-1']);
  assert.deepEqual(h1.calls.notices, []);

  // Outside any connected folder: notifies clearly, never opens about:blank
  const h2 = refHarness({ origin: { verified: false, status: 'unknown' }, boardProjectResult: { status: 'outside' } });
  h2.openChatFileReference({ id: 'a2', type: 'file', target: { path: '/elsewhere/secret.md' }, conversationId: 'conv-1', runId: 'run-1' });
  await settle();
  assert.equal(h2.calls.browser, 0);
  assert.deepEqual(h2.calls.boardProject.map(([, opts]) => opts.allowPicker), [false]);
  assert.deepEqual(h2.calls.boardProject[0][0], { path: '/elsewhere/secret.md', label: 'secret.md' }, 'no line is made up for the Board folder either');
  assert.deepEqual(h2.calls.notices, ['이 파일은 연결된 폴더 밖에 있어 열지 않습니다.']);
});

// The real request of the bridge, sent to a helper of the test. Its time limit is asked for as in the app and is short here.
function bridgeTo(port, limits) {
  const from = surfaceSource.indexOf('    const fetchJson = async (path, options = {}) => {'), to = surfaceSource.indexOf('\n    };\n', from);
  const at = surfaceSource.indexOf('      readRunOrigin: (threadId'), end = surfaceSource.indexOf('\n', at);
  assert.ok(from >= 0 && to > from && at >= 0 && end > at);
  return new Function('bridgeUrl', 'AbortSignal', `${surfaceSource.slice(from, to + 7)}\nreturn { ${surfaceSource.slice(at, end)} };`)(
    url => url.replace(':39218/', `:${port}/`), { timeout: ms => { limits.push(ms); return AbortSignal.timeout(60); } });
}

test('a helper that takes the request and never answers: the link is let go after 15 seconds, says that the file did not open, and can be pressed again', async t => {
  const asked = [], limits = [], answers = [];
  const server = http.createServer((req, res) => { asked.push(req.url); const said = answers.shift(); if (said) res.end(JSON.stringify(said)); }); // nothing to say: the connection is held
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const until = async (done, what) => { for (let i = 0; i < 150; i++) { if (done()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(`${what}: still waited for`); };
  const bridge = bridgeTo(server.address().port, limits);
  const press = h => h.openChatFileReference({ id: 'a1', type: 'file', target: { path: '/work/견적 비교.md' }, conversationId: 'conv-1', runId: 'run-1' });

  const silent = refHarness(); silent.state.codexBridge = bridge;
  press(silent); await until(() => silent.calls.notices.length === 1, 'the answer about the folder');
  assert.deepEqual(silent.calls.notices, ['파일을 열지 못했습니다 · 견적 비교.md'], 'nobody said that it lies outside the folder');
  assert.deepEqual([limits, asked.length], [[15000], 1]);
  press(silent); await until(() => asked.length === 2, 'the second press');
  await until(() => silent.calls.notices.length === 2, 'the second answer');

  // It answers once and falls silent when the File card looks at the folder a second time.
  const second = refHarness({ openResult: async request => {
    await request.readOrigin(request.target, { signal: undefined });
    try { await request.readOrigin(request.target, { signal: undefined }); } catch { return { status: 'unavailable', cardId: 'file-card-1' }; }
  } });
  second.state.codexBridge = bridge; asked.length = 0;
  for (const presses of [1, 2]) {
    answers.push({ verified: true, status: 'verified' });
    press(second); await until(() => asked.length === presses * 2, `press ${presses}`);
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  assert.deepEqual(second.calls.notices, [], 'the File card itself says what went wrong');

  // Who brings a signal of their own keeps it.
  const own = new AbortController(), before = limits.length, reading = bridge.readRunOrigin('room-1', { conversationId: 'conv-1', runId: 'run-1' }, { signal: own.signal });
  own.abort(); await assert.rejects(reading, { name: 'AbortError' });
  assert.equal(limits.length, before);
});

test('Place 2 (활동의 파일 열기): passes run, itemId and threadId to openChatFileReference so activity sourceRefs verify via readRunOrigin', async () => {
  assert.match(surfaceSource, /'aria-label': `활동의 파일 열기: \$\{ref\.target\.path\}`[\s\S]{0,260}openChatFileReference\(ref,\s*\{[\s\S]{0,200}run[\s\S]{0,120}itemId:\s*activity\.id/);
  const h = refHarness();
  h.openChatFileReference({ type: 'file', target: { path: '/work/납품 일정.csv' } }, { run: { conversationId: 'conv-1', runId: 'run-9', answerId: 'ans-9' }, itemId: 'act-4', threadId: 'room-1' });
  await settle();
  assert.equal(h.calls.browser, 0);
  assert.equal(h.calls.verified.length, 1);
  assert.deepEqual(h.calls.verified[0].target, { conversationId: 'conv-1', runId: 'run-9', itemId: 'act-4' });
  assert.equal(h.calls.verified[0].location.path, '/work/납품 일정.csv');
});

test('Place 3 (맨 위 찾기 파일 결과): opens connected files in File Card, shows notice outside connected folders, and never spawns blank Browser Card', async () => {
  const openAtCalls = [];
  const focused = [];
  const notices = [];
  let closed = 0;
  const input = { value: '견적' };
  const connected = {
    id: 'file-open-1', isConnected: true, dataset: {},
    _fileConnectedRoot: { rootId: 'r-open', displayPath: '/work' },
    _fileView: {
      snapshot: () => ({ rootId: 'r-open', fileId: 'f1', sourceConnection: 'connected' }),
      openAt: async loc => { openAtCalls.push(loc); return true; },
    },
  };
  const state = {
    railSearch: {
      query: '견적', fileQuery: '견적',
      fileResults: [
        { name: '견적 비교.md', path: '/work/견적 비교.md', root: '프로젝트', type: 'file' },
        { name: '견적요약.md', path: '/outside/견적요약.md', root: '데스크톱', type: 'file' },
      ],
    },
  };
  const hasHelper = name => surfaceSource.includes(`  function ${name}(`);
  const snippet = [
    hasHelper('localPathInsideRoot') ? declaration('localPathInsideRoot') : '',
    hasHelper('findConnectedFileCardForPath') ? declaration('findConnectedFileCardForPath') : '',
    hasHelper('revealExistingFileCard') ? declaration('revealExistingFileCard') : '',
    hasHelper('openRailSearchFile') ? declaration('openRailSearchFile') : '',
    declaration('railSearchQuery'), declaration('railSearchMatches'), declaration('formatRailSearchFileLocation'),
    declaration('railSearchPathToFileUrl'), declaration('normalizeBrowserUri'), declaration('normalizeBrowserNavigationUri'),
    declaration('buildRailSearchFileResults'), declaration('executeRailSearchResult'),
  ].filter(Boolean).join('\n');
  let spawnedBrowser = 0;
  const api = new Function(
    'state', 'SurfaceState', 'document', 'spawnBrowserCard', 'closeRailSearchPanel', 'RailSearchView',
    'railSearchNsFileFromPath', 'focusCanvasCard', 'revealOpenCanvasCard', 'transitionFocusForTargetCard',
    'boardNotice', 'openBoardProjectFileAt', 'openBoardProjectFile',
    `${snippet}\nreturn { buildRailSearchFileResults, executeRailSearchResult };`,
  )(
    state,
    { railSearchSectionLabel: () => '파일' },
    { querySelector: sel => (sel === '.egd-rail-search-input' ? input : null), querySelectorAll: sel => (sel === '.egd-file-card' ? [connected] : []), getElementById: () => null },
    () => { spawnedBrowser += 1; return { id: 'br-1' }; },
    () => { closed += 1; },
    RailSearchView,
    () => ({ exists: () => true }),
    c => focused.push(c.id),
    () => {},
    () => false,
    msg => notices.push(msg),
    async () => ({ status: 'outside' }),
    async () => ({ status: 'outside' }),
  );
  const rows = api.buildRailSearchFileResults('견적');
  assert.equal(rows.length, 2);
  // Row 0 is inside connected File Card -> waits for openAt before clearing/closing search panel
  assert.equal(api.executeRailSearchResult(rows[0]), false);
  assert.equal(closed, 0, 'search panel must wait for openAt result before closing');
  assert.equal(input.value, '견적', 'search input stays intact until openAt succeeds');
  await settle();
  assert.equal(spawnedBrowser, 0);
  assert.deepEqual(openAtCalls, [{ path: '/work/견적 비교.md' }], 'nobody asked for a line');
  assert.deepEqual(focused, ['file-open-1']);
  assert.equal(closed, 1);
  assert.equal(input.value, '');
  assert.equal(state.railSearch.query, '');

  // Row 1 is outside connected folders -> no blank browser card, keeps query, notifies clearly
  input.value = '견적';
  state.railSearch.query = '견적';
  assert.equal(api.executeRailSearchResult(rows[1]), false);
  await settle();
  assert.equal(spawnedBrowser, 0);
  assert.equal(input.value, '견적');
  assert.equal(notices.length, 1);
  assert.match(notices[0], /연결된 폴더 밖에 있어/);
});

test('EGDeskSurfaceFileCard: openBoardProjectFileAt with allowPicker:false opens files inside connected Board project and skips picker/card when outside or unattached', async t => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-2f-project-')));
  t.after(async () => { await fs.rm(temp, { recursive: true, force: true }); });
  const projDir = path.join(temp, 'proj');
  await fs.mkdir(projDir);
  const mdFile = path.join(projDir, '견적 비교.md');
  await fs.writeFile(mdFile, '# 견적 비교\n바다산업 1,150만 원\n');

  const adapter = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(temp, 'drafts'),
    localOwnerScope: 'test-2f',
    resolveRootSelection: async () => projDir,
  });
  let pickerCalls = 0, opens = 0, told = 0;
  const notices = [], askedOf = [];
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
    removeAttribute(k) { delete this.attributes[k]; }
    addEventListener(type, fn) { const s = this.listeners.get(type) || new Set(); s.add(fn); this.listeners.set(type, s); }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    matches(sel) {
      if (sel === '[hidden]') return this.hidden;
      const attr = /^\[([^=]+)="([^"]+)"\]$/.exec(sel);
      if (attr) return this.getAttribute(attr[1]) === attr[2];
      return sel.startsWith('.') ? this.className.split(' ').includes(sel.slice(1)) : this.tagName === sel;
    }
    closest(sel) { for (let n = this; n; n = n.parentElement) if (n.matches(sel)) return n; return null; }
    contains(child) { for (let n = child; n; n = n.parentElement) if (n === this) return true; return false; }
    focus() { this.ownerDocument.activeElement = this; }
    setSelectionRange() {}
    querySelectorAll(sel) { return this.children.flatMap(c => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const doc = { createElement: tag => new El(doc, tag), activeElement: null };
  doc.body = doc.createElement('body');
  doc.getElementById = id => cards.get(id) || null;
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
  const saved = { document: globalThis.document, window: globalThis.window, ChromeUtils: globalThis.ChromeUtils, formatErrorText: globalThis.formatErrorText };
  globalThis.document = doc;
  globalThis.window = { AbortController, setTimeout, clearTimeout };
  globalThis.ChromeUtils = {
    importESModule: () => ({
      ...FileView,
      createEGDeskFileServiceCallbacks: () => FileView.createEGDeskFileServiceCallbacks({
        request: async (pathname, body) => (await adapter.dispatch({ method: 'POST', pathname, body, ownerScope: 'test-2f' })).body,
      }),
      createEGDeskNativeFilePickers: () => ({ chooseProjectFolder: async () => { pickerCalls += 1; return null; }, chooseRoot: async () => null }),
    }),
  };
  globalThis.formatErrorText = e => String(e?.message || e || '');
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } });

  let seq = 0;
  let selectionRevision = 0, lookup;
  const zone = createFileCardZone({
    FileCardState, state: { boards: { projections: {} }, codex: {} }, el,
    allocCardSeq: () => ++seq, cloneJson: v => JSON.parse(JSON.stringify(v)), bridgeUrl: () => 'http://127.0.0.1:0',
    chatBindingNonce: () => 'n', chatInputSourceForView: () => null, getCodexThreadById: () => null,
    getProjectTarget: () => ({ boardId: 'b1', title: '견적 보드', selectionRevision }),
    ontologyRecordLinks: { humanMapOn: () => true, codeLinksOn: () => true },
    fileConcepts: (file, current) => { lookup = { file, current }; return []; },
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 640, height: 500 }),
    spawnDeskWindowShell: opts => {
      const root = el('div', { id: opts.id, class: opts.className });
      const identity = el('div'), actions = el('div'), content = el('div');
      root.append(identity, actions, content); doc.body.append(root); cards.set(root.id, root);
      return { root, slots: { identity, actions, content }, onResize() {}, registerCleanup() {} };
    },
    revealPlacedCanvasCard() {}, revealOpenCanvasCard() {}, focusCanvasCard() {},
    boardNotice: msg => notices.push(msg), clearFileOpenNotice: asked => { opens += 1; askedOf.push(asked); }, fileOpenAsked: () => told, markAgendaDirty() {}, openChatInputPanel() {},
    pickNativeFileDirectory: async () => { pickerCalls += 1; return null; }, pickNativeFileSaveFile: async () => null,
    requestLocalFilePacket: async () => ({ ok: false }),
  });

  // Before Board has a project attached: allowPicker:false must NOT open picker or emit notice
  const noProj = await zone.openBoardProjectFileAt({ path: mdFile, line: 1 }, { allowPicker: false, quiet: true });
  assert.equal(noProj.status, 'no-project');
  assert.equal(pickerCalls, 0);
  assert.deepEqual(notices, []);
  assert.equal(cards.size, 0);

  // Attach Board project
  const attached = await adapter.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS.attachProject, body: { boardId: 'b1', selectionId: 'pick-1' }, ownerScope: 'test-2f' });
  assert.equal(attached.status, 200);

  // Outside file: allowPicker:false returns 'outside' without spawning a File Card
  const outside = await zone.openBoardProjectFileAt({ path: path.join(temp, 'outside.md'), line: 1 }, { allowPicker: false, quiet: true });
  assert.equal(outside.status, 'outside');
  assert.equal(cards.size, 0);
  assert.equal(opens, 0, 'a refused file leaves the words about it');

  // Inside file: opens File Card, exposes _fileConnectedRoot, and loads file content
  const opened = await zone.openBoardProjectFileAt({ path: mdFile, line: 1 }, { allowPicker: false, quiet: true });
  assert.equal(opened.status, 'opened');
  const card = cards.get(opened.cardId);
  assert.ok(card);
  assert.equal(card._fileConnectedRoot?.displayPath, projDir);
  assert.ok(card._fileView.snapshot().fileId);
  assert.equal(opens, 1, 'the older words about a file that did not open go when a file is shown');
  // The card that has the file open is what an answer, its result card and the row of the conversation point at when they name that file.
  card.classList = { contains: name => card.className.split(' ').includes(name) };
  const named = [{ target: { path: mdFile } }], uri = 'https://shop.example/price';
  const talk = { id: 'room-1', conversationId: 'conv-1', messages: [{ inputReferences: [{ localSource: { sourceRef: { viewId: 'page-1', uri } } }] }, { artifacts: named }] };
  const plain = (id, kind, extra) => ({ id, isConnected: true, dataset: {}, classList: { contains: name => name === kind }, ...extra });
  const layer = [card, plain('chat-1', 'egd-chat-card'), plain('result-1', 'egd-result-card', { _resultRecord: { artifacts: named } }), plain('page-1', 'egd-browser-card', { _browserState: { uri } })];
  const desk = new Function('state', 'getCodexThreadById', 'isCardFullscreen', 'persistentEntityGeometry', 'chatCardRoom', 'TalkRooms', 'chatCardShowing', 'codexThreadWorkScreen', 'document',
    `${/  const fileOfCard = .*\n/.exec(surfaceSource)[0]}${declaration('deskPhysicsCollectCards')}\n${declaration('talkRoomCards')}\nreturn { deskPhysicsCollectCards, talkRoomCards };`)(
    { codex: { activeThreadId: 'room-1' } }, () => talk, () => false, () => ({ x: 0, y: 0, width: 300, height: 200 }), () => ({}), TalkRooms, () => null, () => null, { querySelectorAll: () => layer });
  const joins = id => {
    const all = desk.deskPhysicsCollectCards({ querySelectorAll: () => layer });
    return Object.fromEntries(joinedOnDesk(all.find(one => one.id === id), { cards: all, relations: directCardRelations(id, all) }).map(one => [one.id, one.word]));
  };
  assert.deepEqual(joins(card.id), { 'chat-1': '가리킨 대화', 'result-1': '가리킨 답변' });
  assert.deepEqual(joins('chat-1'), { [card.id]: '가리킨 파일', 'page-1': '첨부' }, 'what went with the question is joined after it is sent too');
  assert.deepEqual(joins('page-1'), { 'chat-1': '첨부한 대화' });
  assert.deepEqual(joins('result-1'), { [card.id]: '가리킨 파일' });
  assert.deepEqual(desk.talkRoomCards('room-1').map(one => one.id), [card.id, 'page-1']);
  // Chosen inside the card (list, search): the same. A file that cannot be opened: nothing goes.
  assert.equal(await card._fileView.openFile(card._fileView.snapshot().fileId), true);
  assert.equal(opens, 2);
  await assert.rejects(card._fileView.openAt({ path: path.join(projDir, '없는 파일.md') }));
  assert.equal(opens, 2);

  // The card says it went to a line only when a line was asked for.
  const said = () => card._fileView.element.querySelector('.egdesk-file-status').textContent;
  assert.equal((await zone.openBoardProjectFileAt({ path: mdFile, line: 2 }, { allowPicker: false, quiet: true })).status, 'opened');
  assert.equal(said(), '2행으로 이동했습니다.');
  assert.equal((await zone.openBoardProjectFileAt({ path: mdFile }, { allowPicker: false, quiet: true })).status, 'opened');
  assert.doesNotMatch(said(), /행으로 이동했습니다/);
  assert.equal((await zone.openBoardProjectFileAt({ path: mdFile, line: 1 }, { allowPicker: false, quiet: true })).status, 'opened');
  assert.equal(said(), '1행으로 이동했습니다.', 'line 1 asked for by name is still a line');
  for (const line of [0, -1, 1.5, '2']) assert.equal((await zone.openBoardProjectFileAt({ path: mdFile, line }, { allowPicker: false, quiet: true })).status, 'unavailable', `line ${line}`);

  const expectedProject = { boardId: 'b1', projectId: card._fileView.snapshot().projectId, rootId: card._fileView.snapshot().rootId };
  const findConcepts = card._fileView.element.querySelector('.egdesk-file-find-concepts');
  assert.equal(findConcepts.hidden, false);
  assert.equal(lookup, undefined, 'opening a file does not read the memory map');
  for (const click of findConcepts.listeners.get('click')) await click();
  assert.deepEqual(lookup.file, { ...expectedProject, relativePath: '견적 비교.md' });
  assert.equal(lookup.current(), true);
  selectionRevision++;
  assert.equal(lookup.current(), false, 'returning to the same board does not revive the old request');
  const fromMap = { relativePath: '견적 비교.md', line: 2 };
  for (const key of Object.keys(expectedProject)) {
    const changed = await zone.openBoardProjectFileAt(fromMap, { expectedProject: { ...expectedProject, [key]: 'other' }, quiet: true });
    assert.equal(changed.status, 'stale');
  }
  assert.equal((await zone.openBoardProjectFileAt(fromMap, { expectedProject, quiet: true })).cardId, opened.cardId);
  assert.equal(said(), '2행으로 이동했습니다.');
  assert.equal(pickerCalls, 0);
  // Every opening says when it was asked for (told: how many notices there were by then), not when the file came.
  const during = async open => { told += 1; const before = told, coming = open(); told += 1; const got = await coming; return [askedOf.at(-1) - before, got]; };
  opens = 0;
  const [board] = await during(() => zone.openBoardProjectFileAt({ path: mdFile }, { allowPicker: false, quiet: true }));
  assert.deepEqual([board, opens], [0, 1], 'a file of the Board folder');
  const [earlier] = await during(() => zone.openBoardProjectFileAt({ path: mdFile }, { allowPicker: false, quiet: true, asked: told - 1 }));
  assert.equal(earlier, -1, 'a press that had to ask something else first says so');
  assert.equal((await during(() => card._fileView.openFile(card._fileView.snapshot().fileId)))[0], 0, 'chosen in the card');
  assert.equal((await during(() => card._fileView.openAt({ path: mdFile })))[0], 0);
  const project = (await adapter.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS.openProject, body: { boardId: 'b1' }, ownerScope: 'test-2f' })).body.result.project;
  const run = { conversationId: 'conv-1', runId: 'run-1' };
  const ofRun = extra => zone.openVerifiedRunFile({ target: { ...run, itemId: 'ans-1' }, location: { path: mdFile, line: 1, given: true }, isCurrent: () => true,
    readOrigin: async () => ({ protocolVersion: 1, verified: true, status: 'verified', ...run, projectId: project.projectId, rootId: project.rootId, directoryId: project.directoryId, displayPath: projDir }), ...extra });
  opens = 0;
  const [answer, runOpened] = await during(() => ofRun());
  assert.equal(runOpened.status, 'opened'); assert.deepEqual([answer, opens], [0, 1], 'a file an answer was given');
  assert.equal((await during(() => ofRun({ asked: told - 1 })))[0], -1);

  // A card that comes back by itself was asked for by nobody: it shows its file and says nothing about the notice.
  const shown = card._fileView.snapshot(), record = FileCardState.fileCardRecord({ rootId: project.rootId, directoryId: project.directoryId, name: 'proj' }, shown);
  assert.ok(record.fileId && record.draftId); opens = 0;
  for (const kept of [record, { ...record, draftId: null }, { ...record, project: { projectId: project.projectId, boardId: 'b1' } }]) {
    const back = zone.spawnFileCard({ openMode: 'new', restore: true, record: kept });
    assert.equal(await back._fileReady, true); assert.equal(back.dataset.restored, 'true'); assert.ok(back._fileView.snapshot().fileId);
    // Opened again it is still what the answer points at. The folder says where it is; the saved card does not.
    assert.equal(back._fileView.openFilePath(), mdFile);
    assert.doesNotMatch(JSON.stringify(back._fileRecord), /docs|proj\//);
  }
  assert.equal(opens, 0);

  // Another file in the same card, one that is only looked at: the card is no longer what the answer pointed at.
  assert.equal(joins('chat-1')[card.id], '가리킨 파일');
  const drawing = path.join(projDir, '도면.dwg');
  await fs.writeFile(drawing, Buffer.from([0, 1, 2, 0]));
  assert.equal(await card._fileView.openAt({ path: '도면.dwg' }), true);
  assert.equal(card._fileView.openFilePath(), drawing);
  assert.equal(joins('chat-1')[card.id], undefined);
  const again = zone.spawnFileCard({ openMode: 'new', restore: true, record: FileCardState.fileCardRecord({ rootId: project.rootId, directoryId: project.directoryId, name: 'proj' }, card._fileView.snapshot()) });
  assert.equal(await again._fileReady, true);
  assert.equal(again._fileView.openFilePath(), drawing, 'also a file without a working copy');
});

test('the words about a file that did not open leave the desk once another file is shown (chat chip, the chip pressed again, top search)', async () => {
  const connected = {
    id: 'file-open-1', isConnected: true, dataset: {},
    _fileConnectedRoot: { rootId: 'r-open', displayPath: '/work' },
    _fileView: { snapshot: () => ({ rootId: 'r-open', fileId: 'f-md', sourceConnection: 'connected' }), openAt: async () => true },
  };
  const h = refHarness({ origin: { verified: false, status: 'unknown' }, connectedCards: [connected], boardProjectResult: { status: 'outside' } });
  const chip = filePath => ({ id: filePath, type: 'file', target: { path: filePath }, conversationId: 'conv-1', runId: 'run-1' });
  const outside = '이 파일은 연결된 폴더 밖에 있어 열지 않습니다.';
  h.openChatFileReference(chip('/elsewhere/secret.md'));
  await settle();
  assert.equal(h.desk.text(), outside, 'the refusal stands until a file opens');
  h.openChatFileReference(chip('/work/견적 비교.md'));
  await settle();
  assert.deepEqual(h.calls.focused, ['file-open-1']);
  assert.equal(h.desk.text(), null, 'a file is open: nothing says it was not opened');
  // The chip whose card is still there only brings it forward: the file is on the screen all the same.
  h.openChatFileReference(chip('/elsewhere/secret.md'));
  await settle();
  assert.equal(h.desk.text(), outside);
  h.openChatFileReference(chip('/work/견적 비교.md'));
  assert.deepEqual(h.calls.focused, ['file-open-1', 'file-open-1']);
  assert.equal(h.desk.text(), null);
  // Refused last: the refusal is the newest fact and stays.
  h.openChatFileReference(chip('/elsewhere/secret.md'));
  await settle();
  assert.equal(h.desk.text(), outside);

  // Every way a file is refused is known by its words; words about anything else are not touched.
  const { clearFileOpenNotice, desk } = (() => {
    const own = deskNotice();
    const fn = new Function('document', `${declaration('clearFileOpenNotice')}\nreturn clearFileOpenNotice;`)({ getElementById: id => (id === 'egd-board-notice' ? own.shown : null) });
    return { clearFileOpenNotice: fn, desk: own };
  })();
  clearFileOpenNotice(); // no notice: nothing happens
  for (const text of [
    outside, '이 파일은 연결된 폴더 밖에 있어 열지 않습니다. 파일 카드에서 폴더를 먼저 연결해 주세요.', '이 폴더는 연결된 폴더 밖에 있어 열지 않습니다. 파일 카드에서 폴더를 먼저 연결해 주세요.',
    '참조된 파일을 열 수 없습니다. 경로와 접근 권한을 확인해 주세요.', '파일을 열지 못했습니다 · 큰 자료.csv · 파일이 허용된 크기를 넘습니다.', '파일을 열지 못했습니다 · 메모.md', '파일을 열지 못했습니다',
    '연결된 프로젝트 폴더에서 찾지 못했습니다 · src/a.js:3', '프로젝트 밖 경로입니다 · ../b.js:7',
  ]) { desk.say(text); clearFileOpenNotice(); assert.equal(desk.text(), null, text); }
  for (const text of [
    '당시 입력을 열지 못했습니다.', 'Firefox 가져오기 창을 열지 못했습니다.', '파일 위치를 열지 못했습니다. 다운로드 폴더의 EG-Desk 폴더를 확인해 주세요.',
    '보드 프로젝트 연결을 확인하지 못했습니다. 보드의 연결 상태를 확인해 주세요.', '첨부할 작업사본을 먼저 열어 주세요.',
  ]) { desk.say(text); clearFileOpenNotice(); assert.equal(desk.text(), text, text); }
  // The File card is given the function the desk uses.
  assert.match(surfaceSource, /\n      chatInputSourceForView,\n      clearFileOpenNotice,\n/);
});

test('the words about a file that did not open stay when a file asked for before them opens late; a file asked for since takes them down (chat chip, top search)', async () => {
  const outside = '이 파일은 연결된 폴더 밖에 있어 열지 않습니다.', coming = new Map();
  const chip = filePath => ({ id: filePath, type: 'file', target: { path: filePath }, conversationId: 'conv-1', runId: 'run-1' });
  const connected = {
    id: 'file-open-1', isConnected: true, dataset: {}, _fileConnectedRoot: { rootId: 'r-open', displayPath: '/work' },
    _fileView: { snapshot: () => ({ rootId: 'r-open', fileId: 'f-md', sourceConnection: 'connected' }), openAt: loc => new Promise(resolve => { coming.set(loc.path, resolve); }) },
  };
  let folder;
  const h = refHarness({ origin: { verified: false, status: 'unknown' }, connectedCards: [connected], boardProjectResult: { status: 'outside' }, boardFolder: () => new Promise(resolve => { folder = resolve; }) });
  const refuse = async () => { h.openChatFileReference(chip('/elsewhere/secret.md')); await settle(); assert.equal(h.desk.text(), outside); };
  const arrives = async filePath => { const before = h.calls.focused.length; coming.get(filePath)(true); await settle(); assert.equal(h.calls.focused.length, before + 1, `${filePath} is shown`); };
  for (const open of [name => h.openChatFileReference(chip(`/work/${name}`)), name => h.openRailSearchFile({ path: `/work/${name}`, name })]) {
    const slow = `큰 자료 ${coming.size}.md`, next = `견적 비교 ${coming.size}.md`;
    open(slow); await settle(); await refuse(); await arrives(`/work/${slow}`);
    assert.equal(h.desk.text(), outside, 'the refusal came after that file was asked for: it is the newer fact');
    open(next); await settle(); assert.equal(h.desk.text(), outside, 'until the file is there'); await arrives(`/work/${next}`);
    assert.equal(h.desk.text(), null);
  }
  // Pressed again while it is still being opened: that press is the newer one.
  h.openChatFileReference(chip('/work/납품 일정.csv')); await settle(); await refuse(); h.openChatFileReference(chip('/work/납품 일정.csv')); await arrives('/work/납품 일정.csv');
  assert.equal(h.desk.text(), null);
  // A folder found at the top.
  h.openRailSearchFile({ type: 'folder', path: '/board/자료', name: '자료' }); await refuse(); folder({ status: 'opened', cardId: 'file-open-1' }); await settle();
  assert.equal(h.desk.text(), outside);
  h.openRailSearchFile({ type: 'folder', path: '/board/자료', name: '자료' }); folder({ status: 'opened', cardId: 'file-open-1' }); await settle();
  assert.equal(h.desk.text(), null);

  // Where the folder of the answer has to be read first, the File card is told when the chip was pressed; so is the Board folder.
  for (const verified of [true, false]) {
    let origin; const w = refHarness({ origin: new Promise(resolve => { origin = resolve; }), openResult: () => ({ status: 'opened', cardId: 'x' }), boardProjectResult: { status: 'opened', cardId: 'x' } });
    w.openChatFileReference(chip('/work/a.md')); w.boardNotice(outside); origin({ verified, status: verified ? 'verified' : 'unknown' }); await settle();
    w.openChatFileReference(chip('/work/b.md')); await settle();
    assert.deepEqual(verified ? w.calls.verified.map(request => request.asked) : w.calls.boardProject.map(([, options]) => options.asked), [0, 1]);
  }

  // The desk's own notice: each one is counted, the same words said again too.
  const doc = { shown: null, getElementById: () => doc.shown, createTextNode: text => ({ textContent: text }), documentElement: { appendChild: node => { doc.shown = node; } } };
  const el = () => ({ replaceChildren(first) { this.firstChild = first; }, remove() { doc.shown = null; } });
  const own = new Function('document', 'el', 'deskIcon', 'ErrorText', `${['boardNotice', 'fileOpenAsked', 'clearFileOpenNotice'].map(declaration).join('\n')}\nreturn { boardNotice, fileOpenAsked, clearFileOpenNotice };`)(doc, el, () => null, { extractErrorText: text => text });
  const first = own.fileOpenAsked(); own.boardNotice(outside); const second = own.fileOpenAsked();
  own.clearFileOpenNotice(first); assert.ok(doc.shown); own.clearFileOpenNotice(null); assert.ok(doc.shown, 'asked for by nobody');
  own.boardNotice(outside); own.clearFileOpenNotice(second); assert.ok(doc.shown, 'refused once more since');
  own.clearFileOpenNotice(own.fileOpenAsked()); assert.equal(doc.shown, null);
  own.boardNotice(outside); own.clearFileOpenNotice(); assert.equal(doc.shown, null, 'a card brought forward at the press itself');
  own.boardNotice('첨부할 작업사본을 먼저 열어 주세요.'); own.clearFileOpenNotice(own.fileOpenAsked()); assert.ok(doc.shown);
  assert.match(surfaceSource, /\n      el,\n      fileConcepts,\n      fileOpenAsked,\n      focusCanvasCard,\n/);
});

test('path normalization (4a/4b/4c): resolves .. traversal, aligns macOS /tmp and /var to /private root, and supports Windows drive paths case-insensitively', async t => {
  const { localPathInsideRoot } = new Function(`${declaration('localPathInsideRoot')}\nreturn { localPathInsideRoot };`)();
  // (4a) Lexical .. traversal must be resolved before containment checks
  assert.equal(localPathInsideRoot('/work/../etc/passwd', '/work'), false);
  assert.equal(localPathInsideRoot('/work/../etc', '/work', { allowSame: true }), false);
  assert.equal(localPathInsideRoot('/work/sub/../견적 비교.md', '/work'), true);
  assert.equal(localPathInsideRoot('C:\\Work\\..\\secret.txt', 'C:\\Work'), false);
  // (4b) macOS /tmp <-> /private/tmp, /var <-> /private/var alignment
  assert.equal(localPathInsideRoot('/tmp/proj/a.md', '/private/tmp/proj'), true);
  assert.equal(localPathInsideRoot('/tmp/proj/a.md', '/private/tmp/proj', { align: true }), '/private/tmp/proj/a.md');
  assert.equal(localPathInsideRoot('/var/folders/x/a.md', '/private/var/folders/x', { align: true }), '/private/var/folders/x/a.md');
  assert.equal(localPathInsideRoot('/tmp/proj/../../etc/passwd', '/private/tmp/proj'), false);
  // (4c) Windows drive paths and drive-letter case-insensitive comparison
  assert.equal(localPathInsideRoot('c:\\Work\\a.md', 'C:\\Work'), true);
  assert.equal(localPathInsideRoot('c:\\Work\\a.md', 'C:\\Work', { align: true }), 'C:\\Work\\a.md');
  assert.equal(localPathInsideRoot('C:/Work/sub/a.md', 'C:\\Work'), true);

  // Connected File Card aligns /tmp path to /private/tmp root and accepts Windows drive paths in openChatFileReference & openRailSearchFile
  const macOpenAt = [];
  const macConnected = {
    id: 'file-mac', isConnected: true, dataset: {},
    _fileConnectedRoot: { rootId: 'r-mac', displayPath: '/private/tmp/proj' },
    _fileView: {
      snapshot: () => ({ rootId: 'r-mac', fileId: 'f-mac', sourceConnection: 'connected' }),
      openAt: async loc => { macOpenAt.push(loc); return true; },
    },
  };
  const winOpenAt = [];
  const winConnected = {
    id: 'file-win', isConnected: true, dataset: {},
    _fileConnectedRoot: { rootId: 'r-win', displayPath: 'C:\\Work' },
    _fileView: {
      snapshot: () => ({ rootId: 'r-win', fileId: 'f-win', sourceConnection: 'connected' }),
      openAt: async loc => { winOpenAt.push(loc); return true; },
    },
  };
  const h = refHarness({ origin: { verified: false, status: 'unknown' }, connectedCards: [macConnected, winConnected] });
  assert.ok(h.openChatFileReference({ id: 'mac-1', type: 'file', target: { path: '/tmp/proj/견적.md' }, conversationId: 'conv-1', runId: 'run-1' }));
  assert.ok(h.openChatFileReference({ id: 'win-1', type: 'file', target: { path: 'c:\\Work\\견적.md' }, conversationId: 'conv-1', runId: 'run-1' }));
  await settle();
  assert.deepEqual(macOpenAt, [{ path: '/private/tmp/proj/견적.md' }]);
  assert.deepEqual(winOpenAt, [{ path: 'C:\\Work\\견적.md' }]);

  // EGDeskFileView.connectedRoot and EGDeskSurfaceFileCard._fileConnectedRoot must accept Windows drive roots
  assert.match(readFileSync(new URL('../overlay/resources/EGDeskFileView.sys.mjs', import.meta.url), 'utf8'), /connectedRoot:\s*\(\)\s*=>[^\n]*\[A-Za-z\]:/);
  assert.match(readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceFileCard.mjs', import.meta.url), 'utf8'), /'_fileConnectedRoot',[\s\S]{0,600}\[A-Za-z\]:/);

  // E2E Board project: .. traversal spawns 0 cards (returns outside) and /tmp -> /private/tmp opens the real file
  const tempReal = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-4ab-')));
  t.after(async () => { await fs.rm(tempReal, { recursive: true, force: true }); });
  const projDir = path.join(tempReal, 'proj');
  const outsideDir = path.join(tempReal, 'outside');
  await fs.mkdir(projDir);
  await fs.mkdir(outsideDir);
  const insideMd = path.join(projDir, '견적.md');
  await fs.writeFile(insideMd, '# 견적\n');
  await fs.writeFile(path.join(outsideDir, 'secret.md'), 'secret');

  const makeZone = resolvedRoot => {
    const adapter = createEGDeskFileHttpAdapter({
      draftDirectory: path.join(tempReal, 'drafts-' + Math.random().toString(36).slice(2)),
      localOwnerScope: 'test-4ab',
      resolveRootSelection: async () => resolvedRoot,
    });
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
      removeAttribute(k) { delete this.attributes[k]; }
      addEventListener(type, fn) { const s = this.listeners.get(type) || new Set(); s.add(fn); this.listeners.set(type, s); }
      removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
      matches(sel) {
        if (sel === '[hidden]') return this.hidden;
        const attr = /^\[([^=]+)="([^"]+)"\]$/.exec(sel);
        if (attr) return this.getAttribute(attr[1]) === attr[2];
        return sel.startsWith('.') ? this.className.split(' ').includes(sel.slice(1)) : this.tagName === sel;
      }
      closest(sel) { for (let n = this; n; n = n.parentElement) if (n.matches(sel)) return n; return null; }
      contains(child) { for (let n = child; n; n = n.parentElement) if (n === this) return true; return false; }
      focus() { this.ownerDocument.activeElement = this; }
      setSelectionRange() {}
      querySelectorAll(sel) { return this.children.flatMap(c => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]); }
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    }
    const doc = { createElement: tag => new El(doc, tag), activeElement: null };
    doc.body = doc.createElement('body');
    doc.getElementById = id => cards.get(id) || null;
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
    const saved = { document: globalThis.document, window: globalThis.window, ChromeUtils: globalThis.ChromeUtils, formatErrorText: globalThis.formatErrorText };
    globalThis.document = doc;
    globalThis.window = { AbortController, setTimeout, clearTimeout };
    globalThis.ChromeUtils = {
      importESModule: () => ({
        ...FileView,
        createEGDeskFileServiceCallbacks: () => FileView.createEGDeskFileServiceCallbacks({
          request: async (pathname, body) => {
            const r = await adapter.dispatch({ method: 'POST', pathname, body, ownerScope: 'test-4ab' });
            if (r.status >= 400) throw Object.assign(new Error(r.body?.error || 'err'), { code: r.body?.code, status: r.status });
            return r.body;
          },
        }),
        createEGDeskNativeFilePickers: () => ({ chooseProjectFolder: async () => null, chooseRoot: async () => null }),
      }),
    };
    globalThis.formatErrorText = e => String(e?.message || e || '');
    const restore = () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } };
    let seq = 0;
    const zone = createFileCardZone({
      FileCardState, state: { boards: { projections: {} }, codex: {} }, el,
      allocCardSeq: () => ++seq, cloneJson: v => JSON.parse(JSON.stringify(v)), bridgeUrl: () => 'http://127.0.0.1:0',
      chatBindingNonce: () => 'n', chatInputSourceForView: () => null, getCodexThreadById: () => null,
      getProjectTarget: () => ({ boardId: 'b1', title: '견적 보드' }),
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 640, height: 500 }),
      spawnDeskWindowShell: opts => {
        const root = el('div', { id: opts.id, class: opts.className });
        const identity = el('div'), actions = el('div'), content = el('div');
        root.append(identity, actions, content); doc.body.append(root); cards.set(root.id, root);
        return { root, slots: { identity, actions, content }, onResize() {}, registerCleanup() {} };
      },
      revealPlacedCanvasCard() {}, revealOpenCanvasCard() {}, focusCanvasCard() {},
      boardNotice() {}, markAgendaDirty() {}, openChatInputPanel() {},
      pickNativeFileDirectory: async () => null, pickNativeFileSaveFile: async () => null,
      requestLocalFilePacket: async () => ({ ok: false }),
    });
    return { adapter, zone, cards, restore };
  };

  const env = makeZone(projDir);
  t.after(env.restore);
  await env.adapter.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS.attachProject, body: { boardId: 'b1', selectionId: 's1' }, ownerScope: 'test-4ab' });
  const travFile = await env.zone.openBoardProjectFileAt({ path: projDir + '/../outside/secret.md', line: 1 }, { allowPicker: false, quiet: true });
  assert.equal(travFile.status, 'outside');
  assert.equal(env.cards.size, 0, 'traversal file path must not spawn a File Card');
  const travFolder = await env.zone.openBoardProjectFile({ allowPicker: false, quiet: true, containsPath: projDir + '/../outside', allowSame: true });
  assert.equal(travFolder.status, 'outside');
  assert.equal(env.cards.size, 0, 'traversal folder path must not spawn a File Card');

  // (4b) macOS /var (or /tmp) alias against /private/... realpath project root
  if (projDir.startsWith('/private/')) {
    const aliasMd = insideMd.replace(/^\/private/, '');
    const viaAlias = await env.zone.openBoardProjectFileAt({ path: aliasMd, line: 1 }, { allowPicker: false, quiet: true });
    assert.equal(viaAlias.status, 'opened');
    assert.ok(env.cards.get(viaAlias.cardId)?._fileView?.snapshot?.()?.fileId, 'macOS /tmp or /var alias path must resolve and open the file');
  }
});

test('fallback, accurate error notices, and async search closing (5a/5b)', async () => {
  // (5a) Verified run origin is /work/projA, but answer references /work/projB/spec.md which is already connected in another File Card.
  const openAtB = [];
  const connectedB = {
    id: 'file-card-B', isConnected: true, dataset: {},
    _fileConnectedRoot: { rootId: 'rB', displayPath: '/work/projB' },
    _fileView: {
      snapshot: () => ({ rootId: 'rB', fileId: 'fB', sourceConnection: 'connected' }),
      openAt: async loc => { openAtB.push(loc); return true; },
    },
  };
  const hOrigin = refHarness({
    origin: { protocolVersion: 1, verified: true, status: 'verified', conversationId: 'conv-1', runId: 'run-1', projectId: 'pA', rootId: 'rA', directoryId: 'dA', displayPath: '/work/projA' },
    connectedCards: [connectedB],
  });
  hOrigin.openChatFileReference({ id: 'a-projb', type: 'file', target: { path: '/work/projB/spec.md' }, conversationId: 'conv-1', runId: 'run-1', answerId: 'ans-1' });
  await settle();
  assert.equal(hOrigin.calls.verified.length, 0, 'must not spawn a projA card when path is outside verified run origin /work/projA');
  assert.deepEqual(openAtB, [{ path: '/work/projB/spec.md' }]);
  assert.deepEqual(hOrigin.calls.focused, ['file-card-B']);
  assert.deepEqual(hOrigin.calls.notices, []);

  // (5b) In-root open failure (8MB FILE_TOO_LARGE / EACCES / RESOURCE_UNAVAILABLE / not-found) must report the real reason, never "연결된 폴더 밖에 있어".
  for (const [code, expectedRe] of [
    ['FILE_TOO_LARGE', /허용된 크기를 넘습니다|파일을 열지 못했습니다/],
    ['EACCES', /읽을 권한이 없는 자료|파일을 열지 못했습니다/],
    ['RESOURCE_UNAVAILABLE', /찾을 수 없거나 열 수 없습니다|파일을 열지 못했습니다/],
  ]) {
    const failingCard = {
      id: `fail-${code}`, isConnected: true, dataset: {},
      _fileConnectedRoot: { rootId: 'r1', displayPath: '/work' },
      _fileView: {
        snapshot: () => ({ rootId: 'r1', fileId: null, sourceConnection: 'connected' }),
        openAt: async () => { throw Object.assign(new Error(code), { code }); },
      },
    };
    const hFail = refHarness({ origin: { verified: false, status: 'unknown' }, connectedCards: [failingCard] });
    hFail.openChatFileReference({ id: `ref-${code}`, type: 'file', target: { path: '/work/big.txt' }, conversationId: 'conv-1', runId: 'run-1' });
    await settle();
    assert.equal(hFail.calls.notices.length, 1);
    assert.doesNotMatch(hFail.calls.notices[0], /연결된 폴더 밖에 있어/, `${code}: must not falsely claim file is outside root`);
    assert.match(hFail.calls.notices[0], expectedRe);
  }

  // Board project in-root failure (openBoardProjectFileAt returned unavailable with cardId + code) must not say outside root.
  const hProjFail = refHarness({
    origin: { verified: false, status: 'unknown' },
    boardProjectResult: { status: 'unavailable', cardId: 'egd-file-card-1', code: 'FILE_TOO_LARGE' },
  });
  hProjFail.openChatFileReference({ id: 'ref-proj-big', type: 'file', target: { path: '/work/huge.log' }, conversationId: 'conv-1', runId: 'run-1' });
  await settle();
  assert.equal(hProjFail.calls.notices.length, 1);
  assert.doesNotMatch(hProjFail.calls.notices[0], /연결된 폴더 밖에 있어/);
  assert.match(hProjFail.calls.notices[0], /허용된 크기를 넘습니다/);

  // (5b) Top search: when connected card openAt rejects (e.g. FILE_TOO_LARGE) or Board project fails inside root, search input/panel stays open and shows actual reason.
  const notices = [];
  let closed = 0;
  const input = { value: '대용량' };
  const failingConnected = {
    id: 'file-big', isConnected: true, dataset: {},
    _fileConnectedRoot: { rootId: 'r-big', displayPath: '/work' },
    _fileView: {
      snapshot: () => ({ rootId: 'r-big', fileId: null, sourceConnection: 'connected' }),
      openAt: async () => { throw Object.assign(new Error('too big'), { code: 'FILE_TOO_LARGE' }); },
    },
  };
  const state = {
    railSearch: {
      query: '대용량', fileQuery: '대용량',
      fileResults: [
        { name: '대용량.csv', path: '/work/대용량.csv', root: '프로젝트', type: 'file' },
        { name: '대용량권한.csv', path: '/proj2/대용량권한.csv', root: '프로젝트', type: 'file' },
      ],
    },
  };
  const snippet = [
    declaration('localPathInsideRoot'),
    declaration('findConnectedFileCardForPath'),
    declaration('revealExistingFileCard'),
    declaration('openRailSearchFile'),
    declaration('railSearchQuery'), declaration('railSearchMatches'), declaration('formatRailSearchFileLocation'),
    declaration('railSearchPathToFileUrl'), declaration('normalizeBrowserUri'), declaration('normalizeBrowserNavigationUri'),
    declaration('buildRailSearchFileResults'), declaration('executeRailSearchResult'),
  ].join('\n');
  const api = new Function(
    'state', 'SurfaceState', 'document', 'spawnBrowserCard', 'closeRailSearchPanel', 'RailSearchView',
    'railSearchNsFileFromPath', 'focusCanvasCard', 'revealOpenCanvasCard', 'transitionFocusForTargetCard',
    'boardNotice', 'openBoardProjectFileAt', 'openBoardProjectFile',
    `${snippet}\nreturn { buildRailSearchFileResults, executeRailSearchResult };`,
  )(
    state,
    { railSearchSectionLabel: () => '파일' },
    { querySelector: sel => (sel === '.egd-rail-search-input' ? input : null), querySelectorAll: sel => (sel === '.egd-file-card' ? [failingConnected] : []), getElementById: () => null },
    () => ({ id: 'br-1' }),
    () => { closed += 1; },
    RailSearchView,
    () => ({ exists: () => true }),
    () => {}, () => {}, () => false,
    msg => notices.push(msg),
    async () => ({ status: 'unavailable', cardId: 'egd-file-card-2', code: 'EACCES' }),
    async () => ({ status: 'outside' }),
  );
  const rows = api.buildRailSearchFileResults('대용량');
  api.executeRailSearchResult(rows[0]);
  await settle();
  assert.equal(closed, 0, 'failed openAt must NOT close search panel');
  assert.equal(input.value, '대용량', 'failed openAt must NOT clear search input');
  assert.equal(state.railSearch.query, '대용량');
  assert.equal(notices.length, 1);
  assert.doesNotMatch(notices[0], /연결된 폴더 밖에 있어/);
  assert.match(notices[0], /허용된 크기를 넘습니다/);

  api.executeRailSearchResult(rows[1]);
  await settle();
  assert.equal(closed, 0);
  assert.equal(input.value, '대용량');
  assert.equal(notices.length, 2);
  assert.doesNotMatch(notices[1], /연결된 폴더 밖에 있어/);
  assert.match(notices[1], /읽을 권한이 없는 자료/);
});

test('Windows full-path case-insensitive matching and showEditedCopy path normalization (macOS /tmp and Windows)', async t => {
  const { localPathInsideRoot } = new Function(`${declaration('localPathInsideRoot')}\nreturn { localPathInsideRoot };`)();
  // Windows: full path (drive + subfolders) must be compared case-insensitively while preserving relative path casing.
  assert.equal(localPathInsideRoot('C:\\work\\sub\\Docs\\견적.md', 'C:\\Work\\Sub'), true);
  assert.equal(localPathInsideRoot('c:\\WORK\\SUB\\Docs\\견적.md', 'C:\\Work\\Sub', { align: true }), 'C:\\Work\\Sub\\Docs\\견적.md');
  assert.equal(localPathInsideRoot('C:/work/sub', 'C:\\Work\\Sub', { allowSame: true }), true);
  assert.equal(localPathInsideRoot('C:\\work\\..\\Secret\\a.md', 'C:\\Work'), false);
  // POSIX paths remain case-sensitive.
  assert.equal(localPathInsideRoot('/Work/a.md', '/work'), false);

  // Connected File Card with Windows subfolder case mismatch still resolves and aligns.
  const winOpenAt = [];
  const winConnected = {
    id: 'file-win-sub', isConnected: true, dataset: {},
    _fileConnectedRoot: { rootId: 'r-win-sub', displayPath: 'C:\\Work\\Sub' },
    _fileView: {
      snapshot: () => ({ rootId: 'r-win-sub', fileId: 'f-win-sub', sourceConnection: 'connected' }),
      openAt: async loc => { winOpenAt.push(loc); return true; },
    },
  };
  const h = refHarness({ origin: { verified: false, status: 'unknown' }, connectedCards: [winConnected] });
  h.openChatFileReference({ id: 'win-sub-1', type: 'file', target: { path: 'c:\\work\\SUB\\Docs\\견적.md' }, conversationId: 'conv-1', runId: 'run-1' });
  await settle();
  assert.deepEqual(winOpenAt, [{ path: 'C:\\Work\\Sub\\Docs\\견적.md' }]);

  // showEditedCopy must consistently handle macOS /tmp <-> /private/tmp and Windows case/slash normalization.
  const seenWanted = [];
  const openedAt = [];
  let spawned = 0;
  const openCard = {
    id: 'edited-card-1',
    isConnected: true,
    dataset: {},
    _fileView: {
      hasEditedCopy: wanted => { seenWanted.push(wanted); return wanted.rootId === 'root-1' && wanted.relativePath === 'sub/견적.md'; },
      editedCopyIsCurrent: async wanted => wanted.rootId === 'root-1' && wanted.relativePath === 'sub/견적.md',
      openAt: async loc => { openedAt.push(loc); return true; },
    },
  };
  const saved = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { querySelectorAll: sel => (sel === '.egd-file-card' ? [openCard] : []) };
  globalThis.window = { AbortController, setTimeout, clearTimeout };
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } });

  const focused = [];
  const zone = createFileCardZone({
    FileCardState, state: { codex: {} }, el: () => ({}),
    allocCardSeq: () => 1, cloneJson: v => JSON.parse(JSON.stringify(v)), bridgeUrl: () => 'http://127.0.0.1:0',
    chatBindingNonce: () => 'n', chatInputSourceForView: () => null, getCodexThreadById: () => null,
    getProjectTarget: () => null, resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 640, height: 500 }),
    spawnDeskWindowShell: () => { spawned += 1; throw new Error('must reuse edited copy instead of spawning new card'); },
    revealPlacedCanvasCard() {}, revealOpenCanvasCard() {}, focusCanvasCard: c => focused.push(c.id),
    boardNotice() {}, markAgendaDirty() {}, openChatInputPanel() {},
    pickNativeFileDirectory: async () => null, pickNativeFileSaveFile: async () => null,
    requestLocalFilePacket: async () => ({ ok: false }),
  });

  const cases = [
    { label: 'macOS /tmp -> /private/tmp', displayPath: '/private/tmp/proj', filePath: '/tmp/proj/sub/견적.md' },
    { label: 'macOS /private/tmp -> /tmp', displayPath: '/tmp/proj', filePath: '/private/tmp/proj/sub/견적.md' },
    { label: 'Windows case & slash', displayPath: 'C:\\Work\\Proj', filePath: 'c:/work/PROJ/sub/견적.md' },
    { label: 'Windows dot segment', displayPath: 'C:\\Work\\Proj', filePath: 'c:\\work\\proj\\.\\sub\\견적.md' },
  ];
  for (const { label, displayPath, filePath } of cases) {
    const res = await zone.openVerifiedRunFile({
      target: { conversationId: 'conv-1', runId: 'run-1', itemId: 'item-1' },
      location: { path: filePath, line: 3 },
      readOrigin: async () => ({
        protocolVersion: 1, verified: true, status: 'verified',
        conversationId: 'conv-1', runId: 'run-1', projectId: 'p1', rootId: 'root-1', directoryId: 'd1',
        displayPath,
      }),
      isCurrent: () => true,
    });
    assert.deepEqual(res, { status: 'opened', cardId: 'edited-card-1' }, label);
  }
  assert.equal(spawned, 0);
  assert.equal(focused.length, cases.length);
  assert.deepEqual(openedAt, cases.map(() => ({ path: 'sub/견적.md', line: 3 })));
  assert.equal(seenWanted.length, cases.length);

  // A file an answer was given has no line of its own: the card with the edited copy comes forward and goes nowhere in it.
  openedAt.length = 0;
  const givenFile = await zone.openVerifiedRunFile({
    target: { conversationId: 'conv-1', runId: 'run-1', itemId: 'item-1' },
    location: { path: '/work/proj/sub/견적.md', line: 1, given: true },
    readOrigin: async () => ({
      protocolVersion: 1, verified: true, status: 'verified',
      conversationId: 'conv-1', runId: 'run-1', projectId: 'p1', rootId: 'root-1', directoryId: 'd1', displayPath: '/work/proj',
    }),
    isCurrent: () => true,
  });
  assert.deepEqual(givenFile, { status: 'opened', cardId: 'edited-card-1' });
  assert.deepEqual(openedAt, [{ path: 'sub/견적.md' }]);
});

test('top search stale folder cancellation stays quiet and file error reason lookup uses Object.hasOwn safely', async () => {
  // 1) openChatFileReference: prototype keys like 'toString'/'constructor' must not leak Function text into notices.
  for (const protoCode of ['toString', 'constructor', 'valueOf']) {
    const failingCard = {
      id: `proto-${protoCode}`, isConnected: true, dataset: {},
      _fileConnectedRoot: { rootId: 'r1', displayPath: '/work' },
      _fileView: {
        snapshot: () => ({ rootId: 'r1', fileId: null, sourceConnection: 'connected' }),
        openAt: async () => { throw Object.assign(new Error('bad'), { code: protoCode }); },
      },
    };
    const h = refHarness({ origin: { verified: false, status: 'unknown' }, connectedCards: [failingCard] });
    h.openChatFileReference({ id: `ref-${protoCode}`, type: 'file', target: { path: '/work/memo.md' }, conversationId: 'conv-1', runId: 'run-1' });
    await settle();
    assert.deepEqual(h.calls.notices, ['파일을 열지 못했습니다 · memo.md']);
  }

  // 2) openRailSearchFile: stale cancellation (both folder and file) shows no 'outside' notice; prototype error codes don't leak.
  const notices = [];
  let closed = 0;
  const input = { value: '견적' };
  const state = {
    railSearch: {
      query: '견적', fileQuery: '견적',
      fileResults: [
        { name: '견적폴더', path: '/proj/견적폴더', root: '프로젝트', type: 'folder' },
        { name: '견적.md', path: '/proj/견적.md', root: '프로젝트', type: 'file' },
        { name: '견적오류.md', path: '/proj/견적오류.md', root: '프로젝트', type: 'file' },
      ],
    },
  };
  const snippet = [
    declaration('localPathInsideRoot'),
    declaration('findConnectedFileCardForPath'),
    declaration('revealExistingFileCard'),
    declaration('openRailSearchFile'),
    declaration('railSearchQuery'), declaration('railSearchMatches'), declaration('formatRailSearchFileLocation'),
    declaration('railSearchPathToFileUrl'), declaration('normalizeBrowserUri'), declaration('normalizeBrowserNavigationUri'),
    declaration('buildRailSearchFileResults'), declaration('executeRailSearchResult'),
  ].join('\n');
  const api = new Function(
    'state', 'SurfaceState', 'document', 'spawnBrowserCard', 'closeRailSearchPanel', 'RailSearchView',
    'railSearchNsFileFromPath', 'focusCanvasCard', 'revealOpenCanvasCard', 'transitionFocusForTargetCard',
    'boardNotice', 'openBoardProjectFileAt', 'openBoardProjectFile',
    `${snippet}\nreturn { buildRailSearchFileResults, executeRailSearchResult };`,
  )(
    state,
    { railSearchSectionLabel: () => '파일' },
    { querySelector: sel => (sel === '.egd-rail-search-input' ? input : null), querySelectorAll: () => [], getElementById: () => null },
    () => ({ id: 'br-1' }),
    () => { closed += 1; },
    RailSearchView,
    () => ({ exists: () => true }),
    () => {}, () => {}, () => false,
    msg => notices.push(msg),
    async loc => (loc.path.endsWith('견적오류.md')
      ? { status: 'unavailable', cardId: 'card-err', code: 'toString' }
      : { status: 'stale' }),
    async () => ({ status: 'stale' }),
  );
  const rows = api.buildRailSearchFileResults('견적');
  assert.equal(rows.length, 3);
  // Stale folder open must stay quiet (no '이 폴더는 연결된 폴더 밖에 있어' notice)
  api.executeRailSearchResult(rows[0]);
  await settle();
  assert.deepEqual(notices, [], 'stale folder open must not emit an outside-folder notice');
  assert.equal(closed, 0);
  // Stale file open must also stay quiet
  api.executeRailSearchResult(rows[1]);
  await settle();
  assert.deepEqual(notices, [], 'stale file open must not emit an outside-folder notice');
  // Prototype key error code in openRailSearchFile must not leak Function text
  api.executeRailSearchResult(rows[2]);
  await settle();
  assert.deepEqual(notices, ['파일을 열지 못했습니다 · 견적오류.md']);
});

test('a Chat card that shows its list is joined to nothing of the conversation it was opened over', () => {
  const file = '/work/가온 견적.md', talk = { id: 'room-1', conversationId: 'conv-1', inputSources: [{ sourceRef: { viewId: 'page-1' } }], messages: [{ artifacts: [{ target: { path: file } }] }] };
  const plain = (id, kind, extra) => ({ id, isConnected: true, dataset: {}, classList: { contains: name => name === kind }, ...extra });
  const layer = [plain('chat-1', 'egd-chat-card', { _chatRoom: {} }), plain('file-1', 'egd-file-card', { _fileView: { openFilePath: () => file } }), plain('page-1', 'egd-browser-card')];
  const joins = view => {
    const collect = new Function('state', 'getCodexThreadById', 'isCardFullscreen', 'persistentEntityGeometry', 'chatCardRoom', 'TalkRooms', `${declaration('deskPhysicsCollectCards')}\nreturn deskPhysicsCollectCards;`)(
      { codex: {} }, (_, id) => (id === talk.id ? talk : null), () => false, () => ({ x: 0, y: 0, width: 300, height: 200 }), () => ({ id: talk.id, view }), { sentCards: () => [] });
    const all = collect({ querySelectorAll: () => layer });
    return all.map(one => [one.id, directCardRelations(one.id, all).map(link => link.toId).sort()]);
  };
  assert.deepEqual(joins('conversation'), [['chat-1', ['file-1', 'page-1']], ['file-1', ['chat-1']], ['page-1', ['chat-1']]]);
  assert.deepEqual(joins('list'), [['chat-1', []], ['file-1', []], ['page-1', []]], 'the row of that conversation shows them, and the rows of the others do not');
});
