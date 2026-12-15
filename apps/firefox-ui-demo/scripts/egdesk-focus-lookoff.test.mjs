// 임시 이름 (Lane LOOKOFFFOCUS, 기본 꺼짐): EGDESK_FOCUS_LOOKOFF / focusLookOff 확인.
//   1. 플래그 등록(기본 꺼짐, 정확히 === 'on' 일 때만)과 화면 연결, 능력 판정 진리표
//   2. 룩 꺼짐 주입 CSS 위생: 룩 꺼짐 + 플래그 루트 속성으로만 한정, 색 리터럴·--egdv-* 토큰·outline:none 없음,
//      기본 :root 에 있는 --egd-* 토큰만 사용, 알약·종료 단추·메뉴·자석 포트 자리 규칙 포함
//   3. 가짜 DOM 수명 주기: 플래그 끔 음성 대조(속성·<style> 없음), 켬(한 번만 붙음), 다시 끔(흔적 없음)
//   4. CSS 파일 무변경 확인: 동결 구간과 V9 블록에는 이 플래그 규칙이 없고 주입 경로로만 들어간다
//   5. 헤드리스 Gecko 계산 스타일 증명(1280x720): 룩 꺼짐 + 플래그 끔은 지금 결함 그대로(종료 단추 화면 밖, 포트가 흐름 속 띠),
//      룩 꺼짐 + 플래그 켬은 알약이 화면 아래 가운데 안에 있고 포트가 흐름 밖, 룩 켬은 플래그와 무관하게 같은 값
//   6. 실제 focusStageSyncFrame 본문을 꺼내 돌린 동작 시험: 룩 꺼짐(옛 1배 경로) + 플래그 켬일 때만 알약 자리만큼 카드 아래를 비우고
//      (단일·2분할, 알약이 숨겨진 채 시작해도 같은 값, 숨김 상태 복원), 플래그 끔·크게 보기·룩 켬(1배·카메라 경로)은 그대로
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
  // base (Look OFF) exit pill rule unchanged: fixed, left 50%, bottom 14px, translateX(-50%)
  assert.match(surfaceCss, /#egd-focus-view-exit \{\n\s*position: fixed;\n\s*left: 50%;\n\s*bottom: 14px;\n\s*z-index: 99999;\n\s*transform: translateX\(-50%\);/);
});

test('5. Headless Gecko proof (1280x720): Look OFF flag OFF keeps today\'s defect, flag ON puts the pill on screen and ports out of flow, Look ON identical either way', async (t) => {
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

  // Look OFF + flag OFF: today's defect stays (negative control)
  assert.equal(res.offOff.attr, null);
  assert.equal(res.offOff.styleTag, false);
  assert.equal(res.offOff.capsulePosition, 'static', 'capsule has no Look-OFF placement today');
  assert.equal(res.offOff.exitInView, false, `exit pill off screen today: ${JSON.stringify(res.offOff.exit)}`);
  assert.ok(res.offOff.canvas.band > 0, `ports stack as an in-flow band today (${res.offOff.canvas.band}px)`);
  assert.ok(res.offOff.canvas.ports.every((p) => p.position === 'static'), 'ports are in flow today');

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
  assert.ok(res.offOn.canvas.ports.every((p) => p.position === 'absolute' && /circle\(0%/.test(p.clipPath)), JSON.stringify(res.offOn.canvas.ports));
  assert.ok(res.offOn.canvas.bodyHeight > res.offOff.canvas.bodyHeight, `body no longer pushed (${res.offOff.canvas.bodyHeight} -> ${res.offOn.canvas.bodyHeight})`);
  assert.ok(Math.abs(res.offOn.canvas.bodyBottomToCardBottom - res.offOn.canvas.cardInsetBottom) <= 0.5, `body reaches the card inner bottom (gap ${res.offOn.canvas.bodyBottomToCardBottom}px, card border+padding ${res.offOn.canvas.cardInsetBottom}px)`);
  assert.ok(res.offOff.canvas.bodyBottomToCardBottom >= res.offOff.canvas.cardInsetBottom + res.offOff.canvas.band - 0.5, 'flag OFF: the band sits between body and card bottom');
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
