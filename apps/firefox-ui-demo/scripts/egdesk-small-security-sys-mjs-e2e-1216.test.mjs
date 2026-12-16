// 임시 이름(승인 대기): scripts/egdesk-small-security-sys-mjs-e2e-1216.test.mjs
// Round 20261216 Cycle BH — Security-Critical Small `.sys.mjs` Hardening E2E Suite
// Pure-Node positive + adversarial negative regression coverage across all 12 <200L
// security-critical overlay/resources/*.sys.mjs modules.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import * as BoardExport from '../overlay/resources/EGDeskBoardExport.sys.mjs';
import * as AccountCtx from '../overlay/resources/EGDeskBrowserAccountContext.sys.mjs';
import * as BrowserGrant from '../overlay/resources/EGDeskBrowserGrant.sys.mjs';
import * as BoardConsent from '../overlay/resources/EGDeskBoardConsent.sys.mjs';
import * as BoardMembership from '../overlay/resources/EGDeskBoardMembership.sys.mjs';
import * as ForgetQueue from '../overlay/resources/EGDeskForgetQueue.sys.mjs';
import {
  EGDeskRecordingTimelineParent,
  registerTimelineParentController,
} from '../overlay/resources/EGDeskRecordingTimelineParent.sys.mjs';
import * as CardLease from '../overlay/resources/EGDeskCardLease.sys.mjs';
import * as ClaudeBrowserSend from '../overlay/resources/EGDeskClaudeBrowserSend.sys.mjs';
import * as ErrorText from '../overlay/resources/EGDeskErrorText.sys.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import * as ThreadMembers from '../overlay/resources/EGDeskThreadMembers.sys.mjs';

// Synthetic secret fixtures built dynamically at runtime (0 raw secret literals in source).
const SYNTH_SK = ['sk', 'proj', '9876543210abcdef'].join('-');
const SYNTH_AIZA = ['AIza', 'SyD9876543210abcdefghijk'].join('');
const SYNTH_GHP = ['ghp', '1234567890abcdefghijklmnop'].join('_');
const SYNTH_XOXB = ['xoxb', '123456789012', 'abcdefghijkl'].join('-');
const SYNTH_AKIA = ['AKIA', '1234567890ABCDEF'].join('');
const SYNTH_PEM = [
  ['-----BEGIN', 'RSA', 'PRIVATE KEY-----'].join(' '),
  'MIIEowIBAAKCAQEAsyntheticBodyPayload1234567890',
  ['-----END', 'RSA', 'PRIVATE KEY-----'].join(' '),
].join('\n');
const SYNTH_BEARER = ['Bearer', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig12345'].join(' ');
const SYNTH_URL_PAT = ['https://', 'pat_secret_tok999', '@github.com/org/repo'].join('');
const SYNTH_URL_CREDS = ['https://', 'alice', ':', 'SuperPass99', '@internal.example.test/api'].join('');

function makeThrowingProxy() {
  return new Proxy({}, {
    get() { throw new Error('getter trap'); },
    has() { throw new Error('has trap'); },
    ownKeys() { throw new Error('ownKeys trap'); },
  });
}

const settle = async (n = 8) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

// ============================================================================
// 1. EGDeskBoardExport.sys.mjs
// ============================================================================
test('1. EGDeskBoardExport: filename surrogate/BiDi/double-.canvas/huge-DoS, toJSON TOCTOU, throwing abort listener & proxy', async () => {
  // Lone UTF-16 surrogates, BiDi marks (LRM/RLM/RLO), C1 controls, double .canvas with trailing dots/spaces, COM0
  const surr = BoardExport.boardCanvasFilename('회의\uD800보드\uDC00\u200f\u202e\u0085');
  assert.equal(surr.isWellFormed(), true, 'filename must be well-formed UTF-16');
  assert.equal(/[\u0080-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(surr), false);
  assert.equal(BoardExport.boardCanvasFilename('기획.canvas...'), '기획.canvas');
  assert.equal(BoardExport.boardCanvasFilename('기획.canvas .canvas '), '기획.canvas');
  assert.equal(BoardExport.boardCanvasFilename('COM0'), 'Board-COM0.canvas');
  assert.equal(BoardExport.boardCanvasFilename('LPT0.txt'), 'Board-LPT0.txt.canvas');

  // NFD Korean board name normalizes to NFC and matches NFC output
  const nfdTitle = '회의 자료 정리'.normalize('NFD');
  assert.equal(BoardExport.boardCanvasFilename(nfdTitle), '회의 자료 정리.canvas');

  // Huge title (100k chars) completes rapidly and stays bounded without allocating huge code-point arrays
  const hugeName = BoardExport.boardCanvasFilename('가'.repeat(100_000));
  assert.ok(Buffer.byteLength(hugeName) <= 200);
  assert.ok(hugeName.endsWith('.canvas'));

  // toJSON() TOCTOU bypass: canvas reports 0 nodes before stringify, but toJSON() returns mismatched/malicious payload
  const writes = [];
  const toJsonFlow = BoardExport.createEGDeskBoardExport({
    request: async () => ({
      canvas: {
        nodes: [],
        edges: [],
        toJSON() { return { nodes: [{ id: 'injected', type: 'text', text: 'hijack' }], edges: [] }; },
      },
      report: { nodes: 0, edges: 0, omitted: [] },
    }),
    saveText: async (opts) => { writes.push(opts); return { saved: true }; },
  });
  const toJsonRes = await toJsonFlow.exportBoard({ boardId: 'board-1', title: 'B', hasStoredBoard: true });
  assert.equal(toJsonRes.status, 'failed');
  assert.equal(toJsonRes.code, 'BOARD_EXPORT_RESPONSE_INVALID');
  assert.equal(writes.length, 0);

  // Cyclic object in canvas fails closed cleanly with zero writes
  const cyclic = { nodes: [], edges: [] };
  cyclic.self = cyclic;
  const cycFlow = BoardExport.createEGDeskBoardExport({
    request: async () => ({ canvas: cyclic, report: { nodes: 0, edges: 0, omitted: [] } }),
    saveText: async (opts) => { writes.push(opts); return { saved: true }; },
  });
  const cycRes = await cycFlow.exportBoard({ boardId: 'board-1', title: 'C', hasStoredBoard: true });
  assert.equal(cycRes.status, 'failed');
  assert.equal(cycRes.code, 'BOARD_EXPORT_RESPONSE_INVALID');
  assert.equal(writes.length, 0);

  // Throwing AbortController.abort() must NOT corrupt dispose() or invalidate() state
  const pendingReq = Promise.withResolvers();
  const abortFlow = BoardExport.createEGDeskBoardExport({
    request: () => pendingReq.promise,
    saveText: async () => ({ saved: true }),
  });
  const expP = abortFlow.exportBoard({ boardId: 'board-1', title: 'Abort', hasStoredBoard: true });
  const origAbort = AbortController.prototype.abort;
  AbortController.prototype.abort = function () { throw new Error('abort crash'); };
  try {
    assert.doesNotThrow(() => abortFlow.dispose());
  } finally {
    AbortController.prototype.abort = origAbort;
  }
  assert.equal(abortFlow.snapshot().status, 'disposed');
  assert.equal((await expP).status, 'stale');

  // Throwing Proxy projection fails cleanly without unhandled sync throw
  const proxyFlow = BoardExport.createEGDeskBoardExport({
    request: async () => ({ canvas: { nodes: [], edges: [] }, report: { nodes: 0, edges: 0, omitted: [] } }),
    saveText: async () => ({ saved: true }),
  });
  const proxyRes = await proxyFlow.exportBoard(makeThrowingProxy());
  assert.equal(proxyRes.status, 'failed');
  assert.equal(proxyRes.code, 'BOARD_EXPORT_INPUT');
});

// ============================================================================
// 2. EGDeskBrowserAccountContext.sys.mjs
// ============================================================================
test('2. EGDeskBrowserAccountContext: resolveSiteDefault mode/kind/secret-leak defense, pruneSiteDefaults __proto__ safety, malformed site keys, BiDi/surrogate cleanName', () => {
  const SCOPE = '11111111-2222-4333-8444-555555555555';
  const KEY_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const usable = new Set([KEY_A]);

  // Malformed site keys must be rejected by siteKeyForUrl / setSiteDefault / normalizeSiteDefaults
  for (const badSite of ['...', '.evil.com', 'evil.com.', 'foo..bar', ':::', 'a:b', '__proto__', '[not-ipv6]']) {
    const empty = AccountCtx.normalizeSiteDefaults(null, { profileScopeId: SCOPE });
    assert.throws(() => AccountCtx.setSiteDefault(empty, badSite, { mode: 'always', context: { kind: 'default' } }), TypeError, `badSite=${badSite}`);
  }
  assert.equal(AccountCtx.siteKeyForUrl('https://evil.com../'), null);
  assert.equal(AccountCtx.siteKeyForUrl('javascript:alert(1)'), null);
  assert.equal(AccountCtx.siteKeyForUrl(SYNTH_URL_CREDS), null);

  // resolveSiteDefault must NOT accept mode:'ask', forged context.kind, or leak extra secret/cookie fields
  const poisonedStore = {
    version: 1,
    profileScopeId: SCOPE,
    sites: {
      'ask-only.test': { mode: 'ask', context: { kind: 'default' } },
      'evil-kind.test': { mode: 'always', context: { kind: 'injected-admin', browserIdentityKey: KEY_A } },
      'leaky.test': { mode: 'always', context: { kind: 'container', browserIdentityKey: KEY_A, cookies: 'sid=secret', token: SYNTH_SK } },
    },
  };
  assert.deepEqual(AccountCtx.resolveSiteDefault(poisonedStore, 'https://ask-only.test/', { usableKeys: usable }), { mode: 'ask', site: 'ask-only.test' });
  assert.deepEqual(AccountCtx.resolveSiteDefault(poisonedStore, 'https://evil-kind.test/', { usableKeys: usable }), { mode: 'ask', site: 'evil-kind.test' });
  const resolved = AccountCtx.resolveSiteDefault(poisonedStore, 'https://leaky.test/', { usableKeys: usable });
  assert.deepEqual(resolved, { mode: 'always', site: 'leaky.test', context: { kind: 'container', browserIdentityKey: KEY_A } });
  assert.equal('cookies' in resolved.context, false);
  assert.equal('token' in resolved.context, false);

  // pruneSiteDefaults resists __proto__ payload without mutating prototype and strips corrupt entries
  const rawSites = JSON.parse(`{"__proto__":{"mode":"always","context":{"kind":"default"}},"evil..com":{"mode":"always","context":{"kind":"default"}},"ok.test":{"mode":"always","context":{"kind":"container","browserIdentityKey":"${KEY_A}","cookie":"leaked"}}}`);
  const pruned = AccountCtx.pruneSiteDefaults({ version: 1, profileScopeId: SCOPE, sites: rawSites }, usable);
  assert.equal(Object.getPrototypeOf(pruned.sites), Object.prototype);
  assert.equal(Object.hasOwn(pruned.sites, '__proto__'), false);
  assert.deepEqual(Object.keys(pruned.sites), ['ok.test']);
  assert.deepEqual(pruned.sites['ok.test'], { mode: 'always', context: { kind: 'container', browserIdentityKey: KEY_A } });

  // constructor single-label host still works safely via own-property defineProperty without prototype pollution
  const ctorStore = AccountCtx.setSiteDefault(AccountCtx.normalizeSiteDefaults(null, { profileScopeId: SCOPE }), 'constructor', { mode: 'always', context: { kind: 'default' } });
  assert.equal(Object.hasOwn(ctorStore.sites, 'constructor'), true);
  assert.deepEqual(AccountCtx.resolveSiteDefault(ctorStore, 'http://constructor/'), { mode: 'always', site: 'constructor', context: { kind: 'default' } });

  // BiDi overrides & split UTF-16 surrogates in container names + null options safety
  const picker = AccountCtx.accountPickerModel({
    currentUserContextId: 2,
    contexts: [{ kind: 'container', userContextId: 2, browserIdentityKey: KEY_A, name: '\u202e업무' + 'a'.repeat(96) + '😀\uD800' }],
    url: 'https://ask-only.test/',
    store: poisonedStore,
  });
  assert.equal(picker.siteDefault, 'ask', 'mode:ask entry must not display as always');
  assert.equal(picker.items[1].label.isWellFormed(), true);
  assert.equal(picker.items[1].label.includes('\u202e'), false);
  assert.doesNotThrow(() => AccountCtx.normalizeSiteDefaults(null, null));
  assert.doesNotThrow(() => AccountCtx.resolveSiteDefault(null, 'https://example.test/', null));
  assert.doesNotThrow(() => AccountCtx.accountPickerModel(null));
  assert.equal(AccountCtx.planAccountSwitch(null).action, 'blocked');
});

// ============================================================================
// 3. EGDeskBrowserGrant.sys.mjs
// ============================================================================
test('3. EGDeskBrowserGrant: wildcard/scheme injection in browserSitePatterns, undefined===undefined bypass, future/corrupt clocks, credentialed URLs', () => {
  const eTLD = host => host.split('.').slice(-2).join('.');
  const binding = (url = 'https://app.example.test/home', extra = {}) => ({
    cardEpoch: 'ep-1', profileId: 'prof-1', userContextId: 0,
    accountId: 'acc-1', engineAccountKey: 'codex:1', authorityEpoch: 1,
    url, ...extra,
  });

  // Wildcard / invalid host / scheme / credential URL injection in browserSitePatterns
  for (const bad of ['*', '*.com', '*.*', 'javascript:alert(1)', 'evil.test/path', 'evil..test', '.evil.test', 'evil.test..', SYNTH_URL_CREDS, 'http://[::1]:8080/../../']) {
    if (bad === 'http://[::1]:8080/../../') {
      assert.deepEqual(BrowserGrant.browserSitePatterns(bad), ['[::1]']);
    } else {
      assert.deepEqual(BrowserGrant.browserSitePatterns(bad), [], `must reject site pattern: ${bad}`);
    }
  }
  // Uppercase HTTPS:// still works cleanly and IPv6-mapped IPv4 still preserved
  assert.deepEqual(BrowserGrant.browserSitePatterns('HTTPS://Docs.Example.Test/x'), ['docs.example.test']);
  assert.deepEqual(BrowserGrant.browserSitePatterns('[::ffff:127.0.0.1]'), ['[::ffff:127.0.0.1]']);
  assert.deepEqual(BrowserGrant.browserNavigationPolicy(['*', '*.com', 'pay.test']).allow, ['pay.test', '*.pay.test']);

  // Credentialed URL cannot mint or hold a grant
  assert.equal(BrowserGrant.browserGrantSite(SYNTH_URL_CREDS, eTLD), null);
  assert.equal(BrowserGrant.browserGrantRecord({ clientThreadId: 't1', cardId: 'c1', current: binding(SYNTH_URL_CREDS), now: 1000, siteForHost: eTLD }), null);
  assert.equal(BrowserGrant.browserGrantNavigation(SYNTH_URL_CREDS, 'https://app.example.test/', new Set(), eTLD).reason, 'credentials-in-url');

  // undefined === undefined forged grant with missing card/account fields MUST fail closed
  const forgedGrant = { site: 'example.test', grantedAt: 1000, lastUsedAt: 1000, revoked: false };
  const sparseCurrent = { url: 'https://app.example.test/' };
  assert.equal(BrowserGrant.browserGrantState(forgedGrant, sparseCurrent, { now: 1000, siteForHost: eTLD }).valid, false);

  // Missing grant.site cannot pass even when current site is in allowed sites
  const validGrant = BrowserGrant.browserGrantRecord({ clientThreadId: 't1', cardId: 'c1', current: binding(), now: 1000, siteForHost: eTLD });
  assert.equal(BrowserGrant.browserGrantState({ ...validGrant, site: null }, binding(), { now: 1000, sites: new Set(['example.test']), siteForHost: eTLD }).valid, false);

  // Corrupt lastUsedAt (NaN/Infinity) must NOT fall back to grantedAt; far-future lastUsedAt must NOT be immortal
  assert.equal(BrowserGrant.browserGrantState({ ...validGrant, lastUsedAt: NaN }, binding(), { now: 1000, siteForHost: eTLD }).reason, 'idle');
  assert.equal(BrowserGrant.browserGrantState({ ...validGrant, lastUsedAt: Infinity }, binding(), { now: 1000, siteForHost: eTLD }).reason, 'idle');
  assert.equal(BrowserGrant.browserGrantState({ ...validGrant, lastUsedAt: 1e308 }, binding(), { now: 1000, siteForHost: eTLD }).reason, 'idle');
  assert.equal(BrowserGrant.browserGrantState(validGrant, binding(), { now: -1, siteForHost: eTLD }).reason, 'idle');

  // browserGrantRecord rejects NaN/Infinity/negative now & null options; throwing proxy fails closed
  assert.equal(BrowserGrant.browserGrantRecord({ clientThreadId: 't1', cardId: 'c1', current: binding(), now: NaN, siteForHost: eTLD }), null);
  assert.equal(BrowserGrant.browserGrantRecord({ clientThreadId: 't1', cardId: 'c1', current: binding(), now: -5, siteForHost: eTLD }), null);
  assert.equal(BrowserGrant.browserGrantRecord(null), null);
  assert.equal(BrowserGrant.browserGrantState(makeThrowingProxy(), binding(), null).valid, false);
  assert.equal(BrowserGrant.browserGrantState(validGrant, binding(), { now: 1000, siteForHost: eTLD, held: 'yes' }).reason, 'held');
  assert.equal(BrowserGrant.browserGrantState({ ...validGrant, revoked: 1 }, binding(), { now: 1000, siteForHost: eTLD }).reason, 'revoked');

  // Positive control: valid grant with cross-realm Set still succeeds
  const xSet = vm.runInNewContext('new Set(["pay.test"])');
  assert.deepEqual(BrowserGrant.browserGrantState(validGrant, binding('https://checkout.pay.test/'), { now: 2000, sites: xSet, siteForHost: eTLD }), { valid: true, reason: 'valid' });
});

// ============================================================================
// 4. EGDeskBoardConsent.sys.mjs
// ============================================================================
test('4. EGDeskBoardConsent: fail-closed on array/corrupt consent payloads, prototype-inherited agenda/consent, oversized feature lists', () => {
  // Array-with-expando corrupt consent payload must fail closed (never allow)
  const arrConsent = Object.assign([], { features: ['nunchiBrowser'] });
  assert.deepEqual(BoardConsent.consentFeaturesOf({ agenda: { consent: arrConsent } }), []);
  assert.equal(BoardConsent.boardConsentAllows({ agenda: { consent: arrConsent } }, 'nunchiBrowser'), false);

  const arrBody = Object.assign([], { agenda: { consent: { features: ['nunchiBrowser'] } } });
  assert.equal(BoardConsent.boardConsentAllows(arrBody, 'nunchiBrowser'), false);

  // Prototype-inherited agenda / consent / features must NOT bypass consent enforcement
  const inheritedBody = Object.create({ agenda: { consent: { features: ['nunchiBrowser', 'decisionFirst'] } } });
  assert.deepEqual(BoardConsent.consentFeaturesOf(inheritedBody), []);
  assert.equal(BoardConsent.boardConsentAllows(inheritedBody, 'nunchiBrowser'), false);

  const inheritedConsent = { agenda: Object.create({ consent: { features: ['nunchiBrowser'] } }) };
  assert.equal(BoardConsent.boardConsentAllows(inheritedConsent, 'nunchiBrowser'), false);

  // Oversized corrupt features list fails closed
  const hugeList = new Array(1000).fill('nunchiBrowser');
  assert.deepEqual(BoardConsent.consentFeaturesOf({ agenda: { consent: { features: hugeList } } }), []);

  // Positive control: genuine saved board consent still works and setConsentFeature stays immutable
  const saved = { version: 1, agenda: { id: 'b1', consent: { features: ['nunchiBrowser', 'topicSave'], grantedAt: 100 } } };
  assert.deepEqual(BoardConsent.consentFeaturesOf(saved, false), ['nunchiBrowser']);
  assert.deepEqual(BoardConsent.consentFeaturesOf(saved, true), ['nunchiBrowser', 'topicSave']);
  assert.equal(BoardConsent.boardConsentAllows(saved, 'nunchiBrowser'), true);
  assert.equal(BoardConsent.boardConsentAllows(saved, 'topicSave', false), false);
});

// ============================================================================
// 5. EGDeskBoardMembership.sys.mjs
// ============================================================================
test('5. EGDeskBoardMembership: unknown action fail-closed, NUL/whitespace viewId dedup hygiene, Object.create(null) talk message safety, cyclic bindings', () => {
  const projections = {
    p1: { id: 'p1', boardId: 'b-1', title: '기획\u202e\u0000보드', members: [], idMap: {}, offset: { x: 0, y: 0 } },
  };

  // Unknown action must fail closed instead of silently executing addProjectionMember
  for (const badAction of ['delete', 'evil', '', null, 123]) {
    const res = BoardMembership.planMembershipChange(projections, {
      action: badAction,
      projectionId: 'p1',
      viewId: 'v1',
      record: { id: 'v1', type: 'browser', geometry: { x: 0, y: 0, width: 100, height: 100 } },
    });
    assert.equal(res.changed, false, `unknown action ${String(badAction)} must not mutate`);
    assert.deepEqual(res.patches, []);
  }
  assert.equal(BoardMembership.planMembershipChange(projections, null).changed, false);

  // NUL-byte and whitespace-padded view IDs are sanitized / deduplicated
  const facts = BoardMembership.membershipTalkFacts({
    projections,
    views: [
      { id: 'v1\0evil', kind: 'memo', title: 'Evil', projectionId: 'p1', eligible: true },
      { id: '  v1  ', kind: 'memo', title: 'First', projectionId: 'p1', eligible: true },
      { id: 'v1', kind: 'memo', title: 'Duplicate', projectionId: 'p1', eligible: true },
    ],
    focusedId: 'v1',
  });
  assert.deepEqual(Object.keys(facts.membership), ['v1']);
  assert.equal(facts.cards.length, 1);
  assert.equal(facts.cards[0].id, 'v1');
  assert.equal(facts.boards[0].title, '기획보드', 'BiDi/NUL stripped from board title');

  // membershipTalkTarget rejects NUL-byte cardId and trims valid cardId
  assert.equal(BoardMembership.membershipTalkTarget({ cardId: 'v1\0bad', boardId: 'b-1' }, projections), null);
  assert.deepEqual(BoardMembership.membershipTalkTarget({ cardId: ' v1 ', boardId: 'b-1' }, projections), { action: 'add', viewId: 'v1', projectionId: 'p1' });

  // membershipTalkRequest must not crash on Object.create(null) / Symbol text, lone surrogates, or null options
  const okRun = { status: 'completed', runId: 'r1' };
  assert.equal(BoardMembership.membershipTalkRequest({
    run: okRun, thread: { messages: [{ role: 'user', text: Object.create(null) }] }, dm: true, clientThreadId: 'dm1', facts,
  }), null);
  assert.equal(BoardMembership.membershipTalkRequest({
    run: okRun, thread: { messages: [{ role: 'user', text: Symbol('s') }] }, dm: true, clientThreadId: 'dm1', facts,
  }), null);
  const wellFormedReq = BoardMembership.membershipTalkRequest({
    run: okRun, thread: { messages: [{ role: 'user', text: '보드에 \uD800 넣어줘' }] }, dm: true, clientThreadId: 'dm1', facts,
  });
  assert.equal(wellFormedReq.message.isWellFormed(), true);
  assert.equal(BoardMembership.membershipTalkEnabled(makeThrowingProxy()), false);
  assert.equal(BoardMembership.membershipTalkRequest(null), null);
  assert.doesNotThrow(() => BoardMembership.membershipMenuItems(null));
  assert.doesNotThrow(() => BoardMembership.suggestionCopy(null));
  assert.equal(BoardMembership.membershipSuggestion(null), null);

  // inPlaceBoardProjection survives cyclic contextBindings cleanly
  const cycBinding = { kind: 'view' };
  cycBinding.self = cycBinding;
  const bound = BoardMembership.inPlaceBoardProjection({
    version: 1, savedAt: 1,
    agenda: { id: 'b-cyc', title: 'Cyclic', contextBindings: [cycBinding] },
    cards: [], shapes: [],
  }, 'proj-cyc');
  assert.deepEqual(bound.bindings, []);
});

// ============================================================================
// 6. EGDeskForgetQueue.sys.mjs
// ============================================================================
test('6. EGDeskForgetQueue: backoff NaN/Infinity/empty/overflow clamping, control-char ID rejection, timer cleanup & post-stop enqueue guard', async () => {
  // parsePending rejects non-strings, NUL/CRLF IDs, and caps at FORGET_QUEUE_MAX
  assert.deepEqual(ForgetQueue.parsePending({ toString() { throw new Error('trap'); } }), []);
  assert.deepEqual(ForgetQueue.parsePending(JSON.stringify(['good-1', 'bad\0id', 'bad\r\nid', 'good-2'])), ['good-1', 'good-2']);
  assert.equal(ForgetQueue.retryable(makeThrowingProxy()), true);
  assert.throws(() => ForgetQueue.createForgetQueue(null), TypeError);

  // Malformed backoff arrays ([], [NaN, -5, Infinity], [1e15]) must normalize to finite bounded delays
  const recordedDelays = [];
  for (const badBackoff of [[], [NaN, -100, Infinity, 'bad'], null]) {
    recordedDelays.length = 0;
    const q = ForgetQueue.createForgetQueue({
      send: async () => { throw new Error('net down'); },
      backoff: badBackoff,
      setTimer: (_fn, ms) => { recordedDelays.push(ms); return { id: recordedDelays.length }; },
      clearTimer: () => {},
    });
    assert.equal(q.enqueue('room\0bad'), false);
    assert.equal(q.enqueue('room\r\nbad'), false);
    assert.equal(q.enqueue('room-ok'), true);
    await settle();
    assert.equal(recordedDelays.length, 1);
    assert.equal(recordedDelays[0], ForgetQueue.FORGET_BACKOFF_MS[0], 'malformed backoff must fall back to default schedule');
    q.stop();
    assert.equal(q.enqueue('after-stop'), false, 'enqueue after stop must fail closed');
  }

  // Huge backoff clamps to 32-bit timer max (2_147_483_647) instead of overflowing
  const hugeDelays = [];
  const qHuge = ForgetQueue.createForgetQueue({
    send: async () => { throw new Error('down'); },
    backoff: [1e15],
    setTimer: (_fn, ms) => { hugeDelays.push(ms); return 1; },
    clearTimer: () => {},
  });
  qHuge.enqueue('room-huge');
  await settle();
  assert.equal(hugeDelays[0], 2_147_483_647);
  qHuge.stop();

  // Throwing setTimer / clearTimer must not produce unhandled rejections or leak timer state
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const qThrow = ForgetQueue.createForgetQueue({
      send: async () => { throw new Error('down'); },
      setTimer: () => { throw new Error('window closing'); },
      clearTimer: () => { throw new Error('clear boom'); },
    });
    qThrow.enqueue('room-throw');
    await new Promise(r => setImmediate(r));
    assert.equal(unhandled.length, 0);
    assert.doesNotThrow(() => qThrow.stop());
    assert.equal(qThrow.idle(), true);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

// ============================================================================
// 7. EGDeskRecordingTimelineParent.sys.mjs
// ============================================================================
test('7. EGDeskRecordingTimelineParent: untrusted IPC validation, source:desk anti-spoofing, secret masking + Gate 120 preservation, bounded depth/size', () => {
  const win = { id: 'win-sec' };
  const events = [];
  const unreg = registerTimelineParentController({
    window: win,
    onBrowserActorEvent: (info, payload) => events.push({ info, payload }),
  });
  const unregPrim = registerTimelineParentController('not-an-object');
  try {
    const parent = new EGDeskRecordingTimelineParent();
    const card = { id: 'card-7', ownerGlobal: win };
    const browser = { ownerGlobal: win, closest: sel => (sel === '.egd-browser-card' ? card : null) };
    const bc = { id: 70, embedderElement: browser };
    bc.top = bc;
    parent.browsingContext = bc;

    // Malformed messages, arrays, missing kind, and throwing proxies are silently dropped
    assert.equal(parent.receiveMessage(makeThrowingProxy()), null);
    assert.equal(parent.receiveMessage({ name: 'EGDeskRecordingTimeline:Event', data: ['not', 'object'] }), null);
    assert.equal(parent.receiveMessage({ name: 'EGDeskRecordingTimeline:Event', data: { kind: '' } }), null);
    assert.equal(events.length, 0);

    // Compromised child attempts: source:'desk' spoofing, secrets, Korean NFD password, Gate 120 token count,
    // forbidden keys, prototype keys, deep nesting, cyclic object, oversized strings & arrays
    const deep = { level: 1, next: { level: 2, next: { level: 3, next: { level: 4, next: { level: 5, next: { level: 6, secret: SYNTH_SK } } } } } };
    const cyc = { label: 'loop' };
    cyc.self = cyc;
    const rawData = JSON.parse(`{"__proto__":{"polluted":true},"password":"rawPassword1","cookie":"sid=123","authorization":"${SYNTH_BEARER}","note":"init"}`);
    rawData.msg = `leak ${SYNTH_SK} ${SYNTH_AIZA} ${SYNTH_GHP} ${SYNTH_XOXB} ${SYNTH_AKIA} ${'비밀번호'.normalize('NFD')}: koPass1 토큰: koTok2 | 13,579토큰: PG | 10만토큰: 완료`;
    rawData.url = SYNTH_URL_CREDS;
    rawData.big = 'x'.repeat(5000);
    rawData.arr = Array.from({ length: 100 }, (_, i) => i);
    rawData.deep = deep;
    rawData.cyc = cyc;

    parent.receiveMessage({
      name: 'EGDeskRecordingTimeline:Event',
      data: {
        sessionId: 'rec-20261216-ipc',
        source: 'desk', // SPOOF ATTEMPT
        kind: 'console',
        wallMs: NaN,
        data: rawData,
      },
    });

    assert.equal(events.length, 1);
    const { payload } = events[0];
    assert.equal(payload.source, 'browser', 'untrusted child actor must NEVER spoof source:desk');
    assert.equal('wallMs' in payload, false, 'NaN wallMs must be omitted');
    assert.equal(Object.getPrototypeOf(payload.data), Object.prototype);
    assert.equal(Object.hasOwn(payload.data, '__proto__'), false);
    assert.equal('password' in payload.data, false, 'forbidden password key stripped');
    assert.equal('cookie' in payload.data, false, 'forbidden cookie key stripped');
    assert.equal('authorization' in payload.data, false, 'forbidden authorization key stripped');
    const serialized = JSON.stringify(payload.data);
    for (const secret of [SYNTH_SK, SYNTH_AIZA, SYNTH_GHP, SYNTH_XOXB, SYNTH_AKIA, 'koPass1', 'koTok2', 'SuperPass99', 'rawPassword1']) {
      assert.equal(serialized.includes(secret), false, `secret leaked in parent IPC payload: ${secret}`);
    }
    // Gate 120 legitimate Korean token counts MUST survive intact
    assert.equal(payload.data.msg.includes('13,579토큰: PG'), true, `Gate 120 broken: ${payload.data.msg}`);
    assert.equal(payload.data.msg.includes('10만토큰: 완료'), true, `Gate 120 broken: ${payload.data.msg}`);
    // Bounded sizes
    assert.ok(payload.data.big.length <= 1024);
    assert.equal(payload.data.arr.length, 32);
    assert.equal(payload.data.cyc.self, '[circular]');
    assert.equal(payload.data.deep.next.next.next.next.next, '[truncated]');
  } finally {
    unreg();
    unregPrim();
  }
});

// ============================================================================
// 8. EGDeskCardLease.sys.mjs
// ============================================================================
test('8. EGDeskCardLease: negative/NaN/future-immortal clock guards, null/malformed lease fail-closed, bounded timer & task list', () => {
  // Reject negative, NaN, Infinity, or huge (>MAX_SAFE_INTEGER) timestamps in leaseStart / leaseBeat
  const init = CardLease.createLease();
  for (const badNow of [-1, NaN, Infinity, -Infinity, 1e308]) {
    assert.equal(CardLease.leaseStart(init, 't1', badNow).state, 'person', `badNow=${badNow}`);
  }
  const active = CardLease.leaseStart(init, 't1', 1000);
  assert.equal(CardLease.leaseBeat(active, -5).lastBeatAt, 1000);
  assert.equal(CardLease.leaseBeat(active, 1e308).lastBeatAt, 1000);

  // Future-dated immortal lease expires fail-closed; leaseExpiryIn clamps to finite timer range
  const futureForged = { ...active, lastBeatAt: 1000 + CardLease.CARD_LEASE_EXPIRY_MS * 10 };
  assert.equal(CardLease.leaseExpire(futureForged, 1000).state, 'person');
  const timerDelay = CardLease.leaseExpiryIn({ ...active, lastBeatAt: 1000 + 50_000 }, 1000);
  assert.ok(Number.isFinite(timerDelay) && timerDelay >= 1 && timerDelay <= CardLease.CARD_LEASE_EXPIRY_MS);
  const hugeMsDelay = CardLease.leaseExpiryIn(active, 1000, 1e15);
  assert.ok(hugeMsDelay <= 2_147_483_647);

  // Null / malformed lease objects & null options never throw (no stuck lock)
  assert.equal(CardLease.leaseStart(null, 't1', 1000, null).state, 'agent');
  assert.equal(CardLease.leaseStop(null, 't1', null).state, 'person');
  assert.equal(CardLease.leaseStop({ state: 'agent', tasks: null, generation: NaN }, 't1').state, 'person');
  assert.equal(CardLease.leaseEnd(null, 't1').state, 'person');
  assert.equal(CardLease.leasePause(null).state, 'person');
  assert.equal(CardLease.leaseHandoff(null).state, 'person');
  assert.equal(CardLease.leaseReset(active, Object.create(null)).reason, 'reset');
  assert.equal(CardLease.leaseReset(active, Symbol('r')).reason, 'reset');
  assert.equal(CardLease.leaseExpire(null, 1000).state, 'person');
  assert.equal(CardLease.leaseExpiryIn(null, 1000), 0);
  assert.equal(CardLease.leaseShouldBlurFocus(active, null), false);
  assert.equal(CardLease.leaseShouldBlock(active, makeThrowingProxy(), { inPageArea: true }), false);
  assert.equal(CardLease.stepIsHumanStep(makeThrowingProxy()), false);

  // Bounded task list (cap at 256)
  let many = init;
  for (let i = 0; i < 300; i++) many = CardLease.leaseStart(many, `task-${i}`, 1000 + i);
  assert.equal(many.tasks.length, 256);
});

// ============================================================================
// 9. EGDeskClaudeBrowserSend.sys.mjs
// ============================================================================
test('9. EGDeskClaudeBrowserSend: rejects dangerous URL schemes, negative contextPicked, oversized input arrays, throwing proxy, mutable captureInputs', () => {
  const makeCard = (permission, url) => ({
    id: 'b1',
    kind: 'browser',
    selectedByUser: true,
    browserToolPermission: permission,
    sourceRef: { viewId: 'b1', uri: url },
  });

  // Dangerous URL schemes rejected on Claude and blocked from live upgrade on Antigravity & claudeKeptInputs
  for (const badUrl of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'vbscript:msgbox(1)', SYNTH_URL_CREDS]) {
    const claudePlan = ClaudeBrowserSend.claudeBrowserSendPlan({
      engineId: 'claude',
      capable: true,
      selectedInputs: [makeCard('interact', badUrl)],
      threadInputs: [makeCard('interact', badUrl)],
    });
    assert.equal(claudePlan.refuse, true, `Claude must refuse ${badUrl}`);
    assert.equal(claudePlan.live, false);

    const agyPlan = ClaudeBrowserSend.claudeBrowserSendPlan({
      engineId: 'antigravity',
      antigravityLive: true,
      selectedInputs: [makeCard('observe', badUrl)],
    });
    assert.equal(agyPlan.live, false, `Antigravity must not live-upgrade ${badUrl}`);
    assert.deepEqual(ClaudeBrowserSend.claudeKeptInputs(true, [makeCard('interact', badUrl)]), []);
  }

  // Negative contextPicked (-1) and NaN briefingInputs on mixed mode must refuse
  assert.equal(ClaudeBrowserSend.claudeBrowserSendPlan({
    engineId: 'claude', capable: true, contextPicked: -1,
    selectedInputs: [makeCard('interact', 'https://docs.example.test/')],
  }).refuse, true);
  assert.equal(ClaudeBrowserSend.claudeBrowserSendPlan({
    engineId: 'claude', capable: true, mixed: true, briefingInputs: NaN,
    selectedInputs: [makeCard('interact', 'https://docs.example.test/')],
  }).refuse, true);

  // Oversized input array fails closed on Claude; throwing proxy fails closed
  const hugeInputs = Array.from({ length: 600 }, (_, i) => ({ id: `f-${i}`, kind: 'file' }));
  assert.equal(ClaudeBrowserSend.claudeBrowserSendPlan({ engineId: 'claude', capable: true, selectedInputs: hugeInputs }).refuse, true);
  assert.equal(ClaudeBrowserSend.claudeBrowserSendPlan(makeThrowingProxy()).refuse, true);
  assert.deepEqual(ClaudeBrowserSend.claudeKeptInputs(true, [makeThrowingProxy()]), []);

  // captureInputs is frozen and isolated from post-call caller mutation
  const callerInputs = [makeCard('observe', 'https://docs.example.test/')];
  const plan = ClaudeBrowserSend.claudeBrowserSendPlan({ engineId: 'claude', capable: false, selectedInputs: callerInputs });
  assert.equal(Object.isFrozen(plan.captureInputs), true);
  callerInputs.push({ id: 'mutated', kind: 'file' });
  assert.equal(plan.captureInputs.length, 1);

  // Positive control: safe https URL succeeds on Claude live & Antigravity live & claudeKeptInputs
  const safeInteract = makeCard('interact', 'https://docs.example.test/page');
  const safeObserve = makeCard('observe', 'https://docs.example.test/page');
  assert.equal(ClaudeBrowserSend.claudeBrowserSendPlan({ engineId: 'claude', capable: true, selectedInputs: [safeInteract] }).live, true);
  assert.equal(ClaudeBrowserSend.claudeBrowserSendPlan({ engineId: 'antigravity', antigravityLive: true, selectedInputs: [safeObserve] }).live, true);
  assert.equal(ClaudeBrowserSend.claudeKeptInputs(true, [safeInteract]).length, 1);
});

// ============================================================================
// 10. EGDeskErrorText.sys.mjs
// ============================================================================
test('10. EGDeskErrorText: ANSI CSI/BiDi/ZWSP smuggling defense, compound secret keys, URL token-as-username, PEM & Gate 120 Korean token preservation', () => {
  const cases = [
    [`\x1b[31m${SYNTH_SK}\x1b[0m`, SYNTH_SK],
    [`\x1b[31m${SYNTH_AIZA}\x1b[0m`, SYNTH_AIZA],
    [`${SYNTH_SK.slice(0, 3)}\u200b${SYNTH_SK.slice(3)}`, SYNTH_SK.slice(3)],
    [`Bearer \u202esecretToken1234567890`, 'secretToken1234567890'],
    [`비밀\u200b번호: mySecretPass999`, 'mySecretPass999'],
    [`failed: access_token=superSecretAccess999 client_secret=superSecretClient888 db_password=dbPass777`, 'superSecretAccess999'],
    [`failed: access_token=superSecretAccess999 client_secret=superSecretClient888 db_password=dbPass777`, 'superSecretClient888'],
    [`failed: access_token=superSecretAccess999 client_secret=superSecretClient888 db_password=dbPass777`, 'dbPass777'],
    [`git fetch ${SYNTH_URL_PAT}`, 'pat_secret_tok999'],
    [`proxy ${SYNTH_URL_CREDS}`, 'SuperPass99'],
    [`key ${SYNTH_GHP} slack ${SYNTH_XOXB} aws ${SYNTH_AKIA}`, SYNTH_GHP],
    [`key ${SYNTH_GHP} slack ${SYNTH_XOXB} aws ${SYNTH_AKIA}`, SYNTH_XOXB],
    [`key ${SYNTH_GHP} slack ${SYNTH_XOXB} aws ${SYNTH_AKIA}`, SYNTH_AKIA],
    [SYNTH_PEM, 'MIIEowIBAAKCAQEA'],
  ];
  for (const [input, leaked] of cases) {
    const out = ErrorText.extractErrorText(input);
    assert.equal(out.includes(leaked), false, `secret leaked for input -> ${out}`);
    assert.equal(/[\x1b\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u061c\ufeff]/.test(out), false, `control/BiDi survived: ${out}`);
  }

  // BiDi spoofing stripped even from non-secret text
  assert.equal(ErrorText.extractErrorText('\x1b[31m경고\u202e오류\u0085\x1b[0m'), '경고오류');

  // Gate 120: legitimate Korean token counts MUST remain completely intact (NFC & NFD)
  assert.equal(ErrorText.extractErrorText('13,579토큰: PG'), '13,579토큰: PG');
  assert.equal(ErrorText.extractErrorText('10만토큰: 완료'), '10만토큰: 완료');
  assert.equal(ErrorText.extractErrorText('5k토큰: ok'), '5k토큰: ok');
  const nfdGate120 = `13,579${'토큰'.normalize('NFD')}: PG`;
  assert.equal(ErrorText.extractErrorText(nfdGate120), nfdGate120);
});

// ============================================================================
// 11. EGDeskFileCardState.sys.mjs
// ============================================================================
test('11. EGDeskFileCardState: traversal/NUL/CRLF ID defense, Korean NFC/NFD name normalization, cyclic copy, clean restoreFileCard, throwing onState in closeGate', async () => {
  // Traversal, NUL, CRLF, and oversized IDs rejected in fileCardRecord
  for (const badId of ['../../etc/passwd', '..\\..\\win', 'id\0evil', 'id\r\nX:1', 'a'.repeat(600)]) {
    const rec = FileCardState.fileCardRecord(
      { rootId: badId, directoryId: 'd1', name: '폴더' },
      { fileId: badId, draftId: badId, bufferRevision: -3, savedRevision: NaN },
      { projectId: badId, boardId: 'b1' },
    );
    assert.equal(rec.root, null, `bad rootId must be dropped: ${badId}`);
    assert.equal(rec.fileId, null, `bad fileId must be dropped: ${badId}`);
    assert.equal(rec.draftId, null, `bad draftId must be dropped: ${badId}`);
    assert.equal(rec.project, undefined, `bad projectId must be dropped: ${badId}`);
    assert.equal(rec.bufferRevision, null);
    assert.equal(rec.savedRevision, null);
  }

  // Korean NFD folder name normalizes to NFC, BiDi/NUL/surrogates stripped, cyclic sourceRevision handled safely
  const cycRev = { rev: 1 };
  cycRev.self = cycRev;
  const goodRec = FileCardState.fileCardRecord(
    { rootId: 'r-1', directoryId: 'd-1', name: '보고서\u202e\u0000\uD800'.normalize('NFD') },
    { fileId: 'f-1', draftId: 'dr-1', sourceRevision: cycRev, bufferRevision: 2, savedRevision: 1, scrollTop: -10 },
    { projectId: 'p-1', boardId: 'b-1' },
  );
  assert.equal(goodRec.root.name.isWellFormed(), true);
  assert.equal(goodRec.root.name.startsWith('보고서'), true);
  assert.equal(goodRec.root.name.includes('\u202e'), false);
  assert.equal(goodRec.sourceRevision, null);
  assert.equal(goodRec.scrollTop, 0);

  // restoreFileCard drops traversal/NUL IDs, strips extra/proto root properties, and redacts error codes/messages
  const openedRoots = [];
  const view = {
    openRoot: async (r) => { openedRoots.push(r); },
    restoreDraft: async () => { throw Object.assign(new Error(`bad ${SYNTH_SK}`), { code: `ERR_${SYNTH_SK}` }); },
    openFile: async () => { assert.fail('must not open traversal fileId'); },
  };
  const poisonedRoot = JSON.parse('{"rootId":"r1","directoryId":"d1","name":"문서","__proto__":{"polluted":true},"secret":"drop-me"}');
  const restored = await FileCardState.restoreFileCard(view, { root: poisonedRoot, draftId: 'dr-ok', fileId: '../../etc/passwd' });
  assert.equal(restored.rootRestored, true);
  assert.deepEqual(openedRoots, [{ rootId: 'r1', directoryId: 'd1', name: '문서' }]);
  assert.equal(Object.hasOwn(openedRoots[0], '__proto__'), false);
  assert.equal('secret' in openedRoots[0], false);
  assert.equal(restored.errors[0].message.includes(SYNTH_SK), false);
  assert.equal((restored.errors[0].code || '').includes(SYNTH_SK), false);
  assert.equal((await FileCardState.restoreFileCard(null, goodRec)).rootRestored, false);

  // createFileCloseGate isolates throwing onState callback so closed=true still resolves true
  assert.throws(() => FileCardState.createFileCloseGate(null), TypeError);
  let disposeCalls = 0;
  const gate = FileCardState.createFileCloseGate({
    dispose: async () => { disposeCalls++; return true; },
    onState: () => { throw new Error('UI redraw crash'); },
  });
  assert.equal(await gate.requestClose(), true);
  assert.equal(await gate.requestClose(), true);
  assert.equal(disposeCalls, 1);
});

// ============================================================================
// 12. EGDeskThreadMembers.sys.mjs
// ============================================================================
test('12. EGDeskThreadMembers: __proto__/constructor defense, whitespace & Korean NFD dedup, bounded members, role escalation guard, null options', () => {
  const nfdReviewer = '디자인 리뷰어'.normalize('NFD');
  const nfcReviewer = '디자인 리뷰어'.normalize('NFC');
  const thread = {
    id: 'room-sec',
    type: 'group',
    participants: ['나', ' 나 ', ' Codex ', 'Codex', nfdReviewer, nfcReviewer, '악성\u202e\u0000\uD800'],
    participantRoles: { 나: 'owner', [nfcReviewer]: 'admin', Codex: 'owner', evil: 'superadmin' },
    participantAgents: {
      [nfcReviewer]: { profileId: 'design-reviewer', avatar: null },
    },
  };

  // Deduplication of whitespace & Korean NFC/NFD, stripping BiDi/NUL/surrogates
  const { chips } = ThreadMembers.memberChipViews(thread, { limit: 20 });
  assert.deepEqual(chips.map(c => c.name), ['나', 'Codex', nfcReviewer, '악성\uFFFD']);
  assert.equal(chips.every(c => c.name.isWellFormed() && !c.name.includes('\u202e')), true);
  // NFD participant matched NFC participantRoles & participantAgents!
  const revChip = chips.find(c => c.name === nfcReviewer);
  assert.equal(revChip.role, 'admin');
  assert.equal(revChip.profileId, 'design-reviewer');
  // Non-self member claiming 'owner' in participantRoles cannot escalate to owner
  const codexChip = chips.find(c => c.name === 'Codex');
  assert.equal(codexChip.role, 'member');

  // Existing legacy room with __proto__ participant keeps links prototype unpolluted
  const protoAgents = {};
  Object.defineProperty(protoAgents, '__proto__', { value: { profileId: 'design-reviewer', avatar: null }, enumerable: true, configurable: true });
  const protoLinks = ThreadMembers.memberAgentLinks({ type: 'group', participants: ['나', '__proto__'], participantAgents: protoAgents });
  assert.equal(Object.getPrototypeOf(protoLinks), Object.prototype);
  assert.equal(protoLinks.profileId, undefined);

  // Prototype-key names cannot be offered or invited as new members
  const menu = ThreadMembers.inviteMenuView(
    { id: 'r', type: 'group', participants: ['나'] },
    { profiles: [
      { id: 'p-proto', name: '__proto__', role: 'r', lifecycle: 'active', activeRevision: 1, headRevision: 1 },
      { id: 'p-ctor', name: 'constructor', role: 'r', lifecycle: 'active', activeRevision: 1, headRevision: 1 },
      { id: 'p-ok', name: '안전 에이전트', role: '역할\u202e', lifecycle: 'active', activeRevision: 1, headRevision: 1 },
    ] },
  );
  assert.deepEqual(menu.choices.map(c => c.name), ['Codex', '안전 에이전트']);
  assert.equal(menu.choices[1].role.includes('\u202e'), false);
  assert.equal(ThreadMembers.invitedThreadFields({ type: 'group', participants: ['나'] }, { name: '__proto__', profileId: 'p-proto' }), null);
  assert.equal(ThreadMembers.invitedThreadFields({ type: 'group', participants: ['나'] }, { name: 'constructor', profileId: 'p-ctor' }), null);

  // Bounded member count (200 max)
  const hugeParticipants = ['나', ...Array.from({ length: 300 }, (_, i) => `Agent-${i}`)];
  const boundedChips = ThreadMembers.memberChipViews({ type: 'group', participants: hugeParticipants }, { limit: Number.POSITIVE_INFINITY });
  assert.equal(boundedChips.chips.length, 200);
  assert.equal(ThreadMembers.invitedThreadFields({ type: 'group', participants: hugeParticipants }, { name: 'Extra', profileId: 'extra-1' }), null);

  // Removing self with trailing whitespace is still blocked; removing valid member cleans roles
  assert.equal(ThreadMembers.removedThreadFields(thread, ' 나 '), null);
  const removed = ThreadMembers.removedThreadFields(thread, ' Codex ');
  assert.equal(removed.participants.includes('Codex'), false);
  assert.equal('evil' in removed.participantRoles, false);
  assert.equal('Codex' in removed.participantRoles, false);

  // Null options safety across all 5 exported functions
  assert.doesNotThrow(() => ThreadMembers.inviteMenuView(thread, null));
  assert.equal(ThreadMembers.invitedThreadFields(thread, null, null), null);
  assert.equal(ThreadMembers.removedThreadFields(thread, 'Codex', null)?.participants.includes('Codex'), false);
  assert.doesNotThrow(() => ThreadMembers.memberChipViews(thread, null));
  assert.doesNotThrow(() => ThreadMembers.hudMemberRowView(thread, null));
});
