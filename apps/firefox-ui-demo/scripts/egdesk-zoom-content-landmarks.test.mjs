// W6 (EGDESK_ZOOM_CONTENT_LANDMARKS, default off): unit tests, sensitive page
// masking tests, DOM integration tests, static guards, and git-show off-path
// byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'f18f5a84671a2d464bc9fe8387e9c1cc6c66a7af';
const CANDIDATE_COMMIT = 'c7887400537a05e7039524e44fab53862dbc4083';
const W6_FIX_BASE_COMMIT = '3ccf0612332c011b6bab4b920471cb914b2213ec';
const W6_FIX_CANDIDATE_COMMIT = '37c2ddcfba8a4a7766bb159e5e5db3098b8af7c0';

const SAMPLE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function validMaskReport(regions = [], overrides = {}) {
  return {
    complete: true,
    documentId: 'doc-1',
    revision: 1,
    innerWindowId: 42,
    browsingContextId: 7,
    viewport: { width: 960, height: 640 },
    regions,
    ...overrides,
  };
}

// ---- A. Unit tests: SurfaceState W6 landmark helpers & transition buffering ----

test('W6 flag helper requires exact capability zoomContentLandmarks === true', () => {
  assert.equal(SurfaceState.zoomContentLandmarksEnabled({ capabilities: { zoomContentLandmarks: true } }), true);
  for (const input of [undefined, null, {}, { capabilities: {} }, { capabilities: { zoomContentLandmarks: false } }, { capabilities: { zoomContentLandmarks: 'on' } }, { capabilities: { zoomContentLandmarks: 1 } }]) {
    assert.equal(SurfaceState.zoomContentLandmarksEnabled(input), false);
  }
});

test('W6 semanticLandmarkLevel buffers transitions and unifies restore cards into outline/marker tiles', () => {
  // Restore card (960x640 world, 13px body font) at 23% zoom:
  // legacy surfaceSemanticLevel with previous='detail' kept fontPx=2.99 >= 2.9 in 'detail',
  // leaving a tiny green button sticking out while neighbors were tiled.
  assert.equal(SurfaceState.surfaceSemanticLevel({ width: 960 * 0.23, height: 640 * 0.23, fontPx: 13 * 0.23, previous: 'detail' }), 'detail');
  // W6 semanticLandmarkLevel normalizes restore font scale so it joins the outline tile family!
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 960 * 0.23, height: 640 * 0.23, fontPx: 13 * 0.23, previous: 'detail', kind: 'restore', zoom: 0.23 }), 'outline');
  // At readable zoom (80%), restore card stays in detail.
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 960 * 0.8, height: 640 * 0.8, fontPx: 13 * 0.8, previous: 'outline', kind: 'restore', zoom: 0.8 }), 'detail');
  // At 8% zoom with previous='outline', hysteresis holds outline cleanly; at 6% zoom it becomes marker.
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 960 * 0.08, height: 640 * 0.08, fontPx: 13 * 0.08, previous: 'outline', kind: 'restore', zoom: 0.08 }), 'outline');
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 960 * 0.06, height: 640 * 0.06, fontPx: 13 * 0.06, previous: 'outline', kind: 'restore', zoom: 0.06 }), 'marker');

  // Hysteresis buffering avoids boundary flicker across detail <-> outline <-> marker
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 120, height: 90, fontPx: 3.35, previous: 'outline', kind: 'browser' }), 'detail');
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 120, height: 90, fontPx: 2.8, previous: 'detail', kind: 'browser' }), 'detail');
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 120, height: 90, fontPx: 2.7, previous: 'detail', kind: 'browser' }), 'outline');
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 76, height: 46, fontPx: 2.0, previous: 'outline', kind: 'memo' }), 'outline');
  assert.equal(SurfaceState.semanticLandmarkLevel({ width: 70, height: 40, fontPx: 2.0, previous: 'outline', kind: 'memo' }), 'marker');
});

test('W6 semanticLandmarkLayoutMode adapts density cleanly by screen-space size and LOD', () => {
  assert.equal(SurfaceState.semanticLandmarkLayoutMode({ width: 36, height: 36, level: 'marker' }), 'marker');
  assert.equal(SurfaceState.semanticLandmarkLayoutMode({ width: 90, height: 54, level: 'outline' }), 'compact');
  assert.equal(SurfaceState.semanticLandmarkLayoutMode({ width: 120, height: 84, level: 'outline' }), 'summary');
  assert.equal(SurfaceState.semanticLandmarkLayoutMode({ width: 220, height: 150, level: 'outline' }), 'rich');
});

test('W6 buildCardLandmarkModel produces distinct content outlines for browser, chat, memo, terminal, restore and other cards', () => {
  // Browser public with snapshot
  const browserSnap = SurfaceState.buildCardLandmarkModel({
    kind: 'browser',
    title: 'MDN Web Docs',
    host: 'developer.mozilla.org',
    faviconUrl: 'https://developer.mozilla.org/favicon.ico',
    snapshotUrl: SAMPLE_JPEG,
    sensitive: false,
  });
  assert.equal(browserSnap.kind, 'browser');
  assert.equal(browserSnap.sensitive, false);
  assert.equal(browserSnap.previewKind, 'snapshot');
  assert.equal(browserSnap.snapshotUrl, SAMPLE_JPEG);
  assert.equal(browserSnap.faviconUrl, 'https://developer.mozilla.org/favicon.ico');
  assert.ok(browserSnap.accentSlot >= 0 && browserSnap.accentSlot < SurfaceState.ZOOM_LANDMARK_ACCENT_SLOTS);

  // Browser sensitive: strips title, favicon, snapshot completely
  const browserSens = SurfaceState.buildCardLandmarkModel({
    kind: 'browser',
    title: '계좌 잔액 99,000,000원 - 로그인',
    host: 'accounts.google.com',
    faviconUrl: 'https://accounts.google.com/favicon.ico',
    snapshotUrl: SAMPLE_JPEG,
    sensitive: true,
    protectedReason: 'sensitive-url',
  });
  assert.equal(browserSens.sensitive, true);
  assert.equal(browserSens.previewKind, 'protected');
  assert.equal(browserSens.snapshotUrl, '');
  assert.equal(browserSens.faviconUrl, '');
  assert.equal(browserSens.title, 'accounts.google.com');
  assert.equal(browserSens.badgeText, SurfaceState.ZOOM_LANDMARK_TEXT.sensitiveProtected);
  assert.doesNotMatch(JSON.stringify(browserSens), /99,000,000/);

  // Chat: bubble rhythm + last assistant conclusion 1 line
  const chat = SurfaceState.buildCardLandmarkModel({
    kind: 'chat',
    title: '주간 보고 정리',
    messages: [
      { role: 'user', text: '핵심만 정리해줘' },
      { role: 'assistant', text: '1차 초안입니다.' },
      { role: 'user', text: '일정 위주로 한 줄 결론 부탁해' },
      { role: 'assistant', text: '금요일 오후 3시까지 시안 확정 후 월요일 배포합니다.' },
    ],
  });
  assert.equal(chat.kind, 'chat');
  assert.equal(chat.empty, false);
  assert.equal(chat.bubbles.length, 4);
  assert.deepEqual(chat.bubbles.map(b => b.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(chat.conclusion, '금요일 오후 3시까지 시안 확정 후 월요일 배포합니다.');

  // Memo: first 2 real lines on paper
  const memo = SurfaceState.buildCardLandmarkModel({
    kind: 'memo',
    title: '메모 #3',
    memoText: '디자인 리뷰 핵심 메모\n두 번째 줄에 다음 작업 적기\n세 번째 줄은 생략',
  });
  assert.equal(memo.kind, 'memo');
  assert.equal(memo.empty, false);
  assert.deepEqual(memo.lines, ['디자인 리뷰 핵심 메모', '두 번째 줄에 다음 작업 적기']);

  // Terminal: prompt outline + redacted credentials
  const term = SurfaceState.buildCardLandmarkModel({
    kind: 'terminal',
    title: '터미널',
    terminalBuffer: 'export API_KEY=supersecretvalue123\n$ npm test\nAll 42 tests passed\n',
    terminalSession: 'zsh',
  });
  assert.equal(term.kind, 'terminal');
  assert.equal(term.prompt, '$ npm test');
  assert.doesNotMatch(JSON.stringify(term), /supersecretvalue123/);

  // Restore: unified tile family
  const restore = SurfaceState.buildCardLandmarkModel({
    kind: 'view',
    isRestore: true,
    title: 'ko.wikipedia.org/wiki/고양이',
    restoreReason: '다시 확인한 뒤 열 수 있습니다.',
  });
  assert.equal(restore.kind, 'restore');
  assert.equal(restore.kindLabel, SurfaceState.ZOOM_LANDMARK_TEXT.kindRestore);
  assert.equal(restore.statusLine, '다시 확인한 뒤 열 수 있습니다.');
});

// ---- B. Sensitive page masking tests (EGDeskScreenshotMask integration) ----

test('W6 sensitive URL detection blocks banking, login, accounts.google.com, OAuth, payment, and internal secrets', () => {
  const mustBlock = [
    'https://accounts.google.com/v3/signin/identifier',
    'https://myaccount.google.com/security',
    'https://pay.google.com/gp/w/home/paymentmethods',
    'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    'https://appleid.apple.com/sign-in',
    'https://nid.naver.com/nidlogin.login',
    'https://accounts.kakao.com/login',
    'https://www.kbstar.com/',
    'https://banking.shinhan.com/index.jsp',
    'https://spot.wooribank.com/pot/Dream?withyou=POLON0055',
    'https://www.kakaobank.com/',
    'https://www.tossbank.com/',
    'https://www.chase.com/',
    'https://www.paypal.com/myaccount/summary',
    'https://checkout.stripe.com/c/pay/cs_live_123',
    'https://github.com/login',
    'https://example.org/oauth/authorize?client_id=abc',
    'https://shop.example.org/checkout',
    'https://example.org/settings/tokens',
    'https://portal.example.org/?access_token=abc',
    'https://user:pass@example.test/page',
    'https://auth.openai.com/authorize',
    'https://claude.ai/login',
    'about:logins',
    'about:preferences',
    'about:config',
  ];
  for (const url of mustBlock) {
    assert.equal(ScreenshotMask.isSensitivePreviewUrl(url), true, `must block sensitive URL: ${url}`);
    const pol = ScreenshotMask.previewThumbnailPolicy({ url });
    assert.equal(pol.allowSnapshot, false, `policy must deny snapshot for ${url}`);
    assert.equal(pol.sensitive, true, `policy must flag sensitive for ${url}`);
  }

  const publicUrls = [
    'https://en.wikipedia.org/wiki/Spatial_memory',
    'https://duckduckgo.com/?q=firefox+canvas',
    'https://developer.mozilla.org/en-US/docs/Web/CSS/color-mix',
    'https://github.com/mozilla/gecko-dev',
    'https://news.ycombinator.com/',
  ];
  for (const url of publicUrls) {
    assert.equal(ScreenshotMask.isSensitivePreviewUrl(url), false, `public URL allowed: ${url}`);
    const pol = ScreenshotMask.previewThumbnailPolicy({ url });
    assert.equal(pol.allowSnapshot, true, `policy allows public URL: ${url}`);
    assert.equal(pol.sensitive, false);
  }
});

test('W6 previewThumbnailPolicy fails closed on private browsing, auth cards, excluded sites, password/cc mask regions, and incomplete scans', () => {
  const pub = 'https://example.org/article';
  assert.deepEqual(ScreenshotMask.previewThumbnailPolicy({ url: pub, privateBrowsing: true }), {
    allowSnapshot: false, sensitive: true, reason: 'private-browsing', masks: [],
  });
  assert.deepEqual(ScreenshotMask.previewThumbnailPolicy({ url: pub, authRole: true }), {
    allowSnapshot: false, sensitive: true, reason: 'auth-card', masks: [],
  });
  assert.deepEqual(ScreenshotMask.previewThumbnailPolicy({ url: pub, userExcluded: true }), {
    allowSnapshot: false, sensitive: true, reason: 'user-excluded', masks: [],
  });

  // Public URL that contains a password field detected by EGDeskScreenshotMask -> blocked!
  const withPassword = validMaskReport([
    { kind: 'sensitive-field', reason: 'password', rect: { left: 40, top: 80, width: 200, height: 32 } },
  ]);
  const passPolicy = ScreenshotMask.previewThumbnailPolicy({
    url: pub,
    beforeMask: withPassword,
    afterMask: withPassword,
    image: { width: 960, height: 640 },
  });
  assert.equal(passPolicy.allowSnapshot, false);
  assert.equal(passPolicy.sensitive, true);
  assert.equal(passPolicy.reason, 'sensitive-field-detected');

  // Public URL with a private frame -> blocked!
  const withPrivateFrame = validMaskReport([
    { kind: 'frame', reason: 'private', rect: { left: 10, top: 10, width: 300, height: 200 } },
  ]);
  assert.equal(ScreenshotMask.previewThumbnailPolicy({ url: pub, maskReport: withPrivateFrame }).allowSnapshot, false);

  // Incomplete scan -> fail-closed!
  const incomplete = { complete: false, incompleteReason: 'scan-budget' };
  const incPolicy = ScreenshotMask.previewThumbnailPolicy({
    url: pub, beforeMask: incomplete, afterMask: incomplete, image: { width: 960, height: 640 },
  });
  assert.equal(incPolicy.allowSnapshot, false);
  assert.equal(incPolicy.sensitive, true);
  assert.equal(incPolicy.reason, 'scan-budget');

  // Clean public page with a cross-origin iframe -> allowed with mask box to paint over iframe!
  const withCrossOrigin = validMaskReport([
    { kind: 'frame', reason: 'cross-origin', rect: { left: 20, top: 30, width: 200, height: 120 } },
  ]);
  const okPolicy = ScreenshotMask.previewThumbnailPolicy({
    url: pub,
    beforeMask: withCrossOrigin,
    afterMask: withCrossOrigin,
    image: { width: 960, height: 640 },
  });
  assert.equal(okPolicy.allowSnapshot, true);
  assert.equal(okPolicy.sensitive, false);
  assert.equal(okPolicy.masks.length, 1);
});

test('W6 createMaskedThumbnailCache bounds memory (LRU) and immediately purges on sensitive navigation', () => {
  const cache = ScreenshotMask.createMaskedThumbnailCache({ maxEntries: 2 });
  assert.equal(cache.set('c1', { url: 'https://example.org/1', dataUrl: SAMPLE_JPEG, width: 280, height: 180 }), true);
  assert.equal(cache.set('c2', { url: 'https://example.org/2', dataUrl: SAMPLE_JPEG, width: 280, height: 180 }), true);
  assert.equal(cache.size(), 2);

  // Touch c1 so c2 is evicted when c3 arrives
  assert.ok(cache.get('c1', 'https://example.org/1'));
  assert.equal(cache.set('c3', { url: 'https://example.org/3', dataUrl: SAMPLE_JPEG, width: 280, height: 180 }), true);
  assert.equal(cache.size(), 2);
  assert.deepEqual(cache.keys(), ['c1', 'c3']);

  // Sensitive URL is never stored and purges any prior entry for that card
  assert.equal(cache.set('c1', { url: 'https://accounts.google.com/signin', dataUrl: SAMPLE_JPEG }), false);
  assert.equal(cache.get('c1', 'https://example.org/1'), null);

  // Reading c3 after navigation to a bank URL immediately purges it
  assert.equal(cache.get('c3', 'https://www.kbstar.com/'), null);
  assert.equal(cache.size(), 0);
});

// ---- C. DOM & runtime integration tests (real uc.js W6 section) ----

function makeDomHarness({ flagOn = true, lookOn = true, reducedMotion = false, surfaceSource = null } = {}) {
  const rootClasses = new Set();
  const timers = new Map();
  let nextTimer = 1;
  const attrsOf = node => node.attrs;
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
      this.value = '';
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
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
      }
    }
    querySelectorAll(sel) {
      const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
      const matchOne = (node, raw) => {
        const direct = raw.startsWith(':scope > ');
        const s = direct ? raw.slice(9).trim() : raw;
        if (direct && node.parentNode !== this) return false;
        if (s.startsWith('.')) return node.classes.has(s.slice(1));
        if (s.startsWith('[data-testid=')) {
          const val = s.match(/="([^"]+)"/)?.[1];
          return node.dataset?.testid === val;
        }
        return node.tagName === s.toUpperCase();
      };
      const out = [];
      const walk = cur => {
        for (const child of cur.children) {
          if (child.nodeType !== 1) continue;
          if (parts.some(p => matchOne(child, p))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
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
      if (typeof child === 'string' || typeof child === 'number') {
        node.children.push({ nodeType: 3, textContent: String(child) });
      } else {
        node.appendChild(child);
      }
    }
    return node;
  };
  const canvasCalls = [];
  const document = {
    documentElement: {
      classList: {
        add: c => rootClasses.add(c),
        remove: c => rootClasses.delete(c),
        contains: c => rootClasses.has(c),
      },
    },
    createElement: tag => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            fillStyle: '',
            drawImage: (...args) => canvasCalls.push(['drawImage', ...args.slice(1)]),
            fillRect: (...args) => canvasCalls.push(['fillRect', ...args]),
          }),
          toDataURL: () => SAMPLE_JPEG,
        };
      }
      return new NodeEl(tag);
    },
  };
  let refreshes = 0;
  const state = {
    codex: {},
    refreshSemanticProjections: () => { refreshes += 1; },
  };
  const windowObj = {
    setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
  };
  const surfaceSrc = surfaceSource ?? fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const jsBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/)?.[0];
  assert.ok(jsBlock, 'W6 JS section exists');
  const api = compileFunction(
    `${jsBlock}\nreturn { bridgeZoomContentLandmarksField, zoomContentLandmarksOn, zoomLandmarksLevelFor, zoomLandmarksNoteTransition, zoomLandmarksDetailTick, zoomLandmarksSyncProxy, zoomLandmarksCleanupEntry, zoomLandmarksCaptureBrowser, zoomLandmarksClearAll, zoomLandmarksExtractChatMessages };`,
    ['state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch', 'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG'],
  )(
    state,
    document,
    windowObj,
    el,
    name => el('i', { class: 'egd-ui-icon', data: { icon: name } }),
    SurfaceState,
    ScreenshotMask,
    { isOn: () => lookOn },
    () => reducedMotion,
    'EGDeskBrowserAgentRuntime',
    () => true,
    { importESModule: () => ScreenshotMask },
    { warn() {} },
    'test',
  );
  const applyCapability = on => {
    const field = api.bridgeZoomContentLandmarksField(on ? { capabilities: { zoomContentLandmarks: true } } : { capabilities: {} });
    Object.assign(state.codex, field);
    return field;
  };
  if (flagOn) applyCapability(true);
  return {
    api, state, document, rootClasses, timers, canvasCalls, el,
    refreshes: () => refreshes,
    applyCapability,
    flushTimers: () => { for (const [id, t] of [...timers]) { timers.delete(id); t.fn(); } },
  };
}

test('W6 DOM integration: flag OFF writes nothing and leaves proxy untouched', () => {
  const h = makeDomHarness({ flagOn: false, lookOn: true });
  assert.deepEqual(h.applyCapability(false), {}, 'no state key when capability is absent');
  assert.equal(h.api.zoomContentLandmarksOn(), false);
  assert.equal(h.rootClasses.has(SurfaceState.ZOOM_LANDMARK_ROOT_CLASS), false);

  const card = h.el('div', { id: 'b-1', class: 'egd-canvas-card egd-browser-card', data: { deskWindowKind: 'browser' } });
  const proxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  card.appendChild(proxy);
  const entry = { card, proxy, kind: 'browser', level: 'detail', titleNode: h.el('span', {}, 'Wiki') };

  assert.equal(h.api.zoomLandmarksLevelFor(entry, 'outline', { rect: { width: 200, height: 140 }, zoom: 0.25, semanticFont: 2.5 }), 'outline');
  assert.equal(h.api.zoomLandmarksSyncProxy(entry, { level: 'outline', width: 200, height: 140 }), false);
  assert.equal(proxy.dataset.egdLandmark, undefined);
  assert.equal(proxy.querySelector('.egd-landmark-shell'), null);
});

test('W6 DOM integration: flag ON renders browser (masked snapshot + sensitive shield), chat, memo, terminal, unified restore, smooth/reduced transitions, and cleans up on OFF', async () => {
  const h = makeDomHarness({ flagOn: true, lookOn: true, reducedMotion: false });
  assert.equal(h.api.zoomContentLandmarksOn(), true);
  assert.equal(h.rootClasses.has(SurfaceState.ZOOM_LANDMARK_ROOT_CLASS), true);

  // 1. Public Browser card captures masked snapshot via EGDeskScreenshotMask and displays it
  const browserCard = h.el('div', { id: 'card-browser-1', class: 'egd-canvas-card egd-browser-card', data: { deskWindowKind: 'browser' } });
  const browserProxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  browserCard.appendChild(browserProxy);
  const maskRep = validMaskReport([{ kind: 'frame', reason: 'cross-origin', rect: { left: 10, top: 10, width: 100, height: 80 } }]);
  let bitmapClosed = false;
  browserCard._browserState = { uri: 'https://developer.mozilla.org/en-US/docs/Web', title: 'MDN Docs', loading: false };
  browserCard._xulBrowser = {
    browsingContext: {
      originAttributes: { privateBrowsingId: 0 },
      currentWindowGlobal: {
        getActor: () => ({ sendQuery: async () => maskRep }),
        drawSnapshot: async () => ({ width: 960, height: 640, close: () => { bitmapClosed = true; } }),
      },
    },
  };
  const browserEntry = { card: browserCard, proxy: browserProxy, kind: 'browser', level: 'detail', titleNode: h.el('span', {}, 'MDN Docs') };
  const captured = await h.api.zoomLandmarksCaptureBrowser(browserEntry, { immediate: true });
  assert.equal(captured, true);
  assert.equal(bitmapClosed, true, 'bitmap closed after capture');
  assert.ok(h.canvasCalls.some(c => c[0] === 'fillRect'), 'cross-origin frame masked before encoding');
  assert.equal(h.state.zoomContentLandmarks.cacheSize(), 1);

  h.api.zoomLandmarksNoteTransition(browserEntry, 'detail', 'outline');
  assert.equal(browserProxy.dataset.egdLandmarkTransition, 'in', 'smooth non-bouncing transition marked');
  h.flushTimers();
  assert.equal(browserProxy.dataset.egdLandmarkTransition, undefined, 'transition attr clears after settle');

  assert.equal(h.api.zoomLandmarksSyncProxy(browserEntry, { level: 'outline', width: 220, height: 150 }), true);
  assert.equal(browserProxy.dataset.egdLandmark, 'true');
  assert.equal(browserProxy.dataset.egdLandmarkKind, 'browser');
  assert.equal(browserProxy.dataset.egdLandmarkSensitive, 'false');
  assert.ok(browserProxy.querySelector('[data-testid="landmark-browser-snapshot"]'));

  // Navigate same Browser card to accounts.google.com -> purges snapshot immediately and shows protected shield!
  browserCard._browserState.uri = 'https://accounts.google.com/v3/signin';
  browserCard._browserState.title = '내 비밀 계정 로그인';
  browserEntry.titleNode.textContent = '내 비밀 계정 로그인';
  assert.equal(h.api.zoomLandmarksSyncProxy(browserEntry, { level: 'outline', width: 220, height: 150 }), true);
  assert.equal(browserProxy.dataset.egdLandmarkSensitive, 'true');
  assert.equal(h.state.zoomContentLandmarks.cacheSize(), 0, 'cached snapshot purged on sensitive navigation');
  assert.equal(browserProxy.querySelector('[data-testid="landmark-browser-snapshot"]'), null);
  assert.ok(browserProxy.querySelector('[data-testid="landmark-browser-protected"]'));
  assert.doesNotMatch(browserProxy.textContent, /내 비밀 계정/);

  // 2. Chat card: speech bubbles + last conclusion 1 line
  const chatCard = h.el('div', { id: 'card-chat-1', class: 'egd-canvas-card egd-chat-card' },
    h.el('div', { class: 'egd-codex-message-row egd-codex-message-row-user' }, h.el('div', { class: 'egd-codex-message-content' }, '오늘 일정 요약해줘')),
    h.el('div', { class: 'egd-codex-message-row egd-codex-message-row-assistant' }, h.el('div', { class: 'egd-codex-message-content' }, '오후 2시 리뷰와 4시 배포가 예정되어 있습니다.')),
  );
  const chatProxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  chatCard.appendChild(chatProxy);
  const chatEntry = { card: chatCard, proxy: chatProxy, kind: 'chat', level: 'outline', titleNode: h.el('span', {}, '업무 대화') };
  h.api.zoomLandmarksSyncProxy(chatEntry, { level: 'outline', width: 200, height: 220 });
  assert.equal(chatProxy.dataset.egdLandmarkKind, 'chat');
  assert.equal(chatProxy.querySelectorAll('.egd-landmark-bubble').length, 2);
  assert.match(chatProxy.querySelector('.egd-landmark-chat-conclusion').textContent, /오후 2시 리뷰/);

  // 3. Memo card: warm paper + actual first 2 lines
  const memoCard = h.el('div', { id: 'card-memo-1', class: 'egd-canvas-card egd-memo-card', data: { deskWindowKind: 'memo' } });
  memoCard._memoRecord = { text: '첫 번째 확인 항목\n두 번째 확인 항목\n세 번째 줄' };
  const memoProxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  memoCard.appendChild(memoProxy);
  const memoEntry = { card: memoCard, proxy: memoProxy, kind: 'memo', level: 'outline', titleNode: h.el('span', {}, '메모 #1') };
  h.api.zoomLandmarksSyncProxy(memoEntry, { level: 'outline', width: 180, height: 140 });
  assert.equal(memoProxy.dataset.egdLandmarkKind, 'memo');
  assert.deepEqual(memoProxy.querySelectorAll('.egd-landmark-memo-line').map(n => n.textContent), ['첫 번째 확인 항목', '두 번째 확인 항목']);

  // 4. Terminal card: dark screen + prompt outline
  const termCard = h.el('div', { id: 'card-term-1', class: 'egd-canvas-card egd-terminal-card' },
    h.el('span', { class: 'egd-terminal-session' }, 'zsh'),
  );
  termCard._termBrowser = { contentWindow: { terminalAPI: { bufferText: () => '$ git status\nnothing to commit\n' } } };
  const termProxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  termCard.appendChild(termProxy);
  const termEntry = { card: termCard, proxy: termProxy, kind: 'terminal', level: 'outline', titleNode: h.el('span', {}, '터미널') };
  h.api.zoomLandmarksSyncProxy(termEntry, { level: 'outline', width: 210, height: 120 });
  assert.equal(termProxy.dataset.egdLandmarkKind, 'terminal');
  assert.equal(termProxy.querySelector('.egd-landmark-term-prompt').textContent, '$ git status');

  // 5. Restore card (.egd-board-missing): unified into outline tile family at 23% zoom
  const restoreCard = h.el('div', { id: 'card-restore-1', class: 'egd-canvas-card egd-board-missing', data: { testid: 'board-missing-member' } },
    h.el('strong', {}, 'example.org/report'),
    h.el('p', {}, '다시 확인한 뒤 열 수 있습니다.'),
    h.el('button', {}, '다시 확인'),
  );
  const restoreProxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  restoreCard.appendChild(restoreProxy);
  const restoreEntry = { card: restoreCard, proxy: restoreProxy, kind: 'view', level: 'detail', titleNode: restoreCard.querySelector('strong') };
  const restoreLevel = h.api.zoomLandmarksLevelFor(restoreEntry, 'detail', { rect: { width: 960 * 0.23, height: 640 * 0.23 }, zoom: 0.23, semanticFont: 13 * 0.23 });
  assert.equal(restoreLevel, 'outline', 'restore card transitions to outline tile at 23% zoom');
  h.api.zoomLandmarksSyncProxy(restoreEntry, { level: restoreLevel, width: 220, height: 147 });
  assert.equal(restoreProxy.dataset.egdLandmarkKind, 'restore');
  assert.ok(restoreProxy.querySelector('[data-testid="landmark-restore-body"]'));

  // 6. Answer Briefing proxy is never hijacked by landmark shell
  assert.equal(h.api.zoomLandmarksSyncProxy(chatEntry, { level: 'outline', width: 200, height: 220, marker: { identity: '근거 1' } }), false);
  assert.equal(chatProxy.dataset.egdLandmark, undefined);

  // 7. Reduced motion uses static transition (never sets transition animation attr)
  const hReduced = makeDomHarness({ flagOn: true, lookOn: true, reducedMotion: true });
  hReduced.api.zoomLandmarksNoteTransition(memoEntry, 'detail', 'outline');
  assert.equal(memoProxy.dataset.egdLandmarkTransition, undefined);

  // 8. Turning flag OFF cleans up root class, all landmark shells, and cache
  h.applyCapability(false);
  assert.equal(h.rootClasses.has(SurfaceState.ZOOM_LANDMARK_ROOT_CLASS), false);
  assert.equal(browserProxy.dataset.egdLandmark, undefined);
  assert.equal(memoProxy.querySelector('.egd-landmark-shell'), null);
  assert.equal(restoreProxy.querySelector('.egd-landmark-shell'), null);
});

test('W6-fix DOM regression: real .egd-codex-message-row + .egd-codex-bubble-content excludes avatar, role, menu, chips, and timestamps', () => {
  const h = makeDomHarness({ flagOn: true, lookOn: true });
  const chatCard = h.el('div', { id: 'card-chat-real-dom', class: 'egd-canvas-card egd-chat-card' },
    h.el('div', { class: 'egd-codex-message-row egd-codex-message-row-user', data: { testid: 'chat-message', role: 'user' } },
      h.el('div', { class: 'egd-codex-message-stack' },
        h.el('div', { class: 'egd-codex-message-line' },
          h.el('button', { class: 'egd-codex-message-menu-trigger', type: 'button' }, '⋯'),
          h.el('div', { class: 'egd-codex-bubble egd-codex-bubble-user' },
            h.el('div', { class: 'egd-codex-bubble-content egd-codex-richtext' }, '하나부터 셋까지 세어줘'),
            h.el('span', { class: 'egd-codex-message-time', role: 'status' }, '보내는 중'),
          ),
        ),
        h.el('div', { class: 'egd-codex-message-meta' },
          h.el('span', { class: 'egd-codex-message-time' }, '오후 1:30'),
        ),
      ),
    ),
    h.el('div', { class: 'egd-codex-message-row egd-codex-message-row-assistant', data: { testid: 'chat-message', role: 'assistant' } },
      h.el('button', { class: 'egd-codex-message-avatar', type: 'button' }, 'A'),
      h.el('div', { class: 'egd-codex-message-stack' },
        h.el('div', { class: 'egd-codex-message-role' },
          h.el('button', { class: 'egd-codex-message-role-name', type: 'button' }, 'Agent'),
        ),
        h.el('div', { class: 'egd-codex-message-line' },
          h.el('div', { class: 'egd-codex-bubble egd-codex-bubble-assistant' },
            h.el('div', { class: 'egd-codex-bubble-content egd-codex-richtext' }, '하나, 둘, 셋입니다.'),
          ),
          h.el('button', { class: 'egd-codex-message-menu-trigger', type: 'button' }, '⋯'),
        ),
        h.el('div', { class: 'egd-codex-result-chips' },
          h.el('button', { class: 'egd-codex-result-chip egd-codex-result-chip-card', type: 'button' },
            h.el('span', { class: 'egd-codex-result-label' }, '카드로 보기'),
          ),
        ),
        h.el('div', { class: 'egd-codex-message-meta' },
          h.el('span', { class: 'egd-codex-message-time' }, '오후 1:31'),
        ),
      ),
    ),
  );

  const extracted = h.api.zoomLandmarksExtractChatMessages(chatCard);
  assert.deepEqual(extracted, [
    { role: 'user', text: '하나부터 셋까지 세어줘' },
    { role: 'assistant', text: '하나, 둘, 셋입니다.' },
  ]);

  const chatProxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  chatCard.appendChild(chatProxy);
  const chatEntry = { card: chatCard, proxy: chatProxy, kind: 'chat', level: 'outline', titleNode: h.el('span', {}, '대화') };
  assert.equal(h.api.zoomLandmarksSyncProxy(chatEntry, { level: 'outline', width: 200, height: 220 }), true);
  assert.equal(chatProxy.querySelectorAll('.egd-landmark-bubble').length, 2);
  const conclusion = chatProxy.querySelector('.egd-landmark-chat-conclusion').textContent;
  assert.equal(conclusion, '하나, 둘, 셋입니다.');
  assert.doesNotMatch(conclusion, /AAgent|Agent|카드로 보기|⋯|오후 1:31|보내는 중/);

  // Fallback to .egd-codex-bubble when .egd-codex-bubble-content is absent still excludes row metadata
  const bubbleOnlyCard = h.el('div', { id: 'card-chat-bubble-only', class: 'egd-canvas-card egd-chat-card' },
    h.el('div', { class: 'egd-codex-message-row egd-codex-message-row-assistant' },
      h.el('button', { class: 'egd-codex-message-avatar', type: 'button' }, 'A'),
      h.el('div', { class: 'egd-codex-message-stack' },
        h.el('div', { class: 'egd-codex-message-role' }, 'Agent'),
        h.el('div', { class: 'egd-codex-message-line' },
          h.el('div', { class: 'egd-codex-bubble egd-codex-bubble-assistant' }, '두 번째 답변 요약'),
          h.el('button', { class: 'egd-codex-message-menu-trigger', type: 'button' }, '⋯'),
        ),
        h.el('div', { class: 'egd-codex-message-meta' }, '오후 1:32'),
      ),
    ),
  );
  assert.deepEqual(h.api.zoomLandmarksExtractChatMessages(bubbleOnlyCard), [
    { role: 'assistant', text: '두 번째 답변 요약' },
  ]);
});

// ---- D. Static guards ----

test('static guards: BRIDGE_COMPOSITION, bridge capability, single copy constant, CSS tokens & forbidden patterns, hygiene', () => {
  const bridgeSrc = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
  const checkSrc = fs.readFileSync(path.join(APP_DIR, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const stateSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskSurfaceState.sys.mjs'), 'utf8');
  const maskSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskScreenshotMask.sys.mjs'), 'utf8');
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

  assert.match(checkSrc, /'EGDESK_ZOOM_CONTENT_LANDMARKS'/);
  assert.match(bridgeSrc, /process\.env\.EGDESK_ZOOM_CONTENT_LANDMARKS === 'on' \? \{ zoomContentLandmarks: true \} : \{\}/);

  // Single copy constant in EGDeskSurfaceState.sys.mjs; zero Korean outside ZOOM_LANDMARK_TEXT
  const stateBlock = stateSrc.match(/\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/)?.[0];
  assert.ok(stateBlock, 'EGDESK_ZOOM_CONTENT_LANDMARKS block in EGDeskSurfaceState.sys.mjs');
  assert.equal((stateBlock.match(/ZOOM_LANDMARK_TEXT = Object\.freeze/g) || []).length, 1);
  const stateWithoutTextConst = stateBlock
    .replace(/export const ZOOM_LANDMARK_TEXT = Object\.freeze\(\{[\s\S]*?\}\);/, '')
    .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(stateWithoutTextConst, /[가-힣]/, 'all new W6 copy must live in ZOOM_LANDMARK_TEXT');

  const maskBlock = maskSrc.match(/\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/)?.[0];
  assert.ok(maskBlock, 'EGDESK_ZOOM_CONTENT_LANDMARKS block in EGDeskScreenshotMask.sys.mjs');
  assert.doesNotMatch(maskBlock, /[가-힣]/);

  // Zero hardcoded Korean in W6 JS block in eg-desk-surface.uc.js; reads virtual look via designVirtualWatch?.isOn?.()
  const surfaceBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/)?.[0];
  assert.ok(surfaceBlock, 'ZOOMLANDMARKS JS block in eg-desk-surface.uc.js');
  const surfaceCodeOnly = surfaceBlock.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(surfaceCodeOnly, /[가-힣]/, 'surface W6 block must not hardcode Korean');
  assert.match(surfaceBlock, /designVirtualWatch\?\.isOn\?\.\(\) === true/);

  // CSS flag block invariants
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const cssBlockStart = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_ZOOM_CONTENT_LANDMARKS */');
  const cssBlock = cssSrc.match(/\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_CONTENT_LANDMARKS \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ZOOM_CONTENT_LANDMARKS \*\//)?.[0];
  assert.ok(cssBlock && cssBlockStart > 0 && cssBlockStart < lookBegin, 'W6 CSS flag block sits before EGD-DESIGN-VIRTUAL-BEGIN');
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssNoComments, /egd-design-virtual|egdv-/, 'no virtual look references before EGD-DESIGN-VIRTUAL-BEGIN');
  assert.doesNotMatch(cssNoComments, /egd-board-missing/, 'restore tiles target landmark data attribute, not .egd-board-missing');
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(|(?<![-\w])(?:white|black|gray|grey)(?![-\w])/i, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, 'no glass/blur on content');
  assert.doesNotMatch(cssNoComments, /cubic-bezier\([^)]*-\d|cubic-bezier\([^)]*1\.[1-9]/, 'no overshoot/bounce easing');
  assert.doesNotMatch(cssNoComments, /:focus-visible/, 'canonical focus ring stays untouched');
  assert.match(cssNoComments, /prefers-reduced-motion:\s*reduce/);
  assert.match(cssNoComments, /data-egd-motion="reduce"/);

  // Hygiene: no em-dash or home path in any new W6 block
  for (const text of [stateBlock, maskBlock, surfaceBlock, cssBlock]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- E. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, files) {
  for (const rel of files) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, gitShow(ref, rel), 'utf8');
  }
}

test('off-path byte-identity (git show B vs pinned implementation commit): flag-off outputs and all unflagged file contents match B byte-for-byte', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
    gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Structural byte-identity outside EGDESK_ZOOM_CONTENT_LANDMARKS blocks
  const stripCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_CONTENT_LANDMARKS \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ZOOM_CONTENT_LANDMARKS \*\//, '');
  assert.equal(stripCss, gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  const stripState = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')
    .replace(/\n\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/, '');
  assert.equal(stripState, gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs'));

  const stripMask = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskScreenshotMask.sys.mjs')
    .replace(/\n\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/, '');
  assert.equal(stripMask, gitShow(BASE_COMMIT, 'overlay/resources/EGDeskScreenshotMask.sys.mjs'));

  const stripSurface = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(
      '        let level = isCardFullscreen(card) ? \'detail\' : SurfaceState.surfaceSemanticLevel({',
      '        const level = isCardFullscreen(card) ? \'detail\' : SurfaceState.surfaceSemanticLevel({',
    )
    .replace(/\n[^\n]*\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)[^\n]*/g, '');
  assert.equal(stripSurface, gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  const stripBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
    .replace(/\n +\/\/ W6 \(EGDESK_ZOOM_CONTENT_LANDMARKS[^\n]*\n +\.\.\.\(process\.env\.EGDESK_ZOOM_CONTENT_LANDMARKS === 'on' \? \{ zoomContentLandmarks: true \} : \{\}\),/, '');
  assert.equal(stripBridge, gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  const stripCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')
    .replace(/\n +'EGDESK_ZOOM_CONTENT_LANDMARKS',[^\n]*/, '');
  assert.equal(stripCheck, gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  // 2. Runtime off-path byte-identity: base SurfaceState and ScreenshotMask behaviors match B byte-for-byte
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-w6-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'overlay/resources/EGDeskSurfaceState.sys.mjs',
    'overlay/resources/EGDeskScreenshotMask.sys.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  const runOff = async (sideDir) => {
    const modState = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskSurfaceState.sys.mjs')));
    const modMask = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskScreenshotMask.sys.mjs')));
    const levels = [
      modState.surfaceSemanticLevel({ width: 960 * 0.23, height: 640 * 0.23, fontPx: 13 * 0.23, previous: 'detail' }),
      modState.surfaceSemanticLevel({ width: 220, height: 140, fontPx: 2.5, previous: 'detail' }),
      modState.surfaceSemanticLevel({ width: 60, height: 40, fontPx: 1.5, previous: 'outline' }),
      modState.surfaceSemanticLevel({ width: 400, height: 300, fontPx: 11, previous: 'outline' }),
    ];
    const report = validMaskReport([
      { kind: 'sensitive-field', reason: 'password', rect: { left: 10, top: 20, width: 120, height: 30 } },
    ]);
    const decision = modMask.screenshotDecision({ before: report, after: report, image: { width: 960, height: 640 } });
    const attempts = modMask.encodeAttempts({ width: 1600, height: 900 });
    return JSON.stringify({ levels, decision, attempts });
  };

  assert.equal(await runOff(candDir), await runOff(baseDir));
});

test('W6-fix off-path byte-identity (git show 3ccf0612 vs pinned fix implementation commit): flag-off outputs and all code outside ZOOMLANDMARKS block match B byte-for-byte', (t) => {
  try {
    gitShow(W6_FIX_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    gitShow(W6_FIX_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  } catch {
    return t.skip(`pinned commits ${W6_FIX_BASE_COMMIT} / ${W6_FIX_CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Structural byte-identity: only the existing ZOOMLANDMARKS JS block changed relative to B
  const stripLandmarkBlock = (src) => src.replace(
    /\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/,
    '',
  );
  const baseSurface = gitShow(W6_FIX_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candSurface = gitShow(W6_FIX_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.equal(stripLandmarkBlock(candSurface), stripLandmarkBlock(baseSurface));

  for (const rel of [
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskSurfaceState.sys.mjs',
    'overlay/resources/EGDeskScreenshotMask.sys.mjs',
  ]) {
    assert.equal(gitShow(W6_FIX_CANDIDATE_COMMIT, rel), gitShow(W6_FIX_BASE_COMMIT, rel), `${rel} matches B byte-for-byte`);
  }

  // 2. Runtime off-path byte-identity: with flag OFF, B and fix implementation produce identical outputs and untouched DOM
  const runOffSurface = (surfaceSource) => {
    const h = makeDomHarness({ flagOn: false, lookOn: true, surfaceSource });
    const field = h.applyCapability(false);
    const chatCard = h.el('div', { id: 'card-chat-off', class: 'egd-canvas-card egd-chat-card' },
      h.el('div', { class: 'egd-codex-message-row egd-codex-message-row-assistant' },
        h.el('button', { class: 'egd-codex-message-avatar', type: 'button' }, 'A'),
        h.el('div', { class: 'egd-codex-message-stack' },
          h.el('div', { class: 'egd-codex-message-role' }, 'Agent'),
          h.el('div', { class: 'egd-codex-message-line' },
            h.el('div', { class: 'egd-codex-bubble egd-codex-bubble-assistant' },
              h.el('div', { class: 'egd-codex-bubble-content egd-codex-richtext' }, '하나, 둘, 셋입니다.'),
            ),
          ),
        ),
      ),
    );
    const proxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
    chatCard.appendChild(proxy);
    const entry = { card: chatCard, proxy, kind: 'chat', level: 'detail', titleNode: h.el('span', {}, '대화') };
    const level = h.api.zoomLandmarksLevelFor(entry, 'outline', { rect: { width: 200, height: 220 }, zoom: 0.28, semanticFont: 2.5 });
    const synced = h.api.zoomLandmarksSyncProxy(entry, { level, width: 200, height: 220 });
    return JSON.stringify({
      field,
      on: h.api.zoomContentLandmarksOn(),
      rootHasClass: h.rootClasses.has(SurfaceState.ZOOM_LANDMARK_ROOT_CLASS),
      level,
      synced,
      proxyDataset: proxy.dataset,
      hasShell: Boolean(proxy.querySelector('.egd-landmark-shell')),
    });
  };

  assert.equal(runOffSurface(candSurface), runOffSurface(baseSurface));
});
