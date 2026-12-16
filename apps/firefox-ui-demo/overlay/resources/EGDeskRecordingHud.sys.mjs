// Lane P6a (임시 이름: EGDeskRecordingHud): Desk HUD (Layer 3, screen-fixed)
// screen recording button, elapsed-time indicator, save-location notice, and
// window CustomEvent('egdesk-recording-state') dispatcher.
//
// Hidden whenever EGDESK_SCREEN_RECORDING is off (bridge does not advertise
// capabilities.screenRecording === true). Zero DOM visibility or network calls
// while off. UI copy describes actions only (no new feature names).

import { extractErrorText } from './EGDeskErrorText.sys.mjs';

// 임시 이름 (R2-L3): window CustomEvent name of the recording session state
export const RECORDING_STATE_EVENT = 'egdesk-recording-state';
// 임시 이름 (Lane P6a)
export const RECORDING_HUD_ID = 'egd-screen-recording-btn';

export const RECORDING_HUD_COPY = Object.freeze({
  start: '화면 녹화',
  stop: '녹화 중지',
  starting: '녹화 준비 중…',
  stopping: '녹화 중지 중…',
  savedAt: location => `화면 녹화를 저장했습니다: ${location}`,
  stoppedWithError: (reason, location) => (location
    ? `화면 녹화가 중지되었습니다 (${reason}). 저장 위치: ${location}`
    : `화면 녹화가 중지되었습니다 (${reason}).`),
  startFailed: reason => `화면 녹화를 시작하지 못했습니다: ${reason}`,
  reasonPermission: '화면 기록 권한이 필요합니다',
  reasonUnavailable: '녹화 도구를 찾을 수 없습니다',
  reasonBusy: '이미 녹화가 진행 중입니다',
  reasonOff: '화면 녹화 기능이 꺼져 있습니다',
  reasonNoWindow: '녹화할 EG-Desk 창을 찾지 못했습니다',
  reasonTimeout: '녹화 시작 응답 시간이 초과되었습니다',
  reasonNetwork: '브리지와 통신하지 못했습니다',
  // 임시 이름 (round 20261215 P6S-a): 실패한 녹화의 정지 안내(저장 안내 대신), 마이크 없이 녹화할 때의 안내
  notSaved: reason => `화면 녹화를 저장하지 못했습니다: ${reason}`,
  reasonRecorderExited: '녹화 도구가 예기치 않게 종료되었습니다',
  reasonBridgeClosing: '브리지가 종료되었습니다',
  micUnavailable: '마이크를 쓸 수 없어 소리 없이 녹화합니다',
});

/**
 * Validates and normalizes the shared recording session event schema:
 *   { type: 'recording', state: 'started' | 'stopped', id, startedAtMs, dir, userInitiated? }
 * Other lanes (P6b camera, P6c step log) attach to this exact payload shape.
 * Round 20261215 P6S-a (temporary contract shared with P6S-b): only 'started' / 'stopped' are sent; a 'started' event carries
 * userInitiated: true|false (true only when a person pressed the record button). Receivers treat every value other than
 * 'started' as a stop.
 */
const HUD_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const HUD_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const HUD_KO_EXTRA_SECRET_RE = /(?<![0-9.,kKmM만천백억\p{L}])(시크릿(?:\s*키)?|비밀\s*키|보안\s*키|액세스\s*토큰|리프레시\s*토큰)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

function sliceHudUtf16Safe(str, max) {
  if (typeof str !== 'string' || !str || !(max > 0)) return '';
  if (str.length <= max) return str;
  let cut = max;
  const code = str.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function sanitizeHudText(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  let out = raw.replace(HUD_UNSAFE_CTRL_RE, ' ').replace(HUD_LONE_SURROGATE_RE, '');
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(HUD_KO_EXTRA_SECRET_RE, '$1$2 [REDACTED]');
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(HUD_KO_EXTRA_SECRET_RE, '$1$2 [REDACTED]');
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function normalizeRecordingSessionEvent(event) {
  if (!event || typeof event !== 'object') return null;
  try {
    const type = event.type;
    if (type !== 'recording') return null;
    const state = event.state;
    if (state !== 'started' && state !== 'stopped') return null;
    const id = event.id;
    if (typeof id !== 'string' || !id) return null;
    const startedAtMs = event.startedAtMs;
    if (typeof startedAtMs !== 'number' || !Number.isFinite(startedAtMs)) return null;
    const dir = event.dir;
    if (typeof dir !== 'string') return null;
    const userInitiated = state === 'started' ? event.userInitiated === true : undefined;
    const saved = state === 'stopped' ? event.saved : undefined;
    const rawReason = state === 'stopped' && saved === false ? event.reason : undefined;
    const cleanReason = typeof rawReason === 'string' ? sliceHudUtf16Safe(sanitizeHudText(rawReason), 60) : '';
    return {
      type: 'recording',
      state,
      id,
      startedAtMs: Math.trunc(startedAtMs),
      dir,
      ...(state === 'started' ? { userInitiated } : {}),
      // round 20261215 P6S-a: a stop of a failed recording carries saved: false (and a short reason code)
      ...(state === 'stopped' && saved === false
        ? { saved: false, ...(cleanReason ? { reason: cleanReason } : {}) }
        : {}),
    };
  } catch {
    return null;
  }
}

function dispatchNormalizedDetail(win, detail) {
  if (!detail || !win || typeof win.dispatchEvent !== 'function') return null;
  const EventCtor = win.CustomEvent || globalThis.CustomEvent;
  if (typeof EventCtor !== 'function') return null;
  try {
    win.dispatchEvent(new EventCtor(RECORDING_STATE_EVENT, { detail }));
  } catch {
    return null;
  }
  return detail;
}

/**
 * Dispatches CustomEvent('egdesk-recording-state', { detail }) on window.
 * Returns the normalized payload or null if invalid.
 */
export function dispatchRecordingStateEvent(win, event) {
  return dispatchNormalizedDetail(win, normalizeRecordingSessionEvent(event));
}

// 임시 이름 (round 20261215 RECPATH): longest wait for the bridge's answer to one folder lookup
export const RECORDING_DIR_LOOKUP_MS = 3000;

/**
 * 임시 이름 (round 20261215 RECPATH: createRecordingDirFill; bridge flag EGDESK_RECORDING_DIR_BY_ID, default off): with the flag on the bridge
 * broadcasts a recording (the 'recording' session events and the window 'start' command) without its absolute folder `dir`. fill(event)
 * asks the bridge by recording id over the existing loopback GET /v1/recording: the reply's dir is used only when its current or last
 * recording has that id, and is kept for the rest of that recording (one request per recording). No answer gives dir '' (receivers then
 * write nothing for that recording: the window recorder refuses 'bad-dir', the step log 'invalid-session'). An event that carries dir
 * (flag off) is returned as it is and never looked up. queue(event, deliver) keeps the arrival order of session events: an event waits
 * for the lookups of the events before it. reset() is for a lost bridge connection: events still waiting are dropped (the record button,
 * camera and step log have already gone back to stopped and re-read the bridge after reconnecting) and a lookup in flight gives ''.
 * The wait is bounded by a timer race on the given setTimeout/clearTimeout (the window's, from the record button controller), not by
 * AbortSignal.timeout(): this module runs in Firefox's system scope, which is not a window, and there AbortSignal.timeout() throws.
 */
export function createRecordingDirFill(opts) {
  const { requestUrl = sub => sub, fetch: fetchFn = globalThis.fetch, setTimeout: setTimer, clearTimeout: clearTimer, timeoutMs = RECORDING_DIR_LOOKUP_MS } = opts && typeof opts === 'object' ? opts : {};
  const waitMs = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : RECORDING_DIR_LOOKUP_MS;
  const startTimer = typeof setTimer === 'function' ? setTimer : (typeof globalThis.setTimeout === 'function' ? globalThis.setTimeout.bind(globalThis) : null);
  const stopTimer = typeof clearTimer === 'function' ? clearTimer : (typeof globalThis.clearTimeout === 'function' ? globalThis.clearTimeout.bind(globalThis) : null);
  let known = null; // { id, dir }: the folder the bridge gave for the latest recording
  let chain = Promise.resolve();
  let generation = 0; // bumped by reset()
  async function lookup(id) {
    if (typeof id !== 'string' || !id) return '';
    if (known?.id === id) return known.dir;
    if (typeof fetchFn !== 'function') return '';
    const asked = generation;
    let timer = null;
    try {
      const answer = Promise.resolve(fetchFn(requestUrl('/v1/recording'), { method: 'GET' })).then(res => (res?.ok ? res.json() : null));
      const body = startTimer ? await Promise.race([answer, new Promise(resolve => { timer = startTimer(() => resolve(null), waitMs); })]) : await answer;
      if (asked !== generation || typeof body?.dir !== 'string' || !body.dir || (body.recording?.id !== id && body.last?.id !== id)) return '';
      known = { id, dir: body.dir };
      return body.dir;
    } catch {
      return '';
    } finally {
      if (timer !== null && stopTimer) { try { stopTimer(timer); } catch {} }
    }
  }
  const fill = async (event) => {
    try {
      return event && typeof event === 'object' && event.dir === undefined ? { ...event, dir: await lookup(event.id) } : event;
    } catch {
      return event;
    }
  };
  function queue(event, deliver) {
    const queued = generation;
    const run = chain.then(() => fill(event)).then((filled) => (queued === generation ? deliver(filled) : undefined));
    chain = run.catch(() => {});
    return run;
  }
  function reset() {
    generation += 1;
    known = null;
  }
  return { fill, queue, lookup, reset };
}

/** Formats elapsed wall-clock milliseconds as MM:SS or H:MM:SS. */
export function formatElapsedMs(ms) {
  const safe = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSec = Math.floor(safe / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad2 = n => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(seconds)}` : `${pad2(minutes)}:${pad2(seconds)}`;
}

/** Maps bridge refusal/error codes to plain Korean action descriptions. */
export function describeRecordingError(reason) {
  const raw = sanitizeHudText(extractErrorText(reason));
  if (!raw) return RECORDING_HUD_COPY.reasonNetwork;
  if (raw.includes('screen-recording-permission')) return RECORDING_HUD_COPY.reasonPermission;
  if (raw.includes('recorder-unavailable')) return RECORDING_HUD_COPY.reasonUnavailable;
  if (raw === 'busy') return RECORDING_HUD_COPY.reasonBusy;
  if (raw === 'off') return RECORDING_HUD_COPY.reasonOff;
  if (raw.includes('no-window') || raw.includes('no-firefox-pid') || raw.includes('no-desk')) return RECORDING_HUD_COPY.reasonNoWindow;
  if (raw.includes('timeout')) return RECORDING_HUD_COPY.reasonTimeout;
  if (raw.includes('recorder-exit') || raw === 'recorder-killed') return RECORDING_HUD_COPY.reasonRecorderExited;
  if (raw === 'bridge-closing') return RECORDING_HUD_COPY.reasonBridgeClosing;
  return raw;
}

/**
 * createRecordingHudController(deps) -> { mount, setEnabled, onSessionEvent, click, status, destroy }
 * Temporary name (임시 이름, Lane P6a).
 */
export function createRecordingHudController(rawDeps) {
  const deps = rawDeps && typeof rawDeps === 'object' ? rawDeps : {};
  const win = deps.window;
  const doc = deps.document;
  const rawNow = typeof deps.now === 'function' ? deps.now : (() => Date.now());
  const now = () => {
    try {
      const n = rawNow();
      if (typeof n === 'number' && Number.isFinite(n)) return n;
    } catch {}
    return Date.now();
  };
  const setInt = deps.setInterval
    || (typeof win?.setInterval === 'function' ? win.setInterval.bind(win) : null)
    || (typeof globalThis.setInterval === 'function' ? globalThis.setInterval.bind(globalThis) : (() => null));
  const clearInt = deps.clearInterval
    || (typeof win?.clearInterval === 'function' ? win.clearInterval.bind(win) : null)
    || (typeof globalThis.clearInterval === 'function' ? globalThis.clearInterval.bind(globalThis) : (() => {}));
  const fetchFn = deps.fetch || (typeof win?.fetch === 'function' ? win.fetch.bind(win) : globalThis.fetch);
  const requestUrl = deps.requestUrl || (sub => sub);
  const notify = deps.notify || (() => {});

  const XHTML_NS = 'http://www.w3.org/1999/xhtml';
  const makeEl = (tag, attrs = {}) => {
    const node = typeof doc.createElementNS === 'function'
      ? doc.createElementNS(XHTML_NS, tag)
      : doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === 'hidden') node.hidden = Boolean(v);
      else node.setAttribute(k, String(v));
    }
    return node;
  };

  let enabled = false;
  let destroyed = false;
  let opGen = 0;
  let phase = 'idle'; // 'idle' | 'starting' | 'recording' | 'stopping'
  let active = null; // { id, startedAtMs, dir, file? }
  let timer = null;
  let notifiedStopId = null;
  const stoppedIds = new Set();
  const rememberStoppedId = (id) => {
    if (typeof id !== 'string' || !id) return;
    stoppedIds.add(id);
    while (stoppedIds.size > 16) stoppedIds.delete(stoppedIds.values().next().value);
  };
  // 임시 이름 (round 20261215 P6S-a): 브리지 연결이 끊긴 뒤 다음 setEnabled(true) 에서 브리지 상태를 다시 읽는다
  let resyncOnEnable = false;
  let button = null;
  let onButtonClick = null;
  let labelEl = null;
  let elapsedEl = null;
  let mountedTarget = null;
  // 임시 이름 (round 20261215 P6S-a): 이 창의 녹화 버튼이 실제로 눌려 시작한 녹화. 브리지가 userInitiated: true 를 보내더라도
  // 여기에 없는 녹화(에이전트·로컬 HTTP 가 시작)는 창 안의 이벤트에서 userInitiated: false 로 내보낸다.
  let userStartPending = false;
  // 임시 이름 (round 20261215 P6S-a / R2-H3): 버튼을 누를 때마다 크롬에서 만드는 일회용 값. 시작 요청과 이 창의 located 보고에만 실리고
  // 브리지는 둘이 같을 때만 사람이 시작한 녹화로 본다. 응답을 받으면 버린다.
  let pendingNonce = null;
  const makeNonce = typeof deps.makeNonce === 'function' ? deps.makeNonce : () => {
    const cryptoObj = win?.crypto || globalThis.crypto;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      const bytes = new Uint8Array(24);
      cryptoObj.getRandomValues(bytes);
      return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
    return null; // 무작위 값을 만들 수 없으면 사람이 시작했다는 표시를 보내지 않는다(카메라·마이크 꺼짐 쪽)
  };
  const userStartedIds = new Set();
  const rememberUserStart = (id) => {
    if (typeof id !== 'string' || !id) return;
    userStartedIds.add(id);
    while (userStartedIds.size > 16) userStartedIds.delete(userStartedIds.values().next().value);
  };
  const wasUserStarted = (id) => (typeof id === 'string' && userStartedIds.has(id)) || (phase === 'starting' && userStartPending);

  function stopTimer() {
    if (timer != null) {
      const t = timer;
      timer = null;
      try { clearInt(t); } catch {}
    }
  }

  function updateElapsedText() {
    if (!elapsedEl) return;
    if (phase === 'recording' && active && Number.isFinite(active.startedAtMs)) {
      elapsedEl.textContent = formatElapsedMs(now() - active.startedAtMs);
      elapsedEl.hidden = false;
    } else {
      elapsedEl.textContent = '00:00';
      elapsedEl.hidden = true;
    }
  }

  function startTimer() {
    stopTimer();
    updateElapsedText();
    timer = setInt(updateElapsedText, 500);
  }

  function render() {
    if (!button) return;
    button.hidden = !enabled;
    const isRecording = phase === 'recording';
    const isBusy = phase === 'starting' || phase === 'stopping';
    button.disabled = isBusy;
    button.setAttribute('data-recording', isRecording ? 'true' : 'false');
    button.setAttribute('data-phase', phase);
    button.setAttribute('aria-pressed', isRecording ? 'true' : 'false');
    if (isBusy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');

    const text = phase === 'recording'
      ? RECORDING_HUD_COPY.stop
      : phase === 'starting'
        ? RECORDING_HUD_COPY.starting
        : phase === 'stopping'
          ? RECORDING_HUD_COPY.stopping
          : RECORDING_HUD_COPY.start;
    if (labelEl) labelEl.textContent = text;
    button.setAttribute('aria-label', text);
    button.setAttribute('title', text);
    updateElapsedText();
  }

  function ensureButton() {
    if (button) return button;
    button = makeEl('button', {
      id: RECORDING_HUD_ID,
      type: 'button',
      class: 'egd-recording-hud-btn',
      hidden: true,
      'data-recording': 'false',
      'data-phase': 'idle',
      'data-testid': 'screen-recording-toggle',
      'aria-pressed': 'false',
      'aria-label': RECORDING_HUD_COPY.start,
      title: RECORDING_HUD_COPY.start,
    });
    const dot = makeEl('span', { class: 'egd-recording-hud-dot', 'aria-hidden': 'true' });
    labelEl = makeEl('span', { class: 'egd-recording-hud-label' });
    labelEl.textContent = RECORDING_HUD_COPY.start;
    elapsedEl = makeEl('span', { class: 'egd-recording-hud-elapsed', hidden: true });
    elapsedEl.textContent = '00:00';
    button.appendChild(dot);
    button.appendChild(labelEl);
    button.appendChild(elapsedEl);
    onButtonClick = ev => {
      try { ev?.stopPropagation?.(); } catch {}
      void click();
    };
    button.addEventListener('click', onButtonClick);
    render();
    return button;
  }

  function mount(target) {
    if (destroyed || !target || !doc) return null;
    const btn = ensureButton();
    mountedTarget = target;
    if (btn.parentNode !== target) {
      const resourceGadget = typeof target.querySelector === 'function'
        ? target.querySelector('#egd-resource-gadget, .egd-resource-gadget')
        : null;
      if (resourceGadget && typeof target.insertBefore === 'function') {
        target.insertBefore(btn, resourceGadget);
      } else if (typeof target.appendChild === 'function') {
        target.appendChild(btn);
      }
    }
    render();
    return btn;
  }

  async function syncFromBridge() {
    if (destroyed || !enabled || typeof fetchFn !== 'function') return;
    const gen = opGen;
    try {
      const res = await fetchFn(requestUrl('/v1/recording'), { method: 'GET' });
      if (!res?.ok) return;
      const body = await res.json();
      if (destroyed || !enabled || gen !== opGen) return;
      if (body?.status === 'recording' && typeof body?.recording?.id === 'string' && body.recording.id) {
        const parsedMs = Number.isFinite(body.recording.startedAtMs)
          ? body.recording.startedAtMs
          : Date.parse(body.recording.requestedAt || '');
        active = {
          id: body.recording.id,
          startedAtMs: Number.isFinite(parsedMs) ? parsedMs : now(),
          dir: typeof body.dir === 'string' ? body.dir : '',
          file: typeof body.recording.file === 'string' ? body.recording.file : null,
        };
        phase = 'recording';
        startTimer();
        render();
      } else if (phase === 'recording' && body?.status === 'idle') {
        stopTimer();
        active = null;
        phase = 'idle';
        render();
      }
    } catch {}
  }

  function setEnabled(on) {
    if (destroyed) return false;
    const next = on === true;
    const changed = next !== enabled;
    enabled = next;
    if (!enabled) {
      opGen += 1;
      userStartPending = false;
      pendingNonce = null;
      stopTimer();
      phase = 'idle';
      active = null;
    }
    render();
    if (enabled && (changed || resyncOnEnable)) {
      resyncOnEnable = false;
      void syncFromBridge();
    }
    return enabled;
  }

  // 임시 이름 (round 20261215 P6S-a): 브리지 연결이 끊기면(이벤트 스트림 닫힘) 정지 이벤트를 놓칠 수 있으므로 녹화 표시와 시계를
  // 정지 상태로 되돌리고, 이 창의 다른 수신자(카메라·단계 기록)에게 'stopped' 를 알린다. 다시 연결되면 브리지 상태를 한 번 다시 읽는다.
  function onBridgeDisconnected() {
    if (destroyed) return null;
    resyncOnEnable = true;
    if (phase !== 'recording' || !active) return null;
    const prev = active;
    rememberStoppedId(prev.id);
    stopTimer();
    active = null;
    phase = 'idle';
    render();
    const detail = dispatchNormalizedDetail(win, { type: 'recording', state: 'stopped', id: prev.id, startedAtMs: Math.trunc(prev.startedAtMs), dir: prev.dir || '' });
    if (notifiedStopId !== prev.id) {
      notifiedStopId = prev.id;
      try { notify(RECORDING_HUD_COPY.stoppedWithError(RECORDING_HUD_COPY.reasonNetwork, '')); } catch {}
    }
    return detail;
  }

  function onSessionEvent(event) {
    if (destroyed) return null;
    const normalized = normalizeRecordingSessionEvent(event);
    if (!normalized) {
      // 'started' / 'stopped' 밖의 값(recording, failed, error, cancelled, idle, finished, 알 수 없는 값)은 정지로 처리한다.
      try {
        if (event?.type === 'recording' && event.state !== 'started' && active
          && (typeof event.id !== 'string' || !event.id || event.id === active.id)) {
          const stopped = { type: 'recording', state: 'stopped', id: active.id, startedAtMs: Math.trunc(active.startedAtMs), dir: active.dir || '' };
          rememberStoppedId(active.id);
          stopTimer();
          active = null;
          phase = 'idle';
          render();
          return dispatchNormalizedDetail(win, stopped);
        }
      } catch {}
      return null;
    }
    if (normalized.state === 'started') {
      if (phase === 'starting' && userStartPending) rememberUserStart(normalized.id);
      // 브리지의 userInitiated 와 이 창의 버튼 누름 기록이 둘 다 맞을 때만 true
      normalized.userInitiated = normalized.userInitiated === true && userStartedIds.has(normalized.id);
    }
    const detail = dispatchNormalizedDetail(win, normalized);
    if (!detail) return null;
    if (detail.state === 'started') {
      const existingFile = active?.id === detail.id ? active.file : null;
      active = {
        id: detail.id,
        startedAtMs: detail.startedAtMs,
        dir: detail.dir,
        file: existingFile,
      };
      phase = 'recording';
      startTimer();
      render();
      return detail;
    }
    if (detail.state === 'stopped') {
      const savedLoc = (active?.id === detail.id && active.file) ? active.file : detail.dir;
      rememberStoppedId(detail.id);
      stopTimer();
      active = null;
      phase = 'idle';
      render();
      if (detail.saved === false) {
        // round 20261215 P6S-a: 실패한 녹화(도구 비정상 종료 등)는 저장 안내 대신 실패 안내
        if (notifiedStopId !== detail.id) {
          notifiedStopId = detail.id;
          try { notify(RECORDING_HUD_COPY.notSaved(describeRecordingError(detail.reason || 'failed'))); } catch {}
        }
        return detail;
      }
      if (notifiedStopId !== detail.id && savedLoc) {
        notifiedStopId = detail.id;
        try { notify(RECORDING_HUD_COPY.savedAt(savedLoc)); } catch {}
      }
      return detail;
    }
    return detail;
  }

  async function click() {
    if (destroyed) return { ok: false, reason: 'destroyed' };
    if (!enabled) return { ok: false, reason: 'off' };
    if (phase === 'starting' || phase === 'stopping') return { ok: false, reason: 'busy' };

    if (phase === 'idle') {
      opGen += 1;
      phase = 'starting';
      userStartPending = true;
      let nonce = null;
      try { nonce = makeNonce(); } catch { nonce = null; }
      pendingNonce = typeof nonce === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(nonce) ? nonce : null;
      render();
      try {
        const res = await fetchFn(requestUrl('/v1/recording/start'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // round 20261215 P6S-a / R2-H3: 사람이 녹화 버튼을 눌렀다는 표시와 일회용 값(마이크·카메라는 브리지가 확인한 이 녹화에서만 켜진다)
          body: JSON.stringify(pendingNonce ? { initiator: 'user', nonce: pendingNonce } : { initiator: 'user' }),
        });
        let body = null;
        try { body = await res.json(); } catch {}
        userStartPending = false;
        pendingNonce = null;
        if (destroyed || !enabled) {
          stopTimer();
          active = null;
          phase = 'idle';
          return { ok: false, reason: destroyed ? 'destroyed' : 'off' };
        }
        if (res?.ok && body?.recording?.id) {
          if (stoppedIds.has(body.recording.id) || notifiedStopId === body.recording.id) {
            stopTimer();
            active = null;
            phase = 'idle';
            render();
            return { ok: false, reason: 'already-stopped', recording: body.recording };
          }
          rememberUserStart(body.recording.id);
          const parsedMs = Number.isFinite(body.recording.startedAtMs)
            ? body.recording.startedAtMs
            : Date.parse(body.recording.requestedAt || '');
          if (!active || active.id !== body.recording.id) {
            active = {
              id: body.recording.id,
              startedAtMs: Number.isFinite(parsedMs) ? parsedMs : now(),
              dir: typeof body.recording.dir === 'string' ? body.recording.dir : '',
              file: typeof body.recording.file === 'string' ? body.recording.file : null,
            };
          } else if (typeof body.recording.file === 'string') {
            active.file = body.recording.file;
          }
          phase = 'recording';
          startTimer();
          render();
          // round 20261215 P6S-a: 마이크를 켜고 시작했지만 권한·장치가 없어 소리 없이 녹화하는 경우 그 사실을 알린다
          if (body.recording.mic?.enabled === true && body.recording.mic.active === false) {
            try { notify(RECORDING_HUD_COPY.micUnavailable); } catch {}
          }
          return { ok: true, state: 'recording', recording: body.recording };
        }
        phase = 'idle';
        active = null;
        render();
        const reason = body?.reason || body?.recording?.error || body?.status || `http-${res?.status ?? 'error'}`;
        try { notify(RECORDING_HUD_COPY.startFailed(describeRecordingError(reason))); } catch {}
        return { ok: false, reason };
      } catch {
        userStartPending = false;
        pendingNonce = null;
        if (destroyed || !enabled) {
          stopTimer();
          active = null;
          phase = 'idle';
          return { ok: false, reason: destroyed ? 'destroyed' : 'off' };
        }
        phase = 'idle';
        active = null;
        render();
        try { notify(RECORDING_HUD_COPY.startFailed(RECORDING_HUD_COPY.reasonNetwork)); } catch {}
        return { ok: false, reason: 'network-error' };
      }
    }

    // phase === 'recording': stop recording and notify save location.
    const prev = active;
    opGen += 1;
    phase = 'stopping';
    render();
    try {
      const res = await fetchFn(requestUrl('/v1/recording/stop'), { method: 'POST' });
      let body = null;
      try { body = await res.json(); } catch {}
      stopTimer();
      active = null;
      phase = 'idle';
      if (destroyed) return { ok: false, reason: 'destroyed' };
      render();
      const stoppedId = body?.recording?.id || prev?.id || null;
      const saveLoc = body?.recording?.file || prev?.file || prev?.dir || '';
      if (stoppedId) {
        notifiedStopId = stoppedId;
        rememberStoppedId(stoppedId);
      }
      if (res?.ok && body?.status === 'finished') {
        if (saveLoc) try { notify(RECORDING_HUD_COPY.savedAt(saveLoc)); } catch {}
        return { ok: true, state: 'stopped', recording: body.recording, location: saveLoc };
      }
      const errReason = body?.recording?.error || body?.reason || body?.status || `http-${res?.status ?? 'error'}`;
      try { notify(RECORDING_HUD_COPY.stoppedWithError(describeRecordingError(errReason), saveLoc)); } catch {}
      return { ok: false, reason: errReason, location: saveLoc };
    } catch {
      stopTimer();
      active = null;
      phase = 'idle';
      if (destroyed) return { ok: false, reason: 'destroyed' };
      render();
      try { notify(RECORDING_HUD_COPY.stoppedWithError(RECORDING_HUD_COPY.reasonNetwork, prev?.dir || '')); } catch {}
      return { ok: false, reason: 'network-error' };
    }
  }

  function destroy() {
    destroyed = true;
    enabled = false;
    opGen += 1;
    stopTimer();
    if (button) {
      if (onButtonClick) {
        try { button.removeEventListener?.('click', onButtonClick); } catch {}
      }
      if (button.parentNode) {
        try { button.remove(); } catch {}
      }
    }
    button = null;
    onButtonClick = null;
    labelEl = null;
    elapsedEl = null;
    mountedTarget = null;
    active = null;
    phase = 'idle';
    userStartPending = false;
    pendingNonce = null;
    userStartedIds.clear();
    stoppedIds.clear();
  }

  const status = () => ({
    enabled,
    phase,
    active: active ? { ...active } : null,
    mounted: Boolean(mountedTarget && button),
  });

  return {
    mount, setEnabled, onSessionEvent, onBridgeDisconnected, click, syncFromBridge, status, destroy, wasUserStarted,
    isUserStartPending: () => phase === 'starting' && userStartPending,
    // 임시 이름 (round 20261215 P6S-a / R2-H3): 이 창의 located/started 보고에 싣는, 지금 진행 중인 버튼 누름의 일회용 값(없으면 null)
    pendingUserNonce: () => (phase === 'starting' && userStartPending ? pendingNonce : null),
    // 임시 이름 (round 20261215 RECPATH: createDirFill): 녹화 폴더를 녹화 id 로 묻는 채움이. 이 버튼과 같은 브리지 주소·fetch 로 GET /v1/recording 을 씁니다
    createDirFill: () => createRecordingDirFill({ requestUrl, fetch: fetchFn,
      setTimeout: deps.setTimeout || (typeof win?.setTimeout === 'function' ? win.setTimeout.bind(win) : undefined),
      clearTimeout: deps.clearTimeout || (typeof win?.clearTimeout === 'function' ? win.clearTimeout.bind(win) : undefined) }),
  };
}
