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
import * as MemoStateModule from '../overlay/resources/EGDeskMemoState.sys.mjs';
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
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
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
      contains(other) {
        for (let cur = other; cur; cur = cur.parentNode) if (cur === this) return true;
        return false;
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
      fire(type, extra = {}) {
        const ev = { type, target: this, preventDefault() {}, stopPropagation() {}, ...extra };
        for (const fn of listeners.get(type) || []) fn(ev);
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
    addEventListener() {},
    removeEventListener() {},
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
    '프로젝트 연결 확인 필요 · 파일 요청을 완료하지 못했습니다. 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.',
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
    '프로젝트 연결 확인 필요 · 파일 요청을 완료하지 못했습니다. 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.',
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

// ── Lane ERRTEXT2: Remaining boardNotice(.message), R8-L2 fallback removal, R8-L1 FileCard restore/default ──

function extractUcFunction(name) {
  const re = new RegExp(`^  (?:async )?function ${name}\\b`, 'm');
  const m = surfaceSource.match(re);
  assert.ok(m, `expected function ${name} in eg-desk-surface.uc.js`);
  const start = m.index;
  let i = surfaceSource.indexOf('(', start);
  let pDepth = 0;
  for (; i < surfaceSource.length; i++) {
    const ch = surfaceSource[i];
    if (ch === '(') pDepth++;
    else if (ch === ')') {
      pDepth--;
      if (pDepth === 0) { i++; break; }
    }
  }
  i = surfaceSource.indexOf('{', i);
  let depth = 0, inStr = null, escaped = false;
  for (; i < surfaceSource.length; i++) {
    const ch = surfaceSource[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && surfaceSource[i + 1] === '/') {
      const nl = surfaceSource.indexOf('\n', i);
      i = nl < 0 ? surfaceSource.length : nl;
      continue;
    }
    if (ch === '/' && surfaceSource[i + 1] === '*') {
      const end = surfaceSource.indexOf('*/', i + 2);
      i = end < 0 ? surfaceSource.length : end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return surfaceSource.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

const fileCardSource = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceFileCard.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const terminalSource = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceTerminal.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('ERRTEXT2-1: all 12 eg-desk-surface.uc.js boardNotice(*.message) paths route through ErrorText.extractErrorText', async () => {
  // Negative control against pre-fix code: raw boardNotice(... .message) calls must be 0.
  assert.equal(
    surfaceSource.match(/boardNotice\([^)]*\.message/g) || null,
    null,
    'no raw boardNotice(... .message) calls should remain in eg-desk-surface.uc.js',
  );

  // 1) buildChatInputTray (L3425)
  {
    const notices = [];
    const doc = fakeDocument();
    const el = (tag, props = {}, ...children) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props || {})) {
        if (k === 'class') node.className = v;
        else if (k === 'data') Object.assign(node.dataset, v);
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else if (k === 'hidden' || k === 'id' || k === 'title') node[k] = v;
        else node.setAttribute(k, v);
      }
      for (const c of children) node.append(c);
      return node;
    };
    const buildChatInputTray = vm.runInNewContext(
      `(function(el, document, InputContext, ChatComposer, buildChatRequestProjectControl, buildChatSendScope, openChatInputPanel, chatSourceChangeIndex, boardNotice, ErrorText) { ${extractUcFunction('buildChatInputTray')}\n return buildChatInputTray; })`,
    )(el, doc, { attachmentChange: () => null, inputSourceLocation: () => 'loc' }, {}, () => el('div'), () => null, () => {}, () => null, m => notices.push(m), ErrorText);
    let thrown = null;
    const tray = buildChatInputTray(
      { id: 't1', inputSources: [{ id: 's1', kind: 'file', label: 'A' }], briefingInputs: [] },
      { captureInputs: async () => { throw thrown; }, inspectInput: async () => {}, removeInputSource() {} },
    );
    const inspectBtn = tray.querySelector('[data-testid="chat-attachment-inspect"]');
    assert.ok(inspectBtn);
    for (const [cause, expected] of [
      [{ code: 'E_CAPTURE_CODE' }, 'E_CAPTURE_CODE'],
      [{ message: '[object Object]' }, ''],
      [null, ''],
      [new Error('실제 첨부 오류'), '실제 첨부 오류'],
    ]) {
      notices.length = 0;
      thrown = cause;
      inspectBtn.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(notices, [expected]);
    }
  }

  // 2) openAnswerBriefing (L4386) & 3) renderAnswerBriefing retry (L4659)
  {
    const openSrc = extractUcFunction('openAnswerBriefing');
    assert.match(openSrc, /ErrorText\.extractErrorText\(error\)\s*\|\|\s*'당시 입력을 열지 못했습니다\.'/);
    const renderSrc = extractUcFunction('renderAnswerBriefing');
    assert.match(renderSrc, /ErrorText\.extractErrorText\(error\)\s*\|\|\s*'당시 입력을 열지 못했습니다\.'/);

    // Execute openAnswerBriefing catch path
    const notices = [];
    const doc = fakeDocument();
    let thrown = null;
    const state = {
      codex: {
        activeThreadId: 'room-1',
        briefingSession: null,
        activityRoomGeneration: 0,
        threads: [{ id: 'room-1' }],
      },
      codexBridge: {
        createBriefingPreparationScope: () => ({ current: () => true, dispose() {} }),
        openInputEvidence: async () => { throw thrown; },
      },
      panTarget: { x: 0, y: 0 },
      zoomTarget: 1,
      canvasUserCameraRevision: 0,
      canvasSelectionRevision: 0,
      activeEntityId: null,
      refreshSemanticProjections() {},
    };
    const openAnswerBriefing = vm.runInNewContext(
      `(function(state, document, BriefingState, InputContext, briefingInputReferences, briefingRangeIssue, createBriefingCommentScope, renderAnswerBriefing, closeAnswerBriefing, fitBriefingTargets, briefingResolvedTargets, chatBindingNonce, boardNotice, ErrorText) { ${openSrc}\n return openAnswerBriefing; })`,
    )(
      state,
      doc,
      {
        validBriefing: b => b,
        beginBriefing: b => ({ briefing: b, stepIndex: 0 }),
        briefingStepTargets: step => step.targets || [],
        briefingResumeOffer: () => null,
      },
      { inputEvidenceKey: ref => ref.sourceId },
      () => [{ sourceId: 'src-1', hash: 'h1' }],
      () => null,
      () => ({ dispose() {} }),
      () => {},
      () => {},
      () => {},
      () => [],
      () => 'p-1',
      m => notices.push(m),
      ErrorText,
    );
    for (const [cause, expected] of [
      [null, '당시 입력을 열지 못했습니다.'],
      [{}, '당시 입력을 열지 못했습니다.'],
      [{ message: '[object Object]' }, '당시 입력을 열지 못했습니다.'],
      [{ code: 'E_BRIEFING_OPEN' }, 'E_BRIEFING_OPEN'],
      [new Error('구체 브리핑 오류'), '구체 브리핑 오류'],
    ]) {
      notices.length = 0;
      state.codex.briefingSession = null;
      thrown = cause;
      await openAnswerBriefing(
        { id: 'room-1' },
        {
          conversationId: 'c1',
          runId: 'r1',
          answerId: 'a1',
          briefing: { id: 'b1', conversationId: 'c1', runId: 'r1', answerId: 'a1', steps: [{ targets: [{ sourceId: 'src-1', hash: 'h1' }] }] },
        },
      );
      assert.deepEqual(notices, [expected]);
    }
  }

  // 4) spawnInputEvidence (L5096)
  {
    const notices = [];
    const body = surfaceSource.match(/else shell\.slots\.content\.appendChild\(el\('button', \{ 'aria-label': '저장된 당시 입력 불러오기', onclick: async \(\) => \{([\s\S]*?)\n    \} \}, '당시 입력 불러오기'\)\);/)?.[1];
    assert.ok(body);
    const runRestore = vm.compileFunction(`return (async () => {${body}\n})();`, ['state', 'reference', 'shell', 'InputContext', 'document', 'boardNotice', 'ErrorText']);
    for (const [cause, expected] of [
      [null, '당시 입력을 열지 못했습니다.'],
      [{}, '당시 입력을 열지 못했습니다.'],
      [new Error('[object Object]'), '당시 입력을 열지 못했습니다.'],
      [{ code: 'E_SNAP' }, 'E_SNAP'],
      [new Error('요청 행 범위 불일치'), '요청 행 범위 불일치'],
    ]) {
      notices.length = 0;
      const shell = { root: { isConnected: true, _inputEvidenceLoaded: false }, slots: { content: { replaceChildren() {} } } };
      const state = { codexBridge: { readInput: async () => ({ ok: true }) } };
      await runRestore(state, { sourceId: 's1' }, shell, { inputEvidenceSnapshot: () => { throw cause; } }, fakeDocument(), m => notices.push(m), ErrorText);
      assert.deepEqual(notices, [expected]);
    }
  }

  // 5) readInput readContext catch (L38498)
  {
    const notices = [];
    const readInputMatch = surfaceSource.match(/      async readInput\(reference, options = \{\}\) \{([\s\S]*?)\n      \},\n      createBriefingPreparationScope/);
    assert.ok(readInputMatch);
    const runReadInput = vm.compileFunction(
      `${extractUcFunction('getCodexThreadById')}\nreturn (async () => {${readInputMatch[1]}\n})();`,
      ['reference', 'options', 'epochScope', 'fetchJson', 'InputContext', 'boardNotice', 'state', 'ChatState', 'document', 'ErrorText'],
    );
    const state = { codex: { threads: [{ id: 'room-1', engineId: 'codex', clientBindingId: 'wire-1' }] } };
    const chatStub = {
      roomAccountScope: () => ({ accountKey: 'k', cachedAccountKey: 'k' }),
      chatContextRequestScope: () => ({ engineId: 'codex', engineProfileId: 'codex-default', clientThreadId: 'wire-1' }),
    };
    for (const [cause, expected] of [
      [null, '당시 입력을 열지 못했습니다.'],
      [{}, '당시 입력을 열지 못했습니다.'],
      [{ message: '[object Object]' }, '당시 입력을 열지 못했습니다.'],
      [{ code: 'E_CTX' }, 'E_CTX'],
      [new Error('권한 범위가 다릅니다.'), '권한 범위가 다릅니다.'],
    ]) {
      notices.length = 0;
      const res = await runReadInput(
        { sourceId: 's1' },
        { threadId: 'room-1' },
        {},
        async () => {},
        { inputReadContext: () => { throw cause; } },
        m => notices.push(m),
        state,
        chatStub,
        fakeDocument(),
        ErrorText,
      );
      assert.equal(res, null);
      assert.deepEqual(notices, [expected]);
    }
  }

  // 6) toggleMemoLinkMenu (L46136), 7) relinkMemoTo (L46197), 8) askMemoAgent (L46343), 9-11) spawnMemoCard (L46757, L46767, L46801)
  {
    const notices = [];
    const doc = fakeDocument();
    const el = (tag, props = {}, ...children) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props || {})) {
        if (k === 'class') node.className = v;
        else if (k === 'data') Object.assign(node.dataset, v);
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else if (k === 'hidden' || k === 'id' || k === 'title') node[k] = v;
        else node.setAttribute(k, v);
      }
      for (const c of children) node.append(c);
      return node;
    };

    // toggleMemoLinkMenu (L46136)
    let memoErr = null;
    const toggleMemoLinkMenu = vm.runInNewContext(
      `(function(document, el, MemoLink, MemoState, cardLabelForViewportRail, updateMemoRecord, toggleMemoRelink, boardNotice, ErrorText) { ${extractUcFunction('toggleMemoLinkMenu')}\n return toggleMemoLinkMenu; })`,
    )(
      doc, el,
      { memoUnlinkChoices: () => [{ kind: 'anchor', targetId: 'c1', label: '떼기', title: '떼기' }] },
      { detachMemo: () => { throw memoErr; }, unlinkMemo: () => { throw memoErr; } },
      () => '창', () => {}, () => {}, m => notices.push(m), ErrorText,
    );
    const menu = el('div', { hidden: true });
    const memoRoot = { _memoLinkMenu: menu, _memoRecord: {}, offsetLeft: 0, offsetTop: 0 };
    for (const [cause, expected] of [
      [null, ''],
      [{ code: 'E_DETACH' }, 'E_DETACH'],
      [{ message: '[object Object]' }, ''],
      [new Error('메모를 둘 자리가 없습니다.'), '메모를 둘 자리가 없습니다.'],
    ]) {
      notices.length = 0;
      menu.hidden = true;
      memoErr = cause;
      toggleMemoLinkMenu(memoRoot, el('button'));
      const unlinkBtn = menu.querySelector('[data-testid="memo-unlink"]');
      unlinkBtn.click();
      assert.deepEqual(notices, [expected]);
    }

    // relinkMemoTo (L46197)
    const relinkMemoTo = vm.runInNewContext(
      `(function(MemoState, cardLabelForViewportRail, persistentEntityGeometry, updateMemoRecord, boardNotice, ErrorText) { ${extractUcFunction('relinkMemoTo')}\n return relinkMemoTo; })`,
    )(
      { linkMemo: () => { throw memoErr; }, attachMemoToCard: () => { throw memoErr; } },
      () => '창', () => ({ x: 0, y: 0, width: 100, height: 100 }), () => {}, m => notices.push(m), ErrorText,
    );
    const fakeCard = { id: 'card-1', classList: { contains: () => false } };
    for (const [cause, expected] of [
      [null, ''],
      [{ code: 'E_LINK' }, 'E_LINK'],
      [{ message: '[object Object]' }, ''],
      [new Error('메모 하나에는 8개까지 이을 수 있습니다.'), '메모 하나에는 8개까지 이을 수 있습니다.'],
    ]) {
      notices.length = 0;
      memoErr = cause;
      assert.equal(relinkMemoTo({ _memoRecord: {} }, fakeCard, 'link'), false);
      assert.deepEqual(notices, [expected]);
    }

    // askMemoAgent (L46343)
    const askMemoAgent = vm.runInNewContext(
      `(function(state, MemoState, memoTargetLabel, renderMemoCard, memoAgentThread, ChatState, boardNotice, ErrorText) { ${extractUcFunction('askMemoAgent')}\n return askMemoAgent; })`,
    )(
      { codexBridge: {}, codex: {} },
      { MEMO_LIMITS: { asks: 20 }, memoAskDraft: () => { throw memoErr; } },
      () => '창', () => {}, () => null, {}, m => notices.push(m), ErrorText,
    );
    const askFallback = '메모 질문을 완료하지 못했습니다. 대화방 상태와 메모의 질문을 확인해 주세요.';
    for (const [cause, expected] of [
      [null, askFallback],
      [{}, askFallback],
      [{ message: '[object Object]' }, askFallback],
      [{ code: 'E_ASK' }, 'E_ASK'],
      [new Error('물어볼 Agent를 골라 주세요.'), '물어볼 Agent를 골라 주세요.'],
    ]) {
      notices.length = 0;
      memoErr = cause;
      assert.equal(await askMemoAgent({ _memoRecord: { asks: [] }, dataset: {} }, { agentId: 'a1' }), false);
      assert.deepEqual(notices, [expected]);
    }

    // spawnMemoCard: stageText (oninput L46767), saveText (L46757), replyInput (L46801)
    let memoTextErr = null, memoReplyErr = null;
    const spawnMemoCard = vm.runInNewContext(
      `(function(el, MemoState, memoCards, ensureMemoAnchorObserver, memoAnchorCandidates, spawnDeskWindowShell, updateMemoRecord, window, syncMemoCardFrame, renderMemoCard, syncMemoCardPosition, markAgendaDirty, setTimeout, clearTimeout, state, boardNotice, ErrorText, performance, persistDeskSession) { let cardSeq = 0;\n ${extractUcFunction('bindMemoTextHistory')}\n ${extractUcFunction('bindMemoSaveFeedback')}\n ${extractUcFunction('spawnMemoCard')}\n return spawnMemoCard; })`,
    )(
      el,
      {
        ...MemoStateModule,
        editMemoText: () => { throw memoTextErr; },
        appendMemoReply: () => { throw memoReplyErr; },
      },
      () => [], () => {}, () => [],
      opts => {
        const root = el('article', { class: opts.className, id: opts.id });
        const header = el('header'), toolbar = el('div'), identity = el('div'), actions = el('div'), content = el('main');
        root.append(header, toolbar, identity, actions, content);
        return { root, slots: { header, toolbar, identity, actions, content }, resizeHits: [], registerCleanup() {} };
      },
      () => {},
      { addEventListener() {}, removeEventListener() {} },
      () => {}, () => {}, () => {}, () => {},
      fn => { fn(); return 1; }, () => {},
      { codex: {} },
      m => notices.push(m),
      ErrorText,
      performance,
      () => {},
    );
    const memoCard = spawnMemoCard({ restore: true, record: { id: 'm1', text: '', anchor: { kind: 'canvas', x: 0, y: 0 }, expanded: true, resolved: false, asks: [], replies: [] } });
    const textarea = memoCard.querySelector('[data-testid="memo-text"]');
    const replyInput = memoCard.querySelector('[data-testid="memo-reply-input"]');
    assert.ok(textarea && replyInput);
    // Execute textarea oninput (stageText L46767), Ctrl+S saveText (L46757), and replyInput Enter (L46801)
    for (const [cause, expected] of [
      [null, ''],
      [{ code: 'E_MEMO_TEXT' }, 'E_MEMO_TEXT'],
      [{ message: '[object Object]' }, ''],
      [new Error('메모는 4000자까지 쓸 수 있습니다.'), '메모는 4000자까지 쓸 수 있습니다.'],
    ]) {
      notices.length = 0;
      memoTextErr = cause;
      textarea.value = 'abc';
      textarea.fire('input');
      assert.deepEqual(notices, [expected]);

      notices.length = 0;
      textarea.fire('keydown', { ctrlKey: true, key: 's', isComposing: false, keyCode: 83 });
      assert.deepEqual(notices, [expected]);
    }
    for (const [cause, expected] of [
      [null, ''],
      [{ code: 'E_MEMO_REPLY' }, 'E_MEMO_REPLY'],
      [{ message: '[object Object]' }, ''],
      [new Error('답글은 1000자까지 쓸 수 있습니다.'), '답글은 1000자까지 쓸 수 있습니다.'],
    ]) {
      notices.length = 0;
      memoReplyErr = cause;
      replyInput.value = '답글';
      replyInput.fire('keydown', { key: 'Enter', isComposing: false, keyCode: 13, shiftKey: false });
      assert.deepEqual(notices, [expected]);
    }
    const spawnMemoSrc = extractUcFunction('spawnMemoCard');
    assert.equal(spawnMemoSrc.match(/boardNotice\(error\.message\)/g), null);
    assert.equal((spawnMemoSrc.match(/boardNotice\(ErrorText\.extractErrorText\(error\)\)/g) || []).length, 3);
  }

  // 12) switchBrowserCardAccount (L50844)
  {
    const notices = [];
    let blockedMessage = '';
    const switchBrowserCardAccount = vm.runInNewContext(
      `(function(browserCardUserContextId, browserAccountContextModule, boardNotice, ErrorText) { ${extractUcFunction('switchBrowserCardAccount')}\n return switchBrowserCardAccount; })`,
    )(
      () => 0,
      () => ({ planAccountSwitch: () => ({ action: 'blocked', message: blockedMessage }) }),
      m => notices.push(m),
      ErrorText,
    );
    const card = { dataset: {}, _browserState: { uri: 'https://example.test' } };
    for (const [msg, expected] of [
      ['[object Object]', '이 브라우저의 분리 환경을 바꿀 수 없습니다.'],
      ['   ', '이 브라우저의 분리 환경을 바꿀 수 없습니다.'],
      [{}, '이 브라우저의 분리 환경을 바꿀 수 없습니다.'],
      [{ message: '차단 사유' }, '차단 사유'],
      ['기존 차단 문구', '기존 차단 문구'],
    ]) {
      notices.length = 0;
      blockedMessage = msg;
      assert.equal(switchBrowserCardAccount(card, { userContextId: 7 }), null);
      assert.deepEqual(notices, [expected]);
    }
  }
});

test('ERRTEXT2-2 (R8-L2): weak typeof ErrorText / FileCardState / RunResult fallback branches are removed and uninjected slices fail loudly', async t => {
  // Negative control against pre-fix code: 0 weak fallback guards remain.
  assert.equal(surfaceSource.match(/typeof ErrorText\s*!==\s*'undefined'/g), null);
  assert.equal(fileCardSource.match(/typeof FileCardState\s*!==\s*'undefined'/g), null);
  assert.equal(terminalSource.match(/typeof RunResult\?\.extractErrorText\s*===\s*'function'/g), null);

  // 1) boardNotice without ErrorText fails loudly (no silent weak fallback)
  const boardNoticeBody = surfaceSource.match(/  function boardNotice\(message\) \{([\s\S]*?)\n  \}\n\n  function activeBoardProjection/)?.[1];
  assert.ok(boardNoticeBody);
  const brokenBoardNotice = vm.compileFunction(
    `return function boardNotice(message) {${boardNoticeBody}\n  }`,
    ['document', 'el', 'deskIcon'],
  )({ getElementById: () => null }, () => ({}), () => ({}));
  assert.throws(() => brokenBoardNotice({ code: 'E1' }), ReferenceError);

  // 2) clearCanvasEntitiesForRestore without ErrorText fails loudly; with ErrorText uses shared rules
  const clearBody = surfaceSource.match(/  async function clearCanvasEntitiesForRestore\(\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(clearBody);
  const brokenClear = vm.compileFunction(
    `return async function clearCanvasEntitiesForRestore() {${clearBody}\n  }`,
    ['document', 'boardNotice', 'isCardFullscreen', 'exitCardFullscreen', 'unregisterSourceRefCard', 'state'],
  )({ querySelectorAll: s => s === '.egd-canvas-card' ? [{ _beforeClose: async () => { throw { message: '[object Object]', code: 'E_CLEAR' }; } }] : [] }, () => {}, () => false, () => {}, () => {}, {});
  await assert.rejects(() => brokenClear(), ReferenceError);

  const clearNotices = [];
  const goodClear = vm.compileFunction(
    `return async function clearCanvasEntitiesForRestore() {${clearBody}\n  }`,
    ['document', 'boardNotice', 'isCardFullscreen', 'exitCardFullscreen', 'unregisterSourceRefCard', 'state', 'ErrorText'],
  )({ querySelectorAll: s => s === '.egd-canvas-card' ? [{ _beforeClose: async () => { throw { message: '[object Object]', code: 'E_CLEAR' }; } }] : [] }, m => clearNotices.push(m), () => false, () => {}, () => {}, {}, ErrorText);
  assert.equal(await goodClear(), false);
  assert.deepEqual(clearNotices, ['화면을 유지했습니다: E_CLEAR']);

  // 3) closeCanvasCard without ErrorText fails loudly; with ErrorText uses shared rules
  const closeBody = surfaceSource.match(/  function closeCanvasCard\(card, cleanup\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(closeBody);
  const brokenClose = vm.compileFunction(
    `return function closeCanvasCard(card, cleanup) {${closeBody}\n  }`,
    ['isCardFullscreen', 'exitCardFullscreen', 'unregisterSourceRefCard', 'state', 'setActiveEntity', 'syncOntologyPresentationState', 'markAgendaDirty', 'boardNotice', 'console', 'TAG'],
  )(() => false, () => {}, () => {}, {}, () => {}, () => {}, () => {}, () => {}, { warn() {} }, 'test');
  await assert.rejects(() => brokenClose({ dataset: { deskWindowKind: 'memo' }, _beforeClose: async () => { throw { message: '[object Object]', code: 'E_CLOSE' }; } }), ReferenceError);

  const closeNotices = [];
  const goodClose = vm.compileFunction(
    `return function closeCanvasCard(card, cleanup) {${closeBody}\n  }`,
    ['isCardFullscreen', 'exitCardFullscreen', 'unregisterSourceRefCard', 'state', 'setActiveEntity', 'syncOntologyPresentationState', 'markAgendaDirty', 'boardNotice', 'console', 'TAG', 'ErrorText'],
  )(() => false, () => {}, () => {}, {}, () => {}, () => {}, () => {}, m => closeNotices.push(m), { warn() {} }, 'test', ErrorText);
  assert.equal(await goodClose({ dataset: { deskWindowKind: 'memo' }, _beforeClose: async () => { throw { message: '[object Object]', code: 'E_CLOSE' }; } }), false);
  assert.deepEqual(closeNotices, ['메모 창을 유지했습니다: E_CLOSE']);

  // 3b) finishAgendaClose (L11956), ensureBrowserAgentBridge (L52998), browserToolAct (L54303)
  const finishSrc = extractUcFunction('finishAgendaClose');
  assert.match(finishSrc, /const detail = ErrorText\.extractErrorText\(error\);/);
  const bridgeMatch = surfaceSource.match(/    const ensureBrowserAgentBridge = \(\) => \{([\s\S]*?)\n    \};/);
  assert.ok(bridgeMatch);
  const runBridge = (injectErrorText) => {
    let listener = null;
    const pending = new Map();
    const mgr = { addMessageListener: (_t, fn) => { listener = fn; }, loadFrameScript() {} };
    const args = ['browserAgentMessageManager', 'agentBridgeResponseTopic', 'agentBridgePending', 'browserAgentFrameScriptSource', 'window', 'runtime'];
    const vals = [() => mgr, 'resp', pending, () => '', { clearTimeout() {} }, null];
    if (injectErrorText) { args.push('ErrorText'); vals.push(ErrorText); }
    const fn = vm.compileFunction(`let agentBridgeInstalled = false;\nconst ensureBrowserAgentBridge = () => {${bridgeMatch[1]}\n};\nreturn ensureBrowserAgentBridge;`, args)(...vals);
    fn();
    return { listener, pending };
  };
  {
    const { listener, pending } = runBridge(false);
    pending.set('r1', { timer: 1, resolve() {}, reject() {} });
    assert.throws(() => listener({ data: { requestId: 'r1', ok: false, error: { code: 'E_BR' } } }), ReferenceError);
  }
  {
    const { listener, pending } = runBridge(true);
    let rejected = null;
    pending.set('r2', { timer: 1, resolve() {}, reject: e => { rejected = e; } });
    listener({ data: { requestId: 'r2', ok: false, error: { message: '[object Object]', code: 'E_BR' } } });
    assert.equal(rejected?.message, 'E_BR');
    rejected = null;
    pending.set('r3', { timer: 1, resolve() {}, reject: e => { rejected = e; } });
    listener({ data: { requestId: 'r3', ok: false, error: {} } });
    assert.equal(rejected?.message, 'Browser agent bridge failed');
  }
  const refusedMatch = surfaceSource.match(/      if \(result\?\.refused === true\) \{([\s\S]*?)\n      \}/);
  assert.ok(refusedMatch);
  const runRefused = (injectErrorText, result) => {
    const args = ['result', 'showAgentActivity', 'dialog', 'modal'];
    const vals = [result, () => {}, null, { seen: false }];
    if (injectErrorText) { args.push('ErrorText'); vals.push(ErrorText); }
    return vm.compileFunction(`if (result?.refused === true) {${refusedMatch[1]}\n}`, args)(...vals);
  };
  assert.throws(() => runRefused(false, { refused: true, error: { code: 'E_REF' } }), ReferenceError);
  assert.throws(
    () => runRefused(true, { refused: true, error: { message: '[object Object]', code: 'E_REF' } }),
    err => err instanceof Error && err.message === 'E_REF',
  );
  assert.throws(
    () => runRefused(true, { refused: true, error: {} }),
    err => err instanceof Error && err.message === 'Browser action was refused',
  );

  // 4) requestLocalFilePacket without FileCardState fails loudly; with FileCardState uses shared rules
  const reqBody = fileCardSource.match(/  async function requestLocalFilePacket\(path, body, requestOptions = \{\}\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(reqBody);
  const fakeWin = { AbortController, setTimeout: () => 1, clearTimeout() {} };
  const brokenReq = vm.compileFunction(`return (async () => {${reqBody}\n})();`, ['path', 'body', 'requestOptions', 'window', 'fetch']);
  await assert.rejects(
    () => brokenReq('/v1/files/open', {}, {}, fakeWin, async () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: { code: 'E_PKT' } }) })),
    ReferenceError,
  );

  const goodReq = vm.compileFunction(`return (async () => {${reqBody}\n})();`, ['path', 'body', 'requestOptions', 'window', 'fetch', 'FileCardState']);
  await assert.rejects(
    () => goodReq('/v1/files/open', {}, {}, fakeWin, async () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: { message: '[object Object]', code: 'E_PKT' } }) }), FileCardState),
    err => {
      assert.equal(err.message, 'E_PKT');
      assert.equal(err.code, 'E_PKT');
      return true;
    },
  );

  // 5) EGDeskSurfaceTerminal: RunResult.extractErrorText called directly (no weak fallback)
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
    for (const c of children) node.append(c);
    return node;
  };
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
  let seq = 0, iframe = null;
  const notices = [];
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
        node.contentWindow = { terminalAPI: { hostEventKey: 'k-2', focus() {}, kill: async () => ({ ok: true }) } };
        iframe = node;
      }
      return node;
    },
    focusCanvasCard() {},
    makeSourceRef: (kind, d) => ({ kind, ...d }),
    openBoardProjectFileAt: async () => { throw { message: '[object Object]', code: 'E_TERM_OBJ' }; },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 520, height: 360 }),
    revealPlacedCanvasCard() {},
    setActiveEntity() {},
    spawnBrowserCard() {},
    spawnDeskWindowShell: opts => {
      const root = el('article', { class: opts.className, id: opts.id });
      const header = el('header'), topbar = el('div'), identity = el('div'), actions = el('div'), content = el('main');
      topbar.append(identity, actions);
      header.append(topbar);
      root.append(header, content);
      host.append(root);
      return { root, slots: { header, topbar, identity, actions, content }, registerCleanup() {} };
    },
    state: { activeEntityId: null },
  });
  zone.spawnTerminalCard({});
  messages.get('message')({
    source: iframe.contentWindow,
    origin: 'chrome://userchrome',
    data: { hostEventKey: 'k-2', type: 'terminal-run-result', runResult: { command: 'npm test', output: 'fail\n', durationMs: 10 } },
  });
  capturedOnOpenLocation({ inProject: true, path: 'a.js' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notices, ['파일을 열지 못했습니다 · E_TERM_OBJ']);
});

test('ERRTEXT2-3 (R8-L1): FileCard restoreDetails omits internal code when message is empty and requestLocalFilePacket restores pre-OBJFIX default message', async t => {
  // (a) restoreDetails with plain { scope, message: '', code: 'FILE_REQUEST_FAILED' } must not append internal code
  const runRootRestoreNotice = async (openRootError, { kept = null } = {}) => {
    const document = fakeDocument();
    let seq = 0;
    const el = (tag, props = {}, ...children) => {
      const node = document.createElement(tag);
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
    const fakeViewFactory = () => ({
      element: el('div', { class: 'egdesk-file-view' }),
      snapshot: () => ({ rootId: null, fileId: null, draftId: null, dirty: false, sourceConnection: 'disconnected' }),
      openRoot: async () => { throw openRootError; },
      restoreDraft: async () => true,
      openProject: async () => true,
      close: async () => true,
    });
    const globals = {
      document,
      window: { AbortController, setTimeout, clearTimeout },
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }),
      ChromeUtils: { importESModule: () => ({ ...FileView, createEGDeskFileView: fakeViewFactory }) },
    };
    const saved = new Map(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    t.after(() => {
      for (const [k, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete globalThis[k];
      }
    });
    const zone = createFileCardZone({
      FileCardState,
      allocCardSeq: () => ++seq,
      boardNotice() {},
      bridgeUrl: u => u,
      chatBindingNonce: () => 'nonce-r8l1',
      chatInputSourceForView: () => null,
      cloneJson: structuredClone,
      el,
      focusCanvasCard() {},
      getCodexThreadById() {},
      getProjectTarget: () => null,
      markAgendaDirty() {},
      openChatInputPanel() {},
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 520, height: 420 }),
      revealPlacedCanvasCard() {},
      spawnDeskWindowShell: opts => {
        const root = el('article', { class: opts.className, id: opts.id });
        const identity = el('header'), actions = el('nav'), content = el('main');
        root.append(identity, actions, content);
        document.body.append(root);
        return { root, slots: { identity, actions, content } };
      },
      spawnTerminalCard: () => null,
      state: { codex: {} },
    });
    const card = zone.spawnFileCard({
      restore: true,
      record: { version: 1, root: { rootId: 'r1', directoryId: 'd1', name: '폴더' }, fileId: null, draftId: kept },
    });
    await card._fileReady;
    const noticeEl = card.querySelector('.egd-file-card-notice');
    assert.ok(noticeEl && !noticeEl.hidden);
    return noticeEl.textContent;
  };

  // Pre-fix code produced "... FILE_REQUEST_FAILED" here (negative control against pre-fix)
  const internalCodeOnly = await runRootRestoreNotice(Object.assign(new Error(''), { code: 'FILE_REQUEST_FAILED' }));
  assert.equal(internalCodeOnly, '이전 연결을 확인하지 못했습니다. 폴더를 다시 연결해 주세요.');
  assert.doesNotMatch(internalCodeOnly, /FILE_REQUEST_FAILED/);

  // The helper's English adds nothing a person can read: it is kept under the pointer, not in the line.
  const english = await runRootRestoreNotice(Object.assign(new Error('Resource handle is not authorized'), { code: 'UNKNOWN_RESOURCE' }));
  assert.equal(english, '이전 연결을 확인하지 못했습니다. 폴더를 다시 연결해 주세요.');

  // A file card opened again after a restart: what is seen, what is gone, and the button that brings it back, by the name the button has.
  const kept = await runRootRestoreNotice(Object.assign(new Error('Resource handle is not authorized'), { code: 'UNKNOWN_RESOURCE' }), { kept: 'draft-1' });
  assert.equal(kept, "보관된 작업사본을 열었습니다. 폴더 연결은 이어지지 않았습니다. '원본 다시 연결'을 눌러 그 폴더와 파일을 다시 골라 주세요.");
  assert.ok(readFileSync(new URL('../overlay/resources/EGDeskFileView.sys.mjs', import.meta.url), 'utf8').includes("button('원본 다시 연결', 'egdesk-file-reconnect-button'"));

  // Negative control: specific error message is preserved after the generic notice
  const specificRestore = await runRootRestoreNotice(Object.assign(new Error('원본 폴더 권한이 만료되었습니다.'), { code: 'ROOT_EXPIRED' }));
  assert.equal(specificRestore, '이전 연결을 확인하지 못했습니다. 폴더를 다시 연결해 주세요. 원본 폴더 권한이 만료되었습니다.');

  // (b) requestLocalFilePacket restores pre-OBJFIX default message '파일 요청을 완료하지 못했습니다.'
  const reqBody = fileCardSource.match(/  async function requestLocalFilePacket\(path, body, requestOptions = \{\}\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(reqBody);
  const fakeWin = { AbortController, setTimeout: () => 1, clearTimeout() {} };
  const req = vm.compileFunction(`return (async () => {${reqBody}\n})();`, ['path', 'body', 'requestOptions', 'window', 'fetch', 'FileCardState']);
  for (const packet of [
    { ok: false, error: null },
    { ok: false, error: {} },
    { ok: false, error: '' },
    { ok: false, error: '[object Object]' },
  ]) {
    await assert.rejects(
      () => req('/v1/files/open', {}, {}, fakeWin, async () => ({ ok: false, status: 500, json: async () => packet }), FileCardState),
      err => {
        assert.equal(err.message, '파일 요청을 완료하지 못했습니다.');
        return true;
      },
    );
  }
  // Negative control: specific error text is preserved (never overwritten by default message)
  await assert.rejects(
    () => req('/v1/files/open', {}, {}, fakeWin, async () => ({ ok: false, status: 403, json: async () => ({ ok: false, error: '접근할 수 없습니다.' }) }), FileCardState),
    err => {
      assert.equal(err.message, '접근할 수 없습니다.');
      return true;
    },
  );
});
