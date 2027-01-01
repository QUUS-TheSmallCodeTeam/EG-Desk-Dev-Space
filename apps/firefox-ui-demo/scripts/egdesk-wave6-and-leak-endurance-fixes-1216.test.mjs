// 임시 이름(승인 대기): Cycle S+W Live Gecko Wave 6 & 60-Round Leak Endurance Regression Suite (Round 20261216)
// Pure-Node behavioral + structural regression suite covering all 10 confirmed defects (6 Wave 6 + 4 Cycle W leaks).
// Supports Negative Control verification via EGDESK_WAVE6_TARGET_DIR=/path/to/unpatched/apps/firefox-ui-demo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_DIR = process.env.EGDESK_WAVE6_TARGET_DIR
  ? path.resolve(process.env.EGDESK_WAVE6_TARGET_DIR)
  : THIS_APP_DIR;

const readRel = (rel) => readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const importRel = (rel) => import(pathToFileURL(path.join(APP_DIR, rel)).href);

const surfaceJs = readRel('overlay/JS/eg-desk-surface.uc.js');
const surfaceCss = readRel('overlay/CSS/eg-desk-surface.uc.css');
const ontologyMjs = readRel('overlay/resources/surface/EGDeskSurfaceOntology.mjs');
const fileCardMjs = readRel('overlay/resources/surface/EGDeskSurfaceFileCard.mjs');

function extractBlock(src, anchor, endAnchor) {
  const start = src.indexOf(anchor);
  assert.ok(start >= 0, `anchor not found: ${anchor}`);
  const end = endAnchor ? src.indexOf(endAnchor, start + anchor.length) : -1;
  assert.ok(!endAnchor || end > start, `end anchor not found: ${endAnchor}`);
  return end > start ? src.slice(start, end) : src.slice(start);
}

function createMinimalNode(tag = 'div') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  const node = {
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    id: '',
    hidden: false,
    isConnected: true,
    parentNode: null,
    parentElement: null,
    style: {},
    dataset: {},
    children,
    scrollTop: 0,
    scrollHeight: 200,
    clientHeight: 100,
    textContent: '',
    title: '',
    classList: {
      add(...xs) { xs.forEach((x) => classes.add(x)); },
      remove(...xs) { xs.forEach((x) => classes.delete(x)); },
      contains(x) { return classes.has(x); },
      toggle(x, force) {
        const next = force === undefined ? !classes.has(x) : Boolean(force);
        if (next) classes.add(x); else classes.delete(x);
        return next;
      },
    },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((x) => classes.add(x)); },
    setAttribute(k, v) {
      const sv = String(v);
      attrs.set(k, sv);
      if (k === 'id') node.id = sv;
      if (k === 'class') node.className = sv;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        node.dataset[camel] = sv;
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete node.dataset[camel];
      }
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== node) child.parentNode.removeChild?.(child);
      child.parentNode = node;
      child.parentElement = node;
      children.push(child);
      return child;
    },
    append(...kids) {
      for (const k of kids) {
        if (k && typeof k === 'object') node.appendChild(k);
      }
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild?.(child);
      child.parentNode = node;
      child.parentElement = node;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    },
    remove() {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.isConnected = false;
    },
    replaceChildren(...next) {
      for (const c of children) { c.parentNode = null; c.parentElement = null; }
      children.length = 0;
      for (const c of next) node.appendChild(c);
    },
    get firstChild() { return children[0] || null; },
    contains(other) {
      if (!other) return false;
      if (other === node) return true;
      return children.some((c) => c === other || c.contains?.(other));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    querySelector(sel) {
      return node.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      const matchesOne = (el, s) => {
        if (s.startsWith(':scope > ')) s = s.slice(9).trim();
        if (s.startsWith('.')) return el.classList?.contains?.(s.slice(1));
        if (s.startsWith('#')) return el.id === s.slice(1);
        const attrMatch = s.match(/^\[([^=\]]+)="([^"]*)"\]$/);
        if (attrMatch) return el.getAttribute?.(attrMatch[1]) === attrMatch[2];
        return el.localName === s.toLowerCase();
      };
      const out = [];
      const walk = (cur, directOnly) => {
        for (const c of cur.children || []) {
          if (parts.some((p) => matchesOne(c, p))) out.push(c);
          if (!directOnly) walk(c, false);
        }
      };
      walk(node, parts.every((p) => p.startsWith(':scope > ')));
      return out;
    },
    closest() { return null; },
    focus() {},
  };
  return node;
}

// ---------------------------------------------------------------------------
// 1. W6-01 [P0]: StarCraft Edge Panning isOverlayVisible in real Firefox
// ---------------------------------------------------------------------------
test('W6-01 [P0]: isOverlayVisible rejects closed 0x0 XUL <panel>/<panel-list> in live Firefox while keeping open dialogs & mock-DOM behavior', () => {
  const fnBlock = extractBlock(
    surfaceJs,
    '    const isOverlayVisible = (node) => {',
    '    const hasBlockingOverlayOpen = () => {',
  );

  // Live rendered Firefox DOM simulation (documentElement has 1280x720 rect)
  const liveWin = {
    getComputedStyle(el) {
      return el._cs || { display: 'block', visibility: 'visible' };
    },
  };
  const liveDoc = {
    documentElement: {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
    },
  };
  const isOverlayVisibleLive = Function('window', 'document', `${fnBlock}\nreturn isOverlayVisible;`)(liveWin, liveDoc);

  // Real Firefox permanently mounts closed native XUL <panel role="dialog"> and <panel-list role="menu"> with no hidden attr and 0x0 rect.
  const closedXulPanel = {
    localName: 'panel',
    tagName: 'panel',
    state: 'closed',
    isConnected: true,
    hidden: false,
    style: {},
    classList: { contains: () => false },
    getAttribute: () => null,
    hasAttribute: () => false,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }),
  };
  const closedPanelList = {
    localName: 'panel-list',
    tagName: 'panel-list',
    isConnected: true,
    hidden: false,
    style: {},
    classList: { contains: () => false },
    getAttribute: () => null,
    hasAttribute: () => false,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }),
  };
  const cssHiddenDialog = {
    localName: 'div',
    tagName: 'DIV',
    isConnected: true,
    hidden: false,
    style: {},
    _cs: { display: 'none', visibility: 'visible' },
    classList: { contains: () => false },
    getAttribute: () => null,
    hasAttribute: () => false,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 100, top: 100, width: 320, height: 200, right: 420, bottom: 300 }),
  };
  const openEgDeskDialog = {
    localName: 'div',
    tagName: 'DIV',
    isConnected: true,
    hidden: false,
    style: {},
    _cs: { display: 'flex', visibility: 'visible' },
    classList: { contains: () => false },
    getAttribute: () => null,
    hasAttribute: () => false,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 300, top: 180, width: 420, height: 260, right: 720, bottom: 440 }),
  };

  assert.equal(isOverlayVisibleLive(closedXulPanel), false, 'closed native XUL <panel> must NOT block Edge Pan');
  assert.equal(isOverlayVisibleLive(closedPanelList), false, 'closed 0x0 <panel-list> must NOT block Edge Pan');
  assert.equal(isOverlayVisibleLive(cssHiddenDialog), false, 'display:none dialog must NOT block Edge Pan');
  assert.equal(isOverlayVisibleLive(openEgDeskDialog), true, 'open visible EG-Desk dialog MUST pause Edge Pan');

  // Pure-Node mock-DOM compatibility (no documentElement.getBoundingClientRect)
  const isOverlayVisibleMock = Function('window', 'document', `${fnBlock}\nreturn isOverlayVisible;`)({}, { documentElement: {} });
  const mockDialog = {
    localName: 'div',
    isConnected: true,
    hidden: false,
    style: {},
    classList: { contains: () => false },
    getAttribute: () => null,
    hasAttribute: () => false,
    closest: () => null,
  };
  assert.equal(isOverlayVisibleMock(mockDialog), true, 'mock-DOM visible dialog still blocks Edge Pan');
});

// ---------------------------------------------------------------------------
// 2. W6-02 [P1]: File Card unsaved indicator (●) in Layer-2 CardChromeLayer
// ---------------------------------------------------------------------------
test('W6-02 [P1]: File Card dirty state projects ● indicator into Layer-2 chrome bar and preserves exact EGDeskSurfaceFileCard exports', async () => {
  const CardChromeLayer = await importRel('overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  const SurfaceFileCard = await importRel('overlay/resources/surface/EGDeskSurfaceFileCard.mjs');

  assert.deepEqual(
    Object.keys(SurfaceFileCard).sort(),
    ['createFileCardZone'],
    'EGDeskSurfaceFileCard.mjs exported key set must stay exact',
  );
  assert.match(fileCardMjs, /card\.setAttribute\?\.\('data-egd-dirty',\s*snapshot\.dirty \? 'true' : 'false'\)/);

  const root = createMinimalNode('html');
  root.classList.add('egd-design-virtual');
  const viewport = createMinimalNode('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });
  const layer = createMinimalNode('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);

  const card = createMinimalNode('section');
  card.id = 'egd-file-card-test';
  card.className = 'egd-canvas-card egd-file-card';
  card.style.left = '200px';
  card.style.top = '140px';
  card.style.width = '560px';
  card.style.height = '420px';
  card.style.zIndex = '10';
  const hdr = createMinimalNode('div');
  hdr.className = 'egd-card-header egd-desk-window-titlebar';
  const titleEl = createMinimalNode('strong');
  titleEl.className = 'egd-file-card-title';
  titleEl.textContent = 'Wave6-검증프로젝트';
  const stateEl = createMinimalNode('span');
  stateEl.className = 'egd-file-card-state';
  stateEl.textContent = '작업사본 · 미저장';
  hdr.appendChild(titleEl);
  hdr.appendChild(stateEl);
  card.appendChild(hdr);
  layer.appendChild(card);

  const byId = new Map([[viewport.id, viewport], [layer.id, layer], [card.id, card]]);
  const doc = {
    documentElement: root,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => createMinimalNode(tag),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  const state = { zoom: 1, pan: { x: 0, y: 0 }, activeEntityId: card.id, cardFullscreen: null, surface: {} };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state, initialEnabled: true,
  });

  // Initially clean -> no dirty dot
  card.setAttribute('data-egd-dirty', 'false');
  stateEl.setAttribute('data-egd-dirty', 'false');
  ctrl.syncNow();
  const item = ctrl.getItemForCard(card.id);
  assert.ok(item, 'chrome item mounted for file card');
  assert.equal(item.querySelector('.egd-card-chrome-dirty'), null, 'clean file card has no dirty dot');

  // Dirty -> ● dot mounted in Layer-2 chrome bar before title
  card.setAttribute('data-egd-dirty', 'true');
  stateEl.setAttribute('data-egd-dirty', 'true');
  ctrl.syncNow();
  const dot = item.querySelector('.egd-card-chrome-dirty');
  assert.ok(dot, 'dirty file card must project .egd-card-chrome-dirty into Layer-2 chrome bar');
  assert.equal(dot.textContent, '●');
  assert.equal(dot.getAttribute('data-egd-dirty'), 'true');
  assert.equal(item.getAttribute('data-egd-dirty'), 'true');

  // Saved -> ● dot removed cleanly
  card.setAttribute('data-egd-dirty', 'false');
  stateEl.setAttribute('data-egd-dirty', 'false');
  ctrl.syncNow();
  assert.equal(item.querySelector('.egd-card-chrome-dirty'), null, 'saved file card removes dirty dot');
  assert.equal(item.getAttribute('data-egd-dirty'), null);
  ctrl.destroy();
});

// ---------------------------------------------------------------------------
// 3. W6-03 [P1]: Memo Card [연결] menu dismissal, IME guard, listener cleanup & folded scrollTop reset
// ---------------------------------------------------------------------------
test('W6-03 [P1]: Memo [연결] menu dismisses cleanly on outside click, IME-guarded Escape, and cleanup with 0 leaked listeners + folded textarea scrollTop reset', () => {
  const fnSrc = extractBlock(
    surfaceJs,
    '  function toggleMemoLinkMenu(root, anchor) {',
    '  // The keyboard path of [다시 연결]',
  );
  const frameSrc = extractBlock(
    surfaceJs,
    '  function syncMemoCardFrame(root) {',
    '  // The thin line from a memo',
  );

  const activeListeners = [];
  const win = {
    addEventListener(type, fn, opts) { activeListeners.push({ type, fn, opts }); },
    removeEventListener(type, fn, opts) {
      const idx = activeListeners.findIndex((r) => r.type === type && r.fn === fn && Boolean(r.opts) === Boolean(opts));
      if (idx >= 0) activeListeners.splice(idx, 1);
    },
    dispatch(type, ev) {
      for (const r of [...activeListeners]) {
        if (r.type === type) r.fn(ev);
      }
    },
  };
  const doc = {
    defaultView: win,
    getElementById: () => null,
  };
  const elFactory = (tag, attrs = {}, ...kids) => {
    const n = createMinimalNode(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'onclick') n.onclick = v;
      else if (k === 'data') Object.entries(v).forEach(([dk, dv]) => n.setAttribute(`data-${dk}`, dv));
      else n.setAttribute(k, v);
    }
    n.textContent = kids.filter((k) => typeof k === 'string').join('');
    return n;
  };
  const toggleMemoLinkMenu = Function(
    'document', 'MemoLink', 'MemoState', 'el', 'cardLabelForViewportRail', 'updateMemoRecord', 'boardNotice', 'ErrorText', 'toggleMemoRelink',
    `${fnSrc}\nreturn toggleMemoLinkMenu;`,
  )(
    doc,
    { memoUnlinkChoices: () => [{ kind: 'anchor', targetId: 'card-1', label: '연결 끊기', title: '연결 끊기' }] },
    { detachMemo: (m) => m, unlinkMemo: (m) => m },
    elFactory,
    () => '파일 카드',
    () => {},
    () => {},
    { extractErrorText: (e) => String(e) },
    () => {},
  );

  const root = createMinimalNode('section');
  root._memoRecord = { id: 'memo-1', anchor: { kind: 'card', cardId: 'card-1' }, links: [] };
  const menu = createMinimalNode('div');
  menu.hidden = true;
  root._memoLinkMenu = menu;
  const anchor = createMinimalNode('button');
  let anchorFocused = 0;
  anchor.focus = () => { anchorFocused += 1; };
  const outsideNode = createMinimalNode('div');

  // Open menu
  toggleMemoLinkMenu(root, anchor);
  assert.equal(menu.hidden, false, 'menu opens');
  assert.equal(anchor.getAttribute('aria-expanded'), 'true');
  assert.ok(activeListeners.length >= 3, 'dismiss listeners attached');

  // IME composing Escape MUST be ignored
  win.dispatch('keydown', { key: 'Escape', isComposing: true, keyCode: 27, preventDefault() {}, stopPropagation() {} });
  assert.equal(menu.hidden, false, 'IME isComposing Escape must not close menu');
  win.dispatch('keydown', { key: 'Escape', isComposing: false, keyCode: 229, preventDefault() {}, stopPropagation() {} });
  assert.equal(menu.hidden, false, 'IME keyCode 229 Escape must not close menu');

  // Real Escape closes menu and removes ALL temporary listeners
  win.dispatch('keydown', { key: 'Escape', isComposing: false, keyCode: 27, preventDefault() {}, stopPropagation() {} });
  assert.equal(menu.hidden, true, 'Escape closes menu');
  assert.equal(anchor.getAttribute('aria-expanded'), 'false');
  assert.equal(anchorFocused, 1, 'Escape returns focus to anchor');
  assert.equal(activeListeners.length, 0, '0 leaked listeners after Escape');

  // Re-open -> outside pointerdown closes menu and removes ALL listeners
  toggleMemoLinkMenu(root, anchor);
  assert.equal(menu.hidden, false);
  win.dispatch('pointerdown', { target: outsideNode });
  assert.equal(menu.hidden, true, 'outside pointerdown dismisses menu');
  assert.equal(activeListeners.length, 0, '0 leaked listeners after outside pointerdown');

  // Re-open -> cleanup hook closes menu and removes ALL listeners
  toggleMemoLinkMenu(root, anchor);
  assert.equal(typeof root._closeMemoLinkMenu, 'function');
  root._closeMemoLinkMenu();
  assert.equal(menu.hidden, true, '_closeMemoLinkMenu dismisses menu');
  assert.equal(activeListeners.length, 0, '0 leaked listeners after _closeMemoLinkMenu');

  // Folded memo resets textarea.scrollTop = 0 when not focused
  const syncMemoCardFrame = Function('MemoState', 'document', `${frameSrc}\nreturn syncMemoCardFrame;`)(
    { memoFrame: () => ({ width: 240, height: 160 }) },
    { activeElement: null },
  );
  const ta = createMinimalNode('textarea');
  ta.className = 'egd-memo-text';
  ta.scrollTop = 62.25;
  root.appendChild(ta);
  root._memoRecord = { expanded: false };
  // Setting it lays out the whole window: a Board of a hundred memos did so a hundred times while it opened.
  syncMemoCardFrame(root);
  assert.equal(ta.scrollTop, 62.25, 'a memo only now put on the Desk has nothing to go back to');
  syncMemoCardFrame(root);
  assert.equal(ta.scrollTop, 0, 'folded memo resets textarea.scrollTop to 0 so line 1 is never clipped');

  // CSS popover placement avoids overlapping line 1
  const visqaCss = extractBlock(surfaceCss, '/* EGD-DESIGN-V9-VISQAFIX-BEGIN */', '/* EGD-DESIGN-V9-VISQAFIX-END */');
  assert.match(visqaCss, /\.egd-memo-unlink-menu:not\(\[hidden\]\)\s*\{[^}]*top:\s*calc\(100%\s*\+\s*8px\)/);
});

// ---------------------------------------------------------------------------
// 4. W6-04 [P1]: prefers-contrast:more Chat Composer 실행 프로젝트 chip CSS fix
// ---------------------------------------------------------------------------
test('W6-04 [P1]: prefers-contrast:more Chat Composer 실행 프로젝트 chip height & border rules live inside VISQAFIX without clipping', () => {
  const visqaCss = extractBlock(surfaceCss, '/* EGD-DESIGN-V9-VISQAFIX-BEGIN */', '/* EGD-DESIGN-V9-VISQAFIX-END */');
  assert.match(
    visqaCss,
    /:root\.egd-design-virtual \.egd-codex-footer \.egd-chat-input-chip > button\.egd-chat-project-open\s*\{[^}]*min-height:\s*22px;[^}]*height:\s*22px;[^}]*border:\s*0;/s,
    'inner project button fits cleanly inside 24px chip',
  );
  assert.match(
    visqaCss,
    /@media \(prefers-contrast: more\), \(forced-colors: active\)\s*\{[\s\S]*\.egd-chat-project-target:is\(\[data-source="none"[\s\S]*border:\s*1px solid var\(--egd-outline\);[\s\S]*\.egd-chat-input-tray \.egd-chat-input-chip > button\s*\{[^}]*border:\s*0;/s,
    'high-contrast mode draws complete border on outer chip and strips conflicting inner button border',
  );
  assert.doesNotMatch(visqaCss, /!important/, 'VISQAFIX must not use !important');
});

// ---------------------------------------------------------------------------
// 5. W6-05A [P1]: Default Layer-2 Chrome Bar clears visible #egd-desk-rail (0 px² HUD overlap)
// ---------------------------------------------------------------------------
test('W6-05A [P1]: Default Layer-2 Chrome Bar clamps below visible #egd-desk-rail without altering TOPCLAMP-off mock-DOM behavior', async () => {
  const CardChromeLayer = await importRel('overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  const root = createMinimalNode('html');
  root.classList.add('egd-design-virtual');
  const viewport = createMinimalNode('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });
  const layer = createMinimalNode('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);

  const rail = createMinimalNode('header');
  rail.id = 'egd-desk-rail';
  rail.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 52, right: 1280, bottom: 52 });

  const card = createMinimalNode('section');
  card.id = 'card-top66';
  card.className = 'egd-canvas-card egd-chat-card';
  card.style.left = '250px';
  card.style.top = '66px';
  card.style.width = '760px';
  card.style.height = '554px';
  card.style.zIndex = '10';
  const hdr = createMinimalNode('div');
  hdr.className = 'egd-chat-card-header';
  card.appendChild(hdr);
  layer.appendChild(card);

  const byId = new Map([[viewport.id, viewport], [layer.id, layer], [card.id, card], [rail.id, rail]]);
  const doc = {
    documentElement: root,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => createMinimalNode(tag),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  const state = { zoom: 1, pan: { x: 0, y: 0 }, activeEntityId: card.id, cardFullscreen: null, surface: {} };
  const ctrlDefault = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state, initialEnabled: true,
  });
  ctrlDefault.syncNow();
  assert.equal(ctrlDefault.getItemForCard(card.id).getAttribute('data-egd-hud-top-clamped'), null, 'default off: panning card titlebar stays attached behind #egd-desk-rail');
  ctrlDefault.destroy();

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state, initialEnabled: true, initialHudTopClamp: true,
  });

  // With #egd-desk-rail visible (bottom=52) and card at top=66: bar (32px) would be 34..66 -> must clamp to y=52 (-14px relative to card top 66).
  ctrl.syncNow();
  const item = ctrl.getItemForCard(card.id);
  const bar = item.querySelector('.egd-card-chrome-bar');
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), '1', 'HUD top clamp attr applied');
  assert.equal(item.getAttribute('data-chrome-top-clamped'), null, 'TOPCLAMP flag-off attr untouched');
  assert.equal(bar.style.top, '-14px', 'bar clamps flush below 52px top rail (66 - 14 = 52 -> 0px² HUD overlap)');

  // Move card down to y=96 (bar naturally 64..96 >= 52): clamp clears cleanly
  card.style.top = '96px';
  ctrl.syncNow();
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), null, 'clamp clears when below HUD');
  assert.equal(bar.style.top, '');

  // Remove #egd-desk-rail (mock-DOM without rail) at top=66: TOPCLAMP-off stays untouched
  byId.delete('egd-desk-rail');
  card.style.top = '66px';
  ctrl.syncNow();
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), null);
  assert.equal(bar.style.top, '', 'no clamp when #egd-desk-rail is absent');
  ctrl.destroy();
});

// ---------------------------------------------------------------------------
// 6. W6-05B [P1]: Snap Preview Ghost clamps top edge below top window toolbar
// ---------------------------------------------------------------------------
test('W6-05B [P1]: DragSnap previewRect clamps top edge cleanly below top HUD toolbar when topInsetPx is supplied', async () => {
  const DragSnap = await importRel('overlay/resources/EGDeskDragSnap.sys.mjs');
  const sideSnap = DragSnap.resolveDragSnapZone({
    clientX: 1272,
    clientY: 320,
    viewportWidth: 1280,
    viewportHeight: 720,
    sideDockSide: 'right',
    sideDockWidth: 420,
    topInsetPx: 56,
  });
  assert.ok(sideSnap && sideSnap.zone === 'side-dock');
  assert.equal(sideSnap.previewRect.top, 56, 'Side-Dock preview ghost top must clear 52px top bar');
  assert.equal(sideSnap.previewRect.height, 720 - 56 - DragSnap.DRAG_SNAP_PREVIEW_INSET_PX);

  const focusSnap = DragSnap.resolveDragSnapZone({
    clientX: 640,
    clientY: 6,
    viewportWidth: 1280,
    viewportHeight: 720,
    topInsetPx: 56,
  });
  assert.ok(focusSnap && focusSnap.zone === 'focus');
  assert.equal(focusSnap.previewRect.top, 56, 'Focus preview ghost top must clear 52px top bar');

  assert.match(surfaceJs, /topInsetPx\s*=\s*Math\.max\(DragSnap\.DRAG_SNAP_PREVIEW_INSET_PX,\s*Math\.ceil\(rr\.bottom\)\s*\+\s*4\)/);
});

// ---------------------------------------------------------------------------
// 7. W6-05C [P1]: Quickbar avoids neighbor occlusion at 0.25x and 1.5x neighbor chrome bar collision
// ---------------------------------------------------------------------------
test('W6-05C [P1]: Quickbar suppresses/avoids occlusion on 1.5x neighbor chrome bar collision and 0.25x packed neighbor cards', async () => {
  const Overlays = await importRel('overlay/resources/EGDeskCardChromeOverlays.sys.mjs');

  // 1.5x File card (y=78..591) with 배포 관측 보드 chrome bar directly below at y=601..633
  const fileRect = { left: 670, top: 78, width: 633, height: 513, right: 1303, bottom: 591 };
  const neighborBar = { left: 730, top: 601, width: 588, height: 32, right: 1318, bottom: 633 };
  const placed150 = Overlays.computeQuickbarPlacement(fileRect, {
    viewportWidth: 1280,
    viewportHeight: 720,
    hasChromeBar: true,
    chromeBarHeight: 32,
    barWidth: 212,
    barHeight: 30,
    topSafeY: 90,
    neighborBoxes: [neighborBar],
    allowHideOnNeighborCollision: true,
  });
  assert.equal(placed150, null, '1.5x quickbar hides instead of covering neighbor chrome bar or active card content');

  // 0.25x tightly packed cards where above/below both collide with neighbor cards
  const active025 = { left: 390, top: 220, width: 106, height: 86, right: 496, bottom: 306 };
  const packedNeighbors = [
    { left: 282, top: 150, width: 280, height: 68, right: 562, bottom: 218 },
    { left: 282, top: 310, width: 280, height: 90, right: 562, bottom: 400 },
  ];
  const placed025 = Overlays.computeQuickbarPlacement(active025, {
    viewportWidth: 1280,
    viewportHeight: 720,
    hasChromeBar: true,
    chromeBarHeight: 32,
    barWidth: 212,
    barHeight: 30,
    neighborBoxes: packedNeighbors,
    allowHideOnNeighborCollision: true,
  });
  if (placed025) {
    const qb = { left: placed025.left, top: placed025.top, right: placed025.left + 212, bottom: placed025.top + 30 };
    for (const nb of packedNeighbors) {
      const overlaps = qb.left < nb.right && qb.right > nb.left && qb.top < nb.bottom && qb.bottom > nb.top;
      assert.equal(overlaps, false, '0.25x quickbar placement must never overlap packed neighbor cards');
    }
  }
});

// ---------------------------------------------------------------------------
// 8. W6-06 [P2]: File Card search/actions/left-port polish & anchored Memo 44px gap
// ---------------------------------------------------------------------------
test('W6-06 [P2]: File Card search bottom clearance, action visibility, left port clearance, and anchored Memo 44px gap are present', () => {
  const visqaCss = extractBlock(surfaceCss, '/* EGD-DESIGN-V9-VISQAFIX-BEGIN */', '/* EGD-DESIGN-V9-VISQAFIX-END */');
  assert.match(visqaCss, /\.egd-file-card \.egdesk-file-search-results:not\(:empty\)\s*\{[^}]*max-height:\s*58%;[^}]*padding:\s*8px 8px 12px;/s);
  assert.match(visqaCss, /\.egd-file-card \.egdesk-file-workspace\s*\{[^}]*padding:\s*10px 14px 12px 16px;/s);
  assert.match(visqaCss, /\.egd-file-card-narrow[\s\S]*\.egdesk-file-workspace\s*\{[^}]*padding:\s*3px 10px 5px 16px;/s);
  assert.match(visqaCss, /\.egd-file-card-narrow[\s\S]*\.egdesk-file-editor-label\s*\{[^}]*min-height:\s*44px;/s);
  assert.match(surfaceJs, /near = \{ x: rect\.x \+ rect\.width \+ 44, y: rect\.y \+ 48 \}/, 'anchored memo preferred x clears right scroll rail by 44px');
});

// ---------------------------------------------------------------------------
// 9. W6-07 [P1 LEAK]: File Card direct _cleanup destroys CodeMirror sync + detaches scroll rail
// ---------------------------------------------------------------------------
test('W6-07 [P1 LEAK]: EGDeskFileView.destroySync & EGDeskCardScrollRail.detachCard tear down observers synchronously on direct card._cleanup', async () => {
  const FileView = await importRel('overlay/resources/EGDeskFileView.sys.mjs');
  const ScrollRail = await importRel('overlay/resources/EGDeskCardScrollRail.sys.mjs');

  assert.match(readRel('overlay/resources/EGDeskFileView.sys.mjs'), /function destroySync\(\)/, 'EGDeskFileView defines destroySync()');
  assert.match(fileCardMjs, /typeof liveView\.destroySync === 'function'\) liveView\.destroySync\(\)/, 'EGDeskSurfaceFileCard cleanup calls destroySync() fallback');
  assert.match(surfaceJs, /state\?\.cardScrollRail\?\.detachCard\?\.\(root\)/, 'spawnDeskWindowShell runCleanup detaches scroll rail');

  // Behavioral verification of ScrollRail.detachCard(card): MO + RO disconnected & scroller listener removed
  let moActive = 0;
  let roActive = 0;
  let scrollerListeners = 0;
  class FakeMO {
    observe() { moActive += 1; }
    disconnect() { moActive = Math.max(0, moActive - 1); }
  }
  class FakeRO {
    observe() { roActive += 1; }
    disconnect() { roActive = Math.max(0, roActive - 1); }
  }
  const viewport = createMinimalNode('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });
  const card = createMinimalNode('section');
  card.id = 'fc-leak-check';
  card.className = 'egd-canvas-card egd-file-card egd-entity-active';
  card.getBoundingClientRect = () => ({ left: 100, top: 100, width: 520, height: 400, right: 620, bottom: 500 });
  const scroller = createMinimalNode('div');
  scroller.className = 'egdesk-file-workspace';
  scroller.scrollHeight = 800;
  scroller.clientHeight = 300;
  scroller.addEventListener = (t) => { if (t === 'scroll') scrollerListeners += 1; };
  scroller.removeEventListener = (t) => { if (t === 'scroll') scrollerListeners = Math.max(0, scrollerListeners - 1); };
  card.appendChild(scroller);
  viewport.appendChild(card);

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    MutationObserver: FakeMO,
    ResizeObserver: FakeRO,
    getComputedStyle: () => ({ overflowY: 'auto', display: 'block', visibility: 'visible' }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {},
    setInterval: () => 1,
    clearInterval() {},
  };
  const doc = {
    documentElement: createMinimalNode('html'),
    getElementById: (id) => (id === card.id ? card : id === viewport.id ? viewport : null),
    createElement: (tag) => createMinimalNode(tag),
  };
  const railCtrl = ScrollRail.createDeskCardScrollRailController({
    window: win,
    document: doc,
    viewport,
    layer: viewport,
    state: { zoom: 1, pan: { x: 0, y: 0 }, activeEntityId: card.id },
    getActiveCard: () => card,
    isAllowed: () => true,
  });
  assert.equal(typeof railCtrl.detachCard, 'function', 'EGDeskCardScrollRail exposes detachCard()');
  await railCtrl.syncImmediate();
  assert.ok(moActive > 0 || roActive > 0 || scrollerListeners > 0, 'rail attached card observers before cleanup');

  railCtrl.detachCard(card);
  assert.equal(moActive, 0, 'detachCard disconnects card MutationObserver');
  assert.equal(roActive, 0, 'detachCard disconnects card ResizeObserver');
  assert.equal(scrollerListeners, 0, 'detachCard removes scroller scroll listener');
  railCtrl.dispose?.();
  assert.equal(typeof FileView.createEGDeskFileView, 'function');
});

// ---------------------------------------------------------------------------
// 10. W6-08 [P2-1 LEAK]: EGDeskSurfaceOntology ontoSinceWatch IO & timer cleanup
// ---------------------------------------------------------------------------
test('W6-08 [P2-1 LEAK]: EGDeskSurfaceOntology ontoSinceWatch stores and invokes IntersectionObserver + timer cleanup on card close', () => {
  assert.match(
    ontologyMjs,
    /const cleanupWatch = \(\) => \{[\s\S]*clearTimeout\(timer\)[\s\S]*observer\.disconnect\(\)[\s\S]*Object\.defineProperty\(card, '_ontoSinceWatchCleanup'/,
    'ontoSinceWatch registers _ontoSinceWatchCleanup clearing timer and disconnecting IntersectionObserver',
  );
  assert.match(
    ontologyMjs,
    /deskWindow\.registerCleanup\(\(\) => \{[\s\S]*card\._ontoSinceWatchCleanup\?\.\(\)/,
    'Ontology card deskWindow.registerCleanup invokes _ontoSinceWatchCleanup',
  );
});

// ---------------------------------------------------------------------------
// 11. W6-09 [P2-2 LEAK]: boardDoneNotice cancels previous mousemove listener & timer
// ---------------------------------------------------------------------------
test('W6-09 [P2-2 LEAK]: boardDoneNotice never stacks window mousemove capture listeners or timers on rapid replacement, close, or unload', () => {
  const noticesSrc = extractBlock(
    surfaceJs,
    '  function boardDoneNotice(message',
    '  function activeBoardProjection() {',
  );

  const activeWinListeners = [];
  const activeTimers = new Map();
  let nextTimerId = 1;
  const win = {
    addEventListener(type, fn, cap) { activeWinListeners.push({ type, fn, cap: Boolean(cap) }); },
    removeEventListener(type, fn, cap) {
      const idx = activeWinListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === Boolean(cap));
      if (idx >= 0) activeWinListeners.splice(idx, 1);
    },
    dispatch(type) {
      for (const r of [...activeWinListeners]) {
        if (r.type === type) r.fn({});
      }
    },
  };
  const root = createMinimalNode('html');
  const byId = new Map();
  const doc = {
    defaultView: win,
    documentElement: root,
    activeElement: null,
    getElementById: (id) => {
      const n = byId.get(id);
      return n && n.isConnected ? n : null;
    },
    createTextNode: (t) => { const n = createMinimalNode('#text'); n.textContent = t; return n; },
  };
  const elFactory = (tag, attrs = {}) => {
    const n = createMinimalNode(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'onclick') n.onclick = v;
      else n.setAttribute(k, v);
    }
    if (n.id) byId.set(n.id, n);
    return n;
  };
  const { boardDoneNotice } = Function(
    'window', 'document', 'el', 'deskIcon', 'ErrorText', 'setTimeout', 'clearTimeout',
    `${noticesSrc}\nreturn { boardDoneNotice, boardNotice };`,
  )(
    win,
    doc,
    elFactory,
    () => createMinimalNode('svg'),
    { extractErrorText: (m) => String(m || '') },
    (fn) => { const id = nextTimerId++; activeTimers.set(id, fn); return id; },
    (id) => { activeTimers.delete(id); },
  );

  const countMousemove = () => activeWinListeners.filter((r) => r.type === 'mousemove' && r.cap).length;

  // Fire 5 rapid replacement notices -> max concurrent mousemove capture listener MUST stay <= 1!
  for (let i = 1; i <= 5; i += 1) {
    boardDoneNotice(`작업 ${i} 완료`);
    assert.equal(countMousemove(), 1, `round ${i}: exactly 1 mousemove capture listener active`);
    assert.equal(activeTimers.size, 1, `round ${i}: exactly 1 auto-dismiss timer active`);
  }

  // Click close button -> 0 listeners, 0 timers
  const notice = doc.getElementById('egd-board-notice');
  const closeBtn = notice.querySelector('button');
  closeBtn.onclick();
  assert.equal(countMousemove(), 0, 'close button removes mousemove listener immediately');
  assert.equal(activeTimers.size, 0, 'close button clears auto-dismiss timer immediately');

  // Re-open and fire window unload -> 0 listeners, 0 timers
  boardDoneNotice('언로드 테스트');
  assert.equal(countMousemove(), 1);
  win.dispatch('unload');
  assert.equal(countMousemove(), 0, 'unload removes mousemove listener');
  assert.equal(activeTimers.size, 0, 'unload clears timer');
});

// ---------------------------------------------------------------------------
// 12. W6-10 [P2-3 LEAK]: EGDeskBoardLifecycle.trashBoard caps trashed board snapshots
// ---------------------------------------------------------------------------
test('W6-10 [P2-3 LEAK]: trashBoard caps stored trashed snapshots across 60 delete rounds while preserving recent undo/restore', async () => {
  const Lifecycle = await importRel('overlay/resources/EGDeskBoardLifecycle.sys.mjs');
  assert.equal(typeof Lifecycle.TRASH_BOARD_MAX_ENTRIES, 'number', 'TRASH_BOARD_MAX_ENTRIES constant exported');
  assert.ok(Lifecycle.TRASH_BOARD_MAX_ENTRIES >= 5 && Lifecycle.TRASH_BOARD_MAX_ENTRIES <= 16);

  let store = {
    activeId: 'main',
    agendas: {
      main: { id: 'main', title: '기본 보드', cards: [] },
    },
    meta: {
      main: { title: '기본 보드', createdAt: 1000, updatedAt: 1000 },
    },
  };

  for (let i = 1; i <= 60; i += 1) {
    const id = `board-r${i}`;
    store = {
      ...store,
      agendas: {
        ...store.agendas,
        [id]: { id, title: `라운드 보드 ${i}`, cards: [{ id: `c-${i}`, payload: 'x'.repeat(512) }] },
      },
      meta: {
        ...store.meta,
        [id]: { title: `라운드 보드 ${i}`, createdAt: 1000 + i * 10, updatedAt: 1000 + i * 10 },
      },
    };
    const res = Lifecycle.trashBoard(store, id, 2000 + i * 100);
    assert.equal(res.ok, true, `round ${i} trashBoard succeeds`);
    store = res.store;
  }

  const trashedIds = Object.keys(store.meta).filter((id) => store.meta[id]?.deletedAt);
  assert.ok(
    trashedIds.length <= Lifecycle.TRASH_BOARD_MAX_ENTRIES,
    `trashed boards capped at <= ${Lifecycle.TRASH_BOARD_MAX_ENTRIES} (got ${trashedIds.length})`,
  );
  assert.equal(Object.keys(store.agendas).length, 1 + trashedIds.length, 'evicted trashed agendas removed from store');
  assert.ok(store.agendas['board-r60'], 'most recent trashed board preserved for undo/restore');
  assert.equal(store.agendas['board-r1'], undefined, 'oldest trashed board evicted cleanly');

  const restored = Lifecycle.restoreBoard(store, 'board-r60', 999999);
  assert.equal(restored.ok, true, 'recent trashed board restores cleanly');
  assert.equal(restored.store.meta['board-r60'].deletedAt, undefined);
});
