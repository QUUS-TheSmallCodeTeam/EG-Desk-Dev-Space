// 임시 이름(승인 대기): Lane browser-connector-scroll-audit-1216 deterministic regression tests.
// Covers Browser Card wheel-lock / frame actor lifecycle, Browser Agent runtime / security /
// coordinate / cross-realm / prototype safety, and Canvas Connectors / Marquee edge cases.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEMO_ROOT = process.env.EGDESK_BCS_AUDIT_ROOT
  ? path.resolve(process.env.EGDESK_BCS_AUDIT_ROOT)
  : path.resolve(HERE, '..');
const OVERLAY_RES = path.join(DEMO_ROOT, 'overlay', 'resources');
const SURFACE_JS = fs.readFileSync(path.join(DEMO_ROOT, 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8');

const importRes = (name) => import(`file://${path.join(OVERLAY_RES, name)}`);

// Minimal Gecko shims for actor classes in Node-only test runs.
const sharedStore = new Map();
globalThis.JSWindowActorChild ||= class JSWindowActorChild {
  get contentWindow() { return this.testWindow ?? null; }
  set contentWindow(v) { this.testWindow = v; }
  get browsingContext() { return this.testBrowsingContext ?? null; }
  set browsingContext(v) { this.testBrowsingContext = v; }
};
globalThis.JSWindowActorParent ||= class JSWindowActorParent {};
globalThis.Services ||= {
  cpmm: { sharedData: { get: (k) => sharedStore.get(k) } },
  ppmm: { sharedData: { set: (k, v) => sharedStore.set(k, v), flush() {} } },
};

const ScrollFrames = await importRes('EGDeskCardScrollFrames.sys.mjs');
const { EGDeskCardScrollChild } = await importRes('EGDeskCardScrollChild.sys.mjs');
const { EGDeskBrowserAgentRuntimeChild } = await importRes('EGDeskBrowserAgentRuntimeChild.sys.mjs');
const { EGDeskBrowserAgentRuntimeParent } = await importRes('EGDeskBrowserAgentRuntimeParent.sys.mjs');
const AccountCtx = await importRes('EGDeskBrowserAccountContext.sys.mjs');
const StepsView = await importRes('EGDeskBrowserStepsView.sys.mjs');
const BrowserGrant = await importRes('EGDeskBrowserGrant.sys.mjs');
const Connectors = await importRes('EGDeskCanvasConnectors.sys.mjs');
const Marquee = await importRes('EGDeskCanvasMarquee.sys.mjs');

// ============================================================================
// Track 1: Browser Card Wheel-Lock & Frame Actor Lifecycle
// ============================================================================

test('T1.1: CardWheelLockRegistry.forget prunes browser even after browsingContext is torn down or replaced', () => {
  const sets = [];
  const shared = { set(k, v) { sets.push({ k, v }); }, flush() {} };
  const reg = ScrollFrames.createCardWheelLockRegistry({ sharedData: shared });
  const mkGlobal = () => ({ getActor: () => ({ sendAsyncMessage() {} }) });
  const browserA = { browsingContext: { browserId: 101, currentWindowGlobal: mkGlobal(), children: [] } };
  const browserB = { browsingContext: { browserId: 102, currentWindowGlobal: mkGlobal(), children: [] } };
  reg.setLock(browserA, true);
  reg.setLock(browserB, true);
  assert.deepEqual(sets.at(-1).v, [101, 102]);

  // Simulate DOM removal / frameLoader teardown BEFORE forget() is called.
  browserA.browsingContext = null;
  reg.forget(browserA);
  assert.deepEqual(sets.at(-1).v, [102], 'torn-down browserA must be pruned from sharedData immediately');

  // Simulate browsingContext swap (browserId changed) BEFORE forget() is called.
  browserB.browsingContext = { browserId: 999, currentWindowGlobal: mkGlobal(), children: [] };
  reg.forget(browserB);
  assert.deepEqual(sets.at(-1).v, [], 'swapped browserB must also be pruned from sharedData');
});

test('T1.2: forgetBrowserWheelLock is exported and wired in surface cleanupCard for close & board switch', () => {
  assert.equal(typeof ScrollFrames.forgetBrowserWheelLock, 'function');
  const sets = [];
  const prevPpmm = globalThis.Services.ppmm;
  globalThis.Services.ppmm = { sharedData: { set(k, v) { sets.push({ k, v }); }, flush() {} } };
  try {
    const browser = { browsingContext: { browserId: 777, currentWindowGlobal: { getActor: () => ({ sendAsyncMessage() {} }) }, children: [] } };
    ScrollFrames.setBrowserWheelLock(browser, true);
    browser.browsingContext = null;
    ScrollFrames.forgetBrowserWheelLock(browser);
    assert.deepEqual(sets.at(-1)?.v, []);
  } finally {
    globalThis.Services.ppmm = prevPpmm;
  }

  // Verify spawnBrowserCard cleanupCard invokes forgetBrowserWheelLock(xulBrowser)
  const start = SURFACE_JS.indexOf('const cleanupCard = () => {');
  assert.ok(start > 0);
  const end = SURFACE_JS.indexOf("console.warn(TAG, 'browser Desk Window spawned'", start);
  const cleanupBody = SURFACE_JS.slice(start, end);
  assert.match(cleanupBody, /EGDeskCardScrollFrames\.sys\.mjs'\)\.forgetBrowserWheelLock\?\.\(xulBrowser\)/);
});

test('T1.3: publish() does not poison dedup cache when sharedData.set throws transiently', () => {
  let failOnce = true;
  const sets = [];
  const shared = {
    set(k, v) {
      if (failOnce) { failOnce = false; throw new Error('transient IPC error'); }
      sets.push({ k, v });
    },
    flush() {},
  };
  const reg = ScrollFrames.createCardWheelLockRegistry({ sharedData: shared });
  const browser = { browsingContext: { browserId: 55, currentWindowGlobal: { getActor: () => ({ sendAsyncMessage() {} }) }, children: [] } };
  reg.setLock(browser, true);
  assert.equal(sets.length, 0);
  // Retry with same state MUST publish instead of being suppressed by a poisoned cache.
  reg.setLock(browser, true);
  assert.deepEqual(sets, [{ k: ScrollFrames.WHEEL_LOCK_SHARED_KEY, v: [55] }]);
});

test('T1.4: browserBrowsingContexts & sendToFrames survive discarded subframes and closed windowGlobals', () => {
  const sent = [];
  let closedGetActorCalled = false;
  const healthyGlobal = {
    isClosed: false,
    getActor: () => ({ sendAsyncMessage: (m, d) => sent.push({ m, d }) }),
  };
  const closedGlobal = {
    isClosed: true,
    getActor: () => { closedGetActorCalled = true; throw new Error('InvalidStateError'); },
  };
  const throwingChildrenCtx = {
    currentWindowGlobal: healthyGlobal,
    get children() { throw new Error('AbortError: browsing context discarded'); },
  };
  const throwingGlobalCtx = {
    get currentWindowGlobal() { throw new Error('InvalidStateError'); },
    children: [],
  };
  const closedCtx = { currentWindowGlobal: closedGlobal, children: [] };
  const top = {
    browserId: 88,
    currentWindowGlobal: healthyGlobal,
    children: [throwingChildrenCtx, throwingGlobalCtx, closedCtx],
  };
  const reg = ScrollFrames.createCardWheelLockRegistry({ sharedData: { set() {}, flush() {} } });
  const res = reg.setLock({ browsingContext: top }, true);
  assert.equal(res.ok, true);
  assert.equal(res.sent, 2, 'top + healthy child both receive SetWheelLock despite sibling throws');
  assert.equal(res.skipped, 2, 'throwing and closed globals skipped cleanly');
  assert.equal(closedGetActorCalled, false, 'isClosed windowGlobal is skipped without calling getActor');
  assert.equal(sent.length, 2);

  // Dead browser wrapper throwing on browsingContext getter returns ok:false instead of throwing.
  const deadBrowser = { get browsingContext() { throw new Error('dead wrapper'); } };
  assert.equal(reg.setLock(deadBrowser, true).ok, false);
  assert.deepEqual(ScrollFrames.browserBrowsingContexts(deadBrowser), []);
});

test('T1.5: EGDeskCardScrollChild survives throwing contentWindow in didDestroy, retries fallback head, clamps Infinity metrics', () => {
  // 1) Throwing contentWindow in didDestroy must not throw.
  class ThrowingChild extends EGDeskCardScrollChild {
    constructor() { super(); this.throwNow = false; this.fakeWin = null; }
    get contentWindow() {
      if (this.throwNow) throw new Error('InvalidStateError: actor destroyed');
      return this.fakeWin;
    }
  }
  const child = new ThrowingChild();
  let removed = 0;
  child.fakeWin = {
    document: { head: null, getElementById: () => null },
    addEventListener() {},
    removeEventListener() { removed += 1; },
  };
  child.receiveMessage({ name: ScrollFrames.SET_WHEEL_LOCK_MESSAGE, data: { locked: true } });
  child.throwNow = true;
  assert.doesNotThrow(() => child.didDestroy(), 'didDestroy must catch throwing contentWindow');
  assert.equal(removed, 0);

  // 2) Fallback style retries once doc.head exists (not stuck when head was initially null).
  const headChildren = [];
  const doc = {
    head: null,
    getElementById: (id) => headChildren.find((n) => n.id === id) || null,
    createElement: () => ({ id: '', textContent: '', remove() { headChildren.length = 0; } }),
  };
  const child2 = new EGDeskCardScrollChild();
  child2.testWindow = { document: doc, addEventListener() {}, removeEventListener() {} };
  child2.receiveMessage({ name: 'EGDeskCardScroll:Metrics', data: { hideNativeScrollbar: true } });
  assert.equal(headChildren.length, 0);
  doc.head = { appendChild(n) { headChildren.push(n); } };
  child2.receiveMessage({ name: 'EGDeskCardScroll:Metrics', data: { hideNativeScrollbar: true } });
  assert.equal(headChildren.length, 1, 'fallback style attaches once doc.head appears');

  // 3) Non-finite scrollHeight/clientHeight never produces NaN metrics.
  const child3 = new EGDeskCardScrollChild();
  child3.testWindow = {
    document: { scrollingElement: { scrollHeight: Infinity, clientHeight: Infinity, scrollTop: NaN } },
  };
  const m = child3.receiveMessage({ name: 'EGDeskCardScroll:Metrics', data: {} });
  assert.equal(Number.isFinite(m.scrollTop), true);
  assert.equal(Number.isFinite(m.maxScroll), true);
  assert.equal(m.maxScroll, 0);
});

// ============================================================================
// Track 2: Browser Agent Runtime, Security, Coordinate & Prototype Safety
// ============================================================================

test('T2.1: EGDeskBrowserAgentRuntimeChild.didDestroy disconnects MutationObserver and clears strong DOM refs', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild();
  let disconnected = 0;
  const doc = {
    nodeType: 9,
    title: 'T',
    readyState: 'complete',
    documentElement: {},
    body: {},
    activeElement: null,
    querySelectorAll: () => [],
  };
  doc.activeElement = doc.body;
  actor.document = doc;
  actor.contentWindow = {
    location: { href: 'https://example.test/' },
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    MutationObserver: class {
      observe() {}
      disconnect() { disconnected += 1; }
      takeRecords() { return []; }
    },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  };
  actor.observationState();
  const fakeNode = { ownerDocument: doc, isConnected: true };
  const ref = actor.elementRef(fakeNode);
  actor.retainLiveRefs([ref]);
  actor.lastGuardedFill = { ref, node: fakeNode };
  assert.equal(actor.liveRefs.size, 1);
  assert.equal(typeof actor.didDestroy, 'function');
  actor.didDestroy();
  assert.equal(disconnected, 1, 'MutationObserver disconnected on didDestroy');
  assert.equal(actor.observer, null);
  assert.equal(actor.observedDocument, null);
  assert.equal(actor.lastGuardedFill, null);
  assert.equal(actor.liveRefs.size, 0);
  assert.equal(actor.nodeByRef.size, 0);
  assert.equal(actor.frameByKey.size, 0);
});

test('T2.2: navigationFacts blocks non-web schemes & credentials in GET form submitUrl and survives malformed action', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild();
  actor.roleFor = () => 'button';
  actor.isSensitiveControl = () => false;
  const doc = { URL: 'https://bank.example.test/page', baseURI: 'https://bank.example.test/page' };
  const mkSubmit = (action) => {
    const submit = {
      tagName: 'BUTTON',
      ownerDocument: doc,
      getAttribute: (name) => (name === 'type' ? 'submit' : null),
      closest: () => null,
    };
    submit.form = {
      getAttribute: (name) => (name === 'method' ? 'get' : name === 'action' ? action : null),
      elements: [{ tagName: 'INPUT', getAttribute: (n) => (n === 'name' ? 'q' : 'text'), value: 'ok' }, submit],
    };
    return submit;
  };
  for (const badAction of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'chrome://browser/content/browser.xhtml',
    'about:config',
    'data:text/html,<h1>x</h1>',
    'https://user:pass@bank.example.test/go',
    'http://[invalid-host',
  ]) {
    const facts = actor.navigationFacts(mkSubmit(badAction));
    assert.ok(facts && facts.form, `form facts retained for ${badAction}`);
    assert.equal(facts.form.submitUrl, null, `disallowed/invalid GET submitUrl must be null: ${badAction}`);
  }
  const okFacts = actor.navigationFacts(mkSubmit('/search'));
  assert.equal(okFacts.form.submitUrl, 'https://bank.example.test/search?q=ok');
});

test('T2.3: BrowserAgentRuntimeChild guards NaN/Infinity rects, zero-size viewports, and fractional DPR', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild();
  const doc = {
    nodeType: 9,
    documentElement: {},
    body: {},
    elementFromPoint(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('non-finite point');
      return null;
    },
  };
  actor.document = doc;
  actor.contentWindow = {
    location: { href: 'https://example.test/' },
    innerWidth: 0,
    innerHeight: 480,
    devicePixelRatio: 1.25,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };

  // NaN rect must NOT be considered visible!
  const nanNode = {
    ownerDocument: doc,
    getBoundingClientRect: () => ({ left: NaN, top: 10, width: NaN, height: 20 }),
  };
  assert.equal(actor.isVisible(nanNode), false);
  assert.equal(actor.inViewCenter({ left: NaN, top: 0, width: 100, height: 20 }, { innerWidth: 800, innerHeight: 600 }), null);

  // Zero-size / negative / NaN viewport must return null (outside-viewport), never a click point!
  const okRect = { left: 10, top: 10, width: 100, height: 30 };
  assert.equal(actor.inViewCenter(okRect, { innerWidth: 0, innerHeight: 480 }), null);
  assert.equal(actor.inViewCenter(okRect, { innerWidth: 800, innerHeight: 0 }), null);
  assert.equal(actor.inViewCenter(okRect, { innerWidth: -10, innerHeight: 480 }), null);
  assert.equal(actor.inViewCenter(okRect, { innerWidth: NaN, innerHeight: 480 }), null);
  // Minimal mock view omitting both dimensions still falls back safely.
  assert.deepEqual(actor.inViewCenter(okRect, {}), { x: 60, y: 25 });

  // hitTest on zero-size viewport and NaN rect returns outside-viewport without calling elementFromPoint(NaN, NaN).
  const okNode = { ownerDocument: doc, getBoundingClientRect: () => okRect };
  assert.deepEqual(actor.hitTest(okNode), { topmost: false, blocker: null, reason: 'outside-viewport' });
  actor.contentWindow.innerWidth = 800;
  assert.deepEqual(actor.hitTest(nanNode), { topmost: false, blocker: null, reason: 'outside-viewport' });

  // observationState clamps Infinity/negative viewport/DPR, preserves valid fractional DPR.
  actor.contentWindow.innerWidth = Infinity;
  actor.contentWindow.innerHeight = -50;
  actor.contentWindow.devicePixelRatio = Infinity;
  const badState = actor.observationState();
  assert.deepEqual(badState.viewport, { width: 0, height: 0, devicePixelRatio: 1 });

  actor.contentWindow.innerWidth = 1024;
  actor.contentWindow.innerHeight = 768;
  actor.contentWindow.devicePixelRatio = 1.25;
  assert.deepEqual(actor.observationState().viewport, { width: 1024, height: 768, devicePixelRatio: 1.25 });
  assert.deepEqual(actor.roundedBounds({ left: NaN, top: Infinity, width: NaN, height: -5 }), { x: 0, y: 0, width: 0, height: 0 });
});

test('T2.4: labelFor survives detached nodes and environments without globalThis.CSS', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild();
  const prevCss = globalThis.CSS;
  try {
    delete globalThis.CSS;
    const nodeWithId = {
      tagName: 'INPUT',
      id: 'email-field',
      ownerDocument: { querySelector: () => ({ textContent: '이메일 주소' }) },
      getAttribute: () => null,
      getRootNode: () => ({}),
    };
    assert.equal(actor.labelFor(nodeWithId), '이메일 주소');

    // Detached node with aria-labelledby and null ownerDocument must not throw TypeError.
    const detached = {
      tagName: 'BUTTON',
      id: 'btn-1',
      ownerDocument: null,
      innerText: '확인',
      getAttribute: (n) => (n === 'aria-labelledby' ? 'lbl-missing' : null),
      getRootNode() { return this; },
    };
    assert.equal(actor.labelFor(detached), '확인');
  } finally {
    if (prevCss !== undefined) globalThis.CSS = prevCss;
  }
});

test('T2.5: textSegments and interactiveElements bound traversal on huge DOMs and Infinity limit', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild();
  let textSteps = 0;
  const hiddenParent = {
    tagName: 'DIV',
    hidden: true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20 }),
  };
  const doc = {
    nodeType: 9,
    body: {},
    documentElement: {},
    createTreeWalker(_root, _what, filter) {
      return {
        nextNode() {
          while (textSteps < 50000) {
            textSteps += 1;
            const candidate = { nodeValue: `hidden-${textSteps}`, parentElement: hiddenParent };
            if (filter.acceptNode(candidate) === 1) return candidate;
            if (textSteps > 25000) return null; // safety guard in test fake
          }
          return null;
        },
      };
    },
  };
  actor.document = doc;
  actor.contentWindow = {
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };
  const segs = actor.textSegments(doc, Infinity, { roots: [doc], candidates: [], inaccessibleFrames: [], truncated: false });
  assert.deepEqual(segs, []);
  // Must stop at MAX_TEXT_MATCH_NODES (20000) + 1 instead of running past 25000!
  // Note: because fake walker checks acceptNode until nextNode returns null, verify acceptNode rejects past 20000.
  let visitedVisibleChecks = 0;
  actor.isVisible = () => { visitedVisibleChecks += 1; return false; };
  textSteps = 0;
  actor.textSegments(doc, Infinity, { roots: [doc], candidates: [], inaccessibleFrames: [], truncated: false });
  assert.ok(visitedVisibleChecks <= 20000, `expected <= 20000 visibility checks, got ${visitedVisibleChecks}`);

  // interactiveElements bounds candidate scans & Infinity limit
  let elemChecks = 0;
  actor.isVisible = () => { elemChecks += 1; return false; };
  const hugeCandidates = Array.from({ length: 25000 }, () => ({ tagName: 'BUTTON' }));
  actor.interactiveElements(doc, Infinity, { roots: [doc], candidates: hugeCandidates });
  assert.equal(elemChecks, 20000, 'interactiveElements stops at MAX_SCAN_ELEMENTS');
});

test('T2.6: EGDeskBrowserAgentRuntimeParent.captureScreenshot handles null or zero-size drawSnapshot cleanly', async () => {
  const parent = new EGDeskBrowserAgentRuntimeParent();
  const ticketed = parent.ticketedQuery('snapshot', { options: { screenshot: {} } });
  const doc = { nodePrincipal: { isSystemPrincipal: true }, defaultView: null };
  const win = { document: doc };
  doc.defaultView = win;
  const browser = {
    localName: 'browser',
    isConnected: true,
    ownerDocument: doc,
    browsingContext: { id: 42 },
    closest: () => ({ isConnected: true }),
  };
  const ctx = { id: 42, embedderElement: browser };
  ctx.top = ctx;
  parent.browsingContext = ctx;
  parent.manager = {
    innerWindowId: 7,
    isClosed: false,
    isCurrentGlobal: true,
    drawSnapshot: async () => null,
  };
  parent.sendQuery = async () => ({ innerWindowId: 7 });

  const res = await parent.captureScreenshot({ ticket: ticketed.options.screenshot.ticket });
  assert.deepEqual(res, { send: false, reason: 'capture-failed' });
});

test('T2.7: EGDeskBrowserAccountContext resists constructor host crash and cross-realm Set in pruneSiteDefaults', () => {
  const SCOPE = '11111111-2222-4333-8444-555555555555';
  const KEY_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  let store = AccountCtx.normalizeSiteDefaults(null, { profileScopeId: SCOPE });
  store = AccountCtx.setSiteDefault(store, 'example.com', { mode: 'always', context: { kind: 'container', browserIdentityKey: KEY_A } });

  // Visiting http://constructor/ must NOT hit Object.prototype.constructor and throw TypeError!
  assert.deepEqual(AccountCtx.resolveSiteDefault(store, 'http://constructor/'), { mode: 'ask', site: 'constructor' });
  const picker = AccountCtx.accountPickerModel({ currentUserContextId: 0, contexts: [], url: 'http://constructor/', store });
  assert.equal(picker.site, 'constructor');
  assert.equal(picker.siteDefault, 'ask');

  // Cross-realm Set (simulating Firefox ChromeUtils.importESModule vs browser chrome window)
  const crossRealmSet = vm.runInNewContext(`new Set([${JSON.stringify(KEY_A)}])`);
  assert.equal(crossRealmSet instanceof Set, false, 'sanity: cross-realm Set fails instanceof Set');
  const pruned = AccountCtx.pruneSiteDefaults(store, crossRealmSet);
  assert.deepEqual(Object.keys(pruned.sites), ['example.com'], 'cross-realm Set must preserve valid container site defaults');
});

test('T2.8: Prototype-lookup safety in StepsView and fail-closed clock/IPv6 checks in BrowserGrant', () => {
  assert.equal(StepsView.browserStepOp('constructor'), 'other');
  assert.equal(StepsView.browserStepOp('toString'), 'other');
  assert.equal(StepsView.browserEngineName('constructor'), '대화 모델');
  const handoffLine = StepsView.browserStepLine({ op: 'handoff', reason: 'constructor', status: 'toString', ok: true });
  assert.equal(handoffLine.line, '대화 모델이 이어받음');
  const scrollCaption = StepsView.browserActionCaption({ action: { type: 'scroll', direction: 'constructor' } });
  assert.equal(scrollCaption, '대화 모델 · 스크롤');

  // BrowserGrant fail-closed on NaN now / NaN or negative idleMs, and IPv6 with dots
  const binding = {
    cardEpoch: 1, profileId: 'p1', userContextId: 0,
    accountId: 'a1', engineAccountKey: 'k1', authorityEpoch: 1,
    url: 'https://example.com/',
  };
  const grant = BrowserGrant.browserGrantRecord({ clientThreadId: 't1', cardId: 'c1', current: binding, now: 1000 });
  assert.equal(BrowserGrant.browserGrantState(grant, binding, { now: NaN }).valid, false);
  assert.equal(BrowserGrant.browserGrantState(grant, binding, { now: 1000, idleMs: NaN }).valid, false);
  assert.equal(BrowserGrant.browserGrantState(grant, binding, { now: 1000, idleMs: -1 }).valid, false);
  assert.deepEqual(BrowserGrant.browserSitePatterns('[::ffff:127.0.0.1]'), ['[::ffff:127.0.0.1]']);
});

// ============================================================================
// Track 3: Canvas Connectors & Marquee Edge Cases
// ============================================================================

function makeFakeDom() {
  const makeNode = (tag, ns = null) => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      namespaceURI: ns,
      id: '',
      type: '',
      hidden: false,
      textContent: '',
      style: {},
      children: [],
      parentNode: null,
      isConnected: true,
      get firstChild() { return node.children[0] || null; },
      get className() { return Array.from(classes).join(' '); },
      set className(val) {
        classes.clear();
        for (const cls of String(val || '').split(/\s+/).filter(Boolean)) classes.add(cls);
      },
      classList: {
        add(...list) { for (const c of list) classes.add(c); },
        remove(...list) { for (const c of list) classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'class') node.className = String(v); if (k === 'id') node.id = String(v); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) { if (child.parentNode) child.parentNode.removeChild(child); child.parentNode = node; node.children.push(child); return child; },
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        const idx = node.children.indexOf(ref);
        if (idx >= 0) node.children.splice(idx, 0, child); else node.children.push(child);
        return child;
      },
      removeChild(child) { const idx = node.children.indexOf(child); if (idx >= 0) node.children.splice(idx, 1); child.parentNode = null; return child; },
      replaceChildren(...items) { for (const c of node.children) c.parentNode = null; node.children = []; for (const item of items) node.appendChild(item); },
      remove() { if (node.parentNode) node.parentNode.removeChild(node); node.isConnected = false; },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      removeEventListener(type, fn) { const l = listeners.get(type); if (!l) return; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (sel.startsWith('.') && c.classList.contains(sel.slice(1))) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
    };
    return node;
  };
  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn); },
    removeEventListener(type, fn) { const l = winListeners.get(type); if (!l) return; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    dispatch(type, ev = {}) {
      const event = { type, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(winListeners.get(type) || [])]) fn(event);
    },
  };
  return { doc: { createElement: (t) => makeNode(t), createElementNS: (ns, t) => makeNode(t, ns) }, win };
}

test('T3.1: normalizeConnectorEndpoint rejects empty-after-prefix IDs and self-loops', () => {
  assert.equal(Connectors.normalizeConnectorEndpoint('card:'), null);
  assert.equal(Connectors.normalizeConnectorEndpoint('frame:'), null);
  assert.equal(Connectors.normalizeConnectorEndpoint('card:   '), null);
  assert.equal(Connectors.normalizeCanvasConnector({ from: 'card:', to: 'card-2' }), null);
  assert.equal(Connectors.normalizeCanvasConnector({ from: 'card-1', to: 'card-1' }), null);
  assert.equal(Connectors.normalizeConnectorEndpoint('card-1', 'bogus').kind, 'card');
});

test('T3.2: Connector store hydrate & remapTargetIds deduplicate duplicate endpoint pairs and stay prototype-safe', () => {
  const store = Connectors.createCanvasConnectorStore({ now: () => 5000 });
  const count = store.hydrate({
    version: 1,
    connectors: [
      null,
      { from: 'card:', to: 'card-b' },
      { from: 'card-a', to: 'card-a', label: 'self' },
      { id: 'dup-1', from: 'card-a', to: 'card-b', label: '초안' },
      { id: 'dup-2', from: 'card-a', to: 'card-b', label: '최종' },
      { id: '__proto__', from: '__proto__', to: 'constructor', label: 'proto' },
    ],
  });
  assert.equal(count, 2, 'duplicate (card-a -> card-b) collapses to 1 plus valid proto-id entry');
  assert.equal(store.findBetween('card-a', 'card-b')?.id, 'dup-2');
  assert.equal(({}).polluted, undefined);

  // Remap causing two distinct connectors to land on the same (from, to) collapses to 1
  const store2 = Connectors.createCanvasConnectorStore({ now: () => 6000 });
  store2.addConnector({ id: 'r1', from: 'old-1', to: 'target', label: '하나' });
  store2.addConnector({ id: 'r2', from: 'old-2', to: 'target', label: '둘' });
  store2.remapTargetIds({ 'old-1': 'merged', 'old-2': 'merged' });
  assert.equal(store2.size(), 1, 'remapped duplicate endpoint connectors must deduplicate');
  assert.equal(store2.listConnectors()[0].updatedAt, 6000, 'remap uses injected clock');
});

test('T3.3: Controller blocks dangling connectors when source disappears in Connect Mode or mid-drag, and survives null clientToWorld', () => {
  const { doc, win } = makeFakeDom();
  const canvasLayer = doc.createElement('div');
  const cardA = doc.createElement('div');
  const cardB = doc.createElement('div');
  const rects = new Map([
    ['card:card-a', { x: 80, y: 120, width: 240, height: 140 }],
    ['card:card-b', { x: 440, y: 120, width: 240, height: 140 }],
  ]);
  let badWorld = false;
  const ctrl = Connectors.createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer,
    getTargetRect: (kind, id) => rects.get(`${kind}:${id}`) || null,
    listTargets: () => [...rects.entries()].map(([k, rect]) => {
      const [kind, id] = k.split(':');
      return { kind, id, element: id === 'card-a' ? cardA : cardB, rect };
    }),
    clientToWorld: (x, y) => (badWorld ? null : { x, y }),
  });

  // 1) Connect Mode: delete card-a after selecting it as source -> clicking card-b must NOT create a dangling connector!
  ctrl.setConnectMode(true);
  assert.equal(ctrl.handleTargetClickInConnectMode('card', 'card-a'), true);
  rects.delete('card:card-a');
  assert.equal(ctrl.handleTargetClickInConnectMode('card', 'card-b'), true);
  assert.equal(ctrl.store.size(), 0, 'deleted connectSource must not produce a dangling connector');
  assert.equal(ctrl.getConnectSource()?.id, 'card-b', 'clicked live card becomes the new source');
  ctrl.setConnectMode(false);

  // 2) Mid-drag: null clientToWorld does not throw, and deleting source mid-drag blocks dangling drop!
  rects.set('card:card-a', { x: 80, y: 120, width: 240, height: 140 });
  assert.equal(ctrl.beginPortDrag({ kind: 'card', id: 'card-a', side: 'right' }, { clientX: 320, clientY: 190 }), true);
  badWorld = true;
  assert.doesNotThrow(() => win.dispatch('pointermove', { clientX: 500, clientY: 180 }));
  badWorld = false;
  rects.delete('card:card-a');
  win.dispatch('pointerup', { clientX: 500, clientY: 180 });
  assert.equal(ctrl.store.size(), 0, 'deleting source card mid-drag must not create a dangling connector');

  // 3) clearTargetInteraction cancels drag / clears connectSource for a removed target
  rects.set('card:card-a', { x: 80, y: 120, width: 240, height: 140 });
  ctrl.setConnectMode(true);
  ctrl.handleTargetClickInConnectMode('card', 'card-a');
  assert.equal(ctrl.clearTargetInteraction('card', 'card-a'), true);
  assert.equal(ctrl.getConnectSource(), null);

  // 4) Surface wires clearTargetInteraction & inline editor cleanup on remove / removeForTarget / hydrate
  const rtStart = SURFACE_JS.indexOf('removeForTarget: (kind, id) => {');
  assert.ok(rtStart > 0);
  const rtSlice = SURFACE_JS.slice(rtStart, rtStart + 1000);
  assert.match(rtSlice, /controller\.clearTargetInteraction\?\.\(kind, id\)/);
  assert.match(rtSlice, /closeInlineLabelEditor\(\)/);
  ctrl.dispose();
});

test('T3.4: Zero-distance rects, co-anchor fan-out arrowhead angles, and non-finite pill placement stay finite & accurate', () => {
  // Identical overlapping rects produce finite Bezier & finite angles (zero NaN).
  const identical = { x: 100, y: 100, width: 240, height: 140 };
  const g0 = Connectors.computeCanvasConnectorPath(identical, identical);
  assert.equal(g0.d.includes('NaN'), false);
  assert.equal(Number.isFinite(g0.angleDeg), true);
  assert.equal(Number.isFinite(g0.startAngleDeg), true);

  // Non-finite rawPillPos & negative/NaN tightLiftPx fall back to geom.midpoint & 24.
  const horiz = Connectors.computeCanvasConnectorPath(
    { x: 100, y: 200, width: 200, height: 120 },
    { x: 380, y: 200, width: 200, height: 120 },
  );
  const placed = Connectors.resolveConnectorPillPlacement(horiz, { x: NaN, y: Infinity }, { label: '근거', tightLiftPx: NaN });
  assert.equal(placed.x, horiz.midpoint.x);
  assert.equal(placed.y, horiz.midpoint.y - 24);

  // layoutConnectorLabelPills ignores non-finite midpoints instead of colliding at (0,0).
  const pillMap = Connectors.layoutConnectorLabelPills([
    { id: 'bad', label: '이상', midpoint: { x: NaN, y: 10 } },
    { id: 'ok', label: '정상', midpoint: { x: 200, y: 100 } },
  ]);
  assert.equal(pillMap.has('bad'), false);
  assert.deepEqual(pillMap.get('ok'), { x: 200, y: 100 });

  // Co-anchor fan-out updates arrowhead angleDeg so arrow aligns with slanted fanned curve!
  const { doc, win } = makeFakeDom();
  const layer = doc.createElement('div');
  const proxyRect = { x: 100, y: 200, width: 200, height: 120, _collapsedProxyFrameId: 'ef-1' };
  const targetRect = { x: 500, y: 200, width: 200, height: 120 };
  const ctrl = Connectors.createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer: layer,
    getTargetRect: (_kind, id) => (id === 'target' ? targetRect : proxyRect),
    listTargets: () => [],
  });
  ctrl.store.addConnector({ id: 'fan-1', from: 'a1', to: 'target', label: '첫째' });
  ctrl.store.addConnector({ id: 'fan-2', from: 'a2', to: 'target', label: '둘째' });
  assert.equal(ctrl.syncAll(), 2);
  const arrows = layer.querySelectorAll('.egd-desk-connector-arrow');
  assert.equal(arrows.length, 2);
  // Each fanned arrow approaches at a non-zero slope, so the two wing Y coords are NOT symmetric around tip Y!
  const parsePts = (s) => s.split(' ').map((p) => p.split(',').map(Number));
  const [tip, w1, w2] = parsePts(arrows[0].getAttribute('points'));
  assert.ok(Math.abs((w1[1] + w2[1]) / 2 - tip[1]) > 0.2,
    `co-anchor fan-out arrowhead must tilt with curve tangent (got ${arrows[0].getAttribute('points')})`);
  ctrl.dispose();
});

test('T3.5: EGDeskCanvasMarquee handles IME Process+Escape, throwing getBoundingClientRect, negative minDragPx, and null ctx', () => {
  assert.equal(Marquee.isMarqueeCancelKey({ key: 'Process', code: 'Escape' }), false);
  assert.equal(Marquee.isMarqueeCancelKey({ key: 'Escape', code: 'Escape' }), true);

  // Negative / NaN minDragPx must not treat a 0x0 click as having area!
  assert.equal(Marquee.computeMarqueeRect(50, 50, 50, 50, { minDragPx: -5 }).hasArea, false);
  assert.equal(Marquee.computeMarqueeRect(50, 50, 50, 50, { minDragPx: NaN }).hasArea, false);

  // Throwing getBoundingClientRect on one dead candidate must not abort hitting live candidates!
  const rect = Marquee.computeMarqueeRect(0, 0, 200, 200);
  const badNode = { isConnected: true, getBoundingClientRect() { throw new Error('dead node'); } };
  const goodNode = { isConnected: true, getBoundingClientRect: () => ({ left: 20, top: 20, right: 80, bottom: 80, width: 60, height: 60 }) };
  assert.deepEqual(Marquee.collectMarqueeHits(rect, [badNode, goodNode], null), [goodNode]);

  // Null ctx does not throw.
  assert.equal(Marquee.resolveEmptyCanvasMouseDownAction({ button: 0 }, null), 'marquee');
});
