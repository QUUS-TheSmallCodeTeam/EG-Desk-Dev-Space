// Round z+ Z-DESIGN-B1-CSS + Z-DESIGN-V2-CSS + Z-DESIGN-V3-CSS + Z-DESIGN-V4-CSS + Z-DESIGN-V5-CSS detail polish invariants:
// Verifies the ten V9 polish blocks (MEMOPOLISH, RAILCRAFT, SETTINGSUI, CHROMECRAFT,
// HUDCRAFT, ONTOLOGYCRAFT, SETTINGSPOLISH2, SURFACEDETAILS, ONTOLOGYDARK, ACTIVEPOLISH) inside EGD-DESIGN-VIRTUAL,
// all eight virtual-look invariants, WCAG contrast ratios in light and dark schemes,
// high-contrast twin rules, Headless Gecko computed styles, and zero off-path CSS mutations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compositeOver,
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const css = readFileSync(path.join(appDir, CSS_REL), 'utf8').replace(/\r\n/g, '\n');

const BASE_COMMIT = '86421b9888be2c124013fe458cab06245e2bcc51';
const V2_BASE_COMMIT = '847195b0b8343b9f407d7176e3571d393bca7921';
const V3_BASE_COMMIT = '5b1e08ab772e99528629d77701cf6dec32d69a88';
const V4_BASE_COMMIT = 'ca102a25265929ba15e0b6a06f6212550f9be121';
const V5_BASE_COMMIT = 'bb88709b5b07094f8796d6a7d5ccbdabc72ebf62';
const V6_BASE_COMMIT = '33d2b500';
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const PREV_END = '/* EGD-DESIGN-V9-V3DURCLEANUP-END */';
const REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const V1_BLOCK_NAMES = ['MEMOPOLISH', 'RAILCRAFT', 'SETTINGSUI', 'CHROMECRAFT'];
const V2_BLOCK_NAMES = ['HUDCRAFT', 'ONTOLOGYCRAFT', 'SETTINGSPOLISH2'];
const V3_BLOCK_NAMES = ['SURFACEDETAILS'];
const V4_BLOCK_NAMES = ['ONTOLOGYDARK'];
const V5_BLOCK_NAMES = ['ACTIVEPOLISH'];
const V6_BLOCK_NAMES = ['FOCUSCRAFT', 'CHATMARKDOWN', 'ONTOLOGYV2', 'LIVEQAFIX', 'WAVE3CRAFT', 'WAVE4CRAFT', 'WAVE5CRAFT', 'WAVE6HC', 'WAVE7CRAFT', 'WAVE8AUTH', 'WAVE9MENTION', 'SIDEDOCKFOCUS', 'ONTOV2AGENCY', 'VISUALBRIEF', 'PHASE3CRAFT', 'PHASE4CRAFT', 'PHASE5CRAFT', 'PHASE6CRAFT', 'PHASE8CRAFT', 'PHASE9CRAFT', 'PHASE10CRAFT', 'STUDIOCRAFT', 'WAVE2CRAFT', 'WAVE34CRAFT', 'EVEMESSYCRAFT'];
const EXTRA_STRIP_BLOCK_NAMES = ['P0FIXES', 'OVERLAYHYGIENE', 'KEYCAST', 'M5CRAFT', 'PASSC', 'CANVASTOOLS', 'DESKTAIL', 'RECCAM', 'CAMFOCUS', 'CHROMELAYER', 'RECBUTTON', 'DESKCODEWRAP', 'SCREENLABELS', 'CHROMEOVERLAYS', 'CHROMEBROWSER', 'SBPREF', 'N4FIX', 'RAILRESIZE', 'N3OPTD', 'N6CORNER', 'DESKWIDETABLE', 'BACKBARDIM', 'TOPCLAMP', 'ACTIVEBAR', 'PERFXLATE', 'CHROMESUBBAR', 'WIDGETC', 'FOCUSLABEL', 'CHROMEPILL', 'CHROMESUBBARB', 'CHROMEPILLLAYER', 'VISQAFIX', 'CARDEDGE']; // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), DESKWIDETABLE(레인 D5C) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), BACKBARDIM(레인 BACKBARDIM), TOPCLAMP(레인 TOPCLAMP) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), DESKWIDETABLE(레인 D5C), ACTIVEBAR(레인 ACTIVEBAR 결정 16번 대안 (나)), PERFXLATE(레인 PERFXLATE), CHROMESUBBAR(레인 P7CHROME-A), WIDGETC(레인 WIDGETC) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), DESKWIDETABLE(레인 D5C) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), BACKBARDIM(레인 BACKBARDIM), TOPCLAMP(레인 TOPCLAMP) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), DESKWIDETABLE(레인 D5C), ACTIVEBAR(레인 ACTIVEBAR 결정 16번 대안 (나)), PERFXLATE(레인 PERFXLATE), CHROMESUBBAR(레인 P7CHROME-A), FOCUSLABEL(레인 FOCUSLABEL), CHROMEPILL(레인 P7CHROME-D) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), DESKWIDETABLE(레인 D5C) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), BACKBARDIM(레인 BACKBARDIM), TOPCLAMP(레인 TOPCLAMP) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), DESKWIDETABLE(레인 D5C), ACTIVEBAR(레인 ACTIVEBAR 결정 16번 대안 (나)), PERFXLATE(레인 PERFXLATE), CHROMESUBBAR(레인 P7CHROME-A), WIDGETC(레인 WIDGETC) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), DESKWIDETABLE(레인 D5C) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), BACKBARDIM(레인 BACKBARDIM), TOPCLAMP(레인 TOPCLAMP) // 임시 이름: DESKTAIL·RECCAM·CHROMEBROWSER(라운드 20261215 CSS 위치 정리), CHROMEOVERLAYS(라운드 20261215), DESKCODEWRAP(레인 D5A), SBPREF(레인 SBPREF), N4FIX(레인 N4FIX), RAILRESIZE(레인 RAILRESIZE), N3OPTD(레인 N3OPT 안 D), N6CORNER(레인 N6CORNER), DESKWIDETABLE(레인 D5C), ACTIVEBAR(레인 ACTIVEBAR 결정 16번 대안 (나)), PERFXLATE(레인 PERFXLATE), CHROMESUBBAR(레인 P7CHROME-A), FOCUSLABEL(레인 FOCUSLABEL), CARDEDGE(레인 P7CHROME-C), CHROMEPILLLAYER(레인 P7CHROME-E)
// Round 20261222 (7a4c853fd) gave the look three weights. Four rules inside blocks the baselines already have changed with it: each is put back
// before the comparison, by its selector, so any other byte that differs in an older block still fails.
const WEIGHTS_20261222 = [
  [':root.egd-design-virtual[data-egd-multi-agent-conflict="1"] .egd-multi-agent-conflict > .egd-multi-agent-conflict-badge', 700],
  [':root.egd-design-virtual #egd-memory-evidence > header > strong', 650],
  [':root.egd-design-virtual #egd-memory-evidence section > h3', 650],
  [':root.egd-design-virtual #egd-agenda-switcher .egd-agenda-switch-filters > button.egd-agenda-switch-filter:is(.egd-agenda-switch-filter-active, [aria-pressed="true"]):hover', 700],
];
// 20261223: one selector of the base look is written another way. It means the same and weighs the same; the engine finds it by class instead of
// going through the cards one by one (a change of the chat list took 1.2 s on a Desk with 131 rooms). [as it is now, as the baselines have it]
const HAS_20261223 = [
  ':has(> .egd-chat-card-body .egd-codex-conversation-hud-head, > .egd-chat-card-body .egd-codex-thread-active-head)',
  ':has(> .egd-chat-card-body :is(.egd-codex-conversation-hud-head, .egd-codex-thread-active-head))',
];
const BLOCK_NAMES = [...V1_BLOCK_NAMES, ...V2_BLOCK_NAMES, ...V3_BLOCK_NAMES, ...V4_BLOCK_NAMES, ...V5_BLOCK_NAMES, ...V6_BLOCK_NAMES];
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
const CONTRAST_MEDIA = '(prefers-contrast: more), (forced-colors: active)';

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const norm = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const declMap = (rule) => Object.fromEntries(rule.declarations);

function splitSelectorListTopLevel(str) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const part = str.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function compareSpecificity(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function selectorSpecificity(selector) {
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;
  const s = selector.trim();
  while (i < s.length) {
    const ch = s[i];
    if (/\s|>|\+|~/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '[') {
      b += 1;
      const close = s.indexOf(']', i + 1);
      i = close >= 0 ? close + 1 : s.length;
      continue;
    }
    if (ch === '#') {
      a += 1;
      i += 1;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
      continue;
    }
    if (ch === '.') {
      b += 1;
      i += 1;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
      continue;
    }
    if (ch === ':') {
      const isPseudoEl = s[i + 1] === ':';
      i += isPseudoEl ? 2 : 1;
      const nameStart = i;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
      const name = s.slice(nameStart, i).toLowerCase();
      if (s[i] === '(') {
        let depth = 1;
        const argStart = i + 1;
        i += 1;
        while (i < s.length && depth > 0) {
          if (s[i] === '(') depth += 1;
          else if (s[i] === ')') depth -= 1;
          i += 1;
        }
        const arg = s.slice(argStart, i - 1);
        if (name === 'where') {
          // :where() always contributes (0, 0, 0)
        } else if (name === 'is' || name === 'not' || name === 'has') {
          let best = [0, 0, 0];
          for (const branch of splitSelectorListTopLevel(arg)) {
            const sp = selectorSpecificity(branch);
            if (compareSpecificity(sp, best) > 0) best = sp;
          }
          a += best[0];
          b += best[1];
          c += best[2];
        } else {
          b += 1;
        }
      } else if (isPseudoEl) {
        c += 1;
      } else {
        b += 1;
      }
      continue;
    }
    if (/[A-Za-z_-]/.test(ch)) {
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
      c += 1;
      continue;
    }
    i += 1;
  }
  return [a, b, c];
}

function extractV9Block(name) {
  const beginMark = `/* EGD-DESIGN-V9-${name}-BEGIN */`;
  const endMark = `/* EGD-DESIGN-V9-${name}-END */`;
  const start = css.indexOf(beginMark);
  const end = css.indexOf(endMark);
  assert.ok(start > 0 && end > start, `missing V9 block ${name}`);
  assert.equal(css.split(`EGD-DESIGN-V9-${name}-BEGIN`).length - 1, 1, `${name} BEGIN appears once`);
  assert.equal(css.split(`EGD-DESIGN-V9-${name}-END`).length - 1, 1, `${name} END appears once`);
  // BEGIN marker must sit alone on its line with no trailing description.
  const lineStart = css.lastIndexOf('\n', start) + 1;
  const lineEnd = css.indexOf('\n', start);
  assert.equal(css.slice(lineStart, lineEnd), beginMark, `${name} BEGIN marker sits cleanly on its own line`);
  return {
    name,
    beginMark,
    endMark,
    start,
    end: end + endMark.length,
    text: css.slice(start, end + endMark.length),
  };
}

function resolveVirtualProps(scheme) {
  const props = { ...readRootProperties(css, { scheme }) };
  const lookBegin = css.indexOf(LOOK_BEGIN);
  const lookEnd = css.lastIndexOf(LOOK_END);
  for (const rule of readCssRules(css.slice(lookBegin, lookEnd))) {
    if (rule.media.length === 0 && rule.selectors.length === 1 && rule.selectors[0] === ':root.egd-design-virtual') {
      for (const [k, v] of rule.declarations) {
        if (k.startsWith('--')) props[k] = v;
      }
    }
  }
  return props;
}

test('1. Ten V9 polish blocks sit in order between V3DURCLEANUP-END and REVEAL-BEGIN inside EGD-DESIGN-VIRTUAL', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN);
  const lookEnd = css.lastIndexOf(LOOK_END);
  const prevEnd = css.indexOf(PREV_END);
  const revealBegin = css.indexOf(REVEAL_BEGIN);

  assert.ok(lookBegin > 0 && prevEnd > lookBegin && revealBegin > prevEnd && lookEnd > revealBegin);
  assert.equal(css.slice(lookEnd + LOOK_END.length).trim(), '', 'nothing follows EGD-DESIGN-VIRTUAL-END');

  let cursor = prevEnd + PREV_END.length;
  for (const name of BLOCK_NAMES) {
    const b = extractV9Block(name);
    assert.ok(b.start > cursor, `${name} starts after previous boundary`);
    assert.ok(b.end < revealBegin, `${name} ends before REVEAL-BEGIN`);
    cursor = b.end;
  }

  const between = css.slice(prevEnd + PREV_END.length, revealBegin);
  const stripped = between.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim();
  assert.equal(stripped, '', 'only properly marked V9 blocks sit between V3DURCLEANUP-END and REVEAL-BEGIN');
});

test('2. All ten blocks obey the 8 virtual-look invariants, zero color literals, zero hygiene issues', () => {
  for (const name of BLOCK_NAMES) {
    const b = extractV9Block(name);
    const bare = stripComments(b.text);
    const rules = readCssRules(b.text);
    assert.ok(rules.length >= 5, `${name} defines expected rules (${rules.length})`);

    // Hygiene and forbidden literal checks
    assert.equal(/\u2014/.test(b.text), false, `${name} has zero em-dash`);
    assert.doesNotMatch(b.text, /\/Users\//, `${name} has zero personal home paths`);
    assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, `${name} has zero color literals`);
    assert.doesNotMatch(bare, /prefers-color-scheme|data-egd-theme/, `${name} has zero scheme selectors`);
    assert.doesNotMatch(bare, /!important/i, `${name} has zero !important`);
    assert.doesNotMatch(bare, /transition\s*:\s*all\b/i, `${name} has zero transition: all`);
    assert.doesNotMatch(bare, /prefers-reduced-motion\s*:\s*reduce/i, `${name} adds no reduced-motion media rule`);
    assert.doesNotMatch(bare, /prefers-reduced-transparency/i, `${name} adds no reduced-transparency media rule`);
    assert.doesNotMatch(bare, /backdrop-filter/i, `${name} adds no backdrop-filter`);
    assert.doesNotMatch(bare, /@keyframes\b/i, `${name} adds no keyframes`);

    // Custom property declarations must use --egdv- prefix only
    for (const m of bare.matchAll(/(--[a-z0-9-]+)\s*:/gi)) {
      assert.match(m[1], /^--egdv-/, `${name} custom property ${m[1]} must start with --egdv-`);
    }

    // Rule-level checks
    let hasContrastPair = false;
    for (const rule of rules) {
      if (rule.media.includes(CONTRAST_MEDIA)) hasContrastPair = true;
      for (const sel of rule.selectors) {
        assert.match(sel, SCOPED, `${name} unscoped selector: ${sel}`);
        assert.notEqual(norm(sel), ':root.egd-design-virtual .egd-canvas-card.egd-entity-active',
          `${name} must not add a standalone active-card selector`);
      }
      for (const [prop, rawVal] of rule.declarations) {
        const val = norm(rawVal);
        assert.notEqual(prop, 'filter', `${name} must not use filter property`);
        if (prop === 'outline' || prop === 'outline-width' || prop === 'outline-style') {
          assert.doesNotMatch(val, /^(?:none|0)\b/i, `${name} must not strip focus outlines`);
        }
        if (prop === 'opacity') {
          assert.doesNotMatch(val, /^0(?:\.0+)?$/, `${name} must not hide via opacity: 0 outside REVEAL`);
        }
        if (prop === 'visibility') {
          assert.notEqual(val, 'hidden', `${name} must not hide via visibility: hidden outside REVEAL`);
        }
        if (prop === 'font-size') {
          assert.doesNotMatch(val, /\d+\.\d+px/i, `${name} must not use half-pixel font-size: ${val}`);
          const pxMatch = /^(\d+)px$/i.exec(val);
          if (pxMatch) assert.ok(Number(pxMatch[1]) >= 10, `${name} font-size >= 10px: ${val}`);
        }
      }
    }
    assert.equal(hasContrastPair, true, `${name} includes a high-contrast / forced-colors media pair`);
  }
});

test('3. V9-MEMOPOLISH fixes reply timestamp clipping, ask-row overflow, disabled contrast, and paper-well rhythm', () => {
  const rules = readCssRules(extractV9Block('MEMOPOLISH').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const findByTail = (tail) => plain.find((r) => r.selectors.some((s) => s.endsWith(tail)));

  const detail = declMap(findByTail('.egd-memo-detail'));
  assert.equal(detail['min-width'], '0');
  assert.equal(detail['overflow-x'], 'hidden');
  assert.equal(detail['padding-bottom'], '6px');
  assert.equal(detail.gap, '8px');

  const replyHead = declMap(findByTail('.egd-memo-reply-head'));
  assert.equal(replyHead['min-width'], '0');
  assert.equal(replyHead.gap, '6px');

  const replyName = declMap(findByTail('.egd-memo-reply-name'));
  assert.equal(replyName.flex, '1 1 auto');
  assert.equal(replyName['min-width'], '0');
  assert.equal(replyName.overflow, 'hidden');
  assert.equal(replyName['text-overflow'], 'ellipsis');
  assert.equal(replyName['white-space'], 'nowrap');

  const replyTime = declMap(findByTail('.egd-memo-reply-time'));
  assert.equal(replyTime.flex, '0 0 auto');
  assert.equal(replyTime['white-space'], 'nowrap');
  assert.equal(replyTime['font-variant-numeric'], 'tabular-nums');

  const ask = declMap(findByTail('.egd-memo-ask'));
  assert.equal(ask['flex-wrap'], 'wrap');
  assert.equal(ask['min-width'], '0');

  const askAgent = declMap(findByTail('.egd-memo-ask-agent'));
  assert.equal(askAgent.flex, '1 1 104px');
  assert.equal(askAgent['min-width'], '0');
  assert.equal(askAgent['max-width'], '100%');

  const askQuestionRule = findByTail('.egd-memo-ask-question');
  const askQuestion = declMap(askQuestionRule);
  assert.equal(askQuestion.flex, '1 1 120px');
  assert.equal(askQuestion.width, '0');
  assert.equal(askQuestion['min-width'], '96px');
  assert.ok(askQuestionRule.selectors.some((s) => s.includes('#egd-canvas-layer') && compareSpecificity(selectorSpecificity(s), [1, 5, 0]) >= 0),
    'memo ask question includes #egd-canvas-layer selector with specificity >= (1, 5, 0) for EGDESK_ACCENT_ROLE_DISCIPLINE parity');

  const askSendRule = findByTail('button.egd-memo-ask-send');
  const askSend = declMap(askSendRule);
  assert.equal(askSend.flex, '0 1 auto');
  assert.equal(askSend['max-width'], '100%');
  assert.equal(askSend['text-overflow'], 'ellipsis');
  assert.ok(askSendRule.selectors.some((s) => s.includes('#egd-canvas-layer')),
    'memo ask send button includes #egd-canvas-layer selector');

  const askDisabledRule = findByTail('button.egd-memo-ask-send:disabled');
  const askDisabled = declMap(askDisabledRule);
  assert.equal(askDisabled.opacity, '1');
  assert.equal(askDisabled.background, 'var(--egdv-well)');
  assert.equal(askDisabled.color, 'var(--egd-on-surface-variant)');
  assert.equal(askDisabled.border, '1px solid var(--egdv-edge)');
  assert.ok(askDisabledRule.selectors.some((s) => s.includes('#egd-canvas-layer') && compareSpecificity(selectorSpecificity(s), [1, 5, 1]) >= 0),
    'disabled memo ask send button beats/ties EGDESK_ACCENT_ROLE_DISCIPLINE specificity (1, 5, 1)');

  const memoText = declMap(findByTail('.egd-memo-text:not(:focus-visible)'));
  assert.equal(memoText['border-color'], 'transparent');
  assert.match(memoText.background, /color-mix\(in srgb,/);

  assert.ok(findByTail('.egd-memo-thread'), 'memo thread spacing and boundary rule exists');
  assert.ok(findByTail('.egd-memo-reply-input'), 'memo reply input spacing rule exists');
});

test('4. V9-RAILCRAFT widens desktop rail to 84px, keeps 64px <=700px, and balances open-board status dots', () => {
  const rules = readCssRules(extractV9Block('RAILCRAFT').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const narrow = rules.filter((r) => r.media.includes('(max-width: 700px)'));

  const bag = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-preset-bag')));
  assert.equal(bag.width, '84px');
  assert.equal(bag.padding, '10px 6px');

  const chips = declMap(plain.find((r) => r.selectors.some((s) => s.includes(':is(.egd-bag-header, .egd-bag-chip, .egd-bag-chip.egd-bag-board)'))));
  assert.equal(chips.width, '70px');
  assert.equal(chips.padding, '6px 5px 5px');
  assert.equal(chips.gap, '4px');

  const openDot = declMap(plain.find((r) => r.selectors.some((s) => s.endsWith('.egd-bag-board[data-open="true"]::after'))));
  assert.equal(openDot.top, '6px');
  assert.equal(openDot.right, '11px');
  assert.equal(openDot.width, '5px');
  assert.equal(openDot.height, '5px');
  assert.equal(openDot.background, 'var(--egd-on-surface-variant)');

  const activeDot = declMap(plain.find((r) => r.selectors.some((s) => s.endsWith('.egd-bag-board.egd-bag-chip-active[data-open="true"]::after'))));
  assert.equal(activeDot.background, 'var(--egd-primary)');

  const narrowBag = declMap(narrow.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-preset-bag')));
  assert.equal(narrowBag.width, '64px');

  const narrowOpenDot = declMap(narrow.find((r) => r.selectors.some((s) => s.endsWith('.egd-bag-board[data-open="true"]::after'))));
  assert.equal(narrowOpenDot.right, '9px', 'narrow 54px rail restores 9px right offset for open-board dot');
});

test('5. V9-SETTINGSUI refines header/tabs/scroll-fade/sections/decision-modes/disabled-button/inline-feedback', () => {
  const rules = readCssRules(extractV9Block('SETTINGSUI').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.includes(CONTRAST_MEDIA));
  const findPlain = (tail) => plain.find((r) => r.selectors.some((s) => s.endsWith(tail)));

  assert.equal(declMap(findPlain('.egd-settings-header')).padding, '11px 18px 6px');
  assert.equal(declMap(findPlain('.egd-settings-tabs')).padding, '0 18px 10px');
  assert.equal(declMap(findPlain('.egd-settings-tab:not(.egd-settings-tab-active)'))['border-color'], 'transparent');
  assert.equal(declMap(findPlain('.egd-settings-shell')).position, 'relative');

  const fade = declMap(findPlain('.egd-settings-shell::after'));
  assert.equal(fade.height, '18px');
  assert.equal(fade['pointer-events'], 'none');
  assert.match(fade.background, /linear-gradient\(to top, var\(--egd-surface-elevated\), transparent\)/);

  const content = declMap(findPlain('.egd-settings-content'));
  assert.equal(content.padding, '16px 18px 34px');
  assert.equal(content['scroll-padding-bottom'], '24px');

  const sectionSep = declMap(findPlain('.egd-settings-section + .egd-settings-section'));
  assert.equal(sectionSep['padding-top'], '16px');
  assert.equal(sectionSep['border-top'], '1px solid var(--egdv-edge-soft)');

  const modes = declMap(findPlain('.egd-settings-decision-modes'));
  assert.equal(modes.padding, '2px');
  assert.equal(modes.background, 'var(--egdv-well)');
  const modeBtn = declMap(findPlain('.egd-settings-decision-mode'));
  assert.equal(modeBtn['min-height'], '26px');
  assert.equal(modeBtn.padding, '4px 12px');

  const disabledPrimary = declMap(findPlain('.egd-settings-btn-primary[disabled]'));
  assert.equal(disabledPrimary.opacity, '1');
  assert.equal(disabledPrimary.background, 'var(--egdv-well)');
  assert.equal(disabledPrimary.color, 'var(--egd-on-surface-variant)');

  const feedbackOk = declMap(findPlain('.egd-settings-inline-feedback-ok'));
  assert.equal(feedbackOk.background, 'var(--egd-success-bg)');
  assert.equal(feedbackOk.color, 'var(--egd-success-ink)');
  assert.ok(findPlain('.egd-settings-inline-feedback-info'), 'inline feedback info variant exists');

  // High contrast clears fade and restores tab borders
  assert.ok(contrast.some((r) => r.selectors.some((s) => s.endsWith('.egd-settings-tab:not(.egd-settings-tab-active)'))));
  assert.ok(contrast.some((r) => r.selectors.some((s) => s.endsWith('.egd-settings-shell::after')) && declMap(r).background === 'none'));
});

test('6. V9-CHROMECRAFT balances chat 1-line header, aligns 32px resource capsule, dock/zoom contrast, and 10px floor', () => {
  const rules = readCssRules(extractV9Block('CHROMECRAFT').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const findPlain = (pred) => plain.find((r) => r.selectors.some(pred));

  const chBase = declMap(findPlain((s) => s.includes('data-egd-chat-header-single-line="1"') && !s.includes('data-owned="none"') && !s.includes('.egd-codex-conversation-hud-title') && !s.includes('.egd-codex-conversation-hud-sub') && !s.includes('.egd-codex-conversation-hud-badges') && !s.includes('egd-codex-engine-chip')));
  assert.equal(chBase['--egdv-ch1-pad-start'], '74px');
  assert.equal(chBase['--egdv-ch1-pad-end'], '88px');

  const chUnowned = declMap(findPlain((s) => s.includes('data-owned="none"')));
  assert.equal(chUnowned['--egdv-ch1-pad-end'], '74px');

  const chTitle = declMap(findPlain((s) => s.endsWith('.egd-codex-conversation-hud-title')));
  assert.equal(chTitle.flex, '1 1 78px');
  assert.equal(chTitle['min-width'], '64px');

  const chSub = declMap(findPlain((s) => s.endsWith('.egd-codex-conversation-hud-sub')));
  assert.equal(chSub.flex, '0 1 auto');
  assert.equal(chSub['min-width'], '52px');

  const chChip = declMap(findPlain((s) => s.endsWith('button.egd-codex-engine-chip')));
  assert.equal(chChip.flex, '0 1 auto');
  assert.equal(chChip['max-width'], '112px');

  const gadget = declMap(findPlain((s) => s.endsWith('#egd-desk-rail .egd-resource-gadget')));
  assert.equal(gadget.height, '32px');
  assert.equal(gadget.padding, '2px 5px');
  assert.equal(gadget.gap, '4px');

  const resBtn = declMap(findPlain((s) => s.endsWith('.egd-resource-button')));
  assert.equal(resBtn.width, '24px');
  assert.equal(resBtn.height, '26px');

  const resRing = declMap(findPlain((s) => s.endsWith('.egd-resource-ring')));
  assert.equal(resRing.width, '18px');
  assert.equal(resRing.height, '18px');

  const resRingAfter = declMap(findPlain((s) => s.endsWith('.egd-resource-ring::after')));
  assert.equal(resRingAfter.inset, '2.5px');

  const resDisk = declMap(findPlain((s) => s.endsWith('.egd-resource-disk.egd-resource-unmeasured')));
  assert.equal(resDisk.width, '18px');
  assert.equal(resDisk.height, '14px');

  const resNet = declMap(findPlain((s) => s.endsWith('.egd-resource-network')));
  assert.equal(resNet.width, '18px');
  assert.equal(resNet.height, '18px');

  const disabledDockZoom = findPlain((s) => s.includes('.egd-dock-btn[aria-disabled="true"]'));
  assert.equal(declMap(disabledDockZoom).opacity, '0.65');
  assert.ok(disabledDockZoom.selectors.every((s) => s.includes(':not(:focus-visible)')),
    'disabled dock/zoom opacity rule preserves full visibility on keyboard focus');

  // High-contrast twin rule must have specificity >= every normal disabled dock/zoom selector (incl. hover/active)
  const contrastRules = rules.filter((r) => r.media.includes(CONTRAST_MEDIA));
  const contrastDockZoom = contrastRules.find((r) => r.selectors.some((s) => s.includes('.egd-dock-btn[aria-disabled="true"]')));
  assert.ok(contrastDockZoom, 'high-contrast disabled dock/zoom twin rule exists');
  assert.equal(declMap(contrastDockZoom).opacity, '1');
  assert.ok(rules.indexOf(contrastDockZoom) > rules.indexOf(disabledDockZoom),
    'high-contrast disabled dock/zoom twin rule appears after normal rule');

  const maxSpec = (sels) => sels.map(selectorSpecificity).reduce((best, cur) => (compareSpecificity(cur, best) > 0 ? cur : best), [0, 0, 0]);
  const normalDockSpec = maxSpec(disabledDockZoom.selectors.filter((s) => s.includes('#egd-dock')));
  const normalZoomSpec = maxSpec(disabledDockZoom.selectors.filter((s) => s.includes('#egd-zoom-indicator')));
  const hcDockBaseSpec = maxSpec(contrastDockZoom.selectors.filter((s) => s.includes('#egd-dock') && !s.includes(':hover') && !s.includes(':active')));
  const hcDockHoverSpec = maxSpec(contrastDockZoom.selectors.filter((s) => s.includes('#egd-dock')));
  const hcZoomSpec = maxSpec(contrastDockZoom.selectors.filter((s) => s.includes('#egd-zoom-indicator')));
  assert.ok(compareSpecificity(hcDockBaseSpec, normalDockSpec) >= 0,
    `high-contrast dock base specificity ${JSON.stringify(hcDockBaseSpec)} must be >= normal dock ${JSON.stringify(normalDockSpec)}`);
  assert.ok(compareSpecificity(hcDockHoverSpec, normalDockSpec) >= 0,
    `high-contrast dock hover/active specificity ${JSON.stringify(hcDockHoverSpec)} must be >= normal dock ${JSON.stringify(normalDockSpec)}`);
  assert.ok(compareSpecificity(hcZoomSpec, normalZoomSpec) >= 0,
    `high-contrast zoom specificity ${JSON.stringify(hcZoomSpec)} must be >= normal zoom ${JSON.stringify(normalZoomSpec)}`);

  const typeFloor = findPlain((s) => s.endsWith('.egd-codex-thread-menu-avatar'));
  assert.equal(declMap(typeFloor)['font-size'], 'var(--egd-text-2xs)');
  assert.ok(typeFloor.selectors.some((s) => s.includes('.egd-browser-agent-face')));

  const sendDisabled = declMap(findPlain((s) => s.endsWith('.egd-codex-send:disabled')));
  assert.equal(sendDisabled.opacity, '1');
  assert.equal(sendDisabled.background, 'var(--egdv-well)');
  assert.equal(sendDisabled.color, 'var(--egd-on-surface-variant)');
});

test('7. Computed WCAG contrast passes in both light and dark schemes (>= 4.5:1 text, >= 3.0:1 non-text)', () => {
  for (const scheme of ['light', 'dark']) {
    const props = resolveVirtualProps(scheme);
    const c = (expr) => {
      const resolved = resolveColor(expr, props);
      assert.ok(resolved, `${scheme} resolves ${expr}`);
      return resolved;
    };
    const paper = c('var(--egd-surface-elevated)');
    const windowAlt = c('var(--egd-window-alt)');
    const hover = c('var(--egd-hover)');
    const primary = c('var(--egd-primary)');
    const primaryContainer = c('var(--egd-primary-container)');
    const note = c('var(--egd-note)');
    const noteSoft = compositeOver(c('var(--egd-note-soft)'), paper);
    const warnInk = c('var(--egd-warning-ink)');
    const well = compositeOver(c('var(--egdv-well)'), paper);
    const muted = c('var(--egd-on-surface-variant)');
    const ink = c('var(--egd-on-surface)');
    const okBg = compositeOver(c('var(--egd-success-bg)'), paper);
    const okInk = c('var(--egd-success-ink)');
    const memoWell = compositeOver(c('color-mix(in srgb, var(--egd-surface-elevated) 36%, var(--egd-note))'), note);
    const disabledIconInk = c('color-mix(in srgb, var(--egd-on-surface) 35%, var(--egd-on-surface-variant))');
    const disabledIcon65 = compositeOver({ ...disabledIconInk, a: 0.65 }, paper);
    const linkHoverBg = compositeOver(c('color-mix(in srgb, var(--egd-primary) 8%, var(--egd-surface-elevated))'), paper);
    const returnHoverBg = compositeOver(c('color-mix(in srgb, var(--egd-primary) 18%, var(--egd-surface-elevated))'), paper);
    const searchActiveBg = compositeOver(c('color-mix(in srgb, var(--egd-primary) 12%, var(--egd-surface-elevated))'), paper);
    const searchActiveBorder = compositeOver(c('color-mix(in srgb, var(--egd-primary) 60%, var(--egd-outline))'), paper);

    assert.ok(contrastRatio(muted, well) >= 4.5, `${scheme} disabled button & static ontology badge contrast >= 4.5`);
    assert.ok(contrastRatio(okInk, okBg) >= 4.5, `${scheme} inline ok feedback contrast >= 4.5`);
    assert.ok(contrastRatio(warnInk, noteSoft) >= 4.5, `${scheme} inline warn feedback contrast >= 4.5`);
    assert.ok(contrastRatio(ink, memoWell) >= 4.5, `${scheme} memo paper-well ink contrast >= 4.5`);
    assert.ok(contrastRatio(muted, memoWell) >= 4.5, `${scheme} memo paper-well muted contrast >= 4.5`);
    assert.ok(contrastRatio(disabledIcon65, paper) >= 3.0, `${scheme} disabled dock/zoom icon contrast >= 3.0`);
    assert.ok(contrastRatio(ink, paper) >= 4.5, `${scheme} ontology action button contrast >= 4.5`);
    assert.ok(contrastRatio(ink, hover) >= 4.5, `${scheme} ontology action button hover contrast >= 4.5`);
    assert.ok(contrastRatio(primary, primaryContainer) >= 4.5, `${scheme} ontology return/expanded button contrast >= 4.5`);
    assert.ok(contrastRatio(ink, returnHoverBg) >= 4.5, `${scheme} ontology return hover contrast >= 4.5`);
    assert.ok(contrastRatio(primary, windowAlt) >= 4.5, `${scheme} settings link on data row contrast >= 4.5`);
    assert.ok(contrastRatio(primary, paper) >= 4.5, `${scheme} settings link on paper contrast >= 4.5`);
    assert.ok(contrastRatio(primary, linkHoverBg) >= 4.5, `${scheme} settings link hover contrast >= 4.5`);
    assert.ok(contrastRatio(ink, searchActiveBg) >= 4.5, `${scheme} search active row title contrast >= 4.5`);
    assert.ok(contrastRatio(muted, searchActiveBg) >= 4.5, `${scheme} search active row subtitle contrast >= 4.5`);
    assert.ok(contrastRatio(searchActiveBorder, paper) >= 3.0, `${scheme} search active row border contrast >= 3.0`);
    assert.notDeepEqual(searchActiveBg, hover, `${scheme} search active row stays distinct from neutral hover`);
    assert.ok(contrastRatio(muted, paper) >= 4.5, `${scheme} notice/memory close button and body copy contrast >= 4.5`);
    assert.ok(contrastRatio(ink, well) >= 4.5, `${scheme} memory status/trace well ink contrast >= 4.5`);

    // V9-ONTOLOGYDARK: root-bridged Ontology Map V2 tokens & board switcher active filter pill
    const ontoSurface = c('var(--egdv-onto-surface)');
    const ontoElevated = c('var(--egdv-onto-surface-elevated)');
    const ontoAlt = c('var(--egdv-onto-window-alt)');
    const ontoTopbar = c('var(--egdv-onto-topbar)');
    const ontoHover = c('var(--egdv-onto-hover)');
    const ontoPrimary = c('var(--egdv-onto-primary)');
    const ontoPrimaryStrong = c('var(--egdv-onto-primary-strong)');
    const ontoPrimaryContainer = c('var(--egdv-onto-primary-container)');
    const ontoInk = c('var(--egdv-onto-on-surface)');
    const ontoMuted = c('var(--egdv-onto-on-surface-variant)');
    const ontoDangerBg = compositeOver(c('var(--egdv-onto-danger-bg)'), ontoElevated);
    const ontoDangerInk = c('var(--egdv-onto-danger-ink)');
    const ontoActiveBg = compositeOver(c('color-mix(in srgb, var(--egdv-onto-primary) 12%, var(--egdv-onto-surface-elevated))'), ontoElevated);
    const ontoReturnHoverBg = compositeOver(c('color-mix(in srgb, var(--egdv-onto-primary) 18%, var(--egdv-onto-surface-elevated))'), ontoElevated);
    const ontoPhysicalBg = compositeOver(c('color-mix(in srgb, var(--egdv-onto-primary) 16%, transparent)'), ontoElevated);
    const ontoVirtualBg = compositeOver(c('color-mix(in srgb, var(--egdv-onto-account) 16%, transparent)'), ontoElevated);
    const ontoVirtualInk = c('color-mix(in srgb, var(--egdv-onto-account) 40%, var(--egdv-onto-on-surface))');
    const ontoMiniBg = compositeOver(c('color-mix(in srgb, var(--egdv-onto-outline) 35%, transparent)'), ontoElevated);

    assert.ok(contrastRatio(ontoInk, ontoSurface) >= 4.5, `${scheme} ontology mapv2 ink on surface >= 4.5`);
    assert.ok(contrastRatio(ontoInk, ontoElevated) >= 4.5, `${scheme} ontology mapv2 ink on elevated >= 4.5`);
    assert.ok(contrastRatio(ontoInk, ontoAlt) >= 4.5, `${scheme} ontology mapv2 ink on sidebar/evidence >= 4.5`);
    assert.ok(contrastRatio(ontoInk, ontoTopbar) >= 4.5, `${scheme} ontology mapv2 ink on time column >= 4.5`);
    assert.ok(contrastRatio(ontoInk, ontoHover) >= 4.5, `${scheme} ontology mapv2 ink on hover >= 4.5`);
    assert.ok(contrastRatio(ontoMuted, ontoSurface) >= 4.5, `${scheme} ontology mapv2 muted on surface >= 4.5`);
    assert.ok(contrastRatio(ontoMuted, ontoElevated) >= 4.5, `${scheme} ontology mapv2 muted on elevated >= 4.5`);
    assert.ok(contrastRatio(ontoMuted, ontoAlt) >= 4.5, `${scheme} ontology mapv2 muted on sidebar/evidence >= 4.5`);
    assert.ok(contrastRatio(ontoMuted, ontoTopbar) >= 4.5, `${scheme} ontology mapv2 muted on time column >= 4.5`);
    assert.ok(contrastRatio(ontoMuted, well) >= 4.5, `${scheme} ontology mapv2 static stat pill muted on well >= 4.5`);
    assert.ok(contrastRatio(ontoPrimary, ontoPrimaryContainer) >= 4.5, `${scheme} ontology mapv2 return/expanded button >= 4.5`);
    assert.ok(contrastRatio(ontoInk, ontoReturnHoverBg) >= 4.5, `${scheme} ontology mapv2 return hover >= 4.5`);
    assert.ok(contrastRatio(ontoInk, ontoActiveBg) >= 4.5, `${scheme} ontology mapv2 active room/subject ink >= 4.5`);
    assert.ok(contrastRatio(ontoMuted, ontoActiveBg) >= 4.5, `${scheme} ontology mapv2 active subject meta >= 4.5`);
    assert.ok(contrastRatio(ontoPrimaryStrong, ontoPhysicalBg) >= 4.5, `${scheme} ontology mapv2 physical layer tag >= 4.5`);
    assert.ok(contrastRatio(ontoVirtualInk, ontoVirtualBg) >= 4.5, `${scheme} ontology mapv2 virtual layer tag >= 4.5`);
    assert.ok(contrastRatio(ontoMuted, ontoMiniBg) >= 4.5, `${scheme} ontology mapv2 mini badge >= 4.5`);
    assert.ok(contrastRatio(ontoDangerInk, ontoDangerBg) >= 4.5, `${scheme} ontology mapv2 error banner >= 4.5`);
    assert.ok(contrastRatio(primary, primaryContainer) >= 4.5, `${scheme} board switcher active filter pill >= 4.5`);
    assert.ok(contrastRatio(ink, hover) >= 4.5, `${scheme} board switcher filter hover >= 4.5`);

    // V9-ACTIVEPOLISH: active Ontology Map V2 titlebar & AI settings selected model row
    const ontoActiveHeadTop = c('color-mix(in srgb, var(--egdv-onto-primary) 4%, var(--egdv-onto-surface-elevated))');
    const ontoTitleRest = c('color-mix(in srgb, var(--egdv-onto-on-surface) 78%, var(--egdv-onto-on-surface-variant))');
    const modelSelBg = compositeOver(c('color-mix(in srgb, var(--egd-primary) 12%, var(--egd-surface-elevated))'), windowAlt);
    assert.ok(contrastRatio(ontoInk, ontoActiveHeadTop) >= 4.5, `${scheme} active ontology mapv2 title on active header top >= 4.5`);
    assert.ok(contrastRatio(ontoInk, ontoElevated) >= 4.5, `${scheme} active ontology mapv2 title on elevated header >= 4.5`);
    assert.ok(contrastRatio(ontoMuted, ontoActiveHeadTop) >= 4.5, `${scheme} active ontology mapv2 lens/grip on active header top >= 4.5`);
    assert.ok(contrastRatio(ontoPrimary, ontoActiveHeadTop) >= 4.5, `${scheme} active ontology mapv2 kind icon on active header top >= 4.5`);
    assert.ok(contrastRatio(ontoTitleRest, ontoElevated) >= 4.5, `${scheme} inactive ontology mapv2 title on elevated header >= 4.5`);
    assert.ok(contrastRatio(ink, modelSelBg) >= 4.5, `${scheme} AI settings selected model name contrast >= 4.5`);
    assert.ok(contrastRatio(muted, modelSelBg) >= 4.5, `${scheme} AI settings selected model note contrast >= 4.5`);
    assert.ok(contrastRatio(primary, modelSelBg) >= 4.5, `${scheme} AI settings selected model check contrast >= 4.5`);
    assert.ok(contrastRatio(primary, windowAlt) >= 3.0, `${scheme} AI settings selected model border vs list background >= 3.0`);
  }

  // Dark ontology mapv2 tokens must resolve to dark surfaces distinct from light mode
  const lightProps = resolveVirtualProps('light');
  const darkProps = resolveVirtualProps('dark');
  assert.notDeepEqual(
    resolveColor('var(--egdv-onto-surface)', darkProps),
    resolveColor('var(--egdv-onto-surface)', lightProps),
    'dark ontology mapv2 surface diverges from light surface',
  );
  assert.notDeepEqual(
    resolveColor('var(--egdv-onto-surface-elevated)', darkProps),
    resolveColor('var(--egdv-onto-surface-elevated)', lightProps),
    'dark ontology mapv2 elevated surface diverges from light elevated surface',
  );
});

test('8. Off-path byte-identity: stripping V9 polish blocks reproduces V1, V2, V3, V4, and V5 baseline CSS byte-for-byte (EGUARD-safe)', (t) => {
  let baseCss;
  let v2BaseCss = null;
  let v3BaseCss = null;
  let v4BaseCss = null;
  let v5BaseCss = null;
  let v6BaseCss = null;
  try {
    const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: appDir, encoding: 'utf8' }).trim();
    const rel = path.relative(repoRoot, path.join(appDir, CSS_REL));
    baseCss = execFileSync('git', ['show', `${BASE_COMMIT}:${rel}`], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\r\n/g, '\n');
    try {
      v2BaseCss = execFileSync('git', ['show', `${V2_BASE_COMMIT}:${rel}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).replace(/\r\n/g, '\n');
    } catch {
      v2BaseCss = null;
    }
    try {
      v3BaseCss = execFileSync('git', ['show', `${V3_BASE_COMMIT}:${rel}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).replace(/\r\n/g, '\n');
    } catch {
      v3BaseCss = null;
    }
    try {
      v4BaseCss = execFileSync('git', ['show', `${V4_BASE_COMMIT}:${rel}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).replace(/\r\n/g, '\n');
    } catch {
      v4BaseCss = null;
    }
    try {
      v5BaseCss = execFileSync('git', ['show', `${V5_BASE_COMMIT}:${rel}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).replace(/\r\n/g, '\n');
    } catch {
      v5BaseCss = null;
    }
    try {
      v6BaseCss = execFileSync('git', ['show', `${V6_BASE_COMMIT}:${rel}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).replace(/\r\n/g, '\n');
    } catch {
      v6BaseCss = null;
    }
  } catch (error) {
    if (error?.code === 'EGUARD') {
      t.skip('git is blocked by the test guard');
      return;
    }
    t.skip(`baseline commit ${BASE_COMMIT} not reachable in this checkout`);
    return;
  }

  // The blocks of lanes that came after a baseline: the names listed above, and every other block name the sheet has.
  // A block the baseline has stays in and is compared.
  const laterNames = (base) => [...new Set([...EXTRA_STRIP_BLOCK_NAMES, ...[...css.matchAll(/\n\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/\n/g)].map((m) => m[1])])]
    .filter((name) => !base.includes(`/* EGD-DESIGN-V9-${name}-BEGIN */`));
  const cssBefore = WEIGHTS_20261222.reduce((text, [selector, was]) => {
    const at = text.indexOf(`\n${selector} {\n`), end = text.indexOf('}', at), rule = text.slice(at, end);
    assert.ok(at > 0 && rule.includes('\n  font-weight: 600;'), selector);
    return text.slice(0, at) + rule.replace('\n  font-weight: 600;', `\n  font-weight: ${was};`) + text.slice(end);
  }, css.replaceAll(...HAS_20261223));
  assert.ok(css.includes(HAS_20261223[0]) && !css.includes(HAS_20261223[1]), 'the selector is written one way everywhere');
  let strippedAll = cssBefore;
  for (const name of [...BLOCK_NAMES, ...laterNames(baseCss)]) {
    const re = new RegExp(`\n\\/\\* EGD-DESIGN-V9-${name}-BEGIN \\*\\/[\\s\\S]*?\\/\\* EGD-DESIGN-V9-${name}-END \\*\\/\n`, 'g');
    strippedAll = strippedAll.replace(re, '');
  }
  assert.equal(strippedAll, baseCss, 'removing all V9 polish blocks reproduces V1 baseline CSS byte for byte');

  if (v2BaseCss !== null) {
    let strippedV2Up = cssBefore;
    for (const name of [...V2_BLOCK_NAMES, ...V3_BLOCK_NAMES, ...V4_BLOCK_NAMES, ...V5_BLOCK_NAMES, ...V6_BLOCK_NAMES, ...laterNames(v2BaseCss)]) {
      const re = new RegExp(`\n\\/\\* EGD-DESIGN-V9-${name}-BEGIN \\*\\/[\\s\\S]*?\\/\\* EGD-DESIGN-V9-${name}-END \\*\\/\n`, 'g');
      strippedV2Up = strippedV2Up.replace(re, '');
    }
    assert.equal(strippedV2Up, v2BaseCss, 'removing V2-V6 CSS polish blocks reproduces Main-z-final-16 baseline CSS byte for byte');
  }

  if (v3BaseCss !== null) {
    let strippedV3Up = cssBefore;
    for (const name of [...V3_BLOCK_NAMES, ...V4_BLOCK_NAMES, ...V5_BLOCK_NAMES, ...V6_BLOCK_NAMES, ...laterNames(v3BaseCss)]) {
      const re = new RegExp(`\n\\/\\* EGD-DESIGN-V9-${name}-BEGIN \\*\\/[\\s\\S]*?\\/\\* EGD-DESIGN-V9-${name}-END \\*\\/\n`, 'g');
      strippedV3Up = strippedV3Up.replace(re, '');
    }
    assert.equal(strippedV3Up, v3BaseCss, 'removing V3-V6 blocks reproduces Main-z-final-17 baseline CSS byte for byte');
  }

  if (v4BaseCss !== null) {
    let strippedV4Up = cssBefore;
    for (const name of [...V4_BLOCK_NAMES, ...V5_BLOCK_NAMES, ...V6_BLOCK_NAMES, ...laterNames(v4BaseCss)]) {
      const re = new RegExp(`\n\\/\\* EGD-DESIGN-V9-${name}-BEGIN \\*\\/[\\s\\S]*?\\/\\* EGD-DESIGN-V9-${name}-END \\*\\/\n`, 'g');
      strippedV4Up = strippedV4Up.replace(re, '');
    }
    assert.equal(strippedV4Up, v4BaseCss, 'removing V4-V6 blocks reproduces Main-z-final-18 baseline CSS byte for byte');
  }

  if (v5BaseCss !== null) {
    let strippedV5Up = cssBefore;
    for (const name of [...V5_BLOCK_NAMES, ...V6_BLOCK_NAMES, ...laterNames(v5BaseCss)]) {
      const re = new RegExp(`\n\\/\\* EGD-DESIGN-V9-${name}-BEGIN \\*\\/[\\s\\S]*?\\/\\* EGD-DESIGN-V9-${name}-END \\*\\/\n`, 'g');
      strippedV5Up = strippedV5Up.replace(re, '');
    }
    assert.equal(strippedV5Up, v5BaseCss, 'removing V5-V6 blocks reproduces Main-z-final-19 baseline CSS byte for byte');

    const lookBegin = css.indexOf(LOOK_BEGIN);
    assert.equal(css.slice(0, lookBegin), v5BaseCss.slice(0, v5BaseCss.indexOf(LOOK_BEGIN)), 'L1~L17856 base CSS is byte-identical');
    const lookEnd = css.lastIndexOf(LOOK_END);
    assert.equal(css.slice(lookEnd), v5BaseCss.slice(v5BaseCss.lastIndexOf(LOOK_END)), 'EGD-DESIGN-VIRTUAL-END tail is byte-identical');
  }

  if (v6BaseCss !== null) {
    let strippedV6 = cssBefore;
    for (const name of [...V6_BLOCK_NAMES, ...laterNames(v6BaseCss)]) {
      const re = new RegExp(`\n\\/\\* EGD-DESIGN-V9-${name}-BEGIN \\*\\/[\\s\\S]*?\\/\\* EGD-DESIGN-V9-${name}-END \\*\\/\n`, 'g');
      strippedV6 = strippedV6.replace(re, '');
    }
    assert.equal(strippedV6, v6BaseCss, 'removing V6 blocks reproduces Main-z-final-22 baseline CSS byte for byte');
  }
});

test('9. V9-HUDCRAFT prevents Korean label clipping in 410px single-line chat headers with 0px overflow and HC parity', () => {
  const rules = readCssRules(extractV9Block('HUDCRAFT').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.includes(CONTRAST_MEDIA));
  const findPlain = (pred) => plain.find((r) => r.selectors.some(pred));

  const chBase = declMap(findPlain((s) => s.includes('data-egd-chat-header-single-line="1"') && !s.includes('data-owned="none"') && s.endsWith('> .egd-chat-card-body .egd-codex-thread-active-head)')));
  assert.equal(chBase['--egdv-ch1-pad-start'], '72px');
  assert.equal(chBase['--egdv-ch1-pad-end'], '86px');

  const chUnownedNoProc = declMap(findPlain((s) => s.includes('data-owned="none"') && s.includes(':not(:has(> .egd-chat-card-head .egd-proc-toolbar))')));
  assert.equal(chUnownedNoProc['--egdv-ch1-pad-end'], '66px');

  const chUnownedProc = declMap(findPlain((s) => s.includes('data-owned="none"') && s.endsWith(':has(> .egd-chat-card-head .egd-proc-toolbar)')));
  assert.equal(chUnownedProc['--egdv-ch1-pad-end'], '100px');

  const headerRule = findPlain((s) => s.endsWith('> .egd-chat-card-header'));
  assert.ok(headerRule.selectors.some((s) => s.includes('#egd-canvas-layer') && s.includes('.egd-chat-card.egd-entity-active')),
    'single-line header padding refinement matches #egd-canvas-layer active card specificity');
  assert.equal(declMap(headerRule).padding, '0 8px');
  assert.equal(declMap(headerRule).gap, '3px');

  const btnSize = declMap(findPlain((s) => s.endsWith(':is(.egd-codex-conversation-back, .egd-codex-conversation-menu-trigger)')));
  assert.equal(btnSize.width, '24px');
  assert.equal(btnSize.height, '24px');

  const center = declMap(findPlain((s) => s.endsWith('.egd-codex-conversation-hud-center')));
  assert.equal(center.flex, '1 1 64px');
  assert.equal(center.gap, '3px');

  const title = declMap(findPlain((s) => s.endsWith('.egd-codex-conversation-hud-title')));
  assert.equal(title.flex, '1 1 80px');
  assert.equal(title['min-width'], 'min(100%, 66px)');

  const badges = declMap(findPlain((s) => s.endsWith('.egd-codex-conversation-hud-badges')));
  assert.equal(badges.flex, '0 6 auto');
  assert.equal(badges['min-width'], '0');

  const badgesWithMemory = declMap(findPlain((s) => s.endsWith('.egd-codex-conversation-hud-badges:has(> button[data-eg-memory="open"])')));
  assert.equal(badgesWithMemory['min-width'], 'min(100%, 50px)');

  const memoryBtnRule = findPlain((s) => s.endsWith('> button[data-eg-memory="open"]'));
  assert.equal(declMap(memoryBtnRule).flex, '0 0 auto');
  assert.equal(declMap(memoryBtnRule)['white-space'], 'nowrap');

  const engineChipRule = findPlain((s) => s.endsWith('> button.egd-codex-engine-chip'));
  assert.equal(declMap(engineChipRule).flex, '0 1 auto');
  assert.equal(declMap(engineChipRule)['min-width'], '0');
  assert.equal(declMap(engineChipRule).gap, '2px');

  const engineIconRule = findPlain((s) => s.includes('*|*.egd-codex-engine-chip-icon'));
  assert.ok(engineIconRule, 'engine chip chevron icon uses SVG-safe universal namespace selector *|*.egd-codex-engine-chip-icon');

  const hcRule = contrast.find((r) => r.selectors.some((s) => s.includes('button[data-eg-memory="open"]')));
  assert.ok(hcRule && rules.indexOf(hcRule) > rules.indexOf(engineChipRule), 'high-contrast twin rule follows normal rules');
  assert.equal(declMap(hcRule).color, 'var(--egd-on-surface)');
});

test('10. V9-ONTOLOGYCRAFT separates quiet static stat counters from tactile interactive action buttons in Ontology Map V2', () => {
  const rules = readCssRules(extractV9Block('ONTOLOGYCRAFT').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.includes(CONTRAST_MEDIA));
  const findPlain = (tail) => plain.find((r) => r.selectors.some((s) => s.endsWith(tail)));

  const staticPill = declMap(findPlain('> span.egd-ontology-mapv2-pill'));
  assert.equal(staticPill['border-color'], 'transparent');
  assert.equal(staticPill.background, 'var(--egdv-well)');
  assert.equal(staticPill.color, 'var(--egd-on-surface-variant)');
  assert.equal(staticPill['font-weight'], '500');
  assert.equal(staticPill['font-variant-numeric'], 'tabular-nums');

  const separator = declMap(findPlain('> span.egd-ontology-mapv2-pill + button.egd-ontology-mapv2-pill-btn'));
  assert.equal(separator['margin-inline-start'], '6px');

  const actionBtnRule = findPlain('> button.egd-ontology-mapv2-pill-btn');
  const actionBtn = declMap(actionBtnRule);
  assert.equal(actionBtn['min-height'], '24px');
  assert.equal(actionBtn.background, 'var(--egd-surface-elevated)');
  assert.equal(actionBtn.color, 'var(--egd-on-surface)');
  assert.equal(actionBtn['font-weight'], '600');

  const actionHover = declMap(findPlain('> button.egd-ontology-mapv2-pill-btn:hover:not(:disabled)'));
  assert.equal(actionHover.background, 'var(--egd-hover)');
  assert.equal(actionHover['border-color'], 'var(--egd-primary)');

  const returnBtnRule = findPlain('> button.egd-ontology-mapv2-pill-btn.egd-ontology-human-return-btn');
  const returnBtn = declMap(returnBtnRule);
  assert.equal(returnBtn.background, 'var(--egd-primary-container)');
  assert.equal(returnBtn.color, 'var(--egd-primary)');

  assert.ok(rules.some((r) => r.media.includes('(prefers-reduced-motion: no-preference)')
    && r.selectors.some((s) => s.includes(':not([data-egd-motion="reduce"])') && s.endsWith('button.egd-ontology-mapv2-pill-btn'))),
    'ontology action button transitions stay guarded by prefers-reduced-motion: no-preference and data-egd-motion');

  const hcStatic = contrast.find((r) => r.selectors.some((s) => s.endsWith('> span.egd-ontology-mapv2-pill')));
  const hcBtn = contrast.find((r) => r.selectors.some((s) => s.endsWith('> button.egd-ontology-mapv2-pill-btn')));
  const hcReturn = contrast.find((r) => r.selectors.some((s) => s.endsWith('.egd-ontology-human-return-btn')));
  assert.ok(hcStatic && hcBtn && hcReturn, 'high-contrast twin rules cover static pills, action buttons, and return button');
  assert.equal(declMap(hcBtn)['box-shadow'], 'none');
  assert.ok(compareSpecificity(selectorSpecificity(hcReturn.selectors[1]), selectorSpecificity(returnBtnRule.selectors[0])) >= 0,
    'high-contrast return button specificity >= normal return button');
});

test('11. V9-SETTINGSPOLISH2 unifies Settings input focus rings, styles warn inline feedback, and adds Settings link affordance', () => {
  const rules = readCssRules(extractV9Block('SETTINGSPOLISH2').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.includes(CONTRAST_MEDIA));
  const findPlain = (pred) => plain.find((r) => r.selectors.some(pred));

  const focusRule = findPlain((s) => s.includes('.egd-settings-decision-input:is(:focus, :focus-visible)'));
  assert.ok(focusRule.selectors.some((s) => s.includes('.egd-settings-card :is(input, textarea, select):is(:focus, :focus-visible)')));
  const focusDecls = declMap(focusRule);
  assert.equal(focusDecls.outline, 'var(--egd-focus-outline)');
  assert.equal(focusDecls['outline-offset'], 'var(--egd-focus-outline-offset)');
  assert.equal(focusDecls['border-color'], 'var(--egd-focus-border)');

  const warnRule = findPlain((s) => s.endsWith('.egd-settings-inline-feedback-warn'));
  assert.ok(warnRule.selectors.some((s) => s.endsWith('.egd-settings-inline-feedback[data-tone="warn"]')));
  const warnDecls = declMap(warnRule);
  assert.equal(warnDecls.background, 'var(--egd-note-soft)');
  assert.equal(warnDecls.color, 'var(--egd-warning-ink)');
  assert.match(warnDecls['border-color'], /color-mix\(in srgb, var\(--egd-warning\)/);

  const linkRule = findPlain((s) => s.endsWith('.egd-settings-card button.egd-settings-link'));
  const linkDecls = declMap(linkRule);
  assert.equal(linkDecls.color, 'var(--egd-primary)');
  assert.equal(linkDecls['text-decoration'], 'underline');
  assert.equal(linkDecls['text-underline-offset'], '3px');

  const linkHover = declMap(findPlain((s) => s.endsWith('button.egd-settings-link:hover:not([disabled])')));
  assert.match(linkHover.background, /color-mix\(in srgb, var\(--egd-primary\)/);
  assert.equal(linkHover['text-decoration-color'], 'var(--egd-primary)');

  const dataRowLink = declMap(findPlain((s) => s.endsWith('.egd-settings-data-row button.egd-settings-link')));
  assert.equal(dataRowLink['margin-top'], '4px');

  const errorLink = declMap(findPlain((s) => s.endsWith('.egd-settings-error-summary button.egd-settings-link')));
  assert.equal(errorLink.color, 'var(--egd-danger-ink)');

  const disabledLink = declMap(findPlain((s) => s.endsWith('button.egd-settings-link[disabled]')));
  assert.equal(disabledLink['text-decoration'], 'none');

  const hcFocus = contrast.find((r) => r.selectors.some((s) => s.includes('.egd-settings-decision-input:is(:focus, :focus-visible)')));
  const hcWarn = contrast.find((r) => r.selectors.some((s) => s.endsWith('.egd-settings-inline-feedback-warn')));
  const hcLink = contrast.find((r) => r.selectors.some((s) => s.includes('button.egd-settings-link:not([disabled])')));
  assert.ok(hcFocus && hcWarn && hcLink, 'high-contrast twin rules cover input focus, warn badge, and settings links');
  assert.equal(declMap(hcFocus)['box-shadow'], 'none');
  assert.equal(declMap(hcWarn).color, 'var(--egd-on-surface)');
  assert.equal(declMap(hcLink)['text-decoration-color'], 'currentColor');
});

test('12. V9-SURFACEDETAILS polishes board notice toast, search active row, memory drawer, and tabular/focus alignment', () => {
  const rules = readCssRules(extractV9Block('SURFACEDETAILS').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.includes(CONTRAST_MEDIA));
  const findPlain = (pred) => plain.find((r) => r.selectors.some(pred));

  // 1. Top notice toast (#egd-board-notice) single-row flex layout & pill close button
  const noticeRule = findPlain((s) => s.endsWith('#egd-board-notice:not([hidden])'));
  assert.ok(noticeRule, 'board notice rule uses :not([hidden]) so hidden attribute remains respected');
  const notice = declMap(noticeRule);
  assert.equal(notice.display, 'flex');
  assert.equal(notice['align-items'], 'center');
  assert.equal(notice['justify-content'], 'space-between');
  assert.equal(notice.gap, '10px');
  assert.match(notice['max-width'], /420px/);

  const noticeBtn = declMap(findPlain((s) => s.endsWith('#egd-board-notice button')));
  assert.equal(noticeBtn.flex, '0 0 auto');
  assert.equal(noticeBtn.display, 'inline-flex');
  assert.equal(noticeBtn['align-items'], 'center');
  assert.equal(noticeBtn['justify-content'], 'center');
  assert.equal(noticeBtn.width, '28px');
  assert.equal(noticeBtn.height, '28px');
  assert.equal(noticeBtn['border-radius'], 'var(--egdv-radius-pill)');

  const noticeBtnFocus = declMap(findPlain((s) => s.endsWith('#egd-board-notice button:focus-visible')));
  assert.equal(noticeBtnFocus.outline, 'var(--egd-focus-outline)');
  assert.equal(noticeBtnFocus['outline-offset'], 'var(--egd-focus-outline-offset)');

  // 2. Search palette active row beats EGDESK_ACCENT_ROLE_DISCIPLINE (1, 4, 0) black border with calm primary tokens
  const searchActiveRule = findPlain((s) => s.endsWith('button.egd-rail-search-result.egd-rail-search-result-active'));
  assert.ok(searchActiveRule, 'search active row rule exists');
  assert.ok(compareSpecificity(selectorSpecificity(searchActiveRule.selectors[0]), [1, 4, 0]) > 0,
    'search active row specificity strictly exceeds EGDESK_ACCENT_ROLE_DISCIPLINE (1, 4, 0)');
  const searchActive = declMap(searchActiveRule);
  assert.match(searchActive['border-color'], /color-mix\(in srgb, var\(--egd-primary\)/);
  assert.match(searchActive.background, /color-mix\(in srgb, var\(--egd-primary\)/);
  assert.match(searchActive['box-shadow'], /inset 0 0 0 1px color-mix\(in srgb, var\(--egd-primary\)/);

  // 3. Memory evidence drawer header, pill close button, section rhythm, and allow buttons
  const memHeader = declMap(findPlain((s) => s.endsWith('#egd-memory-evidence > header')));
  assert.equal(memHeader['border-bottom'], '1px solid var(--egdv-edge-soft)');

  const memClose = declMap(findPlain((s) => s.endsWith('#egd-memory-evidence > header > button[data-eg-memory="close"]')));
  assert.equal(memClose['border-radius'], 'var(--egdv-radius-pill)');
  assert.equal(memClose['min-height'], '28px');

  const memSectionDiv = declMap(findPlain((s) => s.includes('section:not(:empty) ~ section:not(:empty)')));
  assert.equal(memSectionDiv['border-top'], '1px solid var(--egdv-edge-soft)');

  const memAllowRule = findPlain((s) => s.includes('data-eg-memory="speech-enable"') && !s.includes(':hover'));
  const memAllow = declMap(memAllowRule);
  assert.equal(memAllow.background, 'var(--egd-primary-container)');
  assert.equal(memAllow.color, 'var(--egd-primary)');

  const memFocus = declMap(findPlain((s) => s.includes('#egd-memory-evidence :is(button, input, select, h3[tabindex]):focus-visible')));
  assert.equal(memFocus.outline, 'var(--egd-focus-outline)');
  assert.equal(memFocus['outline-offset'], 'var(--egd-focus-outline-offset)');

  // 4. Tabular numerals on resource popover/detail metrics and canonical focus rings on switcher & popup menus
  const tabularRule = findPlain((s) => s.includes('.egd-resource-popover') && s.includes('.egd-resource-detail'));
  assert.ok(tabularRule, 'tabular-nums rule covers resource popover, detail, and switcher metrics');
  assert.equal(declMap(tabularRule)['font-variant-numeric'], 'tabular-nums');

  const chromeFocusRule = findPlain((s) => s.endsWith('.egd-rail-switcher:focus-visible'));
  assert.ok(chromeFocusRule.selectors.some((s) => s.includes('.egd-agenda-switch-filter')));
  assert.ok(chromeFocusRule.selectors.some((s) => s.includes('.egd-dock-menu')));
  assert.equal(declMap(chromeFocusRule).outline, 'var(--egd-focus-outline)');
  assert.equal(declMap(chromeFocusRule)['outline-offset'], 'var(--egd-focus-outline-offset)');

  // Motion transition guard
  assert.ok(rules.some((r) => r.media.includes('(prefers-reduced-motion: no-preference)')
    && r.selectors.some((s) => s.includes(':not([data-egd-motion="reduce"])') && s.endsWith('#egd-board-notice button'))
    && r.selectors.some((s) => s.includes(':not([data-egd-motion="reduce"])') && s.endsWith('#egd-memory-evidence button'))),
    'notice and memory drawer button transitions stay guarded by prefers-reduced-motion: no-preference and data-egd-motion');

  // High-contrast twin rules exist after normal rules with >= specificity
  const hcSearchActive = contrast.find((r) => r.selectors.some((s) => s.endsWith('button.egd-rail-search-result.egd-rail-search-result-active')));
  const hcMemClose = contrast.find((r) => r.selectors.some((s) => s.endsWith('#egd-memory-evidence > header > button[data-eg-memory="close"]')));
  const hcMemAllow = contrast.find((r) => r.selectors.some((s) => s.includes('data-eg-memory="speech-enable"')));
  assert.ok(hcSearchActive && hcMemClose && hcMemAllow, 'high-contrast twin rules cover search active row, notice/memory close, and memory allow buttons');
  assert.ok(rules.indexOf(hcSearchActive) > rules.indexOf(searchActiveRule), 'HC search active rule follows normal rule');
  assert.ok(compareSpecificity(selectorSpecificity(hcSearchActive.selectors[0]), selectorSpecificity(searchActiveRule.selectors[0])) >= 0,
    'HC search active specificity >= normal rule');
  assert.equal(declMap(hcSearchActive)['box-shadow'], 'none');
  assert.ok(compareSpecificity(selectorSpecificity(hcMemAllow.selectors[0]), selectorSpecificity(memAllowRule.selectors[0])) >= 0,
    'HC memory allow specificity >= normal rule');
});

test('13. V9-ONTOLOGYDARK bridges dark tokens into Ontology Map V2, highlights board switcher active filter pill, and pairs notice hover HC', () => {
  const rules = readCssRules(extractV9Block('ONTOLOGYDARK').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.includes(CONTRAST_MEDIA));
  const findPlain = (pred) => plain.find((r) => r.selectors.some(pred));

  // 1. Root token bridge declares --egdv-onto-* from :root --egd-* so L15 .egd-ontology-card cannot shadow dark scheme
  const rootBridge = plain.find((r) => r.selectors.length === 1 && r.selectors[0] === ':root.egd-design-virtual');
  assert.ok(rootBridge, 'V9-ONTOLOGYDARK declares :root.egd-design-virtual token bridge');
  const bridgeDecls = declMap(rootBridge);
  for (const [k, v] of [
    ['--egdv-onto-surface', 'var(--egd-surface)'],
    ['--egdv-onto-surface-elevated', 'var(--egd-surface-elevated)'],
    ['--egdv-onto-window-alt', 'var(--egd-window-alt)'],
    ['--egdv-onto-topbar', 'var(--egd-topbar)'],
    ['--egdv-onto-hover', 'var(--egd-hover)'],
    ['--egdv-onto-primary', 'var(--egd-primary)'],
    ['--egdv-onto-primary-strong', 'var(--egd-primary-strong)'],
    ['--egdv-onto-primary-container', 'var(--egd-primary-container)'],
    ['--egdv-onto-on-surface', 'var(--egd-on-surface)'],
    ['--egdv-onto-on-surface-variant', 'var(--egd-on-surface-variant)'],
    ['--egdv-onto-outline', 'var(--egd-outline)'],
    ['--egdv-onto-outline-variant', 'var(--egd-outline-variant)'],
    ['--egdv-onto-account', 'var(--egd-account)'],
    ['--egdv-onto-danger-bg', 'var(--egd-danger-bg)'],
    ['--egdv-onto-danger-ink', 'var(--egd-danger-ink)'],
  ]) {
    assert.equal(bridgeDecls[k], v, `root bridge maps ${k} -> ${v}`);
  }

  // Every ontology rule is precisely scoped to .egd-ontology-card:has(.egd-ontology-mapv2)
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      if (sel.includes('egd-ontology')) {
        assert.match(sel, /\.egd-ontology-card(?:\.egd-entity-active)?:has\(\.egd-ontology-mapv2\)/,
          `ontology rule stays scoped via :has(.egd-ontology-mapv2) so 3D SVG lens stays light: ${sel}`);
      }
    }
  }

  // Key Ontology Map V2 surfaces use root-bridged --egdv-onto-* tokens
  const cardShell = declMap(findPlain((s) => s.endsWith('.egd-ontology-card:has(.egd-ontology-mapv2)')));
  assert.equal(cardShell.background, 'var(--egdv-onto-surface)');
  assert.equal(cardShell.color, 'var(--egdv-onto-on-surface)');
  assert.equal(cardShell['--egdv-b-head-top'], 'var(--egdv-onto-surface-elevated)');
  assert.equal(cardShell['--egdv-b-head-base'], 'var(--egdv-onto-surface)');
  const boardMenu = declMap(findPlain((s) => s.endsWith('.egd-desk-window-board-menu')));
  assert.equal(boardMenu.color, 'var(--egdv-onto-on-surface)');
  assert.equal(boardMenu.background, 'color-mix(in srgb, var(--egdv-onto-on-surface) 5%, transparent)');

  const stage = declMap(findPlain((s) => s.includes(':is(.egd-ontology-body, .egd-ontology-stage)')));
  assert.equal(stage.background, 'var(--egdv-onto-surface)');

  const mapHeader = declMap(findPlain((s) => s.endsWith('.egd-ontology-mapv2-header')));
  assert.equal(mapHeader.background, 'var(--egdv-onto-surface-elevated)');
  assert.equal(mapHeader['border-bottom-color'], 'var(--egdv-onto-outline)');

  const staticPill = declMap(findPlain((s) => s.endsWith('> span.egd-ontology-mapv2-pill')));
  assert.equal(staticPill.background, 'var(--egdv-well)');
  assert.equal(staticPill.color, 'var(--egdv-onto-on-surface-variant)');

  const actionBtn = declMap(findPlain((s) => s.endsWith('> button.egd-ontology-mapv2-pill-btn')));
  assert.equal(actionBtn.background, 'var(--egdv-onto-surface-elevated)');
  assert.equal(actionBtn.color, 'var(--egdv-onto-on-surface)');

  const returnBtnRule = findPlain((s) => s.endsWith('> button.egd-ontology-mapv2-pill-btn.egd-ontology-human-return-btn'));
  assert.equal(declMap(returnBtnRule).background, 'var(--egdv-onto-primary-container)');
  assert.equal(declMap(returnBtnRule).color, 'var(--egdv-onto-primary)');

  const searchInput = declMap(findPlain((s) => s.endsWith('.egd-ontology-mapv2-search')));
  assert.equal(searchInput.background, 'var(--egdv-onto-surface)');
  assert.equal(searchInput.color, 'var(--egdv-onto-on-surface)');

  const panes = declMap(findPlain((s) => s.includes(':is(.egd-ontology-mapv2-sidebar, .egd-ontology-mapv2-evidence)')));
  assert.equal(panes.background, 'var(--egdv-onto-window-alt)');
  assert.equal(panes.color, 'var(--egdv-onto-on-surface)');

  const subjectCards = declMap(findPlain((s) => s.includes(':is(.egd-ontology-mapv2-subject-card, .egd-ontology-mapv2-section)')));
  assert.equal(subjectCards.background, 'var(--egdv-onto-surface-elevated)');
  assert.equal(subjectCards.color, 'var(--egdv-onto-on-surface)');

  const timeCol = declMap(findPlain((s) => s.endsWith('.egd-ontology-mapv2-time-col')));
  assert.equal(timeCol.background, 'var(--egdv-onto-topbar)');

  // 2. Board switcher active filter pill beats .egd-edge button (0, 1, 1) and handles both class and aria-pressed
  const filterBaseRule = findPlain((s) => s.endsWith('#egd-agenda-switcher .egd-agenda-switch-filters > button.egd-agenda-switch-filter'));
  assert.ok(filterBaseRule, 'board switcher filter base rule exists');
  assert.ok(compareSpecificity(selectorSpecificity(filterBaseRule.selectors[0]), [0, 1, 1]) > 0,
    'filter base rule beats .egd-edge button reset');
  assert.equal(declMap(filterBaseRule)['font-variant-numeric'], 'tabular-nums');

  const filterActiveRule = findPlain((s) => s.includes('button.egd-agenda-switch-filter:is(.egd-agenda-switch-filter-active, [aria-pressed="true"])') && !s.endsWith(':hover'));
  assert.ok(filterActiveRule, 'board switcher active filter pill rule exists');
  assert.ok(filterActiveRule.selectors.some((s) => s.endsWith(':hover')), 'active filter hover state stays highlighted');
  const filterActive = declMap(filterActiveRule);
  assert.equal(filterActive.background, 'var(--egd-primary-container)');
  assert.equal(filterActive.color, 'var(--egd-primary)');
  assert.match(filterActive.border, /color-mix\(in srgb, var\(--egd-primary\)/);

  assert.ok(rules.some((r) => r.media.includes('(prefers-reduced-motion: no-preference)')
    && r.selectors.some((s) => s.includes(':not([data-egd-motion="reduce"])') && s.endsWith('button.egd-agenda-switch-filter'))),
    'board switcher filter transition stays guarded by prefers-reduced-motion: no-preference and data-egd-motion');

  const hcFilterActive = contrast.find((r) => r.selectors.some((s) => s.includes('button.egd-agenda-switch-filter:is(.egd-agenda-switch-filter-active, [aria-pressed="true"])')));
  assert.ok(hcFilterActive && rules.indexOf(hcFilterActive) > rules.indexOf(filterActiveRule), 'HC active filter rule follows normal rule');
  assert.ok(compareSpecificity(selectorSpecificity(hcFilterActive.selectors[0]), selectorSpecificity(filterActiveRule.selectors[0])) >= 0,
    'HC active filter specificity >= normal active filter');

  // 3. #egd-board-notice button:hover high-contrast twin at specificity (1, 3, 1)
  const hcNoticeHover = contrast.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-board-notice button:hover'));
  assert.ok(hcNoticeHover, 'HC twin rule for #egd-board-notice button:hover exists');
  assert.deepEqual(selectorSpecificity(hcNoticeHover.selectors[0]), [1, 3, 1],
    'HC #egd-board-notice button:hover has exact specificity (1, 3, 1)');
  const hcNoticeDecls = declMap(hcNoticeHover);
  assert.equal(hcNoticeDecls['border-color'], 'var(--egd-on-surface)');
  assert.equal(hcNoticeDecls.background, 'var(--egd-surface-elevated)');
  assert.equal(hcNoticeDecls.color, 'var(--egd-on-surface)');

  // Verify HC notice hover follows V9-SURFACEDETAILS normal hover in the full stylesheet
  const allRules = readCssRules(css);
  const normalNoticeHoverIdx = allRules.findIndex((r) => r.media.length === 0 && r.selectors.includes(':root.egd-design-virtual #egd-board-notice button:hover'));
  const hcNoticeHoverIdx = allRules.findIndex((r) => r.media.includes(CONTRAST_MEDIA) && r.selectors.includes(':root.egd-design-virtual #egd-board-notice button:hover'));
  assert.ok(normalNoticeHoverIdx >= 0 && hcNoticeHoverIdx > normalNoticeHoverIdx,
    'HC #egd-board-notice button:hover follows normal rule in stylesheet');

  // Verify HC ontology return button hover specificity >= normal
  const hcOntoReturn = contrast.find((r) => r.selectors.some((s) => s.endsWith('.egd-ontology-human-return-btn:hover:not(:disabled)')));
  assert.ok(hcOntoReturn && rules.indexOf(hcOntoReturn) > rules.indexOf(returnBtnRule),
    'HC ontology return button & hover twin follows normal rules');
});

test('14. V9-ACTIVEPOLISH fixes active Ontology Map V2 dark header specificity/tokens and refines AI settings model row selection & focus', () => {
  const rules = readCssRules(extractV9Block('ACTIVEPOLISH').text);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.includes(CONTRAST_MEDIA));
  const findPlain = (pred) => plain.find((r) => r.selectors.some(pred));
  const maxSpec = (sels) => sels.map(selectorSpecificity).reduce((best, cur) => (compareSpecificity(cur, best) > 0 ? cur : best), [0, 0, 0]);

  // Every ontology selector stays strictly scoped via :has(.egd-ontology-mapv2) so legacy 3D SVG lens is unaffected
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      if (sel.includes('egd-ontology')) {
        assert.match(sel, /\.egd-ontology-card(?:\.egd-entity-active)?:has\(\.egd-ontology-mapv2\)/,
          `ACTIVEPOLISH ontology selector stays scoped via :has(.egd-ontology-mapv2): ${sel}`);
      }
    }
  }

  // 1. Active Ontology Map V2 header rule beats EGDESK_AMBIENT_DESK_CHROME & EGDESK_STATE_TOKEN_UNIFICATION (1, 6, 0)
  const activeHeaderRule = findPlain((s) => s.includes('#egd-canvas-layer') && s.includes('.egd-ontology-card.egd-entity-active:has(.egd-ontology-mapv2) > .egd-card-header'));
  assert.ok(activeHeaderRule, 'active Ontology Map V2 header rule exists with #egd-canvas-layer scope');
  assert.ok(compareSpecificity(maxSpec(activeHeaderRule.selectors), [1, 6, 0]) > 0,
    'active Ontology Map V2 header rule strictly exceeds (1, 6, 0) ambient/state-token active header specificity');
  const activeHeaderDecls = declMap(activeHeaderRule);
  assert.equal(activeHeaderDecls['background-color'], 'var(--egdv-onto-surface-elevated)');
  assert.equal(activeHeaderDecls.color, 'var(--egdv-onto-on-surface)');
  assert.match(activeHeaderDecls.background, /var\(--egdv-onto-surface-elevated\)/);
  assert.match(activeHeaderDecls.background, /var\(--egdv-onto-surface\)/);

  const activeTitleRule = findPlain((s) => s.includes('.egd-ontology-card.egd-entity-active:has(.egd-ontology-mapv2) > .egd-card-header .egd-ontology-title'));
  assert.ok(activeTitleRule, 'active Ontology Map V2 title rule exists');
  assert.equal(declMap(activeTitleRule).color, 'var(--egdv-onto-on-surface)');

  const activeIconRule = findPlain((s) => s.includes('#egd-canvas-layer') && s.includes('.egd-window-kind-icon'));
  assert.ok(activeIconRule, 'active/hover/focus Ontology Map V2 kind icon rule exists');
  assert.ok(compareSpecificity(maxSpec(activeIconRule.selectors), [1, 7, 0]) > 0,
    'active Ontology Map V2 kind icon rule strictly beats (1, 7, 0) ambient/state-token icon rules');
  assert.equal(declMap(activeIconRule).color, 'var(--egdv-onto-primary)');

  const hcActiveHeader = contrast.find((r) => r.selectors.some((s) => s.includes('.egd-ontology-card.egd-entity-active:has(.egd-ontology-mapv2) > .egd-card-header')));
  assert.ok(hcActiveHeader && rules.indexOf(hcActiveHeader) > rules.indexOf(activeHeaderRule),
    'HC active Ontology Map V2 header twin follows normal rule');
  assert.ok(compareSpecificity(maxSpec(hcActiveHeader.selectors), maxSpec(activeHeaderRule.selectors)) >= 0,
    'HC active header specificity >= normal rule');
  assert.equal(declMap(hcActiveHeader)['background-color'], 'var(--egdv-onto-surface-elevated)');
  assert.equal(declMap(hcActiveHeader)['box-shadow'], 'none');

  // 2. AI settings selected model row uses calm forest-green tint + refined single primary border + clean inset focus ring
  const modelSelRule = findPlain((s) => s.includes('button.egd-codex-engine-model-choice:is(.egd-codex-engine-model-choice-selected, [aria-checked="true"], [aria-selected="true"])') && !s.includes(':focus-visible') && !s.includes('.egd-codex-engine-model-note') && !s.includes('.egd-codex-engine-model-check'));
  assert.ok(modelSelRule, 'AI settings selected model row rule covers class, aria-checked, and aria-selected');
  const modelSel = declMap(modelSelRule);
  assert.equal(modelSel['border-color'], 'var(--egd-primary)');
  assert.equal(modelSel.background, 'color-mix(in srgb, var(--egd-primary) 12%, var(--egd-surface-elevated))');
  assert.equal(modelSel.color, 'var(--egd-on-surface)');
  assert.equal(modelSel['box-shadow'], 'none');

  const modelFocusRule = findPlain((s) => s.includes('button.egd-codex-engine-model-choice') && s.includes(':focus-visible'));
  assert.ok(modelFocusRule && rules.indexOf(modelFocusRule) > rules.indexOf(modelSelRule),
    'AI settings model row :focus-visible rule follows selected row rule');
  assert.ok(compareSpecificity(maxSpec(modelFocusRule.selectors), maxSpec(modelSelRule.selectors)) >= 0,
    'AI settings model row :focus-visible specificity >= selected row rule');
  const modelsList = declMap(findPlain((s) => s.endsWith('.egd-codex-engine-panel .egd-codex-engine-models')));
  assert.equal(modelsList.padding, '4px');
  assert.equal(modelsList.gap, '4px');

  const modelFocus = declMap(modelFocusRule);
  assert.equal(modelFocus['border-color'], 'transparent');
  assert.equal(modelFocus.outline, 'var(--egd-focus-outline)');
  assert.equal(modelFocus['outline-offset'], 'var(--egd-focus-outline-offset)');
  assert.equal(modelFocus['box-shadow'], 'none');

  assert.ok(rules.some((r) => r.media.includes('(prefers-reduced-motion: no-preference)')
    && r.selectors.some((s) => s.includes(':not([data-egd-motion="reduce"])') && s.endsWith('button.egd-codex-engine-model-choice'))),
    'AI settings model row transition stays guarded by prefers-reduced-motion: no-preference and data-egd-motion');

  const hcModelSel = contrast.find((r) => r.selectors.some((s) => s.includes('button.egd-codex-engine-model-choice:is(.egd-codex-engine-model-choice-selected, [aria-checked="true"], [aria-selected="true"])') && !s.includes(':focus-visible')));
  const hcModelFocus = contrast.find((r) => r.selectors.some((s) => s.includes('button.egd-codex-engine-model-choice') && s.includes(':focus-visible')));
  assert.ok(hcModelSel && hcModelFocus, 'HC twin rules cover AI settings selected model row and focus ring');
  assert.ok(compareSpecificity(maxSpec(hcModelSel.selectors), maxSpec(modelSelRule.selectors)) >= 0,
    'HC model selected specificity >= normal rule');
  assert.ok(compareSpecificity(maxSpec(hcModelFocus.selectors), maxSpec(modelFocusRule.selectors)) >= 0,
    'HC model focus specificity >= normal rule');
});

function parseGeckoRgb(str) {
  const s = String(str || '').trim();
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(s);
  if (rgb) {
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: rgb[4] !== undefined ? Number(rgb[4]) : 1 };
  }
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/i.exec(s);
  if (srgb) {
    return {
      r: Math.round(Number(srgb[1]) * 255),
      g: Math.round(Number(srgb[2]) * 255),
      b: Math.round(Number(srgb[3]) * 255),
      a: srgb[4] !== undefined ? Number(srgb[4]) : 1,
    };
  }
  return null;
}

test('15. Headless Gecko computed style proof: active dark Ontology Map V2 header has zero white leak (>= 4.5:1) and AI model selection avoids double border (EGUARD-safe)', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'z-design-v5-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);
    const root = document.documentElement;
    root.classList.add('egd-design-virtual', 'egd-ambient-desk-chrome', 'egd-state-token-unification', 'egd-accent-role-discipline');
    root.setAttribute('data-egd-ambient-chrome', 'on');
    root.setAttribute('data-egd-state-token-unification', '1');
    root.setAttribute('data-egd-accent-role-discipline', '1');
    root.setAttribute('data-egd-calm-content-surface', '1');
    root.setAttribute('data-egd-motion', 'reduce');
    root.setAttribute('data-egd-theme', 'dark');
    document.body.innerHTML = \`
      <div id="egd-canvas-layer">
        <div id="onto-v2-active" class="egd-canvas-card egd-ontology-card egd-entity-active">
          <div class="egd-card-header egd-desk-window-header egd-ontology-header">
            <div class="egd-card-topbar egd-desk-window-titlebar">
              <div class="egd-card-dots-shell"><div class="egd-card-dots"><button type="button" class="egd-card-dot"></button></div></div>
              <span class="egd-window-grip"><svg class="egd-ui-icon"></svg></span>
              <div class="egd-desk-window-identity egd-ontology-titlebar-identity">
                <svg class="egd-ui-icon egd-window-kind-icon"></svg>
                <div class="egd-ontology-title">기억 지도</div>
                <div class="egd-ontology-header-lens">과거 · 현재 · 미래</div>
              </div>
              <button type="button" class="egd-desk-window-board-menu"><span>소속 없음</span></button>
            </div>
          </div>
          <div class="egd-card-body egd-ontology-body"><div class="egd-ontology-stage"><div class="egd-ontology-mapv2"></div></div></div>
        </div>
        <div id="onto-3d-active" class="egd-canvas-card egd-ontology-card egd-entity-active">
          <div class="egd-card-header egd-desk-window-header egd-ontology-header">
            <div class="egd-card-topbar egd-desk-window-titlebar">
              <div class="egd-desk-window-identity egd-ontology-titlebar-identity">
                <div class="egd-ontology-title">기억 지도 3D</div>
              </div>
            </div>
          </div>
          <div class="egd-card-body egd-ontology-body"><div class="egd-ontology-stage"><svg></svg></div></div>
        </div>
        <div id="file-active" class="egd-canvas-card egd-file-card egd-entity-active">
          <div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"></div></div>
        </div>
        <div id="browser-active" class="egd-canvas-card egd-browser-card egd-entity-active">
          <div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"></div></div>
        </div>
        <div class="egd-canvas-card egd-chat-card egd-entity-active">
          <div class="egd-codex-chat-shell">
            <div class="egd-codex-engine-panel" role="dialog">
              <div class="egd-codex-engine-models" role="radiogroup">
                <button id="model-sel" type="button" class="egd-codex-engine-model-choice egd-codex-engine-model-choice-selected" role="radio" aria-checked="true">
                  <span class="egd-codex-engine-model-name">GPT-6.2-Astra</span>
                  <span class="egd-codex-engine-model-note">기본</span>
                  <svg class="egd-codex-engine-model-check"></svg>
                </button>
                <button id="model-unsel" type="button" class="egd-codex-engine-model-choice" role="radio" aria-checked="false">
                  <span class="egd-codex-engine-model-name">GPT-6.2-Mini</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    \`;
  `);
  await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: 'dark' }]);

  const dark = await gecko.eval(`(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    const head = cs('#onto-v2-active > .egd-card-header');
    const title = cs('#onto-v2-active .egd-ontology-title');
    const lens = cs('#onto-v2-active .egd-ontology-header-lens');
    const grip = cs('#onto-v2-active .egd-window-grip');
    const icon = cs('#onto-v2-active .egd-window-kind-icon');
    const onto3dHead = cs('#onto-3d-active > .egd-card-header');
    const fileHead = cs('#file-active > .egd-card-header');
    const browserHead = cs('#browser-active > .egd-card-header');
    const modelBtn = document.querySelector('#model-sel');
    modelBtn.blur();
    const modelUnfocused = cs('#model-sel');
    const modelNote = cs('#model-sel .egd-codex-engine-model-note');
    const unfocusedSnap = {
      bg: modelUnfocused.backgroundColor,
      color: modelUnfocused.color,
      noteColor: modelNote.color,
      borderColor: modelUnfocused.borderTopColor,
      borderWidth: modelUnfocused.borderTopWidth,
      shadow: modelUnfocused.boxShadow,
    };
    modelBtn.focus();
    const modelFocused = cs('#model-sel');
    return {
      headBg: head.backgroundColor,
      headBgImg: head.backgroundImage,
      titleColor: title.color,
      lensColor: lens.color,
      gripColor: grip.color,
      iconColor: icon.color,
      onto3dHeadBgImg: onto3dHead.backgroundImage,
      fileHeadBgImg: fileHead.backgroundImage,
      browserHeadBgImg: browserHead.backgroundImage,
      modelUnfocused: unfocusedSnap,
      modelFocused: {
        borderColor: modelFocused.borderTopColor,
        outlineWidth: modelFocused.outlineWidth,
        outlineStyle: modelFocused.outlineStyle,
        outlineOffset: modelFocused.outlineOffset,
        shadow: modelFocused.boxShadow,
        focusVisible: modelBtn.matches(':focus-visible'),
      },
    };
  })()`);

  // Dark active Ontology Map V2 header must be dark (#363934 = rgb(54, 57, 52)), zero white leak, >= 4.5:1 contrast
  const headBg = parseGeckoRgb(dark.headBg);
  const titleInk = parseGeckoRgb(dark.titleColor);
  const lensInk = parseGeckoRgb(dark.lensColor);
  const gripInk = parseGeckoRgb(dark.gripColor);
  const iconInk = parseGeckoRgb(dark.iconColor);
  assert.ok(headBg && headBg.r <= 64 && headBg.g <= 68 && headBg.b <= 64,
    `dark active Ontology Map V2 header backgroundColor is dark (${dark.headBg})`);
  assert.doesNotMatch(dark.headBgImg, /255,\s*254,\s*250|0\.957/,
    `dark active Ontology Map V2 header backgroundImage has zero white leak (${dark.headBgImg})`);
  assert.ok(titleInk && contrastRatio(titleInk, headBg) >= 4.5,
    `dark active Ontology Map V2 title contrast >= 4.5 (got ${contrastRatio(titleInk, headBg).toFixed(2)}: ${dark.titleColor} on ${dark.headBg})`);
  assert.ok(lensInk && contrastRatio(lensInk, headBg) >= 4.5,
    `dark active Ontology Map V2 lens contrast >= 4.5 (${dark.lensColor} on ${dark.headBg})`);
  assert.ok(gripInk && contrastRatio(gripInk, headBg) >= 4.5,
    `dark active Ontology Map V2 grip contrast >= 4.5 (${dark.gripColor} on ${dark.headBg})`);
  assert.ok(iconInk && contrastRatio(iconInk, headBg) >= 4.5,
    `dark active Ontology Map V2 icon contrast >= 4.5 (${dark.iconColor} on ${dark.headBg})`);

  // Legacy 3D SVG ontology card stays light; file/browser active headers stay dark
  assert.match(dark.onto3dHeadBgImg, /255,\s*254,\s*250/, 'legacy 3D SVG ontology header stays light');
  assert.doesNotMatch(dark.fileHeadBgImg, /255,\s*254,\s*250/, 'dark active file card header has zero white leak');
  assert.doesNotMatch(dark.browserHeadBgImg, /255,\s*254,\s*250/, 'dark active browser card header has zero white leak');

  // AI settings selected model row: refined single border when unfocused, inset focus ring with transparent border when focused
  const modelBg = parseGeckoRgb(dark.modelUnfocused.bg);
  const modelInk = parseGeckoRgb(dark.modelUnfocused.color);
  const modelNoteInk = parseGeckoRgb(dark.modelUnfocused.noteColor);
  assert.ok(modelBg && modelInk && contrastRatio(modelInk, modelBg) >= 4.5,
    `dark AI settings selected model name contrast >= 4.5 (${dark.modelUnfocused.color} on ${dark.modelUnfocused.bg})`);
  assert.ok(modelBg && modelNoteInk && contrastRatio(modelNoteInk, modelBg) >= 4.5,
    `dark AI settings selected model note contrast >= 4.5 (${dark.modelUnfocused.noteColor} on ${dark.modelUnfocused.bg})`);
  assert.equal(dark.modelUnfocused.borderWidth, '1px');
  assert.equal(dark.modelUnfocused.shadow, 'none');
  if (dark.modelFocused.focusVisible) {
    assert.equal(dark.modelFocused.borderColor, 'rgba(0, 0, 0, 0)', 'focused model row clears border so focus ring never doubles');
    assert.equal(dark.modelFocused.outlineWidth, '2px');
    assert.equal(dark.modelFocused.outlineStyle, 'solid');
    assert.equal(dark.modelFocused.outlineOffset, '2px');
    assert.equal(dark.modelFocused.shadow, 'none');
  }
});
