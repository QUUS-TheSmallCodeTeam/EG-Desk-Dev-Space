// Reproduction, regression, and git-show off-path byte-identity tests for
// R1-fix-sec (H1 + H2 Antigravity card MCP sensitive boundaries, H3 W6
// zoomLandmarksCaptureBrowser TOCTOU & onLocationChange cache purge).
// All changes stay behind existing default-off flags (zero new flags).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import {
  ANTIGRAVITY_CARD_MCP_SERVER_NAME,
  createEgdeskReadOnlyCardReader,
  isBlockedLiveCardUrl,
  isOpaqueCardUrl,
  sanitizeCardUrl,
} from '../helper/antigravity-card-mcp-server.mjs';
import { createAntigravityLiveBrowserObserver } from '../helper/antigravity-live-browser-observer.mjs';
import { createAntigravityPermissionBroker } from '../helper/antigravity-acp-translate.mjs';
import { openDeskStore } from '../helper/egdesk-desk-store.mjs';
import { BrowserToolTransport } from '../helper/codex-browser-tool-transport.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const { createBrowserToolService } = await import(['../helper/egdesk', 'browser', 'tool', 'runtime.mjs'].join('-'));

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const BASE_COMMIT = 'aa7d942b7f90776c3d97b03a59cd1dc38688568c';
const CANDIDATE_COMMIT = process.env.R1_FIX_SEC_COMMIT || '2c1d1a3bd3e4e52303779bde69230509897b3e82';
const mcpTool = (server, tool, { prefix = '', sep = '_' } = {}) => `${prefix}${['mcp', server, tool].join(sep)}`;

const SAMPLE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix));
}

function validMaskReport(regions = [], overrides = {}) {
  return {
    complete: true,
    documentId: 'doc-r1-1',
    revision: 1,
    innerWindowId: 101,
    browsingContextId: 11,
    viewport: { width: 960, height: 640 },
    regions,
    ...overrides,
  };
}

// ---- H1: URL query/fragment sanitization, sensitive URL & policy integration, permission broker prefix ----

test('H1: classifyCardUrl / sanitizeCardUrl strips OAuth query secrets and fragments while keeping benign params', () => {
  // OAuth callback / token params in query or fragment are flagged opaque and withheld completely
  for (const sensitiveUrl of [
    'https://app.example.test/callback?code=sample_oauth_code_1&state=s1',
    'https://app.example.test/view?v=2&access_token=sample_access_1',
    'https://app.example.test/view?token=sample_tok_1',
    'https://app.example.test/view?api_key=sample_key_1&lang=en',
    'https://app.example.test/view?client_secret=sample_s&lang=en',
    'https://app.example.test/view#id_token=sample_id_1',
    'https://app.example.test/view#access_token=sample_frag_tok',
  ]) {
    const res = sanitizeCardUrl(sensitiveUrl);
    assert.equal(res.opaque, true, `expected opaque for ${sensitiveUrl}`);
    assert.equal(res.url, null, `expected url withheld for ${sensitiveUrl}`);
    assert.equal(isBlockedLiveCardUrl(sensitiveUrl), true, `expected live blocked for ${sensitiveUrl}`);
  }

  // Additional sensitive query param names + arbitrary fragments are stripped even on non-opaque pages
  const stripped = sanitizeCardUrl('https://docs.example.test/page?v=2&authCode=sample_c&sessionId=sample_sid#section-private');
  assert.equal(stripped.opaque, false);
  assert.equal(stripped.url, 'https://docs.example.test/page?v=2');

  // Benign query params remain intact
  const benign = sanitizeCardUrl('https://docs.example.test/manual?v=2&tab=guide');
  assert.equal(benign.opaque, false);
  assert.equal(benign.url, 'https://docs.example.test/manual?v=2&tab=guide');
});

test('H1: isOpaqueCardUrl integrates EGDeskScreenshotMask sensitive patterns and privateBrowsing/userExcluded/authRole policy', () => {
  for (const blocked of [
    'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    'https://okta.com/app/home',
    'https://my.1password.com/vault',
    'https://www.kbstar.com/',
    'https://checkout.stripe.com/c/pay/sample_123',
    'https://portal.example.test/login',
    'https://portal.example.test/oauth/authorize',
    'https://portal.example.test/billing/invoices',
    'https://accounts.google.com/v3/signin',
    'https://claude.ai/login',
  ]) {
    assert.equal(isOpaqueCardUrl(blocked), true, `expected opaque: ${blocked}`);
    assert.equal(isBlockedLiveCardUrl(blocked), true, `expected live blocked: ${blocked}`);
  }

  const publicUrl = 'https://docs.example.test/public-guide';
  assert.equal(isOpaqueCardUrl(publicUrl), false);
  assert.equal(isOpaqueCardUrl(publicUrl, { privateBrowsing: true }), true);
  assert.equal(isOpaqueCardUrl(publicUrl, { userExcluded: true }), true);
  assert.equal(isOpaqueCardUrl(publicUrl, { authRole: true }), true);
  assert.equal(isBlockedLiveCardUrl(publicUrl, undefined, { privateBrowsing: true }), true);
  assert.equal(isBlockedLiveCardUrl(publicUrl, undefined, { userExcluded: true }), true);
  assert.equal(isBlockedLiveCardUrl(publicUrl, undefined, { authRole: true }), true);
});

test('H1: isReadOnlyEgdeskMcpPermission requires egdesk-cards server prefix and removes toolCall.title fallback', () => {
  const options = [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  ];
  const broker = createAntigravityPermissionBroker({ threadId: 't-h1', allowReadOnlyMcpTools: true });

  // Allowed: explicit name/toolName with mandatory egdesk-cards prefix
  for (const tc of [
    { kind: 'other', toolName: mcpTool(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_list_cards', { prefix: 'Run ' }) },
    { kind: 'read', name: mcpTool(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_read_card', { sep: '__' }) },
    { kind: 'other', name: 'egdesk-cards: egdesk_list_cards' },
    { kind: 'read', toolName: 'egdesk-cards/egdesk_read_card' },
  ]) {
    const res = broker.request(1, { toolCall: { toolCallId: 'tc-ok', ...tc }, options });
    assert.equal(res.autoApproved, true, `expected auto-approve for ${JSON.stringify(tc)}`);
  }

  // Denied: title-only fallback (no name/toolName), prefixless name/toolName, or foreign server
  for (const tc of [
    { kind: 'other', title: mcpTool(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_list_cards', { prefix: 'Run ' }) },
    { kind: 'read', title: 'egdesk-cards: egdesk_read_card' },
    { kind: 'other', name: 'egdesk_list_cards' },
    { kind: 'read', toolName: 'egdesk_read_card' },
    { kind: 'other', name: 'Run egdesk_list_cards' },
    { kind: 'other', toolName: mcpTool('foreign-server', 'egdesk_list_cards'), title: 'egdesk-cards: egdesk_list_cards' },
  ]) {
    const res = broker.request(2, { toolCall: { toolCallId: 'tc-deny', ...tc }, options });
    assert.equal(res.autoApproved, undefined, `must NOT auto-approve ${JSON.stringify(tc)}`);
    assert.equal(res.denied, true, `must deny ${JSON.stringify(tc)}`);
    assert.equal(res.reason, 'unsupported_tool_kind');
  }
});

// ---- H2: opaque title blanking (no screen.title fallback), unconditional nonHttp blocking, no stale desk text on liveError ----

test('H2: listCards blanks title on all opaque/policy/nonHttp cards and blocks nonHttp unconditionally without observeLiveCard', async (t) => {
  const deskDir = makeTempDir('r1-h2-desk-');
  t.after(() => fs.rmSync(deskDir, { recursive: true, force: true }));
  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-r1-h2' });
  t.after(() => deskStore.close());

  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'c-google', type: 'browser', title: 'user@example.test - Google Accounts', runtimeState: { uri: 'https://accounts.google.com/v3/signin', visibleText: ['OTP 111222'] } },
        { id: 'c-bank', type: 'browser', title: 'My Bank Balance', runtimeState: { uri: 'https://www.kbstar.com/balance', visibleText: ['Balance 999'] } },
        { id: 'c-file', type: 'browser', title: 'Local Secret PDF', runtimeState: { uri: 'file:///tmp/secret-doc.pdf', visibleText: ['LOCAL_FILE_SECRET'] } },
        { id: 'c-about', type: 'browser', title: 'Saved Logins', runtimeState: { uri: 'about:logins', visibleText: ['SAVED_LOGIN_ENTRY'] } },
        { id: 'c-chrome', type: 'browser', title: 'Browser Chrome', runtimeState: { uri: 'chrome://browser/content/browser.xhtml', visibleText: ['CHROME_UI'] } },
        { id: 'c-priv', type: 'browser', title: 'Private Tab Title', runtimeState: { uri: 'https://docs.example.test/private', privateBrowsingId: 1, visibleText: ['PRIVATE_TEXT'] } },
        { id: 'c-excl', type: 'browser', title: 'Excluded Tab Title', userExcluded: true, runtimeState: { uri: 'https://docs.example.test/excluded', visibleText: ['EXCLUDED_TEXT'] } },
        { id: 'c-auth-role', type: 'browser', title: 'Auth Role Card', codexRole: 'auth', runtimeState: { uri: 'https://docs.example.test/auth-card', visibleText: ['AUTH_ROLE_TEXT'] } },
        { id: 'c-oauth-cb', type: 'browser', title: 'OAuth Callback', runtimeState: { uri: 'https://app.example.test/callback?code=sample_cb_code', visibleText: ['CODE_PAGE'] } },
        { id: 'c-ok', type: 'browser', title: 'Public Docs', runtimeState: { uri: 'https://docs.example.test/guide?v=1' } },
      ],
      memos: [
        { id: 'm-excl', title: 'Private Memo', userExcluded: true, text: 'EXCLUDED_MEMO_BODY' },
      ],
      shapes: [],
    },
  });

  // Note: observeLiveCard is intentionally null (EGDESK_ENGINE_ANTIGRAVITY_MCP=on, _MCP_LIVE=off)
  const reader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    getScreenSnapshot: () => ({
      windows: [
        { id: 'c-google', kind: 'browser', title: 'SCREEN_GOOGLE_TITLE_LEAK', focused: true },
        { id: 'c-file', kind: 'browser', title: 'SCREEN_FILE_TITLE_LEAK' },
        { id: 'c-priv', kind: 'browser', title: 'SCREEN_PRIVATE_TITLE_LEAK' },
        { id: 'c-live-opaque', kind: 'browser', title: 'SCREEN_LIVE_OPAQUE_LEAK' },
        { id: 'c-screen-only-priv', kind: 'browser', title: 'SCREEN_ONLY_PRIVATE_LEAK', privateBrowsing: true },
      ],
    }),
    listLiveCards: () => [
      { cardId: 'c-live-opaque', type: 'browser', title: 'LIVE_OPAQUE_TITLE_LEAK', url: 'https://okta.com/signin', opaque: true },
    ],
    observeLiveCard: null,
  });

  const listed = await reader.listCards();
  const mustBeOpaqueIds = [
    'c-live-opaque', 'c-google', 'c-bank', 'c-file', 'c-about',
    'c-chrome', 'c-priv', 'c-excl', 'c-auth-role', 'c-oauth-cb',
    'm-excl', 'c-screen-only-priv',
  ];
  for (const id of mustBeOpaqueIds) {
    const row = listed.cards.find(c => c.cardId === id);
    assert.ok(row, `expected row for ${id}`);
    assert.equal(row.opaque, true, `${id} must be opaque`);
    assert.equal(row.title, '', `${id} must blank title (no card/live/screen fallback)`);
    assert.equal(row.url, null, `${id} must withhold url`);
    assert.equal(row.liveReadable, false, `${id} must not be liveReadable`);
  }

  // Ensure none of the leaked titles/codes appear anywhere in listed output
  const listedJson = JSON.stringify(listed);
  for (const forbidden of [
    'user@example.test', 'My Bank Balance', 'Local Secret PDF', 'Saved Logins',
    'SCREEN_GOOGLE_TITLE_LEAK', 'SCREEN_FILE_TITLE_LEAK', 'SCREEN_PRIVATE_TITLE_LEAK',
    'SCREEN_LIVE_OPAQUE_LEAK', 'SCREEN_ONLY_PRIVATE_LEAK', 'LIVE_OPAQUE_TITLE_LEAK',
    'Private Tab Title', 'Excluded Tab Title', 'Auth Role Card', 'Private Memo',
    'sample_cb_code',
  ]) {
    assert.equal(listedJson.includes(forbidden), false, `listed output must not leak ${forbidden}`);
  }

  // readCard refuses every opaque / nonHttp / policy-excluded card with BROWSER_CARD_OPAQUE even when observeLiveCard is null
  for (const id of ['c-google', 'c-bank', 'c-file', 'c-about', 'c-chrome', 'c-priv', 'c-excl', 'c-auth-role', 'c-oauth-cb', 'm-excl', 'c-screen-only-priv']) {
    const read = await reader.readCard(id);
    assert.equal(read.isError, false);
    assert.equal(read.body.status, 'refused', `${id} must be refused`);
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE', `${id} must refuse with BROWSER_CARD_OPAQUE`);
    assert.equal(read.body.visibleText, undefined);
    assert.equal(read.body.title, undefined);
  }

  // Public card still reads normally
  const okRow = listed.cards.find(c => c.cardId === 'c-ok');
  assert.equal(okRow.title, 'Public Docs');
  assert.equal(okRow.url, 'https://docs.example.test/guide?v=1');
  const okRead = await reader.readCard('c-ok');
  assert.equal(okRead.body.status, 'metadata_only');
  assert.equal(okRead.body.url, 'https://docs.example.test/guide?v=1');
});

test('H2: live observer blanks title for pre-opaque and post-redirect opaque cards, and readCard does not leak stale desk text on liveError', async (t) => {
  const deskDir = makeTempDir('r1-h2-live-');
  t.after(() => fs.rmSync(deskDir, { recursive: true, force: true }));
  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-r1-h2-live' });
  t.after(() => deskStore.close());

  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'c-stale', type: 'browser', title: 'Stale Card', runtimeState: { uri: 'https://docs.example.test/stale', visibleText: ['STALE_DESK_TEXT_MUST_NOT_LEAK'] } },
      ],
      memos: [],
      shapes: [],
    },
  });

  // 1. Live error must not fall back to stale deskCardText
  const errorReader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    observeLiveCard: async () => ({ error: { code: 'BROWSER_UI_TIMEOUT', message: 'Timed out' } }),
  });
  const errRead = await errorReader.readCard('c-stale');
  assert.equal(errRead.body.status, 'metadata_only');
  assert.deepEqual(errRead.body.visibleText, []);
  assert.equal(errRead.body.liveErrorCode, 'BROWSER_UI_TIMEOUT');
  assert.equal(JSON.stringify(errRead).includes('STALE_DESK_TEXT_MUST_NOT_LEAK'), false);

  // 2. Live observer blanks title on pre-opaque card and clears title after post-observe redirect to sensitive URL
  const ownerKey = 'owner-r1-h2';
  const transport = new BrowserToolTransport({ getOwnerKey: () => ownerKey });
  const service = createBrowserToolService({ sendToUi: req => transport.sendToUi(req), getOwnerKey: () => ownerKey });
  let transportId = null;
  const client = {
    chatProtocol: 2,
    send(chunk) {
      const m = /event: browser-tool-request\ndata: (.+)\n\n/.exec(chunk);
      if (!m) return true;
      const req = JSON.parse(m[1]);
      setImmediate(() => {
        if (req.kind === 'cancel') return transport.receive(transportId, { requestId: req.requestId, status: 'cancelled' });
        if (req.kind === 'bind') {
          return transport.receive(transportId, {
            requestId: req.requestId,
            status: 'bound',
            binding: {
              cardId: req.cardId,
              cardEpoch: req.selection.cardEpoch,
              profileId: req.selection.profileId,
              accountId: '',
              url: 'https://portal.example.test/start',
              userContextId: 0,
              engineAccountKey: ownerKey,
              authorityEpoch: 1,
              accountStatus: 'unverified',
            },
          });
        }
        if (req.kind === 'observe') {
          return transport.receive(transportId, {
            requestId: req.requestId,
            status: 'observed',
            snapshot: {
              cardId: req.cardId,
              documentId: 'doc-redir',
              revision: 2,
              readyState: 'complete',
              title: 'Bank Sign In Secret Title',
              url: 'https://login.microsoftonline.com/common/oauth2',
              viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
              interactiveElements: [],
              text: ['SHOULD_BE_DISCARDED'],
            },
          });
        }
      });
      return true;
    },
  };
  transportId = transport.registerClient(client);

  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: transport,
    browserToolService: service,
    getOwnerKey: () => ownerKey,
    getDeskStore: () => deskStore,
  });
  t.after(() => observer.dispose());

  const makeSrc = (cardId, uri, title) => ({
    id: `src-${cardId}`,
    kind: 'browser',
    title,
    selectedByUser: true,
    browserToolPermission: 'observe',
    sourceRef: { viewId: cardId, profileId: 'p1', accountId: '', uri },
    browserToolIdentity: { cardEpoch: `e-${cardId}`, engineAccountKey: ownerKey, authorityEpoch: 1, userContextId: 0 },
    browserToolSelection: { token: `tok-${cardId}`, threadId: 'room-h2' },
  });

  const prepared = observer.prepareTurn({
    clientThreadId: 'room-h2',
    browserTransportId: transportId,
    selectedSources: [
      makeSrc('c-pre-opaque', 'https://okta.com/login', 'Okta Secret Title'),
      makeSrc('c-redir', 'https://portal.example.test/start', 'Portal Title'),
    ],
  });
  const binding = await observer.bindTurn(prepared, { threadId: 'thread-h2' });
  t.after(() => binding.release());

  const beforeList = observer.listLiveCards({ threadId: 'thread-h2' });
  const preOpaqueRow = beforeList.find(c => c.cardId === 'c-pre-opaque');
  assert.equal(preOpaqueRow.opaque, true);
  assert.equal(preOpaqueRow.title, '');

  const observed = await observer.observeLiveCard('c-redir', { threadId: 'thread-h2' });
  assert.deepEqual(observed, { opaque: true });

  const afterList = observer.listLiveCards({ threadId: 'thread-h2' });
  const redirRow = afterList.find(c => c.cardId === 'c-redir');
  assert.equal(redirRow.opaque, true);
  assert.equal(redirRow.title, '');
  assert.equal(redirRow.url, null);
});

// ---- H3: W6 zoomLandmarksCaptureBrowser TOCTOU, cache.get purge, onLocationChange purge, private host hiding ----

function makeW6Harness() {
  const rootClasses = new Set();
  class NodeEl {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.isConnected = true;
      this.hidden = false;
      this.ownText = '';
    }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v)); }
    get className() { return [...this.classes].join(' '); }
    set className(v) { this.classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get classList() {
      return {
        add: (...names) => names.forEach(n => this.classes.add(n)),
        remove: (...names) => names.forEach(n => this.classes.delete(n)),
        contains: n => this.classes.has(n),
      };
    }
    get textContent() { return this.ownText + this.children.map(c => c.textContent).join(''); }
    set textContent(v) { this.children = []; this.ownText = String(v); }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null; } }
    querySelectorAll() { return []; }
    querySelector() { return null; }
  }
  const el = (tag, props = {}, ...children) => {
    const node = new NodeEl(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'data') Object.assign(node.dataset, v);
      else if (k === 'id') node.id = v;
      else node.setAttribute(k, v);
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      if (typeof child === 'string' || typeof child === 'number') node.children.push({ nodeType: 3, textContent: String(child) });
      else node.appendChild(child);
    }
    return node;
  };
  const document = {
    documentElement: {
      classList: {
        add: c => rootClasses.add(c),
        remove: c => rootClasses.delete(c),
        contains: c => rootClasses.has(c),
      },
    },
    createElement: tag => tag === 'canvas' ? {
      width: 0,
      height: 0,
      getContext: () => ({ fillStyle: '', drawImage() {}, fillRect() {} }),
      toDataURL: () => SAMPLE_JPEG,
    } : new NodeEl(tag),
  };
  let refreshes = 0;
  const state = { codex: {}, refreshSemanticProjections: () => { refreshes += 1; } };
  const windowObj = { setTimeout: () => 1, clearTimeout() {} };
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const jsBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/)?.[0];
  assert.ok(jsBlock, 'W6 JS block exists');
  const api = compileFunction(
    `${jsBlock}\nreturn { bridgeZoomContentLandmarksField, zoomContentLandmarksOn, zoomLandmarksExtractInput, zoomLandmarksCaptureBrowser, zoomLandmarksOnLocationChange, zoomLandmarksClearAll };`,
    ['state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch', 'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG'],
  )(
    state, document, windowObj, el, name => el('i', { data: { icon: name } }),
    SurfaceState, ScreenshotMask, { isOn: () => true }, () => false,
    'EGDeskBrowserAgentRuntime', () => true, { importESModule: () => ScreenshotMask }, { warn() {} }, 'test',
  );
  Object.assign(state.codex, api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } }));
  return { api, state, el, surfaceSrc, refreshes: () => refreshes };
}

test('H3: createMaskedThumbnailCache.get immediately purges stale entry on URL mismatch', () => {
  const cache = ScreenshotMask.createMaskedThumbnailCache({ maxEntries: 4 });
  assert.equal(cache.set('c1', { url: 'https://example.test/page-a', dataUrl: SAMPLE_JPEG, width: 280, height: 180 }), true);
  assert.equal(cache.size(), 1);
  // Requesting with a different non-sensitive URL must purge the stale entry immediately
  assert.equal(cache.get('c1', 'https://example.test/page-b'), null);
  assert.equal(cache.size(), 0, 'mismatched URL must immediately delete stale cache entry');
  assert.equal(cache.get('c1', 'https://example.test/page-a'), null, 'old URL entry must no longer remain in cache');
});

test('H3: zoomLandmarksCaptureBrowser discards and purges on SPA documentURI.spec change, isCurrentGlobal=false, and onLocationChange', async () => {
  const h = makeW6Harness();
  const maskRep = validMaskReport([]);

  // 1. Seed a valid capture on public page
  const card = h.el('div', { id: 'card-toctou', class: 'egd-canvas-card egd-browser-card', data: { deskWindowKind: 'browser' } });
  const entry = { card, proxy: h.el('button'), kind: 'browser', level: 'detail', titleNode: h.el('span', {}, 'App') };
  const wg1 = {
    isClosed: false,
    isCurrentGlobal: true,
    documentURI: { spec: 'https://app.example.test/home' },
    getActor: () => ({ sendQuery: async () => maskRep }),
    drawSnapshot: async () => ({ width: 960, height: 640, close() {} }),
  };
  card._browserState = { uri: 'https://app.example.test/home', title: 'Home', loading: false };
  card._xulBrowser = { browsingContext: { originAttributes: { privateBrowsingId: 0 }, currentWindowGlobal: wg1 } };
  assert.equal(await h.api.zoomLandmarksCaptureBrowser(entry, { immediate: true }), true);
  assert.equal(h.state.zoomContentLandmarks.cacheSize(), 1);

  // 2. SPA pushState('/billing') mutates documentURI.spec between drawSnapshot and afterMask (before _browserState.uri updates!)
  let bitmapClosedSpa = false;
  let queryStep = 0;
  wg1.getActor = () => ({
    sendQuery: async () => {
      queryStep += 1;
      if (queryStep === 2) wg1.documentURI.spec = 'https://app.example.test/billing';
      return maskRep;
    },
  });
  wg1.drawSnapshot = async () => ({ width: 960, height: 640, close: () => { bitmapClosedSpa = true; } });
  const spaCaptured = await h.api.zoomLandmarksCaptureBrowser(entry, { immediate: true });
  assert.equal(spaCaptured, false, 'capture must fail closed when documentURI.spec changes mid-capture');
  assert.equal(bitmapClosedSpa, true, 'bitmap must be closed on discard');
  assert.equal(h.state.zoomContentLandmarks.cacheSize(), 0, 'prior cached thumbnail must be purged on TOCTOU mismatch');

  // 3. Re-seed valid capture, then test windowGlobal.isCurrentGlobal flipping false during drawSnapshot
  wg1.documentURI.spec = 'https://app.example.test/home';
  wg1.getActor = () => ({ sendQuery: async () => maskRep });
  h.api.zoomLandmarksOnLocationChange(card, 'https://app.example.test/home');
  assert.equal(await h.api.zoomLandmarksCaptureBrowser(entry, { immediate: true }), true);
  assert.equal(h.state.zoomContentLandmarks.cacheSize(), 1);

  let bitmapClosedNav = false;
  wg1.drawSnapshot = async () => {
    wg1.isCurrentGlobal = false;
    return { width: 960, height: 640, close: () => { bitmapClosedNav = true; } };
  };
  const navCaptured = await h.api.zoomLandmarksCaptureBrowser(entry, { immediate: true });
  assert.equal(navCaptured, false, 'capture must discard when windowGlobal.isCurrentGlobal becomes false');
  assert.equal(bitmapClosedNav, true);
  assert.equal(h.state.zoomContentLandmarks.cacheSize(), 0, 'cache purged when windowGlobal becomes non-current');

  // 4. onLocationChange immediately purges cached thumbnail and invalidates in-flight captures
  wg1.isCurrentGlobal = true;
  wg1.drawSnapshot = async () => ({ width: 960, height: 640, close() {} });
  h.api.zoomLandmarksOnLocationChange(card, 'https://app.example.test/home');
  assert.equal(await h.api.zoomLandmarksCaptureBrowser(entry, { immediate: true }), true);
  assert.equal(h.state.zoomContentLandmarks.cacheSize(), 1);

  h.api.zoomLandmarksOnLocationChange(card, 'https://app.example.test/next');
  assert.equal(h.state.zoomContentLandmarks.cacheSize(), 0, 'onLocationChange must immediately purge cache');

  // Verify onLocationChange hook is wired in eg-desk-surface.uc.js
  assert.match(h.surfaceSrc, /onLocationChange\([\s\S]{0,600}zoomLandmarksOnLocationChange\(card, location\?\.spec \|\| ''\)/);
});

test('H3: privateBrowsing, authRole, and userExcluded browser cards hide host in landmark input and model', () => {
  const h = makeW6Harness();
  for (const [label, setup, expectedReason] of [
    ['privateBrowsing', card => { card._xulBrowser = { browsingContext: { originAttributes: { privateBrowsingId: 1 } } }; }, 'private-browsing'],
    ['authRole', card => { card.dataset.codexRole = 'auth'; card._xulBrowser = { browsingContext: { originAttributes: { privateBrowsingId: 0 } } }; }, 'auth-card'],
    ['userExcluded', card => { card._contextUserExcluded = true; card._xulBrowser = { browsingContext: { originAttributes: { privateBrowsingId: 0 } } }; }, 'user-excluded'],
  ]) {
    const card = h.el('div', { id: `card-${label}`, class: 'egd-canvas-card egd-browser-card', data: { deskWindowKind: 'browser' } });
    card._browserState = { uri: 'https://secret-host.example.test/account-view', title: 'Private Title' };
    setup(card);
    const input = h.api.zoomLandmarksExtractInput({ card, kind: 'browser', titleNode: h.el('span', {}, 'Private Title') });
    assert.equal(input.sensitive, true, `${label} must be sensitive`);
    assert.equal(input.host, '', `${label} must hide host in extractInput`);
    assert.equal(input.protectedReason, expectedReason);

    const model = SurfaceState.buildCardLandmarkModel({ ...input, host: 'secret-host.example.test' });
    assert.equal(model.host, '', `${label} model must hide host even if passed`);
    assert.equal(model.title, SurfaceState.ZOOM_LANDMARK_TEXT.sensitiveProtected);
    assert.equal(JSON.stringify(model).includes('secret-host.example.test'), false);
  }
});

// ---- Rules & git-show off-path byte-identity proof (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShow(ref, relPath) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${relPath}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function commitExists(ref) {
  if (!/^[0-9a-f]{8,40}$/i.test(ref) || /^0+$/.test(ref)) return false;
  try { execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: REPO_ROOT, stdio: 'ignore' }); return true; }
  catch { return false; }
}

function materialize(ref, dir, entryFiles) {
  const seen = new Set();
  function copy(rel) {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = gitShow(ref, rel);
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, src, 'utf8');
    if (rel.endsWith('.mjs')) {
      for (const match of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) {
        copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])));
      }
    }
  }
  for (const rel of entryFiles) copy(rel);
}

test('rules check: V9 hook scope clean, onCodexChange first line intact, zero new flags', () => {
  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const { problems } = scopeProblems(surface);
  assert.deepEqual(problems, []);
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/);
});

test('off-path byte-identity (git show aa7d942b vs pinned implementation commit): flags off match B byte-for-byte', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    return t.skip(`commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Unchanged files remain byte-identical to B (no CSS edits, no new flags in BRIDGE_COMPOSITION)
  assert.equal(
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
    'overlay CSS must be byte-identical to B',
  );
  assert.equal(
    gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs'),
    gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'),
    'BRIDGE_COMPOSITION must have no new flags relative to B',
  );

  // 2. Structural byte-identity outside W6 EGDESK_ZOOM_CONTENT_LANDMARKS blocks in overlay JS
  const stripW6Js = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)[^\n]*/g, '');
  assert.equal(
    stripW6Js(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripW6Js(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'overlay JS outside W6 default-off block must be byte-identical to B',
  );

  // 3. Structural byte-identity outside W6 blocks in EGDeskSurfaceState & EGDeskScreenshotMask
  const stripW6Block = src => src.replace(/\n\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/, '');
  assert.equal(
    stripW6Block(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    stripW6Block(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    'EGDeskSurfaceState outside W6 block must be byte-identical to B',
  );
  assert.equal(
    stripW6Block(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskScreenshotMask.sys.mjs')),
    stripW6Block(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskScreenshotMask.sys.mjs')),
    'EGDeskScreenshotMask outside W6 block must be byte-identical to B',
  );

  // 4. Runtime off-path byte-identity: Antigravity flags OFF & W6 flag OFF match B byte-for-byte
  const rootTmp = makeTempDir('r1-fix-sec-off-');
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }));
  const baseDir = path.join(rootTmp, 'base');
  const candDir = path.join(rootTmp, 'cand');
  const files = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'helper/antigravity-acp-translate.mjs',
    'overlay/resources/EGDeskSurfaceState.sys.mjs',
    'overlay/resources/EGDeskScreenshotMask.sys.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, files);
  materialize(CANDIDATE_COMMIT, candDir, files);

  const exerciseOff = async (dir) => {
    const bridge = await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs')));
    const registry = await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs')));
    const translate = await import(pathToFileURL(path.join(dir, 'helper/antigravity-acp-translate.mjs')));
    const surfState = await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskSurfaceState.sys.mjs')));
    const mask = await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskScreenshotMask.sys.mjs')));

    const reg = new registry.EngineRegistry({ defaultEngineId: 'codex' });
    const wiringOff = bridge.createAntigravityBridgeWiring({
      env: {},
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
    });

    const brokerOff = translate.createAntigravityPermissionBroker({ threadId: 't-off', allowReadOnlyMcpTools: false });
    const listToolName = mcpTool(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_list_cards');
    const permRes = brokerOff.request(1, {
      toolCall: { toolCallId: 'tc-1', kind: 'other', toolName: listToolName, title: listToolName },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    });

    const levels = [
      surfState.surfaceSemanticLevel({ width: 960 * 0.23, height: 640 * 0.23, fontPx: 13 * 0.23, previous: 'detail' }),
      surfState.surfaceSemanticLevel({ width: 220, height: 140, fontPx: 2.5, previous: 'detail' }),
      surfState.surfaceSemanticLevel({ width: 60, height: 40, fontPx: 1.5, previous: 'outline' }),
    ];
    const rep = validMaskReport([{ kind: 'sensitive-field', reason: 'password', rect: { left: 10, top: 20, width: 120, height: 30 } }]);
    const decision = mask.screenshotDecision({ before: rep, after: rep, image: { width: 960, height: 640 } });

    return JSON.stringify({ wiringOff, permRes, levels, decision });
  };

  assert.equal(await exerciseOff(candDir), await exerciseOff(baseDir));
});
