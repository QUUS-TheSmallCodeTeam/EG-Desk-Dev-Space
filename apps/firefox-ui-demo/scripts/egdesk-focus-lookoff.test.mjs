// 임시 이름 (Lane LOOKOFFFOCUS, 기본 꺼짐): EGDESK_FOCUS_LOOKOFF / focusLookOff 확인.
//   1. 플래그 등록(기본 꺼짐, 정확히 === 'on' 일 때만)과 화면 연결, 능력 판정 진리표
//   2. 룩 꺼짐 주입 CSS 위생: 룩 꺼짐 + 플래그 루트 속성으로만 한정, 색 리터럴·--egdv-* 토큰·outline:none 없음,
//      기본 :root 에 있는 --egd-* 토큰만 사용, 알약·종료 단추·메뉴·자석 포트 자리 규칙 포함
//   3. 가짜 DOM 수명 주기: 플래그 끔 음성 대조(속성·<style> 없음), 켬(한 번만 붙음), 다시 끔(흔적 없음)
//   4. CSS 파일 무변경 확인: 동결 구간과 V9 블록에는 이 플래그 규칙이 없고 주입 경로로만 들어간다
//   5. 헤드리스 Gecko 계산 스타일 증명(1280x720): 룩 꺼짐 + 플래그 끔은 종료 단추가 화면 밖인 지금 결함 그대로이고 포트는 CSS가 감춰 띠가 없음,
//      룩 꺼짐 + 플래그 켬은 알약이 화면 아래 가운데 안에 있고 포트가 흐름 밖, 룩 켬은 플래그와 무관하게 같은 값
//   6. 실제 focusStageSyncFrame 본문을 꺼내 돌린 동작 시험: 룩 꺼짐(옛 1배 경로) + 플래그 켬일 때만 알약 자리만큼 카드 아래를 비우고
//      (단일·2분할, 알약이 숨겨진 채 시작해도 같은 값, 숨김 상태 복원), 플래그 끔·크게 보기·룩 켬(1배·카메라 경로)은 그대로
//   7. (Lane LOOKOFFSPLIT) 2분할 오른쪽 칸 카드·구분선 자리 규칙: 선택자가 룩 꺼짐 + 플래그로 한정되고 룩 켬이 되살리는 규칙(여섯 속성·머리줄 모서리·구분선 자리)과 같은 선택자 모양·같은 값,
//      구분선 바탕·선·손잡이·가리킴 색은 넣지 않음
//   8. (Lane LOOKOFFSPLIT) 헤드리스 Gecko 증명(1280x720, 실제 분할 컨트롤이 만든 구분선): 룩 꺼짐 + 플래그 끔은 오른쪽 칸이 숨겨지고 구분선이 화면 아래인 지금 결함 그대로,
//      이전 주입 규칙만 켠 대조도 같은 결함, 플래그 켬은 오른쪽 칸이 칸 크기대로 보이고 구분선이 두 칸 사이에서 눌리고 끌리며 겹침 0, 룩 켬은 플래그와 무관하게 같은 값
//   9. (Lane LOOKOFFSPLIT, 후속) 오른쪽 칸 카드 최소 크기 규칙: 룩 켬 CSS 29239행(min-width/min-height 0)의 오른쪽 칸 가지와 같은 값·같은 선택자 모양이고 왼쪽 칸은 건드리지 않음,
//      헤드리스 Gecko 1280·1024·800 폭에서 실제 구분선 끌기 처리기로 75% 까지 끌면 오른쪽 카드가 칸 안에 들어오고(이 규칙만 빼면 넘침), 플래그 끈과 룩 켬은 같은 값
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as CameraFocus from '../overlay/resources/EGDeskCameraFocus.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJsPath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');
const surfaceJs = readFileSync(surfaceJsPath, 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
const focusStageSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskFocusStage.sys.mjs'), 'utf8');
const focusStageDataUrl = `data:text/javascript;base64,${Buffer.from(focusStageSrc, 'utf8').toString('base64')}`;

const REQUIRED_PREFIX = /^:root:not\(\.egd-design-virtual\)\[data-egd-focus-lookoff="1"\]/;

function createMockDoc({ withHead = true } = {}) {
  const byId = new Map();
  class MockEl {
    constructor(tag, ns = null) {
      this.tagName = String(tag).toUpperCase();
      this.namespaceURI = ns;
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this._id = '';
      this.textContent = '';
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) byId.set(this._id, this);
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'id') this.id = v; }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    hasAttribute(k) { return this.attrs.has(k); }
    appendChild(child) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.children.push(child);
      if (child._id) byId.set(child._id, child);
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const list = this.parentNode.children;
      const i = list.indexOf(this);
      if (i >= 0) list.splice(i, 1);
      this.parentNode = null;
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
  }
  const documentElement = new MockEl('html');
  const head = withHead ? new MockEl('head') : null;
  if (head) documentElement.appendChild(head);
  const created = [];
  const doc = {
    documentElement,
    head,
    getElementById: (id) => byId.get(id) || null,
    createElementNS: (ns, tag) => { const el = new MockEl(tag, ns); created.push(el); return el; },
    createElement: (tag) => { const el = new MockEl(tag); created.push(el); return el; },
  };
  return { doc, created, countById: (id) => [...byId.keys()].filter((k) => k === id).length };
}

test('1. Flag registration (default OFF): EGDESK_FOCUS_LOOKOFF strictly gated on === "on" and wired in surface', () => {
  execFileSync(process.execPath, ['--check', surfaceJsPath], { encoding: 'utf8' });
  assert.equal(FocusStage.FOCUS_LOOKOFF_FLAG, 'EGDESK_FOCUS_LOOKOFF');
  assert.equal(FocusStage.FOCUS_LOOKOFF_CAPABILITY, 'focusLookOff');
  assert.equal(FocusStage.FOCUS_LOOKOFF_ROOT_ATTR, 'data-egd-focus-lookoff');
  assert.equal(FocusStage.FOCUS_LOOKOFF_STYLE_ID, 'egd-focus-lookoff-style');
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_FOCUS_LOOKOFF'), 'registered in BRIDGE_COMPOSITION.notReproduced.flags');

  const capLine = bridgeSrc
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('...(') && l.includes('process.env.EGDESK_FOCUS_LOOKOFF') && l.includes('{ focusLookOff: true }'));
  assert.ok(capLine, 'codex-bridge-server advertises focusLookOff strictly when EGDESK_FOCUS_LOOKOFF === "on"');
  const expr = capLine.replace(/^\.\.\./, '').replace(/,$/, '');
  const evalCap = (env) => Function('process', `return (${expr});`)({ env });
  for (const offVal of [undefined, '', 'off', '0', 'false', 'no', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap({ EGDESK_FOCUS_LOOKOFF: offVal }), {}, `${String(offVal)} omits focusLookOff`);
  }
  assert.deepEqual(evalCap({ EGDESK_FOCUS_LOOKOFF: 'on' }), { focusLookOff: true }, '=on enables focusLookOff');

  assert.equal(FocusStage.isFocusLookOffCapEnabled(null), false);
  assert.equal(FocusStage.isFocusLookOffCapEnabled({}), false);
  assert.equal(FocusStage.isFocusLookOffCapEnabled({ capabilities: {} }), false);
  assert.equal(FocusStage.isFocusLookOffCapEnabled({ capabilities: { focusLookOff: false } }), false);
  assert.equal(FocusStage.isFocusLookOffCapEnabled({ capabilities: { focusLookOff: 'on' } }), false);
  assert.equal(FocusStage.isFocusLookOffCapEnabled({ capabilities: { focusLookOff: true } }), true);

  assert.match(surfaceJs, /let focusLookOffCapEnabled = false;/);
  assert.match(surfaceJs, /FocusStage\.isFocusLookOffCapEnabled\(bridgeState\)/);
  assert.match(surfaceJs, /bridgeState\.capabilities\.focusLookOff === true/);
  assert.match(surfaceJs, /FocusStage\?\.syncFocusLookOffStyle\?\.\(document, focusLookOffCapEnabled\)/);
  assert.equal(surfaceJs.split('egd-design-virtual').length - 1, 0, 'surface JS keeps the look class literal inside modules');
});

test('2. Look-OFF CSS hygiene: scoped to Look OFF + flag attr, token-only, focus outlines kept, capsule/exit/menu/port placement rules present', () => {
  const css = FocusStage.buildFocusLookOffCss();
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero color literals');
  assert.doesNotMatch(bare, /--egdv-/i, 'zero Look-ON-only --egdv-* tokens');
  assert.doesNotMatch(bare, /!important/, 'no !important');

  const lookBeginIdx = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(lookBeginIdx > 0);
  const baseCss = surfaceCss.slice(0, lookBeginIdx);
  const baseDefinedTokens = new Set([...baseCss.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const usedTokens = [...new Set([...bare.matchAll(/var\((--[a-z0-9-]+)/gi)].map((m) => m[1]))];
  assert.ok(usedTokens.length >= 8, `uses base --egd-* tokens (${usedTokens.length})`);
  for (const tok of usedTokens) {
    assert.ok(tok.startsWith('--egd-'), `only --egd-* tokens (${tok})`);
    assert.ok(baseDefinedTokens.has(tok), `token ${tok} must be defined in base :root (Look OFF)`);
  }

  const rules = readCssRules(css);
  assert.ok(rules.length >= 20, `rule count (${rules.length})`);
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(sel, REQUIRED_PREFIX, `selector must be scoped to Look OFF + flag ON: ${sel}`);
    }
    for (const [prop, rawVal] of rule.declarations) {
      const val = String(rawVal || '').trim();
      if (prop === 'outline' || prop === 'outline-width' || prop === 'outline-style') {
        assert.doesNotMatch(val, /^(?:none|0)\b/i, `must not strip focus outlines (${prop}: ${val})`);
      }
    }
  }
  const decl = (selectorPart, prop) => {
    const rule = rules.find((r) => r.selectors.some((s) => s.endsWith(selectorPart)));
    assert.ok(rule, `rule for ${selectorPart}`);
    const hit = rule.declarations.find(([p]) => p === prop);
    return hit ? String(hit[1]).trim() : null;
  };
  // capsule: fixed at the bottom center inside the viewport
  assert.equal(decl(' #egd-focus-capsule', 'position'), 'fixed');
  assert.equal(decl(' #egd-focus-capsule', 'bottom'), '14px');
  assert.equal(decl(' #egd-focus-capsule', 'top'), 'auto');
  // capsule hidden outside focus / initial browser / [hidden]
  assert.ok(rules.some((r) => r.selectors.some((s) => s.endsWith(' #egd-focus-capsule[hidden]'))
    && r.declarations.some(([p, v]) => p === 'display' && String(v).trim() === 'none')), 'capsule [hidden] stays hidden');
  assert.ok(rules.some((r) => r.selectors.some((s) => /:not\(\.egd-card-focus-active\) #egd-focus-capsule$/.test(s))), 'capsule hidden outside Focus View');
  // buttons inside the capsule (incl. the exit pill) drop their own fixed placement and transform
  const btnRule = rules.find((r) => r.selectors.some((s) => s.includes(' #egd-focus-capsule > :is(') && s.includes('#egd-focus-view-exit') && !s.includes(':hover') && !s.includes(':focus-visible')));
  assert.ok(btnRule, 'capsule button rule includes the exit pill');
  assert.deepEqual(
    Object.fromEntries(btnRule.declarations.filter(([p]) => ['position', 'transform', 'left', 'bottom'].includes(p)).map(([p, v]) => [p, String(v).trim()])),
    { position: 'static', transform: 'none', left: 'auto', bottom: 'auto' },
  );
  // menus fixed above the capsule and hidden by [hidden]
  assert.ok(rules.some((r) => r.selectors.some((s) => s.endsWith(' :is(#egd-focus-split-menu, #egd-focus-switcher-menu)'))
    && r.declarations.some(([p, v]) => p === 'position' && String(v).trim() === 'fixed')), 'menus fixed');
  assert.ok(rules.some((r) => r.selectors.some((s) => s.endsWith(' :is(#egd-focus-split-menu, #egd-focus-switcher-menu)[hidden]'))), 'menus [hidden] rule');
  // desk ports: out of the card flow, edge-anchored, clipped at rest, hidden in focus/fullscreen/side dock
  assert.equal(decl(' .egd-desk-port', 'display'), 'block', 'the stylesheet hides them where this flag is off');
  assert.equal(decl(' .egd-desk-port', 'position'), 'absolute');
  assert.equal(decl(' .egd-desk-port', 'clip-path'), 'circle(0% at 50% 50%)');
  assert.equal(decl(' .egd-desk-port-left', 'left'), '-7px');
  assert.equal(decl(' .egd-desk-port-right', 'right'), '-7px');
  assert.equal(decl(' .egd-desk-port-top', 'top'), '-7px');
  assert.equal(decl(' .egd-desk-port-bottom', 'bottom'), '-7px');
  const portHide = rules.find((r) => r.selectors.some((s) => s.includes('.egd-card-focus-active') && s.endsWith(' .egd-desk-port')));
  assert.ok(portHide && portHide.declarations.some(([p, v]) => p === 'display' && String(v).trim() === 'none'), 'ports hidden in Focus View like Look ON');
  assert.ok(portHide.selectors.some((s) => s.endsWith(' #egd-side-dock .egd-desk-port')), 'ports hidden in the side dock like Look ON');
});

test('3. Mock DOM lifecycle: flag OFF negative control, ON attaches once, OFF removes every trace', () => {
  const { doc, created, countById } = createMockDoc();
  const root = doc.documentElement;
  const id = FocusStage.FOCUS_LOOKOFF_STYLE_ID;
  const attr = FocusStage.FOCUS_LOOKOFF_ROOT_ATTR;

  // OFF (default): nothing attached
  assert.equal(FocusStage.syncFocusLookOffStyle(doc, false), false);
  assert.equal(FocusStage.syncFocusLookOffStyle(doc, undefined), false);
  assert.equal(FocusStage.syncFocusLookOffStyle(doc, 'on'), false, 'only boolean true enables');
  assert.equal(root.getAttribute(attr), null);
  assert.equal(doc.getElementById(id), null);
  assert.equal(created.length, 0, 'flag OFF creates no element');

  // ON: one style under <head>, XHTML namespace, root attr = "1"
  assert.equal(FocusStage.syncFocusLookOffStyle(doc, true), true);
  const styleEl = doc.getElementById(id);
  assert.ok(styleEl);
  assert.equal(styleEl.tagName, 'STYLE');
  assert.equal(styleEl.namespaceURI, 'http://www.w3.org/1999/xhtml');
  assert.equal(styleEl.parentNode, doc.head);
  assert.equal(styleEl.textContent, FocusStage.buildFocusLookOffCss());
  assert.equal(root.getAttribute(attr), '1');
  // idempotent
  assert.equal(FocusStage.syncFocusLookOffStyle(doc, true), true);
  assert.equal(created.length, 1, 'second ON reuses the same <style>');
  assert.equal(countById(id), 1);
  assert.equal(doc.head.children.filter((c) => c.id === id).length, 1);

  // OFF again: no trace
  assert.equal(FocusStage.syncFocusLookOffStyle(doc, false), false);
  assert.equal(root.getAttribute(attr), null);
  assert.equal(doc.getElementById(id), null);
  assert.equal(doc.head.children.length, 0);

  // no <head> (XUL-like root): mounts on the root element; null doc is a no-op
  const bare = createMockDoc({ withHead: false });
  assert.equal(FocusStage.syncFocusLookOffStyle(bare.doc, true), true);
  assert.equal(bare.doc.getElementById(id)?.parentNode, bare.doc.documentElement);
  assert.equal(FocusStage.syncFocusLookOffStyle(bare.doc, false), false);
  assert.equal(bare.doc.getElementById(id), null);
  assert.equal(FocusStage.syncFocusLookOffStyle(null, true), false);
});

test('4. CSS file untouched by this flag: no focus-lookoff rule in the stylesheet (frozen 1..17856 and V9 blocks keep their own rules)', () => {
  assert.equal(surfaceCss.includes('data-egd-focus-lookoff'), false, 'flag rules live only in the injected style');
  assert.equal(surfaceCss.includes('egd-focus-lookoff-style'), false);
  // Look ON placement rules this flag mirrors still exist and stay Look-ON scoped
  assert.match(surfaceCss, /:root\.egd-design-virtual #egd-focus-capsule \{\n\s*position: fixed;/);
  assert.match(surfaceCss, /:root\.egd-design-virtual \.egd-desk-port \{\n\s*position: absolute;/);
  assert.match(surfaceCss, /^:root:not\(\.egd-design-virtual\) \.egd-desk-port \{ display: none; \}$/m);
  // base (Look OFF) exit pill rule unchanged: fixed, left 50%, bottom 14px, translateX(-50%)
  assert.match(surfaceCss, /#egd-focus-view-exit \{\n\s*position: fixed;\n\s*left: 50%;\n\s*bottom: 14px;\n\s*z-index: 99999;\n\s*transform: translateX\(-50%\);/);
});

test('5. Headless Gecko proof (1280x720): Look OFF flag OFF keeps the pill off screen and shows no ports, flag ON puts the pill on screen and ports on the edges, Look ON identical either way', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'focus-lookoff-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const result = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';
    const FS = await import(${JSON.stringify(focusStageDataUrl)});
    const root = document.documentElement;

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:relative; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; inset:0; transform-origin:0 0; transform:translate(0px, 0px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const card = document.createElement('section');
    card.id = 'card-memo';
    card.className = 'egd-canvas-card egd-memo-card';
    card.style.cssText = 'position:absolute; left:80px; top:80px; width:420px; height:360px; display:flex; flex-direction:column; box-sizing:border-box;';
    card.innerHTML = '<div class="egd-card-header" style="flex:none; height:32px;">memo</div>'
      + '<div class="egd-card-body" style="flex:1 1 auto; min-height:0;"><textarea class="egd-memo-text" style="width:100%; height:100%; box-sizing:border-box;"></textarea></div>';
    for (const side of ['left', 'right', 'top', 'bottom']) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'egd-desk-port egd-desk-port-' + side;
      btn.setAttribute('data-port-side', side);
      card.appendChild(btn);
    }
    layer.appendChild(card);

    // Desk tools layer after the canvas, like the HUD parent: the capsule keeps the inline left/transform from syncSideDockTriggers.
    const tools = document.createElement('div');
    tools.id = 'egd-desk-tools-mock';
    document.body.appendChild(tools);
    const capsule = document.createElement('div');
    capsule.id = 'egd-focus-capsule';
    capsule.className = 'egd-focus-capsule';
    capsule.setAttribute('role', 'toolbar');
    const switcher = document.createElement('button');
    switcher.id = 'egd-focus-switcher-btn';
    switcher.type = 'button';
    switcher.textContent = 'cards';
    const exit = document.createElement('button');
    exit.id = 'egd-focus-view-exit';
    exit.type = 'button';
    exit.textContent = 'exit';
    capsule.append(switcher, exit);
    tools.appendChild(capsule);
    capsule.style.left = 'calc(0px + (100vw - 0px) / 2)';
    capsule.style.right = 'auto';
    capsule.style.transform = 'translateX(-50%)';
    capsule.style.maxWidth = 'calc(100vw - 36px)';

    const r = (el) => { const b = el.getBoundingClientRect(); return { left: Math.round(b.left * 10) / 10, top: Math.round(b.top * 10) / 10, right: Math.round(b.right * 10) / 10, bottom: Math.round(b.bottom * 10) / 10, width: Math.round(b.width * 10) / 10, height: Math.round(b.height * 10) / 10 }; };
    const inView = (b) => b.width > 0 && b.height > 0 && b.left >= 0 && b.top >= 0 && b.right <= 1280 && b.bottom <= 720;
    const ports = () => [...card.querySelectorAll(':scope > .egd-desk-port')].map((p) => { const cs = getComputedStyle(p); return { side: p.dataset.portSide, position: cs.position, display: cs.display, clipPath: cs.clipPath, rect: r(p) }; });
    const band = (list) => {
      const inFlow = list.filter((p) => p.display !== 'none' && p.position !== 'absolute' && p.position !== 'fixed' && p.rect.height > 0);
      if (!inFlow.length) return 0;
      return Math.round((Math.max(...inFlow.map((p) => p.rect.bottom)) - Math.min(...inFlow.map((p) => p.rect.top))) * 10) / 10;
    };
    const snap = (label) => {
      root.classList.add('egd-card-focus-active');
      capsule.hidden = false;
      const capCs = getComputedStyle(capsule);
      const exitCs = getComputedStyle(exit);
      const focusState = { capsule: r(capsule), capsulePosition: capCs.position, exit: r(exit), exitPosition: exitCs.position, exitInView: inView(r(exit)), capsuleInView: inView(r(capsule)), focusPorts: ports() };
      root.classList.remove('egd-card-focus-active');
      capsule.hidden = true;
      const canvasPorts = ports();
      const body = card.querySelector('.egd-card-body');
      const cardCs = getComputedStyle(card);
      const cardInsetBottom = Math.round(((parseFloat(cardCs.borderBottomWidth) || 0) + (parseFloat(cardCs.paddingBottom) || 0)) * 10) / 10;
      const canvasState = { ports: canvasPorts, band: band(canvasPorts), bodyHeight: r(body).height, bodyBottomToCardBottom: Math.round((r(card).bottom - r(body).bottom) * 10) / 10, cardInsetBottom, capsuleDisplayWhenHidden: getComputedStyle(capsule).display };
      return { label, attr: root.getAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR), styleTag: !!document.getElementById(FS.FOCUS_LOOKOFF_STYLE_ID), ...focusState, canvas: canvasState };
    };

    const out = {};
    root.classList.remove('egd-design-virtual');
    out.offOff = snap('lookOff-flagOff');
    FS.syncFocusLookOffStyle(document, true);
    out.offOn = snap('lookOff-flagOn');
    FS.syncFocusLookOffStyle(document, false);
    out.offOffAgain = snap('lookOff-flagOff-again');
    root.classList.add('egd-design-virtual');
    out.onOff = snap('lookOn-flagOff');
    FS.syncFocusLookOffStyle(document, true);
    out.onOn = snap('lookOn-flagOn');
    FS.syncFocusLookOffStyle(document, false);
    root.classList.remove('egd-design-virtual');
    return JSON.stringify(out);
  })()`);
  const res = JSON.parse(result);

  // Look OFF + flag OFF: the pill stays where it was (negative control); the ports are hidden by the stylesheet and lie over nothing
  assert.equal(res.offOff.attr, null);
  assert.equal(res.offOff.styleTag, false);
  assert.equal(res.offOff.capsulePosition, 'static', 'capsule has no Look-OFF placement today');
  assert.equal(res.offOff.exitInView, false, `exit pill off screen today: ${JSON.stringify(res.offOff.exit)}`);
  assert.equal(res.offOff.canvas.band, 0, 'four bare buttons made a blank band over the last 64px of a card');
  assert.ok(res.offOff.canvas.ports.length === 4 && res.offOff.canvas.ports.every((p) => p.display === 'none'), JSON.stringify(res.offOff.canvas.ports));

  // Look OFF + flag ON: pill inside the viewport at the bottom center, ports out of flow
  assert.equal(res.offOn.attr, '1');
  assert.equal(res.offOn.styleTag, true);
  assert.equal(res.offOn.capsulePosition, 'fixed');
  assert.equal(res.offOn.exitPosition, 'static', 'exit pill sits inside the capsule');
  assert.equal(res.offOn.capsuleInView, true, JSON.stringify(res.offOn.capsule));
  assert.equal(res.offOn.exitInView, true, JSON.stringify(res.offOn.exit));
  assert.ok(Math.abs((res.offOn.capsule.left + res.offOn.capsule.right) / 2 - 640) <= 1, `capsule centered: ${JSON.stringify(res.offOn.capsule)}`);
  assert.ok(Math.abs(res.offOn.capsule.bottom - (720 - 14)) <= 1, `capsule 14px above the bottom: ${JSON.stringify(res.offOn.capsule)}`);
  assert.ok(res.offOn.exit.right <= res.offOn.capsule.right && res.offOn.exit.left >= res.offOn.capsule.left, 'exit inside the capsule box');
  assert.equal(res.offOn.canvas.band, 0, 'no in-flow port band');
  assert.ok(res.offOn.canvas.ports.every((p) => p.display !== 'none' && p.position === 'absolute' && /circle\(0%/.test(p.clipPath)), JSON.stringify(res.offOn.canvas.ports));
  assert.equal(res.offOn.canvas.bodyHeight, res.offOff.canvas.bodyHeight, 'the ports push nothing with the flag, nor without it');
  assert.ok(Math.abs(res.offOn.canvas.bodyBottomToCardBottom - res.offOn.canvas.cardInsetBottom) <= 0.5, `body reaches the card inner bottom (gap ${res.offOn.canvas.bodyBottomToCardBottom}px, card border+padding ${res.offOn.canvas.cardInsetBottom}px)`);
  assert.ok(res.offOn.focusPorts.every((p) => p.display === 'none'), 'ports hidden in Focus View like Look ON');
  assert.equal(res.offOn.canvas.capsuleDisplayWhenHidden, 'none', 'capsule [hidden] stays hidden');

  // flag OFF again: back to today's values exactly
  assert.equal(res.offOffAgain.attr, null);
  assert.equal(res.offOffAgain.styleTag, false);
  assert.deepEqual(
    { capsule: res.offOffAgain.capsule, exit: res.offOffAgain.exit, band: res.offOffAgain.canvas.band, body: res.offOffAgain.canvas.bodyHeight },
    { capsule: res.offOff.capsule, exit: res.offOff.exit, band: res.offOff.canvas.band, body: res.offOff.canvas.bodyHeight },
  );

  // Look ON: flag ON changes nothing
  const strip = (x) => ({ capsule: x.capsule, capsulePosition: x.capsulePosition, exit: x.exit, exitPosition: x.exitPosition, focusPorts: x.focusPorts, canvas: x.canvas });
  assert.deepEqual(strip(res.onOn), strip(res.onOff), 'Look ON computed layout identical with the flag ON');
  assert.equal(res.onOff.capsulePosition, 'fixed', 'Look ON capsule placement comes from the Look ON rules');
});

test('6. focusStageSyncFrame (real body): Look OFF 1x path + flag ON leaves the pill strip under the card; flag OFF, Maximize and Look ON are unchanged', () => {
  const start = surfaceJs.indexOf('  function focusStageSyncFrame(card, fullscreen, safe) {');
  assert.ok(start > 0, 'focusStageSyncFrame found');
  const end = surfaceJs.indexOf('\n  }\n', start);
  assert.ok(end > start, 'focusStageSyncFrame end found');
  const fnSrc = surfaceJs.slice(start, end + 4);
  const params = ['FocusStage', 'CameraFocus', 'state', 'exitFocusSplit', 'cameraFocusZoomOn', 'parsePxNumber', 'focusLookOffCapEnabled', 'designVirtualWatch',
    'syncSideDockTriggers', 'document', 'window', 'sideDockInstance', 'applyCardRect', 'cardChromeLayerOn', 'cardChromeTopClampOn', 'ZOOM_MAX', 'SurfaceState', 'cardZ',
    'ensureFocusStageAnimator', 'deskRevealOnFocusReframe'];
  // eslint-disable-next-line no-new-func
  const factory = new Function(...params, `${fnSrc}\nreturn focusStageSyncFrame;`);

  const SAFE = Object.freeze({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });
  const CAPSULE_RECT = { left: 444, top: 668, right: 836, bottom: 706, width: 392, height: 38 };
  const EXIT_RECT = { left: 738, top: 673, right: 831, bottom: 701, width: 93, height: 28 };
  const ZERO = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  const makeEl = (extra = {}) => ({ style: {}, dataset: {}, isConnected: true, classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, ...extra });

  const run = ({ look, camZoomCap = true, flag, mode = 'focus', split = false, capsuleHidden = false }) => {
    const capsule = { hidden: capsuleHidden, getBoundingClientRect() { return this.hidden ? ZERO : CAPSULE_RECT; } };
    const exitBtn = { getBoundingClientRect: () => (capsule.hidden ? ZERO : EXIT_RECT) };
    const card = makeEl();
    const secondCard = makeEl();
    const doc = {
      getElementById: (id) => (id === 'egd-focus-capsule' ? capsule : id === 'egd-focus-view-exit' ? exitBtn : id === 'card-b' ? secondCard : null),
      documentElement: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: { setProperty() {} } },
    };
    let target = null;
    const animator = { animate(from, to) { target = to; }, cancel() {} };
    const fs = factory(
      { ...FocusStage, syncFocusSplitActivePane: () => {} },
      { ...CameraFocus, syncCameraFocusClasses: () => {} },
      { surface: { initialBrowserFocus: false }, pan: { x: 0, y: 0 }, zoom: 1, setCanvasViewportTarget: (t) => { target = t; }, cardChromeLayer: null },
      () => {},
      () => look === 'on' && camZoomCap,
      (v) => Number.parseFloat(v) || 0,
      flag === 'on',
      { isOn: () => look === 'on' },
      () => {},
      doc,
      { innerWidth: 1280, innerHeight: 720 },
      null,
      () => {},
      () => false,
      () => false,
      4,
      { fitSurfaceCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }) },
      10,
      () => animator,
      undefined,
    );
    const fullscreen = { mode, rect: { left: '100px', top: '80px', width: '600px', height: '400px' }, ...(split ? { split: { cardId: 'card-b', ratio: 0.5, activePane: 'primary' } } : {}) };
    const applied = fs(card, fullscreen, { ...SAFE });
    return { applied, card: { ...card.style }, second: { ...secondCard.style }, target, capsuleHiddenAfter: capsule.hidden };
  };

  const PILL = Math.ceil(SAFE.bottom - CAPSULE_RECT.top) + CameraFocus.CAMERA_FOCUS_CHROME_TOP_GAP_PX; // 52 + 4

  // Look OFF single card: flag OFF is the negative control (full safe height), flag ON leaves the pill strip
  const offOff = run({ look: 'off', flag: 'off' });
  const offOn = run({ look: 'off', flag: 'on' });
  assert.equal(offOff.applied, true);
  assert.equal(offOff.card.height, '720px', 'flag OFF: card fills the safe height as today');
  assert.equal(offOn.card.height, `${720 - PILL}px`, 'flag ON: card stops above the pill');
  assert.equal(offOn.card.width, offOff.card.width, 'width unchanged');
  assert.deepEqual(offOn.target, offOff.target, '1x camera (pan to the safe top-left, zoom 1) unchanged');
  assert.ok(Number.parseFloat(offOn.card.height) <= CAPSULE_RECT.top - 4, 'card bottom clears the capsule top');

  // capsule hidden at the moment of the first sync: same result, hidden state restored
  const offOnHidden = run({ look: 'off', flag: 'on', capsuleHidden: true });
  assert.equal(offOnHidden.card.height, offOn.card.height);
  assert.equal(offOnHidden.capsuleHiddenAfter, true, 'capsule [hidden] restored after measuring');

  // Look OFF split: both panes shrink by the same strip only with the flag ON
  const splitOff = run({ look: 'off', flag: 'off', split: true });
  const splitOn = run({ look: 'off', flag: 'on', split: true });
  assert.equal(Number.parseFloat(splitOff.card.height), 720, 'split flag OFF: full height as today');
  assert.equal(Number.parseFloat(splitOn.card.height), 720 - PILL, 'split flag ON: primary stops above the pill');
  assert.equal(Number.parseFloat(splitOn.second.height), 720 - PILL, 'split flag ON: secondary stops above the pill');
  assert.equal(splitOn.card.width, splitOff.card.width);
  assert.equal(splitOn.second.width, splitOff.second.width);

  // Maximize (not Focus View) keeps the safe area even with the flag ON
  const maxOn = run({ look: 'off', flag: 'on', mode: 'maximized' });
  const maxOff = run({ look: 'off', flag: 'off', mode: 'maximized' });
  assert.deepEqual(maxOn, maxOff, 'Maximize unchanged by the flag');

  // Look ON: the 1x path (camera zoom capability off) and the camera path are identical with the flag ON
  for (const camZoomCap of [false, true]) {
    for (const split of [false, true]) {
      const a = run({ look: 'on', camZoomCap, flag: 'off', split });
      const b = run({ look: 'on', camZoomCap, flag: 'on', split });
      assert.deepEqual(b, a, `Look ON camZoomCap=${camZoomCap} split=${split}: flag ON changes nothing`);
    }
  }
  const onLegacy = run({ look: 'on', camZoomCap: false, flag: 'on' });
  assert.equal(onLegacy.card.height, '720px', 'Look ON 1x path keeps the full safe height (PILLSAFE stays off there)');

  // Older harnesses that extract this function without the two new bindings keep working (typeof guards), same as flag OFF
  const bareParams = params.filter((p) => p !== 'focusLookOffCapEnabled' && p !== 'designVirtualWatch');
  // eslint-disable-next-line no-new-func
  const bareFactory = new Function(...bareParams, `${fnSrc}\nreturn focusStageSyncFrame;`);
  const bareCard = makeEl();
  const bareCapsule = { hidden: false, getBoundingClientRect: () => CAPSULE_RECT };
  const bareDoc = { getElementById: (id) => (id === 'egd-focus-capsule' ? bareCapsule : null), documentElement: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: { setProperty() {} } } };
  const bareFs = bareFactory({ ...FocusStage, syncFocusSplitActivePane: () => {} }, { ...CameraFocus, syncCameraFocusClasses: () => {} },
    { surface: { initialBrowserFocus: false }, pan: { x: 0, y: 0 }, zoom: 1, setCanvasViewportTarget() {}, cardChromeLayer: null },
    () => {}, () => false, (v) => Number.parseFloat(v) || 0, () => {}, bareDoc, { innerWidth: 1280, innerHeight: 720 }, null, () => {}, () => false, () => false, 4,
    { fitSurfaceCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }) }, 10, () => ({ animate() {}, cancel() {} }), undefined);
  assert.doesNotThrow(() => bareFs(bareCard, { mode: 'focus', rect: { left: '100px', top: '80px', width: '600px', height: '400px' } }, { ...SAFE }));
  assert.equal(bareCard.style.height, '720px', 'without the new bindings the 1x path is today\'s');
});

// 임시 이름 (Lane LOOKOFFSPLIT): 룩 켬이 되살리는 규칙·자리 규칙을 룩 꺼짐 + 플래그에서만 같은 값으로 옮긴 것을 확인한다.
const SPLIT_SEC = '.egd-canvas-card.egd-card-focus-split-secondary';
const LOOK_ON_PREFIX = ':root.egd-design-virtual';
const declMap = (rule) => Object.fromEntries(rule.declarations.map(([p, v]) => [p, String(v).trim()]));
const withLookOffPrefix = (lookOnSelector) => {
  assert.ok(lookOnSelector.startsWith(LOOK_ON_PREFIX), `Look ON selector shape: ${lookOnSelector}`);
  return `:root:not(.egd-design-virtual)[data-egd-focus-lookoff="1"]${lookOnSelector.slice(LOOK_ON_PREFIX.length)}`;
};

test('7. LOOKOFFSPLIT CSS: split right-pane card + divider placement are Look OFF + flag scoped and equal the Look ON rules they mirror (same scope, no new look)', () => {
  const css = FocusStage.buildFocusLookOffCss();
  const rules = readCssRules(css);
  const lookOnRules = readCssRules(surfaceCss);

  // right-pane card: the Look ON revive rule (CSS ~28767) carries exactly these six properties
  const onSec = lookOnRules.find((r) => r.selectors.length === 2
    && r.selectors.includes(`${LOOK_ON_PREFIX}.egd-card-focus-split ${SPLIT_SEC}`)
    && r.selectors.includes(`${LOOK_ON_PREFIX}.egd-card-fullscreen-active.egd-card-focus-split #egd-canvas-layer ${SPLIT_SEC}`));
  assert.ok(onSec, 'Look ON revive rule (reference) exists');
  assert.deepEqual(Object.keys(declMap(onSec)).sort(), ['border', 'border-radius', 'box-shadow', 'opacity', 'pointer-events', 'visibility']);
  const offSec = rules.find((r) => r.selectors.some((s) => s.endsWith(`#egd-canvas-layer ${SPLIT_SEC}`)));
  assert.ok(offSec, 'Look OFF right-pane revive rule exists');
  assert.deepEqual(offSec.selectors, onSec.selectors.map(withLookOffPrefix), 'same two selectors as Look ON, only the Look OFF + flag prefix differs');
  assert.deepEqual(declMap(offSec), declMap(onSec), 'same declarations as the Look ON revive rule');
  assert.equal(declMap(offSec).visibility, 'visible');
  assert.ok(offSec.selectors.every((s) => REQUIRED_PREFIX.test(s)), 'scoped to Look OFF + flag');
  // the frozen hide rule (CSS ~1960) is what the second selector has to beat: it carries #egd-canvas-layer, so does ours
  assert.match(surfaceCss, /:root\.egd-card-fullscreen-active #egd-canvas-layer :is\(\.egd-canvas-card:not\(\.egd-card-fullscreen\), \.egd-canvas-shape, \.egd-memo-tether\) \{\n  visibility: hidden;\n\}/);
  assert.ok(offSec.selectors.some((s) => s.includes('#egd-canvas-layer')), 'second selector reaches the frozen rule specificity');

  // right-pane header corner: the Look ON header rule (CSS ~28776)
  const onHead = lookOnRules.find((r) => r.selectors.length === 1 && r.selectors[0] === `${LOOK_ON_PREFIX}.egd-card-focus-split ${SPLIT_SEC} :is(.egd-card-header, .egd-chat-card-header, .egd-desk-window-head)`);
  assert.ok(onHead, 'Look ON header rule (reference) exists');
  const offHead = rules.find((r) => r.selectors.length === 1 && r.selectors[0] === withLookOffPrefix(onHead.selectors[0]));
  assert.ok(offHead, 'Look OFF header rule exists');
  assert.deepEqual(declMap(offHead), declMap(onHead));
  assert.deepEqual(declMap(offHead), { 'border-radius': '0' });

  // divider: only the Look ON placement rule (CSS ~28779: fixed position, stacking, drag cursor); its background:transparent is the no-look default
  const onDiv = lookOnRules.find((r) => r.selectors.length === 1 && r.selectors[0] === `${LOOK_ON_PREFIX} #egd-focus-split-divider` && r.declarations.some(([p]) => p === 'position'));
  assert.ok(onDiv, 'Look ON divider placement rule (reference) exists');
  const { background: onBackground, ...onPlacement } = declMap(onDiv);
  assert.equal(onBackground, 'transparent', 'the Look ON base rule paints nothing');
  const divRules = rules.filter((r) => r.selectors.some((s) => s.includes('#egd-focus-split-divider')));
  assert.equal(divRules.length, 1, 'exactly one divider rule (no ::before/::after/hover/[hidden] rules)');
  assert.deepEqual(divRules[0].selectors, [withLookOffPrefix(onDiv.selectors[0])]);
  assert.deepEqual(declMap(divRules[0]), onPlacement, 'same placement values as Look ON');
  assert.deepEqual(onPlacement, { position: 'fixed', top: '0', bottom: '0', width: '8px', 'z-index': '100075', cursor: 'col-resize' });
  // not added on purpose (Look ON look, left to the owner): fill, 1px line, handle dots, hover/press colors
  assert.equal(css.includes('::before'), false);
  assert.equal(css.includes('::after'), false);
  assert.equal(divRules.some((r) => r.declarations.some(([p]) => /^(?:background|border|box-shadow|outline)/.test(p))), false, 'no fill or edge on the divider');
  // the stylesheet itself is untouched: rules ride the injected style only
  assert.equal(surfaceCss.includes('data-egd-focus-lookoff'), false);
});

test('8. LOOKOFFSPLIT headless Gecko proof (1280x720): Look OFF flag OFF keeps the hidden right pane, flag ON shows it and puts the real divider between the panes, Look ON identical either way', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'focus-lookoffsplit-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  // negative control inside the test: today's injected rule list = the current one minus the LOOKOFFSPLIT rules (no git history involved)
  const injected = FocusStage.buildFocusLookOffCss();
  const baselineInjected = injected.split('\n').filter((line) => !/focus-split-secondary|#egd-focus-split-divider/.test(line)).join('\n');
  assert.ok(baselineInjected.length < injected.length && baselineInjected.includes('#egd-focus-capsule') && baselineInjected.includes('.egd-desk-port'), 'baseline fragment keeps the pill/port rules and drops only the split rules');
  // was four; the three header row rules for the right pane file card (test 10/11) carry focus-split-secondary and count here too: 4 -> 7 (rules were added, nothing loosened)
  assert.equal(injected.split('\n').length - baselineInjected.split('\n').length, 7, 'exactly seven rules were added (right pane, its header corner, its min size, header row: identity / board menu + actions / pin, divider placement)');

  const result = await gecko.eval(`(async () => {
    const mkStyle = (css) => { const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); return s; };
    mkStyle(${JSON.stringify(surfaceCss)});
    // snapshots are taken right after class changes: read settled values, not mid-transition ones
    mkStyle('*, *::before, *::after { transition: none !important; animation: none !important; }');
    document.body.style.margin = '0';
    const FS = await import(${JSON.stringify(focusStageDataUrl)});
    const root = document.documentElement;
    // same builder as the surface script's el()
    const el = (tag, props = {}, ...children) => {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'style') { if (typeof v === 'string') node.style.cssText = v; else Object.assign(node.style, v); }
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'data') for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
        else node.setAttribute(k, v);
      }
      for (const c of children) {
        if (c == null) continue;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
      return node;
    };

    const viewport = el('div', { id: 'egd-canvas-viewport', style: 'position:relative; width:1280px; height:720px; overflow:hidden;' });
    const layer = el('div', { id: 'egd-canvas-layer', style: 'position:absolute; inset:0; transform-origin:0 0; transform:translate(0px, 0px) scale(1);' });
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    // pane height 660px: the 1x Focus path leaves the pill strip below the panes (like the real layout).
    // Only left/top/width/height are inline, as in the real frames; box-sizing, border, radius and the rest come from the stylesheet.
    const mkCard = (id, cls, left, width, label) => {
      const card = el('section', { id, class: cls, style: 'left:' + left + 'px; top:0px; width:' + width + 'px; height:660px;' },
        el('div', { class: 'egd-card-header' }, label),
        el('div', { class: 'egd-card-body' }, el('textarea', { style: 'width:100%; height:100%; box-sizing:border-box;' })));
      layer.appendChild(card);
      return card;
    };
    const primary = mkCard('card-primary', 'egd-canvas-card egd-chat-card egd-card-fullscreen egd-card-focus-framed', 0, 636, 'chat');
    const secondary = mkCard('card-secondary', 'egd-canvas-card egd-browser-card egd-card-focus-split-secondary', 644, 636, 'browser');

    const tools = el('div', { id: 'egd-desk-tools-mock' });
    document.body.appendChild(tools);
    // the real split controls build and position the divider (inline left/top/width/height come from sync())
    const ratios = [];
    const controls = FS.createFocusSplitControls({ window, document, el, onRatioChange: (v) => ratios.push(v) });
    const divider = controls.dividerEl;
    tools.appendChild(divider);
    const capsule = el('div', { id: 'egd-focus-capsule', class: 'egd-focus-capsule' }, el('button', { id: 'egd-focus-view-exit', type: 'button' }, 'exit'));
    tools.appendChild(capsule);
    capsule.style.left = 'calc(0px + (100vw - 0px) / 2)';
    capsule.style.right = 'auto';
    capsule.style.transform = 'translateX(-50%)';
    const exit = capsule.firstChild;
    const SYNC = { visible: true, isSplit: true, splitRatio: 0.5, dividerRect: { left: 636, top: 0, width: 8, height: 660 }, safeRect: { left: 0, width: 1280 } };

    const r = (node) => { const b = node.getBoundingClientRect(); return { left: Math.round(b.left * 10) / 10, top: Math.round(b.top * 10) / 10, right: Math.round(b.right * 10) / 10, bottom: Math.round(b.bottom * 10) / 10, width: Math.round(b.width * 10) / 10, height: Math.round(b.height * 10) / 10 }; };
    const area = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    const inView = (b) => b.width > 0 && b.height > 0 && b.left >= 0 && b.top >= 0 && b.right <= 1280 && b.bottom <= 720;
    const cardInfo = (card) => {
      const cs = getComputedStyle(card);
      const head = card.querySelector('.egd-card-header');
      const b = r(card);
      const hit = (x, y) => { const top = document.elementFromPoint(x, y); return !!top && card.contains(top); };
      return {
        rect: b, visibility: cs.visibility, opacity: cs.opacity, pointerEvents: cs.pointerEvents, boxSizing: cs.boxSizing,
        borderTopWidth: cs.borderTopWidth, borderRadius: cs.borderTopLeftRadius, boxShadow: cs.boxShadow, headRadius: getComputedStyle(head).borderTopLeftRadius,
        minWidth: cs.minWidth, hitCenter: hit(Math.round((b.left + b.right) / 2), 360), hitLower: hit(Math.round((b.left + b.right) / 2), 520),
      };
    };
    const snap = (label) => {
      root.classList.add('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split');
      capsule.hidden = false;
      controls.sync(SYNC);
      const p = cardInfo(primary);
      const s = cardInfo(secondary);
      const dc = getComputedStyle(divider);
      const before = getComputedStyle(divider, '::before');
      const after = getComputedStyle(divider, '::after');
      const dr = r(divider);
      const er = r(exit);
      const cr = r(capsule);
      const cx = Math.round(dr.left + dr.width / 2);
      const reachable = document.elementFromPoint(cx, 300) === divider;
      ratios.length = 0;
      const mk = (type, x) => new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0, clientX: x, clientY: 300 });
      divider.dispatchEvent(mk('mousedown', cx));
      window.dispatchEvent(mk('mousemove', 800));
      window.dispatchEvent(mk('mouseup', 800));
      const dragRatios = [...ratios];
      const out = {
        label,
        attr: root.getAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR),
        styleTag: !!document.getElementById(FS.FOCUS_LOOKOFF_STYLE_ID),
        primary: p,
        secondary: s,
        divider: { position: dc.position, zIndex: dc.zIndex, cursor: dc.cursor, backgroundColor: dc.backgroundColor, beforeContent: before.content, afterContent: after.content, rect: dr, inline: divider.style.cssText, reachable, dragRatios },
        exit: { rect: er, inView: inView(er) },
        capsule: { rect: cr, inView: inView(cr) },
        overlaps: { dividerPrimary: area(dr, r(primary)), dividerSecondary: area(dr, r(secondary)), panes: area(r(primary), r(secondary)), exitPanes: area(er, r(primary)) + area(er, r(secondary)), capsulePanes: area(cr, r(primary)) + area(cr, r(secondary)), dividerPill: area(dr, cr) },
      };
      controls.sync({ visible: false });
      out.dividerHiddenDisplay = getComputedStyle(divider).display;
      root.classList.remove('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split');
      capsule.hidden = true;
      return out;
    };

    const out = {};
    root.classList.remove('egd-design-virtual');
    out.offOff = snap('lookOff-flagOff');
    // negative control: the injected rules as they were before this lane (pill + ports, no split rules), flag attribute on
    const baselineStyle = mkStyle(${JSON.stringify(baselineInjected)});
    root.setAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR, '1');
    out.offBaseline = snap('lookOff-flagOn-baselineRules');
    root.removeAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR);
    baselineStyle.remove();
    FS.syncFocusLookOffStyle(document, true);
    out.offOn = snap('lookOff-flagOn');
    FS.syncFocusLookOffStyle(document, false);
    out.offOffAgain = snap('lookOff-flagOff-again');
    root.classList.add('egd-design-virtual');
    out.onOff = snap('lookOn-flagOff');
    FS.syncFocusLookOffStyle(document, true);
    out.onOn = snap('lookOn-flagOn');
    FS.syncFocusLookOffStyle(document, false);
    root.classList.remove('egd-design-virtual');
    return JSON.stringify(out);
  })()`);
  const res = JSON.parse(result);

  // Look OFF + flag OFF: today's defect (negative control from the real stylesheet)
  assert.equal(res.offOff.attr, null);
  assert.equal(res.offOff.styleTag, false);
  assert.equal(res.offOff.secondary.visibility, 'hidden', 'right pane card is hidden today (frozen rule)');
  assert.equal(res.offOff.secondary.hitCenter, false);
  assert.equal(res.offOff.secondary.boxSizing, 'content-box');
  assert.equal(res.offOff.secondary.borderTopWidth, '1px');
  assert.equal(res.offOff.secondary.rect.width, 638, 'content-box + 1px borders: 2px wider than its half');
  assert.equal(res.offOff.divider.position, 'static', 'divider has no Look-OFF placement today');
  assert.ok(res.offOff.divider.rect.top >= 720, `divider sits below the viewport today: ${JSON.stringify(res.offOff.divider.rect)}`);
  assert.equal(res.offOff.divider.reachable, false, 'divider cannot be reached by a pointer today');
  assert.equal(res.offOff.primary.visibility, 'visible');

  // negative control 2: flag ON with the injected rules as they were before this lane still leaves the right pane hidden and the divider unplaced
  assert.equal(res.offBaseline.attr, '1');
  assert.equal(res.offBaseline.secondary.visibility, 'hidden');
  assert.equal(res.offBaseline.divider.position, 'static');
  assert.equal(res.offBaseline.divider.reachable, false);
  assert.equal(res.offBaseline.exit.inView, true, 'the pill rules of the earlier lane are in effect in this control');

  // Look OFF + flag ON: right pane visible and sized to its half, real divider placed and draggable between the panes, nothing new on the divider
  assert.equal(res.offOn.attr, '1');
  assert.equal(res.offOn.styleTag, true);
  const sec = res.offOn.secondary;
  assert.equal(sec.visibility, 'visible');
  assert.equal(sec.opacity, '1');
  assert.equal(sec.pointerEvents, 'auto');
  assert.equal(sec.borderTopWidth, '0px');
  assert.equal(sec.borderRadius, '0px');
  assert.equal(sec.boxShadow, 'none');
  assert.equal(sec.headRadius, '0px');
  assert.equal(sec.hitCenter, true, 'right pane card receives the pointer in its body');
  assert.equal(sec.hitLower, true);
  assert.deepEqual(sec.rect, { left: 644, top: 0, right: 1280, bottom: 660, width: 636, height: 660 }, 'fits exactly in its half (no 2px overflow)');
  assert.deepEqual(res.offOn.primary, res.offOff.primary, 'left pane is not touched by the new rules');
  assert.equal(res.offOn.divider.position, 'fixed');
  assert.equal(res.offOn.divider.zIndex, '100075');
  assert.equal(res.offOn.divider.cursor, 'col-resize');
  assert.equal(res.offOn.divider.backgroundColor, 'rgba(0, 0, 0, 0)', 'no new fill');
  assert.equal(res.offOn.divider.beforeContent, 'none', 'no new line');
  assert.equal(res.offOn.divider.afterContent, 'none', 'no new handle');
  assert.deepEqual(res.offOn.divider.rect, { left: 636, top: 0, right: 644, bottom: 660, width: 8, height: 660 }, 'divider sits at the rect the split controls gave it (between the panes)');
  assert.equal(res.offOn.divider.reachable, true, 'a pointer at the divider reaches the divider');
  assert.equal(res.offOn.divider.dragRatios.length, 1, 'real divider drag handler fired once');
  assert.ok(Math.abs(res.offOn.divider.dragRatios[0] - (800 / (1280 - 8))) < 0.002, JSON.stringify(res.offOn.divider.dragRatios));
  assert.equal(res.offOn.dividerHiddenDisplay, 'none', 'divider [hidden] still hides it');
  assert.deepEqual(res.offOn.overlaps, { dividerPrimary: 0, dividerSecondary: 0, panes: 0, exitPanes: 0, capsulePanes: 0, dividerPill: 0 }, 'nothing overlaps (panes, divider, exit pill, capsule)');
  assert.equal(res.offOn.exit.inView, true, 'exit pill stays on screen (earlier lane result kept)');
  assert.equal(res.offOn.capsule.inView, true);

  // flag OFF again: today's values exactly
  assert.deepEqual({ s: res.offOffAgain.secondary, d: res.offOffAgain.divider, p: res.offOffAgain.primary, e: res.offOffAgain.exit }, { s: res.offOff.secondary, d: res.offOff.divider, p: res.offOff.primary, e: res.offOff.exit });

  // Look ON: the flag changes nothing, and Look ON keeps its own look (fill, line, handle) that Look OFF deliberately does not copy
  assert.deepEqual(res.onOn.secondary, res.onOff.secondary, 'Look ON right pane identical with the flag ON');
  assert.deepEqual(res.onOn.primary, res.onOff.primary);
  assert.deepEqual(res.onOn.divider, res.onOff.divider);
  assert.deepEqual(res.onOn.exit, res.onOff.exit);
  assert.deepEqual(res.onOn.overlaps, res.onOff.overlaps);
  assert.equal(res.onOff.secondary.visibility, 'visible');
  assert.equal(res.onOff.divider.position, 'fixed');
  assert.equal(res.onOff.divider.zIndex, '100075');
  assert.notEqual(res.onOff.divider.beforeContent, 'none', 'Look ON paints the 1px line');
  assert.notEqual(res.onOff.divider.afterContent, 'none', 'Look ON paints the handle');
});

// 임시 이름 (Lane LOOKOFFSPLIT, 후속): 오른쪽 칸 카드의 최소 크기 규칙. 룩 켬 CSS 29239행의 오른쪽 칸 가지와 같은 값·같은 선택자 모양(접두만 룩 꺼짐 + 플래그).
const MIN_SIZE_ON_SELECTOR = `${LOOK_ON_PREFIX}.egd-card-fullscreen-active.egd-card-focus-split #egd-canvas-layer :is(.egd-canvas-card.egd-card-focus-framed, ${SPLIT_SEC})`;
const MIN_SIZE_BRANCH_SELECTOR = `${LOOK_ON_PREFIX}.egd-card-fullscreen-active.egd-card-focus-split #egd-canvas-layer ${SPLIT_SEC}`;
const MIN_SIZE_WIDTHS = [1280, 1024, 800];

// 창 너비마다 한 장면: 시험 8 과 같은 DOM 이지만 칸 틀은 실제 computeCrispFocusSplitFrames, 비율은 실제 구분선 끌기 처리기가 정한다.
const minSizeScene = (width, withoutMinSizeCss) => `(async () => {
  const W = ${width};
  for (const n of [...document.querySelectorAll('[data-lookoffsplit-scene]')]) n.remove();
  const mkStyle = (css) => { const s = document.createElement('style'); s.setAttribute('data-lookoffsplit-scene', '1'); s.textContent = css; document.head.appendChild(s); return s; };
  mkStyle(${JSON.stringify(surfaceCss)});
  mkStyle('*, *::before, *::after { transition: none !important; animation: none !important; }');
  document.body.style.margin = '0';
  const FS = await import(${JSON.stringify(focusStageDataUrl)});
  const root = document.documentElement;
  root.className = '';
  root.removeAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR);
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style') { if (typeof v === 'string') node.style.cssText = v; else Object.assign(node.style, v); }
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'data') for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      else node.setAttribute(k, v);
    }
    for (const c of children) {
      if (c == null) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  };
  const viewport = el('div', { id: 'egd-canvas-viewport', style: 'position:relative; width:' + W + 'px; height:720px; overflow:hidden;' });
  viewport.setAttribute('data-lookoffsplit-scene', '1');
  const layer = el('div', { id: 'egd-canvas-layer', style: 'position:absolute; inset:0; transform-origin:0 0; transform:translate(0px, 0px) scale(1);' });
  viewport.appendChild(layer);
  document.body.appendChild(viewport);
  // only left/width are changed after this (by the real frame math); top/height stay as in test 8
  const mkCard = (id, cls, label) => {
    const card = el('section', { id, class: cls, style: 'left:0px; top:0px; width:100px; height:660px;' },
      el('div', { class: 'egd-card-header' }, label),
      el('div', { class: 'egd-card-body' }, el('textarea', { style: 'width:100%; height:100%; box-sizing:border-box;' })));
    layer.appendChild(card);
    return card;
  };
  const primary = mkCard('card-primary', 'egd-canvas-card egd-chat-card egd-card-fullscreen egd-card-focus-framed', 'chat');
  const secondary = mkCard('card-secondary', 'egd-canvas-card egd-browser-card egd-card-focus-split-secondary', 'browser');
  const tools = el('div', { id: 'egd-desk-tools-mock' });
  tools.setAttribute('data-lookoffsplit-scene', '1');
  document.body.appendChild(tools);
  const ratios = [];
  const controls = FS.createFocusSplitControls({ window, document, el, onRatioChange: (v) => ratios.push(v) });
  const divider = controls.dividerEl;
  tools.appendChild(divider);
  const r = (node) => { const b = node.getBoundingClientRect(); return { left: Math.round(b.left * 10) / 10, top: Math.round(b.top * 10) / 10, right: Math.round(b.right * 10) / 10, bottom: Math.round(b.bottom * 10) / 10, width: Math.round(b.width * 10) / 10, height: Math.round(b.height * 10) / 10 }; };
  const applyFrames = (ratio) => {
    const f = FS.computeCrispFocusSplitFrames({ x: 0, y: 0 }, { left: 0, top: 0, width: W, height: 660 }, ratio);
    primary.style.left = f.primary.x + 'px';
    primary.style.width = f.primary.width + 'px';
    secondary.style.left = f.secondary.x + 'px';
    secondary.style.width = f.secondary.width + 'px';
    controls.sync({ visible: true, isSplit: true, splitRatio: f.ratio, dividerRect: f.divider, safeRect: { left: 0, width: W } });
    return f;
  };
  const cardInfo = (card) => {
    const cs = getComputedStyle(card);
    const b = r(card);
    return { rect: b, visibility: cs.visibility, boxSizing: cs.boxSizing, borderTopWidth: cs.borderTopWidth, minWidth: cs.minWidth, minHeight: cs.minHeight, overflowRight: Math.max(0, Math.round((b.right - W) * 10) / 10) };
  };
  const snap = (label) => {
    root.classList.add('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split');
    ratios.length = 0;
    applyFrames(0.5);
    const d0 = r(divider);
    const cx = Math.round(d0.left + d0.width / 2);
    const mk = (type, x) => new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0, clientX: x, clientY: 300 });
    // the real divider drag handler turns a pointer at the far right edge into the 75% ratio clamp
    divider.dispatchEvent(mk('mousedown', cx));
    window.dispatchEvent(mk('mousemove', W));
    window.dispatchEvent(mk('mouseup', W));
    const dragRatios = [...ratios];
    const f = applyFrames(dragRatios.length ? dragRatios[dragRatios.length - 1] : 0.5);
    const out = {
      label, vw: window.innerWidth, dragRatios,
      frames: { primaryW: f.primary.width, secondaryX: f.secondary.x, secondaryW: f.secondary.width, dividerLeft: f.divider.left, dividerW: f.divider.width },
      primary: cardInfo(primary), secondary: cardInfo(secondary), divider: r(divider),
    };
    controls.sync({ visible: false });
    root.classList.remove('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split');
    return out;
  };
  const out = {};
  out.offOff = snap('lookOff-flagOff');
  // negative control: every current injected rule except the new min-size rule, flag attribute on
  const controlStyle = mkStyle(${JSON.stringify(withoutMinSizeCss)});
  root.setAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR, '1');
  out.offWithoutMinSize = snap('lookOff-flagOn-withoutMinSizeRule');
  root.removeAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR);
  controlStyle.remove();
  FS.syncFocusLookOffStyle(document, true);
  out.offOn = snap('lookOff-flagOn');
  FS.syncFocusLookOffStyle(document, false);
  out.offOffAgain = snap('lookOff-flagOff-again');
  root.classList.add('egd-design-virtual');
  out.onOff = snap('lookOn-flagOff');
  FS.syncFocusLookOffStyle(document, true);
  out.onOn = snap('lookOn-flagOn');
  FS.syncFocusLookOffStyle(document, false);
  root.classList.remove('egd-design-virtual');
  controls.dispose();
  return JSON.stringify(out);
})()`;

test('9. LOOKOFFSPLIT right-pane min size: the rule mirrors Look ON (CSS ~29239) for the right pane only; at 1280/1024/800 wide a 75% divider drag keeps the right card inside its pane (headless Gecko); flag OFF and Look ON unchanged', async (t) => {
  const css = FocusStage.buildFocusLookOffCss();
  const rules = readCssRules(css);
  const surfaceRules = readCssRules(surfaceCss);

  // CSS: the right-pane branch of the Look ON min-size rule (CSS ~29239), nothing else
  const onMin = surfaceRules.find((r) => r.selectors.length === 1 && r.selectors[0] === MIN_SIZE_ON_SELECTOR);
  assert.ok(onMin, 'Look ON min-size rule (reference) exists');
  assert.deepEqual(declMap(onMin), { 'min-width': '0', 'min-height': '0' });
  const offMinRules = rules.filter((r) => r.selectors.some((s) => s.includes('focus-split-secondary')) && r.declarations.some(([p]) => /^min-(?:width|height)$/.test(p)));
  assert.equal(offMinRules.length, 1, 'exactly one min-size rule for the right pane');
  const offMin = offMinRules[0];
  assert.deepEqual(offMin.selectors, [withLookOffPrefix(MIN_SIZE_BRANCH_SELECTOR)], 'the right-pane branch of the Look ON selector, only the prefix differs');
  assert.ok(REQUIRED_PREFIX.test(offMin.selectors[0]), 'scoped to Look OFF + flag');
  assert.deepEqual(declMap(offMin), declMap(onMin), 'same declarations as the Look ON rule');
  assert.equal(offMin.selectors[0].includes('egd-card-focus-framed'), false, 'left pane is not touched');
  // why only the right pane: the left pane card is the fullscreen card (base rule CSS ~1935 already has 0); the right pane card only has the card default (CSS ~1737)
  const baseCardRule = surfaceRules.find((r) => r.selectors.length === 1 && r.selectors[0] === '.egd-canvas-card' && r.declarations.some(([p]) => p === 'min-width'));
  assert.ok(baseCardRule, 'base card rule exists');
  assert.deepEqual([declMap(baseCardRule)['min-width'], declMap(baseCardRule)['min-height']], ['320px', '250px']);
  const fullscreenCardRule = surfaceRules.find((r) => r.selectors.length === 1 && r.selectors[0] === '.egd-canvas-card.egd-card-fullscreen' && r.declarations.some(([p]) => p === 'min-width'));
  assert.ok(fullscreenCardRule, 'fullscreen card rule exists');
  assert.deepEqual([declMap(fullscreenCardRule)['min-width'], declMap(fullscreenCardRule)['min-height']], ['0', '0']);
  // the min size stays a separate rule like in Look ON: the revive rule keeps exactly the six Look ON properties (test 7)
  const reviveRule = rules.find((r) => r.selectors.some((s) => s.endsWith(`#egd-canvas-layer ${SPLIT_SEC}`)) && r.declarations.some(([p]) => p === 'visibility'));
  assert.ok(reviveRule, 'right-pane revive rule exists');
  assert.deepEqual(Object.keys(declMap(reviveRule)).sort(), ['border', 'border-radius', 'box-shadow', 'opacity', 'pointer-events', 'visibility']);
  assert.equal(surfaceCss.includes('data-egd-focus-lookoff'), false, 'the stylesheet itself is untouched: the rule rides the injected style only');

  // negative control inside the test (no git history): the current injected list minus the min-size rule
  const withoutMinSize = css.split('\n').filter((line) => !(line.includes('focus-split-secondary') && /min-width: 0; min-height: 0/.test(line))).join('\n');
  assert.equal(css.split('\n').length - withoutMinSize.split('\n').length, 1, 'the control drops exactly the min-size rule');
  assert.ok(withoutMinSize.includes('visibility: visible; opacity: 1') && withoutMinSize.includes('#egd-focus-split-divider'), 'the control keeps the other split rules');

  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'focus-lookoffsplit-min-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  const byWidth = {};
  for (const width of MIN_SIZE_WIDTHS) {
    await gecko.setViewport(width, 720);
    byWidth[width] = JSON.parse(await gecko.eval(minSizeScene(width, withoutMinSize)));
  }
  const strip = ({ label, ...rest }) => rest;
  for (const width of MIN_SIZE_WIDTHS) {
    const tag = `${width} wide`;
    const { offOff, offWithoutMinSize, offOn, offOffAgain, onOff, onOn } = byWidth[width];
    for (const s of [offOff, offWithoutMinSize, offOn, offOffAgain, onOff, onOn]) {
      assert.equal(s.vw, width, `${tag}: the viewport really is ${width} wide (${s.label})`);
      assert.equal(s.dragRatios.at(-1), 0.75, `${tag}: the real divider drag handler clamps to 75% (${s.label})`);
    }
    const paneW = offOn.frames.secondaryW;
    assert.ok(paneW < 320, `${tag}: at 75% the right pane (${paneW}px) is narrower than the card default min-width, so the scenario can overflow`);

    // negative control A: Look OFF + flag OFF keeps today's min size (card default)
    assert.equal(offOff.secondary.minWidth, '320px');
    assert.equal(offOff.secondary.minHeight, '250px');
    // negative control B: flag ON with every current rule except the new one: the card is visible but sticks out of its pane by the missing width
    assert.equal(offWithoutMinSize.secondary.visibility, 'visible');
    assert.equal(offWithoutMinSize.secondary.minWidth, '320px');
    assert.equal(offWithoutMinSize.secondary.minHeight, '250px');
    assert.equal(offWithoutMinSize.secondary.rect.width, 320);
    assert.ok(offWithoutMinSize.secondary.overflowRight > 0, `${tag}: without the rule the card sticks out of the window`);
    assert.equal(offWithoutMinSize.secondary.overflowRight, 320 - paneW, `${tag}: it sticks out by exactly the missing width`);

    // Look OFF + flag ON: the right card sits exactly in its pane, from the divider to the window edge
    const sec = offOn.secondary;
    assert.equal(sec.visibility, 'visible');
    assert.equal(sec.minWidth, '0px');
    assert.equal(sec.minHeight, '0px');
    assert.equal(sec.borderTopWidth, '0px');
    assert.equal(sec.rect.left, offOn.frames.secondaryX);
    assert.equal(sec.rect.width, paneW, `${tag}: card width equals its pane`);
    assert.equal(sec.rect.right, width, `${tag}: right edge on the window edge`);
    assert.equal(sec.overflowRight, 0);
    assert.ok(offOn.divider.right <= sec.rect.left, `${tag}: divider stays left of the right pane`);
    assert.deepEqual(offOn.primary, offWithoutMinSize.primary, `${tag}: the left pane is not touched by the rule`);
    assert.equal(offOn.primary.minWidth, '0px', 'left pane already had min size 0');

    // flag OFF again: exactly the first flag OFF values
    assert.deepEqual(strip(offOffAgain), strip(offOff), `${tag}: flag OFF unchanged after an ON/OFF cycle`);
    // Look ON: the flag changes nothing, Look ON keeps its own min size 0 and fits too
    assert.deepEqual(strip(onOn), strip(onOff), `${tag}: Look ON identical with the flag ON`);
    assert.equal(onOff.secondary.minWidth, '0px');
    assert.equal(onOff.secondary.minHeight, '0px');
    assert.ok(onOff.secondary.rect.right <= width, `${tag}: Look ON right card inside the window`);
  }
});

// 같은 플래그, 후속: 룩 꺼짐 2분할 오른쪽 칸 파일 카드의 머리줄이 칸 밖으로 나가는 것(고정(pin) 단추가 1024 폭 54.2px, 800 폭 68.2px 밖)을 막는 규칙 3개(시험 10·11).
// 룩 켬이 이미 쓰는 줄이기 값(CSS ~34466·34469 identity, ~34490-34492 pin)만 오른쪽 칸 카드에 옮기고 새 모양은 없다. 파일 제목(identity)은 칸이 약 320px 아래면 0px 인 채로 남는다(한계, 시험은 못 박지 않는다).
const ROW_PREFIX = `:root:not(.egd-design-virtual)[data-egd-focus-lookoff="1"].egd-card-focus-split ${SPLIT_SEC} .egd-desk-window-titlebar`;
const ROW_SELECTORS = {
  identity: `${ROW_PREFIX} > .egd-desk-window-identity`,
  shrink: `${ROW_PREFIX} > :is(.egd-desk-window-board-menu, .egd-desk-window-actions)`,
  pin: `${ROW_PREFIX} > .egd-desk-window-pin-side`,
};
const ROW_DECLARATIONS = {
  identity: { flex: '1 1 0%', overflow: 'hidden' },
  shrink: { 'flex-shrink': '1', overflow: 'hidden' },
  pin: { flex: '0 0 auto' },
};
const LOOK_ON_HEADER_PREFIX = `${LOOK_ON_PREFIX} .egd-canvas-card > .egd-card-header > .egd-desk-window-titlebar`;

// 규칙 목록 문자열 -> 위반 목록(빈 목록이 통과). 시험 11 은 같은 함수를 변조본에도 돌려 변조가 잡히는지 본다.
const rowRuleViolations = (cssText) => {
  const problems = [];
  const rules = readCssRules(cssText);
  const rowRules = rules.filter((r) => r.selectors.some((s) => s.startsWith(`${ROW_PREFIX} >`)));
  if (rowRules.length !== 3) problems.push(`rule count ${rowRules.length}, expected 3`);
  for (const [name, selector] of Object.entries(ROW_SELECTORS)) {
    const hits = rowRules.filter((r) => r.selectors.length === 1 && r.selectors[0] === selector);
    if (hits.length !== 1) { problems.push(`${name}: ${hits.length} rules for the selector`); continue; }
    const got = declMap(hits[0]);
    if (JSON.stringify(Object.entries(got).sort()) !== JSON.stringify(Object.entries(ROW_DECLARATIONS[name]).sort())) problems.push(`${name}: declarations ${JSON.stringify(got)}`);
  }
  for (const r of rowRules) for (const s of r.selectors) if (!REQUIRED_PREFIX.test(s)) problems.push(`not scoped to Look OFF + flag: ${s}`);
  // the row rules never carry a min size: test 9 counts exactly one right pane min rule
  const minRules = rules.filter((r) => r.selectors.some((s) => s.includes('focus-split-secondary')) && r.declarations.some(([p]) => /^min-(?:width|height)$/.test(p)));
  if (minRules.length !== 1) problems.push(`right pane min rules ${minRules.length}, expected 1`);
  return problems;
};

test('11. LOOKOFF right-pane file header row (node): exactly three Look OFF + flag + right pane rules with the Look ON header values and no min size; the check catches deletion, flex-shrink 0, a loosened scope and a min-width', () => {
  const css = FocusStage.buildFocusLookOffCss();
  assert.deepEqual(rowRuleViolations(css), [], 'the three header row rules are present and exact');

  // the lines test 8 counts: right pane revive, header corner, min size, three header row rules, divider placement
  const counted = css.split('\n').filter((line) => /focus-split-secondary|#egd-focus-split-divider/.test(line));
  assert.equal(counted.length, 7, 'seven split lines (test 8 pins the same count under Gecko)');

  // the values come from the Look ON header rules (identity ~34466/34469, pin ~34490-34492); board menu + actions only get the shrink room the base rules deny
  const lookOnRules = readCssRules(surfaceCss);
  const onDecl = (selector) => Object.assign({}, ...lookOnRules.filter((r) => r.selectors.length === 1 && r.selectors[0] === selector).map(declMap));
  const onIdentity = onDecl(`${LOOK_ON_HEADER_PREFIX} > .egd-desk-window-identity`);
  const onPin = onDecl(`${LOOK_ON_HEADER_PREFIX} > .egd-desk-window-pin-side`);
  assert.equal(onIdentity.flex, ROW_DECLARATIONS.identity.flex, 'identity flex equals the Look ON value');
  assert.equal(onIdentity.overflow, ROW_DECLARATIONS.identity.overflow, 'identity overflow equals the Look ON value');
  assert.equal(onPin.flex, ROW_DECLARATIONS.pin.flex, 'pin flex equals the Look ON value');
  const baseRules = readCssRules(surfaceCss.slice(0, surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====')));
  const baseDecl = (selector) => Object.assign({}, ...baseRules.filter((r) => r.selectors.length === 1 && r.selectors[0] === selector).map(declMap));
  assert.equal(baseDecl('.egd-desk-window-board-menu').flex, '0 0 auto', 'base board menu rule (what the shrink rule overrides)');
  assert.equal(baseDecl('.egd-desk-window-actions')['flex-shrink'], '0', 'base actions rule (what the shrink rule overrides)');
  assert.equal(baseDecl('.egd-desk-window-titlebar > .egd-desk-window-identity').flex, '1 1 auto', 'base identity rule (what the identity rule overrides)');
  assert.equal(surfaceCss.includes('data-egd-focus-lookoff'), false, 'the stylesheet itself is untouched: the rules ride the injected style only');

  // mutations the check must catch (negative controls inside the test, no git history)
  const dropLine = (needle) => css.split('\n').filter((line) => !line.includes(needle)).join('\n');
  const mutateLine = (needle, from, to) => {
    const lines = css.split('\n');
    const idx = lines.findIndex((line) => line.includes(needle));
    assert.ok(idx >= 0 && lines[idx].includes(from), `mutation anchor exists: ${needle}`);
    lines[idx] = lines[idx].replace(from, to);
    return lines.join('\n');
  };
  const IDENT = '> .egd-desk-window-identity {';
  const SHRINK = ':is(.egd-desk-window-board-menu, .egd-desk-window-actions) {';
  const PIN = '> .egd-desk-window-pin-side {';
  const mutations = {
    'identity rule deleted': dropLine(IDENT),
    'shrink rule deleted': dropLine(SHRINK),
    'pin rule deleted': dropLine(PIN),
    'flex-shrink back to 0': mutateLine(SHRINK, 'flex-shrink: 1', 'flex-shrink: 0'),
    'overflow hidden removed': mutateLine(SHRINK, ' overflow: hidden;', ''),
    'right pane scope loosened': mutateLine(PIN, '.egd-card-focus-split-secondary', ''),
    'Look OFF + flag scope removed': mutateLine(IDENT, ':root:not(.egd-design-virtual)[data-egd-focus-lookoff="1"]', ':root'),
    'min-width added': mutateLine(IDENT, 'overflow: hidden;', 'overflow: hidden; min-width: 0;'),
  };
  for (const [name, mutated] of Object.entries(mutations)) {
    assert.notDeepEqual(rowRuleViolations(mutated), [], `the check catches: ${name}`);
  }
});

// 시험 10 의 장면: 시험 9 와 같은 75% 구분선 끌기 장면(칸 틀은 실제 computeCrispFocusSplitFrames, 비율은 실제 구분선 끌기 처리기)에 오른쪽 칸 파일 카드의 머리줄 DOM 을
// 실제 클래스·요소 그대로 넣고(점 묶음·그립·identity·보드 메뉴·actions(attach)·pin) 머리줄이 칸 안에 드는지 잰다.
const FILE_HEADER_PIN_OVERFLOW_WITHOUT_ROWS = { 1280: 0, 1024: 54.2, 800: 68.2 }; // DECVIS2 측정(창 폭별, 세 규칙 없음)
const fileHeaderScene = (width, rowRulesCss, withoutRowRulesCss) => `(async () => {
  const W = ${width};
  for (const n of [...document.querySelectorAll('[data-lookoffsplit-scene]')]) n.remove();
  const mkStyle = (css) => { const s = document.createElement('style'); s.setAttribute('data-lookoffsplit-scene', '1'); s.textContent = css; document.head.appendChild(s); return s; };
  mkStyle(${JSON.stringify(surfaceCss)});
  mkStyle('*, *::before, *::after { transition: none !important; animation: none !important; }');
  // In real browser.xhtml chrome, an unstyled Look-OFF <html:button> (.egd-desk-window-pin-side) renders 40px wide
  // (macOS native chrome button), while about:blank content <button> renders 30px wide; mirror the 40px chrome width in Look OFF only.
  mkStyle(':root:not(.egd-design-virtual) .egd-desk-window-pin-side { padding-inline: 9px; }');
  document.body.style.margin = '0';
  const FS = await import(${JSON.stringify(focusStageDataUrl)});
  const root = document.documentElement;
  // EGDESK_TYPE_SCALE_INTEGER is default-on in EG-Desk (gives .egd-file-chat-attach its 12px size, matching DECVIS2).
  root.className = 'egd-type-scale-integer';
  root.removeAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR);
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style') { if (typeof v === 'string') node.style.cssText = v; else Object.assign(node.style, v); }
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'data') for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      else node.setAttribute(k, v);
    }
    for (const c of children) {
      if (c == null) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  };
  const icon = (cls) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    n.setAttribute('class', cls);
    n.setAttribute('viewBox', '0 0 24 24');
    n.setAttribute('width', '18');
    n.setAttribute('height', '18');
    return n;
  };
  const viewport = el('div', { id: 'egd-canvas-viewport', style: 'position:relative; width:' + W + 'px; height:720px; overflow:hidden;' });
  viewport.setAttribute('data-lookoffsplit-scene', '1');
  const layer = el('div', { id: 'egd-canvas-layer', style: 'position:absolute; inset:0; transform-origin:0 0; transform:translate(0px, 0px) scale(1);' });
  viewport.appendChild(layer);
  document.body.appendChild(viewport);
  const primary = el('section', { id: 'card-primary', class: 'egd-canvas-card egd-chat-card egd-card-fullscreen egd-card-focus-framed', style: 'left:0px; top:0px; width:100px; height:660px;' },
    el('div', { class: 'egd-card-header' }, 'chat'),
    el('div', { class: 'egd-card-body' }));
  // the right pane file card header as the surface script and the file card build it (same tags, classes, child order)
  const titlebar = el('div', { class: 'egd-card-topbar egd-desk-window-titlebar' },
    el('div', { class: 'egd-card-dots-shell' }, el('div', { class: 'egd-card-dots' },
      el('span', { class: 'egd-card-dot egd-card-dot-close egd-desk-window-control', role: 'button', tabindex: '0' }),
      el('span', { class: 'egd-card-dot egd-card-dot-min egd-desk-window-control', role: 'button', tabindex: '0' }),
      el('span', { class: 'egd-card-dot egd-card-dot-max egd-desk-window-control', role: 'button', tabindex: '0' }))),
    el('span', { class: 'egd-window-grip', 'aria-hidden': 'true' }, icon('egd-ui-icon')),
    el('div', { class: 'egd-desk-window-identity' }, icon('egd-ui-icon egd-window-kind-icon'), el('strong', { class: 'egd-file-card-title', title: '파일' }, '파일'), el('span', { class: 'egd-file-card-state', role: 'status' }, '준비 중')),
    el('span', { class: 'egd-desk-window-board', role: 'note', hidden: 'true' }),
    el('button', { type: 'button', class: 'egd-desk-window-board-menu', 'data-owned': 'none' }, el('span', { class: 'egd-desk-window-board-menu-text' }, '소속 없음'), icon('egd-ui-icon egd-desk-window-board-menu-icon')),
    el('div', { class: 'egd-desk-window-actions' }, el('button', { type: 'button', class: 'egd-file-chat-attach', disabled: 'true' }, '대화에 첨부')),
    el('button', { type: 'button', class: 'egd-desk-window-pin-side' }, icon('egd-ui-icon')));
  const secondary = el('section', { id: 'card-secondary', class: 'egd-canvas-card egd-file-card egd-card-focus-split-secondary', style: 'left:0px; top:0px; width:100px; height:660px;' },
    el('div', { class: 'egd-card-header egd-desk-window-header' }, titlebar),
    el('div', { class: 'egd-card-body' }));
  layer.appendChild(primary);
  layer.appendChild(secondary);
  const tools = el('div', { id: 'egd-desk-tools-mock' });
  tools.setAttribute('data-lookoffsplit-scene', '1');
  document.body.appendChild(tools);
  const ratios = [];
  const controls = FS.createFocusSplitControls({ window, document, el, onRatioChange: (v) => ratios.push(v) });
  const divider = controls.dividerEl;
  tools.appendChild(divider);
  const rd = (v) => Math.round(v * 10) / 10;
  const rectOf = (n) => { const b = n.getBoundingClientRect(); return { left: rd(b.left), right: rd(b.right), width: rd(b.width) }; };
  const applyFrames = (ratio) => {
    const f = FS.computeCrispFocusSplitFrames({ x: 0, y: 0 }, { left: 0, top: 0, width: W, height: 660 }, ratio);
    primary.style.left = f.primary.x + 'px';
    primary.style.width = f.primary.width + 'px';
    secondary.style.left = f.secondary.x + 'px';
    secondary.style.width = f.secondary.width + 'px';
    controls.sync({ visible: true, isSplit: true, splitRatio: f.ratio, dividerRect: f.divider, safeRect: { left: 0, width: W } });
    return f;
  };
  const headMetrics = () => {
    const card = rectOf(secondary);
    const part = (sel) => rectOf(titlebar.querySelector(':scope > ' + sel));
    const parts = { identity: part('.egd-desk-window-identity'), board: part('.egd-desk-window-board-menu'), actions: part('.egd-desk-window-actions'), pin: part('.egd-desk-window-pin-side') };
    return { card, barScrollW: titlebar.scrollWidth, barClientW: titlebar.clientWidth, parts, pinOverflow: Math.max(0, rd(parts.pin.right - card.right)), actionsOverflow: Math.max(0, rd(parts.actions.right - card.right)) };
  };
  const snap = (label) => {
    root.classList.add('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split');
    ratios.length = 0;
    applyFrames(0.5);
    const d0 = rectOf(divider);
    const cx = Math.round(d0.left + d0.width / 2);
    const mk = (type, x) => new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0, clientX: x, clientY: 300 });
    // the real divider drag handler turns a pointer at the far right edge into the 75% ratio clamp
    divider.dispatchEvent(mk('mousedown', cx));
    window.dispatchEvent(mk('mousemove', W));
    window.dispatchEvent(mk('mouseup', W));
    const dragRatios = [...ratios];
    const f = applyFrames(dragRatios.length ? dragRatios[dragRatios.length - 1] : 0.5);
    const out = { label, vw: window.innerWidth, dragRatios, secondaryW: f.secondary.width, head: headMetrics() };
    controls.sync({ visible: false });
    root.classList.remove('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split');
    return out;
  };
  const out = {};
  out.flagOff = snap('lookOff-flagOff');
  // rules present but no flag attribute: nothing may match
  const inertStyle = mkStyle(${JSON.stringify(rowRulesCss)});
  out.flagOffRulesPresent = snap('lookOff-flagOff-rulesPresent');
  inertStyle.remove();
  // negative control: every current injected rule except the three header row rules, flag attribute on
  const controlStyle = mkStyle(${JSON.stringify(withoutRowRulesCss)});
  root.setAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR, '1');
  out.flagOnWithoutRows = snap('lookOff-flagOn-withoutRowRules');
  root.removeAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR);
  controlStyle.remove();
  FS.syncFocusLookOffStyle(document, true);
  out.flagOn = snap('lookOff-flagOn');
  FS.syncFocusLookOffStyle(document, false);
  out.flagOffAgain = snap('lookOff-flagOff-again');
  root.classList.add('egd-design-virtual');
  out.lookOnFlagOff = snap('lookOn-flagOff');
  FS.syncFocusLookOffStyle(document, true);
  out.lookOnFlagOn = snap('lookOn-flagOn');
  FS.syncFocusLookOffStyle(document, false);
  const lookOnControl = mkStyle(${JSON.stringify(withoutRowRulesCss)});
  root.setAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR, '1');
  out.lookOnFlagOnWithoutRows = snap('lookOn-flagOn-withoutRowRules');
  root.removeAttribute(FS.FOCUS_LOOKOFF_ROOT_ATTR);
  lookOnControl.remove();
  root.classList.remove('egd-design-virtual');
  controls.dispose();
  return JSON.stringify(out);
})()`;

test('10. LOOKOFF right-pane file card header (headless Gecko): at 1280/1024/800 wide a 75% divider drag keeps the pin button and the header row inside the card; without the three rules it sticks out; flag OFF and Look ON unchanged', async (t) => {
  const css = FocusStage.buildFocusLookOffCss();
  assert.deepEqual(rowRuleViolations(css), [], 'the three header row rules are present and exact');
  const withoutRows = css.split('\n').filter((line) => !line.startsWith(`${ROW_PREFIX} >`)).join('\n');
  assert.equal(css.split('\n').length - withoutRows.split('\n').length, 3, 'the control drops exactly the three header row rules');
  assert.ok(withoutRows.includes('min-width: 0; min-height: 0') && withoutRows.includes('#egd-focus-split-divider'), 'the control keeps the other split rules');
  // the scene source parses even without a browser (the Gecko run is a separate step)
  for (const width of MIN_SIZE_WIDTHS) {
    assert.doesNotThrow(() => new Function(`return ${fileHeaderScene(width, css, withoutRows)}`), `${width} wide: scene source parses`);
  }

  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'focus-lookoff-file-header-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  const byWidth = {};
  for (const width of MIN_SIZE_WIDTHS) {
    await gecko.setViewport(width, 720);
    byWidth[width] = JSON.parse(await gecko.eval(fileHeaderScene(width, css, withoutRows)));
  }
  const strip = ({ label, ...rest }) => rest;
  for (const width of MIN_SIZE_WIDTHS) {
    const tag = `${width} wide`;
    const s = byWidth[width];
    for (const snapshot of Object.values(s)) {
      assert.equal(snapshot.vw, width, `${tag}: the viewport really is ${width} wide (${snapshot.label})`);
      assert.equal(snapshot.dragRatios.at(-1), 0.75, `${tag}: the real divider drag handler clamps to 75% (${snapshot.label})`);
    }
    // scene check + negative control: without the three rules the real header row sticks out by the DECVIS2 values (0 / 54.2 / 68.2px)
    const expected = FILE_HEADER_PIN_OVERFLOW_WITHOUT_ROWS[width];
    assert.ok(Math.abs(s.flagOnWithoutRows.head.pinOverflow - expected) <= 1.5, `${tag}: without the rules the pin sticks out by about ${expected}px, got ${s.flagOnWithoutRows.head.pinOverflow}`);

    // Look OFF + flag ON with the three rules: pin and row inside the card, parts do not overlap
    const on = s.flagOn.head;
    assert.equal(on.pinOverflow, 0, `${tag}: pin inside the card`);
    assert.ok(on.parts.pin.right <= on.card.right, `${tag}: pin right edge inside the card right edge`);
    assert.ok(on.barScrollW <= on.barClientW, `${tag}: the header row has no horizontal overflow (${on.barScrollW} <= ${on.barClientW})`);
    assert.ok(on.parts.board.right <= on.parts.actions.left + 0.5, `${tag}: board menu and actions do not overlap`);
    assert.ok(on.parts.actions.right <= on.parts.pin.left + 0.5, `${tag}: actions and pin do not overlap`);
    assert.ok(on.parts.pin.right <= on.card.right && on.parts.actions.right <= on.card.right, `${tag}: every action part is inside the card`);

    // flag OFF: rules present without the attribute change nothing, and an ON/OFF cycle leaves the first values
    assert.deepEqual(strip(s.flagOffRulesPresent), strip(s.flagOff), `${tag}: flag OFF identical with the rules in the sheet`);
    assert.deepEqual(strip(s.flagOffAgain), strip(s.flagOff), `${tag}: flag OFF unchanged after an ON/OFF cycle`);
    // Look ON: the flag and the rules change nothing
    assert.deepEqual(strip(s.lookOnFlagOn), strip(s.lookOnFlagOff), `${tag}: Look ON identical with the flag ON`);
    assert.deepEqual(strip(s.lookOnFlagOnWithoutRows), strip(s.lookOnFlagOn), `${tag}: Look ON identical with and without the three rules`);
  }
});
