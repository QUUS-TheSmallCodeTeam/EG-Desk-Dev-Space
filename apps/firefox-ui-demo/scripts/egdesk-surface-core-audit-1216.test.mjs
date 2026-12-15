// 임시 이름(승인 대기): Round 2026-12-16 Surface Core & Remaining Leads Audit regression suite.
// Pure-Node deterministic regressions covering all 15 audited modules across Leads #1/#2,
// overlay/resources/surface/*.mjs, and untouched overlay/resources/*.sys.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import {
  terminalShellCatalog,
  resolveTerminalShell,
  withoutAsideRuntimeEnv,
  createTerminalSessionFactory,
} from '../helper/terminal-platform.mjs';
import { TerminalSessionRegistry } from '../helper/terminal-sessions.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as SurfaceMemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import { createAnnotationZone } from '../overlay/resources/surface/EGDeskSurfaceAnnotation.mjs';
import * as TerminalState from '../overlay/resources/EGDeskTerminalState.sys.mjs';
import * as BriefingState from '../overlay/resources/EGDeskBriefingState.sys.mjs';
import * as AnnotationState from '../overlay/resources/EGDeskAnnotationState.sys.mjs';
import * as Keycast from '../overlay/resources/EGDeskInputKeycast.sys.mjs';
import * as BoardExport from '../overlay/resources/EGDeskBoardExport.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as BoardAgentAsk from '../overlay/resources/EGDeskBoardAgentAsk.sys.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';

const FILE_CARD_SRC = fs.readFileSync(
  new URL('../overlay/resources/surface/EGDeskSurfaceFileCard.mjs', import.meta.url),
  'utf8',
);
const LAYOUT_PHOTO_SRC = fs.readFileSync(
  new URL('../overlay/resources/EGDeskLayoutPhoto.sys.mjs', import.meta.url),
  'utf8',
);
const KEYCAST_URL = new URL('../overlay/resources/EGDeskInputKeycast.sys.mjs', import.meta.url).href;

// ---------------------------------------------------------------------------
// 1. Lead #1: EGDeskBoardThread.sys.mjs
// ---------------------------------------------------------------------------
test('Lead #1 EGDeskBoardThread: boardLiteralMasked & boardAddresses are linear O(N) on 40KB adversarial inputs', { timeout: 5000 }, () => {
  const letters = '@foo ' + 'a'.repeat(40000);
  const t0 = performance.now();
  const masked = BoardThread.boardLiteralMasked(letters);
  const dtMasked = performance.now() - t0;
  assert.ok(dtMasked < 80, `boardLiteralMasked 40KB letters took ${dtMasked.toFixed(1)}ms (expected <80ms)`);
  assert.equal(masked.length, letters.length);
  assert.equal(masked[0], '@');

  const members = [{ kind: 'agent', profileId: 'p-foo', label: 'foo' }];
  const t1 = performance.now();
  const addressed = BoardThread.boardAddresses(letters, members);
  const dtAddr = performance.now() - t1;
  assert.ok(dtAddr < 80, `boardAddresses 40KB letters took ${dtAddr.toFixed(1)}ms (expected <80ms)`);
  assert.equal(addressed.invalid, false);
  assert.deepEqual(addressed.mentioned.map(a => a.profileId), ['p-foo']);

  const escapedQuotes = '"' + '\\"'.repeat(20000);
  const t2 = performance.now();
  const maskedQuotes = BoardThread.boardLiteralMasked(escapedQuotes);
  const dtQuotes = performance.now() - t2;
  assert.ok(dtQuotes < 80, `boardLiteralMasked 20K escaped quotes took ${dtQuotes.toFixed(1)}ms (expected <80ms)`);
  assert.equal(maskedQuotes, escapedQuotes);

  const dupTitle = ' board'.repeat(5000) + ' x';
  const t3 = performance.now();
  const cleanedTitle = BoardThread.cleanDuplicateBoardThreadTitle(dupTitle);
  const dtTitle = performance.now() - t3;
  assert.ok(dtTitle < 30, `cleanDuplicateBoardThreadTitle 5K boards took ${dtTitle.toFixed(1)}ms (expected <30ms)`);
  assert.equal(cleanedTitle, dupTitle.trim());
  assert.equal(BoardThread.cleanDuplicateBoardThreadTitle('물류 Board Board 대화'), '물류 보드 대화');
});

test('Lead #1 EGDeskBoardThread: null/non-string inputs, prototype title isolation, and ISO updatedAt sort', { timeout: 5000 }, () => {
  assert.equal(BoardThread.boardLiteralMasked(null), '');
  assert.equal(BoardThread.boardLiteralMasked(undefined), '');
  assert.deepEqual(BoardThread.boardRosterIdentity(null), []);
  assert.equal(BoardThread.boardHasScopedResources(null), false);

  const inheritedTitles = Object.create({ 'board-1': 'Leaked Inherited Title' });
  const thread = { id: 'r1', type: 'group', boundBoardId: 'board-1' };
  assert.equal(BoardThread.boardBindHeadName(thread, inheritedTitles, true), null);
  assert.equal(BoardThread.boardListLabel(thread, inheritedTitles, true), null);
  assert.equal(BoardThread.boardBindChip(thread, inheritedTitles, true).label, BoardThread.BOARD_BIND_TEXT.chipUnknown);

  const older = { id: 't-old', type: 'group', boundBoardId: 'b1', updatedAt: '2026-12-01T00:00:00Z' };
  const newer = { id: 't-new', type: 'group', boundBoardId: 'b1', updatedAt: '2026-12-15T12:00:00Z' };
  assert.equal(BoardThread.boardThreadForBoard([older, newer], 'b1')?.id, 't-new');
});

// ---------------------------------------------------------------------------
// 2. Lead #2: helper/terminal-platform.mjs
// ---------------------------------------------------------------------------
test('Lead #2 terminal-platform: POSIX pipe fallback uses private 0700 ZDOTDIR (never /tmp/egdesk-zsh)', { timeout: 5000 }, async () => {
  const registry = new TerminalSessionRegistry();
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { write() {} };
  child.kill = () => true;
  const calls = [];
  const factory = createTerminalSessionFactory({
    registry,
    platform: 'darwin',
    env: {},
    cwd: '/user/home',
    loadPty: async () => { throw new Error('no pty'); },
    warn: () => {},
    spawnPipe: (...args) => { calls.push(args); return child; },
    newId: () => 'pipe-zdotdir-test',
  });
  await factory.create();
  assert.equal(calls.length, 1);
  const zdotdir = calls[0][2].env.ZDOTDIR;
  assert.notEqual(zdotdir, '/tmp/egdesk-zsh', 'hardcoded world-writable /tmp/egdesk-zsh must not be used');
  if (zdotdir !== undefined) {
    const stat = fs.lstatSync(zdotdir);
    assert.equal(stat.isDirectory(), true);
    assert.equal(stat.isSymbolicLink(), false);
    assert.equal(stat.mode & 0o777, 0o700, 'ZDOTDIR must be strictly 0700');
    if (typeof process.getuid === 'function') assert.equal(stat.uid, process.getuid());
    assert.deepEqual(fs.readdirSync(zdotdir), [], 'private ZDOTDIR must be empty');
  }
});

test('Lead #2 terminal-platform: envValue null/undefined-key hardening, __proto__ safety, cwd NUL rejection, and register-failure kill', { timeout: 5000 }, async () => {
  assert.equal(terminalShellCatalog({ platform: 'darwin', env: null }).shells[0].executable, '/bin/zsh');
  assert.equal(
    terminalShellCatalog({ platform: 'darwin', env: { undefined: '/tmp/evil-shell' } }).shells[0].executable,
    '/bin/zsh',
  );
  assert.equal(
    terminalShellCatalog({ platform: 'darwin', env: { SHELL: 12345 } }).shells[0].executable,
    '/bin/zsh',
  );
  assert.throws(
    () => resolveTerminalShell({ shell: '   ' }, { platform: 'darwin', env: {} }),
    error => error.code === 'INVALID_TERMINAL_SHELL',
  );

  const protoEnv = JSON.parse('{"__proto__":{"polluted":true},"EDITOR":"vim"}');
  const cleaned = withoutAsideRuntimeEnv(protoEnv);
  assert.equal(Object.getPrototypeOf(cleaned), Object.prototype);
  assert.equal(cleaned.polluted, undefined);
  assert.equal(cleaned.EDITOR, 'vim');

  assert.throws(
    () => createTerminalSessionFactory({ registry: new TerminalSessionRegistry(), platform: 'darwin', cwd: '/tmp\0evil' }),
    TypeError,
  );

  // If registry.register throws (e.g., duplicate sessionId), the already-spawned child must be killed.
  const registry = new TerminalSessionRegistry();
  let kills = 0;
  const makeChild = () => {
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.stdin = { write() {} };
    c.kill = () => { kills++; return true; };
    return c;
  };
  const factory = createTerminalSessionFactory({
    registry,
    platform: 'darwin',
    env: {},
    cwd: '/user/home',
    loadPty: async () => { throw new Error('no pty'); },
    warn: () => {},
    spawnPipe: () => makeChild(),
    newId: () => 'dup-id',
  });
  await factory.create();
  await assert.rejects(() => factory.create(), /already registered/);
  assert.equal(kills, 1, 'spawned child must be killed when registry.register throws');
});

// ---------------------------------------------------------------------------
// 3. Untouched Surface Module: EGDeskSurfaceFileCard.mjs
// ---------------------------------------------------------------------------
test('SurfaceFileCard: requestLocalFilePacket blocks path traversal, query/fragment, encoded dot-segments, and null errors', { timeout: 5000 }, async () => {
  const reqBody = FILE_CARD_SRC.match(/  async function requestLocalFilePacket\(path, body, requestOptions = \{\}\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(reqBody, 'requestLocalFilePacket body should be extractable');
  const fetched = [];
  const makeRequest = (fetchImpl) => new Function(
    'window', 'fetch', 'bridgeUrl', 'FileCardState',
    `return async function requestLocalFilePacket(path, body, requestOptions = {}) {${reqBody}\n}`,
  )(
    { AbortController, setTimeout, clearTimeout },
    fetchImpl,
    u => u,
    FileCardState,
  );

  const req = makeRequest(async (url) => {
    fetched.push(url);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });

  for (const badPath of [
    '/v1/files/../../chat/send',
    '/v1/files/roots?extra=1',
    '/v1/files/roots#frag',
    '/v1/files/%2e%2e/chat/send',
    '/v1/files/a\\..\\..\\chat/send',
    '/v1/files/',
    null,
    { toString: () => '/v1/files/roots' },
  ]) {
    await assert.rejects(() => req(badPath, {}), /허용되지 않은 파일 서비스 경로/);
  }
  assert.deepEqual(fetched, [], 'blocked paths must never invoke fetch');

  await req('/v1/files/roots', {}, null);
  assert.equal(fetched.length, 1);

  const reqNullErr = makeRequest(async () => { throw null; });
  await assert.rejects(() => reqNullErr('/v1/files/roots', {}), err => err === null);
});

test('SurfaceFileCard: followBoardProject does not corrupt projectConnection/_fileAgentScope when view.openProject fails', { timeout: 5000 }, async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevChrome = globalThis.ChromeUtils;
  const makeNode = (tag = 'div', attrs = {}, ...children) => {
    const node = {
      tagName: tag.toUpperCase(),
      isConnected: true,
      dataset: { ...(attrs.data || {}) },
      style: { ...(attrs.style || {}) },
      attributes: new Map(),
      children: [],
      hidden: Boolean(attrs.hidden),
      textContent: '',
      title: attrs.title || '',
      disabled: Boolean(attrs.disabled),
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      append(...xs) { for (const x of xs) if (x) this.children.push(x); },
      appendChild(x) { if (x) this.children.push(x); return x; },
      replaceChildren(...xs) { this.children = xs.filter(Boolean); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
    for (const c of children) if (typeof c === 'string') node.textContent += c; else if (c) node.children.push(c);
    return node;
  };
  let cardNode = null;
  let openProjectResponse = {
    source: 'board',
    project: { source: 'board', status: 'connected', projectId: 'proj-B', rootId: 'root-B', directoryId: 'dir-B', title: 'Project B', displayPath: '/repo/B' },
  };
  let openProjectReturn = true;
  let currentSnap = { projectId: 'proj-A', rootId: 'root-A', rootName: 'Project A', sourceConnection: 'connected', dirty: false, originalDirty: false };

  try {
    globalThis.document = {
      querySelectorAll(sel) { return sel === '.egd-file-card' && cardNode ? [cardNode] : []; },
      getElementById(id) { return cardNode && cardNode.id === id ? cardNode : null; },
    };
    globalThis.window = { AbortController, setTimeout, clearTimeout };
    globalThis.ChromeUtils = {
      importESModule() {
        return {
          BOARD_PROJECT_SELECT_REQUIRED_TEXT: 'select board',
          createEGDeskFileServiceCallbacks: () => ({
            openProject: async () => openProjectResponse,
          }),
          createEGDeskNativeFilePickers: () => ({}),
          createEGDeskFileView: () => ({
            element: makeNode('div'),
            snapshot: () => currentSnap,
            openProject: async () => openProjectReturn,
            close: async () => true,
          }),
        };
      },
    };
    const zone = createFileCardZone({
      FileCardState,
      allocCardSeq: () => 1,
      boardNotice: () => {},
      bridgeUrl: u => u,
      chatBindingNonce: () => 'n1',
      chatInputSourceForView: () => null,
      cloneJson: v => JSON.parse(JSON.stringify(v)),
      el: makeNode,
      focusCanvasCard: () => {},
      getCodexThreadById: () => null,
      getProjectTarget: () => ({ boardId: 'board-1', title: 'Main' }),
      markAgendaDirty: () => {},
      openChatInputPanel: () => {},
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 600, height: 500 }),
      revealPlacedCanvasCard: () => {},
      spawnDeskWindowShell: ({ id }) => {
        cardNode = makeNode('div');
        cardNode.id = id;
        return {
          root: cardNode,
          slots: { identity: makeNode('div'), actions: makeNode('div'), content: makeNode('div') },
        };
      },
      spawnTerminalCard: () => null,
      state: { codex: {} },
    });
    const projA = { source: 'board', status: 'connected', projectId: 'proj-A', rootId: 'root-A', directoryId: 'dir-A', title: 'Project A', displayPath: '/repo/A' };
    const card = zone.spawnFileCard({ openMode: 'new', project: projA, projectTarget: { boardId: 'board-1', title: 'Main' } });
    assert.equal(await card._fileReady, true);
    assert.deepEqual(card._fileAgentScope, { projectId: 'proj-A', rootId: 'root-A', rootPath: '/repo/A' });

    // Now Board switches to Project B, but boundView.openProject(B) fails (returns false).
    openProjectReturn = false;
    const outcomes = await zone.onBoardProjectChanged('board-1');
    assert.deepEqual(outcomes, ['unavailable']);
    assert.deepEqual(
      card._fileAgentScope,
      { projectId: 'proj-A', rootId: 'root-A', rootPath: '/repo/A' },
      'failed openProject must not corrupt _fileAgentScope to Project B',
    );
    assert.equal(card._fileRecord.root.rootId, 'root-A');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.ChromeUtils = prevChrome;
  }
});

// ---------------------------------------------------------------------------
// 4. SurfaceKeys, SurfaceMemoLink, SurfaceAnnotation
// ---------------------------------------------------------------------------
test('SurfaceKeys: rovingNextIndex handles default current=-1 ArrowLeft, negative/NaN current, Infinity count, and tooltip max<=0', { timeout: 5000 }, () => {
  assert.equal(SurfaceKeys.rovingNextIndex('ArrowLeft', { count: 3, current: -1, loop: true }), 2);
  assert.equal(SurfaceKeys.rovingNextIndex('ArrowLeft', { count: 3, current: -10, loop: true }), 2);
  assert.equal(SurfaceKeys.rovingNextIndex('ArrowRight', { count: 3, current: NaN, loop: true }), 0);
  assert.equal(SurfaceKeys.rovingNextIndex('ArrowRight', { count: Infinity, current: 0 }), null);
  assert.deepEqual(SurfaceKeys.rovingTabIndexes({ count: Infinity }), []);
  assert.equal(SurfaceKeys.keyboardTooltipText({ text: 'abcdef', max: 0 }), '');
  const pos = SurfaceKeys.keyboardTooltipPosition(null, null, null);
  assert.equal(Number.isFinite(pos.left), true);
  assert.equal(Number.isFinite(pos.top), true);
});

test('SurfaceMemoLink: normUri is linear O(N) on 40K slashes, tolerates null links, and normalizes NFC/NFD file paths', { timeout: 5000 }, () => {
  const t0 = performance.now();
  SurfaceMemoLink.directCardRelations('c1', [
    { id: 'c1', rect: { x: 0, y: 0, width: 100, height: 100 }, browserUri: 'https://a.test/' + '/'.repeat(40000) + 'x' },
    { id: 'c2', rect: { x: 200, y: 0, width: 100, height: 100 }, browserUri: 'https://b.test' },
  ]);
  const dt = performance.now() - t0;
  assert.ok(dt < 50, `normUri 40K slashes took ${dt.toFixed(1)}ms (expected <50ms)`);

  assert.deepEqual(
    SurfaceMemoLink.memoLinkLines({ id: 'm1', links: [null] }, { memoRect: { x: 0, y: 0, width: 50, height: 50 }, rectOf: () => null, segment: () => null }),
    [],
  );
  assert.deepEqual(SurfaceMemoLink.memoUnlinkChoices({ id: 'm1', links: [null] }), []);

  const nfcPath = '/Users/민수/계획서.md'.normalize('NFC');
  const nfdPath = '/Users/민수/계획서.md'.normalize('NFD');
  assert.notEqual(nfcPath, nfdPath);
  const rels = SurfaceMemoLink.directCardRelations('ev1', [
    { id: 'ev1', rect: { x: 0, y: 0, width: 100, height: 100 }, evidenceSourcePath: nfdPath },
    { id: 'file1', rect: { x: 200, y: 0, width: 100, height: 100 }, filePath: nfcPath },
  ]);
  assert.equal(rels.length, 1);
  assert.equal(rels[0].toId, 'file1');
});

test('SurfaceAnnotation: listAnnotationSets/revealAnnotationSet tolerate null options safely', { timeout: 5000 }, () => {
  const prevDoc = globalThis.document;
  try {
    globalThis.document = { getElementById: () => null, querySelectorAll: () => [] };
    const zone = createAnnotationZone({
      AnnotationState,
      el: () => ({}),
      svgEl: () => ({}),
      focusCanvasCard: () => {},
      markAgendaDirty: () => {},
      revealOpenCanvasCard: () => {},
      scheduleDeskSessionSave: () => {},
    });
    assert.deepEqual(zone.listAnnotationSets(null), []);
    assert.equal(zone.revealAnnotationSet('missing', null), false);
  } finally {
    globalThis.document = prevDoc;
  }
});

// ---------------------------------------------------------------------------
// 5. Untouched *.sys.mjs Modules (Scope #4)
// ---------------------------------------------------------------------------
test('EGDeskTerminalState: quotePowerShell escapes Unicode smart single quotes and close controller survives null rejection', { timeout: 5000 }, async () => {
  const malicious = 'C:\\Users\\Alice\u2019; calc; #';
  const quoted = TerminalState.quotePowerShell(malicious);
  assert.equal(quoted, `'C:\\Users\\Alice\u2019\u2019; calc; #'`);
  for (const ch of ['\u2018', '\u2019', '\u201a', '\u201b']) {
    assert.equal(TerminalState.quotePowerShell(`a${ch}b`), `'a${ch}${ch}b'`);
  }

  const nonce = TerminalState.terminalRunNonce(() => -0.5);
  assert.match(nonce, /^[a-z0-9]{16}$/);

  const ctrl = TerminalState.createTerminalCloseController({
    requestKill: async () => { throw null; },
    readStatus: async () => { throw null; },
    wait: async () => {},
    maxAttempts: 5,
    maxFailures: 2,
  });
  const ok = await ctrl.close('sess-1');
  assert.equal(ok, false);
  assert.equal(ctrl.snapshot().phase, 'offline');
});

test('EGDeskBriefingState: linear O(N) answerExcerpt, null-step/comment/viewport safety, and null rejection recovery', { timeout: 5000 }, async () => {
  const thread = { engineId: 'codex', contextToolsAvailable: true };
  for (const [label, content] of [['[ x 40K', '['.repeat(40000)], ['[a]( x 10K', '[a]('.repeat(10000)]]) {
    const t0 = performance.now();
    const offer = BriefingState.briefingRequestOffer(thread, { role: 'assistant', status: 'complete', content });
    const dt = performance.now() - t0;
    assert.ok(dt < 50, `briefingRequestOffer ${label} took ${dt.toFixed(1)}ms (expected <50ms)`);
    assert.ok(offer?.text);
  }

  assert.equal(BriefingState.validBriefing({ id: 'b1', steps: [null] }), false);

  const validBriefing = {
    id: 'b1',
    conversationId: 'c1',
    runId: 'r1',
    answerId: 'a1',
    steps: [{ id: 's1', text: 'step 1', target: { canvasRect: { x: 0, y: 0, width: 100, height: 100 } } }],
  };
  const session = BriefingState.beginBriefing(validBriefing);
  assert.equal(session.previousView, undefined);
  assert.throws(() => BriefingState.briefingCommentDraft(session, null, []), /단계 의견을 입력해 주세요/);
  assert.throws(() => BriefingState.briefingCommentDraft(session, undefined, []), /단계 의견을 입력해 주세요/);

  const record = {};
  const comments = BriefingState.createBriefingComments({
    session,
    record,
    request: async () => { throw null; },
    current: () => true,
    include: () => {},
    included: () => false,
    makeId: () => '11111111-1111-4111-8111-111111111111',
  });
  const saved = await comments.submit('좋은 의견');
  assert.equal(saved, false);
  assert.equal(comments.view().phase, 'unknown');
  assert.equal(comments.view().pending, false);
});

test('EGDeskAnnotationState: counts status="total", scrollOffset div-by-zero, zero-rounded bounds, and missing geometry', { timeout: 5000 }, () => {
  const counts = AnnotationState.annotationCounts({ items: [{ status: 'total' }, null] });
  assert.equal(counts.total, 1);

  const offset = AnnotationState.annotationScrollOffset(
    { space: 'card', source: { documentId: 'd1', viewport: { width: 0, height: 0 }, scroll: { x: 10, y: 20 } } },
    { documentId: 'd1', scroll: { x: 0, y: 0 } },
  );
  assert.deepEqual(offset, { x: 0, y: 0 });

  assert.equal(
    AnnotationState.rectFromViewportBounds({ x: 999.96, y: 0, width: 10, height: 10 }, { width: 1000, height: 1000 }),
    null,
  );
  assert.equal(
    AnnotationState.projectItem({ id: 'i1', type: 'box' }, { x: 0, y: 0, width: 100, height: 100 }),
    null,
  );
});

test('EGDeskInputKeycast: NFD Korean password fields are classified sensitive and maxChips=-1 never hangs', { timeout: 5000 }, () => {
  const nfdPassword = { tagName: 'INPUT', getAttribute: k => (k === 'placeholder' ? '비밀번호'.normalize('NFD') : null) };
  assert.equal(Keycast.classifyKeycastTarget(nfdPassword), 'sensitive');

  const nfdAllowedSearch = { tagName: 'INPUT', getAttribute: k => (k === 'placeholder' ? '토큰 사용량 검색'.normalize('NFD') : null) };
  assert.equal(Keycast.classifyKeycastTarget(nfdAllowedSearch), 'editable');

  // Run maxChips: -1 in a tightly bounded subprocess so unpatched infinite loop fails fast instead of hanging.
  const script = `import { createKeycastStateMachine } from ${JSON.stringify(KEYCAST_URL)};
const sm = createKeycastStateMachine({ maxChips: -1, now: () => 1000 });
sm.onKeyDown({ key: 'k', code: 'KeyK', metaKey: true }, { target: { tagName: 'DIV' }, nowMs: 1000 });
process.stdout.write('OK:' + sm.snapshot(1000).length);`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 1500,
    env: { ...process.env, TMPDIR: '/private/tmp', EGDESK_FIREFOX_BIN: '/nonexistent' },
  });
  assert.equal(out, 'OK:0');
});

test('EGDeskBoardExport: boardCanvasFilename is linear O(N) on 40K dots and repeated .canvas', { timeout: 5000 }, () => {
  const t0 = performance.now();
  const out = BoardExport.boardCanvasFilename('a' + '.'.repeat(40000) + 'b');
  const dt = performance.now() - t0;
  assert.ok(dt < 50, `boardCanvasFilename 40K dots took ${dt.toFixed(1)}ms (expected <50ms)`);
  assert.equal(out.endsWith('.canvas'), true);
  assert.equal(BoardExport.boardCanvasFilename('계획.canvas.CANVAS'), '계획.canvas');
});

test('EGDeskLayoutPhoto: safeCopy is linear O(N) on 40KB adversarial text and blocks NFD Korean secrets', { timeout: 5000 }, () => {
  const block = LAYOUT_PHOTO_SRC.slice(
    LAYOUT_PHOTO_SRC.indexOf('const SENSITIVE ='),
    LAYOUT_PHOTO_SRC.indexOf('function leaf('),
  );
  const safeCopy = new Function(`${block}\nreturn safeCopy;`)();

  for (const [name, sample] of [['z x 40K + !', 'z'.repeat(40000) + '!'], ['a1. x 15K + 1', 'a1.'.repeat(15000) + '1']]) {
    const t0 = performance.now();
    const ok = safeCopy(sample);
    const dt = performance.now() - t0;
    assert.ok(dt < 50, `LayoutPhoto safeCopy ${name} took ${dt.toFixed(1)}ms (expected <50ms)`);
    assert.equal(ok, true);
  }
  assert.equal(safeCopy('비밀번호: 1234'.normalize('NFD')), false);
  assert.equal(safeCopy('example.com'), false);
  assert.equal(safeCopy('일반 한국어 메모 문장'), true);
});

test('EGDeskFocusStage: finite camera interpolation, NaN menu index, Infinity duration settle, single listCandidates call, and blur drag cleanup', { timeout: 5000 }, () => {
  const cam = FocusStage.interpolateFocusCamera(
    { pan: { x: Infinity, y: -Infinity }, zoom: Infinity },
    { pan: { x: 10, y: 20 }, zoom: 1 },
    0.5,
  );
  assert.equal(Number.isFinite(cam.zoom), true);
  assert.equal(Number.isFinite(cam.pan.x), true);
  assert.equal(Number.isFinite(cam.pan.y), true);

  const items = [{ dataset: {}, setAttribute() {}, focus() {} }, { dataset: {}, setAttribute() {}, focus() {} }];
  assert.equal(FocusStage.syncFocusMenuActiveItem(items, NaN, { focus: false }), 0);
  assert.equal(items[0].dataset.active, 'true');

  // durationMs: Infinity must fall back to finite FOCUS_TRANSITION_MS instead of looping rAF forever.
  let rafCb = null;
  let frames = 0;
  let completed = false;
  const animator = FocusStage.createFocusAnimator({
    window: {
      performance: { now: () => 0 },
      requestAnimationFrame(cb) { rafCb = cb; return ++frames; },
      cancelAnimationFrame() { rafCb = null; },
    },
    document: { documentElement: { classList: { add() {}, remove() {} } } },
    durationMs: Infinity,
  });
  animator.animate({ pan: { x: 0, y: 0 }, zoom: 0.5 }, { pan: { x: 100, y: 0 }, zoom: 1 }, {
    onComplete: () => { completed = true; },
  });
  let nowTs = 0;
  while (rafCb && frames < 50) {
    const fn = rafCb;
    rafCb = null;
    nowTs += 50;
    fn(nowTs);
  }
  assert.equal(completed, true, 'animator with durationMs: Infinity must settle cleanly');
  assert.ok(frames < 20, `expected <20 frames, got ${frames}`);

  // createFocusSplitControls: listCandidates called once per openMenu & blur stops divider drag.
  const listeners = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type, fn) { listeners.set(type, (listeners.get(type) || 0) + 1); listeners.set(`fn:${type}`, fn); },
    removeEventListener(type) { listeners.set(type, Math.max(0, (listeners.get(type) || 0) - 1)); },
  };
  let listCalls = 0;
  const fakeEl = (tag, props = {}) => {
    const n = {
      tagName: tag.toUpperCase(),
      dataset: { ...(props.data || {}) },
      style: {},
      hidden: Boolean(props.hidden),
      setAttribute() {},
      remove() {},
      replaceChildren() {},
      querySelectorAll() { return []; },
      ...props,
    };
    return n;
  };
  const controls = FocusStage.createFocusSplitControls({
    window: win,
    document: {},
    el: fakeEl,
    listCandidates: () => { listCalls++; return [{ id: 'c2', title: 'Card 2' }]; },
  });
  controls.sync({ visible: true, isSplit: false });
  controls.openMenu();
  assert.equal(listCalls, 1, 'listCandidates must be invoked once per openMenu()');

  controls.sync({ visible: true, isSplit: true, dividerRect: { left: 600, top: 0, width: 8, height: 700 } });
  controls.dividerEl.onmousedown({ button: 0, clientX: 600, preventDefault() {}, stopPropagation() {} });
  assert.equal(controls.dividerEl.dataset.resizing, 'true');
  assert.equal(typeof listeners.get('fn:blur'), 'function', 'blur listener must be registered during drag');
  listeners.get('fn:blur')();
  assert.equal(controls.dividerEl.dataset.resizing, undefined, 'blur must end divider drag');
  assert.equal(listeners.get('mousemove'), 0);
  controls.dispose();
});

test('EGDeskBoardAgentAsk: negative excerpt index guard, null cleanExcerpt safety, and immutable lifecycle claim release', { timeout: 5000 }, async () => {
  const flow = BoardAgentAsk.createBoardAgentAsk({
    post: async (path) => {
      if (path.endsWith('/policy')) {
        return {
          status: 200,
          body: {
            policy: { version: 'v1', profileId: 'p1', profileName: 'Agent', profileRevision: 1, excerpts: ['hello'], stale: false, publicInstructions: '' },
            availability: { decision: false, draft: false, model: null },
          },
        };
      }
      return { status: 200, body: {} };
    },
    loadProfiles: async () => [{ id: 'p1', name: 'Agent', activeRevision: 1 }],
    isCurrent: () => true,
    onState: () => {},
    onAnswer: () => {},
  });
  await flow.open({ board: { id: 'b1', title: 'Board 1' }, review: null });
  flow.editExcerpt(-1, 'corrupted');
  assert.equal(Object.hasOwn(flow.view().inputs, '-1'), false);
  flow.editExcerpt(0, null);
  assert.equal(flow.view().inputs[0], '');

  const ids = ['board-claim-1'];
  const release = BoardAgentAsk.claimBoardAskLifecycle(ids);
  assert.ok(release);
  assert.equal(BoardAgentAsk.boardAskLifecycleBusy('board-claim-1'), true);
  ids.length = 0; // caller mutates array after claim
  release();
  assert.equal(BoardAgentAsk.boardAskLifecycleBusy('board-claim-1'), false);
});

test('EGDeskFileCardState: null view/record and non-string rootId/directoryId hardening', { timeout: 5000 }, async () => {
  const rec = FileCardState.fileCardRecord({ rootId: 123, directoryId: 456 }, null);
  assert.equal(rec.root, null);
  assert.equal(rec.fileId, null);

  const restored = await FileCardState.restoreFileCard({}, null);
  assert.deepEqual(restored, { rootRestored: false, draftRestored: false, fileRestored: false, errors: [] });
});
