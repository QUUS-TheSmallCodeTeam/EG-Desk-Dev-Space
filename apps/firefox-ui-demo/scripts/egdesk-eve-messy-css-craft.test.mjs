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
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  compositeOver,
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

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
  assert.equal(declMap(sideDockTabs)['padding-inline-end'], '20px');
  assert.match(declMap(sideDockTabs)['mask-image'] || '', /^linear-gradient\(to right, currentColor calc\(100% - 20px\), transparent 100%\)$/);
  assert.equal(declMap(sideDockTabs).display, undefined, 'does not override display: none in stack mode');
  assert.ok(
    contrast.some((r) =>
      r.selectors.includes(':root.egd-design-virtual #egd-side-dock .egd-side-dock-tabs')
      && declMap(r)['mask-image'] === 'none',
    ),
    'high-contrast clears .egd-side-dock-tabs mask-image fade',
  );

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

  const browserSeamGuard = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-browser-card:not(.egd-card-fullscreen) > .egd-card-body::after'),
  );
  assert.ok(browserSeamGuard, 'token-driven browser card bottom seam guard present without scheme selectors');
  assert.equal(declMap(browserSeamGuard).background, 'var(--egd-surface-elevated)');
  assert.equal(declMap(browserSeamGuard)['pointer-events'], 'none');
  assert.equal(declMap(browserSeamGuard).height, 'clamp(1.5px, calc(2px / var(--egd-camera-zoom, 1)), 4px)');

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
  // A topic chosen by pressing a dot is brought into view clear of the widest of these fades, and no snap draws it back under one.
  const topicRows = readCssRules(css).filter((r) => r.selectors.some((s) => s.endsWith(' .egd-ontology-human-topics'))).map(declMap);
  const fade = Math.max(...topicRows.map((d) => Number(/calc\(100% - (\d+)px\)/.exec(d['mask-image'] || '')?.[1] || 0)));
  const kept = topicRows.filter((d) => d['scroll-padding-inline'] || d['scroll-snap-type']);
  assert.deepEqual([fade, kept.length], [32, 2]);
  for (const d of kept) assert.ok(parseFloat(d['scroll-padding-inline'].split(' ').at(-1)) >= fade && d['scroll-snap-type'] === 'none', JSON.stringify(d));

  // 15. Flow 10 UX polish: provenance [되돌리기] pill parity, edit modal textarea polish, [할당량 설정] CTA & quota tail no-wrap
  const provRevertSel = ':root.egd-design-virtual .egd-ontology-human .egd-ontology-human-prov-actions button.egd-ontology-human-log-btn[data-testid="ontology-human-prov-revert"]';
  const provRevert = declMap(plain.find((r) => r.selectors.includes(provRevertSel)));
  assert.equal(provRevert['border-radius'], 'var(--egdv-radius-pill)');
  assert.equal(provRevert.background, 'var(--egdv-onto-well)');
  assert.equal(provRevert.color, 'var(--egdv-onto-on-surface)');
  assert.equal(provRevert['min-height'], '26px');
  assert.equal(provRevert.padding, '5px 11px');
  assert.equal(provRevert['white-space'], 'nowrap');

  const provRevertHover = declMap(plain.find((r) => r.selectors.includes(`${provRevertSel}:hover:not(:disabled)`)));
  assert.equal(provRevertHover.background, 'var(--egdv-onto-hover)');
  const provRevertDisabled = declMap(plain.find((r) => r.selectors.includes(`${provRevertSel}:disabled`)));
  assert.equal(provRevertDisabled.opacity, undefined, 'focusall: disabled revert pill avoids dimming opacity');
  assert.equal(provRevertDisabled['border-color'], 'var(--egdv-onto-outline)');
  assert.equal(provRevertDisabled.background, 'transparent');
  assert.equal(provRevertDisabled.color, 'var(--egdv-onto-on-surface-variant)');
  assert.ok(
    plain.some((r) => r.selectors.includes(`${provRevertSel}:focus-visible`)),
    'provenance revert pill has :focus-visible outline',
  );
  assert.ok(
    contrast.some((r) => r.selectors.some((s) => s.includes('ontology-human-prov-revert'))),
    'high-contrast covers provenance revert pill',
  );
  assert.equal(
    rules.some((r) => r.selectors.some((s) => s.includes('ontology-human-prov-revert') && s.includes(':active')) && r.declarations.some(([p]) => p === 'transform')),
    false,
    'A30: zero :active transform on provenance revert pill',
  );

  const editTextarea = declMap(plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual #egd-ontology-quick-add-modal textarea.egd-ontology-quick-add-textarea'),
  ));
  assert.equal(editTextarea.padding, '10px 12px');
  assert.equal(editTextarea.resize, 'vertical');
  const editTextareaFocus = declMap(plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual #egd-ontology-quick-add-modal textarea.egd-ontology-quick-add-textarea:focus'),
  ));
  assert.equal(editTextareaFocus['border-color'], 'var(--egd-primary)');
  const editTextareaFocusVis = declMap(plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual #egd-ontology-quick-add-modal textarea.egd-ontology-quick-add-textarea:focus-visible'),
  ));
  assert.equal(editTextareaFocusVis['border-color'], 'var(--egd-primary)');
  assert.equal(editTextareaFocusVis.outline, 'var(--egd-focus-outline)');
  assert.equal(editTextareaFocusVis['outline-offset'], 'var(--egd-focus-outline-offset)');

  const quotaTail = declMap(plain.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-resource-quota-tail')));
  assert.equal(quotaTail['white-space'], 'nowrap');

  const quotaSettingsSel = ':root.egd-design-virtual :is(#egd-resource-detail, .egd-resource-detail) .egd-resource-utilization-settings-btn';
  const quotaSettings = declMap(plain.find((r) => r.selectors.includes(quotaSettingsSel)));
  assert.equal(quotaSettings['border-radius'], 'var(--egdv-radius-pill)');
  assert.equal(quotaSettings.background, 'var(--egdv-well)');
  assert.equal(quotaSettings.color, 'var(--egd-on-surface)');
  assert.equal(quotaSettings['min-height'], '26px');
  assert.equal(quotaSettings.padding, '0 11px');
  assert.equal(quotaSettings['white-space'], 'nowrap');
  assert.ok(
    plain.some((r) => r.selectors.some((s) => s.includes('.egd-resource-utilization-settings-btn') && s.includes(':focus-visible'))),
    'resource quota settings CTA has :focus-visible outline',
  );
  assert.ok(
    contrast.some((r) => r.selectors.some((s) => s.includes('.egd-resource-utilization-settings-btn'))),
    'high-contrast covers resource quota settings CTA',
  );
});

function parseGeckoRgb(value) {
  const str = String(value || '').trim();
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(str);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  const s = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/i.exec(str);
  if (s) return { r: Number(s[1]) * 255, g: Number(s[2]) * 255, b: Number(s[3]) * 255, a: s[4] === undefined ? 1 : Number(s[4]) };
  return null;
}

test('Video-audit R4B real Headless Gecko proof: namespace-safe rubber-band SVG stroke, 1024x768 zero bottom-chrome collision, 96x96 tile clearance, stacked Side-Dock titlebar suppression, cold-start CTA & calm memo toolbar', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'r4b-video-css-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.setViewport(1024, 768);
  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);

    const root = document.documentElement;
    root.classList.add('egd-design-virtual');
    root.setAttribute('data-egd-motion', 'reduce');
    root.setAttribute('data-egd-theme', 'light');

    const NS_SVG = 'http://www.w3.org/2000/svg';
    document.body.innerHTML = \`
      <div id="rb-host" style="position: fixed; inset: 0; pointer-events: none;"></div>

      <div id="egd-zoom-indicator">
        <button type="button" class="egd-zoom-button">-</button>
        <button type="button" class="egd-zoom-value">53%</button>
        <button type="button" class="egd-zoom-button">+</button>
        <span class="egd-zoom-divider"></span>
        <button type="button" class="egd-zoom-button">F</button>
        <button type="button" class="egd-zoom-snap">맞춤</button>
        <span class="egd-zoom-divider"></span>
        <button type="button" class="egd-zoom-button">&larr;</button>
      </div>

      <div id="egd-dock" style="position: fixed;">
        <div class="egd-dock-group">
          <button type="button" class="egd-dock-btn">1</button>
          <button type="button" class="egd-dock-btn">2</button>
          <button type="button" class="egd-dock-btn">3</button>
          <button type="button" class="egd-dock-btn">4</button>
        </div>
        <span class="egd-dock-divider"></span>
        <div class="egd-dock-group">
          <button type="button" class="egd-dock-btn">5</button>
          <button type="button" class="egd-dock-btn">6</button>
          <button type="button" class="egd-dock-btn">7</button>
          <button type="button" class="egd-dock-btn">8</button>
          <button type="button" class="egd-dock-btn">9</button>
        </div>
      </div>

      <aside id="egd-side-dock" data-layout="stack">
        <div class="egd-side-dock-head"><span class="egd-side-dock-stack-summary">사이드 스택 · 3</span></div>
        <div class="egd-side-dock-stage" data-layout="stack">
          <section id="sd-chat-item" class="egd-side-dock-stack-item egd-chat-drop-active" data-collapsed="false" style="flex: 1 1 0%;">
            <div class="egd-side-dock-stack-head"><span class="egd-side-dock-stack-title">Codex</span></div>
            <div class="egd-side-dock-stack-body">
              <div class="egd-canvas-card egd-side-dock-card egd-chat-card"></div>
            </div>
          </section>
          <section class="egd-side-dock-stack-item" data-collapsed="false" style="flex: 1 1 0%;">
            <div class="egd-side-dock-stack-head"><span class="egd-side-dock-stack-title">기억 지도</span></div>
            <div class="egd-side-dock-stack-body">
              <div class="egd-canvas-card egd-side-dock-card egd-ontology-card">
                <div id="sd-onto-header" class="egd-card-header">
                  <div class="egd-desk-window-titlebar"><strong>기억 지도</strong></div>
                </div>
                <div class="egd-ontology-human">
                  <div class="egd-ontology-human-bar">
                    <div id="sd-onto-topics" class="egd-ontology-human-topics">
                      <button type="button" class="egd-ontology-human-topic">회사 서버</button>
                      <button type="button" class="egd-ontology-human-topic">디자인 검수</button>
                      <button type="button" class="egd-ontology-human-topic">오리온-QA</button>
                      <button type="button" class="egd-ontology-human-topic">결제 시스템</button>
                      <button type="button" class="egd-ontology-human-topic">배포 체크리스트</button>
                    </div>
                  </div>
                  <div class="egd-ontology-human-main">
                    <div id="sd-onto-graph" class="egd-ontology-graph-canvas"></div>
                  </div>
                </div>
              </div>
            </div>
          </section>
          <section class="egd-side-dock-stack-item" data-collapsed="false" style="flex: 1 1 0%;">
            <div class="egd-side-dock-stack-head"><span class="egd-side-dock-stack-title">운영 대시보드</span></div>
            <div class="egd-side-dock-stack-body">
              <div class="egd-canvas-card egd-side-dock-card egd-browser-card">
                <div id="sd-browser-header" class="egd-card-header">
                  <div id="sd-browser-titlebar" class="egd-desk-window-titlebar"><strong>운영 대시보드</strong></div>
                  <div id="sd-browser-toolbar" class="egd-card-toolbar egd-desk-window-toolbar">
                    <button type="button" class="egd-card-nav-btn">&larr;</button>
                    <div class="egd-card-omnibox">internal.corp/server</div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </aside>

      <div id="tile-card" class="egd-canvas-card egd-browser-card egd-card-collapsed egd-entity-active" style="position: fixed; left: 40px; top: 40px; width: 920px; height: 640px;">
        <div class="egd-card-header"></div>
        <div id="tile-body" class="egd-minimized-tile" data-kind="browser">
          <div id="tile-actions" class="egd-minimized-tile-actions">
            <button id="tile-expand" type="button" class="egd-minimized-tile-btn egd-minimized-tile-expand">+</button>
            <button id="tile-close" type="button" class="egd-minimized-tile-btn egd-minimized-tile-close">×</button>
          </div>
          <div id="tile-icon" class="egd-minimized-tile-icon"><span class="egd-minimized-tile-glyph">웹</span></div>
          <div id="tile-title" class="egd-minimized-tile-title">운영 대시보드 · internal.corp</div>
        </div>
      </div>

      <div id="memo-card" class="egd-canvas-card egd-memo-card egd-entity-active" data-memo-expanded="false" style="position: fixed; left: 180px; top: 40px; width: 240px; height: 160px;">
        <div class="egd-card-header egd-desk-window-header">
          <div class="egd-desk-window-titlebar"><strong class="egd-memo-title">메모 #1</strong></div>
          <div id="memo-bar" class="egd-card-toolbar egd-desk-window-toolbar egd-memo-targetbar" style="display: flex;">
            <span id="memo-anchor" class="egd-memo-anchor">eg-qa-vid2-ws-very-long-target-name</span>
            <div id="memo-actions" class="egd-desk-window-actions">
              <button id="memo-resolve" type="button" class="egd-memo-resolve egd-desk-window-action">해결</button>
              <button id="memo-links" type="button" class="egd-memo-links egd-desk-window-action">연결</button>
              <button id="memo-toggle" type="button" class="egd-memo-toggle egd-desk-window-action">펼치기</button>
            </div>
          </div>
        </div>
      </div>

      <div id="cold-browser" class="egd-canvas-card egd-browser-card egd-card-fullscreen" style="position: fixed; left: 40px; top: 240px; width: 520px; height: 60px;">
        <div class="egd-card-header">
          <div class="egd-card-toolbar"><button id="first-run-btn" type="button" class="egd-first-run-desk">책상</button></div>
        </div>
      </div>
    \`;

    const svg = document.createElementNS(NS_SVG, 'svg');
    svg.setAttribute('class', 'egd-brief-spatial-rubber-edge');
    const pathEl = document.createElementNS(NS_SVG, 'path');
    pathEl.setAttribute('id', 'rb-path');
    pathEl.setAttribute('class', 'egd-brief-spatial-rubber-edge');
    pathEl.setAttribute('d', 'M 20 20 C 60 20, 80 80, 140 80');
    svg.appendChild(pathEl);
    document.getElementById('rb-host').appendChild(svg);
  `);

  const probe = `(() => {
    const cs = (id) => getComputedStyle(document.getElementById(id));
    const rc = (id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const root = document.documentElement;

    // Viewport 1024x768 check 1: Side-Dock collapsed
    root.classList.remove('egd-side-dock-open', 'egd-side-dock-left');
    root.classList.add('egd-side-dock-collapsed');
    const collapsedZoom = rc('egd-zoom-indicator');
    const collapsedDock = rc('egd-dock');

    // Viewport 1024x768 check 2: Side-Dock expanded 420px on right
    root.classList.remove('egd-side-dock-collapsed', 'egd-side-dock-left');
    root.classList.add('egd-side-dock-open');
    const openRightZoom = rc('egd-zoom-indicator');
    const openRightDock = rc('egd-dock');
    const openRightSide = rc('egd-side-dock');

    // Viewport 1024x768 check 3: Side-Dock expanded 420px on left
    root.classList.add('egd-side-dock-left');
    const openLeftZoom = rc('egd-zoom-indicator');
    const openLeftDock = rc('egd-dock');
    const openLeftSide = rc('egd-side-dock');
    root.classList.remove('egd-side-dock-left');

    // Cold-start toolbar button check
    root.classList.add('egd-initial-browser-focus');
    const firstRunStyle = {
      radius: cs('first-run-btn').borderTopLeftRadius,
      borderColor: cs('first-run-btn').borderTopColor,
      bg: cs('first-run-btn').backgroundColor,
      color: cs('first-run-btn').color,
    };
    root.classList.remove('egd-initial-browser-focus');

    return {
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      rbStroke: cs('rb-path').stroke,
      rbFill: cs('rb-path').fill,
      rbStrokeWidth: cs('rb-path').strokeWidth,
      rbLinecap: cs('rb-path').strokeLinecap,
      rbDasharray: cs('rb-path').strokeDasharray,
      collapsedZoom,
      collapsedDock,
      openRightZoom,
      openRightDock,
      openRightSide,
      openLeftZoom,
      openLeftDock,
      openLeftSide,
      tileCard: rc('tile-card'),
      tileBody: rc('tile-body'),
      tileActions: rc('tile-actions'),
      tileIcon: rc('tile-icon'),
      tileTitle: rc('tile-title'),
      tileExpandW: rc('tile-expand').width,
      tileExpandH: rc('tile-expand').height,
      sdOntoHeaderDisplay: cs('sd-onto-header').display,
      sdOntoTopicsMask: cs('sd-onto-topics').maskImage,
      sdOntoTopicsScrollbar: cs('sd-onto-topics').scrollbarWidth,
      sdOntoGraphMinH: cs('sd-onto-graph').minHeight,
      sdBrowserTitlebarDisplay: cs('sd-browser-titlebar').display,
      sdBrowserToolbarDisplay: cs('sd-browser-toolbar').display,
      sdChatDropOutline: cs('sd-chat-item').outlineStyle,
      memoCard: rc('memo-card'),
      memoAnchor: rc('memo-anchor'),
      memoActions: rc('memo-actions'),
      memoResolve: rc('memo-resolve'),
      memoToggle: rc('memo-toggle'),
      firstRunStyle,
    };
  })()`;

  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-contrast', value: 'no-preference' },
  ]);
  const light = await gecko.eval(probe);

  await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', 'dark');`);
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-contrast', value: 'no-preference' },
  ]);
  const dark = await gecko.eval(probe);

  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-contrast', value: 'more' },
  ]);
  const hcDark = await gecko.eval(probe);

  for (const [label, snap] of [['light', light], ['dark', dark], ['hcDark', hcDark]]) {
    assert.equal(snap.viewportW, 1024, `${label} viewport width is 1024`);
    assert.equal(snap.viewportH, 768, `${label} viewport height is 768`);

    // 1. @namespace-safe SVG rubber-band stroke
    assert.notEqual(snap.rbStroke, 'none', `${label} SVG <path class="egd-brief-spatial-rubber-edge"> paints visible stroke (got ${snap.rbStroke})`);
    assert.ok(parseGeckoRgb(snap.rbStroke), `${label} rubber-band stroke resolves to RGB (${snap.rbStroke})`);
    assert.equal(snap.rbFill, 'none', `${label} rubber-band fill is none`);
    assert.equal(snap.rbStrokeWidth, label === 'hcDark' ? '2.5px' : '2.2px', `${label} rubber-band stroke-width`);
    assert.equal(snap.rbLinecap, 'round', `${label} rubber-band stroke-linecap`);
    assert.match(snap.rbDasharray, /^6(?:px)?,\s*5(?:px)?$/, `${label} rubber-band stroke-dasharray (got ${snap.rbDasharray})`);

    // 2. 1024x768 bottom chrome zero collision (collapsed, right-open 420px, left-open 420px)
    assert.ok(
      snap.collapsedZoom.right + 8 <= snap.collapsedDock.left,
      `${label} 1024x768 collapsed: zoom.right+8 (${snap.collapsedZoom.right + 8}) <= dock.left (${snap.collapsedDock.left})`,
    );
    assert.ok(
      Math.abs(snap.collapsedZoom.bottom - snap.collapsedDock.bottom) <= 10,
      `${label} 1024x768 collapsed: zoom & dock share bottom row (${snap.collapsedZoom.bottom} vs ${snap.collapsedDock.bottom})`,
    );
    assert.ok(
      snap.openRightZoom.right + 8 <= snap.openRightDock.left,
      `${label} 1024x768 Side-Dock right 420px: zoom.right+8 (${snap.openRightZoom.right + 8}) <= dock.left (${snap.openRightDock.left})`,
    );
    assert.ok(
      snap.openRightDock.right + 8 <= snap.openRightSide.left,
      `${label} 1024x768 Side-Dock right 420px: dock.right+8 (${snap.openRightDock.right + 8}) <= sideDock.left (${snap.openRightSide.left})`,
    );
    assert.ok(
      Math.abs(snap.openRightZoom.bottom - snap.openRightDock.bottom) <= 10,
      `${label} 1024x768 Side-Dock right 420px: zoom & dock share bottom row (${snap.openRightZoom.bottom} vs ${snap.openRightDock.bottom})`,
    );
    assert.ok(
      snap.openLeftSide.right + 8 <= snap.openLeftZoom.left,
      `${label} 1024x768 Side-Dock left 420px: sideDock.right+8 (${snap.openLeftSide.right + 8}) <= zoom.left (${snap.openLeftZoom.left})`,
    );
    assert.ok(
      snap.openLeftZoom.right + 8 <= snap.openLeftDock.left,
      `${label} 1024x768 Side-Dock left 420px: zoom.right+8 (${snap.openLeftZoom.right + 8}) <= dock.left (${snap.openLeftDock.left})`,
    );

    // 3. 96x96 minimized tile corner actions clearance
    assert.ok(Math.abs(snap.tileCard.width - 96) <= 0.5 && Math.abs(snap.tileCard.height - 96) <= 0.5, `${label} tile stays 96x96`);
    assert.equal(snap.tileIcon.width, 32, `${label} tile icon stays 32px wide`);
    assert.equal(snap.tileIcon.height, 32, `${label} tile icon stays 32px tall`);
    assert.equal(snap.tileExpandW, 18, `${label} tile corner button is 18px wide`);
    assert.equal(snap.tileExpandH, 18, `${label} tile corner button is 18px tall`);
    assert.ok(
      snap.tileActions.bottom <= snap.tileIcon.top,
      `${label} tile corner actions (${snap.tileActions.bottom}) have ZERO overlap with icon (${snap.tileIcon.top})`,
    );
    assert.ok(
      snap.tileTitle.bottom <= snap.tileBody.bottom + 1,
      `${label} tile 2-line title fits cleanly inside 96x96 tile (${snap.tileTitle.bottom} <= ${snap.tileBody.bottom})`,
    );

    // 4. Stacked Side-Dock redundant inner titlebar suppression + graph breathing room + pane chat drop highlight
    assert.equal(snap.sdOntoHeaderDisplay, 'none', `${label} stacked Ontology hides duplicate inner header`);
    assert.equal(snap.sdBrowserTitlebarDisplay, 'none', `${label} stacked Browser hides duplicate titlebar`);
    assert.notEqual(snap.sdBrowserToolbarDisplay, 'none', `${label} stacked Browser keeps nav toolbar visible`);
    assert.equal(snap.sdOntoTopicsScrollbar, 'thin', `${label} stacked Ontology topics expose subtle thin scrollbar affordance`);
    assert.equal(snap.sdOntoGraphMinH, '160px', `${label} stacked Ontology graph uses compact 160px min-height`);
    assert.equal(snap.sdChatDropOutline, 'solid', `${label} stacked Chat item supports pane-scoped .egd-chat-drop-active outline`);
    if (label === 'hcDark') {
      assert.equal(snap.sdOntoTopicsMask, 'none', 'hcDark clears stacked Ontology topics mask fade');
    } else {
      assert.match(snap.sdOntoTopicsMask, /linear-gradient/, `${label} stacked Ontology topics fade right edge`);
    }

    // 5a. Cold-start toolbar pill affordance
    assert.equal(snap.firstRunStyle.radius, '999px', `${label} first-run desk button uses pill radius`);
    const frFg = parseGeckoRgb(snap.firstRunStyle.color);
    const frBg = parseGeckoRgb(snap.firstRunStyle.bg);
    assert.ok(frFg && frBg && frBg.a > 0, `${label} first-run desk button has visible surface fill`);

    // 5b. Calm standalone 240px memo toolbar (zero wrap, zero clip, zero overlap)
    assert.ok(
      Math.abs(snap.memoResolve.top - snap.memoToggle.top) <= 2,
      `${label} 240px memo toolbar actions stay single-row (${snap.memoResolve.top} vs ${snap.memoToggle.top})`,
    );
    assert.ok(
      snap.memoToggle.right <= snap.memoCard.right - 2,
      `${label} 240px memo toolbar last button fits cleanly inside card (${snap.memoToggle.right} <= ${snap.memoCard.right})`,
    );
    assert.ok(
      snap.memoAnchor.right <= snap.memoActions.left + 1,
      `${label} 240px memo anchor does not collide with actions (${snap.memoAnchor.right} <= ${snap.memoActions.left})`,
    );
  }

  // 5a (iframe start page): verify egdesk-start.html #start-desk pill affordance & AA contrast in real Headless Gecko
  const startUrl = pathToFileURL(path.join(appDir, 'overlay/resources/egdesk-start.html')).href;
  await gecko.navigate(startUrl);
  for (const [theme, scheme] of [['light', 'light'], ['dark', 'dark']]) {
    await gecko.exec(`
      document.documentElement.setAttribute('data-desk-entry', 'available');
      document.documentElement.setAttribute('data-desk-reveal', 'on');
      document.documentElement.setAttribute('data-egd-motion', 'reduce');
      document.documentElement.setAttribute('data-egd-theme', ${JSON.stringify(theme)});
    `);
    await gecko.setEmulatedMedia([
      { name: 'prefers-color-scheme', value: scheme },
      { name: 'prefers-contrast', value: 'no-preference' },
    ]);
    const startSnap = await gecko.eval(`(() => {
      const btn = document.getElementById('start-desk');
      const cs = getComputedStyle(btn);
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      return {
        radius: cs.borderTopLeftRadius,
        borderStyle: cs.borderTopStyle,
        borderColor: cs.borderTopColor,
        bg: cs.backgroundColor,
        color: cs.color,
        opacity: cs.opacity,
        bodyBg,
      };
    })()`);
    assert.equal(startSnap.radius, '999px', `${theme} egdesk-start.html #start-desk uses pill radius`);
    assert.equal(startSnap.borderStyle, 'solid', `${theme} egdesk-start.html #start-desk has solid border`);
    assert.equal(startSnap.opacity, '1', `${theme} egdesk-start.html #start-desk keeps opacity 1`);
    const borderRgb = parseGeckoRgb(startSnap.borderColor);
    const bgRgb = parseGeckoRgb(startSnap.bg);
    const fgRgb = parseGeckoRgb(startSnap.color);
    const bodyRgb = parseGeckoRgb(startSnap.bodyBg);
    assert.ok(borderRgb && borderRgb.a > 0, `${theme} #start-desk border is visible (${startSnap.borderColor})`);
    assert.ok(bgRgb && bgRgb.a > 0, `${theme} #start-desk surface is elevated (${startSnap.bg})`);
    const effBg = compositeOver(bgRgb, bodyRgb);
    const ratio = contrastRatio(fgRgb, effBg);
    assert.ok(ratio >= 4.5, `${theme} #start-desk pill WCAG AA >= 4.5 (got ${ratio.toFixed(2)})`);
  }

  // 6. R4E real Headless Gecko proof:
  //    (a) Empty Codex chat pane hides decorative ::before dashed pill while keeping accessible heading/sub in DOM;
  //    (b) Live Light -> Dark -> Light switch at 64% zoom repaints BOTH zoomLandmarks outline shell AND sleeping about:blank canvas (lum < 90 in dark, > 240 in light).
  await gecko.navigate('about:blank');
  await gecko.setViewport(1280, 800);
  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)} + '\\nhtml,body{margin:0;padding:0;width:1280px;height:800px;overflow:hidden;background:var(--egd-surface);}#egd-canvas-layer{position:relative;width:100%;height:100%;transform:scale(0.64);transform-origin:0 0;}';
    document.head.append(style);
    const root = document.documentElement;
    root.classList.add('egd-design-virtual', 'egd-zoom-content-landmarks', 'egd-first-run-calm-onboarding');
    root.setAttribute('data-egd-calm-onboarding', 'on');
    root.setAttribute('data-egd-theme', 'light');
    document.body.innerHTML = \`
      <div id="egd-canvas-layer">
        <div id="card-blank-64" class="egd-canvas-card egd-browser-card" data-egd-semantic-level="outline" style="position:absolute;left:60px;top:80px;width:360px;height:265px;">
          <div class="egd-card-body" style="position:relative;width:360px;height:220px;">
            <div class="egd-card-wrap" style="width:360px;height:220px;position:relative;">
              <canvas id="sleep-frame-blank" data-egd-sleep-frame="" width="360" height="220" style="position:absolute;left:0;top:0;width:360px;height:220px;"></canvas>
            </div>
          </div>
          <button type="button" id="blank-proxy" class="egd-semantic-proxy" data-lod="outline" data-egd-landmark="true" data-egd-landmark-kind="browser" data-egd-landmark-mode="rich" style="position:absolute;inset:0;width:100%;height:100%;">
            <span class="egd-landmark-shell" id="blank-shell">
              <span class="egd-landmark-head"><span class="egd-landmark-title">about:blank</span></span>
              <span class="egd-landmark-body egd-landmark-browser-wire" id="blank-wire"><span class="egd-landmark-wire-hero"></span></span>
            </span>
          </button>
        </div>
      </div>
      <aside id="egd-side-dock" data-layout="stack" style="position:fixed;top:40px;right:0;width:380px;height:680px;">
        <div class="egd-side-dock-stage" data-layout="stack">
          <div class="egd-side-dock-stack-item" data-kind="chat">
            <div class="egd-codex-messages" role="log">
              <div class="egd-codex-empty-state egd-codex-empty-state-dm" data-testid="chat-dm-empty" data-egd-show="true" data-egd-calm-state="empty" data-egd-calm-place="chat">
                <h3 class="egd-codex-empty-title">첫 메시지를 보내세요</h3>
                <p class="egd-codex-empty-sub">아래에 질문이나 맡길 일을 입력하세요.</p>
              </div>
            </div>
          </div>
        </div>
      </aside>
    \`;
  `);

  const luminanceOf = (rgbStr) => {
    const parsed = parseGeckoRgb(rgbStr);
    assert.ok(parsed, `expected rgb() string, got ${rgbStr}`);
    return 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b;
  };

  // Paint sleep canvas light -> verify light -> switch live to dark -> verify dark (< 90) -> switch back to light (> 240)
  for (const step of [
    { theme: 'light', scheme: 'light', contrast: 'no-preference', expectDark: false },
    { theme: 'dark', scheme: 'dark', contrast: 'no-preference', expectDark: true },
    { theme: 'light', scheme: 'light', contrast: 'no-preference', expectDark: false },
  ]) {
    await gecko.setEmulatedMedia([
      { name: 'prefers-color-scheme', value: step.scheme },
      { name: 'prefers-contrast', value: step.contrast },
    ]);
    const res = await gecko.eval(`(() => {
      document.documentElement.setAttribute('data-egd-theme', ${JSON.stringify(step.theme)});
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--egd-surface-elevated').trim();
      const canvas = document.getElementById('sleep-frame-blank');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      canvas.style.background = bg;
      const px = ctx.getImageData(180, 110, 1, 1).data;
      const proxyBg = getComputedStyle(document.getElementById('blank-proxy')).backgroundColor;
      const wireBg = getComputedStyle(document.getElementById('blank-wire')).backgroundColor;
      const chatEmpty = document.querySelector('.egd-codex-empty-state-dm[data-testid="chat-dm-empty"]');
      const before = getComputedStyle(chatEmpty, '::before');
      return {
        bgToken: bg,
        canvasRgb: 'rgb(' + px[0] + ', ' + px[1] + ', ' + px[2] + ')',
        proxyBg,
        wireBg,
        chatBeforeContent: before.content,
        chatBeforeDisplay: before.display,
        chatBeforeBorderStyle: before.borderTopStyle,
        chatTitleText: chatEmpty.querySelector('.egd-codex-empty-title')?.textContent || '',
      };
    })()`);

    // Bug 2 assertion: ZERO floating dashed pill on empty Codex pane, accessible title kept
    assert.equal(res.chatBeforeContent, 'none', `${step.theme} empty Codex pane suppresses ::before content`);
    assert.equal(res.chatBeforeDisplay, 'none', `${step.theme} empty Codex pane suppresses ::before display`);
    assert.equal(res.chatBeforeBorderStyle, 'none', `${step.theme} empty Codex pane has zero dashed pill border`);
    assert.equal(res.chatTitleText, '첫 메시지를 보내세요', `${step.theme} empty Codex pane preserves accessible heading in DOM`);

    // Bug 1 assertion: both sleeping canvas and zoomLandmarks outline shell repaint cleanly Light <-> Dark
    const canvasLum = luminanceOf(res.canvasRgb);
    const proxyLum = luminanceOf(res.proxyBg);
    const wireLum = luminanceOf(res.wireBg);
    if (step.expectDark) {
      assert.ok(canvasLum < 90, `dark sleeping about:blank canvas lum < 90 (got ${canvasLum.toFixed(1)}, ${res.canvasRgb})`);
      assert.ok(proxyLum < 90, `dark zoomLandmarks proxy bg lum < 90 (got ${proxyLum.toFixed(1)}, ${res.proxyBg})`);
      assert.ok(wireLum < 90, `dark zoomLandmarks wireframe bg lum < 90 (got ${wireLum.toFixed(1)}, ${res.wireBg})`);
    } else {
      assert.ok(canvasLum > 240, `light sleeping about:blank canvas lum > 240 (got ${canvasLum.toFixed(1)}, ${res.canvasRgb})`);
      assert.ok(proxyLum > 240, `light zoomLandmarks proxy bg lum > 240 (got ${proxyLum.toFixed(1)}, ${res.proxyBg})`);
      assert.ok(wireLum > 220, `light zoomLandmarks wireframe bg lum > 220 (got ${wireLum.toFixed(1)}, ${res.wireBg})`);
    }
  }
});

test('Flow 9 CSS polish real Headless Gecko proof: Brief overflow menu right-edge clearance, 420px Codex header zero overlap, Side-Dock tabs fade + HC clear, and stacked Browser omnibox >= 220px', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'r9a-flow9-css-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.setViewport(1440, 900);
  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)} + '\\nhtml,body{margin:0;padding:0;width:1440px;height:900px;overflow:hidden;background:var(--egd-surface);}';
    document.head.append(style);

    const root = document.documentElement;
    root.classList.add('egd-design-virtual', 'egd-side-dock-open');
    root.setAttribute('data-egd-motion', 'reduce');
    root.setAttribute('data-egd-theme', 'dark');
    root.setAttribute('data-egd-chat-header-single-line', '1');

    document.body.innerHTML = \`
      <aside id="egd-side-dock" style="--egd-side-dock-width: 420px;">
        <div class="egd-side-dock-head">
          <div id="f9-tabs" class="egd-side-dock-tabs" role="tablist">
            <button type="button" class="egd-side-dock-tab" aria-selected="false"><span class="egd-side-dock-tab-label">운영 대시보드 (Dashboard)</span><span class="egd-side-dock-tab-close">×</span></button>
            <button type="button" class="egd-side-dock-tab" aria-selected="true"><span class="egd-side-dock-tab-label">시스템 메트릭 (Metrics)</span><span class="egd-side-dock-tab-close">×</span></button>
            <button type="button" class="egd-side-dock-tab" aria-selected="false"><span class="egd-side-dock-tab-label">실시간 로그 스트림</span><span class="egd-side-dock-tab-close">×</span></button>
          </div>
          <div class="egd-side-dock-actions">
            <button type="button" class="egd-side-dock-btn">스택 보기</button>
            <button type="button" class="egd-side-dock-btn">□</button>
            <button type="button" class="egd-side-dock-btn">▾</button>
          </div>
        </div>
        <div id="f9-stage-tabs" class="egd-side-dock-stage">
          <div id="f9-chat-card" class="egd-canvas-card egd-side-dock-card egd-chat-card egd-entity-active">
            <div class="egd-chat-card-head">
              <div class="egd-chat-card-header">
                <div class="egd-card-dots-shell"><div class="egd-card-dots"></div></div>
                <div class="egd-chat-card-title-group">
                  <span class="egd-window-grip"></span>
                  <span class="egd-ui-icon egd-window-kind-icon"></span>
                  <div class="egd-chat-card-title">Codex</div>
                </div>
                <span class="egd-desk-window-board" hidden></span>
                <button id="f9-chat-board" type="button" class="egd-desk-window-board-menu" data-owned="none" data-egd-head-glyph="1">
                  <span>소속 없음</span>
                  <span class="egd-head-glyph" style="display:none;"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></span>
                </button>
                <div class="egd-chat-card-actions">
                  <button id="f9-chat-pin" type="button" class="egd-chat-card-action egd-desk-window-pin-side" aria-pressed="true"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></button>
                  <button id="f9-chat-panel" type="button" class="egd-chat-card-action" data-testid="chat-move-to-panel"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></button>
                </div>
              </div>
            </div>
            <div class="egd-chat-card-body">
              <div class="egd-codex-chat-shell egd-codex-chat-shell-canvas">
                <div class="egd-codex-chat-main">
                  <div class="egd-codex-conversation-pane">
                    <div id="f9-chat-hud-head" class="egd-codex-conversation-hud-head" data-kind="dm">
                      <button id="f9-chat-back" type="button" class="egd-codex-conversation-back">←</button>
                      <div class="egd-codex-conversation-hud-center">
                        <h2 class="egd-codex-conversation-hud-title">Codex</h2>
                        <div class="egd-codex-conversation-hud-badges">
                          <span class="egd-codex-thread-kind-dm">Agent DM</span>
                          <span class="egd-codex-session-badge egd-codex-session-badge-fresh">새 대화</span>
                        </div>
                      </div>
                      <button id="f9-chat-engine" type="button" class="egd-codex-engine-chip">AI 설정 ⌄</button>
                      <button id="f9-chat-more" type="button" class="egd-codex-conversation-menu-trigger">···</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <article id="f9-vbrief" class="egd-vbrief egd-side-dock-custom" data-egd-brief-host="side-dock" data-brief-surface="inspector">
            <header class="egd-vbrief-header" data-brief-header="inspector">
              <div class="egd-vbrief-header-bar">
                <div class="egd-vbrief-meta-row">
                  <span class="egd-vbrief-source-badge">자원 현황</span>
                  <span class="egd-vbrief-updated-badge">16:29</span>
                </div>
                <div class="egd-vbrief-actions" data-compact="true">
                  <button type="button" class="egd-vbrief-btn egd-vbrief-spatial-toggle-btn">캔버스에 펼치기</button>
                  <button type="button" class="egd-vbrief-btn egd-vbrief-btn-present">발표</button>
                  <div class="egd-vbrief-more-wrap">
                    <button type="button" class="egd-vbrief-btn egd-vbrief-btn-more" aria-expanded="true">⋯</button>
                    <div id="f9-vbrief-menu" class="egd-vbrief-more-menu" role="menu">
                      <button type="button" class="egd-vbrief-more-item">캔버스로</button>
                      <button type="button" class="egd-vbrief-more-item">이 브리프로 질문</button>
                      <button type="button" class="egd-vbrief-more-item">메모로 저장</button>
                      <button type="button" class="egd-vbrief-more-item">마크다운 복사</button>
                      <button type="button" class="egd-vbrief-more-item">HTML로 내보내기</button>
                      <button type="button" class="egd-vbrief-more-item">레이아웃 · 스토리</button>
                    </div>
                  </div>
                  <button type="button" class="egd-vbrief-btn">×</button>
                </div>
              </div>
              <div class="egd-vbrief-title-group"><h2 class="egd-vbrief-title">현재 자원 · 할당량 현황</h2></div>
            </header>
          </article>
        </div>

        <div id="f9-stage-stack" class="egd-side-dock-stage" data-layout="stack" style="flex: 0 0 220px;">
          <section id="f9-stack-browser-item" class="egd-side-dock-stack-item" data-collapsed="false" style="flex: 1 1 0%;">
            <div class="egd-side-dock-stack-head">
              <span class="egd-side-dock-stack-kind">브라우저</span>
              <span class="egd-side-dock-stack-title">장문 URL 서비스 개요 v2</span>
            </div>
            <div class="egd-side-dock-stack-body">
              <div id="f9-stack-browser-card" class="egd-canvas-card egd-side-dock-card egd-browser-card" data-egd-browser-presentation="1">
                <div class="egd-card-header egd-desk-window-header">
                  <div class="egd-desk-window-titlebar"><strong>장문 URL 서비스 개요 v2</strong></div>
                  <div id="f9-stack-toolbar" class="egd-card-toolbar egd-desk-window-toolbar">
                    <div class="egd-card-nav">
                      <button type="button" class="egd-card-nav-btn"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></button>
                      <button type="button" class="egd-card-nav-btn"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></button>
                      <button type="button" class="egd-card-nav-btn"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></button>
                      <button type="button" class="egd-card-nav-btn"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></button>
                    </div>
                    <div id="f9-stack-omnibox" class="egd-card-omnibox">
                      <span class="egd-card-omnibox-icon egd-card-security"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></span>
                      <input id="f9-stack-url" type="text" class="egd-card-url" value="http://127.0.0.1:56740/very-long-service-overview-v2/deep/nested/resource/path?mode=detail" />
                    </div>
                    <button id="f9-stack-dup" type="button" class="egd-card-nav-btn egd-card-duplicate"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></button>
                    <button id="f9-stack-menu" type="button" class="egd-card-menu"><svg class="egd-ui-icon" viewBox="0 0 16 16"></svg></button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </aside>
    \`;
  `);

  const probe = `(() => {
    const rc = (id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const cs = (id) => getComputedStyle(document.getElementById(id));
    const root = document.documentElement;

    // Right Side-Dock (default)
    root.classList.remove('egd-side-dock-left');
    const rightDock = rc('egd-side-dock');
    const rightMenu = rc('f9-vbrief-menu');
    const chatButtons = ['f9-chat-back', 'f9-chat-more', 'f9-chat-pin', 'f9-chat-panel']
      .map((id) => ({ id, ...rc(id) }));

    // Left Side-Dock
    root.classList.add('egd-side-dock-left');
    const leftDock = rc('egd-side-dock');
    const leftMenu = rc('f9-vbrief-menu');
    root.classList.remove('egd-side-dock-left');

    const tabsEl = document.getElementById('f9-tabs');
    const tabsStyle = cs('f9-tabs');
    const urlStyle = cs('f9-stack-url');

    return {
      viewportW: window.innerWidth,
      rightDock,
      rightMenu,
      leftDock,
      leftMenu,
      chatButtons,
      tabsMask: tabsStyle.maskImage,
      tabsPadEnd: tabsStyle.paddingInlineEnd,
      tabsOverflowing: tabsEl.scrollWidth > tabsEl.clientWidth,
      stackItem: rc('f9-stack-browser-item'),
      omnibox: rc('f9-stack-omnibox'),
      urlInput: rc('f9-stack-url'),
      stackDup: rc('f9-stack-dup'),
      stackMenu: rc('f9-stack-menu'),
      urlTextOverflow: urlStyle.textOverflow,
      urlOverflowX: urlStyle.overflowX,
      urlWhiteSpace: urlStyle.whiteSpace,
    };
  })()`;

  for (const [label, theme, scheme, contrast] of [
    ['dark', 'dark', 'dark', 'no-preference'],
    ['light', 'light', 'light', 'no-preference'],
    ['hcDark', 'dark', 'dark', 'more'],
  ]) {
    await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', ${JSON.stringify(theme)});`);
    await gecko.setEmulatedMedia([
      { name: 'prefers-color-scheme', value: scheme },
      { name: 'prefers-contrast', value: contrast },
    ]);
    const snap = await gecko.eval(probe);

    // 1. Spatial Brief overflow menu right-edge clearance in BOTH Right and Left Side-Dock
    assert.ok(
      snap.rightMenu.right <= snap.rightDock.right - 8 && snap.rightMenu.right <= snap.viewportW - 8,
      `${label} Right Side-Dock brief menu stays >= 8px inside dock & viewport (menuRight=${snap.rightMenu.right}, dockRight=${snap.rightDock.right}, vw=${snap.viewportW})`,
    );
    assert.ok(
      snap.rightMenu.left >= snap.rightDock.left + 8 && snap.rightMenu.width >= 200,
      `${label} Right Side-Dock brief menu stays inside left edge with readable width (left=${snap.rightMenu.left}, dockLeft=${snap.rightDock.left}, width=${snap.rightMenu.width})`,
    );
    assert.ok(
      snap.leftMenu.right <= snap.leftDock.right - 8 && snap.leftMenu.left >= snap.leftDock.left + 8 && snap.leftMenu.width >= 200,
      `${label} Left Side-Dock brief menu stays >= 8px inside dock (menu=${snap.leftMenu.left}..${snap.leftMenu.right}, dock=${snap.leftDock.left}..${snap.leftDock.right}, width=${snap.leftMenu.width})`,
    );

    // 2. Side-Dock 420px Codex header: ZERO overlap between ANY two buttons (btnA.right + 2 <= btnB.left)
    const sorted = [...snap.chatButtons].sort((a, b) => a.left - b.left);
    for (const btn of sorted) {
      assert.ok(
        btn.width >= 16 && btn.left >= snap.rightDock.left && btn.right <= snap.rightDock.right,
        `${label} Codex header button ${btn.id} sits cleanly inside 420px Side-Dock (${btn.left}..${btn.right}, dock=${snap.rightDock.left}..${snap.rightDock.right})`,
      );
    }
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      assert.ok(
        a.right + 2 <= b.left,
        `${label} Codex header zero overlap: ${a.id}.right+2 (${(a.right + 2).toFixed(1)}) <= ${b.id}.left (${b.left.toFixed(1)})`,
      );
    }

    // 3. Side-Dock tab strip smooth right-edge fade + High-Contrast clear
    assert.equal(snap.tabsOverflowing, true, `${label} 3+ multi-tab fixture overflows horizontally`);
    assert.equal(snap.tabsPadEnd, '20px', `${label} .egd-side-dock-tabs reserves 20px end fade padding`);
    if (label === 'hcDark') {
      assert.equal(snap.tabsMask, 'none', 'hcDark clears .egd-side-dock-tabs mask-image fade');
    } else {
      assert.match(snap.tabsMask, /linear-gradient/, `${label} .egd-side-dock-tabs paints linear-gradient fade mask (got ${snap.tabsMask})`);
    }

    // 4. Narrow 420px Stacked Browser Omnibox generous width (>= 220px) + crisp ellipsis
    assert.ok(
      snap.omnibox.width >= 220,
      `${label} 420px stacked Browser omnibox width >= 220px (got ${snap.omnibox.width.toFixed(1)}px)`,
    );
    assert.ok(
      snap.urlInput.width >= 220,
      `${label} 420px stacked Browser URL input width >= 220px (got ${snap.urlInput.width.toFixed(1)}px)`,
    );
    assert.equal(snap.urlTextOverflow, 'ellipsis', `${label} stacked Browser URL preserves text-overflow: ellipsis`);
    assert.ok(snap.urlOverflowX === 'hidden' || snap.urlOverflowX === 'clip', `${label} stacked Browser URL clips overflow cleanly (got ${snap.urlOverflowX})`);
    assert.equal(snap.urlWhiteSpace, 'nowrap', `${label} stacked Browser URL stays single-line`);
    assert.ok(
      snap.omnibox.right <= snap.stackDup.left + 0.5 && snap.stackMenu.right <= snap.stackItem.right + 0.5,
      `${label} stacked Browser toolbar controls fit cleanly without overlap (omniboxRight=${snap.omnibox.right}, dupLeft=${snap.stackDup.left}, menuRight=${snap.stackMenu.right}, itemRight=${snap.stackItem.right})`,
    );
  }
});

test('Flow 11 P0/P1 real Headless Gecko proof: Ontology overflow menu hit-test + 0px clip + 680/840/1440px bar 0px overflow, 420px Side-Dock Chat badge ellipsis + selected Engine note >= 5.0:1 AA, undocked Canvas Chat chip 0px vertical clip + unobstructed more trigger', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'r12b-flow11-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.setViewport(1440, 900);
  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)} + '\\nhtml,body{margin:0;padding:0;width:1440px;height:900px;overflow:hidden;background:var(--egd-surface);}';
    document.head.append(style);

    const root = document.documentElement;
    root.classList.add('egd-design-virtual', 'egd-side-dock-open');
    root.setAttribute('data-egd-motion', 'reduce');
    root.setAttribute('data-egd-theme', 'light');
    root.setAttribute('data-egd-chat-header-single-line', '1');

    const NS_SVG = 'http://www.w3.org/2000/svg';
    document.body.innerHTML = \`
      <div id="egd-canvas-layer" style="position:fixed;inset:0;">
        <div id="f11-onto-card" class="egd-canvas-card egd-ontology-card egd-entity-active" data-ontology-human-map="true" style="position:absolute;left:40px;top:60px;width:840px;height:560px;display:flex;flex-direction:column;">
          <div class="egd-card-body egd-ontology-body" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column;">
            <div class="egd-ontology-stage" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column;">
              <div id="f11-onto-human" class="egd-ontology-human" data-view-mode="graph" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column;">
                <div id="f11-onto-bar" class="egd-ontology-human-bar" data-bar-wrap="false" style="flex-shrink:0;flex-wrap:nowrap;">
                  <div class="egd-ontology-view-switch" role="group" style="display:inline-flex;align-items:center;gap:3px;flex-shrink:0;">
                    <button type="button" class="egd-ontology-view-switch-btn egd-ontology-human-filter-btn" aria-pressed="true">그래프</button>
                    <button type="button" class="egd-ontology-view-switch-btn egd-ontology-human-filter-btn" aria-pressed="false">목록</button>
                    <button type="button" class="egd-ontology-view-switch-btn egd-ontology-human-filter-btn" aria-pressed="false">기기·사용량</button>
                  </div>
                  <div id="f11-onto-topics" class="egd-ontology-human-topics" role="tablist" style="flex:1 1 140px;min-width:0;overflow-x:auto;overflow-y:hidden;">
                    <button type="button" class="egd-ontology-human-topic egd-ontology-human-topic-active" aria-selected="true"><span class="egd-ontology-human-topic-label">회사 서버</span></button>
                    <button type="button" class="egd-ontology-human-topic" aria-selected="false"><span class="egd-ontology-human-topic-label">팀 운영 규칙</span></button>
                    <button type="button" class="egd-ontology-human-topic" aria-selected="false"><span class="egd-ontology-human-topic-label">디자인 시스템</span></button>
                    <button type="button" class="egd-ontology-human-topic" aria-selected="false"><span class="egd-ontology-human-topic-label">배포 체크리스트</span></button>
                    <button type="button" class="egd-ontology-human-topic" aria-selected="false"><span class="egd-ontology-human-topic-label">운영 서버</span></button>
                  </div>
                  <span class="egd-ontology-human-summary" style="flex:0 0 auto;white-space:nowrap;">5개 주제 · 6개 사실</span>
                  <div class="egd-ontology-human-bar-actions" style="display:inline-flex;align-items:center;justify-content:flex-end;gap:8px;flex:0 0 auto;flex-wrap:nowrap;margin-left:auto;max-width:100%;">
                    <input type="search" class="egd-ontology-human-search-input" placeholder="기억 검색" />
                    <button type="button" class="egd-ontology-human-add-btn" style="flex-shrink:0;white-space:nowrap;">+ 기억 추가</button>
                    <div id="f11-onto-more-wrap" class="egd-ontology-human-more-wrap" style="flex-shrink:0;">
                      <button id="f11-onto-more-btn" type="button" class="egd-ontology-human-more-btn" aria-expanded="true">⋯</button>
                      <div id="f11-onto-more-menu" class="egd-ontology-human-more-menu" role="menu">
                        <button type="button" role="menuitem" class="egd-ontology-human-log-btn egd-ontology-human-more-item">최근 변경 6</button>
                        <button type="button" role="menuitem" class="egd-ontology-human-brief-btn egd-ontology-human-more-item">전체 브리프</button>
                        <button type="button" role="menuitem" class="egd-ontology-human-export-btn egd-ontology-human-more-item">마크다운 내보내기</button>
                        <button type="button" role="menuitem" class="egd-ontology-human-refresh-btn egd-ontology-human-more-item">새로고침</button>
                        <button type="button" role="menuitem" class="egd-ontology-human-debug-btn egd-ontology-human-more-item">진단</button>
                      </div>
                    </div>
                  </div>
                </div>
                <div id="f11-onto-main" class="egd-ontology-human-main" style="flex:1 1 auto;min-height:0;position:relative;">
                  <div id="f11-onto-graph-host" class="egd-ontology-visual-graph" style="width:100%;height:420px;position:relative;"></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div id="f11-canvas-chat" class="egd-canvas-card egd-chat-card egd-entity-active" style="position:absolute;left:560px;top:68px;width:396px;height:606px;">
          <div class="egd-chat-card-head">
            <div class="egd-chat-card-header">
              <div class="egd-card-dots-shell"><div class="egd-card-dots"><span class="egd-card-dot"></span><span class="egd-card-dot"></span><span class="egd-card-dot"></span></div></div>
              <div class="egd-chat-card-title-group">
                <span class="egd-window-grip"></span>
                <span class="egd-ui-icon egd-window-kind-icon"></span>
                <div class="egd-chat-card-title">Codex</div>
              </div>
              <span class="egd-desk-window-board" hidden></span>
              <button id="f11-canvas-chat-board" type="button" class="egd-desk-window-board-menu" data-owned="none" data-egd-head-glyph="1">
                <span>소속 없음</span>
                <span class="egd-head-glyph">◫</span>
              </button>
              <div class="egd-chat-card-actions">
                <button id="f11-canvas-chat-pin" type="button" class="egd-chat-card-action egd-desk-window-pin-side">📌</button>
                <button id="f11-canvas-chat-panel" type="button" class="egd-chat-card-action" data-testid="chat-move-to-panel">◫</button>
              </div>
            </div>
          </div>
          <div class="egd-chat-card-body">
            <div class="egd-codex-chat-shell egd-codex-chat-shell-canvas">
              <div class="egd-codex-chat-main">
                <div class="egd-codex-conversation-pane">
                  <div id="f11-canvas-chat-head" class="egd-codex-conversation-hud-head" data-kind="dm">
                    <button id="f11-canvas-chat-back" type="button" class="egd-codex-conversation-back">←</button>
                    <div class="egd-codex-conversation-hud-center">
                      <h2 class="egd-codex-conversation-hud-title">Codex</h2>
                      <div class="egd-codex-conversation-hud-badges">
                        <span class="egd-codex-thread-kind egd-codex-thread-kind-dm">Agent DM</span>
                        <span class="egd-codex-session-badge egd-codex-session-badge-fresh">새 대화</span>
                      </div>
                    </div>
                    <button id="f11-canvas-engine-chip" type="button" class="egd-codex-engine-chip">
                      <span id="f11-canvas-engine-chip-text" class="egd-codex-engine-chip-text">AI 설정</span>
                      <span class="egd-codex-engine-chip-icon">⌄</span>
                    </button>
                    <button id="f11-canvas-chat-more" type="button" class="egd-codex-conversation-menu-trigger">···</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <aside id="egd-side-dock" style="--egd-side-dock-width: 420px;">
        <div class="egd-side-dock-stage">
          <div id="f11-sd-chat-card" class="egd-canvas-card egd-side-dock-card egd-chat-card egd-entity-active">
            <div class="egd-chat-card-head">
              <div class="egd-chat-card-header">
                <div class="egd-card-dots-shell"><div class="egd-card-dots"></div></div>
                <div class="egd-chat-card-title-group">
                  <span class="egd-window-grip"></span>
                  <div class="egd-chat-card-title">Codex</div>
                </div>
                <span class="egd-desk-window-board" hidden></span>
                <button id="f11-sd-chat-board" type="button" class="egd-desk-window-board-menu" data-owned="none" data-egd-head-glyph="1">
                  <span>소속 없음</span>
                  <span class="egd-head-glyph">◫</span>
                </button>
                <div class="egd-chat-card-actions">
                  <button id="f11-sd-chat-pin" type="button" class="egd-chat-card-action egd-desk-window-pin-side" aria-pressed="true">📌</button>
                  <button id="f11-sd-chat-panel" type="button" class="egd-chat-card-action" data-testid="chat-move-to-panel">◫</button>
                </div>
              </div>
            </div>
            <div class="egd-chat-card-body">
              <div class="egd-codex-chat-shell egd-codex-chat-shell-canvas">
                <div class="egd-codex-chat-main">
                  <div class="egd-codex-conversation-pane">
                    <div id="f11-sd-chat-head" class="egd-codex-conversation-hud-head" data-kind="dm">
                      <button id="f11-sd-chat-back" type="button" class="egd-codex-conversation-back">←</button>
                      <div class="egd-codex-conversation-hud-center">
                        <h2 id="f11-sd-chat-title" class="egd-codex-conversation-hud-title">Codex</h2>
                        <div id="f11-sd-chat-badges" class="egd-codex-conversation-hud-badges">
                          <span id="f11-sd-chat-kind" class="egd-codex-thread-kind egd-codex-thread-kind-dm">Agent DM</span>
                          <span id="f11-sd-chat-session" class="egd-codex-session-badge egd-codex-session-badge-local">로컬 기록</span>
                        </div>
                      </div>
                      <button id="f11-sd-engine-chip" type="button" class="egd-codex-engine-chip" aria-expanded="true">
                        <span id="f11-sd-engine-chip-text" class="egd-codex-engine-chip-text">AI 설정</span>
                        <span class="egd-codex-engine-chip-icon">⌄</span>
                      </button>
                      <button id="f11-sd-chat-more" type="button" class="egd-codex-conversation-menu-trigger">···</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>

      <div id="f11-engine-panel" class="egd-codex-engine-panel" style="left: 1043px; top: 150px;">
        <div class="egd-codex-engine-section-label">AI 엔진</div>
        <div class="egd-codex-engine-choices">
          <button id="f11-engine-selected" type="button" class="egd-codex-engine-choice egd-codex-engine-choice-selected" aria-pressed="true">
            <span class="egd-codex-engine-choice-name">Codex</span>
            <span id="f11-engine-selected-note" class="egd-codex-engine-choice-note">ChatGPT Pro Lite · 사용 가능</span>
          </button>
        </div>
        <div class="egd-codex-engine-models">
          <button id="f11-model-selected" type="button" class="egd-codex-engine-model-choice egd-codex-engine-model-choice-selected" aria-checked="true">
            <span class="egd-codex-engine-model-name">GPT-6.2-Sol</span>
            <span id="f11-model-selected-note" class="egd-codex-engine-model-note">기본</span>
          </button>
        </div>
      </div>
    \`;

    const svg = document.createElementNS(NS_SVG, 'svg');
    svg.setAttribute('width', '800');
    svg.setAttribute('height', '420');
    svg.style.width = '100%';
    svg.style.height = '100%';
    const bgRect = document.createElementNS(NS_SVG, 'rect');
    bgRect.setAttribute('class', 'egd-ontology-graph-bg');
    bgRect.setAttribute('x', '0');
    bgRect.setAttribute('y', '0');
    bgRect.setAttribute('width', '800');
    bgRect.setAttribute('height', '420');
    svg.appendChild(bgRect);
    document.getElementById('f11-onto-graph-host').appendChild(svg);
  `);

  const probe = `(() => {
    const rc = (id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const cs = (id) => getComputedStyle(document.getElementById(id));

    // 1. Ontology more menu visibility, ancestor clip check, and elementFromPoint hit test
    const ontoCard = document.getElementById('f11-onto-card');
    const ontoBar = document.getElementById('f11-onto-bar');
    const ontoMenu = document.getElementById('f11-onto-more-menu');

    // Measure ontology menu at 840px (default open width)
    ontoCard.style.width = '840px';
    ontoBar.dataset.barWrap = 'false';
    ontoBar.style.flexWrap = 'nowrap';
    const menuRect = rc('f11-onto-more-menu');
    let bottomClipPx = 0;
    let rightClipPx = 0;
    let anc = ontoMenu.parentElement;
    while (anc && anc !== document.documentElement) {
      const acs = getComputedStyle(anc);
      const ar = anc.getBoundingClientRect();
      if (['hidden', 'clip', 'auto', 'scroll'].includes(acs.overflowY)) {
        bottomClipPx = Math.max(bottomClipPx, Math.max(0, menuRect.bottom - ar.bottom));
      }
      if (['hidden', 'clip', 'auto', 'scroll'].includes(acs.overflowX)) {
        rightClipPx = Math.max(rightClipPx, Math.max(0, menuRect.right - ar.right));
      }
      anc = anc.parentElement;
    }
    bottomClipPx = Math.max(bottomClipPx, Math.max(0, menuRect.bottom - window.innerHeight));
    rightClipPx = Math.max(rightClipPx, Math.max(0, menuRect.right - window.innerWidth));

    const midX = menuRect.left + menuRect.width / 2;
    const midY = menuRect.top + menuRect.height / 2;
    const hitMenu = document.elementFromPoint(midX, midY);
    const ontoMenuHitInsideSelf = Boolean(hitMenu && (hitMenu === ontoMenu || ontoMenu.contains(hitMenu)));
    const ontoMenuHitTag = hitMenu?.tagName?.toLowerCase?.() || null;

    // Measure .egd-ontology-human-bar horizontal overflow at 680px, 840px, 1440px
    const barOverflowByWidth = {};
    for (const [w, wrap] of [[680, true], [840, false], [1440, false]]) {
      ontoCard.style.width = w + 'px';
      ontoBar.dataset.barWrap = wrap ? 'true' : 'false';
      ontoBar.style.flexWrap = wrap ? 'wrap' : 'nowrap';
      barOverflowByWidth[String(w)] = {
        scrollW: ontoBar.scrollWidth,
        clientW: ontoBar.clientWidth,
        overflowPx: Math.max(0, ontoBar.scrollWidth - ontoBar.clientWidth),
      };
    }
    ontoCard.style.width = '840px';
    ontoBar.dataset.barWrap = 'false';
    ontoBar.style.flexWrap = 'nowrap';

    // 2a. 420px Side-Dock Chat header: short title (0px clip) + long title (clean ellipsis)
    const sdTitleEl = document.getElementById('f11-sd-chat-title');
    const sdSessionEl = document.getElementById('f11-sd-chat-session');
    sdTitleEl.textContent = 'Codex';
    const sdShortSessionRect = rc('f11-sd-chat-session');
    const sdShortNextRect = rc('f11-sd-chat-more');
    const sdEngineRect = rc('f11-sd-engine-chip');
    const sdShortSessionScrollW = sdSessionEl.scrollWidth;
    const sdShortSessionClientW = sdSessionEl.clientWidth;

    sdTitleEl.textContent = '아주 긴 프로젝트 기획 및 설계 논의 대화방';
    const sdLongSessionCs = cs('f11-sd-chat-session');
    const sdLongSessionRect = rc('f11-sd-chat-session');
    const sdLongNextRect = rc('f11-sd-chat-more');
    sdTitleEl.textContent = 'Codex';

    // 2b. Selected Engine choice note & model note colors for WCAG AA contrast check
    const panelBg = cs('f11-engine-panel').backgroundColor;
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const choiceBg = cs('f11-engine-selected').backgroundColor;
    const choiceNoteColor = cs('f11-engine-selected-note').color;
    const modelBg = cs('f11-model-selected').backgroundColor;
    const modelNoteColor = cs('f11-model-selected-note').color;
    const onSurfaceColor = cs('f11-engine-selected').color;

    // 3. Undocked Canvas Chat card (396px): engine chip text 0px vertical clip + unobstructed more trigger
    const chipTextEl = document.getElementById('f11-canvas-engine-chip-text');
    const sdChipTextEl = document.getElementById('f11-sd-engine-chip-text');
    const canvasMoreEl = document.getElementById('f11-canvas-chat-more');
    const canvasMoreRect = rc('f11-canvas-chat-more');
    const canvasBoardRect = rc('f11-canvas-chat-board');
    const canvasPinRect = rc('f11-canvas-chat-pin');
    const canvasEngineRect = rc('f11-canvas-engine-chip');
    // Move ontoCard out of the way before hit-testing canvas chat card
    ontoCard.style.display = 'none';
    const moreHit = document.elementFromPoint(
      canvasMoreRect.left + canvasMoreRect.width / 2,
      canvasMoreRect.top + canvasMoreRect.height / 2,
    );
    ontoCard.style.display = 'flex';
    const canvasMoreHitInsideSelf = Boolean(moreHit && (moreHit === canvasMoreEl || canvasMoreEl.contains(moreHit)));

    return {
      ontoBarOverflowX: cs('f11-onto-bar').overflowX,
      ontoBarOverflowY: cs('f11-onto-bar').overflowY,
      ontoMenuRect: menuRect,
      ontoBottomClipPx: Number(bottomClipPx.toFixed(1)),
      ontoRightClipPx: Number(rightClipPx.toFixed(1)),
      ontoMenuHitInsideSelf,
      ontoMenuHitTag,
      barOverflowByWidth,
      sdShortSessionRect,
      sdShortNextRect,
      sdEngineRect,
      sdShortSessionScrollW,
      sdShortSessionClientW,
      sdLongSessionDisplay: sdLongSessionCs.display,
      sdLongSessionTextOverflow: sdLongSessionCs.textOverflow,
      sdLongSessionOverflowX: sdLongSessionCs.overflowX,
      sdLongSessionWhiteSpace: sdLongSessionCs.whiteSpace,
      sdLongSessionRect,
      sdLongNextRect,
      panelBg,
      bodyBg,
      choiceBg,
      choiceNoteColor,
      modelBg,
      modelNoteColor,
      onSurfaceColor,
      canvasChipTextScrollH: chipTextEl.scrollHeight,
      canvasChipTextClientH: chipTextEl.clientHeight,
      sdChipTextScrollH: sdChipTextEl.scrollHeight,
      sdChipTextClientH: sdChipTextEl.clientHeight,
      canvasMoreRect,
      canvasBoardRect,
      canvasPinRect,
      canvasEngineRect,
      canvasMoreHitInsideSelf,
    };
  })()`;

  for (const [label, theme, scheme, contrast] of [
    ['light', 'light', 'light', 'no-preference'],
    ['dark', 'dark', 'dark', 'no-preference'],
    ['hcDark', 'dark', 'dark', 'more'],
  ]) {
    await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', ${JSON.stringify(theme)});`);
    await gecko.setEmulatedMedia([
      { name: 'prefers-color-scheme', value: scheme },
      { name: 'prefers-contrast', value: contrast },
    ]);
    const snap = await gecko.eval(probe);

    // 1. P0 Ontology overflow menu visibility + hit-test + 0px bar overflow at 680/840/1440px
    assert.equal(snap.ontoBarOverflowX, 'visible', `${label} .egd-ontology-human-bar overflow-x is visible`);
    assert.equal(snap.ontoBarOverflowY, 'visible', `${label} .egd-ontology-human-bar overflow-y is visible`);
    assert.ok(snap.ontoMenuRect.height >= 120, `${label} Ontology more menu height >= 120px (got ${snap.ontoMenuRect.height})`);
    assert.equal(snap.ontoBottomClipPx, 0, `${label} Ontology more menu bottomClipPx === 0 (got ${snap.ontoBottomClipPx})`);
    assert.equal(snap.ontoRightClipPx, 0, `${label} Ontology more menu rightClipPx === 0 (got ${snap.ontoRightClipPx})`);
    assert.equal(snap.ontoMenuHitInsideSelf, true, `${label} Ontology more menu elementFromPoint hits inside menu (hitTag=${snap.ontoMenuHitTag})`);
    for (const widthKey of ['680', '840', '1440']) {
      assert.equal(
        snap.barOverflowByWidth[widthKey].overflowPx,
        0,
        `${label} .egd-ontology-human-bar at ${widthKey}px has 0px horizontal overflow (scrollW=${snap.barOverflowByWidth[widthKey].scrollW}, clientW=${snap.barOverflowByWidth[widthKey].clientW})`,
      );
    }

    // 2a. 420px Side-Dock Chat header: zero clip on "새 대화" and clean ellipsis when constrained
    assert.ok(
      snap.sdShortSessionScrollW <= snap.sdShortSessionClientW + 1,
      `${label} 420px Side-Dock Chat "새 대화" has 0px clip (scrollW=${snap.sdShortSessionScrollW}, clientW=${snap.sdShortSessionClientW})`,
    );
    assert.ok(
      snap.sdShortSessionRect.right <= snap.sdShortNextRect.left - 1,
      `${label} 420px Side-Dock Chat "새 대화" never collides with the more trigger (${snap.sdShortSessionRect.right} <= ${snap.sdShortNextRect.left})`,
    );
    assert.equal(snap.sdLongSessionDisplay, 'block', `${label} constrained session badge uses block display so Gecko renders ellipsis`);
    assert.equal(snap.sdLongSessionTextOverflow, 'ellipsis', `${label} constrained session badge uses text-overflow: ellipsis`);
    assert.equal(snap.sdLongSessionOverflowX, 'hidden', `${label} constrained session badge clips overflow cleanly`);
    assert.equal(snap.sdLongSessionWhiteSpace, 'nowrap', `${label} constrained session badge stays single-line`);
    assert.ok(
      snap.sdLongSessionRect.right <= snap.sdLongNextRect.left + 0.5,
      `${label} long-title Side-Dock Chat session badge never collides with the more trigger (${snap.sdLongSessionRect.right} <= ${snap.sdLongNextRect.left})`,
    );

    // 2b. Selected Engine choice note & model note WCAG AA >= 5.0:1 contrast in Light & Dark
    const bodyRgb = parseGeckoRgb(snap.bodyBg);
    const panelRgb = compositeOver(parseGeckoRgb(snap.panelBg), bodyRgb);
    const choiceBgRgb = compositeOver(parseGeckoRgb(snap.choiceBg), panelRgb);
    const choiceNoteRgb = compositeOver(parseGeckoRgb(snap.choiceNoteColor), choiceBgRgb);
    const choiceRatio = contrastRatio(choiceNoteRgb, choiceBgRgb);
    assert.ok(
      choiceRatio >= 5.0,
      `${label} selected .egd-codex-engine-choice-note contrast >= 5.0:1 (got ${choiceRatio.toFixed(2)}:1, fg=${snap.choiceNoteColor}, bg=${snap.choiceBg})`,
    );

    const modelBgRgb = compositeOver(parseGeckoRgb(snap.modelBg), panelRgb);
    const modelNoteRgb = compositeOver(parseGeckoRgb(snap.modelNoteColor), modelBgRgb);
    const modelRatio = contrastRatio(modelNoteRgb, modelBgRgb);
    assert.ok(
      modelRatio >= 5.0,
      `${label} selected .egd-codex-engine-model-note contrast >= 5.0:1 (got ${modelRatio.toFixed(2)}:1, fg=${snap.modelNoteColor}, bg=${snap.modelBg})`,
    );
    if (label === 'hcDark') {
      assert.equal(snap.choiceNoteColor, snap.onSurfaceColor, 'hcDark selected engine choice note uses full --egd-on-surface ink');
    }

    // 3. Undocked Canvas Chat card (396px): 0px vertical clip on AI 설정 + unobstructed more trigger
    assert.ok(
      snap.canvasChipTextScrollH <= snap.canvasChipTextClientH,
      `${label} undocked Canvas Chat .egd-codex-engine-chip-text 0px vertical clip (scrollH=${snap.canvasChipTextScrollH}, clientH=${snap.canvasChipTextClientH})`,
    );
    assert.ok(
      snap.sdChipTextScrollH <= snap.sdChipTextClientH,
      `${label} Side-Dock Chat .egd-codex-engine-chip-text 0px vertical clip (scrollH=${snap.sdChipTextScrollH}, clientH=${snap.sdChipTextClientH})`,
    );
    assert.ok(
      snap.canvasMoreRect.width >= 20 && snap.canvasMoreRect.right + 2 <= snap.canvasPinRect.left,
      `${label} undocked Canvas Chat more trigger sits cleanly left of the card tools (moreRight=${snap.canvasMoreRect.right}, pinLeft=${snap.canvasPinRect.left})`,
    );
    // The head of a conversation is its name and faces: the engine is chosen under the name, and a card in no Board does not say so (3820f68ea).
    for (const [name, rect] of [['AI 설정', snap.canvasEngineRect], ['AI 설정 in the Side-Dock', snap.sdEngineRect], ['소속 없음', snap.canvasBoardRect]]) assert.equal(rect.width, 0, `${label} ${name} takes no room in the head`);
    assert.equal(snap.canvasMoreHitInsideSelf, true, `${label} undocked Canvas Chat more trigger is directly clickable via elementFromPoint`);
  }
});

test('Flow 12 final visual craft static & real Headless Gecko proof: Ontology SVG text knockout halo & 420px Side-Dock Chat code block soft-wrap', async (t) => {
  const rules = readCssRules(block);
  const plain = rules.filter((r) => r.media.length === 0);
  const declMap = (rule) => Object.fromEntries(rule ? rule.declarations : []);

  const haloRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-ontology-visual-graph *|text.egd-ontology-graph-node-label')
    && r.selectors.includes(':root.egd-design-virtual .egd-ontology-visual-graph *|text.egd-ontology-graph-node-sublabel')
    && r.selectors.includes(':root.egd-design-virtual *|svg.egd-ontology-v2-svg *|text.egd-ontology-graph-node-label')
    && r.selectors.includes(':root.egd-design-virtual *|svg.egd-ontology-v2-svg *|text.egd-ontology-graph-node-sublabel'),
  );
  assert.ok(haloRule, 'namespace-safe SVG text knockout halo rule present in EVEMESSYCRAFT');
  const halo = declMap(haloRule);
  assert.equal(halo['paint-order'], 'stroke fill');
  assert.equal(halo.stroke, 'var(--egd-surface-elevated)');
  assert.equal(halo['stroke-width'], '3px');
  assert.equal(halo['stroke-linejoin'], 'round');

  const sublabelClearanceRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-ontology-visual-graph *|text.egd-ontology-graph-node-sublabel')
    && r.selectors.includes(':root.egd-design-virtual *|svg.egd-ontology-v2-svg *|text.egd-ontology-graph-node-sublabel')
    && !r.selectors.includes(':root.egd-design-virtual .egd-ontology-visual-graph *|text.egd-ontology-graph-node-label'),
  );
  assert.ok(sublabelClearanceRule, 'sublabel halo vertical clearance rule present in EVEMESSYCRAFT');
  assert.equal(declMap(sublabelClearanceRule).transform, 'translateY(2px)');

  const sdCodeRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual #egd-side-dock .egd-codex-code-block'),
  );
  assert.ok(sdCodeRule, 'Side-Dock Chat .egd-codex-code-block soft-wrap rule present in EVEMESSYCRAFT');
  const sdCode = declMap(sdCodeRule);
  assert.equal(sdCode['white-space'], 'pre-wrap');
  assert.equal(sdCode['overflow-wrap'], 'anywhere');
  assert.equal(sdCode['word-break'], 'break-word');
  assert.equal(sdCode['scrollbar-width'], 'thin');

  const sdCodeInnerRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual #egd-side-dock .egd-codex-code-block code'),
  );
  assert.ok(sdCodeInnerRule, 'Side-Dock Chat .egd-codex-code-block code soft-wrap rule present in EVEMESSYCRAFT');
  const sdCodeInner = declMap(sdCodeInnerRule);
  assert.equal(sdCodeInner['white-space'], 'pre-wrap');
  assert.equal(sdCodeInner['overflow-wrap'], 'anywhere');
  assert.equal(sdCodeInner['word-break'], 'break-word');

  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'r13b-flow12-halo-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.setViewport(1280, 800);
  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)} + '\\nhtml,body{margin:0;padding:0;width:1280px;height:800px;overflow:hidden;background:var(--egd-surface);}';
    document.head.append(style);

    const root = document.documentElement;
    root.classList.add('egd-design-virtual', 'egd-side-dock-open');
    root.setAttribute('data-egd-motion', 'reduce');
    root.setAttribute('data-egd-theme', 'light');

    const NS_SVG = 'http://www.w3.org/2000/svg';
    document.body.innerHTML = \`
      <div id="f12-surface-probe" style="position:fixed;left:-9999px;top:0;width:10px;height:10px;background:var(--egd-surface-elevated);"></div>
      <div id="egd-canvas-layer" style="position:fixed;inset:0;">
        <div class="egd-canvas-card egd-ontology-card" data-ontology-human-map="true" style="position:absolute;left:24px;top:24px;width:680px;height:440px;">
          <div class="egd-ontology-human" data-view-mode="graph">
            <section id="f12-onto-graph" class="egd-ontology-visual-graph egd-ontology-graph-canvas" style="width:640px;height:360px;background:var(--egd-surface-elevated);"></section>
          </div>
        </div>
      </div>

      <aside id="egd-side-dock" style="position:fixed;top:0;right:0;bottom:0;width:420px;--egd-side-dock-width:420px;">
        <div class="egd-side-dock-stage" style="width:420px;height:100%;">
          <div class="egd-canvas-card egd-side-dock-card egd-chat-card egd-entity-active" style="width:100%;height:100%;">
            <div class="egd-chat-card-body" style="width:100%;padding:12px;box-sizing:border-box;">
              <div class="egd-codex-messages" style="width:100%;">
                <div class="egd-codex-message-row egd-codex-message-row-assistant">
                  <div class="egd-codex-message-stack" style="width:100%;">
                    <div class="egd-codex-bubble egd-codex-bubble-assistant" style="width:100%;box-sizing:border-box;">
                      <div class="egd-codex-bubble-content egd-codex-bubble-text">
                        <div id="f12-code-wrap-bash" class="egd-codex-code-wrap">
                          <div class="egd-codex-code-head"><span class="egd-codex-code-lang">bash</span></div>
                          <pre id="f12-code-bash" class="egd-codex-code-block" tabindex="0"><code id="f12-code-bash-inner">curl -sSf https://internal.example.invalid/api/v2/deployments/release-2026-12-11/verify --strict-mode --header "Authorization: Bearer &#36;{BACKUP_AUTH_TOKEN_ALPHA_BRAVO}" | jq '.status.summary.details'</code></pre>
                        </div>
                        <div id="f12-code-wrap-json" class="egd-codex-code-wrap">
                          <div class="egd-codex-code-head"><span class="egd-codex-code-lang">json</span></div>
                          <pre id="f12-code-json" class="egd-codex-code-block" tabindex="0"><code id="f12-code-json-inner">{"backupDirectory":"&#36;{BACKUP_ROOT}/snapshots/production-cluster-primary-east/archive-2026-12-11.tar.zst","retentionPolicy":"keep-30-daily-snapshots-without-truncation"}</code></pre>
                        </div>
                        <pre id="f12-code-short" class="egd-codex-code-block" tabindex="0"><code>echo ok</code></pre>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>
    \`;

    const svg = document.createElementNS(NS_SVG, 'svg');
    svg.setAttribute('id', 'f12-onto-svg');
    svg.setAttribute('class', 'egd-ontology-svg egd-ontology-v2-svg');
    svg.setAttribute('width', '640');
    svg.setAttribute('height', '360');
    svg.setAttribute('viewBox', '0 0 640 360');

    const edge = document.createElementNS(NS_SVG, 'path');
    edge.setAttribute('class', 'egd-ontology-graph-edge egd-ontology-graph-edge-resource-machine');
    edge.setAttribute('d', 'M 60 140 Q 220 140 420 140');
    edge.setAttribute('stroke-dasharray', '4 4');
    edge.setAttribute('fill', 'none');

    const gMachine = document.createElementNS(NS_SVG, 'g');
    gMachine.setAttribute('class', 'egd-ontology-graph-node egd-ontology-graph-node-resource-machine');
    gMachine.setAttribute('transform', 'translate(220 110)');

    const lblMachine = document.createElementNS(NS_SVG, 'text');
    lblMachine.setAttribute('id', 'f12-lbl-machine');
    lblMachine.setAttribute('class', 'egd-ontology-graph-node-label');
    lblMachine.setAttribute('x', '0');
    lblMachine.setAttribute('y', '28');
    lblMachine.setAttribute('text-anchor', 'middle');
    lblMachine.setAttribute('font-size', '11');
    lblMachine.setAttribute('font-weight', '600');
    lblMachine.textContent = '로컬 컴퓨터';

    const subMachine = document.createElementNS(NS_SVG, 'text');
    subMachine.setAttribute('id', 'f12-sub-machine');
    subMachine.setAttribute('class', 'egd-ontology-graph-node-sublabel egd-ontology-graph-node-sublabel-machine');
    subMachine.setAttribute('x', '0');
    subMachine.setAttribute('y', '46');
    subMachine.setAttribute('text-anchor', 'middle');
    subMachine.setAttribute('font-size', '9.5');
    subMachine.setAttribute('font-weight', '600');
    subMachine.textContent = 'CPU 49% · RAM 76%';
    gMachine.append(lblMachine, subMachine);

    const gQuota = document.createElementNS(NS_SVG, 'g');
    gQuota.setAttribute('class', 'egd-ontology-graph-node egd-ontology-graph-node-resource-quota');
    gQuota.setAttribute('transform', 'translate(420 110)');

    const lblQuota = document.createElementNS(NS_SVG, 'text');
    lblQuota.setAttribute('id', 'f12-lbl-quota');
    lblQuota.setAttribute('class', 'egd-ontology-graph-node-label');
    lblQuota.setAttribute('x', '0');
    lblQuota.setAttribute('y', '28');
    lblQuota.setAttribute('text-anchor', 'middle');
    lblQuota.setAttribute('font-size', '11');
    lblQuota.setAttribute('font-weight', '600');
    lblQuota.textContent = 'Codex 일간';

    const subQuota = document.createElementNS(NS_SVG, 'text');
    subQuota.setAttribute('id', 'f12-sub-quota');
    subQuota.setAttribute('class', 'egd-ontology-graph-node-sublabel egd-ontology-graph-node-sublabel-quota');
    subQuota.setAttribute('x', '0');
    subQuota.setAttribute('y', '46');
    subQuota.setAttribute('text-anchor', 'middle');
    subQuota.setAttribute('font-size', '9.5');
    subQuota.setAttribute('font-weight', '600');
    subQuota.textContent = '6일 13시간 후 초기화';
    gQuota.append(lblQuota, subQuota);

    svg.append(edge, gMachine, gQuota);
    document.getElementById('f12-onto-graph').appendChild(svg);
  `);

  const probe = `(() => {
    const cs = (id) => getComputedStyle(document.getElementById(id));
    const el = (id) => document.getElementById(id);
    const readTextHalo = (id) => {
      const s = cs(id);
      return {
        paintOrder: s.paintOrder,
        stroke: s.stroke,
        strokeWidth: s.strokeWidth,
        strokeLinejoin: s.strokeLinejoin,
        fill: s.fill,
      };
    };
    const readCode = (preId, wrapId, innerId) => {
      const pre = el(preId);
      const wrap = wrapId ? el(wrapId) : null;
      const inner = innerId ? el(innerId) : null;
      const s = getComputedStyle(pre);
      const si = inner ? getComputedStyle(inner) : null;
      return {
        whiteSpace: s.whiteSpace,
        overflowWrap: s.overflowWrap,
        wordBreak: s.wordBreak,
        scrollbarWidth: s.scrollbarWidth,
        innerWhiteSpace: si ? si.whiteSpace : null,
        innerOverflowWrap: si ? si.overflowWrap : null,
        innerWordBreak: si ? si.wordBreak : null,
        scrollWidth: pre.scrollWidth,
        clientWidth: pre.clientWidth,
        height: pre.getBoundingClientRect().height,
        wrapScrollWidth: wrap ? wrap.scrollWidth : null,
        wrapClientWidth: wrap ? wrap.clientWidth : null,
      };
    };
    return {
      surfaceElevated: cs('f12-surface-probe').backgroundColor,
      lblMachine: readTextHalo('f12-lbl-machine'),
      subMachine: readTextHalo('f12-sub-machine'),
      lblQuota: readTextHalo('f12-lbl-quota'),
      subQuota: readTextHalo('f12-sub-quota'),
      machineHaloGapPx: el('f12-sub-machine').getBoundingClientRect().top - el('f12-lbl-machine').getBoundingClientRect().bottom,
      quotaHaloGapPx: el('f12-sub-quota').getBoundingClientRect().top - el('f12-lbl-quota').getBoundingClientRect().bottom,
      codeBash: readCode('f12-code-bash', 'f12-code-wrap-bash', 'f12-code-bash-inner'),
      codeJson: readCode('f12-code-json', 'f12-code-wrap-json', 'f12-code-json-inner'),
      codeShortHeight: el('f12-code-short').getBoundingClientRect().height,
    };
  })()`;

  for (const [label, theme, scheme, contrast] of [
    ['light', 'light', 'light', 'no-preference'],
    ['dark', 'dark', 'dark', 'no-preference'],
    ['hcDark', 'dark', 'dark', 'more'],
  ]) {
    await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', ${JSON.stringify(theme)});`);
    await gecko.setEmulatedMedia([
      { name: 'prefers-color-scheme', value: scheme },
      { name: 'prefers-contrast', value: contrast },
    ]);
    const snap = await gecko.eval(probe);

    const surfaceRgb = parseGeckoRgb(snap.surfaceElevated);
    assert.ok(surfaceRgb, `${label} --egd-surface-elevated resolved (${snap.surfaceElevated})`);

    for (const [key, item] of [
      ['lblMachine', snap.lblMachine],
      ['subMachine', snap.subMachine],
      ['lblQuota', snap.lblQuota],
      ['subQuota', snap.subQuota],
    ]) {
      assert.ok(
        String(item.paintOrder || '').includes('stroke'),
        `${label} ${key} paintOrder contains stroke (got ${item.paintOrder})`,
      );
      assert.equal(item.strokeWidth, '3px', `${label} ${key} strokeWidth === 3px (got ${item.strokeWidth})`);
      assert.equal(item.strokeLinejoin, 'round', `${label} ${key} strokeLinejoin === round (got ${item.strokeLinejoin})`);
      assert.equal(
        item.stroke,
        snap.surfaceElevated,
        `${label} ${key} stroke resolves to --egd-surface-elevated (${item.stroke} vs ${snap.surfaceElevated})`,
      );
      const fillRgb = parseGeckoRgb(item.fill);
      assert.ok(fillRgb, `${label} ${key} fill resolved (${item.fill})`);
      const ratio = contrastRatio(fillRgb, surfaceRgb);
      assert.ok(ratio >= 4.5, `${label} ${key} text fill contrast >= 4.5:1 (got ${ratio.toFixed(2)}:1)`);
    }
    assert.ok(
      snap.machineHaloGapPx > 0,
      `${label} machine label/sublabel 3px halo vertical gap > 0 (got ${snap.machineHaloGapPx.toFixed(2)}px)`,
    );
    assert.ok(
      snap.quotaHaloGapPx > 0,
      `${label} quota label/sublabel 3px halo vertical gap > 0 (got ${snap.quotaHaloGapPx.toFixed(2)}px)`,
    );

    for (const [key, code] of [
      ['codeBash', snap.codeBash],
      ['codeJson', snap.codeJson],
    ]) {
      assert.equal(code.whiteSpace, 'pre-wrap', `${label} ${key} white-space is pre-wrap`);
      assert.equal(code.overflowWrap, 'anywhere', `${label} ${key} overflow-wrap is anywhere`);
      assert.equal(code.wordBreak, 'break-word', `${label} ${key} word-break is break-word`);
      assert.equal(code.scrollbarWidth, 'thin', `${label} ${key} scrollbar-width is thin`);
      assert.equal(code.innerWhiteSpace, 'pre-wrap', `${label} ${key} code white-space is pre-wrap`);
      assert.equal(code.innerOverflowWrap, 'anywhere', `${label} ${key} code overflow-wrap is anywhere`);
      assert.equal(code.innerWordBreak, 'break-word', `${label} ${key} code word-break is break-word`);
      assert.ok(
        code.scrollWidth <= code.clientWidth + 1,
        `${label} ${key} 420px Side-Dock zero horizontal clip (scrollWidth=${code.scrollWidth}, clientWidth=${code.clientWidth})`,
      );
      assert.ok(
        code.wrapScrollWidth <= code.wrapClientWidth + 1,
        `${label} ${key} wrapper zero horizontal clip (wrapScrollWidth=${code.wrapScrollWidth}, wrapClientWidth=${code.wrapClientWidth})`,
      );
      assert.ok(
        code.height > snap.codeShortHeight * 1.6,
        `${label} ${key} actually wraps onto multiple lines (height=${code.height.toFixed(1)}px vs single=${snap.codeShortHeight.toFixed(1)}px)`,
      );
    }
  }
});

test('Flow 14 visual craft: Minimap Side-Dock clearance, 560px Bottom Dock clamping, Board Switcher search ring & zero duplicate 보드 suffix', () => {
  const rules = readCssRules(block);
  const plain = rules.filter((r) => r.media.length === 0);
  const wideMedia = rules.filter((r) => r.media.some((m) => /min-width:\s*1261px/.test(m)));
  const declMap = (rule) => Object.fromEntries(rule?.declarations || []);

  const minimapRight = declMap(plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual.egd-side-dock-open:not(.egd-side-dock-collapsed, .egd-side-dock-left) #egd-desk-minimap'),
  ));
  assert.match(minimapRight.right || '', /--egd-side-dock-right-offset.*16px/, 'Minimap shifts left clear of open Right Side-Dock');
  assert.equal(minimapRight['z-index'], '100090', 'Minimap floats above Side-Dock');

  const dockWideRight = declMap(wideMedia.find((r) =>
    r.selectors.includes(':root.egd-design-virtual.egd-side-dock-open:not(.egd-side-dock-collapsed, .egd-side-dock-left) #egd-dock'),
  ));
  assert.match(dockWideRight.left || '', /min\([\s\S]*max\([\s\S]*444px/, 'Wide Side-Dock clamps Bottom Dock clear of Zoom indicator');

  const searchInput = declMap(plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual #egd-agenda-switcher .egd-agenda-switch-search-input'),
  ));
  assert.equal(searchInput.appearance, 'none', 'Board Switcher search input strips native macOS searchfield pill ring');

  const sideDockTabs = plain.filter((r) => r.selectors.includes(':root.egd-design-virtual #egd-side-dock .egd-side-dock-tabs'));
  assert.ok(sideDockTabs.some((r) => declMap(r)['padding-block'] === '4px'), 'Side-Dock tab strip reserves vertical room for focus outline');

  const surfaceJs = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  assert.match(surfaceJs, /if \(node\.classList\?\.contains\('egd-side-dock-card'\)\) return false;/, 'Minimap excludes pinned Side-Dock cards');
  assert.match(surfaceJs, /boardTitle\.endsWith\('보드'\) \? boardTitle : `\$\{boardTitle\} 보드`/, 'Cmd+K rail search avoids duplicate 보드 suffix');

  const stickyTour = declMap(plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-vbrief[data-brief-surface="inspector"] .egd-vbrief-tour[data-compact="true"]'),
  ));
  assert.equal(stickyTour.background, 'var(--egd-surface-elevated)', 'Sticky Side-Dock brief tour bar uses 100% opaque surface background');
  assert.equal(stickyTour['z-index'], '8', 'Sticky Side-Dock brief tour bar sits cleanly above scrolled blocks');

  const hiCodeLn = declMap(plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-vbrief :is(.egd-vbrief-code-line[data-highlight="true"], .egd-vbrief-code-line[data-diff-line="hunk"]) .egd-vbrief-code-ln'),
  ));
  assert.equal(hiCodeLn.color, 'var(--egd-on-surface)', 'Highlighted code/diff line numbers use full on-surface ink for WCAG AA');

  const railSearchFocus = declMap(plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual #egd-desk-rail .egd-rail-search:focus-within'),
  ));
  assert.equal(railSearchFocus.outline, 'var(--egd-focus-outline)', 'Top rail search uses canonical 2px focus ring');
  assert.equal(railSearchFocus['outline-offset'], 'var(--egd-focus-outline-offset)', 'Top rail search uses canonical focus offset');
  assert.match(surfaceJs, /prev\.id === 'egd-side-dock-toggle'/, 'Progressive disclosure skips #egd-side-dock-toggle when locating Minimap button');
});
