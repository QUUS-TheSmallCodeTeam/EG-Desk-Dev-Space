// 임시 이름: EGDeskRecordingCamera.sys.mjs (Lane P6b)
// 녹화 중 데스크 HUD(층 3)에 원형 카메라 화면을 표시하고, 녹화 정지 시 모든 미디어 트랙을 정지한다.
// 순수 ESM(.sys.mjs): Node 내장 모듈 없음. 상태 머신과 드래그 위치 계산을 Node 단위 시험으로 검증 가능.

const HTML_NS = 'http://www.w3.org/1999/xhtml';

// 임시 이름: 카메라 표시 설정 pref 키 (기본 켜짐; false / "off" / "0" 으로 끌 수 있음)
export const RECORDING_CAMERA_PREF = 'egdesk.recording.camera';
// 임시 이름: P6a가 발행하는 녹화 세션 상태 CustomEvent 이름
export const RECORDING_STATE_EVENT = 'egdesk-recording-state';
// 임시 이름: HUD 카메라 루트 요소 ID
export const RECORDING_CAMERA_ELEMENT_ID = 'egd-recording-camera-hud';

// 임시 이름: 기본 원형 카메라 크기 및 안전 여백 (CSS px)
export const RECORDING_CAMERA_DEFAULTS = Object.freeze({
  size: 148,
  margin: 24,
  topSafeInset: 64,
});

// 임시 이름: 카메라 상태 머신 상태값
export const RECORDING_CAMERA_STATES = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  ACTIVE: 'active',
  DISABLED: 'disabled',
  UNAVAILABLE: 'unavailable',
});

/**
 * pref/옵션 값을 boolean으로 정규화한다. 미설정(null/undefined/'')은 기본 켜짐(true).
 */
export function normalizeRecordingCameraEnabled(raw) {
  if (raw === false || raw === 0) return false;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (v === 'off' || v === 'false' || v === '0' || v === 'no') return false;
  }
  return true;
}

/**
 * Services.prefs 호환 객체에서 카메라 설정을 읽는다. 기본값은 켜짐(true).
 */
export function readRecordingCameraEnabled(prefs, prefKey = RECORDING_CAMERA_PREF) {
  if (!prefs) return true;
  try {
    if (typeof prefs.prefHasUserValue === 'function' && !prefs.prefHasUserValue(prefKey)) {
      return true;
    }
    const prefType = typeof prefs.getPrefType === 'function' ? prefs.getPrefType(prefKey) : null;
    // nsIPrefBranch: PREF_BOOL = 128, PREF_INT = 64, PREF_STRING = 32
    if (prefType === 128 && typeof prefs.getBoolPref === 'function') {
      return normalizeRecordingCameraEnabled(prefs.getBoolPref(prefKey, true));
    }
    if (prefType === 64 && typeof prefs.getIntPref === 'function') {
      return normalizeRecordingCameraEnabled(prefs.getIntPref(prefKey, 1));
    }
    if (typeof prefs.getStringPref === 'function') {
      try {
        return normalizeRecordingCameraEnabled(prefs.getStringPref(prefKey, 'on'));
      } catch {
        // bool pref로 저장된 경우 fallback
      }
    }
    if (typeof prefs.getBoolPref === 'function') {
      return normalizeRecordingCameraEnabled(prefs.getBoolPref(prefKey, true));
    }
  } catch {}
  return true;
}

/**
 * Services.prefs 호환 객체에 카메라 켜짐/꺼짐 설정을 저장한다.
 */
export function writeRecordingCameraEnabled(prefs, enabled, prefKey = RECORDING_CAMERA_PREF) {
  if (!prefs) return false;
  const on = Boolean(enabled);
  try {
    const prefType = typeof prefs.getPrefType === 'function' ? prefs.getPrefType(prefKey) : null;
    if (prefType === 32 && typeof prefs.setStringPref === 'function') {
      prefs.setStringPref(prefKey, on ? 'on' : 'off');
      return true;
    }
    if (typeof prefs.setBoolPref === 'function') {
      prefs.setBoolPref(prefKey, on);
      return true;
    }
    if (typeof prefs.setStringPref === 'function') {
      prefs.setStringPref(prefKey, on ? 'on' : 'off');
      return true;
    }
  } catch {}
  return false;
}

/**
 * getUserMedia 거부/실패 오류를 상태 기록용 짧은 사유 코드로 분류한다.
 */
export function classifyMediaError(error) {
  const name = String(error?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'permission-denied';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'no-device';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return 'device-busy';
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'overconstrained';
  }
  return 'camera-error';
}

/**
 * 드래그/창 리사이즈 시 원형 카메라가 창 밖으로 벗어나지 않도록 좌표를 제한한다.
 */
export function clampCameraPosition({
  x,
  y,
  size = RECORDING_CAMERA_DEFAULTS.size,
  viewportWidth = 1280,
  viewportHeight = 720,
  margin = RECORDING_CAMERA_DEFAULTS.margin,
  topSafeInset = RECORDING_CAMERA_DEFAULTS.topSafeInset,
} = {}) {
  const w = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
  const h = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 720;
  const s = Number.isFinite(size) && size > 0 ? size : RECORDING_CAMERA_DEFAULTS.size;
  const m = Number.isFinite(margin) && margin >= 0 ? margin : RECORDING_CAMERA_DEFAULTS.margin;
  const topMin = Math.min(Math.max(m, Number.isFinite(topSafeInset) ? topSafeInset : m), Math.max(0, h - s));
  const maxX = Math.max(m, w - s - m);
  const maxY = Math.max(topMin, h - s - m);
  const rawX = Number.isFinite(x) ? x : maxX;
  const rawY = Number.isFinite(y) ? y : maxY;
  return {
    x: Math.round(Math.min(maxX, Math.max(m, rawX))),
    y: Math.round(Math.min(maxY, Math.max(topMin, rawY))),
  };
}

function stopStreamTracks(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return 0;
  let stopped = 0;
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop?.();
        stopped += 1;
      } catch {}
    }
  } catch {}
  return stopped;
}

/**
 * 임시 이름: createRecordingCameraController
 * 녹화 시작/정지 이벤트(window CustomEvent 'egdesk-recording-state' 및 브리지 'recording' 브로드캐스트)를
 * 수신해 HUD(층 3)에 원형 카메라를 표시하고, 정지·숨김·해제 시 모든 트랙을 stop 한다.
 */
export function createRecordingCameraController({
  window: win,
  document: doc,
  navigator: navOverride = null,
  prefs = null,
  host = null,
  now = () => Date.now(),
  onStatusChange = null,
  size = RECORDING_CAMERA_DEFAULTS.size,
  margin = RECORDING_CAMERA_DEFAULTS.margin,
  topSafeInset = RECORDING_CAMERA_DEFAULTS.topSafeInset,
} = {}) {
  if (!win || !doc) return null;

  const createEl = (tag, attrs = {}) => {
    const node = typeof doc.createElementNS === 'function'
      ? doc.createElementNS(HTML_NS, tag)
      : doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === 'class') node.className = String(v);
      else node.setAttribute?.(k, String(v));
    }
    return node;
  };

  const existing = doc.getElementById?.(RECORDING_CAMERA_ELEMENT_ID);
  if (existing) existing.remove?.();

  // HUD 층(층 3) 원형 카메라 컨테이너
  const container = createEl('div', {
    id: RECORDING_CAMERA_ELEMENT_ID,
    class: 'egd-recording-camera-hud',
    role: 'region',
    'aria-label': '녹화 중 카메라 화면',
    title: '드래그하여 위치 이동',
    'data-state': RECORDING_CAMERA_STATES.IDLE,
    'data-testid': 'recording-camera-hud',
  });
  container.hidden = true;

  const video = createEl('video', {
    class: 'egd-recording-camera-video',
    autoplay: '',
    muted: '',
    playsinline: '',
    'aria-hidden': 'true',
  });
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;

  const hideButton = createEl('button', {
    type: 'button',
    class: 'egd-recording-camera-hide',
    title: '카메라 끄기',
    'aria-label': '카메라 끄기',
  });
  hideButton.textContent = '×';

  container.appendChild?.(video);
  container.appendChild?.(hideButton);
  (host || doc.documentElement || doc.body)?.appendChild?.(container);

  let enabled = readRecordingCameraEnabled(prefs);
  let state = RECORDING_CAMERA_STATES.IDLE;
  let recording = false;
  let recordingId = null;
  let activeStream = null;
  let trackEndCleanups = [];
  let sessionSeq = 0;
  let reason = null;
  let errorName = null;
  let errorMessage = null;
  let updatedAt = now();
  let customPosition = null; // null이면 기본 오른쪽 아래 고정
  let dragState = null;
  let disposed = false;

  const emitStatus = () => {
    updatedAt = now();
    if (container.dataset) {
      container.dataset.state = state;
      container.dataset.recording = recording ? 'true' : 'false';
      container.dataset.enabled = enabled ? 'true' : 'false';
    } else {
      container.setAttribute?.('data-state', state);
      container.setAttribute?.('data-recording', recording ? 'true' : 'false');
      container.setAttribute?.('data-enabled', enabled ? 'true' : 'false');
    }
    try {
      onStatusChange?.(getStatus());
    } catch {}
  };

  const getStatus = () => Object.freeze({
    state,
    recording,
    recordingId,
    enabled,
    visible: !container.hidden && state === RECORDING_CAMERA_STATES.ACTIVE,
    reason,
    errorName,
    errorMessage,
    trackCount: activeStream && typeof activeStream.getTracks === 'function' ? activeStream.getTracks().length : 0,
    position: customPosition ? { ...customPosition } : { anchor: 'bottom-right' },
    updatedAt,
  });

  const applyCustomPosition = (pos) => {
    if (!container.style) return;
    if (!pos) {
      container.style.left = '';
      container.style.top = '';
      container.style.right = '';
      container.style.bottom = '';
      return;
    }
    const clamped = clampCameraPosition({
      x: pos.x,
      y: pos.y,
      size,
      viewportWidth: win.innerWidth,
      viewportHeight: win.innerHeight,
      margin,
      topSafeInset,
    });
    customPosition = clamped;
    container.style.left = `${clamped.x}px`;
    container.style.top = `${clamped.y}px`;
    container.style.right = 'auto';
    container.style.bottom = 'auto';
  };

  const clearTrackEndListeners = () => {
    for (const cleanup of trackEndCleanups) {
      try { cleanup(); } catch {}
    }
    trackEndCleanups = [];
  };

  const detachAndStopStream = () => {
    clearTrackEndListeners();
    const stream = activeStream;
    activeStream = null;
    if (stream || video.srcObject) {
      try { video.pause?.(); } catch {}
      try { video.srcObject = null; } catch {}
    }
    stopStreamTracks(stream);
    container.hidden = true;
  };

  const resolveGetUserMedia = () => {
    const nav = navOverride || win.navigator;
    const md = nav?.mediaDevices;
    if (!md || typeof md.getUserMedia !== 'function') return null;
    return md.getUserMedia.bind(md);
  };

  const startCamera = async () => {
    if (disposed || !recording) return getStatus();
    if (!enabled) {
      detachAndStopStream();
      state = RECORDING_CAMERA_STATES.DISABLED;
      reason = 'disabled';
      errorName = null;
      errorMessage = null;
      emitStatus();
      return getStatus();
    }
    const getUserMedia = resolveGetUserMedia();
    if (!getUserMedia) {
      detachAndStopStream();
      state = RECORDING_CAMERA_STATES.UNAVAILABLE;
      reason = 'media-unavailable';
      errorName = 'NotSupportedError';
      errorMessage = 'navigator.mediaDevices.getUserMedia is unavailable';
      emitStatus();
      return getStatus();
    }

    const mySeq = ++sessionSeq;
    state = RECORDING_CAMERA_STATES.STARTING;
    reason = null;
    errorName = null;
    errorMessage = null;
    emitStatus();

    let stream = null;
    try {
      stream = await getUserMedia({
        video: {
          width: { ideal: 320 },
          height: { ideal: 320 },
          facingMode: 'user',
        },
        audio: false,
      });
    } catch (error) {
      if (disposed || mySeq !== sessionSeq || !recording) return getStatus();
      detachAndStopStream();
      state = RECORDING_CAMERA_STATES.UNAVAILABLE;
      reason = classifyMediaError(error);
      errorName = String(error?.name || 'Error').slice(0, 80);
      errorMessage = String(error?.message || error || '').slice(0, 200);
      emitStatus();
      return getStatus();
    }

    // 녹화가 이미 멈췄거나 설정이 꺼졌거나 새 세션이 시작된 뒤 늦게 도착한 스트림은 즉시 해제
    if (disposed || mySeq !== sessionSeq || !recording || !enabled) {
      stopStreamTracks(stream);
      return getStatus();
    }

    const tracks = typeof stream?.getTracks === 'function' ? stream.getTracks() : [];
    const videoTracks = typeof stream?.getVideoTracks === 'function'
      ? stream.getVideoTracks()
      : tracks.filter(t => !t.kind || t.kind === 'video');
    if (!videoTracks.length) {
      stopStreamTracks(stream);
      detachAndStopStream();
      state = RECORDING_CAMERA_STATES.UNAVAILABLE;
      reason = 'no-video-track';
      errorName = 'NotFoundError';
      errorMessage = 'media stream has no video track';
      emitStatus();
      return getStatus();
    }

    detachAndStopStream();
    activeStream = stream;
    for (const track of videoTracks) {
      if (typeof track.addEventListener === 'function') {
        const onEnded = () => {
          if (disposed || activeStream !== stream || !recording) return;
          detachAndStopStream();
          state = RECORDING_CAMERA_STATES.UNAVAILABLE;
          reason = 'track-ended';
          errorName = null;
          errorMessage = 'video track ended';
          emitStatus();
        };
        track.addEventListener('ended', onEnded, { once: true });
        trackEndCleanups.push(() => {
          try { track.removeEventListener?.('ended', onEnded); } catch {}
        });
      }
    }

    try { video.srcObject = stream; } catch {}
    if (customPosition) applyCustomPosition(customPosition);
    container.hidden = false;
    try {
      const playResult = video.play?.();
      if (playResult && typeof playResult.catch === 'function') {
        playResult.catch(() => {});
      }
    } catch {}

    state = RECORDING_CAMERA_STATES.ACTIVE;
    reason = null;
    errorName = null;
    errorMessage = null;
    emitStatus();
    return getStatus();
  };

  const stopCamera = () => {
    sessionSeq += 1;
    recording = false;
    recordingId = null;
    detachAndStopStream();
    state = RECORDING_CAMERA_STATES.IDLE;
    reason = null;
    errorName = null;
    errorMessage = null;
    emitStatus();
    return getStatus();
  };

  const handleRecordingState = (detail) => {
    if (disposed || !detail || typeof detail !== 'object') return Promise.resolve(getStatus());
    const nextState = String(detail.state || '').trim().toLowerCase();
    const id = detail.id != null ? String(detail.id) : null;

    if (nextState === 'started') {
      // 동일 녹화 ID에 대한 중복 이벤트(브리지 브로드캐스트 + CustomEvent 동시 발행 등)는 멱등 처리
      if (recording && id && recordingId === id && (state === RECORDING_CAMERA_STATES.ACTIVE || state === RECORDING_CAMERA_STATES.STARTING)) {
        return Promise.resolve(getStatus());
      }
      // 새 녹화가 시작되면 설정을 최신 pref와 동기화(prefs가 있을 때)
      if (prefs) enabled = readRecordingCameraEnabled(prefs);
      const eventAllowsCamera = detail.camera !== false;
      recording = true;
      recordingId = id;
      if (!eventAllowsCamera) {
        sessionSeq += 1;
        detachAndStopStream();
        state = RECORDING_CAMERA_STATES.DISABLED;
        reason = 'event-disabled';
        errorName = null;
        errorMessage = null;
        emitStatus();
        return Promise.resolve(getStatus());
      }
      return startCamera();
    }

    if (nextState === 'stopped') {
      if (id && recordingId && id !== recordingId) {
        return Promise.resolve(getStatus());
      }
      return Promise.resolve(stopCamera());
    }

    return Promise.resolve(getStatus());
  };

  const onBridgeEvent = (event) => {
    if (!event || typeof event !== 'object') return Promise.resolve(getStatus());
    if (event.type !== 'recording') return Promise.resolve(getStatus());
    return handleRecordingState(event);
  };

  const setEnabled = (nextEnabled, { persist = true } = {}) => {
    const on = normalizeRecordingCameraEnabled(nextEnabled);
    enabled = on;
    if (persist && prefs) writeRecordingCameraEnabled(prefs, on);
    if (!on) {
      sessionSeq += 1;
      detachAndStopStream();
      state = recording ? RECORDING_CAMERA_STATES.DISABLED : RECORDING_CAMERA_STATES.IDLE;
      reason = recording ? 'disabled' : null;
      errorName = null;
      errorMessage = null;
      emitStatus();
      return Promise.resolve(getStatus());
    }
    if (recording) {
      return startCamera();
    }
    emitStatus();
    return Promise.resolve(getStatus());
  };

  const resetPosition = () => {
    customPosition = null;
    applyCustomPosition(null);
    emitStatus();
  };

  // ---- 드래그 이동 ----
  const endDrag = () => {
    if (!dragState) return;
    dragState = null;
    container.classList?.remove?.('egd-recording-camera-dragging');
    win.removeEventListener?.('pointermove', onPointerMove, true);
    win.removeEventListener?.('pointerup', onPointerUp, true);
    win.removeEventListener?.('pointercancel', onPointerUp, true);
  };

  const onPointerMove = (ev) => {
    if (!dragState || disposed) return;
    if (dragState.pointerId != null && ev.pointerId != null && ev.pointerId !== dragState.pointerId) return;
    const nextX = Number(ev.clientX) - dragState.offsetX;
    const nextY = Number(ev.clientY) - dragState.offsetY;
    applyCustomPosition({ x: nextX, y: nextY });
    ev.preventDefault?.();
  };

  const onPointerUp = (ev) => {
    if (!dragState) return;
    if (dragState.pointerId != null && ev?.pointerId != null && ev.pointerId !== dragState.pointerId) return;
    endDrag();
    emitStatus();
  };

  const onPointerDown = (ev) => {
    if (disposed || !ev) return;
    if (ev.button !== undefined && ev.button !== 0) return;
    if (ev.target === hideButton || ev.target?.closest?.('.egd-recording-camera-hide')) return;
    const rect = container.getBoundingClientRect?.() || {
      left: (win.innerWidth || 1280) - size - margin,
      top: (win.innerHeight || 720) - size - margin,
      width: size,
      height: size,
    };
    dragState = {
      pointerId: ev.pointerId ?? null,
      offsetX: Number(ev.clientX || 0) - Number(rect.left || 0),
      offsetY: Number(ev.clientY || 0) - Number(rect.top || 0),
    };
    container.classList?.add?.('egd-recording-camera-dragging');
    win.addEventListener?.('pointermove', onPointerMove, true);
    win.addEventListener?.('pointerup', onPointerUp, true);
    win.addEventListener?.('pointercancel', onPointerUp, true);
    ev.preventDefault?.();
    ev.stopPropagation?.();
  };

  const onHideClick = (ev) => {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    void setEnabled(false, { persist: true });
  };

  const onCustomRecordingEvent = (ev) => {
    void handleRecordingState(ev?.detail);
  };

  const onResize = () => {
    if (customPosition) applyCustomPosition(customPosition);
  };

  const onUnload = () => {
    dispose();
  };

  container.addEventListener?.('pointerdown', onPointerDown);
  hideButton.addEventListener?.('click', onHideClick);
  win.addEventListener?.(RECORDING_STATE_EVENT, onCustomRecordingEvent);
  win.addEventListener?.('resize', onResize);
  win.addEventListener?.('unload', onUnload, { once: true });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    endDrag();
    sessionSeq += 1;
    recording = false;
    recordingId = null;
    detachAndStopStream();
    state = RECORDING_CAMERA_STATES.IDLE;
    container.removeEventListener?.('pointerdown', onPointerDown);
    hideButton.removeEventListener?.('click', onHideClick);
    win.removeEventListener?.(RECORDING_STATE_EVENT, onCustomRecordingEvent);
    win.removeEventListener?.('resize', onResize);
    win.removeEventListener?.('unload', onUnload);
    container.remove?.();
  };

  emitStatus();

  return Object.freeze({
    element: container,
    videoElement: video,
    hideButton,
    handleRecordingState,
    onBridgeEvent,
    setEnabled,
    isEnabled: () => enabled,
    getStatus,
    resetPosition,
    dispose,
  });
}
