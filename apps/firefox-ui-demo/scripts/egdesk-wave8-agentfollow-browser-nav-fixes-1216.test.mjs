// 임시 이름(승인 대기): Wave 8 Live Headless Gecko P1/P2 Fixes (W8-D1, W8-D2, W8-D3, W8-D4, W8-D6, W8-D7)
// + 2 remaining mid11 overlay pin fixes (MID11-PIN1 syncSeq guard, MID11-PIN2 boardDoneNotice verbatim close marker).
// Pure-Node regression suite (0 Firefox launches; supports EGDESK_W8_APP_DIR for Positive vs Negative control against 03f557d1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const APP_DIR = process.env.EGDESK_W8_APP_DIR
  ? path.resolve(process.env.EGDESK_W8_APP_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const surfaceJs = readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const chromeLayerSrc = readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

const { readCssRules } = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskDesignTokens.sys.mjs')).href);
const CardChromeLayer = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs')).href);
const CardChromeOverlays = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs')).href);

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

function getVisqaRules() {
  const begin = '/* EGD-DESIGN-V9-VISQAFIX-BEGIN */';
  const end = '/* EGD-DESIGN-V9-VISQAFIX-END */';
  const b = surfaceCss.indexOf(begin);
  const e = surfaceCss.indexOf(end);
  assert.ok(b > 0 && e > b, 'VISQAFIX CSS block present');
  return readCssRules(surfaceCss.slice(b, e + end.length));
}

function createStyleBag() {
  const props = new Map();
  return {
    getPropertyValue: (k) => props.get(k) || '',
    setProperty: (k, v) => { props.set(k, String(v)); },
    removeProperty: (k) => { props.delete(k); },
    _props: props,
  };
}

function rectOverlapArea(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ix * iy;
}

// ---------------------------------------------------------------------------
// 1. W8-D1: .egd-agent-onsite clears 32px Layer-2 chrome bar & follow pill
// ---------------------------------------------------------------------------
test('W8-D1: agentOnsiteSyncBadgeInset clears 32px Layer-2 chrome bar (outset or inset) and #egd-agent-follow-pill with 0 px² overlap', () => {
  const insetFnSrc = sliceBetween(
    surfaceJs,
    '  function agentOnsiteSyncBadgeInset(card, badge = null, railRect = undefined) {',
    '\n  function agentOnsiteSyncAllBadgeInsets() {',
  );

  let chromeLayerOn = true;
  let chromeBarRect = { left: 374.5, top: 125.5, width: 554.8, height: 32, right: 929.3, bottom: 157.5 };
  let followPillVisible = false;
  let followPillRect = { left: 398.4, top: 62, width: 483.2, height: 46, right: 881.6, bottom: 108 };

  const rootEl = {
    getAttribute: (k) => (k === 'data-egd-card-chrome-layer' && chromeLayerOn ? '1' : null),
    dataset: { get egdCardChromeLayer() { return chromeLayerOn ? '1' : undefined; } },
  };
  const chromeLayerEl = {
    querySelector: (sel) => (sel.includes('.egd-card-chrome-bar') ? { getBoundingClientRect: () => chromeBarRect } : null),
  };
  const followPillEl = {
    isConnected: true,
    get hidden() { return !followPillVisible; },
    classList: { contains: (c) => c === 'egd-agent-follow-pill-visible' && followPillVisible },
    getBoundingClientRect: () => followPillRect,
  };
  const doc = {
    documentElement: rootEl,
    getElementById: (id) => {
      if (id === 'egd-card-chrome-layer') return chromeLayerOn ? chromeLayerEl : null;
      if (id === 'egd-agent-follow-pill') return followPillEl;
      return null;
    },
  };
  const state = { zoom: 1 };
  const railRect = { left: 0, top: 0, width: 1280, height: 52, right: 1280, bottom: 52 };

  const syncBadgeInset = new Function(
    'document', 'state', 'AgentOn', 'AGENT_ONSITE_INSET_LAYOUT', 'agentOnsitePresenceOn', 'agentOnsiteReadRect',
    `${insetFnSrc}\nreturn agentOnsiteSyncBadgeInset;`,
  )(
    doc,
    state,
    { AGENT_ONSITE_CLASS: 'egd-agent-onsite' },
    { badgeOutsetPx: 30, railGapPx: 4, insetPadPx: 6 },
    () => true,
    () => railRect,
  );

  const makeCardAndBadge = (id, cardRect, badgeW = 230, badgeH = 30.4) => {
    const badge = {
      isConnected: true,
      hidden: false,
      dataset: {},
      style: createStyleBag(),
      classList: { contains: (c) => c === 'egd-agent-onsite' },
      getBoundingClientRect: () => ({ left: cardRect.left, top: cardRect.top - 30, width: badgeW, height: badgeH, right: cardRect.left + badgeW, bottom: cardRect.top }),
    };
    const card = {
      id,
      isConnected: true,
      hidden: false,
      dataset: {},
      classList: { contains: () => false },
      children: [badge],
      querySelector: () => badge,
      getBoundingClientRect: () => cardRect,
    };
    return { card, badge };
  };

  // Case A: Ample room above Layer-2 chrome bar (card.top=220, bar=188..220, rail=0..52) -> outset clears bar cleanly!
  chromeBarRect = { left: 400, top: 188, width: 500, height: 32, right: 900, bottom: 220 };
  const wideCase = makeCardAndBadge('card-wide', { left: 400, top: 220, width: 500, height: 400, right: 900, bottom: 620 }, 230, 32);
  const insetWide = syncBadgeInset(wideCase.card, wideCase.badge, railRect);
  assert.equal(insetWide, false, 'card at y=220 keeps badge outside above Layer-2 chrome bar');
  const outsetVal = wideCase.badge.style.getPropertyValue('--egd-onsite-outset-top');
  assert.ok(outsetVal && parseFloat(outsetVal) <= -70, `outset top (${outsetVal}) must clear 32px chrome bar + 32px badge + gap`);
  const outsetTopScreen = 220 + parseFloat(outsetVal);
  const outsetRect = { left: 400, top: outsetTopScreen, right: 630, bottom: outsetTopScreen + 32 };
  assert.equal(rectOverlapArea(outsetRect, chromeBarRect), 0, '0 px² overlap with Layer-2 chrome bar');
  assert.equal(rectOverlapArea(outsetRect, railRect), 0, '0 px² overlap with #egd-desk-rail');

  // Case B: Shot 01 Chat card (card.top=110, bar=78..110, rail=0..52) -> only 26px above bar -> switches to inset!
  chromeBarRect = { left: 590, top: 78, width: 490, height: 32, right: 1080, bottom: 110 };
  const chatCase = makeCardAndBadge('card-w8-chat', { left: 590, top: 110, width: 490, height: 420, right: 1080, bottom: 530 }, 230, 32);
  const insetChat = syncBadgeInset(chatCase.card, chatCase.badge, railRect);
  assert.equal(insetChat, true, 'Shot 01 chat card (y=110 with 32px chrome bar at y=78..110) must switch to inset instead of sitting behind chrome bar');
  assert.equal(chatCase.badge.dataset.egdOnsiteInset, 'true');

  // Case C: Shot 02 Browser follow card (zoom=0.95, card.top=157.5, bar=125.5..157.5, follow pill=62..108) -> switches to inset!
  state.zoom = 0.95;
  followPillVisible = true;
  chromeBarRect = { left: 374.5, top: 125.5, width: 554.8, height: 32, right: 929.3, bottom: 157.5 };
  const browserCase = makeCardAndBadge('card-w8-agent-browser', { left: 374.5, top: 157.5, width: 554.8, height: 402.8, right: 929.3, bottom: 560.3 }, 230.1, 30.4);
  const insetBrowser = syncBadgeInset(browserCase.card, browserCase.badge, railRect);
  assert.equal(insetBrowser, true, 'Shot 02 followed browser card clears both 32px chrome bar and #egd-agent-follow-pill by switching to inset');
  assert.equal(browserCase.badge.dataset.egdOnsiteInset, 'true');

  // Verify VISQAFIX CSS declares Layer-2 outset clearance rule and browser inset clearance rule
  const visqaRules = getVisqaRules();
  const outsetRule = visqaRules.find((r) => r.selectors.some((s) => s.includes('[data-egd-card-chrome-layer="1"]') && s.includes('.egd-agent-onsite:not([data-egd-onsite-inset="true"])')));
  assert.ok(outsetRule, 'VISQAFIX declares Layer-2 chrome bar outset clearance CSS rule');
  assert.match(Object.fromEntries(outsetRule.declarations).top || '', /--egd-onsite-outset-top/);
});

// ---------------------------------------------------------------------------
// 2. W8-D2: Board '...' menu button has 0px horizontal hover layout shift
// ---------------------------------------------------------------------------
test('W8-D2: VISQAFIX places hover-revealed board metadata after [data-testid="board-menu"] in flex order (0px hover shift)', () => {
  const visqaRules = getVisqaRules();
  const menuRule = visqaRules.find((r) => r.selectors.some((s) =>
    s.includes('[data-egd-board-label="far"]')
    && s.includes('.egd-board-region-head[data-egd-focus-quiet-label-offset="true"] > .egd-board-region-menu-button')));
  const metaRule = visqaRules.find((r) => r.selectors.some((s) =>
    s.includes('[data-egd-board-label="far"]')
    && s.includes('.egd-board-region-head[data-egd-focus-quiet-label-offset="true"] > :is(')
    && s.includes('.egd-board-region-current')));

  assert.ok(menuRule, 'VISQAFIX pins .egd-board-region-menu-button order inside offset board-label pills');
  assert.ok(metaRule, 'VISQAFIX moves hover-revealed .egd-board-region-current/project/topics after menu button');

  const menuDecls = Object.fromEntries(menuRule.declarations);
  const metaDecls = Object.fromEntries(metaRule.declarations);
  assert.ok(Number(menuDecls.order) < Number(metaDecls.order), `menu order (${menuDecls.order}) must precede hover-revealed metadata order (${metaDecls.order})`);
  assert.equal(menuDecls.flex, '0 0 auto', 'menu button stays fixed-width so hover metadata never shifts it');
});

// ---------------------------------------------------------------------------
// 3. W8-D3: Browser Back button disables at historyIndex === 0 & never bounces
// ---------------------------------------------------------------------------
test('W8-D3: Browser Back disables at historyIndex === 0 despite polluted native sessionHistory and second Back never bounces to /details', () => {
  const historySource = sliceBetween(surfaceJs, '    const readNativeHistoryFlags = () => {', '    const readBrowserTitle = () => {');
  const syncSource = sliceBetween(surfaceJs, '    const syncBrowserStateFromBrowser = (options = {}) => {', '    const loadBrowserUri = (url) => {');
  const navSource = sliceBetween(surfaceJs, '    const loadBrowserUri = (url) => {', '    const reloadBrowser = () => {');

  const PAGE1 = 'http://127.0.0.1:60060/dashboard';
  const PAGE2 = 'http://127.0.0.1:60060/details';

  // Realistic Gecko <browser> mock: every src change appends a new native session-history entry!
  const nativeStack = [PAGE1];
  let nativeIdx = 0;
  let nativeGoBackCalls = 0;
  const attrs = new Map([['src', PAGE1]]);
  const xulBrowser = {
    localName: 'browser',
    get currentURI() { return { spec: nativeStack[nativeIdx] }; },
    get canGoBack() { return nativeIdx > 0; },
    get canGoForward() { return nativeIdx < nativeStack.length - 1; },
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => { attrs.delete(k); },
    setAttribute(k, v) {
      const prev = attrs.get(k);
      attrs.set(k, String(v));
      if (k === 'src' && prev !== String(v)) {
        nativeStack.splice(nativeIdx + 1);
        nativeStack.push(String(v));
        nativeIdx = nativeStack.length - 1;
      }
    },
    get src() { return attrs.get('src') || ''; },
    set src(v) { this.setAttribute('src', v); },
    goBack() {
      nativeGoBackCalls += 1;
      if (nativeIdx > 0) nativeIdx -= 1;
    },
    goForward() {
      if (nativeIdx < nativeStack.length - 1) nativeIdx += 1;
    },
  };

  const browserState = {
    uri: PAGE1,
    title: '결제API v2 배포 대시보드',
    security: 'insecure',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    homeUrl: PAGE1,
    history: [PAGE1],
    historyIndex: 0,
  };
  const urlInput = { value: PAGE1 };

  const controls = new Function(
    'xulBrowser', 'browserState', 'card', 'urlInput', 'agentProjection', 'TAG', 'console',
    'window', 'normalizeBrowserNavigationUri', 'browserSecurityKind', 'browserDisplayHost', 'browserVisibleAddress',
    'bindCardSourceRef', 'sourceForBrowser', 'setBrowserLoading', 'markAgendaDirty', 'syncBrowserChrome',
    'getBrowserStateSnapshot', 'reportBrowserLocation', 'readArrivedBrowserUri', 'readBrowserTitle',
    'browserIdentity', 'browserIdentityUsable', 'browserIdentityModule', 'boardNotice',
    `let agentNavigationGuard = null;\n${historySource}\n${syncSource}\n${navSource}\n` +
    'return { navigate: navigateBrowser, back: goBrowserBack, forward: goBrowserForward, updateHistoryFlags, sync: () => syncBrowserStateFromBrowser({ markDirtyOnLocationChange: true }) };',
  )(
    xulBrowser, browserState, { id: 'br-w8', dataset: {} }, urlInput, { invalidate() {} }, '[w8]', console,
    { setTimeout: (fn) => { fn(); return 0; } },
    (u) => String(u || ''), () => 'insecure', (u) => String(u), (u) => String(u || ''),
    () => {}, () => ({}), (l) => { browserState.loading = !!l; }, () => {},
    () => { controls.updateHistoryFlags(); urlInput.value = browserState.uri; },
    () => ({ ...browserState }), () => {}, () => xulBrowser.currentURI.spec, () => browserState.title,
    null, () => true, () => ({}), () => {},
  );

  // Navigate Page 1 -> Page 2
  controls.navigate(PAGE2);
  assert.equal(browserState.uri, PAGE2);
  assert.equal(browserState.historyIndex, 1);
  assert.equal(browserState.canGoBack, true);
  assert.equal(browserState.canGoForward, false);

  // Click Back -> returns to Page 1 (historyIndex=0), while Gecko's nativeStack is now [PAGE1, PAGE2, PAGE1] (nativeIdx=2, native.canGoBack=true!)
  controls.back();
  assert.equal(browserState.uri, PAGE1);
  assert.equal(browserState.historyIndex, 0);
  assert.equal(xulBrowser.canGoBack, true, 'precondition: native Gecko sessionHistory was appended by src load');
  assert.equal(browserState.canGoBack, false, 'W8-D3: Back MUST be disabled at historyIndex === 0');
  assert.equal(browserState.canGoForward, true, 'Forward MUST be enabled at historyIndex === 0');

  // Second Back click MUST NOT call xulBrowser.goBack() or bounce forward to /details!
  const secondRes = controls.back();
  assert.equal(secondRes, false, 'second Back at historyIndex === 0 returns false');
  assert.equal(nativeGoBackCalls, 0, 'native xulBrowser.goBack() MUST NOT fire and bounce to /details');
  assert.equal(browserState.uri, PAGE1, 'URI stays on /dashboard without bouncing to /details');
  assert.equal(xulBrowser.currentURI.spec, PAGE1, 'live browser stays on /dashboard');

  // Forward still works cleanly back to Page 2
  controls.forward();
  assert.equal(browserState.uri, PAGE2);
  assert.equal(browserState.historyIndex, 1);
  assert.equal(browserState.canGoBack, true);
  assert.equal(browserState.canGoForward, false);
});

// ---------------------------------------------------------------------------
// 4. W8-D4: Browser address bar & URI normalizer reject dangerous/malformed URLs
// ---------------------------------------------------------------------------
test('W8-D4: normalizeBrowserUri, loadBrowserUri, and navigateBrowser reject javascript:/data:/file:/vbscript:/blob:/about:config and invalid ports fail-closed', () => {
  const normCode = sliceBetween(surfaceJs, '  function normalizeBrowserUri(', '\n  function browserDisplayHost(');
  const { normalizeBrowserUri, normalizeBrowserNavigationUri } = runInNewContext(
    `${normCode}\n({ normalizeBrowserUri, normalizeBrowserNavigationUri })`,
    { URL },
  );

  // Dangerous schemes & invalid ports rejected
  for (const bad of [
    'javascript:void(0)',
    '  JAVASCRIPT:alert(1)',
    'java\tscript:void(0)',
    'java script:void(0)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'vbscript:msgbox(1)',
    'blob:https://example.test/id',
    'about:config',
    'chrome://browser/content/browser.xhtml',
    'http://127.0.0.1:99999/broken-port',
    'http://127.0.0.1:0/zero-port',
    'http://[::1',
    'https://evil.test\\@good.test/',
  ]) {
    assert.equal(normalizeBrowserUri(bad), '', `normalizeBrowserUri must reject ${JSON.stringify(bad)}`);
    assert.equal(normalizeBrowserNavigationUri(bad), '', `normalizeBrowserNavigationUri must reject ${JSON.stringify(bad)}`);
  }

  // Legitimate URLs preserved
  assert.equal(normalizeBrowserNavigationUri('http://127.0.0.1:60060/ops-report'), 'http://127.0.0.1:60060/ops-report');
  assert.equal(normalizeBrowserNavigationUri('https://Example.test:443/path?q=1#sec'), 'https://example.test/path?q=1#sec');
  assert.equal(normalizeBrowserUri('https://Example.test:443/path?q=1#sec'), 'https://example.test/path?q=1');
  assert.equal(normalizeBrowserNavigationUri('about:blank#one'), 'about:blank#one');
  assert.equal(normalizeBrowserNavigationUri('chrome://userchrome/content/egdesk-start.html'), 'chrome://userchrome/content/egdesk-start.html');
  assert.equal(normalizeBrowserNavigationUri('example.test/docs'), 'https://example.test/docs');

  // Verify navigateBrowser & loadBrowserUri fail closed without touching xulBrowser, history, or loading state
  const historySource = sliceBetween(surfaceJs, '    const readNativeHistoryFlags = () => {', '    const readBrowserTitle = () => {');
  const syncSource = sliceBetween(surfaceJs, '    const syncBrowserStateFromBrowser = (options = {}) => {', '    const loadBrowserUri = (url) => {');
  const navSource = sliceBetween(surfaceJs, '    const loadBrowserUri = (url) => {', '    const reloadBrowser = () => {');

  const VALID = 'http://127.0.0.1:60060/ops-report';
  const srcSets = [];
  const xulBrowser = {
    localName: 'browser',
    currentURI: { spec: VALID },
    getAttribute: () => VALID,
    removeAttribute: () => {},
    setAttribute(k, v) { if (k === 'src') srcSets.push(v); },
    get src() { return VALID; },
    set src(v) { srcSets.push(v); },
  };
  const browserState = {
    uri: VALID,
    title: '카나리 관측 리포트',
    security: 'insecure',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    homeUrl: VALID,
    history: [VALID],
    historyIndex: 0,
  };
  const urlInput = { value: VALID };

  const controls = new Function(
    'xulBrowser', 'browserState', 'card', 'urlInput', 'agentProjection', 'TAG', 'console',
    'window', 'normalizeBrowserNavigationUri', 'browserSecurityKind', 'browserDisplayHost', 'browserVisibleAddress',
    'bindCardSourceRef', 'sourceForBrowser', 'setBrowserLoading', 'markAgendaDirty', 'syncBrowserChrome',
    'getBrowserStateSnapshot', 'reportBrowserLocation', 'readArrivedBrowserUri', 'readBrowserTitle',
    'browserIdentity', 'browserIdentityUsable', 'browserIdentityModule', 'boardNotice',
    `let agentNavigationGuard = null;\n${historySource}\n${syncSource}\n${navSource}\n` +
    'return { navigate: navigateBrowser, loadBrowserUri };',
  )(
    xulBrowser, browserState, { id: 'br-sec', dataset: {} }, urlInput, { invalidate() {} }, '[w8]', console,
    { setTimeout: () => 0 },
    normalizeBrowserNavigationUri, () => 'insecure', (u) => String(u), (u) => String(u || ''),
    () => {}, () => ({}), (l) => { browserState.loading = !!l; }, () => {}, () => {},
    () => ({ ...browserState }), () => {}, () => VALID, () => browserState.title,
    null, () => true, () => ({}), () => {},
  );

  for (const attack of ['javascript:void(0)', 'http://127.0.0.1:99999/broken-port', 'data:text/html,x', 'file:///etc/passwd', 'about:config']) {
    urlInput.value = attack;
    const res = controls.navigate(attack);
    assert.equal(res, null, `navigateBrowser rejects ${attack}`);
    assert.equal(controls.loadBrowserUri(attack), false, `loadBrowserUri rejects ${attack}`);
    assert.equal(srcSets.length, 0, `xulBrowser src untouched for ${attack}`);
    assert.equal(browserState.uri, VALID, `previous valid URI retained after ${attack}`);
    assert.equal(browserState.title, '카나리 관측 리포트', `previous title retained after ${attack}`);
    assert.equal(browserState.loading, false, `loading stays false after ${attack}`);
    assert.deepEqual(browserState.history, [VALID], `history untouched after ${attack}`);
    assert.equal(urlInput.value, VALID, `address bar restored to previous valid URL after ${attack}`);
  }
});

// ---------------------------------------------------------------------------
// 5. W8-D6: Narrow 320-360px card Layer-2 board chip uses compact pill fallback
// ---------------------------------------------------------------------------
test('W8-D6: EGDeskCardChromeLayer marks <380px cards with data-chrome-board-compact="1" and VISQAFIX styles compact chip without half-letter slicing', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_BOARD_COMPACT_WIDTH_PX, 380, 'board compact threshold constant exported');
  assert.match(chromeLayerSrc, /data-chrome-board-compact/, 'chrome layer writes data-chrome-board-compact attribute');

  const visqaRules = getVisqaRules();
  const wideBoardRule = visqaRules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-card-chrome-item[data-chrome-board-compact="0"] > .egd-card-chrome-bar > .egd-desk-window-board'));
  assert.ok(wideBoardRule, 'wide >=380px board label enforces minimum readable width');
  const wideDecls = Object.fromEntries(wideBoardRule.declarations);
  assert.ok(parseFloat(wideDecls['min-width']) >= 48, `wide board label min-width (${wideDecls['min-width']}) prevents single-letter clipping`);

  const narrowHideRule = visqaRules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-card-chrome-item[data-chrome-board-compact="1"] > .egd-card-chrome-bar > .egd-desk-window-board'));
  assert.ok(narrowHideRule, 'narrow <380px cards hide truncated text board label cleanly');
  assert.equal(Object.fromEntries(narrowHideRule.declarations).display, 'none');

  const narrowPillRule = visqaRules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-card-chrome-item[data-chrome-board-compact="1"] > .egd-card-chrome-bar > .egd-desk-window-board-menu[data-owned="owned"]'));
  assert.ok(narrowPillRule, 'narrow <380px owned cards render compact board-chip pill instead of bare chevron');
});

// ---------------------------------------------------------------------------
// 6. W8-D7: Floating quickbar has 0 px² overlap with active card's own chrome bar
// ---------------------------------------------------------------------------
test('W8-D7: computeQuickbarPlacement checks active card own Layer-2 chrome bar so quickbar achieves 0 px² overlap with ANY chrome bar', () => {
  // Exact Wave 8 Shot 05 geometry: active Browser card top=96 (own chrome bar y=64..96), Chat neighbor chrome bar below y=558..590
  const b1Rect = { left: 90, top: 96, width: 540, height: 450, right: 630, bottom: 546 };
  const ownChromeBar = { left: 90, top: 64, width: 540, height: 32, right: 630, bottom: 96 };
  const chatNeighborChromeBar = { left: 90, top: 558, width: 540, height: 32, right: 630, bottom: 590 };

  const placed05 = CardChromeOverlays.computeQuickbarPlacement(b1Rect, {
    viewportWidth: 1280,
    viewportHeight: 720,
    hasChromeBar: true,
    chromeBarHeight: 32,
    barWidth: 212,
    barHeight: 36,
    neighborBoxes: [chatNeighborChromeBar],
    allowHideOnNeighborCollision: true,
  });
  assert.equal(placed05, null, 'Shot 05: quickbar suppresses instead of sitting on top of active card own Layer-2 chrome bar (64..96)');

  // Isolated tall card near top (no neighbors, Dock blocks below): pinned-top must clear own chrome bar (0 px² overlap)!
  const tallCard = { left: 490, top: 64, width: 300, height: 560, right: 790, bottom: 624 };
  const tallOwnBar = { left: 490, top: 32, width: 300, height: 32, right: 790, bottom: 64 };
  const dockRect = { left: 468, top: 660, width: 344, height: 48, right: 812, bottom: 708 };
  const placedTall = CardChromeOverlays.computeQuickbarPlacement(tallCard, {
    viewportWidth: 1280,
    viewportHeight: 720,
    hasChromeBar: true,
    chromeBarHeight: 32,
    barWidth: 212,
    barHeight: 36,
    dockRect,
  });
  assert.ok(placedTall, 'isolated tall card keeps quickbar visible');
  assert.equal(placedTall.placement, 'pinned-top');
  const qbTallRect = { left: placedTall.left, top: placedTall.top, right: placedTall.left + 212, bottom: placedTall.top + 36 };
  assert.equal(rectOverlapArea(qbTallRect, tallOwnBar), 0, 'pinned-top quickbar has 0 px² overlap with own Layer-2 chrome bar');

  // Card near top with empty space below: flips cleanly below with 0 px² overlap with own chrome bar
  const clearBelow = CardChromeOverlays.computeQuickbarPlacement(
    { left: 90, top: 96, width: 540, height: 300, right: 630, bottom: 396 },
    { viewportWidth: 1280, viewportHeight: 720, hasChromeBar: true, chromeBarHeight: 32, barWidth: 212, barHeight: 36 },
  );
  assert.equal(clearBelow?.placement, 'below');
  assert.equal(rectOverlapArea({ left: clearBelow.left, top: clearBelow.top, right: clearBelow.left + 212, bottom: clearBelow.top + 36 }, ownChromeBar), 0);
});

// ---------------------------------------------------------------------------
// 7. MID11-PIN1: startResizeForCard guards syncSeq when eval'd standalone
// ---------------------------------------------------------------------------
test('MID11-PIN1: startResizeForCard executes cleanly without ReferenceError when syncSeq is not in scope', () => {
  const helperSrc = sliceBetween(chromeLayerSrc, '  const armChromeCancel = (card, ev) => {', '\n  const startDragForCard = (card, ev) => {');
  const resizeSrc = sliceBetween(chromeLayerSrc, '  const startResizeForCard = (card, edges, ev) => {', '\n  const buildEntry = (card, kind) => {');
  const endOpSrc = sliceBetween(chromeLayerSrc, '  const endActivePointerOp = (commit = true) => {', '\n  const onWindowMouseMove = (ev) => {');

  const api = new Function(`
    let activeDrag = null; let activeResize = null; let dragRectSession = null;
    const enabled = true; const state = {};
    const win = { getComputedStyle: () => ({ minWidth: '320px', minHeight: '250px' }) };
    const focusCard = () => {}; const startPanDrag = () => {};
    const parseNum = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
    const measureResizeStartCssSize = () => ({ width: 400, height: 300 });
    const measureResizeStartCssOrigin = () => ({ left: 10, top: 20 });
    const markAgendaDirty = () => {}; const scheduleSync = () => {};
    ${helperSrc}
    ${resizeSrc}
    ${endOpSrc}
    return { startResizeForCard, get activeResize() { return activeResize; } };
  `)();

  const card = { id: 'c1', isConnected: true, classList: { contains: () => false }, style: {}, _egdCancelDrag: () => {} };
  api.startResizeForCard(card, { right: true }, { button: 0, clientX: 5, clientY: 5, preventDefault() {}, stopPropagation() {} });
  assert.equal(api.activeResize.startSyncSeq, 0, 'startSyncSeq defaults safely to 0 when syncSeq is absent');
});

// ---------------------------------------------------------------------------
// 8. MID11-PIN2: boardNotice preserves verbatim close marker AND cleans listeners
// ---------------------------------------------------------------------------
test('MID11-PIN2: boardNotice preserves exact interaction-wording close marker AND removes mousemove/timer on close', () => {
  const marker = "'aria-label': '안내 닫기', onclick: () => notice.remove()";
  assert.equal(surfaceJs.split(marker).length - 1, 1, 'verbatim interaction-wording marker exists once');

  const noticesSrc = sliceBetween(surfaceJs, '  function boardDoneNotice(message) {', '  function activeBoardProjection() {');
  const winListeners = [];
  const timers = new Map();
  let tid = 1;
  const win = {
    addEventListener(type, fn, cap) { winListeners.push({ type, fn, cap: Boolean(cap) }); },
    removeEventListener(type, fn, cap) {
      const i = winListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === Boolean(cap));
      if (i >= 0) winListeners.splice(i, 1);
    },
  };
  const byId = new Map();
  const makeNode = (tag) => {
    const n = {
      tagName: tag.toUpperCase(),
      id: '',
      isConnected: false,
      children: [],
      get firstChild() { return this.children[0] || null; },
      parentNode: null,
      setAttribute(k, v) { if (k === 'id') this.id = String(v); },
      appendChild(c) { c.parentNode = this; c.isConnected = true; this.children.push(c); return c; },
      replaceChildren(...items) {
        this.children = [];
        for (const it of items) { it.parentNode = this; it.isConnected = this.isConnected; this.children.push(it); }
      },
      remove() {
        this.isConnected = false;
        if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
        this.parentNode = null;
      },
      contains: () => false,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 40 }),
    };
    return n;
  };
  const root = makeNode('html');
  root.isConnected = true;
  const doc = {
    defaultView: win,
    documentElement: root,
    activeElement: null,
    getElementById: (id) => { const n = byId.get(id); return n && n.isConnected ? n : null; },
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
  };
  const elFactory = (tag, attrs = {}) => {
    const n = makeNode(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'onclick') n.onclick = v;
      else n.setAttribute(k, v);
    }
    if (n.id) byId.set(n.id, n);
    return n;
  };

  const { boardDoneNotice } = new Function(
    'window', 'document', 'el', 'deskIcon', 'ErrorText', 'setTimeout', 'clearTimeout',
    `${noticesSrc}\nreturn { boardDoneNotice, boardNotice };`,
  )(
    win, doc, elFactory, () => makeNode('svg'), { extractErrorText: (m) => String(m || '') },
    (fn) => { const id = tid++; timers.set(id, fn); return id; },
    (id) => { timers.delete(id); },
  );

  boardDoneNotice('저장했습니다.');
  assert.equal(winListeners.filter((r) => r.type === 'mousemove').length, 1);
  assert.equal(timers.size, 1);

  const notice = doc.getElementById('egd-board-notice');
  const closeBtn = notice.children.find((c) => c.tagName === 'BUTTON');
  assert.ok(closeBtn, 'close button mounted');
  closeBtn.onclick();
  assert.equal(winListeners.filter((r) => r.type === 'mousemove').length, 0, 'close button cleans mousemove listener via wrapped notice.remove()');
  assert.equal(timers.size, 0, 'close button clears auto-dismiss timer via wrapped notice.remove()');
});
