// W4-edge-clearance (behind existing EGDESK_AGENT_ONSITE_PRESENCE, no new flag):
// Numerical 0px overlap (gap >= 0px) tests for W4 directional edge pills across all
// 4 sides (top, bottom, left, right) against visible card outer borders, chrome, and
// sibling edge dots, plus DOM refinement integration, CSS/JS invariants, and git-show
// off-path byte-identity proof comparing fixed base commit B (1d3dc036) against the
// pinned implementation commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { compileFunction } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as Attention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');

const BASE_COMMIT = '1d3dc0361e96301cf441fe8d11c95f9ba0b6c28c';
const CANDIDATE_COMMIT = 'a74a46e625d926c64f589ddb8974e0344fb64d36';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const SURFACE_JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const AGENTON_JS_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskAgentOn.sys.mjs');

function assertClearOfRects(pillRect, rects, label, minGap = 0) {
  for (let i = 0; i < rects.length; i += 1) {
    const target = rects[i];
    const area = AgentOn.edgeRectsOverlapArea(pillRect, target);
    const gap = AgentOn.edgeRectsMinGap(pillRect, target);
    assert.equal(area, 0, `${label} vs rect[${i}]: expected 0px overlap, got ${area}px^2 (pill=${JSON.stringify(pillRect)}, rect=${JSON.stringify(target)})`);
    assert.ok(gap >= minGap, `${label} vs rect[${i}]: expected gap >= ${minGap}px, got ${gap}px`);
  }
}

function assertZeroPairwise(dots, measure, isOnsite, label) {
  const rects = dots.map(dot => ({
    dot,
    onsite: isOnsite(dot),
    rect: AgentOn.onsiteEdgeDotRect(dot, measure ? measure(dot) : null, isOnsite(dot)),
  }));
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const area = AgentOn.edgeRectsOverlapArea(rects[i].rect, rects[j].rect);
      assert.equal(area, 0, `${label}: ${rects[i].dot.key} overlaps ${rects[j].dot.key} by ${area}px^2`);
    }
  }
  return rects;
}

function fakeNode(id = '', tag = 'div') {
  const n = {
    id,
    tag,
    isConnected: true,
    hidden: false,
    dataset: {},
    attrs: new Map(),
    children: [],
    writes: [],
    parent: null,
    classes: new Set(),
    style: {},
    title: '',
    textContent: '',
  };
  n.classList = {
    contains: c => n.classes.has(c),
    add: c => { n.writes.push(`class+ ${c}`); n.classes.add(c); },
    remove: c => { n.writes.push(`class- ${c}`); n.classes.delete(c); },
  };
  n.setAttribute = (k, v) => { n.writes.push(`attr ${k}=${v}`); n.attrs.set(k, String(v)); };
  n.getAttribute = k => (n.attrs.has(k) ? n.attrs.get(k) : null);
  n.removeAttribute = k => { n.writes.push(`unattr ${k}`); n.attrs.delete(k); };
  n.appendChild = child => { n.writes.push('append'); child.parent = n; n.children.push(child); return child; };
  n.remove = () => {
    if (n.parent) {
      n.parent.writes.push('remove');
      n.parent.children = n.parent.children.filter(c => c !== n);
      n.parent = null;
    }
  };
  n.replaceChildren = (...next) => {
    n.children = [];
    for (const ch of next.flat()) {
      if (ch == null) continue;
      if (typeof ch === 'object') ch.parent = n;
      n.children.push(ch);
    }
  };
  n.querySelector = sel => {
    const m = /^:scope\s*>\s*\.([^\s]+)$/.exec(sel);
    if (m) return n.children.find(c => c?.classList?.contains?.(m[1])) || null;
    return null;
  };
  return n;
}

// =========================================================================
// 1. TOP edge clearance: w2-dark-qa-1-wide.png reproduction + tight/compact
// =========================================================================

test('W4 TOP clearance: exact w2-dark-qa-1-wide.png geometry (rail=52, card top=71, 19px gutter) clears card outer border with 0px overlap', () => {
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 };
  const bag = { left: 14, top: 78, right: 78, bottom: 395, width: 64, height: 317 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708, width: 344, height: 46 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706, width: 175, height: 35 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };

  // Measured from w2-dark-qa-1-wide.png (2560x1440 @ 2x -> 1280x720 CSS px):
  // Ontology card outer border sits at left=60, top=71, right=1222, bottom=651.
  const ontologyWide = { left: 60, top: 71, right: 1222, bottom: 651, width: 1162, height: 580 };
  const rawTop = { key: 'view:chat-conv', type: 'view', side: 'top', id: 'chat-conv', x: 600, y: 54, text: '', label: 'Conversation...' };

  // Pre-fix reproduction: 22px pill at y=54 spans 54..76, overlapping card top=71 by 5px.
  const preFixRect = AgentOn.onsiteEdgeDotRect(rawTop, { width: 135.9, height: 22 }, true);
  assert.ok(AgentOn.edgeRectsOverlapArea(preFixRect, ontologyWide) > 650, 'pre-fix geometry reproduces screenshot overlap');

  for (const [label, measured] of [
    ['measured 135.9x22', { width: 135.9, height: 22 }],
    ['unmeasured fallback', null],
  ]) {
    const out = AgentOn.layoutOnsiteEdgeDots([rawTop], {
      isOnsite: d => d.id === 'chat-conv',
      measure: () => measured,
      viewport,
      safe,
      dock,
      avoidTop: [rail],
      avoidLeft: [zoom, bag],
      avoidCards: [ontologyWide],
    });
    assert.equal(out[0].fit, 'tight', `${label}: uses tight top gutter fit (18px) to keep full agent label centered`);
    const rect = AgentOn.onsiteEdgeDotRect(out[0], measured, true);
    assertClearOfRects(rect, [ontologyWide], `${label} vs ontology card`, 0);
    assertClearOfRects(rect, [rail, bag, dock, zoom], `${label} vs chrome`, 0);
    assert.ok(rect.bottom <= ontologyWide.top, `${label}: pill bottom (${rect.bottom}) <= card top (${ontologyWide.top})`);
    assert.ok(rect.top >= rail.bottom + 1, `${label}: pill top (${rect.top}) must be at least 1px below rail bottom (${rail.bottom})`);
  }

  // Fractional zoom coordinates (95% zoom: top=71.3) still maintain 0px overlap
  const fractionalCard = { left: 60.4, top: 71.3, right: 1222.6, bottom: 651.2 };
  const outFrac = AgentOn.layoutOnsiteEdgeDots([rawTop], {
    isOnsite: () => true,
    measure: () => ({ width: 135.9, height: 22 }),
    viewport,
    safe,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: [fractionalCard],
  });
  const fracRect = AgentOn.onsiteEdgeDotRect(outFrac[0], { width: 135.9, height: 22 }, true);
  assertClearOfRects(fracRect, [fractionalCard, rail, bag], 'fractional-zoom top pill', 0);
  assert.ok(fracRect.top >= rail.bottom + 1);

  // Even tighter vertical gutter (card top=60, 8px gutter < 18px) with open 50px left/right margins:
  // falls back cleanly to compact top pill in top-left/top-right margin with 0px overlap.
  const ultraTightCard = { left: 60, top: 60, right: 1222, bottom: 651 };
  const outCompact = AgentOn.layoutOnsiteEdgeDots([rawTop], {
    isOnsite: () => true,
    measure: () => ({ width: 135.9, height: 22 }),
    viewport,
    safe,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: [ultraTightCard],
  });
  assert.equal(outCompact[0].fit, 'compact', 'switches to compact pill when vertical gutter < 18px');
  const compactRect = AgentOn.onsiteEdgeDotRect(outCompact[0], { width: 135.9, height: 22 }, true);
  assertClearOfRects(compactRect, [ultraTightCard, rail, bag], 'ultra-tight top compact pill', 0);
  assert.ok(compactRect.top >= rail.bottom + 1);
  assert.ok(compactRect.left >= 8 && compactRect.right <= viewport.width - 8);
});

// =========================================================================
// 2. RIGHT & TOP-RIGHT corner clearance
// =========================================================================

test('W4 RIGHT clearance: avoids right-edge cards, top-right card corners, full-height cards, and sibling dots with 0px overlap', () => {
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };
  const pillDim = { width: 135.9, height: 28 };

  // A. Wide Ontology card (right=1222, bottom=651): right pill slides cleanly below card (0px overlap with card & dock)
  const wideCard = { left: 60, top: 71, right: 1222, bottom: 651 };
  const rightRaw = { key: 'view:r1', type: 'view', side: 'right', id: 'r1', x: 1268, y: 300, text: '', label: 'Codex' };
  const outWide = AgentOn.layoutOnsiteEdgeDots([rightRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidCards: [wideCard],
  });
  const rWide = AgentOn.onsiteEdgeDotRect(outWide[0], pillDim, true);
  assertClearOfRects(rWide, [wideCard, rail, dock], 'right pill vs wide Ontology card', 0);
  assert.ok(rWide.right <= viewport.width - 8 && rWide.bottom <= viewport.height - 8);

  // B. Top-right card corner + simultaneous top & right W4 pills
  const topRightCard = { left: 820, top: 96, right: 1255, bottom: 380 };
  const cornerDots = [
    { key: 'view:top-c', type: 'view', side: 'top', id: 'top-c', x: 1120, y: 70, text: '', label: 'Top' },
    { key: 'view:right-c', type: 'view', side: 'right', id: 'right-c', x: 1268, y: 120, text: '', label: 'Right' },
    { key: 'view:right-reg', type: 'view', side: 'right', id: 'right-reg', x: 1268, y: 410, text: '', label: 'Reg' },
  ];
  const isCornerOns = d => d.id === 'top-c' || d.id === 'right-c';
  const measureCorner = d => (d.id === 'top-c' ? { width: 135.9, height: 22 } : d.id === 'right-c' ? pillDim : { width: 22, height: 22 });
  const outCorner = AgentOn.layoutOnsiteEdgeDots(cornerDots, {
    isOnsite: isCornerOns,
    measure: measureCorner,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidCards: [topRightCard],
  });
  const cornerRects = assertZeroPairwise(outCorner, measureCorner, isCornerOns, 'top-right corner');
  for (const r of cornerRects.filter(x => x.onsite)) {
    assertClearOfRects(r.rect, [topRightCard, rail, dock], `corner ${r.dot.key}`, 0);
  }

  // C. Full-height card leaving 50px right margin (right=1222, top=56, bottom=710): right pill uses compact fit in right margin
  const fullHeightCard = { left: 60, top: 56, right: 1222, bottom: 710 };
  const outCompactRight = AgentOn.layoutOnsiteEdgeDots([rightRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidCards: [fullHeightCard],
  });
  assert.equal(outCompactRight[0].fit, 'compact', 'full-height card uses compact right margin pill');
  const rCompact = AgentOn.onsiteEdgeDotRect(outCompactRight[0], pillDim, true);
  assertClearOfRects(rCompact, [fullHeightCard, rail, dock], 'compact right pill vs full-height card', 0);

  // D. Multiple right W4 pills hitting the same card: both clear card AND stay 0px apart from each other
  const multiRight = [
    { key: 'view:mr1', type: 'view', side: 'right', id: 'mr1', x: 1268, y: 200, text: '', label: 'A' },
    { key: 'view:mr2', type: 'view', side: 'right', id: 'mr2', x: 1268, y: 240, text: '', label: 'B' },
  ];
  const rightCard = { left: 700, top: 100, right: 1240, bottom: 480 };
  const outMulti = AgentOn.layoutOnsiteEdgeDots(multiRight, {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidCards: [rightCard],
  });
  const multiRects = assertZeroPairwise(outMulti, () => pillDim, () => true, 'multi-right');
  for (const r of multiRects) assertClearOfRects(r.rect, [rightCard, rail, dock], r.dot.key, 0);
});

// =========================================================================
// 3. LEFT & LEFT-CORNER clearance (with left rail #egd-preset-bag & zoom)
// =========================================================================

test('W4 LEFT clearance: avoids left-edge cards, #egd-preset-bag, #egd-zoom-indicator, and #egd-desk-rail with 0px overlap', () => {
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52 };
  const bag = { left: 14, top: 78, right: 78, bottom: 395 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };
  const pillDim = { width: 128, height: 28 };

  // A. Left card starting at x=95..540, y=80..480: left pill slides below card with 0px overlap against card, bag, zoom
  const leftCard = { left: 95, top: 80, right: 540, bottom: 480 };
  const leftRaw = { key: 'view:l1', type: 'view', side: 'left', id: 'l1', x: 90, y: 240, text: '', label: 'Left' };
  const outLeft = AgentOn.layoutOnsiteEdgeDots([leftRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: [leftCard],
  });
  const rLeft = AgentOn.onsiteEdgeDotRect(outLeft[0], pillDim, true);
  assertClearOfRects(rLeft, [leftCard, rail, bag, zoom, dock], 'left pill vs left card', 0);

  // B. Full-height left card at x=136: full-width 128px pill fits cleanly in outer left gutter (8..136) below #egd-preset-bag
  const fullLeftCard = { left: 136, top: 56, right: 620, bottom: 710 };
  const outFullLeft = AgentOn.layoutOnsiteEdgeDots([leftRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: [fullLeftCard],
  });
  assert.equal(outFullLeft[0].fit, undefined, 'keeps full agent name when outer left gutter below bag fits 128px');
  const rFullLeft = AgentOn.onsiteEdgeDotRect(outFullLeft[0], pillDim, true);
  assertClearOfRects(rFullLeft, [fullLeftCard, rail, bag, zoom, dock], 'full-width left gutter pill', 0);

  // C. Tighter full-height left card at x=130 (8+128 > 130): compact left pill fits cleanly in corridor between bag (78) and card (130)
  const tightLeftCard = { left: 130, top: 56, right: 620, bottom: 710 };
  const outCompactLeft = AgentOn.layoutOnsiteEdgeDots([leftRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: [tightLeftCard],
  });
  assert.equal(outCompactLeft[0].fit, 'compact', 'tight full-height left card uses compact left corridor pill');
  const rCompactLeft = AgentOn.onsiteEdgeDotRect(outCompactLeft[0], pillDim, true);
  assertClearOfRects(rCompactLeft, [tightLeftCard, rail, bag, zoom, dock], 'compact left pill', 0);
});

// =========================================================================
// 4. BOTTOM clearance + F2B #2/#3/#5 preservation
// =========================================================================

test('W4 BOTTOM clearance: avoids bottom cards on both sides of dock while preserving F2B #2 dock gap, #3 dot clearance, and #5 click trace', () => {
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };
  const pillDim = { width: 112.23, height: 28 };

  // A. Card reaching y=705 on the left of dock: bottom W4 pill slides cleanly to right of dock with >=12px dock gap and 0px card overlap
  const leftBottomCard = { left: 100, top: 200, right: 440, bottom: 705 };
  const botRaw = { key: 'view:b1', type: 'view', side: 'bottom', id: 'b1', x: 400, y: 685, text: '', label: 'Antigravity' };
  const outSlide = AgentOn.layoutOnsiteEdgeDots([botRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidLeft: [zoom],
    avoidTop: [rail],
    avoidCards: [leftBottomCard],
  });
  const rSlide = AgentOn.onsiteEdgeDotRect(outSlide[0], pillDim, true);
  assertClearOfRects(rSlide, [leftBottomCard, zoom, rail], 'bottom slide vs left-bottom card', 0);
  assertClearOfRects(rSlide, [dock], 'bottom slide vs dock', AgentOn.AGENT_ONSITE_EDGE_LAYOUT.dockGap);

  // B. Wide card ending at bottom=684 (28px above viewport bottom - edgePad = 712): bottom pill shifts down into 684..712
  const wideLowCard = { left: 100, top: 76, right: 1280, bottom: 684 };
  const outShift = AgentOn.layoutOnsiteEdgeDots([botRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidLeft: [zoom],
    avoidTop: [rail],
    avoidCards: [wideLowCard],
  });
  const rShift = AgentOn.onsiteEdgeDotRect(outShift[0], pillDim, true);
  assertClearOfRects(rShift, [wideLowCard, zoom, rail], 'bottom vertical shift vs wide card', 0);
  assertClearOfRects(rShift, [dock], 'bottom vertical shift vs dock', AgentOn.AGENT_ONSITE_EDGE_LAYOUT.dockGap);
  assert.ok(rShift.bottom <= viewport.height - 8);

  // C. Narrow bottom gutter (bottom=692 -> 20px above 712): tight 18px bottom pill fits with 0px card & dock overlap
  const lowerWideCard = { left: 0, top: 76, right: 1280, bottom: 692 };
  const outTightBot = AgentOn.layoutOnsiteEdgeDots([botRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidLeft: [zoom],
    avoidTop: [rail],
    avoidCards: [lowerWideCard],
  });
  assert.equal(outTightBot[0].fit, 'tight', 'uses tight bottom gutter fit when only 20px below wide card');
  const rTightBot = AgentOn.onsiteEdgeDotRect(outTightBot[0], pillDim, true);
  assertClearOfRects(rTightBot, [lowerWideCard, zoom, rail], 'tight bottom pill', 0);
  assertClearOfRects(rTightBot, [dock], 'tight bottom pill vs dock', AgentOn.AGENT_ONSITE_EDGE_LAYOUT.dockGap);

  // D. Bottom side without dock: avoids visible card at bottom edge
  const noDockCard = { left: 200, top: 300, right: 700, bottom: 710 };
  const outNoDock = AgentOn.layoutOnsiteEdgeDots([botRaw], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    avoidLeft: [zoom],
    avoidTop: [rail],
    avoidCards: [noDockCard],
  });
  const rNoDock = AgentOn.onsiteEdgeDotRect(outNoDock[0], pillDim, true);
  assertClearOfRects(rNoDock, [noDockCard, zoom, rail], 'no-dock bottom pill', 0);

  // E. F2B #5 invariant: clicking working W4 pill never drops active edge trace
  const ctrl = AgentOn.createOnsitePresence({
    isOn: () => true,
    setTimer: () => 1,
    clearTimer: () => {},
    face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
    make: () => { const m = fakeNode('', 'mark'); m.classes.add(AgentOn.AGENT_ONSITE_CLASS); return m; },
    update: () => {},
  });
  const card = fakeNode('egd-chat-card-f5', 'card');
  ctrl.sync(card, AgentOn.onsiteCardFact('chat', { state: 'working', name: 'Codex' }));
  assert.equal(ctrl.handleEdgeDotClick(card), false, 'working pill click preserves edge trace');
  assert.equal(ctrl.edgeInfo('egd-chat-card-f5')?.state, 'working');
});

// =========================================================================
// 5. Simultaneous ALL 4 SIDES + multi-card + chrome + regular dots
// =========================================================================

test('W4 ALL-4-SIDES simultaneous clearance: top/bottom/left/right pills achieve 0px overlap with all visible cards, chrome, and regular dots', () => {
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52 };
  const bag = { left: 14, top: 78, right: 78, bottom: 395 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };

  const cards = [
    { left: 96, top: 71, right: 610, bottom: 440 },
    { left: 640, top: 71, right: 1222, bottom: 580 },
    { left: 196, top: 470, right: 455, bottom: 700 },
  ];
  const dots = [
    { key: 'view:top-ons', type: 'view', side: 'top', id: 'top-ons', x: 600, y: 58, text: '', label: 'TopOns' },
    { key: 'view:top-reg', type: 'view', side: 'top', id: 'top-reg', x: 660, y: 64, text: '', label: 'TopReg' },
    { key: 'view:right-ons', type: 'view', side: 'right', id: 'right-ons', x: 1268, y: 240, text: '', label: 'RightOns' },
    { key: 'view:right-reg', type: 'view', side: 'right', id: 'right-reg', x: 1268, y: 610, text: '', label: 'RightReg' },
    { key: 'view:left-ons', type: 'view', side: 'left', id: 'left-ons', x: 90, y: 220, text: '', label: 'LeftOns' },
    { key: 'more:left', type: 'more', side: 'left', id: 'left-m', count: 2, x: 90, y: 460, text: '+2', label: '+2' },
    { key: 'view:bot-ons', type: 'view', side: 'bottom', id: 'bot-ons', x: 380, y: 685, text: '', label: 'BotOns' },
    { key: 'more:bottom', type: 'more', side: 'bottom', id: 'bot-m', count: 3, x: 850, y: 685, text: '+3', label: '+3' },
  ];
  const onsiteIds = new Set(['top-ons', 'right-ons', 'left-ons', 'bot-ons']);
  const isOnsite = d => d.type === 'view' && onsiteIds.has(d.id);
  const measure = d => {
    if (!isOnsite(d)) return d.type === 'more' ? { width: 32, height: 22 } : { width: 22, height: 22 };
    return d.side === 'top' ? { width: 135.9, height: 22 } : { width: 128, height: 28 };
  };

  const out = AgentOn.layoutOnsiteEdgeDots(dots, {
    isOnsite,
    measure,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: cards,
  });

  const allRects = assertZeroPairwise(out, measure, isOnsite, 'all-4-sides-cards');
  for (const r of allRects.filter(x => x.onsite)) {
    assertClearOfRects(r.rect, cards, `${r.dot.key} vs cards`, 0);
    assertClearOfRects(r.rect, [rail, bag, zoom], `${r.dot.key} vs chrome`, 0);
    assertClearOfRects(r.rect, [dock], `${r.dot.key} vs dock`, AgentOn.AGENT_ONSITE_EDGE_LAYOUT.dockGap);
    assert.ok(r.rect.left >= 8 && r.rect.right <= viewport.width - 8, `${r.dot.key} inside viewport X`);
    assert.ok(r.rect.top >= 8 && r.rect.bottom <= viewport.height - 8, `${r.dot.key} inside viewport Y`);
  }
});

// =========================================================================
// 6. Surface DOM refinement integration & Desk Principle 1 (0 card writes)
// =========================================================================

test('Surface DOM refinement: agentOnsiteVisibleCardRects (outline + corner badge + off-screen filter) and refine pass yield 0px card overlap with 0 card writes', () => {
  const surfaceSrc = fs.readFileSync(SURFACE_JS_PATH, 'utf8').replace(/\r\n/g, '\n');
  const block = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/)?.[0];
  assert.ok(block, 'W4 JS block exists');

  const layer = fakeNode('egd-canvas-layer', 'div');
  const ontologyCard = fakeNode('egd-ontology-card-1', 'div');
  ontologyCard.classes.add('egd-canvas-card');
  ontologyCard.getBoundingClientRect = () => ({ left: 60, top: 71, right: 1222, bottom: 651, width: 1162, height: 580 });

  const offscreenCard = fakeNode('egd-chat-card-off', 'div');
  offscreenCard.classes.add('egd-canvas-card');
  offscreenCard.getBoundingClientRect = () => ({ left: 400, top: -600, right: 900, bottom: -100, width: 500, height: 500 });

  const outlinedCard = fakeNode('egd-browser-card-2', 'div');
  outlinedCard.classes.add('egd-canvas-card');
  outlinedCard.getBoundingClientRect = () => ({ left: 900, top: 200, right: 1210, bottom: 450, width: 310, height: 250 });
  const cornerBadge = fakeNode('', 'div');
  cornerBadge.classes.add(AgentOn.AGENT_ONSITE_CLASS);
  cornerBadge.getBoundingClientRect = () => ({ left: 900, top: 170, right: 1080, bottom: 194, width: 180, height: 24 });
  outlinedCard.appendChild(cornerBadge);
  outlinedCard.writes.length = 0;

  layer.children.push(ontologyCard, offscreenCard, outlinedCard);
  layer.querySelectorAll = sel => (sel === ':scope > .egd-canvas-card' ? [...layer.children] : []);

  const railNode = fakeNode('egd-desk-rail', 'div');
  railNode.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 });
  const dockNode = fakeNode('egd-dock', 'div');
  dockNode.getBoundingClientRect = () => ({ left: 468, top: 662, right: 812, bottom: 708, width: 344, height: 46 });
  const bagNode = fakeNode('egd-preset-bag', 'div');
  bagNode.getBoundingClientRect = () => ({ left: 14, top: 78, right: 78, bottom: 395, width: 64, height: 317 });
  const zoomNode = fakeNode('egd-zoom-indicator', 'div');
  zoomNode.getBoundingClientRect = () => ({ left: 15, top: 671, right: 190, bottom: 706, width: 175, height: 35 });

  const byId = new Map([
    ['egd-canvas-layer', layer],
    ['egd-desk-rail', railNode],
    ['egd-dock', dockNode],
    ['egd-preset-bag', bagNode],
    ['egd-zoom-indicator', zoomNode],
    [ontologyCard.id, ontologyCard],
    [offscreenCard.id, offscreenCard],
    [outlinedCard.id, outlinedCard],
  ]);

  const rootClasses = new Set(['egd-design-virtual']);
  const documentObj = {
    documentElement: {
      classList: {
        contains: c => rootClasses.has(c),
        add: c => rootClasses.add(c),
        remove: c => rootClasses.delete(c),
      },
    },
    getElementById: id => byId.get(id) || null,
    querySelectorAll: () => [],
  };
  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    setTimeout: () => 1,
    clearTimeout: () => {},
    getComputedStyle: node => (node === outlinedCard
      ? { outlineStyle: 'dashed', outlineWidth: '2px', outlineOffset: '4px' }
      : { outlineStyle: 'none', outlineWidth: '0px', outlineOffset: '0px' }),
  };
  const state = {
    zoom: 1,
    codex: { agentOnsitePresenceUi: true, connected: true, chatProtocol: { runs: {} }, threads: [] },
    boards: { projections: {} },
    refreshCanvasEdgeDots: () => {},
  };

  const api = compileFunction(
    `let attentionModel = initAttention;
    ${block}
    return {
      bridgeAgentOnsitePresenceField,
      agentOnsitePresenceOn,
      agentOnsiteController,
      agentOnsiteVisibleCardRects,
      agentOnsiteDecorateEdgeDot,
      agentOnsiteKeepBottomEdgeBesideDock,
      agentOnsiteRefineEdgeDotLayout,
    };`,
    [
      'AgentOn', 'SurfaceAttention', 'state', 'document', 'window', 'el', 'designVirtualWatch',
      'codexMessageAvatarFace', 'attentionAgentNameFor', 'getCodexThreadById', 'codexThreadAgentProfile',
      'browserToolCardPermission', 'BrowserStepsView', 'codexAgentProfile', 'renderAttentionNotice',
      'syncAllDeskWindowBoardMetadata', 'safeViewportRect', 'initAttention',
    ],
  )(
    AgentOn,
    Attention,
    state,
    documentObj,
    windowObj,
    (tag, props = {}, ...ch) => { const n = fakeNode(props?.id || '', tag); n.children.push(...ch.flat()); return n; },
    { isOn: () => true },
    (_a, name) => ({ text: String(name || 'C').slice(0, 1), photo: null, toneClass: '' }),
    () => 'Conversation...',
    () => null,
    () => null,
    () => 'operate',
    { normalizeBrowserStep: () => null, browserStepLine: () => null },
    () => null,
    () => {},
    () => {},
    () => ({ left: 90, top: 64, right: 1268, bottom: 650, width: 1178, height: 586 }),
    Attention.emptyAttention(),
  );

  // Turn W4 capability ON
  Object.assign(state.codex, api.bridgeAgentOnsitePresenceField({ capabilities: { agentOnsitePresence: true } }));
  assert.equal(api.agentOnsitePresenceOn(), true);

  // 1. Visible card rects: filters offscreenCard, expands outlinedCard by 6px (2+4), includes cornerBadge
  const rects = api.agentOnsiteVisibleCardRects();
  assert.equal(rects.length, 3, 'ontology + outlined card + corner badge (offscreen excluded)');
  assert.deepEqual(rects[0], { left: 60, top: 71, right: 1222, bottom: 651, width: 1162, height: 580 });
  assert.deepEqual(rects[1], { left: 894, top: 194, right: 1216, bottom: 456, width: 322, height: 262 });
  assert.deepEqual(rects[2], { left: 900, top: 170, right: 1080, bottom: 194, width: 180, height: 24 });

  // 2. Register off-screen working card and run full decorate + refine pass
  const ctrl = api.agentOnsiteController();
  ctrl.sync(offscreenCard, AgentOn.onsiteCardFact('chat', { state: 'working', name: 'Conversation...' }));
  const rawDots = [{ key: 'view:egd-chat-card-off', type: 'view', side: 'top', id: 'egd-chat-card-off', x: 600, y: 54, text: '', label: 'Conversation...' }];

  const pass1 = api.agentOnsiteKeepBottomEdgeBesideDock(rawDots);
  const dotNode = fakeNode('', 'button');
  dotNode.getBoundingClientRect = () => (
    dotNode.dataset.onsiteFit === 'tight'
      ? { width: 130, height: 18 }
      : { width: 135.9, height: 22 }
  );
  api.agentOnsiteDecorateEdgeDot(dotNode, pass1[0]);
  dotNode.style.left = `${Math.round(pass1[0].x)}px`;
  dotNode.style.top = `${Math.round(pass1[0].y)}px`;
  const nodes = new Map([[rawDots[0].key, dotNode]]);

  api.agentOnsiteRefineEdgeDotLayout(nodes);
  assert.equal(dotNode.dataset.onsiteFit, 'tight', 'refine pass sets data-onsite-fit="tight" for 19px gutter');
  const finalX = Number.parseInt(dotNode.style.left, 10);
  const finalY = Number.parseInt(dotNode.style.top, 10);
  const finalRect = AgentOn.onsiteEdgeDotRect({ ...rawDots[0], x: finalX, y: finalY, fit: dotNode.dataset.onsiteFit }, dotNode.getBoundingClientRect(), true);
  assertClearOfRects(finalRect, rects, 'DOM-refined top pill vs visible cards', 0);
  assertClearOfRects(finalRect, [{ left: 0, top: 0, right: 1280, bottom: 52 }], 'DOM-refined top pill vs rail', 1);

  // Desk Principle 1: visible cards themselves had ZERO coordinate/style/class/attr writes
  assert.deepEqual(ontologyCard.writes, []);
  assert.deepEqual(outlinedCard.writes, []);

  // 2b. Second-pass confirmation when compact pill renders slightly wider (47px > default 44px, e.g. high-contrast border)
  const hcCard = fakeNode('egd-hc-card', 'div');
  hcCard.classes.add('egd-canvas-card');
  hcCard.getBoundingClientRect = () => ({ left: 60, top: 56, right: 1222, bottom: 710, width: 1162, height: 654 });
  layer.children = [hcCard];
  const hcRaw = [{ key: 'view:egd-chat-card-off', type: 'view', side: 'right', id: 'egd-chat-card-off', x: 1268, y: 320, text: '', label: 'Conversation...' }];
  const hcPass1 = api.agentOnsiteKeepBottomEdgeBesideDock(hcRaw);
  const hcDot = fakeNode('', 'button');
  hcDot.getBoundingClientRect = () => (
    hcDot.dataset.onsiteFit === 'compact'
      ? { width: 47, height: 28 }
      : { width: 135.9, height: 28 }
  );
  api.agentOnsiteDecorateEdgeDot(hcDot, hcPass1[0]);
  api.agentOnsiteRefineEdgeDotLayout(new Map([[hcRaw[0].key, hcDot]]));
  assert.equal(hcDot.dataset.onsiteFit, 'compact', 'high-contrast compact fit applied');
  const hcX = Number.parseInt(hcDot.style.left, 10);
  const hcY = Number.parseInt(hcDot.style.top, 10);
  const hcRect = AgentOn.onsiteEdgeDotRect({ ...hcRaw[0], x: hcX, y: hcY, fit: 'compact' }, { width: 47, height: 28 }, true, { compactWidth: 47 });
  assertClearOfRects(hcRect, [{ left: 60, top: 56, right: 1222, bottom: 710 }], 'high-contrast 47px compact pill vs card', 0);
  assert.ok(hcRect.right <= 1280 - 8);
  assert.deepEqual(hcCard.writes, []);

  // A slot accepted before measurement can disappear during refinement.
  layer.children = [ontologyCard];
  assert.equal(api.agentOnsiteKeepBottomEdgeBesideDock(rawDots).length, 1);
  ontologyCard.getBoundingClientRect = () => ({ left: 0, top: 60, right: 1280, bottom: 720, width: 1280, height: 660 });
  let removed = 0;
  dotNode.remove = () => { removed++; };
  api.agentOnsiteRefineEdgeDotLayout(nodes);
  assert.equal(removed, 1);
  assert.equal(nodes.has(rawDots[0].key), false);

  // 3. Flag OFF: returns exact input reference and does zero writes
  Object.assign(state.codex, api.bridgeAgentOnsitePresenceField({ capabilities: {} }));
  assert.equal(api.agentOnsitePresenceOn(), false);
  assert.equal(api.agentOnsiteKeepBottomEdgeBesideDock(rawDots), rawDots);
});

// =========================================================================
// 7. CSS & JS Static Invariants
// =========================================================================

test('W4-edge-clearance CSS/JS invariants: pre-look purity, token-only rules, reduced-motion pair, no new flags, hygiene clean', () => {
  const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
  const surfaceSrc = fs.readFileSync(SURFACE_JS_PATH, 'utf8').replace(/\r\n/g, '\n');
  const agentOnSrc = fs.readFileSync(AGENTON_JS_PATH, 'utf8').replace(/\r\n/g, '\n');

  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE */');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < lookBegin, 'W4 CSS flag block stays before EGD-DESIGN-VIRTUAL-BEGIN');

  const cssBlock = cssSrc.slice(cssBegin, cssEnd);
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, 'no backdrop-filter');
  assert.doesNotMatch(cssNoComments, /--egdv-/, 'no virtual-look private tokens');
  assert.match(cssNoComments, /\[data-agent-onsite\]\[data-side="top"\][\s\S]*?height:\s*22px/);
  assert.match(cssNoComments, /\[data-agent-onsite\]\[data-onsite-fit="tight"\][\s\S]*?height:\s*18px/);
  assert.match(cssNoComments, /\[data-agent-onsite\]\[data-onsite-fit="compact"\][\s\S]*?> \.egd-edge-dot-agent-name[\s\S]*?display:\s*none/);
  assert.match(cssNoComments, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(cssNoComments, /\[data-egd-motion="reduce"\]/);

  const agentBlock = agentOnSrc.match(/\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/)?.[0];
  const surfaceBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/)?.[0];
  assert.ok(agentBlock && surfaceBlock);
  for (const text of [cssBlock, agentBlock, surfaceBlock]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//, 'hygiene: no em-dash or home path');
  }
});

// =========================================================================
// 8. Off-Path Byte-Identity Proof via git show (fixed B vs pinned commit, EGUARD-safe)
// =========================================================================

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, files) {
  for (const rel of files) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, gitShow(ref, rel), 'utf8');
  }
}

test('W4-edge-clearance off-path byte-identity (git show 1d3dc036 vs pinned implementation commit): unflagged bytes and flag-off runtime match B byte-for-byte', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs');
    gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable (or blocked by EGUARD)`);
  }

  // 1. Only existing W4 production files changed (zero new flags, zero bridge edits)
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changed.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskAgentOn.sys.mjs',
  ]);

  // 2. Every byte outside EGDESK_AGENT_ONSITE_PRESENCE flag blocks is byte-identical to B
  const stripCss = s => s.replace(
    /\n\n\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//,
    '',
  );
  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside EGDESK_AGENT_ONSITE_PRESENCE is byte-identical to B',
  );

  const stripSurface = s => s.replace(
    /\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/,
    '',
  );
  assert.equal(
    stripSurface(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurface(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside W4 block is byte-identical to B',
  );

  const stripAgentOn = s => s.replace(
    /\n\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/,
    '',
  );
  assert.equal(
    stripAgentOn(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    stripAgentOn(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    'EGDeskAgentOn.sys.mjs outside W4 block is byte-identical to B',
  );

  // 3. Runtime off-path byte-identity: flag OFF outputs match B byte-for-byte
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-w4-clearance-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = ['overlay/resources/EGDeskAgentOn.sys.mjs'];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  const runOff = async sideDir => {
    const mod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskAgentOn.sys.mjs')));
    const card = fakeNode('egd-browser-card-off', 'card');
    const offCtrl = mod.createOnsitePresence({
      isOn: () => false,
      setTimer: () => 1,
      clearTimer: () => {},
      face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
      make: () => fakeNode('', 'mark'),
    });
    const offSync = offCtrl.sync(card, mod.onsiteCardFact('chat', { state: 'working', name: 'Codex' }));
    const legacyCard = fakeNode('egd-browser-card-leg', 'card');
    const legacy = mod.createAgentOn({
      isOn: () => true,
      setTimer: () => 1,
      clearTimer: () => {},
      face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
      make: spec => { const m = fakeNode('', 'mark'); m.classes.add(mod.AGENTON_CLASS); m.spec = spec; return m; },
    });
    const legacySynced = legacy.sync(legacyCard, mod.browserFact({ mode: 'operating' }, { shown: true, name: 'Codex', avatar: null }));
    return JSON.stringify({
      offSync,
      offWrites: card.writes,
      offActive: offCtrl.activeEdgeIds(),
      legacySynced,
      legacyAttrs: [...(legacyCard.children[0]?.attrs || [])],
    });
  };

  assert.equal(await runOff(candDir), await runOff(baseDir), 'flag-off runtime matches B byte-for-byte');
});

for (const gap of [19, 8, 0]) test('W4 full-width card and rail with ' + gap + 'px clearance', () => {
  const viewport = { width: 640, height: 400 };
  const rail = { left: 0, top: 0, right: 640, bottom: 52 };
  const card = { left: 0, top: 52 + gap, right: 640, bottom: 400 };
  const raw = { key: 'view:pill', id: 'pill', type: 'view', side: 'top', x: 320, y: 54 };
  const size = { width: 136, height: 22 };
  const dots = AgentOn.layoutOnsiteEdgeDots([raw], { viewport, isOnsite: () => true, measure: () => size, avoidTop: [rail], avoidCards: [card] });
  for (const dot of dots) {
    const r = AgentOn.onsiteEdgeDotRect(dot, size, true);
    assert.equal(AgentOn.edgeRectsOverlapArea(r, card), 0);
    assert.ok(r.top >= rail.bottom + 1);
  }
  assert.equal(dots.length, gap === 19 ? 1 : 0);
});
