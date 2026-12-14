// Round 20261215 lane N4FIX2 (임시 이름 파일). Two follow-ups to lane N4FIX:
//  (1) Roving: the Board menu that N4FIX moved into the chrome bar joins the bar's roving toolbar (one Tab stop per bar, in the
//      arrow-key cycle), and buttons that the density CSS hides with display:none (IE2E 93cf4ab2: compact hides pin, sidepanel and
//      minimize) leave the cycle, so -> at zoom 0.4 no longer hands the Tab stop to a button that is not on screen.
//  (2) Owner decision 2, option A behind a flag (EGDESK_WIDGET_TITLE_EDIT_BUTTON, capability widgetTitleEditButton, default off):
//      a pencil button in the widget card's chrome bar, named with the existing words '위젯 제목 편집', opens the existing widget
//      title editor and moves its input to the bar title place (Enter saves, Esc cancels, as before). Off = byte-for-byte as now.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as A11y from '../overlay/resources/EGDeskCardChromeA11y.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = read('overlay/CSS/eg-desk-surface.uc.css');
const surfaceJs = read('overlay/JS/eg-desk-surface.uc.js');
const bridgeSrc = read('helper/codex-bridge-server.mjs');
const engineCheckSrc = read('helper/egdesk-real-engine-check.mjs');
const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const timerUrl = toDataUrl(read('overlay/resources/EGDeskSystemTimer.sys.mjs'));
const focusNavUrl = toDataUrl(read('overlay/resources/EGDeskFocusNavigation.sys.mjs').replace("'./EGDeskSystemTimer.sys.mjs'", JSON.stringify(timerUrl)));
const a11yUrl = toDataUrl(read('overlay/resources/EGDeskCardChromeA11y.sys.mjs').replace("'./EGDeskFocusNavigation.sys.mjs'", JSON.stringify(focusNavUrl)));
const chromeLayerUrl = toDataUrl(read('overlay/resources/EGDeskCardChromeLayer.sys.mjs'));

test('N4FIX2-1. roving items: the moved Board menu first, then the window buttons; undrawn ones are left out; keys are names', () => {
  const el = (cls, extra = {}) => ({ cls, dataset: {}, classList: { contains: (c) => cls.split(' ').includes(c) }, ...extra });
  const menu = el('egd-desk-window-board-menu', { checkVisibility: () => true });
  const max = el('egd-card-chrome-btn egd-card-chrome-btn-max', { checkVisibility: () => true, dataset: { chromeAction: 'maximize' } });
  const pin = el('egd-card-chrome-btn egd-card-chrome-btn-pin', { checkVisibility: () => false, dataset: { chromeAction: 'pin' } });
  const close = el('egd-card-chrome-btn egd-card-chrome-btn-close', { checkVisibility: () => true, dataset: { chromeAction: 'close' } });
  const bar = { querySelectorAll: (sel) => (sel === '.egd-desk-window-board-menu' ? [menu] : sel === '.egd-card-chrome-btn' ? [max, pin, close] : []) };
  assert.deepEqual(A11y.chromeBarRovingItems(bar), [menu, max, close], 'drawn only, Board menu first');
  pin.checkVisibility = () => true;
  assert.deepEqual(A11y.chromeBarRovingItems(bar), [menu, max, pin, close], 'back in the cycle once drawn again');
  const noLayout = { querySelectorAll: (sel) => (sel === '.egd-card-chrome-btn' ? [el('egd-card-chrome-btn')] : []) };
  assert.equal(A11y.chromeBarRovingItems(noLayout).length, 1, 'a stand-in without drawing info keeps every item, as before');
  assert.equal(A11y.chromeBarRovingKey(max), 'maximize');
  assert.equal(A11y.chromeBarRovingKey(menu), 'board-menu');
});

test('N4FIX2-2. flag registration: default off, only "on" turns it on; bridge, real-engine check, module, surface wiring', () => {
  const line = "...(process.env.EGDESK_WIDGET_TITLE_EDIT_BUTTON === 'on' ? { widgetTitleEditButton: true } : {}),";
  assert.ok(bridgeSrc.includes(line), 'bridge capability gated on === "on"');
  assert.match(engineCheckSrc, /'EGDESK_WIDGET_TITLE_EDIT_BUTTON', \/\/ Lane N4FIX2 \(임시 이름\)/);
  assert.equal(CardChromeLayer.CARD_CHROME_WIDGET_TITLE_EDIT_FLAG, 'EGDESK_WIDGET_TITLE_EDIT_BUTTON');
  assert.equal(CardChromeLayer.CARD_CHROME_WIDGET_TITLE_EDIT_CAPABILITY, 'widgetTitleEditButton');
  for (const bs of [undefined, null, {}, { capabilities: {} }, { capabilities: { widgetTitleEditButton: 'on' } }, { capabilities: { widgetTitleEditButton: 1 } }, { capabilities: { widgetTitleEditButton: false } }]) {
    assert.equal(CardChromeLayer.isWidgetTitleEditButtonCapEnabled(bs), false, JSON.stringify(bs));
  }
  assert.equal(CardChromeLayer.isWidgetTitleEditButtonCapEnabled({ capabilities: { widgetTitleEditButton: true } }), true);
  // The words are the existing ones: the surface's widget title input name.
  assert.equal(CardChromeLayer.CARD_CHROME_WIDGET_TITLE_EDIT_LABEL, '위젯 제목 편집');
  assert.ok(surfaceJs.includes("'aria-label': '위젯 제목 편집',"), 'the surface already names its widget title input so');
  assert.ok(surfaceJs.includes("let widgetTitleEditButtonCapEnabled = false; // 임시 이름 (Lane N4FIX2)"), 'surface default off');
  assert.ok(surfaceJs.includes('state.cardChromeLayer?.setWidgetTitleEditButton?.(widgetTitleEditButtonCapEnabled)'), 'surface follows the capability');
  assert.ok(surfaceJs.includes("initialWidgetTitleEditButton: typeof widgetTitleEditButtonCapEnabled !== 'undefined' ? widgetTitleEditButtonCapEnabled : false,"), 'surface passes the first value');
});

// ---- Headless Gecko: real CSS, real chrome layer, real A11y module and toolbar binder ----
const pageScript = ({ cssText, layerUrl, a11yModuleUrl }) => `(async () => {
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(cssText)};
  document.head.appendChild(style);
  document.body.style.margin = '0';
  document.documentElement.classList.add('egd-design-virtual');
  const mod = await import(${JSON.stringify(layerUrl)});
  const a11yMod = await import(${JSON.stringify(a11yModuleUrl)});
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
  // Every window control the bar mirrors, so the bar has all five buttons (maximize, pin, sidepanel, minimize, close).
  const dotsHtml = '<div class="egd-card-dots-shell"><div class="egd-card-dots">' +
    '<button type="button" class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></button>' +
    '<button type="button" class="egd-card-dot egd-card-dot-min" aria-label="카드 접기"></button>' +
    '<button type="button" class="egd-card-dot egd-card-dot-max" aria-label="집중 보기"></button></div></div>';
  const sideHtml = '<button type="button" class="egd-desk-window-pin-side" aria-label="사이드 고정"></button>' +
    '<button type="button" data-testid="chat-move-to-panel" aria-label="패널로"></button>';
  const shellCard = (id, cls, identityHtml, x, y) => {
    const card = document.createElement('div');
    card.id = id;
    card.className = 'egd-canvas-card egd-desk-window ' + cls;
    card.style.cssText = 'position:absolute; left:' + x + 'px; top:' + y + 'px; width:420px; height:300px; z-index:40010; display:flex; flex-direction:column; background: Canvas;';
    card.innerHTML =
      '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">' + dotsHtml +
        '<span class="egd-window-grip" aria-hidden="true"></span>' +
        '<div class="egd-desk-window-identity">' + identityHtml + '</div>' + boardMenuHtml +
        '<div class="egd-desk-window-actions">' + sideHtml + '</div>' +
      '</div></div>' +
      '<div class="egd-card-body egd-desk-window-body" style="flex:1; min-height:0;">본문</div>';
    layer.appendChild(card);
    return card;
  };
  const file = shellCard('n42-file', 'egd-file-card', '<strong class="egd-file-card-title">AGENTS.md</strong>', 40, 80);
  const widget = shellCard('n42-widget', 'egd-widget-card', '<span class="egd-widget-card-kind-badge">도식</span><strong class="egd-widget-card-title" title="N42 위젯 (더블클릭하여 제목 변경)">N42 위젯</strong>', 560, 80);
  widget.dataset.deskWindowKind = 'widget';
  // The widget title editor, the same steps as the surface's openInlineWidgetTitleEditor (input class, name, keys, blur).
  const titleEl = widget.querySelector('.egd-widget-card-title');
  const identity = widget.querySelector('.egd-desk-window-identity');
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
    input.setAttribute('aria-label', '위젯 제목 편집');
    let settled = false;
    const finish = (commit) => {
      if (settled) return;
      settled = true;
      const next = commit ? String(input.value || '').trim().slice(0, 80) : '';
      input.remove();
      titleEditInput = null;
      titleEl.hidden = false;
      if (commit && next && next !== currentTitle) { titleEl.textContent = next; saved.push(next); }
    };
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
  const cards = [file, widget];
  const fileBefore = file.outerHTML;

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
  const a11y = a11yMod.attachCardChromeA11y({ window, document, host: ctrl.host, layer });
  const setZoom = async (z, card) => {
    camera.zoom = z; state.zoom = z;
    camera.pan.x = 1180 - (card.offsetLeft + card.offsetWidth) * z;
    camera.pan.y = 150 - card.offsetTop * z;
    layer.style.transform = 'translate(' + camera.pan.x + 'px, ' + camera.pan.y + 'px) scale(' + z + ')';
    await frames(2);
    ctrl.syncNow();
    await tick();
    a11y.runPass();
    await frames(1);
  };
  const itemOf = (card) => ctrl.getItemForCard(card.id);
  const nameOf = (el) => el ? (el.dataset.chromeAction || (el.classList.contains('egd-desk-window-board-menu') ? 'board-menu' : el.className)) : null;
  const drawn = (el) => el.checkVisibility();
  const key = (target, k) => { const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); target.dispatchEvent(ev); return ev; };
  const roving = async (card) => {
    const bar = itemOf(card).querySelector('.egd-card-chrome-bar');
    const all = [...bar.querySelectorAll('.egd-desk-window-board-menu, .egd-card-chrome-btn')];
    const drawnNames = all.filter(drawn).map(nameOf);
    const stops = all.filter(el => el.tabIndex === 0 && drawn(el));
    const start = stops[0] || null;
    const seq = [];
    let stuck = 0;
    if (start) {
      start.focus();
      seq.push(nameOf(document.activeElement));
      for (let i = 0; i < drawnNames.length + 1; i += 1) {
        const before = document.activeElement;
        key(before, 'ArrowRight');
        await tick();
        if (document.activeElement === before) stuck += 1;
        seq.push(nameOf(document.activeElement));
      }
    }
    const after = all.filter(el => el.tabIndex === 0);
    return {
      density: itemOf(card).dataset.chromeDensity,
      drawnNames,
      tabStopsBefore: stops.map(nameOf),
      seq,
      stuck,
      focusOnlyDrawn: seq.every(n => drawnNames.includes(n)),
      tabStopsAfterDrawn: after.filter(drawn).map(nameOf),
      tabStopsAfterUndrawn: after.filter(el => !drawn(el)).map(nameOf),
      gripStop: bar.querySelector('.egd-card-chrome-grip')?.tabIndex,
    };
  };

  const result = { roving: [] };
  for (const z of [0.4, 1, 2]) {
    await setZoom(z, file);
    result.roving.push({ z, file: await roving(file) });
  }
  // IE2E 93cf4ab2 steps: zoom 0.4, focus on maximize, one ->.
  await setZoom(0.4, file);
  const fileBar = itemOf(file).querySelector('.egd-card-chrome-bar');
  const maxBtn = fileBar.querySelector('[data-chrome-action="maximize"]');
  maxBtn.focus();
  key(maxBtn, 'ArrowRight');
  await tick();
  result.ie2e = {
    focused: nameOf(document.activeElement),
    focusedDrawn: document.activeElement ? drawn(document.activeElement) : false,
    stopsDrawn: [...fileBar.querySelectorAll('.egd-desk-window-board-menu, .egd-card-chrome-btn')].filter(el => el.tabIndex === 0 && drawn(el)).map(nameOf),
  };
  // A stop that the density hides gives its place to a drawn one: pin is the stop at 1x, then the bar turns compact.
  await setZoom(1, file);
  const pinBtn = fileBar.querySelector('[data-chrome-action="pin"]');
  pinBtn.focus();
  await tick();
  document.body.focus();
  maxBtn.blur?.(); pinBtn.blur();
  await setZoom(0.4, file);
  result.hiddenStop = {
    pinDrawn: drawn(pinBtn),
    stopsDrawn: [...fileBar.querySelectorAll('.egd-desk-window-board-menu, .egd-card-chrome-btn')].filter(el => el.tabIndex === 0 && drawn(el)).map(nameOf),
  };
  await setZoom(1, file);
  result.backAt1 = { pinInCycle: a11yMod.chromeBarRovingItems(fileBar).includes(pinBtn) };

  // ---- (2) flag ----
  await setZoom(1, widget);
  const wItem = () => itemOf(widget);
  const offSnapshot = { item: wItem().outerHTML, card: widget.outerHTML, file: itemOf(file).outerHTML };
  result.flagOff = { pencils: ctrl.host.querySelectorAll('.egd-card-chrome-btn-edit-title').length, isOn: ctrl.isWidgetTitleEditButtonOn() };
  ctrl.setWidgetTitleEditButton(true);
  await setZoom(1, widget);
  const pencil = wItem().querySelector('.egd-card-chrome-btn-edit-title');
  const wBar = wItem().querySelector('.egd-card-chrome-bar');
  const chromeTitle = wItem().querySelector('.egd-card-chrome-title');
  result.flagOn = {
    pencils: ctrl.host.querySelectorAll('.egd-card-chrome-btn-edit-title').length,
    pencilInWidgetBar: Boolean(pencil && wBar.contains(pencil)),
    label: pencil?.getAttribute('aria-label'),
    title: pencil?.getAttribute('title'),
    inRoving: a11yMod.chromeBarRovingItems(wBar).includes(pencil),
    drawn: pencil ? drawn(pencil) : false,
    hit: (() => { if (!pencil) return false; const r = pencil.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return Boolean(h && (h === pencil || pencil.contains(h))); })(),
    fileHasNone: !itemOf(file).querySelector('.egd-card-chrome-btn-edit-title'),
  };
  // Pencil -> the existing editor opens in the bar title place -> type -> Enter saves.
  pencil.click();
  await tick();
  const input = wBar.querySelector('.egd-widget-title-input');
  const ir = input?.getBoundingClientRect();
  const tr = chromeTitle.getBoundingClientRect();
  result.edit = {
    inputInBar: Boolean(input),
    inputParentIsBar: input?.parentNode === wBar,
    focused: document.activeElement === input,
    value: input?.value,
    chromeTitleHidden: chromeTitle.hidden,
    inputBox: ir ? { w: Math.round(ir.width), h: Math.round(ir.height), left: Math.round(ir.left) } : null,
    legacyStillHasInput: Boolean(widget.querySelector('.egd-widget-title-input')),
  };
  input.value = 'N42 새 이름';
  key(input, 'Enter');
  await tick();
  await frames(2);
  ctrl.syncNow();
  await tick();
  result.enter = {
    saved: saved.slice(),
    legacyTitle: titleEl.textContent,
    chromeTitle: chromeTitle.textContent,
    chromeTitleHidden: chromeTitle.hidden,
    inputGone: !document.querySelector('.egd-widget-title-input'),
    fullscreenToggles,
  };
  // Pencil -> Esc cancels.
  pencil.click();
  await tick();
  const input2 = wBar.querySelector('.egd-widget-title-input');
  input2.value = '버려질 이름';
  key(input2, 'Escape');
  await tick();
  ctrl.syncNow();
  await tick();
  result.esc = {
    opened: Boolean(input2),
    savedCount: saved.length,
    legacyTitle: titleEl.textContent,
    chromeTitle: chromeTitle.textContent,
    chromeTitleHidden: chromeTitle.hidden,
    inputGone: !document.querySelector('.egd-widget-title-input'),
  };
  // The chrome title's double click is still focus view (lane P1F-a).
  const togglesBefore = fullscreenToggles;
  const r = chromeTitle.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + 8, r.top + r.height / 2);
  hit.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + r.height / 2 }));
  await tick();
  result.dblclick = { focusView: fullscreenToggles - togglesBefore, editorOpened: Boolean(document.querySelector('.egd-widget-title-input')) };
  // The layer goes off in the middle of an edit: the input goes home, the editor carries on there.
  pencil.click();
  await tick();
  ctrl.setEnabled(false);
  await frames(2);
  const homeInput = widget.querySelector('.egd-desk-window-identity > .egd-widget-title-input');
  result.offMidEdit = { inputHome: Boolean(homeInput), hostEmpty: ctrl.host.querySelectorAll('.egd-widget-title-input').length === 0 };
  // The Board menu was a roving item while in the bar (tabindex written by the toolbar binder): back home it is byte-for-byte as before.
  result.fileOff = { same: file.outerHTML === fileBefore, menuTabindex: file.querySelector('.egd-desk-window-board-menu')?.getAttribute('tabindex') ?? null };
  if (homeInput) { homeInput.focus(); key(homeInput, 'Escape'); await tick(); }
  ctrl.setEnabled(true);
  await setZoom(1, widget);
  // Flag back off: byte-for-byte the never-on bar and card.
  ctrl.setWidgetTitleEditButton(false);
  await setZoom(1, widget);
  titleEl.textContent = 'N42 위젯';
  await frames(1);
  ctrl.syncNow();
  await tick();
  a11y.runPass();
  result.flagBackOff = {
    pencils: ctrl.host.querySelectorAll('.egd-card-chrome-btn-edit-title').length,
    sameCard: widget.outerHTML === offSnapshot.card,
    sameItem: wItem().outerHTML === offSnapshot.item,
  };
  a11y.destroy();
  ctrl.destroy();
  return result;
})()`;

test('N4FIX2-3. Headless Gecko: -> cycles drawn controls only at 0.4/1/2x (IE2E 93cf4ab2), the Board menu is in the cycle; flag A off/on, pencil -> edit -> Enter saves, Esc cancels, double click is still focus view', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-n4fix2-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);
  const result = await gecko.eval(pageScript({ cssText: surfaceCss, layerUrl: chromeLayerUrl, a11yModuleUrl: a11yUrl }));

  for (const { z, file } of result.roving) {
    const where = `zoom ${z} (${file.density})`;
    assert.ok(file.drawnNames.includes('board-menu'), `${where}: the moved Board menu is in the cycle (${JSON.stringify(file)})`);
    assert.equal(file.tabStopsBefore.length, 1, `${where}: one drawn Tab stop (${JSON.stringify(file)})`);
    assert.equal(file.stuck, 0, `${where}: every -> moves focus (${JSON.stringify(file.seq)})`);
    assert.equal(file.focusOnlyDrawn, true, `${where}: -> visits drawn controls only (${JSON.stringify(file)})`);
    assert.equal(file.seq.length, file.drawnNames.length + 2);
    assert.equal(file.seq[file.seq.length - 1], file.seq[1], `${where}: the cycle wraps`);
    assert.deepEqual([...new Set(file.seq)].sort(), [...file.drawnNames].sort(), `${where}: every drawn control is reached`);
    assert.equal(file.tabStopsAfterDrawn.length, 1, `${where}: the bar keeps one drawn Tab stop (the toolbar stays in Tab order)`);
    assert.equal(file.gripStop, 0, `${where}: the grip stays its own Tab stop`);
  }
  const compact = result.roving.find(r => r.z === 0.4).file;
  assert.equal(compact.density, 'compact');
  for (const hidden of ['pin', 'sidepanel', 'minimize']) assert.equal(compact.drawnNames.includes(hidden), false, `compact: ${hidden} is not drawn and not in the cycle`);
  const full = result.roving.find(r => r.z === 1).file;
  for (const shown of ['board-menu', 'maximize', 'pin', 'sidepanel', 'minimize', 'close']) assert.ok(full.drawnNames.includes(shown), `1x: ${shown} in the cycle`);

  assert.notEqual(result.ie2e.focused, 'maximize', 'IE2E: -> at 0.4 leaves maximize');
  assert.equal(result.ie2e.focusedDrawn, true, `IE2E: and lands on a drawn control (${result.ie2e.focused})`);
  assert.deepEqual(result.ie2e.stopsDrawn, [result.ie2e.focused], 'IE2E: the Tab stop is the focused, drawn control');
  assert.equal(result.hiddenStop.pinDrawn, false);
  assert.equal(result.hiddenStop.stopsDrawn.length, 1, `a stop hidden by the density moves to a drawn control (${JSON.stringify(result.hiddenStop)})`);
  assert.equal(result.backAt1.pinInCycle, true, 'drawn again at 1x: back in the cycle');

  assert.deepEqual(result.flagOff, { pencils: 0, isOn: false }, 'flag off by default: no pencil');
  assert.equal(result.flagOn.pencils, 1, 'flag on: one pencil, on the widget only');
  assert.equal(result.flagOn.pencilInWidgetBar && result.flagOn.fileHasNone, true);
  assert.equal(result.flagOn.label, '위젯 제목 편집');
  assert.equal(result.flagOn.title, '위젯 제목 편집');
  assert.equal(result.flagOn.inRoving && result.flagOn.drawn && result.flagOn.hit, true, `pencil drawn, pressable, in the roving cycle (${JSON.stringify(result.flagOn)})`);
  assert.equal(result.edit.inputInBar && result.edit.inputParentIsBar, true, 'the existing editor input is in the bar title place');
  assert.equal(result.edit.legacyStillHasInput, false, 'and not left in the hidden row');
  assert.equal(result.edit.focused, true, 'focused for typing');
  assert.equal(result.edit.value, 'N42 위젯');
  assert.equal(result.edit.chromeTitleHidden, true, 'the bar title gives its place');
  assert.ok(result.edit.inputBox.w > 40 && result.edit.inputBox.h > 0, `input box ${JSON.stringify(result.edit.inputBox)}`);
  assert.deepEqual(result.enter.saved, ['N42 새 이름'], 'Enter saves through the existing editor');
  assert.equal(result.enter.legacyTitle, 'N42 새 이름');
  assert.equal(result.enter.chromeTitle, 'N42 새 이름', 'the bar title follows');
  assert.equal(result.enter.chromeTitleHidden, false);
  assert.equal(result.enter.inputGone, true);
  assert.equal(result.enter.fullscreenToggles, 0, 'no focus view on the way');
  assert.equal(result.esc.opened, true);
  assert.equal(result.esc.savedCount, 1, 'Esc saves nothing');
  assert.equal(result.esc.legacyTitle, 'N42 새 이름');
  assert.equal(result.esc.chromeTitle, 'N42 새 이름');
  assert.equal(result.esc.chromeTitleHidden, false);
  assert.equal(result.esc.inputGone, true);
  assert.deepEqual(result.dblclick, { focusView: 1, editorOpened: false }, 'the chrome title double click is still focus view (P1F-a)');
  assert.deepEqual(result.offMidEdit, { inputHome: true, hostEmpty: true }, 'layer off mid-edit: the input goes back to the card row');
  assert.deepEqual(result.fileOff, { same: true, menuTabindex: null }, 'layer off after roving: the Board menu goes home without the tabindex the toolbar gave it');
  assert.deepEqual(result.flagBackOff, { pencils: 0, sameCard: true, sameItem: true }, 'flag back off: byte-for-byte the never-on bar and card');
});
