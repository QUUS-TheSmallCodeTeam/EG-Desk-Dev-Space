// Round n canonical design, lane SECURE (CRIT-n #8; philosophy P5, P7, P9). Holds: (1) the block is one marked V9 block
// after v8 inside the look, scoped to the root class; (2) with the look on, a loaded https page hides the words
// "보안 연결" beside the title from the screen only (clipped, still in the accessibility tree) and the lock keeps its
// name; (3) loading, "보안되지 않음", local, internal and other pages match nothing and show as before; (4) with the
// look off nothing changed: the look up to v8, the rules that name the two elements, the code that writes them and the
// Browser chrome view model are the base commit's.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BROWSER_LOADING_LABEL, browserSecurityIconName, browserSecurityKind, browserSecurityLabel, browserStatusText } from '../overlay/resources/EGDeskBrowserChrome.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'f31e58a9';
const css = undo180(readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n'));
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-SECURE-BEGIN */', END = '/* EGD-DESIGN-V9-SECURE-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const SELECTOR = ':root.egd-design-virtual .egd-browser-card[data-browser-loading="false"]:has(.egd-card-security[title="보안 연결"]) .egd-card-page-status';
const baseFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
};
// What the surface puts in the DOM for one Browser card (syncBrowserChrome), as the two facts the selector reads.
const cardFacts = (url, loading) => {
  const security = browserSecurityKind(url);
  return { loadingAttr: loading ? 'true' : 'false', lockTitle: browserSecurityLabel(security), words: browserStatusText({ loading, security }), icon: browserSecurityIconName(security) };
};
// The selector's two conditions, read out of the rule itself.
const selectorMatches = (selector, facts) => {
  const loading = selector.match(/\.egd-browser-card\[data-browser-loading="([^"]*)"\]/), title = selector.match(/:has\(\.egd-card-security\[title="([^"]*)"\]\)/);
  assert.ok(loading && title, 'the selector reads the loading state and the lock title');
  return facts.loadingAttr === loading[1] && facts.lockTitle === title[1];
};

test('v9 secure is one marked block after v8, inside the look', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(V8_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  const between = css.slice(css.indexOf(V8_END) + V8_END.length, begin).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '');
  assert.equal(between.trim(), '', 'only other marked V9 blocks sit between v8 and this block');
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /EGD-DESIGN-V9-SECURE/);
});

test('one rule, scoped to the root class, that touches only the words beside the title', () => {
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].selectors, [SELECTOR]);
  assert.deepEqual(rules[0].media, []);
  assert.doesNotMatch(noComments, /!important|--egdv-|#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.doesNotMatch(noComments, /egd-card-security\s*\{|egd-card-omnibox|egd-card-url|egd-card-page-title/, 'the lock, the address and the title have no rule here');
});

test('look on, loaded https page: the words leave the screen but stay for assistive technology', () => {
  assert.deepEqual(Object.fromEntries(rules[0].declarations), {
    position: 'absolute', width: '1px', height: '1px', margin: '-1px', padding: '0', overflow: 'hidden', 'clip-path': 'inset(50%)', 'white-space': 'nowrap',
  });
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|content|opacity)\s*:/, 'clipped, not removed from the accessibility tree');
  const facts = cardFacts('https://duckduckgo.com/?q=cat', false);
  assert.deepEqual(facts, { loadingAttr: 'false', lockTitle: '보안 연결', words: '보안 연결', icon: 'lock' });
  assert.equal(selectorMatches(SELECTOR, facts), true);
  // The same rule covers the fit-all tiles: they are the same cards scaled down, so the "보…" fragment goes with it.
  assert.doesNotMatch(SELECTOR, /zoom|tile|scale/);
});

test('the accessible name stays: the lock keeps "보안 연결" in title, the words keep their text', () => {
  assert.ok(SELECTOR.includes(`[title="${browserSecurityLabel('secure')}"]`), 'the selector and the view model use the same label');
  assert.ok(js.includes("class: 'egd-card-omnibox-icon egd-card-security',\n      title: BrowserChrome.browserSecurityLabel(browserState.security),"));
  assert.ok(js.includes("securityIcon.title = isStartPage ? '' : BrowserChrome.browserSecurityLabel(browserState.security);"));
  assert.ok(js.includes("pageStatus.textContent = isStartPage ? '' : BrowserChrome.browserStatusText(browserState);"));
  assert.ok(js.includes("card.dataset.browserLoading = browserState.loading ? 'true' : 'false';"));
  assert.ok(js.includes("const pageStatus = el('div', { class: 'egd-card-page-status' }, BrowserChrome.browserStatusText(browserState));"));
});

test('facts stay visible: not secure, local, internal, other pages and loading match nothing', () => {
  const shown = [
    ['http://example.com/', false, '보안되지 않음', 'alert'],
    ['file:///tmp/a.html', false, '이 컴퓨터', 'file'],
    ['about:neterror?e=nssFailure2&u=https%3A//expired.badssl.com/', false, 'Firefox', 'browser'],
    ['about:certerror?u=https%3A//self-signed.badssl.com/', false, 'Firefox', 'browser'],
    ['view-source:https://example.com/', false, '사이트', 'browser'],
    ['https://example.com/', true, BROWSER_LOADING_LABEL, 'lock'],
    ['http://example.com/', true, BROWSER_LOADING_LABEL, 'alert'],
  ];
  for (const [url, loading, words, icon] of shown) {
    const facts = cardFacts(url, loading);
    assert.equal(facts.words, words, url);
    assert.equal(facts.icon, icon, url);
    assert.equal(selectorMatches(SELECTOR, facts), false, `${url} loading=${loading} keeps its words`);
  }
  // A card that has not synced yet has no loading attribute and says "불러오는 중": no match either.
  assert.equal(selectorMatches(SELECTOR, { loadingAttr: undefined, lockTitle: '보안 연결' }), false);
  // No other security label contains the secure one (the selector is an exact match anyway).
  for (const kind of ['insecure', 'local', 'internal', 'site']) assert.notEqual(browserSecurityLabel(kind), browserSecurityLabel('secure'));
});

test('look off: nothing outside the block changed (stylesheet before the block, Browser card chrome code, view model)', () => {
  assert.doesNotMatch(css.slice(0, lookBegin), /EGD-DESIGN-V9-SECURE|egd-design-virtual/);
  assert.doesNotMatch(js, /V9-SECURE/, 'no script part: the rule is CSS only, so off leaves the DOM as it was');
  const baseCss = baseFile('overlay/CSS/eg-desk-surface.uc.css')?.replace(/\r\n/g, '\n') ?? null;
  if (baseCss === null) return;
  // Other lanes may add their own rules before the look or their own V9 blocks; this lane leaves the look up to the end of v8
  // and every rule that names the two elements untouched.
  assert.equal(css.slice(lookBegin, css.indexOf(V8_END)), baseCss.slice(baseCss.indexOf(LOOK_BEGIN), baseCss.indexOf(V8_END)), 'the look up to the end of v8 is the base look');
  const named = src => readCssRules(src).filter(rule => /egd-card-page-status|egd-card-security/.test(rule.selectors.join(','))).map(rule => JSON.stringify(rule));
  // One named exception, round 20261215 lane P1F-a (6907fab0): its CHROMEBROWSER block turns the Browser head's zoom corrections off while
  // the card chrome layer is on, the lock's size among them. Every rule of that block that names the words or the lock sits under the
  // chrome layer's root attribute (the layer writes it only while on), so with the layer off none of them matches. The block is taken out
  // by its markers (one of each, in order) and every other rule that names the two elements is still the base rule.
  const CHROMEBROWSER_BEGIN = '/* EGD-DESIGN-V9-CHROMEBROWSER-BEGIN */', CHROMEBROWSER_END = '/* EGD-DESIGN-V9-CHROMEBROWSER-END */'; // 임시 이름 (P1F-a 블록 표식)
  const CHROME_LAYER_ON = ':root.egd-design-virtual[data-egd-card-chrome-layer="1"]'; // 임시 이름 (크롬 레이어 켜짐 루트)
  // 임시 이름 (R3-M4): 예외 안에서 두 요소에 허용하는 속성(크기·간격만)과 숨김 판정
  const CHROMEBROWSER_SIZE_ONLY = new Set(['font-size', 'font-weight', 'line-height', 'letter-spacing', 'gap', 'column-gap', 'row-gap', 'flex-basis', 'flex-grow', 'flex-shrink', 'min-width',
    'margin', 'margin-inline', 'margin-inline-start', 'margin-inline-end', 'margin-block', 'margin-block-start', 'margin-block-end', 'margin-left', 'margin-right', 'margin-top', 'margin-bottom',
    'padding', 'padding-inline', 'padding-inline-start', 'padding-inline-end', 'padding-block', 'padding-block-start', 'padding-block-end', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom']);
  const hidesWordsOrLock = (prop, value) => { // 임시 이름 (R3-M4)
    const v = String(value).trim().toLowerCase().replace(/\s*!important$/, '');
    if (prop === 'display' && /\bnone\b|\bcontents\b/.test(v)) return true;
    if (prop === 'visibility' && /hidden|collapse/.test(v)) return true;
    if (prop === 'content-visibility' && /hidden/.test(v)) return true;
    if (prop === 'opacity' && (Number.parseFloat(v) <= 0.05 || /^0(?:\.0+)?%?$/.test(v))) return true;
    if ((prop === 'clip' || prop === 'clip-path' || prop === 'mask' || prop === 'mask-image') && v !== 'none' && v !== 'auto') return true;
    if (/^(?:color|-webkit-text-fill-color)$/.test(prop) && /transparent|rgba?\([^)]*,\s*0(?:\.0+)?\s*\)|\/\s*0(?:\.0+)?%?\s*\)/.test(v)) return true;
    if (/^(?:font-size|line-height|flex-basis|width|height|max-width|max-height|min-width)$/.test(prop) && /^(?:-?0(?:\.0+)?(?:px|em|rem|%|ch|ex|vw|vh)?|calc\(\s*0(?:px)?\s*\))$/.test(v)) return true;
    if (prop === 'font-size' && !/^var\(--egd-text-[\w-]+\)$/.test(v) && !(Number.parseFloat(v) >= 6)) return true;
    return false;
  };
  const withoutChromeBrowser = src => { // 임시 이름
    const a = src.indexOf(CHROMEBROWSER_BEGIN), b = src.indexOf(CHROMEBROWSER_END);
    if (a < 0 && b < 0) return src;
    assert.ok(a > src.indexOf(LOOK_BEGIN) && b > a && src.indexOf(LOOK_END) > b && src.indexOf(CHROMEBROWSER_BEGIN, a + 1) < 0 && src.indexOf(CHROMEBROWSER_END, b + 1) < 0, 'one CHROMEBROWSER block, inside the look');
    const cb = src.slice(a, b + CHROMEBROWSER_END.length), count = text => text.split(/egd-card-page-status|egd-card-security/).length - 1; // 임시 이름
    const inBlock = readCssRules(cb).filter(r => /egd-card-page-status|egd-card-security/.test(r.selectors.join(','))); // 임시 이름
    for (const rule of inBlock) {
      for (const selector of rule.selectors) assert.ok(selector.startsWith(CHROME_LAYER_ON), `CHROMEBROWSER names the words or the lock only with the chrome layer on: ${selector}`);
      // R3-M4: the layer is on by default, so the exception may size and space the two elements only, never hide them.
      for (const [prop, value] of rule.declarations) {
        assert.ok(CHROMEBROWSER_SIZE_ONLY.has(prop), `CHROMEBROWSER may only size or space the words or the lock: ${prop}: ${value}`);
        assert.ok(!hidesWordsOrLock(prop, value), `CHROMEBROWSER does not hide the words or the lock: ${prop}: ${value}`);
      }
    }
    assert.equal(count(cb), inBlock.reduce((n, r) => n + count(r.selectors.join(',')), 0), 'in CHROMEBROWSER the two names appear in those selectors only');
    return src.slice(0, a) + src.slice(b + CHROMEBROWSER_END.length);
  };
  // The one rule that takes the picture before the address away: only while the same warning stands beside the title.
  const ONCE = ':root.egd-design-virtual:is([data-egd-edge-context-bar="1"], :not([data-egd-card-chrome-layer="1"])) .egd-browser-card[data-browser-loading="false"]:not(.egd-side-dock-card) .egd-card-security[title="보안되지 않음"]';
  const now = named(withoutChromeBrowser(css.slice(0, begin) + css.slice(end + END.length))).map(text => JSON.parse(text));
  const once = now.filter(rule => rule.selectors.includes(ONCE));
  assert.deepEqual(once.map(rule => [rule.selectors, rule.declarations, rule.media]), [[[ONCE], [['display', 'none']], []]], 'the picture leaves only where the title row carries the warning, words and accessible name included');
  assert.deepEqual(now.filter(rule => !once.includes(rule)).map(rule => JSON.stringify(rule)), named(baseCss), 'every other rule that names the words or the lock is the base one');
  // R3-M4 negative controls: the same exception fails once a CHROMEBROWSER rule that names the lock hides it.
  const cbAt = css.indexOf(CHROMEBROWSER_BEGIN), lockAt = css.indexOf('.egd-card-security {', cbAt), cbEnd = css.indexOf(CHROMEBROWSER_END); // 임시 이름
  assert.ok(cbAt > 0 && lockAt > cbAt && lockAt < cbEnd, 'the CHROMEBROWSER block has a rule on the lock to put a hiding declaration into');
  for (const bad of ['display: none', 'visibility: hidden', 'opacity: 0', 'font-size: 0', 'font-size: 0px', 'color: transparent', 'clip-path: inset(50%)', 'content-visibility: hidden', 'position: absolute', 'width: 0', 'transform: scale(0)']) {
    const mutated = css.slice(0, lockAt) + `.egd-card-security {\n  ${bad};` + css.slice(lockAt + '.egd-card-security {'.length); // 임시 이름
    assert.throws(() => withoutChromeBrowser(mutated), /CHROMEBROWSER (?:does not hide|may only size or space) the words or the lock/, `negative control: ${bad} in the lock rule fails`);
  }
  const chrome = src => { const s = src.replace(/\r\n/g, '\n'), a = s.indexOf('const syncBrowserChrome = () => {'), b = s.indexOf('securityIcon.title = isStartPage', a); return a < 0 || b < 0 ? null : s.slice(a, s.indexOf('\n', b)); };
  assert.ok(chrome(js), 'syncBrowserChrome is present');
  // Named exceptions, round 20261223 (web card): on Firefox's own page about a failed load the lock no longer claims a connection. One line of the
  // card and one function of the view model, each spelled out here; every other character is still the base.
  const lockLine = ['securityIcon.replaceChildren(browserSecurityGlyph(browserState.uri, browserState.security));', 'securityIcon.replaceChildren(browserSecurityGlyph(browserState.uri));'];
  assert.equal(js.split(lockLine[0]).length, 2, 'the lock is drawn in one place');
  assert.equal(chrome(js.replace(...lockLine)), chrome(baseFile('overlay/JS/eg-desk-surface.uc.js')), 'the code that writes the words and the lock is the base code');
  assert.equal(BROWSER_LOADING_LABEL, '불러오는 중…');
  const curChrome = readFileSync(path.join(appDir, 'overlay/resources/EGDeskBrowserChrome.sys.mjs'), 'utf8')
    .replace("import { COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';\n\nexport const BROWSER_LOADING_LABEL = COMMON_STATUS_COPY.loading;", "export const BROWSER_LOADING_LABEL = '불러오는 중';")
    .replace("  local: '이 컴퓨터',", "  local: '이 PC',")
    .replace(`/**
 * 'secure' | 'insecure' | 'local' | 'internal' | 'site' for an address. documentUrl: what the window shows, when known.
 * Firefox's own page about a failed load or a certificate it does not trust keeps the address: no connection was made to speak of.
 */
export function browserSecurityKind(url, documentUrl = '') {
  if (/^about:(?:neterror|certerror|httpsonlyerror|blocked)(?:[?#]|$)/i.test(String(documentUrl || ''))) return 'site';
`, `/** 'secure' | 'insecure' | 'local' | 'internal' | 'site' for an address. */
export function browserSecurityKind(url) {
`)
    .replace(`  let protocol = '', hostname = '';
  try { ({ protocol, hostname } = new URL(String(url || ''))); } catch { return 'site'; }
`, `  let protocol = '';
  try { protocol = new URL(String(url || '')).protocol; } catch { return 'site'; }
`)
    .replace(`  // Like Firefox itself: nothing leaves this computer, so there is nothing to warn about.
  if (protocol === 'http:') return /^(?:127(?:\\.\\d+){3}|\\[::1\\]|(?:.+\\.)?localhost)$/.test(hostname) ? 'local' : 'insecure';
`, `  if (protocol === 'http:') return 'insecure';
`);
  assert.equal(curChrome, baseFile('overlay/resources/EGDeskBrowserChrome.sys.mjs'), 'the view model differs from base only in D5-6 BROWSER_LOADING_LABEL, D2-7 local label, the failed-load page and pages this computer serves');
});
