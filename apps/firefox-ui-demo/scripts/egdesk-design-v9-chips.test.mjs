// Round n canonical design, lane CHIPS (critique #10, philosophy P5). Holds: (1) the V9-CHIPS CSS block is one marked
// block after v8 inside the look, every selector under the root class; (2) with the look on the buttons under an answer
// are one line of quiet words (no pill face or edge), and the suggestions ("카드로 보기", "브리핑 요청") rest unseen under
// every answer but the last one, in place, until that answer is pointed at or holds the focus; (3) boxes, press areas
// and Tab order are not touched (no display/visibility/pointer-events/size rules); (4) with the look off the stylesheet
// outside the block and the surface script outside the one helper and its one call are byte-identical to the base, and
// the helper leaves the DOM alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'f31e58a9';
const css = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-CHIPS-BEGIN', END = '/* EGD-DESIGN-V9-CHIPS-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const decl = rule => Object.fromEntries(rule.declarations);
const ROOT = ':root.egd-design-virtual';
const ROW = ' .egd-codex-message-row-assistant .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid])';
const CHIP = `${ROOT}${ROW} > .egd-codex-result-chip`;
const OLD = `${ROOT} .egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant):not(:hover, :focus-within) .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid]) > :is(.egd-codex-result-chip-card, [data-testid="briefing-request"])`;
const plain = rules.filter(rule => !rule.media.length);
const only = (list, selector) => { const hit = list.filter(rule => rule.selectors.length === 1 && rule.selectors[0] === selector); assert.equal(hit.length, 1, selector); return hit[0]; };
const baseFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
};

test('V9-CHIPS is one marked block after v8, inside the look, every selector under the root class', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
  assert.ok(lookBegin > 0 && begin > css.indexOf(V8_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /EGD-DESIGN-V9-CHIPS/);
  assert.ok(rules.length >= 5);
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith(`${ROOT} `) || selector.startsWith(`${ROOT}[data-egd-motion="reduce"] `), selector);
    assert.ok(selector.includes('.egd-codex-message-row-assistant'), `only under an answer row: ${selector}`);
    assert.ok(selector.includes('.egd-codex-message-stack > .egd-codex-result-chips:not([data-testid])'), `only the answer's own chip row (not the place row): ${selector}`);
  }
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
});

test('look on: one line of quiet words, no pill face or edge; hover and keyboard focus give the tone back', () => {
  assert.deepEqual(decl(only(plain, `${ROOT}${ROW}`)), { 'flex-direction': 'row', 'align-items': 'center', gap: '2px 4px' });
  const rest = decl(only(plain, CHIP));
  // The pill rules are !important (the base chip recipe is), so these are too; the rule reader drops the flag.
  assert.equal(rest['border-color'], 'transparent');
  assert.equal(rest.background, 'transparent');
  assert.equal(rest.color, 'var(--egd-on-surface-variant)');
  assert.equal(rest['font-weight'], '500');
  for (const line of ['border-color: transparent !important;', 'background: transparent !important;', 'color: var(--egd-on-surface-variant) !important;', 'font-weight: 500 !important;', 'background: var(--egd-hover) !important;']) assert.ok(block.includes(line), line);
  const active = decl(only(plain, `${CHIP}:not(:disabled):is(:hover, :focus-visible)`));
  assert.deepEqual(active, { 'border-color': 'transparent', background: 'var(--egd-hover)', color: 'var(--egd-on-surface)' });
  // The pill these rules take away is the v3 one; it is still there for every other result chip.
  assert.ok(css.slice(0, begin).includes(':root.egd-design-virtual .egd-codex-result-chip {\n  border-color: var(--egdv-a1-edge) !important;\n  border-radius: var(--egdv-radius-pill) !important;\n  background: var(--egdv-a1-tone) !important;'));
});

test('look on: suggestions rest unseen only under an older answer; pointing at the answer or focus inside it shows them', () => {
  const hide = plain.filter(rule => 'opacity' in decl(rule));
  assert.equal(hide.length, 1, 'one rule hides');
  assert.deepEqual(hide[0].selectors, [OLD]);
  assert.deepEqual(decl(hide[0]), { opacity: '0' });
  // What the selector says, piece by piece.
  assert.ok(OLD.includes('.egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant)'), 'older = another answer row follows in the room; the last answer never matches');
  assert.ok(OLD.includes(':not(:hover, :focus-within)'), 'hover of the answer row or focus inside it lifts the rule');
  assert.ok(OLD.endsWith('> :is(.egd-codex-result-chip-card, [data-testid="briefing-request"])'), 'only the two suggestions; result links stay');
  assert.doesNotMatch(OLD, /chat-output|chip-file|chip-memo|briefing-open/);
  // The surface draws the answer rows as siblings in one list with these classes and ids.
  assert.ok(js.includes("'egd-codex-message-row',\n                  `egd-codex-message-row-${message.role || 'assistant'}`,"));
  assert.ok(!js.includes('egd-codex-result-chip-card'), 'making a card moved to the hand and the menu of the answer; the request for a briefing is the one suggestion left');
  assert.ok(js.includes("data: { testid: 'briefing-request', answerId: message.answerId || '', messageId: message.id || '' },"));
  // More contrast or forced colours: nothing rests unseen.
  const contrast = rules.filter(rule => rule.media.join(' ').includes('prefers-contrast: more'));
  assert.ok(contrast.every(rule => rule.media.join(' ').includes('forced-colors: active')));
  assert.deepEqual(decl(only(contrast, OLD)), { opacity: '1' });
  assert.deepEqual(decl(only(contrast, CHIP)), { color: 'var(--egd-on-surface)' });
  // Less motion: no fade.
  assert.deepEqual(decl(only(plain, `${ROOT}[data-egd-motion="reduce"]${ROW} > .egd-codex-result-chip`)), { transition: 'none' });
  assert.match(css.slice(0, begin), /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}\n\}/, 'the look already stills every egd- element under the system setting');
  assert.doesNotMatch(noComments, /--egdv-a1-/, 'lane A1 tokens stay in lane A1');
});

test('press area, place and Tab order stay: nothing is removed from layout or from the pointer', () => {
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|pointer-events|content|order|position|padding[\w-]*|margin[\w-]*|(?:min-|max-)?(?:width|height)|font-size|border(?:-width)?|tabindex)\s*:/);
  assert.doesNotMatch(noComments, /\[hidden\]|aria-hidden|inert/);
});

test('the quiet word holds 4.5:1 on the chat paper (the card paper) in both schemes', () => {
  assert.ok(css.includes('\n  --egd-chat-paper: var(--egd-surface-elevated);'), 'the chat paper is the card paper');
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(css, scheme);
    const ink = resolveColor('var(--egd-on-surface-variant)', props);
    for (const name of ['--egd-surface-elevated']) {
      const paper = resolveColor(`var(${name})`, props);
      assert.ok(ink && paper, `${scheme} ${name}: colours resolve`);
      const ratio = contrastRatio(ink, paper);
      assert.ok(ratio >= 4.5, `${scheme} ${name}: ${ratio.toFixed(2)}:1`);
    }
  }
});

// A small DOM: enough for insertBefore / appendChild with re-parenting.
function node(name) {
  const self = { name, children: [], parentNode: null,
    appendChild(child) { return self.insertBefore(child, null); },
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.children.splice(child.parentNode.children.indexOf(child), 1);
      const at = ref ? self.children.indexOf(ref) : -1;
      if (at < 0) self.children.push(child); else self.children.splice(at, 0, child);
      child.parentNode = self; return child;
    } };
  return self;
}
const shape = n => n.children.length ? `${n.name}(${n.children.map(shape).join(',')})` : n.name;
function helper(watch) {
  const start = js.indexOf('  function joinAnswerChipRow(messageStack, resultRow, button) {');
  const endAt = js.indexOf('\n  }\n', start);
  assert.ok(start > 0 && endAt > start);
  const el = (tag, props) => node(props.class === 'egd-codex-result-chips' ? 'row*' : tag);
  return new Function('el', 'designVirtualWatch', `${js.slice(start, endAt + 4)}\nreturn joinAnswerChipRow;`)(el, watch);
}
function stack(withRow) {
  const s = node('stack'), line = s.appendChild(node('line')), row = withRow ? s.appendChild(node('row')) : null;
  if (row) row.appendChild(node('card'));
  const place = s.appendChild(node('place')), briefing = s.appendChild(node('briefing')), meta = s.appendChild(node('meta'));
  return { s, line, row, place, briefing, meta };
}

test('look off (or not known, or throwing): the helper moves nothing', () => {
  for (const watch of [null, undefined, {}, { isOn: () => false }, { isOn: () => 'yes' }, { isOn() { throw new Error('x'); } }]) {
    const { s, row, briefing } = stack(true), before = shape(s);
    assert.equal(helper(watch)(s, row, briefing), row);
    assert.equal(shape(s), before);
    const bare = stack(false), bareBefore = shape(bare.s);
    assert.equal(helper(watch)(bare.s, null, bare.briefing), null);
    assert.equal(shape(bare.s), bareBefore);
  }
  const on = { isOn: () => true }, { s, row } = stack(true), before = shape(s);
  assert.equal(helper(on)(s, row, null), row, 'no briefing button: nothing to move');
  assert.equal(shape(s), before);
});

test('look on: the briefing button is the last button of the one row; a row is made at its place when there is none', () => {
  const on = { isOn: () => true };
  const a = stack(true);
  assert.equal(helper(on)(a.s, a.row, a.briefing), a.row);
  assert.equal(shape(a.s), 'stack(line,row(card,briefing),place,meta)');
  const b = stack(false);
  const made = helper(on)(b.s, null, b.briefing);
  assert.equal(made.name, 'row*');
  assert.equal(shape(b.s), 'stack(line,place,row*(briefing),meta)');
});

test('the surface calls the helper once, after the request button is placed, for either briefing button', () => {
  const call = "            if (typeof joinAnswerChipRow === 'function') joinAnswerChipRow(messageStack, resultRow, briefingControl || briefingRequest);";
  assert.equal(js.split('joinAnswerChipRow(messageStack, resultRow,').length - 1, 2, 'the definition and one call');
  const placed = js.indexOf('            if (briefingRequest) messageStack.insertBefore(briefingRequest, meta?.parentNode === messageStack ? meta : null);\n');
  assert.ok(placed > 0 && js.indexOf(call) > placed);
  assert.ok(js.indexOf('const briefingControl = BriefingState.validBriefing(message.briefing)') < js.indexOf(call), 'both names are declared above the call (no TDZ)');
  assert.ok(js.indexOf("const resultRow = resultChips || cardChip") < js.indexOf(call));
});

// Round n (Main): later lanes change the same files, so this off check reads the lane's own commit (static proof), not the moving tree.
const LANE_COMMIT = 'd7f152fa';
const laneFile = rel => { try { return execGitSyncCached(['show', `${LANE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
test('look off: bytes outside the block (stylesheet) and outside the helper and its call (surface script) are the base ones', t => {
  const baseCss = baseFile('overlay/CSS/eg-desk-surface.uc.css'), baseJs = baseFile('overlay/JS/eg-desk-surface.uc.js');
  const css = laneFile('overlay/CSS/eg-desk-surface.uc.css'), js = laneFile('overlay/JS/eg-desk-surface.uc.js');
  if (baseCss === null || baseJs === null || css === null || js === null) return t.skip('base or lane commit not in this checkout');
  // Other V9 lanes add their own marked blocks; compare with every V9 block taken out of both.
  const noV9 = src => src.replace(/\n\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n/g, '');
  const lookBegin = css.indexOf(LOOK_BEGIN);
  assert.equal(css.slice(0, lookBegin).includes('V9-CHIPS'), false);
  assert.equal(noV9(css.slice(css.indexOf(V8_END))), noV9(baseCss.slice(baseCss.indexOf(V8_END))), 'after v8 only V9 blocks were added');
  assert.equal(css.slice(lookBegin, css.indexOf(V8_END)).includes('V9-CHIPS'), false);
  const hStart = js.indexOf('  // Lane n-v9-chips: with the canonical look on, the briefing button'), hEnd = js.indexOf('  function buildCodexResultChips(message, thread, links) {');
  assert.ok(hStart > 0 && hEnd > hStart);
  const without = (js.slice(0, hStart) + js.slice(hEnd)).split('\n').filter(line => !line.includes('joinAnswerChipRow(messageStack, resultRow, briefingControl || briefingRequest)'));
  assert.equal(without.filter(line => line.includes('n-v9-chips') || line.includes('joinAnswerChipRow')).length, 0);
  const baseLines = new Set(baseJs.split('\n'));
  const tail = js.slice(hEnd), callAt = tail.indexOf("            if (typeof joinAnswerChipRow === 'function')");
  const from = tail.lastIndexOf('const resultChips = buildCodexResultChips(message, activeThread, parts.links);', callAt), to = tail.indexOf('const resend = buildCodexResendButton', callAt);
  assert.ok(from > 0 && to > callAt);
  const window = tail.slice(tail.lastIndexOf('\n', from) + 1, tail.lastIndexOf('\n', to));
  for (const line of window.split('\n')) if (!line.includes('joinAnswerChipRow')) assert.ok(baseLines.has(line), `base line kept: ${line.slice(0, 90)}`);
});
