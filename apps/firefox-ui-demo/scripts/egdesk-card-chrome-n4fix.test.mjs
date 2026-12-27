// Round 20261215 lane N4FIX (임시 이름 파일, 재감사 N-4): with the card chrome layer on, the in-card title rows
// (.egd-chat-card-header, .egd-desk-window-titlebar) are hidden by CSS, which took three features with them.
// The fix moves the existing elements (same node, same press handler, same words) while the layer is on:
//   - Board label + Board menu ('소속 없음 · 보드에 넣기') -> the chrome bar, right of the title, before the window buttons.
//   - Ontology lens ('과거 · 현재 · 미래  /  가상 · 물리') -> the card head, right after the hidden title row (top line of the content).
// With the layer off (capability off, or look off) every card is byte-for-byte what it was.
// The widget title edit (double click on .egd-widget-card-title) is NOT moved: the chrome title's double click is focus view
// (lane P1F-a), so that one is left as an owner decision; this file pins that the chrome title gesture did not change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const chromeLayerModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8');
const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const chromeLayerDataUrl = toDataUrl(chromeLayerModuleSrc);

// ---- small fake DOM for the pure helpers (no Gecko needed) ----
function fakeEl(cls, children = []) {
  const node = {
    classList: { contains: (c) => String(cls).split(/\s+/).includes(c) },
    children: [],
    parentNode: null,
    get nextSibling() { const k = this.parentNode?.children || []; const i = k.indexOf(this); return i >= 0 ? (k[i + 1] || null) : null; },
    get previousSibling() { const k = this.parentNode?.children || []; const i = k.indexOf(this); return i > 0 ? k[i - 1] : null; },
    insertBefore(child, ref) {
      if (child.parentNode) { const k = child.parentNode.children; k.splice(k.indexOf(child), 1); }
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i >= 0) this.children.splice(i, 0, child); else this.children.push(child);
      child.parentNode = this;
      return child;
    },
    name: cls,
  };
  for (const c of children) node.insertBefore(c, null);
  return node;
}
const names = (node) => node.children.map(c => c.name);

test('N4FIX-1. pure: the hidden title row of a chat card and of a window-shell card, and what leaves it', () => {
  const label = fakeEl('egd-desk-window-board');
  const menu = fakeEl('egd-desk-window-board-menu');
  const lens = fakeEl('egd-ontology-header-lens');
  const identity = fakeEl('egd-desk-window-identity', [fakeEl('egd-ontology-title'), lens]);
  const titlebar = fakeEl('egd-card-topbar egd-desk-window-titlebar', [fakeEl('egd-card-dots-shell'), fakeEl('egd-window-grip'), identity, label, menu, fakeEl('egd-desk-window-actions')]);
  const head = fakeEl('egd-card-header egd-desk-window-header', [titlebar]);
  // A same-class element inside the body is never taken (only the head's own title row counts).
  const bodyLens = fakeEl('egd-ontology-header-lens');
  const card = fakeEl('egd-canvas-card egd-ontology-card', [head, fakeEl('egd-card-body', [bodyLens])]);

  const row = CardChromeLayer.findLegacyTitleRow(card);
  assert.equal(row.row, titlebar);
  assert.equal(row.head, head);
  const plan = CardChromeLayer.planLegacyTitleRowRelocations(card);
  assert.deepEqual(plan.map(p => [p.node.name, p.where]), [
    ['egd-desk-window-board', 'bar'],
    ['egd-desk-window-board-menu', 'bar'],
    ['egd-ontology-header-lens', 'head'],
  ]);
  assert.ok(!plan.some(p => p.node === bodyLens), 'nothing is taken from the card body');

  const chatMenu = fakeEl('egd-desk-window-board-menu');
  const chatHeader = fakeEl('egd-chat-card-header', [fakeEl('egd-card-dots-shell'), fakeEl('egd-chat-card-title-group'), fakeEl('egd-desk-window-board'), chatMenu, fakeEl('egd-chat-card-actions')]);
  const chat = fakeEl('egd-canvas-card egd-chat-card', [fakeEl('egd-chat-card-head', [chatHeader]), fakeEl('egd-chat-card-body')]);
  assert.equal(CardChromeLayer.findLegacyTitleRow(chat).row, chatHeader);
  assert.deepEqual(CardChromeLayer.planLegacyTitleRowRelocations(chat).map(p => [p.node.name, p.where]), [
    ['egd-desk-window-board', 'bar'],
    ['egd-desk-window-board-menu', 'bar'],
  ]);
  assert.deepEqual(CardChromeLayer.planLegacyTitleRowRelocations(fakeEl('egd-canvas-card', [fakeEl('egd-card-body')])), [], 'a card without a title row moves nothing');
});

test('N4FIX-2. pure: restore puts every moved node back in its own place, last moved first', () => {
  const label = fakeEl('egd-desk-window-board');
  const menu = fakeEl('egd-desk-window-board-menu');
  const actions = fakeEl('egd-desk-window-actions');
  const row = fakeEl('egd-desk-window-titlebar', [fakeEl('egd-card-dots-shell'), fakeEl('egd-desk-window-identity'), label, menu, actions]);
  const before = names(row);
  const records = [label, menu].map(node => ({ node, parent: node.parentNode, next: node.nextSibling, prev: node.previousSibling }));
  const bar = fakeEl('egd-card-chrome-bar', [fakeEl('egd-card-chrome-title'), fakeEl('egd-card-chrome-actions')]);
  const barActions = bar.children[1];
  for (const r of records) bar.insertBefore(r.node, barActions); // like the module: always before the window buttons
  assert.deepEqual(names(bar), ['egd-card-chrome-title', 'egd-desk-window-board', 'egd-desk-window-board-menu', 'egd-card-chrome-actions']);
  assert.equal(CardChromeLayer.restoreRelocatedNodes(records), 2);
  assert.deepEqual(names(row), before, 'the title row is in its first order again');
  assert.equal(records.length, 0, 'the record list is emptied');

  // A node whose old next sibling went away goes back after its old previous sibling.
  const lens = fakeEl('egd-ontology-header-lens');
  const title = fakeEl('egd-ontology-title');
  const identity = fakeEl('egd-desk-window-identity', [fakeEl('icon'), title, lens]);
  const rec = [{ node: lens, parent: identity, next: null, prev: title }];
  const header = fakeEl('egd-card-header', [fakeEl('egd-desk-window-titlebar')]);
  header.insertBefore(lens, null);
  identity.insertBefore(fakeEl('added-later'), null); // something appended while the lens was away
  CardChromeLayer.restoreRelocatedNodes(rec);
  assert.deepEqual(names(identity), ['icon', 'egd-ontology-title', 'egd-ontology-header-lens', 'added-later']);
});

test('N4FIX-3. CSS block: one V9 block before the look end, scoped to the look, tokens only, no outline:none, registered for the strip check', () => {
  const begin = '/* EGD-DESIGN-V9-N4FIX-BEGIN */';
  const end = '/* EGD-DESIGN-V9-N4FIX-END */';
  const i = surfaceCss.indexOf(begin);
  const j = surfaceCss.indexOf(end);
  const vEnd = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  assert.ok(i > 0 && j > i && j < vEnd, 'block sits before EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.indexOf(begin, i + 1), -1, 'one block');
  assert.equal(surfaceCss.slice(j + end.length, j + end.length + 2), '\n\n', 'a blank line follows the block');
  const block = surfaceCss.slice(i, j);
  assert.match(block, /임시 이름/);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...bare.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(m => m[1].split(/,(?![^(]*\))/).map(s => s.trim()).filter(Boolean));
  assert.ok(selectors.length >= 8, `real rules (${selectors.length})`);
  for (const sel of selectors) assert.match(sel, /^:root\.egd-design-virtual(?![\w-])/, `scoped: ${sel}`);
  assert.doesNotMatch(bare, /outline\s*:\s*(none|0)\b/);
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no raw colors');
  for (const m of bare.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) assert.match(m[1], /^--egd-/, `token ${m[1]}`);
  const polish = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8');
  assert.match(polish, /const EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'N4FIX'[^\]]*\]/, 'registered in EXTRA_STRIP_BLOCK_NAMES');
  // Only the hidden-row CSS made the move necessary; the block never hides the in-card row itself nor touches the legacy guard.
  assert.doesNotMatch(bare, /egd-desk-window-titlebar|egd-chat-card-header/);
});

// ---- Headless Gecko: real CSS, real module, real layout ----
const pageScript = ({ cssText, moduleUrl }) => `(async () => {
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(cssText)};
  document.head.appendChild(style);
  document.body.style.margin = '0';
  document.documentElement.classList.add('egd-design-virtual');
  const mod = await import(${JSON.stringify(moduleUrl)});
  const frames = (n = 2) => new Promise(resolve => { const step = (k) => k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)); step(n); });

  const viewport = document.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
  const layer = document.createElement('div');
  layer.id = 'egd-canvas-layer';
  layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(0px, 0px) scale(1);';
  viewport.appendChild(layer);
  document.body.appendChild(viewport);

  const calls = [];
  const boardMenuHtml = (id) => '<span class="egd-desk-window-board" role="note" hidden data-testid="window-board"></span>' +
    '<button type="button" class="egd-desk-window-board-menu" title="소속 없음 · 보드에 넣기" aria-label="소속 없음 · 보드에 넣기" aria-haspopup="menu" aria-expanded="false" data-testid="window-board-menu" data-owned="none" data-no-window-drag="true">' +
      '<span class="egd-desk-window-board-menu-text">소속 없음</span><span class="egd-ui-icon egd-desk-window-board-menu-icon" aria-hidden="true"></span></button>';
  const shellCard = (id, cls, identityHtml, x, y, w, h) => {
    const card = document.createElement('div');
    card.id = id;
    card.className = 'egd-canvas-card egd-desk-window ' + cls;
    card.style.cssText = 'position:absolute; left:' + x + 'px; top:' + y + 'px; width:' + w + 'px; height:' + h + 'px; z-index:40010; display:flex; flex-direction:column; background: Canvas;';
    card.innerHTML =
      '<div class="egd-card-header egd-desk-window-header">' +
        '<div class="egd-card-topbar egd-desk-window-titlebar">' +
          '<div class="egd-card-dots-shell"><div class="egd-card-dots"><button type="button" class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></button></div></div>' +
          '<span class="egd-window-grip" aria-hidden="true"></span>' +
          '<div class="egd-desk-window-identity">' + identityHtml + '</div>' +
          boardMenuHtml(id) +
          '<div class="egd-desk-window-actions"></div>' +
        '</div>' +
      '</div>' +
      '<div class="egd-card-body egd-desk-window-body" style="flex:1; min-height:0;">본문</div>';
    layer.appendChild(card);
    return card;
  };
  const chat = document.createElement('div');
  chat.id = 'n4-chat';
  chat.className = 'egd-canvas-card egd-desk-window egd-chat-card';
  chat.style.cssText = 'position:absolute; left:40px; top:80px; width:420px; height:300px; z-index:40011; display:flex; flex-direction:column; background: Canvas;';
  chat.innerHTML =
    '<div class="egd-chat-card-head"><div class="egd-chat-card-header">' +
      '<div class="egd-card-dots-shell"><div class="egd-card-dots"><button type="button" class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></button></div></div>' +
      '<div class="egd-chat-card-title-group"><span class="egd-window-grip" aria-hidden="true"></span><div class="egd-chat-card-title">N4 대화</div></div>' +
      boardMenuHtml('n4-chat') +
      '<div class="egd-chat-card-actions"></div>' +
    '</div></div>' +
    '<div class="egd-chat-card-body" style="flex:1; min-height:0;">대화 본문</div>';
  layer.appendChild(chat);
  const file = shellCard('n4-file', 'egd-file-card', '<span class="egd-ui-icon egd-window-kind-icon"></span><strong class="egd-file-card-title">AGENTS.md</strong>', 560, 80, 420, 300);
  const widget = shellCard('n4-widget', 'egd-widget-card', '<span class="egd-ui-icon egd-window-kind-icon"></span><span class="egd-widget-card-kind-badge">도식</span><strong class="egd-widget-card-title" title="N4 위젯 (더블클릭하여 제목 변경)" data-testid="widget-card-title">N4 위젯</strong>', 40, 760, 420, 260);
  widget.dataset.deskWindowKind = 'widget';
  const onto = shellCard('n4-onto', 'egd-ontology-card', '<span class="egd-ui-icon egd-window-kind-icon"></span><div class="egd-ontology-title">온톨로지</div><div class="egd-ontology-header-lens">과거 · 현재 · 미래  /  가상 · 물리</div>', 560, 760, 520, 260);
  const cards = [chat, file, widget, onto];
  for (const card of cards) {
    const menu = card.querySelector('.egd-desk-window-board-menu');
    menu.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const r = ev.currentTarget.getBoundingClientRect();
      calls.push({ card: card.id, inBar: Boolean(ev.currentTarget.closest('.egd-card-chrome-bar')), w: r.width, h: r.height });
    });
  }
  let fullscreenToggles = 0;
  let widgetTitleEdits = 0;
  widget.querySelector('.egd-widget-card-title').addEventListener('dblclick', () => { widgetTitleEdits += 1; });
  const before = Object.fromEntries(cards.map(c => [c.id, c.outerHTML]));

  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null, surface: {} };
  const ctrl = mod.createCardChromeLayerController({
    window, document, viewport, layer, state,
    getCamera: () => camera,
    isLookOn: () => mod.isCardChromeLookOn(document),
    toggleFullscreen: () => { fullscreenToggles += 1; },
    initialEnabled: true,
  });
  // Each card is measured with its top-right corner panned to screen (1180, 150), so its bar end is on screen at every zoom.
  const setZoom = async (z, card = null) => {
    camera.zoom = z; state.zoom = z;
    camera.pan.x = card ? 1180 - (card.offsetLeft + card.offsetWidth) * z : 0;
    camera.pan.y = card ? 150 - card.offsetTop * z : 0;
    layer.style.transform = 'translate(' + camera.pan.x + 'px, ' + camera.pan.y + 'px) scale(' + z + ')';
    await frames(2);
    ctrl.syncNow();
    await frames(1);
  };
  const visibleBox = (n) => {
    if (!n) return null;
    const r = n.getBoundingClientRect();
    const cs = getComputedStyle(n);
    return { display: cs.display, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  const hitIs = (n) => {
    const r = n.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return Boolean(hit && (hit === n || n.contains(hit)));
  };
  const measure = async (z) => {
    const out = { z, cards: {} };
    for (const card of cards) {
      await setZoom(z, card);
      const item = ctrl.getItemForCard(card.id);
      const bar = item?.querySelector('.egd-card-chrome-bar');
      const menu = document.querySelector('#' + card.id + ' .egd-desk-window-board-menu') || bar?.querySelector('.egd-desk-window-board-menu');
      const title = bar?.querySelector('.egd-card-chrome-title');
      const actions = bar?.querySelector('.egd-card-chrome-actions');
      const mb = visibleBox(menu);
      const tb = visibleBox(title);
      const ab = visibleBox(actions);
      const hit = menu ? hitIs(menu) : false;
      if (hit) {
        const r = menu.getBoundingClientRect();
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).click();
      }
      out.cards[card.id] = {
        menuInBar: Boolean(menu?.closest('.egd-card-chrome-bar')),
        menuInCard: card.contains(menu),
        menuBox: mb,
        menuHit: hit,
        rightOfTitle: Boolean(mb && tb && mb.left >= tb.right - 0.5),
        leftOfActions: Boolean(mb && ab && mb.right <= ab.left + 0.5),
        menuText: menu?.textContent || null,
        hitWhat: (() => { if (!mb || !(mb.w > 0)) return null; const h = document.elementFromPoint(mb.left + mb.w / 2, mb.top + mb.h / 2); return h ? (h.className?.baseVal ?? h.className ?? h.tagName) + '@' + (h.closest('[id]')?.id || '') : null; })(),
        density: item?.getAttribute('data-chrome-density') || null,
        clip: item?.style.clipPath || '',
        rowDisplay: getComputedStyle(card.querySelector('.egd-desk-window-titlebar, .egd-chat-card-header')).display,
      };
    }
    await setZoom(z, onto);
    const lens = document.querySelector('.egd-ontology-header-lens');
    const lb = visibleBox(lens);
    const body = onto.querySelector('.egd-card-body').getBoundingClientRect();
    const cr = onto.getBoundingClientRect();
    out.lens = {
      inCard: onto.contains(lens),
      inLayer: layer.contains(lens),
      inHead: lens.parentElement === onto.querySelector(':scope > .egd-card-header'),
      afterRow: lens.previousElementSibling?.classList.contains('egd-desk-window-titlebar') === true,
      box: lb,
      hit: hitIs(lens),
      aboveBody: Boolean(lb && lb.bottom <= body.top + 0.5 && lb.top >= cr.top - 0.5),
      fontPx: parseFloat(getComputedStyle(lens).fontSize) * z,
      text: lens.textContent,
    };
    // Widget: the chrome title double click is still focus view; the in-card title stays where it was (hidden with its row).
    await setZoom(z, widget);
    const wItem = ctrl.getItemForCard(widget.id);
    const wTitle = wItem.querySelector('.egd-card-chrome-title');
    const toggled = fullscreenToggles;
    const edits = widgetTitleEdits;
    wTitle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    const inCardTitle = widget.querySelector('.egd-widget-card-title');
    out.widget = {
      chromeTitle: wTitle.textContent,
      dblclickTogglesFocus: fullscreenToggles === toggled + 1,
      dblclickEditsTitle: widgetTitleEdits !== edits,
      inCardTitleDisplayChain: (() => { let n = inCardTitle; while (n && n !== widget) { if (getComputedStyle(n).display === 'none') return 'hidden'; n = n.parentElement; } return 'shown'; })(),
    };
    return out;
  };

  const result = { on: [] };
  for (const z of [0.4, 1, 2]) result.on.push(await measure(z));
  result.callsOn = calls.splice(0);

  // Layer off by capability: every card is byte-for-byte what it was, and the Board menu works in its own row.
  await setZoom(1);
  ctrl.setEnabled(false);
  await frames(2);
  result.offCap = {
    enabled: ctrl.isEnabled(),
    same: Object.fromEntries(cards.map(c => [c.id, c.outerHTML === before[c.id]])),
    barMenus: document.querySelectorAll('#egd-card-chrome-layer .egd-desk-window-board-menu').length,
    lensInRow: Boolean(onto.querySelector('.egd-desk-window-titlebar .egd-ontology-header-lens')),
  };
  for (const card of cards) {
    await setZoom(1, card);
    const menu = card.querySelector('.egd-desk-window-board-menu');
    if (hitIs(menu)) { const r = menu.getBoundingClientRect(); document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).click(); }
  }
  result.callsOffCap = calls.splice(0);

  // On again, then the look goes off mid-session: same byte-for-byte result. (Overview camera: all four cards on screen;
  // a card that is off screen keeps its elements until it comes on screen, like the rest of its chrome.)
  await setZoom(0.4);
  ctrl.setEnabled(true);
  await frames(2);
  ctrl.syncNow();
  result.reOn = { barMenus: document.querySelectorAll('#egd-card-chrome-layer .egd-desk-window-board-menu').length };
  document.documentElement.classList.remove('egd-design-virtual');
  await Promise.resolve();
  await frames(3);
  result.offLook = {
    enabled: ctrl.isEnabled(),
    same: Object.fromEntries(cards.map(c => [c.id, c.outerHTML === before[c.id]])),
    barMenus: document.querySelectorAll('#egd-card-chrome-layer .egd-desk-window-board-menu').length,
  };

  // Look on again, then the first-browser focus mode shows the old rows again: the elements go home while it lasts.
  document.documentElement.classList.add('egd-design-virtual');
  await Promise.resolve();
  await frames(3);
  ctrl.syncNow();
  const movedBeforeFocus = document.querySelectorAll('#egd-card-chrome-layer .egd-desk-window-board-menu').length;
  document.documentElement.classList.add('egd-initial-browser-focus');
  await Promise.resolve();
  await frames(3);
  result.initialFocus = {
    movedBeforeFocus,
    barMenus: document.querySelectorAll('#egd-card-chrome-layer .egd-desk-window-board-menu').length,
    fileMenuDisplay: getComputedStyle(file.querySelector('.egd-desk-window-board-menu')).display,
    fileRowDisplay: getComputedStyle(file.querySelector('.egd-desk-window-titlebar')).display,
    same: Object.fromEntries(cards.map(c => [c.id, c.outerHTML === before[c.id]])),
  };
  document.documentElement.classList.remove('egd-initial-browser-focus');
  await Promise.resolve();
  await frames(3);
  result.afterFocus = { barMenus: document.querySelectorAll('#egd-card-chrome-layer .egd-desk-window-board-menu').length };

  // A card that leaves the layer's targets (collapsed) gets its elements back at once.
  file.classList.add('egd-card-collapsed');
  await frames(3);
  ctrl.syncNow();
  result.collapsed = { fileSame: file.outerHTML.replace(' egd-card-collapsed', '') === before[file.id] };
  file.classList.remove('egd-card-collapsed');
  ctrl.destroy();
  result.destroyed = { same: Object.fromEntries(cards.map(c => [c.id, c.outerHTML === before[c.id]])) };
  return result;
})()`;

test('N4FIX-4. Headless Gecko: layer on -> Board menu in the chrome bar and the ontology lens on the content top line at 0.4/1/2x; off -> byte-for-byte the same', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-n4fix-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);
  const result = await gecko.eval(pageScript({ cssText: surfaceCss, moduleUrl: chromeLayerDataUrl }));

  for (const snap of result.on) {
    for (const [id, c] of Object.entries(snap.cards)) {
      const where = `zoom ${snap.z} ${id}`;
      assert.equal(c.rowDisplay, 'none', `${where}: the in-card title row is still hidden (unchanged CSS)`);
      assert.equal(c.menuInBar, true, `${where}: the Board menu sits in the chrome bar`);
      assert.equal(c.menuInCard, false, `${where}: and not in the hidden row`);
      assert.notEqual(c.menuBox.display, 'none', `${where}: rendered`);
      assert.equal(c.menuBox.h, 22, `${where}: screen-fixed 22px high at every zoom`);
      assert.ok(c.menuBox.w >= 22 && c.menuBox.w <= 120, `${where}: width ${c.menuBox.w}`);
      assert.equal(c.menuHit, true, `${where}: a press at its centre reaches the Board menu (${JSON.stringify({ hit: c.hitWhat, box: c.menuBox, density: c.density, clip: c.clip })})`);
      assert.equal(c.rightOfTitle, true, `${where}: right of the title`);
      assert.equal(c.leftOfActions, true, `${where}: before the window buttons`);
      assert.match(c.menuText, /소속 없음/, `${where}: the same words`);
    }
    assert.equal(snap.lens.inCard && snap.lens.inLayer && snap.lens.inHead && snap.lens.afterRow, true, `zoom ${snap.z}: lens in the card head, right after the hidden row (layer 1)`);
    assert.notEqual(snap.lens.box.display, 'none', `zoom ${snap.z}: lens rendered`);
    assert.ok(snap.lens.box.w > 0 && snap.lens.box.h > 0, `zoom ${snap.z}: lens has a box`);
    assert.equal(snap.lens.hit, true, `zoom ${snap.z}: the lens is on top at its centre`);
    assert.equal(snap.lens.aboveBody, true, `zoom ${snap.z}: the lens is the top line, above the body`);
    assert.equal(snap.lens.text, '과거 · 현재 · 미래  /  가상 · 물리');
    assert.equal(snap.widget.chromeTitle, 'N4 위젯');
    assert.equal(snap.widget.dblclickTogglesFocus, true, `zoom ${snap.z}: chrome title double click is still focus view (P1F-a)`);
    assert.equal(snap.widget.dblclickEditsTitle, false, `zoom ${snap.z}: and does not start the widget title edit`);
    assert.equal(snap.widget.inCardTitleDisplayChain, 'hidden', `zoom ${snap.z}: the in-card widget title stays in its hidden row (owner decision)`);
  }
  // Every press on the moved Board menu reached the card's own handler from the chrome bar: 4 cards x 3 zooms.
  assert.equal(result.callsOn.length, 12);
  assert.ok(result.callsOn.every(c => c.inBar && c.h === 22), 'pressed in the chrome bar');

  assert.equal(result.offCap.enabled, false);
  assert.deepEqual(result.offCap.same, { 'n4-chat': true, 'n4-file': true, 'n4-widget': true, 'n4-onto': true }, 'capability off: byte-for-byte the same cards');
  assert.equal(result.offCap.barMenus, 0);
  assert.equal(result.offCap.lensInRow, true);
  // 3820f68ea (P1: no empty field that asks to be filled): the head of a conversation in no Board does not say '소속 없음'; its '···' menu has '소속 보드' (egdesk-r1224-chat-head).
  assert.deepEqual(result.callsOffCap.map(c => c.card), ['n4-chat', 'n4-file', 'n4-widget', 'n4-onto'].filter(id => id !== 'n4-chat'), 'capability off: the Board menu works in its own row');
  assert.ok(result.callsOffCap.every(c => !c.inBar));

  assert.equal(result.reOn.barMenus, 4, 'on again: moved again');
  assert.equal(result.offLook.enabled, false);
  assert.deepEqual(result.offLook.same, { 'n4-chat': true, 'n4-file': true, 'n4-widget': true, 'n4-onto': true }, 'look off: byte-for-byte the same cards');
  assert.equal(result.offLook.barMenus, 0);

  assert.equal(result.initialFocus.movedBeforeFocus, 4);
  assert.equal(result.initialFocus.barMenus, 0, 'first-browser focus: elements go home (the old rows show again)');
  assert.notEqual(result.initialFocus.fileRowDisplay, 'none');
  assert.notEqual(result.initialFocus.fileMenuDisplay, 'none');
  assert.deepEqual(result.initialFocus.same, { 'n4-chat': true, 'n4-file': true, 'n4-widget': true, 'n4-onto': true });
  assert.equal(result.afterFocus.barMenus, 4, 'after first-browser focus: moved again');
  assert.equal(result.collapsed.fileSame, true, 'collapsed card: its own row back');
  assert.deepEqual(result.destroyed.same, { 'n4-chat': true, 'n4-file': true, 'n4-widget': true, 'n4-onto': true }, 'destroy: every card restored');
});
