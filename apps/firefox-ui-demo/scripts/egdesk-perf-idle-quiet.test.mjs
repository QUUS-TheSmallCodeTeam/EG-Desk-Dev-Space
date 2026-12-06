// w-perf-a (EGDESK_IDLE_QUIET_POLLING (default on) / egdesk.perf.slowResourcePoll (default on)):
// Unit tests, bridge resource monitor subprocess throttling, surface runtime integration
// (closed popup 0 DOM mutations, same-value 0 DOM rewrites, occluded pause, popup-open
// immediate refresh, roving MutationObserver rAF filtering, EventSource(39217) exponential
// backoff + cap + dormant + wake), static invariants, and git-show off-path byte-identity
// + runtime equivalence proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT (EGUARD-safe).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ResourceReadout from '../overlay/resources/EGDeskResourceReadout.sys.mjs';
import { createSystemResourceMonitor } from '../helper/system-resource-monitor.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '29546ec57839c7a9a6eb8439ba54550d2e2fd80a';
const CANDIDATE_COMMIT = 'a5116c6c382ee49fafe9f7cfd49392324790101f';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function isGuardError(err) {
  const msg = String(err?.message || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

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
    if (isGuardError(err)) return { ok: false, guarded: true, reason: 'git blocked by guard (EGUARD)' };
    return { ok: false, guarded: false, reason: String(err?.message || err).split('\n')[0] };
  }
}

function gitShow(commit, relFromApp) {
  const relFromRepo = path.posix.join('apps/firefox-ui-demo', relFromApp);
  const res = safeGit(['show', `${commit}:${relFromRepo}`]);
  if (!res.ok) return res;
  return { ok: true, out: res.out };
}

function extractBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `markers not found: ${startMarker} .. ${endMarker}`);
  return source.slice(start, end);
}

// =========================================================================
// Instrumented Fake DOM for runtime mutation / rAF / EventSource tests
// =========================================================================

function createInstrumentedEnv({ prefSlow = false, initialHidden = false, initialOccluded = false, initialFocused = true } = {}) {
  const mutations = [];
  const logMut = (node, kind, detail = '') => {
    mutations.push({ id: node.id || node.attrs?.class || node.tag, kind, detail, node });
  };

  class TrackedElement {
    constructor(tag, attrs = {}, ...children) {
      this.nodeType = 1;
      this.tag = String(tag || 'div');
      this.tagName = this.tag.toUpperCase();
      this.id = attrs.id || '';
      this.attrs = { ...attrs };
      this.className = attrs.class || '';
      this.children = [];
      this.parentNode = null;
      this.hidden = Boolean(attrs.hidden);
      this.onclick = attrs.onclick || null;
      this._text = null;
      this._title = attrs.title || '';
      this.toggles = {};
      this._styleProps = new Map();
      const rawData = {};
      if (attrs.data && typeof attrs.data === 'object') Object.assign(rawData, attrs.data);
      const self = this;
      this.dataset = new Proxy(rawData, {
        set(target, prop, value) {
          logMut(self, 'dataset', `${String(prop)}=${String(value)}`);
          target[prop] = String(value);
          return true;
        },
        deleteProperty(target, prop) {
          logMut(self, 'dataset-delete', String(prop));
          delete target[prop];
          return true;
        },
      });
      this.classList = {
        toggle(name, value) {
          logMut(self, 'classList', `${name}=${Boolean(value)}`);
          self.toggles[name] = Boolean(value);
        },
        contains(name) { return Boolean(self.toggles[name]); },
      };
      this.style = {
        setProperty(name, value) {
          logMut(self, 'style', `${name}=${String(value)}`);
          self._styleProps.set(name, String(value));
        },
        getPropertyValue(name) { return self._styleProps.get(name) || ''; },
      };
      for (const child of children.flat()) {
        if (child == null) continue;
        if (typeof child === 'object') child.parentNode = this;
        this.children.push(child);
      }
    }
    get textContent() {
      if (this._text !== null) return this._text;
      return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join('');
    }
    set textContent(value) {
      logMut(this, 'textContent', String(value));
      this._text = String(value);
      this.children = [];
    }
    get title() { return this._title; }
    set title(value) {
      logMut(this, 'title', String(value));
      this._title = String(value);
    }
    setAttribute(name, value) {
      logMut(this, 'attr', `${name}=${String(value)}`);
      this.attrs[name] = String(value);
    }
    getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; }
    appendChild(child) {
      logMut(this, 'appendChild', child?.id || child?.tag || 'node');
      if (child && typeof child === 'object') child.parentNode = this;
      this.children.push(child);
      return child;
    }
    replaceChildren(...items) {
      logMut(this, 'replaceChildren', String(items.length));
      this.children = [];
      for (const item of items) {
        if (item && typeof item === 'object') item.parentNode = this;
        this.children.push(item);
      }
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode || null;
      }
      return false;
    }
    focus() {}
  }

  let clock = 1_000_000;
  let nextTimerId = 0;
  const timers = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const addL = (map, name, fn) => {
    if (!map.has(name)) map.set(name, new Set());
    map.get(name).add(fn);
  };
  const remL = (map, name, fn) => { map.get(name)?.delete(fn); };
  const emitL = (map, name, ev = {}) => { for (const fn of [...(map.get(name) || [])]) fn(ev); };

  const rootEl = new TrackedElement('html');
  const document = {
    documentElement: rootEl,
    hidden: initialHidden,
    visibilityState: initialHidden ? 'hidden' : 'visible',
    _focused: initialFocused,
    hasFocus() { return this._focused; },
    addEventListener(name, fn) { addL(docListeners, name, fn); },
    removeEventListener(name, fn) { remL(docListeners, name, fn); },
  };
  const window = {
    STATE_MINIMIZED: 2,
    windowState: 3,
    isFullyOccluded: initialOccluded,
    setTimeout(fn, delay) {
      const id = ++nextTimerId;
      timers.set(id, { id, fn, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(name, fn) { addL(winListeners, name, fn); },
    removeEventListener(name, fn) { remL(winListeners, name, fn); },
  };

  return {
    TrackedElement,
    mutations,
    clearMutations() { mutations.length = 0; },
    mutationsInside(ancestor) { return mutations.filter(m => ancestor.contains(m.node)); },
    timers,
    docListeners,
    winListeners,
    emitDoc(name, ev) { emitL(docListeners, name, ev); },
    emitWin(name, ev) { emitL(winListeners, name, ev); },
    getClock() { return clock; },
    advanceClock(ms) { clock += ms; },
    setClock(ms) { clock = ms; },
    document,
    window,
    servicesRef() { return { prefs: { getPrefType: () => 32, getStringPref: () => prefSlow ? 'on' : 'off' } }; },
    readSurfacePref(key) { return key === 'egdesk.perf.slowResourcePoll' && prefSlow ? 'on' : 'off'; },
    el(tag, attrs, ...children) { return new TrackedElement(tag, attrs, ...children); },
  };
}

// =========================================================================
// A. Pure unit tests (EGDeskSurfaceState.sys.mjs)
// =========================================================================

test('SurfaceState: idleQuietPollingEnabled is default off and strict boolean true', () => {
  assert.equal(SurfaceState.IDLE_QUIET_POLLING_FLAG, 'EGDESK_IDLE_QUIET_POLLING');
  assert.equal(SurfaceState.idleQuietPollingEnabled(undefined), false);
  assert.equal(SurfaceState.idleQuietPollingEnabled({}), false);
  assert.equal(SurfaceState.idleQuietPollingEnabled({ capabilities: {} }), false);
  assert.equal(SurfaceState.idleQuietPollingEnabled({ capabilities: { idleQuietPolling: false } }), false);
  assert.equal(SurfaceState.idleQuietPollingEnabled({ capabilities: { idleQuietPolling: 'on' } }), false);
  assert.equal(SurfaceState.idleQuietPollingEnabled({ capabilities: { idleQuietPolling: 1 } }), false);
  assert.equal(SurfaceState.idleQuietPollingEnabled({ capabilities: { idleQuietPolling: true } }), true);
});

test('SurfaceState: computeIdleQuietPollMs slows when closed/unfocused and pauses when occluded', () => {
  assert.equal(SurfaceState.computeIdleQuietPollMs({ detailOpen: true, occluded: false, focused: true }), 3000);
  assert.equal(SurfaceState.computeIdleQuietPollMs({ detailOpen: false, occluded: false, focused: true }), 5000);
  assert.equal(SurfaceState.computeIdleQuietPollMs({ detailOpen: false, occluded: false, focused: false }), 10000);
  assert.equal(SurfaceState.computeIdleQuietPollMs({ detailOpen: true, occluded: true, focused: true }), null);
  assert.equal(SurfaceState.computeIdleQuietPollMs({ detailOpen: false, occluded: true, focused: false }), null);
});

test('SurfaceState: computeIdleQuietReconnect applies exponential backoff, cap, and dormant state', () => {
  const expected = [1200, 2400, 5000, 10000, 30000, 60000];
  for (let i = 1; i <= expected.length; i += 1) {
    assert.deepEqual(
      SurfaceState.computeIdleQuietReconnect({ consecutiveFailures: i, occluded: false }),
      { delayMs: expected[i - 1], dormant: false, reason: 'backoff' },
    );
  }
  assert.deepEqual(
    SurfaceState.computeIdleQuietReconnect({ consecutiveFailures: 7, occluded: false }),
    { delayMs: null, dormant: true, reason: 'max-failures' },
  );
  assert.deepEqual(
    SurfaceState.computeIdleQuietReconnect({ consecutiveFailures: 1, occluded: true }),
    { delayMs: null, dormant: true, reason: 'occluded' },
  );
  assert.equal(SurfaceState.canIdleQuietWakeRetry({ dormant: false, occluded: false, nowMs: 100000, lastAttemptAt: 0 }), false);
  assert.equal(SurfaceState.canIdleQuietWakeRetry({ dormant: true, occluded: true, nowMs: 100000, lastAttemptAt: 0 }), false);
  assert.equal(SurfaceState.canIdleQuietWakeRetry({ dormant: true, occluded: false, nowMs: 30000, lastAttemptAt: 0 }), false);
  assert.equal(SurfaceState.canIdleQuietWakeRetry({ dormant: true, occluded: false, nowMs: 60000, lastAttemptAt: 0 }), true);
  assert.equal(SurfaceState.canIdleQuietWakeRetry({ dormant: true, occluded: false, nowMs: 1000, lastAttemptAt: -Infinity }), true);
});

test('SurfaceState: isRovingMutationRelevant ignores resource text nodes and catches button changes', () => {
  const textNode = { nodeType: 3 };
  const spanCell = { nodeType: 1, matches: () => false, querySelector: () => null };
  const buttonNode = { nodeType: 1, matches: sel => sel.includes('button'), querySelector: () => null };
  const buttonHost = { nodeType: 1, matches: () => false, querySelector: sel => (sel.includes('button') ? buttonNode : null) };

  assert.equal(SurfaceState.isRovingMutationRelevant([]), false);
  assert.equal(SurfaceState.isRovingMutationRelevant([{ type: 'childList', addedNodes: [textNode], removedNodes: [textNode] }]), false);
  assert.equal(SurfaceState.isRovingMutationRelevant([{ type: 'childList', addedNodes: [spanCell], removedNodes: [] }]), false);
  assert.equal(SurfaceState.isRovingMutationRelevant([{ type: 'attributes', target: spanCell }]), false);
  assert.equal(SurfaceState.isRovingMutationRelevant([{ type: 'childList', addedNodes: [buttonNode], removedNodes: [] }]), true);
  assert.equal(SurfaceState.isRovingMutationRelevant([{ type: 'childList', addedNodes: [], removedNodes: [buttonHost] }]), true);
  assert.equal(SurfaceState.isRovingMutationRelevant([{ type: 'attributes', target: buttonNode }]), true);
  assert.equal(SurfaceState.isRovingMutationRelevant([{ type: 'attributes', target: buttonHost }]), true);
});

// =========================================================================
// B. Bridge monitor: external process reduction, no-client/occluded skip, popup open
// =========================================================================

test('system-resource-monitor: idleQuietPolling cuts external counter process calls, skips when occluded or no clients, refreshes on detailOpen', async () => {
  let tick = 0;
  let cpuVal = 100;
  let rx = 1_000n;
  let read = 2_000n;
  let netCalls = 0;
  let diskIoCalls = 0;
  let activeClients = true;

  const makeDeps = (quiet) => ({
    profilePath: '/synthetic-only',
    platform: 'darwin',
    idleQuietPolling: quiet,
    hasActiveClients: quiet ? () => activeClients : null,
    monotonicNow: () => tick,
    now: () => Date.UTC(2026, 11, 6, 0, 0, 0) + tick,
    readCpus: () => [{ times: { user: cpuVal, nice: 0, sys: 0, idle: cpuVal, irq: 0 } }],
    readTotalMemory: () => 16_000,
    readFreeMemory: () => 8_000,
    readDisk: async () => ({ bsize: 1n, blocks: 1000n, bfree: 500n }),
    readNetwork: async () => { netCalls += 1; return { interface: 'en0', rxBytes: rx, txBytes: 500n }; },
    readDiskIo: async () => { diskIoCalls += 1; return [{ id: '0x1', readBytes: read, writeBytes: 500n }]; },
  });

  // Baseline off-path: 15 one-second samples spawn netstat + ioreg 15 times each (30 total).
  const offMon = createSystemResourceMonitor(makeDeps(false));
  for (let s = 0; s < 15; s += 1) {
    tick = s * 1000;
    cpuVal += 10;
    rx += 1000n;
    read += 1000n;
    await offMon.sample();
  }
  const offTotal = netCalls + diskIoCalls;
  assert.equal(offTotal, 30);
  offMon.close();

  // On-path: 15 one-second idle samples (detail closed) -> drastic reduction (<= 4 total vs 30).
  tick = 0; cpuVal = 100; rx = 1_000n; read = 2_000n; netCalls = 0; diskIoCalls = 0;
  const onMon = createSystemResourceMonitor(makeDeps(true));
  for (let s = 0; s < 15; s += 1) {
    tick = s * 1000;
    cpuVal += 10;
    rx += 1000n;
    read += 1000n;
    await onMon.sample({ detailOpen: false, occluded: false });
  }
  const onIdleTotal = netCalls + diskIoCalls;
  assert.ok(onIdleTotal <= 4, `expected <= 4 external counter calls in 15s idle, got ${onIdleTotal}`);
  assert.ok(onIdleTotal < offTotal / 5, `expected >80% reduction (${onIdleTotal} vs ${offTotal})`);

  // Occluded and no-client samples perform 0 external process spawns; within idleCounterIntervalMs return cached,
  // and after idleCounterIntervalMs refresh in-process sampledAt/cpu/memory while STILL skipping external subprocesses (Low #5).
  const beforeQuietSkip = netCalls + diskIoCalls;
  tick = 16_000;
  const occSample = await onMon.sample({ detailOpen: false, occluded: true });
  assert.equal(netCalls + diskIoCalls, beforeQuietSkip, 'occluded poll must not spawn external processes');
  activeClients = false;
  tick = 45_000;
  cpuVal += 20;
  const noClientFresh = await onMon.sample({ detailOpen: false, occluded: false });
  assert.equal(netCalls + diskIoCalls, beforeQuietSkip, 'no-client poll must not spawn external processes even after idleCounterIntervalMs');
  assert.notEqual(noClientFresh.sampledAt, occSample.sampledAt, 'no-client poll after idleCounterIntervalMs refreshes sampledAt so client does not discard stale');

  // Opening detail popup immediately triggers a fresh external counter read (even while activeClients=false).
  tick = 46_000;
  rx += 5000n;
  read += 5000n;
  const detailSample = await onMon.sample({ detailOpen: true, occluded: false });
  assert.equal(netCalls + diskIoCalls, beforeQuietSkip + 2, 'detailOpen refreshes network + diskIo');
  assert.equal(detailSample.version, 1);
  onMon.close();
});

test('system-resource-monitor (High #2): detailOpen bypasses minIntervalMs non-detail/warming cache and upgrades in-flight idle sample', async () => {
  let tick = 0;
  let cpuVal = 100;
  let rx = 1_000n;
  let read = 2_000n;
  let netCalls = 0;
  let diskIoCalls = 0;
  let holdDisk = null;

  const mon = createSystemResourceMonitor({
    profilePath: '/synthetic-only',
    platform: 'darwin',
    idleQuietPolling: true,
    hasActiveClients: () => true,
    monotonicNow: () => tick,
    now: () => Date.UTC(2026, 11, 6, 0, 0, 0) + tick,
    readCpus: () => [{ times: { user: cpuVal, nice: 0, sys: 0, idle: cpuVal, irq: 0 } }],
    readTotalMemory: () => 16_000,
    readFreeMemory: () => 8_000,
    readDisk: async () => {
      if (holdDisk) await holdDisk;
      return { bsize: 1n, blocks: 1000n, bfree: 500n };
    },
    readNetwork: async () => { netCalls += 1; return { interface: 'en0', rxBytes: rx, txBytes: 500n }; },
    readDiskIo: async () => { diskIoCalls += 1; return [{ id: '0x1', readBytes: read, writeBytes: 500n }]; },
  });

  // 1) Exact review repro: t=0 idle (warming) -> t=5000 idle (reuses warming) -> t=5100 detailOpen (within 750ms minIntervalMs).
  const s0 = await mon.sample({ detailOpen: false });
  assert.equal(s0.network.status, 'warming');
  tick = 5000; cpuVal += 10; rx += 5000n; read += 5000n;
  const s1 = await mon.sample({ detailOpen: false });
  assert.equal(s1.network.status, 'warming');
  assert.equal(netCalls, 1);
  tick = 5100; rx += 1000n; read += 1000n;
  const s2 = await mon.sample({ detailOpen: true });
  assert.notEqual(s2, s1, 'detailOpen must not return stale/warming non-detail cached object');
  assert.equal(netCalls, 2, 'detailOpen triggers fresh network counter read');
  assert.equal(diskIoCalls, 2, 'detailOpen triggers fresh diskIo counter read');
  assert.equal(s2.network.status, 'ok');
  assert.equal(s2.diskIo.status, 'ok');

  // 2) In-flight non-detail poll when detailOpen arrives: waits for idle inFlight, then forces detailOpen collect.
  tick = 40_000; // expire 30s storage cache so readDisk runs and pauses in-flight
  cpuVal += 10; rx += 2000n; read += 2000n;
  let releaseDisk = null;
  holdDisk = new Promise(resolve => { releaseDisk = resolve; });
  const idleInFlight = mon.sample({ detailOpen: false });
  await new Promise(resolve => setImmediate(resolve)); // let idle counter reads finish at t=40000 while readDisk stays in-flight
  tick = 40_500; rx += 4000n; read += 4000n;
  const detailUpgrade = mon.sample({ detailOpen: true });
  holdDisk = null;
  releaseDisk();
  const [idleRes, detailRes] = await Promise.all([idleInFlight, detailUpgrade]);
  assert.notEqual(detailRes, idleRes, 'detailOpen arriving during non-detail inFlight must collect fresh detail sample');
  assert.equal(netCalls, 4, 'idle collect + forced detailOpen collect both ran');
  assert.equal(diskIoCalls, 4);
  assert.equal(detailRes.network.status, 'ok');
  assert.equal(detailRes.diskIo.status, 'ok');
  mon.close();
});

// =========================================================================
// C. Surface integration: closed popup 0 DOM mutations, same-value 0 rewrites,
//    occluded pause, popup-open immediate refresh, MutationObserver rAF, EventSource backoff
// =========================================================================

test('overlay resource gadget (on): 0 closed-popup DOM mutations, 0 same-value rewrites, occluded pause, and immediate popup-open refresh', async () => {
  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  const v9Block = extractBetween(surfaceJs, '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN', '  // EGD-DESIGN-V9-IDLEQUIET-JS-END');
  const gadgetBlock = extractBetween(surfaceJs, '  // Four compact host-resource readouts', '  // ============ Top: Viewport Agenda Rail');

  for (const mode of ['capability', 'pref']) {
    const env = createInstrumentedEnv({ prefSlow: mode === 'pref' });
    const fetches = [];
    let currentPayload = {
      version: 1,
      scope: 'host',
      sampledAt: new Date(env.getClock()).toISOString(),
      cpu: { status: 'ok', percent: 25, basis: 'all-logical-cores', intervalMs: 1000 },
      memory: { status: 'ok', usedBytes: 950, totalBytes: 1000, percent: 95, basis: 'total-minus-os-free' },
      disk: { status: 'ok', usedBytes: 1024, totalBytes: 2048, percent: 50, target: 'profile-volume', sampledAt: new Date(env.getClock()).toISOString() },
      diskIo: { status: 'ok', readBytesPerSecond: 1024, writeBytesPerSecond: 2048, intervalMs: 1000 },
      network: { status: 'ok', interface: 'en0', rxBytesPerSecond: 3072, txBytesPerSecond: 4096, intervalMs: 1000 },
    };

    const ctx = {
      SurfaceState,
      state: { codex: {} },
      bridgeUrl: u => u,
      servicesRef: env.servicesRef,
      readSurfacePref: env.readSurfacePref,
      document: env.document,
      window: env.window,
      performance: { now: () => env.getClock() },
      Date: class FakeDate extends Date {
        static now() { return env.getClock(); }
      },
      AbortController,
      ChromeUtils: { importESModule: () => ResourceReadout },
      el: env.el,
      fetch: async (url) => {
        fetches.push(url);
        return { ok: true, json: async () => currentPayload };
      },
    };

    runInNewContext(
      `${v9Block}\n${gadgetBlock}\nglobalThis.makeGadget = buildResourceGadget; globalThis.applyBridge = bridgeIdleQuietPollingField;`,
      ctx,
    );
    if (mode === 'capability') ctx.applyBridge({ capabilities: { idleQuietPolling: true } });

    const gadget = ctx.makeGadget();
    await new Promise(resolve => setImmediate(resolve));
    const detail = gadget.children.at(-1);
    assert.equal(detail.id, 'egd-resource-detail');
    assert.equal(detail.hidden, true);
    assert.equal(fetches.length, 1);
    assert.equal(fetches[0], 'http://127.0.0.1:39218/system/resources');
    // Closed focused idle poll interval is 5000ms (not 1000ms).
    assert.deepEqual([...env.timers.values()].map(t => t.delay), [5000], `mode=${mode} idle delay`);

    // 1) Next poll with DIFFERENT throughput & CPU while popup is CLOSED -> 0 mutations inside #egd-resource-detail!
    env.clearMutations();
    env.advanceClock(5000);
    currentPayload = {
      ...currentPayload,
      sampledAt: new Date(env.getClock()).toISOString(),
      cpu: { status: 'ok', percent: 33, basis: 'all-logical-cores', intervalMs: 1000 },
      diskIo: { status: 'ok', readBytesPerSecond: 8192, writeBytesPerSecond: 4096, intervalMs: 1000 },
      network: { status: 'ok', interface: 'en0', rxBytesPerSecond: 9999, txBytesPerSecond: 8888, intervalMs: 1000 },
    };
    const [t1Id, t1] = [...env.timers.entries()][0];
    env.timers.delete(t1Id);
    t1.fn();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(env.mutationsInside(detail).length, 0, `mode=${mode}: closed #egd-resource-detail must have 0 DOM mutations`);

    // 2) Next poll with IDENTICAL values -> 0 DOM mutations in buildResourceGadget!
    env.clearMutations();
    env.advanceClock(5000);
    currentPayload = { ...currentPayload, sampledAt: new Date(env.getClock()).toISOString() };
    const [t2Id, t2] = [...env.timers.entries()][0];
    env.timers.delete(t2Id);
    t2.fn();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(env.mutations.length, 0, `mode=${mode}: identical sample must cause 0 DOM mutations in buildResourceGadget, got ${JSON.stringify(env.mutations.map(m => [m.id, m.kind, m.detail]))}`);

    // 3) Unfocused window slows poll interval to 10000ms.
    env.document._focused = false;
    env.advanceClock(5000);
    currentPayload = { ...currentPayload, sampledAt: new Date(env.getClock()).toISOString() };
    const [t3Id, t3] = [...env.timers.entries()][0];
    env.timers.delete(t3Id);
    t3.fn();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...env.timers.values()].map(t => t.delay), [10000], `mode=${mode}: unfocused delay is 10000ms`);

    // 4) Occluded window pauses polling and produces 0 fetches and 0 DOM mutations.
    env.clearMutations();
    env.window.isFullyOccluded = true;
    env.emitWin('occlusionstatechange');
    assert.equal(env.timers.size, 0, `mode=${mode}: occluded pauses timers`);
    assert.equal(env.mutations.length, 0, `mode=${mode}: occluded causes 0 DOM mutations`);
    const fetchesBeforeOpen = fetches.length;

    // 5) Un-occlude + click disk button to open popup -> immediately renders detail AND fetches ?detail=1 with 3000ms interval.
    env.window.isFullyOccluded = false;
    env.document._focused = true;
    env.advanceClock(2000);
    currentPayload = {
      ...currentPayload,
      sampledAt: new Date(env.getClock()).toISOString(),
      diskIo: { status: 'ok', readBytesPerSecond: 16384, writeBytesPerSecond: 2048, intervalMs: 1000 },
    };
    const diskBtn = gadget.children[2];
    diskBtn.onclick({ stopPropagation() {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(detail.hidden, false);
    assert.equal(fetches.length, fetchesBeforeOpen + 1, `mode=${mode}: opening popup triggers immediate refresh`);
    assert.equal(fetches.at(-1), 'http://127.0.0.1:39218/system/resources?detail=1');
    assert.deepEqual([...env.timers.values()].map(t => t.delay), [3000], `mode=${mode}: open popup uses 3000ms interval`);
    const detailText = detail.textContent;
    assert.match(detailText, /16\.0/, `mode=${mode}: opened popup displays fresh disk I/O`);
  }
});

test('overlay resource gadget (Medium #3): opening popup 8.5s after unfocused 10s poll keeps valid snapshot and never flickers unavailable', async () => {
  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  const v9Block = extractBetween(surfaceJs, '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN', '  // EGD-DESIGN-V9-IDLEQUIET-JS-END');
  const gadgetBlock = extractBetween(surfaceJs, '  // Four compact host-resource readouts', '  // ============ Top: Viewport Agenda Rail');

  const env = createInstrumentedEnv({ initialFocused: false });
  const fetches = [];
  let holdNextFetch = null;
  let currentPayload = {
    version: 1,
    scope: 'host',
    sampledAt: new Date(env.getClock()).toISOString(),
    cpu: { status: 'ok', percent: 25, basis: 'all-logical-cores', intervalMs: 1000 },
    memory: { status: 'ok', usedBytes: 600, totalBytes: 1000, percent: 60, basis: 'total-minus-os-free' },
    disk: { status: 'ok', usedBytes: 1024, totalBytes: 2048, percent: 50, target: 'profile-volume', sampledAt: new Date(env.getClock()).toISOString() },
    diskIo: { status: 'ok', readBytesPerSecond: 1024, writeBytesPerSecond: 2048, intervalMs: 1000 },
    network: { status: 'ok', interface: 'en0', rxBytesPerSecond: 3072, txBytesPerSecond: 4096, intervalMs: 1000 },
  };

  const ctx = {
    SurfaceState,
    state: { codex: {} },
    bridgeUrl: u => u,
    servicesRef: env.servicesRef,
    readSurfacePref: env.readSurfacePref,
    document: env.document,
    window: env.window,
    performance: { now: () => env.getClock() },
    Date: class FakeDate extends Date { static now() { return env.getClock(); } },
    AbortController,
    ChromeUtils: { importESModule: () => ResourceReadout },
    el: env.el,
    fetch: async (url) => {
      fetches.push(url);
      if (holdNextFetch) await holdNextFetch;
      return { ok: true, json: async () => currentPayload };
    },
  };

  runInNewContext(`${v9Block}\n${gadgetBlock}\nglobalThis.makeGadget = buildResourceGadget; globalThis.applyBridge = bridgeIdleQuietPollingField;`, ctx);
  ctx.applyBridge({ capabilities: { idleQuietPolling: true } });

  const gadget = ctx.makeGadget();
  await new Promise(resolve => setImmediate(resolve));
  const detail = gadget.children.at(-1);
  assert.deepEqual([...env.timers.values()].map(t => t.delay), [10000]);

  // 8.5s into the 10s unfocused window: hold ?detail=1 fetch so we inspect immediate synchronous click render!
  env.advanceClock(8500);
  let releaseFetch = null;
  holdNextFetch = new Promise(resolve => { releaseFetch = resolve; });
  const cpuBtn = gadget.children[0];
  cpuBtn.onclick({ stopPropagation() {} });
  const immediateText = detail.textContent;
  assert.doesNotMatch(immediateText, /측정할 수 없음/, 'must not flicker unavailable at 8.5s after unfocused 10s poll');
  assert.match(immediateText, /25/, 'retains valid CPU reading while ?detail=1 fetch is in-flight');
  assert.equal(fetches.at(-1), 'http://127.0.0.1:39218/system/resources?detail=1');

  // Resolve in-flight fetch, close popup, advance > 20s so snapshot truly expires, then re-open -> shows warming (not unavailable).
  holdNextFetch = null;
  releaseFetch();
  await new Promise(resolve => setImmediate(resolve));
  cpuBtn.onclick({ stopPropagation() {} }); // close
  env.advanceClock(20_000);
  holdNextFetch = new Promise(resolve => { releaseFetch = resolve; });
  cpuBtn.onclick({ stopPropagation() {} }); // re-open while expired
  const expiredOpenText = detail.textContent;
  assert.doesNotMatch(expiredOpenText, /측정할 수 없음/, 'pending detail refresh before render prevents unavailable flicker');
  assert.match(expiredOpenText, /측정 준비 중/, 'shows warming status while fresh detail fetch is pending');
  holdNextFetch = null;
  releaseFetch();
  await new Promise(resolve => setImmediate(resolve));
});

test('overlay roving MutationObserver (on): ignores resource numeric text mutations (0 rAF) and fires rAF on button changes', () => {
  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  const v9Block = extractBetween(surfaceJs, '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN', '  // EGD-DESIGN-V9-IDLEQUIET-JS-END');
  const arrowBlock = extractBetween(surfaceJs, '  function installArrowRowKeys() {', '  function boot() {');

  const observers = [];
  const rafQueue = [];
  let syncCalls = 0;

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe() {}
    disconnect() {}
  }

  const bar = { id: 'egd-desk-rail' };
  const ctx = {
    SurfaceState,
    state: { codex: {} },
    ARROW_ROW_ITEMS: 'button, [role="button"]',
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; },
    syncRovingGroupsWithin() { syncCalls += 1; },
    handleArrowRowKeydown() {},
    handleRovingFocusIn() {},
    hideKeyboardTooltip() {},
    prepareWindowKeyboard() {},
    servicesRef: () => ({ prefs: { getPrefType: () => 32, getStringPref: () => 'off' } }),
    window: { addEventListener() {}, removeEventListener() {} },
    document: { getElementById: id => (id === 'egd-desk-rail' ? bar : null) },
  };

  runInNewContext(`${v9Block}\n${arrowBlock}\nglobalThis.install = installArrowRowKeys; globalThis.applyBridge = bridgeIdleQuietPollingField;`, ctx);
  ctx.applyBridge({ capabilities: { idleQuietPolling: true } });
  ctx.install();
  assert.equal(observers.length, 1);

  // Resource cell text mutation -> 0 rAF calls.
  observers[0].cb([{ type: 'childList', addedNodes: [{ nodeType: 3 }], removedNodes: [{ nodeType: 3 }] }]);
  assert.equal(rafQueue.length, 0, 'text-node mutation inside #egd-desk-rail must schedule 0 rAF');

  // Adding a real button -> 1 rAF call.
  observers[0].cb([{ type: 'childList', addedNodes: [{ nodeType: 1, matches: sel => sel.includes('button'), querySelector: () => null }], removedNodes: [] }]);
  assert.equal(rafQueue.length, 1, 'button addition must schedule 1 rAF');
  rafQueue.shift()();
  assert.ok(syncCalls >= 2);
});

test('overlay EventSource(39217) (on): exponential backoff, cap, dormant sleep (0 timers), and cooldown-guarded wake retry', () => {
  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  const v9Block = extractBetween(surfaceJs, '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN', '  // EGD-DESIGN-V9-IDLEQUIET-JS-END');
  const bridgeBlock = extractBetween(surfaceJs, '  function installNativeGestureHelperBridge() {', '  function createCodexMessage(');

  const env = createInstrumentedEnv();
  env.document.documentElement.dataset.egdRuntimeDiagnostics = 'true';
  const sources = [];

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closed = false;
      sources.push(this);
    }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    close() { this.closed = true; }
    emit(name, ev = {}) { this.listeners.get(name)?.(ev); }
  }

  const ctx = {
    TAG: '[test]',
    SurfaceState,
    state: { codex: {} },
    EventSource: FakeEventSource,
    document: env.document,
    window: env.window,
    el: env.el,
    servicesRef: env.servicesRef,
    readSurfacePref: env.readSurfacePref,
    Date: class FakeDate extends Date {
      static now() { return env.getClock(); }
    },
    console: { warn() {} },
  };

  runInNewContext(`${v9Block}\n${bridgeBlock}\nglobalThis.install = installNativeGestureHelperBridge; globalThis.applyBridge = bridgeIdleQuietPollingField;`, ctx);
  ctx.applyBridge({ capabilities: { idleQuietPolling: true } });
  ctx.install();

  const delays = [];
  for (let i = 0; i < 6; i += 1) {
    sources.at(-1).onerror();
    assert.equal(env.timers.size, 1);
    const [tid, entry] = [...env.timers.entries()][0];
    delays.push(entry.delay);
    env.timers.delete(tid);
    env.advanceClock(entry.delay);
    entry.fn();
  }
  assert.deepEqual(delays, [1200, 2400, 5000, 10000, 30000, 60000]);

  // 7th consecutive failure enters dormant state with 0 timers.
  sources.at(-1).onerror();
  assert.equal(env.timers.size, 0, 'dormant state must have 0 pending reconnect timers');
  const statusEl = env.document.documentElement.children.find(c => c.id === 'egd-input-helper-status');
  assert.equal(statusEl.textContent, SurfaceState.IDLE_QUIET_COPY.helperDormantStatus);

  // User focus/input inside cooldown (< 60s) must NOT spawn new EventSource.
  const countAtDormant = sources.length;
  env.advanceClock(10_000);
  env.emitWin('focus');
  env.emitDoc('pointerdown');
  env.emitDoc('keydown');
  assert.equal(sources.length, countAtDormant, 'events inside cooldown must not retry');

  // After cooldown (>= 60s), focus triggers a single retry; ready resets backoff cleanly.
  env.advanceClock(55_000);
  env.emitWin('focus');
  assert.equal(sources.length, countAtDormant + 1, 'focus after cooldown retries once');
  sources.at(-1).emit('ready');
  assert.equal(statusEl.textContent, '입력 보조: 켜짐');

  // After recovery, a fresh failure restarts from 1200ms (not dormant).
  sources.at(-1).onerror();
  assert.deepEqual([...env.timers.values()].map(t => t.delay), [1200]);

  // Medium #4a: unload clears pending retryTimer, closes active source, unbinds wake listeners, and blocks future reconnects.
  env.emitWin('unload');
  assert.equal(env.timers.size, 0, 'unload must clear pending retryTimer');
  const countAtUnload = sources.length;
  env.advanceClock(120_000);
  env.emitWin('focus');
  env.emitWin('occlusionstatechange');
  assert.equal(sources.length, countAtUnload, 'after unload no new EventSource is created');
});

test('overlay EventSource(39217) (Medium #4): occlusionstatechange wakes occluded dormant bridge and unload closes open source', () => {
  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  const v9Block = extractBetween(surfaceJs, '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN', '  // EGD-DESIGN-V9-IDLEQUIET-JS-END');
  const bridgeBlock = extractBetween(surfaceJs, '  function installNativeGestureHelperBridge() {', '  function createCodexMessage(');

  const env = createInstrumentedEnv({ initialOccluded: true });
  const sources = [];
  class FakeEventSource {
    constructor(url) { this.url = url; this.listeners = new Map(); this.closed = false; sources.push(this); }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    close() { this.closed = true; }
  }
  const ctx = {
    TAG: '[test]',
    SurfaceState,
    state: { codex: {} },
    EventSource: FakeEventSource,
    document: env.document,
    window: env.window,
    el: env.el,
    servicesRef: env.servicesRef,
    readSurfacePref: env.readSurfacePref,
    Date: class FakeDate extends Date { static now() { return env.getClock(); } },
    console: { warn() {} },
  };

  runInNewContext(`${v9Block}\n${bridgeBlock}\nglobalThis.install = installNativeGestureHelperBridge; globalThis.applyBridge = bridgeIdleQuietPollingField;`, ctx);
  ctx.applyBridge({ capabilities: { idleQuietPolling: true } });
  ctx.install();

  // Fail while occluded -> enters occluded dormant state immediately (0 timers).
  sources.at(-1).onerror();
  assert.equal(env.timers.size, 0);
  const countOccluded = sources.length;

  // Un-occlude and emit occlusionstatechange (without focus/click/key) -> reconnects immediately!
  env.window.isFullyOccluded = false;
  env.emitWin('occlusionstatechange');
  assert.equal(sources.length, countOccluded + 1, 'occlusionstatechange wakes occluded dormant EventSource immediately');

  // Unload while EventSource is open closes it and prevents reconnect on subsequent onerror.
  const openSource = sources.at(-1);
  assert.equal(openSource.closed, false);
  env.emitWin('unload');
  assert.equal(openSource.closed, true, 'unload must close active EventSource');
  openSource.onerror();
  assert.equal(env.timers.size, 0, 'onerror after unload must not schedule reconnect');
});

// =========================================================================
// D. Static invariants: BRIDGE_COMPOSITION, single pref, single copy, V9 hook scope
// =========================================================================

test('static invariants: BRIDGE_COMPOSITION, bridge capability, single slowResourcePoll pref, single copy constant, V9 hook scope', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_IDLE_QUIET_POLLING'));
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_IDLE_QUIET_POLLING').length, 1);

  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  assert.match(bridgeSrc, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_IDLE_QUIET_POLLING\) \? \{ idleQuietPolling: true \} : \{\}\),/);

  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.equal(surfaceJs.split("readDefaultOnPerfPref('egdesk.perf.slowResourcePoll')").length - 1, 1);
  assert.equal(surfaceJs.split('const IDLE_QUIET_COPY =').length - 1, 1);
  const v9Block = extractBetween(surfaceJs, '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN', '  // EGD-DESIGN-V9-IDLEQUIET-JS-END');
  assert.doesNotMatch(v9Block, /egd-design-virtual/, 'must not inspect design-virtual CSS class directly');

  const { problems } = scopeProblems(surfaceJs);
  assert.deepEqual(problems, []);
});

// =========================================================================
// E. Off-path byte-identity & runtime equivalence via git show (BASE_COMMIT vs CANDIDATE_COMMIT, EGUARD-safe)
// =========================================================================

test('off-path byte-identity & runtime equivalence via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', async (t) => {
  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (diffFiles.guarded) return t.skip(diffFiles.reason);
  assert.ok(diffFiles.ok, diffFiles.reason);

  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/helper/system-resource-monitor.mjs',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  // 1. egdesk-real-engine-check.mjs outside BRIDGE_COMPOSITION entry is byte-identical to B
  const baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  const candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  assert.ok(baseCheck.ok && candCheck.ok);
  const stripCheck = src => src.replace(/\n           'EGDESK_IDLE_QUIET_POLLING',[^\n]*/, '');
  assert.equal(stripCheck(candCheck.out), baseCheck.out, 'egdesk-real-engine-check.mjs outside flag is byte-identical to B');

  // 2. EGDeskSurfaceState.sys.mjs outside flag block is byte-identical to B
  const baseState = gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  const candState = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  assert.ok(baseState.ok && candState.ok);
  const stripState = src => src.replace(/\n\n\/\/ EGDESK_IDLE_QUIET_POLLING-BEGIN[\s\S]*?\/\/ EGDESK_IDLE_QUIET_POLLING-END/, '');
  assert.equal(stripState(candState.out), baseState.out, 'EGDeskSurfaceState.sys.mjs outside flag block is byte-identical to B');

  // 3. codex-bridge-server.mjs outside flag lines is byte-identical to B
  const baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
  const candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
  assert.ok(baseBridge.ok && candBridge.ok);
  const stripBridge = src => src
    .replace(
      /const systemResourceMonitor = createSystemResourceMonitor\(\{\n  profilePath: dataDir,\n  \.\.\.\(process\.env\.EGDESK_IDLE_QUIET_POLLING === 'on'[^\n]*\n\}\)/,
      'const systemResourceMonitor = createSystemResourceMonitor({ profilePath: dataDir })',
    )
    .replace(
      /\n      const idleQuietSampleOpts = process\.env\.EGDESK_IDLE_QUIET_POLLING === 'on'[^\n]*\n      sendJson\(res, 200, await systemResourceMonitor\.sample\(idleQuietSampleOpts\)\)/,
      '\n      sendJson(res, 200, await systemResourceMonitor.sample())',
    )
    .replace(
      /\n        \/\/ Idle quiet polling \(EGDESK_IDLE_QUIET_POLLING[^\n]*\n        \.\.\.\(process\.env\.EGDESK_IDLE_QUIET_POLLING === 'on' \? \{ idleQuietPolling: true \} : \{\}\),/,
      '',
    );
  assert.equal(stripBridge(candBridge.out), baseBridge.out, 'codex-bridge-server.mjs outside flag is byte-identical to B');

  // 4. system-resource-monitor.mjs outside flag blocks/lines is byte-identical to B
  const baseMon = gitShow(BASE_COMMIT, 'helper/system-resource-monitor.mjs');
  const candMon = gitShow(CANDIDATE_COMMIT, 'helper/system-resource-monitor.mjs');
  assert.ok(baseMon.ok && candMon.ok);
  const stripMon = src => src
    .replace(/\/\/ EGDESK_IDLE_QUIET_POLLING-BEGIN[\s\S]*?\/\/ EGDESK_IDLE_QUIET_POLLING-END\n\n/, '')
    .replace(/\n[ \t]*\/\/ EGDESK_IDLE_QUIET_POLLING-BEGIN[\s\S]*?\/\/ EGDESK_IDLE_QUIET_POLLING-END/g, '')
    .replace(/\n[^\n]*\/\/ EGDESK_IDLE_QUIET_POLLING \(default off\)[^\n]*/g, '')
    .replace('async function collect(sampleOpts = null) {', 'async function collect() {')
    .replace('sample(options = null) {', 'sample() {');
  assert.equal(stripMon(candMon.out), baseMon.out, 'system-resource-monitor.mjs outside flag is byte-identical to B');

  // 5. eg-desk-surface.uc.js: all existing top-level functions keep their exact first body line,
  //    and code outside V9 section + guarded EGDESK_IDLE_QUIET_POLLING hooks matches B.
  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.ok(baseJs.ok && candJs.ok);

  const firstLines = src => {
    const lines = src.split('\n');
    const map = new Map();
    lines.forEach((line, i) => {
      const m = /^  (?:async )?function ([A-Za-z0-9_$]+)\(.*\{\s*$/.exec(line);
      if (m && i + 1 < lines.length && !map.has(m[1])) map.set(m[1], lines[i + 1]);
    });
    return map;
  };
  const baseFirst = firstLines(baseJs.out);
  const candFirst = firstLines(candJs.out);
  for (const [fn, line] of baseFirst.entries()) {
    assert.equal(candFirst.get(fn), line, `first line of ${fn} must remain unchanged from B`);
  }

  const stripSurfaceJs = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-IDLEQUIET-JS-END/, '')
    .replace(
      "    const pollMs = (() => { try { return (typeof perfSlowResourcePollEnabled === 'function' && perfSlowResourcePollEnabled()) ? 3000 : 1000; } catch { return 1000; } })(); // EGDESK_IDLE_QUIET_POLLING (default off)",
      "    const pollMs = (() => { try { return readSurfacePref('egdesk.perf.slowResourcePoll') === 'on' ? 3000 : 1000; } catch { return 1000; } })();",
    )
    .replace(
      '      if (!Number.isFinite(sampleTime) || age > limitMs || age < -2000) snapshot = null;',
      '      if (!Number.isFinite(sampleTime) || age > staleMs || age < -2000) snapshot = null;',
    )
    .replace(
      '        if (!quietActive || opened) ResourceReadout.syncValue(overviewValues.get(spec.id), overviewModel(spec), makeCell); // EGDESK_IDLE_QUIET_POLLING (default off)',
      '        ResourceReadout.syncValue(overviewValues.get(spec.id), overviewModel(spec), makeCell);',
    )
    .replace(
      '      if (disposed || document.hidden || (quietActive && idleQuietIsWindowOccluded()) || pending) return; // EGDESK_IDLE_QUIET_POLLING (default off)',
      '      if (disposed || document.hidden || pending) return;',
    )
    .replace(
      "        const response = await fetch(bridgeUrl(`http://127.0.0.1:39218/system/resources${fetchDetail ? '?detail=1' : ''}`), {",
      "        const response = await fetch(bridgeUrl('http://127.0.0.1:39218/system/resources'), {",
    )
    .replace('          if (!hiddenNow) {', '          if (!document.hidden) {')
    .replace(
      '            const delay = refreshOnResume ? 0 : Math.max(0, nextInterval - (performance.now() - startedAt));',
      '            const delay = refreshOnResume ? 0 : Math.max(0, pollMs - (performance.now() - startedAt));',
    )
    .replace('      if (hiddenNow) {', '      if (document.hidden) {')
    .replace('      const observer = new MutationObserver((records) => {', '      const observer = new MutationObserver(() => {')
    .replace(/\n\n    const unbindWakeListeners = \(\) => \{[\s\S]*?\n    if \(typeof idleQuietPollingOn === 'function' && idleQuietPollingOn\(\)\) bindUnloadQuiet\(\); \/\/ EGDESK_IDLE_QUIET_POLLING \(default off\)/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_IDLE_QUIET_POLLING \(default off\)[^\n]*/g, '');
  assert.equal(stripSurfaceJs(candJs.out), baseJs.out, 'eg-desk-surface.uc.js outside V9 block and guarded hooks is byte-identical to B');

  // High #1 guard: S11 and W14 alert functions remain byte-identical to B (zero overlap with w-perf-b).
  const basePd = extractBetween(baseJs.out, '  function progressiveDisclosureSyncResourceAlert(', '  function progressiveDisclosureOnLocalHistoryReady(');
  const candPd = extractBetween(candJs.out, '  function progressiveDisclosureSyncResourceAlert(', '  function progressiveDisclosureOnLocalHistoryReady(');
  assert.equal(candPd, basePd, 'S11 progressiveDisclosureSyncResourceAlert must be untouched by w-perf-a');
  const baseW14 = extractBetween(baseJs.out, '  function focusViewQuietChromeOnResourceSnapshot(', '  function focusViewQuietChromeNodeInside(');
  const candW14 = extractBetween(candJs.out, '  function focusViewQuietChromeOnResourceSnapshot(', '  function focusViewQuietChromeNodeInside(');
  assert.equal(candW14, baseW14, 'W14 focusViewQuietChromeOnResourceSnapshot must be untouched by w-perf-a');

  // 6. Runtime behavioral off-path equivalence directly from git show BASE_COMMIT vs CANDIDATE_COMMIT:
  // 6a. system-resource-monitor.mjs default off produces byte-identical JSON snapshots and identical read counts.
  const tmpDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'idle-quiet-off.'));
  try {
    const baseMonFile = path.join(tmpDir, 'base-monitor.mjs');
    const candMonFile = path.join(tmpDir, 'cand-monitor.mjs');
    fs.writeFileSync(baseMonFile, baseMon.out, 'utf8');
    fs.writeFileSync(candMonFile, candMon.out, 'utf8');
    const baseMod = await import(pathToFileURL(baseMonFile).href);
    const candMod = await import(pathToFileURL(candMonFile).href);

    const runMon = async (createFn) => {
      let tick = 0;
      let cpu = 100;
      let rx = 1000n;
      let rd = 2000n;
      let calls = { cpu: 0, net: 0, diskIo: 0, disk: 0 };
      const mon = createFn({
        profilePath: '/synthetic',
        platform: 'darwin',
        monotonicNow: () => tick,
        now: () => Date.UTC(2026, 11, 6, 0, 0, 0) + tick,
        readCpus: () => { calls.cpu += 1; return [{ times: { user: cpu, nice: 0, sys: 0, idle: cpu, irq: 0 } }]; },
        readTotalMemory: () => 8000,
        readFreeMemory: () => 4000,
        readDisk: async () => { calls.disk += 1; return { bsize: 1n, blocks: 100n, bfree: 50n }; },
        readNetwork: async () => { calls.net += 1; return { interface: 'en0', rxBytes: rx, txBytes: 500n }; },
        readDiskIo: async () => { calls.diskIo += 1; return [{ id: '0x1', readBytes: rd, writeBytes: 500n }]; },
      });
      const out = [];
      for (let i = 0; i < 4; i += 1) {
        tick = i * 1000; cpu += 10; rx += 500n; rd += 700n;
        out.push(await mon.sample());
      }
      mon.close();
      return { out, calls };
    };
    const rBase = await runMon(baseMod.createSystemResourceMonitor);
    const rCand = await runMon(candMod.createSystemResourceMonitor);
    assert.deepEqual(rCand, rBase, 'system-resource-monitor off-path output and call counts must match B byte-for-byte');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 6b. buildResourceGadget + installNativeGestureHelperBridge off-path produce identical timers, fetches, DOM mutations, and listeners.
  const runOverlayOff = async (src) => {
    const env = createInstrumentedEnv({ prefSlow: false });
    const fetches = [];
    const sources = [];
    class FakeEventSource {
      constructor(url) { this.url = url; this.listeners = new Map(); sources.push(this); }
      addEventListener(name, fn) { this.listeners.set(name, fn); }
      close() {}
    }
    const payload = {
      version: 1,
      scope: 'host',
      sampledAt: new Date(env.getClock()).toISOString(),
      cpu: { status: 'ok', percent: 42, basis: 'all-logical-cores', intervalMs: 1000 },
      memory: { status: 'ok', usedBytes: 500, totalBytes: 1000, percent: 50, basis: 'total-minus-os-free' },
      disk: { status: 'ok', usedBytes: 1024, totalBytes: 2048, percent: 50, target: 'profile-volume', sampledAt: new Date(env.getClock()).toISOString() },
      diskIo: { status: 'ok', readBytesPerSecond: 1024, writeBytesPerSecond: 2048, intervalMs: 1000 },
      network: { status: 'ok', interface: 'en0', rxBytesPerSecond: 3072, txBytesPerSecond: 4096, intervalMs: 1000 },
    };
    const gadgetCode = extractBetween(src, '  // Four compact host-resource readouts', '  // ============ Top: Viewport Agenda Rail');
    const bridgeCode = extractBetween(src, '  function installNativeGestureHelperBridge() {', '  function createCodexMessage(');
    const arrowCode = extractBetween(src, '  function installArrowRowKeys() {', '  function boot() {');
    const v9HasBlock = src.includes('EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN');
    const v9Code = v9HasBlock ? extractBetween(src, '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN', '  // EGD-DESIGN-V9-IDLEQUIET-JS-END') : '';

    const observers = [];
    const rafCalls = [];
    class FakeMutationObserver {
      constructor(cb) { this.cb = cb; observers.push(this); }
      observe() {}
      disconnect() {}
    }
    const bar = { id: 'egd-desk-rail' };
    env.document.getElementById = id => (id === 'egd-desk-rail' ? bar : null);

    const ctx = {
      TAG: '[test]',
      SurfaceState,
      state: { codex: {} },
      ARROW_ROW_ITEMS: 'button, [role="button"]',
      MutationObserver: FakeMutationObserver,
      requestAnimationFrame(fn) { rafCalls.push(fn); return rafCalls.length; },
      syncRovingGroupsWithin() {},
      handleArrowRowKeydown() {},
      handleRovingFocusIn() {},
      hideKeyboardTooltip() {},
      prepareWindowKeyboard() {},
      bridgeUrl: u => u,
      servicesRef: env.servicesRef,
      readSurfacePref: env.readSurfacePref,
      document: env.document,
      window: env.window,
      performance: { now: () => env.getClock() },
      Date: class FakeDate extends Date { static now() { return env.getClock(); } },
      AbortController,
      EventSource: FakeEventSource,
      ChromeUtils: { importESModule: () => ResourceReadout },
      el: env.el,
      console: { warn() {} },
      fetch: async (url) => { fetches.push(url); return { ok: true, json: async () => payload }; },
    };
    runInNewContext(`${v9Code}\n${gadgetCode}\n${bridgeCode}\n${arrowCode}\nglobalThis.makeGadget = buildResourceGadget; globalThis.installHelper = installNativeGestureHelperBridge; globalThis.installKeys = installArrowRowKeys;`, ctx);
    const gadget = ctx.makeGadget();
    await new Promise(resolve => setImmediate(resolve));
    const gadgetDelays = [...env.timers.values()].map(t => t.delay);
    const gadgetMuts = env.mutations.map(m => `${m.id}:${m.kind}:${m.detail}`);
    env.timers.clear();

    ctx.installHelper();
    const helperDelays = [];
    for (let i = 0; i < 3; i += 1) {
      sources.at(-1).onerror();
      const [tid, tEntry] = [...env.timers.entries()][0];
      helperDelays.push(tEntry.delay);
      env.timers.delete(tid);
      tEntry.fn();
    }

    ctx.installKeys();
    observers[0].cb([{ type: 'childList', addedNodes: [{ nodeType: 3 }], removedNodes: [] }]);
    return {
      fetches,
      gadgetDelays,
      gadgetMuts,
      helperDelays,
      offTextMutationRafCount: rafCalls.length,
      winEvents: [...env.winListeners.keys()].sort(),
      docEvents: [...env.docListeners.keys()].sort(),
      overviewText: gadget.children.at(-1).textContent,
    };
  };

  const offBase = await runOverlayOff(baseJs.out);
  const offCand = await runOverlayOff(candJs.out);
  assert.deepEqual(offCand, offBase, 'overlay off-path behavior, timers, listeners, and DOM mutations must match B byte-for-byte');
});
