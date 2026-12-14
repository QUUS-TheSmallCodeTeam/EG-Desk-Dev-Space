// 임시 이름 (OBJFIX): 응답 error 객체·문자열·null이 안내 문구/토스트에 '[object Object]'로 노출되지 않는지 검증한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import * as ErrorText from '../overlay/resources/EGDeskErrorText.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import * as RunResult from '../overlay/resources/EGDeskRunResult.sys.mjs';
import * as TerminalState from '../overlay/resources/EGDeskTerminalState.sys.mjs';
import * as RecordingHud from '../overlay/resources/EGDeskRecordingHud.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import { createTerminalZone } from '../overlay/resources/surface/EGDeskSurfaceTerminal.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function fakeDocument() {
  const mkNode = tagName => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: tagName.toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      inert: false,
      disabled: false,
      title: '',
      dataset: {},
      style: {},
      children: [],
      parentNode: null,
      get isConnected() {
        let cur = this;
        while (cur.parentNode) cur = cur.parentNode;
        return cur === body;
      },
      _text: '',
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this._text + this.children.map(c => c.textContent).join('');
      },
      set textContent(v) {
        this.children = [];
        this._text = String(v ?? '');
      },
      append(...items) {
        for (const item of items) {
          if (typeof item === 'string') { this._text += item; continue; }
          if (!item) continue;
          item.parentNode = this;
          this.children.push(item);
        }
      },
      appendChild(item) { this.append(item); return item; },
      insertBefore(item, before) {
        if (!item) return item;
        item.parentNode = this;
        const idx = before ? this.children.indexOf(before) : -1;
        if (idx >= 0) this.children.splice(idx, 0, item);
        else this.children.push(item);
        return item;
      },
      replaceChildren(...items) { this.children = []; this._text = ''; this.append(...items); },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      removeEventListener() {},
      click() {
        const ev = { type: 'click', target: this, preventDefault() {}, stopPropagation() {} };
        for (const fn of listeners.get('click') || []) fn(ev);
      },
      querySelector(selector) {
        const match = el => {
          if (selector.startsWith('.')) {
            const cls = selector.slice(1).split(/[:[\s]/)[0];
            return el.className.split(/\s+/).includes(cls);
          }
          if (selector.startsWith('[data-testid="')) {
            const wanted = selector.slice('[data-testid="'.length, -2);
            return el.dataset?.testid === wanted;
          }
          return false;
        };
        const stack = [...this.children];
        while (stack.length) {
          const cur = stack.shift();
          if (match(cur)) return cur;
          stack.unshift(...cur.children);
        }
        return null;
      },
      querySelectorAll() { return []; },
      remove() {
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter(c => c !== this);
          this.parentNode = null;
        }
      },
    };
    return node;
  };
  const body = mkNode('body');
  return {
    body,
    createElement: mkNode,
    createTextNode: text => ({ textContent: String(text ?? ''), children: [] }),
    querySelector: sel => body.querySelector(sel),
    querySelectorAll: () => [],
    getElementById: () => null,
  };
}

async function runFileCardProjectRestoreNotice(t, openProjectPacket) {
  const document = fakeDocument();
  const notices = [];
  let seq = 0;
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'data') Object.assign(node.dataset, v);
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'hidden' || k === 'id' || k === 'title') node[k] = v;
      else node.setAttribute(k, v);
    }
    for (const child of children) node.append(child);
    return node;
  };
  const fetchMock = async () => ({
    ok: false,
    status: 404,
    json: async () => openProjectPacket,
  });
  const fakeViewFactory = () => ({
    element: el('div', { class: 'egdesk-file-view' }),
    snapshot: () => ({ rootId: null, fileId: null, draftId: null, dirty: false, sourceConnection: 'disconnected' }),
    openRoot: async () => true,
    openProject: async () => true,
    close: async () => true,
  });
  const globals = {
    document,
    window: { AbortController, setTimeout, clearTimeout },
    fetch: fetchMock,
    ChromeUtils: {
      importESModule: () => ({
        ...FileView,
        createEGDeskFileView: fakeViewFactory,
      }),
    },
  };
  const saved = new Map(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(globals)) {
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  }
  t.after(() => {
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  });

  const zone = createFileCardZone({
    FileCardState,
    allocCardSeq: () => ++seq,
    boardNotice: msg => notices.push(msg),
    bridgeUrl: u => u,
    chatBindingNonce: () => 'nonce-1',
    chatInputSourceForView: () => null,
    cloneJson: structuredClone,
    el,
    focusCanvasCard() {},
    getCodexThreadById() {},
    getProjectTarget: () => ({ boardId: 'board-1', title: '테스트 보드' }),
    markAgendaDirty() {},
    openChatInputPanel() {},
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 520, height: 420 }),
    revealPlacedCanvasCard() {},
    spawnDeskWindowShell: opts => {
      const root = el('article', { class: opts.className, id: opts.id });
      const identity = el('header');
      const actions = el('nav');
      const content = el('main');
      root.append(identity, actions, content);
      document.body.append(root);
      return { root, slots: { identity, actions, content } };
    },
    spawnTerminalCard: () => null,
    state: { codex: {} },
  });

  const card = zone.spawnFileCard({
    restore: true,
    record: {
      version: 1,
      root: null,
      fileId: null,
      draftId: null,
      project: { boardId: 'board-1', projectId: 'proj-1' },
    },
  });
  await card._fileReady;
  const noticeEl = card.querySelector('.egd-file-card-notice');
  assert.ok(noticeEl && !noticeEl.hidden, 'project reconnect notice should be visible');
  return noticeEl.textContent;
}

test('EGDeskSurfaceFileCard project reconnect notice handles object/string/null errors without [object Object]', async t => {
  const objectMsg = await runFileCardProjectRestoreNotice(t, {
    ok: false,
    error: { code: 'P7RE_FAKE_BRIDGE_NO_ROUTE', message: 'isolated audit stand-in' },
  });
  assert.doesNotMatch(objectMsg, /\[object Object\]/);
  assert.equal(
    objectMsg,
    '프로젝트 연결 확인 필요 · isolated audit stand-in 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.',
  );

  const objectCode = await runFileCardProjectRestoreNotice(t, {
    ok: false,
    error: { code: 'PROJECT_CHECK_FAILED' },
  });
  assert.doesNotMatch(objectCode, /\[object Object\]/);
  assert.equal(
    objectCode,
    '프로젝트 연결 확인 필요 · PROJECT_CHECK_FAILED 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.',
  );

  const objectEmpty = await runFileCardProjectRestoreNotice(t, {
    ok: false,
    error: {},
  });
  assert.doesNotMatch(objectEmpty, /\[object Object\]/);
  assert.doesNotMatch(objectEmpty, /undefined|null/);
  assert.equal(
    objectEmpty,
    '프로젝트 연결 확인 필요 · 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.',
  );

  const stringErr = await runFileCardProjectRestoreNotice(t, {
    ok: false,
    error: '원본 폴더 연결이 끊겼습니다.',
  });
  assert.doesNotMatch(stringErr, /\[object Object\]/);
  assert.equal(
    stringErr,
    '프로젝트 연결 확인 필요 · 원본 폴더 연결이 끊겼습니다. 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.',
  );

  const nullErr = await runFileCardProjectRestoreNotice(t, {
    ok: false,
    error: null,
  });
  assert.doesNotMatch(nullErr, /\[object Object\]/);
  assert.doesNotMatch(nullErr, /undefined|null/);
  assert.equal(
    nullErr,
    '프로젝트 연결 확인 필요 · 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.',
  );
});

test('createEGDeskFileServiceCallbacks extracts message/code from object error and avoids [object Object]', async () => {
  const cases = [
    [{ ok: false, error: { code: 'E_OBJ', message: '객체 오류 메시지' } }, '객체 오류 메시지', 'E_OBJ'],
    [{ ok: false, error: { code: 'E_CODE_ONLY' } }, 'E_CODE_ONLY', 'E_CODE_ONLY'],
    [{ ok: false, error: {} }, '', 'FILE_REQUEST_FAILED'],
    [{ ok: false, error: '문자열 오류' }, '문자열 오류', 'FILE_REQUEST_FAILED'],
    [{ ok: false, error: null }, '', 'FILE_REQUEST_FAILED'],
  ];
  for (const [packet, expectedMessage, expectedCode] of cases) {
    const svc = FileView.createEGDeskFileServiceCallbacks({ request: async () => packet });
    await assert.rejects(() => svc.openProject({ boardId: 'b1' }), err => {
      assert.doesNotMatch(String(err.message), /\[object Object\]/);
      assert.equal(err.message, expectedMessage);
      assert.equal(err.code, expectedCode);
      return true;
    });
  }
});

test('EGDeskFileCardState restoreFileCard and createFileCloseGate handle object/string/null errors cleanly', async () => {
  const cases = [
    { cause: { code: 'E_OBJ', message: '복구 객체 오류' }, expected: '복구 객체 오류' },
    { cause: { code: 'E_CODE' }, expected: 'E_CODE' },
    { cause: {}, expected: '' },
    { cause: '복구 문자열 오류', expected: '복구 문자열 오류' },
    { cause: null, expected: '' },
  ];
  for (const { cause, expected } of cases) {
    const restored = await FileCardState.restoreFileCard(
      { openRoot: async () => { throw cause; } },
      { root: { rootId: 'r1', directoryId: 'd1', name: 'dir' } },
    );
    assert.equal(restored.errors.length, 1);
    assert.doesNotMatch(String(restored.errors[0].message), /\[object Object\]/);
    assert.equal(restored.errors[0].message, expected);

    const states = [];
    const gate = FileCardState.createFileCloseGate({
      dispose: async () => { throw cause; },
      onState: s => states.push(s),
    });
    assert.equal(await gate.requestClose(), false);
    const blocked = states.at(-1);
    assert.equal(blocked.status, 'blocked');
    assert.doesNotMatch(blocked.message, /\[object Object\]|undefined|null/);
    assert.equal(blocked.message, expected ? `파일 카드를 유지했습니다: ${expected}` : '파일 카드를 유지했습니다.');
  }
});

test('EGDeskTerminalState close/write error handling extracts object message/code and avoids [object Object]', async () => {
  const queue = TerminalState.createTerminalWriteQueue({
    write: async (_id, data) => {
      if (data === 'obj-msg') return { ok: false, error: { code: 'T_ERR', message: '터미널 객체 오류' } };
      if (data === 'obj-code') return { ok: false, error: { code: 'T_CODE_ONLY' } };
      if (data === 'obj-empty') return { ok: false, error: {} };
      if (data === 'str') return { ok: false, error: '터미널 문자열 오류' };
      return { ok: false, error: null };
    },
  });
  for (const [input, expected] of [
    ['obj-msg', '터미널 객체 오류'],
    ['obj-code', 'T_CODE_ONLY'],
    ['obj-empty', 'Terminal input was rejected'],
    ['str', '터미널 문자열 오류'],
    ['null', 'Terminal input was rejected'],
  ]) {
    queue.bind('sess-1');
    await assert.rejects(() => queue.enqueue(input), err => {
      assert.doesNotMatch(err.message, /\[object Object\]/);
      assert.equal(err.message, expected);
      return true;
    });
  }
});

test('EGDeskRecordingHud describeRecordingError avoids [object Object] for object/string/null reasons', () => {
  assert.equal(RecordingHud.describeRecordingError({ code: 'busy', message: 'busy' }), RecordingHud.RECORDING_HUD_COPY.reasonBusy);
  assert.equal(RecordingHud.describeRecordingError({ code: 'E_REC', message: '녹화 오류 상세' }), '녹화 오류 상세');
  assert.equal(RecordingHud.describeRecordingError({ code: 'E_REC_CODE' }), 'E_REC_CODE');
  assert.equal(RecordingHud.describeRecordingError({}), RecordingHud.RECORDING_HUD_COPY.reasonNetwork);
  assert.equal(RecordingHud.describeRecordingError(null), RecordingHud.RECORDING_HUD_COPY.reasonNetwork);
  assert.equal(RecordingHud.describeRecordingError('custom-reason'), 'custom-reason');
  for (const input of [{ code: 'E' }, {}, null, 'str']) {
    assert.doesNotMatch(RecordingHud.describeRecordingError(input), /\[object Object\]/);
  }
});

test('eg-desk-surface.uc.js boardNotice never displays [object Object] for object/null messages', () => {
  const body = surfaceSource.match(/  function boardNotice\(message\) \{([\s\S]*?)\n  \}\n\n  function activeBoardProjection/)?.[1];
  assert.ok(body, 'boardNotice function body should exist');
  let notice = null;
  const document = {
    getElementById: id => id === 'egd-board-notice' ? notice : null,
    documentElement: { appendChild(node) { notice = node; } },
    createTextNode: value => ({ textContent: value }),
  };
  const el = (tagName, props = {}, ...children) => ({
    tagName,
    ...props,
    children,
    replaceChildren(...next) { this.children = next; },
    remove() { notice = null; },
  });
  const showNotice = vm.runInNewContext(
    `(function(document, el, deskIcon, ErrorText) { return function boardNotice(message) {${body}\n  }; })`,
  )(document, el, name => ({ icon: name }), ErrorText);

  showNotice({ code: 'E1', message: '토스트 객체 메시지' });
  assert.equal(notice.children[0].textContent, '토스트 객체 메시지');

  showNotice({ code: 'E_CODE' });
  assert.equal(notice.children[0].textContent, 'E_CODE');

  notice = null;
  showNotice({});
  assert.equal(notice, null, 'empty object should not render [object Object] toast');

  notice = null;
  showNotice(null);
  assert.equal(notice, null, 'null should not render toast');

  showNotice('일반 안내');
  assert.equal(notice.children[0].textContent, '일반 안내');
});

// ── Lane TLOBJ3: Empty-Error Fallback Line & Shared ErrorText Consolidation ──

test('TLOBJ3-3: EGDeskFileView keeps error line visible with existing generic copy when failure lacks error text, and preserves specific messages', async t => {
  const createViewForPacket = async (packet) => {
    const doc = fakeDocument();
    const service = FileView.createEGDeskFileServiceCallbacks({ request: async () => packet });
    const view = FileView.createEGDeskFileView({
      document: doc,
      service,
      parts: { diffView: null, runResult: null, changeReview: null },
      chooseRoot: async () => ({ rootId: 'r1', directoryId: 'd1', name: '폴더' }),
      chooseSaveAs: async () => null,
    });
    doc.body.append(view.element);
    t.after(() => view.close());
    const connectBtn = view.element.querySelector('.egdesk-file-connect');
    assert.ok(connectBtn, 'connect button exists');
    connectBtn.click();
    for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
    return view.element.querySelector('.egdesk-file-error');
  };

  // Positive: missing/empty/object-string error text falls back to existing generic copy and stays visible
  for (const packet of [
    { ok: false, error: null },
    { ok: false, error: {} },
    { ok: false, error: '' },
    { ok: false, error: '[object Object]' },
    { ok: false, code: 'FILE_REQUEST_FAILED', error: null },
  ]) {
    const errEl = await createViewForPacket(packet);
    assert.ok(errEl, 'error element exists');
    assert.equal(errEl.hidden, false, `error line must stay visible for ${JSON.stringify(packet)}`);
    assert.equal(errEl.textContent, '파일 요청에 실패했습니다.');
    assert.doesNotMatch(errEl.textContent, /\[object Object\]/);
  }

  // Negative controls: specific message, known helper code, or custom code is preserved (never overwritten with generic copy)
  const specificEl = await createViewForPacket({ ok: false, error: '읽기 권한이 없습니다.' });
  assert.equal(specificEl.hidden, false);
  assert.equal(specificEl.textContent, '읽기 권한이 없습니다.');

  const knownCodeEl = await createViewForPacket({ ok: false, code: 'NOT_IN_ROOT', error: '' });
  assert.equal(knownCodeEl.hidden, false);
  assert.equal(knownCodeEl.textContent, '이 파일은 연결된 폴더 밖에 있어 열지 않습니다.');

  const customCodeEl = await createViewForPacket({ ok: false, error: { code: 'E_CUSTOM_REASON' } });
  assert.equal(customCodeEl.hidden, false);
  assert.equal(customCodeEl.textContent, 'E_CUSTOM_REASON');
});

test('TLOBJ3-4 (R4-L9): EGDeskErrorText is the single shared extractor across modules with identical input/output rules', async t => {
  // Single-function identity (re-exported without duplicate implementations)
  assert.equal(FileCardState.extractErrorText, ErrorText.extractErrorText);
  assert.equal(FileCardState.extractErrorCode, ErrorText.extractErrorCode);
  assert.equal(RunResult.extractErrorText, ErrorText.extractErrorText);

  const fileOpts = { ignoreErrorCodes: ['FILE_REQUEST_FAILED'] };
  const rows = [
    ['  직접 문구  ', null, '직접 문구'],
    ['   ', null, ''],
    ['[object Object]', null, ''],
    [{ message: '객체 메시지', code: 'E1' }, null, '객체 메시지'],
    [{ message: '[object Object]', code: 'E_FALLBACK' }, null, 'E_FALLBACK'],
    [{ code: 'E_CODE_ONLY' }, null, 'E_CODE_ONLY'],
    [{ code: '[object Object]' }, null, ''],
    [{}, null, ''],
    [null, null, ''],
    [undefined, null, ''],
    [404, null, ''],
    [404, { coercePrimitive: true }, '404'],
    [false, { coercePrimitive: true }, 'false'],
    [null, { coercePrimitive: true }, ''],
    [Object.assign(new Error(''), { code: 'FILE_REQUEST_FAILED' }), fileOpts, ''],
    [Object.assign(new Error(''), { code: 'FILE_REQUEST_FAILED' }), null, 'FILE_REQUEST_FAILED'],
    [Object.assign(new Error('실제 오류'), { code: 'FILE_REQUEST_FAILED' }), fileOpts, '실제 오류'],
    [{ code: 'FILE_REQUEST_FAILED' }, fileOpts, 'FILE_REQUEST_FAILED'],
  ];
  for (const [input, opts, expected] of rows) {
    assert.equal(ErrorText.extractErrorText(input, opts), expected);
  }

  assert.equal(ErrorText.extractErrorCode({ code: 'TOP', error: { code: 'NESTED' } }), 'TOP');
  assert.equal(ErrorText.extractErrorCode({ error: { code: 'NESTED' } }), 'NESTED');
  assert.equal(ErrorText.extractErrorCode({ code: '[object Object]', error: { code: 'NESTED' } }), 'NESTED');
  assert.equal(ErrorText.extractErrorCode({}), '');
  assert.equal(ErrorText.extractErrorCode(null), '');

  // Verify EGDeskSurfaceTerminal uses shared RunResult.extractErrorText on openBoardProjectFileAt rejection
  const notices = [];
  let capturedOnOpenLocation = null;
  const doc = fakeDocument();
  const host = doc.createElement('main');
  host.id = 'egd-canvas-layer';
  doc.body.append(host);
  const el = (tag, props = {}, ...children) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') node.className = v;
      else if (k === 'data') Object.assign(node.dataset, v);
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'hidden' || k === 'id' || k === 'title') node[k] = v;
      else node.setAttribute(k, v);
    }
    for (const child of children) node.append(child);
    return node;
  };
  let rejectionValue = null;
  const messages = new Map();
  const globals = {
    document: { ...doc, getElementById: id => id === 'egd-canvas-layer' ? host : null, addEventListener() {}, removeEventListener() {} },
    window: { addEventListener: (type, fn) => messages.set(type, fn), removeEventListener() {} },
    console: { warn() {} },
  };
  const saved = new Map(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  t.after(() => {
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  });
  let seq = 0;
  let iframe = null;
  const zone = createTerminalZone({
    RunResult: {
      extractErrorText: RunResult.extractErrorText,
      summarizeRunResult: () => ({ outcome: 'failed', headline: '실패', label: '실행', command: 'test' }),
      renderRunResultCard: ({ onOpenLocation }) => { capturedOnOpenLocation = onOpenLocation; return el('div'); },
    },
    TAG: 'test',
    allocCardSeq: () => ++seq,
    boardCloseRequests: new Set(),
    boardNotice: msg => notices.push(msg),
    bridgePortOverride: () => null,
    completeAgendaClose() {},
    el: (tag, props, ...children) => {
      const node = el(tag, props, ...children);
      if (tag === 'iframe') {
        node.src = props.src;
        node.contentDocument = { documentURI: props.src };
        node.contentWindow = { terminalAPI: { hostEventKey: 'k-1', focus() {}, kill: async () => ({ ok: true }) } };
        iframe = node;
      }
      return node;
    },
    focusCanvasCard() {},
    makeSourceRef: (kind, d) => ({ kind, ...d }),
    openBoardProjectFileAt: async () => { throw rejectionValue; },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 520, height: 360 }),
    revealPlacedCanvasCard() {},
    setActiveEntity() {},
    spawnBrowserCard() {},
    spawnDeskWindowShell: opts => {
      const root = el('article', { class: opts.className, id: opts.id });
      const header = el('header');
      const topbar = el('div');
      const identity = el('div');
      const actions = el('div');
      const content = el('main');
      topbar.append(identity, actions);
      header.append(topbar);
      root.append(header, content);
      host.append(root);
      return { root, slots: { header, topbar, identity, actions, content }, registerCleanup() {} };
    },
    state: { activeEntityId: null },
  });
  zone.spawnTerminalCard({});
  const receiver = messages.get('message');
  assert.ok(receiver && iframe);
  receiver({
    source: iframe.contentWindow,
    origin: 'chrome://userchrome',
    data: { hostEventKey: 'k-1', type: 'terminal-run-result', runResult: { command: 'npm test', output: 'fail\n', durationMs: 10 } },
  });
  assert.equal(typeof capturedOnOpenLocation, 'function');

  for (const [cause, expected] of [
    [{ message: '열기 상세 오류' }, '파일을 열지 못했습니다 · 열기 상세 오류'],
    [{ code: 'E_OPEN' }, '파일을 열지 못했습니다 · E_OPEN'],
    [{}, '파일을 열지 못했습니다'],
    ['[object Object]', '파일을 열지 못했습니다'],
  ]) {
    notices.length = 0;
    rejectionValue = cause;
    capturedOnOpenLocation({ inProject: true, path: 'a.js' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(notices, [expected]);
  }
});
