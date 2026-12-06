// Reproduction, regression, and git-show off-path byte-identity tests for
// R2-v-fix (H-2, M-1..M-5, L-1..L-3, all behind existing default-off flags).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createEgdeskReadOnlyCardReader,
} from '../helper/antigravity-card-mcp-server.mjs';
import {
  createAntigravityLiveBrowserObserver,
} from '../helper/antigravity-live-browser-observer.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const BASE_COMMIT = '72d9d98126473509b33f6dba992dd44204974718';
const CANDIDATE_COMMIT = process.env.R2_V_FIX_COMMIT || '076469ff52ccea52de5970e3ef01db1ee6056d44';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = fs.readFileSync(JS_PATH, 'utf8').replace(/\r\n/g, '\n');

const SAMPLE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix));
}

function makeUiSource({ cardId, uri = 'https://docs.example.test/public', threadId = 'ct-1', title = 'Public Doc' }) {
  // Mirrors browserToolSelectedSources in eg-desk-surface.uc.js: no policy fields attached.
  return {
    id: `src-${cardId}`,
    kind: 'browser',
    selectedByUser: true,
    browserToolPermission: 'observe',
    title,
    sourceRef: { viewId: cardId, uri },
    browserToolIdentity: { privateBrowsingId: 0 },
    browserToolSelection: { token: `tok-${cardId}`, threadId },
  };
}

function makeDeskCard(cardId, overrides = {}) {
  return {
    id: cardId,
    type: 'browser',
    title: 'Desk Card',
    runtimeState: { uri: 'https://docs.example.test/public' },
    ...overrides,
  };
}

function makeFakeDeskStore(cards) {
  let currentCards = cards;
  return {
    setCards(next) { currentCards = next; },
    current: () => ({ state: { cards: currentCards, memos: [] } }),
  };
}

function makeFakeEl(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const styles = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    id: props.id || '',
    title: props.title || '',
    textContent: '',
    hidden: Boolean(props.hidden),
    tabIndex: props.tabindex != null ? Number(props.tabindex) : 0,
    onclick: props.onclick || null,
    children: [],
    parentNode: null,
    dataset,
    attrs,
    style: {
      setProperty(k, v) { styles.set(k, String(v)); },
      getPropertyValue(k) { return styles.get(k) || ''; },
      removeProperty(k) { styles.delete(k); },
    },
    classList: {
      add: (...cs) => cs.forEach(c => classSet.add(c)),
      remove: (...cs) => cs.forEach(c => classSet.delete(c)),
      contains: c => classSet.has(c),
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
    appendChild(child) {
      if (!child) return child;
      child.parentNode = node;
      node.children.push(child);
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
    focus() { node._focused = true; },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (sel.startsWith('.') && cur.classList.contains(sel.slice(1))) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const parts = sel.split(',').map(s => s.trim());
      const out = [];
      const walk = cur => {
        for (const ch of cur.children) {
          const matched = parts.some(p => (p.startsWith('.') ? ch.classList.contains(p.slice(1)) : false));
          if (matched) out.push(ch);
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
  for (const [k, v] of Object.entries(props)) {
    if (['id', 'class', 'title', 'onclick', 'data', 'tabindex', 'hidden'].includes(k) || v == null) continue;
    node.setAttribute(k, v);
  }
  if (props.data && typeof props.data === 'object') {
    for (const [k, v] of Object.entries(props.data)) {
      dataset[k] = String(v);
      node.setAttribute(`data-${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(v));
    }
  }
  for (const ch of children.flat()) {
    if (ch == null) continue;
    if (typeof ch === 'string') node.textContent += ch;
    else node.appendChild(ch);
  }
  return node;
}

// ---- H-2 & L-3: deskStore cross-validation in prepareTurn & listCards, plus recordOpaqueBlock hygiene ----

test('H-2: prepareTurn cross-checks deskStore policy (privateBrowsing/userExcluded/authRole) and deskInfo.uri before bind', () => {
  const deskStore = makeFakeDeskStore([
    makeDeskCard('b-priv', { privateBrowsing: true }),
    makeDeskCard('b-excl', { userExcluded: true }),
    makeDeskCard('b-auth', { authRole: true }),
    makeDeskCard('b-sens', { runtimeState: { uri: 'https://accounts.google.com/signin' } }),
    makeDeskCard('b-ok', { runtimeState: { uri: 'https://docs.example.test/ok' } }),
  ]);

  const preparedCalls = [];
  const fakeTransport = { hasClient: () => true, bindRun: () => {}, unbindRun: () => {} };
  const fakeService = {
    prepare(arg) { preparedCalls.push(arg); return { cards: arg.selectedSources.map(s => s.sourceRef.viewId) }; },
    bind: async () => ({ cards: [] }),
    cancelRun: async () => {},
  };

  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: fakeTransport,
    browserToolService: fakeService,
    getDeskStore: () => deskStore,
  });

  // Batch 1: 4 blocked cards (all with benign UI selectedSources lacking policy fields)
  const batch1 = observer.prepareTurn({
    clientThreadId: 'ct-1',
    browserTransportId: 'tr-1',
    selectedSources: [
      makeUiSource({ cardId: 'b-priv' }),
      makeUiSource({ cardId: 'b-excl' }),
      makeUiSource({ cardId: 'b-auth' }),
      makeUiSource({ cardId: 'b-sens', uri: 'https://docs.example.test/stale-public' }),
    ],
  });
  assert.equal(batch1.observableSources.length, 0, 'all 4 policy/URI-blocked cards must be quarantined');
  assert.deepEqual(
    batch1.opaqueCards.map(c => c.cardId),
    ['b-priv', 'b-excl', 'b-auth', 'b-sens'],
  );
  assert.ok(batch1.opaqueCards.every(c => c.opaque === true && c.title === ''));
  assert.equal(preparedCalls.length, 0, 'browserToolService.prepare must not run when all sources are quarantined');

  // Batch 2: mixed blocked + benign card -> only b-ok reaches browserToolService.prepare
  const batch2 = observer.prepareTurn({
    clientThreadId: 'ct-1',
    browserTransportId: 'tr-1',
    selectedSources: [
      makeUiSource({ cardId: 'b-excl' }),
      makeUiSource({ cardId: 'b-ok', uri: 'https://docs.example.test/ok' }),
    ],
  });
  assert.deepEqual(batch2.opaqueCards.map(c => c.cardId), ['b-excl']);
  assert.deepEqual(batch2.observableSources.map(s => s.sourceRef.viewId), ['b-ok']);
  assert.equal(preparedCalls.length, 1);
  assert.deepEqual(preparedCalls[0].selectedSources.map(s => s.sourceRef.viewId), ['b-ok']);
});

test('H-2: listCards cross-validates live cards against deskStore policy and runtimeState.uri consistently with readCard', async () => {
  const deskStore = makeFakeDeskStore([
    makeDeskCard('b-excl', { title: 'Private Memo', userExcluded: true, runtimeState: { uri: 'https://docs.example.test/doc' } }),
    makeDeskCard('b-priv', { title: 'Incognito Tab', privateBrowsing: true, runtimeState: { uri: 'https://docs.example.test/doc' } }),
    makeDeskCard('b-auth', { title: 'SSO Tab', role: 'auth', runtimeState: { uri: 'https://docs.example.test/doc' } }),
    makeDeskCard('b-nav', { title: 'Redirected Login', runtimeState: { uri: 'https://accounts.google.com/v3/signin' } }),
    makeDeskCard('b-ok', { title: 'Public Guide', runtimeState: { uri: 'https://docs.example.test/guide' } }),
  ]);

  const liveSnapshot = [
    { cardId: 'b-excl', type: 'browser', title: 'Leaked Excluded', url: 'https://docs.example.test/doc', liveReadable: true },
    { cardId: 'b-priv', type: 'browser', title: 'Leaked Private', url: 'https://docs.example.test/doc', liveReadable: true },
    { cardId: 'b-auth', type: 'browser', title: 'Leaked Auth', url: 'https://docs.example.test/doc', liveReadable: true },
    { cardId: 'b-nav', type: 'browser', title: 'Leaked Before Redirect', url: 'https://docs.example.test/doc', liveReadable: true },
    { cardId: 'b-ok', type: 'browser', title: 'Public Guide', url: 'https://docs.example.test/guide', liveReadable: true },
  ];

  const reader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    listLiveCards: () => liveSnapshot,
    observeLiveCard: async () => ({ type: 'browser', title: 'Should Not Run', url: 'https://docs.example.test/doc', visibleText: ['secret'] }),
  });

  const listed = await reader.listCards({ threadId: 't-1' });
  const byId = new Map(listed.cards.map(c => [c.cardId, c]));

  for (const blockedId of ['b-excl', 'b-priv', 'b-auth', 'b-nav']) {
    const row = byId.get(blockedId);
    assert.ok(row, `expected row for ${blockedId}`);
    assert.equal(row.opaque, true, `${blockedId} must be opaque in listCards`);
    assert.equal(row.title, '', `${blockedId} title must be masked`);
    assert.equal(row.url, null, `${blockedId} url must be masked`);
    assert.equal(row.liveReadable, false, `${blockedId} liveReadable must be false`);

    const readRes = await reader.readCard(blockedId, { threadId: 't-1' });
    assert.equal(readRes.body.status, 'refused');
    assert.equal(readRes.body.code, 'BROWSER_CARD_OPAQUE');
  }

  const okRow = byId.get('b-ok');
  assert.equal(okRow.opaque, undefined);
  assert.equal(okRow.title, 'Public Guide');
  assert.equal(okRow.url, 'https://docs.example.test/guide');
  assert.equal(okRow.liveReadable, true);
});

test('L-3: recordOpaqueBlock clears card.title, card.url, and card.lastObservedUrl in memory', async (t) => {
  const deskStore = makeFakeDeskStore([makeDeskCard('b-1', { runtimeState: { uri: 'https://docs.example.test/doc' } })]);

  const fakeTransport = { hasClient: () => true, bindRun: () => {}, unbindRun: () => {} };
  let dispatchCount = 0;
  const fakeService = {
    prepare: ({ selectedSources }) => ({ selectedSources }),
    bind: async () => ({ cards: [{ cardId: 'b-1' }] }),
    dispatch: async () => { dispatchCount += 1; return { snapshot: { url: 'https://docs.example.test/doc', title: 'Doc', text: ['ok'] } }; },
    cancelRun: async () => {},
  };

  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: fakeTransport,
    browserToolService: fakeService,
    getDeskStore: () => deskStore,
  });
  t.after(() => observer.dispose());

  const prepared = observer.prepareTurn({
    clientThreadId: 'ct-l3',
    browserTransportId: 'tr-l3',
    selectedSources: [makeUiSource({ cardId: 'b-1', uri: 'https://docs.example.test/doc', threadId: 'ct-l3', title: 'Initial Title' })],
  });
  const bound = await observer.bindTurn(prepared, { threadId: 't-l3' });
  t.after(() => bound.release());

  assert.equal(observer.listLiveCards({ threadId: 't-l3' })[0].title, 'Initial Title');
  assert.equal(observer.recordOpaqueBlock('b-1', { threadId: 't-l3' }), true);

  const after = observer.listLiveCards({ threadId: 't-l3' })[0];
  assert.equal(after.opaque, true);
  assert.equal(after.title, '');
  assert.equal(after.url, null);
  assert.equal(after.liveReadable, false);

  const obs = await observer.observeLiveCard('b-1', { threadId: 't-l3' });
  assert.deepEqual(obs, { opaque: true });
  assert.equal(dispatchCount, 0);

  // Verify the three field resets are explicitly present in recordOpaqueBlock
  const obsSrc = fs.readFileSync(path.join(APP_DIR, 'helper/antigravity-live-browser-observer.mjs'), 'utf8');
  const fnSlice = obsSrc.slice(obsSrc.indexOf('function recordOpaqueBlock('), obsSrc.indexOf('async function dispose('));
  assert.match(fnSlice, /card\.title = ''/);
  assert.match(fnSlice, /card\.url = null/);
  assert.match(fnSlice, /card\.lastObservedUrl = null/);
});

// ---- M-1 & M-4: W6 world-space label offset and SPA onLocationChange immediate refresh ----

function createZoomLandmarksHarness({ virtualOn = true, capabilityOn = true } = {}) {
  const begin = jsSrc.indexOf('  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN');
  const end = jsSrc.indexOf('  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END');
  assert.ok(begin > 0 && end > begin, 'ZOOMLANDMARKS JS block must exist');
  const block = jsSrc.slice(begin, end);

  let refreshCount = 0;
  const root = makeFakeEl('html');
  const layer = makeFakeEl('div', { id: 'egd-canvas-layer' });
  const chromeById = new Map();
  const state = {
    codex: { zoomContentLandmarksUi: capabilityOn },
    refreshSemanticProjections: () => { refreshCount += 1; },
  };
  const document = {
    documentElement: root,
    getElementById: id => chromeById.get(id) || null,
  };
  const ChromeUtils = { importESModule: () => ScreenshotMask };
  const designVirtualWatch = { isOn: () => virtualOn };

  const api = new Function(
    'ChromeUtils', 'SurfaceState', 'state', 'document', 'el', 'designVirtualWatch', 'TAG', 'console',
    `${block}
    return {
      zoomLandmarksOnLocationChange,
      zoomLandmarksResolveOverlaps,
      zoomLandmarksCacheRef: () => zoomLandmarksThumbCache(),
      zoomLandmarksSensitiveUrls,
      zoomLandmarksResetHead,
      bridgeZoomContentLandmarksField,
    };`
  )(ChromeUtils, SurfaceState, state, document, makeFakeEl, designVirtualWatch, '[test]', console);

  api.bridgeZoomContentLandmarksField({ capabilities: capabilityOn ? { zoomContentLandmarks: true } : {} });

  return {
    api,
    layer,
    chromeById,
    getRefreshCount: () => refreshCount,
    resetRefreshCount: () => { refreshCount = 0; },
  };
}

test('M-1: W6 Board group label stores world-space offset { tx, ty } so zoom changes cause zero drift', () => {
  const h = createZoomLandmarksHarness({ virtualOn: true, capabilityOn: true });

  // Build one Board region with head naturally at world (100, 100) and size 120x24
  const region = makeFakeEl('div', { id: 'board-1', class: 'egd-board-region' });
  const head = makeFakeEl('div', { class: 'egd-board-region-head' });
  region.appendChild(head);
  h.layer.appendChild(region);

  let curZoom = 0.5;
  const worldNatural = { x: 100, y: 100 };
  const headSize = { width: 120, height: 24 };
  const regionWorld = { x: 80, y: 80, width: 600, height: 400 };

  const parsePx = s => {
    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? n : 0;
  };
  head.getBoundingClientRect = () => {
    const tx = parsePx(head.style.getPropertyValue('--egd-landmark-label-tx'));
    const ty = parsePx(head.style.getPropertyValue('--egd-landmark-label-ty'));
    const left = (worldNatural.x + tx) * curZoom;
    const top = (worldNatural.y + ty) * curZoom;
    return { left, top, right: left + headSize.width, bottom: top + headSize.height, width: headSize.width, height: headSize.height };
  };
  region.getBoundingClientRect = () => ({
    left: regionWorld.x * curZoom,
    top: regionWorld.y * curZoom,
    right: (regionWorld.x + regionWorld.width) * curZoom,
    bottom: (regionWorld.y + regionWorld.height) * curZoom,
    width: regionWorld.width * curZoom,
    height: regionWorld.height * curZoom,
  });

  // Pass 1 at zoom=0.5: outline tile overlaps head's screen rect (50, 50, 120, 24)
  const makeEntries = (tileRect) => new Map([
    ['c1', {
      card: { id: 'c1' },
      level: 'outline',
      inView: true,
      rect: tileRect,
      proxy: { hidden: false },
    }],
  ]);

  const place = () => {};
  const ok1 = h.api.zoomLandmarksResolveOverlaps({
    entries: makeEntries({ x: 45, y: 45, width: 140, height: 80 }),
    clusterButtons: new Map(),
    layer: h.layer,
    zoom: curZoom,
    pan: { x: 0, y: 0 },
    markerSize: 40,
    coarse: false,
    briefingMarkers: new Set(),
    place,
  });
  assert.equal(ok1, true);
  assert.equal(head.dataset.egdLandmarkLabelOffset, 'true');
  assert.ok(Number.isFinite(head._egdLandmarkLabelOffset?.tx), 'stores world-space tx');
  assert.ok(Number.isFinite(head._egdLandmarkLabelOffset?.ty), 'stores world-space ty');
  assert.equal(head._egdLandmarkLabelOffset.dx, undefined, 'must not store stale screen-pixel dx');
  assert.equal(head._egdLandmarkLabelOffset.dy, undefined, 'must not store stale screen-pixel dy');

  const tx1 = parsePx(head.style.getPropertyValue('--egd-landmark-label-tx'));
  const ty1 = parsePx(head.style.getPropertyValue('--egd-landmark-label-ty'));
  assert.ok(Math.abs(head._egdLandmarkLabelOffset.tx - tx1) < 0.05);
  assert.ok(Math.abs(head._egdLandmarkLabelOffset.ty - ty1) < 0.05);

  // Pass 2 at zoom=0.25 with obstacle moved far away -> natural position reconstructed accurately and offset resets cleanly
  curZoom = 0.25;
  h.api.zoomLandmarksResolveOverlaps({
    entries: makeEntries({ x: 500, y: 500, width: 100, height: 80 }),
    clusterButtons: new Map(),
    layer: h.layer,
    zoom: curZoom,
    pan: { x: 0, y: 0 },
    markerSize: 40,
    coarse: false,
    briefingMarkers: new Set(),
    place,
  });
  assert.equal(head._egdLandmarkLabelOffset, undefined, 'resets offset cleanly without zoom drift');
  assert.equal(head.style.getPropertyValue('--egd-landmark-label-tx'), '');

  // Pass 3: zoom changes repeatedly while obstacle stays aligned with natural screen rect -> world offset matches exact clearance without drift
  curZoom = 0.5;
  h.api.zoomLandmarksResolveOverlaps({
    entries: makeEntries({ x: 45, y: 45, width: 140, height: 80 }),
    clusterButtons: new Map(),
    layer: h.layer,
    zoom: curZoom,
    pan: { x: 0, y: 0 },
    markerSize: 40,
    coarse: false,
    briefingMarkers: new Set(),
    place,
  });
  // Now zoom to 0.25 and place obstacle on the natural rect at 0.25 (25, 25, 120, 24)
  curZoom = 0.25;
  const naturalAt025 = { x: worldNatural.x * curZoom, y: worldNatural.y * curZoom };
  h.api.zoomLandmarksResolveOverlaps({
    entries: makeEntries({ x: naturalAt025.x - 2, y: naturalAt025.y - 2, width: 124, height: 28 }),
    clusterButtons: new Map(),
    layer: h.layer,
    zoom: curZoom,
    pan: { x: 0, y: 0 },
    markerSize: 40,
    coarse: false,
    briefingMarkers: new Set(),
    place,
  });
  const shiftedRect = head.getBoundingClientRect();
  const obsRect = { x: naturalAt025.x - 2, y: naturalAt025.y - 2, width: 124, height: 28 };
  const overlap = SurfaceState.landmarkRectOverlapPx(
    { x: shiftedRect.left, y: shiftedRect.top, width: shiftedRect.width, height: shiftedRect.height },
    obsRect,
  );
  assert.equal(overlap.area, 0, 'shifted label has 0px overlap after zoom transition');
  // Re-run at the same zoom=0.25: offset must remain completely stable (0 drift)
  const stableOffset = { ...head._egdLandmarkLabelOffset };
  h.api.zoomLandmarksResolveOverlaps({
    entries: makeEntries(obsRect),
    clusterButtons: new Map(),
    layer: h.layer,
    zoom: curZoom,
    pan: { x: 0, y: 0 },
    markerSize: 40,
    coarse: false,
    briefingMarkers: new Set(),
    place,
  });
  assert.ok(Math.abs(head._egdLandmarkLabelOffset.tx - stableOffset.tx) < 0.05, 'zero horizontal drift on repeat pass');
  assert.ok(Math.abs(head._egdLandmarkLabelOffset.ty - stableOffset.ty) < 0.05, 'zero vertical drift on repeat pass');
});

test('M-2: resolveLandmarkRailClearance avoids top bar even when x < 0, preserves vertical left-rail skip, and spirals around allBlockers before overlapping tiles', () => {
  // 1. Wide top bar: tile overlapping top bar at x=-10 must NOT be skipped
  const topBar = [{ id: 'egd-desk-rail', x: 0, y: 0, width: 1440, height: 48 }];
  const [resTop] = SurfaceState.resolveLandmarkRailClearance(
    [{ id: 't1', x: -10, y: 10, width: 200, height: 120 }],
    topBar,
    { gap: 8 },
  );
  assert.equal(resTop.shifted, true, 'top-bar overlap must be resolved even when tile.x < 0');
  assert.equal(SurfaceState.landmarkRectOverlapPx(resTop, topBar[0]).area, 0);

  // 1b. Vertical left rail: tile completely behind/off left edge of vertical rail is still skipped
  const leftRail = [{ id: 'egd-preset-bag', x: 14, y: 79, width: 64, height: 341 }];
  const [resOffLeft] = SurfaceState.resolveLandmarkRailClearance(
    [{ id: 't-off', x: -80, y: 120, width: 120, height: 80 }],
    leftRail,
    { gap: 8 },
  );
  assert.equal(resOffLeft.shifted, false, 'vertical left rail still skips off-screen panned tile');

  // 2. All 5 immediate candidates collide with existing tiles -> spiral around allBlockers before falling back to validRails-only
  const gap = 8;
  const rail = leftRail[0]; // x: 14..78, y: 79..420
  const hitTile = { id: 't-hit', x: 50, y: 180, width: 120, height: 80 };
  // Block every direct candidate around the rail for hitTile:
  //   c0: (86, 180)
  //   c1: (50, 428)
  //   c2: (50, -9)
  //   c3: (86, 428)
  //   c4: (86, -9)
  const blockers = [
    { id: 'b0', x: 86, y: 180, width: 120, height: 80 },
    { id: 'b1', x: 50, y: 428, width: 160, height: 80 },
    { id: 'b2', x: 50, y: -9, width: 160, height: 80 },
  ];
  const resolved = SurfaceState.resolveLandmarkRailClearance([hitTile, ...blockers], leftRail, { gap });
  const moved = resolved[0];
  assert.equal(moved.shifted, true);
  assert.equal(SurfaceState.landmarkRectOverlapPx(moved, rail).area, 0, 'clear of rail');
  for (let i = 1; i < resolved.length; i += 1) {
    assert.equal(
      SurfaceState.landmarkRectOverlapPx(moved, resolved[i]).area,
      0,
      `spiral candidate must not overlap sibling tile ${resolved[i].id}`,
    );
  }
});

test('M-4: zoomLandmarksOnLocationChange immediately refreshes semantic projections on cache purge or sensitive SPA navigation', () => {
  // Off path: never refreshes
  const off = createZoomLandmarksHarness({ virtualOn: true, capabilityOn: false });
  off.api.zoomLandmarksOnLocationChange({ id: 'card-1', _browserState: { uri: 'https://portal.example.test/login' } }, 'https://portal.example.test/login');
  assert.equal(off.getRefreshCount(), 0);

  // Active path
  const h = createZoomLandmarksHarness({ virtualOn: true, capabilityOn: true });
  const cache = h.api.zoomLandmarksCacheRef();
  assert.ok(cache, 'cache initialized when active');

  // 1. Cached public snapshot -> SPA pushState to another URL purges cache and triggers immediate refresh
  cache.set('card-pub', { dataUrl: SAMPLE_JPEG, url: 'https://docs.example.test/home', width: 200, height: 120 });
  h.resetRefreshCount();
  h.api.zoomLandmarksOnLocationChange({ id: 'card-pub' }, 'https://docs.example.test/next');
  assert.equal(cache.get('card-pub'), null);
  assert.equal(h.getRefreshCount(), 1, 'purging cached snapshot must trigger immediate projection refresh');

  // 2. Uncached card -> SPA pushState to sensitive /login or /billing triggers immediate refresh
  h.resetRefreshCount();
  h.api.zoomLandmarksOnLocationChange({ id: 'card-spa' }, 'https://portal.example.test/billing/invoices');
  assert.equal(h.api.zoomLandmarksSensitiveUrls.get('card-spa'), 'https://portal.example.test/billing/invoices');
  assert.equal(h.getRefreshCount(), 1, 'sensitive SPA navigation must trigger immediate projection refresh');

  // 3. Uncached card -> navigation to non-sensitive URL does not trigger spurious refresh
  h.resetRefreshCount();
  h.api.zoomLandmarksOnLocationChange({ id: 'card-plain' }, 'https://docs.example.test/article');
  assert.equal(h.getRefreshCount(), 0);
});

// ---- M-3: W5 reduced-motion overrides --egd-ambient-dur-rest and --egd-ambient-dur-wake to 0ms ----

test('M-3: W5 prefers-reduced-motion and [data-egd-motion="reduce"] set ambient rest/wake duration tokens to 0ms', () => {
  const rules = readCssRules(cssSrc);

  const mediaRule = rules.find(r =>
    r.media.length === 1
    && r.media[0] === '(prefers-reduced-motion: reduce)'
    && r.selectors.length === 1
    && r.selectors[0] === ':root.egd-ambient-desk-chrome'
  );
  assert.ok(mediaRule, 'prefers-reduced-motion: reduce must override :root.egd-ambient-desk-chrome tokens');
  const mediaDecls = Object.fromEntries(mediaRule.declarations);
  assert.equal(mediaDecls['--egd-ambient-dur-rest'], '0ms');
  assert.equal(mediaDecls['--egd-ambient-dur-wake'], '0ms');

  const forcedRule = rules.find(r =>
    r.media.length === 0
    && r.selectors.length === 1
    && r.selectors[0] === ':root.egd-ambient-desk-chrome[data-egd-motion="reduce"]'
  );
  assert.ok(forcedRule, '[data-egd-motion="reduce"] twin must override :root.egd-ambient-desk-chrome tokens');
  assert.deepEqual(forcedRule.declarations, mediaRule.declarations);

  // Confirm base token rule precedes the reduced-motion override in source order
  const baseIdx = rules.findIndex(r =>
    r.media.length === 0
    && r.selectors.length === 1
    && r.selectors[0] === ':root.egd-ambient-desk-chrome'
    && r.declarations.some(([k]) => k === '--egd-ambient-dur-rest')
  );
  const mediaIdx = rules.indexOf(mediaRule);
  const forcedIdx = rules.indexOf(forcedRule);
  assert.ok(baseIdx >= 0 && mediaIdx > baseIdx && forcedIdx > baseIdx, 'reduced-motion overrides appear after base token rule');
});

// ---- M-5, L-1, L-2: S11 recovery attention, unload cleanup, dynamic aria-label & tool-row keyboard nav ----

function createS11Harness({ virtualOn = true, recoveryRecords = [], activeTool = 'select' } = {}) {
  const begin = jsSrc.indexOf('  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN');
  const end = jsSrc.indexOf('  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END');
  assert.ok(begin > 0 && end > begin, 'PROGRESSIVEDISCLOSURE JS block must exist');
  const block = jsSrc.slice(begin, end);

  const root = makeFakeEl('html');
  const recoveryBtn = makeFakeEl('button', { id: 'egd-recovery-open', hidden: true });
  const prefs = new Map();
  const docListeners = [];
  const winListeners = [];
  let dockMenu = null;
  let activeElement = null;
  let lookOn = virtualOn;
  let records = recoveryRecords;

  const servicesRef = () => ({
    prefs: {
      prefHasUserValue: k => prefs.has(k),
      getStringPref: (k, fb = '') => (prefs.has(k) ? prefs.get(k) : fb),
      setStringPref: (k, v) => prefs.set(k, v),
      clearUserPref: k => prefs.delete(k),
    },
  });
  const state = {
    activeTool,
    surface: { initialBrowserFocus: true, recoveryBackupKey: null, recoveryProtected: false, recoveryAcknowledged: false },
    codex: { engines: null, threads: [] },
  };
  const recoveryStore = () => ({ list: () => records });
  const document = {
    documentElement: root,
    get activeElement() { return activeElement; },
    getElementById: id => {
      if (id === 'egd-dock-menu') return dockMenu;
      if (id === 'egd-recovery-open') return recoveryBtn;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: (type, fn, capture = false) => { docListeners.push({ type, fn, capture: Boolean(capture) }); },
    removeEventListener: (type, fn, capture = false) => {
      const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === Boolean(capture));
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  const window = {
    addEventListener: (type, fn, opts = null) => { winListeners.push({ type, fn, opts }); },
    removeEventListener: (type, fn) => {
      const idx = winListeners.findIndex(l => l.type === type && l.fn === fn);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };
  const ChromeUtils = { importESModule: () => PD };
  const designVirtualWatch = { isOn: () => lookOn };
  const deskIcon = name => makeFakeEl('span', { class: `egd-icon-${name}` });

  const api = new Function(
    'ChromeUtils', 'servicesRef', 'state', 'document', 'window', 'el', 'deskIcon', 'designVirtualWatch', 'recoveryStore', 'TAG', 'console',
    `${block}
    return {
      progressiveDisclosureMountDockMenu,
      progressiveDisclosureSyncDockMenu,
      progressiveDisclosureHandleDockMenuKey,
      progressiveDisclosureOnSignal,
      progressiveDisclosureNoteMemoryEvent,
      progressiveDisclosureSyncRecoveryAttention,
      bridgeProgressiveDisclosureField,
    };`
  )(ChromeUtils, servicesRef, state, document, window, makeFakeEl, deskIcon, designVirtualWatch, recoveryStore, '[test]', console);

  function buildFullDockMenu() {
    const menu = makeFakeEl('div', { id: 'egd-dock-menu', class: 'egd-dock-menu' });
    for (const id of ['shelf', 'ide', 'ontology', 'settings']) {
      menu.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-item', data: { id } }));
    }
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-sep' }));
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-caption' }, 'draw'));
    const tools = makeFakeEl('div', { class: 'egd-dock-menu-tools' });
    for (const tid of ['pencil', 'highlighter', 'arrow', 'rect', 'ellipse', 'text', 'eraser']) {
      tools.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-tool', data: { id: tid } }));
    }
    menu.appendChild(tools);
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-sep' }));
    menu.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-item egd-dock-menu-toggle', data: { id: 'annotations' } }));
    dockMenu = menu;
    return menu;
  }

  return {
    api, root, recoveryBtn, state, docListeners, winListeners, buildFullDockMenu,
    setRecords: next => { records = next; },
    setActiveElement: node => { activeElement = node; },
    dispatchUnload: () => {
      for (const l of winListeners.slice()) {
        if (l.type === 'unload') {
          if (l.opts?.once) {
            const idx = winListeners.indexOf(l);
            if (idx >= 0) winListeners.splice(idx, 1);
          }
          l.fn();
        }
      }
    },
  };
}

test('M-5: S11 syncs data-egd-attention="true" on #egd-recovery-open when recovery records/notice exist and writes nothing when off', () => {
  const h = createS11Harness({ virtualOn: true, recoveryRecords: [{ key: 'rec-1' }] });

  // Off path: never writes data-egd-attention
  h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(h.api.progressiveDisclosureSyncRecoveryAttention(1), false);
  assert.equal(h.recoveryBtn.hasAttribute('data-egd-attention'), false);

  // Active path with recovery record -> data-egd-attention="true" set automatically on bridge sync
  h.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] });
  assert.equal(h.root.getAttribute('data-egd-pd-debug'), '0');
  assert.equal(h.recoveryBtn.getAttribute('data-egd-attention'), 'true');

  // Records cleared and no active notice -> data-egd-attention removed
  h.setRecords([]);
  assert.equal(h.api.progressiveDisclosureSyncRecoveryAttention(0), false);
  assert.equal(h.recoveryBtn.hasAttribute('data-egd-attention'), false);

  // Unacknowledged recoveryProtected notice -> data-egd-attention="true"
  h.state.surface.recoveryProtected = true;
  h.state.surface.recoveryAcknowledged = false;
  assert.equal(h.api.progressiveDisclosureSyncRecoveryAttention(0), true);
  assert.equal(h.recoveryBtn.getAttribute('data-egd-attention'), 'true');

  // Acknowledged -> removed
  h.state.surface.recoveryAcknowledged = true;
  assert.equal(h.api.progressiveDisclosureSyncRecoveryAttention(0), false);
  assert.equal(h.recoveryBtn.hasAttribute('data-egd-attention'), false);

  // Teardown removes attribute cleanly
  h.setRecords([{ key: 'rec-2' }]);
  h.api.progressiveDisclosureSyncRecoveryAttention(1);
  assert.equal(h.recoveryBtn.getAttribute('data-egd-attention'), 'true');
  h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(h.recoveryBtn.hasAttribute('data-egd-attention'), false);

  // Static wiring guard for syncDeskHistoryOpener, renderDeskRecoveryNotice, continueDeskRecovery
  assert.match(jsSrc, /function syncDeskHistoryOpener[\s\S]{0,400}progressiveDisclosureSyncRecoveryAttention\(records\).*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
  assert.match(jsSrc, /function renderDeskRecoveryNotice[\s\S]{0,400}progressiveDisclosureSyncRecoveryAttention\(records\.length\).*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
  assert.match(jsSrc, /function continueDeskRecovery[\s\S]{0,900}progressiveDisclosureSyncRecoveryAttention\(\).*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
});

test('L-1: S11 binds window unload { once: true } cleanup hook that unregisters document click listener and clears memory seen set', () => {
  const h = createS11Harness({ virtualOn: true });

  // Off path: zero listeners
  h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(h.docListeners.length, 0);
  assert.equal(h.winListeners.length, 0);

  // Active path: binds capture click + window unload { once: true }
  h.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] });
  assert.equal(h.docListeners.length, 1);
  assert.equal(h.winListeners.length, 1);
  assert.equal(h.winListeners[0].type, 'unload');
  assert.equal(h.winListeners[0].opts?.once, true);

  // Record a deduped memory key
  assert.ok(h.api.progressiveDisclosureNoteMemoryEvent('receipt/c1/a1'));
  assert.equal(h.api.progressiveDisclosureNoteMemoryEvent('receipt/c1/a1'), null, 'deduped while active');

  // Unload cleans up click listener and clears progressiveDisclosureMemorySeen
  h.dispatchUnload();
  assert.equal(h.docListeners.length, 0, 'document click listener removed on unload');
  assert.equal(h.winListeners.length, 0);

  // Re-enabling after unload accepts the same memory key (proving seen set was cleared) and re-binds listeners
  h.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] });
  assert.equal(h.docListeners.length, 1);
  assert.equal(h.winListeners.length, 1);
  assert.ok(h.api.progressiveDisclosureNoteMemoryEvent('receipt/c1/a1'), 'memory seen set cleared on unload');

  // Turning off cleanly removes both listeners
  h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(h.docListeners.length, 0);
  assert.equal(h.winListeners.length, 0);
});

test('L-2: S11 dock menu escape hatch syncs dynamic aria-label and treats .egd-dock-menu-tools as a single vertical stop with horizontal left/right nav', () => {
  const h = createS11Harness({ virtualOn: true, activeTool: 'arrow' });
  h.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] });

  const menu = h.buildFullDockMenu();
  h.api.progressiveDisclosureMountDockMenu(menu);
  const escapeBtn = menu.querySelector('.egd-pd-escape-toggle');
  assert.ok(escapeBtn);

  // Invariant aria-label (M6 menuitemcheckbox a11y fix) + dynamic aria-describedby detail
  const copy = PD.PROGRESSIVE_DISCLOSURE_COPY;
  const detailEl = escapeBtn.querySelector('.egd-dock-menu-detail');
  assert.equal(escapeBtn.getAttribute('aria-label'), copy.escapeAriaLabel);
  assert.equal(escapeBtn.getAttribute('aria-describedby'), 'egd-pd-escape-detail');
  assert.equal(detailEl?.id, 'egd-pd-escape-detail');
  assert.equal(detailEl?.textContent, `0/4 ${copy.escapeCountSuffix}`);

  // Unlock 1 group -> detail updates to 1/4 while aria-label stays invariant
  h.api.progressiveDisclosureOnSignal('ontology_opened');
  assert.equal(escapeBtn.getAttribute('aria-label'), copy.escapeAriaLabel);
  assert.equal(detailEl?.textContent, `1/4 ${copy.escapeCountSuffix}`);

  // Toggle expandedAll -> aria-checked flips to true and detail updates to all open while aria-label stays invariant
  escapeBtn.onclick();
  assert.equal(escapeBtn.getAttribute('aria-label'), copy.escapeAriaLabel);
  assert.equal(escapeBtn.getAttribute('aria-checked'), 'true');
  assert.equal(detailEl?.textContent, copy.escapeAllOpenDetail);

  // Keyboard nav with all 7 tools visible and state.activeTool = 'arrow'
  const byId = id => menu.querySelectorAll('.egd-dock-menu-item, .egd-dock-menu-tool').find(n => n.dataset?.id === id);
  const sendKey = (key) => {
    let prevented = false;
    let focusedNode = null;
    for (const n of menu.querySelectorAll('.egd-dock-menu-item, .egd-dock-menu-tool')) {
      n._focused = false;
      n.focus = () => { n._focused = true; focusedNode = n; h.setActiveElement(n); };
    }
    const handled = h.api.progressiveDisclosureHandleDockMenuKey(
      { key, preventDefault: () => { prevented = true; }, stopPropagation: () => {} },
      menu,
    );
    return { handled, prevented, focusedId: focusedNode?.dataset?.id || null };
  };

  // On vertical item 'settings': ArrowLeft / ArrowRight must NOT jump rows
  h.setActiveElement(byId('settings'));
  assert.equal(sendKey('ArrowRight').handled, false);
  assert.equal(sendKey('ArrowLeft').handled, false);

  // From 'settings': ArrowDown enters the tool row directly on activeTool ('arrow')
  assert.deepEqual(sendKey('ArrowDown'), { handled: true, prevented: true, focusedId: 'arrow' });

  // Inside tool row: ArrowRight moves horizontally within tools ('arrow' -> 'rect'), ArrowLeft goes back to 'arrow'
  assert.deepEqual(sendKey('ArrowRight'), { handled: true, prevented: true, focusedId: 'rect' });
  assert.deepEqual(sendKey('ArrowLeft'), { handled: true, prevented: true, focusedId: 'arrow' });

  // Wrap at ends of tool row
  h.setActiveElement(byId('eraser'));
  assert.deepEqual(sendKey('ArrowRight'), { handled: true, prevented: true, focusedId: 'pencil' });
  assert.deepEqual(sendKey('ArrowLeft'), { handled: true, prevented: true, focusedId: 'eraser' });

  // From any tool in tool row: ArrowDown jumps in ONE step to 'annotations' toggle (never stepping across 7 tools)
  assert.deepEqual(sendKey('ArrowDown'), { handled: true, prevented: true, focusedId: 'annotations' });
  assert.deepEqual(sendKey('ArrowDown'), { handled: true, prevented: true, focusedId: 'progressive-disclosure-toggle' });

  // ArrowUp from 'annotations' re-enters tool row on activeTool ('arrow'), then ArrowUp goes to 'settings'
  h.setActiveElement(byId('annotations'));
  assert.deepEqual(sendKey('ArrowUp'), { handled: true, prevented: true, focusedId: 'arrow' });
  assert.deepEqual(sendKey('ArrowUp'), { handled: true, prevented: true, focusedId: 'settings' });
});

// ---- Rules & git-show off-path byte-identity proof ----

function commitExists(ref) {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: REPO_ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, destDir, entryFiles) {
  const seen = new Set();
  function copy(rel) {
    if (seen.has(rel)) return;
    seen.add(rel);
    const content = gitShow(ref, rel);
    const outPath = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content, 'utf8');
    if (rel.endsWith('.mjs')) {
      for (const match of content.matchAll(/(?:import|export)\s+(?:[^'"]*\s+from\s+)?['"](\.[^'"]+\.mjs)['"]/g)) {
        copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])));
      }
    }
  }
  for (const rel of entryFiles) copy(rel);
}

test('rules check: V9 hook scope clean, onCodexChange first line intact, zero new flags', () => {
  const { problems } = scopeProblems(jsSrc);
  assert.deepEqual(problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/);
});

test('off-path byte-identity (git show 72d9d981 vs pinned implementation commit): flags off match B byte-for-byte', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    return t.skip(`commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Bridge & BRIDGE_COMPOSITION untouched (zero new flags)
  for (const unchanged of [
    'helper/egdesk-real-engine-check.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/antigravity-acp-translate.mjs',
  ]) {
    assert.equal(
      gitShow(CANDIDATE_COMMIT, unchanged),
      gitShow(BASE_COMMIT, unchanged),
      `${unchanged} must be byte-identical to B`,
    );
  }

  // 2. CSS outside EGDESK_AMBIENT_DESK_CHROME block is byte-identical to B
  const stripW5Css = src => src.replace(
    /\/\* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME \*\//,
    '',
  );
  assert.equal(
    stripW5Css(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripW5Css(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'overlay CSS outside W5 default-off flag block must be byte-identical to B',
  );

  // 3. Surface JS outside W6 (ZOOMLANDMARKS) and S11 (PROGRESSIVEDISCLOSURE) blocks/hooks is byte-identical to B
  const stripW6AndS11Js = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)[^\n]*/g, '');
  assert.equal(
    stripW6AndS11Js(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripW6AndS11Js(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'overlay JS outside W6 & S11 default-off blocks must be byte-identical to B',
  );

  // 4. EGDeskSurfaceState outside W6 block is byte-identical to B
  const stripW6Block = src => src.replace(
    /\n\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/,
    '',
  );
  assert.equal(
    stripW6Block(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    stripW6Block(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    'EGDeskSurfaceState outside W6 block must be byte-identical to B',
  );

  // 5. Runtime off-path byte-identity: Antigravity flags off & W6 flag off match B byte-for-byte
  const rootTmp = makeTempDir('r2-v-fix-off-');
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }));
  const baseDir = path.join(rootTmp, 'base');
  const candDir = path.join(rootTmp, 'cand');
  const files = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'overlay/resources/EGDeskSurfaceState.sys.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, files);
  materialize(CANDIDATE_COMMIT, candDir, files);

  const exerciseOff = async (dir) => {
    const bridge = await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs')));
    const registry = await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs')));
    const surfState = await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskSurfaceState.sys.mjs')));

    const reg = new registry.EngineRegistry({ defaultEngineId: 'codex' });
    const wiringOff = bridge.createAntigravityBridgeWiring({
      env: {},
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
    });
    const levels = [
      surfState.surfaceSemanticLevel({ width: 960 * 0.23, height: 640 * 0.23, fontPx: 13 * 0.23, previous: 'detail' }),
      surfState.surfaceSemanticLevel({ width: 220, height: 140, fontPx: 2.5, previous: 'detail' }),
      surfState.surfaceSemanticLevel({ width: 60, height: 40, fontPx: 1.5, previous: 'outline' }),
    ];
    return JSON.stringify({ wiringOff, levels });
  };

  assert.equal(await exerciseOff(candDir), await exerciseOff(baseDir));
});
