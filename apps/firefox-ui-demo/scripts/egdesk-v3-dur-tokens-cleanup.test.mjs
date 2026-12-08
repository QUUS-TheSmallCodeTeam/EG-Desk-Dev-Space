// Round z+ Z-S11 (Z-S1 G1-13 / V3): general CSS and canonical look residual raw transition duration cleanup.
// Verifies:
// (1) The 6 safe pre-look EGD-FLAG blocks tokenize all 13 non-pinned residual raw transition declarations
//     (26 duration values) using defined --egd-dur-* tokens with exact fallback values, zero bare ms/s durations
//     outside the single W1xW5 pinned chrome-entering selector, and reduced-motion guards.
// (2) The canonical look (:root.egd-design-virtual) V9 block EGD-DESIGN-V9-V3DURCLEANUP tokenizes the 6 remaining
//     raw-under-virtual transitions (8 duration values, including the W1 chrome-entering fade under canonical look)
//     using defined --egdv-dur-* tokens inside @media (prefers-reduced-motion: no-preference) and :not([data-egd-motion="reduce"]).
// (3) Across the active Desk stylesheet (general + cleaned flags + canonical look), zero non-card-transform
//     transitions resolve to bare raw durations, transition: all remains 0, and prefers-reduced-motion: reduce stays safe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');
const css = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const CHATSINGLEHEAD_END = '/* EGD-DESIGN-V9-CHATSINGLEHEAD-END */';
const REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const V9_BEGIN = '/* EGD-DESIGN-V9-V3DURCLEANUP-BEGIN */';
const V9_END = '/* EGD-DESIGN-V9-V3DURCLEANUP-END */';
const ROOT = ':root.egd-design-virtual';
const NO_REDUCE = ':not([data-egd-motion="reduce"])';
const NO_PREF = '(prefers-reduced-motion: no-preference)';

const CLEANED_FLAGS = [
  {
    name: 'EGDESK_DESK_REVEAL_TRANSITION',
    token: '--egd-dur-fast',
    ms: '150ms',
    expectedRules: 1,
    expectedRefs: 3,
    pinnedRawSelectors: new Set([
      ':root.egd-desk-reveal-transition.egd-desk-chrome-entering #egd-desk-rail',
      ':root.egd-desk-reveal-transition.egd-desk-chrome-entering #egd-dock',
      ':root.egd-desk-reveal-transition.egd-desk-chrome-entering #egd-preset-bag',
      ':root.egd-desk-reveal-transition.egd-desk-chrome-entering #egd-zoom-indicator',
    ]),
  },
  { name: 'EGDESK_ONTOLOGY_HUMAN_MAP', token: '--egd-dur-fast', ms: '150ms', expectedRules: 5, expectedRefs: 10 },
  { name: 'EGDESK_ONTOLOGY_WORLD_LOOP', token: '--egd-dur-fast', ms: '150ms', expectedRules: 4, expectedRefs: 8 },
  { name: 'EGDESK_AGENT_ONSITE_PRESENCE', token: '--egd-dur-fast', ms: '150ms', expectedRules: 1, expectedRefs: 2 },
  { name: 'EGDESK_ZOOM_CONTENT_LANDMARKS', token: '--egd-dur-base', ms: '160ms', expectedRules: 1, expectedRefs: 2 },
  { name: 'EGDESK_BOARD_SWITCHER_CALM', token: '--egd-dur-quick', ms: '120ms', expectedRules: 1, expectedRefs: 1 },
];

const V9_TARGETS = [
  { selector: `${ROOT}${NO_REDUCE} #egd-canvas-hint`, token: '--egdv-dur-hint', ms: '400ms', refs: 1 },
  { selector: `${ROOT}${NO_REDUCE} .egd-browser-agent-target`, token: '--egdv-dur-pointer', ms: '200ms', refs: 2 },
  { selector: `${ROOT}${NO_REDUCE} .egd-snap-guide`, token: '--egdv-dur-guide', ms: '350ms', refs: 1 },
  { selector: `${ROOT}${NO_REDUCE} .egd-ontology-stage-hint`, token: '--egdv-dur-quick', ms: '120ms', refs: 2 },
  {
    selector: `${ROOT}${NO_REDUCE} .egd-ontology-card :is(.egd-ontology-stage-hint, .egd-ontology-minimap-legend, .egd-ontology-window-log-scope, .egd-ontology-window-log-revert)`,
    token: '--egdv-dur-quick',
    ms: '120ms',
    refs: 1,
  },
  {
    selector: `${ROOT}.egd-desk-reveal-transition.egd-desk-chrome-entering${NO_REDUCE} :is(#egd-desk-rail, #egd-dock, #egd-preset-bag, #egd-zoom-indicator)`,
    token: '--egdv-dur-fast',
    ms: '150ms',
    refs: 1,
  },
];

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const hasBareDuration = (val) => {
  const withoutVars = val.replace(/var\([^)]*\)/g, 'VAR');
  return /(?:^|[\s,])(?:\d*\.\d+|\d+)(?:ms|s)\b/.test(withoutVars);
};

function extractBlock(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, `missing block ${startMarker}`);
  return text.slice(start, end + endMarker.length);
}

test('the 6 safe general-section EGD-FLAG blocks define --egd-dur-* tokens and have zero bare raw transition durations', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN);
  assert.ok(lookBegin > 0);
  const beforeLook = css.slice(0, lookBegin);

  let totalRules = 0;
  let totalTokenRefs = 0;
  for (const cfg of CLEANED_FLAGS) {
    const startMark = `/* EGD-FLAG-BEGIN ${cfg.name} */`;
    const endMark = `/* EGD-FLAG-END ${cfg.name} */`;
    const block = extractBlock(beforeLook, startMark, endMark);
    const bare = stripComments(block);
    const rules = readCssRules(block);

    // Token is explicitly declared in the block with the exact original duration.
    const declRe = new RegExp(`${cfg.token}:\\s*${cfg.ms};`);
    assert.match(bare, declRe, `${cfg.name} must define ${cfg.token}: ${cfg.ms}`);

    // No virtual-look token leak before EGD-DESIGN-VIRTUAL-BEGIN and no transition: all.
    assert.doesNotMatch(bare, /egd-design-virtual|egdv-/, `${cfg.name} stays pre-look clean`);
    assert.doesNotMatch(bare, /transition:\s*all\b/, `${cfg.name} has zero transition: all`);

    // Every non-none transition/transition-duration rule uses var(--egd-dur-*, <ms>) with zero bare durations.
    let blockRules = 0;
    let blockRefs = 0;
    const expectedVar = `var(${cfg.token}, ${cfg.ms})`;
    for (const rule of rules) {
      for (const [prop, rawVal] of rule.declarations) {
        if (prop !== 'transition' && prop !== 'transition-duration') continue;
        const val = norm(rawVal);
        if (/^none(?:\s*!important)?$/.test(val)) continue;
        if (cfg.pinnedRawSelectors && rule.selectors.every((s) => cfg.pinnedRawSelectors.has(norm(s)))) continue;
        assert.equal(hasBareDuration(val), false, `${cfg.name} raw duration remains: ${rule.selectors.join(', ')} { ${prop}: ${val} }`);
        const matches = val.split(expectedVar).length - 1;
        assert.ok(matches >= 1, `${cfg.name} must use ${expectedVar} in ${val}`);
        blockRules += 1;
        blockRefs += matches;
      }
    }
    assert.equal(blockRules, cfg.expectedRules, `${cfg.name} tokenized rule count`);
    assert.equal(blockRefs, cfg.expectedRefs, `${cfg.name} tokenized duration ref count`);
    totalRules += blockRules;
    totalTokenRefs += blockRefs;

    // Both system and Desk reduced-motion stops remain intact inside the block.
    assert.match(bare, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, `${cfg.name} keeps system reduced-motion rule`);
    assert.match(bare, /\[data-egd-motion="reduce"\]/, `${cfg.name} keeps Desk reduced-motion rule`);
  }

  assert.equal(totalRules, 13);
  assert.equal(totalTokenRefs, 26);
});

test('EGD-DESIGN-V9-V3DURCLEANUP sits cleanly inside canonical look before REVEAL and tokenizes remaining raw-under-virtual transitions', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN);
  const lookEnd = css.lastIndexOf(LOOK_END);
  const chatHeadEnd = css.indexOf(CHATSINGLEHEAD_END);
  const revealBegin = css.indexOf(REVEAL_BEGIN);
  const begin = css.indexOf(V9_BEGIN);
  const end = css.indexOf(V9_END);

  assert.equal(css.split('EGD-DESIGN-V9-V3DURCLEANUP').length - 1, 2, 'marker pair appears exactly once');
  assert.ok(
    lookBegin > 0 && chatHeadEnd > lookBegin && begin > chatHeadEnd && end > begin && end < revealBegin && revealBegin < lookEnd,
    'V9-V3DURCLEANUP sits after CHATSINGLEHEAD and before REVEAL inside the canonical look',
  );

  const block = css.slice(begin, end + V9_END.length);
  const bare = stripComments(block);
  assert.equal(/\u2014/.test(block), false, 'no em-dash in block');
  assert.equal(block.includes('/Users/'), false, 'no home path in block');
  assert.doesNotMatch(bare, /!important|transition:\s*all\b|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no !important, transition: all, or color literal');
  assert.doesNotMatch(bare, /prefers-reduced-motion:\s*reduce/, 'keeps the look single reduced-motion catch-all intact');
  assert.doesNotMatch(bare, /--egd-[a-z0-9-]+\s*:/, 'virtual look declares only --egdv-* tokens');

  const rules = readCssRules(block);
  const tokenRule = rules.find((r) => r.selectors.length === 1 && r.selectors[0] === ROOT && r.media.length === 0);
  assert.ok(tokenRule, 'declares --egdv-dur-* tokens on :root.egd-design-virtual');
  const tokenMap = Object.fromEntries(tokenRule.declarations);
  assert.equal(tokenMap['--egdv-dur-quick'], '120ms');
  assert.equal(tokenMap['--egdv-dur-pointer'], '200ms');
  assert.equal(tokenMap['--egdv-dur-guide'], '350ms');
  assert.equal(tokenMap['--egdv-dur-hint'], '400ms');

  const transRules = rules.filter((r) => r.declarations.some(([k]) => k === 'transition' || k === 'transition-duration'));
  assert.equal(transRules.length, V9_TARGETS.length, 'covers all 6 residual raw-under-virtual transition rules');

  let v9Refs = 0;
  for (let i = 0; i < V9_TARGETS.length; i += 1) {
    const target = V9_TARGETS[i];
    const rule = transRules[i];
    assert.deepEqual(rule.media, [NO_PREF], `${target.selector} sits inside prefers-reduced-motion: no-preference`);
    assert.equal(rule.selectors.length, 1);
    assert.equal(norm(rule.selectors[0]), target.selector);
    assert.equal(rule.declarations.length, 1);
    const [prop, rawVal] = rule.declarations[0];
    assert.equal(prop, 'transition');
    const val = norm(rawVal);
    assert.equal(hasBareDuration(val), false, `${target.selector} must have zero bare raw durations: ${val}`);
    const expectedVar = `var(${target.token}, ${target.ms})`;
    const count = val.split(expectedVar).length - 1;
    assert.equal(count, target.refs, `${target.selector} uses ${expectedVar} (${target.refs}x)`);
    v9Refs += count;
  }
  assert.equal(v9Refs, 8);
});

test('global invariants: transition: all is 0, prefers-reduced-motion: reduce stays safe, and every general rule resolves to a token under canonical look', () => {
  const noComments = stripComments(css);
  assert.doesNotMatch(noComments, /\btransition\s*:\s*all\b/, 'transition: all must remain 0 across stylesheet');

  // Existing reduced-motion catch-all rules remain intact so system and Desk reduce always win.
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{\n  \[id\^="egd-"\][^}]*transition: none !important;\n    animation: none !important;/,
    'general system reduced-motion catch-all intact',
  );
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}/,
    'canonical look system reduced-motion catch-all intact',
  );

  // Under canonical look, every general-section raw transition rule is overridden by a tokenized virtual-look rule
  // (only the explicitly pinned card transform 0.14s ease remains raw).
  const lookBegin = css.indexOf(LOOK_BEGIN);
  const before = css.slice(0, lookBegin);
  const virtualSection = css.slice(lookBegin);
  const generalOnly = before.replace(/\/\* EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) \*\/[\s\S]*?\/\* EGD-FLAG-END \1 \*\//g, '');
  const genRules = readCssRules(generalOnly);
  const vRules = readCssRules(virtualSection);

  for (const r of genRules) {
    const td = r.declarations.find(([k]) => k === 'transition' || k === 'transition-duration');
    if (!td || /^none\b/.test(td[1].trim()) || !hasBareDuration(td[1])) continue;
    const sel = norm(r.selectors.join(', '));
    const overrides = vRules.filter((vr) => {
      const vtd = vr.declarations.find(([k]) => k === 'transition' || k === 'transition-duration');
      if (!vtd || /^none\b/.test(vtd[1].trim())) return false;
      return vr.selectors.some((vs) => {
        if (vs.includes('data-egd-motion="reduce"') && !vs.includes(NO_REDUCE)) return false;
        const stripped = norm(
          vs
            .replace(/^:where\(:root\.egd-design-virtual\) /, '')
            .replace(/^:root\.egd-design-virtual\[data-egd-chrome-mode="briefing"\]:not\(\[data-egd-motion="reduce"\]\)/, ':root[data-egd-chrome-mode="briefing"]')
            .replace(/^:root\.egd-design-virtual:not\(\[data-egd-motion="reduce"\]\) /, '')
            .replace(/^:root\.egd-design-virtual /, ''),
        );
        return stripped === sel;
      });
    });
    assert.ok(overrides.length >= 1, `general raw transition must be overridden under canonical look: ${sel}`);
    const lastVal = norm(overrides[overrides.length - 1].declarations.find(([k]) => k === 'transition' || k === 'transition-duration')[1]);
    const cleanedCardTransform = lastVal.replace(/,\s*transform 0\.14s ease\b/, '');
    assert.equal(hasBareDuration(cleanedCardTransform), false, `canonical look override for ${sel} must be tokenized: ${lastVal}`);
  }
});
