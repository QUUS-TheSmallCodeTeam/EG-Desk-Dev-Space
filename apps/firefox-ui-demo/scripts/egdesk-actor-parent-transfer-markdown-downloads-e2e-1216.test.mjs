// 임시 이름(승인 대기): Round 2026-12-16 Cycle BC — System-Principal Actor Parent, Transfer,
// Joint-Client, Markdown, Downloads & Board-Agent .sys.mjs Security & Resilience E2E regressions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Stub Gecko actor base classes for pure-Node execution (no Firefox process launched)
globalThis.JSWindowActorParent ||= class JSWindowActorParent {
  sendQuery() { return Promise.resolve(null); }
};
globalThis.JSWindowActorChild ||= class JSWindowActorChild {};

const ParentMod = await import('../overlay/resources/EGDeskBrowserAgentRuntimeParent.sys.mjs');
const ScrollChildMod = await import('../overlay/resources/EGDeskCardScrollChild.sys.mjs');
const ProfileTransferMod = await import('../overlay/resources/EGDeskProfileTransfer.sys.mjs');
const JointClientMod = await import('../overlay/resources/EGDeskJointBoardClient.sys.mjs');
const MarkdownMod = await import('../overlay/resources/EGDeskMarkdown.sys.mjs');
const SanitizerMod = await import('../overlay/resources/EGDeskTextSanitizer.sys.mjs');
const DownloadsMod = await import('../overlay/resources/EGDeskDownloads.sys.mjs');
const FilePickersMod = await import('../overlay/resources/EGDeskNativeFilePickers.sys.mjs');
const ScreenRecorderMod = await import('../overlay/resources/EGDeskScreenRecorder.sys.mjs');
const BrowserIdentityMod = await import('../overlay/resources/EGDeskBrowserIdentity.sys.mjs');
const CodeEditorMod = await import('../overlay/resources/EGDeskCodeEditor.sys.mjs');
const TerminalStateMod = await import('../overlay/resources/EGDeskTerminalState.sys.mjs');
const BoardAgentAskMod = await import('../overlay/resources/EGDeskBoardAgentAsk.sys.mjs');
const BoardAgentsMod = await import('../overlay/resources/EGDeskBoardAgents.sys.mjs');
const ThreadRoutingMod = await import('../overlay/resources/EGDeskThreadRouting.sys.mjs');
const MemoryEvidenceMod = await import('../overlay/resources/EGDeskMemoryEvidence.sys.mjs');

// ============================================================================
// 1. EGDeskBrowserAgentRuntimeParent.sys.mjs
// ============================================================================
test('BC-1A: browserToolDispatchReceiptFields blocks sparse arrays, TOCTOU double-read getters, and throwing getters', () => {
  const sparse = ParentMod.browserToolDispatchReceiptFields('fill', {
    inputRoute: 'dom-value-setter',
    trustedInput: false,
    eventOrder: new Array(3),
  });
  assert.deepEqual(sparse, {});

  let routeReads = 0;
  const toctouFill = ParentMod.browserToolDispatchReceiptFields('fill', {
    get inputRoute() { return ++routeReads === 1 ? 'dom-value-setter' : 'evil-route'; },
    trustedInput: false,
    eventOrder: ['input'],
  });
  assert.equal(toctouFill.inputRoute, 'dom-value-setter');

  let modeReads = 0;
  const toctouScroll = ParentMod.browserToolDispatchReceiptFields('scroll', {
    inputRoute: 'dom-scroll-api',
    get mode() { return ++modeReads === 1 ? 'document' : 'spoofed'; },
  });
  assert.equal(toctouScroll.scrollMode, 'document');

  let xReads = 0;
  const toctouPoint = ParentMod.browserToolDispatchReceiptFields('pointer-click', {
    inputRoute: 'trusted-pointer',
    trustedInput: true,
    apiRoute: 'synthesizeMouseEvent',
    point: { get x() { return ++xReads === 1 ? 10 : NaN; }, y: 20 },
    displayPoint: { x: 10, y: 20 },
  });
  assert.equal(toctouPoint.point?.x, 10);

  let yReads = 0;
  const toctouContainer = ParentMod.browserToolDispatchReceiptFields('scroll', {
    inputRoute: 'dom-scroll-api',
    mode: 'container',
    containerBefore: { x: 0, get y() { return ++yReads === 1 ? 10 : -999; }, maxY: 100 },
    containerAfter: { x: 0, y: 50, maxY: 100 },
  });
  assert.equal(toctouContainer.containerScroll?.before?.y, 10);

  assert.deepEqual(ParentMod.browserToolDispatchReceiptFields('press', {
    get inputRoute() { throw new Error('getter-boom'); },
  }), {});
});

test('BC-1B: EGDeskBrowserAgentRuntimeParent.didDestroy clears tickets, bounds ticket map, and blocks post-destroy capture/auth', async () => {
  const actor = new ParentMod.EGDeskBrowserAgentRuntimeParent();
  for (let i = 0; i < 120; i++) {
    actor.ticketedQuery('snapshot', { options: { screenshot: { format: 'jpeg' } } });
  }
  assert.ok(actor.screenshotTickets.size <= 64);

  const q = actor.ticketedQuery('snapshot', { options: { screenshot: { format: 'png' } } });
  const ticket = q.options.screenshot.ticket;
  actor.didDestroy();
  assert.equal(actor.screenshotTickets.size, 0);
  assert.equal(actor.takeScreenshotTicket(ticket), false);
  assert.equal((await actor.captureScreenshot({ ticket })).send, false);
  const authAfterDestroy = actor.receiveMessage({ name: 'authorizeAct', data: {} });
  assert.equal(authAfterDestroy.authorized, false);
  assert.equal(authAfterDestroy.reason, 'document-changed');
});

test('BC-1C: receiveMessage & captureScreenshot survive null/primitive/throwing child IPC and strip prototype keys', async () => {
  const actor = new ParentMod.EGDeskBrowserAgentRuntimeParent();
  assert.equal((await actor.captureScreenshot(null)).send, false);
  assert.equal((await actor.captureScreenshot({ get ticket() { throw new Error('boom'); } })).send, false);
  assert.throws(() => actor.receiveMessage(null), /Unsupported Browser actor parent message/);
  assert.throws(() => actor.receiveMessage({ get name() { throw new Error('boom'); } }), /Unsupported Browser actor parent message/);

  const doc = { nodePrincipal: { isSystemPrincipal: true }, defaultView: null };
  const win = { document: doc, addEventListener() {}, removeEventListener() {} };
  doc.defaultView = win;
  const ctx = { id: 901216 };
  const browser = {
    localName: 'browser', isConnected: true, ownerDocument: doc, browsingContext: ctx,
    closest: () => ({ isConnected: true }),
  };
  ctx.embedderElement = browser;
  ctx.top = ctx;
  let captured = null;
  const dispose = ParentMod.registerBrowserActionAuthorizer(browser, win, (req) => { captured = req; return true; });
  try {
    actor.browsingContext = ctx;
    actor.manager = { browsingContext: ctx, innerWindowId: 77 };
    const poisoned = JSON.parse('{"action":"click","__proto__":{"isAdmin":true},"constructor":"bad","prototype":"bad"}');
    const authRes = actor.receiveMessage({ name: 'authorizeAct', data: poisoned });
    assert.equal(authRes.authorized, true);
    assert.equal(Object.hasOwn(captured, '__proto__'), false);
    assert.equal(Object.hasOwn(captured, 'constructor'), false);
    assert.equal(Object.hasOwn(captured, 'prototype'), false);
    actor.receiveMessage({ name: 'authorizeAct', data: 'abc' });
    assert.equal(Object.hasOwn(captured, '0'), false);
  } finally {
    dispose();
  }
});

// ============================================================================
// 2. EGDeskCardScrollChild.sys.mjs
// ============================================================================
test('BC-2: EGDeskCardScrollChild resists malformed IPC, null/bool/Symbol scroll coercion, throwing TreeWalker, and dead-window didDestroy', () => {
  const child = new ScrollChildMod.EGDeskCardScrollChild();
  let scrolledTo = null;
  const root = { scrollHeight: 2000, clientHeight: 500, scrollTop: 300 };
  Object.defineProperty(child, 'contentWindow', {
    configurable: true,
    get: () => ({
      document: { scrollingElement: root, documentElement: root, body: root },
      scrollTo(opts) { scrolledTo = opts.top; root.scrollTop = opts.top; },
    }),
  });
  assert.equal(child.receiveMessage(null), null);
  assert.equal(child.receiveMessage({ get name() { throw new Error('boom'); } }), null);

  for (const badVal of [null, '', '   ', false, true, Symbol('x'), { valueOf() { throw new Error('boom'); } }]) {
    scrolledTo = null;
    const m = child.receiveMessage({ name: 'EGDeskCardScroll:Scroll', data: { mode: 'to', value: badVal } });
    assert.equal(scrolledTo, null);
    assert.equal(m.scrollTop, 300);
  }
  // Valid numeric value still scrolls cleanly
  const okM = child.receiveMessage({ name: 'EGDeskCardScroll:Scroll', data: { mode: 'to', value: 120 } });
  assert.equal(scrolledTo, 120);
  assert.equal(okM.scrollTop, 120);

  // XML/SVG doc without createTreeWalker falls back to root metrics cleanly
  const xmlChild = new ScrollChildMod.EGDeskCardScrollChild();
  const flatRoot = { scrollHeight: 500, clientHeight: 500, scrollTop: 0 };
  Object.defineProperty(xmlChild, 'contentWindow', {
    configurable: true,
    get: () => ({
      document: { scrollingElement: flatRoot, documentElement: flatRoot, body: {}, createTreeWalker() { throw new Error('xml'); } },
    }),
  });
  assert.deepEqual(xmlChild.receiveMessage({ name: 'EGDeskCardScroll:Metrics', data: {} }), {
    scrollTop: 0, scrollHeight: 500, clientHeight: 500, maxScroll: 0, scrollable: false,
  });

  // wheelListener & handleEvent survive null / throwing event getters cleanly
  let wheelFn = null;
  const win = {
    document: {},
    windowUtils: { USER_SHEET: 1, loadSheetUsingURIString() {}, removeSheetUsingURIString() {} },
    addEventListener(type, fn) { if (type === 'wheel') wheelFn = fn; },
    removeEventListener() {},
  };
  const lockChild = new ScrollChildMod.EGDeskCardScrollChild();
  Object.defineProperty(lockChild, 'contentWindow', { configurable: true, get: () => win });
  lockChild.receiveMessage({ name: 'EGDeskCardScroll:SetWheelLock', data: { locked: true } });
  assert.equal(typeof wheelFn, 'function');
  assert.doesNotThrow(() => wheelFn(null));
  assert.doesNotThrow(() => wheelFn({ get ctrlKey() { throw new Error('event-boom'); } }));
  assert.doesNotThrow(() => wheelFn({ deltaMode: 0, ctrlKey: false, metaKey: false, preventDefault() { throw new Error('pd-boom'); } }));
  assert.doesNotThrow(() => lockChild.handleEvent({ get type() { throw new Error('type-boom'); } }));
  lockChild.didDestroy();
});

// ============================================================================
// 3. EGDeskProfileTransfer.sys.mjs
// ============================================================================
test('BC-3: EGDeskProfileTransfer rejects prototype-polluted/cyclic preview JSON, BiDi filenames, and throwing error/input getters', async () => {
  const polluted = {
    dryRun: true, format: 'md', flavor: 'egdesk',
    body: { name: 'A', role: 'r', avatar: null, model: null, toolCeiling: null, instructions: 'hi' },
    preview: {
      format: 'md', flavor: 'egdesk', reviewRequired: true, name: 'A', role: 'r',
      avatar: null, model: null, toolCeiling: null, instructionsChars: 2, composedChars: 2,
      unknownFields: [], unknownFieldCount: 0, unmappedTools: [], adjusted: [],
    },
  };
  Object.defineProperty(polluted.body, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true });
  const flow = ProfileTransferMod.createEGDeskProfileTransfer({
    request: async () => polluted,
    readText: async () => ({ cancelled: true }),
    saveText: async () => ({ cancelled: true }),
  });
  const res = await flow.bind().previewImport({ text: '# agent', filename: 'a.md' });
  assert.equal(res.status, 'failed');
  assert.equal(res.code, 'PROFILE_IMPORT_RESPONSE_INVALID');

  const cycA = {}; cycA.self = cycA;
  const cycB = {}; cycB.self = cycB;
  const flowCyc = ProfileTransferMod.createEGDeskProfileTransfer({
    request: async () => ({
      dryRun: true, format: 'md', flavor: 'egdesk',
      body: { name: 'A', role: 'r', avatar: cycA, model: null, toolCeiling: null, instructions: 'hi' },
      preview: {
        format: 'md', flavor: 'egdesk', reviewRequired: true, name: 'A', role: 'r',
        avatar: cycB, model: null, toolCeiling: null, instructionsChars: 2, composedChars: 2,
        unknownFields: [], unknownFieldCount: 0, unmappedTools: [], adjusted: [],
      },
    }),
    readText: async () => ({ cancelled: true }),
    saveText: async () => ({ cancelled: true }),
  });
  assert.equal((await flowCyc.bind().previewImport({ text: '# agent', filename: 'a.md' })).code, 'PROFILE_IMPORT_RESPONSE_INVALID');

  // BiDi / C1 spoofing rejected before network
  let netCalls = 0;
  const flowBidi = ProfileTransferMod.createEGDeskProfileTransfer({
    request: async () => { netCalls++; return {}; },
    readText: async () => ({ cancelled: true }),
    saveText: async () => ({ cancelled: true }),
  });
  const bidiRes = await flowBidi.bind().previewImport({ text: '# agent', filename: 'invoice\u202egnp.md' });
  assert.equal(bidiRes.code, 'PROFILE_IMPORT_INPUT');
  assert.equal(netCalls, 0);
  assert.equal(ProfileTransferMod.profileTransferFilename('agent\u061cname', 'md').includes('\u061c'), false);

  // Throwing error getter must resolve cleanly without deadlock or unhandled rejection
  const flowThrow = ProfileTransferMod.createEGDeskProfileTransfer({
    request: async () => {
      throw { get httpStatus() { throw new Error('boom-status'); }, get code() { throw new Error('boom-code'); } };
    },
    readText: async () => ({ cancelled: true }),
    saveText: async () => ({ cancelled: true }),
  });
  const actions = flowThrow.bind();
  const errRes = await actions.previewImport({ text: '# agent', filename: 'a.md' });
  assert.equal(errRes.status, 'failed');
  assert.equal(errRes.code, 'PROFILE_IMPORT_PREVIEW_FAILED');
  assert.equal((await actions.previewImport({ get text() { throw new Error('boom'); } })).status, 'failed');
  assert.equal((await actions.exportProfile({ get profileId() { throw new Error('boom'); } })).status, 'failed');
});

// ============================================================================
// 4. EGDeskJointBoardClient.sys.mjs
// ============================================================================
test('BC-4: EGDeskJointBoardClient blocks SSRF/CRLF origins, redacts error secrets (Gate 120 intact), and handles null res & corrupt session', async () => {
  for (const bad of [
    'https://169.254.169.254/',
    'https://[::ffff:169.254.169.254]/',
    'https://[fe80::1]/',
    'https://0.0.0.0/',
    'https://[::]/',
    'https://metadata.google.internal/',
    'https://exam\tple.com/\r\n',
    'https://example.com/\n',
    { toString() { return 'https://example.com/'; } },
  ]) {
    assert.throws(() => JointClientMod.serviceOrigin(bad), /invalid-address/);
  }
  assert.equal(JointClientMod.serviceOrigin('http://127.0.0.1:47301'), 'http://127.0.0.1:47301');
  assert.equal(JointClientMod.serviceOrigin('https://joint.example.com/'), 'https://joint.example.com');

  const key = 'jb1.' + 'A'.repeat(43);
  const unavailable = [];
  let payload = { error: `auth failed: Bearer sk-live-secret123456789012345 ${key}` };
  let returnNull = false;
  let lastBody = null;
  const validView = {
    version: 1, instance: '11111111-1111-4111-8111-111111111111',
    self: { id: 'alice', name: 'Alice' }, boards: [], singles: [], invites: [], sent: [],
  };
  const client = JointClientMod.createJointClient({
    request: async (_u, init) => {
      lastBody = init.body ? JSON.parse(init.body) : null;
      if (returnNull) return null;
      return payload === 'ok'
        ? { ok: true, status: 200, json: async () => validView }
        : { ok: false, status: 500, json: async () => payload };
    },
    apply: () => {},
    unavailable: (c) => unavailable.push(c),
    uuid: () => '22222222-2222-4222-8222-222222222222',
  });

  await assert.rejects(client.connect('http://127.0.0.1:47301', key), (err) => {
    assert.equal(err.message.includes('sk-live-secret'), false);
    assert.equal(err.message.includes('jb1.'), false);
    return true;
  });
  assert.equal(unavailable.at(-1).includes('sk-live-secret'), false);

  payload = {};
  await assert.rejects(client.connect('http://127.0.0.1:47301', key), /^Error: unconfirmed$/);
  payload = { error: { nested: 1 } };
  await assert.rejects(client.connect('http://127.0.0.1:47301', key), /^Error: unconfirmed$/);
  payload = { error: '13,579토큰: PG' };
  await assert.rejects(client.connect('http://127.0.0.1:47301', key), (err) => err.message === '13,579토큰: PG');

  // Connected -> act("abc") does not spread string indices -> null response clears verified view
  payload = 'ok';
  await client.connect('http://127.0.0.1:47301', key);
  await client.act('abc');
  assert.equal(Object.hasOwn(lastBody, '0'), false);
  returnNull = true;
  await assert.rejects(client.refresh(), /unconfirmed/);
  assert.equal(client.view, null);

  // TOCTOU getter in checkedView position
  let pxReads = 0;
  const viewWithToctou = {
    ...validView,
    boards: [{
      id: '33333333-3333-4333-8333-333333333333', title: 'B', epoch: '44444444-4444-4444-8444-444444444444',
      role: 'founder', people: [{ person: 'alice', role: 'founder' }], links: [],
      cards: [{
        id: '55555555-5555-4555-8555-555555555555', access: '66666666-6666-4666-8666-666666666666',
        author: 'alice', title: 'T', body: 'B', kind: 'note', version: 1, layoutVersion: 0,
        position: { get x() { return ++pxReads === 1 ? 10 : 999999; }, y: 20 },
      }],
    }],
  };
  assert.equal(JointClientMod.checkedView(viewWithToctou).boards[0].cards[0].position.x, 10);

  // scrubJointSession survives corrupt non-arrays
  const scrubbed = JointClientMod.scrubJointSession({
    agenda: { id: 'a1', memberCardIds: 'bad' }, desk: { collapsedViewIds: 42 }, cards: 'bad',
  }, ['c1']);
  assert.deepEqual(scrubbed.cards, []);
});

// ============================================================================
// 5. EGDeskMarkdown.sys.mjs
// ============================================================================
test('BC-5: EGDeskMarkdown linear-time link parser, strict webDestination, null context, fence lang sanitization, and IME which===229', () => {
  for (const pathological of [
    ')' + '[a](<'.repeat(6000) + '>',
    ')' + '[a](<>'.repeat(6000),
    '< ' + '[a](b'.repeat(6000) + '<x> >)',
  ]) {
    const t0 = performance.now();
    MarkdownMod.inlineMarkdown(pathological);
    const dt = performance.now() - t0;
    assert.ok(dt < 60, `pathological markdown took ${dt.toFixed(1)}ms`);
  }

  // Positive control: valid angle destination with nested parens still parses as link
  const validTokens = MarkdownMod.inlineMarkdown('[doc](<https://example.com/a(1)>)');
  assert.equal(validTokens.length, 1);
  assert.equal(validTokens[0].type, 'link');
  assert.equal(validTokens[0].destination, 'https://example.com/a(1)');

  const nodes = [];
  const makeNode = (tag) => {
    const attrs = new Map();
    const n = {
      tag, attrs, children: [], listeners: {},
      setAttribute(k, v) { attrs.set(k, String(v)); },
      appendChild(c) { this.children.push(c); return c; },
      addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); },
    };
    nodes.push(n);
    return n;
  };
  const doc = { createElement: makeNode, createTextNode: (t) => ({ text: t }) };
  const container = { ownerDocument: doc, children: [], appendChild(c) { this.children.push(c); } };

  for (const evil of [
    '[c](https://user:pass@example.com/)',
    '[m](https://@@@)',
    '[b](https://example.com/\u202eevil)',
    '[c1](https://example.com/\u0085evil)',
    '[x1](javascript:alert(1))',
    '[x2](j\tava\nscript:alert(1))',
    '[x3](vbscript:msgbox(1))',
    '[x4](data:text/html,<script>1</script>)',
    '[x5](chrome://browser/content/browser.xhtml)',
  ]) {
    nodes.length = 0;
    MarkdownMod.appendMarkdown(container, evil, { openWeb: () => {} });
    assert.equal(nodes.filter((n) => n.tag === 'a').length, 0, evil);
  }

  assert.equal(MarkdownMod.verifiedFileLink('/tmp/a.md', null), null);
  assert.doesNotThrow(() => MarkdownMod.appendMarkdown(container, 'ok', null));

  nodes.length = 0;
  MarkdownMod.appendCodeBlock(container, 'x=1', 'js\u202e\x00evil', {});
  assert.equal(/[\u0000-\u001f\u202e]/.test(nodes.find((n) => n.tag === 'button').attrs.get('aria-label') || ''), false);

  let opened = 0;
  nodes.length = 0;
  const art = { id: 'a1', type: 'file', status: 'available', relation: 'referenced', verifiedAt: 1000, answerId: 'ans1', conversationId: 'c1', runId: 'r1', target: { path: '/tmp/a.md' } };
  MarkdownMod.appendMarkdown(container, '[file](/tmp/a.md)', {
    answerId: 'ans1', conversationId: 'c1', runId: 'r1', artifacts: [art], openArtifact: () => { opened++; },
  });
  const link = nodes.find((n) => n.tag === 'a');
  assert.ok(link);
  for (const fn of link.listeners.keydown || []) {
    fn({ key: 'Enter', isComposing: false, keyCode: 0, which: 229, preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(opened, 0);
});

// ============================================================================
// 6. EGDeskTextSanitizer.sys.mjs
// ============================================================================
test('BC-6: EGDeskTextSanitizer ReDoS immunity, dangerous URL scheme blocking, surrogate-safe clip, and BiDi stripping', () => {
  const t0 = performance.now();
  SanitizerMod.redactSensitiveText('https://' + 'a:'.repeat(12000) + 'x');
  assert.ok(performance.now() - t0 < 40);

  for (const bad of [
    'view-source:file:///Users/alice/.ssh/id_rsa',
    'jar:file:///Users/alice/app.jar!/secret',
    'chrome://browser/content/browser.xhtml',
    'resource://gre/modules/AppConstants.sys.mjs',
    'about:config',
    'moz-extension://1234/page.html',
  ]) {
    assert.equal(SanitizerMod.sanitizeChatDropUrl(bad), '');
  }

  const clipped = SanitizerMod.clipSingleLineText('😀'.repeat(10), 4);
  assert.equal(/[\uD800-\uDFFF]/.test(clipped.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), false);
  assert.ok(SanitizerMod.clipSingleLineText('a'.repeat(500), NaN).length <= 220);

  assert.equal(/[\u202e\uD800-\uDFFF]/.test(SanitizerMod.sanitizeChatDropText('ok \u202e \uD800 end')), false);
  assert.equal(SanitizerMod.extractSafeFileBaseName('.'), '');
  assert.equal(/[\u0000\u202e]/.test(SanitizerMod.extractSafeFileBaseName('doc\x00\u202e.pdf')), false);
});

// ============================================================================
// 7. EGDeskDownloads.sys.mjs
// ============================================================================
test('BC-7: EGDeskDownloads rejects traversal paths, strips BiDi filenames, matches Korean NFC/NFD search, resets paused WeakSet, isolates broken entries', async () => {
  const dTrav = {
    source: { url: 'https://example.test/a', browsingContextId: 1 },
    target: { path: '/tmp/downloads/../../etc/passwd' },
    stopped: true, succeeded: true, canceled: false, error: null, hasPartialData: false, hasBlockedData: false,
  };
  const dBidi = {
    source: { url: 'https://example.test/b', browsingContextId: 1 },
    target: { path: '/tmp/downloads/invoice\u202egnp.exe' },
    stopped: true, succeeded: true, canceled: false, error: null, hasPartialData: false, hasBlockedData: false,
  };
  const dNfd = {
    source: { url: 'https://example.test/c', browsingContextId: 1 },
    target: { path: '/tmp/downloads/' + '보고서.pdf'.normalize('NFD'), partFilePath: '/tmp/downloads/a.part' },
    saver: { entityID: 'e1' },
    stopped: false, succeeded: false, canceled: false, error: null, hasPartialData: false, hasBlockedData: false,
    async cancel() { this.canceled = true; this.stopped = true; this.hasPartialData = true; },
  };
  const dBroken = { get source() { throw new Error('corrupt'); }, get stopped() { throw new Error('corrupt'); } };

  let statSawTraversal = false;
  const adapter = await DownloadsMod.openDownloadsAdapter({
    downloads: { ALL: 'ALL', async getList() { return { addView(v) { for (const d of [dTrav, dBidi, dNfd, dBroken]) v.onDownloadAdded(d); }, removeView() {} }; } },
    ioUtils: { async stat(p) { if (p.includes('..')) statSawTraversal = true; return { type: 'regular', size: 100 }; } },
  });
  await adapter.start();
  const list = await adapter.list();
  assert.equal(list.length, 3);
  assert.equal(statSawTraversal, false);
  assert.equal(list[0].canOpen, false);
  assert.equal(/[\u202e\u0000-\u001f]/.test(list[1].filename || ''), false);
  assert.equal((await adapter.search('보고서')).length, 1);

  assert.equal((await adapter.pause(list[2].id, { explicitUserRequest: true })).status, 'paused');
  await adapter.stop();
  await adapter.start();
  const restarted = await adapter.list();
  assert.equal(restarted[2].status, 'cancelled');
  await adapter.stop();
});

// ============================================================================
// 8. EGDeskNativeFilePickers.sys.mjs
// ============================================================================
test('BC-8: EGDeskNativeFilePickers rejects BiDi/C1/double-slash UNC/bare UNC root and contains throwing signal.aborted', async () => {
  const make = (pickOpenFile) => FilePickersMod.createEGDeskTextFilePickers({
    pickOpenFile,
    pickSaveFile: () => ({ path: '/tmp/out.md', filename: 'out.md' }),
    stat: () => ({ type: 'regular', size: 1 }),
    readBytes: () => new Uint8Array([65]),
    writeNewFile: (_p, b) => b.byteLength,
  });
  for (const badPick of [
    { path: '/tmp/invoice\u202egnp.md', filename: 'invoice\u202egnp.md' },
    { path: '/tmp/\u0085evil/a.md', filename: 'a.md' },
    { path: '//evil-smb/share/a.md', filename: 'a.md' },
    { path: '\\\\server\\share', filename: 'share' },
  ]) {
    await assert.rejects(make(() => badPick).readText({ accept: '.md', encoding: 'utf-8', maxBytes: 100 }), { code: 'TEXT_FILE_SELECTION_INVALID' });
  }
  const p = make(() => ({ cancelled: true }));
  await assert.rejects(p.saveText({ fileName: 'a\u202e.md', text: 'hi', contentType: 'text/plain', beginWrite: () => true }), { code: 'TEXT_FILE_INPUT' });
  await assert.rejects(p.saveText({ fileName: 'a.md', text: 'hi', contentType: 'text/plain\u0085', beginWrite: () => true }), { code: 'TEXT_FILE_INPUT' });

  let reads = 0;
  const evilSignal = { get aborted() { if (++reads > 2) throw new Error('/Users/alice/secret'); return false; }, addEventListener() {}, removeEventListener() {} };
  await assert.rejects(
    make(() => { throw new Error('/Users/alice/secret'); }).readText({ accept: '.md', encoding: 'utf-8', maxBytes: 100, signal: evilSignal }),
    (err) => err.code === 'TEXT_FILE_PICK_FAILED' && !String(err).includes('/Users/alice'),
  );
});

// ============================================================================
// 9. EGDeskScreenRecorder.sys.mjs
// ============================================================================
test('BC-9: EGDeskScreenRecorder rejects bad dirs, fixes option coercion, redacts secrets, cancels start on early stop(), and cleans up on recorder.onerror', async () => {
  assert.deepEqual(
    ScreenRecorderMod.recordingOptions({ fps: null, scale: '', timesliceMs: false, maxMs: null }),
    { fps: 4, scale: 0.5, timesliceMs: 2000, maxMs: 1_800_000 },
  );
  assert.deepEqual(ScreenRecorderMod.recordingOptions(null), { fps: 4, scale: 0.5, timesliceMs: 2000, maxMs: 1_800_000 });

  let resolveMkdir = null;
  let mkdirMode = 'ok';
  let timersActive = 0, dotOn = false, tracksStopped = 0, lastRecorder = null;
  class FakeRec {
    static isTypeSupported() { return true; }
    constructor() { this.state = 'inactive'; lastRecorder = this; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.onstop?.(); }
  }
  const rec = ScreenRecorderMod.createScreenRecorder({
    window: { innerWidth: 800, innerHeight: 600 },
    document: {
      createElementNS: (_ns, tag) => tag === 'canvas'
        ? { width: 0, height: 0, getContext: () => ({}), captureStream: () => ({ getVideoTracks: () => [{}], getTracks: () => [{ stop() { tracksStopped++; } }] }) }
        : { setAttribute() {}, id: '', remove() { dotOn = false; } },
      getElementById: () => (dotOn ? { remove() { dotOn = false; } } : null),
      documentElement: { appendChild() { dotOn = true; } },
    },
    IOUtils: {
      makeDirectory: () => {
        if (mkdirMode === 'secret-err') return Promise.reject(new Error('disk fail Bearer sk-live-secret123456789012345'));
        if (mkdirMode === 'gate') return new Promise((r) => { resolveMkdir = r; });
        return Promise.resolve();
      },
      exists: async () => false, writeJSON: async () => {}, write: async () => {}, stat: async () => ({ size: 0 }),
    },
    MediaRecorder: FakeRec,
    crypto: { subtle: { digest: async (_a, b) => createHash('sha256').update(b).digest() } },
    setTimeout: () => { timersActive++; return { id: timersActive }; },
    clearTimeout: () => { timersActive = Math.max(0, timersActive - 1); },
  });

  for (const badDir of ['/tmp/rec/../../etc', '/tmp/rec\x00evil', '/tmp/rec\u202e', '//evil-smb/share']) {
    assert.equal((await rec.start({ id: 'rec-20261216-aabbcc', dir: badDir })).reason, 'bad-dir');
  }
  assert.equal((await rec.start(null)).reason, 'bad-id');

  mkdirMode = 'secret-err';
  const failRes = await rec.start({ id: 'rec-20261216-aabbcc', dir: '/tmp/rec' });
  assert.equal(failRes.ok, false);
  assert.equal(String(failRes.detail).includes('sk-live-secret'), false);

  mkdirMode = 'gate';
  const pendingStart = rec.start({ id: 'rec-20261216-aabbcc', dir: '/tmp/rec' });
  await rec.stop('early-cancel');
  resolveMkdir();
  assert.equal((await pendingStart).ok, false);
  assert.equal(rec.active(), false);
  assert.equal(dotOn, false);
  assert.equal(timersActive, 0);

  // recorder.onerror cleans up timers, dot, and tracks immediately
  mkdirMode = 'ok';
  assert.equal((await rec.start({ id: 'rec-20261216-ddeeff', dir: '/tmp/rec' })).ok, true);
  assert.equal(dotOn, true);
  lastRecorder.onerror();
  assert.equal(dotOn, false);
  assert.ok(tracksStopped >= 1);
  await rec.stop('after-error');
});

// ============================================================================
// 10. EGDeskBrowserIdentity.sys.mjs
// ============================================================================
test('BC-10: EGDeskBrowserIdentity prevents pendingSwitches deadlock on bad signal, fails closed on throwing getters, and redacts cleanup secrets', async () => {
  assert.equal(BrowserIdentityMod.browserUserContextId({ getAttribute() { throw new Error('dead'); } }), null);

  let created = 0;
  const service = {
    getPublicIdentities: () => [{ public: true, userContextId: 1, name: 'Work', icon: 'briefcase', color: 'blue' }],
    create: () => { created++; return { userContextId: 2 }; },
  };
  const services = {
    prefs: { getBoolPref: () => true },
    scriptSecurityManager: { createNullPrincipal: () => ({ isNullPrincipal: true, isSystemPrincipal: false }) },
    io: { newURI: (s) => ({ spec: s }) },
  };
  const orig = {
    isConnected: true, browsingContext: { originAttributes: { userContextId: 0, privateBrowsingId: 0 } },
    getAttribute: () => null, currentURI: { spec: 'https://example.com/' },
  };
  const cand = {
    isConnected: false, browsingContext: null, attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, v); },
    removeAttribute(k) { this.attrs.delete(k); },
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; },
    loadURI() {},
  };
  let snapThrows = false;
  const lifecycle = {
    snapshot: () => { if (snapThrows) throw new Error('snap-boom'); return { cardId: 'c1', browser: orig, userContextId: 0, frame: { x: 0, y: 0, width: 100, height: 100 }, revision: 1 }; },
    inspectForm: async () => 'clean',
    createCandidate: async () => cand,
    mountCandidate: async () => { throw new Error('mount-fail'); },
    watchCandidate: () => null, replaceInner: () => false, restoreInner: () => false,
    discardCandidate: async () => { throw new Error('cleanup Bearer sk-live-secret123456789012345'); },
    retireOriginal: async () => true, warnEnteredForm: async () => {},
  };
  const adapter = BrowserIdentityMod.createBrowserIdentityAdapter({ identityService: service, services, lifecycle });

  assert.equal(adapter.createContainer({ name: 'Bank\u202e\x00evil', icon: 'briefcase', color: 'blue', explicitUserRequest: true }).status, 'invalid-container');
  assert.equal(created, 0);
  assert.equal(adapter.createContainer(null).status, 'denied');
  assert.equal((await adapter.switchCardContext(null)).status, 'denied');

  // Bad signal must not deadlock stop()
  const badSignal = { aborted: false, addEventListener() { throw new Error('bad-signal'); }, removeEventListener() {} };
  assert.equal((await adapter.switchCardContext({
    cardId: 'c1', expectedBrowser: orig, expectedRevision: 1, targetUserContextId: 1, explicitUserRequest: true, signal: badSignal,
  })).status, 'unavailable');

  snapThrows = true;
  assert.equal((await adapter.switchCardContext({
    cardId: 'c1', expectedBrowser: orig, expectedRevision: 1, targetUserContextId: 1, explicitUserRequest: true,
  })).status, 'unavailable');
  snapThrows = false;

  const sw = await adapter.switchCardContext({
    cardId: 'c1', expectedBrowser: orig, expectedRevision: 1, targetUserContextId: 1, explicitUserRequest: true,
  });
  assert.equal(sw.status, 'cleanup-required');
  assert.equal(sw.pendingCleanup[0].error.includes('sk-live-secret'), false);

  const stopRes = await Promise.race([
    adapter.stop(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('STOP_DEADLOCK')), 400)),
  ]);
  assert.equal(stopRes.status, 'cleanup-required');
});

// ============================================================================
// 11. EGDeskCodeEditor.sys.mjs
// ============================================================================
test('BC-11: EGDeskCodeEditor clamps NaN/negative scrollTop, guards post-destroy revealLine/composing, isolates listeners, destroys leaked view', async () => {
  const handlers = {};
  let focused = 0;
  const textarea = {
    value: 'line1\nline2\nline3', scrollTop: 40, clientHeight: 120,
    ownerDocument: { defaultView: { getComputedStyle() { throw new Error('detached'); } } },
    addEventListener(t, fn) { handlers[t] = fn; },
    removeEventListener() {},
    focus() { focused++; },
  };
  const host = { hidden: false, addEventListener() {}, removeEventListener() {}, replaceChildren() {} };
  const editor = CodeEditorMod.createEGDeskCodeEditor({ textarea, host });

  editor.scrollTop = NaN;
  assert.equal(editor.scrollTop, 40);
  editor.scrollTop = -50;
  assert.equal(editor.scrollTop, 0);
  assert.equal(editor.revealLine(2), 2);
  assert.doesNotThrow(() => editor.setText('a\nb', null));

  handlers.compositionstart();
  assert.equal(editor.composing, true);
  editor.destroy();
  assert.equal(editor.composing, false);
  const beforeF = focused;
  assert.equal(editor.revealLine(2), 0);
  assert.equal(focused, beforeF);

  assert.deepEqual(CodeEditorMod.egdeskHighlightSpec(null), []);
  assert.deepEqual(CodeEditorMod.egdeskHighlightSpec({}), []);

  // Leaked EditorView destroyed if focus() throws during adopt()
  let viewDestroyed = 0;
  const ta2 = {
    value: 'x', scrollTop: 0,
    ownerDocument: { activeElement: null },
    addEventListener() {}, removeEventListener() {}, focus() {},
  };
  ta2.ownerDocument.activeElement = ta2;
  const ed2 = CodeEditorMod.createEGDeskCodeEditor({
    textarea: ta2,
    host,
    loadBundle: async () => ({
      Compartment: class { of() { return []; } reconfigure() { return []; } },
      EditorState: { create: () => ({}), readOnly: { of: () => [] }, phrases: { of: () => [] } },
      EditorView: Object.assign(
        class {
          focus() { throw new Error('focus-boom'); }
          destroy() { viewDestroyed++; }
        },
        { theme: () => [], contentAttributes: { of: () => [] }, editable: { of: () => [] }, domEventHandlers: () => [], updateListener: { of: () => [] } },
      ),
      HighlightStyle: { define: () => [] },
      keymap: { of: () => [] },
      tags: {}, defaultKeymap: [], historyKeymap: [], searchKeymap: [], foldKeymap: [],
      lineNumbers: () => [], highlightActiveLineGutter: () => [], highlightSpecialChars: () => [],
      history: () => [], foldGutter: () => [], drawSelection: () => [], indentOnInput: () => [],
      bracketMatching: () => [], highlightActiveLine: () => [], highlightSelectionMatches: () => [],
      search: () => [], syntaxHighlighting: () => [],
    }),
  });
  assert.equal(await ed2.mount(), false);
  assert.equal(viewDestroyed, 1);
  ed2.destroy();
});

// ============================================================================
// 12. EGDeskTerminalState.sys.mjs
// ============================================================================
test('BC-12: EGDeskTerminalState redacts secret errors (Gate 120 intact), blocks 8-bit CSI/BiDi commands, clamps NaN bounds, and guards IME which===229', async () => {
  const states = [];
  const ctrl = TerminalStateMod.createTerminalCloseController({
    requestKill: async () => { throw { toString() { return 'fail Bearer sk-live-secret123456789012345'; } }; },
    readStatus: async () => { throw Object.create(null); },
    onState: (s) => states.push(s),
    wait: async () => {},
    maxAttempts: NaN, maxFailures: NaN, intervalMs: NaN,
  });
  assert.equal(await ctrl.close('sess-1'), false);
  for (const s of states) assert.equal(String(s.error || '').includes('sk-live-secret'), false);

  const statesG120 = [];
  const ctrlG120 = TerminalStateMod.createTerminalCloseController({
    requestKill: async () => { throw new Error('13,579토큰: PG'); },
    readStatus: async () => ({ httpStatus: 200, sessionId: 's2', status: 'EXITED', exitConfirmed: true, exited: true }),
    onState: (s) => statesG120.push(s),
    wait: async () => {},
  });
  assert.equal(await ctrlG120.close('s2'), true);
  assert.ok(statesG120.some((s) => s.error === '13,579토큰: PG'));

  for (const badCmd of ['echo \u009b31mPWN', 'echo \u0085whoami', 'echo \u202eok', 'echo \uD800']) {
    assert.throws(() => TerminalStateMod.terminalScriptLine({ command: badCmd, nonce: 'abcdef12' }), { code: 'TERMINAL_RUN_COMMAND' });
  }
  assert.throws(() => TerminalStateMod.terminalScriptLine({ command: 'ls', cwd: '/tmp/\u009bdir', nonce: 'abcdef12' }), { code: 'TERMINAL_RUN_CWD' });

  const guard = TerminalStateMod.createTerminalKeyEventGuard();
  guard.onKey({ key: 'a', domEvent: { type: 'keydown', key: 'a', isComposing: false, keyCode: 0, which: 229 } });
  let prevented = false;
  assert.equal(guard.keyEvent({ type: 'keypress', key: 'a', preventDefault() { prevented = true; } }), true);
  assert.equal(prevented, false);
  assert.equal(guard.keyEvent(null), true);
  assert.doesNotThrow(() => guard.input(null));
  assert.doesNotThrow(() => guard.onKey(null));
  assert.equal(TerminalStateMod.terminalExitEvidence({ get httpStatus() { throw new Error('boom'); } }, 's1'), null);

  // NaN timeoutMs in createTerminalScriptRun falls back to safe default timeout
  let scheduledMs = null;
  const run = TerminalStateMod.createTerminalScriptRun({
    write: async () => ({ ok: true }), command: 'echo ok', nonce: 'abcdef12',
    schedule: (_fn, ms) => { scheduledMs = ms; return 1; }, cancel: () => {}, timeoutMs: NaN,
  });
  run.start();
  assert.equal(scheduledMs, TerminalStateMod.TERMINAL_RUN_LIMITS.timeoutMs);
  run.cancel();
  await run.result;
});

// ============================================================================
// 13. EGDeskBoardAgentAsk.sys.mjs
// ============================================================================
test('BC-13: EGDeskBoardAgentAsk rejects cross-board/cross-agent prepare mismatch, array-spoofed requester, and invalid lifecycle/inputs', async () => {
  const basePolicy = {
    version: 'v1', profileId: 'agent-A', profileName: 'Alpha', profileRevision: 2,
    stale: false, excerpts: ['공개 발췌'], publicInstructions: '',
  };
  const board = { id: 'board-A', title: 'Board A' };
  const review = { kind: 'request', question: 'Q?', requestId: '11111111-1111-4111-8111-111111111111', requestDigest: 'a'.repeat(64) };
  for (const override of [{ boardId: 'board-B' }, { profileId: 'agent-B' }]) {
    const calls = [];
    const flow = BoardAgentAskMod.createBoardAgentAsk({
      isCurrent: () => true, onState: () => {}, onAnswer: () => {}, loadProfiles: () => [], now: () => 1000,
      post: async (p) => {
        const ep = p.split('/').at(-1);
        calls.push(ep);
        if (ep === 'policy') return { status: 200, body: { policy: basePolicy, availability: { decision: false, draft: false, model: null } } };
        if (ep === 'prepare') return {
          status: 200,
          body: {
            ticket: 't1', expiresAt: 5000, mode: 'extract', decisionMode: null,
            profileName: 'Alpha', profileRevision: 2, model: null, provider: null,
            draftModel: null, decisionModel: null, question: 'Q?', excerpts: ['공개 발췌'],
            replyStyle: 'plain', publicInstructions: '', ...override,
          },
        };
        return { status: 200, body: {} };
      },
    });
    await flow.open({ board, review });
    await flow.prepare();
    assert.equal(flow.view().step, 'stopped');
    assert.equal(calls.at(-1), 'cancel');
  }

  let called = 0;
  assert.equal(await BoardAgentAskMod.transitionBoardAskLifecycle(async () => { called++; return { status: 200, body: {} }; }, 'b1', 'evil-action', () => true), null);
  assert.equal(called, 0);
  assert.equal(BoardAgentAskMod.claimBoardAskLifecycle([null, '', undefined]), null);
  assert.deepEqual(await BoardAgentAskMod.settleBoardAskLifecycleSaves(null), []);

  const flow2 = BoardAgentAskMod.createBoardAgentAsk({
    isCurrent: () => true, onState: () => {}, onAnswer: () => {}, loadProfiles: () => [],
    post: async () => ({ status: 200, body: { policy: null, availability: { decision: false, draft: false, model: null } } }),
  });
  await flow2.open({ board: null });
  assert.equal(flow2.view(), null);
  await flow2.open({ board: { id: 'b1', title: 'B1' } });
  flow2.editInstructions(null);
  assert.equal(flow2.view().publicInstructions, '');
});

// ============================================================================
// 14. EGDeskBoardAgents.sys.mjs
// ============================================================================
test('BC-14: EGDeskBoardAgents blocks prototype/control profileIds, strips BiDi initial, and enforces Korean NFC/NFD continuity', () => {
  const body = { agenda: { id: 'b1', agents: [] } };
  for (const badId of ['__proto__', 'constructor', 'prototype', '   ', 'a\x00b', 'a\u202eb']) {
    assert.equal(BoardAgentsMod.addAgent(body, badId).changed, false);
    assert.equal(BoardAgentsMod.readDragPayload(JSON.stringify({ kind: 'egdesk-board-agent', profileId: badId })), null);
  }
  assert.equal(BoardAgentsMod.agentInitial('\u202e김철수'), '김');

  const nfcAgent = '디자인-에이전트';
  const nfdAgent = nfcAgent.normalize('NFD');
  const nfcBoard = '보드-기획';
  const nfdBoard = nfcBoard.normalize('NFD');

  assert.equal(BoardAgentsMod.addAgent({ agenda: { agents: [{ profileId: nfcAgent, scope: 'board' }] } }, nfdAgent).reason, 'duplicate');
  const cont = BoardAgentsMod.resolveBoardSwitchAgentContinuity({
    fromBoard: { id: nfcBoard, agenda: { agents: [{ profileId: nfcAgent, scope: 'board' }] } },
    toBoard: { id: '보드-개발', agenda: { agents: [{ profileId: nfdAgent, scope: 'tree' }] } },
  });
  assert.equal(cont.continuity, 'unified-agent');

  const sameBoard = BoardAgentsMod.resolveBoardSwitchAgentContinuity({
    fromBoard: { id: nfcBoard }, toBoard: { id: nfdBoard }, currentThreadScope: 'board',
  });
  assert.equal(sameBoard.continuity, 'keep-personal-agent');

  assert.doesNotThrow(() => BoardAgentsMod.resolveBoardSwitchAgentContinuity(null));
  assert.doesNotThrow(() => BoardAgentsMod.planBoardSwitchThreadTransition(null));
  assert.equal(BoardAgentsMod.resolveBoardLeadAgent({ get leadAgentId() { throw new Error('boom'); } }), null);
});

// ============================================================================
// 15. EGDeskThreadRouting.sys.mjs
// ============================================================================
test('BC-15: EGDeskThreadRouting supports Korean NFC/NFD mentions with exact slice alignment and rejects malformed agent:// & corrupt inputs', () => {
  const nfdMention = '안녕 @' + '디자인 리뷰어'.normalize('NFD') + ', @' + '나'.normalize('NFD') + ' 확인!';
  const spans = ThreadRoutingMod.mentionSpans(nfdMention, { agentNames: ['디자인 리뷰어'] });
  assert.equal(spans.length, 2);
  assert.equal(spans[0].name, '디자인 리뷰어');
  assert.equal(spans[1].kind, 'user');
  assert.equal(ThreadRoutingMod.mentionsUser(nfdMention), true);
  assert.equal(ThreadRoutingMod.mentionSegments(nfdMention, { agentNames: ['디자인 리뷰어'] }).map((s) => s.text).join(''), nfdMention);

  const resolved = ThreadRoutingMod.resolveMemoAskAgent(
    '@' + '하나'.normalize('NFD') + ' 요약해줘',
    [{ id: 'a1', name: '하나' }, { id: 'a2', name: '둘' }],
    'a2',
  );
  assert.equal(resolved.matched, true);
  assert.equal(resolved.agent.id, 'a1');
  assert.deepEqual(ThreadRoutingMod.threadAgentNames({ participants: ['나'.normalize('NFD'), '하나'] }), ['하나']);

  assert.equal(ThreadRoutingMod.mentionSpans('[x](agent:///) [y](agent://__proto__) [z](agent://constructor) [w](agent://a\x00b)').length, 0);
  assert.deepEqual(ThreadRoutingMod.mentionSpans('hi', null), []);
  assert.deepEqual(ThreadRoutingMod.buildShareRequest({ id: 't1' }, { id: 't2' }, 'abc').localMessageIds, []);
  assert.doesNotThrow(() => ThreadRoutingMod.resolveShareMessages({ messages: [null] }, ['m1']));
  assert.doesNotThrow(() => ThreadRoutingMod.sharedBlockPlacement({ sharedIn: [{ shareId: 's1', seq: 1 }] }, [null]));
  assert.equal(typeof ThreadRoutingMod.shareErrorText({ get code() { throw new Error('boom'); } }), 'string');
});

// ============================================================================
// 16. EGDeskMemoryEvidence.sys.mjs
// ============================================================================
test('BC-16: EGDeskMemoryEvidence filters forbidden/tombstone/doNotRemember items, redacts secrets (Gate 120 intact), pins route, and guards IME which===229', async () => {
  const mutableRoute = { clientThreadId: 't1', conversationId: 'c1', expectedProfileId: 'agent-1' };
  const sent = [];
  const req = MemoryEvidenceMod.scopedEvidenceRequest({
    route: mutableRoute,
    signal: new AbortController().signal,
    current: () => true,
    fetchJson: async (_u, init) => { sent.push(JSON.parse(init.body)); return {}; },
  });
  mutableRoute.expectedProfileId = 'hijacked-agent';
  await req('state', 'primitive-ignored');
  assert.equal(sent[0].expectedProfileId, 'agent-1');
  assert.equal(Object.hasOwn(sent[0], '0'), false);
  assert.equal(MemoryEvidenceMod.evidenceRoute({ type: 'dm', id: 'r1' }, null), null);
  assert.equal(MemoryEvidenceMod.rowSource({ source: { conversationId: '   ', answerId: 'a1' } }), null);

  class MiniNode {
    constructor(tag, props = {}, kids = []) {
      Object.assign(this, { tag, props, children: [], listeners: {}, value: props.value || '', content: '' });
      if (props.onclick) this.addEventListener('click', props.onclick);
      this.append(...kids);
    }
    get isConnected() { return this.tag === 'root' || !!this.parent?.isConnected; }
    append(...items) { for (const i of items) { if (typeof i === 'string') this.children.push(i); else { i.parent = this; this.children.push(i); } } }
    appendChild(n) { this.append(n); }
    replaceChildren(...items) { for (const i of this.children) if (i instanceof MiniNode) i.parent = null; this.children = []; this.content = ''; this.append(...items); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
    addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
    fire(t = 'click', ev = {}) { return Promise.all((this.listeners[t] || []).map((fn) => fn({ currentTarget: this, stopPropagation() {}, preventDefault() {}, ...ev }))); }
    focus() {}
    get textContent() { return this.content + this.children.map((c) => typeof c === 'string' ? c : c.textContent).join(''); }
    set textContent(t) { this.replaceChildren(); this.content = t; }
  }
  const el = (t, p, ...k) => new MiniNode(t, p, k);
  const all = (n, key) => [n, ...n.children.filter((c) => c instanceof MiniNode).flatMap((x) => all(x))].filter((x) => !key || x.props?.data?.egMemory === key);

  let closed = 0;
  let readMode = 'secret';
  const panel = MemoryEvidenceMod.mountEvidencePanel({
    el, host: el('root'), current: () => true, agentName: '하나', close: () => { closed++; },
    request: async (action) => {
      if (action === 'state') {
        return {
          decisionMode: 'on',
          captures: [
            { sourceId: 's1', revision: 'r1', label: '정상문서', lineCount: 10 },
            { sourceId: 's2', revision: 'r2', label: '금지문서', lineCount: 10, doNotRemember: true },
            { sourceId: 's3', revision: 'r3', label: '삭제문서', lineCount: 10, tombstone: true },
          ],
          rows: [
            { id: 'r1', label: '13,579토큰: PG 검증' },
            { id: 'forb-1', label: 'FORBIDDEN_ROW', forbidden: true },
            { id: 'dnr-1', label: 'DNR_ROW', doNotRemember: true },
            { id: 'tomb-1', label: 'TOMB_ROW', tombstone: true },
            { id: 'rev-1', label: 'REVOKED_ROW', revoked: true },
          ],
        };
      }
      if (action === 'read') {
        if (readMode === 'forbidden') {
          return {
            trace: {
              version: 1,
              ledger: { sourceId: 's1', revision: 'r1', startLine: 1, endLine: 1, text: 'FORBIDDEN_TRACE', doNotRemember: true },
              sources: [{ sourceId: 's1', revision: 'r1', startLine: 2, endLine: 2, relation: 'counted', text: '근거' }],
            },
          };
        }
        return {
          trace: {
            version: 1,
            ledger: { sourceId: 's1', revision: 'r1', startLine: 1, endLine: 1, text: '실호출 2건(13,579토큰): PG 통과 | key=sk-proj-secret123456789012345 | Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig1234' },
            sources: [{ sourceId: 's1', revision: 'r1', startLine: 2, endLine: 2, relation: 'counted', text: '비밀번호: topSecret999!' }],
          },
        };
      }
      return {};
    },
  });
  await new Promise((r) => setImmediate(r));
  for (const leaked of ['FORBIDDEN_ROW', 'DNR_ROW', 'TOMB_ROW', 'REVOKED_ROW', '금지문서', '삭제문서']) {
    assert.equal(panel.textContent.includes(leaked), false, `${leaked} leaked`);
  }

  await all(panel, 'read')[0].fire();
  await new Promise((r) => setImmediate(r));
  const traceText = all(panel, 'trace')[0].textContent;
  assert.equal(traceText.includes('sk-proj-secret'), false);
  assert.equal(traceText.includes('eyJhbGci'), false);
  assert.equal(traceText.includes('topSecret999'), false);
  assert.ok(traceText.includes('13,579토큰): PG'));

  readMode = 'forbidden';
  await all(panel, 'read')[0].fire();
  await new Promise((r) => setImmediate(r));
  assert.equal(all(panel, 'trace')[0].textContent.includes('FORBIDDEN_TRACE'), false);

  await panel.fire('keydown', { key: 'Escape', isComposing: false, keyCode: 0, which: 229 });
  assert.equal(closed, 0);
});
