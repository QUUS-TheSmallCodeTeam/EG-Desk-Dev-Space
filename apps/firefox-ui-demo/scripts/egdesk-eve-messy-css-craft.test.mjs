// Wave 2 messy-desk CSS craft & Wave 1/2 component styling invariants:
// Verifies EGD-DESIGN-V9-EVEMESSYCRAFT inside EGD-DESIGN-VIRTUAL:
// (1) Strict CSS contract (zero !important, zero raw hex/rgb/rgba, zero raw numeric opacity,
//     zero #NNN in comments, zero backdrop-filter, zero em-dash, canonical focus & disabled rules);
// (2) All 7 visual-audit fixes and Wave 1/2 component selectors present;
// (3) WCAG AA >= 4.5:1 contrast in both light and dark schemes for key CTAs and high-pressure tint;
// (4) High-contrast and reduced-motion parity blocks present.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compositeOver,
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');
const css = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const BEGIN = '/* EGD-DESIGN-V9-EVEMESSYCRAFT-BEGIN */';
const END = '/* EGD-DESIGN-V9-EVEMESSYCRAFT-END */';

const start = css.indexOf(BEGIN);
const end = css.indexOf(END);
const block = start >= 0 && end > start ? css.slice(start, end + END.length) : '';
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const bare = stripComments(block);

test('EVEMESSYCRAFT block sits inside EGD-DESIGN-VIRTUAL right before REVEAL and obeys strict CSS hygiene', () => {
  assert.ok(start > css.indexOf(LOOK_BEGIN), 'block starts inside EGD-DESIGN-VIRTUAL');
  assert.ok(end > start && end < css.indexOf(REVEAL_BEGIN), 'block ends before V9-REVEAL');
  assert.ok(css.indexOf(REVEAL_BEGIN) < css.indexOf(LOOK_END), 'REVEAL stays before EGD-DESIGN-VIRTUAL-END');

  assert.doesNotMatch(bare, /!important/, 'zero !important');
  assert.doesNotMatch(bare, /backdrop-filter/, 'zero backdrop-filter');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b/, 'zero raw hex colors');
  assert.doesNotMatch(bare, /\brgba?\s*\(/i, 'zero raw rgb/rgba colors');
  assert.doesNotMatch(bare, /\bhsla?\s*\(|\boklch\s*\(/i, 'zero raw hsl/oklch colors');
  assert.doesNotMatch(bare, /\bopacity\s*:\s*\d|\bopacity\s*:\s*\./, 'zero raw numeric opacity literals');
  assert.doesNotMatch(block, /\u2014/, 'zero em-dash characters');

  const comments = [...block.matchAll(/\/\*[\s\S]*?\*\//g)].map((m) => m[0]).join('\n');
  assert.doesNotMatch(comments, /#[0-9]+\b/, 'zero #NNN references in CSS comments');

  const rules = readCssRules(block);
  assert.ok(rules.length >= 40, `expected rich craft rule coverage, got ${rules.length}`);
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(':root.egd-design-virtual'), `unscoped selector: ${sel}`);
    }
    for (const [prop, val] of rule.declarations) {
      if (prop === 'outline-offset') {
        assert.equal(val, 'var(--egd-focus-outline-offset)', `canonical outline-offset on ${rule.selectors.join(', ')}`);
      }
      if (prop === 'opacity') {
        assert.match(val, /^var\(--egd-opacity-/, `token opacity only on ${rule.selectors.join(', ')}: ${val}`);
      }
    }
  }
});

test('EVEMESSYCRAFT fixes all 5-screen messy-desk visual defects and styles Wave 1/2 components', () => {
  // 1. P0 item 1: hide collapsed side-dock edge tab in Focus Mode
  assert.match(bare, /:root\.egd-design-virtual:is\(\.egd-card-focus-active,\s*\.egd-card-focus-stage\)\s+#egd-side-dock-collapsed-tab\s*\{\s*display:\s*none;\s*\}/);

  // 2. P0 item 2 & P1 item 3: Side-Dock Stack deduplicated headers + compact chat composer
  assert.ok(bare.includes('.egd-side-dock-stage[data-layout="stack"]'));
  assert.ok(bare.includes('.egd-codex-thread-active-head'));
  assert.ok(bare.includes('.egd-file-card-header'));
  assert.ok(bare.includes('.egd-codex-input-row'));

  // 3. P1 item 5: Ontology Human Map rounded topics, overflow guard, bottom clearance, merge contrast
  assert.ok(bare.includes('.egd-ontology-human-topic:is(.egd-ontology-human-topic-active, [aria-selected="true"])'));
  assert.ok(bare.includes('.egd-ontology-human-columns'));
  assert.ok(bare.includes('overflow-x: hidden;'));
  assert.ok(bare.includes('.egd-ontology-human-merge-hint'));
  assert.ok(bare.includes('.egd-ontology-human-merge-btn'));

  // 4. P1 item 6: Settings tab bottom border, content top clearance, disabled button legibility
  assert.ok(bare.includes('.egd-settings-tabs'));
  assert.ok(bare.includes('border-bottom: 1px solid var(--egd-outline-variant);'));
  assert.ok(bare.includes('.egd-settings-content'));
  assert.ok(bare.includes('[disabled]:not(:focus-visible)'));

  // 5. P1 item 7: Resource popover width, brief CTA pill, and high-pressure tint
  assert.ok(bare.includes('#egd-resource-detail'));
  assert.ok(bare.includes('min-width: 276px;'));
  assert.ok(bare.includes('.egd-resource-brief-btn'));
  assert.ok(bare.includes('.egd-resource-utilization-brief-btn'));
  assert.ok(bare.includes('[data-pressure="high"]'));

  // 6. P2 item 8 & item 9: Focus Mode borderless fullscreen + focus bar hairline + stack overflow pill
  assert.ok(bare.includes('.egd-card-fullscreen'));
  assert.ok(bare.includes('border-width: 0;'));
  assert.ok(bare.includes('.egd-focus-bar'));
  assert.ok(bare.includes('[data-overflow-action="switch-tabs"]'));
  assert.ok(bare.includes('.egd-side-dock-stack-summary'));

  // 7. Wave 1/2 components: Spatial Brief tour HUD + node states + frame header grab + Ontology timeline & cleanup pill
  assert.ok(bare.includes('.egd-brief-spatial-frame-header'));
  assert.ok(bare.includes('cursor: grab;'));
  assert.ok(bare.includes('.egd-brief-spatial-tour-hud'));
  assert.ok(bare.includes('.egd-brief-spatial-node[data-tour-active="true"]'));
  assert.ok(bare.includes('.egd-brief-spatial-node[data-tour-dim="true"]'));
  assert.ok(bare.includes('.egd-ontology-resource-timeline'));
  assert.ok(bare.includes('.egd-ontology-cleanup-pill'));

  // 8. Reduced-motion & high-contrast parity
  assert.ok(bare.includes('@media (prefers-reduced-motion: no-preference)'));
  assert.ok(bare.includes('@media (prefers-contrast: more), (forced-colors: active)'));
});

test('EVEMESSYCRAFT Wave 4 fixes viewport-fixed tour HUD, 3-column resource timeline, ontology 0px overflow, settings scroll buffer, and quota no-wrap', () => {
  const rules = readCssRules(block);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.some((m) => m.includes('prefers-contrast: more')));
  const declMap = (rule) => Object.fromEntries(rule ? rule.declarations : []);

  // 1. Screen 06: viewport-fixed 1:1 Spatial Prezi Tour HUD
  const hudRule = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-tour-hud'));
  assert.ok(hudRule, 'tour HUD rule present');
  const hud = declMap(hudRule);
  assert.equal(hud.position, 'fixed');
  assert.equal(hud.bottom, '76px');
  assert.equal(hud.left, '50%');
  assert.equal(hud.transform, 'translateX(-50%)');
  assert.equal(hud['z-index'], '100080');

  // 2. Screen 07: 3-column resource timeline grid + cleared topic underline when global timeline active
  const rtRule = plain.find((r) => r.selectors.some((s) => s.endsWith('.egd-ontology-resource-timeline')));
  assert.ok(rtRule, 'resource timeline rule present');
  const rt = declMap(rtRule);
  assert.equal(rt.display, 'grid');
  assert.equal(rt['grid-template-columns'], 'repeat(3, minmax(0, 1fr))');
  assert.equal(rt.gap, '12px');
  assert.equal(rt['align-items'], 'start');
  assert.equal(rt['padding-bottom'], '32px');

  const clearTopicRule = plain.find((r) =>
    r.selectors.some((s) => s.includes('.egd-ontology-human[data-resource-timeline-active="true"]') && s.includes('.egd-ontology-human-topic')),
  );
  assert.ok(clearTopicRule, 'global resource timeline clears active topic underline');
  const clearTopic = declMap(clearTopicRule);
  assert.equal(clearTopic['border-bottom-color'], 'transparent');
  assert.equal(clearTopic.background, 'transparent');

  // 3. Screen 04/07: eliminate 4px ontology card horizontal overflow + generous bottom clearance
  const resizeEast = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-ontology-card > .egd-card-resize-hit-e'));
  assert.ok(resizeEast, 'ontology card east resize handle clamped flush inside card');
  assert.equal(declMap(resizeEast).right, '0');

  const ontoMain = declMap(plain.find((r) => r.selectors.some((s) => s.endsWith('.egd-ontology-human-main'))));
  assert.equal(ontoMain['padding-bottom'], '32px');
  assert.equal(ontoMain['scroll-padding-bottom'], '32px');
  assert.equal(ontoMain['box-sizing'], 'border-box');

  const ontoSlice = declMap(plain.find((r) => r.selectors.some((s) => s.endsWith('.egd-ontology-human-slice'))));
  assert.equal(ontoSlice['padding-bottom'], '32px');
  assert.equal(ontoSlice['box-sizing'], 'border-box');

  // 4. Screen 05: Settings Tab 4 clean scroll separation + .egd-resource-quota-more no-wrap
  const settingsTabs = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-settings-tabs')));
  assert.equal(settingsTabs['flex-shrink'], '0');
  assert.equal(settingsTabs.position, 'relative');
  assert.equal(settingsTabs['z-index'], '2');

  const settingsTabsFade = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-settings-tabs::after'));
  assert.ok(settingsTabsFade, 'settings tabs top scroll-fade buffer present');
  assert.equal(declMap(settingsTabsFade)['pointer-events'], 'none');
  assert.ok(
    contrast.some((r) => r.selectors.includes(':root.egd-design-virtual .egd-settings-tabs::after') && declMap(r).background === 'none'),
    'high-contrast clears settings tabs top scroll-fade',
  );

  const settingsContent = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-settings-content')));
  assert.equal(settingsContent['overflow-y'], 'auto');
  assert.equal(settingsContent.flex, '1 1 auto');
  assert.equal(settingsContent['min-height'], '0');
  assert.equal(settingsContent['padding-top'], '16px');
  assert.equal(settingsContent['scroll-padding-top'], '16px');

  const quotaMore = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-resource-quota-more')));
  assert.equal(quotaMore['white-space'], 'nowrap');

  // 5. Final polish: Korean word-break on resource popover explanation text, Settings card 0px resize overflow, Cmd+K action badge
  const utilText = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual :is(#egd-resource-detail, .egd-resource-detail) .egd-resource-utilization-text')));
  assert.equal(utilText['word-break'], 'keep-all');
  assert.equal(utilText['overflow-wrap'], 'break-word');

  const settingsResizeEast = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-settings-card > .egd-card-resize-hit-e'));
  const settingsResizeWest = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-settings-card > .egd-card-resize-hit-w'));
  const settingsResizeSouth = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-settings-card > .egd-card-resize-hit-s'));
  const settingsResizeNorth = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-settings-card > .egd-card-resize-hit-n'));
  assert.equal(declMap(settingsResizeEast).right, '0');
  assert.equal(declMap(settingsResizeWest).left, '0');
  assert.equal(declMap(settingsResizeSouth).bottom, '0');
  assert.equal(declMap(settingsResizeNorth).top, '0');

  const cmdkActionBadge = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-rail-search-results .egd-rail-search-type-action')));
  assert.equal(cmdkActionBadge.background, 'var(--egd-primary-container)');
  assert.equal(cmdkActionBadge.color, 'var(--egd-on-surface)');
  assert.ok(
    contrast.some((r) => r.selectors.includes(':root.egd-design-virtual #egd-rail-search-results .egd-rail-search-type-action')),
    'high-contrast covers Cmd+K quick-action badge',
  );
});

test('EVEMESSYCRAFT CTA and high-pressure token pairs pass WCAG AA >= 4.5:1 in light and dark schemes', () => {
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(css, { scheme });
    const elevated = resolveColor('var(--egd-surface-elevated)', props);
    const primary = resolveColor('var(--egd-primary)', props);
    const onPrimary = resolveColor('var(--egd-on-primary)', props);
    const primaryContainer = compositeOver(resolveColor('var(--egd-primary-container)', props), elevated);
    const onSurface = resolveColor('var(--egd-on-surface)', props);
    const dangerInk = compositeOver(resolveColor('var(--egd-danger-ink)', props), elevated);
    const postItBg = resolveColor('color-mix(in srgb, var(--egd-note) 82%, var(--egd-surface-elevated))', props);

    assert.ok(
      contrastRatio(onSurface, primaryContainer) >= 4.5,
      `${scheme}: --egd-on-surface on --egd-primary-container >= 4.5`
    );
    assert.ok(
      contrastRatio(dangerInk, elevated) >= 4.5,
      `${scheme}: --egd-danger-ink on --egd-surface-elevated >= 4.5`
    );
    assert.ok(
      contrastRatio(onPrimary, primary) >= 4.5,
      `${scheme}: --egd-on-primary on --egd-primary (Drag-to-Snap pill) >= 4.5`
    );
    assert.ok(
      contrastRatio(onSurface, postItBg) >= 4.5,
      `${scheme}: --egd-on-surface on warm Post-it card >= 4.5`
    );
  }
});

test('EVEMESSYCRAFT Physical-World Drag-to-Snap, Spatial Brief Icons, Edge Port, Warm Post-it, Chat Drop Glow & Visual Ontology Graph CSS', () => {
  const rules = readCssRules(block);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.some((m) => m.includes('prefers-contrast: more')));
  const declMap = (rule) => Object.fromEntries(rule ? rule.declarations : []);

  // 1. Unmistakable Drag-to-Snap translucent glass rect & high-contrast pill
  const snapRect = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-drag-snap-preview .egd-drag-snap-preview-rect')));
  assert.equal(snapRect.border, '2.5px solid var(--egd-primary)');
  assert.equal(snapRect.outline, '3px solid color-mix(in srgb, var(--egd-primary) 20%, transparent)');
  assert.equal(
    snapRect.background,
    'color-mix(in srgb, var(--egd-primary) 26%, color-mix(in srgb, var(--egd-primary-container) 48%, transparent))',
  );

  const snapPill = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-drag-snap-preview .egd-drag-snap-preview-pill')));
  assert.equal(snapPill.background, 'var(--egd-primary)');
  assert.equal(snapPill.color, 'var(--egd-on-primary)');
  assert.equal(snapPill['font-weight'], '650');
  assert.equal(bare.includes('.egd-drag-snap-preview-hint'), false, 'zero keyboard-combo hint CSS remains');

  // 2. Minimal icon-first Spatial Brief header controls (28x28 rounded-pill)
  const iconBtn = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-icon-btn')));
  assert.equal(iconBtn.width, '28px');
  assert.equal(iconBtn.height, '28px');
  assert.equal(iconBtn['border-radius'], 'var(--egdv-radius-pill)');

  // 3. Tactile 12px card-edge connector port, dashed rubber-band arrow & open card drop target
  const port = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-node .egd-brief-spatial-port')));
  assert.equal(port.width, '12px');
  assert.equal(port.height, '12px');
  assert.equal(port.border, '2px solid var(--egd-primary)');
  assert.equal(port.background, 'var(--egd-surface-elevated)');
  assert.ok(bare.includes('.egd-brief-spatial-rubber-edge'), 'rubber-band SVG edge styled');
  assert.ok(bare.includes('.egd-card-link-drop-target'), 'open card link drop target ring styled');

  // 4. Warm Post-it memo card surface
  const postIt = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-node[data-user-note="true"]')));
  assert.equal(postIt['border-color'], 'var(--egd-note-line)');
  assert.equal(postIt.background, 'color-mix(in srgb, var(--egd-note) 82%, var(--egd-surface-elevated))');

  // 5. Chat Drop-to-Discuss visual glow
  const chatDrop = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual :is(#egd-side-dock, .egd-chat-card).egd-chat-drop-active')));
  assert.equal(chatDrop['border-color'], 'var(--egd-primary)');
  assert.equal(chatDrop.outline, '2.5px solid var(--egd-primary)');
  assert.equal(chatDrop['outline-offset'], 'var(--egd-focus-outline-offset)');

  // 6. Visual Graph Ontology segmented view switcher & graph canvas framing
  const viewSwitch = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-ontology-view-switch')));
  assert.equal(viewSwitch.display, 'inline-flex');
  assert.equal(viewSwitch['border-radius'], 'var(--egdv-radius-pill)');
  assert.ok(bare.includes('.egd-ontology-card:has(.egd-ontology-view-switch) .egd-ontology-v2-svg'), 'Obsidian-style visual graph SVG framing present');

  // 7. High-contrast parity covers all new physical-world affordances
  assert.ok(contrast.some((r) => r.selectors.includes(':root.egd-design-virtual #egd-drag-snap-preview .egd-drag-snap-preview-pill')));
  assert.ok(contrast.some((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-icon-btn')));
  assert.ok(contrast.some((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-node[data-user-note="true"]')));
  assert.ok(contrast.some((r) => r.selectors.includes(':root.egd-design-virtual .egd-ontology-view-switch')));

  // 8. Korean keep-all typography across Spatial Brief summaries, metrics, compare bullets, timeline details & Post-it notes
  const keepAllRule = plain.find((r) =>
    r.selectors.some((s) =>
      s.includes('.egd-brief-spatial-node-summary')
      && s.includes('.egd-brief-spatial-callout')
      && s.includes('.egd-brief-spatial-metric-label')
      && s.includes('.egd-brief-spatial-compare-point')
      && s.includes('.egd-brief-spatial-timeline-item')
      && s.includes('.egd-brief-spatial-user-note-text'),
    ),
  );
  assert.ok(keepAllRule, 'Spatial Brief Korean keep-all typography rule present in EVEMESSYCRAFT');
  assert.equal(declMap(keepAllRule)['word-break'], 'keep-all');
  assert.equal(declMap(keepAllRule)['overflow-wrap'], 'break-word');

  // 9. Bidirectional left + right tactile edge ports revealed gently on card hover/focus/active
  const leftPortRule = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-node .egd-brief-spatial-port[data-port-side="left"]'));
  const rightPortRule = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-node .egd-brief-spatial-port[data-port-side="right"]'));
  assert.ok(leftPortRule && declMap(leftPortRule).left === '-6px', 'left edge port anchored at left: -6px');
  assert.ok(rightPortRule && declMap(rightPortRule).right === '-6px', 'right edge port anchored at right: -6px');
  assert.equal(port['clip-path'], 'circle(0% at 50% 50%)', 'resting edge ports stay gently tucked until card hover/focus');
  const revealPortRule = plain.find((r) =>
    r.selectors.some((s) => s.includes(':is(:hover, :focus-within,') && s.endsWith('.egd-brief-spatial-port')),
  );
  assert.ok(revealPortRule, 'hover/focus reveal rule present for bidirectional ports');
  assert.equal(declMap(revealPortRule)['clip-path'], 'none');
  assert.equal(declMap(revealPortRule).transform, 'translateY(-50%) scale(1)');

  // 10. Calm Post-it Memo card inner callout & editing state
  const postItCallout = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-node[data-user-note="true"] .egd-brief-spatial-callout'));
  assert.ok(postItCallout, 'calm borderless inner callout rule for Post-it Memo card');
  assert.equal(declMap(postItCallout).background, 'transparent');
  const postItEditing = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-node[data-user-note="true"][data-editing="true"]'));
  assert.ok(postItEditing, 'editing state styling present for Post-it Memo card');

  // 11. Night Audit Fixes: Port reveal excludes data-spatial-active, dragged card elevates above Side-Dock, dark-mode Browser host harmony
  assert.equal(
    revealPortRule.selectors.some((s) => s.includes('data-spatial-active') || s.includes('data-has-links')),
    false,
    'edge ports must NOT stay stuck visible on data-spatial-active or data-has-links',
  );
  assert.ok(
    revealPortRule.selectors.some((s) => s.includes('[data-port-dragging="true"]')),
    'edge ports reveal during [data-port-dragging="true"]',
  );

  const draggingOverChat = plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-canvas-card.egd-card-dragging-over-chat'));
  assert.ok(draggingOverChat, '.egd-card-dragging-over-chat rule present in EVEMESSYCRAFT');
  assert.equal(declMap(draggingOverChat)['z-index'], '100060');

  const browserHostSurface = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-browser-card .egd-browser-host')
    && r.selectors.includes(':root.egd-design-virtual .egd-browser-card .egd-browser-frame'),
  );
  assert.ok(browserHostSurface, 'token-backed .egd-browser-host / .egd-browser-frame rule present');
  assert.equal(declMap(browserHostSurface).background, 'var(--egd-surface-elevated)');

  // 12. Sim 4 Responsive Polish: scrollable legible Side-Dock tabs at 418px, wrapped Ontology bar at 680px, compact graph frame padding
  const sideDockTabs = plain.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-side-dock .egd-side-dock-tabs'));
  assert.ok(sideDockTabs, 'scrollable .egd-side-dock-tabs rule present in EVEMESSYCRAFT');
  assert.equal(declMap(sideDockTabs)['overflow-x'], 'auto');
  assert.equal(declMap(sideDockTabs)['scrollbar-width'], 'none');
  assert.equal(declMap(sideDockTabs)['flex-wrap'], 'nowrap');
  assert.equal(declMap(sideDockTabs).display, undefined, 'does not override display: none in stack mode');

  const sideDockTab = plain.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-side-dock .egd-side-dock-tab'));
  assert.ok(sideDockTab, 'legible .egd-side-dock-tab min/max width rule present in EVEMESSYCRAFT');
  assert.equal(declMap(sideDockTab).flex, '0 0 auto');
  assert.equal(declMap(sideDockTab)['min-width'], '72px');
  assert.equal(declMap(sideDockTab)['max-width'], '148px');

  const ontoBarWrap = plain.find((r) =>
    r.selectors.some((s) => s.includes('.egd-ontology-human-bar[data-bar-wrap="true"]')),
  );
  assert.ok(ontoBarWrap, 'wrapped ontology header bar rule present');
  assert.equal(declMap(ontoBarWrap)['flex-wrap'], 'wrap');

  const ontoGraphMain = plain.find((r) =>
    r.selectors.some((s) => s.includes('.egd-ontology-human[data-view-mode="graph"] .egd-ontology-human-main')),
  );
  assert.ok(ontoGraphMain, 'compact graph-view vertical padding rule present for short 450px cards');
  assert.equal(declMap(ontoGraphMain)['padding-bottom'], '12px');

  // 13. Audit P1 item 4: Ontology Visual Graph WCAG AA tokens + *| SVG selectors + Dark Browser bottom seam guard
  const graphTokensRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual')
    && r.declarations.some(([k]) => k === '--egdv-onto-graph-machine-ink'),
  );
  assert.ok(graphTokensRule, 'Ontology Visual Graph theme-aware custom properties defined in EVEMESSYCRAFT');
  const graphTokens = declMap(graphTokensRule);
  assert.ok(graphTokens['--egdv-onto-graph-machine-ink'], 'machine ink token present');
  assert.ok(graphTokens['--egdv-onto-graph-quota-ink'], 'quota ink token present');
  assert.ok(graphTokens['--egdv-onto-graph-search-ink'], 'search ink token present');

  const machineSubRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-ontology-visual-graph *|text.egd-ontology-graph-node-sublabel-machine'),
  );
  const quotaSubRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-ontology-visual-graph *|text.egd-ontology-graph-node-sublabel-quota'),
  );
  const searchBadgeRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-ontology-visual-graph .egd-ontology-graph-search-badge:is([data-has-matches="true"], .egd-ontology-graph-search-badge-match)'),
  );
  assert.ok(machineSubRule && declMap(machineSubRule).fill === 'var(--egdv-onto-graph-machine-ink)', 'namespace-safe *|text machine sublabel rule present');
  assert.ok(quotaSubRule && declMap(quotaSubRule).fill === 'var(--egdv-onto-graph-quota-ink)', 'namespace-safe *|text quota sublabel rule present');
  assert.ok(searchBadgeRule && declMap(searchBadgeRule).color === 'var(--egdv-onto-graph-search-ink)', 'search match badge rule present');

  const darkBrowserSeamAttr = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual[data-egd-theme="dark"] .egd-browser-card:not(.egd-card-fullscreen) > .egd-card-body::after'),
  );
  const darkBrowserSeamMedia = rules.find((r) =>
    r.media.some((m) => m.includes('prefers-color-scheme: dark'))
    && r.selectors.includes(':root.egd-design-virtual:not([data-egd-theme="light"]) .egd-browser-card:not(.egd-card-fullscreen) > .egd-card-body::after'),
  );
  assert.ok(darkBrowserSeamAttr, 'explicit dark theme browser card bottom seam guard present');
  assert.ok(darkBrowserSeamMedia, 'OS prefers-color-scheme dark browser card bottom seam guard present');
  assert.equal(declMap(darkBrowserSeamAttr).background, 'var(--egd-surface-elevated)');
  assert.equal(declMap(darkBrowserSeamAttr)['pointer-events'], 'none');
  assert.equal(declMap(darkBrowserSeamMedia).background, 'var(--egd-surface-elevated)');
  assert.equal(declMap(darkBrowserSeamMedia)['pointer-events'], 'none');

  assert.ok(
    contrast.some((r) => r.selectors.includes(':root.egd-design-virtual .egd-ontology-visual-graph *|text.egd-ontology-graph-node-sublabel-machine')),
    'high-contrast covers ontology visual graph SVG sublabels',
  );

  // 14. Sim 9 micro-polish: smooth right-edge fade for horizontally scrollable Ontology topic tabs
  const ontoTopicsRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-ontology-human .egd-ontology-human-topics'),
  );
  assert.ok(ontoTopicsRule, 'EVEMESSYCRAFT .egd-ontology-human-topics rule present');
  const ontoTopicsDecl = declMap(ontoTopicsRule);
  assert.equal(ontoTopicsDecl['padding-inline-end'], '22px');
  assert.match(ontoTopicsDecl['mask-image'] || '', /^linear-gradient\(to right, currentColor calc\(100% - 22px\), transparent 100%\)$/);
  assert.ok(
    contrast.some((r) =>
      r.selectors.includes(':root.egd-design-virtual .egd-ontology-human .egd-ontology-human-topics')
      && declMap(r)['mask-image'] === 'none',
    ),
    'high-contrast clears .egd-ontology-human-topics mask-image fade',
  );
});
