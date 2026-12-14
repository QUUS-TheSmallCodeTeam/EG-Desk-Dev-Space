// Round n design ninth pass (lane TILES, critique n #9). Holds: (1) the V9-TILES CSS block is one marked block, the last one
// before the end of the look, every selector under the root class and under the compact tile attribute; (2) the selected,
// focused, maximized and folded card is never matched, and the pointed card gets its controls back; (3) no rule and no
// helper touches the card's own box (saved coordinates and obstacle boxes read the card, not the head); (4) the pure zoom
// rule and the attribute writer; (5) the surface helpers write nothing with the look off; (6) outside the marked parts the
// lane's commit equals the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as TileHead from '../overlay/resources/EGDeskTileHead.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'b16780b5', LANE_COMMIT = '516d4049';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-TILES-BEGIN */', END = '/* EGD-DESIGN-V9-TILES-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-TILES-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-TILES-JS-END\n';
const CALL_SYNC = "      if (typeof syncBrowserTileHead === 'function') syncBrowserTileHead(card, zoom); // lane TILES: before the body is measured below\n";
const CALL_REFIT = "    if (typeof installBrowserTileHeadRefit === 'function') installBrowserTileHeadRefit(card, body, updateFitScale, deskWindow.registerCleanup); // lane TILES\n";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const TILE = ':root.egd-design-virtual .egd-browser-card[data-egd-browser-presentation][data-egd-tile-head="compact"]:not(.egd-entity-active, .egd-card-fullscreen, .egd-card-collapsed, :focus-within)';
const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({
  selector: m[1].trim(),
  decls: Object.fromEntries(m[2].split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf(':'); return [s.slice(0, i).trim(), s.slice(i + 1).trim()]; })),
}));
const rule = selector => { const found = rules.find(r => r.selector === selector); assert.ok(found, selector); return found.decls; };
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const stripCss = src => src.replace(block + '\n\n', '');
// One named exception, round 20261215 lane P1F-a (6907fab0): its CHROMEBROWSER block names the compact tile attribute only to keep the
// address row in the head while the card chrome layer is on. Every rule of that block that names the attribute sits under the chrome
// layer's root attribute (the layer writes it only while on), so with the layer off the attribute is still styled in this block alone.
// The block is taken out by its markers (one of each, in order, inside the look); everything else is checked as before.
const CHROMEBROWSER_BEGIN = '/* EGD-DESIGN-V9-CHROMEBROWSER-BEGIN */', CHROMEBROWSER_END = '/* EGD-DESIGN-V9-CHROMEBROWSER-END */'; // 임시 이름 (P1F-a 블록 표식)
const CHROME_LAYER_ON = ':root.egd-design-virtual[data-egd-card-chrome-layer="1"]'; // 임시 이름 (크롬 레이어 켜짐 루트)
const withoutChromeBrowser = src => { // 임시 이름
  const a = src.indexOf(CHROMEBROWSER_BEGIN), b = src.indexOf(CHROMEBROWSER_END);
  if (a < 0 && b < 0) return src;
  assert.ok(a > src.indexOf(LOOK_BEGIN) && b > a && src.indexOf(LOOK_END) > b && src.indexOf(CHROMEBROWSER_BEGIN, a + 1) < 0 && src.indexOf(CHROMEBROWSER_END, b + 1) < 0, 'one CHROMEBROWSER block, inside the look');
  const cb = src.slice(a, b + CHROMEBROWSER_END.length), count = text => text.split('data-egd-tile-head').length - 1; // 임시 이름
  const named = readCssRules(cb).filter(r => r.selectors.join(',').includes('data-egd-tile-head')); // 임시 이름
  for (const r of named) {
    for (const selector of r.selectors) assert.ok(selector.startsWith(CHROME_LAYER_ON), `CHROMEBROWSER names the tile attribute only with the chrome layer on: ${selector}`);
  }
  assert.equal(count(cb), named.reduce((n, r) => n + count(r.selectors.join(',')), 0), 'in CHROMEBROWSER the attribute appears in those selectors only (no comment, value or other text names it)');
  return src.slice(0, a) + src.slice(b + CHROMEBROWSER_END.length);
};
const stripJs = src => { const a = src.indexOf(JS_BEGIN), b = src.indexOf(JS_END); return (src.slice(0, a) + src.slice(b + JS_END.length)).replace(CALL_SYNC, '').replace(CALL_REFIT, ''); };

test('v9 tiles is one marked block, the last one before the end of the look', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-TILES').length - 1, 2, 'the name appears only in the two markers');
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
  assert.ok(begin > lookBegin && begin > css.indexOf(V8_END), 'inside the look, after v8');
  const between = css.slice(css.indexOf(V8_END) + V8_END.length, begin).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '');
  assert.equal(between.trim(), '', 'only other v9 blocks sit between v8 and this block');
  assert.equal(css.slice(end + END.length, lookEnd).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.doesNotMatch(css.slice(0, lookBegin) + css.slice(lookEnd), /data-egd-tile-head/, 'the attribute is styled only inside the look');
  assert.doesNotMatch(withoutChromeBrowser(css.slice(0, begin) + css.slice(end + END.length)), /data-egd-tile-head/, 'and only in this block');
});

test('every rule sits under the root class and the compact tile; the selected, focused, maximized and folded card is not matched', () => {
  assert.equal(rules.length, 4);
  assert.ok(readCssRules(block).length >= 4);
  for (const { selector } of rules) {
    assert.ok(selector.startsWith(TILE), selector);
    assert.match(selector.slice(TILE.length), /^(:hover|:not\(:hover\))? > \.egd-card-header( > |$)/, `${selector} styles the head, not the card`);
  }
  assert.doesNotMatch(bare, /!important|@media|transition|animation/);
  // The far-zoom range is the attribute alone; no rule names a semantic level or another card kind.
  assert.doesNotMatch(bare, /semantic|egd-chat-card|egd-terminal-card|egd-memo-card|egd-file-card|egd-ontology-card/);
});

test('rest: one title row (dots and grip gone, address row out of the flow and unseen); pointed: they return over the page', () => {
  assert.deepEqual(rule(`${TILE} > .egd-card-header`), { position: 'relative', 'z-index': '14', overflow: 'visible' });
  assert.deepEqual(rule(`${TILE} > .egd-card-header > .egd-desk-window-toolbar`),
    { position: 'absolute', top: '100%', left: '0', right: '0', opacity: '0', 'pointer-events': 'none' });
  const pointed = rule(`${TILE}:hover > .egd-card-header > .egd-desk-window-toolbar`);
  assert.equal(pointed.opacity, '1'); assert.equal(pointed['pointer-events'], 'auto');
  assert.equal(pointed.background, 'var(--egd-surface-elevated)', 'an opaque row over the page');
  assert.deepEqual(rule(`${TILE}:not(:hover) > .egd-card-header > .egd-desk-window-titlebar > :is(.egd-card-dots-shell, .egd-window-grip)`), { display: 'none' });
  // The address row stays focusable at rest (no display:none, no visibility:hidden): focus inside the card leaves the compact rule.
  assert.doesNotMatch(bare, /visibility/);
  assert.equal(rules.filter(r => r.decls.display === 'none').length, 1);
  // Hover and rest keep the same flow height: the rows' own heights are not declared here, and the address row is out of the flow in both.
  for (const { decls } of rules) for (const prop of Object.keys(decls)) assert.doesNotMatch(prop, /^(height|min-height|max-height|width|min-width|max-width|margin|padding|flex|transform)/, prop);
  // Above the body's capture layer (12) and the lease shield (13), under menus.
  assert.match(css, /\.egd-card-body-capture \{[^}]*z-index: 12;/); assert.match(css, /\.egd-card-lease-shield \{[^}]*z-index: 13;/);
});

test('the zoom rule: look on and canvas at or under 50% only', () => {
  assert.equal(TileHead.TILE_HEAD_MAX_ZOOM, 0.5);
  for (const zoom of [0.05, 0.18, 0.29, 0.33, 0.5]) assert.equal(TileHead.tileHeadCompact({ designOn: true, zoom }), true, String(zoom));
  for (const zoom of [0.51, 0.75, 1, 1.37, 2]) assert.equal(TileHead.tileHeadCompact({ designOn: true, zoom }), false, String(zoom));
  for (const zoom of [0.05, 0.29, 0.5, 1]) for (const designOn of [false, null, undefined, 'true', 1]) assert.equal(TileHead.tileHeadCompact({ designOn, zoom }), false);
  for (const zoom of [0, -1, NaN, Infinity, null, undefined, '0.3']) assert.equal(TileHead.tileHeadCompact({ designOn: true, zoom }), false, String(zoom));
  assert.equal(TileHead.tileHeadCompact(), false);
});

const fakeCard = (initial = {}) => {
  const attrs = new Map(Object.entries(initial)), writes = [];
  return { attrs, writes,
    getAttribute: name => attrs.has(name) ? attrs.get(name) : null, hasAttribute: name => attrs.has(name),
    setAttribute(name, value) { writes.push(['set', name, value]); attrs.set(name, String(value)); },
    removeAttribute(name) { writes.push(['remove', name]); attrs.delete(name); } };
};
test('the attribute writer writes one attribute, only on a change, and never anything else', () => {
  const card = fakeCard({ style: 'left: 10px; top: 20px; width: 300px; height: 200px;' });
  assert.equal(TileHead.applyTileHead(card, false), false); assert.deepEqual(card.writes, [], 'never compact: not touched');
  assert.equal(TileHead.applyTileHead(card, true), true); TileHead.applyTileHead(card, true);
  assert.deepEqual(card.writes, [['set', 'data-egd-tile-head', 'compact']]);
  TileHead.applyTileHead(card, false); TileHead.applyTileHead(card, false);
  assert.deepEqual(card.writes.slice(1), [['remove', 'data-egd-tile-head']]);
  assert.equal(card.attrs.get('style'), 'left: 10px; top: 20px; width: 300px; height: 200px;', 'the saved box is not written');
  assert.doesNotThrow(() => TileHead.applyTileHead(null, true));
  const source = read('overlay/resources/EGDeskTileHead.sys.mjs');
  assert.doesNotMatch(source, /\.style\b|offset(Left|Top|Width|Height)|setTimeout|document\b|window\b|fetch\(/);
});

const helpers = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END));
const makeHelpers = ({ on, observers }) => new Function('ChromeUtils', 'designVirtualWatch', 'window', 'console', 'TAG',
  `${helpers}\n return { syncBrowserTileHead, installBrowserTileHeadRefit };`)(
  { importESModule: () => TileHead }, { isOn: () => on },
  { ResizeObserver: class { constructor(cb) { this.cb = cb; observers.push(this); } observe(node) { this.node = node; } disconnect() { this.off = true; } } },
  { warn() {} }, 'test');

test('surface helpers: look off writes nothing at any zoom; look on follows the zoom', () => {
  assert.equal(js.split(JS_BEGIN).length, 2); assert.equal(js.split(CALL_SYNC).length, 2); assert.equal(js.split(CALL_REFIT).length, 2);
  const off = makeHelpers({ on: false, observers: [] }), card = fakeCard();
  for (const zoom of [0.05, 0.29, 0.5, 1, 2]) off.syncBrowserTileHead(card, zoom);
  assert.deepEqual(card.writes, []);
  const on = makeHelpers({ on: true, observers: [] });
  on.syncBrowserTileHead(card, 0.29); on.syncBrowserTileHead(card, 0.3); on.syncBrowserTileHead(card, 1); on.syncBrowserTileHead(card, 1.2);
  assert.deepEqual(card.writes, [['set', 'data-egd-tile-head', 'compact'], ['remove', 'data-egd-tile-head']]);
  // The look turned off while a card was compact: the next layout clears the attribute.
  const stale = fakeCard({ 'data-egd-tile-head': 'compact' }); off.syncBrowserTileHead(stale, 0.29);
  assert.deepEqual(stale.writes, [['remove', 'data-egd-tile-head']]);
  assert.doesNotMatch(helpers, /\.style\b|offsetLeft|offsetTop|markAgendaDirty|state\./, 'no coordinates, no saved state');
});

test('the page fit is taken again only for a compact tile whose page area changed height', () => {
  const observers = [], { installBrowserTileHeadRefit } = makeHelpers({ on: true, observers });
  const card = fakeCard(), body = { clientHeight: 300 }, cleanups = []; let layouts = 0;
  installBrowserTileHeadRefit(card, body, () => { layouts += 1; }, fn => cleanups.push(fn));
  assert.equal(observers.length, 1); assert.equal(observers[0].node, body);
  observers[0].cb(); body.clientHeight = 250; observers[0].cb();
  assert.equal(layouts, 0, 'no attribute (look off or near zoom): nothing is redone');
  card.attrs.set('data-egd-tile-head', 'compact');
  observers[0].cb(); observers[0].cb(); assert.equal(layouts, 1, 'same height twice: once');
  body.clientHeight = 200; observers[0].cb(); assert.equal(layouts, 2);
  cleanups[0](); assert.equal(observers[0].off, true);
});

test('the fit function sets the attribute before it measures the body, inside the existing zoom step', () => {
  const start = js.indexOf('    const updateFitScale = () => {'), stop = js.indexOf('    presentation.layout = updateFitScale;', start);
  const fit = js.slice(start, stop);
  const measured = fit.indexOf("card.setAttribute('data-egd-browser-presentation', 'true');"), call = fit.indexOf(CALL_SYNC), read = fit.indexOf('const fit = browserPresentationFit({ width: body.clientWidth, height: body.clientHeight');
  assert.ok(measured > 0 && call > measured && read > call, 'nominal head measured first, then the attribute, then the body');
  assert.ok(fit.indexOf('const zoom = canvasZoom();') < call);
  // Block scope order (TDZ): the helpers are declared before the window's cards can be built.
  assert.ok(js.indexOf(JS_BEGIN) < start);
});

test('outside the marked parts the lane commit equals the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), laneCss = gitFile(LANE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL), laneJs = gitFile(LANE_COMMIT, JS_REL);
  if (!baseCss || !laneCss || !baseJs || !laneJs) return t.skip('base or lane commit not in this checkout');
  const laneBlock = laneCss.slice(laneCss.indexOf(BEGIN), laneCss.indexOf(END) + END.length);
  assert.equal(laneBlock, block, 'the block is as the lane wrote it');
  assert.equal(laneCss.replace(laneBlock + '\n\n', ''), baseCss);
  assert.equal(stripJs(laneJs), baseJs);
  assert.equal(laneJs.slice(laneJs.indexOf(JS_BEGIN), laneJs.indexOf(JS_END)), helpers, 'the helpers are as the lane wrote them');
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, LANE_COMMIT], { cwd: appDir, encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(changed.map(p => path.basename(p)).sort(), ['EGDeskTileHead.sys.mjs', 'eg-desk-surface.uc.css', 'eg-desk-surface.uc.js']);
  assert.equal(withoutChromeBrowser(stripCss(css)).includes('data-egd-tile-head'), false);
});
