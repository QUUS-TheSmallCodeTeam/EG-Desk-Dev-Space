/**
 * Wave 65 Lane 65B: Shared Visual Widgets CSS Mastery & Part III Living VPC UI
 * / Ontology Candidate Provenance CSS Design-Token & WCAG Verification.
 *
 * Verifies:
 *   1. Frozen Contract #1 (eg-desk-surface.uc.css L1..17856) exact SHA-256 parity with 03443a69
 *      and placement strictly inside EGD-DESIGN-V9-VISQAFIX after L43990.
 *   2. Zero raw hex/rgb/hsl/oklch literals, zero prefers-color-scheme/data-egd-theme,
 *      zero !important/@container/outline:none/filter/backdrop-filter/overflow:hidden,
 *      strict :root.egd-design-virtual scoping, canonical DSN-03 focus & disabled tokens.
 *   3. All 4 Shared Visual Widgets CSS Mastery selectors (#W65B-1) including 11px label floor,
 *      tabular-nums, matrix colgroup fix, 3-col side-by-side + narrow collapse, KPI overflow
 *      & caption/overflow footer, diverging negative bar chart, flow stage, approval reason/jump,
 *      and canonical DSN-03 :focus-visible rings.
 *   4. All Part III Living VPC UI & Ontology Candidate Provenance CSS selectors (#W65B-2)
 *      including candidate badge, keyboard provenance chip, 4th tab proposals UI, expired status
 *      & lease extend controls, receipts summary/filters, 130-thread chat search/load-more/highlight,
 *      broker feed-turn bar, narrow 800x600 4-tab fit, high-contrast, and reduced-motion polish.
 *   5. Resolved WCAG AA (Light/Dark) and WCAG AAA/More (prefers-contrast: more) contrast ratios
 *      for new widget & VPC token pairs, plus negative mutation controls.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STATE_TOKEN_TABLE,
  compositeOver,
  contrastRatio,
  mediaApplies,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const CSS_RAW = readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const CSS_LINES = CSS_RAW.split('\n');
const ALL_RULES = readCssRules(CSS_RAW);

const VISQA_BEGIN = '/* EGD-DESIGN-V9-VISQAFIX-BEGIN */';
const VISQA_END = '/* EGD-DESIGN-V9-VISQAFIX-END */';
const VIRTUAL_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const W65B_BEGIN_MARKER = '/* Round 2026-12-17 Wave 65 #W65B-1:';

const visqaBeginIdx = CSS_RAW.indexOf(VISQA_BEGIN);
const visqaEndIdx = CSS_RAW.indexOf(VISQA_END);
const virtualEndIdx = CSS_RAW.indexOf(VIRTUAL_END);
const w65bBeginIdx = CSS_RAW.indexOf(W65B_BEGIN_MARKER);

const W65B_BLOCK = w65bBeginIdx >= 0 && visqaEndIdx > w65bBeginIdx
  ? CSS_RAW.slice(w65bBeginIdx, visqaEndIdx)
  : '';
const W65B_RULES = readCssRules(W65B_BLOCK);

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function declarationsFor(rules, selector, mediaFilter = null) {
  const out = Object.create(null);
  for (const rule of rules) {
    if (mediaFilter !== null) {
      if (typeof mediaFilter === 'function') {
        if (!mediaFilter(rule.media)) continue;
      } else if (!rule.media.includes(mediaFilter)) {
        continue;
      }
    } else if (rule.media.length > 0) {
      continue;
    }
    if (!rule.selectors.includes(selector)) continue;
    for (const [prop, val] of rule.declarations) {
      out[prop] = val;
    }
  }
  return out;
}

function hasRuleWithSelectorFragment(rules, fragment, mediaFilter = null) {
  return rules.filter((rule) => {
    if (mediaFilter !== null) {
      if (typeof mediaFilter === 'function') {
        if (!mediaFilter(rule.media)) return false;
      } else if (!rule.media.includes(mediaFilter)) {
        return false;
      }
    }
    return rule.selectors.some((sel) => sel.includes(fragment));
  });
}

function auditWave65bCssBlock(blockText) {
  const bare = stripComments(blockText);
  const violations = [];
  if (/#[0-9a-f]{3,8}\b/i.test(bare)) violations.push('raw-hex-color');
  if (/\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\(/i.test(bare)) violations.push('raw-color-fn');
  if (/prefers-color-scheme|data-egd-theme/i.test(bare)) violations.push('scheme-selector');
  if (/!important/i.test(bare)) violations.push('important-flag');
  if (/@container\b/i.test(bare)) violations.push('container-query');
  if (/outline\s*:\s*(?:none|0)\b/i.test(bare)) violations.push('outline-none');
  if (/\b(?:backdrop-)?filter\s*:/i.test(bare)) violations.push('filter-property');
  if (/overflow\s*:\s*hidden/i.test(bare)) violations.push('overflow-hidden');
  if (/transition\s*:\s*all\b/i.test(bare)) violations.push('transition-all');
  if (/@keyframes\b/i.test(bare)) violations.push('keyframes-rule');
  if (/\.egd-rail-switcher\b/.test(bare)) violations.push('rail-switcher-override');
  if (/\u2014/.test(blockText)) violations.push('em-dash');
  if (/\/Users\//.test(blockText)) violations.push('personal-home-path');

  const parsed = readCssRules(blockText);
  const sharedStateTokens = new Set(Object.keys(STATE_TOKEN_TABLE.base));
  for (const rule of parsed) {
    for (const sel of rule.selectors) {
      if (!/^:root\.egd-design-virtual(?![\w-])/.test(sel)) {
        violations.push(`unscoped-selector:${sel}`);
      }
    }
    const isFocusRule = rule.selectors.some((sel) => /:focus-(?:visible|within)\b/.test(sel));
    const isDisabledRule = rule.selectors.some((sel) => /:disabled\b|\[disabled\b|\[aria-disabled="true"\]/i.test(sel.replace(/:not\([^)]*\)/g, '')));
    for (const [prop, val] of rule.declarations) {
      if (sharedStateTokens.has(prop)) {
        violations.push(`shadowed-state-token:${prop}`);
      }
      if (isFocusRule && prop === 'outline' && val !== 'var(--egd-focus-outline)') {
        violations.push(`non-canonical-focus-outline:${val}`);
      }
      if (isFocusRule && prop === 'outline-offset' && val !== 'var(--egd-focus-outline-offset)') {
        violations.push(`non-canonical-focus-offset:${val}`);
      }
      if (isDisabledRule && prop === 'opacity' && val !== 'var(--egd-opacity-disabled)') {
        violations.push(`non-canonical-disabled-opacity:${val}`);
      }
    }
  }
  return violations;
}

function getEffectiveVirtualProps(env) {
  const props = Object.assign(Object.create(null), readRootProperties(CSS_RAW, env));
  for (const rule of ALL_RULES) {
    if (!mediaApplies(rule.media, env)) continue;
    if (rule.selectors.includes(':root.egd-design-virtual')) {
      for (const [k, v] of rule.declarations) {
        if (k.startsWith('--')) props[k] = v;
      }
    }
  }
  return props;
}

// ============================================================================
// 1. Frozen Contract #1 & Block Placement
// ============================================================================

test('W65B-1: Frozen Contract #1 (eg-desk-surface.uc.css L1..17856) matches 03443a69 SHA-256 and Wave 65B sits inside VISQAFIX after L43990', () => {
  const currentFrozen = CSS_LINES.slice(0, 17856).join('\n');
  const baselineRaw = execFileSync('git', ['show', '03443a69:apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }).replace(/\r\n/g, '\n');
  const baselineFrozen = baselineRaw.split('\n').slice(0, 17856).join('\n');

  assert.equal(sha256(currentFrozen), sha256(baselineFrozen), 'L1..17856 SHA-256 must match commit 03443a69 verbatim');

  const diffOut = execFileSync('git', ['diff', '--unified=0', '--', 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  for (const m of diffOut.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const oldStart = Number(m[1]);
    assert.ok(oldStart > 43990, `Wave 65B CSS hunk must start after L43990 (got L${oldStart})`);
  }

  assert.ok(visqaBeginIdx > 0 && w65bBeginIdx > visqaBeginIdx && visqaEndIdx > w65bBeginIdx,
    'Wave 65B block must sit strictly inside EGD-DESIGN-V9-VISQAFIX');
  assert.ok(virtualEndIdx > visqaEndIdx, 'EGD-DESIGN-V9-VISQAFIX-END must precede EGD-DESIGN-VIRTUAL-END');
  assert.equal(CSS_RAW.slice(virtualEndIdx + VIRTUAL_END.length).trim(), '', 'nothing follows EGD-DESIGN-VIRTUAL-END');

  const w65bStartLine = CSS_RAW.slice(0, w65bBeginIdx).split('\n').length;
  assert.ok(w65bStartLine > 43990, `Wave 65B block starts at L${w65bStartLine}, expected > 43990`);
});

// ============================================================================
// 2. Design-Token Hygiene & DSN-03 Invariants
// ============================================================================

test('W65B-2: Wave 65B CSS passes all design-token, zero-literal, zero-scheme, and DSN-03 focus/disabled invariants', () => {
  assert.ok(W65B_RULES.length >= 45, `Expected comprehensive Wave 65B CSS rules (got ${W65B_RULES.length})`);
  const violations = auditWave65bCssBlock(W65B_BLOCK);
  assert.deepEqual(violations, [], `Unexpected CSS hygiene violations: ${violations.join(', ')}`);

  // Verify every var(--...) referenced inside Wave 65B resolves in all 5 environments
  const bare = stripComments(W65B_BLOCK);
  const referencedVars = new Set([...bare.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
  assert.ok(referencedVars.size >= 20, `Expected semantic var(--*) usage (got ${referencedVars.size})`);
  const envs = [
    { scheme: 'light' },
    { scheme: 'dark' },
    { scheme: 'light', contrast: 'more' },
    { scheme: 'dark', contrast: 'more' },
    { scheme: 'light', forcedColors: true },
  ];
  for (const env of envs) {
    const props = getEffectiveVirtualProps(env);
    for (const token of referencedVars) {
      assert.ok(Object.prototype.hasOwnProperty.call(props, token),
        `Token ${token} must resolve in ${JSON.stringify(env)}`);
    }
  }
});

// ============================================================================
// 3. Shared Visual Widgets CSS Mastery (#W65B-1)
// ============================================================================

test('W65B-3: 4 Shared Visual Widgets enforce 11px label floor, tabular-nums, matrix colgroup fix, 3-col side-by-side, KPI overflow/caption, diverging negative bars, flow stage, approval controls, and DSN-03 focus rings', () => {
  // 11px floor across all widget SVG labels (cascaded across full stylesheet!)
  const widgetSvgLabels = [
    ':root.egd-design-virtual *|*.egd-widget-quad-corner',
    ':root.egd-design-virtual *|*.egd-widget-quad-axis-label',
    ':root.egd-design-virtual *|*.egd-widget-flow-edge-label',
    ':root.egd-design-virtual *|*.egd-widget-flow-sublabel',
  ];
  for (const sel of widgetSvgLabels) {
    const finalDecl = declarationsFor(ALL_RULES, sel);
    assert.equal(finalDecl['font-size'], '11px', `${sel} must cascade to 11px floor (no remaining 10px)`);
  }

  // Tabular numerals on numeric widget elements
  for (const sel of [
    ':root.egd-design-virtual .egd-widget-metric-value',
    ':root.egd-design-virtual .egd-widget-bar-value',
    ':root.egd-design-virtual .egd-widget-matrix-cell',
  ]) {
    assert.equal(declarationsFor(W65B_RULES, sel)['font-variant-numeric'], 'tabular-nums', `${sel} tabular-nums`);
  }

  // compare:matrix <colgroup> override fix
  assert.equal(
    declarationsFor(ALL_RULES, ':root.egd-design-virtual .egd-widget-matrix-label').width,
    'auto',
    'matrix label must cascade to width: auto so dynamic <colgroup> widths apply',
  );

  // 3-column compare:side-by-side + narrow collapse
  assert.equal(
    declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-compare-grid[data-cols="3"]')['grid-template-columns'],
    'repeat(3, minmax(0, 1fr))',
  );
  assert.equal(
    declarationsFor(W65B_RULES, ':root.egd-design-virtual #egd-side-dock .egd-widget-compare-grid[data-cols="3"]')['grid-template-columns'],
    'minmax(0, 1fr)',
  );
  assert.match(
    declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-compare-grid[data-cols="3"]', '(max-width: 860px)')['grid-template-columns'] || '',
    /^repeat\(auto-fit,/,
  );

  // KPI narrow overflow protection & new caption/overflow footer
  assert.equal(declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-metric-tile')['min-width'], '0');
  assert.equal(declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-metric-value')['overflow-wrap'], 'anywhere');
  const captionDecl = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-metric-caption');
  assert.equal(captionDecl['font-size'], '11px');
  assert.equal(captionDecl.color, 'var(--egd-on-surface-variant)');
  const overflowDecl = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-metrics-overflow');
  assert.equal(overflowDecl['font-size'], '11px');
  assert.equal(overflowDecl['font-variant-numeric'], 'tabular-nums');

  // Diverging negative bar chart
  const divTrack = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-bar-track[data-diverging="true"]');
  assert.equal(divTrack.position, 'relative');
  const zeroLine = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-bar-zero-line');
  assert.equal(zeroLine.width, '1px');
  assert.equal(zeroLine.background, 'var(--egd-outline)');
  const negFill = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-bar-fill[data-bar-sign="negative"]');
  assert.equal(negFill.background, 'color-mix(in srgb, var(--egd-danger-ink) 78%, var(--egd-surface-elevated))');

  // Flow diagram downscale guard stage
  assert.equal(declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-flow-stage').display, 'block');

  // Approval reason input & source jump link
  const reasonDecl = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-approval-reason');
  assert.equal(reasonDecl.border, '1px solid var(--egd-outline)');
  assert.equal(declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-approval-reason:focus')['border-color'], 'var(--egd-primary)');
  const reasonFocusVis = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-approval-reason:focus-visible');
  assert.equal(reasonFocusVis.outline, 'var(--egd-focus-outline)');
  assert.equal(reasonFocusVis['outline-offset'], 'var(--egd-focus-outline-offset)');
  const sourceLinkDecl = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-widget-approval-source-link');
  assert.equal(sourceLinkDecl['font-size'], '11px');
  assert.equal(sourceLinkDecl.cursor, 'pointer');

  // Canonical DSN-03 :focus-visible rings + cursor:pointer on all interactive widget controls
  const interactiveWidgetFocusSelectors = [
    ':root.egd-design-virtual .egd-widget-bar-row[data-clickable="true"]:focus-visible',
    ':root.egd-design-virtual .egd-widget-matrix-row[data-card-id]:focus-visible',
    ':root.egd-design-virtual .egd-widget-metric-tile[data-card-id]:focus-visible',
    ':root.egd-design-virtual .egd-widget-layer-item[data-card-id]:focus-visible',
    ':root.egd-design-virtual .egd-widget-layer-band[data-card-id]:focus-visible',
    ':root.egd-design-virtual *|*.egd-widget-quad-point[tabindex="0"]:focus-visible',
    ':root.egd-design-virtual .egd-widget-jump-btn:focus-visible',
    ':root.egd-design-virtual .egd-widget-approval-source-link:focus-visible',
    ':root.egd-design-virtual .egd-widget-approval-approve:focus-visible',
    ':root.egd-design-virtual .egd-widget-approval-cancel:focus-visible',
  ];
  for (const sel of interactiveWidgetFocusSelectors) {
    const decl = declarationsFor(W65B_RULES, sel);
    assert.equal(decl.outline, 'var(--egd-focus-outline)', `${sel} outline`);
    assert.equal(decl['outline-offset'], 'var(--egd-focus-outline-offset)', `${sel} outline-offset`);
    assert.equal(decl.cursor, 'pointer', `${sel} cursor: pointer`);
  }
});

// ============================================================================
// 4. Part III Living VPC UI & Ontology Candidate Provenance CSS (#W65B-2)
// ============================================================================

test('W65B-4: Part III Living VPC UI & Ontology Candidate Provenance cover all required selectors, narrow 800x600 tabs, high-contrast, and reduced-motion', () => {
  // Ontology candidate badge & keyboard-focusable provenance chip
  const candBadge = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-vpc-candidate-badge');
  assert.equal(candBadge['font-size'], '11px');
  assert.ok(candBadge.border && candBadge.background && candBadge.color, 'candidate badge defines border/bg/color');
  const chipFocus = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-vpc-provenance-chip[role="button"]:focus-visible');
  assert.equal(chipFocus.outline, 'var(--egd-focus-outline)');
  assert.equal(chipFocus['outline-offset'], 'var(--egd-focus-outline-offset)');

  // All required Part III VPC UI selectors
  const requiredVpcSelectors = [
    '.egd-vpc-tab-badge',
    '.egd-vpc-proposals-filters',
    '.egd-vpc-proposal-card',
    '.egd-vpc-proposal-head',
    '.egd-vpc-proposal-meta',
    '.egd-vpc-proposal-fact',
    '.egd-vpc-proposal-reason-input',
    '.egd-vpc-proposal-actions',
    '.egd-vpc-proposal-approve-btn',
    '.egd-vpc-proposal-reject-btn',
    '.egd-vpc-status-badge[data-vpc-status="expired"]',
    '.egd-vpc-lease-fields',
    '.egd-vpc-lease-extend-row',
    '.egd-vpc-lease-extend-btn',
    '.egd-vpc-receipts-summary',
    '.egd-vpc-receipts-filters',
    '.egd-vpc-receipts-outcome-filter',
    '.egd-vpc-receipts-tool-filter',
    '.egd-vpc-receipts-copy-btn',
    '.egd-vpc-receipt-hint',
    '.egd-vpc-chat-search-row',
    '.egd-vpc-chat-search-input',
    '.egd-vpc-chat-load-more-btn',
    '.egd-vpc-chat-msg[data-vpc-msg-highlight="true"]',
    '.egd-vpc-chat-message[data-vpc-msg-highlight="true"]',
    '.egd-vpc-feed-turn-bar',
    '.egd-vpc-feed-turn-tool',
    '.egd-vpc-feed-turn-target',
    '.egd-vpc-feed-turn-btn',
    '.egd-vpc-msg-propose-btn',
  ];
  for (const sel of requiredVpcSelectors) {
    const full = `:root.egd-design-virtual ${sel}`;
    const decl = declarationsFor(W65B_RULES, full);
    assert.ok(Object.keys(decl).length > 0, `Expected CSS declarations for ${full}`);
  }

  // Tabular numerals on counters & receipts summary
  assert.equal(declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-vpc-tab-badge')['font-variant-numeric'], 'tabular-nums');
  assert.equal(declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-vpc-receipts-summary')['font-variant-numeric'], 'tabular-nums');
  assert.equal(declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-vpc-receipt-hint')['font-size'], '11px');

  // All new VPC interactive controls carry canonical DSN-03 :focus-visible
  const vpcFocusControls = [
    '.egd-vpc-proposal-reason-input',
    '.egd-vpc-proposal-approve-btn',
    '.egd-vpc-proposal-reject-btn',
    '.egd-vpc-lease-extend-btn',
    '.egd-vpc-receipts-outcome-filter',
    '.egd-vpc-receipts-tool-filter',
    '.egd-vpc-receipts-copy-btn',
    '.egd-vpc-chat-search-input',
    '.egd-vpc-chat-load-more-btn',
    '.egd-vpc-feed-turn-tool',
    '.egd-vpc-feed-turn-target',
    '.egd-vpc-feed-turn-btn',
    '.egd-vpc-msg-propose-btn',
  ];
  const focusRules = W65B_RULES.filter((r) => r.selectors.some((s) => s.includes(':focus-visible')));
  for (const ctrl of vpcFocusControls) {
    const matched = focusRules.find((r) => r.selectors.some((s) => s.includes(ctrl)));
    assert.ok(matched, `${ctrl} must be covered by a :focus-visible rule`);
    const decl = Object.fromEntries(matched.declarations);
    assert.equal(decl.outline, 'var(--egd-focus-outline)', `${ctrl} :focus-visible outline`);
    assert.equal(decl['outline-offset'], 'var(--egd-focus-outline-offset)', `${ctrl} :focus-visible outline-offset`);
  }

  // Narrow 800x600 4-tab polish inside @media (max-width: 860px)
  const narrowTabs = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-vpc-manager-tabs', '(max-width: 860px)');
  assert.equal(narrowTabs['flex-wrap'], 'nowrap');
  assert.equal(narrowTabs['overflow-x'], 'auto');
  assert.equal(narrowTabs.gap, '4px');
  const narrowTab = declarationsFor(W65B_RULES, ':root.egd-design-virtual .egd-vpc-manager-tab', '(max-width: 860px)');
  assert.equal(narrowTab['white-space'], 'nowrap');
  assert.ok(narrowTab.padding, 'narrow tab compacts padding cleanly');

  // High-contrast & app reduced-motion rules present (system prefers-reduced-motion:reduce stays single-block at L18104)
  assert.ok(hasRuleWithSelectorFragment(W65B_RULES, '.egd-vpc-candidate-badge', '(prefers-contrast: more)').length > 0);
  assert.ok(hasRuleWithSelectorFragment(W65B_RULES, '.egd-widget-bar-fill[data-bar-sign="negative"]', '(prefers-contrast: more)').length > 0);
  assert.ok(hasRuleWithSelectorFragment(W65B_RULES, '[data-egd-motion="reduce"] .egd-vpc-chat-msg[data-vpc-msg-highlight="true"]').length > 0);
});

// ============================================================================
// 5. WCAG AA / AAA Resolved Contrast Across Light, Dark, and High Contrast
// ============================================================================

test('W65B-5: New widget & VPC color pairs pass WCAG AA (Light/Dark) and WCAG AAA/More (prefers-contrast: more)', () => {
  const envs = [
    { label: 'light', scheme: 'light' },
    { label: 'dark', scheme: 'dark' },
    { label: 'light+more', scheme: 'light', contrast: 'more' },
    { label: 'dark+more', scheme: 'dark', contrast: 'more' },
  ];

  for (const env of envs) {
    const props = getEffectiveVirtualProps(env);
    const more = env.contrast === 'more';
    const base = resolveColor('var(--egd-surface-elevated)', props);
    const pairs = [
      ['metric-caption', 'var(--egd-on-surface-variant)', 'var(--egdv-well)', 'text'],
      ['metrics-overflow', 'var(--egd-on-surface-variant)', 'var(--egdv-well)', 'text'],
      ['diverging-negative-bar', more ? 'var(--egd-danger-ink)' : 'color-mix(in srgb, var(--egd-danger-ink) 78%, var(--egd-surface-elevated))', 'var(--egd-surface)', 'ui'],
      ['approval-reason', 'var(--egd-on-surface)', 'var(--egd-surface-elevated)', 'text'],
      ['approval-source-link', 'var(--egd-on-surface)', 'var(--egdv-well)', 'text'],
      ['vpc-candidate-badge', more ? 'var(--egd-on-surface)' : 'var(--egd-warning-ink)', 'var(--egd-note-soft)', 'text'],
      ['vpc-tab-badge', 'var(--egd-on-primary)', more ? 'var(--egd-primary-strong)' : 'var(--egd-primary)', 'text'],
      ['vpc-proposal-fact', 'var(--egd-on-surface)', 'var(--egd-surface)', 'text'],
      ['vpc-proposal-approve', 'var(--egd-on-primary)', more ? 'var(--egd-primary-strong)' : 'var(--egd-primary)', 'text'],
      ['vpc-proposal-reject', 'color-mix(in srgb, var(--egd-danger-ink) 40%, var(--egd-on-surface))', 'var(--egd-danger-bg)', 'text'],
      ['vpc-expired-badge', 'color-mix(in srgb, var(--egd-danger-ink) 40%, var(--egd-on-surface))', 'var(--egd-danger-bg)', 'text'],
      ['vpc-lease-extend-btn', 'var(--egd-on-surface)', 'var(--egd-surface)', 'text'],
      ['vpc-receipts-summary', 'var(--egd-on-surface)', 'var(--egd-window-alt)', 'text'],
      ['vpc-chat-highlight', 'var(--egd-on-surface)', 'color-mix(in srgb, var(--egd-primary-container) 62%, var(--egd-surface-elevated))', 'text'],
    ];
    for (const [name, fgExpr, bgExpr, kind] of pairs) {
      const bg = compositeOver(resolveColor(bgExpr, props), base);
      const fg = compositeOver(resolveColor(fgExpr, props), bg);
      const ratio = contrastRatio(fg, bg);
      const min = kind === 'text' ? (more ? 7.0 : 4.5) : (more ? 4.5 : 3.0);
      assert.ok(ratio >= min, `${env.label} ${name}: contrast ${ratio} < ${min}`);
    }
  }
});

// ============================================================================
// 6. Negative / Mutation Controls
// ============================================================================

test('W65B-6: Negative controls catch raw hex, rgba(), prefers-color-scheme, literal focus offset, overflow:hidden, and unscoped selectors', () => {
  assert.ok(auditWave65bCssBlock(':root.egd-design-virtual .x { color: #123456; }').includes('raw-hex-color'));
  assert.ok(auditWave65bCssBlock(':root.egd-design-virtual .x { background: rgba(0, 0, 0, 0.2); }').includes('raw-color-fn'));
  assert.ok(auditWave65bCssBlock('@media (prefers-color-scheme: dark) { :root.egd-design-virtual .x { color: var(--egd-on-surface); } }').includes('scheme-selector'));
  assert.ok(auditWave65bCssBlock(':root.egd-design-virtual .x:focus-visible { outline: var(--egd-focus-outline); outline-offset: -1px; }').includes('non-canonical-focus-offset:-1px'));
  assert.ok(auditWave65bCssBlock(':root.egd-design-virtual .x { overflow: hidden; }').includes('overflow-hidden'));
  assert.ok(auditWave65bCssBlock('.egd-vpc-tab-badge { font-size: 11px; }').some((v) => v.startsWith('unscoped-selector:')));
});
