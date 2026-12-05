// Round m design eighth pass (lane BADGE, plan #4 of NEXT_CONVERSATION_FIRST_PLAN). Holds: (1) the v8 CSS block is one
// marked block, the last one inside the look, scoped to the root class; (2) with the look on, the room list's engine
// badge loses its pill (no face, edge, radius, padding) and is one word in the existing secondary ink that holds
// 4.5:1; (3) with the look off nothing changed: the base badge rule and the badge's DOM (class, title with the
// engine's name, data-engine, label) are the same as on the base commit.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'c4fb9466';
const css = undo180(readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n'));
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V8-BEGIN', END = '/* EGD-DESIGN-V8-END */', V7_END = '/* EGD-DESIGN-V7-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const SELECTOR = ':root.egd-design-virtual .egd-codex-thread-meta-row .egd-codex-engine-badge';
const decl = rule => Object.fromEntries(rule.declarations);
const baseFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

test('v8 is one marked block, the last one inside the look, right after v7', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(V7_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.equal(css.slice(css.indexOf(V7_END) + V7_END.length, begin).trim(), '', 'right after v7');
  // Round n (Main): later canonical changes come as marked V9 blocks after v8 (`/* EGD-DESIGN-V9-NAME-BEGIN */ ... /* EGD-DESIGN-V9-NAME-END */`); nothing else follows v8.
  const after = css.slice(end + END.length, lookEnd).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '');
  assert.equal(after.trim(), '', 'only marked V9 blocks sit between v8 and the end of the look');
});

test('every v8 rule is scoped to the root class and only touches the room list badge', () => {
  assert.equal(rules.length, 2);
  for (const rule of rules) assert.deepEqual(rule.selectors, [SELECTOR]);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|opacity|font-size|pointer-events|content)\s*:/, 'the word is not hidden, shrunk or replaced');
  assert.doesNotMatch(noComments, /!important|--egdv-/);
});

test('look on: the pill is gone, the engine is one quiet word', () => {
  const rule = rules.find(r => !r.media.length);
  assert.deepEqual(decl(rule), {
    'min-height': '0', padding: '0', 'border-width': '0', 'border-radius': '0', 'border-color': 'transparent',
    background: 'transparent', 'box-shadow': 'none', color: 'var(--egd-on-surface-variant)', 'font-weight': '500',
  });
  // It comes after, and weighs the same as, the v7 head-tag rule that would otherwise give it a face under more contrast.
  const v7Tag = ':root.egd-design-virtual .egd-chat-card :is(.egd-codex-thread-kind-dm, .egd-codex-thread-kind-group, .egd-codex-session-badge, .egd-codex-engine-badge)';
  assert.ok(css.indexOf(v7Tag) > 0 && css.indexOf(v7Tag) < begin);
  const contrast = rules.find(r => r.media.length);
  assert.match(contrast.media.join(' '), /prefers-contrast: more/);
  assert.match(contrast.media.join(' '), /forced-colors: active/);
  assert.deepEqual(decl(contrast), { color: 'var(--egd-on-surface)' });
});

test('the quiet word uses the existing secondary ink and holds 4.5:1 on the card paper in both schemes', () => {
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(css, scheme);
    const ink = resolveColor('var(--egd-on-surface-variant)', props), paper = resolveColor('var(--egd-surface-elevated)', props);
    assert.ok(ink && paper, `${scheme}: colours resolve`);
    const ratio = contrastRatio(ink, paper);
    assert.ok(ratio >= 4.5, `${scheme}: ${ratio.toFixed(2)}:1`);
  }
});

test('look off: the base badge rule is unchanged and nothing before the look knows v8', () => {
  const before = css.slice(0, lookBegin);
  assert.doesNotMatch(before, /EGD-DESIGN-V8|egd-design-virtual/);
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /EGD-DESIGN-V8/);
  const baseRule = /\n\.egd-codex-engine-badge \{\n  display: inline-flex;\n  align-items: center;\n  min-height: 16px;\n  padding: 0 6px;\n  border: 1px solid var\(--egd-outline\);\n  border-radius: 999px;\n  background: transparent;\n  color: var\(--egd-on-surface\);\n  font-size: 10px;\n  font-weight: 650;\n  line-height: 1;\n  white-space: nowrap;\n\}/;
  assert.match(before, baseRule);
  const baseCss = baseFile('overlay/CSS/eg-desk-surface.uc.css');
  if (baseCss !== null) {
    const baseBegin = baseCss.indexOf(LOOK_BEGIN);
    // 12-01 Main: other flagged lanes may add their own rules before the look; v8 leaves the base badge rules and the look before v8 untouched.
    const badgeRules = src => readCssRules(src).filter(rule => JSON.stringify(rule).includes('egd-codex-engine-badge')).map(rule => JSON.stringify(rule));
    assert.deepEqual(badgeRules(before), badgeRules(baseCss.slice(0, baseBegin)), 'the badge rules before the look are the base ones');
    assert.equal(css.slice(lookBegin, begin).replace(/\s+$/, ''), baseCss.slice(baseBegin, baseCss.indexOf(LOOK_END)).replace(/\s+$/, ''), 'the look before v8 is the base look');
  }
});

test('DOM unchanged, on and off: the badge keeps its class, the engine name in title, data-engine and the label', () => {
  assert.ok(js.includes("return el('span', { class: 'egd-codex-engine-badge', title: view.title, data: { engine: view.engineId } }, view.label);"));
  assert.ok(js.includes('showEngine ? renderEngineBadge(thread) : null,'));
  const baseJs = baseFile('overlay/JS/eg-desk-surface.uc.js');
  // 12-01 Main: compare only the badge's own render function with the base (other lanes change the rest of the surface script).
  const badgeFn = src => { const s = src.replace(/\r\n/g, '\n'), i = s.indexOf('const renderEngineBadge = ('); if (i < 0) return null; const j = s.indexOf('view.label);', i); return j < 0 ? null : s.slice(i, j + 'view.label);'.length); };
  assert.ok(badgeFn(js), 'renderEngineBadge is present');
  if (baseJs !== null) assert.equal(badgeFn(js), badgeFn(baseJs), 'renderEngineBadge is the base function');
});
