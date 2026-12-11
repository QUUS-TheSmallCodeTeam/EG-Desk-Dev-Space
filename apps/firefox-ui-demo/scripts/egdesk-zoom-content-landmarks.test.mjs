// W6 (EGDESK_ZOOM_CONTENT_LANDMARKS, default off): unit tests, sensitive page
// masking tests, DOM integration tests, static guards, and git-show off-path
// byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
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
const W6_OVERLAP_BASE_COMMIT = '15bea1cbc1d9abfc8562064fe85bc1df12eaa7a9';
const W6_OVERLAP_CANDIDATE_COMMIT = '69f58e6637e2fc340dba746dcfe39fa5f29e6197';
const W6_LABEL_CLAMP_BASE_COMMIT = 'd3b03d8511477b57ea7c59d66ea11ee08c9ec693';
const W6_LABEL_CLAMP_CANDIDATE_COMMIT = '7eb43e72e8cf3a42567068ae3b89cf03df24991d';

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
      this._styleProps = new Map();
      this.style = {
        setProperty: (k, v) => this._styleProps.set(k, String(v)),
        getPropertyValue: (k) => this._styleProps.get(k) || '',
        removeProperty: (k) => this._styleProps.delete(k),
      };
      this.classes = new Set();
      this._rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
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
    setRect(r) {
      this._rect = { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
      return this;
    }
    getBoundingClientRect() { return { ...this._rect }; }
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
  const byId = new Map();
  const document = {
    documentElement: {
      classList: {
        add: c => rootClasses.add(c),
        remove: c => rootClasses.delete(c),
        contains: c => rootClasses.has(c),
      },
    },
    getElementById: id => byId.get(id) || null,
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
    `${jsBlock}\nreturn { bridgeZoomContentLandmarksField, zoomContentLandmarksOn, zoomLandmarksLevelFor, zoomLandmarksNoteTransition, zoomLandmarksDetailTick, zoomLandmarksSyncProxy, zoomLandmarksCleanupEntry, zoomLandmarksCaptureBrowser, zoomLandmarksClearAll, zoomLandmarksExtractChatMessages, zoomLandmarksResolveOverlaps: typeof zoomLandmarksResolveOverlaps === 'function' ? zoomLandmarksResolveOverlaps : null };`,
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
    api, state, document, rootClasses, timers, canvasCalls, el, byId,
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

test('W6-overlap-fix (1)(2)(3): 0px overlap for Board group labels, memo icon markers/clusters, and left rail + opaque W5 chrome shield', () => {
  // (1) 20% zoom: "물류 Board · 저장 안 됨" group label overlapping "terminal 복원 대기" landmark tile
  const terminalTile = { id: 'card-terminal-restore', x: 430, y: 515, width: 175, height: 105 };
  const slowTile = { id: 'card-slow', x: 245, y: 530, width: 170, height: 115 };
  const ontoTile = { id: 'card-onto', x: 625, y: 515, width: 190, height: 115 };
  const protectedTopTile = { id: 'card-127-top', x: 415, y: 80, width: 155, height: 110 };
  const boardLabels = [
    {
      id: 'board-logistics',
      rect: { x: 410, y: 580, width: 168, height: 22 },
      region: { x: 410, y: 605, width: 220, height: 130 },
    },
    {
      id: 'board-agenda',
      rect: { x: 415, y: 174, width: 140, height: 22 },
      region: { x: 415, y: 200, width: 310, height: 145 },
    },
  ];
  const labelObstacles = [terminalTile, slowTile, ontoTile, protectedTopTile];
  const resolvedLabels = SurfaceState.resolveLandmarkBoardLabelPlacements(boardLabels, labelObstacles, { gap: 6 });
  assert.equal(resolvedLabels.length, 2);
  for (const label of resolvedLabels) {
    assert.equal(label.shifted, true, `${label.id} must move off colliding landmark tile`);
    for (const obs of labelObstacles) {
      assert.equal(SurfaceState.landmarkRectOverlapPx(label, obs).area, 0, `${label.id} has 0px overlap with ${obs.id}`);
    }
  }
  assert.equal(SurfaceState.landmarkRectOverlapPx(resolvedLabels[0], resolvedLabels[1]).area, 0, 'board labels do not overlap each other');

  // (2) 20% zoom: memo icon marker and cluster pill overlapping "고양이 - 우리 모..." restore landmark tile title
  const catTile = { id: 'card-cat-restore', x: 500, y: 420, width: 185, height: 120 };
  const chatTile = { id: 'card-chat', x: 430, y: 390, width: 64, height: 145 };
  const memoMarkerOnTitle = { id: 'card-memo-1', x: 565, y: 416, width: 36, height: 36 };
  const memoMarkerSibling = { id: 'card-memo-2', x: 515, y: 378, width: 36, height: 36 };
  const clusterOnEdge = { id: 'cluster:c1', x: 492, y: 425, width: 48, height: 44 };
  const resolvedMarkers = SurfaceState.resolveLandmarkMarkerPlacements(
    [memoMarkerOnTitle, memoMarkerSibling, clusterOnEdge],
    [catTile, chatTile],
    { gap: 6 },
  );
  assert.equal(resolvedMarkers[0].shifted, true, 'memo marker on cat title must shift clear');
  for (const m of resolvedMarkers) {
    assert.equal(SurfaceState.landmarkRectOverlapPx(m, catTile).area, 0, `${m.id} has 0px overlap with cat landmark tile`);
    assert.equal(SurfaceState.landmarkRectOverlapPx(m, chatTile).area, 0, `${m.id} has 0px overlap with chat landmark tile`);
  }
  for (let i = 0; i < resolvedMarkers.length; i += 1) {
    for (let j = i + 1; j < resolvedMarkers.length; j += 1) {
      assert.equal(SurfaceState.landmarkRectOverlapPx(resolvedMarkers[i], resolvedMarkers[j]).area, 0, 'markers/clusters have 0px overlap with each other');
    }
  }

  // (3) Left rail clearance (0px overlap for landmark tiles) + DOM runtime zoomLandmarksResolveOverlaps
  const leftRail = { id: 'egd-preset-bag', x: 14, y: 79, width: 64, height: 341 };
  const topRail = { id: 'egd-desk-rail', x: 0, y: 0, width: 1280, height: 52 };
  const leftEdgeTile = { id: 'card-left-term', x: 4, y: 380, width: 155, height: 90 };
  const clearedTiles = SurfaceState.resolveLandmarkRailClearance([leftEdgeTile, catTile], [leftRail, topRail], { gap: 8 });
  assert.equal(clearedTiles[0].shifted, true, 'tile under left rail shifts clear');
  assert.equal(SurfaceState.landmarkRectOverlapPx(clearedTiles[0], leftRail).area, 0, '0px overlap with left rail');
  assert.equal(SurfaceState.landmarkRectOverlapPx(clearedTiles[0], topRail).area, 0, '0px overlap with top rail');
  assert.equal(SurfaceState.landmarkRectOverlapPx(clearedTiles[0], clearedTiles[1]).area, 0, '0px overlap with neighbor tile');

  // End-to-end DOM runtime check through zoomLandmarksResolveOverlaps
  const h = makeDomHarness({ flagOn: true, lookOn: true });
  const railEl = h.el('nav', { id: 'egd-preset-bag' }).setRect({ left: 14, top: 79, width: 64, height: 341 });
  const topBarEl = h.el('header', { id: 'egd-desk-rail' }).setRect({ left: 0, top: 0, width: 1280, height: 52 });
  h.byId.set('egd-preset-bag', railEl);
  h.byId.set('egd-desk-rail', topBarEl);

  const layer = h.el('div', { id: 'egd-canvas-layer' });
  const boardHead = h.el('div', { class: 'egd-board-region-head' }).setRect({ left: 410, top: 580, width: 168, height: 22 });
  const boardRegion = h.el('section', { id: 'board-logistics', class: 'egd-board-region' }, boardHead)
    .setRect({ left: 410, top: 605, width: 220, height: 130 });
  layer.appendChild(boardRegion);

  const placedRects = new Map();
  const place = (node, x, y, w, hPx) => {
    placedRects.set(node, { x, y, width: w, height: hPx });
  };

  const makeEntry = (id, kind, level, rect) => {
    const card = h.el('div', { id, class: 'egd-canvas-card' });
    const proxy = h.el('button', { class: 'egd-semantic-proxy' });
    card.appendChild(proxy);
    const entry = { card, proxy, kind, level, inView: true, rect };
    placedRects.set(proxy, level === 'marker'
      ? { x: rect.x + rect.width / 2 - 18, y: rect.y + rect.height / 2 - 18, width: 36, height: 36 }
      : { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    return entry;
  };
  const eLeft = makeEntry('card-left-term', 'restore', 'outline', { x: 4, y: 380, width: 155, height: 90 });
  const eTerm = makeEntry('card-terminal-restore', 'restore', 'outline', { x: 430, y: 515, width: 175, height: 105 });
  const eCat = makeEntry('card-cat-restore', 'restore', 'outline', { x: 500, y: 420, width: 185, height: 120 });
  const eMemo = makeEntry('card-memo-1', 'memo', 'marker', { x: 565, y: 416, width: 36, height: 36 });
  const entries = new Map([
    [eLeft.card, eLeft],
    [eTerm.card, eTerm],
    [eCat.card, eCat],
    [eMemo.card, eMemo],
  ]);

  assert.equal(h.api.zoomLandmarksResolveOverlaps({ entries, clusterButtons: new Map(), layer, pan: { x: 0, y: 0 }, zoom: 0.2, place, markerSize: 36, coarse: false }), true);

  // Measure actual DOM-placed rects -> all 3 overlaps are strictly 0px
  const leftPlaced = placedRects.get(eLeft.proxy);
  const catPlaced = placedRects.get(eCat.proxy);
  const memoPlaced = placedRects.get(eMemo.proxy);
  assert.equal(SurfaceState.landmarkRectOverlapPx(leftPlaced, leftRail).area, 0, 'DOM left tile clears left rail by 0px overlap');
  assert.equal(SurfaceState.landmarkRectOverlapPx(memoPlaced, catPlaced).area, 0, 'DOM memo marker clears cat landmark tile by 0px overlap');
  assert.equal(boardHead.dataset.egdLandmarkLabelOffset, 'true', 'DOM board label receives displacement attr');
  const headFinal = {
    x: 410 + boardHead._egdLandmarkLabelOffset.dx,
    y: 580 + boardHead._egdLandmarkLabelOffset.dy,
    width: 168,
    height: 22,
  };
  assert.equal(SurfaceState.landmarkRectOverlapPx(headFinal, placedRects.get(eTerm.proxy)).area, 0, 'DOM board label clears terminal landmark tile by 0px overlap');

  // Turning W6 flag OFF clears board label offset cleanly
  h.applyCapability(false);
  assert.equal(boardHead.dataset.egdLandmarkLabelOffset, undefined);
  assert.equal(boardHead.style.getPropertyValue('--egd-landmark-label-tx'), '');

  // W5 CSS opaque rail shield check: container shells stay opaque at --egd-ambient-opacity-full (never translucent)
  const cssSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const w5Css = cssSrc.match(/\/\* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME \*\//)?.[0] || '';
  assert.match(w5Css, /:is\(#egd-preset-bag, #egd-dock, #egd-zoom-indicator\)\s*\{\s*background:\s*var\(--egd-surface-elevated\);/);
  assert.match(w5Css, /:is\(#egd-preset-bag, #egd-dock\):not\(:hover, :focus-within, :has\(\[aria-expanded="true"\]\)\)\s*\{\s*opacity:\s*var\(--egd-ambient-opacity-full\);/);
  assert.match(w5Css, /:is\(#egd-preset-bag, #egd-dock\):not\(:hover, :focus-within, :has\(\[aria-expanded="true"\]\)\)\s*>\s*\*\s*\{\s*opacity:\s*var\(--egd-ambient-opacity-rest\);/);
  assert.match(w5Css, /:is\(#egd-preset-bag, #egd-dock, #egd-zoom-indicator\)\[data-egd-ambient-overlap="true"\]:not\(:hover, :focus-within, :has\(\[aria-expanded="true"\]\)\)\s*\{\s*opacity:\s*var\(--egd-ambient-opacity-full\);/);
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
  assert.match(bridgeSrc, /isDefaultOnFlag\(process\.env\.EGDESK_ZOOM_CONTENT_LANDMARKS\) \? \{ zoomContentLandmarks: true \} : \{\}/);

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
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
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

test('W6-overlap-fix off-path byte-identity (git show 15bea1cb vs pinned implementation commit): flag-off outputs and all unflagged bytes match B byte-for-byte', async (t) => {
  try {
    gitShow(W6_OVERLAP_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    gitShow(W6_OVERLAP_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  } catch {
    return t.skip(`pinned commits ${W6_OVERLAP_BASE_COMMIT} / ${W6_OVERLAP_CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Structural byte-identity outside existing W5/W6 flag blocks
  const stripCssFlags = (src) => src
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME \*\//, '')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_CONTENT_LANDMARKS \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ZOOM_CONTENT_LANDMARKS \*\//, '');
  assert.equal(
    stripCssFlags(gitShow(W6_OVERLAP_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCssFlags(gitShow(W6_OVERLAP_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
  );

  const stripStateFlag = (src) => src.replace(
    /\n\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/,
    '',
  );
  assert.equal(
    stripStateFlag(gitShow(W6_OVERLAP_CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    stripStateFlag(gitShow(W6_OVERLAP_BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
  );

  const stripSurfaceFlag = (src) => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)[^\n]*/g, '');
  const baseSurface = gitShow(W6_OVERLAP_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candSurface = gitShow(W6_OVERLAP_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.equal(stripSurfaceFlag(candSurface), stripSurfaceFlag(baseSurface));

  // 2. Runtime off-path byte-identity: with flags OFF, B and overlap-fix commit produce identical outputs and untouched DOM
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-w6-ov-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  materialize(W6_OVERLAP_BASE_COMMIT, baseDir, ['overlay/resources/EGDeskSurfaceState.sys.mjs']);
  materialize(W6_OVERLAP_CANDIDATE_COMMIT, candDir, ['overlay/resources/EGDeskSurfaceState.sys.mjs']);

  const runOffSide = async (sideDir, surfaceSource) => {
    const modState = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskSurfaceState.sys.mjs')));
    const h = makeDomHarness({ flagOn: false, lookOn: true, surfaceSource });
    const field = h.applyCapability(false);
    const layer = h.el('div', { id: 'egd-canvas-layer' });
    const head = h.el('div', { class: 'egd-board-region-head' }).setRect({ left: 410, top: 580, width: 168, height: 22 });
    const region = h.el('section', { id: 'board-1', class: 'egd-board-region' }, head).setRect({ left: 410, top: 605, width: 220, height: 130 });
    layer.appendChild(region);
    const card = h.el('div', { id: 'card-1', class: 'egd-canvas-card' });
    const proxy = h.el('button', { class: 'egd-semantic-proxy' });
    card.appendChild(proxy);
    const entry = { card, proxy, kind: 'restore', level: 'outline', inView: true, rect: { x: 430, y: 515, width: 175, height: 105 } };
    const entries = new Map([[card, entry]]);
    const placed = [];
    const overlapRet = typeof h.api.zoomLandmarksResolveOverlaps === 'function'
      ? h.api.zoomLandmarksResolveOverlaps({ entries, clusterButtons: new Map(), layer, pan: { x: 0, y: 0 }, zoom: 0.2, place: (...args) => placed.push(args) })
      : false;
    return JSON.stringify({
      field,
      on: h.api.zoomContentLandmarksOn(),
      level: modState.surfaceSemanticLevel({ width: 175, height: 105, fontPx: 2.5, previous: 'detail' }),
      overlapRet,
      placed,
      headOffset: head.dataset.egdLandmarkLabelOffset || null,
      proxyDataset: proxy.dataset,
    });
  };

  assert.equal(await runOffSide(candDir, candSurface), await runOffSide(baseDir, baseSurface));
});

test('H10 regression (W6 x designVirtualWatch): W6 gates root class and state on designVirtualWatch.isOn() and cleans up on runtime toggle', () => {
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
  const dvIdx = [...surfaceSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g)].map(m => m.index);
  const w6Idx = [...surfaceSrc.matchAll(/\? bridgeZoomContentLandmarksField\(bridgeState\)/g)].map(m => m.index);
  assert.equal(dvIdx.length, 2);
  assert.equal(w6Idx.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.ok(dvIdx[i] < w6Idx[i], `site ${i + 1}: bridgeDesignVirtualField runs before bridgeZoomContentLandmarksField`);
  }

  // Look OFF + capability ON: zero root class, zero state.zoomContentLandmarks, zero refreshes
  const offLook = makeDomHarness({ flagOn: false, lookOn: false, surfaceSource: surfaceSrc });
  const field = offLook.applyCapability(true);
  assert.deepEqual(field, { zoomContentLandmarksUi: true });
  assert.equal(offLook.api.zoomContentLandmarksOn(), false);
  assert.equal(offLook.rootClasses.has(SurfaceState.ZOOM_LANDMARK_ROOT_CLASS), false, 'W6 root class is NOT added when designVirtual is off');
  assert.equal(offLook.state.zoomContentLandmarks, undefined, 'state.zoomContentLandmarks is NOT installed when designVirtual is off');
  assert.equal(offLook.refreshes(), 0, 'no projection refresh when designVirtual is off');

  // Look ON -> toggle OFF via capability re-sync cleans up root class and state handle
  let liveLook = true;
  const rootClasses = new Set(['egd-design-virtual']);
  const observers = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; this.active = false; }
    observe() { this.active = true; observers.push(this); }
    disconnect() { this.active = false; }
  }
  const jsBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/)?.[0];
  let refreshes = 0;
  const state = { codex: {}, refreshSemanticProjections: () => { refreshes += 1; } };
  const doc = {
    documentElement: {
      classList: {
        add: c => { rootClasses.add(c); for (const o of observers) if (o.active) o.cb(); },
        remove: c => { rootClasses.delete(c); for (const o of observers) if (o.active) o.cb(); },
        contains: c => rootClasses.has(c),
      },
    },
    getElementById: () => null,
  };
  const win = { MutationObserver: FakeMO, setTimeout: () => 1, clearTimeout: () => {} };
  const api = compileFunction(
    `${jsBlock}\nreturn { bridgeZoomContentLandmarksField, zoomContentLandmarksOn, syncZoomContentLandmarksActive };`,
    ['state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch', 'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG'],
  )(state, doc, win, () => ({}), () => ({}), SurfaceState, ScreenshotMask, { isOn: () => liveLook }, () => false, 'Actor', () => true, { importESModule: () => ScreenshotMask }, { warn() {} }, 'test');

  Object.assign(state.codex, api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } }));
  assert.equal(api.zoomContentLandmarksOn(), true);
  assert.equal(rootClasses.has(SurfaceState.ZOOM_LANDMARK_ROOT_CLASS), true);
  assert.ok(state.zoomContentLandmarks);

  liveLook = false;
  doc.documentElement.classList.remove('egd-design-virtual');
  assert.equal(api.zoomContentLandmarksOn(), false);
  assert.equal(rootClasses.has(SurfaceState.ZOOM_LANDMARK_ROOT_CLASS), false, 'W6 root class removed on designVirtual off');
  assert.equal(state.zoomContentLandmarks, undefined, 'state.zoomContentLandmarks removed on designVirtual off');
  assert.ok(refreshes >= 2);
});

test('w-final-qa-w6-20pct-fix: 20% board label stays anchored to board and inside 1280x720 viewport without +455px runaway', () => {
  const vp = { width: 1280, height: 720 };
  const board17 = {
    id: 'egd-board-17',
    rect: { x: 741.66, y: 374, width: 254.35, height: 22 },
    region: { x: 739.67, y: 400, width: 201.6, height: 130 },
  };
  const term70 = { id: 'egd-terminal-card-70', x: 730, y: 340, width: 185, height: 110 };
  const ontoCard = { id: 'card-ontology', x: 950, y: 340, width: 240.45, height: 130 };
  const leftCard = { id: 'card-left', x: 520, y: 340, width: 200, height: 120 };
  // Block immediate above/below vertical escapes so pre-fix logic picks the right-of-ontology +454.79px candidate
  const aboveCard = { id: 'card-above', x: 700, y: 200, width: 320, height: 140 };
  const belowCard = { id: 'card-below', x: 700, y: 450, width: 320, height: 150 };
  const runawayObstacles = [term70, ontoCard, leftCard, aboveCard, belowCard];

  // (1) Exact wfinal-zoom-20 runaway layout: pre-fix 29547fe0/d3b03d85 pushes label to x=1196.45 (dx=+454.79, right=1450.80)
  const [placed] = SurfaceState.resolveLandmarkBoardLabelPlacements([board17], runawayObstacles, { gap: 6, viewport: vp });
  assert.equal(placed.shifted, true, 'colliding label shifts clear of terminal/ontology obstacles');
  assert.ok(placed.x >= 6 && placed.x + placed.width <= vp.width - 6, `label stays inside 1280px viewport (got ${placed.x.toFixed(1)}..${(placed.x + placed.width).toFixed(1)})`);
  assert.ok(placed.y >= 6 && placed.y + placed.height <= vp.height - 6, `label stays inside 720px viewport (got y=${placed.y.toFixed(1)})`);
  assert.ok(Math.abs(placed.dx) <= 120, `horizontal shift stays bounded near board (got dx=${placed.dx.toFixed(1)})`);
  const horizOverlap = Math.min(placed.x + placed.width, board17.region.x + board17.region.width) - Math.max(placed.x, board17.region.x);
  assert.ok(horizOverlap > 80, `label remains visually attached to board horizontally (overlap=${horizOverlap.toFixed(1)}px)`);
  for (const obs of runawayObstacles) {
    assert.equal(SurfaceState.landmarkRectOverlapPx(placed, obs).area, 0, `0px overlap with ${obs.id}`);
  }

  // (2) Surrounded on all sides (no 0px-overlap spot inside bounds): still stays anchored & inside viewport (no runaway)
  const denseWall = [
    { id: 'wall-top', x: 500, y: 0, width: 780, height: 398 },
    { id: 'wall-mid', x: 500, y: 398, width: 780, height: 135 },
    { id: 'wall-bot', x: 500, y: 533, width: 780, height: 187 },
  ];
  const [clamped] = SurfaceState.resolveLandmarkBoardLabelPlacements([board17], denseWall, { gap: 6, viewport: vp });
  assert.ok(clamped.x >= 6 && clamped.x + clamped.width <= vp.width - 6, 'dense fallback stays inside viewport horizontally');
  assert.ok(clamped.y >= 6 && clamped.y + clamped.height <= vp.height - 6, 'dense fallback stays inside viewport vertically');
  assert.ok(Math.abs(clamped.dx) <= 120, `dense fallback stays anchored near board (dx=${clamped.dx.toFixed(1)})`);

  // (3) Clear 35%/100% placement: non-colliding label stays untouched
  const [untouched] = SurfaceState.resolveLandmarkBoardLabelPlacements([board17], [{ id: 'far', x: 10, y: 10, width: 100, height: 80 }], { gap: 6, viewport: vp });
  assert.equal(untouched.shifted, false);
  assert.equal(untouched.dx, 0);
  assert.equal(untouched.dy, 0);

  // (4) DOM runtime at zoom=0.2 with window 1280x720 and above/below blockers: --egd-landmark-label-tx stays bounded and on-screen
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
  const jsBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/)?.[0];
  const rootClasses = new Set(['egd-design-virtual']);
  const state = { codex: {}, refreshSemanticProjections: () => {} };
  const h = makeDomHarness({ flagOn: true, lookOn: true, surfaceSource: surfaceSrc });
  const win = { innerWidth: 1280, innerHeight: 720, MutationObserver: class { observe() {} disconnect() {} }, setTimeout: () => 1, clearTimeout: () => {} };
  const doc = {
    documentElement: { classList: { add: c => rootClasses.add(c), remove: c => rootClasses.delete(c), contains: c => rootClasses.has(c) } },
    getElementById: () => null,
  };
  const api = compileFunction(
    `${jsBlock}\nreturn { bridgeZoomContentLandmarksField, zoomLandmarksResolveOverlaps };`,
    ['state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch', 'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG'],
  )(state, doc, win, h.el, () => ({}), SurfaceState, ScreenshotMask, { isOn: () => true }, () => false, 'Actor', () => true, { importESModule: () => ScreenshotMask }, { warn() {} }, 'test');
  Object.assign(state.codex, api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } }));

  const layer = h.el('div', { id: 'egd-canvas-layer' });
  const head = h.el('div', { class: 'egd-board-region-head' }).setRect({ left: 741.66, top: 374, width: 254.35, height: 22 });
  const region = h.el('section', { id: 'egd-board-17', class: 'egd-board-region' }, head)
    .setRect({ left: 739.67, top: 400, width: 201.6, height: 130 });
  layer.appendChild(region);
  const mkOutline = (id, rect) => {
    const card = h.el('div', { id, class: 'egd-canvas-card' });
    const proxy = h.el('button', { class: 'egd-semantic-proxy' });
    card.appendChild(proxy);
    return [card, { card, proxy, kind: 'restore', level: 'outline', inView: true, rect }];
  };
  const entries = new Map([
    mkOutline('egd-terminal-card-70', term70),
    mkOutline('card-ontology', ontoCard),
    mkOutline('card-left', leftCard),
    mkOutline('card-above', aboveCard),
    mkOutline('card-below', belowCard),
  ]);
  assert.equal(api.zoomLandmarksResolveOverlaps({ entries, clusterButtons: new Map(), layer, pan: { x: 0, y: 0 }, zoom: 0.2, place: () => {} }), true);
  const tx = Number.parseFloat(head.style.getPropertyValue('--egd-landmark-label-tx')) || 0;
  const ty = Number.parseFloat(head.style.getPropertyValue('--egd-landmark-label-ty')) || 0;
  const finalBox = { x: 741.66 + tx * 0.2, y: 374 + ty * 0.2, width: 254.35, height: 22 };
  assert.ok(Math.abs(tx * 0.2) <= 120, `world tx=${tx.toFixed(2)}px must stay within board range (screen dx=${(tx * 0.2).toFixed(1)}px)`);
  assert.ok(finalBox.x >= 6 && finalBox.x + finalBox.width <= 1280 - 6, `DOM head rect stays inside 1280px viewport (${finalBox.x.toFixed(1)}..${(finalBox.x + finalBox.width).toFixed(1)})`);
  assert.ok(finalBox.y >= 6 && finalBox.y + finalBox.height <= 720 - 6, `DOM head rect stays inside 720px viewport (y=${finalBox.y.toFixed(1)})`);
  for (const obs of runawayObstacles) {
    assert.equal(SurfaceState.landmarkRectOverlapPx(finalBox, obs).area, 0, `DOM head has 0px overlap with ${obs.id}`);
  }
});

test('w-final-qa-w6-20pct-fix off-path byte-identity (git show d3b03d85 vs pinned merge commit): zero changes outside W6 blocks and explicit-off parity', (t) => {
  let changed;
  try {
    changed = execGitSyncCached(['diff', '--name-only', W6_LABEL_CLAMP_BASE_COMMIT, W6_LABEL_CLAMP_CANDIDATE_COMMIT], { cwd: REPO_ROOT, encoding: 'utf8' })
      .trim().split('\n').filter(Boolean);
  } catch (err) {
    if (err?.code === 'EGUARD') return t.skip('git blocked by test guard (EGUARD)');
    return t.skip(`pinned commits ${W6_LABEL_CLAMP_BASE_COMMIT} / ${W6_LABEL_CLAMP_CANDIDATE_COMMIT} unavailable`);
  }
  const prodChanged = changed.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);
  const stripStateW6 = (src) => src.replace(/\n\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/, '');
  const stripSurfaceW6 = (src) => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)[^\n]*/g, '');
  const baseSurface = gitShow(W6_LABEL_CLAMP_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candSurface = gitShow(W6_LABEL_CLAMP_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.equal(
    stripStateW6(gitShow(W6_LABEL_CLAMP_CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    stripStateW6(gitShow(W6_LABEL_CLAMP_BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
  );
  assert.equal(stripSurfaceW6(candSurface), stripSurfaceW6(baseSurface));

  // Explicit W6 opt-out (flagOn: false) runtime parity between d3b03d85 and candidate
  const runExplicitOff = (surfaceSource) => {
    const h = makeDomHarness({ flagOn: false, lookOn: true, surfaceSource });
    const field = h.applyCapability(false);
    const layer = h.el('div', { id: 'egd-canvas-layer' });
    const head = h.el('div', { class: 'egd-board-region-head' }).setRect({ left: 741.66, top: 374, width: 254.35, height: 22 });
    const region = h.el('section', { id: 'egd-board-17', class: 'egd-board-region' }, head)
      .setRect({ left: 739.67, top: 400, width: 201.6, height: 130 });
    layer.appendChild(region);
    const overlapRet = h.api.zoomLandmarksResolveOverlaps({ entries: new Map(), clusterButtons: new Map(), layer, pan: { x: 0, y: 0 }, zoom: 0.2, place: () => {} });
    return JSON.stringify({ field, on: h.api.zoomContentLandmarksOn(), overlapRet, tx: head.style.getPropertyValue('--egd-landmark-label-tx') });
  };
  assert.equal(runExplicitOff(candSurface), runExplicitOff(baseSurface));
});

test('r4e-dark-lod: zoomLandmarks keeps class-only LookObserver while data-egd-theme syncs via syncStartPageTheme -> syncAllBlankBrowserCardsTheme -> zoomLandmarksOnThemeChange', async () => {
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
  const jsBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/)?.[0];
  assert.ok(jsBlock, 'ZOOMLANDMARKS JS block present');

  const extractFn = (sig) => {
    const start = surfaceSrc.indexOf(sig);
    assert.ok(start >= 0, `expected ${sig} in eg-desk-surface.uc.js`);
    let depth = 0;
    let inBody = false;
    for (let i = start + sig.length; i < surfaceSrc.length; i += 1) {
      const ch = surfaceSrc[i];
      if (ch === '{') { depth += 1; inBody = true; }
      else if (ch === '}') {
        depth -= 1;
        if (inBody && depth === 0) return surfaceSrc.slice(start, i + 1);
      }
    }
    throw new Error(`unclosed ${sig}`);
  };
  const sharedBlankHelpers = [
    extractFn('function isDeskDarkThemeActive()'),
    extractFn('function resolveBlankBrowserSurfaceBg(isDark)'),
    extractFn('function isBlankBrowserCard(card)'),
    extractFn('function isStartPageBrowserCard(card)'),
    extractFn('function resolveBrowserSnapshotBackground(card)'),
    extractFn('function resolveBlankThemeKey()'),
    extractFn('function syncBlankBrowserCardTheme(card, { invalidateLandmark = true } = {})'),
    extractFn('function syncAllBlankBrowserCardsTheme(options = null)'),
    extractFn('function syncStartPageTheme()'),
  ].join('\n');

  const h = makeDomHarness({ flagOn: false, lookOn: true, surfaceSource: surfaceSrc });
  const rootClasses = new Set(['egd-design-virtual']);
  const rootAttrs = new Map([['data-egd-theme', 'light']]);
  let computedSurfaceBg = '#FFFEFA';
  const observers = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; this.active = false; this.opts = null; }
    observe(target, opts) { this.active = true; this.target = target; this.opts = opts; observers.push(this); }
    disconnect() { this.active = false; }
  }
  const browserCards = [];
  let refreshes = 0;
  const state = { codex: {}, refreshSemanticProjections: () => { refreshes += 1; } };
  const doc = {
    documentElement: {
      classList: {
        add: c => rootClasses.add(c),
        remove: c => rootClasses.delete(c),
        contains: c => rootClasses.has(c),
      },
      getAttribute: k => (rootAttrs.has(k) ? rootAttrs.get(k) : null),
      setAttribute: (k, v) => {
        rootAttrs.set(k, String(v));
        for (const o of observers) if (o.active && o.opts?.attributeFilter?.includes(k)) o.cb();
      },
    },
    getElementById: () => null,
    querySelectorAll: sel => (sel === '.egd-browser-card' ? browserCards : []),
    createElement: tag => h.document.createElement(tag),
  };
  const win = {
    MutationObserver: FakeMO,
    getComputedStyle: () => ({ getPropertyValue: k => (k === '--egd-surface-elevated' ? computedSurfaceBg : '') }),
    matchMedia: () => ({ matches: false }),
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const api = compileFunction(
    `${sharedBlankHelpers}\n${jsBlock}\nreturn { bridgeZoomContentLandmarksField, zoomLandmarksCaptureBrowser, zoomLandmarksSyncProxy, zoomLandmarksOnThemeChange, zoomLandmarksInvalidateBlankCard, zoomLandmarksSnapshotBackground, zoomLandmarksThumbCache, syncStartPageTheme, syncAllBlankBrowserCardsTheme };`,
    ['state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch', 'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG', 'FirstRun', 'EGDESK_START_URI', 'startPageDocument'],
  )(state, doc, win, h.el, name => h.el('i', { class: 'egd-ui-icon', data: { icon: name } }), SurfaceState, ScreenshotMask, { isOn: () => true }, () => false, 'Actor', () => true, { importESModule: () => ScreenshotMask }, { warn() {} }, 'test', { START_PAGE_THEME_ATTRIBUTE: 'data-egd-theme' }, 'chrome://userchrome/content/egdesk-start.html', () => null);

  Object.assign(state.codex, api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } }));

  // 1. zoomLandmarksLookObserver keeps pinned class-only attributeFilter (perf-drawer-reuse contract);
  //    data-egd-theme mutations flow through installFirstRunDeskEntry's syncStartPageTheme observer -> syncAllBlankBrowserCardsTheme -> zoomLandmarksOnThemeChange
  assert.ok(observers.length >= 1, 'look observer installed');
  assert.deepEqual(observers[0].opts?.attributeFilter, ['class']);
  assert.match(surfaceSrc, /new MutationObserver\(syncStartPageTheme\)\.observe\(document\.documentElement,\s*\{\s*attributes:\s*true,\s*attributeFilter:\s*\[FirstRun\.START_PAGE_THEME_ATTRIBUTE\]\s*\}\);/);
  new FakeMO(api.syncStartPageTheme).observe(doc.documentElement, { attributes: true, attributeFilter: ['data-egd-theme'] });

  // 2. External web page drawSnapshot ALWAYS keeps 'white' in both light and dark modes (P1 #1)
  const drawBgCalls = [];
  const webCard = h.el('div', { id: 'card-web-r4e', class: 'egd-canvas-card egd-browser-card' });
  const webProxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  webCard.appendChild(webProxy);
  webCard._browserState = { uri: 'https://developer.mozilla.org/en-US/', title: 'MDN', loading: false };
  webCard._xulBrowser = {
    currentURI: { spec: 'https://developer.mozilla.org/en-US/' },
    browsingContext: {
      originAttributes: { privateBrowsingId: 0 },
      currentWindowGlobal: {
        getActor: () => ({ sendQuery: async () => validMaskReport([]) }),
        drawSnapshot: async (_rect, _scale, bg) => {
          drawBgCalls.push(bg);
          return { width: 960, height: 640, close() {} };
        },
      },
    },
  };
  browserCards.push(webCard);
  const webEntry = { card: webCard, proxy: webProxy, kind: 'browser', level: 'detail', titleNode: h.el('span', {}, 'MDN') };
  assert.equal(await api.zoomLandmarksCaptureBrowser(webEntry, { immediate: true }), true);
  assert.equal(drawBgCalls.at(-1), 'white', 'external https:// page keeps white drawSnapshot backdrop in light mode');

  // Start page card receives theme-aware backdrop (#FFFEFA in light, #363934 in dark)
  const startCard = h.el('div', { id: 'card-start-r4e', class: 'egd-canvas-card egd-browser-card' });
  startCard._browserState = { uri: 'chrome://userchrome/content/egdesk-start.html', title: 'EG-Desk', loading: false };
  startCard._xulBrowser = { currentURI: { spec: 'chrome://userchrome/content/egdesk-start.html' } };
  assert.equal(api.zoomLandmarksSnapshotBackground(startCard), '#FFFEFA', 'start page uses light backdrop in light mode');

  // Seed a cached light snapshot for an about:blank card and render its outline landmark shell
  const blankCard = h.el('div', { id: 'card-blank-r4e', class: 'egd-canvas-card egd-browser-card' });
  const blankProxy = h.el('button', { class: 'egd-semantic-proxy' }, h.el('span', { class: 'egd-semantic-center' }));
  blankCard.appendChild(blankProxy);
  blankCard._browserState = { uri: 'about:blank', title: 'about:blank', loading: false };
  blankCard._xulBrowser = { currentURI: { spec: 'about:blank' } };
  browserCards.push(blankCard);
  const blankEntry = { card: blankCard, proxy: blankProxy, kind: 'browser', level: 'outline', titleNode: h.el('span', {}, 'about:blank') };
  api.zoomLandmarksSyncProxy(blankEntry, { level: 'outline', width: 220, height: 150 });
  const shellBefore = blankProxy.querySelector('.egd-landmark-shell');
  assert.ok(shellBefore, 'outline shell rendered for about:blank');
  // Simulate a stale cached light bitmap left on the blank card before switching live to Dark Mode
  assert.equal(api.zoomLandmarksThumbCache().set(blankCard.id, {
    dataUrl: SAMPLE_JPEG,
    url: 'https://example.org/prev',
    capturedAt: Date.now(),
    width: 320,
    height: 200,
  }), true);
  assert.equal(api.zoomLandmarksThumbCache().size(), 2);

  // 3. Live Dark Mode switch via data-egd-theme="dark" purges about:blank cache ONCE, repaints shell, leaves real web card cached!
  const refreshesBeforeDark = refreshes;
  computedSurfaceBg = '#363934';
  doc.documentElement.setAttribute('data-egd-theme', 'dark');
  assert.equal(api.zoomLandmarksSnapshotBackground(), '#363934');
  assert.equal(api.zoomLandmarksSnapshotBackground(blankCard), '#363934', 'about:blank card gets dark backdrop in dark mode');
  assert.equal(api.zoomLandmarksSnapshotBackground(startCard), '#363934', 'start page card gets dark backdrop in dark mode');
  assert.equal(api.zoomLandmarksSnapshotBackground(webCard), 'white', 'external https:// card stays white in dark mode');
  assert.equal(api.zoomLandmarksThumbCache().get(blankCard.id, 'https://example.org/prev'), null, 'about:blank cached light bitmap purged on live Dark Mode switch');
  assert.equal(api.zoomLandmarksThumbCache().size(), 1, 'only real web card remains cached');
  assert.notEqual(api.zoomLandmarksThumbCache().get(webCard.id, 'https://developer.mozilla.org/en-US/'), null, 'real web page snapshot remains cached');
  assert.equal(blankEntry._egdLandmarkSig, undefined, 'blank outline landmark sig invalidated for rebuild');
  assert.equal(shellBefore.style.backgroundColor, '#363934', 'blank landmark shell immediately repainted with dark surface color');
  assert.equal(refreshes, refreshesBeforeDark + 1, 'semantic projections refresh triggered exactly once on live theme switch');

  // Redundant zoomLandmarksOnThemeChange call for the same theme is a no-op (P2 #1)
  assert.equal(api.zoomLandmarksOnThemeChange(), false, 'duplicate theme invalidation suppressed');
  assert.equal(refreshes, refreshesBeforeDark + 1, 'no extra refresh on duplicate call');

  // Dark capture of external https:// web page STILL passes 'white' to drawSnapshot
  assert.equal(await api.zoomLandmarksCaptureBrowser(webEntry, { immediate: true }), true);
  assert.equal(drawBgCalls.at(-1), 'white', 'external https:// page keeps white drawSnapshot backdrop in dark mode');

  // 4. Live switch back to Light Mode repaints blank shell light cleanly
  computedSurfaceBg = '#FFFEFA';
  api.zoomLandmarksSyncProxy(blankEntry, { level: 'outline', width: 220, height: 150 });
  const shellInDark = blankProxy.querySelector('.egd-landmark-shell');
  doc.documentElement.setAttribute('data-egd-theme', 'light');
  assert.equal(shellInDark.style.backgroundColor, '#FFFEFA', 'switching back to Light Mode repaints blank shell light');
});
