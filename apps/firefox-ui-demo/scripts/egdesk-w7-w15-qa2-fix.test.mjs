// W7-W15-qa2 live-window residual defects batch fix (behind existing default-off flags, no new flags):
//   1. W7  (EGDESK_ONTOLOGY_WORLD_LOOP): block internal concept IDs/labels such as surface.browser / "Surface Browser"
//          from leaking into chat used-memory receipts while preserving human-readable fact/subject titles.
//   2. W4  (EGDESK_AGENT_ONSITE_PRESENCE): eliminate 3-10px top-edge overlap in 19..21px gutters with adjacent card overhang
//          (tight + horizontal slide and tight-compact) and <18px ultra-narrow top gutters (non-overlapping 2D fallback).
//   3. W15 (EGDESK_ZOOM_TILE_AND_RAIL_CRAFT): do not short-circuit extractNormalizedElementText on zoom-outline wrapper's
//          root aria-hidden="true" while keeping all root & descendant sensitive/private/hidden/password guards intact.
// Plus hook-scope check and git-show off-path byte-identity proof comparing fixed BASE_COMMIT (59bff7a8) vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { compileFunction } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as Attention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs';
import * as ZoomTileRailCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');

const BASE_COMMIT = '59bff7a8636d795992c3a313b6bcf901d468430a';
const CANDIDATE_COMMIT = '4bf27a7c6a7b2e96dd716348db2133dd41fd0e0e';

const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));
const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function assertClearOfRects(pillRect, rects, label, minGap = 0) {
  for (let i = 0; i < rects.length; i += 1) {
    const target = rects[i];
    const area = AgentOn.edgeRectsOverlapArea(pillRect, target);
    const gap = AgentOn.edgeRectsMinGap(pillRect, target);
    assert.equal(
      area,
      0,
      `${label} vs rect[${i}]: expected 0px overlap, got ${area}px^2 (pill=${JSON.stringify(pillRect)}, rect=${JSON.stringify(target)})`,
    );
    assert.ok(gap >= minGap, `${label} vs rect[${i}]: expected gap >= ${minGap}px, got ${gap}px`);
  }
}

function assertInViewport(rect, viewport, pad = 8, label = 'pill') {
  assert.ok(rect.left >= pad, `${label}: left (${rect.left}) >= ${pad}`);
  assert.ok(rect.right <= viewport.width - pad, `${label}: right (${rect.right}) <= ${viewport.width - pad}`);
  assert.ok(rect.top >= pad, `${label}: top (${rect.top}) >= ${pad}`);
  assert.ok(rect.bottom <= viewport.height - pad, `${label}: bottom (${rect.bottom}) <= ${viewport.height - pad}`);
}

function makeEl(tag, props = {}, ...children) {
  const classes = new Set();
  const attrs = new Map();
  const style = {};
  const dataset = {};
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    tag: String(tag || 'div').toLowerCase(),
    nodeType: 1,
    id: '',
    hidden: false,
    type: '',
    value: '',
    parentNode: null,
    children: [],
    get childNodes() { return this.children; },
    dataset,
    style,
    classList: {
      add: (...list) => list.forEach(c => { if (c) classes.add(c); }),
      remove: (...list) => list.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
    },
    setAttribute(k, v) {
      const val = String(v);
      attrs.set(k, val);
      if (k === 'id') this.id = val;
      if (k === 'hidden') this.hidden = true;
      if (k === 'type') this.type = val;
      if (k === 'class') { classes.clear(); val.split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); }
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = val;
      }
    },
    getAttribute(k) {
      if (k === 'class') return [...classes].join(' ');
      if (k === 'id') return this.id || null;
      if (attrs.has(k)) return attrs.get(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(dataset, camel)) return String(dataset[camel]);
      }
      return null;
    },
    hasAttribute(k) { return this.getAttribute(k) !== null; },
    appendChild(child) {
      if (child == null || child === false) return child;
      if (typeof child === 'string' || typeof child === 'number') {
        const txt = { nodeType: 3, nodeValue: String(child), data: String(child), textContent: String(child), parentNode: this };
        this.children.push(txt);
        return txt;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    get textContent() {
      return this.children.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    },
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.setAttribute('class', v);
    else if (k === 'style' && typeof v === 'object') Object.assign(style, v);
    else if (k === 'hidden') { node.hidden = Boolean(v); if (v) attrs.set('hidden', ''); }
    else if (k === 'type') { node.type = String(v); attrs.set('type', String(v)); }
    else if (k === 'value') node.value = String(v);
    else if (k === 'data' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv !== undefined) dataset[dk] = String(dv);
      }
    } else node.setAttribute(k, v === true ? '' : v);
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

// =========================================================================
// 1. W7 (EGDESK_ONTOLOGY_WORLD_LOOP): block Surface Browser & internal concepts
// =========================================================================

test('W7: surface.browser and internal ontology concepts fall back to count-only instead of leaking "Surface Browser 외 6건"', () => {
  // Exact live-window QA2 reproduction: 7 internal concept items including surface.browser
  const internalOnlyRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:surface.browser', title: 'Surface Browser', source: 'ontology/concepts/surface-browser.md' },
          { id: 'ontology:surface.cloud', title: 'Surface Cloud' },
          { id: 'ontology:surface.files', title: 'Surface Files' },
          { id: 'ontology:egdesk.card', title: 'Card' },
          { id: 'ontology:entity.chat_memory', title: 'Chat Memory' },
          { id: 'ontology:time.present', title: 'Present Representative' },
          { id: 'ontology:source.ref', title: 'SourceRef' },
        ],
      },
    }],
  };

  const countOnly = MapV2.buildUsedMemoryReceipt(internalOnlyRun, { graph: SEED });
  assert.ok(countOnly);
  assert.equal(countOnly.text, '이 답에 쓰인 기억 · 7건');
  assert.equal(countOnly.detail, '이 답에 쓰인 기억 · 7건');
  assert.doesNotMatch(countOnly.text, /Surface Browser|Surface Cloud|Surface Files|Card|Chat Memory|SourceRef/i);
  assert.doesNotMatch(countOnly.detail, /Surface Browser|Surface Cloud|Surface Files|Card|Chat Memory|SourceRef/i);

  // Even without an internal ID prefix, bare "Surface Browser" label is filtered by WORLD_LOOP_INTERNAL_TYPE_LABELS
  const bareLabelRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:custom-node-1', title: 'Surface Browser' },
          { id: 'ontology:custom-node-2', label: 'Surface Cloud' },
          { id: 'ontology:custom-node-3', name: 'Repo Code' },
        ],
      },
    }],
  };
  const bareReceipt = MapV2.buildUsedMemoryReceipt(bareLabelRun);
  assert.ok(bareReceipt);
  assert.equal(bareReceipt.text, '이 답에 쓰인 기억 · 3건');
  assert.doesNotMatch(bareReceipt.text, /Surface Browser|Surface Cloud|Repo Code/i);

  // Every internal namespace node from seed graph.json is blocked from leaking its schema title
  const internalNamespaces = [
    'surface.', 'egdesk.', 'ontology.', 'projection.', 'facet.', 'facets/',
    'axis.', 'axes/', 'view.', 'map.', 'binding.', 'action.', 'actor.',
    'architecture.', 'entity.', 'operation.', 'output.', 'reality.',
    'source.', 'time.', 'history.', 'logs.', 'repo.', 'revisions.',
    'simulated.', 'candidate.', 'alternate.',
  ];
  const seedMetaNodes = SEED.nodes.filter(n => internalNamespaces.some(p => String(n.id || '').toLowerCase().startsWith(p)));
  assert.ok(seedMetaNodes.length >= 40, 'seed graph contains internal meta concept nodes');
  const allMetaRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: seedMetaNodes.map(n => ({ id: `ontology:${n.id}`, title: n.label })),
      },
    }],
  };
  const allMetaReceipt = MapV2.buildUsedMemoryReceipt(allMetaRun, { graph: SEED });
  assert.ok(allMetaReceipt);
  assert.equal(allMetaReceipt.text, `이 답에 쓰인 기억 · ${seedMetaNodes.length}건`);
  assert.equal(allMetaReceipt.detail, `이 답에 쓰인 기억 · ${seedMetaNodes.length}건`);
  assert.ok(allMetaReceipt.items.every(item => item.isInternalMeta === true && item.title === ''));

  // Human-readable facts and subjects still take priority over surface.browser and internal concepts
  const mixedRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:surface.browser', title: 'Surface Browser' },
          { id: 'ontology:egdesk.card', title: 'Card' },
          { id: 'ontology:fact-laptop-spec', title: '오리온-QA 노트북 64GB', source: 'ontology/facts/fact-laptop-spec.md' },
          { id: 'ontology:server', title: '회사 서버' },
        ],
      },
    }],
  };
  const mixed = MapV2.buildUsedMemoryReceipt(mixedRun, { graph: SEED });
  assert.ok(mixed);
  assert.equal(mixed.text, '이 답에 쓰인 기억 · 오리온-QA 노트북 64GB 외 3건');
  assert.doesNotMatch(mixed.text, /Surface Browser|Card/i);
  assert.doesNotMatch(mixed.detail, /Surface Browser|Card/i);
  assert.match(mixed.detail, /오리온-QA 노트북 64GB/);
  assert.match(mixed.detail, /회사 서버/);
  assert.equal(mixed.primaryTarget.conceptId, 'fact-laptop-spec');
});

// =========================================================================
// 2. W4 (EGDESK_AGENT_ONSITE_PRESENCE): 19..21px overhang & <18px top gutter
// =========================================================================

test('W4 (A): 19..21px top gutter + adjacent upper card overhang places with 0px overlap via tight slide and tight-compact', () => {
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52 };
  const bag = { left: 14, top: 78, right: 78, bottom: 395 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };
  const pillDim = { width: 136, height: 22 };
  const rawTop = { key: 'view:chat-top', type: 'view', side: 'top', id: 'chat-top', x: 600, y: 54, text: '', label: 'Codex' };

  // A1: gutter 19, 20, 21px with upper card outline hanging below rail at x=480..720, bottom=60
  const upperOverhang = { left: 480, top: 20, right: 720, bottom: 60 };
  for (const gutter of [19, 20, 21]) {
    const lowerCard = { left: 60, top: rail.bottom + gutter, right: 1222, bottom: 651 };
    const out = AgentOn.layoutOnsiteEdgeDots([rawTop], {
      isOnsite: () => true,
      measure: () => pillDim,
      viewport,
      safe,
      dock,
      avoidTop: [rail],
      avoidLeft: [zoom, bag],
      avoidCards: [upperOverhang, lowerCard],
    });
    assert.equal(out[0].fit, 'tight', `gutter=${gutter}px uses tight horizontal slide keeping full agent name`);
    const rect = AgentOn.onsiteEdgeDotRect(out[0], pillDim, true);
    assertClearOfRects(rect, [upperOverhang, lowerCard, rail, bag, dock, zoom], `A1 gutter=${gutter}px`, 0);
    assertInViewport(rect, viewport, 8, `A1 gutter=${gutter}px`);
  }

  // A2: gutter 19px + two upper overhanging cards leaving only a 60px gap (44px compact fits, 136px full does not)
  // AND left/right top margins covered by the upper cards -> tight-compact (44x18) fits cleanly with 0px overlap
  const upperLeft = { left: 0, top: 18, right: 570, bottom: 62 };
  const upperRight = { left: 630, top: 18, right: 1280, bottom: 62 };
  const lowerWide = { left: 10, top: 71, right: 1270, bottom: 651 };
  const outTightCompact = AgentOn.layoutOnsiteEdgeDots([rawTop], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: [upperLeft, upperRight, lowerWide],
  });
  assert.equal(outTightCompact[0].fit, 'tight-compact', 'uses tight-compact (44x18) in narrow 19px top opening');
  const tcRect = AgentOn.onsiteEdgeDotRect(outTightCompact[0], pillDim, true);
  assert.equal(tcRect.height, 18);
  assert.equal(tcRect.width, 44);
  assertClearOfRects(tcRect, [upperLeft, upperRight, lowerWide, rail, bag, dock, zoom], 'A2 tight-compact', 0);
  assertInViewport(tcRect, viewport, 8, 'A2 tight-compact');
});

test('W4 (B): ultra-narrow top gutter (<18px, 14..17px) never drops onto cards in Pass T5 and preserves 0px overlap, viewport bounds, and dock clearance', () => {
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52 };
  const bag = { left: 14, top: 78, right: 78, bottom: 395 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };
  const pillDim = { width: 136, height: 22 };
  const rawTop = { key: 'view:chat-top', type: 'view', side: 'top', id: 'chat-top', x: 600, y: 54, text: '', label: 'Codex' };

  // B1: full-width cards covering x=10..1270 with top gutter 14, 15, 16, 17px (< 18px) and open lower area
  for (const gutter of [14, 15, 16, 17]) {
    const fullWidthCard = { left: 10, top: rail.bottom + gutter, right: 1270, bottom: 580 };
    const out = AgentOn.layoutOnsiteEdgeDots([rawTop], {
      isOnsite: () => true,
      measure: () => pillDim,
      viewport,
      safe,
      dock,
      avoidTop: [rail],
      avoidLeft: [zoom, bag],
      avoidCards: [fullWidthCard],
    });
    const rect = AgentOn.onsiteEdgeDotRect(out[0], pillDim, true);
    assertClearOfRects(rect, [fullWidthCard, rail, bag, zoom], `B1 gutter=${gutter}px`, 0);
    assertClearOfRects(rect, [dock], `B1 gutter=${gutter}px vs dock`, AgentOn.AGENT_ONSITE_EDGE_LAYOUT.dockGap);
    assertInViewport(rect, viewport, 8, `B1 gutter=${gutter}px`);
  }

  // B2: full-width card reaching down to dock top (664), leaving beside-dock bottom-right/left space
  const tallFullCard = { left: 10, top: 67, right: 1270, bottom: 664 };
  const outBesideDock = AgentOn.layoutOnsiteEdgeDots([rawTop], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: [tallFullCard],
  });
  const dockRect = AgentOn.onsiteEdgeDotRect(outBesideDock[0], pillDim, true);
  assertClearOfRects(dockRect, [tallFullCard, rail, bag, zoom], 'B2 beside-dock fallback', 0);
  assertClearOfRects(dockRect, [dock], 'B2 vs dock', AgentOn.AGENT_ONSITE_EDGE_LAYOUT.dockGap);
  assertInViewport(dockRect, viewport, 8, 'B2 beside-dock fallback');

  // B3: top gutter 15px, card blocks left+center up to x=1210, right HUD blocks top-right y=56..160 -> side margin below HUD
  const hud = { left: 1212, top: 56, right: 1272, bottom: 160 };
  const wideLeftCard = { left: 10, top: 67, right: 1210, bottom: 680 };
  const outSideMargin = AgentOn.layoutOnsiteEdgeDots([rawTop], {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidRight: [hud],
    avoidCards: [wideLeftCard],
  });
  const sideRect = AgentOn.onsiteEdgeDotRect(outSideMargin[0], pillDim, true);
  assertClearOfRects(sideRect, [wideLeftCard, rail, bag, zoom, hud], 'B3 side-margin fallback', 0);
  assertClearOfRects(sideRect, [dock], 'B3 vs dock', AgentOn.AGENT_ONSITE_EDGE_LAYOUT.dockGap);
  assertInViewport(sideRect, viewport, 8, 'B3 side-margin fallback');

  // B4: two simultaneous top pills in <18px full-width gutter keep 0px pairwise and card overlap
  const twoTop = [
    { key: 'view:t1', type: 'view', side: 'top', id: 't1', x: 540, y: 54, text: '', label: 'Codex' },
    { key: 'view:t2', type: 'view', side: 'top', id: 't2', x: 660, y: 54, text: '', label: 'Claude' },
  ];
  const fullCard = { left: 10, top: 66, right: 1270, bottom: 580 };
  const outTwo = AgentOn.layoutOnsiteEdgeDots(twoTop, {
    isOnsite: () => true,
    measure: () => pillDim,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
    avoidLeft: [zoom, bag],
    avoidCards: [fullCard],
  });
  const r1 = AgentOn.onsiteEdgeDotRect(outTwo[0], pillDim, true);
  const r2 = AgentOn.onsiteEdgeDotRect(outTwo[1], pillDim, true);
  assert.equal(AgentOn.edgeRectsOverlapArea(r1, r2), 0, 'two fallback top pills do not overlap each other');
  for (const [tag, r] of [['t1', r1], ['t2', r2]]) {
    assertClearOfRects(r, [fullCard, rail, bag, zoom], `B4 ${tag}`, 0);
    assertClearOfRects(r, [dock], `B4 ${tag} vs dock`, AgentOn.AGENT_ONSITE_EDGE_LAYOUT.dockGap);
    assertInViewport(r, viewport, 8, `B4 ${tag}`);
  }
});

test('W4 DOM refine & CSS: tight-compact CSS rules stay inside EGDESK_AGENT_ONSITE_PRESENCE and refine loop handles tight-compact', () => {
  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE */');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin);
  const w4Css = cssSrc.slice(cssBegin, cssEnd);
  assert.match(w4Css, /\[data-onsite-fit="tight-compact"\][\s\S]*?height:\s*18px/);
  assert.match(w4Css, /\[data-onsite-fit="tight-compact"\]\s*>\s*\.egd-edge-dot-agent-name[\s\S]*?display:\s*none/);

  // Runtime refine check with tight-compact second pass (e.g. 46x19 rendered size)
  const blockMatch = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/);
  assert.ok(blockMatch);
  const makeNode = (id = '') => {
    const n = { id, isConnected: true, hidden: false, dataset: {}, attrs: new Map(), children: [], style: {}, classes: new Set(), parent: null };
    n.classList = { contains: c => n.classes.has(c), add: c => n.classes.add(c), remove: c => n.classes.delete(c) };
    n.setAttribute = (k, v) => n.attrs.set(k, String(v));
    n.getAttribute = k => (n.attrs.has(k) ? n.attrs.get(k) : null);
    n.removeAttribute = k => n.attrs.delete(k);
    n.appendChild = ch => { if (ch && typeof ch === 'object') { ch.parent = n; n.children.push(ch); } return ch; };
    n.remove = () => { if (n.parent) { n.parent.children = n.parent.children.filter(c => c !== n); n.parent = null; } };
    n.replaceChildren = (...ch) => { n.children = ch.flat().filter(Boolean); };
    n.querySelector = () => null;
    n.querySelectorAll = sel => (sel === ':scope > .egd-canvas-card' ? n.children : []);
    return n;
  };
  const layer = makeNode('egd-canvas-layer');
  const card1 = makeNode('c-ul'); card1.getBoundingClientRect = () => ({ left: 0, top: 18, right: 570, bottom: 62, width: 570, height: 44 });
  const card2 = makeNode('c-ur'); card2.getBoundingClientRect = () => ({ left: 630, top: 18, right: 1280, bottom: 62, width: 650, height: 44 });
  const card3 = makeNode('c-lo'); card3.getBoundingClientRect = () => ({ left: 10, top: 71, right: 1270, bottom: 651, width: 1260, height: 580 });
  layer.children = [card1, card2, card3];
  const rail = makeNode('egd-desk-rail'); rail.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 });
  const dock = makeNode('egd-dock'); dock.getBoundingClientRect = () => ({ left: 468, top: 662, right: 812, bottom: 708, width: 344, height: 46 });
  const offCard = makeNode('egd-chat-off');
  const byId = new Map([[layer.id, layer], [rail.id, rail], [dock.id, dock], [offCard.id, offCard]]);
  const state = { zoom: 1, codex: { agentOnsitePresenceUi: true, connected: true, chatProtocol: { runs: {} }, threads: [] }, boards: { projections: {} }, refreshCanvasEdgeDots: () => {} };
  const api = compileFunction(
    `let attentionModel = initAttention;\n${blockMatch[0]}\nreturn { bridgeAgentOnsitePresenceField, agentOnsiteController, agentOnsiteKeepBottomEdgeBesideDock, agentOnsiteDecorateEdgeDot, agentOnsiteRefineEdgeDotLayout };`,
    [
      'AgentOn', 'SurfaceAttention', 'state', 'document', 'window', 'el', 'designVirtualWatch',
      'codexMessageAvatarFace', 'attentionAgentNameFor', 'getCodexThreadById', 'codexThreadAgentProfile',
      'browserToolCardPermission', 'BrowserStepsView', 'codexAgentProfile', 'renderAttentionNotice',
      'syncAllDeskWindowBoardMetadata', 'safeViewportRect', 'initAttention',
    ],
  )(
    AgentOn, Attention, state,
    { documentElement: makeNode('html'), getElementById: id => byId.get(id) || null, querySelectorAll: () => [] },
    { innerWidth: 1280, innerHeight: 720, setTimeout: () => 1, clearTimeout: () => {}, getComputedStyle: () => ({ outlineStyle: 'none', outlineWidth: '0px', outlineOffset: '0px' }) },
    (_t, p = {}, ...c) => { const n = makeNode(p?.id || ''); n.children = c.flat(); return n; },
    { isOn: () => true },
    (_a, name) => ({ text: String(name || 'C').slice(0, 1), photo: null, toneClass: '' }),
    () => 'Codex', () => null, () => null, () => 'operate',
    { normalizeBrowserStep: () => null, browserStepLine: () => null },
    () => null, () => {}, () => {},
    () => ({ left: 90, top: 64, right: 1268, bottom: 650, width: 1178, height: 586 }),
    Attention.emptyAttention(),
  );
  Object.assign(state.codex, api.bridgeAgentOnsitePresenceField({ capabilities: { agentOnsitePresence: true } }));
  api.agentOnsiteController().sync(offCard, AgentOn.onsiteCardFact('chat', { state: 'working', name: 'Codex' }));
  const rawDots = [{ key: 'view:egd-chat-off', type: 'view', side: 'top', id: 'egd-chat-off', x: 600, y: 54, text: '', label: 'Codex' }];
  const pass1 = api.agentOnsiteKeepBottomEdgeBesideDock(rawDots);
  const dotNode = makeNode('dot');
  dotNode.getBoundingClientRect = () => (
    dotNode.dataset.onsiteFit === 'tight-compact'
      ? { width: 46, height: 18 }
      : { width: 136, height: 22 }
  );
  api.agentOnsiteDecorateEdgeDot(dotNode, pass1[0]);
  api.agentOnsiteRefineEdgeDotLayout(new Map([[rawDots[0].key, dotNode]]));
  assert.equal(dotNode.dataset.onsiteFit, 'tight-compact');
  const rect = AgentOn.onsiteEdgeDotRect(
    { ...rawDots[0], x: Number.parseInt(dotNode.style.left, 10), y: Number.parseInt(dotNode.style.top, 10), fit: 'tight-compact' },
    { width: 46, height: 18 },
    true,
    { compactWidth: 46, tightTopHeight: 18 },
  );
  assertClearOfRects(rect, [card1.getBoundingClientRect(), card2.getBoundingClientRect(), card3.getBoundingClientRect(), rail.getBoundingClientRect()], 'DOM refined tight-compact', 0);
});

// =========================================================================
// 3. W15 (EGDESK_ZOOM_TILE_AND_RAIL_CRAFT): root aria-hidden="true" fix
// =========================================================================

test('W15: extractNormalizedElementText reads settings body when zoom outline sets aria-hidden="true" on root while still blocking sensitive/private/hidden roots and descendants', () => {
  // Exact 20%/22%/28% zoom outline reproduction: .egd-card-body has aria-hidden="true" and inert=""
  const settingsBody = makeEl('div', { class: 'egd-card-body', 'aria-hidden': 'true', inert: '' },
    makeEl('div', { class: 'egd-settings-shell' },
      makeEl('div', { class: 'egd-settings-header' },
        makeEl('span', { class: 'egd-icon', 'aria-hidden': 'true' }, 'ICON_SHOULD_SKIP'),
        makeEl('div', { class: 'egd-settings-header-title' }, '상세 설정'),
      ),
      makeEl('div', { class: 'egd-settings-tabs' },
        makeEl('button', {}, '계정'),
        makeEl('button', {}, 'Agent'),
        makeEl('button', {}, '화면'),
        makeEl('button', {}, '데이터'),
      ),
      makeEl('div', { hidden: true }, '숨김 텍스트'),
      makeEl('div', { style: { display: 'none' } }, '비표시 텍스트'),
      makeEl('div', { 'data-private': 'true' }, '비공개 영역'),
      makeEl('div', { 'data-sensitive': 'true' }, '민감 영역'),
      makeEl('input', { type: 'password', value: 'p4ssw0rd-secret' }),
    ),
  );

  const normalized = ZoomTileRailCraft.extractNormalizedElementText(settingsBody);
  assert.equal(normalized, '상세 설정 계정 Agent 화면 데이터');
  assert.doesNotMatch(normalized, /ICON_SHOULD_SKIP|숨김|비표시|비공개|민감|p4ssw0rd/);

  // Root-level real sensitive/private/hidden/password guards MUST still return "" even with aria-hidden="true"
  const blockedRoots = [
    ['data-private', makeEl('div', { 'aria-hidden': 'true', 'data-private': 'true' }, makeEl('p', {}, 'PRIVATE_CONTENT'))],
    ['data-sensitive="true"', makeEl('div', { 'aria-hidden': 'true', 'data-sensitive': 'true' }, makeEl('p', {}, 'SENSITIVE_CONTENT'))],
    ['data-sensitive=""', makeEl('div', { 'aria-hidden': 'true', 'data-sensitive': '' }, makeEl('p', {}, 'SENSITIVE_BOOL'))],
    ['data-egd-excluded="true"', makeEl('div', { 'aria-hidden': 'true', 'data-egd-excluded': 'true' }, makeEl('p', {}, 'EXCLUDED_CONTENT'))],
    ['data-egd-landmark-sensitive="true"', makeEl('div', { 'aria-hidden': 'true', 'data-egd-landmark-sensitive': 'true' }, makeEl('p', {}, 'LANDMARK_SENSITIVE'))],
    ['data-codex-role="auth"', makeEl('div', { 'aria-hidden': 'true', 'data-codex-role': 'auth' }, makeEl('p', {}, 'AUTH_CONTENT'))],
    ['hidden', makeEl('div', { 'aria-hidden': 'true', hidden: true }, makeEl('p', {}, 'HIDDEN_CONTENT'))],
    ['display:none', makeEl('div', { 'aria-hidden': 'true', style: { display: 'none' } }, makeEl('p', {}, 'DISPLAY_NONE'))],
    ['visibility:hidden', makeEl('div', { 'aria-hidden': 'true', style: { visibility: 'hidden' } }, makeEl('p', {}, 'VIS_HIDDEN'))],
    ['type=password', makeEl('input', { 'aria-hidden': 'true', type: 'password' }, 'PASS_CONTENT')],
  ];
  for (const [label, node] of blockedRoots) {
    assert.equal(ZoomTileRailCraft.extractNormalizedElementText(node), '', `${label} root must still be blocked`);
  }

  // data-sensitive="false" on an aria-hidden zoom-outline root is allowed
  const nonSensitive = makeEl('div', { 'aria-hidden': 'true', 'data-sensitive': 'false' }, makeEl('div', {}, '일반 설정'));
  assert.equal(ZoomTileRailCraft.extractNormalizedElementText(nonSensitive), '일반 설정');
});

// =========================================================================
// 4. Hook scope & Off-Path Byte-Identity Proof (git show BASE_COMMIT vs CANDIDATE_COMMIT)
// =========================================================================

test('Hook scope invariants remain clean on eg-desk-surface.uc.js', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.deepEqual(scopeProblems(surfaceSrc).problems, []);
});

function isGuardError(err) {
  const msg = String(err?.message || err?.stderr || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, files) {
  for (const rel of files) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, gitShow(ref, rel), 'utf8');
  }
}

test('W7-W15-qa2 off-path byte-identity (git show 59bff7a8 vs pinned implementation commit, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs');
    gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only expected existing-flag production files changed (zero new flags, zero bridge edits)
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changed.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskAgentOn.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/EGDeskZoomTileRailCraft.sys.mjs',
  ]);

  // 2. Every byte outside the existing default-off flag blocks is byte-identical to BASE_COMMIT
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

  const stripWorldLoop = s => s.replace(
    /\n\n\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-BEGIN[\s\S]*?\n\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-END/,
    '',
  );
  assert.equal(
    stripWorldLoop(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')),
    stripWorldLoop(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')),
    'EGDeskOntologyMapV2.sys.mjs outside W7 block is byte-identical to B',
  );

  // 3. Runtime off-path byte-identity: flag-OFF execution of all three modules matches BASE_COMMIT byte-for-byte
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-w7-w15-qa2-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/EGDeskAgentOn.sys.mjs',
    'overlay/resources/EGDeskZoomTileRailCraft.sys.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  const runOff = async sideDir => {
    const mapMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
    const agentMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskAgentOn.sys.mjs')));
    const craftMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskZoomTileRailCraft.sys.mjs')));

    const w7Base = mapMod.buildOntologyHumanModel(SEED, { nowMs: 1764928800000 });
    const rawDots = [{ key: 'view:c1', type: 'view', side: 'top', id: 'c1', x: 600, y: 54, text: '', label: 'Chat' }];
    const w4OffDots = agentMod.layoutOnsiteEdgeDots(rawDots, {
      isOnsite: () => false,
      viewport: { width: 1280, height: 720 },
      avoidCards: [{ left: 10, top: 66, right: 1270, bottom: 580 }],
    });
    const w15OffEnabled = craftMod.zoomTileAndRailCraftEnabled({ capabilities: {} });
    const rootStub = {
      classList: { contains: () => false, add() {}, remove() {} },
      getAttribute: () => null,
      setAttribute() {},
      removeAttribute() {},
    };
    const w15OffClass = craftMod.applyZoomTileAndRailCraftClass(rootStub, false);

    return JSON.stringify({
      w7Topics: w7Base.topics.map(tp => ({ id: tp.id, label: tp.label, count: tp.factCount })),
      w4SameRef: w4OffDots === rawDots,
      w4OffDots,
      w15OffEnabled,
      w15OffClass,
    });
  };

  assert.equal(await runOff(candDir), await runOff(baseDir), 'flag-off runtime across W7, W4, and W15 matches B byte-for-byte');
});
