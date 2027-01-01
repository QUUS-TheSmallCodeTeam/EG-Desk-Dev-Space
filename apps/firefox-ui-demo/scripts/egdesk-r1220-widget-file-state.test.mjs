import test from 'node:test';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as ChangeReview from '../overlay/resources/EGDeskChangeReview.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function declaration(name) {
  const start = surfaceSource.indexOf(`  function ${name}(`);
  const end = start < 0 ? -1 : surfaceSource.indexOf('\n  }\n', start);
  assert.ok(end > 0, `${name} must exist`);
  return surfaceSource.slice(start, end + 4);
}

test('rail search file/folder row does not spawn about:blank browser card and keeps search input intact', () => {
  const spawned = [];
  let closedPanel = false;
  const input = { value: 'report' };
  const state = {
    railSearch: {
      query: 'report',
      fileQuery: 'report',
      fileResults: [{ name: 'report.md', path: '/tmp/work/report.md', root: '프로젝트', type: 'file' }],
    },
  };
  const api = new Function(
    'state', 'SurfaceState', 'document', 'spawnBrowserCard', 'closeRailSearchPanel', 'RailSearchView',
    `${declaration('railSearchQuery')}\n${declaration('railSearchMatches')}\n${declaration('formatRailSearchFileLocation')}\n${declaration('railSearchPathToFileUrl')}\n${declaration('normalizeBrowserUri')}\n${declaration('normalizeBrowserNavigationUri')}\n${declaration('buildRailSearchFileResults')}\n${declaration('executeRailSearchResult')}\nreturn { buildRailSearchFileResults, executeRailSearchResult };`,
  )(
    state,
    { railSearchSectionLabel: () => '파일' },
    { querySelector: (sel) => (sel === '.egd-rail-search-input' ? input : null) },
    (url, opts) => { spawned.push({ url, opts }); return { id: 'br-1' }; },
    () => { closedPanel = true; },
    RailSearchView,
  );

  const rows = api.buildRailSearchFileResults('report');
  assert.equal(rows.length, 1);
  const ok = api.executeRailSearchResult(rows[0]);
  assert.equal(ok, false, 'unsupported file:// rail search row must return false');
  assert.equal(spawned.length, 0, 'must not spawn an about:blank browser card for rejected file:// URL');
  assert.equal(input.value, 'report', 'must preserve typed search query when file row cannot open');
  assert.equal(closedPanel, false, 'must keep search panel open when file row cannot open');
});

test('codexSourceWorkScreenButton verifies fileId and draftId so switching card V from file A to B never opens B as A', () => {
  const calls = [];
  const fileCard = {
    id: 'egd-file-card-1',
    isConnected: true,
    classList: { contains: (c) => c === 'egd-file-card' || c === 'egd-canvas-card' },
    matches: (sel) => sel === '.egd-canvas-card, .egd-canvas-shape',
    _fileView: { snapshot: () => ({ fileId: 'file-A', draftId: 'draft-A' }) },
  };
  const doc = {
    getElementById: (id) => (id === 'egd-file-card-1' ? fileCard : null),
  };
  const el = (tag, props = {}, ...children) => ({ tag, props, children, click: () => props.onclick?.({ stopPropagation() {} }) });

  const { codexSourceWorkScreenButton } = new Function(
    'document', 'el', 'state', 'ChatCanvasLinks', 'contextCandidateLabel', 'deskIcon',
    'boardNotice', 'focusCanvasCard', 'revealOpenCanvasCard',
    `${declaration('goToRunWorkScreen')}\n${declaration('codexSourceWorkScreenButton')}\nreturn { codexSourceWorkScreenButton };`,
  )(
    doc,
    el,
    { codex: { chatCardEntityId: null } },
    { WORK_SCREEN_LABEL: '현재 작업 화면' },
    () => 'A.txt',
    () => ({ tag: 'svg' }),
    (msg) => calls.push(['notice', msg]),
    (c) => calls.push(['focus', c.id]),
    (c) => calls.push(['reveal', c.id]),
  );

  const refA = {
    sourceId: 'src-1',
    localSource: {
      kind: 'file',
      label: 'A.txt · 작업사본',
      sourceRef: { viewId: 'egd-file-card-1', fileId: 'file-A', draftId: 'draft-A' },
    },
  };

  // While V still holds file A, button renders and click navigates to V.
  const btnWhileA = codexSourceWorkScreenButton(refA);
  assert.ok(btnWhileA, 'button must render while file card still holds file A');

  // Card V switches to file B after button was already rendered!
  fileCard._fileView = { snapshot: () => ({ fileId: 'file-B', draftId: 'draft-B' }) };

  // Re-rendering button must NOT offer A's button pointing at B.
  assert.equal(codexSourceWorkScreenButton(refA), null, 'button must not render after card switched from A to B');

  // Clicking previously-rendered button must NOT focus/reveal B!
  btnWhileA.click();
  assert.equal(calls.some(([k]) => k === 'focus' || k === 'reveal'), false, 'stale click must not navigate to B');
  assert.equal(calls.some(([k]) => k === 'notice'), true, 'stale click must inform user instead of focusing B');
});

test('openVerifiedRunReview falls back to next surviving file or diff move destination when first non-deleted file is missing', async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-r1220-review-')));
  t.after(async () => { await fs.rm(temp, { recursive: true, force: true }); });
  const rootDir = path.join(temp, 'proj');
  await fs.mkdir(rootDir);
  const surviving = path.join(rootDir, 'surviving.txt');
  const movedDest = path.join(rootDir, 'renamed-dest.txt');
  await fs.writeFile(surviving, 'hello surviving\n');
  await fs.writeFile(movedDest, 'moved content\n');

  const adapter = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(temp, 'drafts'),
    localOwnerScope: 'r1220-local',
    resolveRootSelection: async () => rootDir,
  });
  const attached = await adapter.dispatch({
    method: 'POST',
    pathname: EGDESK_FILE_ENDPOINTS.attachProject,
    body: { boardId: 'b1', selectionId: 'pick-1' },
    ownerScope: 'r1220-local',
  });
  assert.equal(attached.status, 200);
  const ws = await adapter.resolveProjectWorkspace({ ownerScope: 'r1220-local', boardId: 'b1' });
  const originRes = await adapter.resolveRunProjectOrigin({
    ownerScope: 'r1220-local',
    origin: {
      project: {
        projectId: ws.projectId,
        source: 'board',
        boardId: ws.boardId,
        roomId: ws.roomId,
        fileOwnerScope: 'r1220-local',
        startCwd: ws.absolutePath,
        fsIdentity: ws.identity,
      },
    },
  });

  const target = { conversationId: 'conv-r1', runId: 'run-r1', itemId: 'item-r1' };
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
    request: async (pathname, body) => (await adapter.dispatch({ method: 'POST', pathname, body, ownerScope: 'r1220-local' })).body,
  });
  const savedGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    ChromeUtils: globalThis.ChromeUtils,
    formatErrorText: globalThis.formatErrorText,
  };
  globalThis.document = doc;
  globalThis.window = { AbortController, setTimeout, clearTimeout };
  globalThis.ChromeUtils = {
    importESModule: (url = '') => {
      if (String(url).includes('ChangeReview')) return ChangeReview;
      return {
        ...FileView,
        createEGDeskFileServiceCallbacks: createService,
        createEGDeskNativeFilePickers: () => ({ chooseRoot: async () => null }),
      };
    },
  };
  globalThis.formatErrorText = (e) => String(e?.message || e || '');
  t.after(() => {
    for (const [k, v] of Object.entries(savedGlobals)) {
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
      return {
        root,
        slots: { identity, actions, content },
        controls: { setCloseGuard() {} },
        setCloseGuard() {},
        requestClose() { root.remove(); },
      };
    },
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 640, height: 480 }),
    revealPlacedCanvasCard: () => {},
    focusCanvasCard: () => {},
    markAgendaDirty: () => {},
    boardNotice: () => {},
  });

  // Case 1: first modified file is missing on disk, second modified file exists -> must still open review on second file!
  const missingFirst = path.join(rootDir, 'no-longer-here.txt');
  const openedMixed = await zone.openVerifiedRunReview({
    target,
    readOrigin,
    isCurrent: () => true,
    changes: [
      { path: missingFirst, kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b\n' },
      { path: surviving, kind: 'update', diff: '@@ -1 +1 @@\n-old\n+hello surviving\n' },
    ],
  });
  assert.equal(openedMixed.status, 'opened', 'missing first file must fall back to surviving second file');
  const card1 = doc.getElementById(openedMixed.cardId);
  assert.ok(card1?._fileView?.snapshot()?.fileId, 'surviving file must be opened');

  // Case 2: only non-deleted file was moved via diff "Moved to: ..." -> must open destination file!
  const openedMoved = await zone.openVerifiedRunReview({
    target,
    readOrigin,
    isCurrent: () => true,
    changes: [
      { path: path.join(rootDir, 'old-name.txt'), kind: 'update', diff: '@@ -1 +1 @@\n-old\n+moved content\nMoved to: ' + movedDest + '\n' },
    ],
  });
  assert.equal(openedMoved.status, 'opened', 'diff Moved to destination must open');

  // Case 3: ALL non-deleted files are missing on disk -> must fall back to rootOnly folder review instead of aborting!
  const openedAllGone = await zone.openVerifiedRunReview({
    target,
    readOrigin,
    isCurrent: () => true,
    changes: [
      { path: missingFirst, kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b\n' },
      { path: path.join(rootDir, 'deleted.txt'), kind: 'delete', diff: 'gone\n' },
    ],
  });
  assert.equal(openedAllGone.status, 'opened', 'when all non-deleted files disappeared, review must fall back to verified folder');
});
