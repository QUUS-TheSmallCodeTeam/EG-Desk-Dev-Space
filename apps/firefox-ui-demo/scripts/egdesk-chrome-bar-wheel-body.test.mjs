// 임시 이름: 이 파일 이름과 안의 도우미 이름(ScrollEl, makeBarRouter, runCase 등)은 모두 임시 이름이다 (레인 BARWHEEL, 라운드 20261215).
//
// 결정 11 대안 (나): 임시 플래그 egdesk.chromeBarWheel (기본 꺼짐) 을 켜면 카드 전체화면(집중 보기·최대화·Focus 2분할 두 칸)의
// 카드 밖 크롬 바(#egd-card-chrome-layer) 위 일반 휠이 그 바의 카드 본문을 스크롤한다. 꺼짐은 현행 R3FIX(95fa6b7c): 무시.
//
// 시험은 표면 소스에서 잘라 낸 실제 휠 라우터(routeCanvasWheel)와 새 함수 두 개(chromeBarWheelToBodyOn,
// forwardChromeBarWheelToCardBody)를 작은 가짜 DOM 위에서 돌린다(egdesk-desk-wheel-card-matrix.support.mjs 와 같은 방식).
//  - 음성 대조: 꺼짐(설정 없음·"off"·0·false·불리언 false)의 결과가 기준 HEAD 라우터(git show HEAD)와, BARWHEEL 표식 줄을 뺀
//    지금 라우터와 모든 칸에서 같다. 켬과의 비교가 실제로 차이를 잡는지도 같은 비교기로 보인다.
//  - 켬: 넘기는 칸만 바뀌고(본문 scrollTop, 'swallowed'), 나머지 칸은 기준과 같다.
//  - 2분할: 바가 가리키는 칸의 본문만 움직인다(활성 여부와 무관).
//  - 줌 휠 불변: Ctrl/⌘+휠은 켬에서도 카메라 줌, 본문은 그대로.
//  - Browser 카드: D3 페이지 휠 잠금을 건드리지 않고, 레일과 같은 액터 경로로 최상위 문서를 스크롤한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SURFACE_REL = 'overlay/JS/eg-desk-surface.uc.js';
const PREF = 'egdesk.chromeBarWheel'; // 임시 이름
const BEGIN_MARK = '// BARWHEEL-BEGIN'; // 임시 이름 (레인 BARWHEEL 표식)
const END_MARK = '// BARWHEEL-END'; // 임시 이름

const src = M.surfaceSource();
const core = M.cutWheelCore(src);
const roots = M.collectCardRoots(src);

// 기준 HEAD (커밋 전 레인 폴더에서는 ccff66a0). git 이 없으면 기준 비교만 건너뛴다.
const headSrc = (() => {
  try {
    return execGitSyncCached(['show', `HEAD:./${SURFACE_REL}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n');
  } catch { return null; }
})();
const headCore = headSrc ? M.cutWheelCore(headSrc) : null;

// ---------------------------------------------------------------- source cutting (the new code)

function cutBarWheel(source) {
  const prefStart = source.indexOf(`const CHROME_BAR_WHEEL_PREF = '${PREF}';`);
  const fwdStart = source.indexOf('let chromeBarWheelRailModule = null;');
  if (prefStart < 0 || fwdStart < 0) return null;
  return {
    pref: source.slice(prefStart, M.cutBlock(source, 'function chromeBarWheelToBodyOn() {', { from: prefStart }).end),
    forward: source.slice(fwdStart, M.cutBlock(source, 'function forwardChromeBarWheelToCardBody(ev) {', { from: fwdStart }).end),
  };
}
const bar = cutBarWheel(src);

// 라우터에서 BARWHEEL 표식 줄(BEGIN..END)을 뺀 글: "이 레인이 없었으면"의 라우터
function stripBarWheel(routerText) {
  const a = routerText.indexOf(BEGIN_MARK), b = routerText.indexOf(END_MARK);
  if (a < 0 || b < a) throw new Error('BARWHEEL markers not found in the router');
  const lineStart = routerText.lastIndexOf('\n', a) + 1;
  const lineEnd = routerText.indexOf('\n', b) + 1;
  return routerText.slice(0, lineStart) + routerText.slice(lineEnd);
}

// ---------------------------------------------------------------- fake DOM with scroll boxes

// FakeEl + compound selectors (tag.class, *) + querySelectorAll + scroll metrics: what findPrimaryScrollableElement reads.
class ScrollEl extends M.FakeEl {
  constructor(tag = 'div', opts = {}) {
    super(tag, opts);
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.clientWidth = 0;
  }
  matches(sel) {
    return sel.split(',').some((raw) => {
      const part = raw.trim();
      if (part === '*') return true;
      const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
      if (attr) { const v = this.getAttribute(attr[1]); return attr[2] === undefined ? v !== null : v === attr[2]; }
      if (/^#[\w-]+$/.test(part)) return this.id === part.slice(1);
      const m = /^([a-z][\w-]*)?((?:\.[\w-]+)*)$/.exec(part);
      if (!m || (!m[1] && !m[2])) throw new Error(`test DOM: unsupported selector ${part}`);
      if (m[1] && this.localName !== m[1]) return false;
      return (m[2] ? m[2].slice(1).split('.') : []).every(c => this.classList.contains(c));
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const k of n.children) { if (k.matches(sel)) out.push(k); if (k.children) walk(k); } };
    walk(this);
    return out;
  }
}

const TOP0 = 300, SCROLL_H = 2000, CLIENT_H = 400;
// 본문이 카드 크롬 쪽 DOM 에 스크롤 상자를 가진 종류만 scroller 가 있다. Terminal 은 본문이 프레임 안, Ontology 는 지도(무대),
// Browser 는 페이지가 원격이라 액터로 스크롤한다.
const NO_CHROME_SCROLLER = new Set(['egd-terminal-card', 'egd-ontology-card', 'egd-browser-card']);
function buildScrollCard(rootClass, id) {
  const deskWindow = rootClass === 'egd-settings-card' || rootClass === 'egd-board-missing' ? [] : ['egd-desk-window'];
  const root = new ScrollEl('div', { id, classes: ['egd-canvas-card', rootClass, ...deskWindow] });
  const header = new ScrollEl('div', { classes: ['egd-card-header'] });
  const isChat = rootClass === 'egd-chat-card';
  const body = new ScrollEl('div', { classes: [isChat ? 'egd-chat-card-body' : 'egd-card-body'] });
  root.append(header, body);
  let scroller = null;
  if (rootClass === 'egd-browser-card') {
    const wrap = new ScrollEl('div', { classes: ['egd-card-wrap'] });
    wrap.append(new ScrollEl('browser'));
    body.append(wrap, new ScrollEl('div', { classes: ['egd-card-body-capture'], hidden: true }));
  } else if (rootClass === 'egd-terminal-card') {
    body.append(new ScrollEl('iframe'));
  } else if (rootClass === 'egd-ontology-card') {
    body.append(new ScrollEl('div', { classes: ['egd-ontology-stage'] }));
  } else {
    scroller = new ScrollEl('div', { classes: [isChat ? 'egd-codex-messages' : 'egd-result-body'] });
    Object.assign(scroller, { scrollTop: TOP0, scrollHeight: SCROLL_H, clientHeight: CLIENT_H, clientWidth: 600 });
    body.append(scroller);
  }
  return { root, header, body, scroller };
}

const MODES = ['desk', 'side-dock', 'focus', 'maximized', 'split-primary', 'split-secondary'];
const FULLSCREEN = new Set(['focus', 'maximized', 'split-primary', 'split-secondary']);
const stateOf = (mode, card, other) => (mode === 'maximized' ? { cardFullscreen: { cardId: card.id, mode: 'maximized', split: null } } : M.stateFor(mode, card, other));
const classesOf = (mode) => (mode === 'maximized' ? ['egd-card-fullscreen'] : M.classesFor(mode));

const wheel = (target, { ctrl = false, meta = false, shift = false, alt = false, dx = 0, dy = 120, mode = 0 } = {}) => {
  const ev = { target, ctrlKey: ctrl, metaKey: meta, shiftKey: shift, altKey: alt, deltaX: dx, deltaY: dy, deltaMode: mode, clientX: 10, clientY: 10, cancelable: true,
    preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { ev.stopped = true; } };
  return ev;
};

// ---------------------------------------------------------------- the real router under a fake DOM

// variant: 'current' (지금 소스 + 새 함수), 'stripped' (지금 라우터에서 BARWHEEL 줄을 뺌), 'head' (기준 HEAD 소스)
// barWheel: undefined = 설정 없음, string = 저장된 원문(JSON 이거나 아님), boolean = 불리언 pref
function makeBarRouter({ variant = 'current', pref = '', barWheel, sideDock = '', state, cards, layerOn = true, drive = null }) {
  const parts = variant === 'head' ? headCore : core;
  const calls = { pan: 0, zoom: 0, hum: 0, drive: [], lock: 0 };
  const byId = new Map(cards.map(c => [c.id, c]));
  let clock = 0;
  const prefs = {
    getStringPref: (key, fallback) => {
      if (key !== PREF) return fallback;
      if (barWheel === undefined) return fallback;
      if (typeof barWheel === 'boolean') throw new Error('NS_ERROR_UNEXPECTED: not a string pref');
      return barWheel;
    },
    getBoolPref: (key, fallback) => (key === PREF && typeof barWheel === 'boolean' ? barWheel : fallback),
  };
  const realReadPref = M.compileInEnv('', `${parts.readPref}\nreturn readSurfacePref;`, { servicesRef: () => ({ prefs }) });
  const env = {
    servicesRef: () => ({ prefs }),
    state: Object.assign({ activeEntityId: null, cardFullscreen: null, humCard: () => { calls.hum++; } }, state),
    document: { getElementById: (id) => byId.get(id) || null },
    Element: M.FakeEl,
    performance: { now: () => (clock += 5000) },
    readSurfacePref: (key) => (key === PREF ? realReadPref(key) : key === 'egdesk.deskWheelUnified' ? pref : key === 'egdesk.sideDockWheel' ? sideDock : ''),
    WHEEL_SESSION_IDLE_MS: parts.idleMs,
    panCanvasByWheel: () => { calls.pan++; },
    zoomCanvasByWheel: () => { calls.zoom++; },
    cardChromeLayerOn: () => layerOn,
    cardChromeLayerModule: ChromeLayer,
    ChromeUtils: { importESModule: (uri) => { if (uri === 'chrome://userchrome/content/EGDeskCardScrollRail.sys.mjs') return ScrollRail; throw new Error(`unexpected module ${uri}`); } },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', overflowY: 'auto' }) },
    driveBrowserCardScroll: drive || ((card, payload) => { calls.drive.push({ cardId: card.id, ...payload }); return Promise.resolve({ scrollTop: 0 }); }),
    syncBrowserCardWheelLock: () => { calls.lock++; },
    setBrowserWheelLock: () => { calls.lock++; },
  };
  const router = variant === 'stripped' ? stripBarWheel(core.router) : parts.router;
  const pieces = [parts.unified, parts.focusOrDock, parts.sideDockWheel, parts.fullscreenPane];
  if (variant === 'current') pieces.push(bar.pref, bar.forward);
  pieces.push(parts.guard, parts.allowActive, parts.allowHud, parts.session, parts.reset, parts.resolveOwner, router);
  pieces.push(variant === 'current'
    ? 'return { routeCanvasWheel, chromeBarWheelToBodyOn, forwardChromeBarWheelToCardBody };'
    : 'return { routeCanvasWheel };');
  const api = M.compileInEnv('', pieces.join('\n'), env);
  return { ...api, calls, state: env.state };
}

const observe = (consumed, calls) => (!consumed ? 'native' : calls.zoom ? 'zoom' : calls.pan ? 'pan' : 'swallowed');

// One wheel over a chrome bar (or a part of it) in one setup. The result is everything a person or the page could notice.
function runCase({ variant = 'current', rootClass = 'egd-result-card', mode = 'focus', pref = '', barWheel, sideDock = '', active = true, ev = {}, where = 'title', layerOn = true, leased = false, otherClass = 'egd-memo-card', drive = null }) {
  const card = buildScrollCard(rootClass, 'card');
  const other = buildScrollCard(otherClass, 'other');
  if (leased) card.root.dataset.egdCardLease = 'agent';
  classesOf(mode).forEach(c => card.root.classList.add(c));
  if (mode === 'split-primary') other.root.classList.add('egd-card-focus-split-secondary');
  if (mode === 'split-secondary') other.root.classList.add('egd-card-fullscreen');
  const chrome = M.buildChromeBar('card');
  const r = makeBarRouter({ variant, pref, barWheel, sideDock, layerOn, drive,
    state: { activeEntityId: active ? 'card' : 'other', ...stateOf(mode, card.root, other.root) },
    cards: [card.root, other.root] });
  const event = wheel(chrome[where], ev);
  const consumed = r.routeCanvasWheel(event);
  return {
    got: observe(consumed, r.calls),
    pan: r.calls.pan, zoom: r.calls.zoom, hum: r.calls.hum, lock: r.calls.lock,
    drive: r.calls.drive,
    cardTop: card.scroller ? card.scroller.scrollTop : null,
    otherTop: other.scroller ? other.scroller.scrollTop : null,
    prevented: Boolean(event.defaultPrevented),
  };
}
const sig = (o) => JSON.stringify(o);

// ---------------------------------------------------------------- matrix

const MODS = { plain: {}, ctrl: { ctrl: true }, meta: { meta: true }, shift: { shift: true }, alt: { alt: true } };
const DELTAS = { down: { dy: 120 }, horizontal: { dx: 120, dy: 0 }, lines: { dy: 3, mode: 1 } };
const expectedTop = (d) => {
  const px = d.mode === 1 ? d.dy * 20 : d.mode === 2 ? d.dy * Math.max(120, CLIENT_H * 0.72) : d.dy;
  return Math.max(0, Math.min(SCROLL_H - CLIENT_H, Math.round(TOP0 + px)));
};
// The cells where the flag changes anything: card fullscreen pane, unified wheel on, no modifier, a vertical delta, layer on, not agent-held.
const forwards = ({ rootClass, mode, pref, mods, delta, layerOn, leased }) => FULLSCREEN.has(mode) && pref !== 'off' && mods === 'plain'
  && (DELTAS[delta].dy || 0) !== 0 && layerOn && !leased && !(NO_CHROME_SCROLLER.has(rootClass) && rootClass !== 'egd-browser-card');

function* matrixCells({ wheres = ['title', 'button'] } = {}) {
  for (const { rootClass } of roots) {
    for (const mode of MODES) {
      for (const pref of ['', 'off']) {
        for (const active of [true, false]) {
          for (const mods of Object.keys(MODS)) {
            for (const where of wheres) {
              for (const layerOn of [true, false]) {
                for (const leased of [false, true]) {
                  for (const delta of Object.keys(DELTAS)) {
                    for (const sideDock of ['', 'on']) { // egdesk.sideDockWheel (Lane SIDEDOCKWHEEL, 임시 이름): Side-Dock bars stay out of this flag either way
                      yield { rootClass, mode, pref, active, mods, where, layerOn, leased, delta, sideDock };
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
const cellArgs = (c) => ({ rootClass: c.rootClass, mode: c.mode, pref: c.pref, sideDock: c.sideDock, active: c.active, where: c.where, layerOn: c.layerOn, leased: c.leased, ev: { ...MODS[c.mods], ...DELTAS[c.delta] } });
const cellName = (c) => `${c.rootClass} ${c.mode} pref=${c.pref || 'default'} ${c.active ? 'active' : 'inactive'} ${c.mods} ${c.delta} chrome-${c.where} layer=${c.layerOn ? 'on' : 'off'}${c.leased ? ' leased' : ''}${c.sideDock ? ' sideDockWheel=on' : ''}`;
const report = (rows) => rows.slice(0, 25).map(r => `  ${r}`).join('\n') + (rows.length > 25 ? `\n  ... +${rows.length - 25}` : '');

// ---------------------------------------------------------------- tests

test('1. the new code is in the source: flag default off, 임시 이름 comments, router line between the D2 and R3-M1 lines', () => {
  assert.ok(bar, 'the BARWHEEL pref reader and forward function are in the surface source');
  assert.match(src, /const CHROME_BAR_WHEEL_PREF = 'egdesk\.chromeBarWheel'; \/\/ 임시 이름\n/, 'the flag name carries the 임시 이름 comment');
  assert.match(src, /let chromeBarWheelCached = false; \/\/ 임시 이름\n/, 'the cached flag starts off');
  assert.match(src, /function chromeBarWheelToBodyOn\(\) \{ \/\/ 임시 이름\n/, 'pref reader: 임시 이름');
  assert.match(src, /function forwardChromeBarWheelToCardBody\(ev\) \{ \/\/ 임시 이름\n/, 'forward function: 임시 이름');
  // the flag is read through the one const only: no other code (or default) reads or sets it
  assert.equal([...src.matchAll(/['"`]egdesk\.chromeBarWheel['"`]/g)].length, 1, 'the flag string appears once, in the const');
  assert.equal([...src.matchAll(/\bCHROME_BAR_WHEEL_PREF\b/g)].length, 4, 'the const is used by the reader only (declaration + readSurfacePref + string and boolean re-reads)');
  assert.equal([...bar.pref.matchAll(/\bCHROME_BAR_WHEEL_PREF\b/g)].length, 4, 'all four uses are inside the cut reader');
  // the router: one gated line, between the D2 pane line and the unchanged R3-M1 line
  const d2 = core.router.indexOf("fullscreenPaneTakesWheel(ev.target.closest('.egd-canvas-card'))) return false;");
  const begin = core.router.indexOf(BEGIN_MARK), end = core.router.indexOf(END_MARK);
  const r3 = core.router.indexOf('// R3-M1:');
  assert.ok(d2 > 0 && d2 < begin && begin < end && end < r3, 'BARWHEEL block sits after the D2 line and before the R3-M1 block');
  const block = core.router.slice(begin, end);
  assert.match(block, /if \(typeof chromeBarWheelToBodyOn === 'function' && chromeBarWheelToBodyOn\(\) && typeof forwardChromeBarWheelToCardBody === 'function'\s*&& forwardChromeBarWheelToCardBody\(ev\)\) return true;/,
    'the router forwards only when the flag reads on and the forward function says it scrolled');
  assert.equal((block.match(/\breturn\b/g) || []).length, 1, 'the block has one exit, the forwarded one');
  // no new wheel router name (matrix test 2 keeps its list)
  const names = new Set([...src.matchAll(/\bconst (route\w*Wheel\w*) = /g)].map(m => m[1]));
  assert.deepEqual([...names].sort(), ['routeCanvasWheel', 'routeWheelToCanvas']);
});

test('2. the flag reads on only for on / 1 / true (string, JSON or boolean pref); unset and everything else is off', () => {
  const card = buildScrollCard('egd-result-card', 'card');
  const read = (barWheel) => makeBarRouter({ barWheel, state: {}, cards: [card.root] }).chromeBarWheelToBodyOn();
  for (const off of [undefined, '', 'off', '"off"', '0', '"0"', 'false', '"false"', 'no', '"maybe"', '{"a":1}', 'null', false]) {
    assert.equal(read(off), false, `${JSON.stringify(off)} reads off`);
  }
  for (const on of ['on', '"on"', ' ON ', '1', '"1"', 'true', '"true"', true]) {
    assert.equal(read(on), true, `${JSON.stringify(on)} reads on`);
  }
});

test('3. negative control: with the flag off (unset, "off", 0, false, boolean false) every chrome bar cell is the base HEAD router\'s result', (t) => {
  if (!headCore) { t.skip('git show HEAD unavailable'); return; }
  // The base is HEAD before this lane (the lane folder and the merge gate, patch applied but not committed). Once BARWHEEL is in HEAD
  // the same check runs as 3b (flag off = the router without the BARWHEEL lines), so other lanes' router work is not judged here.
  if (headSrc.includes('chromeBarWheelToBodyOn')) { t.skip('HEAD already has BARWHEEL: 3b keeps the off check'); return; }
  // text: the router minus the BARWHEEL lines is HEAD's router, byte for byte
  assert.equal(stripBarWheel(core.router), headCore.router, 'the only router change is the BARWHEEL block');
  assert.equal(core.fullscreenPane, headCore.fullscreenPane, 'fullscreenPaneTakesWheel unchanged');
  assert.equal(core.focusOrDock, headCore.focusOrDock, 'isCardInFocusOrSideDock unchanged');
  assert.equal(core.browserLock.sync, headCore.browserLock.sync, 'D3 Browser page lock (syncBrowserCardWheelLock) unchanged');
  // behaviour: every cell, flag off, against HEAD
  const rows = [];
  let cells = 0;
  for (const c of matrixCells()) {
    const want = sig(runCase({ variant: 'head', ...cellArgs(c) }));
    for (const barWheel of [undefined, '"off"']) {
      const got = sig(runCase({ variant: 'current', barWheel, ...cellArgs(c) }));
      cells++;
      if (got !== want) rows.push(`${cellName(c)} flag=${JSON.stringify(barWheel)}: got ${got}, HEAD ${want}`);
    }
  }
  assert.equal(cells, roots.length * MODES.length * 2 * 2 * 5 * 2 * 2 * 2 * 3 * 2 * 2, 'the whole off matrix ran');
  assert.equal(rows.length, 0, `\n${report(rows)}`);
  // the other off spellings on the fullscreen bar cells (where the flag would act)
  const spell = [];
  for (const barWheel of ['off', '0', 'false', '', false]) {
    for (const mode of [...FULLSCREEN]) {
      for (const where of ['title', 'grip', 'button', 'bar']) {
        for (const rootClass of ['egd-result-card', 'egd-chat-card', 'egd-browser-card']) {
          const args = { rootClass, mode, where };
          const got = sig(runCase({ variant: 'current', barWheel, ...args })), want = sig(runCase({ variant: 'head', ...args }));
          if (got !== want) spell.push(`${rootClass} ${mode} chrome-${where} flag=${JSON.stringify(barWheel)}: got ${got}, HEAD ${want}`);
        }
      }
    }
  }
  assert.equal(spell.length, 0, `\n${report(spell)}`);
  // the comparator is not blind: the same comparison with the flag on finds exactly the forwarding cells
  let differ = 0, expected = 0;
  for (const c of matrixCells()) {
    if (forwards(c)) expected++;
    if (sig(runCase({ variant: 'current', barWheel: 'on', ...cellArgs(c) })) !== sig(runCase({ variant: 'head', ...cellArgs(c) }))) differ++;
  }
  assert.ok(expected > 0, 'there are forwarding cells');
  assert.equal(differ, expected, 'flag on differs from HEAD in the forwarding cells and nowhere else');
});

test('3b. negative control without git: flag off equals the same router with the BARWHEEL lines taken out', () => {
  const rows = [];
  for (const c of matrixCells({ wheres: ['title'] })) {
    const want = sig(runCase({ variant: 'stripped', ...cellArgs(c) }));
    const got = sig(runCase({ variant: 'current', ...cellArgs(c) }));
    if (got !== want) rows.push(`${cellName(c)}: got ${got}, without BARWHEEL ${want}`);
  }
  assert.equal(rows.length, 0, `\n${report(rows)}`);
  // and the stripped router still has the R3-M1 line the matrix test pins
  assert.match(stripBarWheel(core.router), /fullscreenPaneTakesWheel\(\(typeof cardChromeLayerModule !== 'undefined' \? cardChromeLayerModule : null\)\?\.resolveCardFromChromeTarget\?\.\(ev\.target, document\)\?\.card \|\| null\)\) return false;/);
});

test('4. flag on: the forwarding cells scroll the bar\'s card body and swallow the wheel; every other cell is the flag-off result', () => {
  const rows = [];
  let forwarded = 0;
  for (const c of matrixCells()) {
    const off = runCase({ variant: 'current', ...cellArgs(c) });
    const on = runCase({ variant: 'current', barWheel: 'on', ...cellArgs(c) });
    if (!forwards(c)) {
      if (sig(on) !== sig(off)) rows.push(`${cellName(c)}: flag on changed a cell it must not touch: on ${sig(on)}, off ${sig(off)}`);
      continue;
    }
    forwarded++;
    if (off.got !== 'native' || off.cardTop !== (off.cardTop === null ? null : TOP0)) rows.push(`${cellName(c)}: flag off is not the R3FIX ignore (${sig(off)})`);
    const isBrowser = c.rootClass === 'egd-browser-card';
    const want = {
      got: 'swallowed', pan: 0, zoom: 0, hum: 0, lock: 0,
      drive: isBrowser ? [{ cardId: 'card', mode: 'by', value: Math.round((expectedTop(DELTAS[c.delta]) - TOP0) * 1.35) }] : [],
      cardTop: isBrowser ? null : expectedTop(DELTAS[c.delta]),
      otherTop: TOP0,
      prevented: false,
    };
    if (sig(on) !== sig(want)) rows.push(`${cellName(c)}: got ${sig(on)}, want ${sig(want)}`);
  }
  assert.ok(forwarded > 0);
  assert.equal(rows.length, 0, `\n${report(rows)}`);
});

test('5. flag on, explicit rows: Focus, maximized and both split panes; every part of the bar; up, down, lines, pages, clamped at the ends', () => {
  const rows = [];
  for (const mode of [...FULLSCREEN]) {
    for (const active of [true, false]) {
      for (const where of ['title', 'grip', 'button', 'bar']) {
        for (const [ev, top] of [[{ dy: 120 }, 420], [{ dy: -120 }, 180], [{ dy: 3, mode: 1 }, 360], [{ dy: 1, mode: 2 }, 588], [{ dy: 5000 }, 1600], [{ dy: -5000 }, 0], [{ dx: 30, dy: 50 }, 350]]) {
          const r = runCase({ barWheel: 'on', mode, active, where, ev });
          if (r.got !== 'swallowed' || r.cardTop !== top || r.otherTop !== TOP0 || r.pan || r.zoom) {
            rows.push(`${mode} ${active ? 'active' : 'inactive'} chrome-${where} ${JSON.stringify(ev)}: got ${r.got}, top ${r.cardTop} (want swallowed, ${top}), other ${r.otherTop}, pan ${r.pan}, zoom ${r.zoom}`);
          }
        }
      }
    }
  }
  assert.equal(rows.length, 0, `\n${report(rows)}`);
});

test('6. flag on, 2분할 대상 카드: a wheel over a split pane\'s bar scrolls that pane\'s body only, active or not', () => {
  const rows = [];
  for (const activeId of ['primary', 'secondary', 'third']) {
    for (const barOf of ['primary', 'secondary', 'third']) {
      const primary = buildScrollCard('egd-chat-card', 'primary');
      const secondary = buildScrollCard('egd-result-card', 'secondary');
      const third = buildScrollCard('egd-memo-card', 'third'); // on the Desk behind the split
      primary.root.classList.add('egd-card-fullscreen');
      secondary.root.classList.add('egd-card-focus-split-secondary');
      const cards = { primary, secondary, third };
      const r = makeBarRouter({ barWheel: 'on', cards: [primary.root, secondary.root, third.root],
        state: { activeEntityId: activeId, cardFullscreen: { cardId: 'primary', mode: 'focus', split: { cardId: 'secondary' } } } });
      const chrome = M.buildChromeBar(barOf);
      const got = observe(r.routeCanvasWheel(wheel(chrome.title, { dy: 120 })), r.calls);
      const tops = Object.fromEntries(Object.entries(cards).map(([k, v]) => [k, v.scroller.scrollTop]));
      const want = barOf === 'third'
        ? { got: 'pan', tops: { primary: TOP0, secondary: TOP0, third: TOP0 } } // a Desk card's bar: the stage pan, as before
        : { got: 'swallowed', tops: { primary: TOP0, secondary: TOP0, third: TOP0, [barOf]: TOP0 + 120 } };
      if (got !== want.got || sig(tops) !== sig(want.tops)) rows.push(`active=${activeId} bar of ${barOf}: got ${got} ${sig(tops)}, want ${want.got} ${sig(want.tops)}`);
    }
  }
  assert.equal(rows.length, 0, `\n${report(rows)}`);
});

test('7. flag on, 줌 휠 불변: Ctrl/⌘+wheel over a bar zooms the camera exactly as with the flag off, and no body moves', () => {
  const rows = [];
  for (const rootClass of ['egd-result-card', 'egd-chat-card', 'egd-browser-card']) {
    for (const mode of MODES) {
      for (const mods of ['ctrl', 'meta']) {
        for (const where of ['title', 'grip', 'button', 'bar']) {
          for (const ev of [{ dy: 120 }, { dy: -120 }, { dy: 3, mode: 1 }]) {
            const args = { rootClass, mode, where, ev: { ...MODS[mods], ...ev } };
            const on = runCase({ barWheel: 'on', ...args }), off = runCase({ ...args });
            const fullscreen = FULLSCREEN.has(mode);
            const want = fullscreen || mods === 'ctrl' ? 'zoom' : 'pan'; // meta pans on the Desk / Side-Dock (base rule)
            if (sig(on) !== sig(off) || on.got !== want || on.drive.length || (on.cardTop !== null && on.cardTop !== TOP0)) {
              rows.push(`${rootClass} ${mode} ${mods} chrome-${where} ${JSON.stringify(ev)}: on ${sig(on)}, off ${sig(off)}, want ${want}`);
            }
          }
        }
      }
    }
  }
  assert.equal(rows.length, 0, `\n${report(rows)}`);
});

test('8. flag on keeps the old route where it must: Desk, Side-Dock, layer off, unified wheel off, agent-held, horizontal, Shift/Alt, no scroller, orphan bar', () => {
  const kept = [];
  const same = (label, args) => { const on = runCase({ barWheel: 'on', ...args }), off = runCase(args); if (sig(on) !== sig(off)) kept.push(`${label}: on ${sig(on)}, off ${sig(off)}`); return on; };
  if (same('desk', { mode: 'desk' }).got !== 'pan') kept.push('desk: not the stage pan');
  if (same('side-dock', { mode: 'side-dock' }).got !== 'pan') kept.push('side-dock: not the stage pan');
  for (const where of ['title', 'button']) { // decision 12's flag on: a Side-Dock bar keeps its own rule (no stage pan, nothing forwarded by this flag)
    const r = same(`side-dock sideDockWheel=on chrome-${where}`, { mode: 'side-dock', sideDock: 'on', where });
    if (r.got !== 'native' || r.cardTop !== TOP0) kept.push(`side-dock sideDockWheel=on chrome-${where}: not the SIDEDOCKWHEEL rule (${sig(r)})`);
  }
  for (const mode of [...FULLSCREEN]) {
    if (same(`${mode} layer off`, { mode, layerOn: false }).got !== 'pan') kept.push(`${mode} layer off: not the old stage pan`);
    if (same(`${mode} unified off`, { mode, pref: 'off' }).got !== 'pan') kept.push(`${mode} unified off: not the old stage pan`);
    if (same(`${mode} agent-held`, { mode, leased: true }).got !== 'pan') kept.push(`${mode} agent-held: not the stage pan`);
    for (const [label, ev] of [['horizontal', { dx: 120, dy: 0 }], ['shift', { shift: true }], ['alt', { alt: true }], ['zero', { dy: 0 }]]) {
      const r = same(`${mode} ${label}`, { mode, ev });
      if (r.got !== 'native' || r.cardTop !== TOP0) kept.push(`${mode} ${label}: not the R3FIX ignore (${sig(r)})`);
    }
    for (const rootClass of ['egd-terminal-card', 'egd-ontology-card']) {
      const r = same(`${mode} ${rootClass}`, { mode, rootClass });
      if (r.got !== 'native') kept.push(`${mode} ${rootClass} (no chrome-side scroller): not the R3FIX ignore (${sig(r)})`);
    }
  }
  // a bar whose card is gone, and a bar of a card that is not the fullscreen one
  {
    const card = buildScrollCard('egd-result-card', 'card');
    for (const [label, barId, fsId] of [['orphan bar', 'gone', 'card'], ['bar of a card outside the Focus view', 'card', 'unrelated']]) {
      const results = ['on', undefined].map((barWheel) => {
        const r = makeBarRouter({ barWheel, cards: [card.root], state: { activeEntityId: 'card', cardFullscreen: { cardId: fsId, mode: 'focus', split: null } } });
        return observe(r.routeCanvasWheel(wheel(M.buildChromeBar(barId).title)), r.calls);
      });
      if (results[0] !== 'pan' || results[1] !== 'pan') kept.push(`${label}: on ${results[0]}, off ${results[1]} (want pan, pan)`);
    }
    if (card.scroller.scrollTop !== TOP0) kept.push('a body moved for a bar that is not its Focus bar');
  }
  // the card body itself and its header keep the native Focus scroll (the forward never runs for targets inside the card)
  for (const mode of [...FULLSCREEN]) {
    for (const part of ['body', 'header', 'scroller']) {
      const results = ['on', undefined].map((barWheel) => {
        const card = buildScrollCard('egd-result-card', 'card');
        const other = buildScrollCard('egd-memo-card', 'other');
        classesOf(mode).forEach(c => card.root.classList.add(c));
        const r = makeBarRouter({ barWheel, cards: [card.root, other.root], state: { activeEntityId: 'card', ...stateOf(mode, card.root, other.root) } });
        return `${observe(r.routeCanvasWheel(wheel(card[part])), r.calls)} top=${card.scroller.scrollTop}`;
      });
      if (results[0] !== results[1] || results[0] !== `native top=${TOP0}`) kept.push(`${mode} card ${part}: on ${results[0]}, off ${results[1]} (want native, untouched by the router)`);
    }
  }
  assert.equal(kept.length, 0, `\n${report(kept)}`);
});

test('9. Browser card (iframe pages): the D3 page lock is never touched; the top document scrolls through the rail\'s actor path, coalesced while a query is in flight', async () => {
  // source: the forward function names no lock call and goes through driveBrowserCardScroll only for an unlocked (Focus surface) card
  assert.doesNotMatch(bar.forward, /WheelLock|setBrowserWheelLock|SetWheelLock|sendAsyncMessage|dispatchEvent/, 'no lock call, no synthetic event into the page');
  assert.match(bar.forward, /isCardInFocusOrSideDock\(card\)\) return false;/, 'a locked (Desk) page is never driven');
  assert.match(bar.forward, /driveBrowserCardScroll\(card, \{ mode: 'by', value \}\)/, 'the same actor query the Desk rail uses');
  // lock predicate of the page is the Desk/Focus one: the panes the forward reaches are unlocked
  assert.match(core.browserLock.sync, /const locked = deskCanvasWheelUnifiedOn\(\) && !isCardInFocusOrSideDock\(card\);/);
  for (const mode of [...FULLSCREEN]) {
    const r = runCase({ barWheel: 'on', rootClass: 'egd-browser-card', mode });
    assert.equal(r.got, 'swallowed', `${mode}: the Browser bar wheel goes to the page`);
    assert.equal(r.lock, 0, `${mode}: the page lock is not touched`);
    assert.deepEqual(r.drive, [{ cardId: 'card', mode: 'by', value: 162 }], `${mode}: one actor scroll, 120 x 1.35`);
  }
  // in flight: later wheels add up and go as one query after the first answers
  let release;
  const sent = [];
  const drive = (card, payload) => { sent.push(payload.value); return new Promise((resolve) => { release = resolve; }); };
  const card = buildScrollCard('egd-browser-card', 'card');
  card.root.classList.add('egd-card-fullscreen');
  const r = makeBarRouter({ barWheel: 'on', drive, cards: [card.root], state: { activeEntityId: 'card', cardFullscreen: { cardId: 'card', mode: 'focus', split: null } } });
  const chrome = M.buildChromeBar('card');
  for (let i = 0; i < 4; i++) assert.equal(r.routeCanvasWheel(wheel(chrome.title, { dy: 40 })), true);
  assert.deepEqual(sent, [54], 'one query in flight');
  release({ scrollTop: 54 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [54, 162], 'the three wheels that came during the query go as one');
  release({ scrollTop: 216 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [54, 162], 'nothing left over');
  // a query that fails does not wedge the next wheel
  const failing = [];
  const r2 = makeBarRouter({ barWheel: 'on', drive: (c, p) => { failing.push(p.value); return Promise.reject(new Error('actor gone')); }, cards: [card.root],
    state: { activeEntityId: 'card', cardFullscreen: { cardId: 'card', mode: 'focus', split: null } } });
  r2.routeCanvasWheel(wheel(chrome.title, { dy: 40 }));
  await new Promise((resolve) => setImmediate(resolve));
  r2.routeCanvasWheel(wheel(chrome.title, { dy: 40 }));
  assert.deepEqual(failing, [54, 54], 'a rejected query frees the slot');
});

test('10. without the chrome layer module or the rail module the forward does nothing and the old route stays', () => {
  const card = buildScrollCard('egd-result-card', 'card');
  card.root.classList.add('egd-card-fullscreen');
  const state = { activeEntityId: 'card', cardFullscreen: { cardId: 'card', mode: 'focus', split: null } };
  const r = makeBarRouter({ barWheel: 'on', cards: [card.root], state });
  // simulate the rail module missing: a fresh router whose ChromeUtils import throws
  const noRail = M.compileInEnv('', [core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane, bar.pref, bar.forward, 'return forwardChromeBarWheelToCardBody;'].join('\n'), {
    state, document: { getElementById: (id) => (id === 'card' ? card.root : null) }, Element: M.FakeEl, performance: { now: () => 1e9 },
    readSurfacePref: (key) => (key === PREF ? 'on' : ''), cardChromeLayerOn: () => true, cardChromeLayerModule: ChromeLayer,
    ChromeUtils: { importESModule: () => { throw new Error('no module'); } },
  });
  assert.equal(noRail(wheel(M.buildChromeBar('card').title)), false, 'no rail module: nothing forwarded');
  assert.equal(card.scroller.scrollTop, TOP0);
  const noLayer = M.compileInEnv('', [core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane, bar.pref, bar.forward, 'return forwardChromeBarWheelToCardBody;'].join('\n'), {
    state, document: { getElementById: (id) => (id === 'card' ? card.root : null) }, Element: M.FakeEl, performance: { now: () => 1e9 },
    readSurfacePref: (key) => (key === PREF ? 'on' : ''), cardChromeLayerOn: () => true,
    ChromeUtils: { importESModule: () => ScrollRail },
  });
  assert.equal(noLayer(wheel(M.buildChromeBar('card').title)), false, 'no chrome layer module: nothing forwarded');
  assert.equal(card.scroller.scrollTop, TOP0);
  assert.equal(r.forwardChromeBarWheelToCardBody(wheel(M.buildChromeBar('card').title)), true, 'with both modules the same wheel is forwarded');
  assert.equal(card.scroller.scrollTop, TOP0 + 120);
});
