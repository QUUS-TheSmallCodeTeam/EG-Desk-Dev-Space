// Round n design ninth pass, lane INSECURE (CRIT2-n #8; philosophy P7, P9). Holds: (1) the V9-INSECURE CSS block is one
// marked block, the last one before the end of the look (later V9 blocks may follow), every selector under the root class and
// under the mark the surface writes only while the look is on; (2) narrow head (compact tile, or a row too narrow for the
// whole words): the warning picture stays, the words leave the screen without an ellipsis, title and aria-label say
// "보안되지 않음"; (3) wide head: the whole words; (4) the https rule (V9-SECURE) and this one never apply to the same card;
// (5) look off: no write at all, and outside the marked ranges the lane commit equals the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { browserSecurityIconName, browserSecurityKind, browserSecurityLabel, browserStatusText } from '../overlay/resources/EGDeskBrowserChrome.sys.mjs';
import { TILE_HEAD_ATTRIBUTE, TILE_HEAD_COMPACT, tileHeadCompact } from '../overlay/resources/EGDeskTileHead.sys.mjs';
import * as I from '../overlay/resources/EGDeskInsecureHead.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '4a5fb5dd', LANE_COMMIT = 'edbec86e';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-INSECURE-BEGIN */', END = '/* EGD-DESIGN-V9-INSECURE-END */', PREV_END = '/* EGD-DESIGN-V9-FOCUSHEAD-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-INSECURE-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-INSECURE-JS-END\n';
const CALL_TILE = "      if (typeof syncInsecureHeadTile === 'function') syncInsecureHeadTile(card); // V9-INSECURE\n";
const CALL = "      if (typeof syncInsecureHead === 'function') syncInsecureHead(card, pageStatus, { security: browserState.security, loading: browserState.loading, startPage: isStartPage }); // V9-INSECURE\n";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const decls = selector => { const found = rules.find(r => r.selectors.length === 1 && r.selectors[0] === selector); assert.ok(found, selector); return Object.fromEntries(found.declarations); };
const ROOT = ':root.egd-design-virtual';
const HEAD = `${ROOT} .egd-browser-card [${I.INSECURE_HEAD_ATTR}]:not([hidden])`;
const ICON = `${HEAD} > .${I.INSECURE_HEAD_ICON_CLASS}`, TEXT = `${HEAD} > .${I.INSECURE_HEAD_TEXT_CLASS}`;
const COMPACT_TEXT = `${ROOT} .egd-browser-card [${I.INSECURE_HEAD_ATTR}="${I.INSECURE_HEAD_ICON}"]:not([hidden]) > .${I.INSECURE_HEAD_TEXT_CLASS}`;
const OTHER_V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const LABEL = browserSecurityLabel('insecure');

// The words element as the rule sees it: children, attributes, title, and a log of every write.
function statusEl(text = LABEL, title = 'http://127.0.0.1:8080/') {
  const s = { children: [text], attrs: new Map(), writes: [], _title: title };
  s.setAttribute = (k, v) => { s.writes.push(`set ${k}`); s.attrs.set(k, String(v)); };
  s.removeAttribute = k => { s.writes.push(`remove ${k}`); s.attrs.delete(k); };
  s.getAttribute = k => s.attrs.has(k) ? s.attrs.get(k) : null;
  s.hasAttribute = k => s.attrs.has(k);
  s.replaceChildren = (...nodes) => { s.writes.push('children'); s.children = nodes; };
  Object.defineProperty(s, 'title', { get: () => s._title, set: v => { s.writes.push('title'); s._title = v; } });
  return s;
}
const parts = { label: LABEL, makeIcon: () => ({ cls: I.INSECURE_HEAD_ICON_CLASS, style: 'display: none', icon: browserSecurityIconName('insecure') }), makeText: label => ({ cls: I.INSECURE_HEAD_TEXT_CLASS, text: label }) };
// What the surface does on one syncBrowserChrome: writes the words and the address as before, then the lane call.
function sync(el, { url, loading = false, designOn, startPage = false, compact = false }) {
  const security = browserSecurityKind(url);
  el.children = startPage ? [] : [browserStatusText({ loading, security })]; el._title = startPage ? '' : url; el.writes.length = 0;
  return I.applyInsecureHead(el, I.insecureHeadWanted({ designOn, security, loading, startPage }), { ...parts, compact });
}

test('v9 insecure is one marked block after FOCUSHEAD, the last one before the end of the look', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin && css.indexOf(LOOK_END) > end);
  assert.equal(css.split('EGD-DESIGN-V9-INSECURE').length - 1, 2, 'the name appears only in the two markers');
  const prevEnd = css.indexOf(PREV_END);
  assert.ok(prevEnd > 0 && begin > prevEnd);
  assert.equal(css.slice(prevEnd + PREV_END.length, begin).replace(OTHER_V9, '').trim(), '', 'only marked V9 blocks between FOCUSHEAD and this block');
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(OTHER_V9, '').trim(), '', 'nothing but later V9 blocks follows it inside the look');
});

test('every rule is under the root class and under the mark; older names get no rule here', () => {
  assert.deepEqual(rules.map(r => r.selectors).flat(), [HEAD, ICON, `${ICON} > .egd-ui-icon`, TEXT, COMPACT_TEXT]);
  for (const rule of rules) {
    assert.deepEqual(rule.media, []);
    for (const selector of rule.selectors) assert.ok(selector.startsWith(`${ROOT} .egd-browser-card [${I.INSECURE_HEAD_ATTR}`), selector);
  }
  assert.doesNotMatch(bare, /data-egd-tile-head|egd-card-page-status|egd-card-security|egd-card-page-title|egd-card-omnibox|egd-card-url|egd-desk-window-toolbar/, 'the SECURE and TILES subjects have no rule here');
  assert.doesNotMatch(bare, /--egdv-|#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.equal(bare.split('!important').length - 1, 1, 'one !important: the picture child that says display none inline');
});

test('the mark is wanted only with the look on, on a loaded page that is not secure', () => {
  const on = { designOn: true, security: 'insecure', loading: false, startPage: false };
  assert.equal(I.insecureHeadWanted(on), true);
  assert.equal(I.insecureHeadWanted({ ...on, designOn: false }), false);
  assert.equal(I.insecureHeadWanted({ ...on, designOn: undefined }), false);
  assert.equal(I.insecureHeadWanted({ ...on, loading: true }), false, 'loading keeps "불러오는 중"');
  assert.equal(I.insecureHeadWanted({ ...on, startPage: true }), false);
  for (const security of ['secure', 'local', 'internal', 'site', undefined]) assert.equal(I.insecureHeadWanted({ ...on, security }), false, String(security));
  assert.equal(I.insecureHeadWanted(), false);
  assert.equal(I.INSECURE_HEAD_KIND, browserSecurityKind('http://127.0.0.1:8080/'));
  assert.equal(LABEL, '보안되지 않음');
  assert.equal(browserSecurityIconName(I.INSECURE_HEAD_KIND), 'alert', 'the address row icon, reused');
});

test('look on, http page: picture + whole words as children, title and aria-label say the words', () => {
  const el = statusEl();
  assert.equal(sync(el, { url: 'http://127.0.0.1:8080/', designOn: true }), true);
  assert.equal(el.children.length, 2);
  assert.deepEqual(el.children[0], { cls: I.INSECURE_HEAD_ICON_CLASS, style: 'display: none', icon: 'alert' });
  assert.deepEqual(el.children[1], { cls: I.INSECURE_HEAD_TEXT_CLASS, text: '보안되지 않음' });
  assert.equal(el.getAttribute(I.INSECURE_HEAD_ATTR), I.INSECURE_HEAD_WORDS);
  assert.equal(el.title, '보안되지 않음');
  assert.equal(el.getAttribute('aria-label'), '보안되지 않음');
  // The next sync writes the same thing again (the surface resets the text first).
  assert.equal(sync(el, { url: 'http://127.0.0.1:8080/x', designOn: true }), true);
  assert.equal(el.children.length, 2);
  assert.equal(el.title, '보안되지 않음');
});

test('narrow head: the picture stays and names the fact; the words leave the screen, never shortened', () => {
  // (a) compact tile head (V9-TILES, at or under 50%): the surface reads the card's attribute and the mark says "icon".
  assert.equal(tileHeadCompact({ designOn: true, zoom: 0.27 }), true);
  const tile = statusEl();
  sync(tile, { url: 'http://127.0.0.1:8080/', designOn: true, compact: true });
  assert.equal(tile.getAttribute(I.INSECURE_HEAD_ATTR), I.INSECURE_HEAD_ICON);
  assert.equal(tile.children.length, 2);
  assert.equal(tile.title, LABEL);
  // Zoom in past 50% and back: the mark follows the tile head with one write each, nothing else is touched.
  tile.writes.length = 0;
  assert.equal(I.applyInsecureHeadCompact(tile, true), false);
  assert.equal(I.applyInsecureHeadCompact(tile, false), true);
  assert.equal(tile.getAttribute(I.INSECURE_HEAD_ATTR), I.INSECURE_HEAD_WORDS);
  assert.equal(I.applyInsecureHeadCompact(tile, true), true);
  assert.deepEqual(tile.writes, [`set ${I.INSECURE_HEAD_ATTR}`, `set ${I.INSECURE_HEAD_ATTR}`]);
  assert.equal(tile.title, LABEL);
  // An element without the mark (https, look off) is never written by a zoom step.
  const plain = statusEl('보안 연결');
  assert.equal(I.applyInsecureHeadCompact(plain, true), false);
  assert.equal(I.applyInsecureHeadCompact(null, true), false);
  assert.deepEqual(plain.writes, []);
  assert.deepEqual(decls(COMPACT_TEXT), { position: 'absolute', width: '1px', height: '1px', margin: '-1px', padding: '0', overflow: 'hidden', 'clip-path': 'inset(50%)' });
  // (b) any head too narrow for the whole words: a wrapping row one line high. Words that do not fit drop to a clipped second line.
  const head = decls(HEAD);
  assert.equal(head.display, 'flex');
  assert.equal(head['flex-wrap'], 'wrap');
  assert.equal(head['align-content'], 'flex-start');
  assert.equal(head.height, head['line-height']);
  assert.equal(head.overflow, 'hidden');
  assert.equal(head['text-overflow'], 'clip');
  assert.equal(head['max-width'], 'none', 'the 84px cap that cut the words is lifted');
  assert.equal(head.flex, '0 9999 auto', 'the words give way before the title');
  // The picture: always shown, its own box is the least the element shrinks to, in the warning ink.
  const icon = decls(ICON);
  assert.equal(icon.display, 'inline-flex');
  assert.ok(bare.includes('display: inline-flex !important;'), 'wins over the inline display none while the look is on');
  assert.equal(icon.flex, 'none');
  assert.equal(icon.width, head['min-width']);
  assert.equal(icon.height, head.height);
  assert.equal(icon.color, 'var(--egd-warning-ink)');
  for (const rule of rules) for (const selector of rule.selectors) {
    if (selector.includes(I.INSECURE_HEAD_ICON_CLASS)) assert.doesNotMatch(selector, /tile-head|zoom|scale|hover|focus/, 'the picture rule has no zoom or state condition');
  }
  // Clipped, not removed: nothing in the block takes an element out of the accessibility tree or shortens text.
  assert.doesNotMatch(bare, /(?<![\w-])(?:visibility|content|opacity)\s*:|display\s*:\s*none|ellipsis/);
  const el = statusEl();
  sync(el, { url: 'http://127.0.0.1:8080/', designOn: true });
  assert.equal(el.title, LABEL);
  assert.equal(el.getAttribute('aria-label'), LABEL);
  assert.equal(el.children[1].text, LABEL, 'the words stay in the tree');
});

test('wide head: the whole words on one line beside the picture', () => {
  assert.deepEqual(decls(TEXT), { flex: 'none', 'white-space': 'nowrap' });
  assert.doesNotMatch(TEXT, /tile-head/);
  assert.equal(tileHeadCompact({ designOn: true, zoom: 1 }), false, 'no compact attribute at 100%, so only the fit of the row decides');
  // A hidden words element (the start page) is never laid out by the block.
  for (const rule of rules) for (const selector of rule.selectors) assert.match(selector, /\[data-egd-insecure-head(?:="icon")?\]:not\(\[hidden\]\)/, selector);
  const wide = statusEl();
  sync(wide, { url: 'http://127.0.0.1:8080/', designOn: true, compact: false });
  assert.equal(wide.getAttribute(I.INSECURE_HEAD_ATTR), I.INSECURE_HEAD_WORDS, 'the clip rule for "icon" does not match');
  assert.equal(wide.children[1].text, '보안되지 않음');
});

test('no clash with V9-SECURE: a card matches the https rule or carries the mark, never both', () => {
  const secureBlock = css.slice(css.indexOf('/* EGD-DESIGN-V9-SECURE-BEGIN */'), css.indexOf('/* EGD-DESIGN-V9-SECURE-END */'));
  const secureSelector = readCssRules(secureBlock)[0].selectors[0];
  const lockTitle = secureSelector.match(/:has\(\.egd-card-security\[title="([^"]*)"\]\)/)[1];
  assert.equal(lockTitle, browserSecurityLabel('secure'));
  assert.notEqual(lockTitle, LABEL);
  for (const url of ['https://duckduckgo.com/', 'http://127.0.0.1:8080/', 'file:///tmp/a.html', 'about:blank', 'view-source:https://example.com/']) {
    for (const loading of [false, true]) {
      const security = browserSecurityKind(url);
      const secureMatch = !loading && browserSecurityLabel(security) === lockTitle;
      const marked = I.insecureHeadWanted({ designOn: true, security, loading, startPage: false });
      assert.equal(secureMatch && marked, false, `${url} loading=${loading}`);
      assert.equal(marked, url.startsWith('http://') && !loading, url);
    }
  }
  // Page change http -> https: the mark and the aria-label go, the text and title are the surface's again.
  const el = statusEl();
  sync(el, { url: 'http://example.com/', designOn: true });
  assert.equal(sync(el, { url: 'https://example.com/', designOn: true }), false);
  assert.deepEqual(el.children, ['보안 연결']);
  assert.equal(el.title, 'https://example.com/');
  assert.equal(el.hasAttribute(I.INSECURE_HEAD_ATTR), false);
  assert.equal(el.hasAttribute('aria-label'), false);
  assert.deepEqual(el.writes, [`remove ${I.INSECURE_HEAD_ATTR}`, 'remove aria-label']);
  // http while loading: "불러오는 중" as before, no mark.
  assert.equal(sync(el, { url: 'http://example.com/', loading: true, designOn: true }), false);
  assert.deepEqual(el.children, ['불러오는 중']);
  assert.deepEqual(el.writes, []);
});

test('look off: the rule writes nothing, whatever the page', () => {
  for (const url of ['http://127.0.0.1:8080/', 'https://example.com/', 'file:///tmp/a.html', 'about:blank']) {
    for (const loading of [false, true]) for (const designOn of [false, undefined, null]) {
      const el = statusEl();
      assert.equal(sync(el, { url, loading, designOn }), false);
      assert.deepEqual(el.writes, [], `${url} ${loading} ${designOn}`);
      assert.deepEqual(el.children, [browserStatusText({ loading, security: browserSecurityKind(url) })]);
      assert.equal(el.title, url);
    }
  }
  // The look goes off while a mark is on: the next sync takes the mark away and the words are plain text again.
  const el = statusEl();
  sync(el, { url: 'http://127.0.0.1:8080/', designOn: true });
  assert.equal(sync(el, { url: 'http://127.0.0.1:8080/', designOn: false }), false);
  assert.deepEqual(el.children, ['보안되지 않음']);
  assert.equal(el.title, 'http://127.0.0.1:8080/');
  assert.equal(el.attrs.size, 0);
  // Broken inputs never throw.
  assert.equal(I.applyInsecureHead(null, true, parts), false);
  assert.equal(I.applyInsecureHead(statusEl(), true, {}), false);
});

test('the surface: one guarded call after the words are written, the picture child hidden inline, the look read from the watcher', () => {
  const a = js.indexOf(JS_BEGIN), b = js.indexOf(JS_END);
  assert.ok(a > js.indexOf('  // EGD-DESIGN-V9-FOCUSHEAD-JS-END') && b > a);
  const part = js.slice(a, b);
  assert.ok(part.includes("ChromeUtils.importESModule('chrome://userchrome/content/EGDeskInsecureHead.sys.mjs')"));
  assert.ok(part.includes("const designOn = typeof designVirtualWatch !== 'undefined' && designVirtualWatch?.isOn?.() === true;"));
  assert.ok(part.includes("style: 'display: none', 'aria-hidden': 'true' }"));
  assert.ok(part.includes('BrowserChrome.browserSecurityLabel(InsecureHead.INSECURE_HEAD_KIND)'), 'the words come from the view model, not from this lane');
  assert.doesNotMatch(part, /[가-힣]/, 'no words in the surface part');
  assert.doesNotMatch(readFileSync(path.join(appDir, 'overlay/resources/EGDeskInsecureHead.sys.mjs'), 'utf8').replace(/^\s*(\/\/|\/?\*).*$/gm, ''), /[가-힣]|setTimeout|document\.|window\./, 'no words, timers or lookups in the rule file');
  assert.equal(js.split(CALL).length - 1, 1);
  assert.equal(js.split(CALL_TILE).length - 1, 1);
  assert.ok(js.includes("syncBrowserTileHead(card, zoom); // lane TILES: before the body is measured below\n" + CALL_TILE), 'right after the tile head is set');
  assert.ok(part.includes('card?.getAttribute?.(TileHead.TILE_HEAD_ATTRIBUTE) === TileHead.TILE_HEAD_COMPACT'), 'compact is read from the attribute V9-TILES writes');
  assert.equal(TILE_HEAD_ATTRIBUTE, 'data-egd-tile-head'); assert.equal(TILE_HEAD_COMPACT, 'compact');
  assert.ok(js.includes("      securityIcon.title = isStartPage ? '' : BrowserChrome.browserSecurityLabel(browserState.security);\n" + CALL), 'right after the lines V9-SECURE pins');
  const fn = js.slice(js.indexOf('const syncBrowserChrome = () => {'), js.indexOf(CALL));
  assert.ok(fn.includes("pageStatus.textContent = isStartPage ? '' : BrowserChrome.browserStatusText(browserState);"));
  assert.ok(fn.includes("pageStatus.title = isStartPage ? '' : browserState.uri;"));
});

test('look off is the base: outside the marked ranges the lane commit equals the base commit', t => {
  assert.doesNotMatch(css.slice(0, css.indexOf(LOOK_BEGIN)), /insecure-head/);
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /insecure-head/, 'the mark is named only inside the block');
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), laneCss = gitFile(LANE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL), laneJs = gitFile(LANE_COMMIT, JS_REL);
  if (baseCss === null || laneCss === null || baseJs === null || laneJs === null) { t.skip('base or lane commit not in this clone'); return; }
  const lb = laneCss.indexOf(BEGIN), le = laneCss.indexOf(END);
  assert.equal(laneCss.slice(lb, le + END.length), block, 'the block is the lane commit block');
  assert.ok(laneCss.slice(0, lb) + laneCss.slice(le + END.length + 2) === baseCss, 'stylesheet outside the block equals the base');
  const ja = laneJs.indexOf(JS_BEGIN), jb = laneJs.indexOf(JS_END);
  const stripped = (laneJs.slice(0, ja) + laneJs.slice(jb + JS_END.length)).replace(CALL, '').replace(CALL_TILE, '');
  assert.equal(stripped.length, baseJs.length);
  assert.ok(stripped === baseJs, 'script outside the lane lines equals the base');
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, LANE_COMMIT], { cwd: appDir, encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(changed.map(p => p.replace(/^apps\/firefox-ui-demo\//, '')), [CSS_REL, JS_REL, 'overlay/resources/EGDeskInsecureHead.sys.mjs'].sort());
  for (const rel of ['overlay/resources/EGDeskBrowserChrome.sys.mjs', 'overlay/resources/EGDeskTileHead.sys.mjs', 'overlay/resources/EGDeskDesignVirtual.sys.mjs']) assert.equal(gitFile(LANE_COMMIT, rel), gitFile(BASE_COMMIT, rel), rel);
});
