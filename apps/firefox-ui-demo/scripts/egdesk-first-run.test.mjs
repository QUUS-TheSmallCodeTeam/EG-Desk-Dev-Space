import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import { readRootProperties } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const surfaceSource = read('../overlay/JS/eg-desk-surface.uc.js');
const surfaceCss = read('../overlay/CSS/eg-desk-surface.uc.css');
const startPage = read('../overlay/resources/egdesk-start.html');
const startScript = read('../overlay/resources/egdesk-start.js');
const START_URI = 'chrome://userchrome/content/egdesk-start.html';

test('only the EG-Desk start page document counts as a start-page event source', () => {
  const startDoc = { nodeType: 9, documentURI: START_URI };
  const webDoc = { nodeType: 9, documentURI: 'https://example.test/egdesk-start.html' };
  assert.equal(FirstRun.startPageEventDocument({ target: startDoc }, START_URI), startDoc);
  assert.equal(FirstRun.startPageEventDocument({ target: { nodeType: 1, ownerDocument: startDoc } }, START_URI), startDoc);
  assert.equal(FirstRun.startPageEventDocument({ target: webDoc }, START_URI), null);
  assert.equal(FirstRun.startPageEventDocument({ target: { nodeType: 9, documentURI: `${START_URI}#desk` } }, START_URI), null);
  assert.equal(FirstRun.startPageEventDocument({ target: { nodeType: 1, ownerDocument: webDoc } }, START_URI), null);
  assert.equal(FirstRun.startPageEventDocument({}, START_URI), null);
  assert.equal(FirstRun.startPageEventDocument(null, START_URI), null);
  assert.equal(FirstRun.startPageEventDocument({ target: startDoc }, ''), null);
});

test('the start page offers Desk 시작 only inside the first Browser while it fills the window', () => {
  const entry = FirstRun.startPageDeskEntry;
  assert.equal(entry({ initialBrowserFocus: true, browserCardId: 'b1', cardId: 'b1' }), 'available');
  assert.equal(entry({ initialBrowserFocus: false, browserCardId: 'b1', cardId: 'b1' }), '');
  assert.equal(entry({ initialBrowserFocus: true, browserCardId: 'b1', cardId: 'b2' }), '');
  assert.equal(entry({ initialBrowserFocus: true, browserCardId: null, cardId: null }), '');
  assert.equal(entry({ initialBrowserFocus: 'yes', browserCardId: 'b1', cardId: 'b1' }), '');
  assert.equal(entry(), '');
});

test('Codex connection reads as 연결 필요 / 연결 중 / 연결됨 / 확인 필요, and unknown before the bridge answers', () => {
  const state = FirstRun.codexConnectionState;
  const loggedOut = { isLoggedIn: false, loginInProgress: false };
  assert.equal(state({ connected: false, authStatus: loggedOut }), 'unknown', 'the boot default is not a login verdict');
  assert.equal(state({ authStatus: loggedOut }), 'unknown');
  assert.equal(state(null), 'unknown');
  assert.equal(state({ connected: true, authStatus: loggedOut }), 'needed');
  assert.equal(state({ connected: true, authStatus: { ...loggedOut, access: { state: 'loginRequired' } } }), 'needed');
  assert.equal(state({ connected: true, isStartingLogin: true, authStatus: loggedOut }), 'connecting');
  assert.equal(state({ connected: true, authStatus: { isLoggedIn: false, loginInProgress: true } }), 'connecting');
  assert.equal(state({ connected: true, authStatus: { isLoggedIn: false, access: { state: 'loginInProgress' } } }), 'connecting');
  assert.equal(state({ connected: true, authStatus: { isLoggedIn: false, access: { state: 'authFailed' } } }), 'check');
  assert.equal(state({ connected: true, authStatus: { isLoggedIn: true, access: { state: 'authFailed' } } }), 'check');
  assert.equal(state({ connected: true, authStatus: { isLoggedIn: true } }), 'connected');
  assert.equal(state({ connected: true, authStatus: { isLoggedIn: true, access: { state: 'ok' } } }), 'connected');
  // A used-up quota or a missing permission is not a sign-in problem.
  assert.equal(state({ connected: true, authStatus: { isLoggedIn: true, access: { state: 'quotaExhausted' } } }), 'connected');
  assert.equal(state({ connected: true, authStatus: { isLoggedIn: true, access: { state: 'permissionDenied' } } }), 'connected');
});

test('the first Desk entry shows one quiet connection line only when Codex needs it', () => {
  const notice = FirstRun.firstEntryConnectionNotice;
  const needed = { connected: true, authStatus: { isLoggedIn: false } };
  assert.deepEqual(notice({ entered: true, closed: false, codex: needed }),
    { state: 'needed', text: 'Codex 연결 필요', action: 'login', actionLabel: '로그인' });
  assert.equal(notice({ entered: false, closed: false, codex: needed }), null, 'not before the Desk is entered');
  assert.equal(notice({ entered: true, closed: true, codex: needed }), null, 'never again once closed');
  assert.equal(notice({ entered: true, closed: false, codex: { connected: false, authStatus: { isLoggedIn: false } } }), null);
  assert.equal(notice({ entered: true, closed: false, codex: { connected: true, authStatus: { isLoggedIn: true } } }), null,
    'a connected account is not asked again');
  assert.deepEqual(notice({ entered: true, closed: false, codex: { ...needed, isStartingLogin: true } }),
    { state: 'connecting', text: 'Codex 연결 중…', action: null, actionLabel: '' });
  assert.deepEqual(notice({ entered: true, closed: false, codex: { connected: true, authStatus: { isLoggedIn: true, access: { state: 'authFailed' } } } }),
    { state: 'check', text: 'Codex 연결 확인 필요', action: 'settings', actionLabel: '계정 설정' });
  assert.equal(notice(), null);
  assert.equal(FirstRun.firstEntryConnectionSettled({ connected: true, authStatus: { isLoggedIn: true } }), true);
  assert.equal(FirstRun.firstEntryConnectionSettled(needed), false);
  assert.equal(FirstRun.firstEntryConnectionSettled({ connected: false, authStatus: { isLoggedIn: true } }), false);
  // When a non-Codex default engine (e.g. Antigravity Gemini 4 Neon) is already ready, never nag for Codex login.
  const agyReady = { connected: true, authStatus: { isLoggedIn: false }, engines: [{ id: 'antigravity', isDefault: true, status: 'ready' }] };
  assert.equal(FirstRun.codexConnectionState(agyReady), 'connected');
  assert.equal(notice({ entered: true, closed: false, codex: agyReady }), null);
  assert.equal(FirstRun.firstEntryConnectionSettled(agyReady), true);
  // If Antigravity is default but not yet ready, Codex notice still follows auth state.
  const agyBooting = { connected: true, authStatus: { isLoggedIn: false }, engines: [{ id: 'antigravity', isDefault: true, status: 'unavailable' }] };
  assert.equal(FirstRun.codexConnectionState(agyBooting), 'needed');
});

// ---- Start page ----

test('the start page uses the approved light-dark pairs of the surface tokens', () => {
  const light = readRootProperties(surfaceCss, { scheme: 'light' });
  const dark = readRootProperties(surfaceCss, { scheme: 'dark' });
  assert.match(startPage, /color-scheme:\s*light dark/);
  const pairs = {
    '--eg-window': '--egd-surface-elevated',
    '--eg-ink': '--egd-on-surface',
    '--eg-muted': '--egd-on-surface-variant',
    '--eg-accent': '--egd-primary',
    '--eg-line': '--egd-outline',
    '--eg-hover': '--egd-hover',
  };
  for (const [pageToken, surfaceToken] of Object.entries(pairs)) {
    const pair = startPage.match(new RegExp(`${pageToken}:\\s*light-dark\\((#[0-9A-Fa-f]{6}),\\s*(#[0-9A-Fa-f]{6})\\)`));
    assert.ok(pair, `${pageToken} must be a light-dark() pair`);
    assert.equal(pair[1].toUpperCase(), light[surfaceToken].toUpperCase(), `${pageToken} light`);
    assert.equal(pair[2].toUpperCase(), dark[surfaceToken].toUpperCase(), `${pageToken} dark`);
  }
  const style = startPage.match(/<style>([\s\S]*?)<\/style>/)[1];
  const outsideTokens = style.replace(/:root \{[^}]*\}/, '');
  assert.doesNotMatch(outsideTokens, /#[0-9A-Fa-f]{3,8}\b|rgba?\(/, 'colours come from the token pairs only');
  assert.doesNotMatch(startPage, /#f7f9fa|#26333d|#586873/i, 'the old fixed blue-grey is gone');
  assert.match(style, /body \{[^}]*background: var\(--eg-window\)[^}]*color: var\(--eg-ink\)/);
});

test('the start page has a Desk 시작 button that stays hidden until the Desk says it is available', () => {
  assert.match(startPage, /<button id="start-desk" type="button">책상 시작<\/button>/);
  assert.match(startPage, /자료와 도구를 펼치려면 책상 시작을 누르세요\. 열어 둔 웹페이지는 그대로 남습니다\./);
  assert.match(startPage, /트랙패드에서 축소해도 같은 페이지가 카드로 보입니다/);
  assert.match(startPage, /:root:not\(\[data-desk-entry="available"\]\) \.desk-entry \{ display: none; \}/);
  assert.match(startPage, /#start-desk:hover/);
  assert.match(startPage, /#start-desk:active/);
  assert.match(startPage, /#start-desk:focus-visible \{[^}]*outline:/);
  assert.match(startPage, /@media \(prefers-reduced-motion: reduce\) \{[^}]*transition: none/);
  assert.match(startPage, /<script src="chrome:\/\/userchrome\/content\/egdesk-start\.js"><\/script>/);
  assert.doesNotMatch(startPage, /<script>|onclick=/, 'no inline script in a chrome page');
  assert.equal(FirstRun.START_PAGE_ENTRY_ATTRIBUTE, 'data-desk-entry');
});

test('the start page script only announces itself and the click; it reaches for nothing else', () => {
  const listeners = {}, sent = [];
  const button = { addEventListener: (type, fn) => { listeners[`button:${type}`] = fn; } };
  const document = {
    getElementById: id => id === 'start-desk' ? button : null,
    dispatchEvent: event => { sent.push(event); return true; },
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.bubbles = init?.bubbles === true; } }
  compileFunction(startScript, ['document', 'CustomEvent'])(document, CustomEvent);
  assert.deepEqual(sent.map(event => [event.type, event.bubbles]), [[FirstRun.START_PAGE_READY_EVENT, true]]);
  listeners['button:click']();
  assert.deepEqual(sent.map(event => [event.type, event.bubbles]),
    [[FirstRun.START_PAGE_READY_EVENT, true], [FirstRun.START_PAGE_DESK_EVENT, true]]);
  assert.doesNotMatch(startScript, /ChromeUtils|Services|Components|topChromeWindow|docShell|__egdesk|fetch\(|import\(/);
});

// ---- Surface wiring ----

function firstRunBlock() {
  const block = surfaceSource.match(/  \/\/ ---- First run: the visible way to the Desk ----\n([\s\S]*?)\n  \/\/ ---- end first run ----/)?.[1];
  assert.ok(block, 'first-run block');
  return block;
}

function makeNode(tag = 'div') {
  const node = {
    tag, children: [], dataset: {}, attributes: {}, listeners: {}, hidden: false, parent: null, isConnected: true,
    append(...items) { for (const item of items) { if (item == null) continue; item.parent = node; node.children.push(item); } },
    replaceChildren(...items) { node.children = []; node.append(...items); },
    remove() { if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node); node.parent = null; node.isConnected = false; },
    setAttribute(name, value) { node.attributes[name] = String(value); },
    removeAttribute(name) { delete node.attributes[name]; },
    getAttribute(name) { return node.attributes[name] ?? null; },
    addEventListener(type, fn) { node.listeners[type] = fn; },
    querySelector(selector) {
      const wanted = selector.replace(/^\./, '');
      const walk = current => {
        for (const child of current.children) {
          if (child.className?.split(' ').includes(wanted) || child.id === wanted.replace(/^#/, '')) return child;
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(node);
    },
    contains(other) { return other === node || node.children.some(child => child.contains?.(other)); },
    focus() { node.focused = true; },
  };
  return node;
}

function harness({ codex = { connected: false, authStatus: { isLoggedIn: false } } } = {}) {
  const rootClasses = new Set(['egd-initial-browser-focus']);
  const byId = new Map();
  const el = (tag, props = {}, ...children) => {
    const node = makeNode(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'id') { node.id = value; }
      else if (key === 'data') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') node.listeners[key.slice(2).toLowerCase()] = value;
      else node.attributes[key] = String(value);
    }
    for (const child of children) node.append(typeof child === 'string' ? { text: child, children: [] } : child);
    return node;
  };
  const toolbar = makeNode(); toolbar.className = 'egd-card-toolbar';
  const startDoc = { nodeType: 9, documentURI: START_URI, documentElement: makeNode('html') };
  const card = makeNode(); card.id = 'browser-1'; card.className = 'egd-canvas-card egd-browser-card';
  card.append(toolbar); card._xulBrowser = { contentDocument: startDoc };
  const otherDoc = { nodeType: 9, documentURI: START_URI, documentElement: makeNode('html') };
  const other = makeNode(); other.id = 'browser-2'; other._xulBrowser = { contentDocument: otherDoc };
  const webDoc = { nodeType: 9, documentURI: 'https://example.test/', documentElement: makeNode('html') };
  const web = makeNode(); web.id = 'browser-3'; web._xulBrowser = { contentDocument: webDoc };
  byId.set(card.id, card);
  const root = makeNode('html');
  root.classList = { contains: name => rootClasses.has(name) };
  const realAppend = root.append;
  root.appendChild = node => { realAppend(node); if (node.id) byId.set(node.id, node); return node; };
  const windowListeners = {};
  let observed = null, themeObserved = null, entered = 0, logins = 0, settings = [], unsubscribed = 0, codexListener = null;
  const state = { surface: { initialBrowserFocus: true, browserCardId: card.id }, codex,
    codexBridge: { subscribe: fn => { codexListener = fn; return () => { unsubscribed++; codexListener = null; }; }, startLogin: () => { logins++; } } };
  const document = { documentElement: root,
    getElementById: id => { const node = byId.get(id); return node?.isConnected ? node : null; },
    querySelectorAll: selector => selector === '.egd-browser-card' ? [card, other, web] : [] };
  const window = { addEventListener: (type, fn, capture, untrusted) => { windowListeners[type] = { fn, capture, untrusted }; } };
  // Two observers watch the window root: its class (first-run focus) and its forced screen mode.
  class MutationObserver {
    constructor(fn) { this.entry = { fn }; }
    observe(target, options) {
      Object.assign(this.entry, { target, options });
      if (options.attributeFilter.includes('class')) observed = this.entry; else themeObserved = this.entry;
    }
  }
  const enterLocalDesk = () => {
    if (!state.surface.initialBrowserFocus) return false;
    entered++; state.surface.initialBrowserFocus = false; rootClasses.delete('egd-initial-browser-focus'); return true;
  };
  const quits = [], copied = [];
  const clipboard = { works: true };
  const Ci = { nsIAppStartup: { eAttemptQuit: 2, eRestart: 16 } };
  const { install, showStartFailure, syncFirstRunDeskButton } = compileFunction(`${firstRunBlock()}\nreturn { install: installFirstRunDeskEntry, showStartFailure, syncFirstRunDeskButton };`,
    ['ChromeUtils', 'state', 'document', 'window', 'MutationObserver', 'el', 'deskIcon', 'enterLocalDesk', 'spawnSettingsCard', 'EGDESK_START_URI',
      'servicesRef', 'Ci', 'copyTextToClipboard'])(
    { importESModule: () => FirstRun }, state, document, window, MutationObserver, el, name => ({ icon: name, children: [] }),
    enterLocalDesk, options => { settings.push(options); }, START_URI,
    () => ({ startup: { quit: flags => { quits.push(flags); } } }), Ci, text => { copied.push(text); return clipboard.works; });
  return { install, showStartFailure, syncFirstRunDeskButton, quits, copied, clipboard, state, card, toolbar, startDoc, otherDoc, webDoc, root, rootClasses, windowListeners, byId,
    observed: () => observed, themeObserved: () => themeObserved, entered: () => entered, logins: () => logins, settings, unsubscribed: () => unsubscribed,
    codexChanged: () => codexListener?.(), hasCodexListener: () => !!codexListener,
    notice: () => document.getElementById('egd-first-entry-notice') };
}

test('first run puts a labelled Desk button on the Browser header and Desk 시작 on the start page', () => {
  const h = harness();
  h.install();
  const button = h.toolbar.querySelector('.egd-first-run-desk');
  assert.ok(button, 'the header gets a Desk button');
  assert.equal(button.attributes.type, 'button');
  assert.equal(button.attributes.title, '책상 시작 · 열어 둔 웹페이지는 그대로 남습니다');
  assert.equal(button.dataset.testid, 'first-run-desk-entry');
  assert.deepEqual(button.children.map(child => child.icon || child.children[0]?.text), ['desk', '책상']);
  assert.equal(h.startDoc.documentElement.attributes['data-desk-entry'], 'available');
  assert.equal(h.otherDoc.documentElement.attributes['data-desk-entry'], undefined, 'another Browser showing the start page gets no button');
  assert.equal(h.webDoc.documentElement.attributes['data-desk-entry'], undefined, 'a web page is never marked');
  assert.deepEqual(h.observed().options, { attributes: true, attributeFilter: ['class'] });
  assert.equal(h.observed().target, h.root);
  assert.equal(button.hidden, true, 'the start page shows its own button, so the header does not repeat it');
  const startPage = h.card._xulBrowser.contentDocument;
  h.card._xulBrowser.contentDocument = h.webDoc;
  h.syncFirstRunDeskButton(h.card);
  assert.equal(button.hidden, false, 'a web page has no button of its own, so the header has one');
  h.card._xulBrowser.contentDocument = startPage;
  h.install();
  assert.equal(h.toolbar.children.filter(child => child.className === 'egd-first-run-desk').length, 1, 'never a second button');

  let stopped = 0;
  button.listeners.click({ stopPropagation: () => { stopped++; } });
  assert.equal(stopped, 1);
  assert.equal(h.entered(), 1, 'the header button uses the existing Desk entry');
  h.observed().fn();
  assert.equal(h.startDoc.documentElement.attributes['data-desk-entry'], undefined, 'Desk 시작 leaves the page once the Desk is open');
});

test('Desk 시작 on the start page enters the Desk; the same event from any other page does nothing', () => {
  const h = harness();
  h.install();
  const ready = h.windowListeners[FirstRun.START_PAGE_READY_EVENT], desk = h.windowListeners[FirstRun.START_PAGE_DESK_EVENT];
  assert.equal(ready.capture, true); assert.equal(ready.untrusted, true);
  assert.equal(desk.capture, true); assert.equal(desk.untrusted, true);
  desk.fn({ target: h.webDoc });
  desk.fn({ target: { nodeType: 9, documentURI: `${START_URI}?x` } });
  assert.equal(h.entered(), 0, 'web content cannot open the Desk');
  desk.fn({ target: h.otherDoc });
  assert.equal(h.entered(), 0, 'only the first Browser, while it fills the window');
  // A reload of the start page announces itself again and is marked again.
  h.startDoc.documentElement.removeAttribute('data-desk-entry');
  ready.fn({ target: h.startDoc });
  assert.equal(h.startDoc.documentElement.attributes['data-desk-entry'], 'available');
  desk.fn({ target: h.startDoc });
  assert.equal(h.entered(), 1);
  desk.fn({ target: h.startDoc });
  assert.equal(h.entered(), 1, 'nothing happens once the Desk is open');
});

test('entering the Desk shows one quiet Codex line, which logs in, follows the state and closes for good', () => {
  const codex = { connected: false, authStatus: { isLoggedIn: false } };
  const h = harness({ codex });
  h.install();
  assert.equal(h.notice(), null, 'nothing while the first Browser fills the window');
  h.state.surface.initialBrowserFocus = false; h.rootClasses.delete('egd-initial-browser-focus');
  h.observed().fn();
  assert.equal(h.notice(), null, 'the bridge has not answered yet, so nothing is claimed');
  assert.ok(h.hasCodexListener());
  codex.connected = true;
  h.codexChanged();
  const line = h.notice();
  assert.ok(line);
  assert.equal(line.attributes.role, 'status');
  assert.equal(line.dataset.state, 'needed');
  assert.equal(line.dataset.testid, 'first-entry-connection');
  assert.equal(line.querySelector('.egd-first-entry-text').children[0].text, 'Codex 연결 필요');
  const login = line.querySelector('.egd-first-entry-action');
  assert.equal(login.children[0].text, '로그인');
  h.codexChanged();
  assert.equal(h.notice(), line, 'an unchanged state does not rebuild the line under the pointer');
  login.listeners.click();
  assert.equal(h.logins(), 1);
  codex.isStartingLogin = true;
  h.codexChanged();
  assert.equal(h.notice().dataset.state, 'connecting');
  assert.equal(h.notice().querySelector('.egd-first-entry-text').children[0].text, 'Codex 연결 중…');
  assert.equal(h.notice().querySelector('.egd-first-entry-action'), null);
  codex.isStartingLogin = false; codex.authStatus = { isLoggedIn: true };
  h.codexChanged();
  assert.equal(h.notice(), null, 'a connected account needs no line');
  assert.equal(h.unsubscribed(), 1);
  assert.equal(h.hasCodexListener(), false);

  const h2 = harness({ codex: { connected: true, authStatus: { isLoggedIn: false } } });
  h2.install();
  h2.state.surface.initialBrowserFocus = false; h2.rootClasses.delete('egd-initial-browser-focus');
  h2.observed().fn();
  const close = h2.notice().querySelector('.egd-first-entry-close');
  assert.equal(close.attributes['aria-label'], '연결 안내 닫기');
  close.listeners.click();
  assert.equal(h2.notice(), null);
  assert.equal(h2.unsubscribed(), 1);
  h2.observed().fn();
  assert.equal(h2.notice(), null, 'closed once, it does not come back');

  const h3 = harness({ codex: { connected: true, authStatus: { isLoggedIn: false } } });
  h3.install();
  h3.state.surface.initialBrowserFocus = false; h3.rootClasses.delete('egd-initial-browser-focus');
  h3.observed().fn();
  let prevented = 0;
  h3.notice().listeners.keydown({ key: 'Escape', preventDefault: () => { prevented++; }, stopPropagation() {} });
  assert.equal(prevented, 1);
  assert.equal(h3.notice(), null, 'Esc inside the line closes it');

  const h4 = harness({ codex: { connected: true, authStatus: { isLoggedIn: true, access: { state: 'authFailed' } } } });
  h4.install();
  h4.state.surface.initialBrowserFocus = false; h4.rootClasses.delete('egd-initial-browser-focus');
  h4.observed().fn();
  h4.notice().querySelector('.egd-first-entry-action').listeners.click();
  assert.deepEqual(h4.settings, [{ tab: 'account' }]);
});

function subscriptionBridge(state, listeners, normalizeThreads) {
  const pending = surfaceSource.match(/^    const pendingSubscriptions = new Set\(\);$/m)?.[0];
  const method = surfaceSource.match(/^      subscribe\(listener\) \{[\s\S]*?^      \},/m)?.[0];
  const emit = surfaceSource.match(/^    const emit = \(\) => \{[\s\S]*?^    \};/m)?.[0];
  assert.ok(pending && method && emit);
  const env = {
    state, listeners, normalizeThreads,
    memoReadWatches: new Map(), taskAnswers: null, document: { getElementById: () => null },
    renderCodexActivityPanel() {}, scheduleDeskSessionSave() {},
  };
  return compileFunction(`${pending}\n${emit}\nreturn { ${method} emit, pendingSubscriptions };`, Object.keys(env))(...Object.values(env));
}

for (const mode of ['already connected', 'connect later', 'dismiss twice']) {
  test(`first-entry subscription with the bridge's synchronous first notification: ${mode}`, () => {
    const codex = { connected: mode !== 'connect later', authStatus: { isLoggedIn: mode === 'already connected' } };
    const h = harness({ codex });
    // Exercise the bridge's actual add → normalize → notify → return order.
    const listeners = new Set();
    let subscriptions = 0, releases = 0;
    const bridge = subscriptionBridge(h.state, listeners, () => { subscriptions++; });
    h.state.codexBridge.subscribe = listener => {
      const off = bridge.subscribe(listener);
      return () => { releases++; off(); };
    };
    h.install();
    assert.equal(subscriptions, 0, 'no subscription before entry');
    h.state.surface.initialBrowserFocus = false;
    h.rootClasses.delete('egd-initial-browser-focus');
    h.observed().fn();
    if (mode === 'connect later') {
      assert.equal(h.notice(), null);
      assert.equal(listeners.size, 1, 'wait while the bridge has not answered');
      codex.connected = true;
      for (const listener of listeners) listener(codex);
      assert.equal(h.notice().dataset.state, 'needed');
      codex.authStatus.isLoggedIn = true;
      for (const listener of listeners) listener(codex);
    } else if (mode === 'dismiss twice') {
      const close = h.notice().querySelector('.egd-first-entry-close');
      close.listeners.click();
      close.listeners.click();
    }
    h.observed().fn();
    assert.equal(h.notice(), null);
    assert.equal(subscriptions, 1);
    assert.equal(listeners.size, 0, 'no listener survives a settled or dismissed notice');
    assert.equal(releases, 1);
  });
}

for (const failure of ['normalizeThreads', 'notice appendChild']) {
  test(`first-entry subscription rolls back only its listener when ${failure} throws`, () => {
    const h = harness({ codex: { connected: true, authStatus: { isLoggedIn: false } } });
    const listeners = new Set(), error = new Error(failure);
    let normalizations = 0, notices = 0, notifications = 0;
    const append = h.root.appendChild;
    h.root.appendChild = node => {
      if (node.id === 'egd-first-entry-notice' && ++notices === 1 && failure === 'notice appendChild') throw error;
      return append(node);
    };
    const bridge = subscriptionBridge(h.state, listeners, () => {
      if (++normalizations === 2 && failure === 'normalizeThreads') throw error;
    });
    h.state.codexBridge.subscribe = bridge.subscribe;
    const existing = () => { notifications++; };
    const off = bridge.subscribe(existing);
    h.install();
    assert.equal(normalizations, 1);
    h.state.surface.initialBrowserFocus = false;
    h.rootClasses.delete('egd-initial-browser-focus');
    assert.throws(() => h.observed().fn(), thrown => thrown === error);
    assert.deepEqual([...listeners], [existing]);
    assert.equal(notices, failure === 'notice appendChild' ? 1 : 0);
    bridge.emit();
    assert.equal(normalizations, 3);
    assert.equal(notifications, 2);
    assert.equal(h.notice(), null, 'the failed first-entry listener cannot render on a later emit');
    assert.equal(off(), true);
    assert.equal(off(), false);
    assert.equal(listeners.size, 0);
  });
}

for (const stage of ['normalize', 'callback']) {
  for (const scenario of ['same', 'released', 'nested twice', 'all fail', 'existing', 'different']) {
    test(`subscribe during ${stage}: outer failure with ${scenario} listener`, () => {
      const listeners = new Set(), error = new Error('outer'), innerError = new Error('inner');
      const state = { codex: {} }, handles = [];
      let armed = false, notifications = 0, depth = 0;
      const { subscribe, emit, pendingSubscriptions } = subscriptionBridge(state, listeners, () => {
        if (stage === 'normalize') reenter();
      });
      function listener() {
        if (stage === 'callback') reenter();
        notifications++;
      }
      function other() { notifications++; }
      function reenter() {
        if (!armed) return;
        depth++;
        try {
          if (depth === 1) {
            if (scenario === 'all fail') assert.throws(() => subscribe(listener), e => e === innerError);
            else if (scenario !== 'existing') handles.push(subscribe(scenario === 'different' ? other : listener));
            throw error;
          }
          if (scenario === 'all fail') throw innerError;
          if (scenario === 'nested twice' && depth === 2) handles.push(subscribe(listener));
        } finally { depth--; }
      }
      if (scenario === 'existing') handles.push(subscribe(listener));
      if (scenario === 'released') assert.equal(subscribe(listener)(), true);
      armed = true;
      assert.throws(() => subscribe(listener), e => e === error);
      armed = false;
      const expected = scenario === 'all fail' ? [] : [scenario === 'different' ? other : listener];
      assert.deepEqual([...listeners], expected);
      assert.equal(pendingSubscriptions.size, 0);
      notifications = 0;
      emit();
      assert.equal(notifications, expected.length);
      for (const [i, off] of handles.entries()) {
        assert.equal(off(), i === 0);
        assert.equal(off(), false);
      }
      assert.equal(listeners.size, 0);
    });
  }
}

test('a forced 밝게/어둡게 reaches every open start page, at once and after a reload; web pages are left alone', () => {
  assert.equal(FirstRun.START_PAGE_THEME_ATTRIBUTE, 'data-egd-theme');
  const style = startPage.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(style, /:root\[data-egd-theme="light"\] \{ color-scheme: light; \}/);
  assert.match(style, /:root\[data-egd-theme="dark"\] \{ color-scheme: dark; \}/);
  assert.ok(style.indexOf(':root[data-egd-theme="dark"]') > style.indexOf('color-scheme: light dark'), 'the forced mode comes after the system pair');

  const h = harness();
  h.root.setAttribute('data-egd-theme', 'dark');
  h.install();
  assert.equal(h.startDoc.documentElement.attributes['data-egd-theme'], 'dark', 'a saved choice is there from the start');
  assert.equal(h.otherDoc.documentElement.attributes['data-egd-theme'], 'dark', 'every Browser showing the start page follows');
  assert.equal(h.webDoc.documentElement.attributes['data-egd-theme'], undefined, 'a web page is never marked');
  assert.equal(h.themeObserved().target, h.root);
  assert.deepEqual(h.themeObserved().options, { attributes: true, attributeFilter: ['data-egd-theme'] });

  h.root.setAttribute('data-egd-theme', 'light');
  h.themeObserved().fn();
  assert.equal(h.startDoc.documentElement.attributes['data-egd-theme'], 'light', 'a change in Settings applies without a reload');
  h.root.removeAttribute('data-egd-theme');
  h.themeObserved().fn();
  assert.equal(h.startDoc.documentElement.attributes['data-egd-theme'], undefined, '시스템 따라가기 leaves the page to the system');
  assert.equal(h.otherDoc.documentElement.attributes['data-egd-theme'], undefined);

  // A reloaded start page starts unmarked and is marked again when it announces itself.
  h.root.setAttribute('data-egd-theme', 'dark');
  h.windowListeners[FirstRun.START_PAGE_READY_EVENT].fn({ target: h.webDoc });
  assert.equal(h.startDoc.documentElement.attributes['data-egd-theme'], undefined, 'only the start page can ask');
  h.windowListeners[FirstRun.START_PAGE_READY_EVENT].fn({ target: h.startDoc });
  assert.equal(h.startDoc.documentElement.attributes['data-egd-theme'], 'dark');

  // Once the Desk is open the start page still follows the screen mode.
  const open = harness();
  open.state.surface.initialBrowserFocus = false; open.rootClasses.delete('egd-initial-browser-focus');
  open.root.setAttribute('data-egd-theme', 'dark');
  open.install();
  assert.equal(open.startDoc.documentElement.attributes['data-egd-theme'], 'dark');
  assert.equal(open.startDoc.documentElement.attributes['data-desk-entry'], undefined);
});

test('a Desk that was never in first-run focus gets neither the button nor the line', () => {
  const h = harness({ codex: { connected: true, authStatus: { isLoggedIn: false } } });
  h.state.surface.initialBrowserFocus = false; h.rootClasses.delete('egd-initial-browser-focus');
  h.install();
  assert.equal(h.toolbar.querySelector('.egd-first-run-desk'), null);
  assert.equal(h.startDoc.documentElement.attributes['data-desk-entry'], undefined);
  h.observed().fn();
  assert.equal(h.notice(), null, 'a returning Desk is not a first entry');
  assert.equal(h.hasCodexListener(), false);
});

test('boot installs first run after the first Browser is focused, without changing the QA contract', () => {
  assert.match(surfaceSource, /restoreSurfaceEntry\(lifecycle, deskSession, legacyStore\);\n      installFirstRunDeskEntry\(\);/);
  assert.match(surfaceSource, /surface: \{\n          enterDesk: enterLocalDesk,/);
});

test('the Desk button shows only in first-run focus and the line stays out of fullscreen, in tokens only', () => {
  const rule = selector => surfaceCss.match(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]+)\\}`, 'm'))?.[1] || '';
  assert.match(rule('.egd-first-run-desk'), /display: none/);
  const shown = rule(':root.egd-initial-browser-focus .egd-browser-card.egd-card-fullscreen .egd-first-run-desk');
  assert.match(shown, /display: inline-flex/);
  assert.match(shown, /background: var\(--egd-primary-container\)/);
  assert.match(shown, /color: var\(--egd-on-surface\)/);
  assert.match(rule('.egd-first-run-desk:hover'), /background: var\(--egd-/);
  assert.match(rule('.egd-first-run-desk:active'), /background: var\(--egd-/);
  assert.match(rule('.egd-first-run-desk:focus-visible'), /outline: var\(--egd-focus-outline\)/);
  const line = rule('#egd-first-entry-notice');
  assert.match(line, /position: fixed/);
  assert.match(line, /top: 60px/);
  assert.match(line, /background: var\(--egd-surface-elevated\)/);
  assert.match(line, /color: var\(--egd-on-surface\)/);
  assert.match(surfaceCss, /:root\.egd-initial-browser-focus #egd-first-entry-notice,\n:root\.egd-card-fullscreen-active #egd-first-entry-notice,\n:root\.egd-browser-fullscreen-active #egd-first-entry-notice \{ display: none; \}/);
  assert.match(rule('.egd-first-entry-action:focus-visible, .egd-first-entry-close:focus-visible'), /outline: var\(--egd-focus-outline\)/);
  const mine = surfaceCss.match(/\/\* First run: the labelled Desk button[\s\S]*?\/\* end first run \*\//)?.[0] || '';
  assert.ok(mine, 'first-run CSS block');
  assert.doesNotMatch(mine, /#[0-9A-Fa-f]{3,8}\b|rgba?\(/, 'tokens only');
});

test('once the Desk is open, other root class changes no longer read the Browser pages', () => {
  const h = harness();
  h.install();
  h.state.surface.initialBrowserFocus = false; h.rootClasses.delete('egd-initial-browser-focus');
  h.observed().fn();
  let reads = 0;
  const browser = h.card._xulBrowser;
  Object.defineProperty(h.card, '_xulBrowser', { get() { reads++; return browser; } });
  h.rootClasses.add('egd-card-fullscreen-active');
  h.observed().fn();
  h.rootClasses.delete('egd-card-fullscreen-active');
  h.observed().fn();
  assert.equal(reads, 0, 'first run follows its own class only');
});

// ---- Start failure ----

test('a failed start offers 다시 시도 / 진단 정보 복사 / 종료 and diagnostic text about the error only', () => {
  const error = new Error('Browser 창을 만들지 못했습니다');
  error.stack = ['boot@chrome://userchrome/content/a.js:1:1', '', ...Array.from({ length: 30 }, (_, i) => `  frame${i}@x:1:1`)].join('\n');
  const view = FirstRun.startFailureView(error);
  assert.equal(view.title, 'EG-Desk를 시작하지 못했습니다');
  assert.deepEqual(view.actions.map(action => [action.id, action.label, action.primary]),
    [['retry', '다시 시도', true], ['diagnostics', '진단 정보 복사', false], ['quit', '종료', false]]);
  for (const action of view.actions) assert.ok(action.title, `${action.id} says what it does`);
  const lines = view.diagnostics.split('\n');
  assert.deepEqual(lines.slice(0, 3), ['EG-Desk 시작 실패', 'Browser 창을 만들지 못했습니다', 'boot@chrome://userchrome/content/a.js:1:1']);
  assert.equal(lines.length, 2 + 12, 'the stack is cut to its first twelve frames');
  assert.doesNotMatch(`${view.title}${view.body}${view.copied}${view.copyFailed}`, /[A-Za-z]{4,}(?<!Desk)/, 'Korean wording on screen');

  assert.equal(FirstRun.startFailureView('x'.repeat(900)).diagnostics.split('\n')[1].length, 400);
  for (const nothing of [null, undefined, '', {}]) {
    assert.deepEqual(FirstRun.startFailureView(nothing).diagnostics.split('\n'), ['EG-Desk 시작 실패', '원인을 알 수 없습니다']);
  }
});

function descendants(node, out = []) {
  for (const child of node.children || []) { out.push(child); descendants(child, out); }
  return out;
}

test('a failed start shows the three next steps once; they restart, copy and quit', () => {
  const h = harness();
  const error = new Error('시작 오류');
  error.stack = 'boot@x:1:1';
  h.showStartFailure(error);
  h.showStartFailure(error);
  const panels = h.root.children.filter(child => child.id === 'egd-start-failure');
  assert.equal(panels.length, 1, 'never a second panel');
  const panel = panels[0];
  assert.equal(panel.attributes.role, 'alertdialog');
  assert.equal(panel.attributes['aria-labelledby'], 'egd-start-failure-title');
  assert.equal(panel.dataset.testid, 'start-failure');
  const all = descendants(panel);
  assert.equal(all.find(node => node.id === 'egd-start-failure-title').children[0].text, 'EG-Desk를 시작하지 못했습니다');
  const buttons = all.filter(node => node.tag === 'button');
  assert.deepEqual(buttons.map(button => [button.dataset.action, button.children[0].text, button.attributes.type]),
    [['retry', '다시 시도', 'button'], ['diagnostics', '진단 정보 복사', 'button'], ['quit', '종료', 'button']]);
  for (const button of buttons) assert.ok(button.attributes.title);
  assert.equal(buttons[0].focused, true, 'the keyboard starts on 다시 시도');
  const status = all.find(node => node.className === 'egd-start-failure-status');
  assert.equal(status.attributes.role, 'status');

  buttons[1].listeners.click();
  assert.deepEqual(h.copied, ['EG-Desk 시작 실패\n시작 오류\nboot@x:1:1']);
  assert.equal(status.textContent, '진단 정보를 복사했습니다.');
  h.clipboard.works = false;
  buttons[1].listeners.click();
  assert.equal(status.textContent, '진단 정보를 복사하지 못했습니다.');
  assert.deepEqual(h.quits, [], 'copying never quits');
  buttons[0].listeners.click();
  assert.deepEqual(h.quits, [2 | 16], '다시 시도 restarts EG-Desk');
  buttons[2].listeners.click();
  assert.deepEqual(h.quits, [2 | 16, 2], '종료 quits without a restart');
});

test('boot shows the start failure instead of an empty screen, in tokens only', () => {
  assert.match(surfaceSource, /console\.error\(TAG, 'boot failed:', err, err\.stack\);\n      try \{ showStartFailure\(err\); \} catch \(failure\) \{ console\.error\(TAG, 'start failure screen failed:', failure\); \}/);
  const rule = selector => surfaceCss.match(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]+)\\}`, 'm'))?.[1] || '';
  const panel = rule('#egd-start-failure');
  assert.match(panel, /position: fixed/);
  assert.match(panel, /background: var\(--egd-surface-elevated\)/);
  assert.match(panel, /color: var\(--egd-on-surface\)/);
  assert.match(rule('.egd-start-failure-actions button:hover'), /background: var\(--egd-/);
  assert.match(rule('.egd-start-failure-actions button:active'), /background: var\(--egd-/);
  assert.match(rule('.egd-start-failure-actions button:focus-visible'), /outline: var\(--egd-focus-outline\)/);
});

test('the first Browser fills the screen without a selection edge around it', () => {
  const selected = ':root.egd-initial-browser-focus .egd-browser-card.egd-card-fullscreen:is(.egd-entity-active, .egd-entity-selected)';
  const rule = selector => surfaceCss.match(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]+)\\}`, 'm'))?.[1] || '';
  assert.match(rule(selected), /outline: 0/);
  assert.match(rule(`${selected}::after`), /display: none/);
  // The general focused-Browser rule (selection painted inward) stays for every other fullscreen Browser.
  assert.match(surfaceCss, /^\.egd-browser-card\.egd-card-fullscreen:is\(\.egd-entity-active, \.egd-entity-selected\)::after \{\n  content: "";/m);
});

// ---- Wave 3-B: Browser-First Clean Launch & Starter Desk Reveal ----

test('Wave 3-B: clean and empty launches ALWAYS open directly into crisp 1.0x Browser Focus Mode', () => {
  // Fresh boot with no saved state
  assert.equal(FirstRun.shouldLaunchIntoBrowserFocus({}), true);
  assert.equal(FirstRun.shouldLaunchIntoBrowserFocus({ lifecycle: { mode: 'desk' }, deskSession: null, legacyStore: null }), true);
  // Empty saved deskSession (0 cards, 0 strokes, 0 populated boards) never lands on an empty lonely void
  assert.equal(FirstRun.isDeskSessionEmpty({ surface: { mode: 'desk', initialBrowserFocus: false }, cards: [], strokes: [], boards: [{ id: 'b1', cards: [] }] }), true);
  assert.equal(FirstRun.shouldLaunchIntoBrowserFocus({
    lifecycle: { mode: 'desk' },
    deskSession: { surface: { mode: 'desk', initialBrowserFocus: false }, cards: [], strokes: [], boards: [] },
    legacyStore: { cards: [] },
  }), true);
  // Untouched single start-page browser card (never entered Desk) still launches into Browser Focus Mode
  assert.equal(FirstRun.shouldLaunchIntoBrowserFocus({
    lifecycle: { mode: 'desk' },
    deskSession: {
      surface: { mode: 'desk', initialBrowserFocus: false },
      cards: [{ id: 'b1', type: 'browser', url: START_URI }],
      strokes: [],
    },
  }), true);
  // Returning user with real cards or entered Desk lands right back on their Desk
  assert.equal(FirstRun.shouldLaunchIntoBrowserFocus({
    lifecycle: { mode: 'desk' },
    deskSession: {
      surface: { mode: 'desk', initialBrowserFocus: false, hasEnteredDesk: true },
      cards: [{ id: 'b1', type: 'browser', url: 'https://example.com' }],
    },
  }), false);
  assert.equal(FirstRun.shouldLaunchIntoBrowserFocus({
    lifecycle: { mode: 'desk' },
    deskSession: {
      surface: { mode: 'desk', initialBrowserFocus: false },
      cards: [{ id: 'm1', type: 'memo', text: '메모' }],
    },
  }), false);
  // Crash recovery protection never hides recovery UI behind Browser Focus
  assert.equal(FirstRun.shouldLaunchIntoBrowserFocus({ recoveryProtected: true }), false);

  // Launch plan guarantees crisp 1.0x full-viewport Focus Mode with empty canvas arrows suppressed
  const plan = FirstRun.buildBrowserFocusLaunchPlan({ viewport: { width: 1440, height: 900 }, existingBrowserCardId: 'egd-browser-1' });
  assert.deepEqual(plan, {
    mode: 'focus',
    zoom: 1,
    fullViewport: true,
    chromeHidden: true,
    suppressEmptyCanvasArrows: true,
    startUri: START_URI,
    reuseCardId: 'egd-browser-1',
    viewport: { width: 1440, height: 900 },
    focusUrlInput: true,
  });
});

test('Wave 3-B: exiting initial Browser Focus produces a balanced starter Desk plan with live Browser card and Side Space ready', () => {
  // Desktop 1440x900 with no other cards -> live Browser framed cleanly left of Side Space quick-start, zero empty-void arrows
  const desktop = FirstRun.buildFirstDeskRevealPlan({
    viewport: { width: 1440, height: 900 },
    browserCard: { x: 120, y: 80, width: 760, height: 540 },
    hasOtherCards: false,
    sideDockHasTabs: false,
    sideDockWidth: 420,
    reducedMotion: false,
  });
  assert.equal(desktop.suppressCanvasHintArrows, true);
  assert.equal(desktop.camera.zoom, 1);
  assert.deepEqual(desktop.browserRect, { x: 120, y: 80, width: 760, height: 540 });
  assert.equal(desktop.sideDock.action, 'open-empty-quickstart');
  assert.equal(desktop.sideDock.recommendedLayoutMode, 'stack');
  assert.equal(desktop.sideDock.reservedRightPx, 420);
  assert.deepEqual(desktop.sideDock.quickStartActions, ['chat', 'memo', 'ontology', 'brief']);
  assert.deepEqual(desktop.transition, { animate: true, durationMs: 220 });
  // Browser screen rect fits cleanly inside the canvas area to the left of the 420px Side-Dock
  const screenLeft = desktop.browserRect.x * desktop.camera.zoom + desktop.camera.pan.x;
  const screenRight = screenLeft + desktop.browserRect.width * desktop.camera.zoom;
  assert.ok(screenLeft >= 88, `screenLeft (${screenLeft}) clears left rail`);
  assert.ok(screenRight <= 1440 - 420 - 20, `screenRight (${screenRight}) clears Side Space`);

  // Narrow viewport (< 1024px) keeps Side Space ready-collapsed so Browser card stays comfortable
  const narrow = FirstRun.buildFirstDeskRevealPlan({
    viewport: { width: 900, height: 700 },
    hasOtherCards: false,
    sideDockHasTabs: false,
    reducedMotion: true,
  });
  assert.equal(narrow.sideDock.action, 'ready-collapsed');
  assert.equal(narrow.sideDock.reservedRightPx, 0);
  assert.deepEqual(narrow.transition, { animate: false, durationMs: 0 });

  // Existing Side-Dock tabs are preserved without overwriting
  const withDock = FirstRun.buildFirstDeskRevealPlan({
    viewport: { width: 1440, height: 900 },
    sideDockHasTabs: true,
    sideDockWidth: 460,
  });
  assert.equal(withDock.sideDock.action, 'preserve');
  assert.equal(withDock.sideDock.reservedRightPx, 460);

  // Start page marks browser-first surface and script stays resilient if button is absent
  assert.match(startPage, /<main data-egd-start-surface="browser-first">/);
  assert.match(startPage, /data-testid="start-desk-entry"/);
  const sent = [];
  class CustomEvent { constructor(type, init) { this.type = type; this.bubbles = init?.bubbles === true; } }
  compileFunction(startScript, ['document', 'CustomEvent'])(
    { getElementById: () => null, dispatchEvent: ev => { sent.push(ev.type); return true; } },
    CustomEvent,
  );
  assert.deepEqual(sent, [FirstRun.START_PAGE_READY_EVENT]);
});
