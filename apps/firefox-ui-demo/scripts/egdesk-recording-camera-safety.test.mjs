import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RECORDING_CAMERA_PREF,
  RECORDING_CAMERA_STATES,
  RECORDING_STATE_EVENT,
  RECORDING_SESSION_STATES,
  isRecordingSessionStarted,
  createRecordingCameraController,
} from '../overlay/resources/EGDeskRecordingCamera.sys.mjs';
import { RECORDING_HUD_COPY, createRecordingHudController } from '../overlay/resources/EGDeskRecordingHud.sys.mjs';

// Round 20261215 lane P6S-a (temporary name): recording camera safety with mock bridge events only.
// No real camera: getUserMedia is a fake that returns fake tracks. No real recording, no network.
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, once: Boolean(opts && typeof opts === 'object' && opts.once) });
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (arr) listeners.set(type, arr.filter(x => x.fn !== fn));
    },
    dispatchEvent(ev) {
      for (const entry of [...(listeners.get(ev.type) || [])]) {
        if (entry.once) this.removeEventListener(ev.type, entry.fn);
        entry.fn(ev);
      }
      return true;
    },
  };
}

function element(tag, doc) {
  const attrs = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(), id: '', className: '', hidden: false, textContent: '', style: {}, dataset: {}, children: [], parentNode: null, srcObject: null,
    play() { return Promise.resolve(); },
    pause() {},
    setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
    appendChild(child) { child.parentNode = el; el.children.push(child); if (child.id) doc._byId.set(child.id, child); return child; },
    remove() { if (this.id) doc._byId.delete(this.id); if (this.parentNode) { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; } },
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 148, height: 148 }),
    ...eventTarget(),
  };
  return el;
}

function prefsStore(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    prefHasUserValue: k => store.has(k),
    getPrefType: k => (!store.has(k) ? 0 : typeof store.get(k) === 'boolean' ? 128 : 32),
    getBoolPref: (k, d) => (store.has(k) ? Boolean(store.get(k)) : d),
    getStringPref: (k, d) => (store.has(k) ? String(store.get(k)) : d),
    setBoolPref: (k, v) => store.set(k, Boolean(v)),
    setStringPref: (k, v) => store.set(k, String(v)),
    _store: store,
  };
}

function fakeTrack() {
  return { kind: 'video', stoppedCount: 0, stop() { this.stoppedCount += 1; }, ...eventTarget() };
}

function env({ getUserMedia, confirmUserStart, prefs } = {}) {
  const doc = {
    _byId: new Map(),
    createElementNS: (_ns, tag) => element(tag, doc),
    createElement: tag => element(tag, doc),
    getElementById: id => doc._byId.get(id) || null,
  };
  doc.documentElement = element('window', doc);
  const calls = [];
  const tracks = [];
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    navigator: {
      mediaDevices: {
        getUserMedia: getUserMedia || (async (constraints) => {
          calls.push(constraints);
          const t = fakeTrack();
          tracks.push(t);
          return { getTracks: () => [t], getVideoTracks: () => [t] };
        }),
      },
    },
    ...eventTarget(),
  };
  const p = prefs || prefsStore();
  const ctrl = createRecordingCameraController({ window: win, document: doc, prefs: p, ...(confirmUserStart ? { confirmUserStart } : {}) });
  return { win, doc, prefs: p, ctrl, calls, tracks };
}

const started = (id, userInitiated, extra = {}) => ({ type: 'recording', state: 'started', id, startedAtMs: 1, dir: '/tmp/fake', ...(userInitiated === undefined ? {} : { userInitiated }), ...extra });
const tick = () => new Promise(r => setImmediate(r));

test('P6S-a contract helpers: only "started" is a start; every other value is a stop', () => {
  assert.equal(RECORDING_SESSION_STATES.STARTED, 'started');
  assert.equal(RECORDING_SESSION_STATES.STOPPED, 'stopped');
  assert.equal(isRecordingSessionStarted({ state: 'started' }), true);
  assert.equal(isRecordingSessionStarted({ status: 'started' }), true);
  for (const v of ['recording', 'failed', 'error', 'cancelled', 'idle', 'finished', 'stopped', 'STARTED', ' started', 'unknown', '', null, undefined]) {
    assert.equal(isRecordingSessionStarted({ state: v }), false, `state ${JSON.stringify(v)}`);
  }
  assert.equal(isRecordingSessionStarted(null), false);
});

test('P6S-a camera: started + userInitiated true turns the camera on; false or missing never calls getUserMedia', async () => {
  const on = env();
  const s1 = await on.ctrl.onBridgeEvent(started('rec-user', true));
  assert.equal(on.calls.length, 1);
  assert.equal(s1.state, RECORDING_CAMERA_STATES.ACTIVE);
  assert.equal(s1.userInitiated, true);
  assert.equal(on.ctrl.element.hidden, false);
  on.ctrl.dispose();

  for (const flag of [false, undefined, 'true', 1]) {
    const off = env();
    const s = await off.ctrl.onBridgeEvent(started('rec-agent', flag));
    assert.equal(off.calls.length, 0, `userInitiated ${JSON.stringify(flag)}`);
    assert.equal(s.state, RECORDING_CAMERA_STATES.DISABLED);
    assert.equal(s.reason, 'not-user-initiated');
    assert.equal(off.ctrl.element.hidden, true);
    // turning the setting on during an agent recording still does not open the camera
    await off.ctrl.setEnabled(true, { persist: false });
    assert.equal(off.calls.length, 0);
    off.ctrl.dispose();
  }
});

test('P6S-a camera: the window-side confirmation must also agree (an HTTP claim alone is not enough)', async () => {
  const seen = [];
  const e = env({ confirmUserStart: (d) => { seen.push(d.id); return d.id === 'rec-clicked'; } });
  await e.ctrl.onBridgeEvent(started('rec-http-claim', true));
  assert.equal(e.calls.length, 0);
  assert.equal(e.ctrl.getStatus().reason, 'not-user-initiated');
  await e.ctrl.onBridgeEvent({ type: 'recording', state: 'stopped', id: 'rec-http-claim' });
  await e.ctrl.onBridgeEvent(started('rec-clicked', true));
  assert.equal(e.calls.length, 1);
  assert.equal(e.ctrl.getStatus().state, RECORDING_CAMERA_STATES.ACTIVE);
  assert.deepEqual(seen, ['rec-http-claim', 'rec-clicked']);
  // a throwing confirmation counts as "not confirmed"
  const t = env({ confirmUserStart: () => { throw new Error('boom'); } });
  await t.ctrl.onBridgeEvent(started('rec-x', true));
  assert.equal(t.calls.length, 0);
  e.ctrl.dispose();
  t.ctrl.dispose();
});

test('P6S-a camera: failed, recording, error, unknown values and a userInitiated false restart all stop the tracks at once', async () => {
  for (const next of [
    { type: 'recording', state: 'failed', id: 'rec-a' },
    { type: 'recording', state: 'recording', id: 'rec-a' },
    { type: 'recording', state: 'error', id: 'rec-a' },
    { type: 'recording', state: 'cancelled', id: 'rec-a' },
    { type: 'recording', state: 'finished', id: 'rec-a' },
    { type: 'recording', state: 'idle', id: 'rec-a' },
    { type: 'recording', state: 'mystery', id: 'rec-a' },
    { type: 'recording', id: 'rec-a' },
    { type: 'recording', status: 'failed', id: 'rec-a' },
    { type: 'recording', state: 'stopped', id: 'rec-other' },
    started('rec-a', false),
  ]) {
    const e = env();
    await e.ctrl.onBridgeEvent(started('rec-a', true));
    assert.equal(e.ctrl.getStatus().state, RECORDING_CAMERA_STATES.ACTIVE);
    await e.ctrl.onBridgeEvent(next);
    const label = JSON.stringify(next);
    assert.equal(e.tracks[0].stoppedCount, 1, `tracks stopped after ${label}`);
    assert.equal(e.ctrl.element.hidden, true, label);
    assert.equal(e.ctrl.videoElement.srcObject, null, label);
    assert.equal(e.ctrl.getStatus().visible, false, label);
    e.ctrl.dispose();
  }
});

test('P6S-a camera: the same events through the window CustomEvent path behave the same', async () => {
  const e = env();
  e.win.dispatchEvent({ type: RECORDING_STATE_EVENT, detail: started('rec-dom', true) });
  await tick();
  assert.equal(e.ctrl.getStatus().state, RECORDING_CAMERA_STATES.ACTIVE);
  e.win.dispatchEvent({ type: RECORDING_STATE_EVENT, detail: { state: 'failed', id: 'rec-dom' } });
  await tick();
  assert.equal(e.tracks[0].stoppedCount, 1);
  assert.equal(e.ctrl.getStatus().state, RECORDING_CAMERA_STATES.IDLE);
  e.ctrl.dispose();
});

test('P6S-a camera: a lost bridge connection turns the camera off; so do unload and pagehide', async () => {
  const d = env();
  await d.ctrl.onBridgeEvent(started('rec-d', true));
  const st = d.ctrl.onBridgeDisconnected();
  assert.equal(d.tracks[0].stoppedCount, 1);
  assert.equal(st.state, RECORDING_CAMERA_STATES.IDLE);
  assert.equal(st.reason, 'bridge-disconnected');
  assert.equal(d.ctrl.element.hidden, true);
  // idle + disconnect is a no-op
  assert.equal(d.ctrl.onBridgeDisconnected().state, RECORDING_CAMERA_STATES.IDLE);
  d.ctrl.dispose();

  for (const type of ['unload', 'pagehide']) {
    const u = env();
    await u.ctrl.onBridgeEvent(started('rec-u', true));
    u.win.dispatchEvent({ type });
    assert.equal(u.tracks[0].stoppedCount, 1, type);
    assert.equal(u.doc.getElementById(u.ctrl.element.id), null, `${type} removes the HUD`);
    // events after unload do nothing
    await u.ctrl.onBridgeEvent(started('rec-u2', true));
    assert.equal(u.calls.length, 1, type);
  }
});

test('P6S-a camera: an unavailable session never calls getUserMedia again for the same started; a new session may', async () => {
  let n = 0;
  const e = env({ getUserMedia: async () => { n += 1; throw Object.assign(new Error('busy'), { name: 'NotReadableError' }); } });
  const s1 = await e.ctrl.onBridgeEvent(started('rec-u', true));
  assert.equal(s1.state, RECORDING_CAMERA_STATES.UNAVAILABLE);
  assert.equal(n, 1);
  await e.ctrl.onBridgeEvent(started('rec-u', true));
  e.win.dispatchEvent({ type: RECORDING_STATE_EVENT, detail: started('rec-u', true) });
  await tick();
  assert.equal(n, 1, 'no second getUserMedia in an unavailable session');
  assert.equal(e.ctrl.getStatus().state, RECORDING_CAMERA_STATES.UNAVAILABLE);
  await e.ctrl.onBridgeEvent({ type: 'recording', state: 'stopped', id: 'rec-u' });
  await e.ctrl.onBridgeEvent(started('rec-u-next', true));
  assert.equal(n, 2, 'the next recording session tries again');
  e.ctrl.dispose();
});

test('P6S-a camera: × hides the camera for this recording session only; the next session shows it again and the setting is unchanged', async () => {
  const prefs = prefsStore();
  const e = env({ prefs });
  await e.ctrl.onBridgeEvent(started('rec-1', true));
  assert.equal(e.ctrl.getStatus().state, RECORDING_CAMERA_STATES.ACTIVE);
  e.ctrl.hideButton.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  assert.equal(e.tracks[0].stoppedCount, 1);
  assert.equal(e.ctrl.element.hidden, true);
  assert.equal(e.ctrl.getStatus().reason, 'hidden-for-session');
  assert.equal(e.ctrl.getStatus().hiddenForSession, true);
  assert.equal(e.ctrl.isEnabled(), true);
  assert.equal(prefs._store.has(RECORDING_CAMERA_PREF), false, 'no pref is written');
  // the same session's duplicate started does not bring it back
  await e.ctrl.onBridgeEvent(started('rec-1', true));
  assert.equal(e.calls.length, 1);
  assert.equal(e.ctrl.element.hidden, true);
  // next session -> shown again
  await e.ctrl.onBridgeEvent({ type: 'recording', state: 'stopped', id: 'rec-1' });
  await e.ctrl.onBridgeEvent(started('rec-2', true));
  assert.equal(e.calls.length, 2);
  assert.equal(e.ctrl.getStatus().state, RECORDING_CAMERA_STATES.ACTIVE);
  assert.equal(e.ctrl.element.hidden, false);
  assert.equal(e.ctrl.getStatus().hiddenForSession, false);
  e.ctrl.dispose();

  // a new started for another id without a stop in between (missed stop) also shows it again
  const m = env();
  await m.ctrl.onBridgeEvent(started('rec-a', true));
  m.ctrl.hideButton.dispatchEvent({ type: 'click' });
  await m.ctrl.onBridgeEvent(started('rec-b', true));
  assert.equal(m.calls.length, 2);
  assert.equal(m.ctrl.element.hidden, false);
  m.ctrl.dispose();
});

test('P6S-a camera: with the look off the module still gives the HUD its structure (fixed, sized, round), never a raw video', async () => {
  const e = env();
  const s = e.ctrl.element.style;
  assert.equal(s.position, 'fixed');
  assert.equal(s.width, '148px');
  assert.equal(s.height, '148px');
  assert.equal(s.borderRadius, '50%');
  assert.equal(s.overflow, 'hidden');
  assert.equal(s.right, '24px');
  assert.equal(s.bottom, '72px', 'over the row of the tools, not on it');
  const v = e.ctrl.videoElement.style;
  assert.equal(v.width, '100%');
  assert.equal(v.height, '100%');
  assert.equal(v.objectFit, 'cover');
  assert.equal(v.borderRadius, '50%');
  assert.equal(e.ctrl.hideButton.style.position, 'absolute');
  // drag then reset returns to the default corner
  e.ctrl.resetPosition();
  assert.equal(s.right, '24px');
  assert.equal(s.left, '');
  e.ctrl.dispose();
});

function hudRig({ startRecording = { id: 'rec-click', startedAtMs: 5, file: '/tmp/fake/rec-click.mp4' } } = {}) {
  const events = [];
  const posts = [];
  const notices = [];
  const gets = [];
  class FakeCustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }
  const win = { CustomEvent: FakeCustomEvent, dispatchEvent: ev => { events.push(ev); return true; } };
  const node = () => ({ attrs: new Map(), children: [], hidden: false, setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k) ?? null; }, removeAttribute(k) { this.attrs.delete(k); }, appendChild(c) { this.children.push(c); c.parentNode = this; return c; }, addEventListener() {}, querySelector: () => null, remove() {} });
  const doc = { createElementNS: () => node(), createElement: () => node() };
  let release = null;
  const hud = createRecordingHudController({
    window: win,
    document: doc,
    setInterval: () => 1,
    clearInterval: () => {},
    requestUrl: p => p,
    notify: (m) => notices.push(m),
    fetch: async (url, init) => {
      if (url === '/v1/recording') { gets.push(url); return { ok: true, json: async () => ({ status: 'idle' }) }; }
      if (url === '/v1/recording/start') {
        posts.push(JSON.parse(init.body));
        await new Promise(r => { release = r; });
        return { ok: true, json: async () => ({ status: 'recording', recording: startRecording }) };
      }
      if (url === '/v1/recording/stop') return { ok: true, json: async () => ({ status: 'finished', recording: { id: 'rec-click', file: '/tmp/fake/rec-click.mp4' } }) };
      throw new Error(url);
    },
  });
  hud.setEnabled(true);
  return { hud, events, posts, notices, gets, releaseStart: () => release?.() };
}

test('P6S-a record button: the start request says initiator user with a fresh one-time value, and only the window-confirmed start goes out as userInitiated: true', async () => {
  const r = hudRig();
  assert.equal(r.hud.pendingUserNonce(), null, 'no press, no value');
  const clicking = r.hud.click();
  await tick();
  assert.equal(r.posts.length, 1);
  assert.deepEqual(Object.keys(r.posts[0]).sort(), ['initiator', 'nonce']);
  assert.equal(r.posts[0].initiator, 'user');
  assert.match(r.posts[0].nonce, /^[0-9a-f]{48}$/);
  // the Desk window reports the same value for its pending press (located report)
  assert.equal(r.hud.pendingUserNonce(), r.posts[0].nonce);
  // the bridge says started while this window's start request is still pending (SSE before the HTTP answer)
  assert.equal(r.hud.isUserStartPending(), true);
  r.hud.onSessionEvent(started('rec-click', true, { startedAtMs: 5 }));
  r.releaseStart();
  await clicking;
  assert.equal(r.events.at(-1).detail.state, 'started');
  assert.equal(r.events.at(-1).detail.userInitiated, true);
  assert.equal(r.hud.wasUserStarted('rec-click'), true);
  assert.equal(r.hud.isUserStartPending(), false);
  assert.equal(r.hud.pendingUserNonce(), null, 'the value is dropped after the answer');
  // a second press makes a different value
  const r2 = hudRig();
  const c3 = r2.hud.click();
  await tick();
  assert.notEqual(r2.posts[0].nonce, r.posts[0].nonce);
  r2.releaseStart();
  await c3;

  // an agent / HTTP start the button did not make: even a bridge userInitiated: true is sent on as false
  const a = hudRig();
  a.hud.onSessionEvent(started('rec-agent', true));
  assert.equal(a.events.at(-1).detail.userInitiated, false);
  assert.equal(a.hud.wasUserStarted('rec-agent'), false);
  // the button's start, but the bridge says false -> false
  const b = hudRig();
  const c2 = b.hud.click();
  await tick();
  b.releaseStart();
  await c2;
  b.hud.onSessionEvent(started('rec-click', false, { startedAtMs: 5 }));
  assert.equal(b.events.at(-1).detail.userInitiated, false);
});

test('P6S-a record button: a non-started/stopped bridge state ends the recording in the window and goes out as "stopped" only', async () => {
  const r = hudRig();
  r.hud.onSessionEvent(started('rec-f', false));
  assert.equal(r.hud.status().phase, 'recording');
  const out = r.hud.onSessionEvent({ type: 'recording', state: 'failed', id: 'rec-f' });
  assert.equal(out.state, 'stopped');
  assert.equal(r.hud.status().phase, 'idle');
  // a failed for another recording id is ignored
  r.hud.onSessionEvent(started('rec-g', false));
  assert.equal(r.hud.onSessionEvent({ type: 'recording', state: 'failed', id: 'rec-other' }), null);
  assert.equal(r.hud.status().phase, 'recording');
  for (const ev of r.events) assert.ok(['started', 'stopped'].includes(ev.detail.state), `dispatched ${ev.detail.state}`);
  for (const ev of r.events.filter(e => e.detail.state === 'started')) assert.equal(typeof ev.detail.userInitiated, 'boolean');
});

test('P6S-a surface wiring: camera confirmation, disconnect hook and the one-time value (userNonce) in the located report are connected', () => {
  const js = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(js, /confirmUserStart: \(detail\) => screenRecordingHud\?\.wasUserStarted\?\.\(detail\?\.id\) === true/);
  assert.match(js, /recordingCameraController\?\.onBridgeDisconnected\?\.\(\)/);
  assert.match(js, /state: 'located'[^\n]*userNonce: screenRecordingHud\?\.pendingUserNonce\?\.\(\) \?\? null/);
  assert.match(js, /screenRecordingHud\?\.onBridgeDisconnected\?\.\(\)/);
  assert.doesNotMatch(js, /userStart: screenRecordingHud/, 'the old boolean report is gone');
});

test('P6S-a RECCAM CSS: no cut :is() selector, every selector is scoped, hover and focus-within show the × button', () => {
  const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
  const begin = css.indexOf('/* EGD-DESIGN-V9-RECCAM-BEGIN */');
  const end = css.indexOf('/* EGD-DESIGN-V9-RECCAM-END */');
  assert.ok(begin > 0 && end > begin);
  const block = css.slice(begin, end).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(block, /:is\(\s*:hover\s*,\s*\n?\s*:root/, 'the auto-scoping cut inside :is() is fixed');
  const rules = [...block.matchAll(/([^{}]+)\{[^{}]*\}/g)];
  for (const [, selList] of rules) {
    // split on top-level commas only
    let depth = 0, cur = '';
    const sels = [];
    for (const ch of selList) {
      if (ch === '(') depth += 1;
      if (ch === ')') depth -= 1;
      if (ch === ',' && depth === 0) { sels.push(cur); cur = ''; } else cur += ch;
    }
    sels.push(cur);
    for (const sel of sels.map(s => s.trim()).filter(Boolean)) {
      assert.ok(sel.startsWith(':root.egd-design-virtual '), `scoped: ${sel}`);
      assert.equal((sel.match(/:root/g) || []).length, 1, `one :root per selector: ${sel}`);
    }
  }
  // the intended selector: one :is() with both conditions (the form the focus audit egdesk-design-v9-focusall reads as already answered)
  assert.match(block, /:root\.egd-design-virtual #egd-recording-camera-hud:is\(:hover, :focus-within\) \.egd-recording-camera-hide \{\n  opacity: 1;/);
});

test('P6S-a (H0c C2): a stop that says the recording was not saved gets the failure notice, never the saved notice', async () => {
  const r = hudRig();
  r.hud.onSessionEvent(started('rec-crash', false));
  const out = r.hud.onSessionEvent({ type: 'recording', state: 'stopped', id: 'rec-crash', startedAtMs: 1, dir: '/tmp/fake', saved: false, reason: 'recorder-exit-1' });
  assert.equal(out.state, 'stopped');
  assert.equal(out.saved, false);
  assert.equal(r.hud.status().phase, 'idle');
  assert.deepEqual(r.notices, [RECORDING_HUD_COPY.notSaved(RECORDING_HUD_COPY.reasonRecorderExited)]);
  assert.equal(r.notices.some(m => m.startsWith('화면 녹화를 저장했습니다')), false);
  // a saved stop still gets the saved notice (unchanged)
  const s2 = hudRig();
  s2.hud.onSessionEvent(started('rec-ok', false));
  s2.hud.onSessionEvent({ type: 'recording', state: 'stopped', id: 'rec-ok', startedAtMs: 1, dir: '/tmp/fake' });
  assert.deepEqual(s2.notices, [RECORDING_HUD_COPY.savedAt('/tmp/fake')]);
});

test('P6S-a (H0c C3): a lost bridge returns the record button and its clock to stopped, tells the window, and re-reads the bridge after reconnect', async () => {
  const r = hudRig();
  r.hud.onSessionEvent(started('rec-live', false));
  assert.equal(r.hud.status().phase, 'recording');
  const before = r.events.length;
  const out = r.hud.onBridgeDisconnected();
  assert.equal(out.state, 'stopped');
  assert.equal(out.id, 'rec-live');
  assert.equal(r.hud.status().phase, 'idle');
  assert.equal(r.hud.status().active, null);
  assert.equal(r.events.length, before + 1);
  assert.equal(r.events.at(-1).detail.state, 'stopped');
  assert.deepEqual(r.notices, [RECORDING_HUD_COPY.stoppedWithError(RECORDING_HUD_COPY.reasonNetwork, '')]);
  // idle + disconnect: nothing to stop, nothing sent
  assert.equal(r.hud.onBridgeDisconnected(), null);
  assert.equal(r.events.length, before + 1);
  // the next bridge state after reconnect (setEnabled(true), unchanged) reads GET /v1/recording once
  const gets = r.gets.length;
  r.hud.setEnabled(true);
  await tick();
  assert.equal(r.gets.length, gets + 1);
  r.hud.setEnabled(true);
  await tick();
  assert.equal(r.gets.length, gets + 1, 'only once');
});

test('P6S-a: a person-started recording whose microphone could not be used says it records without sound', async () => {
  const r = hudRig({ startRecording: { id: 'rec-m', startedAtMs: 5, file: '/tmp/fake/rec-m.mp4', mic: { enabled: true, active: false, reason: 'microphone-permission-not-determined' } } });
  const c = r.hud.click();
  await tick();
  r.releaseStart();
  await c;
  assert.deepEqual(r.notices, [RECORDING_HUD_COPY.micUnavailable]);
  const q = hudRig({ startRecording: { id: 'rec-q', startedAtMs: 5, mic: { enabled: false, active: false, reason: 'disabled' } } });
  const c2 = q.hud.click();
  await tick();
  q.releaseStart();
  await c2;
  assert.deepEqual(q.notices, [], 'microphone off by default: no notice');
});

test('P6S-a camera: after a lost bridge the camera keeps its reason when the record button then reports the stop', async () => {
  const e = env();
  await e.ctrl.onBridgeEvent(started('rec-d2', true));
  e.ctrl.onBridgeDisconnected();
  await e.ctrl.handleRecordingState({ type: 'recording', state: 'stopped', id: 'rec-d2' });
  assert.equal(e.ctrl.getStatus().state, RECORDING_CAMERA_STATES.IDLE);
  assert.equal(e.ctrl.getStatus().reason, 'bridge-disconnected');
  assert.equal(e.tracks[0].stoppedCount, 1);
  e.ctrl.dispose();
});

// Round 20261215 P6S-a / R2-L2: the recording mask module is read in Firefox's system scope (importESModule without
// { global: 'current' }), which has no setTimeout/clearTimeout. A bare timer used as a default value would throw there the first
// time a caller leaves the timer out, while node (which has the globals) would still pass.
test('P6S-a / R2-L2: the recording mask module names no bare timer, not even as a default value', async () => {
  const src = fs.readFileSync(path.join(APP_DIR, 'overlay', 'resources', 'EGDeskRecordingMask.sys.mjs'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1');
  const bare = code.match(/(^|[^.\w$'"`])(setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame)\b/gm) || [];
  assert.deepEqual(bare, []);
  assert.match(code, /import \{ setSystemTimeout, clearSystemTimeout \} from '\.\/EGDeskSystemTimer\.sys\.mjs'/);
  // The default timer still works where one exists: a card that never answers is covered whole after maskQueryMs.
  const { collectWindowMaskBoxes } = await import('../overlay/resources/EGDeskRecordingMask.sys.mjs');
  const out = await collectWindowMaskBoxes({
    frames: () => [{ id: 'card-1', rect: { left: 0, top: 0, width: 100, height: 80 }, query: () => new Promise(() => {}) }],
    chromeCovers: () => [],
    maskQueryMs: 5,
  });
  assert.equal(out.wholeCards, 1);
  assert.ok(out.boxes.length >= 1);
});
