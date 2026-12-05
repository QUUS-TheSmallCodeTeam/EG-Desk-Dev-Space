// W14 (EGDESK_FOCUS_VIEW_QUIET_CHROME, default off): unit tests, DOM runtime
// integration tests (focus-view resource ring hiding + P7 exception + exit restore,
// zoom tooltip dismissal/non-linger, 35% board label non-overlap + 20% W6 landmark
// preservation + card coordinate invariance), CSS/JS/hook-scope guards, and
// git-show off-path byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'c6606899867c2265aa79616a722fe8ce980decf6';
const CANDIDATE_COMMIT = '0000000000000000000000000000000000000000';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
const bridgeSrc = readApp('helper/codex-bridge-server.mjs');

function gitShow(ref, appRel) {
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${appRel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\r\n/g, '\n');
}

function isGitGuardError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || err || '');
  return code === 'EGUARD' || msg.includes('EGUARD');
}

function extractFocusQuietJsBlock(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN');
  const end = src.indexOf('  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END');
  assert.ok(begin > 0 && end > begin, 'FOCUSQUIETCHROME JS block must exist');
  return src.slice(begin, end);
}

// ---- Minimal fake DOM harness for production W14 JS block ----

function makeNode(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const styleProps = new Map();
  const listeners = new Map();
  const writes = [];
  let rect = { left: 0, top: 0, width: 0, height: 0 };

  const style = {
    setProperty: (k, v) => { writes.push(`style+${k}=${v}`); styleProps.set(k, String(v)); },
    removeProperty: k => { writes.push(`style-${k}`); styleProps.delete(k); },
    getPropertyValue: k => styleProps.get(k) || '',
  };

  const matchSimple = (node, part) => {
    const s = part.trim().replace(/^:scope\s*>\s*/, '');
    if (!s) return false;
    let rest = s;
    const attrMatches = [...rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    rest = rest.replace(/\[[^\]]+\]/g, '');
    const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
    if (idMatch) {
      if (node.id !== idMatch[1]) return false;
      rest = rest.replace(`#${idMatch[1]}`, '');
    }
    const classes = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)].map(m => m[1]);
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '');
    const tagPart = rest.trim();
    if (tagPart && tagPart !== '*' && node.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
    for (const c of classes) if (!classSet.has(c)) return false;
    for (const [, attrName, attrVal] of attrMatches) {
      if (!node.hasAttribute(attrName)) return false;
      if (attrVal !== undefined && node.getAttribute(attrName) !== attrVal) return false;
    }
    return true;
  };

  const node = {
    tagName: tag.toUpperCase(),
    id: '',
    hidden: false,
    isConnected: false,
    parentNode: null,
    get parentElement() { return node.parentNode; },
    children: [],
    dataset,
    style,
    textContent: '',
    writes,
    get title() { return attrs.get('title') || ''; },
    set title(v) {
      if (v === '' || v == null) attrs.delete('title');
      else attrs.set('title', String(v));
    },
    setRect: r => { rect = { left: r.left ?? r.x ?? 0, top: r.top ?? r.y ?? 0, width: r.width ?? 0, height: r.height ?? 0 }; return node; },
    getBoundingClientRect: () => ({ left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.left + rect.width, bottom: rect.top + rect.height }),
    classList: {
      contains: c => classSet.has(c),
      add: c => { writes.push(`class+${c}`); classSet.add(c); },
      remove: c => { writes.push(`class-${c}`); classSet.delete(c); },
      toggle: (c, force) => { const on = force === undefined ? !classSet.has(c) : !!force; if (on) classSet.add(c); else classSet.delete(c); return on; },
    },
    setAttribute: (k, v) => { writes.push(`attr+${k}=${v}`); attrs.set(k, String(v)); },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: k => attrs.has(k),
    removeAttribute: k => { writes.push(`attr-${k}`); attrs.delete(k); },
    addEventListener: (t, fn, opt) => {
      const cap = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push({ fn, cap });
    },
    removeEventListener: (t, fn, opt) => {
      const cap = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      const list = listeners.get(t);
      if (list) listeners.set(t, list.filter(x => !(x.fn === fn && x.cap === cap)));
    },
    listenerCount: t => (t ? (listeners.get(t)?.length || 0) : [...listeners.values()].reduce((s, l) => s + l.length, 0)),
    dispatchEvent: ev => {
      const event = { type: ev.type, target: ev.target || node, ...ev };
      for (const entry of [...(listeners.get(event.type) || [])]) entry.fn(event);
    },
    appendChild: child => {
      if (!child) return null;
      if (child.parentNode) child.remove();
      child.parentNode = node;
      const syncConn = (n, conn) => { n.isConnected = conn; for (const c of n.children || []) syncConn(c, conn); };
      syncConn(child, node.isConnected);
      node.children.push(child);
      return child;
    },
    insertBefore: (child, ref) => {
      if (!child) return null;
      if (child.parentNode) child.remove();
      child.parentNode = node;
      const syncConn = (n, conn) => { n.isConnected = conn; for (const c of n.children || []) syncConn(c, conn); };
      syncConn(child, node.isConnected);
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
      return child;
    },
    remove: () => {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    get nextElementSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx >= 0 ? (node.parentNode.children[idx + 1] || null) : null;
    },
    matches: sel => sel.split(',').some(part => {
      const tokens = part.trim().split(/\s+/).filter(Boolean);
      if (!tokens.length) return false;
      if (!matchSimple(node, tokens[tokens.length - 1])) return false;
      if (tokens.length === 1) return true;
      let cur = node.parentNode;
      for (let i = tokens.length - 2; i >= 0; i -= 1) {
        while (cur && !matchSimple(cur, tokens[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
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
      const out = [];
      const walk = cur => {
        for (const ch of cur.children || []) {
          if (ch.matches?.(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector: sel => node.querySelectorAll(sel)[0] || null,
    focus: () => { node._focused = true; },
  };

  for (const [k, v] of Object.entries(props || {})) {
    if (v == null) continue;
    if (k === 'id') node.id = String(v);
    else if (k === 'class') for (const c of String(v).split(/\s+/).filter(Boolean)) classSet.add(c);
    else if (k === 'hidden') node.hidden = Boolean(v);
    else if (k === 'data') Object.assign(dataset, v);
    else if (k === 'textContent') node.textContent = String(v);
    else attrs.set(k, String(v));
  }
  for (const ch of children) if (ch) node.appendChild(ch);
  return node;
}

function createRuntime({ virtualOn = true, source = jsSrc } = {}) {
  const root = makeNode('html');
  root.isConnected = true;

  // Top rail with resource gadget
  const cpuBtn = makeNode('button', { class: 'egd-resource-button egd-resource-button-cpu', 'aria-expanded': 'false', title: 'CPU' });
  const detailPopup = makeNode('section', { id: 'egd-resource-detail', class: 'egd-resource-detail', hidden: true });
  const resourceGadget = makeNode('div', { class: 'egd-resource-gadget' }, cpuBtn, detailPopup);
  const railRight = makeNode('div', { class: 'egd-rail-right' }, resourceGadget);
  const deskRail = makeNode('div', { id: 'egd-desk-rail' }, railRight).setRect({ left: 0, top: 0, width: 1280, height: 52 });
  const presetBag = makeNode('div', { id: 'egd-preset-bag' }).setRect({ left: 14, top: 79, width: 64, height: 341 });

  // Browser card with address toolbar
  const duplicateBtn = makeNode('button', { class: 'egd-card-duplicate' });
  const browserToolbar = makeNode('div', { class: 'egd-desk-window-toolbar' }, duplicateBtn);
  const browserCard = makeNode('div', { id: 'card-browser-1', class: 'egd-canvas-card egd-browser-card' }, browserToolbar);

  // Zoom indicator + keyboard tooltip
  const zoomOutBtn = makeNode('button', { class: 'egd-zoom-button', title: 'Canvas 축소', 'aria-label': 'Canvas 축소' });
  const zoomValueBtn = makeNode('button', { class: 'egd-zoom-value', title: '배율 직접 입력 (1~400%)', 'aria-label': 'Canvas 배율 직접 입력' });
  const zoomInBtn = makeNode('button', { class: 'egd-zoom-button', title: 'Canvas 확대', 'aria-label': 'Canvas 확대' });
  const zoomIndicator = makeNode('div', { id: 'egd-zoom-indicator' }, zoomOutBtn, zoomValueBtn, zoomInBtn)
    .setRect({ left: 16, top: 660, width: 230, height: 40 });
  const keyTooltip = makeNode('div', { id: 'egd-key-tooltip', role: 'tooltip', hidden: true });

  // Canvas layer with board regions
  const layer = makeNode('div', { id: 'egd-canvas-layer' });

  root.appendChild(deskRail);
  root.appendChild(presetBag);
  root.appendChild(browserCard);
  root.appendChild(zoomIndicator);
  root.appendChild(keyTooltip);
  root.appendChild(layer);

  const byId = new Map([
    ['egd-desk-rail', deskRail],
    ['egd-preset-bag', presetBag],
    ['card-browser-1', browserCard],
    ['egd-zoom-indicator', zoomIndicator],
    ['egd-key-tooltip', keyTooltip],
    ['egd-canvas-layer', layer],
    ['egd-resource-detail', detailPopup],
  ]);

  let lookOn = virtualOn;
  let railSyncCount = 0;
  let semanticRefreshCount = 0;
  let hideTipCalls = 0;
  const winListeners = new Map();
  const docListeners = new Map();

  const win = {
    addEventListener: (t, fn, opt) => {
      const cap = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push({ fn, cap });
    },
    removeEventListener: (t, fn, opt) => {
      const cap = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      const list = winListeners.get(t);
      if (list) winListeners.set(t, list.filter(x => !(x.fn === fn && x.cap === cap)));
    },
    dispatchEvent: ev => {
      for (const entry of [...(winListeners.get(ev.type) || [])]) entry.fn(ev);
    },
    listenerCount: () => [...winListeners.values()].reduce((s, l) => s + l.length, 0),
  };

  const doc = {
    hidden: false,
    documentElement: root,
    getElementById: id => byId.get(id) || root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const list = docListeners.get(t);
      if (list) docListeners.set(t, list.filter(x => x !== fn));
    },
    dispatchEvent: ev => {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    },
  };

  const state = {
    codex: {},
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    refreshSemanticProjections: () => { semanticRefreshCount += 1; },
  };
  const designVirtualWatch = { isOn: () => lookOn };
  const syncViewportAgendaRail = () => { railSyncCount += 1; };
  const hideKeyboardTooltip = () => { hideTipCalls += 1; keyTooltip.hidden = true; };

  const block = extractFocusQuietJsBlock(source);
  const factory = new Function(
    'SurfaceState', 'state', 'document', 'window', 'designVirtualWatch', 'resourceGadget',
    'syncViewportAgendaRail', 'hideKeyboardTooltip',
    `${block}
    return {
      focusViewQuietChromeOn,
      bridgeFocusViewQuietChromeField,
      syncFocusViewQuietChromeActive,
      focusViewQuietChromeSyncResourceGadget,
      focusViewQuietChromeOnResourceSnapshot,
      focusViewQuietChromeDismissZoomTooltips,
      focusViewQuietChromeBeforeZoomInputClose,
      focusViewQuietChromeAllowKeyTooltip,
      focusViewQuietChromeOnZoomApply,
      focusViewQuietChromeResolveBoardLabels,
    };`,
  );
  const api = factory(
    SurfaceState, state, doc, win, designVirtualWatch, resourceGadget,
    syncViewportAgendaRail, hideKeyboardTooltip,
  );

  return {
    api,
    root,
    win,
    doc,
    state,
    byId,
    deskRail,
    railRight,
    resourceGadget,
    cpuBtn,
    detailPopup,
    browserCard,
    browserToolbar,
    duplicateBtn,
    zoomIndicator,
    zoomOutBtn,
    zoomValueBtn,
    zoomInBtn,
    keyTooltip,
    layer,
    setLookOn: v => { lookOn = Boolean(v); api.syncFocusViewQuietChromeActive(); },
    getRailSyncCount: () => railSyncCount,
    getSemanticRefreshCount: () => semanticRefreshCount,
    getHideTipCalls: () => hideTipCalls,
  };
}

// ============================================================================
// A. Pure unit tests (EGDeskSurfaceState.sys.mjs)
// ============================================================================

test('W14 pure: capability check, P7 resource alert classification, and zoom tooltip event gating', () => {
  assert.equal(SurfaceState.focusViewQuietChromeEnabled({ capabilities: { focusViewQuietChrome: true } }), true);
  for (const bad of [null, undefined, {}, { capabilities: {} }, { capabilities: { focusViewQuietChrome: 'on' } }, { capabilities: { focusViewQuietChrome: 1 } }]) {
    assert.equal(SurfaceState.focusViewQuietChromeEnabled(bad), false);
  }

  // Normal / warming / unsupported / null are NOT P7 alerts
  assert.deepEqual(SurfaceState.classifyResourceGadgetAlert(null), { alert: false, severity: 'normal', label: '', reasons: [] });
  assert.equal(SurfaceState.classifyResourceGadgetAlert({
    cpu: { status: 'ok', percent: 42 },
    memory: { status: 'ok', percent: 68 },
    disk: { status: 'ok', percent: 70 },
    network: { status: 'warming' },
  }).alert, false);
  assert.equal(SurfaceState.classifyResourceGadgetAlert({
    cpu: { status: 'unsupported' },
    memory: { status: 'warming' },
  }).alert, false);

  // Threshold breaches & explicit warning/error/critical states trigger P7 alerts
  const cpuWarn = SurfaceState.classifyResourceGadgetAlert({ cpu: { status: 'ok', percent: 91 } });
  assert.equal(cpuWarn.alert, true);
  assert.equal(cpuWarn.severity, 'warning');
  assert.equal(cpuWarn.label, SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceWarningLabel);

  const memCrit = SurfaceState.classifyResourceGadgetAlert({ memory: { status: 'ok', percent: 99 } });
  assert.equal(memCrit.alert, true);
  assert.equal(memCrit.severity, 'critical');
  assert.equal(memCrit.label, SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceCriticalLabel);

  const diskWarn = SurfaceState.classifyResourceGadgetAlert({ disk: { status: 'ok', percent: 96 } });
  assert.equal(diskWarn.alert, true);
  assert.equal(diskWarn.severity, 'warning');

  const metricErr = SurfaceState.classifyResourceGadgetAlert({ cpu: { status: 'error' } });
  assert.equal(metricErr.alert, true);
  assert.equal(metricErr.severity, 'error');
  assert.equal(metricErr.label, SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceErrorLabel);

  // shouldHideFocusResourceGadget preserves P7 exceptions
  assert.equal(SurfaceState.shouldHideFocusResourceGadget({ inFocus: true, resourceAlert: false, domAttention: false }), true);
  assert.equal(SurfaceState.shouldHideFocusResourceGadget({ inFocus: true, resourceAlert: true, domAttention: false }), false);
  assert.equal(SurfaceState.shouldHideFocusResourceGadget({ inFocus: true, resourceAlert: false, domAttention: true }), false);
  assert.equal(SurfaceState.shouldHideFocusResourceGadget({ inFocus: false, resourceAlert: false, domAttention: false }), false);

  // Zoom tooltip dismissal events
  for (const ev of ['pointerleave', 'mouseleave', 'click', 'focusout', 'blur', 'wheel', 'zoom-change', 'zoom-input-close']) {
    assert.equal(SurfaceState.shouldDismissZoomTooltipEvent(ev), true, ev);
  }
  assert.equal(SurfaceState.shouldDismissZoomTooltipEvent('focusin'), false);
  assert.equal(SurfaceState.shouldDismissZoomTooltipEvent('mouseover'), false);
});

test('W14 pure: 35% board label collision avoidance resolves terminal bottom-left overlap while preserving 20% W6 landmark placement', () => {
  // V2 v2-03-w6-zoom-35pct.png scenario: "물류 Board" overlaps bottom-left of detail-level terminal card
  const terminalCard = { id: 'card-terminal', x: 482, y: 700, width: 280, height: 195 };
  const slowCard = { id: 'card-slow', x: 102, y: 720, width: 325, height: 270 };
  const ontoCard = { id: 'card-onto', x: 800, y: 695, width: 420, height: 300 };
  const terminalSnapshot = JSON.stringify(terminalCard);

  const logisticsLabel = {
    id: 'board-logistics',
    rect: { x: 440, y: 850, width: 172, height: 24 },
    region: { x: 440, y: 880, width: 320, height: 180 },
  };
  const obstacles = [terminalCard, slowCard, ontoCard];
  const resolved35 = SurfaceState.resolveFocusQuietBoardLabelPlacements([logisticsLabel], obstacles);
  assert.equal(resolved35.length, 1);
  assert.equal(resolved35[0].shifted, true);
  assert.equal(resolved35[0].keepExisting, false);
  for (const obs of obstacles) {
    assert.equal(SurfaceState.landmarkRectOverlapPx(resolved35[0], obs).area, 0, `0px overlap with ${obs.id}`);
  }
  assert.equal(JSON.stringify(terminalCard), terminalSnapshot, 'card coordinates must never be mutated');

  // 20% W6 landmark existingPlacement that is already clear stays untouched
  const w6Existing = { x: 440, y: 904, width: 172, height: 24 };
  const resolved20 = SurfaceState.resolveFocusQuietBoardLabelPlacements([
    { ...logisticsLabel, existingPlacement: w6Existing },
  ], obstacles);
  assert.equal(resolved20[0].keepExisting, true);
  assert.equal(resolved20[0].x, w6Existing.x);
  assert.equal(resolved20[0].y, w6Existing.y);
  for (const obs of obstacles) {
    assert.equal(SurfaceState.landmarkRectOverlapPx(resolved20[0], obs).area, 0);
  }
});

// ============================================================================
// B. DOM runtime integration tests (production W14 JS block)
// ============================================================================

test('W14 runtime Pillar 1: hides resource rings in focus view, preserves P7 alert exception, and restores immediately on exit', () => {
  const rt = createRuntime({ virtualOn: true });
  const fieldOn = rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });
  assert.deepEqual(fieldOn, { focusViewQuietChromeUi: true });
  assert.equal(rt.root.classList.contains(SurfaceState.FOCUS_VIEW_QUIET_CHROME_ROOT_CLASS), true);
  assert.equal(rt.root.getAttribute(SurfaceState.FOCUS_VIEW_QUIET_CHROME_ATTR), 'on');

  // Simulate entering focus view on browser card where legacy code moved gadget into toolbar
  rt.state.cardFullscreen = { cardId: 'card-browser-1', mode: 'focus' };
  rt.root.classList.add('egd-card-focus-active');
  rt.root.classList.add('egd-browser-fullscreen-active');
  rt.browserCard.classList.add('egd-card-fullscreen');
  rt.browserToolbar.insertBefore(rt.resourceGadget, rt.duplicateBtn);
  rt.detailPopup.hidden = false;
  rt.cpuBtn.setAttribute('aria-expanded', 'true');

  // Normal state: gadget is hidden, detail popup closed, and removed from browser toolbar back to hidden rail
  const hidden = rt.api.focusViewQuietChromeSyncResourceGadget({
    gadget: rt.resourceGadget,
    focusedBrowserToolbar: rt.browserToolbar,
  });
  assert.equal(hidden, true);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, 'true');
  assert.equal(rt.resourceGadget.parentElement, rt.railRight, 'resource gadget must not intrude in focused browser toolbar');
  assert.equal(rt.detailPopup.hidden, true, 'resource detail popup closes when hidden in focus view');
  assert.equal(rt.cpuBtn.getAttribute('aria-expanded'), 'false');

  // P7 exception: high CPU warning arrives during focus view -> immediately surfaces in browser toolbar
  const alertRes = rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, {
    cpu: { status: 'ok', percent: 94 },
    memory: { status: 'ok', percent: 55 },
  });
  assert.equal(alertRes.alert, true);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, 'true');
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, 'warning');
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, undefined);
  assert.equal(rt.resourceGadget.parentElement, rt.browserToolbar, 'P7 alert reveals gadget in focused browser toolbar');

  // P7 alert clears back to normal while still in focus view -> immediately hides again
  const clearRes = rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, {
    cpu: { status: 'ok', percent: 28 },
    memory: { status: 'ok', percent: 50 },
  });
  assert.equal(clearRes.alert, false);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, undefined);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, 'true');
  assert.equal(rt.resourceGadget.parentElement, rt.railRight);

  // DOM attention attribute (P7 external exception) also keeps gadget visible during focus view
  rt.resourceGadget.setAttribute('data-egd-attention', 'true');
  assert.equal(rt.api.focusViewQuietChromeSyncResourceGadget({
    gadget: rt.resourceGadget,
    focusedBrowserToolbar: rt.browserToolbar,
  }), false);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, undefined);
  assert.equal(rt.resourceGadget.parentElement, rt.browserToolbar);
  rt.resourceGadget.removeAttribute('data-egd-attention');

  // Hide again, then exit focus view -> immediately restored in top rail
  rt.api.focusViewQuietChromeSyncResourceGadget({ gadget: rt.resourceGadget, focusedBrowserToolbar: rt.browserToolbar });
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, 'true');

  rt.state.cardFullscreen = null;
  rt.root.classList.remove('egd-card-focus-active');
  rt.root.classList.remove('egd-browser-fullscreen-active');
  rt.browserCard.classList.remove('egd-card-fullscreen');
  assert.equal(rt.api.focusViewQuietChromeSyncResourceGadget({ gadget: rt.resourceGadget, focusedBrowserToolbar: null }), false);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, undefined);
  assert.equal(rt.resourceGadget.parentElement, rt.railRight, 'resource gadget immediately restored to rail on exit');

  // Maximized mode (not focus): resource gadget stays visible
  rt.state.cardFullscreen = { cardId: 'card-browser-1', mode: 'maximized' };
  rt.browserCard.classList.add('egd-card-fullscreen');
  assert.equal(rt.api.focusViewQuietChromeSyncResourceGadget({ gadget: rt.resourceGadget, focusedBrowserToolbar: null }), false);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, undefined);
});

test('W14 runtime Pillar 2: dismisses Canvas zoom tooltip on input close, pointer leave, click, focusout, blur, wheel, and zoom change', () => {
  const rt = createRuntime({ virtualOn: true });
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

  // 1. Closing typed zoom input with restoreFocus suppresses immediate stuck "Canvas 배율 직접 입력" key tooltip
  rt.keyTooltip.hidden = false;
  rt.keyTooltip.textContent = 'Canvas 배율 직접 입력';
  assert.equal(rt.api.focusViewQuietChromeBeforeZoomInputClose(rt.zoomValueBtn, { restoreFocus: true }), true);
  assert.equal(rt.keyTooltip.hidden, true);
  assert.equal(rt.keyTooltip.dataset.egdZoomDismissed, 'true');
  assert.equal(rt.zoomValueBtn.getAttribute('title'), null, 'native title stashed to flush lingering tooltip');
  assert.equal(rt.zoomValueBtn.getAttribute('aria-label'), 'Canvas 배율 직접 입력', 'aria-label preserved for screen readers');

  // Synchronous focus restoration on zoomValue right after closeZoomInput is suppressed (one-shot)
  assert.equal(rt.api.focusViewQuietChromeAllowKeyTooltip(rt.zoomValueBtn), false);
  // Subsequent deliberate keyboard focus (Tab/Arrow) IS allowed and clears dismissed marker
  assert.equal(rt.api.focusViewQuietChromeAllowKeyTooltip(rt.zoomValueBtn), true);
  assert.equal(rt.keyTooltip.dataset.egdZoomDismissed, undefined);

  // 2. Fresh pointer hover restores native title; pointerleave dismisses both key tooltip and native title
  rt.zoomIndicator.dispatchEvent({ type: 'pointerover', target: rt.zoomValueBtn });
  assert.equal(rt.zoomValueBtn.getAttribute('title'), '배율 직접 입력 (1~400%)');

  rt.keyTooltip.hidden = false;
  rt.zoomIndicator.dispatchEvent({ type: 'pointerleave', target: rt.zoomIndicator });
  assert.equal(rt.keyTooltip.hidden, true);
  assert.equal(rt.zoomValueBtn.getAttribute('title'), null);

  // 3. Click, focusout, window blur, wheel, and zoom transition all dismiss immediately
  for (const trigger of [
    () => rt.zoomIndicator.dispatchEvent({ type: 'click', target: rt.zoomInBtn }),
    () => rt.zoomIndicator.dispatchEvent({ type: 'focusout', target: rt.zoomValueBtn }),
    () => rt.win.dispatchEvent({ type: 'blur' }),
    () => rt.win.dispatchEvent({ type: 'wheel' }),
    () => {
      rt.api.focusViewQuietChromeOnZoomApply(0.35);
      rt.keyTooltip.hidden = false;
      rt.api.focusViewQuietChromeOnZoomApply(1.0);
    },
  ]) {
    rt.zoomIndicator.dispatchEvent({ type: 'pointerover', target: rt.zoomValueBtn });
    rt.keyTooltip.hidden = false;
    trigger();
    assert.equal(rt.keyTooltip.hidden, true);
    assert.equal(rt.zoomValueBtn.getAttribute('title'), null);
  }

  // 4. Turning flag OFF restores stashed native titles and removes listeners
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: {} });
  assert.equal(rt.zoomValueBtn.getAttribute('title'), '배율 직접 입력 (1~400%)');
  assert.equal(rt.win.listenerCount(), 0);
  assert.equal(rt.zoomIndicator.listenerCount(), 0);
});

test('W14 runtime Pillar 3: offsets 35% board label clear of detail cards, preserves W6 20% landmark placement, and leaves card coordinates invariant', () => {
  const rt = createRuntime({ virtualOn: true });
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

  const boardHead = makeNode('div', { class: 'egd-board-region-head' }).setRect({ left: 440, top: 850, width: 172, height: 24 });
  const boardRegion = makeNode('section', { id: 'board-logistics', class: 'egd-board-region' }, boardHead)
    .setRect({ left: 440, top: 880, width: 320, height: 180 });
  rt.layer.appendChild(boardRegion);

  const termCard = makeNode('div', { id: 'card-terminal', class: 'egd-canvas-card egd-terminal-card' });
  termCard.isConnected = true;
  termCard.style.left = '1300px';
  termCard.style.top = '2000px';
  const termProxy = makeNode('button', { class: 'egd-semantic-proxy', hidden: true });
  const termEntry = {
    card: termCard,
    proxy: termProxy,
    kind: 'terminal',
    level: 'detail',
    inView: true,
    rect: { x: 482, y: 700, width: 280, height: 195 },
  };
  const entries = new Map([[termCard, termEntry]]);

  // At 35% zoom, board label overlaps detail-level terminal card -> offset applied with 0px overlap
  assert.equal(rt.api.focusViewQuietChromeResolveBoardLabels({ entries, clusterButtons: new Map(), layer: rt.layer, zoom: 0.35 }), true);
  assert.equal(boardHead.dataset.egdFocusQuietLabelOffset, 'true');
  assert.ok(boardHead.style.getPropertyValue('--egd-focus-quiet-label-tx').endsWith('px'));
  assert.ok(boardHead.style.getPropertyValue('--egd-focus-quiet-label-ty').endsWith('px'));
  assert.ok(Number.isFinite(boardHead._egdFocusQuietLabelOffset.dx));
  assert.ok(Number.isFinite(boardHead._egdFocusQuietLabelOffset.dy));
  const finalHead35 = {
    x: 440 + boardHead._egdFocusQuietLabelOffset.dx,
    y: 850 + boardHead._egdFocusQuietLabelOffset.dy,
    width: 172,
    height: 24,
  };
  assert.equal(SurfaceState.landmarkRectOverlapPx(finalHead35, termEntry.rect).area, 0, '35% board label has 0px overlap with detail terminal card');
  assert.equal(termCard.style.left, '1300px', 'card X coordinate stays invariant');
  assert.equal(termCard.style.top, '2000px', 'card Y coordinate stays invariant');

  // At 20% zoom where W6 already placed the board label clear of all obstacles -> W6 placement preserved untouched
  boardHead.dataset.egdLandmarkLabelOffset = 'true';
  boardHead._egdLandmarkLabelOffset = { tx: 0, ty: 270 }; // +54px screen Y -> y = 904, below terminal (y=895)
  boardHead.setRect({ left: 440, top: 904, width: 172, height: 24 });
  delete boardHead.dataset.egdFocusQuietLabelOffset;
  delete boardHead._egdFocusQuietLabelOffset;
  assert.equal(rt.api.focusViewQuietChromeResolveBoardLabels({ entries, clusterButtons: new Map(), layer: rt.layer, zoom: 0.2 }), true);
  assert.equal(boardHead.dataset.egdFocusQuietLabelOffset, undefined, 'W6 20% non-overlapping placement is kept untouched');

  // Zooming back to 100% clears quiet board label offset
  boardHead.setRect({ left: 440, top: 850, width: 172, height: 24 });
  delete boardHead.dataset.egdLandmarkLabelOffset;
  delete boardHead._egdLandmarkLabelOffset;
  rt.api.focusViewQuietChromeResolveBoardLabels({ entries, clusterButtons: new Map(), layer: rt.layer, zoom: 0.35 });
  assert.equal(boardHead.dataset.egdFocusQuietLabelOffset, 'true');
  assert.equal(rt.api.focusViewQuietChromeResolveBoardLabels({ entries, clusterButtons: new Map(), layer: rt.layer, zoom: 1.0 }), false);
  assert.equal(boardHead.dataset.egdFocusQuietLabelOffset, undefined);
  assert.equal(boardHead.style.getPropertyValue('--egd-focus-quiet-label-tx'), '');
});

test('W14 runtime: look OFF disables active behavior cleanly even if capability is true', () => {
  const rt = createRuntime({ virtualOn: false });
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });
  assert.equal(rt.api.focusViewQuietChromeOn(), false);
  assert.deepEqual(rt.root.writes, []);
  assert.equal(rt.api.focusViewQuietChromeAllowKeyTooltip(rt.zoomValueBtn), true);

  rt.setLookOn(true);
  assert.equal(rt.api.focusViewQuietChromeOn(), true);
  assert.equal(rt.root.classList.contains(SurfaceState.FOCUS_VIEW_QUIET_CHROME_ROOT_CLASS), true);

  rt.setLookOn(false);
  assert.equal(rt.api.focusViewQuietChromeOn(), false);
  assert.equal(rt.root.classList.contains(SurfaceState.FOCUS_VIEW_QUIET_CHROME_ROOT_CLASS), false);
  assert.equal(rt.root.getAttribute(SurfaceState.FOCUS_VIEW_QUIET_CHROME_ATTR), null);
});

// ============================================================================
// C. Static rules, CSS invariants, hook scope, and capability registration
// ============================================================================

test('W14 registers EGDESK_FOCUS_VIEW_QUIET_CHROME in BRIDGE_COMPOSITION and exposes conditional capability in bridge', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_FOCUS_VIEW_QUIET_CHROME'));
  assert.match(bridgeSrc, /\.\.\.\(process\.env\.EGDESK_FOCUS_VIEW_QUIET_CHROME === 'on' \? \{ focusViewQuietChrome: true \} : \{\}\),/);
});

test('W14 respects bridgeDesignVirtualField order, onCodexChange first line, hook scope, and single copy constant', () => {
  const dvIdx = [...jsSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g)].map(m => m.index);
  const w14Idx = [...jsSrc.matchAll(/\? bridgeFocusViewQuietChromeField\(bridgeState\)/g)].map(m => m.index);
  assert.equal(dvIdx.length, 2);
  assert.equal(w14Idx.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.ok(dvIdx[i] < w14Idx[i], `site ${i + 1}: bridgeDesignVirtualField runs before bridgeFocusViewQuietChromeField`);
  }
  assert.match(jsSrc, /if \(typeof syncFocusViewQuietChromeActive === 'function'\) syncFocusViewQuietChromeActive\(\);/);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
  assert.deepEqual(scopeProblems(jsSrc).problems, []);

  // Single copy constant: zero raw Hangul UI strings inside W14 JS block
  const blockNoComments = extractFocusQuietJsBlock(jsSrc).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(blockNoComments, /['"`][^'"`\n]*[가-힣][^'"`\n]*['"`]/, 'all new Korean user copy lives in FOCUS_VIEW_QUIET_CHROME_COPY');
});

test('W14 pre-look CSS enforces token-only, no virtual refs, no color/opacity literals, no backdrop-filter, and reduced-motion pair', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const begin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_FOCUS_VIEW_QUIET_CHROME */');
  const end = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME */');
  assert.ok(begin > 0 && end > begin && end < lookBegin, 'W14 CSS block must sit before EGD-DESIGN-VIRTUAL-BEGIN');

  const block = cssSrc.slice(begin, end + '/* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME */'.length);
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(block, /egd-design-virtual|--egdv-|egdv-/i, 'no virtual look token/class before EGD-DESIGN-VIRTUAL-BEGIN');
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|(?<![\w-])(?:white|black|gray|grey)(?![\w-])/i, 'no color literals');
  assert.doesNotMatch(noComments, /backdrop-filter/i, 'no backdrop-filter');
  assert.doesNotMatch(noComments, /cubic-bezier\(\s*[^,]+,\s*-\d|cubic-bezier\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*1\.[1-9]/, 'no bounce easing');

  // Accessibility: high-contrast + forced-colors + reduced-motion media/attr pair
  assert.match(noComments, /@media\s*\(prefers-contrast:\s*more\)\s*,\s*\(forced-colors:\s*active\)/);
  assert.match(noComments, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(noComments, /:root\.egd-focus-view-quiet-chrome\[data-egd-focus-quiet-chrome="on"\]\[data-egd-motion="reduce"\]/);

  const rules = readCssRules(block);
  assert.ok(rules.length >= 6);
  for (const rule of rules) {
    for (const [prop, val] of rule.declarations) {
      if (prop === 'opacity') assert.match(val.trim(), /^var\(--egd-/, `opacity declaration must use var(--egd-...): ${val}`);
    }
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(':root.egd-focus-view-quiet-chrome'), `rule must scope to W14 root class: ${sel}`);
    }
  }
});

// ============================================================================
// D. Off-path byte-identity proof via git show (B vs pinned implementation commit)
// ============================================================================

test('W14 off-path byte-identity (git show B c6606899 vs pinned implementation commit): all unflagged bytes and off-path runtime match B byte-for-byte', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    return t.skip(`git show unavailable (${isGitGuardError(err) ? 'EGUARD' : (err?.code || 'skipped')}): ${BASE_COMMIT} / ${CANDIDATE_COMMIT}`);
  }

  let changedFiles;
  try {
    changedFiles = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n').filter(Boolean);
  } catch (err) {
    return t.skip(`git diff unavailable (${isGitGuardError(err) ? 'EGUARD' : (err?.code || 'skipped')})`);
  }

  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  // 1. codex-bridge-server.mjs
  const stripBridge = s => s.replace(
    /\n        \/\/ W14 \(EGDESK_FOCUS_VIEW_QUIET_CHROME,[^\n]*\n        \.\.\.\(process\.env\.EGDESK_FOCUS_VIEW_QUIET_CHROME === 'on' \? \{ focusViewQuietChrome: true \} : \{\}\),/,
    '',
  );
  assert.equal(stripBridge(gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')), gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  // 2. egdesk-real-engine-check.mjs
  const stripCheck = s => s.replace(/\n           'EGDESK_FOCUS_VIEW_QUIET_CHROME',[^\n]*/, '');
  assert.equal(stripCheck(gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')), gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  // 3. EGDeskSurfaceState.sys.mjs
  const stripState = s => s.replace(/\n\n\/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME-BEGIN[\s\S]*?\n\/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME-END/, '');
  assert.equal(stripState(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')), gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs'));

  // 4. eg-desk-surface.uc.css
  const stripCss = s => s.replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_FOCUS_VIEW_QUIET_CHROME \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME \*\//, '');
  assert.equal(stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  // 5. eg-desk-surface.uc.js
  const stripJs = s => s
    .replace(/\n  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END/, '')
    .replace(/\n    if \(typeof focusViewQuietChromeSyncResourceGadget === 'function'\) focusViewQuietChromeSyncResourceGadget\(\{ gadget, focusedBrowserToolbar, fullscreenCard \}\);[^\n]*/, '')
    .replace(/\n      if \(typeof focusViewQuietChromeOnResourceSnapshot === 'function'\) focusViewQuietChromeOnResourceSnapshot\(gadget, snapshot\);[^\n]*/, '')
    .replace(/\n        if \(typeof syncFocusViewQuietChromeActive === 'function'\) syncFocusViewQuietChromeActive\(\);[^\n]*/, '')
    .replace(/\n          \.\.\.\(typeof bridgeFocusViewQuietChromeField === 'function' \? bridgeFocusViewQuietChromeField\(bridgeState\) : \{\}\),[^\n]*/g, '')
    .replace(/\n      if \(typeof focusViewQuietChromeResolveBoardLabels === 'function'\) focusViewQuietChromeResolveBoardLabels\(\{ entries, clusterButtons, layer, zoom \}\);[^\n]*/, '')
    .replace(/\n      if \(typeof focusViewQuietChromeOnZoomApply === 'function'\) focusViewQuietChromeOnZoomApply\(state\.zoom\);[^\n]*/, '')
    .replace(/\n      if \(typeof focusViewQuietChromeBeforeZoomInputClose === 'function'\) focusViewQuietChromeBeforeZoomInputClose\(zoomValue, \{ restoreFocus \}\);[^\n]*/, '')
    .replace(/\n    if \(typeof focusViewQuietChromeAllowKeyTooltip === 'function' && !focusViewQuietChromeAllowKeyTooltip\(target\)\) \{ hideKeyboardTooltip\(\); return; \}[^\n]*/, '');
  assert.equal(stripJs(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  // 6. Runtime off-path comparison: flag OFF in CANDIDATE produces zero mutations
  const candRt = createRuntime({ virtualOn: true, source: gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js') });
  assert.deepEqual(candRt.api.bridgeFocusViewQuietChromeField({ capabilities: {} }), {});
  assert.deepEqual(candRt.root.writes, []);
  assert.equal(candRt.api.focusViewQuietChromeOn(), false);
  assert.equal(candRt.api.focusViewQuietChromeSyncResourceGadget({ gadget: candRt.resourceGadget, focusedBrowserToolbar: candRt.browserToolbar }), false);
  assert.equal(candRt.api.focusViewQuietChromeAllowKeyTooltip(candRt.zoomValueBtn), true);
  assert.equal(candRt.api.focusViewQuietChromeBeforeZoomInputClose(candRt.zoomValueBtn, { restoreFocus: true }), false);
  assert.equal(candRt.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: candRt.layer, zoom: 0.35 }), false);
});
