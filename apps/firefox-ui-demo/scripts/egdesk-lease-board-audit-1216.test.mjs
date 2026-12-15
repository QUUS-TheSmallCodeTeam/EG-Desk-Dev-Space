// 임시 이름(승인 대기): Agent Lease, Camera Follow, Board Lifecycle, FileView Rebind/Search/Tree & PlaceTopics audit regressions (Round 20261216)
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = process.env.EGDESK_AUDIT_APP_DIR
  ? path.resolve(process.env.EGDESK_AUDIT_APP_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const load = (rel) => import(pathToFileURL(path.join(APP_DIR, rel)).href);

const CardLease = await load('overlay/resources/EGDeskCardLease.sys.mjs');
const HostLease = await load('helper/egdesk-host-lease.mjs');
const ComputerAdapter = await load('helper/egdesk-computer-adapter.mjs');
const ComputerObserve = await load('helper/egdesk-computer-observe.mjs');
const CameraFollow = await load('overlay/resources/EGDeskAgentCameraFollow.sys.mjs');
const PreziTour = await load('overlay/resources/EGDeskPreziTour.sys.mjs');
const FileView = await load('overlay/resources/EGDeskFileView.sys.mjs');
const PlaceTopics = await load('overlay/resources/EGDeskPlaceTopics.sys.mjs');

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createFakeDom() {
  const byId = new Map();
  class FakeNode {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.nodeType = 1;
      this.attrs = new Map();
      this.dataset = {};
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.value = '';
      this.placeholder = '';
      this.title = '';
      this.type = '';
      this.scrollTop = 0;
      this._text = '';
      this._id = '';
      this._classes = new Set();
      const self = this;
      this.classList = {
        add: (...names) => names.forEach(n => n && self._classes.add(n)),
        remove: (...names) => names.forEach(n => self._classes.delete(n)),
        contains: (n) => self._classes.has(n),
      };
    }
    get parentElement() { return this.parentNode; }
    get id() { return this._id; }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val || '');
      if (this._id && this.isConnected) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(val) {
      this._classes = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (!this.children.length) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      this._text = String(val ?? '');
      for (const child of this.children) detachTree(child);
      this.children = [];
    }
    setAttribute(name, value) {
      const k = String(name);
      const v = String(value);
      this.attrs.set(k, v);
      if (k === 'id') this.id = v;
      if (k === 'class') this.className = v;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = v;
      }
    }
    getAttribute(name) {
      const k = String(name);
      if (k === 'id') return this._id || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    removeAttribute(name) {
      const k = String(name);
      this.attrs.delete(k);
      if (k === 'id') this.id = '';
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.children.push(child);
      if (this.isConnected) attachTree(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') this._text += n;
        else if (n) this.appendChild(n);
      }
    }
    replaceChildren(...nodes) {
      for (const child of [...this.children]) child.remove();
      this._text = '';
      this.append(...nodes);
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      detachTree(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(event) {
      const ev = {
        type: event?.type || '',
        target: this,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...event,
      };
      for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
      return !ev.defaultPrevented;
    }
    click() {
      return this.dispatchEvent({ type: 'click', target: this });
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matches(selector) {
      const sel = selector.trim();
      if (sel.startsWith('#')) return this._id === sel.slice(1);
      if (sel.startsWith('.')) return this._classes.has(sel.slice(1));
      const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(sel);
      if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
      const attrHas = /^\[([^=\]]+)\]$/.exec(sel);
      if (attrHas) return this.getAttribute(attrHas[1]) !== null || (attrHas[1] === 'hidden' && this.hidden);
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }
  const attachTree = (node) => {
    if (node._id) byId.set(node._id, node);
    for (const c of node.children) attachTree(c);
  };
  const detachTree = (node) => {
    if (node._id && byId.get(node._id) === node) byId.delete(node._id);
    for (const c of node.children) detachTree(c);
  };
  const doc = {
    body: null,
    documentElement: null,
    activeElement: null,
    defaultView: null,
    createElement: (tag) => new FakeNode(tag),
    getElementById: (id) => byId.get(String(id)) || null,
  };
  doc.documentElement = new FakeNode('html');
  doc.body = new FakeNode('body');
  doc.documentElement.children.push(doc.body);
  doc.body.parentNode = doc.documentElement;
  return doc;
}

// =========================================================================
// Domain 1: Agent Lease & Permission Security
// =========================================================================

test('1. EGDeskCardLease: non-finite now/ms fails safe instead of permanent lock or NaN timer spin', () => {
  const idle = CardLease.createLease();

  // NaN / Infinity now must never acquire an agent lock
  const poisonedStart = CardLease.leaseStart(idle, 'task-1', NaN);
  assert.equal(poisonedStart.state, 'person');
  assert.equal(poisonedStart.generation, 0);

  const infStart = CardLease.leaseStart(idle, 'task-1', Infinity);
  assert.equal(infStart.state, 'person');

  // Valid lease: NaN beat must not corrupt lastBeatAt
  const active = CardLease.leaseStart(idle, 'task-1', 1000);
  assert.equal(active.state, 'agent');
  const afterBadBeat = CardLease.leaseBeat(active, NaN);
  assert.equal(afterBadBeat.lastBeatAt, 1000);

  // Non-finite or non-positive ms / non-finite now must expire safely to 'person'
  for (const [nowVal, msVal] of [
    [2000, NaN],
    [2000, Infinity],
    [2000, 0],
    [2000, -500],
    [NaN, 120000],
  ]) {
    const expired = CardLease.leaseExpire(active, nowVal, msVal);
    assert.equal(expired.state, 'person', `expected expire for now=${nowVal}, ms=${msVal}`);
    assert.equal(expired.reason, 'expired');
  }

  // leaseExpiryIn must return finite 1 (never NaN/Infinity) so caller timer expires immediately
  for (const [nowVal, msVal] of [
    [2000, NaN],
    [2000, Infinity],
    [2000, 0],
    [NaN, 120000],
  ]) {
    const delay = CardLease.leaseExpiryIn(active, nowVal, msVal);
    assert.equal(Number.isFinite(delay), true, `expected finite delay for now=${nowVal}, ms=${msVal}`);
    assert.equal(delay, 1);
  }
});

test('2. egdesk-host-lease: non-positive/NaN/Infinity deadlineMs fails closed with EXPIRED before device lock', () => {
  let acquireCalls = 0;
  const fakeLock = {
    acquire: () => { acquireCalls += 1; return true; },
    heartbeat: () => true,
    release: () => {},
  };
  let clock = 10_000;
  const lease = HostLease.createHostLease({ now: () => clock, requireMonitor: false, lock: fakeLock });

  for (const badDeadline of [0, -1, -1000, NaN, Infinity, -Infinity]) {
    assert.throws(
      () => lease.begin('click', { target: { app: 'com.apple.Notes' }, deadlineMs: badDeadline }),
      (err) => err instanceof HostLease.HostLeaseBlocked && err.code === HostLease.HOST_LEASE_CODES.EXPIRED,
      `expected EXPIRED for deadlineMs=${String(badDeadline)}`,
    );
    assert.equal(lease.status().state, 'ready');
    assert.equal(acquireCalls, 0);
  }
});

test('3. egdesk-host-lease: queued action whose deadline expired while waiting is rejected with EXPIRED', async () => {
  let clock = 1_000;
  const lease = HostLease.createHostLease({ now: () => clock, requireMonitor: false });
  const gate = deferred();

  const p1 = lease.run('click', { target: { app: 'com.apple.Notes' }, deadlineMs: 5_000 }, async (ctx) => {
    ctx.checkpoint();
    await gate.promise;
    return 'first-done';
  });

  let secondRan = false;
  const p2 = lease.run('click', { target: { app: 'com.apple.Notes' }, deadlineMs: 100 }, async (ctx) => {
    secondRan = true;
    ctx.checkpoint();
    return 'second-done';
  });

  // Advance clock past p2's absolute deadline (1000 + 100 = 1100) before p1 finishes
  clock = 1_250;
  gate.resolve();

  const r1 = await p1;
  const r2 = await p2;
  assert.equal(r1.code, null);
  assert.equal(secondRan, false);
  assert.equal(r2.dispatched, false);
  assert.equal(r2.code, HostLease.HOST_LEASE_CODES.EXPIRED);
});

test('4. egdesk-host-lease: checkpoint rejects forged tokens and createDeviceLock rejects non-positive/NaN staleMs', () => {
  let clock = 5_000;
  const lease = HostLease.createHostLease({ now: () => clock, requireMonitor: false });
  const realToken = lease.begin('click', { target: { app: 'com.apple.Notes' }, deadlineMs: 5_000 });

  const forgedToken = {
    leaseId: realToken.leaseId,
    commandId: null,
    control: true,
    lane: realToken.lane,
    epoch: realToken.epoch,
    laneEpoch: realToken.laneEpoch,
    deadlineAt: null,
    steps: 0,
    ended: false,
  };

  assert.throws(
    () => lease.checkpoint(forgedToken),
    (err) => err instanceof HostLease.HostLeaseBlocked && err.code === HostLease.HOST_LEASE_CODES.LEASE_REVOKED,
  );
  // Real token still works cleanly
  assert.equal(typeof lease.checkpoint(realToken), 'string');
  lease.end(realToken);

  for (const badStale of [NaN, 0, -100, Infinity]) {
    assert.throws(
      () => HostLease.createDeviceLock({ lockPath: '/tmp/egdesk-test-lock', staleMs: badStale }),
      TypeError,
    );
  }
});

test('5. egdesk-host-lease: setInputMonitor(false) flushes queued actions & t=0 human input blocks AI', async () => {
  let clock = 2_000;
  const lease = HostLease.createHostLease({ now: () => clock, requireMonitor: false });
  const gate = deferred();

  const p1 = lease.run('click', { target: { app: 'com.apple.Notes' } }, async (ctx) => {
    ctx.checkpoint();
    await gate.promise;
    return 'ok';
  });

  let secondRan = false;
  const p2 = lease.run('click', { target: { app: 'com.apple.Notes' } }, async (ctx) => {
    secondRan = true;
    ctx.checkpoint();
    return 'should-not-run';
  });

  // Monitor drops while p1 is active and p2 is queued, then monitor recovers before p1 finishes
  lease.setInputMonitor(false);
  lease.setInputMonitor(true);
  gate.resolve();

  await p1;
  const r2 = await p2;
  assert.equal(secondRan, false);
  assert.equal(r2.dispatched, false);
  assert.equal(r2.code, HostLease.HOST_LEASE_CODES.CONTROL_UNAVAILABLE);

  // Monotonic clock starting at t=0: human input at t=0 must enforce user idle window
  let zeroClock = 0;
  const zeroLease = HostLease.createHostLease({ now: () => zeroClock, requireMonitor: false, userIdleSeconds: 2 });
  zeroLease.observeInput({ kind: 'key' });
  zeroClock = 100;
  assert.equal(zeroLease.status().state, 'user');
  assert.equal(zeroLease.status().waitMs, 1900);
  assert.throws(
    () => zeroLease.begin('click', { target: { app: 'com.apple.Notes' } }),
    (err) => err instanceof HostLease.HostLeaseBlocked && err.code === HostLease.HOST_LEASE_CODES.USER_CONTROL,
  );
});

test('6. egdesk-computer-adapter: bad deadlineMs fails closed with EXPIRED & HINTS ignores prototype keys', async () => {
  let providerCalls = 0;
  const provider = {
    guarantee: () => 'background',
    currentRevision: async () => 1,
    capture: async () => ({ frame: { windowId: 1, width: 100, height: 100, scale: 1, geometryRevision: 1 }, image: { mime: 'image/png', data: 'AA==' } }),
    typeText: async (_args, ctx) => {
      providerCalls += 1;
      ctx.checkpoint();
      return { effect: 'confirmed', delivery: { mode: 'background' }, evidence: [{ kind: 'text_inserted' }] };
    },
  };
  const lease = HostLease.createHostLease({ requireMonitor: false });
  const adapter = ComputerAdapter.createComputerAdapter({ provider, lease, deliveryCeiling: 'background' });

  for (const badDeadline of [0, -5, NaN, Infinity]) {
    const res = await adapter.call('typeText', { target: { app: 'com.apple.TextEdit' }, text: 'hi' }, { deadlineMs: badDeadline });
    assert.equal(res.effect, 'refused');
    assert.equal(res.dispatched, false);
    assert.equal(res.error?.code, HostLease.HOST_LEASE_CODES.EXPIRED);
  }
  assert.equal(providerCalls, 0);

  // Prototype-key codes must never leak Object.prototype functions into error.hint
  const normalized = ComputerAdapter.normalizeActionResult({ effect: 'refused', error: { code: 'toString' } });
  assert.equal(normalized.error.hint, null);
  assert.equal(ComputerAdapter.refusedResult('constructor').error.hint, null);
});

test('7. egdesk-computer-observe: TOCTOU cross-app approval swap is blocked & prototype-key tool fails closed', async () => {
  const goodApp = { name: 'Notes', bundleId: 'com.apple.Notes', pid: 101, active: true, policy: 'regular' };
  const evilApp = { name: 'Notes', bundleId: 'com.evil.Notes', pid: 202, active: true, policy: 'regular' };
  let swapped = false;
  const capturedPids = [];
  const readElementsPids = [];

  const host = {
    ready: async () => {},
    listApps: async () => ({ apps: [swapped ? evilApp : goodApp] }),
    listWindows: async () => ({
      windows: [
        { windowId: 10, pid: goodApp.pid, title: 'My Notes', layer: 0, onScreen: true, bounds: { x: 0, y: 0, width: 400, height: 300 } },
        { windowId: 20, pid: evilApp.pid, title: 'Secret', layer: 0, onScreen: true, bounds: { x: 0, y: 0, width: 400, height: 300 } },
      ],
    }),
    permissions: async () => ({ screenLocked: false }),
    capture: async ({ pid }) => {
      capturedPids.push(pid);
      return {
        frame: { windowId: 20, width: 400, height: 300, scale: 1, geometryRevision: 1 },
        image: { mime: 'image/png', data: 'iVBORw0KGgo=' },
      };
    },
    readElements: async ({ pid }) => {
      readElementsPids.push(pid);
      return { elements: [], window: { windowId: 20, bounds: { x: 0, y: 0, width: 400, height: 300 } }, geometryRevision: 1 };
    },
  };

  const observe = ComputerObserve.createComputerObserveProvider({
    host,
    ask: async () => {
      // Simulate app swap happening right as the user approves goodApp
      swapped = true;
      return 'accept';
    },
  });

  const run1 = { id: 'run-capture' };
  const capRes = await observe.dispatch(run1, { tool: ComputerObserve.COMPUTER_OBSERVE_TOOLS.capture, callId: 'c1', arguments: { app: 'Notes' } });
  const capBody = JSON.parse(capRes.contentItems[0].text);
  assert.equal(capBody.effect, 'refused');
  assert.equal(capBody.error.code, 'app_not_approved');
  assert.deepEqual(capturedPids, []);

  swapped = false;
  const run2 = { id: 'run-elements' };
  const elemRes = await observe.dispatch(run2, { tool: ComputerObserve.COMPUTER_OBSERVE_TOOLS.readElements, callId: 'c2', arguments: { app: 'Notes' } });
  const elemBody = JSON.parse(elemRes.contentItems[0].text);
  assert.equal(elemBody.effect, 'refused');
  assert.equal(elemBody.error.code, 'app_not_approved');
  assert.deepEqual(readElementsPids, []);

  // Prototype-key tool name must return unknown_tool (never resolve METHOD_OF['toString'])
  const protoRes = await observe.dispatch(run1, { tool: 'toString', callId: 'c3', arguments: {} });
  const protoBody = JSON.parse(protoRes.contentItems[0].text);
  assert.equal(protoBody.effect, 'refused');
  assert.equal(protoBody.error.code, 'unknown_tool');
});

// =========================================================================
// Domain 2: Agent Camera Follow & Prezi Tour
// =========================================================================

test('8. EGDeskAgentCameraFollow & EGDeskPreziTour: prototype step type rejected & NaN/zero/overflow framing fails safe', () => {
  assert.equal(CameraFollow.normalizeAgentFollowStep({ type: 'toString', cardId: 'card-1' }), null);
  assert.equal(CameraFollow.normalizeAgentFollowStep({ type: 'constructor', cardId: 'card-1' }), null);

  const cam = CameraFollow.computeCardFollowCameraTarget({
    cardRect: { x: 100, y: 200, width: 400, height: 300 },
    viewport: { left: 0, top: 0, width: 1440, height: 900 },
    currentCamera: { pan: { x: 0, y: 0 }, zoom: 1 },
    minZoom: NaN,
    maxZoom: 0,
    preferredZoom: NaN,
  });
  assert.ok(cam);
  assert.equal(Number.isFinite(cam.zoom) && cam.zoom > 0, true);
  assert.equal(Number.isFinite(cam.pan.x) && Number.isFinite(cam.pan.y), true);

  const overflow = PreziTour.computeRectFramingCamera(
    { x: 1e308, y: 1e308, width: 1e308, height: 1e308 },
    { left: 0, top: 0, width: 1440, height: 900 },
  );
  assert.equal(overflow, null);
});

test('9. EGDeskAgentCameraFollow: detached pill rebuilds working stop button & deleted active card cancels glide', () => {
  const doc = createFakeDom();
  const card = doc.createElement('article');
  card.id = 'card-live';
  doc.body.appendChild(card);

  const rafQueue = [];
  const moves = [];
  const ctrl = CameraFollow.createAgentCameraFollowController({
    document: doc,
    reducedMotion: false,
    setCameraTarget: (cam) => moves.push(cam),
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    now: () => 100,
  });

  ctrl.startFollowing({ agentName: '에이전트', runId: 'run-1', clientThreadId: 'room-1' });
  const firstPill = ctrl.pillElement;
  assert.ok(firstPill);
  // Externally detach pill from DOM
  firstPill.remove();
  assert.equal(firstPill.isConnected, false);

  // Trigger a live step -> must recreate pill with label and working stop button
  const step1 = ctrl.onAgentStep({
    type: 'focus-card',
    cardId: 'card-live',
    cardRect: { x: 400, y: 200, width: 320, height: 240 },
    runId: 'run-1',
    clientThreadId: 'room-1',
  });
  assert.equal(step1.handled, true);
  const rebuiltPill = ctrl.pillElement;
  assert.notEqual(rebuiltPill, firstPill);
  const label = rebuiltPill.querySelector('.egd-agent-follow-pill-label');
  const stopBtn = rebuiltPill.querySelector(`[data-testid="${CameraFollow.AGENT_FOLLOW_STOP_TESTID}"]`);
  assert.ok(label, 'rebuilt pill must contain label');
  assert.ok(stopBtn, 'rebuilt pill must contain stop button');
  assert.equal(rafQueue.length > 0, true, 'arc glide should be pending');

  // Delete active card mid-glide and send another step for that deleted card
  card.remove();
  const movesBeforeDeleteStep = moves.length;
  const stepAfterDelete = ctrl.onAgentStep({
    type: 'scroll-card',
    cardId: 'card-live',
    scrollDeltaY: 120,
    runId: 'run-1',
    clientThreadId: 'room-1',
  });
  assert.equal(stepAfterDelete.handled, false);
  assert.equal(stepAfterDelete.reason, 'invalid-step');
  assert.equal(ctrl.getState().activeCardId, null);

  // Flushing queued rAF after card deletion must NOT move camera to deleted card
  while (rafQueue.length) rafQueue.shift()(200);
  assert.equal(moves.length, movesBeforeDeleteStep);

  // Clicking rebuilt stop button must stop following
  stopBtn.click();
  assert.equal(ctrl.isFollowing(), false);
  assert.equal(ctrl.getState().lastStopReason, 'pill-button');
  ctrl.destroy();
});

test('10. EGDeskPreziTour: non-finite rAF timestamp/clock finishes arc on first tick without infinite loop', () => {
  const rafQueue = [];
  let completed = 0;
  const player = PreziTour.createPreziArcPlayer({
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    now: () => NaN,
  });
  const arc = PreziTour.planPreziCameraArc({
    fromCamera: { pan: { x: 0, y: 0 }, zoom: 1 },
    toCamera: { pan: { x: -400, y: -200 }, zoom: 0.9 },
    viewport: { left: 0, top: 0, width: 1440, height: 900 },
  });
  assert.ok(arc && arc.durationMs > 0);
  player.play(arc, { onComplete: () => { completed += 1; } });
  assert.equal(rafQueue.length, 1);

  // Drive tick with NaN timestamp while clock() also returns NaN
  rafQueue.shift()(NaN);
  assert.equal(completed, 1);
  assert.equal(player.isRunning(), false);
  assert.equal(rafQueue.length, 0, 'must not schedule another rAF on non-finite clock');
});

// =========================================================================
// Domain 3: Project/FileView Rebind & PlaceTopics
// =========================================================================

function makeFileViewBaseService(overrides = {}) {
  return {
    listDirectory: async () => ({ entries: [], nextCursor: null }),
    search: async () => ({ matches: [], truncated: false }),
    readFile: async () => ({ kind: 'text', text: 'hello', diskRevision: 'r1' }),
    createDraft: async () => ({ id: 'd1', head: 'h1', text: 'hello', baseText: 'hello', bufferRevision: 1, savedRevision: 1 }),
    updateDraft: async () => ({ id: 'd1', head: 'h2', text: 'hello', baseText: 'hello', bufferRevision: 2, savedRevision: 1 }),
    saveDraft: async () => ({}),
    saveAs: async () => ({}),
    diffDraft: async () => ({ hunks: [] }),
    ...overrides,
  };
}

test('11. EGDeskFileView: superseded openProject returns false instead of true', async () => {
  const doc = createFakeDom();
  const rootAList = deferred();
  const service = makeFileViewBaseService({
    listDirectory: async ({ directoryId }) => (
      directoryId === 'dir-root-a'
        ? rootAList.promise
        : { entries: [{ id: 'file-b', name: 'b.txt', kind: 'file' }], nextCursor: null }
    ),
  });
  const view = FileView.createEGDeskFileView({ document: doc, service, loadCodeEditor: async () => null });
  doc.body.appendChild(view.element);

  const projAPromise = view.openProject({ projectId: 'pA', status: 'connected', rootId: 'root-a', directoryId: 'dir-root-a', title: 'Project A', scripts: [] });
  const projBPromise = view.openProject({ projectId: 'pB', status: 'connected', rootId: 'root-b', directoryId: 'dir-root-b', title: 'Project B', scripts: [] });
  rootAList.resolve({ entries: [], nextCursor: null });

  const [okA, okB] = await Promise.all([projAPromise, projBPromise]);
  assert.equal(okA, false, 'superseded openProject must return false');
  assert.equal(okB, true);
  await view.close();
});

test('12. EGDeskFileView: stale showChangeReview across root rebind returns null & close() disposes active review', async () => {
  const doc = createFakeDom();
  const reviewLoadGate = deferred();
  const reviewCreatedForRoots = [];
  let reviewDisposedCount = 0;

  let gateLoad = false;
  const service = makeFileViewBaseService();
  const view = FileView.createEGDeskFileView({
    document: doc,
    service,
    parts: {
      changeReview: {
        createChangeReview: ({ rootId }) => {
          reviewCreatedForRoots.push(rootId);
          const shouldGate = gateLoad;
          return {
            element: doc.createElement('div'),
            load: async () => (shouldGate ? reviewLoadGate.promise : undefined),
            dispose: () => { reviewDisposedCount += 1; },
          };
        },
      },
    },
    loadCodeEditor: async () => null,
  });
  doc.body.appendChild(view.element);

  assert.equal(await view.openRoot({ rootId: 'root-b', directoryId: 'dir-b', name: 'B' }), true);

  // Rebind during await part('changeReview') must NOT create a review on the new root
  const earlyReviewPromise = view.showChangeReview([{ path: 'b-early.txt' }]);
  assert.equal(await view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' }), true);
  assert.equal(await earlyReviewPromise, null, 'stale showChangeReview during part load must return null');
  assert.deepEqual(reviewCreatedForRoots, [], 'must not mount review from root-b onto root-a');

  // Rebind during review.load() must dispose exactly once and return null
  gateLoad = true;
  const reviewPromise = view.showChangeReview([{ path: 'a.txt' }]);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(reviewCreatedForRoots, ['root-a']);
  assert.equal(await view.openRoot({ rootId: 'root-b', directoryId: 'dir-b', name: 'B' }), true);
  reviewLoadGate.resolve();
  assert.equal(await reviewPromise, null, 'stale showChangeReview during load() must return null');
  assert.equal(reviewDisposedCount, 1);

  // Closing the view while review.load() is in flight must dispose the review and return null
  const closeLoadGate = deferred();
  const doc2 = createFakeDom();
  let closeReviewDisposed = 0;
  const view2 = FileView.createEGDeskFileView({
    document: doc2,
    service: makeFileViewBaseService(),
    parts: {
      changeReview: {
        createChangeReview: () => ({
          element: doc2.createElement('div'),
          load: async () => closeLoadGate.promise,
          dispose: () => { closeReviewDisposed += 1; },
        }),
      },
    },
    loadCodeEditor: async () => null,
  });
  doc2.body.appendChild(view2.element);
  assert.equal(await view2.openRoot({ rootId: 'root-c', directoryId: 'dir-c', name: 'C' }), true);
  const closingReviewPromise = view2.showChangeReview([{ path: 'c.txt' }]);
  await new Promise(r => setImmediate(r));
  assert.equal(await view2.close(), true);
  closeLoadGate.resolve();
  assert.equal(await closingReviewPromise, null, 'showChangeReview settling after close() must return null');
  assert.equal(closeReviewDisposed, 1);
  await view.close();
});

test('13. EGDeskPlaceTopics: prototype-key timeSlice does not leak Object.prototype functions', () => {
  assert.equal(PlaceTopics.sliceLabel('toString'), PlaceTopics.PLACE_TOPIC_TEXT.slices.unknown);
  assert.equal(PlaceTopics.sliceLabel('constructor'), PlaceTopics.PLACE_TOPIC_TEXT.slices.unknown);

  const chips = PlaceTopics.topicChips([
    { id: 'ontology:alpha', title: 'Alpha', timeSlice: 'toString' },
    { id: 'ontology:beta', title: 'Beta', timeSlice: 'constructor' },
  ]);
  assert.equal(chips.length, 2);
  for (const chip of chips) {
    assert.equal(chip.slice, 'unknown');
    assert.equal(chip.label, '');
  }
});
