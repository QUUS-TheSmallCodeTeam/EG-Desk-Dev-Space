// w-E4c-copy-zero-diff-dedup: verifies zero-character-change deduplication of
// identical UI copy constants (decision-copy.md Section 6.1, I-1..I-5) against
// pinned base commit e0311904 (git show e0311904:..., with EGUARD safe skip).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gitShowCached, resolveGitRepoRoot } from './egdesk-git-show-cache.support.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

import * as PlaceTopics from '../overlay/resources/EGDeskPlaceTopics.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import * as BrowserChrome from '../overlay/resources/EGDeskBrowserChrome.sys.mjs';
import * as BrowserAccountContext from '../overlay/resources/EGDeskBrowserAccountContext.sys.mjs';
import * as ProfileTransferView from '../overlay/resources/EGDeskProfileTransferView.sys.mjs';
import * as BoardExport from '../overlay/resources/EGDeskBoardExport.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as MemoryEvidence from '../overlay/resources/EGDeskMemoryEvidence.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as ChangeReview from '../overlay/resources/EGDeskChangeReview.mjs';

const BASE_COMMIT = 'e0311904';
const CANDIDATE_COMMIT = '397b0e16d4842d90bf4572e55da1d7213f3dcad5';
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolveGitRepoRoot(APP_DIR) || path.resolve(APP_DIR, '..', '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();

function readApp(rel) {
  return fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
}

function gitShowApp(commit, rel) {
  assert.match(commit, /^[0-9a-f]{8,40}$/, `pinned commit hash required: ${commit}`);
  return gitShowCached(commit, `apps/firefox-ui-demo/${rel}`, {
    cwd: APP_DIR,
    repoRoot: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function assertBytesEqual(actual, expected, label) {
  assert.equal(typeof actual, 'string', `${label}: actual must be a string`);
  assert.equal(typeof expected, 'string', `${label}: expected must be a string`);
  assert.equal(
    Buffer.compare(Buffer.from(actual, 'utf8'), Buffer.from(expected, 'utf8')),
    0,
    `${label}: UTF-8 byte mismatch (${JSON.stringify(actual)} vs ${JSON.stringify(expected)})`,
  );
}

// Minimal DOM stub for rendering pure view modules (FileView, ProfileTransferView, MemoryEvidence, ChangeReview).
function makeFakeDocument() {
  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.className = '';
      this.hidden = false;
      this.disabled = false;
      this.title = '';
      this.type = '';
      this.value = '';
      this.tabIndex = 0;
      this.dataset = {};
      this.style = { cssText: '' };
      this.attrs = new Map();
      this.listeners = new Map();
      this.children = [];
      this.parentNode = null;
      this._text = '';
    }
    get isConnected() { return true; }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
    }
    set textContent(v) {
      this.children = [];
      this._text = v == null ? '' : String(v);
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = String(v);
      }
    }
    contains(other) {
      if (other === this) return true;
      for (const c of this.children) {
        if (c && typeof c !== 'string' && c.contains(other)) return true;
      }
      return false;
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      if (child == null || child === false) return child;
      if (typeof child === 'string' || typeof child === 'number') {
        this.children.push(String(child));
        return child;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...items) { for (const item of items) this.appendChild(item); }
    replaceChildren(...items) { this.children = []; this._text = ''; this.append(...items); }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (list) this.listeners.set(type, list.filter((x) => x !== fn));
    }
    async click() {
      for (const fn of this.listeners.get('click') || []) {
        await fn({ currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} });
      }
    }
    focus() {}
    querySelectorAll(pred) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (typeof c === 'string') continue;
          if (pred(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  const body = new FakeNode('body');
  const documentElement = new FakeNode('html');
  documentElement.appendChild(body);
  return {
    body,
    documentElement,
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (text) => String(text),
    addEventListener() {},
    removeEventListener() {},
  };
}

async function exerciseAllViews(mods) {
  const out = {};

  // I-1: time slice labels
  out.i1_placeTopicText = JSON.parse(JSON.stringify(mods.PlaceTopics.PLACE_TOPIC_TEXT));
  out.i1_sliceLabels = ['past', 'present', 'planned', 'hypothetical', 'unknown'].map((k) => mods.PlaceTopics.sliceLabel(k));
  out.i1_placeObjectCopySlices = JSON.parse(JSON.stringify(mods.SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.slices));

  // I-2: board project select required text (EGDeskFileView + EGDeskSurfaceFileCard)
  const fileDoc = makeFakeDocument();
  const fileView = mods.FileView.createEGDeskFileView({
    document: fileDoc,
    service: mods.FileView.createEGDeskFileServiceCallbacks({ request: async () => ({ ok: true }) }),
    chooseProject: async () => null,
    getProjectTarget: () => null,
  });
  fileDoc.body.appendChild(fileView.element);
  const projectBtn = fileView.element.querySelectorAll((n) => n.className.includes('-file-project-connect'))[0];
  assert.ok(projectBtn, 'project connect button exists');
  await projectBtn.click();
  const statusEl = fileView.element.querySelectorAll((n) => n.className.includes('egdesk-file-status'))[0];
  out.i2_fileViewAnnounce = statusEl.textContent;
  for (const fn of projectBtn.listeners.get('focus') || []) fn();
  out.i2_fileViewTitle = projectBtn.title;
  fileView.dispose();

  const notices = [];
  const savedChrome = Object.getOwnPropertyDescriptor(globalThis, 'ChromeUtils');
  Object.defineProperty(globalThis, 'ChromeUtils', {
    configurable: true,
    writable: true,
    value: { importESModule: () => mods.FileView },
  });
  try {
    const noop = () => {};
    const zone = mods.createFileCardZone({
      FileCardState: {},
      allocCardSeq: () => 1,
      boardNotice: (msg) => notices.push(msg),
      bridgeUrl: (u) => u,
      chatBindingNonce: () => '1',
      chatInputSourceForView: noop,
      cloneJson: (v) => v,
      el: () => ({}),
      focusCanvasCard: noop,
      getCodexThreadById: noop,
      getProjectTarget: () => null,
      markAgendaDirty: noop,
      openChatInputPanel: noop,
      resolveCanvasCardPlacement: noop,
      revealPlacedCanvasCard: noop,
      spawnDeskWindowShell: noop,
      spawnTerminalCard: noop,
      state: {},
    });
    const res = await zone.openBoardProjectFile();
    assert.deepEqual(res, { status: 'no-board' });
  } finally {
    if (savedChrome) Object.defineProperty(globalThis, 'ChromeUtils', savedChrome);
    else delete globalThis.ChromeUtils;
  }
  out.i2_fileCardNotice = notices[0];

  // I-4a: browser address field label
  out.i4a_addressLabelMac = mods.BrowserChrome.browserAddressFieldState({ isMac: true }).label;
  out.i4a_addressLabelOther = mods.BrowserChrome.browserAddressFieldState({ isMac: false }).label;

  // I-4b: browser environment note
  out.i4b_accountContextNote = mods.BrowserAccountContext.accountPickerModel({
    currentUserContextId: 0,
    contexts: [],
    url: 'https://example.com',
    store: { sites: {} },
  }).note;

  // I-4c: profile transfer export exists message
  const transferDoc = makeFakeDocument();
  const transferView = mods.ProfileTransferView.createEGDeskProfileTransferView({ document: transferDoc });
  transferDoc.body.appendChild(transferView.element);
  transferView.update({
    state: {
      binding: 1,
      status: 'failed',
      operation: 'export',
      code: 'TEXT_FILE_EXISTS',
      message: 'failed',
      preview: null,
      confirmation: null,
      notes: [],
    },
    actions: {
      binding: 1,
      importFile() {},
      confirmImport() {},
      exportMarkdown() {},
      exportToml() {},
      cancel() {},
    },
    exportTarget: { profileId: 'agent-one', revision: 1 },
  });
  const transferStatus = transferView.element.querySelectorAll((n) => n.dataset?.testid === 'transfer-status')[0];
  out.i4c_profileTransferExists = transferStatus.textContent;
  transferView.dispose();

  // I-5: EGDeskChatState outputs
  out.i5_antigravityText = JSON.parse(JSON.stringify(mods.ChatState.ANTIGRAVITY_UI_TEXT));
  out.i5_profileModelStatusCodex = mods.ChatState.profileEngineNote(
    { model: { engine: 'codex', modelId: null, engineProfileId: null, effort: null } },
    { engines: [], auth: { isLoggedIn: false }, connected: true },
  ).text;
  out.i5_agentPeekModel = mods.ChatState.agentPeekView({ modelText: '' }).model;
  out.i5_profileModelSummaryUnknown = mods.ChatState.profileModelSummary({ engine: 'unknown-engine' });
  out.i5_profileDiffRows = mods.ChatState.profileDiffRows([
    { field: 'personality.examples', before: 'not-array', after: [{ bad: true }] },
    { field: 'personality.avoid', before: 'not-array', after: [123] },
    { field: 'personality.tone', before: 'unknown-tone', after: 'unknown-tone' },
  ]);
  const claudeView = mods.ChatState.claudeSettingsView([], { connected: false });
  out.i5_claudeSettingsAuth = claudeView.authText;
  out.i5_claudeSettingsEngine = claudeView.engineText;
  const agyView = mods.ChatState.antigravitySettingsView(
    [{ id: 'antigravity', status: 'unknown', profiles: [] }],
    { connected: false },
  );
  out.i5_agySettingsAuth = agyView.authText;
  out.i5_agySettingsEngine = agyView.engineText;
  out.i5_engineChoices = mods.ChatState.chatEngineChoices(
    [{ id: 'claude', label: 'Claude', status: 'loginRequired' }],
    { isLoggedIn: false },
  ).map((r) => ({ id: r.id, note: r.note }));
  out.i5_usageRingUnknown = mods.ChatState.usageRingView({ isLoggedIn: true, usage: null });
  out.i5_inheritedMcp = mods.ChatState.inheritedMcpView([
    { name: 'tool-auth', status: 'authenticationRequired', kind: 'browser' },
    { name: 'tool-odd', status: 'unrecognized', kind: 'other' },
  ]).rows.map((r) => ({ name: r.name, statusLabel: r.statusLabel }));

  // I-5: EGDeskAccountSettingsView outputs
  out.i5_engineProfiles = mods.AccountSettingsView.engineProfilesView(
    [{
      id: 'codex',
      profiles: [
        { id: 'codex-a', label: 'A', owned: true, active: true, status: 'ready', auth: { status: 'signedOut' } },
        { id: 'codex-b', label: 'B', owned: true, active: false, status: 'ready', auth: { status: 'unknown' } },
      ],
    }],
    'codex',
    { connected: true },
  ).rows.map((r) => ({ id: r.id, authText: r.authText }));

  // I-5: EGDeskMemoryEvidence retry button on state failure
  const memDoc = makeFakeDocument();
  const makeEl = (tag, props = {}, ...children) => {
    const node = memDoc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      } else if (k === 'onclick' && typeof v === 'function') {
        node.addEventListener('click', v);
      } else {
        node.setAttribute(k, v);
      }
    }
    node.append(...children);
    return node;
  };
  const memHost = memDoc.createElement('div');
  memDoc.body.appendChild(memHost);
  const memPanel = mods.MemoryEvidence.mountEvidencePanel({
    el: makeEl,
    host: memHost,
    request: async () => { throw new Error('offline'); },
    current: () => true,
    close() {},
    agentName: 'Agent',
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const memRetryBtn = memPanel.querySelectorAll((n) => n.tagName === 'BUTTON' && n.dataset?.testid === 'memory-evidence-retry')[0]
    || memPanel.querySelectorAll((n) => n.tagName === 'BUTTON' && n.textContent === '다시 확인')[0];
  assert.ok(memRetryBtn, 'memory evidence retry button rendered');
  out.i5_memoryEvidenceRetry = memRetryBtn.textContent;

  // I-5: EGDeskSurfaceState bridgeConnectionNotice offline action
  out.i5_bridgeOfflineAction = mods.SurfaceState.bridgeConnectionNotice({
    connected: false,
    failures: 10,
    quietAttempts: 2,
  }).action;

  // I-5: EGDeskFirstRun startFailureView retry action label
  out.i5_firstRunRetryLabel = mods.FirstRun.startFailureView(new Error('boot failed')).actions[0].label;

  // I-5: EGDeskDebugInspector copy table
  out.i5_debugInspectorCopy = JSON.parse(JSON.stringify(mods.DebugInspector.UNIFIED_DEBUG_DRAWER_COPY));

  // I-5: EGDeskChangeReview shortHash fallback on SOURCE_CHANGED conflict when re-read fails
  const crDoc = makeFakeDocument();
  let crReadCount = 0;
  const crView = mods.ChangeReview.createChangeReview({
    document: crDoc,
    rootId: 'root-1',
    allowSourceMutations: true,
    changes: [{ path: '/project/a.txt', kind: 'update', oldText: 'old\n', newText: 'hello\n' }],
    service: {
      resolvePath: async () => ({ id: 'f1', kind: 'file', name: 'a.txt', relativePath: 'project/a.txt' }),
      readFile: async () => {
        crReadCount += 1;
        if (crReadCount === 1) return { kind: 'text', text: 'hello\n', sha256: 'a'.repeat(64) };
        throw new Error('read failed');
      },
      revertReviewed: async () => {
        throw Object.assign(new Error('changed'), { code: 'SOURCE_CHANGED', details: {} });
      },
    },
  });
  crDoc.body.appendChild(crView.element);
  await crView.load();
  const revertBtn = crView.element.querySelectorAll((n) => n.tagName === 'BUTTON' && n.className.includes('-change-review-revert'))[0];
  assert.ok(revertBtn, 'change review revert button rendered');
  await revertBtn.click();
  const crConflict = crView.element.querySelectorAll((n) => n.className.includes('-change-review-conflict-text'))[0];
  assert.ok(crConflict, 'change review conflict text rendered');
  out.i5_changeReviewConflictText = crConflict.textContent;

  return out;
}

test('single-source constants exist, are frozen, and share exact references across deduplicated modules', () => {
  // I-1
  assert.ok(Object.isFrozen(PlaceTopics.TIME_SLICE_LABELS));
  assert.strictEqual(SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.slices, PlaceTopics.TIME_SLICE_LABELS);
  assert.deepEqual(PlaceTopics.TIME_SLICE_LABELS, {
    past: '과거',
    present: '현재',
    planned: '계획',
    hypothetical: '가정',
  });
  assert.deepEqual(PlaceTopics.PLACE_TOPIC_TEXT.slices, {
    ...PlaceTopics.TIME_SLICE_LABELS,
    unknown: '시점 불명',
  });

  // I-2 (D1-2 Option A)
  assertBytesEqual(FileView.BOARD_PROJECT_SELECT_REQUIRED_TEXT, '프로젝트를 연결할 보드를 먼저 선택해 주세요.', 'I-2 constant');

  // I-4a, I-4b, I-4c
  assertBytesEqual(BrowserChrome.browserAddressFieldState().label, '주소 또는 검색어', 'I-4a label');
  assertBytesEqual(
    BrowserAccountContext.BROWSER_ENVIRONMENT_NOTE,
    '분리 환경 이름입니다. 사이트 로그인 여부는 별도로 확인해야 합니다.',
    'I-4b note',
  );
  assertBytesEqual(
    ProfileTransferView.EXPORT_EXISTS_MESSAGE,
    '같은 이름의 파일이 있습니다. 기존 파일은 덮어쓰지 않습니다. 다른 이름이나 위치를 선택해 주세요.',
    'I-4c export exists',
  );
  assert.strictEqual(BoardExport.EXPORT_EXISTS_MESSAGE, ProfileTransferView.EXPORT_EXISTS_MESSAGE);

  // I-5 (+ D5-6 loading)
  assert.ok(Object.isFrozen(ChatState.COMMON_STATUS_COPY));
  assert.deepEqual(ChatState.COMMON_STATUS_COPY, {
    unknown: '확인 안 됨',
    loginRequired: '로그인 필요',
    retry: '다시 시도',
    recheck: '다시 확인',
    loading: '불러오는 중…',
  });
  assert.strictEqual(ChatState.ANTIGRAVITY_UI_TEXT.refreshButton, ChatState.COMMON_STATUS_COPY.recheck);
  assert.strictEqual(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.runtime.statusLabels.loginRequired, ChatState.COMMON_STATUS_COPY.loginRequired);
});

test('static wiring: V9 hook scope is clean and deduplicated sites reference single sources without touching static-locked locations', () => {
  const surface = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.deepEqual(scopeProblems(surface).problems, []);

  // Deduplicated references in eg-desk-surface.uc.js
  assert.ok(surface.includes("'aria-label': BrowserChrome.browserAddressFieldState().label,"));
  assert.ok(surface.includes('title: browserAccountContextModule().BROWSER_ENVIRONMENT_NOTE,'));
  assert.ok(surface.includes('BoardExport.EXPORT_EXISTS_MESSAGE) : null,'));
  assert.equal(surface.split('ChatState.COMMON_STATUS_COPY.loginRequired').length - 1, 3);
  assert.equal(surface.split('ChatState.COMMON_STATUS_COPY.retry').length - 1, 2);
  assert.equal(surface.split('ChatState.COMMON_STATUS_COPY.recheck').length - 1, 2);

  // Deduplicated reference in EGDeskSurfaceFileCard.mjs
  const fileCard = readApp('overlay/resources/surface/EGDeskSurfaceFileCard.mjs');
  assert.ok(fileCard.includes('fileModule.BOARD_PROJECT_SELECT_REQUIRED_TEXT'));
  assert.equal(fileCard.includes('프로젝트를 연결할 보드를 먼저 선택하세요.'), false);
  assert.equal(fileCard.includes('프로젝트를 연결할 보드를 먼저 선택해 주세요.'), false);

  // Static-locked locations remain untouched
  assert.match(surface, /terminal \? '새 터미널 세션 열기' : '다시 확인'/);
  const memEv = readApp('overlay/resources/EGDeskMemoryEvidence.sys.mjs');
  assert.ok(memEv.includes("button('read-latest', '직전 답에 전달된 근거',"));
});

test('runtime render outputs on current modules produce exact expected copy bytes (runs under guard.mjs)', async () => {
  const curOut = await exerciseAllViews({
    PlaceTopics,
    SurfaceState,
    FileView,
    createFileCardZone,
    BrowserChrome,
    BrowserAccountContext,
    ProfileTransferView,
    BoardExport,
    ChatState,
    AccountSettingsView,
    MemoryEvidence,
    FirstRun,
    DebugInspector,
    ChangeReview,
  });
  assert.deepEqual(curOut.i1_sliceLabels, ['과거', '현재', '계획', '가정', '시점 불명']);
  assert.deepEqual(curOut.i1_placeObjectCopySlices, { past: '과거', present: '현재', planned: '계획', hypothetical: '가정' });
  assertBytesEqual(curOut.i2_fileViewAnnounce, '프로젝트를 연결할 보드를 먼저 선택해 주세요.', 'I-2 FileView announce');
  assertBytesEqual(curOut.i2_fileViewTitle, '프로젝트를 연결할 보드를 먼저 선택해 주세요.', 'I-2 FileView title');
  assertBytesEqual(curOut.i2_fileCardNotice, '프로젝트를 연결할 보드를 먼저 선택해 주세요.', 'I-2 FileCard notice');
  assertBytesEqual(curOut.i4a_addressLabelMac, '주소 또는 검색어', 'I-4a mac label');
  assertBytesEqual(curOut.i4a_addressLabelOther, '주소 또는 검색어', 'I-4a other label');
  assertBytesEqual(curOut.i4b_accountContextNote, '분리 환경 이름입니다. 사이트 로그인 여부는 별도로 확인해야 합니다.', 'I-4b note');
  assertBytesEqual(curOut.i4c_profileTransferExists, '같은 이름의 파일이 있습니다. 기존 파일은 덮어쓰지 않습니다. 다른 이름이나 위치를 선택해 주세요.', 'I-4c exists');
  assertBytesEqual(curOut.i5_antigravityText.refreshButton, '다시 확인', 'I-5 agy refreshButton');
  assertBytesEqual(curOut.i5_agentPeekModel, '확인 안 됨', 'I-5 agentPeek model');
  assertBytesEqual(curOut.i5_profileModelSummaryUnknown, '확인 안 됨', 'I-5 profileModelSummary');
  assertBytesEqual(curOut.i5_usageRingUnknown.text, '확인 안 됨', 'I-5 usageRing text');
  assertBytesEqual(curOut.i5_memoryEvidenceRetry, '다시 확인', 'I-5 memoryEvidence retry');
  assertBytesEqual(curOut.i5_bridgeOfflineAction, '다시 연결', 'I-5 bridge offline action');
  assertBytesEqual(curOut.i5_firstRunRetryLabel, '다시 시도', 'I-5 firstRun retry label');
  assertBytesEqual(curOut.i5_debugInspectorCopy.runtime.statusLabels.loginRequired, '로그인 필요', 'I-5 debugInspector loginRequired');
  assert.ok(curOut.i5_changeReviewConflictText.includes('확인 안 됨'), 'I-5 changeReview shortHash fallback');
});

test('cross-commit zero-diff proof against e0311904: all deduplicated constants and render outputs are 100% byte-identical', async (t) => {
  const baseFiles = [
    'overlay/resources/EGDeskPlaceTopics.sys.mjs',
    'overlay/resources/EGDeskSurfaceState.sys.mjs',
    'overlay/resources/EGDeskFileView.sys.mjs',
    'overlay/resources/EGDeskCodeEditor.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceFileCard.mjs',
    'overlay/resources/EGDeskBrowserChrome.sys.mjs',
    'overlay/resources/EGDeskBrowserAccountContext.sys.mjs',
    'overlay/resources/EGDeskProfileTransferView.sys.mjs',
    'overlay/resources/EGDeskBoardExport.sys.mjs',
    'overlay/resources/EGDeskChatState.sys.mjs',
    'overlay/resources/EGDeskBrowserStepsView.sys.mjs',
    'overlay/resources/EGDeskClaudeBrowserSend.sys.mjs',
    'overlay/resources/EGDeskAccountSettingsView.sys.mjs',
    'overlay/resources/EGDeskMemoryEvidence.sys.mjs',
    'overlay/resources/EGDeskFirstRun.sys.mjs',
    'overlay/resources/EGDeskShowNotTell.sys.mjs',
    'overlay/resources/EGDeskDebugInspector.sys.mjs',
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/EGDeskChangeReview.mjs',
    'overlay/resources/EGDeskDiffView.sys.mjs',
  ];

  const baseSources = new Map();
  try {
    for (const rel of baseFiles) {
      baseSources.set(rel, gitShowApp(BASE_COMMIT, rel));
    }
  } catch (err) {
    if (err?.code === 'EGUARD') {
      t.skip('git is blocked by guard.mjs');
      return;
    }
    throw err;
  }

  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-copy-dedup-base-'));
  try {
    fs.cpSync(
      path.join(APP_DIR, 'overlay/resources/vendor/jsdiff'),
      path.join(dir, 'overlay/resources/vendor/jsdiff'),
      { recursive: true },
    );
    for (const [rel, content] of baseSources.entries()) {
      const dest = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, 'utf8');
    }

    const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
    const baseMods = {
      PlaceTopics: await imp('overlay/resources/EGDeskPlaceTopics.sys.mjs'),
      SurfaceState: await imp('overlay/resources/EGDeskSurfaceState.sys.mjs'),
      FileView: await imp('overlay/resources/EGDeskFileView.sys.mjs'),
      createFileCardZone: (await imp('overlay/resources/surface/EGDeskSurfaceFileCard.mjs')).createFileCardZone,
      BrowserChrome: await imp('overlay/resources/EGDeskBrowserChrome.sys.mjs'),
      BrowserAccountContext: await imp('overlay/resources/EGDeskBrowserAccountContext.sys.mjs'),
      ProfileTransferView: await imp('overlay/resources/EGDeskProfileTransferView.sys.mjs'),
      BoardExport: await imp('overlay/resources/EGDeskBoardExport.sys.mjs'),
      ChatState: await imp('overlay/resources/EGDeskChatState.sys.mjs'),
      AccountSettingsView: await imp('overlay/resources/EGDeskAccountSettingsView.sys.mjs'),
      MemoryEvidence: await imp('overlay/resources/EGDeskMemoryEvidence.sys.mjs'),
      FirstRun: await imp('overlay/resources/EGDeskFirstRun.sys.mjs'),
      DebugInspector: await imp('overlay/resources/EGDeskDebugInspector.sys.mjs'),
      ChangeReview: await imp('overlay/resources/EGDeskChangeReview.mjs'),
    };
    const curMods = {
      PlaceTopics,
      SurfaceState,
      FileView,
      createFileCardZone,
      BrowserChrome,
      BrowserAccountContext,
      ProfileTransferView,
      BoardExport,
      ChatState,
      AccountSettingsView,
      MemoryEvidence,
      FirstRun,
      DebugInspector,
      ChangeReview,
    };

    const baseOut = await exerciseAllViews(baseMods);
    const curOut = await exerciseAllViews(curMods);

    // Apply exact Z-C5 (D1/D4/D5 Option A) and Z-C5b (D2/D3 Option A) deltas onto baseOut so every other byte stays strictly locked.
    baseOut.i1_placeTopicText.groupLabel = '이 보드의 주제';
    baseOut.i1_placeTopicText.chipHint = '기억 지도에서 열기';
    baseOut.i2_fileViewAnnounce = '프로젝트를 연결할 보드를 먼저 선택해 주세요.';
    baseOut.i2_fileViewTitle = '프로젝트를 연결할 보드를 먼저 선택해 주세요.';
    baseOut.i2_fileCardNotice = '프로젝트를 연결할 보드를 먼저 선택해 주세요.';
    Object.assign(baseOut.i5_antigravityText, {
      notInstalledTitle: 'Antigravity 도구 설치 필요',
      notInstalledSub: '이 컴퓨터에 공식 Antigravity 도구(1.5.24 이상)를 설치한 뒤 다시 확인해 주세요.',
      versionBelowMinimum: '지금 버전으로는 대화를 시작할 수 없습니다. Antigravity 도구를 1.5.24 이상으로 업데이트한 뒤 다시 확인해 주세요.',
      versionUnknown: 'Antigravity 도구 버전을 읽을 수 없어 대화를 시작할 수 없습니다. 설치 상태를 확인한 뒤 다시 확인해 주세요.',
      versionUnsupportedOther: '지금 설치된 Antigravity 도구로는 대화를 시작할 수 없습니다. Antigravity 도구를 업데이트한 뒤 다시 확인해 주세요.',
      signedOutHint: '로그인을 눌러 터미널에서 공식 로그인을 마친 뒤 다시 확인해 주세요. EG-Desk는 로그인 정보를 읽거나 보관하지 않습니다.',
      loginCommand: 'agy acp --login',
      loginCommandLabel: '로그인 명령',
      loginStarted: '터미널에서 Google Antigravity 공식 로그인을 마친 뒤 다시 확인을 눌러 주세요. EG-Desk는 로그인 정보를 읽거나 보관하지 않습니다.',
      actionErrorText: 'Antigravity 상태를 바꾸지 못했습니다.',
      contextUnsupported: '현재 Antigravity 연결에서는 선택한 자료를 사용할 수 없어 보내지 않았습니다. 자료를 제외한 뒤 다시 보내 주세요.',
    });
    baseOut.i5_bridgeOfflineAction = '다시 연결';
    Object.assign(baseOut.i5_debugInspectorCopy, {
      drawerTitle: '진단 서랍',
      drawerAriaLabel: '진단 서랍',
      tablistAriaLabel: '진단 탭',
      triggerLabel: '진단',
      triggerTitle: '진단 서랍 열기 (Alt+Shift+D)',
      triggerAriaLabel: '진단 서랍 열기',
      openFromDetailLabel: '진단 서랍에서 보기',
      closeAriaLabel: '진단 서랍 닫기',
    });
    baseOut.i5_debugInspectorCopy.tabs.ontology = '온톨로지 진단';
    baseOut.i5_debugInspectorCopy.ontology.heading = '온톨로지 진단';
    baseOut.i5_debugInspectorCopy.ontology.openOntologyCard = '기억 지도 카드 열기';
    baseOut.i5_debugInspectorCopy.ontology.mapV2Unavailable = '열린 기억 지도 그래프가 아직 없습니다. 기억 지도 카드를 열면 Map V2 표·린트·변경 로그·되돌리기가 여기에 연결됩니다.';
    baseOut.i5_debugInspectorCopy.context.heading = '실행 맥락 · 결정 트레이스';
    baseOut.i5_debugInspectorCopy.context.roomLabel = '현재 대화 · 보드';
    baseOut.i5_debugInspectorCopy.context.excludedHeading = '제외 · 누락된 항목';
    baseOut.i5_debugInspectorCopy.context.kinds.board = '보드';
    baseOut.i5_debugInspectorCopy.context.kinds.memory = '기억 · 온톨로지';
    baseOut.i5_debugInspectorCopy.context.reasons.interactBlocked = '읽기 전용 MCP 정책으로 쓰기·조작 권한 차단됨';
    baseOut.i5_debugInspectorCopy.runtime.enginesHeading = '대화 엔진 · 상주 세션';
    baseOut.i5_debugInspectorCopy.runtime.mcpHeading = 'MCP 읽기 · 차단 카운터';
    baseOut.i5_debugInspectorCopy.runtime.mcpLabels.liveOpaqueBlocked = '민감·불투명 차단';
    baseOut.i5_debugInspectorCopy.diagnostics.heading = '복구 · 브리지 진단';
    baseOut.i5_debugInspectorCopy.diagnostics.connectionHeading = '브리지 연결 · 스키마';
    baseOut.i5_debugInspectorCopy.diagnostics.labels.deskStorage = '책상 저장소';
    baseOut.i5_debugInspectorCopy.diagnostics.errorKinds = { reset: '연결 끊김 (ECONNRESET)', timeout: '응답 시간 초과 (ETIMEDOUT)', timedOut: '응답 시간 초과 (timed out)' };
    baseOut.i5_debugInspectorCopy.diagnostics.recoveryHeading = '최근 복구 · 오류 요약';

    assert.deepEqual(Object.keys(curOut).sort(), Object.keys(baseOut).sort());
    for (const key of Object.keys(baseOut)) {
      assert.deepEqual(curOut[key], baseOut[key], `view output ${key}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cross-commit structural proof against e0311904: eg-desk-surface.uc.js diff is strictly byte-identical string-literal deduplication and untouched files match e0311904', (t) => {
  let baseSurface;
  let candidateSurface;
  const untouchedRels = [
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskBrowserChrome.sys.mjs',
    'overlay/resources/EGDeskMemoryUsed.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ];
  const baseUntouched = new Map();
  const candidateUntouched = new Map();
  try {
    baseSurface = gitShowApp(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    candidateSurface = gitShowApp(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    for (const rel of untouchedRels) {
      baseUntouched.set(rel, gitShowApp(BASE_COMMIT, rel));
      candidateUntouched.set(rel, gitShowApp(CANDIDATE_COMMIT, rel));
    }
  } catch (err) {
    if (err?.code === 'EGUARD') {
      t.skip('git is blocked by guard.mjs');
      return;
    }
    throw err;
  }

  for (const rel of untouchedRels) {
    assertBytesEqual(candidateUntouched.get(rel), baseUntouched.get(rel), `untouched file ${rel}`);
  }

  // Inline every deduplicated expression in the pinned w-E4c commit's eg-desk-surface.uc.js back to its
  // runtime-evaluated literal and verify the entire 49k-line file matches e0311904 byte-for-byte.
  const replacements = [
    ['BrowserChrome.browserAddressFieldState().label', `'${BrowserChrome.browserAddressFieldState().label}'`],
    ['browserAccountContextModule().BROWSER_ENVIRONMENT_NOTE', `'${BrowserAccountContext.BROWSER_ENVIRONMENT_NOTE}'`],
    ['BoardExport.EXPORT_EXISTS_MESSAGE', `'${BoardExport.EXPORT_EXISTS_MESSAGE}'`],
    ['ChatState.COMMON_STATUS_COPY.loginRequired', `'${ChatState.COMMON_STATUS_COPY.loginRequired}'`],
    ['ChatState.COMMON_STATUS_COPY.retry', `'${ChatState.COMMON_STATUS_COPY.retry}'`],
    ['ChatState.COMMON_STATUS_COPY.recheck', `'${ChatState.COMMON_STATUS_COPY.recheck}'`],
  ];
  const currentSurface = readApp('overlay/JS/eg-desk-surface.uc.js');
  let inlined = candidateSurface;
  for (const [expr, lit] of replacements) {
    assert.ok(currentSurface.includes(expr), `expected deduplicated expression in current surface JS: ${expr}`);
    assert.ok(inlined.includes(expr), `expected deduplicated expression in pinned surface JS: ${expr}`);
    inlined = inlined.split(expr).join(lit);
  }
  assertBytesEqual(inlined, baseSurface, 'eg-desk-surface.uc.js with deduplicated expressions inlined');
});
