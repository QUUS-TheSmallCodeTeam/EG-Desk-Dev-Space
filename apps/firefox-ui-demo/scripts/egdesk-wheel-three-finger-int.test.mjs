// 임시 이름 (레인 WHEELINT, 2026-12-15): 입력 종류 휠(레인 WHEELDEV: env EGDESK_WHEEL_BY_INPUT / pref egdesk.wheelByInput)과
// 트랙패드 3손가락 드래그(레인 WHEEL3F: env EGDESK_TRACKPAD_THREE_FINGER_SCROLL)를 합친 시험. 이 파일 이름과 새 식별자는 모두 임시 이름이다.
// 두 플래그 모두 기본 꺼짐. 실제 트랙패드 도우미·swiftc 빌드는 쓰지 않는다(3손가락은 브리지 프레임을 컨트롤러에 직접 넣는 시뮬레이션).
//
// 1) 두 플래그 모두 켬: 3손가락 대상은 줄 휠과 같은 함수(EGDeskWheelByInput.pickWheelScrollTarget)·같은 주입(cardOf)으로 고르고,
//    같은 대상·같은 방향이면 같은 요소를 스크롤한다(예외는 3손가락에 '스스로 스크롤' 경로가 없는 Browser 페이지·Terminal 프레임과 범위 밖).
// 2) 음성 대조(기준 코드 조각을 이 파일 안에 둠, git show 를 쓰지 않음): 3손가락만 켬 = 이 레인 전 WHEEL3F 연결과 같은 결과,
//    줄 휠만 켬·둘 다 끔 = 이 레인 전 decideWheelByInput 과 같은 결과(입력 종류 × 대상 × 모드 × 활성 카드 전부).
// 3) 4조합 × (2손가락=PIXEL 휠 / 3손가락 / 마우스 휠=LINE) × (채팅 / Browser / 빈 캔버스) 표.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as Rail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as W from '../overlay/resources/EGDeskWheelByInput.sys.mjs';
import * as T3 from '../overlay/resources/EGDeskTrackpadThreeFinger.sys.mjs';

const src = M.surfaceSource();
const core = M.cutWheelCore(src);
function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, 'marker not found: ' + startMarker);
  const end = text.indexOf(endMarker, start);
  assert.ok(end > start, 'marker not found: ' + endMarker);
  return text.slice(start, end);
}
const flagRegion = sliceBetween(src, "const WHEEL_BY_INPUT_PREF = 'egdesk.wheelByInput';", "  try {\n    if (typeof window !== 'undefined' && typeof window?.addEventListener === 'function') {\n      window.addEventListener('wheel', recordWheelInputMode");
const modBlock = 'let wheelByInputModule = null;\n' + M.cutBlock(src, 'function wheelByInputMod() {').text;
const decideRegion = sliceBetween(src, 'const wheelByInputPassed = new WeakSet();', '    // WHEELDEV-ROUTER-END');
const threeRegion = sliceBetween(src, '  let trackpadThreeFingerModule = null;', '  function ensureCardScrollActor() {');

// ---------------------------------------------------------------- 기준 코드 조각 (이 레인 전, 음성 대조용)
// BASE_DECIDE: WHEELDEV 병합본(int ef3509e4)의 decideWheelByInput 그대로. BASE_THREE: wheel3f.patch 의 uc.js 연결(syncTrackpadThreeFingerCap) 그대로.
const BASE_DECIDE = String.raw`    const decideWheelByInput = (ev) => { // 임시 이름
      if (!ev || ev.ctrlKey || ev.metaKey) return null; // 1. Ctrl/⌘(핀치 포함) = 지금 줌·팬 경로 그대로
      if (state.cardFullscreen?.cardId) return null; // 5. 집중 보기·최대화·두 칸 = 지금 그대로
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || typeof target.closest !== 'function' || !target.closest('#egd-canvas-viewport')) return null;
      if (target.closest('.egd-side-dock-stack-item') || shouldAllowHudScroll(target)) return null; // 사이드 독 스택·HUD 패널 = 지금 그대로
      const layerModule = typeof cardChromeLayerModule !== 'undefined' ? cardChromeLayerModule : null;
      const cardOf = (node) => node?.closest?.('.egd-canvas-card') || layerModule?.resolveCardFromChromeTarget?.(node, document)?.card || null;
      const hoveredCard = cardOf(target);
      if (hoveredCard && typeof isCardInFocusOrSideDock === 'function' && isCardInFocusOrSideDock(hoveredCard)) return null; // 사이드 독 카드 = 지금 그대로
      const mode = typeof wheelInputModeOf === 'function' ? wheelInputModeOf(ev) : (Number(ev.deltaMode) || 0);
      if (mode !== 1 && mode !== 2) {
        // 2. 정밀(PIXEL) 휠: 데스크 어디서나 캔버스 이동(빈 캔버스·카드 본문·크롬 바·레일·Browser/Terminal 카드). 페이지 잠금은 그대로.
        wheelSession.owner = 'canvas';
        wheelSession.entityId = null;
        wheelSession.lastTs = performance.now();
        panCanvasByWheel(ev);
        return 'consume';
      }
      // 3. 줄(LINE)·쪽(PAGE) 휠: 요소 스크롤만, 캔버스는 안 움직인다. 고를 것이 없으면 아무것도 안 함.
      const Mod = typeof wheelByInputMod === 'function' ? wheelByInputMod() : null;
      if (typeof Mod?.pickWheelScrollTarget !== 'function') return 'consume';
      const { axis, raw } = Mod.wheelScrollAxis(ev);
      if (!raw) return 'consume';
      if (!wheelByInputRailModule) {
        try { wheelByInputRailModule = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskCardScrollRail.sys.mjs'); } catch {}
      }
      const active = state.activeEntityId ? document.getElementById(state.activeEntityId) : null;
      const pick = Mod.pickWheelScrollTarget({ target, axis, sign: raw > 0 ? 1 : -1, activeCard: active && active.isConnected !== false ? active : null }, {
        cardOf,
        isTerminalFrame: (node, card) => !!node && (card?._termBrowser === node || (node.localName === 'iframe' && !!card?.contains?.(node))),
        getComputedStyle: typeof window !== 'undefined' && typeof window?.getComputedStyle === 'function' ? window.getComputedStyle.bind(window) : null,
        findPrimaryScrollableElement: wheelByInputRailModule?.findPrimaryScrollableElement || null,
        terminalScroller: (card) => { try { return card?._termBrowser?.contentDocument?.querySelector?.('.xterm-viewport') || null; } catch { return null; } },
      });
      if (pick.kind === 'browser-native') { wheelByInputPassed.add(ev); return 'pass'; } // 3a. 페이지가 스스로(액터가 줄 휠을 막지 않음)
      if (pick.kind === 'terminal-native') return 'pass'; // 3a. xterm 이 스스로
      if (pick.kind === 'browser-actor') { // 3a/3b. 레일과 같은 액터 경로(EGDeskCardScroll:Scroll), 세로만
        if (!wheelByInputBrowserQueue && typeof Mod.createBrowserScrollQueue === 'function') {
          wheelByInputBrowserQueue = Mod.createBrowserScrollQueue((card, payload) => (typeof driveBrowserCardScroll === 'function' ? driveBrowserCardScroll(card, payload) : null));
        }
        wheelByInputBrowserQueue?.add(pick.card, Math.round(Mod.wheelDeltaPixels(raw, mode, 0) * Mod.BROWSER_SCROLL_SCALE));
        return 'consume';
      }
      if (pick.kind === 'element') Mod.applyElementScroll(pick.node, axis, Mod.wheelDeltaPixels(raw, mode, Mod.visibleSize(pick.node, axis))); // 3a/3b/3c
      return 'consume';
    };
`;
const BASE_THREE = String.raw`  let trackpadThreeFingerModule = null; // 임시 이름
  let trackpadThreeFingerPostedAt = 0; // 임시 이름
  function syncTrackpadThreeFingerCap(on) { // 임시 이름
    if (!on) { try { state.trackpadThreeFinger?.dispose?.(); } catch {} state.trackpadThreeFinger = null; return; }
    if (!state.trackpadThreeFinger) {
      try { trackpadThreeFingerModule ||= ChromeUtils.importESModule('chrome://userchrome/content/EGDeskTrackpadThreeFinger.sys.mjs'); } catch { return; }
      if (!chromeBarWheelRailModule) { try { chromeBarWheelRailModule = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskCardScrollRail.sys.mjs'); } catch {} }
      const layerModule = typeof cardChromeLayerModule !== 'undefined' ? cardChromeLayerModule : null;
      state.trackpadThreeFinger = trackpadThreeFingerModule.createThreeFingerScrollController({
        win: window, doc: document,
        isDeskMode: () => !state.cardFullscreen?.cardId,
        getActiveCard: () => (state.activeEntityId ? document.getElementById(state.activeEntityId) : null),
        driveBrowserScroll: (card, payload) => driveBrowserCardScroll(card, payload),
        findPrimaryScrollableElement: chromeBarWheelRailModule?.findPrimaryScrollableElement || null,
        cardFromElement: (el) => layerModule?.resolveCardFromChromeTarget?.(el, document)?.card || el?.closest?.('.egd-canvas-card') || null,
      });
    }
    if (Date.now() - trackpadThreeFingerPostedAt < 30000) return; // 브리지가 다시 뜨면 다음 상태 동기화에서 다시 알린다(30초에 한 번)
    trackpadThreeFingerPostedAt = Date.now();
    try {
      fetch(bridgeUrl('http://127.0.0.1:39218/v1/trackpad-three-finger/window'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: globalThis.Services?.appinfo?.processID ?? null }) })
        .then(r => r.json()).then(j => console.info(TAG, 'trackpad three-finger helper', j?.state || j?.reason || j?.status)).catch(() => {});
    } catch {}
  }
`;
const WHEELINT_BLOCK_START = '    // WHEELINT (임시 이름, 레인 WHEELINT';
const baseDecideRegion = (() => {
  const cut = decideRegion.indexOf(WHEELINT_BLOCK_START);
  assert.ok(cut > 0, 'the WHEELINT block sits inside the WHEELDEV router region');
  return decideRegion.slice(0, cut) + BASE_DECIDE;
})();

// ---------------------------------------------------------------- 스크롤 크기가 있는 가짜 DOM (egdesk-wheel-by-input.test.mjs 의 데스크를 옮겨 오고 3손가락용 nodeType·parentElement·scrollBy 를 더함)
class SEl extends M.FakeEl {
  constructor(tag = 'div', opts = {}) {
    super(tag, opts);
    this.nodeType = 1;
    this.scrollTop = 0; this.scrollLeft = 0;
    this.scrollHeight = 0; this.clientHeight = 0; this.scrollWidth = 0; this.clientWidth = 0;
    this.style = {};
  }
  get parentNode() { return this.parent; }
  get parentElement() { return this.parent; }
  scrollBy({ left = 0, top = 0 } = {}) {
    const clamp = (v, max) => Math.max(0, Math.min(Math.max(0, max), v));
    this.scrollLeft = clamp(this.scrollLeft + (Number(left) || 0), this.scrollWidth - this.clientWidth);
    this.scrollTop = clamp(this.scrollTop + (Number(top) || 0), this.scrollHeight - this.clientHeight);
  }
  matches(sel) {
    return sel.split(',').some((raw) => {
      const part = raw.trim();
      const compound = /^([a-z][\w-]*)?((?:\.[\w-]+){1,})$/.exec(part);
      if (compound && (compound[1] || compound[2].split('.').length > 2)) {
        if (compound[1] && this.localName !== compound[1]) return false;
        return compound[2].split('.').filter(Boolean).every(c => this.classList.contains(c));
      }
      return super.matches(part);
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const k of n.children) { if (sel === '*' || k.matches(sel)) out.push(k); walk(k); } };
    walk(this);
    return out;
  }
}
const scroller = (tag, classes, { h = 200, sh = 800, w = 300, sw = 300, top = 0, left = 0, ox = 'hidden', oy = 'auto' } = {}) => {
  const n = new SEl(tag, { classes });
  Object.assign(n, { clientHeight: h, scrollHeight: sh, clientWidth: w, scrollWidth: sw, scrollTop: top, scrollLeft: left });
  n.style = { overflowX: ox, overflowY: oy };
  return n;
};
const fakeStyle = (n) => ({ display: n?._hidden ? 'none' : 'block', visibility: 'visible', overflowY: n?.style?.overflowY || 'visible', overflowX: n?.style?.overflowX || 'visible' });

function buildDesk({ mode = 'desk', activeId = 'chat', leased = false } = {}) {
  const viewport = new SEl('div', { id: 'egd-canvas-viewport' });
  const layer = new SEl('div', { id: 'egd-canvas-layer' });
  viewport.append(layer);
  const mk = (id, cls) => { const root = new SEl('div', { id, classes: ['egd-canvas-card', 'egd-desk-window', cls] }); root.isConnected = true; return root; };
  const chat = mk('chat', 'egd-chat-card');
  const chatHeader = new SEl('div', { classes: ['egd-card-header'] });
  const chatBody = new SEl('div', { classes: ['egd-chat-card-body'] });
  const messages = scroller('div', ['egd-codex-messages'], { h: 300, sh: 1200, top: 100 });
  const code = scroller('pre', ['egd-code'], { h: 80, sh: 80, w: 200, sw: 900, ox: 'auto', oy: 'hidden', left: 100 });
  const codeSpan = new SEl('span', { classes: ['tok'] });
  code.append(codeSpan); messages.append(code); chatBody.append(messages); chat.append(chatHeader, chatBody);
  const memo = mk('memo', 'egd-memo-card');
  const memoHeader = new SEl('div', { classes: ['egd-card-header'] });
  const memoBody = new SEl('div', { classes: ['egd-card-body'] });
  const textarea = scroller('textarea', ['egd-memo-textarea'], { h: 120, sh: 600, oy: 'visible', top: 100 });
  memoBody.append(textarea); memo.append(memoHeader, memoBody);
  const browser = mk('web', 'egd-browser-card');
  const webHeader = new SEl('div', { classes: ['egd-card-header'] });
  const webBody = new SEl('div', { classes: ['egd-card-body'] });
  const wrap = new SEl('div', { classes: ['egd-card-wrap'] });
  const page = new SEl('browser');
  const shield = new SEl('div', { classes: ['egd-card-body-capture'], hidden: activeId === 'web' });
  wrap.append(page); webBody.append(wrap, shield); browser.append(webHeader, webBody);
  if (leased) browser.dataset.egdCardLease = 'agent';
  const term = mk('term', 'egd-terminal-card');
  const termBody = new SEl('div', { classes: ['egd-card-body'] });
  const frame = new SEl('iframe');
  const xterm = scroller('div', ['xterm-viewport'], { h: 240, sh: 2400, oy: 'scroll', top: 100 });
  frame.contentDocument = { querySelector: sel => (sel === '.xterm-viewport' ? xterm : null) };
  term._termBrowser = frame;
  termBody.append(frame); term.append(termBody);
  layer.append(chat, memo, browser, term);
  const chromeHost = new SEl('div', { id: 'egd-card-chrome-layer', classes: ['egd-card-chrome-layer'] });
  const item = new SEl('div', { classes: ['egd-card-chrome-item'], dataset: { cardId: 'chat' } });
  const bar = new SEl('div', { classes: ['egd-card-chrome-bar'], attrs: { role: 'toolbar' } });
  const barTitle = new SEl('div', { classes: ['egd-card-chrome-title'], dataset: { chromeDrag: '1' } });
  bar.append(barTitle); item.append(bar); chromeHost.append(item);
  const rail = new SEl('div', { id: 'egd-card-scroll-rail', classes: ['egd-card-scroll-rail'] });
  const railThumb = new SEl('div', { classes: ['egd-card-scroll-rail-thumb'] });
  rail.append(railThumb);
  viewport.append(chromeHost, rail);
  const zoomIndicator = new SEl('div', { id: 'egd-zoom-indicator' });
  viewport.append(zoomIndicator);
  const hud = scroller('div', [], { h: 100, sh: 400, top: 100 }); hud.id = 'egd-hud';
  const dockCard = mk('dock', 'egd-memo-card');
  const dockBody = new SEl('div', { classes: ['egd-card-body'] });
  const dockScroll = scroller('div', ['egd-memo-body'], { h: 100, sh: 500, top: 100 });
  dockBody.append(dockScroll); dockCard.append(dockBody);
  dockCard.classList.add('egd-side-dock-card');
  const stackItem = new SEl('section', { classes: ['egd-side-dock-stack-item'], dataset: { stackId: 'dock' } });
  stackItem.append(dockCard);
  viewport.append(stackItem);
  const cards = [chat, memo, browser, term, dockCard];
  let cardFullscreen = null;
  if (mode === 'focus') { chat.classList.add('egd-card-fullscreen'); cardFullscreen = { cardId: 'chat', mode: 'focus', split: null }; }
  if (mode === 'split-primary') { chat.classList.add('egd-card-fullscreen'); cardFullscreen = { cardId: 'chat', mode: 'focus', split: { cardId: 'memo' } }; memo.classList.add('egd-card-focus-split-secondary'); }
  if (mode === 'side-dock') chat.classList.add('egd-side-dock-card');
  return {
    viewport, layer, chat, chatHeader, messages, code, codeSpan, memo, memoHeader, textarea, browser, webHeader, page, shield,
    term, frame, xterm, barTitle, railThumb, zoomIndicator, hud, dockCard, dockScroll, cards,
    state: { activeEntityId: activeId, cardFullscreen },
  };
}
// 포인터 좌표 → 요소 (elementFromPoint 대신)
const TARGETS = {
  'empty canvas': d => d.layer,
  'chat code token': d => d.codeSpan,
  'chat messages': d => d.messages,
  'chat header': d => d.chatHeader,
  'chat chrome bar': d => d.barTitle,
  'memo textarea': d => d.textarea,
  'memo header': d => d.memoHeader,
  'rail': d => d.railThumb,
  'browser page': d => d.page,
  'browser shield': d => d.shield,
  'browser header': d => d.webHeader,
  'terminal frame': d => d.frame,
  'zoom indicator (HUD in viewport)': d => d.zoomIndicator,
  'HUD outside viewport': d => d.hud,
  'side dock card': d => d.dockScroll,
};
const TARGET_NAMES = Object.keys(TARGETS);
const pointOf = name => ({ x: TARGET_NAMES.indexOf(name) + 1, y: 7 });

// 지금 소스(또는 기준 조각)의 WHEELDEV 조각 + 문서 라우터 + WHEEL3F 연결을 가짜 DOM 위에서 한 환경으로 돌린다.
function makeHarness(desk, { wheelPref = '', decide = decideRegion, three = threeRegion, spy = null } = {}) {
  const calls = { pan: 0, zoom: 0, drive: [], imports: [], fetches: [] };
  const byId = new Map(desk.cards.map(c => [c.id, c]));
  let clock = 0;
  const prefs = { 'egdesk.wheelByInput': wheelPref, 'egdesk.deskWheelUnified': '', 'egdesk.sideDockWheel': '' };
  const Wmod = spy ? { ...W, pickWheelScrollTarget: (...a) => { spy.push(a); return W.pickWheelScrollTarget(...a); } } : W;
  const win = { getComputedStyle: fakeStyle, listeners: {}, addEventListener(t, f) { this.listeners[t] = f; }, removeEventListener(t) { delete this.listeners[t]; } };
  const doc = {
    getElementById: id => byId.get(id) || null,
    elementFromPoint: (x) => { const name = TARGET_NAMES[x - 1]; return name ? TARGETS[name](desk) : null; },
  };
  const env = {
    state: Object.assign({ humCard() {} }, desk.state),
    document: doc, Element: M.FakeEl, window: win,
    performance: { now: () => (clock += 5000) },
    readSurfacePref: key => prefs[key] ?? '',
    servicesRef: () => ({ prefs: { getStringPref: (key, fallback) => prefs[key] ?? fallback } }),
    WHEEL_SESSION_IDLE_MS: core.idleMs,
    panCanvasByWheel: () => { calls.pan++; },
    zoomCanvasByWheel: () => { calls.zoom++; },
    cardChromeLayerOn: () => true,
    cardChromeLayerModule: ChromeLayer,
    chromeBarWheelRailModule: null,
    ChromeUtils: { importESModule: (uri) => { calls.imports.push(uri.split('/').pop()); return uri.endsWith('EGDeskWheelByInput.sys.mjs') ? Wmod : uri.endsWith('EGDeskCardScrollRail.sys.mjs') ? Rail : uri.endsWith('EGDeskTrackpadThreeFinger.sys.mjs') ? T3 : {}; } },
    driveBrowserCardScroll: (card, payload) => { calls.drive.push({ cardId: card.id, ...payload }); return Promise.resolve({}); },
    fetch: (url) => { calls.fetches.push(url); return Promise.resolve({ json: () => ({ state: 'running' }) }); },
    bridgeUrl: u => u, TAG: '[wheelint-test]', console: { info() {}, warn() {} },
  };
  const pieces = [core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane, core.guard, core.allowActive, core.allowHud,
    core.session, core.reset, core.resolveOwner, flagRegion, modBlock, decide, core.router, three,
    'return { routeCanvasWheel, wheelByInputOn, syncTrackpadThreeFingerCap };'];
  const api = M.compileInEnv('', pieces.join('\n'), env);
  return { ...api, calls, env, win, desk };
}

let evSeq = 0;
function wheel(target, { kind = 'pixel', dy = 3, dx = 0, shift = false, ctrl = false, meta = false } = {}) {
  const deltaMode = kind === 'line' ? 1 : kind === 'page' ? 2 : 0;
  const pixel = kind === 'pixel';
  const ev = {
    seq: ++evSeq, target, deltaMode, deltaX: pixel ? dx * 40 : dx, deltaY: pixel ? dy * 40 : dy, shiftKey: shift, ctrlKey: ctrl, metaKey: meta, altKey: false,
    clientX: 10, clientY: 10, cancelable: true,
    preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { ev.stopped = true; },
  };
  return ev;
}
const NODES = d => [['messages', d.messages], ['code', d.code], ['textarea', d.textarea], ['xterm', d.xterm], ['dock', d.dockScroll], ['hud', d.hud]];
function snap(d) { return new Map(NODES(d).map(([name, n]) => [name, { top: n.scrollTop, left: n.scrollLeft }])); }
function diff(h, before, calls0) {
  const d = h.desk;
  if (h.calls.zoom > calls0.zoom) return 'zoom';
  if (h.calls.pan > calls0.pan) return 'pan';
  if (h.calls.drive.length > calls0.drive) return 'drive:' + Math.sign(h.calls.drive.at(-1).value);
  for (const [name, n] of NODES(d)) {
    const b = before.get(name);
    if (n.scrollTop !== b.top) return 'scroll:' + name + ':y:' + Math.sign(n.scrollTop - b.top);
    if (n.scrollLeft !== b.left) return 'scroll:' + name + ':x:' + Math.sign(n.scrollLeft - b.left);
  }
  return null;
}
// 휠 한 번의 결과: 'pan' | 'zoom' | 'drive:<부호>' | 'scroll:<요소>:<축>:<부호>' | 'pass' | 'native' | 'swallowed'
function wheelOutcome(h, ev) {
  const before = snap(h.desk);
  const calls0 = { pan: h.calls.pan, zoom: h.calls.zoom, drive: h.calls.drive.length };
  const consumed = h.routeCanvasWheel(ev);
  const moved = diff(h, before, calls0);
  if (moved) return moved;
  if (!consumed) return h.env.state.wheelByInputPassed?.(ev) ? 'pass' : 'native';
  return 'swallowed';
}
// 3손가락 한 번(시뮬레이션 브리지 프레임): 결과 'drive:<부호>' | 'scroll:<요소>:<축>:<부호>' | 'none' | 'no-controller'
function threeOutcome(h, targetName, { dx = 0, dy = -20 } = {}) {
  const ctl = h.env.state.trackpadThreeFinger;
  if (!ctl) return 'no-controller';
  const before = snap(h.desk);
  const calls0 = { pan: h.calls.pan, zoom: h.calls.zoom, drive: h.calls.drive.length };
  if (targetName) { const p = pointOf(targetName); h.win.listeners.mousemove?.({ clientX: p.x, clientY: p.y }); }
  ctl.handleBridgeEvent({ type: T3.TRACKPAD_THREE_FINGER_EVENT, phase: 'start' });
  ctl.handleBridgeEvent({ type: T3.TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx, dy });
  ctl.handleBridgeEvent({ type: T3.TRACKPAD_THREE_FINGER_EVENT, phase: 'end' });
  return diff(h, before, calls0) || 'none';
}
function harnessFor(combo, deskOpts = {}, extra = {}) {
  const desk = buildDesk(deskOpts);
  const h = makeHarness(desk, { wheelPref: combo.wheel ? 'on' : '', ...extra });
  h.syncTrackpadThreeFingerCap(combo.three === true);
  return h;
}
const COMBOS = [
  { name: 'both off', wheel: false, three: false },
  { name: 'wheelByInput only', wheel: true, three: false },
  { name: 'three-finger only', wheel: false, three: true },
  { name: 'both on', wheel: true, three: true },
];
const MOVES = [['up-fingers (scroll down)', { dx: 0, dy: -20 }], ['down-fingers (scroll up)', { dx: 0, dy: 20 }], ['left-fingers (scroll right)', { dx: -20, dy: 0 }], ['diagonal x-major', { dx: -30, dy: -10 }]];

// ---------------------------------------------------------------- 1. 모듈: 3손가락 → 줄 휠 규칙 어댑터

test('1. module: pickThreeFingerTargetByWheelRule only finds the pointer element, picks the larger axis (ties vertical, like wheelScrollAxis) and its sign, and reshapes the wheel rule result', () => {
  const seen = [];
  const el = { id: 'under-pointer' };
  const doc = { elementFromPoint: (x, y) => (x === 5 && y === 6 ? el : null) };
  const node = { id: 'n' }, card = { id: 'c' };
  let answer = null;
  const pickDeskTarget = (target, axis, sign) => { seen.push([target?.id || null, axis, sign]); return answer; };
  const pick = (vector, pointer = { x: 5, y: 6 }) => T3.pickThreeFingerTargetByWheelRule({ doc, pointer, vector, pickDeskTarget });
  assert.equal(T3.pickThreeFingerTargetByWheelRule({ doc, pointer: { x: 5, y: 6 }, vector: { x: 0, y: 40 } }), null, 'no wheel rule -> nothing');
  assert.equal(pick({ x: 0, y: 0 }), null, 'zero vector -> nothing (the rule is not asked)');
  assert.deepEqual(seen, []);
  answer = { kind: 'element', node, card, hovered: true, nearest: true };
  assert.deepEqual(pick({ x: 0, y: 40 }), { kind: 'element', element: node, card, via: 'ancestor' });
  answer = { kind: 'element', node, card, hovered: false, nearest: false };
  assert.deepEqual(pick({ x: 0, y: -40 }), { kind: 'element', element: node, card, via: 'primary' });
  answer = { kind: 'browser-actor', card, hovered: true };
  assert.deepEqual(pick({ x: 50, y: 10 }), { kind: 'browser', card, via: 'pointer' });
  answer = { kind: 'browser-actor', card, hovered: false };
  assert.deepEqual(pick({ x: -30, y: 30 }, null), { kind: 'browser', card, via: 'active' });
  for (const kind of ['browser-native', 'terminal-native', 'none']) { answer = { kind, card, hovered: true }; assert.equal(pick({ x: 0, y: 40 }), null, kind); }
  answer = null; assert.equal(pick({ x: 0, y: 40 }), null);
  assert.deepEqual(seen.slice(0, 4), [['under-pointer', 'y', 1], ['under-pointer', 'y', -1], ['under-pointer', 'x', 1], [null, 'y', 1]]);
  // 이 어댑터에는 고르는 규칙(카드·조상·주 스크롤 상자·Browser·Terminal·사이드 독)이 없다
  const text = T3.pickThreeFingerTargetByWheelRule.toString();
  assert.doesNotMatch(text, /closest|egd-|findPrimaryScrollableElement|scrollHeight|overflow/);
});

// ---------------------------------------------------------------- 2. 두 플래그 모두 켬: 같은 함수, 같은 결과

test('2. both on: the three-finger pick and the line wheel pick go through the same EGDeskWheelByInput.pickWheelScrollTarget with the same injected card resolver', () => {
  const spy = [];
  const h = harnessFor({ wheel: true, three: true }, {}, { spy });
  assert.ok(h.env.state.trackpadThreeFinger, 'controller created');
  wheelOutcome(h, wheel(h.desk.codeSpan, { kind: 'line', dy: 3 }));
  threeOutcome(h, 'chat code token');
  assert.equal(spy.length, 2, 'one rule call for the line wheel, one for the three-finger move');
  assert.equal(spy[0][1].cardOf, spy[1][1].cardOf, 'same card resolver (one place)');
  assert.equal(spy[0][0].target, spy[1][0].target, 'same hovered element');
  assert.deepEqual([spy[0][0].axis, spy[0][0].sign], [spy[1][0].axis, spy[1][0].sign], 'same axis and direction');
  assert.equal(spy[0][1].findPrimaryScrollableElement, Rail.findPrimaryScrollableElement);
  assert.equal(spy[1][1].findPrimaryScrollableElement, Rail.findPrimaryScrollableElement);
  // 3손가락은 '스스로 스크롤' 경로가 없다는 것만 다르게 알린다
  assert.equal(spy[1][1].isBrowserPage(h.desk.page, h.desk.browser), false);
  assert.equal(spy[1][1].isTerminalFrame(h.desk.frame, h.desk.term), false);
  assert.equal('isBrowserPage' in spy[0][1], false, 'line wheel keeps the module default page test');
  assert.equal(spy[0][1].isTerminalFrame(h.desk.frame, h.desk.term), true);
});

test('2b. both on: for every target, mode, active card and direction the three-finger move scrolls what the line wheel scrolls; the only differences are the no-native-path targets and out-of-scope pointers', () => {
  const rows = [];
  const exceptions = new Map();
  for (const mode of ['desk', 'focus', 'split-primary', 'side-dock']) {
    for (const activeId of ['chat', 'memo', 'web', 'term', '']) {
      for (const name of TARGET_NAMES) {
        for (const [mname, move] of MOVES) {
          const hLine = harnessFor({ wheel: true, three: true }, { mode, activeId });
          const hThree = harnessFor({ wheel: true, three: true }, { mode, activeId });
          // 3손가락 이동량 → 같은 방향의 줄 휠(내용이 손가락을 따라감: 손가락 위 = 아래로 스크롤)
          const vx = -move.dx, vy = -move.dy;
          const xMajor = Math.abs(vx) > Math.abs(vy);
          const ev = wheel(TARGETS[name](hLine.desk), { kind: 'line', dx: xMajor ? Math.sign(vx) * 3 : 0, dy: xMajor ? 0 : Math.sign(vy) * 3 });
          const line = wheelOutcome(hLine, ev);
          const three = threeOutcome(hThree, name, move);
          if (line === three) continue;
          if (line === 'swallowed' && three === 'none') continue; // 둘 다 아무것도 안 움직임(줄 휠은 이벤트를 먹고, 3손가락은 먹을 이벤트가 없음)
          const key = mode + ' / ' + (activeId || 'none') + ' / ' + name + ' / ' + mname;
          exceptions.set(key, line + ' | ' + three);
          // 허용되는 차이 (보고서 B 절): (가) Browser 페이지 = 줄 휠은 페이지가 스스로(pass), 3손가락은 같은 카드 액터(세로만)
          if (name === 'browser page' && line === 'pass' && (three === 'drive:1' || three === 'drive:-1' || (xMajor && three === 'none'))) continue;
          // (나) Terminal 프레임 = 줄 휠은 xterm 이 스스로(pass), 3손가락은 같은 xterm 스크롤 상자
          if (name === 'terminal frame' && (line === 'pass' || line === 'native') && (three.startsWith('scroll:xterm:') || (xMajor && three === 'none'))) continue;
          // (다) 범위 밖(집중 보기·최대화·두 칸·사이드 독) = 줄 휠은 지금 규칙, 3손가락은 아무것도 안 함(WHEEL3F 와 같음)
          if ((mode === 'focus' || mode === 'split-primary' || name === 'side dock card' || (mode === 'side-dock' && name.startsWith('chat'))) && three === 'none') continue;
          // (라) 캔버스 밖·HUD = 줄 휠은 지금 규칙(그 패널이 스스로), 3손가락은 호버 대상 없음 → 활성 카드(빈 캔버스와 같은 결과)
          if (name === 'zoom indicator (HUD in viewport)' || name === 'HUD outside viewport') {
            const hEmpty = harnessFor({ wheel: true, three: true }, { mode, activeId });
            if (three === threeOutcome(hEmpty, 'empty canvas', move)) continue;
          }
          rows.push(key + ': line=' + line + ' three=' + three);
        }
      }
    }
  }
  assert.equal(rows.length, 0, rows.slice(0, 30).join('\n'));
  assert.ok(exceptions.size > 0, 'the matrix reaches the documented exception cells');
});

test('2c. both on: named cells (desk, chat active) — hovered element first, active card when nothing is hovered, agent lease and Side Dock untouched', () => {
  const cell = (name, deskOpts = {}, move = { dx: 0, dy: -20 }) => threeOutcome(harnessFor({ wheel: true, three: true }, deskOpts), name, move);
  assert.equal(cell('chat code token'), 'scroll:messages:y:1', 'code block cannot scroll down -> nearest ancestor that can (messages)');
  assert.equal(cell('chat code token', {}, { dx: 20, dy: 0 }), 'scroll:code:x:-1', 'sideways over the code block -> the code block');
  assert.equal(cell('chat chrome bar'), 'scroll:messages:y:1', 'screen-fixed chrome bar belongs to its card');
  assert.equal(cell('memo textarea', {}, { dx: 0, dy: 20 }), 'scroll:textarea:y:-1', 'hovered card that is not active');
  assert.equal(cell('browser page'), 'drive:1', 'Browser page -> rail actor path');
  assert.equal(cell('browser page', { leased: true }), 'none', 'agent-leased Browser card is not scrolled by a person');
  assert.equal(cell('terminal frame'), 'scroll:xterm:y:1', 'Terminal frame -> its xterm scroll box');
  assert.equal(cell('empty canvas'), 'scroll:messages:y:1', 'nothing hovered -> active card (chat)');
  assert.equal(cell('empty canvas', { activeId: 'web' }), 'drive:1', 'nothing hovered, active Browser -> actor');
  assert.equal(cell('empty canvas', { activeId: '' }), 'none', 'nothing hovered, no active card -> nothing');
  assert.equal(cell(null), 'scroll:messages:y:1', 'pointer never seen -> active card');
  assert.equal(cell('side dock card'), 'none');
  assert.equal(cell('chat code token', { mode: 'focus' }), 'none');
  assert.equal(cell('empty canvas', { mode: 'split-primary' }), 'none');
});

// ---------------------------------------------------------------- 3. 음성 대조: 한쪽만 켬·둘 다 끔 = 이 레인 전과 같음

test('3. three-finger only (wheelByInput off): the controller built by the current uc.js connection scrolls exactly what the pre-lane WHEEL3F connection (BASE_THREE) scrolls', () => {
  const rows = [];
  let cells = 0;
  for (const mode of ['desk', 'focus', 'split-primary', 'side-dock']) {
    for (const activeId of ['chat', 'memo', 'web', 'term', '']) {
      for (const leased of [false, true]) {
        for (const name of [...TARGET_NAMES, null]) {
          for (const [mname, move] of MOVES) {
            const cur = harnessFor({ wheel: false, three: true }, { mode, activeId, leased });
            const base = harnessFor({ wheel: false, three: true }, { mode, activeId, leased }, { three: BASE_THREE });
            const a = threeOutcome(cur, name, move), b = threeOutcome(base, name, move);
            cells++;
            if (a !== b) rows.push(mode + ' / ' + (activeId || 'none') + (leased ? ' / leased' : '') + ' / ' + name + ' / ' + mname + ': current=' + a + ' base=' + b);
          }
        }
      }
    }
  }
  assert.equal(rows.length, 0, rows.slice(0, 30).join('\n'));
  assert.ok(cells >= 1000, 'cells ' + cells);
  // 줄 휠·PIXEL 휠은 3손가락 플래그와 무관: 3손가락만 켬 = 둘 다 끔 (아래 3b 의 기준 조각 대조와 같은 행렬)
});

test('3b. wheelByInput only / both off / three-finger only: every wheel (pixel, line, page, shift, ctrl, meta) on every target x mode x active card equals the pre-lane decideWheelByInput (BASE_DECIDE)', () => {
  const KINDS = [['pixel', {}], ['line', {}], ['page', {}], ['line+shift', { shift: true }], ['pixel+shift', { shift: true }], ['line+ctrl', { ctrl: true }], ['pixel+ctrl', { ctrl: true }], ['line+meta', { meta: true }], ['pixel+meta', { meta: true }], ['line-up', { dy: -3 }], ['line-x', { dx: 3, dy: 0 }]];
  const rows = [];
  let cells = 0;
  for (const combo of COMBOS.filter(c => c.name !== 'both on')) {
    for (const mode of ['desk', 'focus', 'split-primary', 'side-dock']) {
      for (const activeId of ['chat', 'memo', 'web', 'term', '']) {
        for (const leased of [false, true]) {
          for (const name of TARGET_NAMES) {
            for (const [kname, opts] of KINDS) {
              const kind = kname.split(/[+-]/)[0];
              const cur = harnessFor(combo, { mode, activeId, leased });
              const base = harnessFor(combo, { mode, activeId, leased }, { decide: baseDecideRegion });
              const a = wheelOutcome(cur, wheel(TARGETS[name](cur.desk), { kind, ...opts }));
              const b = wheelOutcome(base, wheel(TARGETS[name](base.desk), { kind, ...opts }));
              cells++;
              if (a !== b) rows.push(combo.name + ' / ' + mode + ' / ' + (activeId || 'none') + (leased ? ' / leased' : '') + ' / ' + name + ' / ' + kname + ': current=' + a + ' base=' + b);
            }
          }
        }
      }
    }
  }
  assert.equal(rows.length, 0, rows.slice(0, 30).join('\n'));
  assert.ok(cells >= 3000, 'cells ' + cells);
});

test('3c. flag off paths: three-finger off imports nothing three-finger and posts nothing; wheelByInput off never asks the wheel rule for a three-finger move', () => {
  for (const combo of COMBOS) {
    const spy = [];
    const h = harnessFor(combo, {}, { spy });
    const hasThreeImport = h.calls.imports.includes('EGDeskTrackpadThreeFinger.sys.mjs');
    assert.equal(hasThreeImport, combo.three, combo.name + ': three-finger module import');
    assert.equal(h.calls.fetches.length, combo.three ? 1 : 0, combo.name + ': window post');
    if (combo.three) {
      threeOutcome(h, 'chat code token');
      assert.equal(spy.length, combo.wheel ? 1 : 0, combo.name + ': wheel rule asked by the three-finger move');
    } else {
      assert.equal(h.env.state.trackpadThreeFinger ?? null, null, combo.name + ': no controller');
    }
  }
});

// ---------------------------------------------------------------- 4. 4조합 표 (헤드리스 Gecko 측정 표와 같은 칸)

test('4. table: 4 flag combinations x (two-finger = pixel wheel, three-finger, mouse = line wheel) x (chat messages, Browser page, empty canvas with chat active)', () => {
  const PLACES = { chat: 'chat messages', browser: 'browser page', empty: 'empty canvas' };
  const got = {};
  for (const combo of COMBOS) {
    for (const [place, name] of Object.entries(PLACES)) {
      const h1 = harnessFor(combo); const two = wheelOutcome(h1, wheel(TARGETS[name](h1.desk), { kind: 'pixel', dy: 3 }));
      const h2 = harnessFor(combo); const three = threeOutcome(h2, name, { dx: 0, dy: -20 });
      const h3 = harnessFor(combo); const mouse = wheelOutcome(h3, wheel(TARGETS[name](h3.desk), { kind: 'line', dy: 3 }));
      got[combo.name + ' / ' + place] = [two, three, mouse].join(' | ');
    }
  }
  // 둘 다 끔·3손가락만 켬의 2손가락·마우스 칸은 이 레인 전 현행 규칙(통일 휠 기본: 채팅 위 = 요소, 빈 캔버스 = 캔버스, Browser = 카드 리스너 몫 → 문서 라우터는 native)
  const offTwo = { chat: got['both off / chat'].split(' | ')[0], browser: got['both off / browser'].split(' | ')[0], empty: got['both off / empty'].split(' | ')[0] };
  const offMouse = { chat: got['both off / chat'].split(' | ')[2], browser: got['both off / browser'].split(' | ')[2], empty: got['both off / empty'].split(' | ')[2] };
  const expected = {
    'both off / chat': offTwo.chat + ' | no-controller | ' + offMouse.chat,
    'both off / browser': offTwo.browser + ' | no-controller | ' + offMouse.browser,
    'both off / empty': offTwo.empty + ' | no-controller | ' + offMouse.empty,
    'wheelByInput only / chat': 'pan | no-controller | scroll:messages:y:1',
    'wheelByInput only / browser': 'pan | no-controller | pass',
    'wheelByInput only / empty': 'pan | no-controller | scroll:messages:y:1',
    'three-finger only / chat': offTwo.chat + ' | scroll:messages:y:1 | ' + offMouse.chat,
    'three-finger only / browser': offTwo.browser + ' | drive:1 | ' + offMouse.browser,
    'three-finger only / empty': offTwo.empty + ' | scroll:messages:y:1 | ' + offMouse.empty,
    'both on / chat': 'pan | scroll:messages:y:1 | scroll:messages:y:1',
    'both on / browser': 'pan | drive:1 | pass',
    'both on / empty': 'pan | scroll:messages:y:1 | scroll:messages:y:1',
  };
  assert.deepEqual(got, expected);
  // 끔 쪽 2손가락 칸이 '빈 캔버스 = 캔버스 이동'인지(현행 규칙) 한 번 더 못박음
  assert.equal(offTwo.empty, 'pan');
});
