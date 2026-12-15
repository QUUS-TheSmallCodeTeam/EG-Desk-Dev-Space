// Round 20261215 lane R8BFIX (L4) — 임시 이름: egdesk-semantic-level-css-geometry.test.mjs
// Locks the CSS invariant relied upon by r6m1fix (df213145) in EGDeskCardChromeLayer.sys.mjs:
// the outline/marker semantic-level card rules in overlay/CSS/eg-desk-surface.uc.css (lines 437-460)
// must not change the outer card box size or position, so cached world rects remain identical to measured rects.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');

// 임시 이름 (round 20261215 R8BFIX): CSS properties that can alter the outer card box size or position
const FORBIDDEN_GEOMETRY_PROPS = new Set([
  'width', 'min-width', 'max-width',
  'height', 'min-height', 'max-height',
  'inline-size', 'min-inline-size', 'max-inline-size',
  'block-size', 'min-block-size', 'max-block-size',
  'top', 'left', 'right', 'bottom',
  'inset', 'inset-inline', 'inset-inline-start', 'inset-inline-end',
  'inset-block', 'inset-block-start', 'inset-block-end',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'margin-inline', 'margin-inline-start', 'margin-inline-end',
  'margin-block', 'margin-block-start', 'margin-block-end',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'padding-inline', 'padding-inline-start', 'padding-inline-end',
  'padding-block', 'padding-block-start', 'padding-block-end',
  'border', 'border-width', 'border-style', 'box-sizing',
  'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-inline', 'border-inline-width', 'border-inline-start', 'border-inline-start-width', 'border-inline-end', 'border-inline-end-width',
  'border-block', 'border-block-width', 'border-block-start', 'border-block-start-width', 'border-block-end', 'border-block-end-width',
  'transform', 'transform-origin', 'translate', 'scale', 'rotate', 'zoom',
  'position', 'display', 'aspect-ratio',
  'contain-intrinsic-size', 'contain-intrinsic-width', 'contain-intrinsic-height',
]);

const NESTED_RULE_AT_RULES = new Set(['media', 'supports', 'layer', 'container', 'scope', 'document', '-moz-document']);

// 임시 이름 (round 20261215 R8BFIX): strip CSS comments outside quoted strings
function stripCssComments(cssText) {
  const chunks = [];
  let chunkStart = 0;
  let i = 0;
  let quote = null;
  while (i < cssText.length) {
    const ch = cssText[i];
    if (quote) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      chunks.push(cssText.slice(chunkStart, i), ' ');
      const end = cssText.indexOf('*/', i + 2);
      if (end === -1) { chunkStart = cssText.length; break; }
      i = end + 2;
      chunkStart = i;
      continue;
    }
    i += 1;
  }
  if (chunkStart < cssText.length) chunks.push(cssText.slice(chunkStart));
  return chunks.join('');
}

// 임시 이름 (round 20261215 R8BFIX): extract style rules (including inside @media/@supports/@layer)
function parseStyleRules(cssText, out = []) {
  let i = 0;
  const n = cssText.length;
  const skipWs = () => { while (i < n && /\s/.test(cssText[i])) i += 1; };
  const readBalancedBlock = () => {
    // Assumes cssText[i] === '{'
    i += 1;
    const start = i;
    let depth = 1;
    let quote = null;
    while (i < n && depth > 0) {
      const ch = cssText[i];
      if (quote) {
        if (ch === '\\') { i += 2; continue; }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; i += 1; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      i += 1;
    }
    return cssText.slice(start, i - 1);
  };

  while (i < n) {
    skipWs();
    if (i >= n) break;
    const headerStart = i;
    let quote = null;
    let paren = 0;
    let bracket = 0;
    while (i < n) {
      const ch = cssText[i];
      if (quote) {
        if (ch === '\\') { i += 2; continue; }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; i += 1; continue; }
      if (ch === '(') paren += 1;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      else if (ch === '[') bracket += 1;
      else if (ch === ']') bracket = Math.max(0, bracket - 1);
      else if (paren === 0 && bracket === 0 && (ch === '{' || ch === ';')) break;
      i += 1;
    }
    if (i >= n) break;
    const header = cssText.slice(headerStart, i).trim();
    if (cssText[i] === ';') {
      i += 1;
      continue;
    }
    const body = readBalancedBlock();
    if (header.startsWith('@')) {
      const atName = (header.match(/^@([a-z-]+)/i)?.[1] || '').toLowerCase();
      if (NESTED_RULE_AT_RULES.has(atName)) parseStyleRules(body, out);
      continue;
    }
    if (header) out.push({ selector: header, body });
  }
  return out;
}

// 임시 이름 (round 20261215 R8BFIX): split a CSS selector list by top-level commas
function splitTopLevelCommas(selectorList) {
  const parts = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let quote = null;
  for (let i = 0; i < selectorList.length; i += 1) {
    const ch = selectorList[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    else if (ch === ',' && paren === 0 && bracket === 0) {
      parts.push(selectorList.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(selectorList.slice(start).trim());
  return parts.filter(Boolean);
}

// 임시 이름 (round 20261215 R8BFIX): return the rightmost (subject) compound selector
function subjectCompoundSelector(selector) {
  let paren = 0;
  let bracket = 0;
  let quote = null;
  let lastSplit = -1;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    else if (paren === 0 && bracket === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) {
      lastSplit = i;
    }
  }
  return selector.slice(lastSplit + 1).trim();
}

// 임시 이름 (round 20261215 R8BFIX): true when a selector targets the card box itself at outline/marker semantic level (not children or pseudo-elements)
function targetsOutlineOrMarkerCardBox(selector) {
  const subject = subjectCompoundSelector(selector);
  if (!/data-egd-semantic-level/i.test(subject)) return false;
  // Strip attribute brackets before checking for pseudo-elements (::after, ::before, etc.)
  const withoutAttrs = subject.replace(/\[[^\]]*\]/g, '');
  if (withoutAttrs.includes('::') || /:(?:before|after)\b/i.test(withoutAttrs)) return false;
  // Match explicit outline/marker attribute values, bare [data-egd-semantic-level], or :not([data-egd-semantic-level="detail"])
  return /data-egd-semantic-level\s*(?:[~|^$*]?=)\s*["']?(?:outline|marker)["']?/i.test(subject)
    || /\[data-egd-semantic-level\]/i.test(subject)
    || /:not\([^)]*data-egd-semantic-level\s*=\s*["']?detail["']?[^)]*\)/i.test(subject);
}

// 임시 이름 (round 20261215 R8BFIX): parse property names from a CSS declaration block
function parseDeclarationProps(body) {
  const props = [];
  let start = 0;
  let paren = 0;
  let quote = null;
  const pushDecl = raw => {
    const decl = raw.trim();
    if (!decl) return;
    const colon = decl.indexOf(':');
    if (colon <= 0) return;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    if (prop) props.push({ prop, decl });
  };
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === ';' && paren === 0) {
      pushDecl(body.slice(start, i));
      start = i + 1;
    }
  }
  pushDecl(body.slice(start));
  return props;
}

// 임시 이름 (round 20261215 R8BFIX): asserts that outline/marker card-box rules never alter box size or position
function assertSemanticLevelCardGeometryInvariant(cssText) {
  const rules = parseStyleRules(stripCssComments(cssText));
  const matched = [];
  const violations = [];
  for (const rule of rules) {
    const cardSelectors = splitTopLevelCommas(rule.selector).filter(targetsOutlineOrMarkerCardBox);
    if (!cardSelectors.length) continue;
    const decls = parseDeclarationProps(rule.body);
    matched.push({ selectors: cardSelectors, decls });
    for (const { prop, decl } of decls) {
      if (FORBIDDEN_GEOMETRY_PROPS.has(prop)) {
        violations.push({ selector: cardSelectors.join(', '), prop, decl });
      }
    }
  }
  assert.ok(matched.length > 0, 'expected at least one outline/marker card-box rule in CSS');
  const joinedSelectors = matched.flatMap(m => m.selectors).join('\n');
  assert.match(joinedSelectors, /data-egd-semantic-level\s*=\s*["']?outline["']?/i, 'outline card-box rule must exist');
  assert.match(joinedSelectors, /data-egd-semantic-level\s*=\s*["']?marker["']?/i, 'marker card-box rule must exist');
  assert.deepEqual(
    violations,
    [],
    `r6m1fix outline/marker card cache invariant violated: card-box rules must not change geometry properties: ${JSON.stringify(violations)}`,
  );
  return matched;
}

test('R8BFIX L4: outline/marker card-box CSS rules in eg-desk-surface.uc.css do not change box size or position', () => {
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const matched = assertSemanticLevelCardGeometryInvariant(css);
  assert.equal(matched.length, 1, 'only the base outline/marker card-box rule currently targets the card itself');
  const propNames = matched[0].decls.map(d => d.prop);
  assert.ok(propNames.includes('background') && propNames.includes('border-color'), `expected paint-only declarations, got ${propNames.join(', ')}`);
});

test('R8BFIX L4 negative control: inserting geometry properties into a CSS copy fails the invariant', () => {
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const anchor = '#egd-canvas-layer > .egd-canvas-card:is([data-egd-semantic-level="outline"], [data-egd-semantic-level="marker"]) {';
  assert.ok(css.includes(anchor), 'anchor outline/marker card rule exists in eg-desk-surface.uc.css');

  const forbiddenSamples = [
    'width: 120px !important;',
    'height: 80px !important;',
    'min-width: 60px;',
    'max-height: 40px;',
    'top: 4px;',
    'left: 4px;',
    'right: 0;',
    'bottom: 0;',
    'inset: 0;',
    'margin: 2px;',
    'padding: 8px;',
    'border-width: 2px;',
    'border: 2px solid red;',
    'transform: scale(0.5);',
    'scale: 0.5;',
    'zoom: 0.5;',
    'position: fixed;',
    'display: none;',
  ];
  for (const sample of forbiddenSamples) {
    const mutated = css.replace(anchor, `${anchor}\n  ${sample}`);
    assert.throws(
      () => assertSemanticLevelCardGeometryInvariant(mutated),
      /r6m1fix outline\/marker card cache invariant violated/,
      `mutating outline/marker rule with "${sample}" must fail`,
    );
  }

  // Appended standalone rule and @media-nested rule targeting outline/marker card must also fail
  const appended = `${css}\n.egd-canvas-card[data-egd-semantic-level="marker"] { width: 32px; }\n`;
  assert.throws(
    () => assertSemanticLevelCardGeometryInvariant(appended),
    /r6m1fix outline\/marker card cache invariant violated/,
    'appended marker card rule with width must fail',
  );
  const inMedia = `${css}\n@media (min-width: 1px) { #egd-canvas-layer > .egd-canvas-card[data-egd-semantic-level="outline"] { transform: translateX(2px); } }\n`;
  assert.throws(
    () => assertSemanticLevelCardGeometryInvariant(inMedia),
    /r6m1fix outline\/marker card cache invariant violated/,
    '@media-nested outline card rule with transform must fail',
  );

  // Child and pseudo-element rules remain excluded (do not false-fail)
  const childRuleCopy = `${css}\n#egd-canvas-layer > .egd-canvas-card[data-egd-semantic-level="marker"] > .egd-semantic-proxy { width: 24px; display: flex; }\n`;
  assert.doesNotThrow(() => assertSemanticLevelCardGeometryInvariant(childRuleCopy));
});
