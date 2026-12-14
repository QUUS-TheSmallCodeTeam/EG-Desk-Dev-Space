// Lane P6a (임시 이름: EGDeskRecordingHud): Desk HUD (Layer 3, screen-fixed)
// screen recording button, elapsed-time indicator, save-location notice, and
// window CustomEvent('egdesk-recording-state') dispatcher.
//
// Hidden whenever EGDESK_SCREEN_RECORDING is off (bridge does not advertise
// capabilities.screenRecording === true). Zero DOM visibility or network calls
// while off. UI copy describes actions only (no new feature names).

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
});

/**
 * Validates and normalizes the shared recording session event schema:
 *   { type: 'recording', state: 'started' | 'stopped', id, startedAtMs, dir }
 * Other lanes (P6b camera, P6c step log) attach to this exact payload shape.
 */
export function normalizeRecordingSessionEvent(event) {
  if (!event || typeof event !== 'object') return null;
  if (event.type !== 'recording') return null;
  if (event.state !== 'started' && event.state !== 'stopped') return null;
  if (typeof event.id !== 'string' || !event.id) return null;
  if (typeof event.startedAtMs !== 'number' || !Number.isFinite(event.startedAtMs)) return null;
  if (typeof event.dir !== 'string') return null;
  return {
    type: 'recording',
    state: event.state,
    id: event.id,
    startedAtMs: Math.trunc(event.startedAtMs),
    dir: event.dir,
  };
}

/**
 * Dispatches CustomEvent('egdesk-recording-state', { detail }) on window.
 * Returns the normalized payload or null if invalid.
 */
export function dispatchRecordingStateEvent(win, event) {
  const detail = normalizeRecordingSessionEvent(event);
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
  const raw = String(reason || '').trim();
  if (!raw) return RECORDING_HUD_COPY.reasonNetwork;
  if (raw.includes('screen-recording-permission')) return RECORDING_HUD_COPY.reasonPermission;
  if (raw.includes('recorder-unavailable')) return RECORDING_HUD_COPY.reasonUnavailable;
  if (raw === 'busy') return RECORDING_HUD_COPY.reasonBusy;
  if (raw === 'off') return RECORDING_HUD_COPY.reasonOff;
  if (raw.includes('no-window') || raw.includes('no-firefox-pid') || raw.includes('no-desk')) return RECORDING_HUD_COPY.reasonNoWindow;
  if (raw.includes('timeout')) return RECORDING_HUD_COPY.reasonTimeout;
  return raw;
}

/**
 * createRecordingHudController(deps) -> { mount, setEnabled, onSessionEvent, click, status, destroy }
 * Temporary name (임시 이름, Lane P6a).
 */
export function createRecordingHudController(deps = {}) {
  const win = deps.window;
  const doc = deps.document;
  const now = deps.now || (() => Date.now());
  const setInt = deps.setInterval || (win ? win.setInterval.bind(win) : setInterval);
  const clearInt = deps.clearInterval || (win ? win.clearInterval.bind(win) : clearInterval);
  const fetchFn = deps.fetch || (win ? win.fetch.bind(win) : globalThis.fetch);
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
  let phase = 'idle'; // 'idle' | 'starting' | 'recording' | 'stopping'
  let active = null; // { id, startedAtMs, dir, file? }
  let timer = null;
  let notifiedStopId = null;
  let button = null;
  let labelEl = null;
  let elapsedEl = null;
  let mountedTarget = null;

  function stopTimer() {
    if (timer != null) {
      clearInt(timer);
      timer = null;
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
    button.addEventListener('click', ev => {
      try { ev?.stopPropagation?.(); } catch {}
      void click();
    });
    render();
    return button;
  }

  function mount(target) {
    if (!target) return null;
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
    if (!enabled || typeof fetchFn !== 'function') return;
    try {
      const res = await fetchFn(requestUrl('/v1/recording'), { method: 'GET' });
      if (!res?.ok) return;
      const body = await res.json();
      if (!enabled) return;
      if (body?.status === 'recording' && body?.recording?.id) {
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
    const next = on === true;
    const changed = next !== enabled;
    enabled = next;
    if (!enabled) {
      stopTimer();
      phase = 'idle';
      active = null;
    }
    render();
    if (enabled && changed) {
      void syncFromBridge();
    }
    return enabled;
  }

  function onSessionEvent(event) {
    const detail = dispatchRecordingStateEvent(win, event);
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
      stopTimer();
      active = null;
      phase = 'idle';
      render();
      if (notifiedStopId !== detail.id && savedLoc) {
        notifiedStopId = detail.id;
        try { notify(RECORDING_HUD_COPY.savedAt(savedLoc)); } catch {}
      }
      return detail;
    }
    return detail;
  }

  async function click() {
    if (!enabled) return { ok: false, reason: 'off' };
    if (phase === 'starting' || phase === 'stopping') return { ok: false, reason: 'busy' };

    if (phase === 'idle') {
      phase = 'starting';
      render();
      try {
        const res = await fetchFn(requestUrl('/v1/recording/start'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        let body = null;
        try { body = await res.json(); } catch {}
        if (res?.ok && body?.recording?.id) {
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
          return { ok: true, state: 'recording', recording: body.recording };
        }
        phase = 'idle';
        active = null;
        render();
        const reason = body?.reason || body?.recording?.error || body?.status || `http-${res?.status ?? 'error'}`;
        try { notify(RECORDING_HUD_COPY.startFailed(describeRecordingError(reason))); } catch {}
        return { ok: false, reason };
      } catch {
        phase = 'idle';
        active = null;
        render();
        try { notify(RECORDING_HUD_COPY.startFailed(RECORDING_HUD_COPY.reasonNetwork)); } catch {}
        return { ok: false, reason: 'network-error' };
      }
    }

    // phase === 'recording': stop recording and notify save location.
    const prev = active;
    phase = 'stopping';
    render();
    try {
      const res = await fetchFn(requestUrl('/v1/recording/stop'), { method: 'POST' });
      let body = null;
      try { body = await res.json(); } catch {}
      stopTimer();
      active = null;
      phase = 'idle';
      render();
      const stoppedId = body?.recording?.id || prev?.id || null;
      const saveLoc = body?.recording?.file || prev?.file || prev?.dir || '';
      if (stoppedId) notifiedStopId = stoppedId;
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
      render();
      try { notify(RECORDING_HUD_COPY.stoppedWithError(RECORDING_HUD_COPY.reasonNetwork, prev?.dir || '')); } catch {}
      return { ok: false, reason: 'network-error' };
    }
  }

  function destroy() {
    stopTimer();
    if (button && button.parentNode) {
      try { button.remove(); } catch {}
    }
    button = null;
    labelEl = null;
    elapsedEl = null;
    mountedTarget = null;
    active = null;
    phase = 'idle';
  }

  const status = () => ({
    enabled,
    phase,
    active: active ? { ...active } : null,
    mounted: Boolean(mountedTarget && button),
  });

  return { mount, setEnabled, onSessionEvent, click, syncFromBridge, status, destroy };
}
