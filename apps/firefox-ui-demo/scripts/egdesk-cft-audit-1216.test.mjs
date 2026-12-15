// 임시 이름(승인 대기): scripts/egdesk-cft-audit-1216.test.mjs
// Deterministic regression & negative-control suite for Lane chat-file-terminal-audit-1216.
// Covers Chat/Markdown/Brief/SSE, File-service/FileView/DiffView, and Terminal/PTY fixes.
// Set EGDESK_CFT_AUDIT_ROOT=<path-to-apps/firefox-ui-demo> to run negative control against unpatched 82e8b925.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const DEMO_ROOT = process.env.EGDESK_CFT_AUDIT_ROOT
  ? path.resolve(process.env.EGDESK_CFT_AUDIT_ROOT)
  : path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const loadMod = rel => import(pathToFileURL(path.join(DEMO_ROOT, rel)).href);

const Markdown = await loadMod('overlay/resources/EGDeskMarkdown.sys.mjs');
const BoardThread = await loadMod('overlay/resources/EGDeskBoardThread.sys.mjs');
const BriefRenderer = await loadMod('overlay/resources/EGDeskBriefRenderer.sys.mjs');
const ChatState = await loadMod('overlay/resources/EGDeskChatState.sys.mjs');
const DiffView = await loadMod('overlay/resources/EGDeskDiffView.sys.mjs');
const FileView = await loadMod('overlay/resources/EGDeskFileView.sys.mjs');
const TerminalState = await loadMod('overlay/resources/EGDeskTerminalState.sys.mjs');
const { BoundedSseClient } = await loadMod('helper/codex-bridge-sse.mjs');
const { createEGDeskFileService } = await loadMod('helper/egdesk-file-service.mjs');
const { TerminalSessionRegistry } = await loadMod('helper/terminal-sessions.mjs');

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeFakeDom() {
  class FakeNode {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentElement = null;
      this.attributes = new Map();
      this.dataset = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.className = '';
      this.value = '';
      this.tabIndex = 0;
      this.scrollTop = 0;
      this._text = '';
      this.isConnected = true;
    }
    get firstChild() { return this.children[0] || null; }
    get textContent() {
      return this.children.map(c => (typeof c.nodeValue === 'string' ? c.nodeValue : c.textContent)).join('');
    }
    set textContent(v) {
      const str = String(v ?? '');
      this.children = str ? [{ nodeValue: str }] : [];
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) { this.attributes.delete(k); }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === 'string') { this.children.push({ nodeValue: n }); continue; }
        if (n.parentElement) n.parentElement.removeChild(n);
        n.parentElement = this;
        n.isConnected = this.isConnected;
        this.children.push(n);
      }
    }
    appendChild(n) { this.append(n); return n; }
    removeChild(n) {
      const idx = this.children.indexOf(n);
      if (idx >= 0) { this.children.splice(idx, 1); n.parentElement = null; n.isConnected = false; }
      return n;
    }
    remove() { if (this.parentElement) this.parentElement.removeChild(this); else this.isConnected = false; }
    replaceChildren(...nodes) {
      for (const c of this.children) { if (c && typeof c === 'object') { c.parentElement = null; c.isConnected = false; } }
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type, extra = {}) {
      const ev = { type, target: this, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
      return ev;
    }
    click() { this.dispatch('click'); }
    focus() { this.ownerDocument.activeElement = this; }
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentElement; }
      return false;
    }
    matches(sel) {
      if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
      const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(sel);
      if (attrMatch) {
        const val = this.getAttribute(attrMatch[1]);
        return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
      }
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    closest(sel) {
      let cur = this;
      while (cur) { if (cur.matches?.(sel)) return cur; cur = cur.parentElement; }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c instanceof FakeNode) {
            if (c.matches(sel)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const doc = {
    activeElement: null,
    defaultView: { setTimeout, clearTimeout, navigator: {} },
    createElement: tag => new FakeNode(tag, doc),
    createElementNS: (_ns, tag) => new FakeNode(tag, doc),
    createTextNode: val => ({ nodeValue: String(val ?? '') }),
  };
  return { doc, FakeNode };
}

// ============================================================================
// 1. EGDeskMarkdown.sys.mjs — O(N) pathological inputs, XSS scheme checks, clipboard catch
// ============================================================================
test('EGDeskMarkdown: 40KB pathological unclosed [, [a](, <a, and fence complete linearly (< 100ms)', () => {
  const { doc } = makeFakeDom();
  const cases = [
    ['unclosed-[', () => Markdown.inlineMarkdown('['.repeat(40000))],
    ['unclosed-[a](', () => Markdown.inlineMarkdown('[a]('.repeat(10000))],
    ['unclosed-<a', () => Markdown.inlineMarkdown('<a '.repeat(13333))],
    ['unclosed-fence', () => {
      const c = doc.createElement('div');
      Markdown.appendMarkdown(c, '```' + 'a'.repeat(40000));
      return c;
    }],
  ];
  for (const [name, run] of cases) {
    const t0 = performance.now();
    const res = run();
    const ms = performance.now() - t0;
    assert.ok(res != null, `${name} returns result`);
    assert.ok(ms < 100, `${name} took ${ms.toFixed(1)}ms (expected < 100ms, quadratic regression if >= 100ms)`);
  }
});

test('EGDeskMarkdown: nested brackets, angle destinations, code fences, and XSS schemes remain exact', () => {
  const { doc } = makeFakeDom();
  const opened = [];
  const root = doc.createElement('div');
  Markdown.appendMarkdown(root,
    '[label [inner]](https://example.com/(a)) [ang](<https://example.com/a)b>) [bad](JaVaScRiPt:alert(1)) [bad2](data:text/html,<svg>) [ctl](https://example.com/\u0007x)\n```js\nconst x = 1;\n```',
    { openWeb: url => opened.push(url) },
  );
  const links = root.querySelectorAll('a');
  assert.deepEqual(links.map(a => a.getAttribute('href')), [
    'https://example.com/(a)',
    'https://example.com/a)b',
  ]);
  const unverified = root.querySelectorAll('[data-verification="unverified"]');
  assert.equal(unverified.length, 3, 'javascript:, data:, and control-char URLs must remain unverified spans');
  const code = root.querySelector('code');
  assert.ok(code && code.textContent.includes('const x = 1;'));
});

test('EGDeskMarkdown: appendCodeBlock catches rejected clipboard.writeText promise without unhandledRejection', async () => {
  const { doc } = makeFakeDom();
  let unhandled = 0;
  const onUnhandled = () => { unhandled++; };
  process.on('unhandledRejection', onUnhandled);
  try {
    doc.defaultView.navigator.clipboard = { writeText: () => Promise.reject(new Error('denied')) };
    const root = doc.createElement('div');
    Markdown.appendCodeBlock(root, 'echo hi', 'sh');
    const btn = root.querySelector('[data-testid="chat-code-copy"]');
    btn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(unhandled, 0, 'rejected clipboard writeText must not trigger unhandledRejection');
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

// ============================================================================
// 2. EGDeskBoardThread.sys.mjs — O(N) on 40KB < and [ inputs
// ============================================================================
test('EGDeskBoardThread: 40KB pathological < and [ inputs stay O(N) (< 100ms) while preserving masking', () => {
  for (const [label, input] of [['40K-<', '<'.repeat(40000)], ['40K-[', '['.repeat(40000)]]) {
    const t0 = performance.now();
    const out = BoardThread.boardLiteralMasked(input);
    const ms = performance.now() - t0;
    assert.equal(out.length, input.length);
    assert.ok(ms < 100, `${label} took ${ms.toFixed(1)}ms (expected < 100ms)`);
  }
  const members = [{ kind: 'agent', profileId: 'designer', label: '디자이너' }];
  assert.deepEqual(
    BoardThread.boardAddresses('<[@디자이너](agent://designer)> [@디자이너](https://example.com/)', members).mentioned,
    [],
  );
  assert.deepEqual(
    BoardThread.boardAddresses('[@디자이너](agent://designer) 확인', members).mentioned.map(m => m.profileId),
    ['designer'],
  );
});

// ============================================================================
// 3. EGDeskBriefRenderer.sys.mjs — prototype keys, safeExportHref, NaN bar-chart
// ============================================================================
test('EGDeskBriefRenderer: blocks prototype keys, credentialed/control hrefs, and NaN bar widths', () => {
  const maliciousBrief = {
    title: 'Audit <script>alert(1)</script>',
    source: { agent: 'toString' },
    blocks: [
      { id: 'b1', type: 'metrics', items: [{ label: 'L', value: '1', trend: 'constructor' }] },
      { id: 'b2', type: 'checklist', items: [{ id: 'i1', label: 'X', status: 'toString' }] },
      { id: 'b3', type: 'callout', tone: 'valueOf', body: 'hi' },
      { id: 'b4', type: 'spotlight', targets: [{ label: 'S', cardType: 'constructor' }] },
      { id: 'b5', type: 'bar-chart', max: 'bad', items: [{ label: 'B', value: 'notanumber' }] },
      {
        id: 'b6',
        type: 'actions',
        items: [
          { id: 'a1', type: 'open-url', label: 'Cred', url: 'https://user:pass@evil.example/secret' },
          { id: 'a2', type: 'open-url', label: 'Ctrl', url: 'https://evil.example/\u0000bad' },
          { id: 'a3', type: 'open-url', label: 'Hostless', url: 'http://' },
          { id: 'a4', type: 'open-url', label: 'JS', url: 'JaVaScRiPt:alert(1)' },
          { id: 'a5', type: 'open-url', label: 'Good', url: 'https://example.com/ok?a=1' },
          { id: 'a6', type: 'toString', label: 'ProtoAct' },
        ],
      },
    ],
  };

  const html = BriefRenderer.briefToStandaloneHtml(maliciousBrief);
  assert.equal(html.includes('[native code]'), false, 'must never leak Object.prototype function text');
  assert.equal(html.includes('width="NaN"'), false, 'bar-chart must never emit width="NaN"');
  assert.equal(html.includes('<script>alert(1)'), false, 'title must be HTML escaped');
  assert.equal(html.includes('href="https://user:pass@evil.example'), false, 'credentialed URL must not become href');
  assert.equal(html.includes('evil.example/\u0000'), false, 'control-char URL must not become href');
  assert.equal(html.includes('href="http://"'), false, 'hostless http:// must not become href');
  assert.equal(html.includes('JaVaScRiPt:'), false, 'javascript: URL must not become href');
  assert.equal(html.includes('href="https://example.com/ok?a=1"'), true, 'safe https URL remains linked');
});

// ============================================================================
// 4. EGDeskChatState.sys.mjs — prototype-key safety in admission & state reducers
// ============================================================================
test('EGDeskChatState: rejects prototype-key requestId admission and handles prototype streamId/conversationId safely', () => {
  const state = ChatState.createChatProtocolState();
  assert.equal(ChatState.canAdmitChatEvent(state, [], { requestId: 'toString' }), false);
  assert.equal(ChatState.canAdmitChatEvent(state, [], { requestId: 'constructor' }), false);
  assert.equal(ChatState.canAdmitChatEvent(state, [], { requestId: '__proto__' }), false);

  assert.doesNotThrow(() => {
    ChatState.mergeChatSnapshot(state, {
      conversationId: 'c1', streamId: 'toString', seq: 1, connection: 'ready', runs: [],
    }, 't1');
    ChatState.mergeChatSnapshot(state, {
      conversationId: '__proto__', streamId: '__proto__', seq: 2, connection: 'ready', runs: [],
    }, 't1');
  });
  assert.equal(Object.getPrototypeOf(state.streams), Object.prototype);
  assert.equal(Object.getPrototypeOf(state.histories), Object.prototype);

  const reduced = ChatState.reduceChatEvent(state, {
    type: 'chat.event', v: 2, engineId: 'codex', streamId: 'constructor', seq: 3,
    conversationId: 'toString', runId: 'r1', clientThreadId: 't1',
    event: 'run.started', ts: 1000, details: {},
  });
  assert.ok(reduced && reduced.runId === 'r1');
});

// ============================================================================
// 5. codex-bridge-sse.mjs — BoundedSseClient synchronous write error cleanup
// ============================================================================
test('BoundedSseClient: synchronous error/close during write() leaves no orphaned drain timer and returns false', () => {
  let armed = 0;
  let cleared = 0;
  const res = new EventEmitter();
  res.destroyed = false;
  res.writableEnded = false;
  res.writableLength = 0;
  res.destroy = () => { res.destroyed = true; };
  res.write = () => { res.emit('error', new Error('EPIPE')); return false; };

  const client = new BoundedSseClient(res, {
    setTimer: () => { armed++; return { id: armed }; },
    clearTimer: () => { cleared++; },
  });
  const ok = client.send('data: hello\n\n');
  assert.equal(ok, false);
  assert.equal(client.closed, true);
  assert.equal(client.blocked, false);
  assert.equal(armed - cleared, 0, 'zero orphaned timers may remain after sync write error');
});

// ============================================================================
// 6. EGDeskDiffView.sys.mjs — splitMovedTo O(N) on 40KB newlines
// ============================================================================
test('EGDeskDiffView.splitMovedTo: handles 40KB newlines in < 50ms and preserves exact split semantics', () => {
  for (const [name, text] of [['40K-LF', '\n'.repeat(40000) + 'x'], ['15K-CRLF', '\r\n'.repeat(15000) + 'x']]) {
    const t0 = performance.now();
    const res = DiffView.splitMovedTo(text);
    const ms = performance.now() - t0;
    assert.equal(res.movePath, null);
    assert.equal(res.diff, text);
    assert.ok(ms < 50, `${name} took ${ms.toFixed(1)}ms (expected < 50ms)`);
  }
  assert.deepEqual(
    DiffView.splitMovedTo('@@ -1 +1 @@\n-a\n+b\n\nMoved to: src/new.js\n'),
    { diff: '@@ -1 +1 @@\n-a\n+b\n', movePath: 'src/new.js' },
  );
  assert.deepEqual(DiffView.splitMovedTo('Moved to: a.js'), { diff: '', movePath: 'a.js' });
  assert.deepEqual(DiffView.splitMovedTo('\n\nMoved to: a.js'), { diff: '', movePath: 'a.js' });
  assert.deepEqual(DiffView.splitMovedTo('a\nMoved to:   \n'), { diff: 'a\n', movePath: null });
  assert.deepEqual(DiffView.splitMovedTo('foo\rMoved to: a.js'), { diff: 'foo\rMoved to: a.js', movePath: null });
});

// ============================================================================
// 7. egdesk-file-service.mjs — Korean NFD vs NFC filename search parity
// ============================================================================
test('egdesk-file-service: Korean NFD filenames match NFC search queries in both walk and git-index modes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'egd-cft-nfd-test-'));
  try {
    const nfdName = '회의록_2026.md'.normalize('NFD');
    await fs.writeFile(path.join(tmpDir, nfdName), 'line with [regex](special)*\\ chars\n');
    const draftStore = {
      create: async d => d,
      get: async () => null,
      compareAndSwap: async (_id, _h, n) => n,
    };

    const walkSvc = createEGDeskFileService({ draftStore, gitReview: { listFiles: async () => null, grep: async () => null } });
    const walkRoot = await walkSvc.registerRoot(tmpDir);
    const walkNfc = await walkSvc.search({ rootId: walkRoot.rootId, query: '회의록'.normalize('NFC') });
    assert.equal(walkNfc.matches.length, 1, 'walk search must find NFD Korean file with NFC query');
    const walkNfd = await walkSvc.search({ rootId: walkRoot.rootId, query: '회의록'.normalize('NFD') });
    assert.equal(walkNfd.matches.length, 1, 'walk search must also find with NFD query');

    // Regex metacharacters in content search must not throw
    const metaSearch = await walkSvc.searchContents({ rootId: walkRoot.rootId, query: '[regex](special)*\\' });
    assert.equal(metaSearch.matches.length, 1);

    const gitSvc = createEGDeskFileService({
      draftStore,
      gitReview: { listFiles: async () => ({ paths: [nfdName], truncated: false }) },
    });
    const gitRoot = await gitSvc.registerRoot(tmpDir);
    const gitNfc = await gitSvc.search({ rootId: gitRoot.rootId, query: '회의록'.normalize('NFC') });
    assert.equal(gitNfc.matches.length, 1, 'git-index search must find NFD Korean file with NFC query');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 8. EGDeskFileView.sys.mjs — stale search race, dir toggle/error race, null-draft save, close cleanup
// ============================================================================
test('EGDeskFileView: fences stale async searches, directory expand/collapse & error retry, and save-during-switch', async () => {
  const { doc } = makeFakeDom();
  const slowSearch = deferred();
  const fastSearch = deferred();
  const slowDir = deferred();
  let dirCalls = 0;
  let failDirOnce = true;
  const slowFlush = deferred();
  let saveDraftCalls = [];

  const service = {
    async listDirectory({ directoryId }) {
      if (directoryId === 'dir-root') {
        return {
          entries: [
            { id: 'dir-sub', name: 'sub', kind: 'directory' },
            { id: 'dir-err', name: 'flaky', kind: 'directory' },
            { id: 'f-text', name: 'a.txt', kind: 'file', size: 4 },
            { id: 'f-bin', name: 'b.bin', kind: 'file', size: 4 },
          ],
          nextCursor: null,
          total: 4,
        };
      }
      if (directoryId === 'dir-sub') return slowDir.promise;
      if (directoryId === 'dir-err') {
        dirCalls++;
        if (failDirOnce) { failDirOnce = false; throw new Error('temporary failure'); }
        return { entries: [{ id: 'f-inner', name: 'inner.txt', kind: 'file', size: 2 }], nextCursor: null, total: 1 };
      }
      return { entries: [], nextCursor: null, total: 0 };
    },
    async search({ query }) {
      if (query === 'alpha') return slowSearch.promise;
      if (query === 'beta') return fastSearch.promise;
      return { matches: [], truncated: false };
    },
    async readFile({ fileId }) {
      if (fileId === 'f-bin') return { fileId, name: 'b.bin', size: 4, sha256: 'b'.repeat(64), diskRevision: '1:2:b', kind: 'binary-or-invalid-utf8', text: null };
      return { fileId, name: 'a.txt', size: 4, sha256: 'a'.repeat(64), diskRevision: '1:1:a', kind: 'text', text: 'init' };
    },
    async createDraft({ fileId }) {
      return { id: `draft-${fileId}`, fileId, rootId: 'r1', name: 'a.txt', head: 'h0', baseText: 'init', text: 'init', sourceHash: 'a'.repeat(64), sourceRevision: '1:1:a', bufferRevision: 0, savedRevision: 0, savedHash: 'a'.repeat(64), saveAsAvailable: false };
    },
    async updateDraft({ draftId, text }) {
      await slowFlush.promise;
      return { id: draftId, fileId: 'f-text', rootId: 'r1', name: 'a.txt', head: 'h1', baseText: 'init', text, sourceHash: 'a'.repeat(64), sourceRevision: '1:1:a', bufferRevision: 1, savedRevision: 0, savedHash: 'a'.repeat(64), saveAsAvailable: false };
    },
    async saveDraft(args) {
      saveDraftCalls.push(args);
      return { draft: { id: args.draftId, fileId: 'f-text', rootId: 'r1', name: 'a.txt', head: 'h2', baseText: 'init', text: 'edited', sourceHash: 'a'.repeat(64), sourceRevision: '1:1:a', bufferRevision: 1, savedRevision: 1, savedHash: 'c'.repeat(64), saveAsAvailable: false } };
    },
    async saveAs() { throw new Error('unused'); },
    async diffDraft() { return { hunks: [] }; },
  };

  const view = FileView.createEGDeskFileView({ document: doc, service, loadCodeEditor: () => null });
  await view.openRoot({ rootId: 'r1', directoryId: 'dir-root', name: 'demo' });

  // 8a. Stale search race: alpha (slow) submitted first, beta (fast) submitted second
  const searchInput = view.element.querySelector('.egdesk-file-search-input');
  const searchForm = view.element.querySelector('.egdesk-file-search');
  const searchResults = view.element.querySelector('.egdesk-file-search-results');

  searchInput.value = 'alpha';
  searchForm.dispatch('submit');
  searchInput.value = 'beta';
  searchForm.dispatch('submit');
  fastSearch.resolve({ matches: [{ id: 'f-text', relativePath: 'beta.txt', kind: 'file' }], truncated: false });
  await new Promise(r => setTimeout(r, 10));
  assert.ok(searchResults.textContent.includes('beta.txt'));
  slowSearch.resolve({ matches: [{ id: 'f-text', relativePath: 'stale-alpha.txt', kind: 'file' }], truncated: false });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(searchResults.textContent.includes('stale-alpha.txt'), false, 'stale alpha search must not overwrite beta results');
  assert.ok(searchResults.textContent.includes('beta.txt'));

  // 8b. Clearing search ("") while slow search is in flight must not repopulate results
  const clearSlow = deferred();
  const origSearch = service.search;
  service.search = async ({ query }) => (query === 'gamma' ? clearSlow.promise : origSearch({ query }));
  searchInput.value = 'gamma';
  searchForm.dispatch('submit');
  searchInput.value = '';
  searchForm.dispatch('submit');
  clearSlow.resolve({ matches: [{ id: 'f-text', relativePath: 'ghost.txt', kind: 'file' }], truncated: false });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(searchResults.textContent.includes('ghost.txt'), false, 'cleared search must not be repopulated by stale response');

  // 8c. Stale searchContents race must not overwrite newer content search
  const slowContent = deferred();
  const fastContent = deferred();
  service.searchContents = async ({ query }) => (query === 'c-old' ? slowContent.promise : fastContent.promise);
  const contentView = FileView.createEGDeskFileView({ document: doc, service, loadCodeEditor: () => null });
  await contentView.openRoot({ rootId: 'r1', directoryId: 'dir-root', name: 'demo' });
  contentView.element.querySelector('[data-mode="contents"]')?.click?.();
  const contentModeBtn = contentView.element.querySelectorAll('.egdesk-file-search-mode').find(b => b.dataset.mode === 'contents');
  contentModeBtn.click();
  const cInput = contentView.element.querySelector('.egdesk-file-search-input');
  const cForm = contentView.element.querySelector('.egdesk-file-search');
  const cResults = contentView.element.querySelector('.egdesk-file-search-results');
  cInput.value = 'c-old';
  cForm.dispatch('submit');
  cInput.value = 'c-new';
  cForm.dispatch('submit');
  fastContent.resolve({ matches: [{ fileId: 'f-text', relativePath: 'new.txt', lineNumber: 1, lineContent: 'c-new', matchRanges: [{ start: 0, end: 5 }] }], truncated: false });
  await new Promise(r => setTimeout(r, 10));
  slowContent.resolve({ matches: [{ fileId: 'f-text', relativePath: 'old.txt', lineNumber: 1, lineContent: 'c-old', matchRanges: [{ start: 0, end: 5 }] }], truncated: false });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(cResults.textContent.includes('old.txt'), false, 'stale searchContents must not overwrite newer content search');
  assert.ok(cResults.textContent.includes('new.txt'));
  await contentView.close();

  // 8f. close() disposes active changeReview
  let reviewDisposed = 0;
  const reviewView = FileView.createEGDeskFileView({
    document: doc,
    service: { ...service, resolvePath: async () => ({ id: 'f-text', kind: 'file' }) },
    loadCodeEditor: () => null,
    parts: {
      changeReview: {
        createChangeReview: () => ({
          element: doc.createElement('div'),
          load: async () => {},
          dispose: () => { reviewDisposed++; },
        }),
      },
    },
  });
  await reviewView.openRoot({ rootId: 'r1', directoryId: 'dir-root', name: 'demo' });
  await reviewView.showChangeReview([{ path: 'a.txt', kind: 'update', diff: '' }]);
  await reviewView.close();
  assert.equal(reviewDisposed, 1, 'FileView.close() must dispose active changeReview');

  // 8d-1. Rapid expand -> collapse before listDirectory resolves must keep group hidden
  const treeItems = view.element.querySelectorAll('[role="treeitem"]');
  const subDir = treeItems.find(n => n.dataset.name === 'sub');
  subDir.click(); // expand (in flight)
  subDir.click(); // collapse immediately
  assert.equal(subDir.getAttribute('aria-expanded'), 'false');
  slowDir.resolve({ entries: [{ id: 'f-s1', name: 'child.txt', kind: 'file', size: 1 }], nextCursor: null, total: 1 });
  await new Promise(r => setTimeout(r, 10));
  const subGroup = subDir.querySelector('[role="group"]');
  assert.equal(subGroup.hidden, true, 'collapsed directory must stay hidden when slow listing finishes');

  // 8d-2. Failed initial expand must allow retry on next click
  const flakyDir = treeItems.find(n => n.dataset.name === 'flaky');
  flakyDir.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(flakyDir.getAttribute('aria-expanded'), 'false', 'failed expand resets aria-expanded');
  flakyDir.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(dirCalls, 2, 'second click retries listDirectory');
  assert.ok(flakyDir.querySelector('[role="group"]')?.textContent.includes('inner.txt'));

  // 8e. Save while switching to a binary file must not throw TypeError or call saveDraft
  await view.openFile('f-text');
  const editor = view.element.querySelector('.egdesk-file-editor');
  editor.value = 'edited';
  const saveBtn = view.element.querySelector('.egdesk-file-save-button');
  saveBtn.click(); // starts flush() waiting on slowFlush
  const openBinPromise = view.openFile('f-bin'); // switches to binary (draft -> null) after flush
  slowFlush.resolve();
  await openBinPromise;
  await new Promise(r => setTimeout(r, 15));
  const errEl = view.element.querySelector('.egdesk-file-error');
  assert.equal(errEl.hidden, true, `unexpected error banner during save+switch: ${errEl.textContent}`);
  assert.equal(saveDraftCalls.length, 0, 'stale save must not run after switching to another file');

  await view.close();
});

// ============================================================================
// 9. terminal-sessions.mjs — stream error listeners, PTY error listener, expireLocal non-loop, UTF-8 split
// ============================================================================
test('TerminalSessionRegistry: attaches pipe/PTY error listeners, prevents dead-spawn retry loop, preserves split UTF-8', async () => {
  const scheduled = [];
  const reg = new TerminalSessionRegistry({
    maxOutputBytes: 12,
    schedule: (fn, ms) => { const h = { fn, ms, cancelled: false }; scheduled.push(h); return h; },
    cancel: h => { if (h) h.cancelled = true; },
  });

  // 9a. Pipe stdin/stdout/stderr error events do not throw Unhandled 'error'
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin.write = () => { child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); return false; };
  child.kill = () => false;
  reg.register({ id: 'pipe-err', process: child, usePty: false, shell: '/bin/sh', cols: 80, rows: 24 });
  assert.equal(child.stdin.listenerCount('error'), 1);
  assert.equal(child.stdout.listenerCount('error'), 1);
  assert.equal(child.stderr.listenerCount('error'), 1);
  assert.doesNotThrow(() => child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })));
  assert.equal(reg.snapshot('pipe-err').code, 'PROCESS_ERROR');
  // Close removes listeners & prevents expireLocal infinite retry loop
  reg.ownLocal('pipe-err', 'owner-1', 'view-1');
  child.emit('close', null, null);
  assert.equal(child.stdin.listenerCount('error'), 0);
  reg.closeLocalScope('owner-1');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(scheduled.length, 0, 'closed spawn-failed pipe must not schedule infinite 5s kill retry loop');

  // 9b. POSIX node-pty EventEmitter gets error listener (disposed on exit)
  const pty = new EventEmitter();
  const exits = [];
  pty.onData = () => ({ dispose() {} });
  pty.onExit = fn => { exits.push(fn); return { dispose() {} }; };
  reg.register({ id: 'pty-posix', process: pty, usePty: true, shell: '/bin/zsh', cols: 80, rows: 24 });
  assert.equal(pty.listenerCount('error'), 1);
  assert.doesNotThrow(() => pty.emit('error', new Error('EIO')));
  assert.equal(reg.snapshot('pty-posix').code, 'PROCESS_ERROR');
  exits[0]({ exitCode: 1, signal: 0 });
  assert.equal(pty.listenerCount('error'), 0);

  // 9c-2. Persistent kill failure on a live process is bounded (caps at 12 retries, never loops forever)
  const retryJobs = [];
  const reg2 = new TerminalSessionRegistry({
    schedule: (fn, ms) => { const h = { fn, ms }; retryJobs.push(h); return h; },
    cancel: () => {},
  });
  const stubborn = {
    onData: () => ({ dispose() {} }),
    onExit: () => ({ dispose() {} }),
    kill: () => { throw new Error('EPERM'); },
  };
  reg2.register({ id: 'stubborn', process: stubborn, usePty: true, shell: '/bin/zsh', cols: 80, rows: 24 });
  reg2.ownLocal('stubborn', 'o2', 'v2');
  reg2.closeLocalScope('o2');
  for (let tick = 0; tick < 20; tick++) {
    await new Promise(r => setTimeout(r, 2));
    const next = retryJobs[tick];
    if (!next) break;
    next.fn();
  }
  await new Promise(r => setTimeout(r, 5));
  assert.equal(retryJobs.length, 12, 'expireLocal retries must be capped at 12, not infinite');

  // 9d. Split multi-byte Korean UTF-8 across chunks + intermediate read() + truncation boundary
  const utfChild = new EventEmitter();
  utfChild.stdin = new EventEmitter();
  utfChild.stdout = new EventEmitter();
  utfChild.stderr = new EventEmitter();
  reg.register({ id: 'pipe-utf8', process: utfChild, usePty: false, shell: '/bin/sh', cols: 80, rows: 24 });
  const text = '한글테스트'; // 15 bytes -> test split first within 12B budget
  const pair = Buffer.from('한글', 'utf8'); // 6 bytes
  utfChild.stdout.emit('data', pair.subarray(0, 2));
  const part1 = reg.read('pipe-utf8').data;
  utfChild.stdout.emit('data', pair.subarray(2, 4));
  const part2 = reg.read('pipe-utf8').data;
  utfChild.stdout.emit('data', pair.subarray(4));
  const part3 = reg.read('pipe-utf8').data;
  assert.equal(part1 + part2 + part3, '한글', 'split UTF-8 chunks must not corrupt into U+FFFD');

  // Truncation over maxOutputBytes (12) must not slice mid-codepoint (no leading U+FFFD)
  utfChild.stdout.emit('data', Buffer.from(text, 'utf8'));
  const truncatedRead = reg.read('pipe-utf8');
  assert.equal(truncatedRead.outputTruncated, true);
  assert.equal(truncatedRead.data.includes('\uFFFD'), false, 'truncated buffer must skip leading UTF-8 continuation bytes');
});

// ============================================================================
// 10. egdesk-terminal-init.js — POSIX pipe re-attach, WebLinksAddon scheme guard, ResizeObserver dim guard
// ============================================================================
async function bootTerminalInit({ platform = 'darwin', respond, fitImpl } = {}) {
  const src = await fs.readFile(path.join(DEMO_ROOT, 'overlay/resources/egdesk-terminal-init.js'), 'utf8');
  const { doc } = makeFakeDom();
  const ids = {};
  for (const id of ['status-overlay', 'terminal-container', 'terminal-shell-select', 'terminal-shell-start', 'terminal-shell-label', 'terminal-operation-status']) {
    const node = doc.createElement('div');
    node.classList = {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, on) { if (on) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    };
    node.style = {};
    ids[id] = node;
  }
  doc.getElementById = id => ids[id] || null;
  doc.documentElement = doc.createElement('html');
  doc.documentElement.style = { setProperty() {}, removeProperty() {} };
  doc.documentElement.classList = { toggle() {}, contains: () => false };

  const requests = [];
  const opened = [];
  const messages = [];
  let webLinkHandler = null;
  let resizeCb = null;
  let termInstance = null;
  const rafQueue = [];
  const winListeners = new Map();

  const fakeWindow = {
    location: { search: '?managed=1' },
    crypto: { randomUUID: () => '11111111-2222-4333-8444-555555555555' },
    parent: { postMessage: msg => messages.push(msg), getComputedStyle: () => null },
    frameElement: null,
    open: (...args) => opened.push(args),
    setTimeout,
    clearTimeout,
    addEventListener: (t, fn) => { winListeners.set(t, [...(winListeners.get(t) || []), fn]); },
  };
  fakeWindow.window = fakeWindow;

  const fetchImpl = async (url, init = {}) => {
    const route = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ route, body });
    const defaults = {
      '/terminal/shells': { ok: true, platform, defaultShellId: 'default', transport: 'pty', shells: [{ id: 'default', label: 'zsh', available: true }] },
      '/terminal/read': { ok: true, sessionId: body?.sessionId, status: 'RUNNING', data: '' },
      '/terminal/resize': { ok: true, resized: true, cols: body?.cols, rows: body?.rows },
    };
    const payload = (respond ? respond(route, body, defaults) : null) || defaults[route] || { ok: true };
    const status = payload.httpStatus || 200;
    return { ok: status >= 200 && status < 300, status, json: async () => payload };
  };

  class FakeTerminal {
    constructor() {
      termInstance = this;
      this.cols = 80;
      this.rows = 24;
      this.options = {};
      this.buffer = { active: { length: 0, getLine: () => null } };
    }
    loadAddon() {}
    open() {}
    write() {}
    focus() {}
    paste() {}
    attachCustomKeyEventHandler() {}
    onKey() {}
    onData() {}
    dispose() {}
  }

  const sandbox = {
    window: fakeWindow,
    document: doc,
    console: { warn() {}, error() {}, log() {} },
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: fn => rafQueue.push(fn),
    ResizeObserver: class { constructor(cb) { resizeCb = cb; } observe() {} disconnect() {} },
    Terminal: FakeTerminal,
    FitAddon: { FitAddon: class { fit() { if (fitImpl) fitImpl(termInstance); } } },
    WebLinksAddon: { WebLinksAddon: class { constructor(handler) { webLinkHandler = handler; } } },
    fetch: fetchImpl,
  };

  const transformed = src.replace(
    /await import\(['"]chrome:\/\/userchrome\/content\/EGDeskTerminalState\.sys\.mjs['"]\)/,
    '__EGDeskTerminalState',
  );
  sandbox.__EGDeskTerminalState = TerminalState;
  vm.runInNewContext(transformed, sandbox);
  await new Promise(r => setTimeout(r, 15));
  for (const fn of rafQueue.splice(0)) fn();
  await new Promise(r => setTimeout(r, 15));
  return {
    api: fakeWindow.terminalAPI,
    fetch: fetchImpl,
    requests,
    opened,
    messages,
    ids,
    term: termInstance,
    triggerWebLink: (uri) => webLinkHandler?.({ preventDefault() {} }, uri),
    triggerResize: () => resizeCb?.(),
    unload: () => { for (const fn of winListeners.get('unload') || []) fn(); },
  };
}

test('egdesk-terminal-init: allows held POSIX pipe re-attach, rejects Windows pipe re-attach, blocks unsafe link schemes & invalid resize dims', async () => {
  const bridgeInstance = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const ref = { sessionId: 'held-pipe-1', bridgeInstance };

  // 10a-1. POSIX held pipe attach succeeds
  const posix = await bootTerminalInit({
    platform: 'darwin',
    respond(route) {
      if (route === '/terminal/attach') return { ...ref, ok: true, status: 'RUNNING', usePty: false, transport: 'pipe', detachSupported: true };
      return null;
    },
  });
  posix.api.configureLocal(posix.fetch, true);
  await new Promise(r => setTimeout(r, 15));
  const posixAttach = await posix.api.attachLocal(ref);
  assert.equal(posixAttach.ok, true, 'POSIX held pipe session must re-attach cleanly');
  assert.equal(posix.api.ptyId, ref.sessionId);

  // 10b. WebLinksAddon rejects javascript:/file:/chrome: links
  posix.triggerWebLink('javascript:alert(1)');
  posix.triggerWebLink('file:///etc/passwd');
  posix.triggerWebLink('chrome://browser/content/browser.xhtml');
  posix.triggerWebLink('https://example.test/safe');
  assert.deepEqual(posix.opened.map(args => args[0]), ['https://example.test/safe']);
  posix.unload();

  // 10a-2. Windows pipe attach is still rejected
  const win = await bootTerminalInit({
    platform: 'win32',
    respond(route) {
      if (route === '/terminal/shells') return { ok: true, platform: 'win32', defaultShellId: 'powershell', transport: 'conpty', shells: [{ id: 'powershell', label: 'PowerShell', available: true }] };
      if (route === '/terminal/attach') return { ...ref, ok: true, status: 'RUNNING', usePty: false, transport: 'pipe', windowsBuildNumber: 22621 };
      return null;
    },
  });
  win.api.configureLocal(win.fetch, true);
  await new Promise(r => setTimeout(r, 15));
  assert.equal((await win.api.attachLocal(ref)).ok, false, 'Windows must never attach a degraded pipe session');
  win.unload();

  // 10c. ResizeObserver with invalid cols (1) or throwing fit() must not hit /terminal/resize
  let shouldThrow = false;
  const pty = await bootTerminalInit({
    platform: 'darwin',
    fitImpl(t) {
      if (shouldThrow) throw new Error('hidden container');
      t.cols = 1;
      t.rows = 0;
    },
    respond(route) {
      if (route === '/terminal/attach') return { ...ref, ok: true, status: 'RUNNING', usePty: true, transport: 'pty', detachSupported: true };
      return null;
    },
  });
  pty.api.configureLocal(pty.fetch, true);
  await new Promise(r => setTimeout(r, 15));
  assert.equal((await pty.api.attachLocal(ref)).ok, true);
  pty.triggerResize();
  await new Promise(r => setTimeout(r, 80));
  shouldThrow = true;
  pty.triggerResize();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(pty.requests.filter(r => r.route === '/terminal/resize').length, 0, 'invalid cols/rows or fit throw must not send /terminal/resize');
  pty.unload();
});
