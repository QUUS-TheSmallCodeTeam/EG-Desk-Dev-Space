import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { qaFirefoxPreferences } from './run-firefox-mcp-target.mjs';
import { normalFirefoxPreferences } from './run-egdesk-windows.mjs';
import { createSystemResourceMonitor } from '../helper/system-resource-monitor.mjs';
import * as ResourceReadout from '../overlay/resources/EGDeskResourceReadout.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

const EXPECTED_UPDATE_PREFS = [
  ['app.update.auto', false],
  ['app.update.enabled', false],
  ['app.update.doorhanger', false],
  ['app.update.silent', true],
  ['app.update.checkInstallTime', false],
  ['app.update.background.scheduling.enabled', false],
  ['app.update.notifyDuringDownload', false],
  ['app.update.auto.migrated', true],
  ['app.update.badgeWaitTime', 2147483647],
  ['app.update.promptWaitTime', 2147483647],
  ['browser.startup.upgradeDialog.enabled', false],
];

// =========================================================================
// 1. Firefox Software Update Popup Suppression
// =========================================================================

test('P0-1: write-userjs.sh, QA launcher, and Windows launcher disable Firefox update popups', t => {
  for (const [key, expected] of EXPECTED_UPDATE_PREFS) {
    assert.equal(qaFirefoxPreferences({ mode: 'automation' }).get(key), expected, `qa automation ${key}`);
    assert.equal(qaFirefoxPreferences({ mode: 'normal' }).get(key), expected, `qa normal ${key}`);
    assert.equal(normalFirefoxPreferences().get(key), expected, `windows normal ${key}`);
  }

  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-p0-userjs-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = path.join(root, 'dedicated');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  const profileMarker = ['.egdes', 'k-dedicated-firefox-profile'].join('');
  fs.writeFileSync(path.join(profile, profileMarker), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  const userJs = path.join(profile, 'user.js');
  fs.writeFileSync(userJs, 'user_pref("custom.keep", true);\n');

  for (const mode of ['normal', 'automation']) {
    const res = spawnSync('/bin/bash', [path.join(HERE, 'write-userjs.sh')], {
      encoding: 'utf8',
      env: { ...process.env, EGDESK_FIREFOX_PROFILE: profile, EGDESK_FIREFOX_MODE: mode },
    });
    assert.equal(res.status, 0, res.stderr);
    const content = fs.readFileSync(userJs, 'utf8');
    assert.match(content, /user_pref\("custom\.keep", true\);/);
    for (const [key, expected] of EXPECTED_UPDATE_PREFS) {
      assert.ok(content.includes(`user_pref(${JSON.stringify(key)}, ${JSON.stringify(expected)});`), `${mode} missing ${key}`);
    }
    assert.ok(content.includes('user_pref("app.update.elevate.version", "");'), `${mode} clears stale elevate.version`);
  }

  const launcherSh = fs.readFileSync(path.join(HERE, 'run-firefox-mcp-target.sh'), 'utf8');
  assert.match(launcherSh, /defaults write org\.mozilla\.firefox EnterprisePoliciesEnabled -bool TRUE/);
  assert.match(launcherSh, /defaults write org\.mozilla\.firefox DisableAppUpdate -bool TRUE/);
  assert.match(launcherSh, /active-update\.xml/);
});

// =========================================================================
// 2. Green Traffic-Light Button -> TRUE Full-Viewport 1.0x Focus Mode
// =========================================================================

test('P0-2: toggleCardFullscreen routes green button clicks into enterCardFocusView and exits cleanly', () => {
  const toggleStart = surfaceJs.indexOf('  function toggleCardFullscreen(card) {');
  const toggleEnd = surfaceJs.indexOf('\n  }', toggleStart) + 4;
  const toggleSrc = surfaceJs.slice(toggleStart, toggleEnd);

  const calls = [];
  let activeId = null;
  const ctx = {
    isCardFullscreen: card => activeId === card.id,
    enterCardFocusView: card => { calls.push(['enter-focus', card.id]); activeId = card.id; return true; },
    enterCardFullscreen: card => { calls.push(['enter-max', card.id]); activeId = card.id; },
    exitCardFullscreen: card => { calls.push(['exit', card.id]); activeId = null; return true; },
  };
  const fn = runInNewContext(`${toggleSrc}\ntoggleCardFullscreen;`, ctx);
  const browserCard = { id: 'egd-browser-card-1' };
  fn(browserCard);
  assert.deepEqual(calls, [['enter-focus', 'egd-browser-card-1']]);
  fn(browserCard);
  assert.deepEqual(calls, [['enter-focus', 'egd-browser-card-1'], ['exit', 'egd-browser-card-1']]);

  // enterCardFocusView also unfolds collapsed cards that expose _setWindowCollapsed.
  const enterStart = surfaceJs.indexOf('  function enterCardFocusView(card) {');
  const enterEnd = surfaceJs.indexOf('\n  }', enterStart) + 4;
  const enterSrc = surfaceJs.slice(enterStart, enterEnd);
  assert.match(enterSrc, /card\._setWindowCollapsed/);
});

// =========================================================================
// 3. Floating Non-Onsite Edge Dots Hidden + Zoomed-In Canvas Panning
// =========================================================================

test('P0-3a: P0 CSS block inside EGD-DESIGN-VIRTUAL L25208+ hides plain edge dots without !important or raw colors', () => {
  const begin = surfaceCss.indexOf('/* EGD-DESIGN-V9-P0FIXES-BEGIN */');
  const end = surfaceCss.indexOf('/* EGD-DESIGN-V9-P0FIXES-END */');
  assert.ok(begin > 0 && end > begin, 'P0FIXES CSS block must exist');
  const startLine = surfaceCss.slice(0, begin).split('\n').length;
  assert.ok(startLine >= 25208, `P0FIXES block must stay inside L25208+, got line ${startLine}`);

  const block = surfaceCss.slice(begin, end);
  assert.doesNotMatch(block, /!important/i, 'zero !important');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, 'zero raw hex or #NNN comments');
  assert.doesNotMatch(block, /\brgba?\s*\(/i, 'zero raw rgb/rgba');
  assert.match(block, /:root\.egd-design-virtual #egd-edge-dots \.egd-edge-dot:not\(\[data-agent-onsite\]\)\s*\{\s*display:\s*none;/);
  assert.match(block, /:root\.egd-design-virtual\.egd-card-focus-active #egd-edge-dots\s*\{\s*display:\s*none;/);
  assert.match(block, /:root\.egd-design-virtual #egd-desk-rail \.egd-resource-ring:is\(\.egd-resource-cpu, \.egd-resource-memory\):not\(\.egd-resource-unmeasured\)/);
});

test('P0-3b: zoomed-in canvas panning supports board-region empty-desk pan modifiers, stale-native wheel recovery, and safe Space+drag without hijacking select marquee', () => {
  // 1) Empty desk background (including .egd-board-region) routes pan modifiers/hand to pan while keeping select left-drag for marquee.
  const downStart = surfaceJs.indexOf("    viewport.addEventListener('mousedown', (ev) => {");
  const downEnd = surfaceJs.indexOf('\n    });', downStart);
  const downSrc = surfaceJs.slice(downStart, downEnd);
  assert.match(downSrc, /classList\?\.contains\?\.\('egd-board-region'\)/);
  assert.match(downSrc, /ev\.button === 1/);
  assert.match(downSrc, /resolveEmptyCanvasMouseDownAction/);
  assert.doesNotMatch(downSrc, /state\.activeTool === 'select'\)\s*\{\s*beginCanvasPan/);

  // 2) Wheel pan recovers from stale nativeActive and pans on empty desk background after >= 48ms.
  const routeStart = surfaceJs.indexOf('    const routeCanvasWheel = (ev) => {');
  const routeEnd = surfaceJs.indexOf('\n    const terminalFrameWheelResults', routeStart);
  const routeSrc = surfaceJs.slice(routeStart, routeEnd);
  let now = 1000;
  let pans = 0;
  const wheelSession = { owner: 'entity', entityId: 'card-1', lastTs: 1000, nativeActive: true };
  class FakeElement { closest() { return null; } }
  const ctx = {
    Element: FakeElement,
    performance: { now: () => now },
    WHEEL_SESSION_IDLE_MS: 140,
    wheelSession,
    state: { activeEntityId: 'card-1', cardFullscreen: null },
    wheelScrollGuardOn: () => false,
    shouldAllowActiveEntityScroll: () => false,
    shouldAllowHudScroll: () => false,
    resolveWheelSessionOwner: () => { wheelSession.owner = 'canvas'; wheelSession.entityId = null; },
    resetWheelSession: () => { wheelSession.owner = null; wheelSession.entityId = null; wheelSession.nativeActive = false; },
    panCanvasByWheel: () => { pans += 1; },
    zoomCanvasByWheel: () => {},
  };
  const route = runInNewContext(`${routeSrc}\nrouteCanvasWheel;`, ctx);
  const emptyBg = Object.assign(new FakeElement(), { id: 'egd-canvas-viewport' });

  // Stale nativeActive (>800ms since last event) expires instead of permanently blocking pan.
  now = 1900;
  assert.equal(route({ target: emptyBg, deltaX: 0, deltaY: 24, ctrlKey: false, metaKey: false }), true);
  assert.equal(pans, 1, 'stale nativeActive must expire and pan');

  // Entity session with non-native wheel on empty desk background after 60ms pans smoothly.
  wheelSession.owner = 'entity';
  wheelSession.entityId = 'card-1';
  wheelSession.nativeActive = false;
  wheelSession.lastTs = 2000;
  now = 2060;
  assert.equal(route({ target: emptyBg, deltaX: 12, deltaY: 16, ctrlKey: false, metaKey: false }), true);
  assert.equal(pans, 2, 'empty desk wheel beside active card pans smoothly after 48ms');

  // 3) Space+drag pan-modifier activates on empty canvas and ignores inputs/browsers/buttons.
  const spaceStart = surfaceJs.indexOf('    // Space+drag canvas pan when focus is not inside');
  const spaceEnd = surfaceJs.indexOf("    window.addEventListener('resize',", spaceStart);
  const spaceSrc = surfaceJs.slice(spaceStart, spaceEnd);
  const winListeners = new Map();
  let cursorSyncs = 0;
  const state = { panModifier: false, cardFullscreen: null, surface: { initialBrowserFocus: false } };
  const doc = { activeElement: null, documentElement: { dataset: {} } };
  runInNewContext(spaceSrc, {
    state,
    pan: null,
    document: doc,
    syncPanModeCursor: () => { cursorSyncs += 1; },
    window: {
      addEventListener(type, fn) {
        const list = winListeners.get(type) || [];
        list.push(fn);
        winListeners.set(type, list);
      },
    },
  });
  const fire = (type, ev = {}) => { for (const fn of winListeners.get(type) || []) fn(ev); };

  // Inside an input: Space is NEVER hijacked.
  let prevented = false;
  const inputTarget = { closest: sel => sel.includes('input') ? {} : null };
  doc.activeElement = inputTarget;
  fire('keydown', { code: 'Space', key: ' ', target: inputTarget, preventDefault: () => { prevented = true; } });
  assert.equal(state.panModifier, false);
  assert.equal(prevented, false);

  // On empty desk: Space enables panModifier and keyup clears it.
  const deskTarget = { closest: () => null };
  doc.activeElement = deskTarget;
  fire('keydown', { code: 'Space', key: ' ', target: deskTarget, preventDefault: () => { prevented = true; } });
  assert.equal(state.panModifier, true);
  assert.equal(prevented, true);
  assert.ok(cursorSyncs >= 1);
  fire('keyup', { code: 'Space', key: ' ' });
  assert.equal(state.panModifier, false);
});

// =========================================================================
// 4. Live Resource Gauge Warmup & Hover Refresh
// =========================================================================

test('P0-4: resource monitor warms up CPU in ~1s without extra subprocesses and refreshes on hover', async () => {
  let tick = 0;
  let cpuVal = 100;
  let netCalls = 0;
  let diskIoCalls = 0;
  const mon = createSystemResourceMonitor({
    profilePath: '/synthetic-only',
    platform: 'darwin',
    idleQuietPolling: true,
    hasActiveClients: () => true,
    monotonicNow: () => tick,
    now: () => Date.UTC(2026, 11, 10, 0, 0, 0) + tick,
    readCpus: () => [{ times: { user: cpuVal, nice: 0, sys: 0, idle: cpuVal, irq: 0 } }],
    readTotalMemory: () => 16_000,
    readFreeMemory: () => 8_000,
    readDisk: async () => ({ bsize: 1n, blocks: 1000n, bfree: 500n }),
    readNetwork: async () => { netCalls += 1; return { interface: 'en0', rxBytes: 1000n, txBytes: 500n }; },
    readDiskIo: async () => { diskIoCalls += 1; return [{ id: '0x1', readBytes: 2000n, writeBytes: 500n }]; },
  });

  const s0 = await mon.sample({ detailOpen: false });
  assert.equal(s0.cpu.status, 'warming');
  tick = 1000;
  cpuVal += 25;
  const s1 = await mon.sample({ detailOpen: false });
  assert.equal(s1.cpu.status, 'ok', 'CPU exits warming on 1s poll instead of waiting 2.5s-5s');
  assert.equal(netCalls, 1, 'CPU warmup reuses external network cache without extra subprocesses');
  assert.equal(diskIoCalls, 1, 'CPU warmup reuses external diskIo cache without extra subprocesses');
  mon.close();

  // Client gadget schedules 1000ms warmup retry when cpu.status === 'warming' and refreshes on hover after >=2.5s.
  const start = surfaceJs.indexOf('  const ResourceReadout = ChromeUtils.importESModule(');
  const end = surfaceJs.indexOf('  // ============ Top: Viewport Agenda Rail ============', start);
  const block = surfaceJs.slice(start, end);
  let nowMs = 0;
  const scheduled = [];
  let fetchCount = 0;
  const payloads = [
    {
      version: 1, scope: 'host', sampledAt: new Date().toISOString(),
      cpu: { status: 'warming', percent: null, basis: 'all-logical-cores', intervalMs: null },
      memory: { status: 'ok', percent: 50, usedBytes: 8 * 1024 ** 3, totalBytes: 16 * 1024 ** 3, basis: 'total-minus-os-free' },
      disk: { status: 'ok', percent: 40, usedBytes: 200 * 1024 ** 3, totalBytes: 500 * 1024 ** 3, sampledAt: new Date().toISOString(), target: 'profile-volume' },
      diskIo: { status: 'warming', readBytesPerSecond: null, writeBytesPerSecond: null, intervalMs: null },
      network: { status: 'warming', interface: 'en0', rxBytesPerSecond: null, txBytesPerSecond: null, intervalMs: null },
    },
    {
      version: 1, scope: 'host', sampledAt: new Date().toISOString(),
      cpu: { status: 'ok', percent: 18, basis: 'all-logical-cores', intervalMs: 1000 },
      memory: { status: 'ok', percent: 52, usedBytes: 8.3 * 1024 ** 3, totalBytes: 16 * 1024 ** 3, basis: 'total-minus-os-free' },
      disk: { status: 'ok', percent: 40, usedBytes: 200 * 1024 ** 3, totalBytes: 500 * 1024 ** 3, sampledAt: new Date().toISOString(), target: 'profile-volume' },
      diskIo: { status: 'ok', readBytesPerSecond: 1024, writeBytesPerSecond: 512, intervalMs: 1000 },
      network: { status: 'ok', interface: 'en0', rxBytesPerSecond: 2048, txBytesPerSecond: 1024, intervalMs: 1000 },
    },
  ];
  const makeNode = (tag, props = {}, ...children) => {
    const listeners = new Map();
    const n = {
      tag, className: props.class || '', children: [], attributes: new Map(), hidden: Boolean(props.hidden),
      style: { setProperty() {} }, classList: { toggle() {} },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      appendChild(c) { this.children.push(c); return c; },
      replaceChildren(...c) { this.children = c; },
      addEventListener(t, fn) { listeners.set(t, [...(listeners.get(t) || []), fn]); },
      removeEventListener() {},
      emit(t) { for (const fn of listeners.get(t) || []) fn(); },
      contains() { return false; },
    };
    for (const c of children) if (c != null && typeof c === 'object') n.children.push(c);
    return n;
  };
  const build = new Function('el', 'document', 'window', 'fetch', 'performance', 'ChromeUtils', 'AbortController', 'bridgeUrl', 'idleQuietPollingOn', 'idleQuietPollIntervalMs', 'idleQuietIsWindowOccluded',
    `${block}\nreturn buildResourceGadget;`)(
    makeNode,
    { hidden: false, addEventListener() {}, removeEventListener() {} },
    { setTimeout(fn, delay) { scheduled.push({ fn, delay }); return scheduled.length; }, clearTimeout() {}, addEventListener() {}, removeEventListener() {} },
    async () => { fetchCount += 1; return { ok: true, json: async () => payloads.shift() ?? payloads[0] }; },
    { now: () => nowMs },
    { importESModule: () => ResourceReadout },
    AbortController,
    url => url,
    () => true,
    () => 5000,
    () => false,
  );
  const gadget = build();
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  assert.equal(fetchCount, 1);
  assert.equal(scheduled.at(-1).delay, 1000, 'warming CPU schedules fast 1000ms retry instead of 5000ms');

  // Simulate hover 3s later -> triggers immediate live refresh.
  nowMs = 3000;
  gadget.emit('mouseenter');
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  assert.equal(fetchCount, 2, 'hovering resource gadget after >=2.5s triggers fresh live poll');
});
