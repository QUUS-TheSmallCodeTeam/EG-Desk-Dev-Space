// W07c live QA defect fixes (behind existing default-off flags only; no new flag):
// 1. W14 (EGDESK_FOCUS_VIEW_QUIET_CHROME): preserve 35% board label collision-avoidance
//    offset across wheel-pan frames (including mid-transition hRect lag, W6 rail coexistence,
//    and wide un-offset vs shrunk pill width hysteresis) with 0px overlap.
// 2. W4 (EGDESK_AGENT_ONSITE_PRESENCE): auto-inset card onsite badge below top rail
//    (data-egd-onsite-inset="true" + --egd-onsite-inset-top) whenever card top clearance
//    would clip the outside badge behind #egd-desk-rail, with 0px clipping and 0 card writes.
// 3. W14 (EGDESK_FOCUS_VIEW_QUIET_CHROME): collapse resting invisible topics/current/project
//    placeholders inside 35% offset board label pills and tidy flex sizing to remove trailing
//    whitespace while keeping the 280px cap and title-first priority.
// 4. Off-path runtime proof (designVirtual toggled ON/OFF -> 0 DOM writes), V9 hook scope,
//    and EGUARD-safe git show byte-identity comparing BASE_COMMIT (c4c5e2ab) vs pinned commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as Attention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');

const BASE_COMMIT = 'c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43';
const CANDIDATE_COMMIT = '939834a8eadb4ab515df3ba5327e46225ff08684';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');

function gitShow(ref, appRel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit SHA, got ${ref}`);
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${appRel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\r\n/g, '\n');
}

function extractMarkedBlock(src, beginMarker, endMarker) {
  const begin = src.indexOf(beginMarker);
  const end = src.indexOf(endMarker, begin);
  assert.ok(begin > 0 && end > begin, `missing block ${beginMarker} .. ${endMarker}`);
  return src.slice(begin, end + endMarker.length);
}

function makeNode(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const styleProps = new Map();
  const writes = [];
  let rect = { left: 0, top: 0, width: 0, height: 0 };
  let rectFn = null;

  const style = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'setProperty') return (k, v) => { writes.push(`style+${k}=${v}`); styleProps.set(k, String(v)); };
      if (prop === 'removeProperty') return k => { writes.push(`style-${k}`); styleProps.delete(k); };
      if (prop === 'getPropertyValue') return k => styleProps.get(k) || '';
      return styleProps.get(String(prop)) || '';
    },
    set(_target, prop, value) {
      writes.push(`style+${String(prop)}=${value}`);
      styleProps.set(String(prop), String(value));
      return true;
    },
  });

  const node = {
    tagName: tag.toUpperCase(),
    id: '',
    hidden: false,
    isConnected: false,
    parentNode: null,
    children: [],
    dataset,
    style,
    title: '',
    textContent: '',
    writes,
    setRect: r => {
      rectFn = null;
      rect = { left: r.left ?? r.x ?? 0, top: r.top ?? r.y ?? 0, width: r.width ?? 0, height: r.height ?? 0 };
      return node;
    },
    setRectFn: fn => { rectFn = fn; return node; },
    getBoundingClientRect: () => {
      const r = rectFn ? rectFn(node) : rect;
      return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
    },
    classList: {
      contains: c => classSet.has(c),
      add: c => { writes.push(`class+${c}`); classSet.add(c); },
      remove: c => { writes.push(`class-${c}`); classSet.delete(c); },
    },
    setAttribute: (k, v) => { writes.push(`attr+${k}=${v}`); attrs.set(k, String(v)); },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: k => attrs.has(k),
    removeAttribute: k => { writes.push(`attr-${k}`); attrs.delete(k); },
    appendChild: child => {
      if (child == null || child === false) return null;
      if (typeof child === 'string' || typeof child === 'number') {
        node.textContent += String(child);
        return null;
      }
      child.parentNode = node;
      const syncConn = (n, conn) => { n.isConnected = conn; for (const c of n.children || []) syncConn(c, conn); };
      syncConn(child, node.isConnected);
      node.children.push(child);
      return child;
    },
    replaceChildren: (...items) => {
      for (const c of node.children) { c.parentNode = null; c.isConnected = false; }
      node.children = [];
      node.textContent = '';
      for (const item of items) node.appendChild(item);
    },
    remove: () => {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    matches: sel => sel.split(',').some(part => {
      const s = part.trim().replace(/^:scope\s*>\s*/, '');
      if (s.startsWith('#')) return node.id === s.slice(1);
      if (s.startsWith('.')) return s.slice(1).split('.').every(c => classSet.has(c));
      return false;
    }),
    closest: sel => {
      let cur = node;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll: sel => {
      const directOnly = sel.trim().startsWith(':scope >');
      const out = [];
      const walk = cur => {
        for (const ch of cur.children || []) {
          if (ch.matches?.(sel)) out.push(ch);
          if (!directOnly) walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector: sel => node.querySelectorAll(sel)[0] || null,
  };

  for (const [k, v] of Object.entries(props || {})) {
    if (v == null) continue;
    if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
    else if (k === 'id') node.id = String(v);
    else if (k === 'data' && typeof v === 'object') Object.assign(dataset, v);
    else if (k === 'title') node.title = String(v);
    else attrs.set(k, String(v));
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

function createW14Harness({ source = jsSrc, virtualOn = true } = {}) {
  const root = makeNode('html', { id: 'root' });
  root.isConnected = true;
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  const rail = makeNode('div', { id: 'egd-desk-rail' }).setRect({ left: 0, top: 0, width: 1280, height: 52 });
  const bag = makeNode('div', { id: 'egd-preset-bag' }).setRect({ left: 14, top: 79, width: 68, height: 294 });
  const dock = makeNode('div', { id: 'egd-dock' }).setRect({ left: 468, top: 662, width: 344, height: 46 });
  const zoomBar = makeNode('div', { id: 'egd-zoom-indicator' }).setRect({ left: 15, top: 665, width: 226, height: 41 });
  root.appendChild(layer);
  root.appendChild(rail);
  root.appendChild(bag);
  root.appendChild(dock);
  root.appendChild(zoomBar);

  let lookOn = virtualOn;
  const state = { codex: {}, focusViewQuietChrome: null };
  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const win = { addEventListener() {}, removeEventListener() {} };

  const block = extractMarkedBlock(
    source,
    '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN',
    '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END',
  );
  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'designVirtualWatch',
    `${block}
    return {
      focusViewQuietChromeOn,
      focusViewQuietChromeResolveBoardLabels,
      focusViewQuietChromeResetAllBoardLabels,
      syncFocusViewQuietChromeActive,
      bridgeFocusViewQuietChromeField,
    };`,
  )(state, doc, win, SurfaceState, { isOn: () => lookOn });

  return { api, state, root, layer, rail, setLookOn: v => { lookOn = v; } };
}

function createW4Harness({ source = jsSrc, virtualOn = true, zoom = 1 } = {}) {
  const root = makeNode('html', { id: 'root' });
  root.isConnected = true;
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  const rail = makeNode('div', { id: 'egd-desk-rail' }).setRect({ left: 0, top: 0, width: 1280, height: 52 });
  const dock = makeNode('div', { id: 'egd-dock' }).setRect({ left: 468, top: 662, width: 344, height: 46 });
  const bag = makeNode('div', { id: 'egd-preset-bag' }).setRect({ left: 14, top: 79, width: 68, height: 294 });
  const zoomBar = makeNode('div', { id: 'egd-zoom-indicator' }).setRect({ left: 15, top: 665, width: 226, height: 41 });
  root.appendChild(layer);
  root.appendChild(rail);
  root.appendChild(dock);
  root.appendChild(bag);
  root.appendChild(zoomBar);

  let lookOn = virtualOn;
  const state = {
    zoom,
    codex: { connected: true, chatProtocol: { runs: {} }, threads: [] },
    boards: { projections: {} },
    refreshCanvasEdgeDots: () => {},
  };
  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    setTimeout: fn => { fn(); return 1; },
    clearTimeout() {},
    getComputedStyle: () => ({ outlineStyle: 'none', outlineWidth: '0px', outlineOffset: '0px' }),
  };

  const block = extractMarkedBlock(
    source,
    '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN',
    '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-END',
  );
  const hasInsetFns = block.includes('function agentOnsiteSyncBadgeInset');
  const api = compileFunction(
    `let attentionModel = initAttention;
    ${block}
    return {
      bridgeAgentOnsitePresenceField,
      syncAgentOnsitePresenceActive,
      agentOnsitePresenceOn,
      agentOnsiteController,
      agentOnsiteKeepBottomEdgeBesideDock,
      agentOnsiteSyncBadgeInset: ${hasInsetFns ? 'agentOnsiteSyncBadgeInset' : 'null'},
      agentOnsiteSyncAllBadgeInsets: ${hasInsetFns ? 'agentOnsiteSyncAllBadgeInsets' : 'null'},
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
    doc,
    win,
    makeNode,
    { isOn: () => lookOn },
    (_a, name) => ({ text: String(name || 'A').slice(0, 1), photo: null, toneClass: '' }),
    () => 'Antigravity',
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

  return { api, state, root, layer, rail, setLookOn: v => { lookOn = v; } };
}

// ============================================================================
// 1. Defect #1 (W14 35%): wheel-pan keeps board label offset and 0px overlap
// ============================================================================

test('W14 35% wheel pan: preserves board label offset across mid-transition lag, multi-frame pan, W6 rail coexistence, and shrunk-pill hysteresis with 0px overlap', () => {
  const h = createW14Harness({ virtualOn: true });
  h.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

  const zoom = 0.35;
  let panDy = 0;
  let transitionProgress = 1; // < 1 simulates CSS transition: transform 140ms mid-flight

  // Exact w07-findings.txt geometry at 35% zoom:
  // Un-offset head: x=555, y=158, width=577, height=30 (overlaps terminal 280x30 and ontology 217x30)
  // Board region: x=554, y=188, width=351, height=235 (bottom=423; below-board label at y=429)
  const head = makeNode('div', { class: 'egd-board-region-head' });
  head.setRectFn(() => {
    const off = head.dataset.egdFocusQuietLabelOffset === 'true' ? head._egdFocusQuietLabelOffset : null;
    const txPx = (Number(off?.tx) || 0) * zoom * transitionProgress;
    const tyPx = (Number(off?.ty) || 0) * zoom * transitionProgress;
    return {
      left: 555 + txPx,
      top: 158 + panDy + tyPx,
      width: off ? 280 : 577,
      height: off ? 32 : 30,
    };
  });
  const region = makeNode('section', { id: 'board-logistics', class: 'egd-board-region' }, head);
  region.setRectFn(() => ({ left: 554, top: 188 + panDy, width: 351, height: 235 }));
  h.layer.appendChild(region);

  const termCard = makeNode('div', { id: 'card-terminal', class: 'egd-canvas-card egd-terminal-card' });
  const ontoCard = makeNode('div', { id: 'card-ontology', class: 'egd-canvas-card egd-ontology-card' });
  h.layer.appendChild(termCard);
  h.layer.appendChild(ontoCard);

  const makeEntries = () => {
    const termRect = { x: 595, y: 60 + panDy, width: 280, height: 138 };
    const ontoRect = { x: 915, y: 55 + panDy, width: 365, height: 210 };
    return {
      entries: new Map([
        [termCard, { card: termCard, proxy: makeNode('button', { hidden: true }), kind: 'terminal', level: 'detail', inView: true, rect: termRect }],
        [ontoCard, { card: ontoCard, proxy: makeNode('button', { hidden: true }), kind: 'ontology', level: 'detail', inView: true, rect: ontoRect }],
      ]),
      termRect,
      ontoRect,
    };
  };

  // Initial 35% zoom apply -> offset below board at y=429, 0px overlap
  let snap = makeEntries();
  assert.equal(h.api.focusViewQuietChromeResolveBoardLabels({ entries: snap.entries, clusterButtons: new Map(), layer: h.layer, zoom }), true);
  assert.equal(head.dataset.egdFocusQuietLabelOffset, 'true');
  const settledBox0 = {
    x: 555 + head._egdFocusQuietLabelOffset.dx,
    y: 158 + head._egdFocusQuietLabelOffset.dy,
    width: 280,
    height: 32,
  };
  assert.equal(SurfaceState.landmarkRectOverlapPx(settledBox0, snap.termRect).area, 0);
  assert.equal(SurfaceState.landmarkRectOverlapPx(settledBox0, snap.ontoRect).area, 0);

  // Simulate multi-frame mouse wheel pan downward while CSS transform transition is mid-flight (15%, 40%, 75%, 100%)
  const panSteps = [
    { dy: -18, progress: 0.15, injectW6: false },
    { dy: -46, progress: 0.40, injectW6: false },
    { dy: -82, progress: 0.75, injectW6: true }, // also simulate W6 setting landmark offset near top rail
    { dy: -110, progress: 0.50, injectW6: false },
    { dy: -110, progress: 1.00, injectW6: false },
  ];
  for (const step of panSteps) {
    panDy = step.dy;
    transitionProgress = step.progress;
    if (step.injectW6) {
      head.dataset.egdLandmarkLabelOffset = 'true';
      head._egdLandmarkLabelOffset = { tx: 0, ty: 240 / zoom };
    }
    snap = makeEntries();
    assert.equal(h.api.focusViewQuietChromeResolveBoardLabels({ entries: snap.entries, clusterButtons: new Map(), layer: h.layer, zoom }), true);
    assert.equal(head.dataset.egdFocusQuietLabelOffset, 'true', `offset must stay active at panDy=${step.dy}, progress=${step.progress}`);
    assert.equal(head.dataset.egdLandmarkLabelOffset, undefined, 'W6 must not steal active W14 offset during 35% pan');
    const targetBox = {
      x: 555 + head._egdFocusQuietLabelOffset.dx,
      y: 158 + panDy + head._egdFocusQuietLabelOffset.dy,
      width: 280,
      height: 32,
    };
    assert.equal(SurfaceState.landmarkRectOverlapPx(targetBox, snap.termRect).area, 0, `0px overlap with terminal at panDy=${step.dy}`);
    assert.equal(SurfaceState.landmarkRectOverlapPx(targetBox, snap.ontoRect).area, 0, `0px overlap with ontology at panDy=${step.dy}`);
  }

  // Hysteresis case: only right-side ontology card collides with wide un-offset head (577px) while shrunk 280px pill does not
  panDy = 0;
  transitionProgress = 1;
  const onlyOnto = new Map([
    [ontoCard, { card: ontoCard, proxy: makeNode('button', { hidden: true }), kind: 'ontology', level: 'detail', inView: true, rect: { x: 915, y: 55, width: 365, height: 210 } }],
  ]);
  assert.equal(h.api.focusViewQuietChromeResolveBoardLabels({ entries: onlyOnto, clusterButtons: new Map(), layer: h.layer, zoom }), true);
  assert.equal(head.dataset.egdFocusQuietLabelOffset, 'true', 'wide un-offset collision keeps pill offset on pan instead of snapping back to 577px overlap');
  const ontoBox = { x: 555 + head._egdFocusQuietLabelOffset.dx, y: 158 + head._egdFocusQuietLabelOffset.dy, width: 280, height: 32 };
  assert.equal(SurfaceState.landmarkRectOverlapPx(ontoBox, { x: 915, y: 55, width: 365, height: 210 }).area, 0);

  // Returning to 100% zoom cleanly removes offset
  assert.equal(h.api.focusViewQuietChromeResolveBoardLabels({ entries: onlyOnto, clusterButtons: new Map(), layer: h.layer, zoom: 1.0 }), false);
  assert.equal(head.dataset.egdFocusQuietLabelOffset, undefined);
});

// ============================================================================
// 2. Defect #2 (W4): card onsite badge auto-insets below top rail (0px clipped)
// ============================================================================

test('W4 top-rail clearance: card at y=67 below rail (y=0..52) auto-insets onsite badge with 0px rail clipping, adapts when card scrolls under rail, restores when clear, and makes 0 card writes', () => {
  const h = createW4Harness({ virtualOn: true, zoom: 1 });
  Object.assign(h.state.codex, h.api.bridgeAgentOnsitePresenceField({ capabilities: { agentOnsitePresence: true } }));
  assert.equal(h.api.agentOnsitePresenceOn(), true);

  let cardTop = 67;
  const chatCard = makeNode('div', { id: 'egd-chat-card-219', class: 'egd-canvas-card egd-chat-card' });
  chatCard.setRectFn(() => ({ left: 463, top: cardTop, width: 420, height: 590 }));
  h.layer.appendChild(chatCard);

  // Sync working badge on card sitting at y=67 below rail (y=0..52)
  assert.equal(h.state.agentOnsitePresence.syncCard(chatCard, 'chat', { state: 'working', name: 'Antigravity' }), true);
  const badge = chatCard.querySelector(`:scope > .${AgentOn.AGENT_ONSITE_CLASS}`);
  assert.ok(badge, 'onsite badge mounted');
  badge.setRectFn(() => {
    const inset = badge.dataset.egdOnsiteInset === 'true';
    const topOffset = inset ? Number.parseFloat(badge.style.getPropertyValue('--egd-onsite-inset-top') || '6') : -30;
    return { left: 463, top: cardTop + topOffset, width: 169, height: 30 };
  });

  // Trigger edge-dot pass (even with empty dots array, as during normal pan/zoom)
  chatCard.writes.length = 0;
  h.api.agentOnsiteKeepBottomEdgeBesideDock([]);
  assert.equal(badge.dataset.egdOnsiteInset, 'true', 'badge switches to inset when cardTop=67 would clip 14px behind rail');
  assert.equal(badge.style.getPropertyValue('--egd-onsite-inset-top'), '6px');
  const insetRect = badge.getBoundingClientRect();
  assert.ok(insetRect.top >= 52 + 4, `inset badge top (${insetRect.top}) clears rail bottom (52) with 0px clipping`);
  assert.equal(AgentOn.edgeRectsOverlapArea(insetRect, { left: 0, top: 0, right: 1280, bottom: 52 }), 0);
  assert.deepEqual(chatCard.writes, [], 'Desk Principle 1: zero writes to card itself');

  // Card panned partially under top rail (cardTop=30): inset pushes down to 26px -> screen y=56 (>= 52+4)
  cardTop = 30;
  h.api.agentOnsiteKeepBottomEdgeBesideDock([]);
  assert.equal(badge.dataset.egdOnsiteInset, 'true');
  assert.equal(badge.style.getPropertyValue('--egd-onsite-inset-top'), '26px');
  const deepRect = badge.getBoundingClientRect();
  assert.ok(deepRect.top >= 52 + 4, `partially scrolled card badge top (${deepRect.top}) still clears rail`);
  assert.equal(AgentOn.edgeRectsOverlapArea(deepRect, { left: 0, top: 0, right: 1280, bottom: 52 }), 0);

  // Card panned down with ample clearance (cardTop=120 -> outside badge y=90 >= 56): inset clears back to outside placement
  cardTop = 120;
  h.api.agentOnsiteKeepBottomEdgeBesideDock([]);
  assert.equal(badge.dataset.egdOnsiteInset, undefined, 'inset clears when card has enough room above');
  assert.equal(badge.style.getPropertyValue('--egd-onsite-inset-top'), '');
  const normalRect = badge.getBoundingClientRect();
  assert.equal(normalRect.top, 90);
  assert.equal(AgentOn.edgeRectsOverlapArea(normalRect, { left: 0, top: 0, right: 1280, bottom: 52 }), 0);
  assert.deepEqual(chatCard.writes, []);
});

// ============================================================================
// 3. Defect #3 (W14 CSS) + Defect #2 (W4 CSS): layout rules & purity checks
// ============================================================================

test('W14 & W4 CSS: 35% offset label collapses resting invisible topics/current/project, tidies flex spacing, preserves 280px cap; W4 inset rule stays token-only and scoped', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const w14Block = extractMarkedBlock(cssSrc, '/* EGD-FLAG-BEGIN EGDESK_FOCUS_VIEW_QUIET_CHROME */', '/* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME */');
  const w4Block = extractMarkedBlock(cssSrc, '/* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE */', '/* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE */');
  assert.ok(cssSrc.indexOf(w14Block) < lookBegin && cssSrc.indexOf(w4Block) < lookBegin, 'flag CSS blocks stay before virtual look');

  for (const [name, blk, prefix] of [
    ['W14', w14Block, ':root.egd-focus-view-quiet-chrome'],
    ['W4', w4Block, ':root.egd-agent-onsite-presence'],
  ]) {
    const noComments = blk.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(blk, /egd-design-virtual|--egdv-|egdv-/i, `${name}: no virtual look refs`);
    assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, `${name}: no color literals`);
    assert.doesNotMatch(noComments, /backdrop-filter/i, `${name}: no backdrop-filter`);
    for (const rule of readCssRules(blk)) {
      for (const sel of rule.selectors) {
        assert.ok(sel.startsWith(prefix), `${name} scoped selector: ${sel}`);
      }
    }
  }

  const w14Rules = readCssRules(w14Block);
  const hideRestRule = w14Rules.find(r => r.selectors.some(s =>
    s.includes('[data-egd-board-label="far"]')
    && s.includes('[data-egd-focus-quiet-label-offset="true"]:not(:hover, :focus-within, :has([aria-expanded="true"]))')
    && s.includes('.egd-board-region-topics')
    && s.includes('.egd-board-region-current')));
  assert.ok(hideRestRule, 'far offset label collapses resting invisible topics/current/project');
  assert.equal(Object.fromEntries(hideRestRule.declarations).display, 'none');

  const farMetaFlexRule = w14Rules.find(r => r.selectors.some(s =>
    s.includes('[data-egd-board-label="far"]')
    && s.includes('[data-egd-focus-quiet-label-offset="true"] > :is(.egd-board-region-unsaved, .egd-board-place-kind)')));
  assert.ok(farMetaFlexRule, 'far offset label secondary status/kind uses balanced flex sizing');
  const farMetaDecls = Object.fromEntries(farMetaFlexRule.declarations);
  assert.equal(farMetaDecls.flex, '1 1 auto');
  assert.equal(farMetaDecls['min-width'], '0');

  const w4Rules = readCssRules(w4Block);
  const insetRule = w4Rules.find(r => r.selectors.includes(':root.egd-agent-onsite-presence .egd-canvas-card > .egd-agent-onsite[data-egd-onsite-inset="true"]'));
  assert.ok(insetRule, 'W4 inset badge CSS rule exists');
  const insetDecls = Object.fromEntries(insetRule.declarations);
  assert.match(insetDecls.top || '', /var\(--egd-onsite-inset-top,\s*6px\)/);
  assert.equal(insetDecls.left, '50%');
  assert.equal(insetDecls.transform, 'translateX(-50%)');
});

// ============================================================================
// 4. Flags OFF with designVirtual toggled ON/OFF -> 0 DOM writes
// ============================================================================

test('W14 & W4 OFF (designVirtual toggled ON/OFF): zero DOM writes and exact passthrough', () => {
  const h14 = createW14Harness({ virtualOn: false });
  assert.deepEqual(h14.api.bridgeFocusViewQuietChromeField({ capabilities: {} }), {});
  assert.equal(h14.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: h14.layer, zoom: 0.35 }), false);
  h14.setLookOn(true);
  h14.api.syncFocusViewQuietChromeActive();
  assert.equal(h14.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: h14.layer, zoom: 0.35 }), false);
  assert.deepEqual(h14.root.writes, []);

  const h4 = createW4Harness({ virtualOn: false });
  const card = makeNode('div', { id: 'egd-chat-card-off', class: 'egd-canvas-card' }).setRect({ left: 463, top: 67, width: 420, height: 590 });
  h4.layer.appendChild(card);
  card.writes.length = 0;
  h4.root.writes.length = 0;
  assert.deepEqual(h4.api.bridgeAgentOnsitePresenceField({ capabilities: {} }), {});
  const dots = [{ key: 'view:x', type: 'view', side: 'top', id: 'x', x: 500, y: 58, text: '', label: 'X' }];
  assert.equal(h4.api.agentOnsiteKeepBottomEdgeBesideDock(dots), dots);
  assert.equal(h4.api.agentOnsiteSyncAllBadgeInsets(), 0);
  h4.setLookOn(true);
  h4.api.syncAgentOnsitePresenceActive();
  assert.equal(h4.api.agentOnsiteKeepBottomEdgeBesideDock(dots), dots);
  assert.equal(h4.api.agentOnsiteSyncAllBadgeInsets(), 0);
  assert.deepEqual(h4.root.writes, []);
  assert.deepEqual(card.writes, []);
});

// ============================================================================
// 5. Static guards: V9 hook scope, onCodexChange first line, hygiene
// ============================================================================

test('Static guards: V9 hook scope clean, onCodexChange first line intact, designVirtualWatch?.isOn?.() used, zero raw Korean strings or hygiene issues added', () => {
  assert.deepEqual(scopeProblems(jsSrc).problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  const w4Js = extractMarkedBlock(jsSrc, '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN', '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-END');
  const w14Js = extractMarkedBlock(jsSrc, '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN', '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END');
  assert.match(w4Js, /designVirtualWatch\?\.isOn\?\.\(\)/);
  assert.match(w14Js, /designVirtualWatch\?\.isOn\?\.\(\)/);
  for (const [name, blk] of [['W4', w4Js], ['W14', w14Js]]) {
    const noComments = blk.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(noComments, /['"`][^'"`\n]*[가-힣][^'"`\n]*['"`]/, `${name} JS has zero raw Korean literals`);
    assert.doesNotMatch(blk, /\u2014|\/Users\//, `${name} JS hygiene clean`);
  }
});

// ============================================================================
// 6. Off-path byte-identity via git show (BASE_COMMIT c4c5e2ab vs pinned commit)
// ============================================================================

function checkPinsAvailable(t, show = gitShow) {
  if (/^0+$/.test(CANDIDATE_COMMIT)) {
    t.skip('CANDIDATE_COMMIT is pinned in the follow-up pin commit');
    return false;
  }
  try {
    show(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    show(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    return true;
  } catch (err) {
    if (err?.code === 'EGUARD') {
      t.skip('git show blocked by EGUARD');
      return false;
    }
    throw err;
  }
}

test('Off-path byte-identity (git show c4c5e2ab vs pinned implementation commit): all unflagged bytes and flag-off runtime match BASE_COMMIT byte-for-byte', t => {
  if (!checkPinsAvailable(t)) return;

  const changedFiles = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim().split('\n').filter(Boolean);

  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
  ], 'only surface CSS and JS changed (zero new flags, zero bridge/state edits)');

  const stripCss = s => s
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//, '/* STRIPPED-W4 */')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_FOCUS_VIEW_QUIET_CHROME \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME \*\//, '/* STRIPPED-W14 */');

  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'all CSS bytes outside W4 and W14 blocks match BASE_COMMIT byte-for-byte',
  );

  const stripJs = s => s
    .replace(/  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/, '  // STRIPPED-W4')
    .replace(/  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END/, '  // STRIPPED-W14');

  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.equal(
    stripJs(candJs),
    stripJs(baseJs),
    'all JS bytes outside W4 and W14 blocks match BASE_COMMIT byte-for-byte',
  );

  // Runtime off-path comparison with designVirtual toggled ON/OFF
  for (const look of [false, true]) {
    const b14 = createW14Harness({ source: baseJs, virtualOn: look });
    const c14 = createW14Harness({ source: candJs, virtualOn: look });
    assert.deepEqual(c14.api.bridgeFocusViewQuietChromeField({ capabilities: {} }), b14.api.bridgeFocusViewQuietChromeField({ capabilities: {} }));
    assert.equal(
      c14.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: c14.layer, zoom: 0.35 }),
      b14.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: b14.layer, zoom: 0.35 }),
    );
    assert.deepEqual(c14.root.writes, b14.root.writes);

    const b4 = createW4Harness({ source: baseJs, virtualOn: look });
    const c4 = createW4Harness({ source: candJs, virtualOn: look });
    assert.deepEqual(c4.api.bridgeAgentOnsitePresenceField({ capabilities: {} }), b4.api.bridgeAgentOnsitePresenceField({ capabilities: {} }));
    const sampleDots = [{ key: 'view:off', type: 'view', side: 'top', id: 'off', x: 500, y: 58, text: '', label: 'Off' }];
    assert.equal(c4.api.agentOnsiteKeepBottomEdgeBesideDock(sampleDots), sampleDots);
    assert.equal(b4.api.agentOnsiteKeepBottomEdgeBesideDock(sampleDots), sampleDots);
    assert.deepEqual(c4.root.writes, b4.root.writes);
  }
});
