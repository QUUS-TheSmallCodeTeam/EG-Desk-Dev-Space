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
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'c6606899867c2265aa79616a722fe8ce980decf6';
const CANDIDATE_COMMIT = 'd8e117f14a0b653f4af536ce7a0bb950bec45bec';
const QA_FIX_BASE_COMMIT = 'e1debd10e26f10ac55fd3e29f482bf7a728a3bd6';
const QA_FIX_CANDIDATE_COMMIT = '519fabfa1a80191747be23c6d957b0f0389c16fa';
const X12_BASE_COMMIT = '1c71cc5d8ef23b52d690443e2466c120d4b6ceaf';
const X12_IMPL_COMMIT = '47398a982919baaf22cf56c3f3f7fd2ca8d8dea2';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
const bridgeSrc = readApp('helper/codex-bridge-server.mjs');

function gitShow(ref, appRel) {
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${appRel}`], {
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

test('W14-qa-fix pure: macOS cached memory basis total-minus-os-free does not false-positive at 99%, while real pressure, cache-excluded 99%, CPU, disk, network, and explicit errors still alert', () => {
  // Real macOS snapshot: file cache included routinely reports 95-99% under normal load
  for (const pct of [90, 95, 98, 99, 100]) {
    const res = SurfaceState.classifyResourceGadgetAlert({
      cpu: { status: 'ok', percent: 22, basis: 'all-logical-cores' },
      memory: { status: 'ok', usedBytes: 33999000000, totalBytes: 34359738368, percent: pct, basis: 'total-minus-os-free' },
      disk: { status: 'ok', percent: 64, basis: 'volume-blocks-minus-free-blocks' },
      network: { status: 'ok' },
    });
    assert.equal(res.alert, false, `total-minus-os-free ${pct}% must stay normal`);
    assert.equal(res.severity, 'normal');
    assert.deepEqual(res.reasons, []);
  }
  // Normal pressure or ample availablePercent stays non-alerting
  assert.equal(SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', pressure: 'normal', availablePercent: 35 },
  }).alert, false);

  // Real memory pressure indicators keep P7 alerts active even with total-minus-os-free
  const pressureWarn = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', pressure: 'warn' },
  });
  assert.equal(pressureWarn.alert, true);
  assert.equal(pressureWarn.severity, 'warning');

  const pressureCrit = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', pressure: 'critical' },
  });
  assert.equal(pressureCrit.alert, true);
  assert.equal(pressureCrit.severity, 'critical');

  // Cache-excluded numeric indicators (activePercent / availablePercent / availableBytes) keep P7 alerts active
  const activeWarn = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', activePercent: 92 },
  });
  assert.equal(activeWarn.alert, true);
  assert.equal(activeWarn.severity, 'warning');

  const activeCrit = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', activePercent: 99 },
  });
  assert.equal(activeCrit.alert, true);
  assert.equal(activeCrit.severity, 'critical');

  const availWarn = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', availablePercent: 8 },
  });
  assert.equal(availWarn.alert, true);
  assert.equal(availWarn.severity, 'warning');

  const availCrit = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', availablePercent: 1 },
  });
  assert.equal(availCrit.alert, true);
  assert.equal(availCrit.severity, 'critical');

  const availBytesCrit = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', availableBytes: 100, totalBytes: 10000 },
  });
  assert.equal(availBytesCrit.alert, true);
  assert.equal(availBytesCrit.severity, 'critical');

  // Non-cached basis (or omitted basis) preserves percent threshold P7 alerts
  const nonCachedCrit = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'active-only' },
  });
  assert.equal(nonCachedCrit.alert, true);
  assert.equal(nonCachedCrit.severity, 'critical');

  // Explicit memory status/error and CPU/disk/network alerts stay active alongside total-minus-os-free 99%
  assert.equal(SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'critical', percent: 99, basis: 'total-minus-os-free' },
  }).severity, 'critical');
  assert.equal(SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'warning', percent: 99, basis: 'total-minus-os-free' },
  }).severity, 'warning');
  assert.equal(SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'error', basis: 'total-minus-os-free' },
  }).severity, 'error');

  const cpuOverloadWithMacMem = SurfaceState.classifyResourceGadgetAlert({
    cpu: { status: 'ok', percent: 95 },
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free' },
  });
  assert.equal(cpuOverloadWithMacMem.alert, true);
  assert.equal(cpuOverloadWithMacMem.severity, 'warning');

  const diskFullWithMacMem = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free' },
    disk: { status: 'ok', percent: 97 },
  });
  assert.equal(diskFullWithMacMem.alert, true);
  assert.equal(diskFullWithMacMem.severity, 'warning');

  const netErrWithMacMem = SurfaceState.classifyResourceGadgetAlert({
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free' },
    network: { status: 'error' },
  });
  assert.equal(netErrWithMacMem.alert, true);
  assert.equal(netErrWithMacMem.severity, 'error');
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

test('W14-qa-fix runtime: focus view keeps resource gadget hidden on macOS total-minus-os-free 99%, and reveals on real pressure, cache-excluded 99%, or CPU overload', () => {
  const rt = createRuntime({ virtualOn: true });
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

  rt.state.cardFullscreen = { cardId: 'card-browser-1', mode: 'focus' };
  rt.root.classList.add('egd-card-focus-active');
  rt.root.classList.add('egd-browser-fullscreen-active');
  rt.browserCard.classList.add('egd-card-fullscreen');
  rt.browserToolbar.insertBefore(rt.resourceGadget, rt.duplicateBtn);

  // macOS cached 99% snapshot arrives in focus view -> gadget stays hidden and parked in railRight
  const macNormal = rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, {
    cpu: { status: 'ok', percent: 24 },
    memory: { status: 'ok', usedBytes: 33999000000, totalBytes: 34359738368, percent: 99, basis: 'total-minus-os-free' },
    disk: { status: 'ok', percent: 61 },
  });
  assert.equal(macNormal.alert, false);
  rt.api.focusViewQuietChromeSyncResourceGadget({ gadget: rt.resourceGadget, focusedBrowserToolbar: rt.browserToolbar });
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, undefined);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, 'true');
  assert.equal(rt.resourceGadget.parentElement, rt.railRight);

  // Real memory pressure -> P7 surfaces gadget in browser toolbar
  const pressureHit = rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, {
    cpu: { status: 'ok', percent: 24 },
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', pressure: 'critical' },
  });
  assert.equal(pressureHit.alert, true);
  assert.equal(pressureHit.severity, 'critical');
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, 'true');
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, undefined);
  assert.equal(rt.resourceGadget.parentElement, rt.browserToolbar);

  // Pressure clears back to cached 99% -> immediately hides again
  const macBack = rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, {
    cpu: { status: 'ok', percent: 20 },
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free' },
  });
  assert.equal(macBack.alert, false);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, undefined);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, 'true');
  assert.equal(rt.resourceGadget.parentElement, rt.railRight);

  // Cache-excluded 99% activePercent -> P7 surfaces gadget
  const activeHit = rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, {
    cpu: { status: 'ok', percent: 20 },
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free', activePercent: 99 },
  });
  assert.equal(activeHit.alert, true);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, 'true');
  assert.equal(rt.resourceGadget.parentElement, rt.browserToolbar);

  // CPU overload while macOS memory stays cached 99% -> P7 stays surfaced
  const cpuHit = rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, {
    cpu: { status: 'ok', percent: 96 },
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free' },
  });
  assert.equal(cpuHit.alert, true);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, 'true');
  assert.equal(rt.resourceGadget.parentElement, rt.browserToolbar);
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
  assert.match(bridgeSrc, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_FOCUS_VIEW_QUIET_CHROME\) \? \{ focusViewQuietChrome: true \} : \{\}\),/);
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

  // W14-qa-fix: offset board label pill bounds width cleanly with fit-content and token-backed max-width
  const rootRule = rules.find(r => r.selectors.includes(':root.egd-focus-view-quiet-chrome') && r.media.length === 0);
  const rootDecls = Object.fromEntries(rootRule?.declarations || []);
  assert.match(rootDecls['--egd-focus-quiet-label-min-w'] || '', /^\d+px$/);
  assert.match(rootDecls['--egd-focus-quiet-label-max-w'] || '', /^\d+px$/);

  const farOffsetSel = ':root.egd-focus-view-quiet-chrome[data-egd-focus-quiet-chrome="on"] #egd-canvas-layer[data-egd-board-label="far"] .egd-board-region-head[data-egd-focus-quiet-label-offset="true"]';
  const farOffsetRule = rules.find(r => r.selectors.includes(farOffsetSel) && r.media.length === 0);
  assert.ok(farOffsetRule, 'far offset board label rule must exist');
  const farDecls = Object.fromEntries(farOffsetRule.declarations);
  assert.equal(farDecls.right, 'auto');
  assert.equal(farDecls.width, 'fit-content');
  assert.match(farDecls['max-width'] || '', /var\(--egd-focus-quiet-label-min-w\)/);
  assert.match(farDecls['max-width'] || '', /var\(--egd-board-label-scale,\s*1\)/);
  assert.match(farDecls['max-width'] || '', /var\(--egd-focus-quiet-label-max-w\)/);

  const nearOffsetSel = ':root.egd-focus-view-quiet-chrome[data-egd-focus-quiet-chrome="on"] #egd-canvas-layer:not([data-egd-board-label="far"]) .egd-board-region-head[data-egd-focus-quiet-label-offset="true"]';
  const nearOffsetRule = rules.find(r => r.selectors.includes(nearOffsetSel) && r.media.length === 0);
  assert.ok(nearOffsetRule, 'near offset board label rule must exist');
  const nearDecls = Object.fromEntries(nearOffsetRule.declarations);
  assert.equal(nearDecls.right, 'auto');
  assert.equal(nearDecls.width, 'fit-content');
  assert.match(nearDecls['max-width'] || '', /var\(--egd-focus-quiet-label-max-w\)/);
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

test('W14-qa-fix off-path byte-identity (git show B e1debd10 vs pinned implementation commit): all bytes outside EGDESK_FOCUS_VIEW_QUIET_CHROME and off-path runtime match B byte-for-byte', (t) => {
  if (/^0+$/.test(QA_FIX_CANDIDATE_COMMIT)) return t.skip('QA_FIX_CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(QA_FIX_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(QA_FIX_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    return t.skip(`git show unavailable (${isGitGuardError(err) ? 'EGUARD' : (err?.code || 'skipped')}): ${QA_FIX_BASE_COMMIT} / ${QA_FIX_CANDIDATE_COMMIT}`);
  }

  let changedFiles;
  try {
    changedFiles = execFileSync('git', ['diff', '--name-only', QA_FIX_BASE_COMMIT, QA_FIX_CANDIDATE_COMMIT], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n').filter(Boolean);
  } catch (err) {
    return t.skip(`git diff unavailable (${isGitGuardError(err) ? 'EGUARD' : (err?.code || 'skipped')})`);
  }

  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  // 1. EGDeskSurfaceState.sys.mjs: bytes outside EGDESK_FOCUS_VIEW_QUIET_CHROME block match B byte-for-byte
  const stripState = s => s.replace(/\n\n\/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME-BEGIN[\s\S]*?\n\/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME-END/, '');
  assert.equal(stripState(gitShow(QA_FIX_CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')), stripState(gitShow(QA_FIX_BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')));

  // 2. eg-desk-surface.uc.css: bytes outside EGDESK_FOCUS_VIEW_QUIET_CHROME block match B byte-for-byte
  const stripCss = s => s.replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_FOCUS_VIEW_QUIET_CHROME \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME \*\//, '');
  assert.equal(stripCss(gitShow(QA_FIX_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')), stripCss(gitShow(QA_FIX_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')));

  // 3. Unchanged production files match B directly (no new flag, no JS edits)
  for (const rel of ['overlay/JS/eg-desk-surface.uc.js', 'helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs']) {
    assert.equal(gitShow(QA_FIX_CANDIDATE_COMMIT, rel), gitShow(QA_FIX_BASE_COMMIT, rel), `${rel} matches B byte-for-byte`);
  }

  // 4. Runtime off-path comparison: flag OFF in QA_FIX_CANDIDATE_COMMIT produces zero mutations
  const candRt = createRuntime({ virtualOn: true, source: gitShow(QA_FIX_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js') });
  assert.deepEqual(candRt.api.bridgeFocusViewQuietChromeField({ capabilities: {} }), {});
  assert.deepEqual(candRt.root.writes, []);
  assert.equal(candRt.api.focusViewQuietChromeOn(), false);
  assert.equal(candRt.api.focusViewQuietChromeOnResourceSnapshot(candRt.resourceGadget, {
    cpu: { status: 'ok', percent: 99 },
    memory: { status: 'ok', percent: 99, basis: 'total-minus-os-free' },
  }), null);
  assert.equal(candRt.resourceGadget.dataset.egdResourceAlert, undefined);
});

// ============================================================================
// E. x-12 regressions (#1 dock-adjacent runaway, #2 top < padY, #3 Fit settle)
//    + W14 off-path byte-identity against pinned 2b6a0460
// ============================================================================

test('x-12 #1 & #2 regression: dock-adjacent 20% board label stays bounded and top-rail-adjacent 20%/35%/Fit labels never escape above top < padY', () => {
  const vp = { width: 1280, height: 720 };
  const pad = SurfaceState.FOCUS_QUIET_BOARD_LABEL_DEFAULTS.gap;
  const dock = { id: 'egd-dock', x: 468, y: 662, width: 344, height: 46 };
  const topRail = { id: 'egd-desk-rail', x: 0, y: 0, width: 1280, height: 52 };

  // #1: Real 20% dock-adjacent framing (#egd-board-17 directly above #egd-dock, surrounded by terminal/ontology/member cards)
  // Pre-fix 2b6a0460 pushes label leftward to x ~ 406.8 (dx = -340px..-396.8px).
  const board17 = {
    id: 'egd-board-17',
    rect: { x: 747.8, y: 491.5, width: 140.4, height: 30 },
    region: { x: 746.8, y: 520.5, width: 201.6, height: 133.4 },
  };
  const dockObstacles = [
    { id: 'card-above-band', x: 640, y: 200, width: 420, height: 215 },
    { id: 'card-term', x: 720, y: 410, width: 220, height: 112 },
    { id: 'card-onto', x: 948, y: 460, width: 240, height: 220 },
    { id: 'card-in1', x: 752, y: 528, width: 92, height: 116 },
    { id: 'card-in2', x: 850, y: 528, width: 92, height: 116 },
    { id: 'card-left', x: 560, y: 460, width: 185, height: 195 },
    dock,
  ];
  const [placed17] = SurfaceState.resolveFocusQuietBoardLabelPlacements([board17], dockObstacles, { viewport: vp });
  assert.ok(placed17.x >= pad && placed17.x + placed17.width <= vp.width - pad, `board17 stays inside viewport X (got ${placed17.x.toFixed(1)}..${(placed17.x + placed17.width).toFixed(1)})`);
  assert.ok(placed17.y >= pad && placed17.y + placed17.height <= vp.height - pad, `board17 stays inside viewport Y (got ${placed17.y.toFixed(1)}..${(placed17.y + placed17.height).toFixed(1)})`);
  assert.ok(Math.abs(placed17.dx) <= 120, `board17 horizontal shift stays bounded near board without -340px runaway (got dx=${placed17.dx.toFixed(1)})`);
  assert.equal(SurfaceState.landmarkRectOverlapPx(placed17, dock).area, 0, 'board17 label does not overlap bottom dock');

  // #1b: When dense surrounding obstacles leave no 0px-overlap spot inside bounds, preserve valid bounded W6 existingPlacement
  const denseWall = [
    { id: 'wall-top', x: 640, y: 380, width: 420, height: 142 },
    { id: 'wall-mid', x: 640, y: 522, width: 420, height: 134 },
    { id: 'wall-bot', x: 640, y: 656, width: 420, height: 64 },
    dock,
  ];
  const w6Bounded = { x: 747.8, y: 659.9, width: 140.4, height: 30 };
  const [keptW6] = SurfaceState.resolveFocusQuietBoardLabelPlacements(
    [{ ...board17, existingPlacement: w6Bounded }],
    denseWall,
    { viewport: vp },
  );
  assert.ok(Math.abs(keptW6.dx) <= 120, `dense fallback stays anchored near board (dx=${keptW6.dx.toFixed(1)})`);
  assert.ok(keptW6.x >= pad && keptW6.x + keptW6.width <= vp.width - pad, 'dense fallback stays inside viewport X');
  assert.ok(keptW6.y >= pad && keptW6.y + keptW6.height <= vp.height - pad, 'dense fallback stays inside viewport Y');

  // #2: Real 20%, 35%, and Fit 23% top-rail-adjacent framing (#egd-board-14 near #egd-desk-rail y=0..52)
  // Pre-fix 2b6a0460 pushes label to y = -40px (above viewport top).
  const topScenarios = [
    { name: '20%', rect: { x: 551, y: -7, width: 224.4, height: 30 }, region: { x: 550, y: 22, width: 331.2, height: 117.2 } },
    { name: '35%', rect: { x: 484.8, y: -15.2, width: 224.4, height: 30 }, region: { x: 484, y: 13.8, width: 579.4, height: 205 } },
    { name: 'fit-23%', rect: { x: 494.5, y: 41.1, width: 224.4, height: 30 }, region: { x: 493.5, y: 70.1, width: 382.8, height: 135.5 } },
  ];
  for (const sc of topScenarios) {
    const boardMembers = [
      { id: `${sc.name}-m1`, x: sc.region.x, y: sc.region.y + 4, width: sc.region.width, height: sc.region.height - 8 },
    ];
    const [placed14] = SurfaceState.resolveFocusQuietBoardLabelPlacements(
      [{ id: `egd-board-14-${sc.name}`, rect: sc.rect, region: sc.region }],
      [topRail, ...boardMembers],
      { viewport: vp },
    );
    assert.ok(placed14.y >= pad, `${sc.name}: label top must stay >= padY (${pad}), got ${placed14.y.toFixed(1)}`);
    assert.ok(placed14.y + placed14.height <= vp.height - pad, `${sc.name}: label bottom inside viewport`);
    assert.equal(SurfaceState.landmarkRectOverlapPx(placed14, topRail).area, 0, `${sc.name}: 0px overlap with top rail`);
  }

  // Review minor #3: invalid/zero/negative viewport objects must not bypass the top-guard
  for (const badVp of [{}, { width: 0, height: 0 }, { width: -10, height: 720 }, { width: 1280, height: -5 }, { width: NaN, height: 720 }]) {
    const [guarded] = SurfaceState.resolveFocusQuietBoardLabelPlacements(
      [{ id: 'egd-board-14-badvp', rect: { x: 494.5, y: 41.1, width: 224.4, height: 30 }, region: { x: 493.5, y: 70.1, width: 382.8, height: 135.5 } }],
      [topRail, { id: 'badvp-m1', x: 493.5, y: 74.1, width: 382.8, height: 127.5 }],
      { viewport: badVp },
    );
    assert.ok(guarded.y >= pad, `invalid viewport ${JSON.stringify(badVp)} still enforces y >= ${pad}, got ${guarded.y.toFixed(1)}`);
  }

  // Runtime DOM check: focusViewQuietChromeResolveBoardLabels passes viewport and keeps both boards in-viewport & bounded
  const rt = createRuntime({ virtualOn: true });
  rt.win.innerWidth = 1280;
  rt.win.innerHeight = 720;
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });
  const dockEl = makeNode('div', { id: 'egd-dock' }).setRect({ left: 468, top: 662, width: 344, height: 46 });
  rt.root.appendChild(dockEl);
  for (const o of dockObstacles.filter(x => x.id !== 'egd-dock')) {
    rt.layer.appendChild(makeNode('div', { id: o.id, class: 'egd-canvas-card' }).setRect({ left: o.x, top: o.y, width: o.width, height: o.height }));
  }
  const head17 = makeNode('div', { class: 'egd-board-region-head' }, makeNode('span', { class: 'egd-board-region-title', textContent: '물류 Board' }))
    .setRect({ left: 747.8, top: 491.5, width: 140.4, height: 30 });
  const reg17 = makeNode('section', { id: 'egd-board-17', class: 'egd-board-region' }, head17)
    .setRect({ left: 746.8, top: 520.5, width: 201.6, height: 133.4 });
  const head14 = makeNode('div', { class: 'egd-board-region-head' }, makeNode('span', { class: 'egd-board-region-title', textContent: 'EG-Desk Agenda' }))
    .setRect({ left: 494.5, top: 41.1, width: 224.4, height: 30 });
  const reg14 = makeNode('section', { id: 'egd-board-14', class: 'egd-board-region' }, head14)
    .setRect({ left: 493.5, top: 70.1, width: 382.8, height: 135.5 });
  rt.layer.appendChild(reg17);
  rt.layer.appendChild(reg14);

  const ok = rt.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: rt.layer, zoom: 0.2 });
  assert.equal(ok, true);
  const dx17 = parseFloat(head17.style.getPropertyValue('--egd-focus-quiet-label-tx') || '0') * 0.2;
  const dy14 = parseFloat(head14.style.getPropertyValue('--egd-focus-quiet-label-ty') || '0') * 0.2;
  assert.ok(Math.abs(dx17) <= 120, `runtime #1 board17 dx stays bounded (got ${dx17.toFixed(1)}px)`);
  assert.ok(41.1 + dy14 >= pad, `runtime #2 board14 top stays >= padY (got ${(41.1 + dy14).toFixed(1)}px)`);

  // Review minor #4: clearing W6 head on Board A in pass 1 must also clear input[i].existingPlacement
  // so that Board B triggering needsRemeasure in pass 2 cannot misjudge a stale W6 placement on Board A.
  const rt2 = createRuntime({ virtualOn: true });
  rt2.win.innerWidth = 1280;
  rt2.win.innerHeight = 720;
  rt2.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });
  rt2.layer.appendChild(makeNode('div', { id: 'card-a-block', class: 'egd-canvas-card' }).setRect({ left: 190, top: 200, width: 240, height: 80 }));
  rt2.layer.appendChild(makeNode('div', { id: 'card-b-block', class: 'egd-canvas-card' }).setRect({ left: 680, top: 200, width: 260, height: 80 }));
  // Board A starts with a stale W6 offset overlapping card-a-block; pass 1 clears W6 and shifts Board A via W14.
  const headA = makeNode('div', { class: 'egd-board-region-head' }, makeNode('span', { class: 'egd-board-region-title', textContent: 'Board A' }))
    .setRect({ left: 200, top: 210, width: 150, height: 28 });
  headA.dataset.egdLandmarkLabelOffset = 'true';
  headA._egdLandmarkLabelOffset = { tx: 0, ty: 0 };
  const regA = makeNode('section', { id: 'egd-board-a', class: 'egd-board-region' }, headA)
    .setRect({ left: 200, top: 240, width: 220, height: 120 });
  // Board B shrinks width when W14 offset is applied on pass 1, forcing pass 2 remeasure.
  const headB = makeNode('div', { class: 'egd-board-region-head' }, makeNode('span', { class: 'egd-board-region-title', textContent: 'Board B Long Name' }));
  let headBShrunk = false;
  headB.getBoundingClientRect = () => {
    const w = headB.dataset.egdFocusQuietLabelOffset === 'true' ? 140 : 240;
    if (w === 140) headBShrunk = true;
    return { left: 700, top: 210, width: w, height: 28, right: 700 + w, bottom: 238 };
  };
  const regB = makeNode('section', { id: 'egd-board-b', class: 'egd-board-region' }, headB)
    .setRect({ left: 700, top: 240, width: 220, height: 120 });
  rt2.layer.appendChild(regA);
  rt2.layer.appendChild(regB);
  const ok2 = rt2.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: rt2.layer, zoom: 0.25 });
  assert.equal(ok2, true);
  assert.equal(headBShrunk, true, 'Board B triggered pass 2 remeasure');
  assert.equal(headA.dataset.egdLandmarkLabelOffset, undefined, 'Board A stale W6 offset remains cleared after pass 2');
  assert.equal(headA.dataset.egdFocusQuietLabelOffset, 'true', 'Board A retains W14 placement across pass 2 remeasure');
});

test('x-12 #3 regression: 100% -> Fit 23% under PERF_CAMERA_BATCH completes semantic level transition and board label avoidance on stalled/throttled/hidden rAF', () => {
  const section = (src, start, end) => {
    const a = src.indexOf(start);
    const b = src.indexOf(end, a + start.length);
    assert.ok(a >= 0 && b > a, `missing section ${start}`);
    return src.slice(a, b);
  };
  const camBatchBlock = section(jsSrc, '  // EGD-DESIGN-V9-CAMERABATCH-JS-BEGIN', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END');
  const animateBlock = section(jsSrc, '    function apply() {\n      ', '    const scheduleAnimate =');

  const runFitScenario = (mode) => {
    const rafs = new Map();
    const timers = new Map();
    const winListeners = new Map();
    let seq = 0;
    let nowMs = 0;
    let semanticRenderCalls = 0;
    let boardAvoidCalls = 0;
    const cards = Array.from({ length: 4 }, (_, i) => ({
      id: `card-${i}`,
      level: 'detail',
    }));
    const state = {
      pan: { x: 830, y: 2416 },
      panTarget: { x: 715.44, y: 832.96 },
      zoom: 1,
      zoomTarget: 0.23116,
      surface: {},
      agenda: {},
      codex: {},
      cardFullscreen: null,
      renderSemanticProjections: () => {
        if (api.isBatchMoving()) return;
        semanticRenderCalls += 1;
        for (const c of cards) {
          c.level = state.zoom <= 0.35 ? 'marker' : 'detail';
        }
        if (SurfaceState.boardRegionLabelScale(state.zoom).far) boardAvoidCalls += 1;
      },
    };
    const style = { setProperty() {} };
    const layer = { style, dataset: {} };
    const viewport = { style, classList: { contains: () => false, add() {}, remove() {} } };
    const doc = { hidden: false, getElementById: () => null };
    const win = {
      innerWidth: 1280,
      innerHeight: 720,
      requestAnimationFrame: fn => { const id = ++seq; rafs.set(id, fn); return id; },
      cancelAnimationFrame: id => { rafs.delete(id); },
      setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, ms }); return id; },
      clearTimeout: id => { timers.delete(id); },
      addEventListener: (t, fn) => {
        if (!winListeners.has(t)) winListeners.set(t, new Set());
        winListeners.get(t).add(fn);
      },
      removeEventListener: (t, fn) => { winListeners.get(t)?.delete(fn); },
      dispatchEvent: ev => {
        for (const fn of [...(winListeners.get(ev.type) || [])]) {
          winListeners.get(ev.type)?.delete(fn);
          fn(ev);
        }
      },
    };
    const api = Function(
      'state', 'layer', 'viewport', 'document', 'window', 'SurfaceState', 'zoomValue',
      'syncReturnButton', 'scheduleEdgeDots', 'syncCardFullscreenLayout', 'refreshDeskMinimap',
      'scheduleViewportBoardSync', 'PAN_SMOOTHING', 'ZOOM_SMOOTHING', 'performance',
      'edgeDotsFrame', 'renderEdgeDots',
      `${camBatchBlock}\n${animateBlock}\nreturn { animateToTargets, apply, bridgeCameraBatchField, isBatchMoving: () => cameraBatchMoving };`,
    )(
      state, layer, viewport, doc, win, SurfaceState, { textContent: '' },
      () => {}, () => {}, () => {}, () => {}, () => {}, 0.24, 0.22, { now: () => nowMs },
      0, () => {},
    );
    api.bridgeCameraBatchField({ capabilities: { perfCameraBatch: true } });
    assert.equal(winListeners.get('unload')?.size || 0, 1, `${mode}: unload listener registered when cameraBatchEnabled`);

    if (mode === 'unload') {
      win.requestAnimationFrame(api.animateToTargets);
      for (let i = 0; i < 6; i += 1) {
        nowMs += 16.67;
        for (const [id, fn] of [...rafs]) if (rafs.delete(id)) fn();
      }
      assert.equal(api.isBatchMoving(), true, 'unload: moving before unload');
      assert.equal(timers.size, 1, 'unload: 140ms watchdog timer active before unload');
      win.dispatchEvent({ type: 'unload' });
      assert.equal(api.isBatchMoving(), false, 'unload: cameraBatchMoving cleared on unload');
      assert.equal(timers.size, 0, 'unload: watchdog timer cleared on unload (no timer leak)');
      assert.equal(winListeners.get('unload')?.size || 0, 0, 'unload: listener removed after unload');
      // Re-enable then disable cleanly removes listener
      api.bridgeCameraBatchField({ capabilities: { perfCameraBatch: true } });
      assert.equal(winListeners.get('unload')?.size || 0, 1);
      api.bridgeCameraBatchField({ capabilities: {} });
      assert.equal(winListeners.get('unload')?.size || 0, 0, 'disabling perfCameraBatch removes unload listener');
      return;
    }

    if (mode === 'throttled-sustained') {
      // Blocking #2: drive 15 normal frames (still far from target), then 6 consecutive slow 100ms frames.
      // Must NOT ping-pong cameraBatchMoving true/false/true or repeatedly run renderSemanticProjections().
      win.requestAnimationFrame(api.animateToTargets);
      for (let i = 0; i < 15; i += 1) {
        nowMs += 16.67;
        for (const [id, fn] of [...rafs]) if (rafs.delete(id)) fn();
      }
      const movingTrace = [];
      for (let slow = 0; slow < 6; slow += 1) {
        nowMs += 100;
        for (const [id, fn] of [...rafs]) if (rafs.delete(id)) fn();
        movingTrace.push(api.isBatchMoving());
      }
      // Transitions from true -> false must happen at most once (zero false -> true bounce)
      let bounces = 0;
      for (let i = 1; i < movingTrace.length; i += 1) {
        if (!movingTrace[i - 1] && movingTrace[i]) bounces += 1;
      }
      assert.equal(bounces, 0, `no moving ping-pong oscillation across 6 consecutive slow frames (trace=${JSON.stringify(movingTrace)})`);
      assert.equal(api.isBatchMoving(), false, 'throttled-sustained: settled after entering near-target slow frames');
      assert.equal(rafs.size, 0, 'throttled-sustained: no dangling rAF after snap settle');
      assert.equal(semanticRenderCalls, 1, 'throttled-sustained: renderSemanticProjections runs exactly once on snap settle');
      assert.equal(boardAvoidCalls, 1, 'throttled-sustained: board label avoidance runs once');
      assert.equal(state.zoom, state.zoomTarget, 'throttled-sustained: zoom snapped to exact target');
      assert.deepEqual(state.pan, state.panTarget, 'throttled-sustained: pan snapped to exact target');
      assert.equal(cards.every(c => c.level === 'marker'), true, 'throttled-sustained: cards transitioned to marker');
      return;
    }

    // Drive 20 normal 60fps glide frames so zoom visually reaches ~23% while pan tail is still > 0.25px
    win.requestAnimationFrame(api.animateToTargets);
    for (let i = 0; i < 20; i += 1) {
      nowMs += 16.67;
      for (const [id, fn] of [...rafs]) if (rafs.delete(id)) fn();
    }
    assert.ok(state.zoom < 0.25, `zoom visually reached ~23% (got ${state.zoom.toFixed(4)})`);
    assert.equal(api.isBatchMoving(), true, 'batch moving during normal 60fps glide');
    assert.equal(cards.every(c => c.level === 'detail'), true, 'cards stayed detail while gliding');

    if (mode === 'stall') {
      // Simulate rAF pausing while visually at 23%: settle watchdog timer must exist and settle everything cleanly
      assert.ok(timers.size >= 1, 'stall settle watchdog timer must be scheduled while cameraBatchMoving');
      for (const [id, t] of [...timers]) {
        timers.delete(id);
        t.fn();
      }
    } else if (mode === 'throttled') {
      // Simulate 4 consecutive slow 100ms frames at near-target: snaps on first slow frame, stops rAF, no ping-pong
      const trace = [];
      for (let s = 0; s < 4; s += 1) {
        nowMs += 100;
        for (const [id, fn] of [...rafs]) if (rafs.delete(id)) fn();
        trace.push(api.isBatchMoving());
      }
      assert.deepEqual(trace, [false, false, false, false], 'throttled: stays settled without ping-pong');
      assert.equal(semanticRenderCalls, 1, 'throttled: single exact settle render');
      assert.equal(rafs.size, 0, 'throttled: stops scheduling rAF once snapped');
    } else if (mode === 'hidden') {
      // Simulate window becoming occluded (document.hidden = true) mid-glide
      doc.hidden = true;
      nowMs += 16.67;
      for (const [id, fn] of [...rafs]) if (rafs.delete(id)) fn();
    }

    assert.equal(api.isBatchMoving(), false, `${mode}: cameraBatchMoving cleared`);
    assert.ok(semanticRenderCalls >= 1, `${mode}: semantic projection render executed`);
    assert.ok(boardAvoidCalls >= 1, `${mode}: board label avoidance executed`);
    assert.equal(cards.every(c => c.level === 'marker'), true, `${mode}: cards transitioned off detail to marker`);
    if (mode === 'stall' || mode === 'throttled') {
      assert.equal(state.zoom, state.zoomTarget, `${mode}: snaps zoom to exact Fit target`);
      assert.deepEqual(state.pan, state.panTarget, `${mode}: snaps pan to exact Fit target`);
    }
  };

  runFitScenario('stall');
  runFitScenario('throttled');
  runFitScenario('throttled-sustained');
  runFitScenario('hidden');
  runFitScenario('unload');
});

test('y-U-1-fix2 QA regressions: (1) 35% real pill width avoids -345px runaway and board14 overlap, (2) Fit 23% 196.9px W8 pill clears dock by 0px, (3) 20% W8 pill never jumps 190px up onto board14', () => {
  const vp = { width: 1280, height: 720 };
  const pad = SurfaceState.FOCUS_QUIET_BOARD_LABEL_DEFAULTS.gap;
  const dock = { id: 'egd-dock', x: 468, y: 662, width: 344, height: 46 };
  const topRail = { id: 'egd-desk-rail', x: 0, y: 0, width: 1280, height: 52 };

  // --- QA Defect #1 (35% top-panned): naturalWidth=657.38 vs real DOM pill width 140.3/196.9 ---
  for (const pillW of [140.3, 196.9]) {
    const rt = createRuntime({ virtualOn: true });
    rt.win.innerWidth = 1280;
    rt.win.innerHeight = 720;
    rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

    // Card overlapping only the wide un-offset 657.38px bar (right side of board17)
    rt.layer.appendChild(makeNode('div', { id: 'card-right-of-pill', class: 'egd-canvas-card' })
      .setRect({ left: 890, top: 230, width: 280, height: 90 }));
    // Obstacle just below board14 pushing board14 label to y=234..264
    const head14 = makeNode('div', { class: 'egd-board-region-head' }, makeNode('span', { class: 'egd-board-region-title', textContent: 'EG-Desk Agenda' }))
      .setRect({ left: 340, top: -9, width: 224.4, height: 30 });
    const reg14 = makeNode('section', { id: 'egd-board-14', class: 'egd-board-region' }, head14)
      .setRect({ left: 340, top: 21, width: 579, height: 205 });
    rt.layer.appendChild(makeNode('div', { id: 'card-in-14', class: 'egd-canvas-card' })
      .setRect({ left: 344, top: 26, width: 570, height: 196 }));

    // board17 already has W14 offset active: real DOM pill width is 140.3 / 196.9, saved naturalWidth is 657.38
    const head17 = makeNode('div', { class: 'egd-board-region-head' }, makeNode('span', { class: 'egd-board-region-title', textContent: '물류 Board' }))
      .setRect({ left: 660, top: 240, width: pillW, height: 30 });
    head17.dataset.egdFocusQuietLabelOffset = 'true';
    head17._egdFocusQuietLabelOffset = {
      tx: 0,
      ty: 0,
      dx: 0,
      dy: 0,
      anchorDx: 0,
      anchorDy: -30,
      naturalWidth: 657.38,
      naturalHeight: 30,
    };
    const reg17 = makeNode('section', { id: 'egd-board-17', class: 'egd-board-region' }, head17)
      .setRect({ left: 660, top: 270, width: 353, height: 233 });
    rt.layer.appendChild(reg14);
    rt.layer.appendChild(reg17);

    assert.equal(rt.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: rt.layer, zoom: 0.35 }), true);
    assert.equal(head17.dataset.egdFocusQuietLabelOffset, 'true', `pillW=${pillW}: stays offset so 657.38px bar does not re-collide`);
    const tx17 = parseFloat(head17.style.getPropertyValue('--egd-focus-quiet-label-tx') || '0') * 0.35;
    const ty17 = parseFloat(head17.style.getPropertyValue('--egd-focus-quiet-label-ty') || '0') * 0.35;
    const rect17Placed = { x: 660 + tx17, y: 240 + ty17, width: pillW, height: 30 };
    const tx14 = parseFloat(head14.style.getPropertyValue('--egd-focus-quiet-label-tx') || '0') * 0.35;
    const ty14 = parseFloat(head14.style.getPropertyValue('--egd-focus-quiet-label-ty') || '0') * 0.35;
    const rect14Placed = { x: 340 + tx14, y: -9 + ty14, width: 224.4, height: 30 };
    assert.ok(rect17Placed.x >= 660 - 48, `pillW=${pillW}: board17 never detaches -345px left (got x=${rect17Placed.x.toFixed(1)}, dx=${tx17.toFixed(1)})`);
    assert.equal(SurfaceState.landmarkRectOverlapPx(rect17Placed, rect14Placed).area, 0, `pillW=${pillW}: 0px overlap with board14 label`);
  }

  // Also verify pure solver with wide rect (657.38px) cannot open minX to ~308-312px
  const [widePlaced] = SurfaceState.resolveFocusQuietBoardLabelPlacements(
    [{ id: 'egd-board-17-wide', rect: { x: 660, y: 240, width: 657.38, height: 30 }, region: { x: 660, y: 270, width: 353, height: 233 } }],
    [
      { id: 'above-blocker', x: 560, y: 0, width: 700, height: 235 },
      { id: 'right-blocker', x: 890, y: 230, width: 360, height: 290 },
      { id: 'in-blocker', x: 665, y: 275, width: 340, height: 220 },
      { id: 'below-blocker', x: 640, y: 505, width: 420, height: 200 },
    ],
    { viewport: vp },
  );
  assert.ok(widePlaced.x >= 660 - 48, `pure wide rect stays within 48px of board left edge (got x=${widePlaced.x.toFixed(1)}, dx=${widePlaced.dx.toFixed(1)})`);

  // --- QA Defect #2 (Fit 23% with W8 196.9px pill): 0px overlap with #egd-dock ---
  const fitBoard17 = {
    id: 'egd-board-17',
    rect: { x: 722, y: 451.4, width: 196.9, height: 30 },
    region: { x: 721, y: 481.4, width: 233, height: 154.2 },
  };
  const fitObs = [
    { id: 'card-above-band', x: 600, y: 180, width: 520, height: 195 },
    { id: 'card-term', x: 700, y: 370, width: 240, height: 112 },
    { id: 'card-in', x: 725, y: 486, width: 225, height: 145 },
    { id: 'card-left', x: 520, y: 420, width: 195, height: 215 },
    { id: 'card-onto', x: 960, y: 396, width: 260, height: 135 },
    dock,
  ];
  const [fitPlaced] = SurfaceState.resolveFocusQuietBoardLabelPlacements([fitBoard17], fitObs, { viewport: vp });
  assert.equal(SurfaceState.landmarkRectOverlapPx(fitPlaced, dock).area, 0, `Fit 23% 196.9px pill has 0px dock overlap (got x=${fitPlaced.x.toFixed(1)}, y=${fitPlaced.y.toFixed(1)})`);
  assert.ok(fitPlaced.x >= pad && fitPlaced.x + fitPlaced.width <= vp.width - pad, 'Fit 23% 196.9px pill inside viewport X');
  assert.ok(fitPlaced.y >= pad && fitPlaced.y + fitPlaced.height <= vp.height - pad, 'Fit 23% 196.9px pill inside viewport Y');
  assert.ok(Math.abs(fitPlaced.dx) <= 120, `Fit 23% 196.9px pill stays attached to board (dx=${fitPlaced.dx.toFixed(1)})`);

  // --- QA Defect #3 (20% dock-adjacent with W8 196.9px pill): no -190px upward drift onto board14 ---
  const z20Board14 = {
    id: 'egd-board-14',
    rect: { x: 554.2, y: 135.2, width: 224.4, height: 30 },
    region: { x: 553.2, y: 164.2, width: 331.2, height: 117.2 },
  };
  const z20Board17 = {
    id: 'egd-board-17',
    rect: { x: 750, y: 490, width: 196.9, height: 30 },
    region: { x: 750, y: 520, width: 201.6, height: 133.4 },
  };
  const z20ObsOpenRight = [
    topRail,
    { id: 'card-term', x: 720, y: 390, width: 230, height: 125 },
    { id: 'card-in17', x: 754, y: 525, width: 194, height: 124 },
    { id: 'card-left', x: 540, y: 450, width: 205, height: 200 },
    { id: 'card-onto', x: 956, y: 410, width: 250, height: 130 },
    dock,
  ];
  const [, z20PlacedOpen] = SurfaceState.resolveFocusQuietBoardLabelPlacements([z20Board14, z20Board17], z20ObsOpenRight, { viewport: vp });
  assert.equal(SurfaceState.landmarkRectOverlapPx(z20PlacedOpen, dock).area, 0, '20% dock-adjacent 196.9px pill clears dock');
  assert.ok(z20PlacedOpen.y >= z20Board17.rect.y - 80, `20% open-right pill does not jump 190px up (got y=${z20PlacedOpen.y.toFixed(1)})`);
  assert.equal(SurfaceState.landmarkRectOverlapPx(z20PlacedOpen, z20Board14.region).area, 0, '20% open-right pill stays clear of board14');

  // Even when below-right is ALSO blocked (forcing spiral search), vertical drift stays bounded and never lands on/above board14
  const z20ObsBlockedRight = [
    ...z20ObsOpenRight,
    { id: 'card-below-right', x: 816, y: 650, width: 320, height: 70 },
  ];
  const [, z20PlacedBlocked] = SurfaceState.resolveFocusQuietBoardLabelPlacements([z20Board14, z20Board17], z20ObsBlockedRight, { viewport: vp });
  assert.ok(z20PlacedBlocked.y >= z20Board17.rect.y - 80, `20% blocked-right pill never jumps -190px upward (got y=${z20PlacedBlocked.y.toFixed(1)}, dy=${z20PlacedBlocked.dy.toFixed(1)})`);
  const board14WithHeader = { x: z20Board14.region.x, y: z20Board14.region.y - 38, width: z20Board14.region.width, height: z20Board14.region.height + 38 };
  assert.equal(SurfaceState.landmarkRectOverlapPx(z20PlacedBlocked, board14WithHeader).area, 0, '20% blocked-right pill never lands on or right above board14');
});

test('x-12 W14 off-path byte-identity (git show 1c71cc5d vs pinned impl commit): W14-off label behavior and unflagged bytes match 1c71cc5d byte-for-byte', (t) => {
  try {
    gitShow(X12_BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
    gitShow(X12_IMPL_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  } catch (err) {
    return t.skip(`git show unavailable (${isGitGuardError(err) ? 'EGUARD' : (err?.code || 'skipped')}): ${X12_BASE_COMMIT} / ${X12_IMPL_COMMIT}`);
  }

  let changedFiles;
  try {
    changedFiles = execFileSync('git', ['diff', '--name-only', X12_BASE_COMMIT, X12_IMPL_COMMIT], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n').filter(Boolean);
  } catch (err) {
    return t.skip(`git diff unavailable (${isGitGuardError(err) ? 'EGUARD' : (err?.code || 'skipped')})`);
  }

  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  // 1. EGDeskSurfaceState.sys.mjs: every byte outside EGDESK_FOCUS_VIEW_QUIET_CHROME and default-off EGDESK_PERF_BOARD_SCALE-P1 (including W6 label placement) matches 1c71cc5d byte-for-byte
  const stripStateW14 = s => s
    .replace(/\n\n\/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME-BEGIN[\s\S]*?\n\/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME-END/, '')
    .replace(/\n\n\/\/ EGDESK_PERF_BOARD_SCALE-P1-BEGIN[\s\S]*?\n\/\/ EGDESK_PERF_BOARD_SCALE-P1-END/, '');
  assert.equal(
    stripStateW14(gitShow(X12_IMPL_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    stripStateW14(gitShow(X12_BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
  );

  // 2. eg-desk-surface.uc.js: every byte outside W14 FOCUSQUIETCHROME and PERF_CAMERA_BATCH blocks matches 1c71cc5d byte-for-byte
  const stripSurface = s => s
    .replace(/^  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN[^\n]*\n[\s\S]*?^  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END\n/gm, '')
    .replace(/^  \/\/ EGD-DESIGN-V9-CAMERABATCH-JS-BEGIN[^\n]*\n[\s\S]*?^  \/\/ EGD-DESIGN-V9-CAMERABATCH-JS-END\n/gm, '')
    .replace(/^.*\/\/ CAMERA_BATCH_BEGIN\n[\s\S]*?^.*\/\/ CAMERA_BATCH_END\n/gm, '');
  assert.equal(
    stripSurface(gitShow(X12_IMPL_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurface(gitShow(X12_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
  );

  // 3. Runtime W14 off-path: flag OFF in X12_IMPL_COMMIT produces zero mutations and skips board label resolution
  const implRt = createRuntime({ virtualOn: true, source: gitShow(X12_IMPL_COMMIT, 'overlay/JS/eg-desk-surface.uc.js') });
  assert.deepEqual(implRt.api.bridgeFocusViewQuietChromeField({ capabilities: {} }), {});
  assert.deepEqual(implRt.root.writes, []);
  assert.equal(implRt.api.focusViewQuietChromeOn(), false);
  assert.equal(implRt.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: implRt.layer, zoom: 0.2 }), false);
});
