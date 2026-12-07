// Round n design, lane COMPOSER (critique #4a and #5). Holds: (1) the V9 composer CSS is one marked block after v8 inside
// the look, scoped to the root class, paint only; (2) the folded suggestion row rests as one short fact: its Board words
// and close button are not drawn until the card is pointed at or the row holds focus, an open row hides nothing;
// (3) 'attach' and the run project lose their pill, but a run project that needs the person keeps it; (4) with the look
// off the CSS outside the block and the suggestion head's DOM are the same as on the base commit; nothing is ticked or
// attached by itself either way (CTX-03).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'f31e58a9';
const css = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-COMPOSER-BEGIN */', END = '/* EGD-DESIGN-V9-COMPOSER-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END), lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const plain = rules.filter(rule => !rule.media.length);
const decl = rule => Object.fromEntries(rule.declarations);
// Merge int/n: other lanes change the same two files, so the byte comparisons with the base read this lane's own commit (git show), not the merged tree.
const LANE_COMMIT = '9221fab7';
const baseFile = (rel, commit = BASE_COMMIT) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const HIDE = ':root.egd-design-virtual .egd-chat-card:not(:hover) .egd-context-suggest[data-collapsed="true"]:not(:focus-within) :is(.egd-context-suggest-board, .egd-context-suggest-close)';
const ATTACH = ':root.egd-design-virtual .egd-codex-footer .egd-chat-input-tray > button[data-testid="chat-attach-open"]:not(:hover, :focus-visible, :active)';
const PROJECT = ':root.egd-design-virtual .egd-codex-footer .egd-chat-input-chip:is([data-testid="chat-project-origin"], .egd-chat-project-target:is([data-source="none"], [data-source="board"], [data-source="room"], [data-source="loading"], [data-source="saving"]):not(:has(.egd-chat-project-remove)))';

test('V9 composer is one marked block after v8 inside the look, scoped to the root class, paint only', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(V8_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.ok(rules.length >= 5);
  for (const rule of rules) for (const selector of rule.selectors) assert.ok(selector.startsWith(':root.egd-design-virtual'), selector);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.doesNotMatch(noComments, /!important/);
  // Size and hit area stay: nothing is taken out of layout, resized, made unclickable or reworded.
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|pointer-events|content|font-size|padding[\w-]*|margin[\w-]*|(?:min-|max-)?(?:width|height)|border-width|border|flex[\w-]*)\s*:/);
  const props = new Set(rules.flatMap(rule => rule.declarations.map(([name]) => name)));
  assert.deepEqual([...props].sort(), ['background', 'border-color', 'font-weight', 'opacity', 'transition']);
  assert.doesNotMatch(css.slice(0, lookBegin), /EGD-DESIGN-V9-COMPOSER/);
});

test('the folded suggestion row rests without its Board words and close button; pointing at the card or focus in the row draws them', () => {
  const hide = plain.filter(rule => 'opacity' in decl(rule));
  assert.equal(hide.length, 1, 'one rule holds things back');
  assert.deepEqual(hide[0].selectors, [HIDE]);
  assert.deepEqual(decl(hide[0]), { opacity: '0' });
  // The rule cannot match a pointed-at card, a row holding keyboard focus (the hidden close button itself included), or an open row.
  assert.match(HIDE, /\.egd-chat-card:not\(:hover\)/);
  assert.match(HIDE, /\[data-collapsed="true"\]:not\(:focus-within\)/);
  for (const rule of rules) for (const selector of rule.selectors) {
    if ('opacity' in decl(rule)) assert.doesNotMatch(selector, /egd-context-suggest-(?:title|count|toggle|row|check|add|all|never|body|list)\b/, 'the fact, the toggle and the rows are never held back');
    if ('opacity' in decl(rule) && decl(rule).opacity === '0') assert.match(selector, /\[data-collapsed="true"\]/, 'an open row hides nothing');
  }
  const media = rules.filter(rule => rule.media.length && 'opacity' in decl(rule));
  assert.equal(media.length, 1);
  assert.deepEqual([media[0].selectors, decl(media[0])], [[HIDE], { opacity: '1' }]);
  for (const query of ['hover: none', 'prefers-contrast: more', 'forced-colors: active']) assert.ok(media[0].media.join(' ').includes(query), query);
  // The surface writes the hooks the rule reads: data-collapsed on the section, the two classes in the head.
  assert.match(js, /data: \{ testid: 'chat-context-suggest', threadId: thread\.id, collapsed: String\(collapsed\) \}/);
  assert.match(js, /class: 'egd-context-suggest-board', data: \{ testid: 'chat-context-suggest-board' \}/);
  assert.match(js, /class: 'egd-context-suggest-close'/);
});

test("'attach' and the run project are words, not pills; a run project that needs the person keeps its pill", () => {
  const attach = plain.find(rule => rule.selectors.includes(ATTACH));
  const project = plain.find(rule => rule.selectors.includes(PROJECT));
  assert.deepEqual(decl(attach), { 'border-color': 'transparent', background: 'transparent' });
  assert.deepEqual(decl(project), { 'border-color': 'transparent', background: 'transparent' });
  assert.deepEqual(attach.selectors, [ATTACH]);
  assert.deepEqual(project.selectors, [PROJECT]);
  // Blocked or person-chosen states are not in the quiet list: 'request' (also an invalid choice), 'unavailable', 'error'.
  for (const loud of ['request', 'unavailable', 'error']) assert.ok(!noComments.includes(`[data-source="${loud}"]`), loud);
  assert.match(PROJECT, /:not\(:has\(\.egd-chat-project-remove\)\)/);
  // The surface still writes those sources on the chip, so the pill of lane A1 stays for them.
  assert.match(js, /class: 'egd-chat-input-chip egd-chat-project-target', data: \{ testid: 'chat-project-target', source \}/);
  assert.match(js, /\['error', 'unavailable'\]\.includes\(source\) \? '기본값 확인 필요'/);
  // Every rule that removes a face is one of the two above (plain) or gives the edge back (more contrast).
  const faces = rules.filter(rule => 'background' in decl(rule) || 'border-color' in decl(rule));
  assert.equal(faces.length, 4);
  for (const rule of faces.filter(rule => rule.media.length)) {
    assert.deepEqual(decl(rule), { 'border-color': 'var(--egd-outline)' });
    assert.match(rule.media.join(' '), /prefers-contrast: more/);
  }
  // The earlier pill rules it covers come before it and weigh less.
  for (const earlier of [':root.egd-design-virtual .egd-codex-footer .egd-chat-input-tray > button {', ':root.egd-design-virtual .egd-codex-footer .egd-chat-input-chip {']) {
    assert.ok(css.indexOf(earlier) > 0 && css.indexOf(earlier) < begin, earlier);
  }
});

// The suggestion head, built by the production function with a small element stub.
const fnSource = source => {
  const start = source.indexOf('  function buildContextSuggestions(thread, bridge) {');
  assert.ok(start > 0);
  return source.slice(start, source.indexOf('\n  }\n', start) + 5);
};
const node = (tag, props, children) => {
  const self = { tag, props: { ...props }, children: children.flat().filter(child => child !== null && child !== undefined && child !== false), checked: false, disabled: false, listeners: {},
    addEventListener(type, fn) { self.listeners[type] = fn; } };
  Object.defineProperty(self, 'textContent', { get: () => self._text ?? self.children.map(child => typeof child === 'string' ? child : child.textContent).join(''), set: value => { self._text = value; } });
  return self;
};
const el = (tag, props = {}, ...children) => node(tag, props, children);
const find = (root, cls) => { const out = []; (function walk(n) { if (typeof n === 'string') return; if (String(n.props.class || '').split(' ').includes(cls)) out.push(n); n.children.forEach(walk); })(root); return out; };
const shape = n => typeof n === 'string' ? n : { tag: n.tag, props: Object.fromEntries(Object.entries(n.props).filter(([, value]) => typeof value !== 'function')), text: n._text, children: n.children.map(shape) };
const rowsView = { rows: [{ ref: 'egd-file-card-2', mode: 'pick', label: '보고서.md', reasonText: '지금 Board에 있는 카드', picked: false }], pickedRefs: [], bulkRefs: ['egd-file-card-2'], boardText: '지금 Board · 물류 Board' };
const fakeChat = { chatThreadEngineId: () => 'codex', contextSuggestionRows: () => rowsView, CONTEXT_SUGGEST_TITLE: Chat.CONTEXT_SUGGEST_TITLE, contextSuggestRestTitle: Chat.contextSuggestRestTitle, CONTEXT_SUGGEST_UI_COPY: Chat.CONTEXT_SUGGEST_UI_COPY };
const render = (source, { watch, collapsed = true, calls = [] } = {}) => {
  const names = ['state', 'el', 'ChatState', 'document', 'contextCandidateLabel', 'contextBoardTitle', ...(watch === undefined ? [] : ['designVirtualWatch'])];
  const build = new Function(...names, `${fnSource(source)}\nreturn buildContextSuggestions;`)(
    { codex: { authStatus: { isLoggedIn: true } }, contextSuggest: { unsupportedUntil: 0, byThread: { room: { status: 'ready', resolution: {}, picked: [], collapsed } } } },
    el, fakeChat, { getElementById: id => ({ id }) }, () => '보고서.md', () => '물류 Board', ...(watch === undefined ? [] : [watch]));
  return build({ id: 'room', inputSources: [] }, { attachContextSuggestions: (...args) => calls.push(['attach', ...args]), setContextSuggestionPicked: (...args) => calls.push(['pick', ...args]),
    toggleContextSuggestions: (...args) => calls.push(['toggle', ...args]), dismissContextSuggestions: (...args) => calls.push(['dismiss', ...args]) });
};

test('look on: the head says one short fact; folding, closing and picking work as before and nothing is attached by itself', () => {
  assert.equal(Chat.contextSuggestRestTitle(1), '자료 1개 추천');
  assert.equal(Chat.contextSuggestRestTitle(3), '자료 3개 추천');
  assert.equal(Chat.CONTEXT_SUGGEST_TITLE, '이것도 붙일까요?');
  const calls = [];
  const folded = render(js, { watch: { isOn: () => true }, calls });
  const toggle = find(folded, 'egd-context-suggest-toggle')[0];
  assert.equal(toggle.textContent, '자료 1개 추천');
  assert.equal(toggle.children.length, 1, 'one chunk');
  assert.equal(find(folded, 'egd-context-suggest-count').length, 0);
  assert.equal(folded.props.data.collapsed, 'true');
  assert.equal(find(folded, 'egd-context-suggest-board')[0].textContent, '지금 Board · 물류 Board', 'the Board words stay in the DOM (drawn on hover)');
  assert.equal(find(folded, 'egd-context-suggest-close')[0].textContent, '닫기');
  assert.equal(find(folded, 'egd-context-suggest-row').length, 0);
  toggle.props.onclick(); find(folded, 'egd-context-suggest-close')[0].props.onclick();
  assert.deepEqual(calls, [['toggle', 'room'], ['dismiss', 'room']]);
  const open = render(js, { watch: { isOn: () => true }, collapsed: false, calls });
  assert.equal(open.props.data.collapsed, 'false');
  const check = find(open, 'egd-context-suggest-check')[0];
  assert.equal(check.checked, false, 'nothing is ticked by itself');
  assert.ok(!calls.some(call => call[0] === 'attach'), 'nothing is attached by drawing');
  check.checked = true; check.listeners.change();
  assert.deepEqual(calls.at(-1), ['pick', 'room', 'egd-file-card-2', true]);
  find(open, 'egd-context-suggest-add')[0].props.onclick();
  assert.deepEqual(calls.at(-1), ['attach', 'room', ['egd-file-card-2']]);
});

test('look off (or no watcher): the head is the question and the count, the same tree as on the base commit', () => {
  for (const watch of [undefined, null, { isOn: () => false }, {}, { isOn: () => { throw new Error('x'); } }]) {
    const toggle = find(render(js, { watch }), 'egd-context-suggest-toggle')[0];
    assert.deepEqual(toggle.children.map(child => [child.props.class, child.textContent]), [['egd-context-suggest-title', '이것도 붙일까요?'], ['egd-context-suggest-count', '1개']]);
  }
  const baseJs = baseFile('overlay/JS/eg-desk-surface.uc.js');
  if (baseJs !== null) {
    const normalizeD1Copy = value => typeof value === 'string'
      ? value
        .replaceAll('되돌릴 수 있어요', '되돌릴 수 있습니다')
        .replaceAll('고른 자료만 붙어요', '고른 자료만 붙습니다')
        .replaceAll('빼고 붙여요', '빼고 붙입니다')
        .replaceAll('로그인된 페이지·Browser는 빼고 붙입니다', '로그인된 페이지·브라우저는 빼고 붙입니다')
      : Array.isArray(value) ? value.map(normalizeD1Copy)
        : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeD1Copy(v)])) : value;
    for (const collapsed of [true, false]) {
      assert.deepEqual(shape(render(js, { watch: { isOn: () => false }, collapsed })), normalizeD1Copy(shape(render(baseJs, { collapsed }))), `collapsed ${collapsed}`);
    }
    // Outside the suggestion head nothing in the surface changed.
    const cut = source => source.replace(fnSource(source), '');
    const laneJs = baseFile('overlay/JS/eg-desk-surface.uc.js', LANE_COMMIT);
    if (laneJs !== null) assert.equal(cut(laneJs), cut(baseJs));
  }
  const baseCss = baseFile('overlay/CSS/eg-desk-surface.uc.css'), laneCss = baseFile('overlay/CSS/eg-desk-surface.uc.css', LANE_COMMIT);
  if (baseCss !== null && laneCss !== null) { const begin = laneCss.indexOf(BEGIN), end = laneCss.indexOf(END); assert.equal(laneCss.slice(0, begin - 1) + laneCss.slice(end + END.length + 1), baseCss, 'without the block the stylesheet is the base one'); }
});
