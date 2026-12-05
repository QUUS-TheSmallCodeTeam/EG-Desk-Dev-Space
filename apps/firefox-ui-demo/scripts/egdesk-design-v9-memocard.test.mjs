// Round n canonical design, lane MEMOCARD (critique n #14; philosophy P5, P7). Holds: (1) the V9-MEMOCARD CSS block is one
// marked block, the last one before the end of the look, every selector under the root class and a memo card; (2) with
// the look on a waiting memo says "○○ 답 기다리는 중" in two parts (the name may be cut, the fact and the elapsed time are
// never cut or hidden), and "Chat에서 보기" / "기다리지 않기" and the three head buttons rest unseen, in place, until the card
// is pointed at, focused, maximised or tabbed into; (3) facts stay: a failed question, "다시 열기", an open 연결 menu, the
// receipt line, answers; (4) with the look off the helper returns the one string of the base and the stylesheet and the
// surface script outside the block / the helper and its two uses are the base bytes.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'b16780b5', LANE_COMMIT = 'e950ca28';
const css = undo180(readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8'));
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-MEMOCARD-BEGIN', END = '/* EGD-DESIGN-V9-MEMOCARD-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const decl = rule => Object.fromEntries(rule.declarations);
const ROOT = ':root.egd-design-virtual';
const REST = ':not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within)';
const ROW = '.egd-memo-ask-pending[data-testid="memo-ask-pending"]';
const ASK_REST = `${ROOT} .egd-memo-card${REST} ${ROW} > :is(button.egd-memo-ask-open, button.egd-memo-ask-cancel)`;
const HEAD_REST = `${ROOT} .egd-memo-card${REST} .egd-desk-window-actions :is(button.egd-memo-resolve:not([aria-pressed="true"]), button.egd-memo-links:not([aria-expanded="true"]), button.egd-memo-toggle)`;
const plain = rules.filter(rule => !rule.media.length);
const only = (list, selector) => { const hit = list.filter(rule => rule.selectors.length === 1 && rule.selectors[0] === selector); assert.equal(hit.length, 1, selector); return hit[0]; };
const baseFile = (rel, commit = BASE_COMMIT) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
};
// Other V9 lanes add their own marked blocks; compare with every V9 block taken out.
const noV9 = src => src.replace(/\n\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n/g, '');
const surfaceFunction = name => {
  const start = js.indexOf(`  function ${name}(`), endAt = js.indexOf('\n  }\n', start);
  assert.ok(start > 0 && endAt > start, name);
  return js.slice(start, endAt + 4);
};

test('V9-MEMOCARD is one marked block, the last before the end of the look, every selector under the root class and a memo card', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
  assert.ok(lookBegin > 0 && begin > css.indexOf(V8_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.split('EGD-DESIGN-V9-MEMOCARD').length - 1, 2, 'the name appears only in the two markers');
  // After the five V9 blocks of the base; a later lane may add its own marked block after this one, nothing else.
  for (const name of ['CHATHEAD', 'SECURE', 'STATUS', 'COMPOSER', 'CHIPS']) assert.ok(css.indexOf(`/* EGD-DESIGN-V9-${name}-END */`) > 0 && css.indexOf(`/* EGD-DESIGN-V9-${name}-END */`) < begin, `after ${name}`);
  assert.equal(noV9(css.slice(end + END.length, lookEnd)).trim(), '', 'only marked V9 blocks between the block and the end of the look');
  assert.ok(rules.length >= 9);
  for (const rule of rules) for (const selector of rule.selectors) {
    if (selector === ROOT) { for (const [name] of rule.declarations) assert.match(name, /^--egdv-v9-memo-/, 'the bare root rule only sets this lane\'s tokens'); continue; }
    assert.ok(selector.startsWith(`${ROOT} .egd-memo-card`) || selector.startsWith(`${ROOT}[data-egd-motion="reduce"] .egd-memo-card`), selector);
  }
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b(?!-)/i, 'no colour literal');
});

test('look on: the waiting row is quiet words; the name may be cut, the fact is never cut', () => {
  assert.deepEqual(decl(only(plain, `${ROOT} .egd-memo-card ${ROW}`)), { 'border-color': 'var(--egdv-v9-memo-pill)', background: 'transparent' });
  const who = decl(only(plain, `${ROOT} .egd-memo-card .egd-memo-ask-who`));
  assert.deepEqual(who, { flex: '0 1 auto', 'min-width': '0', 'max-width': 'var(--egdv-v9-memo-who)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' });
  assert.deepEqual(decl(only(plain, `${ROOT} .egd-memo-card .egd-memo-ask-fact`)), { flex: '0 0 auto', 'white-space': 'nowrap' });
  // The collapsed card's status word takes the same two parts only while it holds a fact part, and never when hidden.
  assert.deepEqual(decl(only(plain, `${ROOT} .egd-memo-card button.egd-memo-status:not([hidden]):has(> .egd-memo-ask-fact)`)), { display: 'inline-flex', 'align-items': 'baseline', gap: '0 .3em', 'white-space': 'nowrap' });
  const tokens = decl(only(plain, ROOT));
  assert.deepEqual(tokens, { '--egdv-v9-memo-rest': '0', '--egdv-v9-memo-pill': 'transparent', '--egdv-v9-memo-who': '9em' });
  // The ink of the row (the waiting colour of the base) is not changed.
  assert.doesNotMatch(noComments, /(?<![\w-])color\s*:/);
  assert.ok(css.slice(0, begin).includes('.egd-memo-ask-status { display: flex; flex-wrap: wrap; gap: 6px; color: var(--egd-warning-ink); font-size: 11.5px; }'));
});

test('look on: only the two row buttons and the three head buttons rest unseen; hover, focus, the active or maximised card show them', () => {
  const hide = plain.filter(rule => 'opacity' in decl(rule));
  assert.deepEqual(hide.map(rule => rule.selectors).flat().sort(), [ASK_REST, HEAD_REST].sort(), 'two rules hide, nothing else');
  for (const rule of hide) assert.deepEqual(decl(rule), { opacity: 'var(--egdv-v9-memo-rest)' });
  // The same waking conditions as the seventh pass.
  assert.ok(css.slice(0, begin).includes(`${ROOT} .egd-chat-card${REST} :is(button.egd-codex-engine-chip, .egd-proc-toolbar)`));
  // The surface draws these classes: the three head buttons of a memo card, the two buttons of a waiting row.
  for (const piece of ["class: 'egd-memo-resolve egd-desk-window-action'", "class: 'egd-memo-links egd-desk-window-action'", "class: 'egd-memo-toggle egd-desk-window-action'",
    "class: 'egd-memo-ask-open'", "class: 'egd-memo-ask-cancel'", "class: 'egd-memo-ask-pending', data: { testid: 'memo-ask-pending'"]) assert.ok(js.includes(piece), piece);
  assert.ok(js.includes("resolve.setAttribute('aria-pressed', String(memo.resolved))"), '"다시 열기" is aria-pressed=true: a fact, kept');
  // More contrast, forced colours, no hover: nothing rests unseen; the row keeps an edge under more contrast.
  const contrast = rules.filter(rule => rule.media.join(' ').includes('prefers-contrast: more'));
  assert.ok(contrast.length === 1 && contrast[0].media.join(' ').includes('forced-colors: active'));
  assert.deepEqual(decl(contrast[0]), { '--egdv-v9-memo-rest': '1', '--egdv-v9-memo-pill': 'var(--egd-note-line)' });
  const touch = rules.filter(rule => rule.media.join(' ').includes('hover: none'));
  assert.equal(touch.length, 1);
  assert.deepEqual(decl(touch[0]), { '--egdv-v9-memo-rest': '1' });
  const BUTTONS = ' .egd-memo-card :is(button.egd-memo-ask-open, button.egd-memo-ask-cancel, button.egd-memo-resolve, button.egd-memo-links, button.egd-memo-toggle)';
  assert.deepEqual(decl(only(plain, `${ROOT}[data-egd-motion="reduce"]${BUTTONS}`)), { transition: 'none' });
  assert.ok('transition' in decl(only(plain, `${ROOT}${BUTTONS}`)));
});

test('facts are never hidden: the fact words, the elapsed time, a failed question, the receipt, answers, the status word', () => {
  for (const rule of rules) {
    const hides = rule.declarations.some(([name]) => /^(?:opacity|visibility|clip|clip-path)$/.test(name)) || rule.declarations.some(([name, value]) => name === 'display' && value === 'none');
    if (!hides) continue;
    for (const selector of rule.selectors) {
      assert.doesNotMatch(selector, /egd-memo-ask-(?:fact|who|elapsed|failed|retry|dismiss|receipt|send)|egd-memo-(?:status|reply|thread|text|title|anchor|missing)/, selector);
      assert.match(selector, /> :is\(button\.egd-memo-ask-open, button\.egd-memo-ask-cancel\)$|\.egd-desk-window-actions :is\(button\.egd-memo-resolve:not\(\[aria-pressed="true"\]\), button\.egd-memo-links:not\(\[aria-expanded="true"\]\), button\.egd-memo-toggle\)$/);
    }
  }
  // The failed row carries the same class but another testid, so the quiet-row rule and the hiding rule miss it.
  assert.ok(js.includes("class: 'egd-memo-ask-pending egd-memo-ask-failed', role: 'status',\n        data: { testid: 'memo-ask-failed'"));
  assert.doesNotMatch(noComments, /memo-ask-failed|memo-ask-sending|memo-ask-notice|memo-ask-receipt/);
  // Nothing leaves the layout or the pointer; the Tab order stays.
  assert.doesNotMatch(noComments, /(?<![\w-])(?:visibility|pointer-events|content|order|position|padding[\w-]*|margin[\w-]*|(?:min-|max-)?height|font-size|tabindex)\s*:/);
  assert.doesNotMatch(noComments, /aria-hidden|inert/);
  assert.equal((noComments.match(/(?<![\w-])display\s*:/g) || []).length, 1, 'one display rule: the status word as a row');
});

// A small element: enough for the helper.
const el = (tag, props, ...children) => ({ tag, props, children, get textContent() { return children.map(c => typeof c === 'string' ? c : c.textContent).join(''); } });
const helper = (...watch) => new Function('el', ...(watch.length ? ['designVirtualWatch'] : []), `${surfaceFunction('memoWaitingWords')}\nreturn memoWaitingWords;`)(el, ...watch);

test('look off (or not known, or throwing): the helper returns the one base string', () => {
  const name = 'Conversational Coding Agent';
  for (const watch of [null, undefined, {}, { isOn: () => false }, { isOn: () => 'yes' }, { isOn() { throw new Error('x'); } }]) assert.deepEqual(helper(watch)(name), [`${name} 답 기다리는 중`]);
  assert.deepEqual(helper()(name), [`${name} 답 기다리는 중`], 'no watch in scope at all (a test harness)');
  const throwing = new Function('el', 'designVirtualWatch', `${surfaceFunction('memoWaitingWords')}\nreturn memoWaitingWords;`)(() => { throw new Error('no el'); }, { isOn: () => true });
  assert.deepEqual(throwing(name), [`${name} 답 기다리는 중`]);
});

test('look on: two parts with the same words; the full name is in the text and the title', () => {
  const name = 'Conversational Coding Agent';
  const parts = helper({ isOn: () => true })(name);
  assert.equal(parts.length, 3);
  assert.deepEqual([parts[0].tag, parts[0].props.class, parts[0].props.title, parts[0].textContent], ['span', 'egd-memo-ask-who', name, name]);
  assert.equal(parts[1], ' ');
  assert.deepEqual([parts[2].tag, parts[2].props.class, parts[2].textContent], ['span', 'egd-memo-ask-fact', '답 기다리는 중']);
  assert.equal(parts.map(part => typeof part === 'string' ? part : part.textContent).join(''), `${name} 답 기다리는 중`, 'the words read the same');
});

test('the surface uses the helper in the waiting row and in the status word, behind typeof; the status text is set first', () => {
  const render = surfaceFunction('renderMemoCard');
  assert.equal(js.split('memoWaitingWords(').length - 1, 3, 'the definition and two uses');
  assert.ok(render.includes("        ...(typeof memoWaitingWords === 'function' ? memoWaitingWords(pendingNames[index]) : [`${pendingNames[index]} 답 기다리는 중`]),\n"));
  const text = render.indexOf("      status.textContent = parts.join(' · ');\n"), swap = render.indexOf('      if (waiting.length > 1) status.replaceChildren(');
  assert.ok(text > 0 && swap > text, 'the base text is written first; the parts replace it only when the helper gave parts');
  assert.ok(render.indexOf('const pendingNames = ') < text, 'declared above (no TDZ)');
  // The status word, both ways, run on the real lines.
  const lines = render.slice(render.indexOf('      const parts = [];'), render.indexOf('      status.hidden = !parts.length;'));
  const run = (watch, replies, pendingNames) => {
    const status = { textContent: '', kids: null, replaceChildren(...kids) { this.kids = kids; } };
    new Function('status', 'memo', 'agentReplies', 'pending', 'pendingNames', 'el', 'designVirtualWatch', `${surfaceFunction('memoWaitingWords')}\n${lines}`)(status, { replies: Array(replies).fill({}) }, 0, pendingNames, pendingNames, el, watch);
    return status;
  };
  const off = run({ isOn: () => false }, 2, ['Rio']);
  assert.deepEqual([off.textContent, off.kids], ['답글 2 · Rio 답 기다리는 중', null]);
  const on = run({ isOn: () => true }, 2, ['Rio', 'Mina']);
  assert.equal(on.textContent, '답글 2 · Rio, Mina 답 기다리는 중');
  assert.equal(on.kids.map(kid => typeof kid === 'string' ? kid : kid.textContent).join(''), '답글 2 · Rio, Mina 답 기다리는 중');
  assert.equal(on.kids[1].props.class, 'egd-memo-ask-who');
  const bare = run({ isOn: () => true }, 0, ['Rio']);
  assert.equal(bare.kids.map(kid => typeof kid === 'string' ? kid : kid.textContent).join(''), 'Rio 답 기다리는 중');
  assert.equal(run({ isOn: () => true }, 2, []).kids, null, 'nobody waited for: the text as it is');
});

test('look off: bytes outside the block (stylesheet) and outside the helper and its two uses (surface script) are the base ones', t => {
  const baseCss = baseFile('overlay/CSS/eg-desk-surface.uc.css'), baseJs = baseFile('overlay/JS/eg-desk-surface.uc.js');
  if (baseCss === null || baseJs === null) return t.skip('base commit not reachable');
  const lookBegin = css.indexOf(LOOK_BEGIN);
  const stripFlags = src => src.replace(/\n?^[ \t]*\/\* EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) \*\/\n[\s\S]*?^[ \t]*\/\* EGD-FLAG-END \1 \*\/\n?/gm, '');
  assert.equal(stripFlags(css.slice(0, lookBegin)), stripFlags(baseCss.slice(0, baseCss.indexOf(LOOK_BEGIN))), 'before the look: the base bytes');
  assert.doesNotMatch(css.slice(0, lookBegin), /egd-memo-ask-who|egd-memo-ask-fact|egdv-v9-memo/);
  assert.equal(css.slice(lookBegin, css.indexOf(V8_END)), baseCss.slice(baseCss.indexOf(LOOK_BEGIN), baseCss.indexOf(V8_END)), 'inside the look up to the end of v8: the base bytes');
  assert.equal(noV9(css.slice(css.indexOf(V8_END))), noV9(baseCss.slice(baseCss.indexOf(V8_END))), 'after v8 only marked V9 blocks were added');
  for (const name of ['CHATHEAD', 'SECURE', 'STATUS', 'COMPOSER', 'CHIPS']) {
    const cut = src => src.slice(src.indexOf(`/* EGD-DESIGN-V9-${name}-BEGIN`), src.indexOf(`/* EGD-DESIGN-V9-${name}-END */`));
    assert.equal(cut(css), cut(baseCss), `the ${name} block is the base one`);
  }
  // The surface script: the helper (with its comment) and three changed or added statements; every other line is a base line, in order.
  // Merge int/n: other lanes change the surface script too, so this part reads this lane's own commit (git show), not the merged tree.
  const laneJs = baseFile('overlay/JS/eg-desk-surface.uc.js', LANE_COMMIT);
  if (laneJs === null) return t.skip('lane commit not reachable');
  const hStart = laneJs.indexOf('  // Lane n-v9-memocard: with the canonical look on,'), hEnd = laneJs.indexOf('  // Everything but the body textarea is rebuilt from the record.');
  assert.ok(hStart > 0 && hEnd > hStart);
  const rest = (laneJs.slice(0, hStart) + laneJs.slice(hEnd)).split('\n');
  const mine = rest.filter(line => line.includes('memoWaitingWords') || line.includes('waiting.length > 1'));
  assert.equal(mine.length, 3);
  const kept = rest.filter(line => !mine.includes(line));
  const baseLines = baseJs.split('\n').filter(line => line !== "        `${pendingNames[index]} 답 기다리는 중`,");
  assert.equal(baseJs.split('\n').length - baseLines.length, 1, 'one base line was replaced');
  assert.deepEqual(kept, baseLines);
});
