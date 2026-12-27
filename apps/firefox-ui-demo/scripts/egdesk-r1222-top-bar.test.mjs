import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { computeDeskSafeRect } from '../overlay/resources/EGDeskRevealTransition.sys.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const from = surface.indexOf('  var edgeContextBarModule = null;');
const install = surface.slice(from, surface.indexOf('  function screenLabelsGadgetSync(', from));

// The main window's own structure: the canvas and the rail sit beside <body>, and <body> is its own painted box below them.
const page = `<!doctype html><html class="egd-design-virtual" data-egd-card-chrome-layer="1"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html{margin:0;height:100%;overflow:hidden}body{margin:0;position:relative;contain:paint;height:100%}#egd-canvas-viewport{position:fixed;inset:0;z-index:30000}#egd-canvas-layer{position:absolute;inset:0}</style></head><body>
<script type="module">${read('resources/EGDeskEdgeContextBar.sys.mjs')}
window.barModule = { createEdgeContextBar };</script>
<script type="module">${read('resources/EGDeskCardChromeOverlays.sys.mjs')}
window.overlaysModule = { createCardChromeOverlaysController };</script>
<script>window.installSource = ${JSON.stringify(install).replaceAll('<', '\\u003c')};</script></body></html>`;

test('the selected card\'s bar is on screen above the canvas, makes room for its neighbours and replaces the floating actions', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-top-bar-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, page);
  let result;
  try {
    result = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 700);
      await session.navigate(`file://${file}`);
      const wide = await session.call(async () => {
        const root = document.documentElement;
        const make = (id, parent, cls = '', html = '') => { const n = document.createElement('div'); n.id = id; n.className = cls; n.innerHTML = html; parent.appendChild(n); return n; };
        const viewport = make('egd-canvas-viewport', root);
        const layer = make('egd-canvas-layer', viewport);
        const chrome = make('egd-card-chrome-layer', viewport);
        make('egd-desk-rail', root);
        const memo = make('egd-memo-card-2', layer, 'egd-canvas-card egd-memo-card egd-entity-active',
          '<div class="egd-desk-window-header"><svg class="egd-window-kind-icon"></svg><strong class="egd-memo-title">메모 #1</strong><span class="egd-card-dot-min"></span></div>');
        memo.dataset.cardKind = 'memo';
        Object.assign(memo.style, { position: 'absolute', left: '500px', top: '300px', width: '240px', height: '160px', zIndex: '5' });
        window.state = { activeEntityId: memo.id, zoom: 1, pan: { x: 0, y: 0 } };
        const ensure = new Function('state', 'ChromeUtils', 'cardChromeLayerModule', `${window.installSource}; return ensureOption1EdgeContextBar;`)(
          window.state, { importESModule: () => window.barModule }, { extractCardTitle: c => c.querySelector('.egd-memo-title')?.textContent || '' });
        const bar = ensure().getElement();
        const at = () => { const r = bar.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { shown: getComputedStyle(bar).display !== 'none', hit: bar.contains(hit), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) }; };
        const text = () => bar.textContent;
        window.at = at; window.bar = bar;
        const out = { parentIsBody: bar.parentNode === document.body, sameParentAsRail: bar.parentNode === document.getElementById('egd-desk-rail').parentNode, first: at(), text: text(), drawnIcon: !!bar.querySelector('.egd-ecb-kind-icon svg') };
        memo.querySelector('.egd-card-dot-min').onclick = () => memo.classList.toggle('egd-card-collapsed');
        const fold = bar.querySelector('[data-testid="egd-ecb-min"]'); fold.focus();
        fold.click(); out.folded = text(); out.foldKeepsFocus = document.activeElement === fold;
        fold.click(); out.unfolded = text();
        memo.querySelector('.egd-memo-title').textContent = '납품 일정'; await Promise.resolve(); out.renamed = text();

        // Out of sight, the bar waits: it would act on a card nobody sees.
        const seen = async (left, top) => { memo.style.left = `${left}px`; memo.style.top = `${top}px`; for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); return { shown: at().shown, open: bar.dataset.open }; };
        bar.querySelector('[data-testid="egd-ecb-min"]').focus();
        out.away = { focused: await seen(2000, 300) }; document.activeElement.blur(); out.away.right = await seen(2000, 300); out.away.back = await seen(1200, 300);
        out.away.underRail = await seen(500, -120); window.state.edgeContextBar.sync(); out.away.synced = await seen(500, -120); out.away.home = await seen(500, 300);

        const overlays = window.overlaysModule.createCardChromeOverlaysController({ window, document, viewport, layer, chromeLayerHost: chrome, state: window.state, getCamera: () => window.state, initialEnabled: true });
        overlays.setEnabled(true); overlays.syncNow();
        const floating = document.getElementById('egd-card-chrome-quickbar');
        out.floating = { withBar: floating.hidden };
        root.setAttribute('data-egd-edge-context-bar', '0'); overlays.syncNow(); out.floating.withoutBar = floating.hidden;
        root.setAttribute('data-egd-edge-context-bar', '1'); overlays.syncNow(); window.state.edgeContextBar.sync();

        out.hidden = {};
        for (const cls of ['egd-initial-browser-focus', 'egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-browser-fullscreen-active', 'egd-camera-focus-active']) { root.classList.add(cls); out.hidden[cls] = at().shown; root.classList.remove(cls); }
        const story = make('egd-storyline-hud', root); story.setAttribute('data-playing', 'true'); out.hidden.playing = at().shown;
        story.setAttribute('data-playing', 'false'); out.idleStory = at(); story.remove();
        const map = make('egd-desk-minimap', root, '', '<div style="height:200px"></div>'); out.map = { bar: at(), left: Math.round(map.getBoundingClientRect().left) };
        root.classList.add('egd-side-dock-open'); root.style.setProperty('--egd-side-dock-right-offset', '420px'); out.dockAndMap = { bar: at(), left: Math.round(map.getBoundingClientRect().left) };
        map.remove(); out.dock = at(); root.classList.remove('egd-side-dock-open');
        const notice = make('egd-first-entry-notice', root, '', '안내'); out.notice = Math.round(notice.getBoundingClientRect().top); notice.remove();
        return out;
      });
      const both = () => session.call(() => { // the minimap alone, then with a panel open
        const root = document.documentElement, map = document.createElement('div'), look = () => { const m = map.getBoundingClientRect(); return { bar: window.at(), map: { left: Math.round(m.left), top: Math.round(m.top) } }; };
        map.id = 'egd-desk-minimap'; map.innerHTML = '<div style="height:200px"></div>'; root.appendChild(map);
        const out = { map: look() };
        root.classList.add('egd-side-dock-open'); root.style.setProperty('--egd-side-dock-right-offset', 'clamp(320px, 420px, 50vw)'); out.dockAndMap = look();
        root.classList.remove('egd-side-dock-open'); map.remove(); return out;
      });
      const crowded = {};
      for (const [w, h] of [[1440, 900], [1284, 700], [1170, 745], [1024, 700], [900, 640], [800, 600]]) { await session.setViewport(w, h); crowded[w] = await both(); }
      return { wide, crowded, narrow: await session.call(() => window.at()) };
    }, { prefix: 'egd-top-bar-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const { wide, crowded, narrow } = result;
  for (const [w, cases] of Object.entries(crowded)) for (const [name, { bar, map }] of Object.entries(cases)) {
    assert.ok(bar.hit && bar.left >= 98 && (bar.right <= map.left || map.top >= 96), `${w} ${name}: ${JSON.stringify({ bar, map })}`);
  }
  assert.equal(wide.parentIsBody, false, 'inside <body> the bar would paint below the canvas');
  assert.equal(wide.sameParentAsRail, true);
  assert.deepEqual({ shown: wide.first.shown, hit: wide.first.hit, top: wide.first.top }, { shown: true, hit: true, top: 60 });
  assert.ok(Math.abs(wide.first.left + wide.first.right - 1284) <= 2, 'centered under the rail');
  assert.equal(wide.text, '메모 #1집중 보기최소화닫기', 'the card\'s own name, never its internal id');
  assert.equal(wide.drawnIcon, true);
  assert.match(wide.folded, /펼치기/);
  assert.equal(wide.foldKeepsFocus, true, 'the pressed button stays, so the keyboard keeps its place');
  assert.match(wide.unfolded, /최소화/);
  assert.match(wide.renamed, /^납품 일정/);
  const open = { shown: true, open: '1' }, waiting = { shown: false, open: '0' };
  assert.deepEqual(wide.away, { focused: open, right: waiting, back: open, underRail: waiting, synced: waiting, home: open });
  assert.deepEqual(wide.floating, { withBar: true, withoutBar: false });
  for (const [state, shown] of Object.entries(wide.hidden)) assert.equal(shown, false, state);
  assert.equal(wide.idleStory.hit, true);
  for (const row of [wide.map, wide.dockAndMap]) assert.ok(row.bar.hit && row.bar.left >= 98 && row.bar.right <= row.left, JSON.stringify(row));
  assert.ok(wide.dock.right <= 1284 - 420 && wide.dock.left >= 98, JSON.stringify(wide.dock));
  assert.ok(wide.notice >= 96, 'a line sharing the spot opens below the bar');
  assert.ok(narrow.hit && narrow.left >= 98 && narrow.right <= 800, JSON.stringify(narrow));
});

test('the bar never shows a card\'s internal id or the start page\'s internal address', () => {
  let options;
  const root = { hasAttribute: () => true, getAttribute: () => '1' };
  const ensure = new Function('document', 'state', 'ChromeUtils', 'CSS', `${install}; return ensureOption1EdgeContextBar;`)(
    { documentElement: root, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] }, {},
    { importESModule: () => ({ createEdgeContextBar: (o) => { options = o; return { sync() {}, getElement: () => ({ isConnected: true }) }; } }) }, { escape: s => s });
  ensure();
  assert.equal(options.getTitle({ id: 'egd-memo-card-2', querySelector: () => null, getAttribute: () => null, dataset: {} }), '');
  const browser = { currentURI: { spec: 'chrome://userchrome/content/egdesk-start.html' } };
  const card = field => ({ querySelector: sel => (sel === 'browser' ? browser : sel === '.egd-card-url' ? field : null), _browserControls: { getState: () => ({ canGoBack: true, canGoForward: false }) } });
  assert.equal(options.getUrl(card({ value: '' })), '');
  assert.equal(options.getUrl(card({ value: 'https://example.com/' })), 'https://example.com/');
  assert.deepEqual(options.getBrowserState(card({ value: '' })), { canBack: true, canForward: false });
  assert.equal(options.getHostParent(), root, 'without a rail the bar still stays out of <body>');
});

test('while a page is browsed, the bar gets its address and arrows together with the card', () => {
  const start = surface.indexOf('    const syncBrowserChrome = () => {');
  const source = surface.slice(start, surface.indexOf('    const setBrowserLoading = ', start));
  const node = () => ({ classList: { toggle() {}, contains: () => false }, dataset: {}, setAttribute() {}, replaceChildren() {}, value: '' });
  const card = Object.assign(node(), { id: 'browser-1' }), urlInput = node(), seen = [];
  const state = { activeEntityId: 'browser-1', edgeContextBar: { sync: () => seen.push(urlInput.value) } };
  const names = { card, state, urlInput, document: {}, pageTitle: node(), pageStatus: node(), securityIcon: node(), backButton: node(), forwardButton: node(), reloadButton: node(),
    browserState: { uri: 'https://example.com/two', title: '둘째 쪽' }, EGDESK_START_URI: 'chrome://start', BrowserChrome: { browserStatusText: () => '', browserSecurityLabel: () => '' },
    updateHistoryFlags() {}, browserDisplayHost: u => u, browserSecurityGlyph: () => '', browserVisibleAddress: u => u, applyBrowserToolbarButton() {}, deskIcon: () => '' };
  const sync = new Function(...Object.keys(names), `${source}; return syncBrowserChrome;`)(...Object.values(names));
  sync();
  assert.deepEqual(seen, ['https://example.com/two']);
  state.activeEntityId = 'another-card'; sync();
  assert.equal(seen.length, 1, 'a page loading in another card leaves the bar alone');
});

test('the badge of a working agent stays clear of the top bar, and selecting its card does not move it', () => {
  const body = surface.slice(surface.indexOf('  function agentOnsiteSyncBadgeInset('), surface.indexOf('\n  function agentOnsiteSyncAllBadgeInsets()'));
  const barBottom = 96;
  const place = (top, { zoom = 1, attrs = { 'data-egd-card-chrome-layer': '1', 'data-egd-edge-context-bar': '1' } } = {}) => {
    const style = new Map(), asked = [];
    const badge = { dataset: {}, getBoundingClientRect: () => ({ width: 230, height: 30 * zoom }),
      style: { getPropertyValue: k => style.get(k) || '', setProperty: (k, v) => style.set(k, v), removeProperty: k => style.delete(k) } };
    const card = { id: 'c', dataset: {}, classList: { contains: () => false }, getBoundingClientRect: () => ({ left: 500, right: 900, top, bottom: top + 500, width: 400, height: 500 }) };
    const document = { documentElement: { getAttribute: k => attrs[k] ?? null }, getElementById: id => { asked.push(id); return null; } };
    const inset = new Function('document', 'state', 'AgentOn', 'AGENT_ONSITE_INSET_LAYOUT', 'agentOnsitePresenceOn', 'agentOnsiteReadRect', `${body}\nreturn agentOnsiteSyncBadgeInset;`)(
      document, { zoom }, { AGENT_ONSITE_CLASS: 'egd-agent-onsite' }, { badgeOutsetPx: 30, railGapPx: 4, insetPadPx: 6 }, () => true, () => ({ bottom: 52 }))(card, badge);
    assert.equal(asked.includes('egd-edge-context-bar'), false, 'whether the bar is open changes nothing');
    return { inset, y: top + parseFloat(style.get(inset ? '--egd-onsite-inset-top' : '--egd-onsite-outset-top')) * zoom };
  };
  for (const zoom of [1, 0.6]) for (let top = 20; top <= 260; top += 4) {
    const { inset, y } = place(top, { zoom });
    assert.ok(y >= barBottom, `card at ${top}, zoom ${zoom}: badge at ${y}`);
    if (!inset) assert.ok(top - (y + 30 * zoom) >= 5 && top - (y + 30 * zoom) <= 7, `no empty row between the badge and its card at ${top}`);
  }
  assert.equal(place(157).inset, false, 'there is room between the bar and the card');
  assert.equal(place(128).inset, true, 'no room: the badge goes below the card title');
  assert.ok(place(157, { attrs: { 'data-egd-card-chrome-layer': '1' } }).y < 157 - 60, 'without the top bar the row of the bar over the card is still kept');
});

test('leaving a focus view, the design tools do not take the place of the left tools that are still fading in', () => {
  const body = surface.slice(surface.indexOf('    const syncDesignBarClearance = () => {'), surface.indexOf('    let designBarClearanceRaf = 0;'));
  const box = (left, top, right, bottom, look = {}) => ({ isConnected: true, hidden: false, look, getBoundingClientRect: () => ({ left, top, right, bottom, width: right - left, height: bottom - top }) });
  const settle = look => {
    const style = new Map(), chrome = { 'egd-desk-rail': box(0, 0, 1440, 52, look), 'egd-preset-bag': box(14, 79, 98, 261, look), 'egd-dock': box(552, 842, 724, 888, look), 'egd-zoom-indicator': box(15, 845, 249, 886, look), 'egd-side-dock': box(1020, 52, 1440, 900) };
    const bar = { isConnected: true, hidden: false, dataset: {}, setAttribute() {}, style: { setProperty: (k, v) => style.set(k, v), removeProperty: k => style.delete(k) } };
    const map = box(122, 76, 1018, 842); // a wide card with its panel open: only the left edge is free
    new Function('bar', 'window', 'document', 'getComputedStyle', 'state', `${body}\nreturn syncDesignBarClearance;`)(bar, { innerWidth: 1440, innerHeight: 900 },
      { documentElement: { getAttribute: k => (k === 'data-egd-edge-context-bar' ? '1' : null), classList: { contains: () => false } }, getElementById: id => chrome[id] || null, querySelectorAll: q => (q.includes('.egd-canvas-card') ? [map] : []) },
      el => ({ display: 'flex', visibility: 'visible', opacity: '1', ...el.look }), { zoom: 1 })();
    return { mode: bar.dataset.egdAvoid, top: parseFloat(style.get('--egd-design-bar-avoid-top')) };
  };
  assert.deepEqual(settle({}), { mode: 'left-edge', top: 273 });
  assert.deepEqual(settle({ opacity: '0' }), { mode: 'left-edge', top: 273 }, 'the first frame after the focus view');
  assert.equal(settle({ display: 'none' }).top, 64, 'tools that are really gone leave their place');
});

test('a card brought into view opens clear of its own bar, and only where that bar can appear', () => {
  const start = surface.indexOf('  function safeViewportRect(options = {}) {');
  const source = surface.slice(start, surface.indexOf('  function safeViewportWorldRect(', start));
  const modes = new Set(), attrs = { 'data-egd-edge-context-bar': '1' };
  const rect = (left, top, width, height) => ({ getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) });
  const parts = { 'egd-desk-rail': rect(0, 0, 1440, 52), 'egd-dock': rect(500, 840, 440, 46) };
  const document = { documentElement: { classList: { contains: c => modes.has(c) }, getAttribute: k => attrs[k] ?? null }, getElementById: id => parts[id] || null };
  const safe = new Function('document', 'window', `${source}; return safeViewportRect;`)(document, { innerWidth: 1440, innerHeight: 900 });
  const barBottom = 60 + 34;
  assert.equal(safe().top, barBottom + 12);
  assert.equal(safe({ margin: 80 }).top, 52 + 80, 'a wider margin already covers it');
  assert.equal(safe({ avoidCardBar: false }).top, 52 + 24, 'a menu may open over the bar');
  for (const mode of ['egd-initial-browser-focus', 'egd-camera-focus-active', 'egd-browser-fullscreen-active', 'egd-card-fullscreen-active']) { modes.add(mode); assert.equal(safe().top, 52 + 24, mode); modes.delete(mode); }
  attrs['data-egd-edge-context-bar'] = '0';
  assert.equal(safe().top, 52 + 24, 'no bar, no row for it');
  const entry = { viewport: { width: 1440, height: 900 }, railRect: { bottom: 52, height: 52 }, dockRect: { top: 840, height: 46 } };
  assert.equal(computeDeskSafeRect({ ...entry, cardBarRow: 54 }).top, barBottom + 12, 'the first Desk view');
  assert.equal(computeDeskSafeRect(entry).top, 52 + 24);
  assert.equal(computeDeskSafeRect({ ...entry, railRect: null, cardBarRow: 54 }).top, barBottom + 12, 'also before the rail is measured');
});
