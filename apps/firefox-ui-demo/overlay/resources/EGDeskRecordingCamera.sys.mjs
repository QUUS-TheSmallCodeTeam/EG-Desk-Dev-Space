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
  // 임시 이름: 기본 위치의 아래쪽 여백(CSS px). 하단 오른쪽 컨트롤과 겹치지 않는 값으로 둔다.
  bottomInset: 24,
});

// 임시 이름: 녹화 세션 이벤트 상태 약속(P6S-a·P6S-b 공통, round 20261215).
// 보내는 쪽(P6a)은 'started' / 'stopped' 두 값만 보낸다. 시작 이벤트에는 userInitiated: true|false 를 싣는다
// (사람이 녹화 버튼을 눌렀을 때만 true). 받는 쪽은 'started' 만 시작으로, 그 밖의 모든 값은 정지로 처리한다.
export const RECORDING_SESSION_STATES = Object.freeze({
  STARTED: 'started',
  STOPPED: 'stopped',
});

const CAM_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const CAM_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const CAM_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const CAM_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const CAM_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const CAM_SECRET_COOKIE_RE = /\b((?:set-)?cookie)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const CAM_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const CAM_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{16,})\b|(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9._-]{20,}(?![A-Za-z0-9._-])/gi;
const CAM_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd|secret)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const CAM_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀\s*번호|패스워드|비번|암호(?!화)|시크릿(?:\s*키)?|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|비밀\s*키|보안\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

function safeCamStr(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined || typeof value === 'symbol') return '';
  try { return String(value); } catch { return ''; }
}

function sliceCamUtf16Safe(str, max) {
  if (!str || !(max > 0)) return '';
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function sanitizeCamErrorText(value, maxLen = 200) {
  let out = safeCamStr(value)
    .replace(CAM_UNSAFE_CTRL_RE, ' ')
    .replace(CAM_LONE_SURROGATE_RE, '')
    .replace(CAM_SECRET_PEM_RE, '[REDACTED]')
    .replace(CAM_SECRET_URL_CREDS_RE, '$1[REDACTED]@')
    .replace(CAM_SECRET_BEARER_RE, '$1 [REDACTED]')
    .replace(CAM_SECRET_COOKIE_RE, '$1$2 [REDACTED]')
    .replace(CAM_SECRET_JWT_RE, '[REDACTED]')
    .replace(CAM_SECRET_TOKEN_RE, '[REDACTED]')
    .replace(CAM_SECRET_KV_RE, '$1$2[REDACTED]');
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(CAM_SECRET_KO_KV_RE, '$1$2 [REDACTED]');
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(CAM_SECRET_KO_KV_RE, '$1$2 [REDACTED]');
  }
  return sliceCamUtf16Safe(out.replace(/\s+/g, ' ').trim(), maxLen);
}

/** 녹화 세션 이벤트(detail 또는 브리지 브로드캐스트)의 상태 값. 필드 이름은 state(P6a 스키마), status 도 받는다. */
export function recordingSessionStateOf(detail) {
  if (!detail || typeof detail !== 'object') return null;
  try {
    if (detail.state !== undefined) return detail.state;
    if (detail.status !== undefined) return detail.status;
  } catch {}
  return null;
}

/** 'started' 만 시작이다. recording, failed, error, cancelled, idle, finished, stopped, 알 수 없는 값은 모두 정지. */
export function isRecordingSessionStarted(detail) {
  return recordingSessionStateOf(detail) === RECORDING_SESSION_STATES.STARTED;
}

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
  let name = '';
  try { name = safeCamStr(error?.name); } catch {}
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
export function clampCameraPosition(opts) {
  const {
    x,
    y,
    size = RECORDING_CAMERA_DEFAULTS.size,
    viewportWidth = 1280,
    viewportHeight = 720,
    margin = RECORDING_CAMERA_DEFAULTS.margin,
    topSafeInset = RECORDING_CAMERA_DEFAULTS.topSafeInset,
  } = opts && typeof opts === 'object' ? opts : {};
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

// 임시 이름: look(:root.egd-design-virtual) 이 꺼져 있어도 카메라 HUD 가 스타일 없는 원시 video 로 보이지 않도록
// 모듈이 직접 주는 구조 스타일(위치·크기·원형). 색·그림자 같은 꾸밈은 RECCAM CSS 블록이 맡는다.
function applyStructuralStyle(node, props) {
  const style = node?.style;
  if (!style) return;
  for (const [k, v] of Object.entries(props)) {
    try {
      if (typeof style.setProperty === 'function') style.setProperty(k, v);
      else style[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    } catch {}
  }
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
export function createRecordingCameraController(opts) {
  const {
    window: win,
    document: doc,
    navigator: navOverride = null,
    prefs = null,
    host = null,
    now: rawNow = () => Date.now(),
    onStatusChange = null,
    size: rawSize = RECORDING_CAMERA_DEFAULTS.size,
    margin: rawMargin = RECORDING_CAMERA_DEFAULTS.margin,
    topSafeInset: rawTopSafeInset = RECORDING_CAMERA_DEFAULTS.topSafeInset,
    // 임시 이름: 시작 이벤트의 userInitiated 를 창 쪽에서 한 번 더 확인하는 함수(녹화 버튼이 실제로 눌린 녹화인지).
    // 없으면 이벤트의 userInitiated === true 만 본다.
    confirmUserStart = null,
  } = opts && typeof opts === 'object' ? opts : {};
  if (!win || !doc) return null;

  const size = typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize > 0 ? rawSize : RECORDING_CAMERA_DEFAULTS.size;
  const margin = typeof rawMargin === 'number' && Number.isFinite(rawMargin) && rawMargin >= 0 ? rawMargin : RECORDING_CAMERA_DEFAULTS.margin;
  const topSafeInset = typeof rawTopSafeInset === 'number' && Number.isFinite(rawTopSafeInset) && rawTopSafeInset >= 0
    ? rawTopSafeInset
    : RECORDING_CAMERA_DEFAULTS.topSafeInset;
  const nowFn = typeof rawNow === 'function' ? rawNow : (() => Date.now());
  const now = () => {
    try {
      const n = nowFn();
      if (typeof n === 'number' && Number.isFinite(n)) return n;
    } catch {}
    return Date.now();
  };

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
  applyStructuralStyle(container, {
    position: 'fixed',
    width: `${size}px`,
    height: `${size}px`,
    'border-radius': '50%',
    overflow: 'hidden',
    'box-sizing': 'border-box',
    'z-index': '100150',
  });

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
  applyStructuralStyle(video, {
    display: 'block',
    width: '100%',
    height: '100%',
    'object-fit': 'cover',
    'border-radius': '50%',
    transform: 'scaleX(-1)',
    'pointer-events': 'none',
  });

  const hideButton = createEl('button', {
    type: 'button',
    class: 'egd-recording-camera-hide',
    title: '카메라 끄기',
    'aria-label': '카메라 끄기',
  });
  hideButton.textContent = '×';
  applyStructuralStyle(hideButton, { position: 'absolute', top: '10px', right: '10px' });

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
  let customPosition = null; // null이면 기본 위치(오른쪽 아래, 녹화 버튼·하단 컨트롤과 겹치지 않는 자리)
  let dragState = null;
  let disposed = false;
  // 임시 이름: 이번 녹화가 사람이 녹화 버튼으로 시작한 녹화인지(카메라는 이때만 켠다)
  let userSession = false;
  // 임시 이름: × 로 이번 녹화 세션에서만 카메라를 끈 상태(설정은 그대로, 다음 세션에서 다시 보인다)
  let hiddenForSession = false;

  const applyDefaultPosition = () => {
    if (!container.style) return;
    container.style.left = '';
    container.style.top = '';
    applyStructuralStyle(container, {
      right: `${margin}px`,
      bottom: `${RECORDING_CAMERA_DEFAULTS.bottomInset ?? margin}px`,
    });
  };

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

  const getStatus = () => {
    let trackCount = 0;
    try {
      if (activeStream && typeof activeStream.getTracks === 'function') {
        const list = activeStream.getTracks();
        if (Array.isArray(list)) trackCount = list.length;
      }
    } catch {}
    return Object.freeze({
      state,
      recording,
      recordingId,
      enabled,
      visible: !container.hidden && state === RECORDING_CAMERA_STATES.ACTIVE,
      reason,
      errorName,
      errorMessage,
      trackCount,
      position: customPosition ? { ...customPosition } : { anchor: 'bottom-right' },
      userInitiated: userSession,
      hiddenForSession,
      updatedAt,
    });
  };

  const applyCustomPosition = (pos) => {
    if (!container.style) return;
    if (!pos) {
      applyDefaultPosition();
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
    if (!userSession) {
      // 브리지 recording.command start·에이전트·로컬 HTTP 로 시작한 녹화: 카메라를 켜지 않는다
      sessionSeq += 1;
      detachAndStopStream();
      state = RECORDING_CAMERA_STATES.DISABLED;
      reason = 'not-user-initiated';
      errorName = null;
      errorMessage = null;
      emitStatus();
      return getStatus();
    }
    if (hiddenForSession) {
      sessionSeq += 1;
      detachAndStopStream();
      state = RECORDING_CAMERA_STATES.DISABLED;
      reason = 'hidden-for-session';
      errorName = null;
      errorMessage = null;
      emitStatus();
      return getStatus();
    }
    if (!enabled) {
      sessionSeq += 1;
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
      sessionSeq += 1;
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
      let rawName = 'Error';
      let rawMsg = '';
      try { rawName = safeCamStr(error?.name) || 'Error'; } catch {}
      try { rawMsg = safeCamStr(error?.message) || safeCamStr(error); } catch {}
      errorName = sanitizeCamErrorText(rawName, 80) || 'Error';
      errorMessage = sanitizeCamErrorText(rawMsg, 200);
      emitStatus();
      return getStatus();
    }

    // 녹화가 이미 멈췄거나 설정이 꺼졌거나 새 세션이 시작된 뒤 늦게 도착한 스트림은 즉시 해제
    if (disposed || mySeq !== sessionSeq || !recording || !enabled || !userSession || hiddenForSession) {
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

  const stopCamera = (why = null) => {
    sessionSeq += 1;
    recording = false;
    recordingId = null;
    userSession = false;
    hiddenForSession = false;
    detachAndStopStream();
    state = RECORDING_CAMERA_STATES.IDLE;
    reason = why;
    errorName = null;
    errorMessage = null;
    emitStatus();
    return getStatus();
  };

  const confirmsUserStart = (detail) => {
    if (detail.userInitiated !== true) return false;
    if (typeof confirmUserStart !== 'function') return true;
    try { return confirmUserStart(detail) === true; } catch { return false; }
  };

  const handleRecordingState = (detail) => {
    if (disposed || !detail || typeof detail !== 'object') return Promise.resolve(getStatus());
    let id = null;
    try {
      id = detail.id != null ? safeCamStr(detail.id) : null;
    } catch {
      id = null;
    }

    if (isRecordingSessionStarted(detail)) {
      const userStarted = confirmsUserStart(detail);
      const sameSession = recording && recordingId === id;
      if (!userStarted) {
        // 사람이 시작하지 않은 녹화(또는 같은 세션에 대한 userInitiated false 신호): 즉시 끄고 장치 트랙 정지
        recording = true;
        recordingId = id;
        userSession = false;
        if (!sameSession) hiddenForSession = false;
        return startCamera();
      }
      if (sameSession && userSession) {
        // 동일 녹화 ID에 대한 중복 이벤트(브리지 브로드캐스트 + CustomEvent 동시 발행 등)는 멱등 처리.
        // 'unavailable' 이 된 세션, × 로 이번 세션에서 끈 카메라는 같은 started 가 다시 와도 getUserMedia 를 다시 부르지 않는다.
        if (state === RECORDING_CAMERA_STATES.ACTIVE
          || state === RECORDING_CAMERA_STATES.STARTING
          || state === RECORDING_CAMERA_STATES.UNAVAILABLE
          || hiddenForSession) {
          return Promise.resolve(getStatus());
        }
      }
      if (recording && !sameSession) {
        // 정지 신호를 놓친 이전 녹화의 카메라는 먼저 끈다
        stopCamera();
      }
      // 새 녹화가 시작되면 설정을 최신 pref와 동기화(prefs가 있을 때)
      if (prefs) enabled = readRecordingCameraEnabled(prefs);
      const eventAllowsCamera = detail.camera !== false;
      recording = true;
      recordingId = id;
      userSession = true;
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

    // 'started' 가 아닌 모든 값(stopped, recording, failed, error, cancelled, idle, finished, 알 수 없는 값, 값 없음)은 정지.
    // 다른 녹화 ID 의 정지 신호여도 카메라는 끄는 쪽으로 처리한다(꺼지는 쪽이 안전).
    // 이미 꺼진 상태(녹화·스트림 없음)에서 온 정지는 상태 사유(예: bridge-disconnected)를 지우지 않는다.
    if (!recording && !activeStream && state === RECORDING_CAMERA_STATES.IDLE) return Promise.resolve(getStatus());
    return Promise.resolve(stopCamera());
  };

  // 임시 이름: 브리지 연결이 끊기면 정지 이벤트를 놓칠 수 있으므로 카메라를 끈다
  const onBridgeDisconnected = () => {
    if (disposed) return getStatus();
    if (!recording && !activeStream && state === RECORDING_CAMERA_STATES.IDLE) return getStatus();
    return stopCamera('bridge-disconnected');
  };

  // 임시 이름: × — 이번 녹화 세션에서만 카메라를 끈다(설정은 바꾸지 않고, 다음 녹화에서 다시 보인다)
  const hideForSession = () => {
    if (disposed) return getStatus();
    sessionSeq += 1;
    detachAndStopStream();
    if (recording) {
      hiddenForSession = true;
      state = RECORDING_CAMERA_STATES.DISABLED;
      reason = 'hidden-for-session';
    } else {
      state = RECORDING_CAMERA_STATES.IDLE;
      reason = null;
    }
    errorName = null;
    errorMessage = null;
    emitStatus();
    return getStatus();
  };

  const onBridgeEvent = (event) => {
    if (!event || typeof event !== 'object') return Promise.resolve(getStatus());
    if (event.type !== 'recording') return Promise.resolve(getStatus());
    return handleRecordingState(event);
  };

  const setEnabled = (nextEnabled, opts) => {
    const { persist = true } = opts && typeof opts === 'object' ? opts : {};
    if (disposed) return Promise.resolve(getStatus());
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
      // 명시적으로 다시 켜면 × 로 이번 세션에서 끈 상태도 푼다(사람이 시작한 녹화에서만 켜진다)
      hiddenForSession = false;
      return startCamera();
    }
    emitStatus();
    return Promise.resolve(getStatus());
  };

  const resetPosition = () => {
    if (disposed) return;
    customPosition = null;
    applyCustomPosition(null);
    emitStatus();
  };

  // ---- 드래그 이동 ----
  const endDrag = () => {
    if (!dragState) return;
    dragState = null;
    try { container.classList?.remove?.('egd-recording-camera-dragging'); } catch {}
    try { win.removeEventListener?.('pointermove', onPointerMove, true); } catch {}
    try { win.removeEventListener?.('pointerup', onPointerUp, true); } catch {}
    try { win.removeEventListener?.('pointercancel', onPointerUp, true); } catch {}
    try { win.removeEventListener?.('blur', endDrag); } catch {}
  };

  const onPointerMove = (ev) => {
    if (!dragState || disposed || !ev) return;
    if (dragState.pointerId != null && ev.pointerId != null && ev.pointerId !== dragState.pointerId) return;
    const cx = Number(ev.clientX);
    const cy = Number(ev.clientY);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    const nextX = cx - dragState.offsetX;
    const nextY = cy - dragState.offsetY;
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
    if (dragState) endDrag();
    const fallbackW = Number.isFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 1280;
    const fallbackH = Number.isFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 720;
    let rect = null;
    try { rect = container.getBoundingClientRect?.() || null; } catch { rect = null; }
    const rectLeft = Number.isFinite(rect?.left) ? rect.left : (fallbackW - size - margin);
    const rectTop = Number.isFinite(rect?.top) ? rect.top : (fallbackH - size - margin);
    const cx = Number.isFinite(Number(ev.clientX)) ? Number(ev.clientX) : rectLeft;
    const cy = Number.isFinite(Number(ev.clientY)) ? Number(ev.clientY) : rectTop;
    dragState = {
      pointerId: ev.pointerId ?? null,
      offsetX: cx - rectLeft,
      offsetY: cy - rectTop,
    };
    container.classList?.add?.('egd-recording-camera-dragging');
    win.addEventListener?.('pointermove', onPointerMove, true);
    win.addEventListener?.('pointerup', onPointerUp, true);
    win.addEventListener?.('pointercancel', onPointerUp, true);
    win.addEventListener?.('blur', endDrag);
    ev.preventDefault?.();
    ev.stopPropagation?.();
  };

  const onHideClick = (ev) => {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    // round 20261215 P6S-a: 설정을 영구히 끄지 않는다(다시 켜는 화면이 없음). 이번 녹화 세션에서만 끈다.
    hideForSession();
  };

  const onCustomRecordingEvent = (ev) => {
    void handleRecordingState(ev?.detail);
  };

  const onResize = () => {
    if (disposed) return;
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
  win.addEventListener?.('pagehide', onUnload, { once: true });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    endDrag();
    sessionSeq += 1;
    recording = false;
    recordingId = null;
    userSession = false;
    hiddenForSession = false;
    reason = null;
    errorName = null;
    errorMessage = null;
    detachAndStopStream();
    state = RECORDING_CAMERA_STATES.IDLE;
    try { container.removeEventListener?.('pointerdown', onPointerDown); } catch {}
    try { hideButton.removeEventListener?.('click', onHideClick); } catch {}
    try { win.removeEventListener?.(RECORDING_STATE_EVENT, onCustomRecordingEvent); } catch {}
    try { win.removeEventListener?.('resize', onResize); } catch {}
    try { win.removeEventListener?.('unload', onUnload); } catch {}
    try { win.removeEventListener?.('pagehide', onUnload); } catch {}
    try { container.remove?.(); } catch {}
  };

  applyDefaultPosition();
  emitStatus();

  return Object.freeze({
    element: container,
    videoElement: video,
    hideButton,
    handleRecordingState,
    onBridgeEvent,
    onBridgeDisconnected,
    hideForSession,
    setEnabled,
    isEnabled: () => enabled,
    getStatus,
    resetPosition,
    dispose,
  });
}
