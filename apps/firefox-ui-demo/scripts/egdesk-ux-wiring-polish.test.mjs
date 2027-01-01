import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as CodeEditor from '../overlay/resources/EGDeskCodeEditor.sys.mjs';
import * as Markdown from '../overlay/resources/EGDeskMarkdown.sys.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as AccountContext from '../overlay/resources/EGDeskBrowserAccountContext.sys.mjs';
import * as Identity from '../overlay/resources/EGDeskBrowserIdentity.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as InputKeycast from '../overlay/resources/EGDeskInputKeycast.sys.mjs';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const ONTO_SEED = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'));

function extractSection(start, end) {
  const a = surfaceSource.indexOf(start);
  const b = surfaceSource.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `missing section: ${start}`);
  return surfaceSource.slice(a, b);
}

function miniDOM() {
  const doc = {
    activeElement: null,
    body: null,
    documentElement: null,
    createElement: tag => new Node(tag),
    createTextNode: value => new Node('#text', value),
    querySelector: sel => doc.documentElement.querySelector(sel),
    querySelectorAll: sel => doc.documentElement.querySelectorAll(sel),
    getElementById: id => doc.documentElement.querySelector(`#${id}`),
  };
  class ClassList {
    constructor(node) { this.node = node; this.set = new Set(); }
    add(...names) { for (const n of names) if (n) this.set.add(n); this.sync(); }
    remove(...names) { for (const n of names) this.set.delete(n); this.sync(); }
    toggle(n, force) {
      const next = force === undefined ? !this.set.has(n) : !!force;
      if (next) this.set.add(n); else this.set.delete(n);
      this.sync();
      return next;
    }
    contains(n) { return this.set.has(n); }
    sync() { this.node.attributes.class = [...this.set].join(' '); }
  }
  class Node {
    constructor(tag, value = '') {
      this.tagName = tag.toUpperCase();
      this.localName = tag.toLowerCase();
      this.tag = tag;
      this.value = value;
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attributes = {};
      this.dataset = {};
      this.style = {};
      this.listeners = {};
      this.classList = new ClassList(this);
      this.hidden = false;
      this.disabled = false;
      this.focused = 0;
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.selectionStart = 0;
      this.selectionEnd = 0;
    }
    get isConnected() { return this === doc.documentElement || this === doc.body || !!this.parentNode?.isConnected; }
    set className(val) {
      this.classList.set = new Set(String(val || '').split(/\s+/).filter(Boolean));
      this.classList.sync();
    }
    get className() { return this.attributes.class || ''; }
    set textContent(val) {
      this.children = [];
      this.value = String(val ?? '');
    }
    get textContent() { return (this.value || '') + this.children.map(c => c.textContent).join(''); }
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) { for (const n of nodes) if (n) this.appendChild(n); }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      for (const n of nodes) if (n) this.appendChild(n);
    }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      this.parentNode = null;
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name === 'class') this.className = value;
      if (name === 'data-testid') this.dataset.testid = String(value);
      if (name === 'disabled') this.disabled = true;
    }
    getAttribute(name) { return this.attributes[name] ?? null; }
    hasAttribute(name) { return name in this.attributes; }
    getBoundingClientRect() { return { width: 960, height: 640, left: 0, top: 0, right: 960, bottom: 640 }; }
    removeAttribute(name) { delete this.attributes[name]; if (name === 'disabled') this.disabled = false; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    removeEventListener(type, fn) { if (this.listeners[type]) this.listeners[type] = this.listeners[type].filter(cb => cb !== fn); }
    focus() { this.focused += 1; doc.activeElement = this; }
    select() {}
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    contains(target) {
      for (let cur = target; cur; cur = cur.parentNode) if (cur === this) return true;
      return false;
    }
    matches(sel) {
      if (sel === '[hidden]') return this.hidden;
      if (sel.startsWith('#')) return this.id === sel.slice(1) || this.attributes.id === sel.slice(1);
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      const attrMatch = sel.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/i);
      if (attrMatch) {
        const [, attrName, attrVal] = attrMatch;
        if (attrName === 'data-testid') return this.dataset.testid === attrVal || this.attributes['data-testid'] === attrVal;
        return this.attributes[attrName] === attrVal;
      }
      return this.localName === sel.toLowerCase();
    }
    closest(sel) {
      for (let cur = this; cur; cur = cur.parentNode) if (cur.matches(sel)) return cur;
      return null;
    }
    querySelectorAll(sel) {
      const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (parts.some(p => child.matches(p))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    all(tag) { return this.children.flatMap(c => [...(c.localName === tag.toLowerCase() ? [c] : []), ...c.all(tag)]); }
    byTestId(id) { return this.querySelectorAll(`[data-testid="${id}"]`); }
    dispatch(type, extra = {}) {
      const ev = {
        type, target: this, currentTarget: this, defaultPrevented: false, stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        ...extra,
      };
      for (let cur = this; cur; cur = cur.parentNode) {
        ev.currentTarget = cur;
        for (const fn of cur.listeners[type] || []) fn(ev);
        if (ev.stopped) break;
      }
      return ev;
    }
  }
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);
  const el = (tag, attrs = {}, ...children) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv === null || dv === undefined) continue;
          node.dataset[dk] = String(dv);
          const kebab = dk.replace(/[A-Z]/g, ch => '-' + ch.toLowerCase());
          node.setAttribute(`data-${kebab}`, String(dv));
        }
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2), v);
      } else if (k === 'id') {
        node.id = String(v);
        node.setAttribute('id', String(v));
      } else if (k === 'value') {
        node.value = String(v);
      } else if (k === 'disabled') {
        node.disabled = Boolean(v);
        if (v) node.setAttribute('disabled', '');
      } else {
        node.setAttribute(k, String(v));
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
    }
    return node;
  };
  return { doc, el };
}

test('CodeMirror theme uses readable translucent selection and drops light-only defaultHighlightStyle fallback', async () => {
  const selRule = CodeEditor.EGDESK_CODE_EDITOR_THEME['.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, ::selection'];
  assert.equal(selRule.backgroundColor, 'var(--egd-card-active-ring)');
  assert.notEqual(selRule.backgroundColor, 'var(--egd-card-selection)');
  const searchSel = CodeEditor.EGDESK_CODE_EDITOR_THEME['.cm-searchMatch.cm-searchMatch-selected'];
  assert.equal(searchSel.backgroundColor, 'var(--egd-card-active-ring)');
  assert.equal(searchSel.outline, '2px solid var(--egd-primary)');

  const tags = new Proxy({}, {
    get: (_, name) => (name === 'function' || name === 'definition' || name === 'special' || name === 'local')
      ? inner => ({ tag: `${name}(${inner.tag})` }) : { tag: name },
  });
  const spec = CodeEditor.egdeskHighlightSpec(tags);
  assert.ok(spec.length >= 15, 'expanded highlight rules cover common syntax tags');
  const invalidRule = spec.find(r => r.tag.some(t => t.tag === 'invalid'));
  assert.equal(invalidRule?.color, 'var(--egd-danger-ink)', 'invalid uses dark-safe danger ink');
  const varRule = spec.find(r => r.tag.some(t => t.tag === 'variableName'));
  assert.equal(varRule?.color, 'var(--egd-on-surface)');
  for (const rule of spec) {
    if (rule.color) assert.match(rule.color, /^var\(--egd-[a-z0-9-]+\)$/);
  }
  // Source verification: defaultHighlightStyle is not attached as a light-color fallback
  const editorSrc = readFileSync(new URL('../overlay/resources/EGDeskCodeEditor.sys.mjs', import.meta.url), 'utf8');
  assert.equal(editorSrc.includes('defaultHighlightStyle'), false, 'no light-only defaultHighlightStyle fallback');
});

test('Chat Markdown renders tables, blockquotes, hr, complex fences, and one-click code copy for DM and Board Thread answers', () => {
  const { doc, el } = miniDOM();
  const copied = [];
  const blockSrc = extractSection('  function appendRichText(', '  function formatMessageTime(');
  const { appendRichText } = runInNewContext(`${blockSrc}\nglobalThis.out = { appendRichText, appendChatAnswerBlocks };`, {
    el,
    Markdown,
    ChatState: { nativeBindingHeld: () => false },
    codexRuns: () => [],
    getCodexThreadById: () => null,
    state: { codex: {} },
    openCodexResultLink: () => false,
    openUrlInBrowserCard: () => {},
    copyTextToClipboard: value => { copied.push(value); return true; },
  });

  const md = [
    '### 요약',
    '',
    '> 중요한 안내문',
    '> **굵은 인용**',
    '',
    '---',
    '',
    '| 항목 | 상태 | 비고 |',
    '| :--- | :---: | ---: |',
    '| 빌드 | **통과** | `0 fail` |',
    '| 보안 | <script>alert(1)</script> | 확인 |',
    '',
    '```ts title="demo.ts"',
    'const x: number = 42;',
    '```',
  ].join('\n');

  // Board Thread (group) + streaming still uses rich block renderer
  const root = doc.createElement('div');
  appendRichText(root, md, { role: 'assistant', status: 'streaming' }, { id: 't1', type: 'group' });

  assert.equal(root.all('h6').length, 1);
  assert.equal(root.all('blockquote').length, 1);
  assert.equal(root.all('hr').length, 1);
  // Mixed symbols like *-* are NOT thematic breaks (verifier nit)
  const mixedHrRoot = doc.createElement('div');
  appendRichText(mixedHrRoot, '*-*\n\n* * *', { role: 'assistant' }, { id: 't1', type: 'dm' });
  assert.equal(mixedHrRoot.all('hr').length, 1, 'only matching --- / * * * renders <hr>, never *-*');
  assert.equal(root.all('table').length, 1);
  assert.equal(root.all('th').length, 3);
  assert.equal(root.all('td').length, 6);
  assert.equal(root.all('th')[1].getAttribute('data-align'), 'center');
  assert.equal(root.all('td')[2].getAttribute('data-align'), 'right');
  assert.equal(root.all('script').length, 0, 'raw HTML inside table stays text');

  const wrap = root.querySelector('.egd-codex-code-wrap');
  assert.ok(wrap, 'code block is wrapped');
  assert.equal(wrap.querySelector('.egd-codex-code-lang')?.textContent, 'ts title="demo.ts"');
  assert.equal(root.all('pre')[0].textContent, 'const x: number = 42;');
  const copyBtn = wrap.querySelector('[data-testid="chat-code-copy"]');
  assert.ok(copyBtn);
  assert.equal(copyBtn.textContent, '복사');
  copyBtn.dispatch('click');
  assert.deepEqual(copied, ['const x: number = 42;']);
  assert.equal(copyBtn.textContent, '복사했습니다');
  assert.equal(copyBtn.getAttribute('data-copied'), 'true');
});

test('Chat thread menu inline rename and delete avoid window.prompt and window.confirm', () => {
  const { doc, el } = miniDOM();
  let promptCalls = 0;
  let confirmCalls = 0;
  const notices = [];
  const state = {
    codex: {
      threads: [
        { id: 't1', type: 'dm', title: 'Codex 1', participants: ['나', 'Codex 1'], participantRoles: { 'Codex 1': 'member' }, messages: [] },
        { id: 't2', type: 'dm', title: 'Codex 2', participants: ['나', 'Codex 2'], participantRoles: { 'Codex 2': 'member' }, messages: [] },
      ],
      activeThreadId: 't1',
      threadMenu: { threadId: 't1', left: 10, top: 10 },
      memberMenu: null,
      messageThreadMap: {},
      threadDrafts: {},
      conversationId: null,
      draft: '',
    },
  };
  const renameSrc = extractSection('      renameThread(threadId) {', '      openFreshRoomAfterAccountHold(threadId) {');
  const menuModeSrc = extractSection('      setThreadMenuMode(mode = null, draftTitle = null) {', '      toggleMemberMenu(');
  const renderMenuSrc = extractSection('      const renderThreadMenu = (thread) => {', '      // The room\'s AI engine (SUB-07):');

  const bridge = runInNewContext(`({
    ${menuModeSrc}
    ${renameSrc}
    closeThreadMenu() { state.codex.threadMenu = null; emit(); },
    toggleThreadPin() {},
    setThreadAgentProfile() {},
  })`, {
    state,
    SELF_MEMBER: '나',
    getCodexThreadById: (codex, id) => codex.threads.find(t => t.id === id) || null,
    getActiveCodexThread: codex => codex.threads.find(t => t.id === codex.activeThreadId) || null,
    getCodexThreadDraft: () => '',
    updateThreadById: (id, fn) => { state.codex.threads = state.codex.threads.map(t => t.id === id ? fn(t) : t); },
    buildThreadSubtitle: () => '',
    ForgetQueue: () => ({ enqueue() {} }),
    ChatState: { clientThreadBinding: t => t.id },
    boardDoneNotice: msg => notices.push(msg),
    window: {
      prompt: () => { promptCalls += 1; return 'should-not-run'; },
      confirm: () => { confirmCalls += 1; return false; },
    },
    update() {},
    emit() {},
  });

  const renderThreadMenu = runInNewContext(`${renderMenuSrc}\nrenderThreadMenu;`, {
    el,
    codex: state.codex,
    state,
    codexBridge: bridge,
    codexThreadAgentProfile: () => ({ id: 'default', name: 'Codex', server: false }),
    codexAgentProfileChoices: () => [],
    codexProfileAvatar: () => null,
    spawnSettingsCard: () => {},
    renderForkMenuItems: () => [],
    chatHeadUsageRing: () => null,
    ChatState: { chatThreadReadiness: () => ({}) },
    window: { setTimeout: fn => fn() },
  });

  // 1. Open inline rename form -> save -> zero window.prompt
  const menu1 = renderThreadMenu(state.codex.threads[0]);
  menu1.byTestId('chat-thread-rename-open')[0].dispatch('click');
  assert.equal(state.codex.threadMenu.mode, 'rename');
  const renameForm = renderThreadMenu(state.codex.threads[0]);
  const input = renameForm.byTestId('chat-thread-rename-input')[0];
  assert.equal(input.value, 'Codex 1');
  input.value = '리서치 방';
  renameForm.byTestId('chat-thread-rename-save')[0].dispatch('click');
  assert.equal(promptCalls, 0, 'window.prompt never called');
  assert.equal(state.codex.threads[0].title, '리서치 방');
  assert.ok(notices.includes('대화방 이름을 변경했습니다.'));

  // 2. Open inline delete confirm -> Escape cancels -> confirm deletes without window.confirm
  state.codex.threadMenu = { threadId: 't1', left: 10, top: 10 };
  const menu2 = renderThreadMenu(state.codex.threads[0]);
  menu2.byTestId('chat-thread-delete-open')[0].dispatch('click');
  assert.equal(state.codex.threadMenu.mode, 'delete');
  const confirmForm = renderThreadMenu(state.codex.threads[0]);
  confirmForm.dispatch('keydown', { key: 'Escape' });
  assert.equal(state.codex.threadMenu.mode, null, 'Escape returns to main menu');

  state.codex.threadMenu.mode = 'delete';
  const confirmForm2 = renderThreadMenu(state.codex.threads[0]);
  confirmForm2.byTestId('chat-thread-delete-go')[0].dispatch('click');
  assert.equal(confirmCalls, 0, 'window.confirm never called');
  assert.equal(state.codex.threads.length, 1);
  assert.equal(state.codex.threads[0].id, 't2');
  assert.ok(notices.includes('대화방을 삭제했습니다.'));

  // The composer names no run project while it is decided: this menu names it and opens the same panel, with the talk flag on or off. Only in the open conversation.
  const opened = [], shown = (codex, room) => {
    state.codex.threadMenu = { threadId: 't2', left: 10, top: 10 };
    Object.assign(state.codex, { hudView: 'conversation', activeThreadId: 't2', runProjectTalkUi: true }, codex);
    return runInNewContext(`${extractSection('  function buildRunProjectMenuItem(thread, bridge) {', '  // Taking an attachment off')}\n${renderMenuSrc}\nrenderThreadMenu;`, {
      el, codex: state.codex, state, codexBridge: bridge, codexThreadAgentProfile: () => ({ id: 'default', name: 'Codex', server: false }), codexAgentProfileChoices: () => [],
      codexProfileAvatar: () => null, spawnSettingsCard: () => {}, renderForkMenuItems: () => [], chatHeadUsageRing: () => null, codexSolePartner: () => false, ChatState: { chatThreadReadiness: () => ({}) },
      window: { setTimeout: fn => fn() }, chatRequestProjectSelection: () => ({ target: null, invalid: false, display: null }), chatRoomProjectState: () => room, openChatRequestProjectPanel: id => opened.push(id),
    })(state.codex.threads[0]).byTestId('chat-thread-project')[0];
  };
  const decided = { status: 'ready', value: { status: 'connected', source: 'board', project: { title: '하늘 납품', displayPath: '/\x55sers/example/하늘 납품' } } };
  const item = shown({}, decided);
  assert.equal(item.textContent, '실행 프로젝트 · 하늘 납품');
  item.dispatch('click');
  assert.deepEqual(opened, ['t2']);
  assert.equal(state.codex.threadMenu, null);
  assert.equal(shown({}, { status: 'ready', value: { status: 'none', source: null, project: null } }).textContent, '실행 프로젝트');
  assert.equal(shown({ runProjectTalkUi: false }, decided).textContent, '실행 프로젝트 · 하늘 납품');
  assert.equal(shown({ activeThreadId: 't9' }, decided), undefined);
  state.codex.runProjectTalkUi = false;

  // 3. Last remaining thread disables delete button cleanly
  state.codex.threadMenu = { threadId: 't2', left: 10, top: 10 };
  const lastMenu = renderThreadMenu(state.codex.threads[0]);
  assert.equal(lastMenu.byTestId('chat-thread-delete-open')[0].disabled, true);
});

test('Browser account menu uses inline confirm instead of window.confirm and restores list on Escape', () => {
  const { doc, el } = miniDOM();
  let confirmCalls = 0;
  const switched = [];
  const brw02 = extractSection('  // BRW-02: per-card account context and the remembered', '  function browserCookieImportSourceAllowed(');
  const KEY7 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const SCOPE = '11111111-2222-4333-8444-555555555555';
  const identityService = {
    getPublicIdentities: () => [{ userContextId: 7, public: true, name: '업무' }],
    create() {},
  };
  const card = {
    id: 'egd-browser-card-1',
    style: {},
    dataset: {},
    _xulBrowser: {
      getAttribute: () => null,
      browsingContext: { originAttributes: { userContextId: 0 }, currentWindowGlobal: { hasBeforeUnload: false, hasUserInteraction: false } },
    },
    _browserState: { uri: 'https://mail.example.com/inbox' },
  };
  const anchor = el('button', { type: 'button' }, '계정');
  doc.body.appendChild(anchor);
  anchor.getBoundingClientRect = () => ({ left: 10, top: 10, right: 80, bottom: 36, width: 70, height: 26 });

  const ctx = {
    console, Object, Array, Map, Set, JSON, String, Math, Error, Number,
    document: doc,
    el,
    ChromeUtils: {
      importESModule: uri => uri.endsWith('EGDeskBrowserAccountContext.sys.mjs') ? AccountContext : Identity,
    },
    servicesRef: () => ({
      prefs: { getStringPref: () => '', setStringPref() {}, getBoolPref: () => true },
      eTLD: { getBaseDomainFromHost: host => host.split('.').slice(-2).join('.') },
    }),
    browserIdentityModule: () => ({
      ...Identity,
      resolveContextualIdentityService: () => identityService,
      createBrowserIdentityAdapter: () => Identity.createBrowserIdentityAdapter({ identityService, services: { prefs: { getBoolPref: () => true } } }),
    }),
    browserIdentityRegistry: () => ({ version: 1, profileScopeId: SCOPE, entries: { 7: KEY7 } }),
    browserIdentityUsable: () => true,
    registerImportedBrowserIdentity: () => ({ version: 1, userContextId: 7, profileScopeId: SCOPE, browserIdentityKey: KEY7, containerName: '업무' }),
    resolveFloatingMenuPlacement: () => ({ left: 10, top: 40 }),
    boardNotice() {},
    window: {
      confirm: () => { confirmCalls += 1; return false; },
      setTimeout() {},
      addEventListener() {},
      removeEventListener() {},
    },
    state: { boards: { projections: {} } },
    isCardFullscreen: () => false,
    exitCardFullscreen() {},
    persistentEntityGeometry: () => ({ x: 0, y: 0, width: 800, height: 600, zIndex: 5 }),
    spawnBrowserCard: (url, opts) => { switched.push({ url, opts }); return { id: 'egd-browser-card-2', style: {}, dataset: {} }; },
    remapRestoredBoardMember: () => true,
    bindViewToBoard() {},
    syncDeskWindowBoardMetadata() {},
    revokeBrowserToolGrants() {},
    closeCanvasCard: () => true,
    markAgendaDirty() {},
    setActiveEntity() {},
  };
  runInNewContext(`${brw02}\nglobalThis.openBrowserAccountMenu = openBrowserAccountMenu;`, ctx);
  const panel = ctx.openBrowserAccountMenu(card, anchor);
  const workOption = panel.byTestId('browser-account-option').find(n => n.dataset.userContextId === '7');
  assert.ok(workOption);
  workOption.dispatch('click');
  assert.equal(confirmCalls, 0, 'window.confirm not called on menu pick');
  assert.equal(panel.byTestId('browser-account-confirm').length, 1, 'inline confirm rendered');
  // Escape returns to main list without closing menu
  panel.dispatch('keydown', { key: 'Escape' });
  assert.equal(panel.byTestId('browser-account-confirm').length, 0);
  assert.ok(panel.byTestId('browser-account-option').length >= 2);
  // Pick again and confirm
  panel.byTestId('browser-account-option').find(n => n.dataset.userContextId === '7').dispatch('click');
  panel.byTestId('browser-account-confirm-go')[0].dispatch('click');
  assert.equal(confirmCalls, 0, 'window.confirm never called on inline confirm');
  assert.equal(switched.length, 1);
});

test('Focus View enter/exit captures and restores keyboard focus cleanly', () => {
  const { doc, el } = miniDOM();
  const card = el('div', { id: 'card-1', class: 'egd-canvas-card' });
  const triggerBtn = el('button', { class: 'egd-card-fullscreen-btn' }, '크게 보기');
  card.appendChild(triggerBtn);
  doc.body.appendChild(card);
  triggerBtn.focus();

  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    cardFullscreen: null,
    cardFocusIntent: null,
    surface: { initialBrowserFocus: false },
    setCanvasViewportTarget() {},
  };
  const fnSrc = extractSection('  function enterCardFullscreen(card) {', '  function restoreHudAfterCardFullscreen(');
  const ctx = {
    document: doc,
    Element: triggerBtn.constructor,
    state,
    cardZ: 10,
    isCardFullscreen: c => state.cardFullscreen?.cardId === c?.id,
    getCardRect: () => ({ x: 10, y: 20, width: 600, height: 400 }),
    applyCardRect() {},
    setActiveEntity() {},
    setHudPresentationHidden() {},
    closeDeskMinimap() {},
    syncCardFullscreenLayout() {},
    syncViewportAgendaRail() {},
    restoreHudAfterCardFullscreen() {},
    toggleDeskMinimap() {},
    scheduleDeskSessionSave() {},
  };
  runInNewContext(`${fnSrc}\nglobalThis.api = { enterCardFullscreen, exitCardFullscreen };`, ctx);
  ctx.api.enterCardFullscreen(card);
  assert.equal(state.cardFullscreen.previousActiveElement, triggerBtn);
  doc.activeElement = doc.body;
  const focusBefore = triggerBtn.focused;
  ctx.api.exitCardFullscreen(card);
  assert.equal(triggerBtn.focused, focusBefore + 1, 'focus restored to previous active element');
  assert.equal(doc.activeElement, triggerBtn);
});

test('Ontology Map V2: selection clear button, Escape deselect with focus restore, empty-search reset, and boot auto-retry', async (t) => {
  const { doc, el } = miniDOM();
  const identity = el('div');
  const body = el('div', { class: 'egd-ontology-body' });
  const card = el('div', { id: 'egd-ontology-card-1', class: 'egd-ontology-card' }, body);
  doc.body.appendChild(card);
  const cleanups = [];

  const graph = {
    ...structuredClone(ONTO_SEED),
    mapV2: true,
    changeLog: [],
  };

  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const okRes = (payload) => ({
    ok: true,
    status: 200,
    json: async () => payload,
    headers: { get: (n) => (n.toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });
  let graphAttempts = 0;
  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  globalThis.document = doc;
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    graphAttempts += 1;
    if (graphAttempts === 1) throw new Error('ECONNREFUSED');
    return okRes(graph);
  };
  t.after(() => {
    cleanups.forEach(fn => fn());
    globalThis.fetch = origFetch;
    globalThis.document = origDoc;
  });

  const onto = createOntologyZone({
    ONTOLOGY_GRAPH_URL: '/ontology',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({
      root: card,
      slots: { identity, content: body },
      onResize() {},
      registerCleanup: fn => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      text: () => ({}),
      flashMs: () => 60,
      mapV2Module: () => OntologyMapV2,
      designOn: () => true,
    },
  });

  onto.spawnOntologyMapCard();
  // First fetch fails transiently (bridge warming up) -> error notice appears, then auto-retry recovers automatically!
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(graphAttempts, 1);
  assert.ok(body.querySelector('.egd-ontology-error'), 'transient error notice shown initially');
  await new Promise(resolve => setTimeout(resolve, 900));
  assert.equal(graphAttempts, 2, 'boot auto-retry triggered after transient failure');
  assert.equal(body.querySelector('.egd-ontology-error'), null, 'error notice cleared after auto-retry succeeded');

  const stage = body.querySelector('.egd-ontology-stage') || body;

  // 1. Select a subject/item -> evidence panel shows clear button -> Escape deselects & restores focus
  const itemBtn = stage.byTestId('ontology-map-v2-part')[0] || stage.byTestId('ontology-map-v2-snapshot-btn')[0] || stage.byTestId('ontology-map-v2-subject-head')[0];
  assert.ok(itemBtn);
  itemBtn.dispatch('click');
  assert.equal(stage.byTestId('ontology-map-v2-evidence-clear').length, 1);
  assert.equal(itemBtn.getAttribute('aria-pressed'), 'true');
  const mapRoot = stage.byTestId('ontology-map-v2')[0];
  const focusBefore = itemBtn.focused;
  mapRoot.dispatch('keydown', { key: 'Escape' });
  assert.equal(stage.byTestId('ontology-map-v2-evidence-clear').length, 0);
  assert.equal(stage.byTestId('ontology-map-v2-evidence-empty').length, 1);
  assert.equal(itemBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(itemBtn.focused, focusBefore + 1, 'Escape returns focus to selected item button');

  // 2. Click clear button directly -> also deselects
  itemBtn.dispatch('click');
  stage.byTestId('ontology-map-v2-evidence-clear')[0].dispatch('click');
  assert.equal(stage.byTestId('ontology-map-v2-evidence-empty').length, 1);

  // 3. Search with no match -> shows empty search state with one-click reset button
  const searchInput = stage.byTestId('ontology-map-v2-search')[0];
  searchInput.value = '존재하지않는주체';
  searchInput.dispatch('input', { target: searchInput });
  assert.equal(stage.byTestId('ontology-map-v2-search-empty').length, 1);
  const clearSearchBtn = stage.byTestId('ontology-map-v2-search-clear')[0];
  assert.ok(clearSearchBtn);
  clearSearchBtn.dispatch('click');
  assert.equal(stage.byTestId('ontology-map-v2-search-empty').length, 0);
  assert.ok(stage.byTestId('ontology-map-v2-subject-card').length >= 1);
});

test('startBoardDraw shows visible armed status banner and cancels cleanly via button or Escape', () => {
  const { doc, el } = miniDOM();
  const drawSrc = extractSection('  let boardDrawSession = null;', '  function boardDrawBegins(');
  const keyListeners = [];
  const ctx = {
    document: doc,
    el,
    closeAgendaSwitcher() {},
    window: {
      addEventListener: (type, fn) => { if (type === 'keydown') keyListeners.push(fn); },
      removeEventListener: (type, fn) => {
        if (type === 'keydown') {
          const idx = keyListeners.indexOf(fn);
          if (idx >= 0) keyListeners.splice(idx, 1);
        }
      },
    },
  };
  runInNewContext(`${drawSrc}\nglobalThis.api = { startBoardDraw, boardDrawEnd };`, ctx);
  ctx.api.startBoardDraw();
  assert.equal(doc.documentElement.dataset.egdBoardDraw, 'armed');
  const banner = doc.getElementById('egd-board-draw-banner');
  assert.ok(banner, 'visible armed banner mounted');
  assert.ok(Number(banner.style.zIndex) >= 100002, 'banner z-index clears canvas viewport (30000) and desk rail (100001)');
  assert.match(banner.textContent, /드래그해 새 보드 영역/);
  banner.byTestId('board-draw-cancel')[0].dispatch('click');
  assert.equal(doc.getElementById('egd-board-draw-banner'), null, 'cancel button dismisses banner');
  assert.equal(doc.documentElement.dataset.egdBoardDraw, undefined);

  // Re-arm and cancel via Escape
  ctx.api.startBoardDraw();
  assert.ok(doc.getElementById('egd-board-draw-banner'));
  let prevented = false;
  keyListeners[0]?.({ key: 'Escape', isComposing: false, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(doc.getElementById('egd-board-draw-banner'), null, 'Escape dismisses banner');
});

test('Proximate clipboard feedback and default Board Switcher focus/outside-handler safety', () => {
  // Verify Browser More menu URL copy notifies user
  assert.match(surfaceSource, /item\('URL 복사', browserState\.uri, \(\) => \{\s*const ok = copyTextToClipboard\(browserState\.uri\);\s*if \(ok && typeof boardDoneNotice === 'function'\) boardDoneNotice\('URL을 복사했습니다\.'\);/);
  // Verify Chat auth device code copy gives button + notice feedback
  assert.match(surfaceSource, /testid: 'chat-auth-code-copy'[\s\S]{0,400}btn\.textContent = ok \? '복사했습니다' : '복사 실패'/);
  // Verify Board Switcher restores focus when W16/W18 flags are off and guards default outsideHandler
  const closeSwitcher = extractSection('  function closeAgendaSwitcher(', '  function showAgendaTransitionGuard(');
  assert.match(closeSwitcher, /if \(restoreFocus && !\(typeof boardSwitcherCalmOn === 'function' && boardSwitcherCalmOn\(\)\)/);
  const toggleSwitcher = extractSection('  function toggleAgendaSwitcher(', '  function markAgendaDirty(');
  assert.match(toggleSwitcher, /if \(panel\.isConnected && panel\._outsideHandler === outsideHandler\) window\.addEventListener\('mousedown', outsideHandler, true\);/);
});

test('Wave 2: duplicate Board/보드 thread titles collapse cleanly while preserving valid single-word titles', () => {
  assert.equal(BoardThread.cleanDuplicateBoardThreadTitle('물류 Board Board 대화'), '물류 보드 대화');
  assert.equal(BoardThread.cleanDuplicateBoardThreadTitle('물류 보드 보드 대화'), '물류 보드 대화');
  assert.equal(BoardThread.cleanDuplicateBoardThreadTitle('물류 Board 보드 대화'), '물류 보드 대화');
  assert.equal(BoardThread.cleanDuplicateBoardThreadTitle('물류 Board 대화'), '물류 Board 대화');
  assert.equal(BoardThread.cleanDuplicateBoardThreadTitle('물류 보드 대화'), '물류 보드 대화');
  assert.equal(BoardThread.BOARD_BIND_TEXT.newThreadTitle('물류 Board Board'), '물류 보드 대화');
  assert.equal(BoardThread.BOARD_BIND_TEXT.newThreadTitle('물류 Board'), '물류 Board 대화');
  assert.equal(BoardThread.BOARD_BIND_TEXT.newThreadTitle('물류'), '물류 보드 대화');
});

test('Wave 2: 20% zoom landmarks avoid duplicate protected-page label and mid-sentence terminal restore truncation', () => {
  const { el } = miniDOM();
  // Terminal restore landmark condenses the long two-sentence terminal-ended reason to concise restorePending
  const termRestore = SurfaceState.buildCardLandmarkModel({
    kind: 'restore',
    isRestore: true,
    title: '터미널',
    restoreReason: '이전 터미널 연결은 이어지지 않았습니다. 이전 명령은 다시 실행하지 않습니다.',
  });
  assert.equal(termRestore.statusLine, SurfaceState.ZOOM_LANDMARK_TEXT.restorePending);
  assert.equal(termRestore.statusLine, '다시 연결 필요');
  // Short custom restore reasons stay intact
  const customRestore = SurfaceState.buildCardLandmarkModel({
    kind: 'restore',
    isRestore: true,
    title: '파일',
    restoreReason: '다시 확인한 뒤 열 수 있습니다.',
  });
  assert.equal(customRestore.statusLine, '다시 확인한 뒤 열 수 있습니다.');

  // Protected browser landmark without visible host avoids duplicating '보호된 페이지' in body
  const renderSrc = extractSection('  function zoomLandmarksRenderBody(', '  function zoomLandmarksBuildShell(');
  const renderBody = runInNewContext(`${renderSrc}\nzoomLandmarksRenderBody;`, {
    el,
    deskIcon: name => el('span', { class: `icon-${name}` }),
  });
  const hiddenHostModel = SurfaceState.buildCardLandmarkModel({
    kind: 'browser',
    sensitive: true,
    protectedReason: 'auth-card',
    host: 'accounts.google.com',
  });
  assert.equal(hiddenHostModel.title, SurfaceState.ZOOM_LANDMARK_TEXT.sensitiveProtected);
  const bodyNoDup = renderBody(hiddenHostModel, 'outline');
  assert.ok(bodyNoDup.matches('[data-testid="landmark-browser-protected"]'));
  assert.equal(bodyNoDup.querySelector('.egd-landmark-shield-text'), null, 'no duplicate protected label when header already shows it');

  // Protected browser landmark WITH visible host still shows the shield badge in body
  const visibleHostModel = SurfaceState.buildCardLandmarkModel({
    kind: 'browser',
    sensitive: true,
    protectedReason: 'sensitive-url',
    host: 'accounts.google.com',
  });
  assert.equal(visibleHostModel.title, 'accounts.google.com');
  const bodyWithBadge = renderBody(visibleHostModel, 'outline');
  assert.equal(bodyWithBadge.querySelector('.egd-landmark-shield-text')?.textContent, SurfaceState.ZOOM_LANDMARK_TEXT.sensitiveProtected);
});

test('Wave 2: Memo card supports Enter-to-ask and Cmd/Ctrl+S immediate save with IME guard', () => {
  const memoSection = extractSection('    const textarea = el(\'textarea\', {', '    const askRow = el(\'div\', { class: \'egd-memo-ask\'');
  assert.match(memoSection, /\(ev\.metaKey \|\| ev\.ctrlKey\) && ev\.key\?\.toLowerCase\?\.\(\) === 's' && !ev\.isComposing/);
  assert.match(memoSection, /persistDeskSession\(\{ reason: 'explicit' \}\)/);
  assert.doesNotMatch(memoSection, /boardDoneNotice/);
  assert.match(memoSection, /testid: 'memo-ask-question'[\s\S]{0,600}ev\.key !== 'Enter' \|\| ev\.isComposing[\s\S]{0,600}askButton\.click\(\)/);
});

function railSearchFixture(keycast) {
  const { doc, el } = miniDOM();
  const prevBtn = el('button', { type: 'button', id: 'prev-work' }, '작업 버튼');
  const searchInput = el('input', { type: 'search', class: 'egd-rail-search-input' });
  const searchBox = el('div', { class: 'egd-rail-search' }, searchInput);
  doc.body.append(prevBtn, searchBox);
  prevBtn.focus();

  const state = { railSearch: { query: '', open: false, activeIndex: 0, scope: 'all', previousFocus: null } };
  const executed = [];
  const winListeners = {};
  const rsSrc = [
    extractSection('  function closeRailSearchPanel(', '  function executeRailSearchResult('),
    extractSection('  function openRailSearchPanel()', '  function setRailSearchQuery('),
    extractSection('  function handleRailSearchKeydown(', '  function closeAgendaSwitcher('),
  ].join('\n');

  const ctx = {
    document: doc,
    Element: prevBtn.constructor,
    el,
    state,
    ...(keycast ? { InputKeycast: keycast } : {}),
    RailSearchView,
    window: {
      addEventListener: (type, fn) => { (winListeners[type] ||= []).push(fn); },
      removeEventListener: (type, fn) => { if (winListeners[type]) winListeners[type] = winListeners[type].filter(cb => cb !== fn); },
    },
    setTimeout: fn => fn(),
    renderRailSearchPanel() {},
    updateRailSearchPanelPlacement() {},
    railSearchQuery: v => String(v || '').trim(),
    buildRailSearchResults: () => [{ key: 'board:1', type: 'board' }, { key: 'board:2', type: 'board' }],
    executeRailSearchResult: r => { executed.push(r.key); return true; },
    railSearchBrowserUrl: q => `https://${q}`,
    browserSourceRef: uri => ({ uri }),
    focusOpenSourceCard: () => null,
    setRailSearchScope() {},
  };
  runInNewContext(`${rsSrc}\nglobalThis.api = { closeRailSearchPanel, openRailSearchPanel, handleRailSearchKeydown, installRailSearchShortcut };`, ctx);

  ctx.api.installRailSearchShortcut();
  return { doc, el, state, prevBtn, searchInput, executed, ctx, winListeners, keydown: winListeners.keydown[0] };
}

// Exercise each listener independently: window capture normally hides both local paths.
for (const route of ['capture', 'panel', 'input', 'closed input']) {
  test(`rail search ${route}: only a fresh Escape may close, clear or move focus`, () => {
    const { doc, el, state, prevBtn, searchInput, executed, ctx, winListeners, keydown } = railSearchFixture();
    keydown({ key: 'k', ctrlKey: true, target: prevBtn, preventDefault() {}, stopPropagation() {} });
    const panel = doc.getElementById('egd-rail-search-results');
    assert.ok(panel && state.railSearch.open && winListeners.keydown.includes(panel._escapeHandler));
    const row = el('button');
    panel.appendChild(row);
    if (route === 'panel') row.focus();
    const open = route !== 'closed input';
    if (!open) ctx.api.closeRailSearchPanel({ restoreFocus: false });
    const query = '한글 검색';
    state.railSearch.query = searchInput.value = query;
    const active = doc.activeElement;
    const focusCounts = () => [prevBtn.focused, searchInput.focused, row.focused];
    const before = focusCounts();
    const press = flags => {
      const calls = [];
      const ev = { key: 'Escape', target: active, ...flags,
        preventDefault() { calls.push('prevent'); this.defaultPrevented = true; },
        stopPropagation() { calls.push('stop'); this.stopped = true; } };
      if (route === 'capture') panel._escapeHandler(ev);
      else if (route === 'panel') row.dispatch('keydown', ev);
      else ctx.api.handleRailSearchKeydown(ev, searchInput);
      return calls;
    };
    for (const flags of [{ which: 229 }, { keyCode: 229 }, { isComposing: true }, { repeat: true }, { defaultPrevented: true }]) {
      assert.deepEqual(press(flags), [], JSON.stringify(flags));
      assert.equal(state.railSearch.open, open);
      assert.equal(doc.getElementById('egd-rail-search-results'), open ? panel : null);
      assert.equal(state.railSearch.previousFocus, prevBtn);
      assert.equal(doc.activeElement, active);
      assert.deepEqual(focusCounts(), before);
      assert.deepEqual([state.railSearch.query, searchInput.value, executed], [query, query, []]);
    }
    assert.deepEqual(press({}), ['prevent', 'stop']);
    assert.equal(state.railSearch.open, false);
    assert.equal(doc.getElementById('egd-rail-search-results'), null);
    assert.equal(winListeners.keydown.length, 1);
    assert.equal(doc.activeElement, route === 'capture' || !open ? prevBtn : searchInput);
    assert.deepEqual([state.railSearch.query, searchInput.value, executed], route === 'capture' || !open ? ['', '', []] : [query, query, []]);
  });
}

test('Cmd/Ctrl+K bounds repeated host checks across assigned slots, retaining the last sensitive branch', () => {
  const { doc, keydown, state, searchInput, ctx } = railSearchFixture(InputKeycast);
  let reads = 0, consumed = 0;
  const node = tagName => ({ tagName, nodeType: 1, getAttribute() { reads++; return null; } });
  const field = node('TEXTAREA');
  const path = [field];
  let child = field, lastSlot;
  for (let i = 0; i < 204; i++) {
    const host = node('SECTION'), slot = node('SLOT');
    child.parentElement = host;
    child.assignedSlot = slot;
    slot.parentNode = host.shadowRoot = { nodeType: 11, host, activeElement: null };
    path.push(slot, slot.parentNode, host);
    child = host;
    lastSlot = slot;
  }
  for (let i = 0; i < 407; i++) path.push(child = child.parentElement = node('DIV'));
  path.push(child = child.parentElement = node('BODY'));
  path.push(child = child.parentElement = node('HTML'));
  path.push(child.parentNode = { nodeType: 9 }, ctx.window);
  assert.equal(path.length, 1024);
  doc.activeElement = field;
  const event = { key: 'k', metaKey: true, target: field, composedPath: () => path,
    preventDefault() { consumed++; }, stopPropagation() { consumed++; } };
  lastSlot.dataset = { codexRole: 'auth' };
  keydown(event);
  assert.deepEqual([consumed, searchInput.focused, state.railSearch.open], [0, 0, false]);
  delete lastSlot.dataset;
  // Only the shared classifier normalizes the raw property when the attribute is absent.
  const late = { ...node('INPUT'), type: 'PASSWORD' };
  keydown({ ...event, composedPath: () => [field, lastSlot, late] });
  assert.deepEqual([consumed, searchInput.focused, state.railSearch.open], [0, 0, false]);
  reads = 0;
  keydown(event);
  assert.deepEqual([consumed, state.railSearch.open], [2, true]);
  assert.ok(reads <= 16 * path.length, `excessive slotted attribute reads: ${reads}`);
});

test('Cmd/Ctrl+K still consults later targets with only the single-target classifier available', () => {
  const late = { nodeType: 1 };
  const { keydown, state } = railSearchFixture({ classifyKeycastTarget: node => node === late ? 'sensitive' : 'none' });
  keydown({ key: 'k', ctrlKey: true, composedPath: () => [{ nodeType: 1 }, late],
    preventDefault: assert.fail, stopPropagation: assert.fail });
  assert.equal(state.railSearch.open, false);
});

for (const keycast of [undefined, InputKeycast]) {
  const mode = keycast ? 'with target classifier' : 'without target classifier';
  test(`Cmd/Ctrl+K leaves every exposed sensitive target untouched ${mode}`, () => {
    const { doc, el, state, prevBtn, searchInput, keydown } = railSearchFixture(keycast);
    const host = el('div'), password = el('input', { type: 'password' });
    const shadow = el('div'), inner = el('div');
    shadow.shadowRoot = { activeElement: inner };
    inner.shadowRoot = { activeElement: password };
    const marked = el('span');
    el('div', { 'data-egd-sensitive-input': 'true' }, marked);
    const otp = el('input', { autocomplete: 'one-time-code' });
    otp.nodeType = 1;
    const cases = [
      ['original', { originalTarget: password }],
      ['explicit', { explicitOriginalTarget: password }],
      ['path after host', { composedPath: () => [host, password] }],
      ['target', { target: password }],
      ['current focus', {}, password],
      ['open shadow focus', {}, shadow],
      ['open shadow on original', { originalTarget: shadow }],
      ['open shadow on path', { composedPath: () => [host, shadow] }],
      ['text parent', { explicitOriginalTarget: { nodeType: 3, parentNode: marked } }],
      ['auth ancestor', { target: el('div', { 'data-codex-role': 'auth' }) }],
      ['editable hint', { explicitOriginalTarget: otp }],
      ['unreadable entry before password', { composedPath: () => [{ get nodeType() { throw Error('unavailable'); } }, password] }],
      ['inaccessible path', { composedPath() { throw Error('unavailable'); }, target: password }],
    ];
    if (keycast) cases.push(['classifier hint', { explicitOriginalTarget: el('input', { placeholder: '비밀번호' }) }]);
    let effects = 0;
    searchInput.select = () => { effects++; };
    for (const [label, props, active = prevBtn] of cases) {
      active.focus();
      keydown({ key: 'k', metaKey: true, originalTarget: host, target: host, ...props,
        preventDefault() { effects++; }, stopPropagation() { effects++; } });
      assert.deepEqual([effects, searchInput.focused, state.railSearch.open, state.railSearch.previousFocus === null,
        doc.getElementById('egd-rail-search-results') === null, doc.activeElement === active], [0, 0, false, true, true, true], label);
    }
  });

  test(`Cmd/Ctrl+K checks deep ancestors and open shadow focus independently ${mode}`, () => {
    const { doc, searchInput, state, keydown } = railSearchFixture(keycast);
    const leaf = { nodeType: 1, tagName: 'SPAN' };
    const path = [leaf];
    for (let i = 1; i <= 256; i++) path.push(path.at(-1).parentElement = { nodeType: 1, tagName: 'DIV' });
    doc.activeElement = leaf;
    const blocked = (composedPath = () => [leaf]) => {
      keydown({ key: 'k', metaKey: true, originalTarget: leaf, composedPath, preventDefault: assert.fail, stopPropagation: assert.fail });
      assert.equal(doc.activeElement, leaf);
      assert.equal(searchInput.focused, 0);
      assert.equal(state.railSearch.open, false);
    };
    for (const depth of [32, 64, 256]) {
      path[depth].getAttribute = name => name === 'data-egd-sensitive-input' ? 'true' : null;
      blocked();
      delete path[depth].getAttribute;
    }
    // A path entry already visited as an ancestor still has its own focus edge.
    let host = path[80];
    for (let i = 0; i < 256; i++) host = (host.shadowRoot = { activeElement: {} }).activeElement;
    host.type = 'password';
    blocked(() => path);
    delete host.type;
    host.shadowRoot = { activeElement: path[80] };
    blocked(() => path);
    delete path[80].shadowRoot;
    path.at(-1).parentElement = leaf;
    blocked();
  });

  test(`Cmd/Ctrl+K handles private hints without blocking the usage search field ${mode}`, () => {
    const { el, keydown, state } = railSearchFixture(keycast);
    const field = el('input', { placeholder: '토큰 사용량 검색' });
    field.nodeType = 1;
    for (const attrs of [{ ariaLabel: '비밀번호' }, { placeholder: 'API 키' }, { name: 'access_token' }, { dataset: { codexRole: 'auth' } }]) {
      keydown({ key: 'k', ctrlKey: true, target: { nodeType: 1, tagName: 'INPUT', ...attrs },
        preventDefault: assert.fail, stopPropagation: assert.fail });
    }
    keydown({ key: 'k', ctrlKey: true, target: field, preventDefault() {}, stopPropagation() {} });
    assert.equal(state.railSearch.open, true);
  });

  test(`Cmd/Ctrl+K distinguishes repeated path entries from a new focus beyond the node limit ${mode}`, () => {
    const { doc, prevBtn, keydown, state } = railSearchFixture(keycast);
    const leaf = { nodeType: 1, tagName: 'SPAN' };
    let top = leaf;
    for (let i = 1; i < 1024; i++) top = top.parentElement = { nodeType: 1, tagName: 'DIV' };
    let consumed = 0;
    const event = { key: 'k', ctrlKey: true, target: leaf, composedPath: () => Array(1024).fill(leaf),
      preventDefault() { consumed++; }, stopPropagation() { consumed++; } };
    keydown(event); // The focused button is another node, outside the chain.
    assert.equal(doc.activeElement, prevBtn);
    doc.activeElement = leaf;
    keydown({ ...event, composedPath: () => Array(1025).fill(leaf) });
    assert.equal(consumed, 0);
    keydown(event);
    assert.equal(consumed, 2);
    assert.equal(state.railSearch.open, true);
  });

  test(`Cmd/Ctrl+K does not repeatedly classify a shared deep path ${mode}`, () => {
    const { doc, keydown, state } = railSearchFixture(keycast);
    let reads = 0, consumed = 0;
    const element = () => ({ nodeType: 1, tagName: 'DIV', getAttribute() { reads++; return null; } });
    const path = [element()];
    while (path.length < 256) path.push(path.at(-1).parentElement = element());
    doc.activeElement = path[0];
    const event = { key: 'k', ctrlKey: true, target: path[0], originalTarget: path[0], composedPath: () => path,
      preventDefault() { consumed++; }, stopPropagation() { consumed++; } };
    for (const other of [{ key: 'q' }, { ctrlKey: false }, { isComposing: true }, { keyCode: 229 }, { which: 229 }]) {
      keydown({ ...event, ...other });
    }
    assert.deepEqual([reads, consumed], [0, 0]);
    keydown(event);
    assert.equal(state.railSearch.open, true);
    assert.equal(consumed, 2);
    assert.ok(reads <= 16 * path.length, `excessive attribute reads: ${reads}`);
  });

  test(`Cmd/Ctrl+K ignores composition before consuming keys or selecting text ${mode}`, () => {
    const { doc, state, prevBtn, searchInput, keydown } = railSearchFixture(keycast);
    let effects = 0;
    searchInput.select = () => { effects++; };
    for (const marker of [{ isComposing: true }, { keyCode: 229 }, { which: 229 }]) {
      keydown({ key: 'K', ctrlKey: true, ...marker, preventDefault() { effects++; }, stopPropagation() { effects++; } });
      assert.deepEqual([effects, searchInput.focused, state.railSearch.open, state.railSearch.previousFocus === null,
        doc.getElementById('egd-rail-search-results') === null, doc.activeElement === prevBtn], [0, 0, false, true, true, true]);
    }
  });

  test(`Cmd/Ctrl+K on ordinary input opens once, re-enters and restores focus ${mode}`, () => {
    const { doc, el, state, searchInput, ctx, winListeners, keydown } = railSearchFixture(keycast);
    const field = el('input', { type: 'text' });
    doc.body.append(field);
    field.focus();
    // miniDOM.closest only understands one selector; the real field matches the first alternative.
    const closest = searchInput.closest.bind(searchInput);
    searchInput.closest = selector => closest(selector.split(',')[0]);
    let prevented = 0, stopped = 0, selections = 0;
    searchInput.select = () => { selections++; };
    const press = props => keydown({ key: 'k', target: doc.activeElement, ...props,
      preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
    press({ ctrlKey: true });
    const panel = doc.getElementById('egd-rail-search-results');
    assert.ok(panel && state.railSearch.open);
    assert.equal(doc.activeElement, searchInput);
    press({ metaKey: true, originalTarget: field, isComposing: true });
    press({ ctrlKey: true, originalTarget: field, explicitOriginalTarget: el('input', { type: 'password' }) });
    assert.deepEqual([prevented, stopped, selections], [1, 1, 1]);
    press({ metaKey: true });
    assert.deepEqual([prevented, stopped, selections], [2, 2, 2]);
    assert.equal(state.railSearch.previousFocus, field);
    assert.equal(doc.getElementById('egd-rail-search-results'), panel);
    assert.equal(winListeners.keydown.length, 2, 'shortcut and open panel Escape only');
    ctx.api.handleRailSearchKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} }, searchInput);
    assert.equal(doc.activeElement, field);
    assert.equal(state.railSearch.open, false);
    assert.equal(winListeners.keydown.length, 1);
  });
}

test('Wave 3: Command Palette (Cmd+K) executes selected item on empty query, restores focus on Escape, and guards detached outside handler', () => {
  const { doc, state, prevBtn, searchInput, executed, ctx, keydown } = railSearchFixture();
  // 1. Cmd+K captures previousFocus and opens palette
  keydown({ metaKey: true, key: 'k', preventDefault() {}, stopPropagation() {} });
  assert.equal(state.railSearch.open, true);
  assert.equal(state.railSearch.previousFocus, prevBtn);
  assert.equal(doc.activeElement, searchInput);

  // 2. ArrowDown + Enter on empty query executes highlighted 2nd result!
  ctx.api.handleRailSearchKeydown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} }, searchInput);
  assert.equal(state.railSearch.activeIndex, 1);
  ctx.api.handleRailSearchKeydown({ key: 'Enter', preventDefault() {}, stopPropagation() {} }, searchInput);
  assert.deepEqual(executed, ['board:2'], 'Enter on open empty palette executes active item');

  // 3. Re-open via Cmd+K from prevBtn -> Escape restores focus back to prevBtn!
  prevBtn.focus();
  keydown({ metaKey: true, key: 'k', preventDefault() {}, stopPropagation() {} });
  const before = prevBtn.focused;
  ctx.api.handleRailSearchKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} }, searchInput);
  assert.equal(state.railSearch.open, false);
  assert.equal(prevBtn.focused, before + 1, 'Escape on empty Cmd+K restores focus to previous element');
  assert.equal(doc.activeElement, prevBtn);

  // 4. OpenRailSearchPanel default path guards disconnected panel
  assert.match(extractSection('  function openRailSearchPanel()', '  function setRailSearchQuery('),
    /setTimeout\(\(\) => \{ if \(panel\.isConnected\) window\.addEventListener\('mousedown', panel\._outsideHandler, true\); \}, 0\);/);
});

test('Wave 3: Browser URL bar guards Korean IME composition and returns focus to browser on Escape', () => {
  const urlBlock = extractSection("    urlInput.addEventListener('keydown', (ev) => {", "    urlInput.addEventListener('focus', () => {");
  assert.match(urlBlock, /if \(ev\.isComposing \|\| ev\.keyCode === 229\) return;/, 'IME composition guard runs before Enter/Escape');
  assert.match(urlBlock, /card\._xulBrowser\?\.focus\?\.\(\)/, 'Escape returns focus to browser element');
});

test('Wave 3: File Card tree supports Home/End keys and scriptPanel closes on Escape with focus restore', async (t) => {
  const { doc } = miniDOM();
  const service = {
    listDirectory: async () => ({
      entries: [
        { id: 'f1', name: 'a.js', kind: 'file' },
        { id: 'f2', name: 'b.js', kind: 'file' },
        { id: 'f3', name: 'c.js', kind: 'file' },
      ],
      nextCursor: null,
    }),
    search: async () => ({ matches: [], truncated: false }),
    readFile: async ({ fileId }) => ({ id: fileId, fileId, name: `${fileId}.js`, size: 1, sha256: 'a'.repeat(64), diskRevision: 'r0', kind: 'text', text: 'x' }),
    createDraft: async ({ fileId }) => ({ id: `d-${fileId}`, fileId, rootId: 'r1', name: `${fileId}.js`, head: 'h0', text: 'x', baseText: 'x', bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64), sourceRevision: 'r0' }),
    updateDraft: async () => ({}),
    saveDraft: async () => ({}),
    saveAs: async () => ({}),
    diffDraft: async () => ({ hunks: [] }),
  };
  const view = FileView.createEGDeskFileView({
    document: doc,
    service,
    parts: { diffView: null, runResult: null, changeReview: null },
    loadCodeEditor: () => null,
  });
  doc.body.appendChild(view.element);
  t.after(() => view.close());

  await view.openRoot({ rootId: 'r1', directoryId: 'dir-1', name: 'demo' });
  const items = view.element.querySelectorAll('[role="treeitem"]');
  assert.equal(items.length, 3);
  items[0].focus();
  items[0].dispatch('keydown', { key: 'End' });
  assert.equal(doc.activeElement, items[2], 'End focuses last visible treeitem');
  items[2].dispatch('keydown', { key: 'Home' });
  assert.equal(doc.activeElement, items[0], 'Home focuses first visible treeitem');

  // Verify Escape handler for scriptPanel exists in EGDeskFileView source
  const fvSrc = readFileSync(new URL('../overlay/resources/EGDeskFileView.sys.mjs', import.meta.url), 'utf8');
  assert.match(fvSrc, /event\.key === 'Escape' && !scriptPanel\.hidden && scriptPanel\.contains\(document\.activeElement\)[\s\S]{0,200}scriptSettingsButton/);

  // Wave 3b (#51 #1): opening a file marks its treeitem aria-selected/aria-current and clears siblings
  await view.openFile('f1');
  assert.equal(items[0].getAttribute('aria-selected'), 'true');
  assert.equal(items[0].getAttribute('aria-current'), 'true');
  assert.equal(items[1].getAttribute('aria-selected'), null);
  await view.openFile('f2');
  assert.equal(items[0].getAttribute('aria-selected'), null);
  assert.equal(items[0].getAttribute('aria-current'), null);
  assert.equal(items[1].getAttribute('aria-selected'), 'true');
  assert.equal(items[1].getAttribute('aria-current'), 'true');
});

test('Wave 3b (#51 #2): Cmd+K Command Palette and Board Switcher mutually close each other', () => {
  const openRailSrc = extractSection('  function openRailSearchPanel()', '  function setRailSearchQuery(');
  assert.match(openRailSrc, /if \(state\.agenda\?\.switcherOpen && typeof closeAgendaSwitcher === 'function'\) closeAgendaSwitcher\(\{ restoreFocus: false \}\);/);
  const toggleSwitcherSrc = extractSection('  function toggleAgendaSwitcher(', '  function markAgendaDirty(');
  assert.match(toggleSwitcherSrc, /if \(state\.railSearch\?\.open && typeof closeRailSearchPanel === 'function'\) closeRailSearchPanel\(\{ restoreFocus: false \}\);/);
});

test('Wave 4: Board History and Desk History guard concurrent load-more and stage Escape during confirm/busy', async () => {
  const { doc, el } = miniDOM();
  let revCalls = 0;
  let resolvePage = null;
  const bhSrc = extractSection('  const boardHistory = {', '  function boardHistoryListView(');
  const ctx = {
    document: doc,
    el,
    state: { boards: { projections: {} } },
    boardTitleFor: () => '테스트 보드',
    deskStoreSync: () => ({
      boardRevisions: () => {
        revCalls += 1;
        return new Promise(res => { resolvePage = res; });
      },
    }),
    renderBoardHistoryPanel(focusKey) { ctx.lastFocusKey = focusKey; },
    lastFocusKey: null,
  };
  runInNewContext(`${bhSrc}\nglobalThis.api = { boardHistory, openBoardHistoryPanel, closeBoardHistoryPanel, loadBoardHistory };`, ctx);

  // 1. Concurrent loadBoardHistory call while first is in flight is deduplicated
  const openPromise = ctx.api.openBoardHistoryPanel('b1');
  assert.equal(revCalls, 1);
  assert.equal(ctx.api.boardHistory.loading, true);
  await ctx.api.loadBoardHistory({ more: true });
  assert.equal(revCalls, 1, 'duplicate in-flight load-more prevented');
  resolvePage({ rows: [{ revision: 1 }], hasMore: true, nextBefore: 1 });
  const panel = await openPromise;
  assert.equal(ctx.api.boardHistory.loading, false);

  // 2. Escape while busy does not close panel
  ctx.api.boardHistory.busy = true;
  panel.dispatch('keydown', { key: 'Escape' });
  assert.ok(doc.getElementById('egd-board-history'), 'Escape ignored while busy');
  ctx.api.boardHistory.busy = false;

  // 3. Escape while confirming cancels confirm step without closing panel
  ctx.api.boardHistory.confirming = true;
  panel.dispatch('keydown', { key: 'Escape' });
  assert.equal(ctx.api.boardHistory.confirming, false);
  assert.equal(ctx.lastFocusKey, 'revert');
  assert.ok(doc.getElementById('egd-board-history'), 'panel remains open after cancelling confirm');

  // 4. Next Escape closes panel cleanly
  panel.dispatch('keydown', { key: 'Escape' });
  assert.equal(doc.getElementById('egd-board-history'), null, 'Escape closes panel when not confirming');

  // 5. Verify Desk History has matching busy/confirming Escape & loading guard
  const dhSrc = extractSection('  const deskHistory = {', '  // One row per saved point;');
  assert.match(dhSrc, /if \(deskHistory\.busy\) return;/);
  assert.match(dhSrc, /if \(deskHistory\.confirming\) \{ deskHistory\.confirming = false; renderDeskHistoryPanel\('restore'\); return; \}/);
  assert.match(dhSrc, /if \(deskHistory\.loading\) return;/);
});

test('Wave 4: Terminal runResultPanel closes on Escape and restores focus to runChip', () => {
  const termSrc = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceTerminal.mjs', import.meta.url), 'utf8');
  assert.match(termSrc, /runResultPanel\.addEventListener\('keydown', \(ev\) => \{\s*if \(ev\.key !== 'Escape' \|\| ev\.isComposing \|\| ev\.keyCode === 229 \|\| runResultPanel\.hidden\) return;[\s\S]{0,160}closeRunResult\(\{ restoreFocus: true \}\);/);
  assert.match(termSrc, /testid: 'terminal-run-result-close'[\s\S]{0,120}closeRunResult\(\{ restoreFocus: true \}\)/);
});

test('Wave 4b (#64): 사람과 공유 (#egd-joint-panel) closes on Escape, restores focus, and closes when other top-rail panels open', async () => {
  const { createUI } = await import('../overlay/resources/EGDeskJointBoardView.sys.mjs');
  const SurfaceKeys = await import('../overlay/resources/surface/EGDeskSurfaceKeys.mjs');
  const { doc, el } = miniDOM();
  doc.documentElement.append = (...nodes) => { for (const n of nodes) doc.documentElement.appendChild(n); };
  const switcherBtn = el('button', { class: 'egd-rail-switcher' }, '보드 목록');
  doc.documentElement.appendChild(switcherBtn);
  switcherBtn.focus();

  const unloadHandlers = [];
  const win = {
    fetch: async () => { throw new Error('offline'); },
    AbortSignal: { timeout: () => undefined },
    crypto: { randomUUID: () => 'uuid-1' },
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: (type, fn) => { if (type === 'unload') unloadHandlers.push(fn); },
  };
  let panelOpenEvents = 0;
  const ui = createUI({
    window: win,
    document: doc,
    el,
    notice() {},
    allProjections: () => [],
    byId: () => null,
    selected: () => null,
    select() {},
    onPanelOpen: () => { panelOpenEvents += 1; },
    dispose() {},
    removeProjection() {},
    reconcile() {},
    reveal() {},
    readLayout: () => ({}),
    writeLayout() {},
    geometry: () => ({ x: 0, y: 0, width: 300, height: 200, zIndex: 1 }),
    applyGeometry() {},
    open: () => false,
    refreshRegion() {},
    updateRows() {},
    memos: () => [],
    makeWindow() {},
  });

  // 1. Opening 사람과 공유 notifies host and moves focus into the dialog
  ui.panel('hub');
  assert.equal(panelOpenEvents, 1, 'host onPanelOpen notified when joint panel opens');
  const panel = doc.getElementById('egd-joint-panel');
  assert.ok(panel, '#egd-joint-panel rendered');
  assert.ok(panel.contains(doc.activeElement), 'focus moved inside #egd-joint-panel on open');

  // 2. IME composing and key repeat do NOT close the panel
  panel.dispatch('keydown', { key: 'Escape', isComposing: true });
  assert.ok(doc.getElementById('egd-joint-panel'), 'IME composing Escape ignored');
  panel.dispatch('keydown', { key: 'Escape', keyCode: 229 });
  assert.ok(doc.getElementById('egd-joint-panel'), 'keyCode 229 Escape ignored');
  panel.dispatch('keydown', { key: 'Escape', repeat: true });
  assert.ok(doc.getElementById('egd-joint-panel'), 'repeated Escape ignored');

  // 3. Normal Escape closes #egd-joint-panel and restores focus to opener
  const escEv = panel.dispatch('keydown', { key: 'Escape' });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(doc.getElementById('egd-joint-panel'), null, 'Escape dismissed #egd-joint-panel');
  assert.equal(doc.activeElement, switcherBtn, 'focus restored to opener on Escape');

  // 4. Programmatic closePanel({ restoreFocus: false }) closes without stealing focus
  ui.panel('hub');
  assert.ok(doc.getElementById('egd-joint-panel'));
  const otherTarget = el('button', { id: 'egd-recovery-open' }, '복구 기록');
  doc.documentElement.appendChild(otherTarget);
  otherTarget.focus();
  ui.closePanel({ restoreFocus: false });
  assert.equal(doc.getElementById('egd-joint-panel'), null);
  assert.equal(doc.activeElement, otherTarget, 'focus kept on newly opened surface');

  // 5. Escape layer registry & surface mutual-close wiring
  assert.deepEqual(SurfaceKeys.escapeLayerSpec('joint-panel'), { id: 'joint-panel', kind: 'panel', label: '사람과 공유' });
  assert.match(surfaceSource, /registerEscapeLayer\(\{\s*id: 'joint-panel', kind: 'panel',\s*isOpen: \(\) => !!byId\('egd-joint-panel'\), contains: within\('#egd-joint-panel'\),\s*dismiss: \(\) => forwardEscape\(byId\('egd-joint-panel'\)\),\s*\}\);/);
  const openDeskHistorySrc = extractSection('  async function openDeskHistoryPanel() {', '  async function requestDeskHistoryPage(');
  assert.match(openDeskHistorySrc, /closeJointPanelIfOpen\(\);/);
  const openBoardHistorySrc = extractSection('  async function openBoardHistoryPanel(boardId) {', '  async function loadBoardHistory(');
  assert.match(openBoardHistorySrc, /closeJointPanelIfOpen\(\);/);
  const openRailSrc = extractSection('  function openRailSearchPanel() {', '  function setRailSearchQuery(');
  assert.match(openRailSrc, /closeJointPanelIfOpen\(\);/);
  const toggleSwitcherSrc = extractSection('  function toggleAgendaSwitcher(', '  function markAgendaDirty(');
  assert.match(toggleSwitcherSrc, /closeJointPanelIfOpen\(\);/);

  unloadHandlers.forEach(fn => fn());
});

test('Wave 5 (#72): W11 Unified Debug Drawer and Recovery / Joint Share panels close each other cleanly', () => {
  const openDrawerSrc = extractSection('  function openUnifiedDebugDrawer(options = {}) {', '  function closeUnifiedDebugDrawer(');
  assert.match(openDrawerSrc, /if \(typeof closeJointPanelIfOpen === 'function'\) closeJointPanelIfOpen\(\);/);
  const recoveryEntrySrc = extractSection('  function openDeskRecoveryEntry() {', '  const deskHistory = {');
  assert.match(recoveryEntrySrc, /if \(typeof closeUnifiedDebugDrawer === 'function'\) closeUnifiedDebugDrawer\(\{ restoreFocus: false \}\);/);
  const openDeskHistorySrc = extractSection('  async function openDeskHistoryPanel() {', '  async function requestDeskHistoryPage(');
  assert.match(openDeskHistorySrc, /if \(typeof closeUnifiedDebugDrawer === 'function'\) closeUnifiedDebugDrawer\(\{ restoreFocus: false \}\);/);
});

test('Wave 5: EGDeskDownloads returns structured file-missing and failure statuses when target files vanish', async () => {
  const { openDownloadsAdapter } = await import('../overlay/resources/EGDeskDownloads.sys.mjs');
  const notFound = Object.assign(new Error('missing'), { name: 'NotFoundError' });
  let showErr = notFound;
  let launchErr = notFound;
  const dl = {
    guid: 'dl-1',
    stopped: true,
    succeeded: true,
    canceled: false,
    error: null,
    hasBlockedData: false,
    hasPartialData: false,
    currentBytes: 42,
    totalBytes: 42,
    hasProgress: true,
    progress: 100,
    target: { path: '/tmp/report.pdf' },
    source: { browsingContextId: 1 },
    async showContainingDirectory() { if (showErr) throw showErr; },
    async launch() { if (launchErr) throw launchErr; },
  };
  const views = new Set();
  const adapter = await openDownloadsAdapter({
    downloads: {
      ALL: 'ALL',
      async getList() {
        return {
          async addView(v) { views.add(v); v.onDownloadAdded(dl); },
          async removeView(v) { views.delete(v); },
        };
      },
    },
    ioUtils: {
      async stat(p) { return { type: 'regular', size: 42, lastModified: 1000, path: p }; },
    },
  });
  await adapter.start();
  const [item] = await adapter.list();
  assert.ok(item);
  assert.deepEqual(await adapter.show(item.id, { explicitUserRequest: true }), { status: 'file-missing' });
  assert.deepEqual(await adapter.open(item.id, { explicitUserRequest: true }), { status: 'file-missing' });
  showErr = new Error('permission denied');
  launchErr = new Error('blocked');
  assert.deepEqual(await adapter.show(item.id, { explicitUserRequest: true }), { status: 'show-failed' });
  assert.deepEqual(await adapter.open(item.id, { explicitUserRequest: true }), { status: 'launch-failed' });
  await adapter.stop();
});

test('Wave 5: Chat message menu offers proximate-feedback copy and long logs expose jump-to-bottom cue', () => {
  const menuSrc = extractSection('      const renderMessageMenu = (thread, message) =>', '      const messageMenuAvailable =');
  assert.match(menuSrc, /testid: 'chat-message-copy'/);
  assert.match(menuSrc, /const ok = copyPlainText\(message\.content\);/);
  assert.match(menuSrc, /ok \? '복사했습니다' : '복사하지 못했습니다'/);
  const msgBlock = extractSection('      const msgEl = body.querySelector(".egd-codex-messages");', "      const newTaskList = body.querySelector('[data-testid=\"chat-task-list\"]');");
  assert.match(msgBlock, /class: 'egd-codex-jump-bottom-dock', hidden: true/);
  assert.match(msgBlock, /testid: 'chat-jump-bottom'/);
  assert.match(msgBlock, /jumpDock\.hidden = !!newMessageNotice \|\| distance <= 160;/);
});

test('Wave 5: Settings Agent form & delete confirm support IME-safe Escape/Cmd+S and icon-only controls carry aria-labels', () => {
  const agentFormSrc = extractSection('    const renderAgentForm = () => {', '    const renderAgentsTab = () => {');
  assert.match(agentFormSrc, /if \(ev\.key === 'Enter' && !ev\.isComposing && ev\.keyCode !== 229\)/);
  assert.match(agentFormSrc, /if \(ev\.key === 'Escape' && !agents\.busy\) \{\s*ev\.preventDefault\(\);\s*ev\.stopPropagation\(\);\s*cancelAgentForm\(\);/);
  assert.match(agentFormSrc, /\(ev\.metaKey \|\| ev\.ctrlKey\) && !ev\.altKey && ev\.key\?\.toLowerCase\(\) === 's'/);
  const agentDetailSrc = extractSection('    const renderAgentDetail = () => {', '    const renderAgentModelEditor =');
  assert.match(agentDetailSrc, /testid: 'settings-agent-delete-confirm'[\s\S]{0,400}ev\.key !== 'Escape' \|\| ev\.isComposing \|\| ev\.keyCode === 229 \|\| agents\.busy/);
  // Icon-only controls & shortcut hints
  assert.match(surfaceSource, /region\.querySelector\('\.egd-board-region-menu-button'\)\?\.setAttribute\('aria-label', `\$\{projection\.title\} 보드 작업`\)/);
  assert.match(surfaceSource, /class: 'egd-rail-search-input',[\s\S]{0,160}title: '검색 또는 AI에게 요청 \(⌘K\)',[\s\S]{0,80}'aria-label': '검색 또는 AI에게 요청 \(⌘K\)'/);
  assert.match(surfaceSource, /class: 'egd-rail-search-clear',[\s\S]{0,120}'aria-label': '검색어 지우기'/);
  assert.match(surfaceSource, /class: 'egd-hud-close',[\s\S]{0,80}title: '닫기 \(Esc\)'/);
  assert.match(surfaceSource, /class: 'egd-rail-focus-view',[\s\S]{0,160}Esc로 종료/);
});

test('Wave 6: Memo close flushes pending draft before reopen snapshot and Bridge connect avoids doomed EventSource when offline', () => {
  // 1. Memo card defines _flushMemoDraft and closeCanvasCard flushes it before reopenKeep
  const memoSrc = extractSection('  function spawnMemoCard(options = {}) {', '  function spawnMemoFromDock(');
  assert.match(memoSrc, /root\._flushMemoDraft = \(\) => \{\s*if \(saveTimer\) \{ clearTimeout\(saveTimer\); saveTimer = 0; \}\s*try \{ stageText\(\); \} catch \{\}\s*\};/);
  assert.match(memoSrc, /shell\.registerCleanup\(\(\) => \{[\s\S]{0,200}root\._flushMemoDraft\?\.\(\);/);
  const closeSrc = extractSection('  function closeCanvasCard(', '  function installEmergencyStopShortcut() {');
  assert.match(closeSrc, /try \{ card\._flushMemoDraft\?\.\(\); \} catch \{\}\s*if \(card\._spawnBack/);

  // 2. Bridge connect() returns early after offline fallback failure (no doomed EventSource leak) and closes stale source
  const connectSrc = extractSection('    const connect = async () => {', '    const clearMemoManualSendNotice =');
  assert.match(connectSrc, /bridgeFailures: \(state\.codex\.bridgeFailures \|\| 0\) \+ 1,[\s\S]{0,140}scheduleReconnect\(\);\s*return;/);
  assert.match(connectSrc, /if \(source\) \{\s*try \{ source\.close\(\); \} catch \{\}\s*source = null;\s*\}/);

  // 3. Bridge scheduleReconnect uses bounded exponential backoff (1.2s -> 2.4s -> 4.8s -> 8s cap)
  const reconnectSrc = extractSection('    const scheduleReconnect = () => {', '    // SSE engine.status replaces');
  assert.match(reconnectSrc, /const delay = failures <= 1 \? 1200 : Math\.min\(8000, 1200 \* Math\.pow\(2, Math\.min\(3, failures - 1\)\)\);/);

  // 4. Zero interactive native confirm/alert/prompt calls remain in overlay (only guarded programmatic fallbacks)
  const nativeDialogs = [...surfaceSource.matchAll(/window\.(confirm|alert|prompt)\(/g)];
  assert.equal(nativeDialogs.length, 4, 'only the 4 guarded programmatic backward-compat fallbacks remain');
  assert.match(surfaceSource, /providedTitle !== null \? providedTitle : \(window\.prompt\(/);
  assert.match(surfaceSource, /const shouldDelete = confirmed \|\| window\.confirm\(/);
  assert.match(surfaceSource, /if \(!confirmed && action === 'delete' && !window\.confirm\(/);
  assert.match(surfaceSource, /if \(plan\.action === 'confirm' && !confirmed && !window\.confirm\(/);
});

test('Wave 7: Korean IME (isComposing / keyCode 229) guards all text-input Enter & Escape submit/cancel handlers', async () => {
  // 1. Live behavior check on EGDeskContextSuggestSettings never-suggest input
  const ContextSuggest = await import('../overlay/resources/EGDeskContextSuggestSettings.sys.mjs');
  const { doc } = miniDOM();
  let added = 0;
  const sec = ContextSuggest.renderContextSuggestSettings({
    document: doc,
    view: { status: 'ready', value: { mode: 'auto', neverSuggest: [] } },
    onAdd: () => { added += 1; },
  });
  const nsInput = sec.querySelector('[data-testid="settings-never-suggest-input"]') || sec.all('input')[0];
  assert.ok(nsInput, 'never-suggest input rendered');
  nsInput.value = 'example.com';
  nsInput.dispatch('keydown', { key: 'Enter', isComposing: true });
  nsInput.dispatch('keydown', { key: 'Enter', keyCode: 229 });
  assert.equal(added, 0, 'IME composing Enter / keyCode 229 ignored on never-suggest input');
  nsInput.dispatch('keydown', { key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(added, 1, 'settled Enter submits once');

  // 2. Contract checks across Board rename, Save-As, Memo reply, Decision key, Portable passphrase, Ontology V2
  const renameSrc = extractSection('  function buildAgendaRenameField(', '  function handleAgendaRowKey(');
  assert.match(renameSrc, /if \(ev\.isComposing \|\| ev\.keyCode === 229\) return;\s*if \(ev\.key === 'Enter'\)/);
  const saveAsSrc = extractSection("class: 'egd-agenda-close-field'", "class: 'egd-agenda-close-panel'");
  assert.match(saveAsSrc, /if \(ev\.isComposing \|\| ev\.keyCode === 229 \|\| ev\.key !== 'Enter'\) return;/);
  assert.match(saveAsSrc, /if \(ev\.isComposing \|\| ev\.keyCode === 229 \|\| ev\.key !== 'Escape'\) return;/);
  const memoSrc = extractSection('  function spawnMemoCard(options = {}) {', '  function spawnMemoFromDock(');
  assert.match(memoSrc, /testid: 'memo-reply-input'[\s\S]{0,180}ev\.key !== 'Enter' \|\| ev\.isComposing \|\| ev\.keyCode === 229 \|\| ev\.shiftKey/);
  assert.match(surfaceSource, /testid: 'settings-decision-key'[\s\S]{0,220}event\.key === 'Enter' && !event\.isComposing && event\.keyCode !== 229/);
  assert.match(surfaceSource, /testid: 'settings-decision-gemini-key'[\s\S]{0,220}event\.key === 'Enter' && !event\.isComposing && event\.keyCode !== 229/);
  assert.match(surfaceSource, /for \(const input of \[pass\.input, confirm\.input\]\) input\.addEventListener\('keydown', \(ev\) => \{ if \(ev\.key === 'Enter' && !ev\.isComposing && ev\.keyCode !== 229\)/);
  assert.match(surfaceSource, /pass\.input\.addEventListener\('keydown', \(ev\) => \{ if \(ev\.key === 'Enter' && !ev\.isComposing && ev\.keyCode !== 229\)/);
  const ontoSrc = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8');
  assert.match(ontoSrc, /ev\?\.key === 'Escape' && v2\.searchQuery && !ev\?\.isComposing && ev\?\.keyCode !== 229/);
  assert.match(ontoSrc, /ev\?\.key !== 'Escape' \|\| ev\?\.isComposing \|\| ev\?\.keyCode === 229 \|\| !v2\.selectedKey/);
});

test('Wave 8: Settings account & Claude confirms support Escape with focus restore, and Chat auth refresh guards in-flight clicks', () => {
  const accountSrc = extractSection("        if (accountAction?.phase === 'confirm') {", '        const ring = ChatState.usageRingView(auth);');
  assert.match(accountSrc, /ev\.key !== 'Escape' \|\| ev\.isComposing \|\| ev\.keyCode === 229/);
  assert.match(accountSrc, /contentArea\.querySelector\?\.\('\.egd-settings-account-menu-summary'\)\?\.focus\?\.\(\{ preventScroll: true \}\);/);
  const claudeConfirmSrc = extractSection('        claudeKeyConfirm ? el(\'div\', {', '        claudeUsage &&');
  assert.match(claudeConfirmSrc, /ev\.key !== 'Escape' \|\| ev\.isComposing \|\| ev\.keyCode === 229 \|\| claudeBusy/);
  assert.match(claudeConfirmSrc, /runClaudeAction\('keyDecline'\)/);
  assert.match(surfaceSource, /testid: 'chat-auth-refresh'[\s\S]{0,360}btn\.disabled = true; btn\.textContent = '확인 중…';[\s\S]{0,160}codexBridge\.refreshAuthStatus\(\)/);
});
