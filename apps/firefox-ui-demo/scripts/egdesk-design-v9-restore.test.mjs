// Round n canonical design, lane RESTORE (CRIT-n #13; philosophy P5, P7). Holds: (1) with the look on, the Board member
// check card shows a readable title (percent-encoding undone, host and path, cut short; a saved title wins) and one
// short line, and the original sentence and the full address stay reachable; (2) every new word is in one constant;
// (3) the action button is the node it was; (4) the CSS is one marked V9 block, last inside the look, scoped to the
// root class; (5) with the look off the card is built by the base commit's code path and yields the base nodes, and
// the stylesheet outside the block is the base one in the ranges this lane could touch.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as RestoreCard from '../overlay/resources/EGDeskRestoreCard.sys.mjs';

const { RESTORE_CARD_TEXT: TEXT, RESTORE_CARD_REASONS: REASONS, RESTORE_CARD_TITLE_MAX: MAX, readableAddress, readablePath, restoreCardTitle, restoreCardView, restoreCardReasonKey, decodeForDisplay } = RestoreCard;
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'b16780b5';
const read = rel => undo180(readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n'));
const css = read('overlay/CSS/eg-desk-surface.uc.css'), js = read('overlay/JS/eg-desk-surface.uc.js'), moduleSrc = read('overlay/resources/EGDeskRestoreCard.sys.mjs');
const baseFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-RESTORE-BEGIN */', END = '/* EGD-DESIGN-V9-RESTORE-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END), begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const WIKI = 'https://ko.wikipedia.org/wiki/%EA%B3%A0%EC%96%91%EC%9D%B4';
const IDENTITY = '저장된 분리 환경을 확인할 수 없어 기본 환경으로 열지 않았습니다.';

// The part of mountBoardMember that builds the check card, cut out of a source text and run with stand-ins.
const fragmentOf = src => {
  const start = src.indexOf('function mountBoardMember('), a = src.indexOf('    if (!view) {\n', start), b = src.indexOf('view._savedBoardMember = record;', a);
  assert.ok(start > 0 && a > start && b > a, 'the check card code is where it was');
  return src.slice(a, b);
};
const fakeEl = (tag, props = {}, ...children) => {
  const attrs = {};
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; attrs[k] = typeof v === 'function' ? '[function]' : v; }
  return { tag, attrs, children: children.filter(c => c != null) };
};
const build = (src, record, reason, extra = {}) => {
  const ctx = { record, reason0: reason, el: fakeEl, options: {}, member: { sourceId: 'saved-1' }, projection: {}, allocateRestoredEntityId: () => 'egd-restored-1', ...extra };
  // eslint-disable-next-line no-new-func
  return new Function('ctx', `with (ctx) { let view = null; let reason = reason0;\n${fragmentOf(src)}\n} return view; }`)(ctx);
};
const on = { designVirtualWatch: { isOn: () => true }, RestoreCard };
const browserRecord = (uri, more = {}) => ({ type: 'browser', sourceRef: { uri, browserIdentityRequired: true }, runtimeState: { uri }, ...more });
const textOf = node => node.children.filter(c => typeof c === 'string').join('');

test('an encoded address reads as host and path', () => {
  assert.deepEqual(readableAddress(WIKI), { short: 'ko.wikipedia.org/wiki/고양이', full: 'ko.wikipedia.org/wiki/고양이' });
  assert.equal(restoreCardTitle(browserRecord(WIKI)).title, 'ko.wikipedia.org/wiki/고양이');
  assert.doesNotMatch(restoreCardTitle(browserRecord(WIKI)).title, /%[0-9A-F]{2}|https?:/i);
  // Query and fragment leave the title and stay in the full form; a trailing slash and a bare "/" go.
  assert.deepEqual(readableAddress('https://duckduckgo.com/?q=%EA%B3%A0%EC%96%91%EC%9D%B4&ia=web#top'), { short: 'duckduckgo.com', full: 'duckduckgo.com/?q=고양이&ia=web#top' });
  assert.equal(readableAddress('https://Example.com/docs/guide/').short, 'example.com/docs/guide');
  assert.equal(readableAddress('https://example.com/a%20b.pdf').short, 'example.com/a b.pdf');
  // The sign-in part of an address is never shown.
  assert.deepEqual(readableAddress('https://user:secret@example.com/x'), { short: 'example.com/x', full: 'example.com/x' });
  // http keeps its scheme where the whole address is read; other schemes keep it in the title too.
  assert.deepEqual(readableAddress('http://127.0.0.1:8080/a'), { short: '127.0.0.1:8080/a', full: 'http://127.0.0.1:8080/a' });
  assert.equal(readableAddress('ftp://files.example.com/pub').short, 'ftp://files.example.com/pub');
  assert.equal(readableAddress('about:blank').short, 'about:blank');
  assert.deepEqual(readableAddress(''), { short: '', full: '' });
  assert.deepEqual(readableAddress(null), { short: '', full: '' });
});

test('decoding never lets a hidden or reserved character out, and never throws', () => {
  assert.equal(decodeForDisplay('/a%2Fb%3Fc%23d'), '/a%2Fb%3Fc%23d', 'reserved characters stay encoded');
  assert.equal(decodeForDisplay('/x%E2%80%AEgpj.exe'), '/x%E2%80%AEgpj.exe', 'a bidi override stays encoded');
  assert.equal(decodeForDisplay('/x%E2%80%8By'), '/x%E2%80%8By', 'a zero-width space stays encoded');
  assert.equal(decodeForDisplay('/a%0Ab'), '/a%0Ab', 'a line break stays encoded');
  assert.equal(decodeForDisplay('/100%/%EA%B3%A0'), '/100%/고', 'a broken sequence keeps its own segment only');
  assert.equal(decodeForDisplay('/%E0%A4%A'), '/%E0%A4%A');
  assert.equal(decodeForDisplay(undefined), '');
  assert.equal(readableAddress('https://example.com/x%E2%80%AEgpj.exe').short, 'example.com/x%E2%80%AEgpj.exe');
});

test('titles are cut short, and a saved title wins over the address', () => {
  const long = `https://example.com/${'%EA%B0%80'.repeat(80)}`;
  const { short, full } = readableAddress(long);
  assert.equal(Array.from(short).length, MAX);
  assert.ok(short.startsWith('example.com/가') && short.endsWith('…'));
  assert.equal(full, `example.com/${'가'.repeat(80)}`, 'the full form is not cut');
  assert.deepEqual(restoreCardTitle(browserRecord(WIKI, { runtimeState: { uri: WIKI, title: '  고양이 - 위키백과  ' } })), { title: '고양이 - 위키백과', full: 'ko.wikipedia.org/wiki/고양이' });
  assert.equal(restoreCardTitle({ type: 'browser', title: '저장된 제목', sourceRef: { uri: WIKI } }).title, '저장된 제목');
  // A saved title that is only the address is read as an address.
  assert.equal(restoreCardTitle(browserRecord(WIKI, { runtimeState: { uri: WIKI, title: WIKI } })).title, 'ko.wikipedia.org/wiki/고양이');
  // Files: the name; the whole path is the full form.
  assert.deepEqual(restoreCardTitle({ type: 'file', sourceRef: { path: '/Users/a/Documents/회의록 12월.md' } }), { title: '회의록 12월.md', full: '/Users/a/Documents/회의록 12월.md' });
  assert.deepEqual(readablePath('C:\\work\\a.txt'), { short: 'a.txt', full: 'C:\\work\\a.txt' });
  assert.deepEqual(restoreCardTitle(browserRecord('file:///Users/a/%EB%B3%B4%EA%B3%A0%EC%84%9C.pdf')), { title: '보고서.pdf', full: '/Users/a/보고서.pdf' });
  // Nothing saved: what the card showed before (the type), then the one fallback word.
  assert.deepEqual(restoreCardTitle({ type: 'terminal' }), { title: '터미널', full: '' });
  assert.deepEqual(restoreCardTitle({}), { title: TEXT.untitled, full: '' });
  assert.deepEqual(restoreCardTitle(null), { title: TEXT.untitled, full: '' });
});

test('every sentence the surface gives the card has a short line; an unknown one reads as the general line and keeps its original', () => {
  for (const [sentence, key] of Object.entries(REASONS)) {
    assert.ok(Object.hasOwn(TEXT, key), key);
    assert.ok(js.includes(`'${sentence}'`), `the surface still writes: ${sentence}`);
  }
  // The sentences of the code that mounts a Board member (the try block and its two defaults) are all listed.
  const start = js.indexOf('function mountBoardMember('), mount = js.slice(start, js.indexOf('view._savedBoardMember = record;', start));
  const written = [...mount.matchAll(/(?:throw new Error\(|reason = )'([^']+)'/g)].map(m => m[1]);
  assert.equal(written.length, 4);
  for (const sentence of written) assert.ok(Object.hasOwn(REASONS, sentence), sentence);
  assert.ok(mount.includes('RestoreCard?.TERMINAL_RESTORE_REASON'));
  assert.ok(Object.hasOwn(REASONS, RestoreCard.TERMINAL_RESTORE_REASON));
  assert.equal(restoreCardReasonKey(IDENTITY), 'identityMissing');
  assert.equal(restoreCardReasonKey('NS_ERROR_FAILURE: Component returned failure code'), 'failed');
  assert.equal(restoreCardReasonKey(undefined), 'failed');
  const view = restoreCardView(browserRecord(WIKI), 'NS_ERROR_FAILURE: Component returned failure code');
  assert.equal(view.line, TEXT.failed);
  assert.equal(view.detail, 'NS_ERROR_FAILURE: Component returned failure code');
  assert.deepEqual(view.detailLines, [`${TEXT.detailReason}: NS_ERROR_FAILURE: Component returned failure code`]);
  // The fact that no other environment was used instead stays in the line itself (no silent substitute).
  assert.match(TEXT.identityMissing, /대신 열지 않았습니다/);
  assert.match(TEXT.terminalEnded, /다시 실행하지 않습니다/);
});

test('new words live in one constant: short, one line each, no em dash, nothing Korean elsewhere in the module', () => {
  const allowed = new Set([...Object.values(TEXT), ...Object.keys(REASONS)]);
  const code = moduleSrc.split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  const korean = [...code.matchAll(/'([^'\n]*[가-힣][^'\n]*)'/g)].map(m => m[1]);
  assert.ok(korean.length >= Object.keys(TEXT).length);
  for (const words of korean) assert.ok(allowed.has(words), words);
  for (const [key, words] of Object.entries(TEXT)) {
    assert.ok(words && !/[\n\u2014]/.test(words), key);
    assert.ok(Array.from(words).length <= 44, `${key} is one short line`);
    assert.doesNotMatch(words, /PTY|JSON|URL|browserIdentity/, `${key} is in a person's words`);
  }
  assert.ok(Object.isFrozen(TEXT) && Object.isFrozen(REASONS));
  // The surface adds no words of its own for this lane: the check card code holds the same Korean literals as the base.
  const base = baseFile('overlay/JS/eg-desk-surface.uc.js');
  if (base === null) return;
  const literals = src => [...fragmentOf(src).matchAll(/'([^'\n]*[가-힣][^'\n]*)'/g)].map(m => m[1]);
  assert.deepEqual(
    literals(js),
    literals(base).map(s => s
      .replace('이전 PTY 연결은 확인되지 않았습니다.', '이전 터미널 연결은 확인되지 않았습니다.')
      .replace('Board 구성원 연결 확인', '보드 구성원 연결 확인')),
  );
  // System scope (rule 6): the module uses no timers, window or document.
  assert.doesNotMatch(code, /\b(setTimeout|clearTimeout|setInterval|fetch|window|document|ChromeUtils|Services)\b/);
});

test('look on: readable title, one short line, the original sentence and the address in the tooltips and the fold', () => {
  const record = browserRecord(WIKI);
  const view = build(js, record, IDENTITY, on);
  const [strong, line, button, details] = view.children;
  assert.deepEqual([strong.tag, line.tag, button.tag, details.tag], ['strong', 'p', 'button', 'details']);
  assert.equal(view.children.length, 4);
  assert.equal(textOf(strong), 'ko.wikipedia.org/wiki/고양이');
  assert.deepEqual(strong.attrs, {}, 'no tooltip when it would repeat the title');
  assert.equal(textOf(line), TEXT.identityMissing);
  assert.deepEqual(line.attrs, { title: IDENTITY });
  const [summary, why, pre] = details.children;
  assert.equal(details.children.length, 3);
  assert.equal(textOf(summary), '저장된 참조 보기');
  assert.deepEqual([why.tag, textOf(why)], ['p', `${TEXT.detailReason}: ${IDENTITY}`]);
  assert.equal(textOf(pre), JSON.stringify(record.sourceRef, null, 2), 'the saved reference is the one shown before');
  // A long address: cut in the title, whole in the tooltip and in the fold.
  const long = `https://example.com/${'%EA%B0%80'.repeat(80)}?q=1`;
  const cutView = build(js, browserRecord(long), IDENTITY, on);
  assert.equal(Array.from(textOf(cutView.children[0])).length, MAX);
  assert.equal(cutView.children[0].attrs.title, `example.com/${'가'.repeat(80)}?q=1`);
  assert.equal(textOf(cutView.children[3].children[1]), `${TEXT.detailAddress}: example.com/${'가'.repeat(80)}?q=1`);
  // Terminal placement card.
  const terminal = build(js, { type: 'terminal', runtimeState: {} }, '이 구성원은 연결 상태를 확인한 뒤 열 수 있습니다.', on);
  assert.equal(textOf(terminal.children[0]), '터미널');
  assert.equal(textOf(terminal.children[1]), TEXT.terminalEnded);
  assert.match(terminal.children[1].attrs.title, /이전 터미널 연결은 확인되지 않았습니다/);
  assert.equal(textOf(terminal.children[2]), '새 터미널 세션 열기');
  // The outer card keeps its id, class, role, name and test id.
  assert.deepEqual(view.attrs, { id: 'egd-restored-1', class: 'egd-canvas-card egd-board-missing', role: 'region', 'aria-label': '보드 구성원 연결 확인', data: { testid: 'board-missing-member' } });
});

test('the action button is the same node on and off: words, name, test id, handler', () => {
  for (const record of [browserRecord(WIKI), { type: 'terminal' }, { type: 'chat' }]) {
    const shown = build(js, record, IDENTITY, on).children[2], off = build(js, record, IDENTITY).children[2];
    assert.deepEqual(shown, off);
    assert.equal(shown.attrs.onclick, '[function]');
  }
  const retry = build(js, browserRecord(WIKI), IDENTITY, on).children[2];
  assert.deepEqual([textOf(retry), retry.attrs['aria-label'], retry.attrs.data.testid], ['다시 확인', '구성원 다시 확인', 'board-member-retry']);
  const base = baseFile('overlay/JS/eg-desk-surface.uc.js');
  if (base === null) return;
  const buttonCode = src => { const f = fragmentOf(src), a = f.indexOf("      el('button', {"), b = f.indexOf("      el('details', {}"); assert.ok(a > 0 && b > a); return f.slice(a, b); };
  assert.equal(buttonCode(js), buttonCode(base), 'the code of the button and its handler is the base code');
});

test('look off: the card is built by the old path and its nodes are the base nodes', () => {
  const offStates = [{}, { designVirtualWatch: null, RestoreCard }, { designVirtualWatch: { isOn: () => false }, RestoreCard }, { designVirtualWatch: {}, RestoreCard },
    { designVirtualWatch: { isOn: () => true }, RestoreCard: null }, { designVirtualWatch: { isOn: () => true } },
    { designVirtualWatch: { isOn: () => { throw new Error('x'); } }, RestoreCard }, { designVirtualWatch: { isOn: () => true }, RestoreCard: { restoreCardView() { throw new Error('x'); } } }];
  const records = [browserRecord(WIKI), browserRecord(WIKI, { runtimeState: { uri: WIKI, title: '고양이' } }), { type: 'file', sourceRef: { path: '/a/b.md' } }, { type: 'terminal' }, { type: 'chat' }, {}];
  const expected = (record, reason) => {
    const terminal = record.type === 'terminal';
    const shownReason = terminal ? RestoreCard.TERMINAL_RESTORE_REASON : reason;
    return [{ tag: 'strong', attrs: {}, children: [record.sourceRef?.path || record.sourceRef?.uri || record.type || '구성원'] }, { tag: 'p', attrs: {}, children: [shownReason] }];
  };
  const base = baseFile('overlay/JS/eg-desk-surface.uc.js');
  const normalizeBase = v => JSON.parse(
    JSON.stringify(v)
      .replaceAll('이전 PTY 연결은 확인되지 않았습니다.', '이전 터미널 연결은 확인되지 않았습니다.')
      .replaceAll('Board 구성원 연결 확인', '보드 구성원 연결 확인'),
  );
  for (const record of records) {
    for (const extra of offStates) {
      const view = build(js, record, IDENTITY, extra);
      assert.deepEqual(view.children.slice(0, 2), expected(record, IDENTITY));
      assert.equal(view.children[3].children.length, 2, 'the fold holds the summary and the saved reference only');
      if (base !== null) assert.deepEqual(view, normalizeBase(build(base, record, IDENTITY, extra)), 'same nodes as the base commit (with D2/D4 Option A copy)');
    }
  }
  assert.equal(build(js, browserRecord(WIKI), IDENTITY).children[0].children[0], WIKI, 'off keeps the saved address as it was');
});

test('look off: the script reaches the module in one guarded place, and outside this lane\'s lines the check card code is the base code', () => {
  assert.equal(js.split('RestoreCard.restoreCardView(').length, 2);
  assert.equal([...js.matchAll(/\bRestoreCard\./g)].length, 1);
  assert.ok(js.includes("if (typeof designVirtualWatch !== 'undefined' && designVirtualWatch?.isOn?.() === true && typeof RestoreCard !== 'undefined' && RestoreCard) plain = RestoreCard.restoreCardView(record, reason);"));
  assert.equal(js.split("ChromeUtils.importESModule('chrome://userchrome/content/EGDeskRestoreCard.sys.mjs')").length, 2);
  const base = baseFile('overlay/JS/eg-desk-surface.uc.js');
  if (base === null) return;
  // Undo the three edits (and Z-C5 D4-3 / Z-C5b D2-1, D2-4 Option A copy) by hand: what is left is the base fragment, byte for byte.
  const undone = fragmentOf(js)
    .replace("if (terminal) reason = (typeof RestoreCard !== 'undefined' && RestoreCard?.TERMINAL_RESTORE_REASON) || '저장된 터미널 배치입니다. 이전 터미널 연결은 확인되지 않았습니다. 새 세션을 직접 열 수 있으며 이전 명령은 재실행하지 않습니다.';",
      "if (terminal) reason = '저장된 터미널 배치입니다. 이전 PTY 연결은 확인되지 않았습니다. 새 세션을 직접 열 수 있으며 이전 명령은 재실행하지 않습니다.';")
    .replace("'aria-label': '보드 구성원 연결 확인'", "'aria-label': 'Board 구성원 연결 확인'")
    .replace("(typeof DockLayout !== 'undefined' && DockLayout?.CARD_KIND_LABELS?.[String(record.type || '').toLowerCase()]) || record.type", 'record.type')
    .replace(/      \/\/ Lane n-v9-restore[\s\S]*?      \} catch \{ plain = null; \}\n/, '')
    .replace("el('strong', plain ? { title: plain.titleHint || null } : {}, plain ? plain.title : record.sourceRef?.path", "el('strong', {}, record.sourceRef?.path")
    .replace("el('p', plain ? { title: plain.detail || null } : {}, plain ? plain.line : reason)", "el('p', {}, reason)")
    .replace("...(plain ? plain.detailLines.map(line => el('p', {}, line)) : []), ", '');
  assert.equal(undone, fragmentOf(base));
  // The rest of mountBoardMember (what decides that a card cannot be reopened) is the base code.
  // The chat member branch (round l L127, reworked in round p BOARDCHATREC) is pinned by egdesk-board-chat-restore.test.mjs, so it is cut out of both sides here.
  const head = src => { const a = src.indexOf('function mountBoardMember('); return src.slice(a, src.indexOf('    if (!view) {\n', a)).replace(/      \/\/ Round l \(L127[\s\S]*?view = spawnCodexChatCard\(\);\n      \}\n/, ''); };
  // The widget member branch is neither this lane's nor the base's: ef0b3c2c ("canvas-hardening ... multi-board isolation") moved the widget
  // restore out of mountBoardMemberOrWidget, which now only calls mountBoardMember, into mountBoardMember itself. It is taken out by its exact
  // text (asserted present once), so every other byte of the head must still be the base's, as it was before that commit.
  const WIDGET_BRANCH = "      else if (record.type === 'widget' && typeof spawnVisualWidgetCard === 'function') {\n        view = spawnVisualWidgetCard({ restore: true, record: record.runtimeState, geometry, id: member.viewId, quietReveal: true });\n      }\n";
  // Lane merge-connector (1ea2e442, from lane/connector f9bb4b79b): widget members also remap runtimeState cardIds via projection.idMap,
  // matching memo members. Assert exact text present once and restore to the base wording so every other byte stays pinned.
  const WIDGET_REMAP_NOW = "    // member.record remains the canonical saved record. Resolve its memo/widget\n    // references against the current mapping, including earlier collisions.\n    if ((record.type === 'memo' || record.type === 'widget') && projection.idMap) record.runtimeState = SurfaceState.remapMemberReferences(record.runtimeState, projection.idMap);";
  const WIDGET_REMAP_BASE = "    // member.record remains the canonical saved record. Resolve its memo\n    // references against the current mapping, including earlier collisions.\n    if (record.type === 'memo' && projection.idMap) record.runtimeState = SurfaceState.remapMemberReferences(record.runtimeState, projection.idMap);";
  // A web card gets its recent pages back, so 뒤로 and 앞으로 work after a restart (d206af5e4).
  const RECENT_PAGES = "          ...(runtime.recentPages ? { recentPages: runtime.recentPages } : {}),\n";
  const nowHead = head(js);
  assert.equal(nowHead.split(RECENT_PAGES).length, 2, 'one recent pages line');
  assert.equal(nowHead.split(WIDGET_BRANCH).length, 2, 'one widget branch, as ef0b3c2c wrote it');
  assert.equal(nowHead.split(WIDGET_REMAP_NOW).length, 2, 'one widget runtimeState remap, as 1ea2e442 wrote it');
  assert.equal(
    nowHead
      .replace(WIDGET_BRANCH, '')
      .replace(RECENT_PAGES, '')
      .replace(WIDGET_REMAP_NOW, WIDGET_REMAP_BASE)
      .replace("boardNotice('보드 구성원 ID가 충돌하여 안전하게 복원할 수 없습니다.');", "boardNotice('Board 구성원 ID가 충돌하여 안전하게 복원할 수 없습니다.');"),
    head(base),
  );
});

test('v9 restore is one marked block, last inside the look, scoped to the root class', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(V8_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  const between = css.slice(css.indexOf(V8_END) + V8_END.length, begin).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '');
  assert.equal(between.trim(), '', 'only other marked V9 blocks sit between v8 and this block');
  const after = css.slice(end + END.length, lookEnd).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '');
  assert.equal(after.trim(), '', 'only marked V9 blocks may follow, up to the end mark of the look');
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /EGD-DESIGN-V9-RESTORE/);
  const rules = readCssRules(block);
  assert.equal(rules.length, 5);
  for (const rule of rules) {
    assert.deepEqual(rule.media, []);
    for (const selector of rule.selectors) assert.ok(selector.startsWith(':root.egd-design-virtual .egd-board-missing > '), selector);
  }
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /!important|#[0-9a-f]{3,8}\b|rgba?\(|(?<![\w-])(?:display|visibility|content|opacity)\s*:/i);
  // The button keeps its paint, name and place in the Tab order; it only stops stretching across the card.
  const button = rules.find(rule => rule.selectors[0].endsWith('> button'));
  assert.deepEqual(Object.fromEntries(button.declarations), { 'align-self': 'flex-start' });
  // Inks are ones the look already holds to contrast on this card (design v3 A2).
  for (const [, ink] of noComments.matchAll(/(?<![\w-])color:\s*([^;]+);/g)) assert.equal(ink.trim(), 'var(--egd-on-surface-variant)');
});

test('look off: the stylesheet outside the block is the base one where this lane could reach', () => {
  assert.doesNotMatch(css.slice(0, lookBegin), /EGD-DESIGN-V9-RESTORE/);
  const baseCss = baseFile('overlay/CSS/eg-desk-surface.uc.css');
  if (baseCss === null) return;
  const without = css.slice(0, begin) + css.slice(end + END.length);
  // Before the look: every rule that names the check card is the base rule (other lanes may add rules of their own elsewhere).
  const named = src => readCssRules(src).filter(rule => /egd-board-missing/.test(rule.selectors.join(','))).map(rule => JSON.stringify(rule));
  assert.deepEqual(named(without), named(baseCss));
  assert.equal(named(css).length, named(baseCss).length + 5);
  // The look up to the end of v8 is the base look.
  assert.equal(css.slice(lookBegin, css.indexOf(V8_END)), baseCss.slice(baseCss.indexOf(LOOK_BEGIN), baseCss.indexOf(V8_END)));
  // Nothing outside the root class reads these elements in the block.
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, '').replace(/:root\.egd-design-virtual /g, ''), /egd-design-virtual/);
});
