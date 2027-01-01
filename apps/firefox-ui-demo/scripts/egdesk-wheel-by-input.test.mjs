// 임시 이름 (레인 WHEELDEV, 2026-12-15): 입력 종류로 데스크 휠 가르기 시험. 이 파일 이름과 도우미 이름은 모두 임시 이름이다.
// 플래그: env EGDESK_WHEEL_BY_INPUT(능력 wheelByInput) / pref egdesk.wheelByInput, 기본 꺼짐, 'on' 일 때만.
//
// 1) 끔 음성 대조: 같은 소스에서 WHEELDEV 블록을 지운 사본과 지금 소스가 휠 행렬 전부에서 같은 결과를 내고, 둘 다 기존
//    휠 계약(expectedWheel)과 같다(기준 커밋을 git show 로 읽지 않고 현재 파일만으로 대조).
// 2) 켬 행렬: 입력 종류(PIXEL·LINE·PAGE·Shift·Ctrl·⌘) × 대상(빈 캔버스·카드 본문·안쪽 스크롤 상자·머리줄·크롬 바·레일·
//    Browser 페이지·Browser 방패·Terminal 프레임·HUD·사이드 독) × 모드(데스크·집중 보기·2분할·사이드 독).
// 3) 페이지 액터: 켬일 때만 줄·쪽 휠을 통과시키고, deltaMode 를 가장 먼저 읽는다.
// 4) 플래그 등록(브리지 능력·BRIDGE_COMPOSITION·키 목록·uc.js 능력 읽기).
// 실제 엔진(헤드리스 Gecko) 실측은 egdesk-wheel-by-input-gecko.test.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as Rail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as W from '../overlay/resources/EGDeskWheelByInput.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(path.join(appDir, relative), 'utf8').replace(/\r\n/g, '\n');
const src = M.surfaceSource();
const core = M.cutWheelCore(src);

// ---------------------------------------------------------------- WHEELDEV 블록 잘라 오기

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found: ${startMarker}`);
  const end = text.indexOf(endMarker, start);
  assert.ok(end > start, `marker not found: ${endMarker}`);
  return text.slice(start, end);
}
const flagRegion = sliceBetween(src, "const WHEEL_BY_INPUT_PREF = 'egdesk.wheelByInput';", '  try {\n    if (typeof window !== \'undefined\' && typeof window?.addEventListener === \'function\') {\n      window.addEventListener(\'wheel\', recordWheelInputMode');
const modBlock = `let wheelByInputModule = null;\n${M.cutBlock(src, 'function wheelByInputMod() {').text}`;
const decideRegion = sliceBetween(src, 'const wheelByInputPassed = new WeakSet();', '    // WHEELDEV-ROUTER-END');
const browserHandler = core.cardHandlers.find(text => /xulBrowser/.test(text));
const chatHandler = core.cardHandlers.find(text => !/xulBrowser/.test(text));

// 지금 소스의 라우터에서 WHEELDEV 분기를 지운 사본(= 이 레인 전 동작의 대조군)
function stripWheelDev(routerText) {
  const begin = routerText.indexOf('      // WHEELDEV (임시 이름)');
  assert.ok(begin > 0, 'WHEELDEV branch inside routeCanvasWheel');
  const ifStart = routerText.indexOf('if (typeof wheelByInputOn', begin);
  const close = M.matchBrace(routerText, routerText.indexOf('{', ifStart));
  return routerText.slice(0, begin) + routerText.slice(close + 2);
}
const strippedRouter = stripWheelDev(core.router);
const strippedBrowserHandler = browserHandler.replace(/\n\s*if \(state\.wheelByInputPassed\?\.\(ev\)\) return;[^\n]*/, '');

// ---------------------------------------------------------------- 스크롤 크기가 있는 가짜 DOM

class SEl extends M.FakeEl {
  constructor(tag = 'div', opts = {}) {
    super(tag, opts);
    this.scrollTop = 0; this.scrollLeft = 0;
    this.scrollHeight = 0; this.clientHeight = 0; this.scrollWidth = 0; this.clientWidth = 0;
    this.style = {};
  }
  get parentNode() { return this.parent; }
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

// 데스크 하나: 뷰포트 > 캔버스 층 > 카드들, 크롬 층, 레일, HUD, 사이드 독
function buildDesk({ mode = 'desk', activeId = 'chat', leased = false, sideDockId = '' } = {}) {
  const viewport = new SEl('div', { id: 'egd-canvas-viewport' });
  const layer = new SEl('div', { id: 'egd-canvas-layer' });
  viewport.append(layer);
  const mk = (id, cls) => { const root = new SEl('div', { id, classes: ['egd-canvas-card', 'egd-desk-window', cls] }); root.isConnected = true; return root; };
  // Chat: 메시지 목록(세로 스크롤) 안에 가로로만 넘치는 코드 블록
  const chat = mk('chat', 'egd-chat-card');
  const chatHeader = new SEl('div', { classes: ['egd-card-header'] });
  const chatBody = new SEl('div', { classes: ['egd-chat-card-body'] });
  const messages = scroller('div', ['egd-codex-messages'], { h: 300, sh: 1200 });
  const code = scroller('pre', ['egd-code'], { h: 80, sh: 80, w: 200, sw: 900, ox: 'auto', oy: 'hidden' });
  const codeSpan = new SEl('span', { classes: ['tok'] });
  code.append(codeSpan); messages.append(code); chatBody.append(messages); chat.append(chatHeader, chatBody);
  // Memo: 안쪽 textarea
  const memo = mk('memo', 'egd-memo-card');
  const memoHeader = new SEl('div', { classes: ['egd-card-header'] });
  const memoBody = new SEl('div', { classes: ['egd-card-body'] });
  const textarea = scroller('textarea', ['egd-memo-textarea'], { h: 120, sh: 600, oy: 'visible' });
  memoBody.append(textarea); memo.append(memoHeader, memoBody);
  // Browser: 페이지 + 클릭 방패(활성일 때 숨김)
  const browser = mk('web', 'egd-browser-card');
  const webHeader = new SEl('div', { classes: ['egd-card-header'] });
  const webBody = new SEl('div', { classes: ['egd-card-body'] });
  const wrap = new SEl('div', { classes: ['egd-card-wrap'] });
  const page = new SEl('browser');
  const shield = new SEl('div', { classes: ['egd-card-body-capture'], hidden: activeId === 'web' });
  wrap.append(page); webBody.append(wrap, shield); browser.append(webHeader, webBody);
  if (leased) browser.dataset.egdCardLease = 'agent';
  // Terminal: 프레임 안 xterm 뷰포트
  const term = mk('term', 'egd-terminal-card');
  const termBody = new SEl('div', { classes: ['egd-card-body'] });
  const frame = new SEl('iframe');
  const xterm = scroller('div', ['xterm-viewport'], { h: 240, sh: 2400, oy: 'scroll' });
  frame.contentDocument = { querySelector: sel => (sel === '.xterm-viewport' ? xterm : null) };
  term._termBrowser = frame;
  termBody.append(frame); term.append(termBody);
  // Ontology: 자체 무대
  const onto = mk('onto', 'egd-ontology-card');
  const ontoBody = new SEl('div', { classes: ['egd-card-body'] });
  const stage = new SEl('div', { classes: ['egd-ontology-stage'] });
  ontoBody.append(stage); onto.append(ontoBody);
  layer.append(chat, memo, browser, term, onto);
  // 화면 고정 크롬 층(채팅 카드의 바)과 레일
  const chromeHost = new SEl('div', { id: 'egd-card-chrome-layer', classes: ['egd-card-chrome-layer'] });
  const item = new SEl('div', { classes: ['egd-card-chrome-item'], dataset: { cardId: 'chat' } });
  const bar = new SEl('div', { classes: ['egd-card-chrome-bar'], attrs: { role: 'toolbar' } });
  const barTitle = new SEl('div', { classes: ['egd-card-chrome-title'], dataset: { chromeDrag: '1' } });
  bar.append(barTitle); item.append(bar); chromeHost.append(item);
  const rail = new SEl('div', { id: 'egd-card-scroll-rail', classes: ['egd-card-scroll-rail'] });
  const railThumb = new SEl('div', { classes: ['egd-card-scroll-rail-thumb'] });
  rail.append(railThumb);
  viewport.append(chromeHost, rail);
  // HUD(뷰포트 안 줌 표시와 뷰포트 밖 HUD)
  const zoomIndicator = new SEl('div', { id: 'egd-zoom-indicator' });
  viewport.append(zoomIndicator);
  const hud = scroller('div', [], { h: 100, sh: 400 }); hud.id = 'egd-hud';
  // 사이드 독: 스택 항목 안 카드
  const dockCard = mk('dock', 'egd-memo-card');
  const dockBody = new SEl('div', { classes: ['egd-card-body'] });
  const dockScroll = scroller('div', ['egd-memo-body'], { h: 100, sh: 500 });
  dockBody.append(dockScroll); dockCard.append(dockBody);
  dockCard.classList.add('egd-side-dock-card');
  const stackItem = new SEl('section', { classes: ['egd-side-dock-stack-item'], dataset: { stackId: 'dock' } });
  stackItem.append(dockCard);
  viewport.append(stackItem);
  const cards = [chat, memo, browser, term, onto, dockCard];
  for (const c of cards) c.isConnected = true;
  // 모드: 채팅 카드를 집중 보기/2분할/사이드 독 카드로
  let cardFullscreen = null;
  if (mode === 'focus') { chat.classList.add('egd-card-fullscreen'); cardFullscreen = { cardId: 'chat', mode: 'focus', split: null }; }
  if (mode === 'split-primary') { chat.classList.add('egd-card-fullscreen'); cardFullscreen = { cardId: 'chat', mode: 'focus', split: { cardId: 'memo' } }; memo.classList.add('egd-card-focus-split-secondary'); }
  if (mode === 'side-dock') chat.classList.add('egd-side-dock-card');
  return {
    viewport, layer, chat, chatHeader, chatBody, messages, code, codeSpan, memo, memoHeader, textarea, browser, webHeader, wrap, page, shield,
    term, frame, xterm, onto, stage, chromeHost, item, bar, barTitle, rail, railThumb, zoomIndicator, hud, dockCard, dockScroll, stackItem, cards,
    state: { activeEntityId: activeId, cardFullscreen },
  };
}

// 지금 소스(또는 지운 사본)의 문서 라우터 + 카드 리스너를 가짜 DOM 위에서 돌린다.
function makeHarness(desk, { wheelPref = '', unifiedPref = '', sideDockPref = '', capability = false, router = core.router, withWheelDev = true } = {}) {
  const calls = { pan: 0, zoom: 0, drive: [], hum: 0 };
  const byId = new Map(desk.cards.map(c => [c.id, c]));
  let clock = 0;
  const prefs = { 'egdesk.wheelByInput': wheelPref, 'egdesk.deskWheelUnified': unifiedPref, 'egdesk.sideDockWheel': sideDockPref };
  const env = {
    state: Object.assign({ humCard: () => { calls.hum++; } }, desk.state),
    document: { getElementById: id => byId.get(id) || null },
    Element: M.FakeEl,
    window: { getComputedStyle: fakeStyle },
    performance: { now: () => (clock += 5000) },
    readSurfacePref: key => prefs[key] ?? '',
    servicesRef: () => ({ prefs: { getStringPref: (key, fallback) => prefs[key] ?? fallback } }),
    WHEEL_SESSION_IDLE_MS: core.idleMs,
    panCanvasByWheel: () => { calls.pan++; },
    zoomCanvasByWheel: () => { calls.zoom++; },
    cardChromeLayerOn: () => true,
    cardChromeLayerModule: ChromeLayer,
    ChromeUtils: { importESModule: (uri) => (uri.endsWith('EGDeskWheelByInput.sys.mjs') ? W : uri.endsWith('EGDeskCardScrollRail.sys.mjs') ? Rail : {}) },
    driveBrowserCardScroll: (card, payload) => { calls.drive.push({ cardId: card.id, ...payload }); return Promise.resolve({}); },
  };
  const pieces = [core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane, core.guard, core.allowActive, core.allowHud,
    core.session, core.reset, core.resolveOwner];
  if (withWheelDev) {
    pieces.push(flagRegion, modBlock, decideRegion);
    env.wheelByInputCapEnabledInit = capability;
  }
  pieces.push(router);
  pieces.push(withWheelDev
    ? `if (wheelByInputCapEnabledInit) wheelByInputCapEnabled = true;\nreturn { routeCanvasWheel, wheelByInputOn, recordWheelInputMode, wheelInputModeOf, decideWheelByInput };`
    : 'return { routeCanvasWheel };');
  const api = M.compileInEnv('', pieces.join('\n'), env);
  return { ...api, calls, env };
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
// 결과 한 줄: 'pan' | 'zoom' | 'native'(라우터가 손대지 않음) | 'swallowed' | 'scroll:<요소>:<축>:<전>→<후>' | 'drive:<값>' | 'pass'
function outcome(h, desk, ev) {
  const snap = new Map();
  const nodes = [desk.messages, desk.code, desk.textarea, desk.xterm, desk.dockScroll, desk.hud];
  for (const n of nodes) snap.set(n, { top: n.scrollTop, left: n.scrollLeft });
  const before = { pan: h.calls.pan, zoom: h.calls.zoom, drive: h.calls.drive.length };
  const consumed = h.routeCanvasWheel(ev);
  const moved = nodes.filter(n => n.scrollTop !== snap.get(n).top || n.scrollLeft !== snap.get(n).left);
  if (h.calls.zoom > before.zoom) return 'zoom';
  if (h.calls.pan > before.pan) return 'pan';
  if (h.calls.drive.length > before.drive) return `drive:${h.calls.drive.at(-1).value}`;
  if (moved.length) {
    const n = moved[0];
    const name = n === desk.messages ? 'messages' : n === desk.code ? 'code' : n === desk.textarea ? 'textarea' : n === desk.xterm ? 'xterm' : n === desk.dockScroll ? 'dock' : 'hud';
    const axis = n.scrollLeft !== snap.get(n).left ? 'x' : 'y';
    const from = axis === 'x' ? snap.get(n).left : snap.get(n).top;
    const to = axis === 'x' ? n.scrollLeft : n.scrollTop;
    return `scroll:${name}:${axis}:${from}->${to}`;
  }
  if (!consumed) return h.env.state.wheelByInputPassed?.(ev) ? 'pass' : 'native';
  return 'swallowed';
}

const TARGETS = {
  'empty canvas': d => d.layer,
  'chat code token': d => d.codeSpan,
  'chat header': d => d.chatHeader,
  'chat chrome bar': d => d.barTitle,
  'memo textarea': d => d.textarea,
  'memo header': d => d.memoHeader,
  'rail': d => d.railThumb,
  'browser page': d => d.page,
  'browser shield': d => d.shield,
  'browser header': d => d.webHeader,
  'terminal frame': d => d.frame,
  'ontology stage': d => d.stage,
  'zoom indicator (HUD in viewport)': d => d.zoomIndicator,
  'side dock card': d => d.dockScroll,
};
const KINDS = [
  ['pixel', {}], ['line', {}], ['page', {}], ['line+shift', { shift: true }], ['pixel+shift', { shift: true }],
  ['line+ctrl', { ctrl: true }], ['pixel+ctrl', { ctrl: true }], ['line+meta', { meta: true }], ['pixel+meta', { meta: true }],
];
const MODES = ['desk', 'focus', 'split-primary', 'side-dock'];

// ---------------------------------------------------------------- 1. 끔 음성 대조

test('1. off (default, unset / "off" / "1" / "true" / true / {unreadable}): the router equals the same router with the WHEELDEV branch removed, for every input kind x target x mode x active card', () => {
  const rows = [];
  let cases = 0;
  for (const wheelPref of ['', 'off', '1', 'true', true, 'onn', { unreadable: true }]) {
    for (const mode of MODES) {
      for (const activeId of ['chat', 'web', 'term', null]) {
        for (const [targetName, pick] of Object.entries(TARGETS)) {
          for (const [kindName, mods] of KINDS) {
            const kind = kindName.split('+')[0];
            const deskA = buildDesk({ mode, activeId });
            const deskB = buildDesk({ mode, activeId });
            const a = makeHarness(deskA, { wheelPref });
            const b = makeHarness(deskB, { router: strippedRouter, withWheelDev: false });
            const ga = outcome(a, deskA, wheel(pick(deskA), { kind, ...mods }));
            const gb = outcome(b, deskB, wheel(pick(deskB), { kind, ...mods }));
            cases++;
            if (ga !== gb) rows.push(`pref=${JSON.stringify(wheelPref)} ${mode} active=${activeId} ${targetName} ${kindName}: now ${ga}, without WHEELDEV ${gb}`);
          }
        }
      }
    }
  }
  assert.ok(cases >= 7 * 4 * 4 * 14 * 9, `whole matrix ran (${cases})`);
  assert.equal(rows.length, 0, rows.slice(0, 20).join('\n'));
});

test('1b. off: the existing wheel contract (expectedWheel) still holds for every card kind x mode x pref x active x modifier, with the WHEELDEV pieces compiled in', () => {
  const roots = M.collectCardRoots(src);
  const rows = [];
  const observe = (consumed, calls) => (!consumed ? 'native' : calls.zoom ? 'zoom' : calls.pan ? 'pan' : 'swallowed');
  for (const { rootClass } of roots) {
    for (const mode of M.MODES) {
      for (const pref of ['', 'off']) {
        for (const active of [true, false]) {
          for (const mods of [{}, { ctrl: true }, { meta: true }]) {
            for (const where of ['content', 'header']) {
              const card = M.buildCard(rootClass, 'card');
              const other = M.buildCard('egd-memo-card', 'other');
              M.classesFor(mode).forEach(c => card.root.classList.add(c));
              const r = M.makeRouter(core, {
                pref, state: { activeEntityId: active ? 'card' : 'other', ...M.stateFor(mode, card.root, other.root) }, cards: [card.root, other.root],
                env: { wheelByInputOn: () => false, decideWheelByInput: () => { throw new Error('must not run while off'); } },
              });
              const target = where === 'content' ? card.content : card.header;
              const got = observe(r.routeCanvasWheel(M.wheelEvent(target, mods)), r.calls);
              const want = M.expectedWheel({ mode, unified: pref !== 'off', active, mods, onBody: where === 'content', ontologyStage: rootClass === 'egd-ontology-card' && where === 'content' });
              if (got !== want) rows.push(`${rootClass} ${mode} pref=${pref || 'default'} ${active ? 'active' : 'inactive'} ${Object.keys(mods)[0] || 'plain'} ${where}: got ${got}, want ${want}`);
            }
          }
        }
      }
    }
  }
  assert.equal(rows.length, 0, rows.slice(0, 20).join('\n'));
});

test('1c. off: the Browser card listener with the WHEELDEV guard equals the listener without it (pan / prevent / stop counts), and the Chat listener is untouched', () => {
  assert.notEqual(strippedBrowserHandler, browserHandler, 'the guard line was found and removed for the control');
  assert.doesNotMatch(chatHandler, /wheelByInput/, 'the Chat card listener is not changed by this lane');
  const rows = [];
  for (const mode of M.MODES) {
    for (const pref of ['', 'off']) {
      for (const active of [true, false]) {
        for (const mods of [{}, { ctrl: true }, { meta: true }]) {
          for (const where of ['page', 'wrap', 'header', 'capture']) {
            const results = [browserHandler, strippedBrowserHandler].map((text) => {
              const card = M.buildCard('egd-browser-card', 'card');
              const other = M.buildCard('egd-memo-card', 'other');
              M.classesFor(mode).forEach(c => card.root.classList.add(c));
              const { handler, calls } = M.makeCardHandler(text, {
                core, pref, state: { activeEntityId: active ? 'card' : 'other', ...M.stateFor(mode, card.root, other.root) },
                card: card.root, body: card.body, wrap: card.wrap, page: card.page, bodyCapture: card.capture,
              });
              const target = where === 'page' ? card.page : where === 'wrap' ? card.wrap : where === 'header' ? card.header : card.capture;
              const ev = M.wheelEvent(target, mods);
              ev.currentTarget = target;
              handler(ev);
              return `${calls.pan}/${ev._prevented || 0}/${ev._stopped ? 1 : 0}`;
            });
            if (results[0] !== results[1]) rows.push(`${mode} pref=${pref || 'default'} ${active ? 'active' : 'inactive'} ${Object.keys(mods)[0] || 'plain'} ${where}: now ${results[0]}, without guard ${results[1]}`);
          }
        }
      }
    }
  }
  assert.equal(rows.length, 0, rows.join('\n'));
});

test('1d. off: the earliest capture listener does not even read the event (no deltaMode / deltaX / deltaY access), and modeOf falls back to the event itself', () => {
  const desk = buildDesk();
  const h = makeHarness(desk, { wheelPref: '' });
  const reads = [];
  const ev = new Proxy({ deltaMode: 1, deltaX: 0, deltaY: 3 }, { get(t, k) { if (typeof k === 'string') reads.push(k); return t[k]; } });
  h.recordWheelInputMode(ev);
  assert.deepEqual(reads.filter(k => /^delta/.test(k)), []);
  assert.equal(h.wheelInputModeOf({ deltaMode: 2 }), 2);
});

// ---------------------------------------------------------------- 2. 켬 행렬

function expectedOn({ mode, activeId, targetName, kindName }) {
  // 데스크가 아니면(집중 보기·2분할) 끔과 같은 결과 → 'same-as-off' 로 따로 확인
  if (mode !== 'desk' && mode !== 'side-dock') return 'same-as-off';
  const [kind, mod] = kindName.split('+');
  if (mod === 'ctrl' || mod === 'meta') return 'same-as-off';
  if (targetName === 'zoom indicator (HUD in viewport)' || targetName === 'side dock card') return 'same-as-off';
  if (mode === 'side-dock' && /^chat /.test(targetName)) return 'same-as-off'; // 채팅 카드가 사이드 독 카드인 모드
  if (kind === 'pixel') return 'pan';
  const shift = mod === 'shift';
  const lineStep = kind === 'line' ? 60 : null; // 3줄 × 20px
  const pageStep = (h) => Math.round(3 * Math.max(120, h * 0.72));
  const step = (h) => (kind === 'line' ? lineStep : pageStep(h));
  const activeChatPrimary = () => (shift ? 'swallowed' : `scroll:messages:y:0->${step(300)}`);
  const activeScroll = () => {
    if (activeId === null) return 'swallowed';
    if (activeId === 'chat') return mode === 'side-dock' ? (shift ? 'swallowed' : `scroll:messages:y:0->${step(300)}`) : activeChatPrimary();
    if (activeId === 'web') return shift ? 'swallowed' : `drive:${Math.round((kind === 'line' ? 60 : pageStep(360)) * 1.35)}`;
    if (activeId === 'term') return shift ? 'swallowed' : `scroll:xterm:y:0->${step(240)}`;
    return 'swallowed';
  };
  switch (targetName) {
    case 'empty canvas': case 'rail': return activeScroll();
    case 'chat code token': return shift ? `scroll:code:x:0->${step(200)}` : `scroll:messages:y:0->${step(300)}`;
    case 'chat header': case 'chat chrome bar': return shift ? 'swallowed' : `scroll:messages:y:0->${step(300)}`;
    case 'memo textarea': case 'memo header': return shift ? 'swallowed' : `scroll:textarea:y:0->${step(120)}`;
    case 'browser page': return 'pass'; // <browser> 가 대상이면 이벤트는 페이지로 간다(비활성 카드는 실제로는 방패가 덮음)
    case 'browser shield': case 'browser header': return shift ? 'swallowed' : `drive:${Math.round((kind === 'line' ? 60 : pageStep(360)) * 1.35)}`;
    case 'terminal frame': return 'native'; // 라우터가 손대지 않음 → xterm 이 스스로 스크롤
    case 'ontology stage': return 'swallowed'; // 안에 스크롤할 곳이 없음: 캔버스도 안 움직임
    default: return '?';
  }
}

test('2. on (pref "on"): input kind x target x mode x active card — pixel pans everywhere on the Desk, line/page scroll only an element, Ctrl/⌘, Focus, 2-split, Side-Dock and HUD keep the off result', () => {
  const rows = [];
  let cases = 0;
  for (const mode of MODES) {
    for (const activeId of ['chat', 'web', 'term', null]) {
      for (const [targetName, pick] of Object.entries(TARGETS)) {
        for (const [kindName, mods] of KINDS) {
          const kind = kindName.split('+')[0];
          // 사이드 독 모드의 채팅 카드는 이 행렬에서 사이드 독 카드: 끔 결과와 같아야 함
          const want = expectedOn({ mode, activeId, targetName, kindName });
          const deskOn = buildDesk({ mode, activeId });
          const on = makeHarness(deskOn, { wheelPref: 'on' });
          const got = outcome(on, deskOn, wheel(pick(deskOn), { kind, ...mods }));
          let wantResolved = want;
          if (want === 'same-as-off') {
            const deskOff = buildDesk({ mode, activeId });
            wantResolved = outcome(makeHarness(deskOff, { wheelPref: '' }), deskOff, wheel(pick(deskOff), { kind, ...mods }));
          }
          cases++;
          if (got !== wantResolved) rows.push(`${mode} active=${activeId} ${targetName} ${kindName}: got ${got}, want ${wantResolved}${want === 'same-as-off' ? ' (= off)' : ''}`);
        }
      }
    }
  }
  assert.ok(cases >= 4 * 4 * 14 * 9, `whole matrix ran (${cases})`);
  assert.equal(rows.length, 0, rows.slice(0, 30).join('\n'));
});

test('2b. on through the bridge capability (EGDESK_WHEEL_BY_INPUT=on) alone, and through a plain about:config "on" string (not JSON)', () => {
  for (const opts of [{ capability: true }, { wheelPref: { unreadable: true }, raw: 'on' }, { wheelPref: ' ON ' }]) {
    const desk = buildDesk({ activeId: 'chat' });
    const h = makeHarness(desk, opts.raw ? { wheelPref: opts.wheelPref } : opts);
    if (opts.raw) h.env.servicesRef = () => ({ prefs: { getStringPref: (key, fallback) => (key === 'egdesk.wheelByInput' ? opts.raw : fallback) } });
    assert.equal(h.wheelByInputOn(), true, JSON.stringify(opts));
    assert.equal(outcome(h, desk, wheel(desk.layer, { kind: 'line' })), 'scroll:messages:y:0->60', JSON.stringify(opts));
  }
});

test('2c. on: line wheel scroll target chain — the nearest ancestor that can still move that way, then outer, then the card\'s primary scroller; nothing moves the canvas', () => {
  const desk = buildDesk({ activeId: 'chat' });
  const h = makeHarness(desk, { wheelPref: 'on' });
  // 코드 블록 위 세로 줄 휠: 코드 블록은 세로로 못 움직이므로 메시지 목록
  assert.equal(outcome(h, desk, wheel(desk.codeSpan, { kind: 'line', dy: 3 })), 'scroll:messages:y:0->60');
  // 메시지 목록이 끝에 닿으면: 그 방향으로 움직일 조상이 없음 → 카드의 주 스크롤 상자(같은 목록, 끝이라 그대로)
  desk.messages.scrollTop = 900;
  assert.equal(outcome(h, desk, wheel(desk.codeSpan, { kind: 'line', dy: 3 })), 'swallowed');
  assert.equal(h.calls.pan, 0);
  // 위로는 다시 움직임
  assert.equal(outcome(h, desk, wheel(desk.codeSpan, { kind: 'line', dy: -3 })), 'scroll:messages:y:900->840');
  // Shift + 줄 휠 = 가로: 코드 블록
  assert.equal(outcome(h, desk, wheel(desk.codeSpan, { kind: 'line', dy: 3, shift: true })), 'scroll:code:x:0->60');
  // macOS 는 Shift 휠을 이미 deltaX 로 준다: 같은 결과
  assert.equal(outcome(h, desk, wheel(desk.codeSpan, { kind: 'line', dy: 0, dx: 3, shift: true })), 'scroll:code:x:60->120');
  // 가로 휠 바퀴(Shift 없음, deltaX 만): 가로
  assert.equal(outcome(h, desk, wheel(desk.codeSpan, { kind: 'line', dy: 0, dx: 2 })), 'scroll:code:x:120->160');
  assert.equal(h.calls.pan, 0, 'a line wheel never pans');
});

test('T13: input-specific routing still pans on a two-finger gesture and scrolls relations with the mouse wheel', () => {
  const desk = buildDesk({ activeId: 'onto' });
  const list = scroller('div', ['egd-ontology-graph-node-card-scroll']);
  const label = new SEl('span');
  list.append(label);
  desk.stage.append(list);
  const h = makeHarness(desk, { wheelPref: 'on' });
  assert.equal(outcome(h, desk, wheel(label)), 'pan');
  assert.equal(list.scrollTop, 0);
  assert.equal(h.routeCanvasWheel(wheel(label, { kind: 'line' })), true);
  assert.equal(list.scrollTop, 60);
  assert.equal(h.calls.pan, 1);
  desk.onto.dataset.egdCardLease = 'agent';
  assert.equal(h.routeCanvasWheel(wheel(label, { kind: 'line' })), true);
  assert.equal(list.scrollTop, 60, 'a lease blocks the mouse wheel too');
});

test('2d. on: an agent-leased Browser card is not scrolled by a person\'s line wheel (hovered or active), and its pixel wheel still pans', () => {
  for (const activeId of ['web', 'chat']) {
    const desk = buildDesk({ activeId, leased: true });
    const h = makeHarness(desk, { wheelPref: 'on' });
    assert.equal(outcome(h, desk, wheel(desk.shield, { kind: 'line' })), 'swallowed', `${activeId}: shield`);
    assert.equal(outcome(h, desk, wheel(desk.page, { kind: 'line' })), 'swallowed', `${activeId}: page`);
    assert.equal(outcome(h, desk, wheel(desk.page, { kind: 'pixel' })), 'pan', `${activeId}: pixel`);
  }
  const desk = buildDesk({ activeId: 'web', leased: true });
  const h = makeHarness(desk, { wheelPref: 'on' });
  assert.equal(outcome(h, desk, wheel(desk.layer, { kind: 'line' })), 'swallowed', 'active leased card from the empty canvas');
});

test('2e. on: the Browser card listener leaves a passed line wheel to the page (no pan, no preventDefault) and still pans a pixel wheel', () => {
  const desk = buildDesk({ activeId: 'web' });
  const h = makeHarness(desk, { wheelPref: 'on' });
  const lineEv = wheel(desk.page, { kind: 'line' });
  assert.equal(h.routeCanvasWheel(lineEv), false);
  assert.equal(h.env.state.wheelByInputPassed(lineEv), true);
  const card = M.buildCard('egd-browser-card', 'web');
  const run = (ev) => {
    const { handler, calls } = M.makeCardHandler(browserHandler, {
      core, state: { activeEntityId: 'web', cardFullscreen: null, wheelByInputPassed: h.env.state.wheelByInputPassed },
      card: card.root, body: card.body, wrap: card.wrap, page: card.page, bodyCapture: card.capture,
    });
    const e = Object.assign(ev, { target: card.page, currentTarget: card.page, preventDefault() { e._prevented = (e._prevented || 0) + 1; }, stopPropagation() { e._stopped = true; } });
    handler(e);
    return { pan: calls.pan, prevented: e._prevented || 0 };
  };
  assert.deepEqual(run(lineEv), { pan: 0, prevented: 0 });
  assert.deepEqual(run(wheel(card.page, { kind: 'pixel' })), { pan: 1, prevented: 1 }, 'an event the router did not pass keeps today\'s card listener rule');
});

test('2f. on: the earliest capture listener records deltaMode before anything reads deltaX / deltaY, and every router uses the recorded value (incl. the Terminal frame stand-in object)', () => {
  const desk = buildDesk({ activeId: 'chat' });
  const h = makeHarness(desk, { wheelPref: 'on' });
  const reads = [];
  const raw = { target: desk.layer, deltaMode: 1, deltaX: 0, deltaY: 3, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {} };
  const ev = new Proxy(raw, { get(t, k) { if (typeof k === 'string' && /^delta/.test(k)) reads.push(k); return t[k]; } });
  h.recordWheelInputMode(ev);
  assert.equal(reads[0], 'deltaMode', 'deltaMode is the first delta field read');
  // 기록 뒤 같은 이벤트가 PIXEL 로 보이더라도(웹 개입을 흉내) 라우터는 기록된 LINE 을 쓴다
  raw.deltaMode = 0;
  assert.equal(h.wheelInputModeOf(ev), 1);
  assert.equal(outcome(h, desk, ev), 'scroll:messages:y:0->60');
  // 터미널 프레임 경로의 대신 객체: 원래 이벤트를 가리키면 그 기록을 쓴다
  assert.equal(h.wheelInputModeOf({ deltaMode: 0, wheelByInputSource: ev }), 1);
  assert.match(core.terminalRoute, /shiftKey: ev\.shiftKey, wheelByInputSource: ev/);
  // 기록 리스너는 window 캡처·수동으로 붙는다
  assert.match(src, /window\.addEventListener\('wheel', recordWheelInputMode, \{ capture: true, passive: true \}\);/);
});

test('2g. on: a page (DOM_DELTA_PAGE) wheel scrolls one visible step (0.72 of the box, at least 120px) and the Browser actor path gets 1.35x like the rail', () => {
  const desk = buildDesk({ activeId: 'chat' });
  const h = makeHarness(desk, { wheelPref: 'on' });
  assert.equal(outcome(h, desk, wheel(desk.codeSpan, { kind: 'page', dy: 1 })), `scroll:messages:y:0->${Math.round(300 * 0.72)}`);
  assert.equal(outcome(h, desk, wheel(desk.shield, { kind: 'line', dy: 1 })), 'drive:27');
});

// ---------------------------------------------------------------- 3. 모듈 단위

test('3. module: kind / axis / pixels / pick rules (DI, no DOM lookup of its own)', () => {
  assert.equal(W.wheelInputKind(0), 'pixel');
  assert.equal(W.wheelInputKind(1), 'line');
  assert.equal(W.wheelInputKind(2), 'page');
  assert.equal(W.wheelInputKind(undefined), 'pixel');
  assert.deepEqual(W.wheelScrollAxis({ deltaX: 0, deltaY: 3 }), { axis: 'y', raw: 3 });
  assert.deepEqual(W.wheelScrollAxis({ deltaX: 0, deltaY: 3, shiftKey: true }), { axis: 'x', raw: 3 });
  assert.deepEqual(W.wheelScrollAxis({ deltaX: -2, deltaY: 0, shiftKey: true }), { axis: 'x', raw: -2 });
  assert.deepEqual(W.wheelScrollAxis({ deltaX: 4, deltaY: 1 }), { axis: 'x', raw: 4 });
  assert.equal(W.wheelDeltaPixels(3, 1), 60);
  assert.equal(W.wheelDeltaPixels(1, 2, 100), 120);
  assert.equal(W.wheelDeltaPixels(1, 2, 1000), 720);
  assert.equal(W.wheelDeltaPixels(7, 0), 7);
  assert.equal(W.isWheelByInputPrefValueOn('on'), true);
  for (const v of ['', 'off', '1', 'true', true, 1, null, undefined, 'onn']) assert.equal(W.isWheelByInputPrefValueOn(v), false, String(v));
  assert.equal(W.isWheelByInputCapEnabled({ capabilities: { wheelByInput: true } }), true);
  for (const caps of [{}, { wheelByInput: 'on' }, { wheelByInput: 1 }, null]) assert.equal(W.isWheelByInputCapEnabled({ capabilities: caps }), false);
  // 주입된 함수만 쓴다
  const card = { id: 'c', classList: { contains: () => false }, dataset: {} };
  const node = { clientHeight: 100, scrollHeight: 400, scrollTop: 0, clientWidth: 10, scrollWidth: 10, scrollLeft: 0 };
  const pick = W.pickWheelScrollTarget({ target: null, axis: 'y', sign: 1, activeCard: card }, { cardOf: () => null, findPrimaryScrollableElement: c => (c === card ? node : null) });
  assert.deepEqual({ kind: pick.kind, node: pick.node === node, hovered: pick.hovered }, { kind: 'element', node: true, hovered: false });
  assert.deepEqual(W.pickWheelScrollTarget({ target: null, activeCard: null }, { cardOf: () => null }).kind, 'none');
  assert.deepEqual(W.applyElementScroll(node, 'y', 1000), { moved: true, before: 0, after: 300, max: 300 });
  assert.deepEqual(W.applyElementScroll(node, 'y', -50), { moved: true, before: 300, after: 250, max: 300 });
  const src2 = read('overlay/resources/EGDeskWheelByInput.sys.mjs');
  assert.doesNotMatch(src2, /\b(document|window)\.(querySelector|getElementById)/, 'no DOM lookup of its own');
  assert.match(src2, /임시 이름: pickWheelScrollTarget/);
});

test('3b. module: the Browser actor queue coalesces while one scroll is in flight', async () => {
  const sent = [];
  let release;
  const q = W.createBrowserScrollQueue((card, payload) => { sent.push(payload.value); return new Promise(r => { release = r; }); });
  const card = { isConnected: true };
  q.add(card, 81); q.add(card, 81); q.add(card, 81);
  assert.deepEqual(sent, [81]);
  release(); await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(sent, [81, 162]);
  release(); await new Promise(r => setTimeout(r, 0));
  assert.equal(q.add(card, 0), false);
});

// ---------------------------------------------------------------- 4. 페이지 액터(콘텐츠)

const sharedStore = new Map();
globalThis.JSWindowActorChild ??= class JSWindowActorChild {
  get contentWindow() { return this.testWindow ?? null; }
  get browsingContext() { return this.testBrowsingContext ?? null; }
};
globalThis.Services ??= { cpmm: { sharedData: { get: key => sharedStore.get(key) } } };
const Frames = await import('../overlay/resources/EGDeskCardScrollFrames.sys.mjs');
const { EGDeskCardScrollChild } = await import('../overlay/resources/EGDeskCardScrollChild.sys.mjs');

function lockedActor() {
  const listeners = [];
  const win = {
    document: {},
    addEventListener(type, fn, opts) { listeners.push({ type, fn, opts }); },
    removeEventListener() {},
    windowUtils: { USER_SHEET: 1, loadSheetUsingURIString() {}, removeSheetUsingURIString() {} },
  };
  const actor = new EGDeskCardScrollChild();
  actor.testWindow = win;
  actor.testBrowsingContext = { top: { browserId: 9 } };
  actor.receiveMessage({ name: Frames.SET_WHEEL_LOCK_MESSAGE, data: { locked: true } });
  const fire = (init) => {
    const reads = [];
    const raw = { ctrlKey: false, metaKey: false, deltaX: 0, deltaY: 3, defaultPrevented: false, ...init, preventDefault() { raw.defaultPrevented = true; } };
    const ev = new Proxy(raw, { get(t, k) { if (typeof k === 'string' && /^delta/.test(k)) reads.push(k); return t[k]; } });
    for (const l of listeners.filter(x => x.type === 'wheel')) l.fn(ev);
    return { prevented: raw.defaultPrevented, reads };
  };
  return { fire };
}

test('4. page actor: off (key absent / false / "on" / 1) = every plain wheel refused (unchanged); on (key true) = line and page wheels pass, pixel refused, ctrl/meta left alone; deltaMode is read first', () => {
  const S = Frames.WHEEL_LINE_PASS_SHARED_KEY;
  assert.match(S, /wheelLinePass/);
  for (const value of [undefined, false, 'on', 1, null]) {
    if (value === undefined) sharedStore.delete(S); else sharedStore.set(S, value);
    const a = lockedActor();
    for (const deltaMode of [0, 1, 2, undefined]) assert.equal(a.fire({ deltaMode }).prevented, true, `off ${String(value)} mode ${deltaMode}`);
    assert.equal(a.fire({ deltaMode: 1, ctrlKey: true }).prevented, false);
  }
  sharedStore.set(S, true);
  const a = lockedActor();
  assert.equal(a.fire({ deltaMode: 0 }).prevented, true, 'pixel refused (canvas pans)');
  assert.equal(a.fire({ deltaMode: 1 }).prevented, false, 'line passes (page scrolls)');
  assert.equal(a.fire({ deltaMode: 2 }).prevented, false, 'page passes');
  assert.equal(a.fire({ deltaMode: 0, metaKey: true }).prevented, false);
  const r = a.fire({ deltaMode: 1 });
  assert.equal(r.reads[0], 'deltaMode');
  sharedStore.delete(S);
});

test('4b. publishWheelLinePass: sets the shared boolean once per value and flushes; a page outside a locked card is untouched (lock decides first)', () => {
  const calls = [];
  const fake = { set: (k, v) => calls.push(['set', k, v]), flush: () => calls.push(['flush']) };
  assert.deepEqual(Frames.publishWheelLinePass(true, fake), { ok: true, on: true, changed: true });
  assert.deepEqual(Frames.publishWheelLinePass(true, fake), { ok: true, on: true, changed: false });
  assert.deepEqual(Frames.publishWheelLinePass(false, fake), { ok: true, on: false, changed: true });
  assert.deepEqual(calls, [['set', Frames.WHEEL_LINE_PASS_SHARED_KEY, true], ['flush'], ['set', Frames.WHEEL_LINE_PASS_SHARED_KEY, false], ['flush']]);
  assert.equal(Frames.isWheelLinePassOn(true), true);
  for (const v of [false, 'true', 1, null, undefined]) assert.equal(Frames.isWheelLinePassOn(v), false);
  const child = read('overlay/resources/EGDeskCardScrollChild.sys.mjs');
  assert.match(child, /if \(!this\.#wheelLocked\) return;\s*\/\/[^\n]*\n[^\n]*\n\s*let deltaMode = 0;/, 'an unlocked page returns before anything else');
});

// ---------------------------------------------------------------- 5. 등록

test('5. flag registration: bridge capability behind its own condition, BRIDGE_COMPOSITION, round-m key list, uc.js capability read, pref observer, page sync only on change', () => {
  const bridge = read('helper/codex-bridge-server.mjs');
  assert.match(bridge, /\.\.\.\(process\.env\.EGDESK_WHEEL_BY_INPUT === 'on' \? \{ wheelByInput: true \} : \{\}\),/);
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_WHEEL_BY_INPUT').length, 1);
  assert.match(read('scripts/egdesk-round-m-off-path.test.mjs'), /'wheelByInput'/);
  assert.match(src, /wheelByInputCapEnabled = bridgeState\.capabilities\.wheelByInput === true;/);
  assert.match(src, /installWheelByInputPrefObserver\(\);/);
  assert.equal(W.WHEEL_BY_INPUT_FLAG, 'EGDESK_WHEEL_BY_INPUT');
  assert.equal(W.WHEEL_BY_INPUT_PREF, 'egdesk.wheelByInput');
  assert.equal(W.WHEEL_BY_INPUT_CAPABILITY, 'wheelByInput');
  // 임시 이름 주석
  for (const id of ["const WHEEL_BY_INPUT_PREF = 'egdesk.wheelByInput'; // 임시 이름", 'function wheelByInputOn() { // 임시 이름', 'const decideWheelByInput = (ev) => { // 임시 이름']) assert.ok(src.includes(id), id);
  assert.match(read('overlay/resources/EGDeskCardScrollFrames.sys.mjs'), /임시 이름 \(레인 WHEELDEV\)/);
  // 꺼짐에서 시작하면 페이지 쪽에 아무것도 보내지 않는다(syncWheelByInputToPages: 바뀔 때만)
  const sync = M.cutBlock(src, 'function syncWheelByInputToPages() {').text;
  const sent = [];
  const run = M.compileInEnv('', `let wheelByInputPublished = false;\n${sync}\nreturn syncWheelByInputToPages;`, {
    wheelByInputOn: () => flag.on,
    ChromeUtils: { importESModule: () => ({ publishWheelLinePass: v => sent.push(['publish', v]) }) },
    syncAllBrowserCardWheelLocks: () => sent.push(['locks']),
  });
  const flag = { on: false };
  run(); run();
  assert.deepEqual(sent, []);
  flag.on = true; run(); run();
  flag.on = false; run();
  assert.deepEqual(sent, [['publish', true], ['locks'], ['publish', false], ['locks']]);
});

test('5b. Browser page lock: off = today\'s predicate untouched; on with the unified wheel off = the Desk page is still locked (pixel pans), Focus / Side-Dock released', () => {
  const sync = core.browserLock.sync;
  assert.match(sync, /const locked = deskCanvasWheelUnifiedOn\(\) && !isCardInFocusOrSideDock\(card\);/);
  const helper = M.cutBlock(src, 'function syncBrowserCardWheelLockByInput(card) {').text;
  const rows = [];
  for (const flagOn of [false, true]) {
    for (const unified of [true, false]) {
      for (const mode of M.MODES) {
        const card = M.buildCard('egd-browser-card', 'card');
        card.root.isConnected = true;
        M.classesFor(mode).forEach(c => card.root.classList.add(c));
        const other = M.buildCard('egd-memo-card', 'other');
        const sent = [];
        const env = {
          state: { activeEntityId: 'card', ...M.stateFor(mode, card.root, other.root) },
          deskCanvasWheelUnifiedOn: () => unified,
          wheelByInputOn: () => flagOn,
          ensureCardScrollActor: () => true,
          ChromeUtils: { importESModule: () => ({ setBrowserWheelLock: (_b, locked) => { sent.push(locked); return { ok: true }; } }) },
          getCardScrollActor: () => null,
        };
        const api = M.compileInEnv('', `${core.focusOrDock}\n${helper}\n${sync}\nreturn { syncBrowserCardWheelLock };`, env);
        api.syncBrowserCardWheelLock(card.root);
        const want = mode === 'desk' && (unified || flagOn);
        if (sent[0] !== want) rows.push(`flag=${flagOn} unified=${unified} ${mode}: locked=${sent[0]}, want ${want}`);
      }
    }
  }
  assert.equal(rows.length, 0, rows.join('\n'));
});
