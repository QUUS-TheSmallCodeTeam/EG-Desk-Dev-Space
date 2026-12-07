// Z-S3b acceptance tests for the three Z-S1 live-simulation CSS/layout fixes:
// (1) Recovery history modal (.egd-store-list / button.egd-store-row) vertical non-overlap & scrolling
// (2) Maximized card top-bar title badge (.egd-rail-card-badge) width/ellipsis balance at 1200px-1599px
// (3) G1-03 remaining sub-10px font-size rules (.egd-codex-thread-menu-avatar and omnibox security icon wrapper)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules, readRootProperties } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');
const jsPath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');
const css = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');
const js = readFileSync(jsPath, 'utf8').replace(/\r\n/g, '\n');

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const BEGIN = '/* EGD-DESIGN-V9-SIMLAYOUT-BEGIN */';
const END = '/* EGD-DESIGN-V9-SIMLAYOUT-END */';

const allRules = readCssRules(css);

function mediaMatchesWidth(mediaList, widthPx) {
  for (const raw of mediaList) {
    const minMatch = raw.match(/min-width:\s*([\d.]+)px/);
    const maxMatch = raw.match(/max-width:\s*([\d.]+)px/);
    if (minMatch && widthPx < Number(minMatch[1])) return false;
    if (maxMatch && widthPx > Number(maxMatch[1])) return false;
    if (/prefers-color-scheme:\s*dark|prefers-contrast|forced-colors|prefers-reduced-motion|hover:\s*none/.test(raw)) {
      return false;
    }
  }
  return true;
}

function selectorSpecificity(sel) {
  const cleaned = sel
    .replace(/:not\([^)]*\)/g, '')
    .replace(/:is\(([^)]*)\)/g, ' $1 ')
    .replace(/:where\([^)]*\)/g, '');
  const ids = (cleaned.match(/#[A-Za-z0-9_-]+/g) || []).length;
  const classes = (cleaned.match(/\.[A-Za-z0-9_-]+/g) || []).length
    + (cleaned.match(/\[[^\]]+\]/g) || []).length
    + (cleaned.match(/:(?:root|hover|focus-visible|focus-within|active|disabled|first-child|last-child)\b/g) || []).length;
  const tags = (cleaned.match(/(?:^|[\s>+~])([a-zA-Z][a-zA-Z0-9-]*)/g) || []).length;
  return ids * 10000 + classes * 100 + tags;
}

function resolveDeclarations(rules, matcher, { widthPx = 1280 } = {}) {
  const winners = new Map();
  let order = 0;
  for (const rule of rules) {
    if (!mediaMatchesWidth(rule.media, widthPx)) continue;
    for (const sel of rule.selectors) {
      order += 1;
      if (!matcher(sel)) continue;
      const spec = selectorSpecificity(sel);
      for (const [prop, val] of rule.declarations) {
        const prev = winners.get(prop);
        if (!prev || spec > prev.spec || (spec === prev.spec && order >= prev.order)) {
          winners.set(prop, { val, spec, order, sel });
        }
      }
    }
  }
  return Object.fromEntries([...winners.entries()].map(([k, v]) => [k, v.val]));
}

function parseFlexShrink(decls) {
  if (decls['flex-shrink'] != null) return Number(decls['flex-shrink']);
  if (decls.flex != null) {
    const raw = decls.flex.trim();
    if (raw === 'none') return 0;
    const parts = raw.split(/\s+/);
    if (parts.length >= 2) return Number(parts[1]);
  }
  return 1;
}

function resolvePxToken(value, rootProps) {
  if (typeof value !== 'string') return NaN;
  const sub = value.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g, (_, name) => rootProps[name] ?? '');
  const m = sub.trim().match(/^([\d.]+)px$/);
  return m ? Number(m[1]) : NaN;
}

test('Z-S3b block sits inside the canonical virtual look before REVEAL with clean hygiene', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN);
  const lookEnd = css.lastIndexOf(LOOK_END);
  const revealBegin = css.indexOf(REVEAL_BEGIN);
  const begin = css.indexOf(BEGIN);
  const end = css.indexOf(END);
  assert.ok(begin > lookBegin && end > begin && end < revealBegin && revealBegin < lookEnd,
    'EGD-DESIGN-V9-SIMLAYOUT block must sit inside the look before REVEAL');
  assert.equal(css.split('EGD-DESIGN-V9-SIMLAYOUT').length - 1, 2, 'marker appears only once as BEGIN/END pair');
  const block = css.slice(begin, end + END.length);
  assert.equal(/\u2014/.test(block), false, 'no em-dash in block');
  assert.equal(/!important|transition:\s*all/.test(block), false, 'no !important or transition: all');
  const blockRules = readCssRules(block);
  assert.ok(blockRules.length >= 6, 'block defines layout and typography overrides');
  for (const rule of blockRules) {
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(':root.egd-design-virtual'), `selector scoped to canonical look: ${sel}`);
      assert.equal(sel.includes('egd-card-security'), false, 'keeps v9-secure selector invariant intact');
    }
  }
});

test('Z-S3b #1: recovery history modal rows never shrink or overlap vertically inside .egd-store-list', () => {
  const listDecls = resolveDeclarations(allRules, sel =>
    /^\.egd-store-list$|^:root\.egd-design-virtual \.egd-store-panel \.egd-store-list$/.test(sel));
  assert.equal(parseFlexShrink(listDecls), 0, 'list container itself does not collapse inside .egd-store-panel');
  assert.ok(parseFloat(listDecls.gap) >= 4, `list gap should be >= 4px, got ${listDecls.gap}`);
  assert.ok(listDecls['overflow-y'] === 'auto' || listDecls.overflow === 'auto', 'list remains vertically scrollable');
  assert.equal(listDecls['max-height'], '240px', 'list keeps bounded scroll viewport');

  const rowDecls = resolveDeclarations(allRules, sel =>
    /^(?:\.egd-store-panel button\.egd-store-row|\.egd-store-panel button|:root\.egd-design-virtual \.egd-store-panel button\.egd-store-row)$/.test(sel));
  assert.equal(parseFlexShrink(rowDecls), 0, `store rows must have flex-shrink: 0 (got flex=${rowDecls.flex}, flex-shrink=${rowDecls['flex-shrink']})`);
  const minHeight = parseFloat(rowDecls['min-height']);
  assert.ok(Number.isFinite(minHeight) && minHeight >= 40, `row min-height must override 0 and be >= 40px, got ${rowDecls['min-height']}`);
  assert.equal(rowDecls.height, 'auto', 'row grows naturally with multi-line content');
  assert.equal(rowDecls['box-sizing'], 'border-box', 'row sizing includes padding and border');
  assert.ok(parseFloat(rowDecls['row-gap']) >= 4, `row-gap between timestamp and meta lines must be >= 4px, got ${rowDecls['row-gap']}`);
  assert.ok(parseFloat(rowDecls['line-height']) >= 1.35, `line-height must be >= 1.35 for Korean readability, got ${rowDecls['line-height']}`);

  // Simulate 12 two-line recovery history rows inside the 240px scroll container:
  const rowCount = 12;
  const lineH = 12 * parseFloat(rowDecls['line-height']);
  const padParts = String(rowDecls.padding || '0').split(/\s+/).map(parseFloat);
  const padY = (padParts[0] || 0) * 2;
  const intrinsicRowHeight = Math.max(minHeight, lineH * 2 + parseFloat(rowDecls['row-gap']) + padY + 2);
  const gap = parseFloat(listDecls.gap);
  const renderedRowHeight = parseFlexShrink(rowDecls) === 0 ? intrinsicRowHeight : Math.max(minHeight, (240 - gap * (rowCount - 1)) / rowCount);
  assert.ok(renderedRowHeight >= intrinsicRowHeight, `row height ${renderedRowHeight} must fit its 2-line content ${intrinsicRowHeight} without overlap`);
  const totalHeight = rowCount * renderedRowHeight + (rowCount - 1) * gap;
  assert.ok(totalHeight > 240, `12 rows (${totalHeight.toFixed(1)}px) scroll inside the 240px viewport instead of crushing`);
});

test('Z-S3b #2: maximized card top-bar badge preserves readable title beside state at 1200px-1599px without colliding', () => {
  const badgeDecls1280 = resolveDeclarations(allRules, sel =>
    /^(?:\.egd-rail-card-badge|button\.egd-rail-card-badge|:root\.egd-design-virtual\.egd-card-fullscreen-active #egd-desk-rail button\.egd-rail-card-badge)$/.test(sel),
    { widthPx: 1280 });
  const nameDecls1280 = resolveDeclarations(allRules, sel =>
    /^(?:\.egd-rail-card-badge-name|:root\.egd-design-virtual\.egd-card-fullscreen-active #egd-desk-rail \.egd-rail-card-badge-name)$/.test(sel),
    { widthPx: 1280 });
  const stateDecls1280 = resolveDeclarations(allRules, sel =>
    /^(?:\.egd-rail-card-badge-state|:root\.egd-design-virtual\.egd-card-fullscreen-active #egd-desk-rail \.egd-rail-card-badge-state)$/.test(sel),
    { widthPx: 1280 });
  const leftDecls1280 = resolveDeclarations(allRules, sel =>
    /^(?:\.egd-rail-left|:root\.egd-design-virtual\.egd-card-fullscreen-active #egd-desk-rail \.egd-rail-left)$/.test(sel),
    { widthPx: 1280 });
  const centerDecls1280 = resolveDeclarations(allRules, sel =>
    /^(?:\.egd-rail-center|:root\.egd-design-virtual\.egd-card-fullscreen-active #egd-desk-rail \.egd-rail-center)$/.test(sel),
    { widthPx: 1280 });

  assert.equal(leftDecls1280['max-width'], 'none', `maximized .egd-rail-left at 1280px must lift the calc(50% - 224px) cap, got ${leftDecls1280['max-width']}`);
  assert.equal(centerDecls1280.position, 'static', `maximized .egd-rail-center at 1280px must flow beside .egd-rail-left, got ${centerDecls1280.position}`);
  assert.ok(parseFloat(badgeDecls1280['min-width']) >= 132, `badge min-width at 1280px must preserve title room (>= 132px), got ${badgeDecls1280['min-width']}`);
  assert.equal(nameDecls1280['text-overflow'], 'ellipsis', 'long card title truncates cleanly with ellipsis');
  assert.equal(nameDecls1280.overflow, 'hidden');
  assert.equal(parseFlexShrink(stateDecls1280), 0, 'state suffix stays intact');

  // Top-bar width budget at 1280px and 1200px (with dirty badge + focus view button + right toolbar):
  const clampMatch = String(badgeDecls1280['max-width'] || '').match(/clamp\(\s*([\d.]+)px,\s*([\d.]+)vw,\s*([\d.]+)px\s*\)/);
  assert.ok(clampMatch, `badge max-width uses responsive clamp(), got ${badgeDecls1280['max-width']}`);
  const [, cMin, cVw, cMax] = clampMatch.map(Number);
  for (const viewportW of [1200, 1280, 1440]) {
    const usable = viewportW - 28 - 24;
    const badgeMax = Math.max(cMin, Math.min(cMax, viewportW * (cVw / 100)));
    const leftNeed = 64 + 206 + 14 + badgeMax + 4 + 60;
    const rightNeed = 336;
    const centerAvail = usable - leftNeed - rightNeed;
    assert.ok(badgeMax - 84 >= 120, `at ${viewportW}px badge gives >= 120px to title (total ${badgeMax}px)`);
    assert.ok(centerAvail >= 200, `at ${viewportW}px search center keeps >= 200px (${centerAvail}px) with zero collision`);
  }
});

test('Z-S3b #3 (G1-03): remaining sub-10px rules resolve to >= 10px under default look without changing SVG icon size', () => {
  for (const scheme of ['light', 'dark']) {
    const rootProps = readRootProperties(css, { scheme });
    assert.equal(rootProps['--egd-text-2xs'], '10px', `${scheme} --egd-text-2xs is 10px`);

    const avatarDecls = resolveDeclarations(allRules, sel =>
      /^(?:\.egd-codex-thread-menu-avatar|:root\.egd-design-virtual \.egd-codex-thread-menu-avatar)$/.test(sel));
    const avatarPx = resolvePxToken(avatarDecls['font-size'], rootProps);
    assert.ok(avatarPx >= 10, `${scheme} .egd-codex-thread-menu-avatar font-size must be >= 10px, got ${avatarDecls['font-size']}`);

    const secNormalDecls = resolveDeclarations(allRules, sel =>
      /^(?:\.egd-card-omnibox-icon|\.egd-card-security|:root\.egd-design-virtual \.egd-browser-card \.egd-card-omnibox > \.egd-card-omnibox-icon)$/.test(sel));
    const secNormalPx = resolvePxToken(secNormalDecls['font-size'], rootProps);
    assert.ok(secNormalPx >= 10, `${scheme} omnibox security icon font-size must be >= 10px, got ${secNormalDecls['font-size']}`);

    const secPresDecls = resolveDeclarations(allRules, sel =>
      /^(?:\.egd-card-omnibox-icon|\.egd-card-security|\.egd-browser-card\[data-egd-browser-presentation\] \.egd-card-omnibox-icon|\.egd-browser-card\[data-egd-browser-presentation\] \.egd-card-security|:root\.egd-design-virtual \.egd-browser-card(?:\[data-egd-browser-presentation\])? \.egd-card-omnibox > \.egd-card-omnibox-icon)$/.test(sel));
    assert.match(String(secPresDecls['font-size'] || ''), /^max\(var\(--egd-text-2xs\),\s*calc\(var\(--egd-text-2xs\) \* var\(--egd-browser-ui-scale\)\)\)$/,
      `${scheme} presentation-mode omnibox security icon must clamp at >= 10px, got ${secPresDecls['font-size']}`);
  }

  // Confirm the security icon lives directly inside .egd-card-omnibox and its SVG retains explicit 13px geometry:
  assert.ok(js.includes("class: 'egd-card-omnibox-icon egd-card-security'"), 'security icon element has both classes');
  assert.ok(js.includes("el('div', { class: 'egd-card-omnibox' },\n        securityIcon,"), 'security icon is direct child of .egd-card-omnibox');
  const svgIconDecls = resolveDeclarations(allRules, sel => sel === '.egd-card-omnibox-icon .egd-ui-icon');
  assert.equal(svgIconDecls.width, '13px');
  assert.equal(svgIconDecls.height, '13px');
});
