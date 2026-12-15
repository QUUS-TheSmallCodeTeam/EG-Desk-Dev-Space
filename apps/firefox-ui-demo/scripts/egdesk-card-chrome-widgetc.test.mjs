// Round 20261215 lane WIDGETC (임시 이름 파일). Owner decision 17, option C behind a flag (EGDESK_WIDGET_TITLE_NAME_BOX, capability
// widgetTitleNameBox, default off; both 임시 이름): while the card chrome layer hides a widget card's old title row, the row's name box
// (.egd-desk-window-identity: kind icon, kind badge, title) is moved, unchanged, to the card content's top line (the card head, right after
// the hidden row; layer 1, so it follows the zoom). Its title's existing double click opens the existing editor there (Enter saves,
// Esc cancels), the saved title shows in the chrome bar too, and the chrome bar title's double click is still focus view. With option A's
// pencil (EGDESK_WIDGET_TITLE_EDIT_BUTTON) on as well, both work and there is one editor at a time. Off = byte-for-byte as now.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = read('overlay/CSS/eg-desk-surface.uc.css');
const surfaceJs = read('overlay/JS/eg-desk-surface.uc.js');
const bridgeSrc = read('helper/codex-bridge-server.mjs');
const engineCheckSrc = read('helper/egdesk-real-engine-check.mjs');
const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const chromeLayerUrl = toDataUrl(read('overlay/resources/EGDeskCardChromeLayer.sys.mjs'));

test('WIDGETC-1. flag registration: default off, only "on" turns it on; bridge, real-engine check, module, surface wiring, CSS block', () => {
  const line = "...(process.env.EGDESK_WIDGET_TITLE_NAME_BOX === 'on' ? { widgetTitleNameBox: true } : {}),";
  assert.ok(bridgeSrc.includes(line), 'bridge capability gated on === "on"');
  assert.match(engineCheckSrc, /'EGDESK_WIDGET_TITLE_NAME_BOX', \/\/ Lane WIDGETC \(임시 이름\)/);
  assert.equal(CardChromeLayer.CARD_CHROME_WIDGET_NAME_BOX_FLAG, 'EGDESK_WIDGET_TITLE_NAME_BOX');
  assert.equal(CardChromeLayer.CARD_CHROME_WIDGET_NAME_BOX_CAPABILITY, 'widgetTitleNameBox');
  for (const bs of [undefined, null, {}, { capabilities: {} }, { capabilities: { widgetTitleNameBox: 'on' } }, { capabilities: { widgetTitleNameBox: 1 } }, { capabilities: { widgetTitleNameBox: false } }, { capabilities: { widgetTitleEditButton: true } }]) {
    assert.equal(CardChromeLayer.isWidgetTitleNameBoxCapEnabled(bs), false, JSON.stringify(bs));
  }
  assert.equal(CardChromeLayer.isWidgetTitleNameBoxCapEnabled({ capabilities: { widgetTitleNameBox: true } }), true);
  assert.ok(surfaceJs.includes('let widgetTitleNameBoxCapEnabled = false; // 임시 이름 (Lane WIDGETC)'), 'surface default off');
  assert.ok(surfaceJs.includes('state.cardChromeLayer?.setWidgetTitleNameBox?.(widgetTitleNameBoxCapEnabled)'), 'surface follows the capability');
  assert.ok(surfaceJs.includes("initialWidgetTitleNameBox: typeof widgetTitleNameBoxCapEnabled !== 'undefined' ? widgetTitleNameBoxCapEnabled : false,"), 'surface passes the first value');
  // The name box and its editor are the surface's own (no new element, no new words): the title says how to rename, the input has its name.
  assert.ok(surfaceJs.includes("title: `${widget.title} (더블클릭하여 제목 변경)`,"), 'the existing title hint');
  assert.ok(surfaceJs.includes("titleEl.addEventListener('dblclick', openInlineWidgetTitleEditor);"), 'the existing double click editor');
  assert.ok(surfaceJs.includes("shell.slots.identity.appendChild(input);"), 'the editor opens inside the name box, wherever it is');
  // CSS: one V9 block right before the virtual end; every selector starts with the look class and only matches a name box that is a direct
  // child of a widget card head, which only the flag makes happen.
  const blocks = surfaceCss.match(/\/\* EGD-DESIGN-V9-WIDGETC-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-WIDGETC-END \*\//g) || [];
  assert.equal(blocks.length, 1, 'one WIDGETC block');
  // Round rule (Main, same as egdesk-rail-resize test 1): later lanes append their own V9 blocks after this one, so WIDGETC-END is followed
  // only by other complete V9 blocks and then the virtual end, with a blank line after this block and before the virtual end.
  const widgetcEndMark = '/* EGD-DESIGN-V9-WIDGETC-END */', virtualEndMark = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const widgetcEndIdx = surfaceCss.indexOf(widgetcEndMark), virtualEndIdx = surfaceCss.indexOf(virtualEndMark);
  assert.ok(widgetcEndIdx > 0 && virtualEndIdx > widgetcEndIdx, 'before the virtual end');
  const widgetcTail = surfaceCss.slice(widgetcEndIdx + widgetcEndMark.length, virtualEndIdx);
  assert.ok(widgetcTail.startsWith('\n\n') && widgetcTail.endsWith('\n\n'), 'a blank line after the WIDGETC block and before the virtual end');
  assert.equal(widgetcTail.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'only later V9 blocks sit between WIDGETC-END and EGD-DESIGN-VIRTUAL-END');
  const rules = blocks[0].replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...rules.matchAll(/([^{}]+)\{/g)].map(m => m[1].trim());
  assert.ok(selectors.length >= 1);
  for (const sel of selectors) {
    assert.ok(sel.startsWith(':root.egd-design-virtual .egd-widget-card > .egd-card-header > .egd-desk-window-identity'), sel);
  }
  assert.doesNotMatch(rules, /outline\s*:\s*none/);
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'colors by --egd-* tokens only');
});

// ---- Headless Gecko: real CSS, real chrome layer ----
const pageScript = ({ cssText, layerUrl }) => `(async () => {
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(cssText)};
  document.head.appendChild(style);
  document.body.style.margin = '0';
  document.documentElement.classList.add('egd-design-virtual');
  const mod = await import(${JSON.stringify(layerUrl)});
  const frames = (n = 2) => new Promise(resolve => { const step = (k) => k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)); step(n); });
  const tick = () => new Promise(r => setTimeout(r, 0));

  const viewport = document.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
  const layer = document.createElement('div');
  layer.id = 'egd-canvas-layer';
  layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(0px, 0px) scale(1);';
  viewport.appendChild(layer);
  document.body.appendChild(viewport);

  const boardMenuHtml = '<span class="egd-desk-window-board" role="note" hidden></span>' +
    '<button type="button" class="egd-desk-window-board-menu" title="소속 없음 · 보드에 넣기" aria-label="소속 없음 · 보드에 넣기" aria-haspopup="menu" aria-expanded="false">' +
    '<span class="egd-desk-window-board-menu-text">소속 없음</span></button>';
  const dotsHtml = '<div class="egd-card-dots-shell"><div class="egd-card-dots">' +
    '<button type="button" class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></button>' +
    '<button type="button" class="egd-card-dot egd-card-dot-min" aria-label="카드 접기"></button>' +
    '<button type="button" class="egd-card-dot egd-card-dot-max" aria-label="카드 최대화"></button></div></div>';
  const iconHtml = '<svg class="egd-ui-icon egd-window-kind-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" fill="none" stroke="currentColor"></rect></svg>';
  const shellCard = (id, cls, identityHtml, x, y) => {
    const card = document.createElement('div');
    card.id = id;
    card.className = 'egd-canvas-card egd-desk-window ' + cls;
    card.style.cssText = 'position:absolute; left:' + x + 'px; top:' + y + 'px; width:420px; height:300px; z-index:40010; display:flex; flex-direction:column; background: Canvas;';
    card.innerHTML =
      '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">' + dotsHtml +
        '<span class="egd-window-grip" aria-hidden="true"></span>' +
        '<div class="egd-desk-window-identity">' + identityHtml + '</div>' + boardMenuHtml +
        '<div class="egd-desk-window-actions"></div>' +
        '<button type="button" class="egd-desk-window-pin-side" aria-label="사이드 고정"></button>' +
      '</div></div>' +
      '<div class="egd-card-body egd-desk-window-body" style="flex:1; min-height:0;">본문</div>';
    layer.appendChild(card);
    return card;
  };
  const file = shellCard('wc-file', 'egd-file-card', iconHtml + '<strong class="egd-file-card-title">AGENTS.md</strong>', 40, 80);
  const widget = shellCard('wc-widget', 'egd-widget-card', iconHtml + '<span class="egd-widget-card-kind-badge">도식</span><strong class="egd-widget-card-title" title="WC 위젯 (더블클릭하여 제목 변경)">WC 위젯</strong>', 560, 80);
  widget.dataset.deskWindowKind = 'widget';
  file.dataset.deskWindowKind = 'file';
  // The widget title editor, the same steps as the surface's openInlineWidgetTitleEditor (input class, name, keys, blur, no-drag mark).
  const titleEl = widget.querySelector('.egd-widget-card-title');
  const identity = widget.querySelector('.egd-desk-window-identity');
  const head = widget.querySelector(':scope > .egd-card-header');
  const row = head.querySelector(':scope > .egd-desk-window-titlebar');
  let titleEditInput = null;
  const saved = [];
  titleEl.addEventListener('dblclick', (ev) => {
    ev.stopPropagation();
    if (titleEditInput) return;
    const currentTitle = titleEl.textContent.trim();
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'egd-widget-title-input';
    input.value = currentTitle;
    input.maxLength = 80;
    input.setAttribute('aria-label', '위젯 제목 편집');
    input.dataset.noWindowDrag = 'true';
    let settled = false;
    const finish = (commit) => {
      if (settled) return;
      settled = true;
      const next = commit ? String(input.value || '').replace(/[\\r\\n\\t]+/g, ' ').trim().slice(0, 80) : '';
      input.remove();
      titleEditInput = null;
      titleEl.hidden = false;
      if (commit && next && next !== currentTitle) {
        titleEl.textContent = next;
        titleEl.setAttribute('title', next + ' (더블클릭하여 제목 변경)');
        saved.push(next);
      }
    };
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    titleEditInput = input;
    titleEl.hidden = true;
    identity.appendChild(input);
    try { input.focus(); input.select(); } catch {}
  });
  let headerDowns = 0;
  head.addEventListener('mousedown', () => { headerDowns += 1; });
  const classesOf = (parent) => [...parent.children].map(n => n.getAttribute('class')).join(' | ');
  const pristine = { card: widget.outerHTML, row: classesOf(row), file: file.outerHTML };

  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null, surface: {} };
  let fullscreenToggles = 0;
  const ctrl = mod.createCardChromeLayerController({
    window, document, viewport, layer, state,
    getCamera: () => camera,
    isLookOn: () => mod.isCardChromeLookOn(document),
    toggleFullscreen: () => { fullscreenToggles += 1; },
    initialEnabled: true,
  });
  viewport.insertBefore(ctrl.host, layer);
  const setZoom = async (z, card) => {
    camera.zoom = z; state.zoom = z;
    camera.pan.x = 1180 - (card.offsetLeft + card.offsetWidth) * z;
    camera.pan.y = 150 - card.offsetTop * z;
    layer.style.transform = 'translate(' + camera.pan.x + 'px, ' + camera.pan.y + 'px) scale(' + z + ')';
    await frames(2);
    ctrl.syncNow();
    await tick();
    await frames(1);
  };
  const settle = async () => { await tick(); await frames(2); ctrl.syncNow(); await tick(); };
  const itemOf = (card) => ctrl.getItemForCard(card.id);
  const chromeTitleOf = () => itemOf(widget).querySelector('.egd-card-chrome-title');
  const key = (target, k) => { const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); target.dispatchEvent(ev); return ev; };
  const pointOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + Math.min(8, r.width / 2), y: r.top + r.height / 2 }; };
  const mouse = (type, target, detail = 1) => {
    const p = pointOf(target);
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail, clientX: p.x, clientY: p.y, view: window });
    target.dispatchEvent(ev);
    return ev;
  };
  const inputs = () => document.querySelectorAll('.egd-widget-title-input').length;
  const look = () => {
    const cs = (el, props) => { const s = getComputedStyle(el); return Object.fromEntries(props.map(p => [p, s.getPropertyValue(p)])); };
    const icon = identity.querySelector('.egd-window-kind-icon');
    const ir = icon.getBoundingClientRect();
    return {
      box: cs(identity, ['display', 'align-items', 'column-gap']),
      icon: { w: Math.round(ir.width / camera.zoom), h: Math.round(ir.height / camera.zoom) },
      badge: cs(identity.querySelector('.egd-widget-card-kind-badge'), ['font-size', 'font-weight', 'padding-left', 'padding-top', 'margin-right', 'border-radius', 'background-color', 'color']),
      title: cs(titleEl, ['font-size', 'font-weight', 'color', 'cursor', 'white-space', 'text-overflow']),
    };
  };
  const result = {};

  // ---- off (the default) ----
  await setZoom(1, widget);
  const rowWithLayer = classesOf(row); // the Board label and menu are in the bar (lane N4FIX), the name box is still in the hidden row
  const offSnap = { card: widget.outerHTML, item: itemOf(widget).outerHTML, file: file.outerHTML, fileItem: itemOf(file).outerHTML };
  const offDbl = mouse('dblclick', titleEl, 2);
  await tick();
  result.off = {
    isOn: ctrl.isWidgetTitleNameBoxOn(),
    boxInRow: identity.parentNode === row,
    boxDrawn: identity.checkVisibility(),
    dblBlocked: offDbl.defaultPrevented,
    editorOpened: inputs() > 0,
    rowWithLayer,
  };

  // ---- C on ----
  ctrl.setWidgetTitleNameBox(true);
  await setZoom(1, widget);
  result.on = {
    isOn: ctrl.isWidgetTitleNameBoxOn(),
    parentIsHead: identity.parentNode === head,
    afterRow: identity.previousElementSibling === row,
    rowHidden: !row.checkVisibility(),
    boxDrawn: identity.checkVisibility(),
    rowNow: classesOf(row),
    fileSame: file.outerHTML === offSnap.file,
    chromeTitle: chromeTitleOf().textContent,
  };
  result.zoom = [];
  for (const z of [0.4, 1, 2]) {
    await setZoom(z, widget);
    const r = identity.getBoundingClientRect();
    const bar = itemOf(widget).querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const hit = document.elementFromPoint(pointOf(titleEl).x, pointOf(titleEl).y);
    const borderTop = parseFloat(getComputedStyle(widget).borderTopWidth) || 0;
    result.zoom.push({ z, h: r.height, w: r.width, topGap: r.top - widget.getBoundingClientRect().top - borderTop * z, borderTop, barH: bar.height, titleHit: hit === titleEl, drawn: identity.checkVisibility() });
  }
  await setZoom(1, widget);
  result.lookOn = look();
  const restH = identity.getBoundingClientRect().height;

  // Double click on the name box title: the existing editor opens right there. Enter saves; the chrome bar title follows.
  const d1 = mouse('dblclick', titleEl, 2);
  await tick();
  const input = identity.querySelector('.egd-widget-title-input');
  const md = input ? mouse('mousedown', input) : null;
  result.editC = {
    dblPrevented: d1.defaultPrevented,
    inputInBox: Boolean(input),
    boxInHead: identity.parentNode === head,
    focused: document.activeElement === input,
    value: input?.value,
    titleHidden: titleEl.hidden,
    inputDownPrevented: md ? md.defaultPrevented : null,
    restH,
    editH: identity.getBoundingClientRect().height,
    inputDrawn: input ? input.checkVisibility() : false,
    inputH: input ? input.getBoundingClientRect().height : 0,
    inputInsideLine: input ? (() => { const a = input.getBoundingClientRect(); const b = identity.getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom; })() : false,
    chromeTitleHidden: chromeTitleOf().hidden,
    fullscreenToggles,
  };
  input.value = 'WC 새 이름';
  key(input, 'Enter');
  await settle();
  result.enterC = { saved: saved.slice(), title: titleEl.textContent, titleHidden: titleEl.hidden, chromeTitle: chromeTitleOf().textContent, inputs: inputs(), fullscreenToggles };
  // Esc cancels.
  mouse('dblclick', titleEl, 2);
  await tick();
  const input2 = identity.querySelector('.egd-widget-title-input');
  if (input2) { input2.value = '버려질 이름'; key(input2, 'Escape'); }
  await settle();
  result.escC = { opened: Boolean(input2), savedCount: saved.length, title: titleEl.textContent, chromeTitle: chromeTitleOf().textContent, titleHidden: titleEl.hidden, inputs: inputs() };
  // The chrome bar title's double click is still focus view (lane P1F-a).
  const tBar = fullscreenToggles;
  const ct = chromeTitleOf();
  const hitBar = document.elementFromPoint(pointOf(ct).x, pointOf(ct).y);
  mouse('dblclick', hitBar, 2);
  await tick();
  result.barDbl = { focusView: fullscreenToggles - tBar, editorOpened: inputs() > 0 };
  // Only the moved name box is let through: the rest of the hidden row is still held back.
  const downs0 = headerDowns;
  const t0 = fullscreenToggles;
  const gripDown = mouse('mousedown', row.querySelector('.egd-window-grip'));
  const badge = identity.querySelector('.egd-widget-card-kind-badge');
  const badgeDown = mouse('mousedown', badge);
  const badgeDbl = mouse('dblclick', badge, 2);
  await tick();
  result.guard = {
    gripBlocked: gripDown.defaultPrevented,
    badgeDownPassed: !badgeDown.defaultPrevented,
    headerDowns: headerDowns - downs0,
    badgeDblEditor: inputs() > 0,
    badgeDblFocusView: fullscreenToggles - t0,
    badgeDblPrevented: badgeDbl.defaultPrevented,
  };

  // ---- A + C ----
  ctrl.setWidgetTitleEditButton(true);
  await setZoom(1, widget);
  const wBar = itemOf(widget).querySelector('.egd-card-chrome-bar');
  const pencil = wBar.querySelector('.egd-card-chrome-btn-edit-title');
  pencil.click();
  await tick();
  const inA = wBar.querySelector('.egd-widget-title-input');
  result.editA = {
    pencil: Boolean(pencil),
    inputInBar: Boolean(inA) && inA.parentNode === wBar,
    focused: document.activeElement === inA,
    boxInHead: identity.parentNode === head,
    boxDrawn: identity.checkVisibility(),
    boxTitleHidden: titleEl.hidden,
    chromeTitleHidden: chromeTitleOf().hidden,
    inputs: inputs(),
  };
  inA.value = 'WC 둘 다';
  key(inA, 'Enter');
  await settle();
  result.enterA = { saved: saved.slice(), title: titleEl.textContent, titleHidden: titleEl.hidden, chromeTitle: chromeTitleOf().textContent, chromeTitleHidden: chromeTitleOf().hidden, inputs: inputs(), boxInHead: identity.parentNode === head };
  // The name box editor is open, then the pencil: still one editor, now in the bar.
  mouse('dblclick', titleEl, 2);
  await tick();
  const inC = identity.querySelector('.egd-widget-title-input');
  pencil.click();
  await tick();
  result.cThenA = { openedInBox: Boolean(inC), nowInBar: Boolean(inC) && inC.parentNode === wBar, inputs: inputs(), focused: document.activeElement === inC };
  if (inC) key(inC, 'Escape');
  await settle();
  result.cThenAEsc = { inputs: inputs(), title: titleEl.textContent, titleHidden: titleEl.hidden, chromeTitleHidden: chromeTitleOf().hidden, savedCount: saved.length };
  // The pencil editor is open, then a double click in the name box: its title is away while editing, the badge does nothing.
  pencil.click();
  await tick();
  const inA2 = wBar.querySelector('.egd-widget-title-input');
  const t1 = fullscreenToggles;
  mouse('dblclick', identity.querySelector('.egd-widget-card-kind-badge'), 2);
  await tick();
  result.aThenC = { titleHidden: titleEl.hidden, inputs: inputs(), stillInBar: Boolean(inA2) && inA2.parentNode === wBar, focusView: fullscreenToggles - t1 };
  if (inA2) key(inA2, 'Escape');
  await settle();
  result.aThenCEsc = { inputs: inputs(), titleHidden: titleEl.hidden, chromeTitleHidden: chromeTitleOf().hidden, savedCount: saved.length };
  ctrl.setWidgetTitleEditButton(false);
  await setZoom(1, widget);

  // ---- the layer goes off in the middle of a name box edit: the name box goes home (original place), the editor carries on there ----
  mouse('dblclick', titleEl, 2);
  await tick();
  const inMid = identity.querySelector('.egd-widget-title-input');
  ctrl.setEnabled(false);
  await frames(2);
  result.offMidEdit = { opened: Boolean(inMid), boxHome: identity.parentNode === row, inputStill: Boolean(inMid) && identity.contains(inMid), row: classesOf(row) };
  if (inMid) { inMid.focus(); key(inMid, 'Escape'); }
  await tick();
  titleEl.textContent = 'WC 위젯';
  titleEl.setAttribute('title', 'WC 위젯 (더블클릭하여 제목 변경)');
  result.layerOff = { row: classesOf(row), sameAsPristine: widget.outerHTML === pristine.card, inputs: inputs() };
  ctrl.setEnabled(true);
  await setZoom(1, widget);
  result.reOn = { parentIsHead: identity.parentNode === head, row: classesOf(row) };

  // ---- first browser focus shows the old row again: the name box goes home, then comes back ----
  document.documentElement.classList.add('egd-initial-browser-focus');
  await settle();
  result.browserFocus = { boxHome: identity.parentNode === row, row: classesOf(row), rowDrawn: row.checkVisibility() };
  result.lookOld = look();
  document.documentElement.classList.remove('egd-initial-browser-focus');
  await settle();
  result.browserFocusEnd = { parentIsHead: identity.parentNode === head };

  // ---- a folded card keeps its old row (the CSS does not hide it): the name box goes home, then comes back ----
  widget.classList.add('egd-card-collapsed');
  await settle();
  result.collapsed = { boxHome: identity.parentNode === row };
  widget.classList.remove('egd-card-collapsed');
  await settle();
  result.uncollapsed = { parentIsHead: identity.parentNode === head };

  // ---- flag back off: byte-for-byte the never-on card and bar ----
  ctrl.setWidgetTitleNameBox(false);
  await setZoom(1, widget);
  await settle();
  result.backOff = {
    isOn: ctrl.isWidgetTitleNameBoxOn(),
    boxHome: identity.parentNode === row,
    row: classesOf(row),
    sameCard: widget.outerHTML === offSnap.card,
    sameItem: itemOf(widget).outerHTML === offSnap.item,
    sameFile: file.outerHTML === offSnap.file,
    sameFileItem: itemOf(file).outerHTML === offSnap.fileItem,
  };
  const offDbl2 = mouse('dblclick', titleEl, 2);
  await tick();
  result.backOffDbl = { blocked: offDbl2.defaultPrevented, editorOpened: inputs() > 0 };
  ctrl.destroy();
  result.destroyed = { row: classesOf(row), sameAsPristine: widget.outerHTML === pristine.card };
  result.pristineRow = pristine.row;
  return result;
})()`;

test('WIDGETC-2. Headless Gecko: flag C off = as now; on = the old name box is the content top line (follows the zoom), its title double click edits there (Enter saves, Esc cancels), the bar title follows, bar double click is still focus view; with A both work; goes home when the layer is off, the first browser focus shows the row, or the card is folded', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-widgetc-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);
  const r = await gecko.eval(pageScript({ cssText: surfaceCss, layerUrl: chromeLayerUrl }));
  const pristineRow = 'egd-card-dots-shell | egd-window-grip | egd-desk-window-identity | egd-desk-window-board | egd-desk-window-board-menu | egd-desk-window-actions | egd-desk-window-pin-side';
  assert.equal(r.pristineRow, pristineRow);
  const rowWithoutBox = 'egd-card-dots-shell | egd-window-grip | egd-desk-window-actions | egd-desk-window-pin-side';

  // Off (the default): nothing moves, the name box stays in the hidden row, and its double click is held back as before.
  assert.deepEqual(r.off, {
    isOn: false, boxInRow: true, boxDrawn: false, dblBlocked: true, editorOpened: false,
    rowWithLayer: 'egd-card-dots-shell | egd-window-grip | egd-desk-window-identity | egd-desk-window-actions | egd-desk-window-pin-side',
  }, JSON.stringify(r.off));

  // On: the same element is the card head's line right after the hidden row; the file card is untouched.
  assert.deepEqual(r.on, { isOn: true, parentIsHead: true, afterRow: true, rowHidden: true, boxDrawn: true, rowNow: rowWithoutBox, fileSame: true, chromeTitle: 'WC 위젯' }, JSON.stringify(r.on));
  // Layer 1: the line shrinks and grows with the zoom while the chrome bar stays one screen size.
  const base = r.zoom.find(z => z.z === 1);
  for (const z of r.zoom) {
    assert.equal(z.drawn, true, `zoom ${z.z}: drawn`);
    assert.ok(Math.abs(z.h - base.h * z.z) <= 1.5, `zoom ${z.z}: line height ${z.h} follows the zoom (1x ${base.h})`);
    assert.ok(Math.abs(z.w - base.w * z.z) <= 2, `zoom ${z.z}: line width ${z.w} follows the zoom (1x ${base.w})`);
    assert.ok(Math.abs(z.topGap) <= 1.5, `zoom ${z.z}: it is the content's top line, right inside the card border (gap ${z.topGap}, border ${z.borderTop})`);
    assert.ok(Math.abs(z.barH - base.barH) <= 0.5, `zoom ${z.z}: the chrome bar keeps its size (${z.barH})`);
  }
  assert.ok(base.h >= 24 && base.h <= 30, `1x line height ${base.h}`);
  assert.equal(r.zoom.find(z => z.z === 1).titleHit && r.zoom.find(z => z.z === 2).titleHit, true, 'the title is on top where it is drawn (1x, 2x)');
  // The old look: the same computed look as in the old row (the first browser focus shows the old row).
  assert.deepEqual(r.lookOn, r.lookOld, `old look kept: ${JSON.stringify({ on: r.lookOn, old: r.lookOld })}`);
  assert.equal(r.lookOn.box['column-gap'], '6px');
  assert.deepEqual(r.lookOn.icon, { w: 14, h: 14 });

  // Name box editing: double click opens the existing editor in the line, Enter saves, the bar title follows, Esc cancels.
  assert.equal(r.editC.dblPrevented, false, 'the title double click is not held back');
  assert.equal(r.editC.inputInBox && r.editC.boxInHead, true, 'the existing input opens in the name box line');
  assert.equal(r.editC.focused, true);
  assert.equal(r.editC.value, 'WC 위젯');
  assert.equal(r.editC.titleHidden, true, 'the input takes the title place, as before');
  assert.equal(r.editC.inputDownPrevented, false, 'a press in the input is not held back (caret placing)');
  assert.equal(r.editC.inputDrawn, true);
  assert.equal(r.editC.inputH, 22, 'the input is 22px with its border, like option A in the bar');
  assert.equal(r.editC.inputInsideLine, true);
  assert.ok(Math.abs(r.editC.editH - r.editC.restH) <= 0.5, `the line keeps its height while editing (${r.editC.restH} -> ${r.editC.editH})`);
  assert.equal(r.editC.chromeTitleHidden, false, 'the bar title stays');
  assert.equal(r.editC.fullscreenToggles, 0);
  assert.deepEqual(r.enterC, { saved: ['WC 새 이름'], title: 'WC 새 이름', titleHidden: false, chromeTitle: 'WC 새 이름', inputs: 0, fullscreenToggles: 0 }, 'Enter saves; the chrome bar title follows');
  assert.deepEqual(r.escC, { opened: true, savedCount: 1, title: 'WC 새 이름', chromeTitle: 'WC 새 이름', titleHidden: false, inputs: 0 }, 'Esc saves nothing');
  assert.deepEqual(r.barDbl, { focusView: 1, editorOpened: false }, 'the chrome bar title double click is still focus view (P1F-a)');
  assert.deepEqual(r.guard, { gripBlocked: true, badgeDownPassed: true, headerDowns: 1, badgeDblEditor: false, badgeDblFocusView: 0, badgeDblPrevented: false }, `only the moved name box is let through: ${JSON.stringify(r.guard)}`);

  // A + C: the pencil edits in the bar title place, the name box title edits in the line, one editor at a time.
  assert.deepEqual(r.editA, { pencil: true, inputInBar: true, focused: true, boxInHead: true, boxDrawn: true, boxTitleHidden: true, chromeTitleHidden: true, inputs: 1 }, JSON.stringify(r.editA));
  assert.deepEqual(r.enterA, { saved: ['WC 새 이름', 'WC 둘 다'], title: 'WC 둘 다', titleHidden: false, chromeTitle: 'WC 둘 다', chromeTitleHidden: false, inputs: 0, boxInHead: true }, JSON.stringify(r.enterA));
  assert.deepEqual(r.cThenA, { openedInBox: true, nowInBar: true, inputs: 1, focused: true }, `line editor then pencil: the same input moves to the bar (${JSON.stringify(r.cThenA)})`);
  assert.deepEqual(r.cThenAEsc, { inputs: 0, title: 'WC 둘 다', titleHidden: false, chromeTitleHidden: false, savedCount: 2 }, JSON.stringify(r.cThenAEsc));
  assert.deepEqual(r.aThenC, { titleHidden: true, inputs: 1, stillInBar: true, focusView: 0 }, JSON.stringify(r.aThenC));
  assert.deepEqual(r.aThenCEsc, { inputs: 0, titleHidden: false, chromeTitleHidden: false, savedCount: 2 }, JSON.stringify(r.aThenCEsc));

  // Layer off mid-edit: the name box (with the open input) is back at its original place; with the title reset it is the pristine card.
  assert.deepEqual(r.offMidEdit, { opened: true, boxHome: true, inputStill: true, row: pristineRow }, JSON.stringify(r.offMidEdit));
  assert.deepEqual(r.layerOff, { row: pristineRow, sameAsPristine: true, inputs: 0 }, JSON.stringify(r.layerOff));
  assert.deepEqual(r.reOn, { parentIsHead: true, row: rowWithoutBox });
  assert.deepEqual(r.browserFocus, { boxHome: true, row: pristineRow, rowDrawn: true }, 'first browser focus: the old row is back with its name box in place');
  assert.deepEqual(r.browserFocusEnd, { parentIsHead: true });
  assert.deepEqual(r.collapsed, { boxHome: true }, 'a folded card keeps its name box in the old row');
  assert.deepEqual(r.uncollapsed, { parentIsHead: true });

  // Flag back off: byte-for-byte the never-on card and bar, and the double click is held back again.
  assert.deepEqual(r.backOff, { isOn: false, boxHome: true, row: 'egd-card-dots-shell | egd-window-grip | egd-desk-window-identity | egd-desk-window-actions | egd-desk-window-pin-side', sameCard: true, sameItem: true, sameFile: true, sameFileItem: true }, JSON.stringify(r.backOff));
  assert.deepEqual(r.backOffDbl, { blocked: true, editorOpened: false });
  assert.deepEqual(r.destroyed, { row: pristineRow, sameAsPristine: true }, 'destroying the layer leaves the pristine card');
});
