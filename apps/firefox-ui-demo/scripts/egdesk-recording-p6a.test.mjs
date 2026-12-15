import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeDisplayTransform,
  cssBoxesToDisplayBoxes,
  createRecordingMaskProducer,
  fullDisplayFallbackBox,
  RECORDING_MASK_DEFAULTS,
} from '../overlay/resources/EGDeskRecordingMask.sys.mjs';
import {
  createRecordingHudController,
  describeRecordingError,
  dispatchRecordingStateEvent,
  formatElapsedMs,
  normalizeRecordingSessionEvent,
  RECORDING_HUD_COPY,
  RECORDING_HUD_ID,
  RECORDING_STATE_EVENT,
} from '../overlay/resources/EGDeskRecordingHud.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const goodReport = (regions = [], viewport = { width: 400, height: 300 }) => ({
  complete: true,
  incompleteReason: null,
  documentId: 'doc-1',
  revision: 1,
  viewport,
  regions,
});
const pwField = { kind: 'sensitive-field', reason: 'password', rect: { left: 20, top: 30, width: 120, height: 24 } };

test('coordinate conversion: 1x display, 2x Retina logical, 2x backing-pixel screen, custom zoom, and multi-display offset', () => {
  // 1x standard display
  const m1 = {
    screenX: 100, screenY: 50, mozInnerScreenX: 100, mozInnerScreenY: 78,
    innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 828,
    devicePixelRatio: 1, screen: { left: 0, top: 0, width: 1440, height: 900 },
  };
  const r1 = cssBoxesToDisplayBoxes([{ x: 40, y: 60, width: 100, height: 20 }], m1, { width: 1440, height: 900 });
  assert.equal(r1.ok, true);
  assert.equal(r1.fallback, false);
  // x: 100 + 40 = 140 -> pad 1 -> [139..241], y: 78 + 60 = 138 -> [137..159]
  assert.deepEqual(r1.boxes, [{ x: 139, y: 137, width: 102, height: 22 }]);

  // 2x Retina display (macOS logical points: screen.width === SCDisplay.width === 1512)
  const mRetina = {
    screenX: 50, screenY: 40, mozInnerScreenX: 50, mozInnerScreenY: 40,
    innerWidth: 1280, innerHeight: 720, outerWidth: 1280, outerHeight: 720,
    devicePixelRatio: 2, screen: { left: 0, top: 0, width: 1512, height: 982 },
  };
  const rRetina = cssBoxesToDisplayBoxes([{ x: 100.4, y: 200.6, width: 150.2, height: 28.4 }], mRetina, { width: 1512, height: 982 });
  assert.equal(rRetina.ok, true);
  assert.equal(rRetina.boxes.length, 1);
  assert.equal(rRetina.boxes[0].x, 149);
  assert.equal(rRetina.boxes[0].y, 239);
  assert.ok(rRetina.boxes[0].x + rRetina.boxes[0].width >= 301);
  assert.ok(rRetina.boxes[0].y + rRetina.boxes[0].height >= 269);

  // Retina where screen reports backing pixels (3024x1964) while SCDisplay is points (1512x982)
  const mBacking = {
    ...mRetina,
    screenX: 100, screenY: 80, mozInnerScreenX: 100, mozInnerScreenY: 80,
    innerWidth: 2560, innerHeight: 1440, outerWidth: 2560, outerHeight: 1440,
    screen: { left: 0, top: 0, width: 3024, height: 1964 },
  };
  const rBacking = cssBoxesToDisplayBoxes([{ x: 200, y: 400, width: 300, height: 60 }], mBacking, { width: 1512, height: 982 });
  assert.equal(rBacking.ok, true);
  // (100+200)*0.5 = 150, (80+400)*0.5 = 240, w = 150, h = 30, pad 1
  assert.deepEqual(rBacking.boxes, [{ x: 149, y: 239, width: 152, height: 32 }]);

  // Multi-display offset (secondary display starting at x = 1512)
  const mSecond = {
    screenX: 1612, screenY: 20, mozInnerScreenX: 1612, mozInnerScreenY: 20,
    innerWidth: 1000, innerHeight: 700, outerWidth: 1000, outerHeight: 700,
    devicePixelRatio: 2, screen: { left: 1512, top: 0, width: 1920, height: 1080 },
  };
  const rSecond = cssBoxesToDisplayBoxes([{ x: 50, y: 30, width: 100, height: 20 }], mSecond, { width: 1920, height: 1080 });
  assert.equal(rSecond.ok, true);
  // (1612 - 1512) + 50 = 150 -> pad 1 => 149
  assert.deepEqual(rSecond.boxes, [{ x: 149, y: 49, width: 102, height: 22 }]);

  // Custom uniform zoom (display.width / screen.width === 1.25)
  const mZoom = {
    screenX: 80, screenY: 40, mozInnerScreenX: 80, mozInnerScreenY: 40,
    innerWidth: 1000, innerHeight: 600, outerWidth: 1000, outerHeight: 600,
    devicePixelRatio: 2.5, screen: { left: 0, top: 0, width: 1200, height: 800 },
  };
  const rZoom = cssBoxesToDisplayBoxes([{ x: 20, y: 60, width: 80, height: 40 }], mZoom, { width: 1500, height: 1000 });
  assert.equal(rZoom.ok, true);
  // (80+20)*1.25 = 125, pad = ceil(1.25) = 2 => x = 123, x1 = (80+100)*1.25 + 2 = 227 -> w = 104
  assert.deepEqual(rZoom.boxes, [{ x: 123, y: 123, width: 104, height: 54 }]);
});

test('coordinate conversion fail-safe: invalid geometry, mismatched display scale, or malformed box produces cover-all fallback', () => {
  const missing = cssBoxesToDisplayBoxes([], null, { width: 1512, height: 982 });
  assert.equal(missing.ok, false);
  assert.equal(missing.fallback, true);
  assert.deepEqual(missing.boxes, [{ x: 0, y: 0, width: 1512, height: 982 }]);

  const badOrigin = computeDisplayTransform({ innerWidth: 800, innerHeight: 600, devicePixelRatio: 2, screen: { left: 0, top: 0, width: 1512, height: 982 } });
  assert.equal(badOrigin.ok, false);

  const mismatch = cssBoxesToDisplayBoxes(
    [{ x: 10, y: 10, width: 20, height: 20 }],
    { screenX: 0, screenY: 0, mozInnerScreenX: 0, mozInnerScreenY: 0, innerWidth: 800, innerHeight: 600, devicePixelRatio: 2, screen: { left: 0, top: 0, width: 1512, height: 982 } },
    { width: 2560, height: 1000 },
  );
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, 'display-scale-mismatch');
  assert.deepEqual(mismatch.boxes, [{ x: 0, y: 0, width: 2560, height: 1000 }]);

  const validMetrics = {
    screenX: 100, screenY: 50, mozInnerScreenX: 100, mozInnerScreenY: 50,
    innerWidth: 800, innerHeight: 600, outerWidth: 800, outerHeight: 600,
    devicePixelRatio: 2, screen: { left: 0, top: 0, width: 1512, height: 982 },
  };
  const badBox = cssBoxesToDisplayBoxes([{ x: NaN, y: 10, width: 40, height: 20 }], validMetrics, { width: 1512, height: 982 });
  assert.equal(badBox.ok, false);
  assert.equal(badBox.fallback, true);
  assert.equal(badBox.reason, 'invalid-box');
  assert.equal(badBox.boxes.length, 1);
  assert.ok(badBox.boxes[0].width >= 800 && badBox.boxes[0].height >= 600, 'covers whole Desk window');

  const noBounds = fullDisplayFallbackBox(null, null);
  assert.deepEqual(noBounds, { x: 0, y: 0, width: RECORDING_MASK_DEFAULTS.fallbackSizePt, height: RECORDING_MASK_DEFAULTS.fallbackSizePt });
});

test('mask producer: reuses screenshotMask, covers unreadable cards whole, unions moving boxes, and fails safe on errors', async () => {
  const reports = [];
  const timers = [];
  let frameX = 100;
  let throwFrames = false;
  let queryFails = false;
  const metrics = {
    screenX: 40, screenY: 30, mozInnerScreenX: 40, mozInnerScreenY: 30,
    innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 800,
    devicePixelRatio: 2, screen: { left: 0, top: 0, width: 1512, height: 982 },
  };
  const producer = createRecordingMaskProducer({
    windowMetrics: () => metrics,
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: t => { if (t) t.cleared = true; },
    frames: () => {
      if (throwFrames) throw new Error('dom-broken');
      return [{
        id: 'card-1',
        rect: { left: frameX, top: 50, width: 400, height: 300 },
        query: async () => {
          if (queryFails) throw new Error('actor-dead');
          return goodReport([pwField]);
        },
      }];
    },
    chromeCovers: () => [{ left: 10, top: 12, width: 80, height: 20 }],
    report: async payload => { reports.push(payload); },
  });

  const runNext = async () => {
    const t = timers.filter(x => !x.cleared).pop();
    assert.ok(t, 'expected scheduled tick');
    t.cleared = true;
    await t.fn();
  };

  assert.equal(producer.start({ id: 'rec-20261215-aabbcc', display: { width: 1512, height: 982 }, fps: 5 }), true);
  await runNext();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].state, 'mask');
  assert.equal(reports[0].fallback, undefined);
  assert.equal(reports[0].boxes.length, 2, 'password field + chrome field');

  // Move card right -> transition tick sends union of new + previous boxes so moving field never flashes uncovered
  frameX = 300;
  await runNext();
  assert.equal(reports.length, 2);
  assert.equal(reports[1].boxes.length, 4, 'union of moved + previous boxes');

  // Next tick settles to the new position only
  await runNext();
  assert.equal(reports.length, 3);
  assert.equal(reports[2].boxes.length, 2);

  // Actor query failure -> whole card covered
  queryFails = true;
  await runNext();
  assert.equal(reports.length, 4);
  assert.ok(reports[3].boxes.some(b => b.width >= 400 && b.height >= 300), 'failed card query covers whole card');

  // Collection throws -> fail-safe fallback covers whole Desk window
  throwFrames = true;
  await runNext();
  assert.equal(reports.length, 5);
  assert.equal(reports[4].fallback, true);
  assert.equal(reports[4].reason, 'mask-collection-failed');
  assert.ok(reports[4].boxes[0].width >= 1200 && reports[4].boxes[0].height >= 800);

  producer.stop();
  assert.equal(producer.active(), false);
});

test('recording session events: normalizes exact schema and dispatches CustomEvent("egdesk-recording-state") on window', () => {
  const dispatched = [];
  class FakeCustomEvent {
    constructor(type, init) { this.type = type; this.detail = init?.detail; }
  }
  const win = {
    CustomEvent: FakeCustomEvent,
    dispatchEvent: ev => { dispatched.push(ev); return true; },
  };
  const started = dispatchRecordingStateEvent(win, {
    type: 'recording',
    state: 'started',
    id: 'rec-20261215-112233',
    startedAtMs: 1765730000123.9,
    dir: '/tmp/egdesk/recordings',
    extraIgnored: true,
  });
  assert.deepEqual(started, {
    type: 'recording',
    state: 'started',
    id: 'rec-20261215-112233',
    startedAtMs: 1765730000123,
    dir: '/tmp/egdesk/recordings',
    userInitiated: false, // round 20261215 P6S-a: a started event always carries userInitiated (true only for the record button)
  });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, RECORDING_STATE_EVENT);
  assert.deepEqual(dispatched[0].detail, started);

  // Invalid events are rejected and never dispatched
  assert.equal(normalizeRecordingSessionEvent({ type: 'other', state: 'started', id: 'x', startedAtMs: 1, dir: '/d' }), null);
  assert.equal(normalizeRecordingSessionEvent({ type: 'recording', state: 'paused', id: 'x', startedAtMs: 1, dir: '/d' }), null);
  assert.equal(dispatchRecordingStateEvent(win, { type: 'recording', state: 'stopped', id: '', startedAtMs: 1, dir: '/d' }), null);
  assert.equal(dispatchRecordingStateEvent(win, { type: 'recording', state: 'stopped', id: 'x', startedAtMs: NaN, dir: '/d' }), null);
  assert.equal(dispatched.length, 1);
});

function makeFakeDom() {
  const makeNode = tag => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      attrs,
      children: [],
      parentNode: null,
      hidden: false,
      disabled: false,
      textContent: '',
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      insertBefore(child, ref) {
        child.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      },
      querySelector() { return null; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      remove() {
        if (!this.parentNode) return;
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      },
      trigger(type) { listeners.get(type)?.({ stopPropagation() {} }); },
    };
    return node;
  };
  return {
    createElementNS: (_ns, tag) => makeNode(tag),
    createElement: tag => makeNode(tag),
    makeNode,
  };
}

test('Desk HUD controller: hidden while flag off; starts/stops recording, ticks elapsed time, dispatches window event, and notifies save path', async () => {
  const dom = makeFakeDom();
  const railRight = dom.makeNode('div');
  const notices = [];
  const fetches = [];
  const events = [];
  const intervals = [];
  let clock = 1_765_730_000_000;

  class FakeCustomEvent {
    constructor(type, init) { this.type = type; this.detail = init?.detail; }
  }
  const win = {
    CustomEvent: FakeCustomEvent,
    dispatchEvent: ev => { events.push(ev); return true; },
  };
  let nextStartResponse = {
    ok: true,
    status: 200,
    json: async () => ({
      status: 'recording',
      recording: {
        id: 'rec-20261215-abcdef',
        startedAtMs: clock,
        file: '/tmp/fake/recordings/rec-20261215-abcdef.mp4',
      },
    }),
  };
  const hud = createRecordingHudController({
    window: win,
    document: dom,
    now: () => clock,
    setInterval: (fn, ms) => { const h = { fn, ms, cleared: false }; intervals.push(h); return h; },
    clearInterval: h => { if (h) h.cleared = true; },
    requestUrl: sub => `http://127.0.0.1:39461${sub}`,
    fetch: async (url, init) => {
      fetches.push({ url, method: init?.method || 'GET' });
      if (url.endsWith('/v1/recording')) return { ok: true, status: 200, json: async () => ({ status: 'idle', dir: '/tmp/fake/recordings' }) };
      if (url.endsWith('/v1/recording/start')) return nextStartResponse;
      if (url.endsWith('/v1/recording/stop')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'finished',
            recording: { id: 'rec-20261215-abcdef', file: '/tmp/fake/recordings/rec-20261215-abcdef.mp4' },
          }),
        };
      }
      throw new Error(`unexpected url ${url}`);
    },
    notify: msg => notices.push(msg),
  });

  const btn = hud.mount(railRight);
  assert.equal(btn.getAttribute('id'), RECORDING_HUD_ID);
  assert.equal(btn.hidden, true, 'hidden by default when EGDESK_SCREEN_RECORDING is off');
  assert.equal(fetches.length, 0, 'zero network calls while off');

  // Enable flag -> button appears and syncs status once
  hud.setEnabled(true);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(btn.hidden, false);
  assert.equal(btn.children[1].textContent, RECORDING_HUD_COPY.start);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].url, 'http://127.0.0.1:39461/v1/recording');

  // Click to start recording
  const startRes = await hud.click();
  assert.equal(startRes.ok, true);
  assert.equal(btn.getAttribute('data-recording'), 'true');
  assert.equal(btn.children[1].textContent, RECORDING_HUD_COPY.stop);
  assert.equal(btn.children[2].hidden, false);
  assert.equal(btn.children[2].textContent, '00:00');

  // Receive bridge SSE started event -> dispatches window CustomEvent & ticks elapsed time
  hud.onSessionEvent({ type: 'recording', state: 'started', id: 'rec-20261215-abcdef', startedAtMs: clock, dir: '/tmp/fake/recordings' });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'egdesk-recording-state');
  clock += 65_000;
  intervals.at(-1).fn();
  assert.equal(btn.children[2].textContent, '01:05');

  // Click to stop -> notifies save location; subsequent SSE stopped does not duplicate notice
  const stopRes = await hud.click();
  assert.equal(stopRes.ok, true);
  assert.equal(btn.getAttribute('data-recording'), 'false');
  assert.equal(btn.children[1].textContent, RECORDING_HUD_COPY.start);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /\/tmp\/fake\/recordings\/rec-20261215-abcdef\.mp4/);
  hud.onSessionEvent({ type: 'recording', state: 'stopped', id: 'rec-20261215-abcdef', startedAtMs: clock - 65_000, dir: '/tmp/fake/recordings' });
  assert.equal(events.length, 2);
  assert.equal(events[1].detail.state, 'stopped');
  assert.equal(notices.length, 1, 'no duplicate save-location notice');

  // Permission refusal on start -> clear Korean error notice, stays idle
  nextStartResponse = { ok: false, status: 422, json: async () => ({ status: 'refused', reason: 'screen-recording-permission' }) };
  const denied = await hud.click();
  assert.equal(denied.ok, false);
  assert.equal(btn.getAttribute('data-recording'), 'false');
  assert.match(notices.at(-1), /화면 기록 권한이 필요합니다/);

  // Format helper sanity
  assert.equal(formatElapsedMs(-500), '00:00');
  assert.equal(formatElapsedMs(3661_000), '1:01:01');
  assert.equal(describeRecordingError('recorder-unavailable'), RECORDING_HUD_COPY.reasonUnavailable);

  // Turning flag back off hides button cleanly
  hud.setEnabled(false);
  assert.equal(btn.hidden, true);
  hud.destroy();
});

test('RECHUD (가) Desk HUD controller: no-window-ack with or without reporterRefusal keeps existing reasonNoWindow notice byte-for-byte', async () => {
  const dom = makeFakeDom();
  const railRight = dom.makeNode('div');
  const notices = [];
  let nextStartBody = null;
  const hud = createRecordingHudController({
    window: { CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } }, dispatchEvent: () => true },
    document: dom,
    now: () => 1_765_730_000_000,
    setInterval: () => ({ cleared: false }),
    clearInterval: () => {},
    requestUrl: sub => `http://127.0.0.1:39461${sub}`,
    fetch: async url => {
      if (url.endsWith('/v1/recording')) return { ok: true, status: 200, json: async () => ({ status: 'idle', dir: '/tmp/fake/recordings' }) };
      if (url.endsWith('/v1/recording/start')) return { ok: false, status: 504, json: async () => nextStartBody };
      throw new Error(`unexpected url ${url}`);
    },
    notify: msg => notices.push(msg),
  });
  const btn = hud.mount(railRight);
  hud.setEnabled(true);
  await new Promise(r => setTimeout(r, 0));

  const expectedNotice = RECORDING_HUD_COPY.startFailed(RECORDING_HUD_COPY.reasonNoWindow);
  const baseRec = { id: 'rec-20261215-noack1', state: 'failed', error: 'no-window-ack', initiator: 'user', userInitiated: false };

  // Flag off: no reporterRefusal field
  nextStartBody = { status: 'no-window-ack', reason: 'no-window-ack', recording: { ...baseRec } };
  const offRes = await hud.click();
  assert.deepEqual(offRes, { ok: false, reason: 'no-window-ack' });
  assert.equal(btn.getAttribute('data-recording'), 'false');
  assert.equal(btn.getAttribute('data-phase'), 'idle');
  assert.equal(notices.at(-1), expectedNotice);

  // Flag on (임시 이름(승인 대기): reporterRefusal): all tokens keep existing reasonNoWindow until owner approves new copy
  for (const token of ['reporter-not-firefox', 'reporter-check-failed', 'reporter-other']) {
    nextStartBody = { status: 'no-window-ack', reason: 'no-window-ack', recording: { ...baseRec, reporterRefusal: token } };
    const onRes = await hud.click();
    assert.deepEqual(onRes, { ok: false, reason: 'no-window-ack' }, token);
    assert.equal(btn.getAttribute('data-recording'), 'false', token);
    assert.equal(btn.getAttribute('data-phase'), 'idle', token);
    assert.equal(notices.at(-1), expectedNotice, `HUD notice byte-identical for ${token}`);
    assert.equal(notices.at(-1).includes(token), false, `raw token must not leak into UI notice (${token})`);
  }

  hud.destroy();
});

test('Lane P6a CSS block EGD-DESIGN-V9-RECBUTTON sits before VIRTUAL-END, scopes all selectors to :root.egd-design-virtual, and uses tokens only', () => {
  const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
  const beginMarker = '/* EGD-DESIGN-V9-RECBUTTON-BEGIN */';
  const endMarker = '/* EGD-DESIGN-V9-RECBUTTON-END */';
  const virtualEndMarker = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const start = css.indexOf(beginMarker);
  const end = css.indexOf(endMarker);
  const virtualEnd = css.lastIndexOf(virtualEndMarker);
  assert.ok(start > 0 && end > start && end < virtualEnd, 'EGD-DESIGN-V9-RECBUTTON block must sit before EGD-DESIGN-VIRTUAL-END');
  assert.equal(css.slice(virtualEnd + virtualEndMarker.length).trim(), '', 'nothing follows EGD-DESIGN-VIRTUAL-END');
  const block = css.slice(start, end + endMarker.length);
  const stripped = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(stripped, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex colors');
  assert.doesNotMatch(stripped, /\brgba?\s*\(/i, 'no raw rgb/rgba colors');
  assert.doesNotMatch(stripped, /\bhsla?\s*\(/i, 'no raw hsl/hsla colors');
  assert.doesNotMatch(stripped, /\bbackdrop-filter\s*:/i, 'no backdrop-filter');
  assert.doesNotMatch(stripped, /\boutline\s*:\s*(?:none|0)\b/i, 'no outline removal');
  assert.doesNotMatch(stripped, /prefers-reduced-motion/i, 'no duplicate reduced-motion media block inside look');
  assert.match(stripped, /var\(--egd-/);
  const rules = [...stripped.matchAll(/([^{}]+)\{[^{}]*\}/g)];
  assert.ok(rules.length >= 6, 'expected recording HUD button CSS rules');
  for (const [, selList] of rules) {
    for (const sel of selList.split(',').map(s => s.trim()).filter(Boolean)) {
      assert.ok(sel.startsWith(':root.egd-design-virtual'), `selector must start with :root.egd-design-virtual: ${sel}`);
    }
  }
});
