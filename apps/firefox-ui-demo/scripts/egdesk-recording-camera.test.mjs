// 임시 이름: Lane P6b 녹화 중 HUD 원형 카메라 상태 머신·드래그·연결·CSS 토큰 시험
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RECORDING_CAMERA_PREF,
  RECORDING_STATE_EVENT,
  RECORDING_CAMERA_ELEMENT_ID,
  RECORDING_CAMERA_STATES,
  normalizeRecordingCameraEnabled,
  readRecordingCameraEnabled,
  writeRecordingCameraEnabled,
  classifyMediaError,
  clampCameraPosition,
  createRecordingCameraController,
} from '../overlay/resources/EGDeskRecordingCamera.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, once: Boolean(opts && typeof opts === 'object' ? opts.once : false) });
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      listeners.set(type, arr.filter(x => x.fn !== fn));
    },
    dispatchEvent(ev) {
      const arr = [...(listeners.get(ev.type) || [])];
      for (const entry of arr) {
        if (entry.once) this.removeEventListener(ev.type, entry.fn);
        entry.fn(ev);
      }
      return true;
    },
    _listenerCount(type) {
      return (listeners.get(type) || []).length;
    },
  };
}

function createMockElement(tag, doc) {
  const et = createMockEventTarget();
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    id: '',
    className: '',
    hidden: false,
    textContent: '',
    style: {},
    dataset: {},
    children,
    parentNode: null,
    srcObject: null,
    autoplay: false,
    muted: false,
    playsInline: false,
    playCalls: 0,
    pauseCalls: 0,
    play() { this.playCalls += 1; return Promise.resolve(); },
    pause() { this.pauseCalls += 1; },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'class') {
        this.className = String(v);
        classes.clear();
        for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    classList: {
      add(...cs) { for (const c of cs) classes.add(c); },
      remove(...cs) { for (const c of cs) classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      if (child.id) doc._byId.set(child.id, child);
      return child;
    },
    remove() {
      if (this.id && doc._byId.get(this.id) === this) doc._byId.delete(this.id);
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    },
    closest(sel) {
      if (sel === '.egd-recording-camera-hide' && classes.has('egd-recording-camera-hide')) return el;
      return null;
    },
    getBoundingClientRect() {
      const left = Number.parseFloat(this.style.left);
      const top = Number.parseFloat(this.style.top);
      return {
        left: Number.isFinite(left) ? left : 1280 - 148 - 24,
        top: Number.isFinite(top) ? top : 720 - 148 - 24,
        width: 148,
        height: 148,
      };
    },
    ...et,
  };
  return el;
}

function createMockPrefs(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    prefHasUserValue(k) { return store.has(k); },
    getPrefType(k) {
      if (!store.has(k)) return 0;
      const v = store.get(k);
      if (typeof v === 'boolean') return 128;
      if (typeof v === 'number') return 64;
      return 32;
    },
    getBoolPref(k, fallback) { return store.has(k) ? Boolean(store.get(k)) : fallback; },
    getStringPref(k, fallback) { return store.has(k) ? String(store.get(k)) : fallback; },
    setBoolPref(k, v) { store.set(k, Boolean(v)); },
    setStringPref(k, v) { store.set(k, String(v)); },
    _store: store,
  };
}

function createFakeTrack(kind = 'video') {
  const et = createMockEventTarget();
  return {
    kind,
    readyState: 'live',
    stoppedCount: 0,
    stop() {
      this.stoppedCount += 1;
      this.readyState = 'ended';
    },
    ...et,
  };
}

function createFakeStream(tracks = [createFakeTrack('video')]) {
  return {
    tracks,
    getTracks() { return [...tracks]; },
    getVideoTracks() { return tracks.filter(t => t.kind === 'video'); },
  };
}

function createEnv({ getUserMedia, prefs } = {}) {
  const doc = {
    _byId: new Map(),
    documentElement: null,
    createElementNS(_ns, tag) { return createMockElement(tag, doc); },
    createElement(tag) { return createMockElement(tag, doc); },
    getElementById(id) { return doc._byId.get(id) || null; },
  };
  doc.documentElement = createMockElement('window', doc);
  const winEt = createMockEventTarget();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    navigator: getUserMedia === null ? {} : {
      mediaDevices: {
        getUserMedia: getUserMedia || (async () => createFakeStream()),
      },
    },
    ...winEt,
  };
  return { win, doc, prefs: prefs || createMockPrefs() };
}

test('recording started -> shows circular HUD video; stopped -> hides and stops all tracks', async () => {
  const tracks = [createFakeTrack('video'), createFakeTrack('video')];
  const stream = createFakeStream(tracks);
  const calls = [];
  const { win, doc, prefs } = createEnv({
    getUserMedia: async (constraints) => {
      calls.push(constraints);
      return stream;
    },
  });

  const statuses = [];
  const ctrl = createRecordingCameraController({
    window: win,
    document: doc,
    prefs,
    onStatusChange: (s) => statuses.push(s),
  });

  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.IDLE);
  assert.equal(ctrl.element.hidden, true);
  assert.equal(doc.getElementById(RECORDING_CAMERA_ELEMENT_ID), ctrl.element);

  // P6a가 발행하는 CustomEvent('egdesk-recording-state') 시뮬레이션
  win.dispatchEvent({
    type: RECORDING_STATE_EVENT,
    detail: { state: 'started', userInitiated: true, id: 'rec-20261215-abc123', startedAtMs: 1700000000000, dir: '/tmp/rec' },
  });
  await new Promise(r => setImmediate(r));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].audio, false);
  assert.ok(calls[0].video);
  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.ACTIVE);
  assert.equal(ctrl.getStatus().visible, true);
  assert.equal(ctrl.getStatus().trackCount, 2);
  assert.equal(ctrl.element.hidden, false);
  assert.equal(ctrl.videoElement.srcObject, stream);
  assert.equal(ctrl.videoElement.muted, true);
  assert.equal(ctrl.videoElement.playCalls, 1);

  // 같은 녹화 ID로 브리지 브로드캐스트(type 'recording')가 중복 도착해도 스트림을 두 번 열지 않는다
  await ctrl.onBridgeEvent({
    type: 'recording',
    state: 'started',
    userInitiated: true,
    id: 'rec-20261215-abc123',
    startedAtMs: 1700000000000,
    dir: '/tmp/rec',
  });
  assert.equal(calls.length, 1);

  // 녹화 정지 -> 숨김 + 모든 트랙 stop
  win.dispatchEvent({
    type: RECORDING_STATE_EVENT,
    detail: { state: 'stopped', id: 'rec-20261215-abc123', startedAtMs: 1700000000000, dir: '/tmp/rec' },
  });
  await new Promise(r => setImmediate(r));

  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.IDLE);
  assert.equal(ctrl.getStatus().visible, false);
  assert.equal(ctrl.getStatus().trackCount, 0);
  assert.equal(ctrl.element.hidden, true);
  assert.equal(ctrl.videoElement.srcObject, null);
  assert.equal(ctrl.videoElement.pauseCalls, 1);
  assert.equal(tracks[0].stoppedCount, 1);
  assert.equal(tracks[1].stoppedCount, 1);
  assert.ok(statuses.some(s => s.state === RECORDING_CAMERA_STATES.ACTIVE));

  ctrl.dispose();
});

test('camera denied or unavailable -> quietly hidden and records status without throwing', async () => {
  const deniedErr = Object.assign(new Error('Permission denied by user'), { name: 'NotAllowedError' });
  const env1 = createEnv({ getUserMedia: async () => { throw deniedErr; } });
  const ctrl1 = createRecordingCameraController({ window: env1.win, document: env1.doc, prefs: env1.prefs });

  const status1 = await ctrl1.handleRecordingState({ state: 'started', userInitiated: true, id: 'rec-denied-1', startedAtMs: 1, dir: '/tmp' });
  assert.equal(status1.state, RECORDING_CAMERA_STATES.UNAVAILABLE);
  assert.equal(status1.visible, false);
  assert.equal(status1.reason, 'permission-denied');
  assert.equal(status1.errorName, 'NotAllowedError');
  assert.equal(ctrl1.element.hidden, true);
  assert.equal(ctrl1.videoElement.srcObject, null);
  ctrl1.dispose();

  // navigator.mediaDevices가 없는 환경
  const env2 = createEnv({ getUserMedia: null });
  const ctrl2 = createRecordingCameraController({ window: env2.win, document: env2.doc, prefs: env2.prefs });
  const status2 = await ctrl2.onBridgeEvent({ type: 'recording', state: 'started', userInitiated: true, id: 'rec-nomd-1' });
  assert.equal(status2.state, RECORDING_CAMERA_STATES.UNAVAILABLE);
  assert.equal(status2.reason, 'media-unavailable');
  assert.equal(ctrl2.element.hidden, true);
  ctrl2.dispose();
});

test('race safety: stop arriving before getUserMedia resolves stops late tracks immediately and stays hidden', async () => {
  let resolveMedia;
  const lateTrack = createFakeTrack('video');
  const lateStream = createFakeStream([lateTrack]);
  const { win, doc, prefs } = createEnv({
    getUserMedia: () => new Promise(resolve => { resolveMedia = resolve; }),
  });
  const ctrl = createRecordingCameraController({ window: win, document: doc, prefs });

  const startPromise = ctrl.handleRecordingState({ state: 'started', userInitiated: true, id: 'rec-race-1' });
  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.STARTING);

  await ctrl.handleRecordingState({ state: 'stopped', id: 'rec-race-1' });
  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.IDLE);

  resolveMedia(lateStream);
  await startPromise;

  assert.equal(lateTrack.stoppedCount, 1, '늦게 도착한 스트림 트랙도 즉시 stop 되어야 한다');
  assert.equal(ctrl.element.hidden, true);
  assert.equal(ctrl.videoElement.srcObject, null);
  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.IDLE);
  ctrl.dispose();
});

test('setting disables camera before or during recording and persists pref', async () => {
  let calls = 0;
  let lastTrack = null;
  const { win, doc, prefs } = createEnv({
    prefs: createMockPrefs({ [RECORDING_CAMERA_PREF]: false }),
    getUserMedia: async () => {
      calls += 1;
      lastTrack = createFakeTrack('video');
      return createFakeStream([lastTrack]);
    },
  });
  const ctrl = createRecordingCameraController({ window: win, document: doc, prefs });
  assert.equal(ctrl.isEnabled(), false);

  // 설정 꺼짐 상태에서 녹화 시작 -> getUserMedia 호출 없음
  const st = await ctrl.handleRecordingState({ state: 'started', userInitiated: true, id: 'rec-off-1' });
  assert.equal(calls, 0);
  assert.equal(st.state, RECORDING_CAMERA_STATES.DISABLED);
  assert.equal(ctrl.element.hidden, true);

  // 녹화 중 설정 켜기 -> 즉시 카메라 켜짐
  const onStatus = await ctrl.setEnabled(true);
  assert.equal(calls, 1);
  assert.equal(onStatus.state, RECORDING_CAMERA_STATES.ACTIVE);
  assert.equal(ctrl.element.hidden, false);
  assert.equal(prefs.getBoolPref(RECORDING_CAMERA_PREF, false), true);

  // 닫기(카메라 끄기) 버튼 클릭 -> 트랙 stop + 숨김. round 20261215 P6S-a: 이번 녹화 세션에서만 끄고 설정은 그대로(다시 켜는 화면이 없으므로)
  ctrl.hideButton.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setImmediate(r));
  assert.equal(lastTrack.stoppedCount, 1);
  assert.equal(ctrl.element.hidden, true);
  assert.equal(ctrl.isEnabled(), true);
  assert.equal(prefs.getBoolPref(RECORDING_CAMERA_PREF, false), true);
  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.DISABLED);
  assert.equal(ctrl.getStatus().reason, 'hidden-for-session');

  ctrl.dispose();
});

test('unexpected track ended event quietly hides camera and records track-ended', async () => {
  const track = createFakeTrack('video');
  const { win, doc, prefs } = createEnv({
    getUserMedia: async () => createFakeStream([track]),
  });
  const ctrl = createRecordingCameraController({ window: win, document: doc, prefs });
  await ctrl.handleRecordingState({ state: 'started', userInitiated: true, id: 'rec-end-1' });
  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.ACTIVE);

  track.dispatchEvent({ type: 'ended' });
  assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.UNAVAILABLE);
  assert.equal(ctrl.getStatus().reason, 'track-ended');
  assert.equal(ctrl.element.hidden, true);
  assert.equal(ctrl.videoElement.srcObject, null);
  ctrl.dispose();
});

test('dragging moves circular HUD inside clamped viewport bounds and resetPosition restores bottom-right', async () => {
  const { win, doc, prefs } = createEnv();
  const ctrl = createRecordingCameraController({ window: win, document: doc, prefs });
  await ctrl.handleRecordingState({ state: 'started', userInitiated: true, id: 'rec-drag-1' });

  assert.deepEqual(ctrl.getStatus().position, { anchor: 'bottom-right' });

  // 기본 위치(1108, 548)에서 (300, 200) 방향으로 드래그
  ctrl.element.dispatchEvent({
    type: 'pointerdown',
    button: 0,
    pointerId: 1,
    clientX: 1150,
    clientY: 600,
    target: ctrl.element,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(ctrl.element.classList.contains('egd-recording-camera-dragging'), true);

  win.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 342, clientY: 252, preventDefault() {} });
  win.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  assert.equal(ctrl.element.classList.contains('egd-recording-camera-dragging'), false);
  assert.deepEqual(ctrl.getStatus().position, { x: 300, y: 200 });
  assert.equal(ctrl.element.style.left, '300px');
  assert.equal(ctrl.element.style.top, '200px');
  assert.equal(ctrl.element.style.right, 'auto');

  // 화면 밖 좌표로 리사이즈 시 경계 안으로 재보정
  win.innerWidth = 400;
  win.innerHeight = 300;
  win.dispatchEvent({ type: 'resize' });
  assert.equal(ctrl.getStatus().position.x, 400 - 148 - 24);
  assert.equal(ctrl.getStatus().position.y, 300 - 148 - 24);

  ctrl.resetPosition();
  assert.deepEqual(ctrl.getStatus().position, { anchor: 'bottom-right' });
  assert.equal(ctrl.element.style.left, '');
  ctrl.dispose();
});

test('pure helpers: pref normalization, error classification, and clampCameraPosition', () => {
  assert.equal(normalizeRecordingCameraEnabled(undefined), true);
  assert.equal(normalizeRecordingCameraEnabled('on'), true);
  assert.equal(normalizeRecordingCameraEnabled('off'), false);
  assert.equal(normalizeRecordingCameraEnabled('false'), false);
  assert.equal(normalizeRecordingCameraEnabled(false), false);

  const prefs = createMockPrefs();
  assert.equal(readRecordingCameraEnabled(prefs), true);
  writeRecordingCameraEnabled(prefs, false);
  assert.equal(readRecordingCameraEnabled(prefs), false);

  assert.equal(classifyMediaError({ name: 'NotAllowedError' }), 'permission-denied');
  assert.equal(classifyMediaError({ name: 'NotFoundError' }), 'no-device');
  assert.equal(classifyMediaError({ name: 'NotReadableError' }), 'device-busy');
  assert.equal(classifyMediaError({ name: 'Unknown' }), 'camera-error');

  assert.deepEqual(clampCameraPosition({ x: -50, y: 0, viewportWidth: 1280, viewportHeight: 720 }), { x: 24, y: 64 });
  assert.deepEqual(clampCameraPosition({ x: 9999, y: 9999, viewportWidth: 1280, viewportHeight: 720 }), { x: 1108, y: 548 });
});

test('surface JS minimal wiring and CSS Lane P6b token-only contract', () => {
  const js = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(js, /EGDeskRecordingCamera\.sys\.mjs/);
  assert.match(js, /case 'recording':/);
  assert.match(js, /state\.recordingCamera\s*=/);

  const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const begin = css.indexOf('/* EGD-DESIGN-V9-RECCAM-BEGIN */');
  const end = css.indexOf('/* EGD-DESIGN-V9-RECCAM-END */');
  assert.ok(begin > 0 && end > begin, 'RECCAM (Lane P6b) CSS block must exist');
  const block = css.slice(begin, end + '/* EGD-DESIGN-V9-RECCAM-END */'.length);
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'new CSS must use --egd-* tokens only, no raw hex/rgba');
  assert.match(noComments, /#egd-recording-camera-hud/);
  assert.match(noComments, /border-radius:\s*50%/);
});
