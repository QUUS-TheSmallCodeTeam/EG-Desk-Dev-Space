// Performance fix w-perf-b: eliminate per-second duplicate dataset/attribute writes
// behind existing default-off flags W14 (EGDESK_FOCUS_VIEW_QUIET_CHROME) and
// S11 (EGDESK_PROGRESSIVE_DISCLOSURE).
// Verifies:
// 1. W14 on-path dedup (1 write on first alert, 0 on repeats, updates on change,
//    0 writes on repeated focus-hide ticks, clean reset on flag off).
// 2. S11 on-path dedup (1 write on first alert, 0 on repeats, updates on change,
//    clean reset on flag off, plus root/dock/chip/recovery attribute dedup).
// 3. Combined W14 + S11 on-path dedup on the shared div.egd-resource-gadget
//    (eliminating the 89-90 duplicate writes per 15s idle window).
// 4. Off-path byte-identity via git show comparing BASE_COMMIT vs pinned
//    CANDIDATE_COMMIT (fixed 40-char SHAs, no HEAD or branch names, EGUARD-safe).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '9bccfb4fb6212c1db91d5ac35013e6a3c0b93983';
const CANDIDATE_COMMIT = '542294cbd33cf1a4fb434af99ea195e3b3d10c0a';
const APP_PREFIX = 'apps/firefox-ui-demo/';
const SURFACE_REL = 'overlay/JS/eg-desk-surface.uc.js';

const surfaceSrc = fs.readFileSync(path.join(APP_DIR, SURFACE_REL), 'utf8').replace(/\r\n/g, '\n');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || err || '');
    if (code === 'EGUARD' || msg.includes('EGUARD')) {
      return { ok: false, guarded: true, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    }
    throw err;
  }
}

function gitShowApp(commit, appRel) {
  assert.match(commit, /^[0-9a-f]{40}$/, `commit must be a 40-char SHA, got ${commit}`);
  const res = safeGit(['show', `${commit}:${APP_PREFIX}${appRel}`]);
  return res.ok ? { ok: true, out: res.out.replace(/\r\n/g, '\n') } : res;
}

function extractBlock(src, beginMarker, endMarker) {
  const begin = src.indexOf(beginMarker);
  const end = src.indexOf(endMarker);
  assert.ok(begin > 0 && end > begin, `block ${beginMarker}..${endMarker} must exist`);
  return src.slice(begin, end);
}

function stripW14AndS11Blocks(src) {
  return src
    .replace(/\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END/, '');
}

// ---- Instrumented fake DOM (tracks every dataset set/delete and attr/class write) ----

function makeTrackedEl(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const rawDataset = Object.create(null);
  const writes = [];
  const listeners = new Map();
  let titleVal = props.title || '';
  let textVal = '';

  const dataset = new Proxy(rawDataset, {
    set(target, prop, value) {
      const str = String(value);
      writes.push(`dataset+${String(prop)}=${str}`);
      target[prop] = str;
      return true;
    },
    deleteProperty(target, prop) {
      writes.push(`dataset-${String(prop)}`);
      delete target[prop];
      return true;
    },
  });

  const matchPart = (el, part) => {
    const s = part.trim();
    if (!s) return false;
    let rest = s;
    const attrMatches = [...rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    rest = rest.replace(/\[[^\]]+\]/g, '');
    const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
    if (idMatch) {
      if (el.id !== idMatch[1]) return false;
      rest = rest.replace(`#${idMatch[1]}`, '');
    }
    const classes = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)].map(m => m[1]);
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '');
    const tagPart = rest.trim();
    if (tagPart && tagPart !== '*' && el.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
    for (const c of classes) if (!el.classList.contains(c)) return false;
    for (const [, attrName, attrVal] of attrMatches) {
      if (!el.hasAttribute(attrName)) return false;
      if (attrVal !== undefined && el.getAttribute(attrName) !== attrVal) return false;
    }
    return true;
  };

  const matchSelector = (el, sel) => {
    for (const branch of sel.split(',')) {
      const tokens = branch.trim().split(/\s+/).filter(Boolean);
      if (!tokens.length) continue;
      if (!matchPart(el, tokens[tokens.length - 1])) continue;
      let cur = el.parentNode;
      let idx = tokens.length - 2;
      while (idx >= 0 && cur) {
        if (matchPart(cur, tokens[idx])) idx -= 1;
        cur = cur.parentNode;
      }
      if (idx < 0) return true;
    }
    return false;
  };

  const node = {
    tagName: tag.toUpperCase(),
    id: props.id || '',
    hidden: Boolean(props.hidden),
    isConnected: false,
    parentNode: null,
    get parentElement() { return node.parentNode; },
    children: [],
    dataset,
    writes,
    clearWrites: () => { writes.length = 0; },
    get title() { return titleVal; },
    set title(v) {
      const next = v == null ? '' : String(v);
      writes.push(`title=${next}`);
      titleVal = next;
    },
    get textContent() { return textVal; },
    set textContent(v) {
      const next = v == null ? '' : String(v);
      writes.push(`text=${next}`);
      textVal = next;
    },
    classList: {
      contains: c => classSet.has(c),
      add: (...cs) => {
        for (const c of cs) {
          writes.push(`class+${c}`);
          classSet.add(c);
        }
      },
      remove: (...cs) => {
        for (const c of cs) {
          writes.push(`class-${c}`);
          classSet.delete(c);
        }
      },
    },
    setAttribute(k, v) {
      const str = String(v);
      writes.push(`attr+${k}=${str}`);
      attrs.set(k, str);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      writes.push(`attr-${k}`);
      attrs.delete(k);
    },
    addEventListener(t, fn) {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    removeEventListener(t, fn) {
      const list = listeners.get(t);
      if (list) listeners.set(t, list.filter(x => x !== fn));
    },
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.remove();
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.remove();
      child.parentNode = node;
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
      return child;
    },
    remove() {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
    },
    get previousElementSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx > 0 ? node.parentNode.children[idx - 1] : null;
    },
    get nextElementSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx >= 0 && idx + 1 < node.parentNode.children.length ? node.parentNode.children[idx + 1] : null;
    },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (matchSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = cur => {
        for (const ch of cur.children) {
          if (matchSelector(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
  };

  if (props.class) {
    for (const c of String(props.class).split(/\s+/).filter(Boolean)) classSet.add(c);
  }
  if (props.data && typeof props.data === 'object') {
    for (const [k, v] of Object.entries(props.data)) rawDataset[k] = String(v);
  }
  for (const [k, v] of Object.entries(props)) {
    if (['id', 'class', 'title', 'hidden', 'data', 'onclick'].includes(k) || v == null) continue;
    attrs.set(k, String(v));
  }
  for (const ch of children.flat()) {
    if (ch == null) continue;
    if (typeof ch === 'string') textVal += ch;
    else node.appendChild(ch);
  }
  writes.length = 0;
  return node;
}

function createCombinedRuntime(src = surfaceSrc, { virtualOn = true, inFocus = false } = {}) {
  const w14Block = extractBlock(
    src,
    '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN',
    '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END',
  );
  const s11Block = extractBlock(
    src,
    '  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN',
    '  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END',
  );

  const root = makeTrackedEl('html');
  const rail = makeTrackedEl('div', { id: 'egd-desk-rail' });
  const railRight = makeTrackedEl('div', { class: 'egd-rail-right' });
  const resourceGadget = makeTrackedEl('div', { class: 'egd-resource-gadget' });
  const resourceDetail = makeTrackedEl('section', { id: 'egd-resource-detail', class: 'egd-resource-detail', hidden: true });
  resourceGadget.appendChild(resourceDetail);
  railRight.appendChild(resourceGadget);
  rail.appendChild(railRight);

  const recoveryBtn = makeTrackedEl('button', { id: 'egd-recovery-open', class: 'egd-rail-icon' });
  rail.appendChild(recoveryBtn);
  const keyTooltip = makeTrackedEl('div', { id: 'egd-key-tooltip', hidden: true });
  const dockMenu = makeTrackedEl('div', { id: 'egd-dock-menu' });
  const engineChip = makeTrackedEl('span', { class: 'egd-codex-engine-chip', data: { engine: 'codex' } });

  const browserCard = makeTrackedEl('div', { id: 'card-browser-1', class: 'egd-browser-card' });
  const toolbar = makeTrackedEl('div', { class: 'egd-desk-window-toolbar' });
  const dupBtn = makeTrackedEl('button', { class: 'egd-card-duplicate' });
  toolbar.appendChild(dupBtn);
  browserCard.appendChild(toolbar);

  root.appendChild(rail);
  root.appendChild(keyTooltip);
  root.appendChild(dockMenu);
  root.appendChild(engineChip);
  root.appendChild(browserCard);

  const byId = new Map([
    ['egd-desk-rail', rail],
    ['egd-recovery-open', recoveryBtn],
    ['egd-key-tooltip', keyTooltip],
    ['egd-dock-menu', dockMenu],
    ['card-browser-1', browserCard],
  ]);

  const doc = {
    documentElement: root,
    hidden: false,
    activeElement: null,
    getElementById: id => byId.get(id) || null,
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const win = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const prefs = new Map();
  const servicesRef = () => ({
    prefs: {
      prefHasUserValue: k => prefs.has(k),
      getStringPref: (k, fb = '') => (prefs.has(k) ? prefs.get(k) : fb),
      setStringPref: (k, v) => { prefs.set(k, String(v)); },
      clearUserPref: k => { prefs.delete(k); },
    },
  });

  const state = {
    surface: { initialBrowserFocus: false, recoveryProtected: false, recoveryAcknowledged: false },
    cardFullscreen: inFocus ? { mode: 'focus', cardId: 'card-browser-1' } : null,
    codex: { engines: [{ id: 'codex', status: 'ready' }], authStatus: { isLoggedIn: true }, threads: [], connected: true },
    boards: { projections: {} },
    agenda: { hasSavedState: false },
    refreshSemanticProjections: () => {},
  };

  let lookOn = virtualOn;
  const designVirtualWatch = { isOn: () => lookOn };
  const el = (tag, props = {}, ...kids) => makeTrackedEl(tag, props, ...kids);
  const ChromeUtils = {
    importESModule: url => {
      if (url.includes('EGDeskProgressiveDisclosure')) return PD;
      throw new Error(`unexpected module: ${url}`);
    },
  };

  let latestSnapshot = null;
  resourceGadget._getSnapshot = () => latestSnapshot;

  const factory = new Function(
    'SurfaceState',
    'ChatState',
    'ChromeUtils',
    'document',
    'window',
    'state',
    'designVirtualWatch',
    'servicesRef',
    'resourceGadget',
    'el',
    'TAG',
    'console',
    `${s11Block}\n${w14Block}\nreturn {
      bridgeFocusViewQuietChromeField,
      syncFocusViewQuietChromeActive,
      focusViewQuietChromeOn,
      focusViewQuietChromeSyncResourceGadget,
      focusViewQuietChromeOnResourceSnapshot,
      focusViewQuietChromeDismissZoomTooltips,
      bridgeProgressiveDisclosureField,
      syncProgressiveDisclosureActive,
      progressiveDisclosureOn,
      progressiveDisclosureSyncResourceAlert,
      progressiveDisclosureOnResourceSnapshot,
      progressiveDisclosureApplyRoot,
      progressiveDisclosureMarkEngineChip,
      progressiveDisclosureSyncRecoveryAttention,
      progressiveDisclosureMountDockMenu,
      progressiveDisclosureSyncDockMenu,
      progressiveDisclosureModule,
    };`,
  );

  const api = factory(
    SurfaceState,
    ChatState,
    ChromeUtils,
    doc,
    win,
    state,
    designVirtualWatch,
    servicesRef,
    resourceGadget,
    el,
    '[test]',
    { warn: () => {} },
  );

  return {
    api,
    root,
    rail,
    railRight,
    resourceGadget,
    recoveryBtn,
    keyTooltip,
    dockMenu,
    engineChip,
    toolbar,
    state,
    setLookOn: v => { lookOn = Boolean(v); },
    setSnapshot: s => { latestSnapshot = s; },
  };
}

const SNAP_NORMAL = { cpu: { status: 'ok', percent: 18 }, memory: { status: 'ok', percent: 45 } };
const SNAP_WARN = { cpu: { status: 'ok', percent: 90 }, memory: { status: 'ok', percent: 50 } };
const SNAP_CRIT = { cpu: { status: 'ok', percent: 99 }, memory: { status: 'ok', percent: 50 } };

test('W14 on: repeated identical resource snapshots write dataset once then 0 times, update on change, and clear cleanly on disable', () => {
  const rt = createCombinedRuntime(surfaceSrc, { virtualOn: true, inFocus: true });
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

  // Focus view hides resource gadget when normal: repeat calls should cause 0 writes.
  rt.api.focusViewQuietChromeSyncResourceGadget({ gadget: rt.resourceGadget });
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, 'true');
  rt.resourceGadget.clearWrites();
  for (let i = 0; i < 15; i += 1) {
    rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_NORMAL);
  }
  assert.deepEqual(rt.resourceGadget.writes, [], 'repeated normal snapshots while focus-hidden produce 0 DOM writes');

  // First warning alert: writes 3 alert dataset attributes and clears focus-hidden once.
  rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, 'true');
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, 'warning');
  assert.equal(rt.resourceGadget.dataset.egdResourceAlertLabel, SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceWarningLabel);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, undefined);
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset+egdResourceAlert=true',
    'dataset+egdResourceSeverity=warning',
    `dataset+egdResourceAlertLabel=${SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceWarningLabel}`,
    'dataset-egdFocusQuietHidden',
  ]);

  // Repeat 15 identical warning snapshots: 0 writes.
  rt.resourceGadget.clearWrites();
  for (let i = 0; i < 15; i += 1) {
    rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
  }
  assert.deepEqual(rt.resourceGadget.writes, [], 'repeated identical W14 alert snapshots produce 0 DOM writes');

  // Escalate warning -> critical: only severity and label update.
  rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_CRIT);
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, 'critical');
  assert.equal(rt.resourceGadget.dataset.egdResourceAlertLabel, SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceCriticalLabel);
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset+egdResourceSeverity=critical',
    `dataset+egdResourceAlertLabel=${SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceCriticalLabel}`,
  ]);

  // Repeat critical: 0 writes.
  rt.resourceGadget.clearWrites();
  for (let i = 0; i < 5; i += 1) {
    rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_CRIT);
  }
  assert.deepEqual(rt.resourceGadget.writes, []);

  // Return to normal: removes 3 alert keys and sets focus-hidden once; repeats do 0 writes.
  rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_NORMAL);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, undefined);
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, undefined);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlertLabel, undefined);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, 'true');
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset-egdResourceAlert',
    'dataset-egdResourceSeverity',
    'dataset-egdResourceAlertLabel',
    'dataset+egdFocusQuietHidden=true',
  ]);
  rt.resourceGadget.clearWrites();
  for (let i = 0; i < 10; i += 1) {
    rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_NORMAL);
  }
  assert.deepEqual(rt.resourceGadget.writes, []);

  // Zoom tooltip dismiss dedup.
  rt.keyTooltip.clearWrites();
  rt.api.focusViewQuietChromeDismissZoomTooltips({ eventType: 'click' });
  assert.deepEqual(rt.keyTooltip.writes, ['dataset+egdZoomDismissed=true']);
  rt.keyTooltip.clearWrites();
  rt.api.focusViewQuietChromeDismissZoomTooltips({ eventType: 'click' });
  assert.deepEqual(rt.keyTooltip.writes, []);

  // Enter alert then disable W14: all attributes cleaned, subsequent calls do 0 writes.
  rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
  rt.resourceGadget.clearWrites();
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: false } });
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, undefined);
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, undefined);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlertLabel, undefined);
  assert.equal(rt.resourceGadget.dataset.egdFocusQuietHidden, undefined);
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset-egdResourceAlert',
    'dataset-egdResourceSeverity',
    'dataset-egdResourceAlertLabel',
  ]);
  rt.resourceGadget.clearWrites();
  rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
  rt.api.focusViewQuietChromeSyncResourceGadget({ gadget: rt.resourceGadget });
  assert.deepEqual(rt.resourceGadget.writes, [], 'W14 off calls produce 0 DOM writes');
});

test('S11 on: repeated identical resource snapshots and DOM syncs write once then 0 times, update on change, and clear cleanly on disable', () => {
  const rt = createCombinedRuntime(surfaceSrc, { virtualOn: true, inFocus: false });
  rt.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true } });

  // Normal snapshots when already clear: 0 writes.
  rt.resourceGadget.clearWrites();
  for (let i = 0; i < 10; i += 1) {
    rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_NORMAL);
  }
  assert.deepEqual(rt.resourceGadget.writes, []);

  // First warning alert: writes 3 dataset keys once.
  rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, 'true');
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, 'warning');
  assert.equal(rt.resourceGadget.dataset.egdPdResourceAlert, 'true');
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset+egdResourceAlert=true',
    'dataset+egdResourceSeverity=warning',
    'dataset+egdPdResourceAlert=true',
  ]);

  // Repeat 15 identical warning snapshots: 0 writes.
  rt.resourceGadget.clearWrites();
  for (let i = 0; i < 15; i += 1) {
    rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
  }
  assert.deepEqual(rt.resourceGadget.writes, [], 'repeated identical S11 alert snapshots produce 0 DOM writes');

  // Escalate warning -> critical: only severity updates.
  rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_CRIT);
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, 'critical');
  assert.deepEqual(rt.resourceGadget.writes, ['dataset+egdResourceSeverity=critical']);

  // Repeat critical: 0 writes.
  rt.resourceGadget.clearWrites();
  for (let i = 0; i < 5; i += 1) {
    rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_CRIT);
  }
  assert.deepEqual(rt.resourceGadget.writes, []);

  // Clear alert: deletes 3 keys once; repeats do 0 writes.
  rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_NORMAL);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, undefined);
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, undefined);
  assert.equal(rt.resourceGadget.dataset.egdPdResourceAlert, undefined);
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset-egdPdResourceAlert',
    'dataset-egdResourceAlert',
    'dataset-egdResourceSeverity',
  ]);
  rt.resourceGadget.clearWrites();
  for (let i = 0; i < 10; i += 1) {
    rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_NORMAL);
  }
  assert.deepEqual(rt.resourceGadget.writes, []);

  // Root / recovery / engine chip / dock menu repeated syncs also produce 0 redundant writes.
  const mod = rt.api.progressiveDisclosureModule();
  rt.root.clearWrites();
  rt.api.progressiveDisclosureApplyRoot(mod, true, { syncRoving: false });
  assert.deepEqual(rt.root.writes, [], 'repeated S11 applyRoot with unchanged state writes 0 attrs/classes');

  rt.recoveryBtn.clearWrites();
  rt.api.progressiveDisclosureSyncRecoveryAttention(2, { syncRoving: false });
  assert.deepEqual(rt.recoveryBtn.writes, ['attr+data-egd-attention=true']);
  rt.recoveryBtn.clearWrites();
  rt.api.progressiveDisclosureSyncRecoveryAttention(3, { syncRoving: false });
  assert.deepEqual(rt.recoveryBtn.writes, [], 'repeated recovery attention=true writes 0 attrs');
  rt.api.progressiveDisclosureSyncRecoveryAttention(0, { syncRoving: false });
  assert.deepEqual(rt.recoveryBtn.writes, ['attr-data-egd-attention']);
  rt.recoveryBtn.clearWrites();
  rt.api.progressiveDisclosureSyncRecoveryAttention(0, { syncRoving: false });
  assert.deepEqual(rt.recoveryBtn.writes, []);

  const errCodex = { engines: [{ id: 'codex', status: 'error' }], authStatus: { isLoggedIn: true }, connected: false, error: 'down' };
  const okCodex = { engines: [{ id: 'codex', status: 'ready' }], authStatus: { isLoggedIn: true }, connected: true };
  if (rt.engineChip.hasAttribute('data-egd-engine-error')) rt.engineChip.removeAttribute('data-egd-engine-error');
  rt.engineChip.clearWrites();
  rt.api.progressiveDisclosureMarkEngineChip(rt.engineChip, { engineId: 'codex' }, errCodex);
  assert.deepEqual(rt.engineChip.writes, ['attr+data-egd-engine-error=true']);
  rt.engineChip.clearWrites();
  rt.api.progressiveDisclosureMarkEngineChip(rt.engineChip, { engineId: 'codex' }, errCodex);
  assert.deepEqual(rt.engineChip.writes, []);
  rt.api.progressiveDisclosureMarkEngineChip(rt.engineChip, { engineId: 'codex' }, okCodex);
  assert.deepEqual(rt.engineChip.writes, ['attr-data-egd-engine-error']);
  rt.engineChip.clearWrites();
  rt.api.progressiveDisclosureMarkEngineChip(rt.engineChip, { engineId: 'codex' }, okCodex);
  assert.deepEqual(rt.engineChip.writes, []);

  rt.api.progressiveDisclosureMountDockMenu(rt.dockMenu);
  const toggleBtn = rt.dockMenu.querySelector('.egd-pd-escape-toggle');
  assert.ok(toggleBtn);
  toggleBtn.clearWrites();
  rt.api.progressiveDisclosureSyncDockMenu(rt.dockMenu);
  assert.deepEqual(toggleBtn.writes, []);

  // Re-enter alert then disable S11: clears cleanly and subsequent calls do 0 writes.
  rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
  rt.resourceGadget.clearWrites();
  rt.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: false } });
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, undefined);
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, undefined);
  assert.equal(rt.resourceGadget.dataset.egdPdResourceAlert, undefined);
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset-egdPdResourceAlert',
    'dataset-egdResourceAlert',
    'dataset-egdResourceSeverity',
  ]);
  rt.resourceGadget.clearWrites();
  rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
  rt.api.progressiveDisclosureSyncResourceAlert(rt.resourceGadget, SNAP_WARN);
  assert.deepEqual(rt.resourceGadget.writes, [], 'S11 off calls produce 0 DOM writes');
});

test('Combined W14 + S11 on shared resource gadget: 4 writes on first alert, 0 writes across 15s idle ticks, clean handoff on change/disable', () => {
  const rt = createCombinedRuntime(surfaceSrc, { virtualOn: true, inFocus: false });
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });
  rt.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true } });

  const tick = snap => {
    rt.setSnapshot(snap);
    rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, snap);
    rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, snap);
  };

  rt.resourceGadget.clearWrites();
  tick(SNAP_WARN);
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset+egdResourceAlert=true',
    'dataset+egdResourceSeverity=warning',
    `dataset+egdResourceAlertLabel=${SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceWarningLabel}`,
    'dataset+egdPdResourceAlert=true',
  ], 'first alert tick writes each distinct dataset key exactly once across W14 and S11');

  // 15 seconds of identical 1Hz snapshots (the perf-runtime.txt idle window): 0 writes.
  rt.resourceGadget.clearWrites();
  for (let sec = 0; sec < 15; sec += 1) tick(SNAP_WARN);
  assert.deepEqual(rt.resourceGadget.writes, [], '15 identical ticks produce 0 dataset writes (down from 90)');

  // Severity transition warning -> critical: W14 writes severity+label, S11 writes 0.
  tick(SNAP_CRIT);
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset+egdResourceSeverity=critical',
    `dataset+egdResourceAlertLabel=${SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceCriticalLabel}`,
  ]);
  rt.resourceGadget.clearWrites();
  for (let sec = 0; sec < 5; sec += 1) tick(SNAP_CRIT);
  assert.deepEqual(rt.resourceGadget.writes, []);

  // Recovery to normal: W14 deletes 3 keys, S11 deletes only egdPdResourceAlert (respects W14).
  tick(SNAP_NORMAL);
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset-egdResourceAlert',
    'dataset-egdResourceSeverity',
    'dataset-egdResourceAlertLabel',
    'dataset-egdPdResourceAlert',
  ]);
  rt.resourceGadget.clearWrites();
  for (let sec = 0; sec < 15; sec += 1) tick(SNAP_NORMAL);
  assert.deepEqual(rt.resourceGadget.writes, []);

  // Turn S11 off during alert while W14 stays on: W14 attributes survive intact.
  tick(SNAP_WARN);
  rt.resourceGadget.clearWrites();
  rt.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: false } });
  assert.deepEqual(rt.resourceGadget.writes, ['dataset-egdPdResourceAlert']);
  assert.equal(rt.resourceGadget.dataset.egdResourceAlert, 'true');
  assert.equal(rt.resourceGadget.dataset.egdResourceSeverity, 'warning');
  assert.equal(rt.resourceGadget.dataset.egdResourceAlertLabel, SurfaceState.FOCUS_VIEW_QUIET_CHROME_COPY.resourceWarningLabel);

  // Turn W14 off too: remaining attributes clear cleanly.
  rt.resourceGadget.clearWrites();
  rt.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: false } });
  assert.deepEqual(rt.resourceGadget.writes, [
    'dataset-egdResourceAlert',
    'dataset-egdResourceSeverity',
    'dataset-egdResourceAlertLabel',
  ]);
});

test('Off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT will be pinned in stage-2 commit');

  const diffRes = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (!diffRes.ok) return t.skip(diffRes.reason);
  const changed = diffRes.out.trim().split('\n').filter(Boolean).sort();
  assert.deepEqual(changed, [
    `${APP_PREFIX}${SURFACE_REL}`,
    `${APP_PREFIX}scripts/egdesk-perf-dataset-dedup.test.mjs`,
  ], 'implementation commit touches only eg-desk-surface.uc.js and the new dedup unit test (no new flags)');

  for (const untouched of [
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'overlay/CSS/eg-desk-surface.uc.css',
  ]) {
    const b = gitShowApp(BASE_COMMIT, untouched);
    if (!b.ok) return t.skip(b.reason);
    const c = gitShowApp(CANDIDATE_COMMIT, untouched);
    if (!c.ok) return t.skip(c.reason);
    assert.equal(c.out, b.out, `${untouched} is byte-identical to BASE_COMMIT`);
  }

  const baseSurface = gitShowApp(BASE_COMMIT, SURFACE_REL);
  if (!baseSurface.ok) return t.skip(baseSurface.reason);
  const candSurface = gitShowApp(CANDIDATE_COMMIT, SURFACE_REL);
  if (!candSurface.ok) return t.skip(candSurface.reason);

  assert.equal(
    stripW14AndS11Blocks(candSurface.out),
    stripW14AndS11Blocks(baseSurface.out),
    'outside existing W14 and S11 default-off blocks, eg-desk-surface.uc.js is byte-identical to BASE_COMMIT',
  );
  assert.match(candSurface.out, /const onCodexChange = \(\) => \{\n      refreshDecisionOnTurnEnd\(\);/);
  assert.deepEqual(scopeProblems(candSurface.out).problems, []);

  // Runtime off-path equivalence: with both flags off, BASE and CANDIDATE behave identically with 0 DOM writes.
  const runOff = src => {
    const rt = createCombinedRuntime(src, { virtualOn: true, inFocus: true });
    rt.api.bridgeFocusViewQuietChromeField({ capabilities: {} });
    rt.api.bridgeProgressiveDisclosureField({ capabilities: {} });
    const r1 = rt.api.focusViewQuietChromeOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
    const r2 = rt.api.progressiveDisclosureOnResourceSnapshot(rt.resourceGadget, SNAP_WARN);
    const r3 = rt.api.focusViewQuietChromeSyncResourceGadget({ gadget: rt.resourceGadget });
    const r4 = rt.api.progressiveDisclosureSyncResourceAlert(rt.resourceGadget, SNAP_WARN);
    return {
      returns: [r1, r2, r3, r4],
      gadgetWrites: [...rt.resourceGadget.writes],
      rootWrites: [...rt.root.writes],
      dataset: { ...rt.resourceGadget.dataset },
    };
  };
  const baseOff = runOff(baseSurface.out);
  const candOff = runOff(candSurface.out);
  assert.deepEqual(candOff, baseOff, 'runtime off-path behavior matches BASE_COMMIT');
  assert.deepEqual(candOff.gadgetWrites, []);
  assert.deepEqual(candOff.rootWrites, []);
});
