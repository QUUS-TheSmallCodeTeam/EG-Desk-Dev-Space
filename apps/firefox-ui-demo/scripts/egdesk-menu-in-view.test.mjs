import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../', import.meta.url));
const surface = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(app + rel, 'utf8');
const js = read(surface);
const section = /^  \/\/ EGD-DESIGN-V9-MENUVIEW-JS-BEGIN[\s\S]*?^  \/\/ EGD-DESIGN-V9-MENUVIEW-JS-END\n/m;
const safe = { left: 20, right: 1260, top: 60, bottom: 640, width: 1240, height: 580 };
const rect = { top: 313, bottom: 346, right: 848 };
function world({ zoom = 1.5, width = 248, height = 220, flag = true, look = true } = {}) {
  const state = { codex: { menuInViewUi: flag } }, document = { documentElement: { classList: { contains: () => look } } };
  const designVirtualWatch = { isOn: () => look }; // Main: the look is read through its module (the class name lives there)
  const api = new Function('state', 'document', 'safeViewportRect', 'designVirtualWatch', js.match(section)[0] +
    'return {rememberMenuInView, placeChatMenusInView, bindAccountMenuInView, bridgeMenuInViewField};')(state, document, () => safe, designVirtualWatch);
  const card = { id: 'canvas-chat' }, body = { closest: () => card, querySelector: () => list };
  const list = { isConnected: true, parentNode: body, style: { left: '600px', top: '352px' }, raised: false,
    showPopover() { assert.equal(this.popover, 'manual'); this.raised = true; }, hidePopover() { this.raised = false; },
    removeAttribute(k) { if (k === 'style') this.style = {}; else delete this[k]; },
    getBoundingClientRect() {
      const scale = this.raised ? 1 : zoom;
      return { left: (this.raised ? 0 : 1407) + parseFloat(this.style.left) * scale,
        top: (this.raised ? 0 : 2692) + parseFloat(this.style.top) * scale,
        width: Math.min(width, parseFloat(this.style.maxWidth) || width) * scale,
        height: Math.min(height, parseFloat(this.style.maxHeight) || height) * scale };
    },
  };
  const open = (kind, at = rect) => { api.rememberMenuInView(kind, body, at); api.placeChatMenusInView(body, { [kind]: {} }); };
  return { api, body, list, open, state, document };
}

test('actual press under pan and zoom: each card popover escapes its containing block without leaving its DOM owner', () => {
  for (const zoom of [0.65, 1, 1.85]) for (const kind of ['threadMenu','memberMenu','messageMenu','boardBindMenu','boardMove','engineMenu','agentPeek']) {
    const w = world({ zoom });
    if (zoom === 1) assert.deepEqual(w.list.getBoundingClientRect(), { left: 2007, top: 3044, width: 248, height: 220 });
    w.open(kind); assert.deepEqual(w.list.getBoundingClientRect(), { left: 600, top: 352, width: 248, height: 220 });
    assert.equal(w.list.parentNode, w.body);
  }
});
test('bottom flips; side edges clamp; an oversized menu stays scrollable within the rail and dock', () => {
  const w = world(); w.open('memberMenu', { right: 12, top: 605, bottom: 630 });
  assert.deepEqual(w.list.getBoundingClientRect(), { left: 20, top: 379, width: 248, height: 220 });
  const r = world(); r.open('boardMove', { right: 1280, top: 30, bottom: 45 }); assert.equal(r.list.style.left, '1012px'); assert.equal(r.list.style.top, '60px');
  const big = world({ width: 1600, height: 840 }); big.open('memberMenu');
  assert.deepEqual(big.list.getBoundingClientRect(), { left: 20, top: 60, width: 1240, height: 580 }); assert.equal(big.list.style.overflowY, 'auto');
});
test('the window of the projects of an Agent gives way to the line it was opened from; no other menu is made shorter for that', () => {
  const place = (top, bottom, projects = true) => { const w = world({ width: 312, height: 508 }); w.list.matches = selector => projects && selector === '.egd-codex-projects'; w.open('threadMenu', { top, bottom, right: 848 }); const { top: at, height } = w.list.getBoundingClientRect(); return [at, height]; };
  assert.deepEqual(place(100, 126), [132, 508], 'there is room for all of it');
  assert.deepEqual(place(160, 187), [193, 447], 'under the line');
  assert.deepEqual(place(500, 526), [60, 434], 'over the line, when there is more room there');
  assert.deepEqual(place(160, 187, false), [60, 508]);
});
test('details opens beside summary and closes through the existing open property; no detached account list remains', () => {
  const w = world(); let toggle;
  const details = { open: true, querySelector: sel => sel === 'summary' ? { getBoundingClientRect: () => rect } : w.list,
    addEventListener(event, cb) { assert.equal(event, 'toggle'); toggle = cb; } };
  w.api.bindAccountMenuInView(details); toggle(); assert.equal(w.list.style.left, '600px'); assert.equal(w.list.raised, true);
  details.open = false; toggle(); assert.equal(w.list.raised, false); assert.equal(w.list.popover, undefined); assert.deepEqual(w.list.style, {});
});
test('existing wheel, outside-click and member Escape handlers still operate on the same DOM descendants', () => {
  const w = world(); w.open('memberMenu'); let closed = 0, returned;
  const close = () => { w.list.isConnected = false; closed++; };
  const handlers = js.slice(js.indexOf('    const onDocumentMouseDown = (ev) => {\n      const target = ev.target;\n      if (!(target instanceof Element)) return;\n      onMessageScrollGesture(ev);'), js.indexOf("    document.addEventListener('mousedown', onDocumentMouseDown, true);", js.indexOf('    const onViewportMutate = (ev) => {')));
  class Target { constructor(inside) { this.inside = inside; } closest(s) { return this.inside && s.includes('thread-') ? w.list : null; } }
  const { onDocumentMouseDown, onViewportMutate } = new Function('Element','closeFloatingMenus','onMessageScrollGesture',handlers+'return {onDocumentMouseDown,onViewportMutate};')(Target, close, () => {});
  onViewportMutate({ type: 'wheel', target: new Target(true) }); onDocumentMouseDown({ target: new Target(true) }); assert.equal(closed, 0);
  onDocumentMouseDown({ target: new Target(false) }); assert.equal(closed, 1); onViewportMutate({ type: 'wheel', target: new Target(false) }); assert.equal(closed, 2);
  const source = js.slice(js.indexOf('          const memberMenuKeydown ='), js.indexOf('          const memberFace =', js.indexOf('          const memberMenuKeydown =')));
  const key = new Function('document','codexBridge','focusMemberControl',source+'return memberMenuKeydown;')(w.document, { closeMemberMenu: close }, k => returned = k);
  key('thread-invite')({ currentTarget: { querySelectorAll: () => [] }, key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(closed, 3); assert.equal(returned, 'thread-invite');
});
test('flag or look off leaves placement and account event wiring untouched; only the originating card is raised', () => {
  for (const config of [{ flag: false }, { look: false }]) {
    const w = world(config); w.open('memberMenu'); w.api.bindAccountMenuInView({}); assert.equal(w.list.raised, false); assert.deepEqual(w.list.style, { left: '600px', top: '352px' });
  }
  const w = world(); w.api.rememberMenuInView('memberMenu', { closest: () => ({ id: 'other' }) }, rect); w.api.placeChatMenusInView(w.body, { memberMenu: {} }); assert.equal(w.list.raised, false);
});
test('screen-only capability is strict, bridge default-on with explicit opt-out, withdrawable and received by both bridge observers; hooks are top level', () => {
  const w = world(); delete w.state.codex.menuInViewUi;
  for (const v of [null, false, 'on']) assert.deepEqual(w.api.bridgeMenuInViewField({ capabilities: { menuInView: v } }), {});
  Object.assign(w.state.codex, w.api.bridgeMenuInViewField({ capabilities: { menuInView: true } })); assert.equal(w.state.codex.menuInViewUi, true);
  assert.deepEqual(w.api.bridgeMenuInViewField({}), { menuInViewUi: false });
  const bridgeSrc = read('helper/codex-bridge-server.mjs');
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'isDefaultOnFlag helper must exist');
  const capLine = '...(isDefaultOnFlag(process.env.EGDESK_MENU_IN_VIEW) ? { menuInView: true } : {}),';
  assert.ok(bridgeSrc.includes(capLine), 'bridge must expose menuInView via isDefaultOnFlag');
  const evalCap = envVal => new Function('process', `${helperDecl}; return { ${capLine} };`)({
    env: envVal === undefined ? {} : { EGDESK_MENU_IN_VIEW: envVal },
  });
  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap(onVal), { menuInView: true }, `ON value ${String(onVal)} enables menuInView`);
  }
  for (const offVal of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', ' NO ', 'Disabled', ' off ', ' 0 ', ' false ', ' disabled ']) {
    const caps = evalCap(offVal);
    assert.deepEqual(caps, {}, `opt-out value ${offVal} must omit menuInView`);
    assert.equal(Object.hasOwn(caps, 'menuInView'), false, `opt-out value ${offVal} must leave menuInView absent`);
  }
  assert.match(read('helper/egdesk-real-engine-check.mjs'), /'EGDESK_MENU_IN_VIEW',/);
  assert.equal((js.match(/typeof bridgeMenuInViewField === 'function'/g) || []).length, 2);
  assert.equal((js.match(/typeof rememberMenuInView === 'function'/g) || []).length, 8);
  for (const name of ['bridgeMenuInViewField','rememberMenuInView','placeChatMenusInView','bindAccountMenuInView']) assert.ok(js.match(section)[0].includes('\n  function '+name+'('));
});
test('off-path placement and close code at the implementation commit is byte-identical outside marked additions', t => {
  const base = '7c5acdcf', lane = 'e58546fa682bfd2ec3b119d09c43db90514249af';
  const git = args => execGitSyncCached(args, { cwd: app, encoding: 'utf8', maxBuffer: 1 << 25, stdio: ['ignore','pipe','ignore'] });
  try { for (const rev of [base,lane]) git(['cat-file','-e',rev+'^{commit}']); } catch { return t.skip('implementation or base history unavailable'); }
  const readRev = (rev, rel) => git(['show',rev+':apps/firefox-ui-demo/'+rel]);
  for (const [rel, ranges] of [[surface,[['  function resolveFloatingMenuPlacement','  function syncPanModeCursor'],['    const onDocumentMouseDown = (ev) => {\n      const target = ev.target;\n      if (!(target instanceof Element)) return;\n      onMessageScrollGesture(ev);','    const render = (codex)'],['          const memberMenuKeydown','          const memberRowWrap'],['      positionChatEngineMenu(body','      const msgEl ='],['      toggleThreadMenu(threadId','      closeEngineMenu()'],['      toggleMessageMenu(threadId','      closeBoardBindMenu()'],['      toggleAgentPeek(threadId','      closeAgentPeek()'],["        const menu = el('details', { class: 'egd-settings-account-menu'","        if (accountAction?.phase === 'confirm')"]]],
    ['helper/codex-bridge-server.mjs', [['...(process.env.EGDESK_BOARD_OPEN_ICON','\n        ...(']]], ['helper/egdesk-real-engine-check.mjs', [["'EGDESK_BOARD_OPEN_ICON'","\n           '"]]]]) {
    const before = readRev(base,rel), after = readRev(lane,rel).replace(section,'').replace(/^.*EGDESK_MENU_IN_VIEW.*\n/gm,'');
    for (const [a,b] of ranges) {
      const range = s => { const i = s.indexOf(a), j = s.indexOf(b,i+a.length); assert.ok(i>=0 && j>i,a); return s.slice(i,j); };
      assert.equal(range(after), range(before), a);
    }
  }
});
