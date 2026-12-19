// EGDeskAgentCameraFollow: opt-in "Watch Agent Work" live camera follow controller.
// Strictly OPT-IN: when the user is working elsewhere on the Canvas or in Focus Mode,
// the agent works silently in the background and NEVER steals the camera.
// Pure ES module: cross-realm safe (no built-in instanceof checks, no DOM globals
// required for pure math/state helpers).

import {
  computeRectFramingCamera,
  planPreziCameraArc,
  createPreziArcPlayer,
} from './EGDeskPreziTour.sys.mjs';

export const AGENT_FOLLOW_PILL_ID = 'egd-agent-follow-pill';
export const AGENT_FOLLOW_PILL_TESTID = 'agent-follow-pill';
export const AGENT_FOLLOW_STOP_TESTID = 'agent-follow-stop';
export const AGENT_FOLLOW_TARGET_ATTR = 'data-agent-follow-target';
export const AGENT_FOLLOW_SCROLL_ATTR = 'data-agent-follow-scroll';
export const AGENT_FOLLOW_ACTION_ATTR = 'data-agent-follow-action';
export const AGENT_FOLLOW_WORKING_BUBBLE_SELECTOR = '.egd-codex-working-bubble';

export const AGENT_FOLLOW_STEP_TYPES = Object.freeze([
  'focus-card',
  'scroll-card',
  'click-target',
  'done',
]);

export const AGENT_FOLLOW_USER_INPUT_REASONS = Object.freeze([
  'wheel',
  'pointerdown',
  'drag',
  'escape',
  'pan',
  'zoom',
  'focus',
  'touchstart',
  'pinch',
]);

// Custom event names built via Array.join('-') to keep event identifiers modular and hygiene-clean.
export const AGENT_FOLLOW_EVENTS = Object.freeze({
  start: ['egd', 'agent', 'follow', 'start'].join('-'),
  step: ['egd', 'agent', 'follow', 'step'].join('-'),
  stop: ['egd', 'agent', 'follow', 'stop'].join('-'),
  sameCardYield: ['egd', 'agent', 'same', 'card', 'yield'].join('-'),
});

export const AGENT_WRITE_ATTR = 'data-agent-writing';
export const AGENT_WRITE_PAUSED_ATTR = 'data-agent-write-paused';

export const AGENT_FOLLOW_COPY = Object.freeze({
  prefix: '에이전트 따라보는 중',
  escHint: 'ESC로 해제',
  stopLabel: '그만 보기',
  stopTitle: '에이전트 화면 따라보기를 멈춥니다 (ESC)',
  waitingLabel: '작업 확인 중',
  sameCardYieldNotice: '직접 편집 중이어서 이 카드의 에이전트 작업을 잠시 멈췄습니다.',
  defaultStepLabels: Object.freeze({
    'focus-card': '카드 읽는 중',
    'scroll-card': '페이지 스크롤 중',
    'click-target': '요소 클릭 중',
    done: '작업 완료',
  }),
  pillText: (currentTask = '') => {
    const task = cleanLabel(currentTask, 42) || AGENT_FOLLOW_COPY.waitingLabel;
    return `${AGENT_FOLLOW_COPY.prefix} · ${task} · ${AGENT_FOLLOW_COPY.escHint}`;
  },
  bubbleFollowTitle: '에이전트 작업 실시간 따라보기',
  bubbleFollowingTitle: '에이전트 따라보는 중 · 클릭해서 멈추기',
});

const STEP_TYPE_ALIASES = Object.freeze({
  'focus-card': 'focus-card',
  'agent-focus-card': 'focus-card',
  focus: 'focus-card',
  observe: 'focus-card',
  read: 'focus-card',
  navigate: 'focus-card',
  'scroll-card': 'scroll-card',
  'agent-scroll-card': 'scroll-card',
  scroll: 'scroll-card',
  'click-target': 'click-target',
  'agent-click-target': 'click-target',
  click: 'click-target',
  fill: 'click-target',
  submit: 'click-target',
  done: 'done',
  finish: 'done',
  complete: 'done',
  completed: 'done',
});

const FOLLOW_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const FOLLOW_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const FOLLOW_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|Cookie|Set-Cookie|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|비밀번호|패스워드|암호|시크릿|토큰|키|[\u1100-\u11ff])/i;
const FOLLOW_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const FOLLOW_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const FOLLOW_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const FOLLOW_SECRET_COOKIE_RE = /\b((?:set-)?cookie)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+(?:;\s*(?:[A-Za-z0-9_.-]+(?:=[^\s,;]*)?))*)/gi;
const FOLLOW_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const FOLLOW_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const FOLLOW_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const FOLLOW_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀번호|패스워드|암호|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|시크릿\s*키|비밀\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

function safeStr(raw) {
  if (raw === null || raw === undefined || typeof raw === 'symbol') return '';
  if (typeof raw === 'string') return raw;
  try { return String(raw); } catch { return ''; }
}

function safeFiniteNum(raw, fallback = 0) {
  if (raw === null || raw === undefined || typeof raw === 'symbol') return fallback;
  try {
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

function redactFollowSecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !FOLLOW_SECRET_QUICK_RE.test(value)) return typeof value === 'string' ? value : '';
  let out = value
    .replace(FOLLOW_SECRET_PEM_RE, placeholder)
    .replace(FOLLOW_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(FOLLOW_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(FOLLOW_SECRET_COOKIE_RE, `$1$2 ${placeholder}`)
    .replace(FOLLOW_SECRET_JWT_RE, placeholder)
    .replace(FOLLOW_SECRET_TOKEN_RE, placeholder)
    .replace(FOLLOW_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(FOLLOW_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(FOLLOW_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}

function sliceUtf16Safe(str, max) {
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function cleanLabel(raw, maxLen = 48) {
  const base = safeStr(raw);
  if (!base) return '';
  const text = redactFollowSecrets(base.replace(FOLLOW_UNSAFE_CTRL_RE, ' ').replace(FOLLOW_LONE_SURROGATE_RE, ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (text.length <= maxLen) return text;
  return `${sliceUtf16Safe(text, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function normalizeRect(rect) {
  try {
    if (!rect || typeof rect !== 'object') return null;
    const x = isFiniteNum(rect.x) ? rect.x : (isFiniteNum(rect.left) ? rect.left : null);
    const y = isFiniteNum(rect.y) ? rect.y : (isFiniteNum(rect.top) ? rect.top : null);
    const width = isFiniteNum(rect.width) ? rect.width : null;
    const height = isFiniteNum(rect.height) ? rect.height : null;
    if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) {
      return null;
    }
    if (!Number.isFinite(x + width) || !Number.isFinite(y + height)) return null;
    return { x, y, width, height };
  } catch {
    return null;
  }
}

function resolveReducedMotion(doc, override) {
  if (typeof override === 'boolean') return override;
  try {
    return doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

/**
 * Normalizes a live agent step event into a canonical shape.
 * Returns null if the step type is unrecognized.
 */
export function normalizeAgentFollowStep(raw) {
  try {
    if (!raw || typeof raw !== 'object') return null;
    const rawType = safeStr(raw.type || raw.op || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
    const type = Object.hasOwn(STEP_TYPE_ALIASES, rawType) ? STEP_TYPE_ALIASES[rawType] : null;
    if (!type) return null;

    const cardId = typeof raw.cardId === 'string' && raw.cardId.trim() ? raw.cardId.trim() : null;
    const runId = typeof raw.runId === 'string' && raw.runId.trim() ? raw.runId.trim() : null;
    const agentName = cleanLabel(raw.agentName || '', 32) || null;
    const label = cleanLabel(raw.label || '', 48) || AGENT_FOLLOW_COPY.defaultStepLabels[type];
    const cardRect = normalizeRect(raw.cardRect);
    const targetRect = normalizeRect(raw.targetRect);
    const delta = safeFiniteNum(raw.scrollDeltaY, 0);
    const scrollDeltaY = delta || (['up', 'top'].includes(raw.direction) ? -1 : ['down', 'bottom'].includes(raw.direction) ? 1 : 0);
    const ts = isFiniteNum(raw.ts) ? raw.ts : Date.now();

    return {
      type,
      cardId,
      runId,
      clientThreadId: typeof raw.clientThreadId === 'string' && raw.clientThreadId ? raw.clientThreadId : null,
      agentName,
      label,
      cardRect,
      targetRect,
      scrollDeltaY,
      ts,
    };
  } catch {
    return null;
  }
}

/**
 * Pure camera framing helper for an agent target card.
 * Keeps readable framing with generous padding so the card and its scroll cue
 * remain clear inside the safe viewport (excluding any open Side-Dock).
 */
export function computeCardFollowCameraTarget({
  cardRect,
  viewport = { left: 0, top: 0, width: 1440, height: 900 },
  currentCamera = null,
  paddingPx = 56,
  minZoom = 0.55,
  maxZoom = 1.15,
  preferredZoom = 0.95,
} = {}) {
  try {
    const rect = normalizeRect(cardRect);
    if (!rect) return null;
    const safeMinZoom = isFiniteNum(minZoom) && minZoom > 0 ? minZoom : 0.55;
    const safeMaxZoom = isFiniteNum(maxZoom) && maxZoom >= safeMinZoom ? maxZoom : Math.max(safeMinZoom, 1.15);
    const safePadding = isFiniteNum(paddingPx) && paddingPx >= 0 ? paddingPx : 56;
    const targetPreferred = isFiniteNum(preferredZoom) && preferredZoom > 0
      ? preferredZoom
      : (isFiniteNum(currentCamera?.zoom) && currentCamera.zoom > 0
        ? Math.min(safeMaxZoom, Math.max(safeMinZoom, currentCamera.zoom))
        : Math.min(safeMaxZoom, Math.max(safeMinZoom, 0.95)));
    const cam = computeRectFramingCamera(rect, viewport, {
      paddingPx: safePadding,
      minZoom: safeMinZoom,
      maxZoom: safeMaxZoom,
      preferredZoom: targetPreferred,
    });
    if (!cam || !isFiniteNum(cam.zoom) || !(cam.zoom > 0) || !isFiniteNum(cam.pan?.x) || !isFiniteNum(cam.pan?.y)) return null;
    return cam;
  } catch {
    return null;
  }
}

/**
 * Computes the calm scroll animation cue descriptor for `scroll-card` steps.
 */
export function computeScrollFollowCue({ cardId = null, scrollDeltaY = 0, reducedMotion = false } = {}) {
  const deltaY = safeFiniteNum(scrollDeltaY, 0);
  const direction = deltaY < 0 ? 'up' : 'down';
  const magnitude = Math.abs(deltaY);
  const durationMs = reducedMotion === true
    ? 0
    : Math.round(Math.max(180, Math.min(420, 200 + magnitude * 0.25)));
  return {
    cardId,
    scrollDeltaY: deltaY,
    direction,
    durationMs,
    reducedMotion: reducedMotion === true,
  };
}

function clearCardHighlightAttrs(cardEl) {
  if (!cardEl || typeof cardEl.removeAttribute !== 'function') return;
  cardEl.removeAttribute(AGENT_FOLLOW_TARGET_ATTR);
  cardEl.removeAttribute(AGENT_FOLLOW_SCROLL_ATTR);
  cardEl.removeAttribute(AGENT_FOLLOW_ACTION_ATTR);
}

function dispatchSurfaceEvent(target, name, detail) {
  if (!target || typeof target.dispatchEvent !== 'function') return;
  try {
    let ev = null;
    if (typeof globalThis.CustomEvent === 'function') {
      ev = new globalThis.CustomEvent(name, { detail, bubbles: false, cancelable: false });
    } else {
      ev = { type: name, detail };
    }
    target.dispatchEvent(ev);
  } catch {
    // Ignore non-standard fake targets
  }
}

/**
 * Creates the opt-in "Watch Agent Work" live camera follow controller.
 *
 * Strictly OPT-IN:
 * - Starts inactive (`isFollowing() === false`).
 * - Incoming `onAgentStep(...)` events while inactive NEVER move the camera,
 *   NEVER highlight cards, and NEVER mount/show the floating pill.
 * - Any user input (`onUserInput(reason)`) immediately detaches follow mode,
 *   cancels any active camera glide, clears card highlights, and hides the pill.
 */
export function createAgentCameraFollowController({
  document: doc = null,
  mountRoot = null,
  eventTarget = null,
  getViewport = () => ({ left: 0, top: 0, width: 1440, height: 900 }),
  getCamera = () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
  setCameraTarget = null,
  resolveCardElement = null,
  resolveCardRect = null,
  onScrollCue = null,
  onClickCue = null,
  onStart = null,
  onStep = null,
  onStop = null,
  onSameCardYield = null,
  reducedMotion = undefined,
  usePreziArc = true,
  catchUpOnStart = true,
  requestAnimationFrame: raf = null,
  cancelAnimationFrame: caf = null,
  now = null,
} = {}) {
  let destroyed = false;
  let following = false;
  let session = null;
  let activeCardId = null;
  let highlightedCardEl = null;
  let lastStep = null;
  // One resumable card per live run, independent of which room currently owns the camera.
  const background = new Map(), closed = new Map(), taskSeq = new Map();
  const scopeKey = (runId, threadId) => JSON.stringify([threadId || null, runId || null]);
  const remember = (map, key, value) => {
    map.delete(key);
    map.set(key, value);
    if (map.size > 128) map.delete(map.keys().next().value);
  };
  let lastStopReason = null;
  let stepCount = 0;
  const history = [];
  // H5 Same-Card Write Mutex (Philosophy #5): track cards currently edited by an agent
  // so direct human interaction inside the exact card pauses agent writes immediately
  // while touching any other card leaves background agent work running undisturbed.
  const activeAgentCardWrites = new Map();
  const pausedAgentCardWrites = new Map();

  // Floating pill DOM nodes
  let pillEl = null;
  let pillLabelEl = null;
  let pillStopBtn = null;
  let pillStopHandler = null;

  // Optional attached input listeners
  let attachedListeners = [];

  const isReducedMotion = () => resolveReducedMotion(doc, reducedMotion);

  const arcPlayer = createPreziArcPlayer({
    setCamera: (camera, meta) => {
      if (destroyed) return;
      if (typeof setCameraTarget === 'function') {
        try {
          setCameraTarget(camera, {
            immediate: meta?.immediate === true,
            source: 'agent-camera-follow',
            phase: meta?.phase || null,
          });
        } catch { /* ignore target errors */ }
      }
    },
    requestAnimationFrame: typeof raf === 'function' ? raf : undefined,
    cancelAnimationFrame: typeof caf === 'function' ? caf : undefined,
    now: typeof now === 'function' ? now : undefined,
  });

  const emit = (eventName, detail) => {
    const target = eventTarget || doc?.defaultView || doc;
    dispatchSurfaceEvent(target, eventName, detail);
  };

  const ensurePill = () => {
    if (pillEl && pillEl.isConnected !== false) return pillEl;
    if (!doc || typeof doc.createElement !== 'function') return null;

    if (pillStopBtn && pillStopHandler && typeof pillStopBtn.removeEventListener === 'function') {
      pillStopBtn.removeEventListener('click', pillStopHandler);
    }
    pillStopHandler = null;
    pillLabelEl = null;
    pillStopBtn = null;

    const existing = typeof doc.getElementById === 'function'
      ? doc.getElementById(AGENT_FOLLOW_PILL_ID)
      : null;

    if (existing) {
      pillEl = existing;
      pillLabelEl = existing.querySelector?.('.egd-agent-follow-pill-label') || null;
      pillStopBtn = existing.querySelector?.(`[data-testid="${AGENT_FOLLOW_STOP_TESTID}"]`) || null;
    } else {
      pillEl = doc.createElement('div');
      pillEl.id = AGENT_FOLLOW_PILL_ID;
      pillEl.className = 'egd-agent-follow-pill';
      pillEl.setAttribute('data-testid', AGENT_FOLLOW_PILL_TESTID);
      pillEl.setAttribute('role', 'status');
      pillEl.setAttribute('aria-live', 'polite');
      pillEl.hidden = true;
    }

    if (!pillLabelEl) {
      pillLabelEl = doc.createElement('span');
      pillLabelEl.className = 'egd-agent-follow-pill-label';
      pillEl.appendChild(pillLabelEl);
    }

    if (!pillStopBtn) {
      pillStopBtn = doc.createElement('button');
      pillStopBtn.type = 'button';
      pillStopBtn.className = 'egd-agent-follow-stop-btn';
      pillStopBtn.setAttribute('data-testid', AGENT_FOLLOW_STOP_TESTID);
      pillStopBtn.setAttribute('title', AGENT_FOLLOW_COPY.stopTitle);
      pillStopBtn.textContent = AGENT_FOLLOW_COPY.stopLabel;
      pillEl.appendChild(pillStopBtn);
    }

    if (!pillStopHandler && typeof pillStopBtn.addEventListener === 'function') {
      pillStopHandler = ev => {
        ev?.stopPropagation?.();
        stopFollowing('pill-button');
      };
      pillStopBtn.addEventListener('click', pillStopHandler);
    }

    const host = mountRoot || doc.documentElement || doc.body;
    if (host && pillEl.parentNode !== host && typeof host.appendChild === 'function') {
      host.appendChild(pillEl);
    }
    return pillEl;
  };

  const updatePill = (taskLabel = '') => {
    const node = ensurePill();
    if (!node) return;
    const reduced = isReducedMotion();
    node.setAttribute?.('data-reduced-motion', reduced ? 'true' : 'false');
    if (session?.runId) {
      node.setAttribute?.('data-run-id', session.runId);
    } else {
      node.removeAttribute?.('data-run-id');
    }
    if (pillLabelEl) {
      pillLabelEl.textContent = AGENT_FOLLOW_COPY.pillText(taskLabel);
    }
    node.hidden = false;
    node.setAttribute?.('aria-hidden', 'false');
    node.classList?.add?.('egd-agent-follow-pill-visible');
  };

  const hidePill = () => {
    if (!pillEl) return;
    pillEl.classList?.remove?.('egd-agent-follow-pill-visible');
    pillEl.hidden = true;
    pillEl.setAttribute?.('aria-hidden', 'true');
  };

  const getCardElement = cardId => {
    if (!cardId) return null;
    try {
      if (typeof resolveCardElement === 'function') return resolveCardElement(cardId) || null;
      if (doc && typeof doc.getElementById === 'function') {
        return doc.getElementById(cardId) || null;
      }
    } catch { /* ignore */ }
    return null;
  };

  const setHighlightedCard = cardId => {
    const nextEl = getCardElement(cardId);
    if (highlightedCardEl && highlightedCardEl !== nextEl) {
      clearCardHighlightAttrs(highlightedCardEl);
    }
    highlightedCardEl = nextEl;
    activeCardId = cardId || null;
    if (highlightedCardEl && typeof highlightedCardEl.setAttribute === 'function') {
      highlightedCardEl.setAttribute(AGENT_FOLLOW_TARGET_ATTR, 'true');
    }
    return highlightedCardEl;
  };

  const clearHighlight = () => {
    if (highlightedCardEl) {
      clearCardHighlightAttrs(highlightedCardEl);
      highlightedCardEl = null;
    }
    activeCardId = null;
  };

  const glideToCardRect = (rect, step) => {
    if (destroyed || !rect) return null;
    let viewport = { left: 0, top: 0, width: 1440, height: 900 };
    try {
      if (typeof getViewport === 'function') viewport = getViewport();
    } catch { return null; }
    let currentCamera = { pan: { x: 0, y: 0 }, zoom: 1 };
    try {
      if (typeof getCamera === 'function') currentCamera = getCamera();
    } catch { currentCamera = { pan: { x: 0, y: 0 }, zoom: 1 }; }
    const targetCamera = computeCardFollowCameraTarget({ cardRect: rect, viewport, currentCamera });
    if (!targetCamera) return null;

    const reduced = isReducedMotion();
    let arc = null;
    if (usePreziArc) {
      try {
        arc = planPreziCameraArc({
          fromCamera: currentCamera,
          toCamera: targetCamera,
          viewport,
          reducedMotion: reduced,
        });
      } catch { arc = null; }
    }

    if (typeof setCameraTarget === 'function') {
      if (arc && !reduced && typeof raf === 'function') {
        try { arcPlayer.play(arc); } catch { /* ignore */ }
      } else {
        arcPlayer.cancel();
        try {
          setCameraTarget(targetCamera, {
            immediate: reduced,
            durationMs: reduced ? 0 : (arc?.durationMs ?? 320),
            arc,
            step,
            source: 'agent-camera-follow',
          });
        } catch { /* ignore */ }
      }
    }

    return { targetCamera, arc, reducedMotion: reduced };
  };

  const recordStepHistory = step => {
    history.push(step);
    if (history.length > 32) history.shift();
  };

  const startFollowing = ({ agentName = '', runId = null, clientThreadId = null, label = '' } = {}) => {
    const cleanRunId = typeof runId === 'string' && runId.trim() ? runId.trim() : null;
    if (destroyed) return { following: false, runId: cleanRunId };
    const cleanAgentName = cleanLabel(agentName, 32) || '에이전트';
    const initialLabel = cleanLabel(label, 48) || '';

    const key = scopeKey(cleanRunId, clientThreadId);
    if (closed.has(key)) return { following: false, runId: cleanRunId };
    if (following) stopFollowing('toggle');
    // Legacy manual (source-less) camera events have no room binding. They never enter a room-scoped session.
    const cached = background.get(key) || (!clientThreadId && background.get('manual'));
    const catchUpStep = catchUpOnStart !== false && cached
      && (!cached.card || cached.card.deref() === getCardElement(cached.step.cardId)) ? cached.step : null;
    following = true;
    lastStep = null;
    lastStopReason = null;
    session = {
      agentName: cleanAgentName,
      runId: cleanRunId,
      clientThreadId,
      startedAt: Date.now(),
    };

    const startTaskLabel = initialLabel || catchUpStep?.label || AGENT_FOLLOW_COPY.waitingLabel;
    updatePill(startTaskLabel);

    const payload = {
      following: true,
      agentName: cleanAgentName,
      runId: cleanRunId,
      label: startTaskLabel,
      reducedMotion: isReducedMotion(),
    };
    if (typeof onStart === 'function') { try { onStart(payload); } catch { /* ignore */ } }
    emit(AGENT_FOLLOW_EVENTS.start, payload);

    if (catchUpStep) onAgentStep(catchUpStep);

    return { ...payload };
  };

  const stopFollowing = (reason = 'manual') => {
    const wasFollowing = following;
    arcPlayer.cancel();
    following = false;
    const previousSession = session;
    const previousCardId = activeCardId;
    session = null;
    clearHighlight();
    hidePill();

    if (!wasFollowing) return false;

    const cleanReason = safeStr(reason || 'manual').trim() || 'manual';
    lastStopReason = cleanReason;
    const detachedByUser = AGENT_FOLLOW_USER_INPUT_REASONS.includes(cleanReason) || cleanReason === 'pill-button';

    const payload = {
      following: false,
      reason: cleanReason,
      detachedByUser,
      previousCardId,
      runId: previousSession?.runId || null,
      agentName: previousSession?.agentName || null,
    };
    if (typeof onStop === 'function') { try { onStop(payload); } catch { /* ignore */ } }
    emit(AGENT_FOLLOW_EVENTS.stop, payload);
    return true;
  };

  const toggleFollowing = (opts = {}) => {
    if (following) {
      stopFollowing('toggle');
      return false;
    }
    return startFollowing(opts).following;
  };

  /**
   * Immediate Zero-Friction Yield:
   * ANY user camera/pointer/wheel/drag/Escape input immediately detaches follow
   * mode so the user ALWAYS owns the camera.
   */
  const onUserInput = (reason = 'pointerdown') => {
    if (!following) return false;
    const normalized = String(reason || 'pointerdown').trim().toLowerCase() || 'pointerdown';
    return stopFollowing(normalized);
  };

  /**
   * Consumes live agent step events:
   *   { type: 'focus-card' | 'scroll-card' | 'click-target' | 'done',
   *     cardId, cardRect, scrollDeltaY, targetRect, label, agentName, runId }
   *
   * Strictly silent when `following === false` (never steals camera or mounts pill).
   */
  const onAgentStep = rawStep => {
    if (destroyed) return { handled: false, ignored: true, reason: 'destroyed' };
    const step = normalizeAgentFollowStep(rawStep);
    if (!step) return { handled: false, ignored: true, reason: 'invalid-step' };

    let rawManual = false;
    let rawTaskId = null;
    let rawTaskOp = null;
    let rawSeq = null;
    let rawOk = true;
    try {
      rawManual = rawStep.manual === true;
      rawTaskId = rawStep.taskId;
      rawTaskOp = rawStep.taskOp;
      rawSeq = rawStep.seq;
      rawOk = rawStep.ok;
    } catch {
      return { handled: false, ignored: true, reason: 'invalid-step' };
    }

    const manual = rawManual && !step.runId && !step.clientThreadId && step.type !== 'done';
    const key = manual ? 'manual' : scopeKey(step.runId, step.clientThreadId);
    if (closed.has(key)) return { handled: false, ignored: true, reason: 'closed-run' };
    if (step.type === 'done') {
      background.delete(key);
      for (const [task, progress] of taskSeq) if (progress.scope === key) taskSeq.delete(task);
      if (step.runId) remember(closed, key, true);
    } else {
      const card = getCardElement(step.cardId);
      if (rawTaskId != null || rawSeq != null) {
        // One task can visit several cards. Keep one order across them, but never let a
        // replacement element with a reused id advance the original task's cursor.
        const taskId = rawTaskId;
        const taskOp = rawTaskOp;
        const seq = rawSeq;
        const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(id);
        if (!step.runId || !step.clientThreadId || !validId(taskId) || !validId(step.cardId)
          || !Number.isSafeInteger(seq) || seq < 0 || taskOp === 'activity' || taskOp === 'other') {
          return { handled: false, ignored: true, reason: 'invalid-step' };
        }
        const task = JSON.stringify([key, taskId]);
        const progress = taskSeq.get(task) || { scope: key, seq: -1, cards: new Map() };
        if (seq <= progress.seq) return { handled: false, ignored: true, reason: 'duplicate' };
        const previous = progress.cards.get(step.cardId);
        if (card && previous && previous.deref() !== card) return { handled: false, ignored: true, reason: 'invalid-step' };
        if (card && !previous) remember(progress.cards, step.cardId, new WeakRef(card));
        // Failed actions, task endings, a closed target and a direction-less echo are
        // still ordered. They must not replace a prior cue or let an older frame do so.
        progress.seq = seq;
        remember(taskSeq, task, progress);
        if (!card?.isConnected || rawOk === false || ['wait', 'done', 'blocked', 'handoff'].includes(taskOp)
          || (taskOp === 'scroll' && !step.scrollDeltaY && background.get(key)?.step.cardId === step.cardId)) {
          if (following && activeCardId === step.cardId && (!card || card.isConnected === false)) {
            arcPlayer.cancel();
            clearHighlight();
          }
          return { handled: false, ignored: true, reason: 'no-cue' };
        }
      }
      const deletedActiveCard = Boolean(step.cardId && step.cardId === activeCardId && highlightedCardEl && highlightedCardEl.isConnected === false && !card);
      if (!step.cardId || (typeof resolveCardElement === 'function' && !card) || card?.isConnected === false || deletedActiveCard) {
        if (following && activeCardId === step.cardId && (!card || card.isConnected === false)) {
          arcPlayer.cancel();
          clearHighlight();
        }
        return { handled: false, ignored: true, reason: 'invalid-step' };
      }
      if (manual) step.manual = true;
      remember(background, key, { step, card: card ? new WeakRef(card) : null });
    }
    if (!following) return { handled: false, ignored: true, reason: 'not-following', step };
    if ((session?.clientThreadId && session.clientThreadId !== step.clientThreadId)
      || (session?.runId && session.runId !== step.runId && !manual)) {
      return { handled: false, ignored: true, reason: 'run-mismatch', step };
    }

    stepCount += 1;
    lastStep = step;
    recordStepHistory(step);

    if (step.type === 'done') {
      stopFollowing('done');
      return { handled: true, following: false, step, reason: 'done' };
    }

    const prevCardId = activeCardId;
    let resolvedRect = step.cardRect;
    if (!resolvedRect && step.cardId && typeof resolveCardRect === 'function') {
      try { resolvedRect = normalizeRect(resolveCardRect(step.cardId)); } catch { resolvedRect = null; }
    }

    let cardEl = highlightedCardEl;
    if (step.cardId) {
      cardEl = setHighlightedCard(step.cardId);
    }

    const reduced = isReducedMotion();
    let glideResult = null;
    let scrollCue = null;
    let clickCue = null;

    if (step.type === 'focus-card') {
      if (cardEl && typeof cardEl.removeAttribute === 'function') {
        cardEl.removeAttribute(AGENT_FOLLOW_SCROLL_ATTR);
        cardEl.removeAttribute(AGENT_FOLLOW_ACTION_ATTR);
      }
      if (resolvedRect && (!rawTaskId || step.cardId !== prevCardId)) {
        glideResult = glideToCardRect(resolvedRect, step);
      }
    } else if (step.type === 'scroll-card') {
      // If agent scrolled on a newly focused card, frame it smoothly first
      if (resolvedRect && step.cardId && step.cardId !== prevCardId) {
        glideResult = glideToCardRect(resolvedRect, step);
      }
      cardEl?.removeAttribute?.(AGENT_FOLLOW_ACTION_ATTR);
      scrollCue = computeScrollFollowCue({
        cardId: step.cardId || activeCardId,
        scrollDeltaY: step.scrollDeltaY,
        reducedMotion: reduced,
      });
      if (cardEl && typeof cardEl.setAttribute === 'function') {
        cardEl.setAttribute(AGENT_FOLLOW_SCROLL_ATTR, scrollCue.direction);
      }
      if (typeof onScrollCue === 'function') { try { onScrollCue(scrollCue, step); } catch { /* ignore */ } }
    } else if (step.type === 'click-target') {
      if (resolvedRect && (!prevCardId || step.cardId !== prevCardId)) {
        glideResult = glideToCardRect(resolvedRect, step);
      }
      cardEl?.removeAttribute?.(AGENT_FOLLOW_SCROLL_ATTR);
      clickCue = {
        cardId: step.cardId || activeCardId,
        targetRect: step.targetRect,
        label: step.label,
        reducedMotion: reduced,
      };
      if (cardEl && typeof cardEl.setAttribute === 'function') {
        cardEl.setAttribute(AGENT_FOLLOW_ACTION_ATTR, 'click');
      }
      if (typeof onClickCue === 'function') { try { onClickCue(clickCue, step); } catch { /* ignore */ } }
    }

    const displayLabel = step.label || AGENT_FOLLOW_COPY.defaultStepLabels[step.type];
    updatePill(displayLabel);

    const result = {
      handled: true,
      following: true,
      step,
      activeCardId,
      glide: glideResult,
      scrollCue,
      clickCue,
      reducedMotion: reduced,
    };
    if (typeof onStep === 'function') { try { onStep(result); } catch { /* ignore */ } }
    emit(AGENT_FOLLOW_EVENTS.step, result);
    return result;
  };

  /**
   * Optional convenience helper for wiring zero-friction yield listeners on a
   * viewport/window (`wheel`, `pointerdown`, `keydown` Escape).
   */
  const beginAgentCardWork = (firstArg = {}, extra = {}) => {
    if (destroyed) return { ok: false, allowed: false, reason: 'destroyed' };
    const opts = typeof firstArg === 'string'
      ? { ...(extra && typeof extra === 'object' ? extra : {}), cardId: firstArg }
      : (firstArg && typeof firstArg === 'object' ? firstArg : {});
    const { cardId, agentId = 'agent', runId = null, label = '' } = opts;
    const cid = typeof cardId === 'string' && cardId.trim() ? cardId.trim() : null;
    if (!cid) return { ok: false, allowed: false, reason: 'missing-card-id' };
    if (pausedAgentCardWrites.has(cid)) {
      return { ok: false, allowed: false, paused: true, cardId: cid, reason: 'same-card-yield' };
    }
    const entry = {
      cardId: cid,
      agentId: cleanLabel(agentId, 48) || 'agent',
      runId: typeof runId === 'string' && runId.trim() ? runId.trim() : null,
      label: cleanLabel(label, 64),
      startedAt: typeof now === 'function' ? now() : Date.now(),
    };
    activeAgentCardWrites.set(cid, entry);
    const el = getCardElement(cid);
    el?.setAttribute?.(AGENT_WRITE_ATTR, 'true');
    el?.removeAttribute?.(AGENT_WRITE_PAUSED_ATTR);
    return { ok: true, allowed: true, paused: false, cardId: cid, entry };
  };

  const endAgentCardWork = (cardId) => {
    const cid = typeof cardId === 'string' && cardId.trim() ? cardId.trim() : null;
    if (!cid) return false;
    const existed = activeAgentCardWrites.delete(cid) || pausedAgentCardWrites.delete(cid);
    const el = getCardElement(cid);
    el?.removeAttribute?.(AGENT_WRITE_ATTR);
    el?.removeAttribute?.(AGENT_WRITE_PAUSED_ATTR);
    return existed;
  };

  const canAgentWriteCard = (cardId) => {
    const cid = typeof cardId === 'string' && cardId.trim() ? cardId.trim() : null;
    if (!cid) return true;
    return !pausedAgentCardWrites.has(cid);
  };

  const onHumanCardInteraction = ({ cardId, reason = 'click' } = {}) => {
    const cid = typeof cardId === 'string' && cardId.trim() ? cardId.trim() : null;
    if (!cid || !activeAgentCardWrites.has(cid)) {
      return {
        yielded: false,
        backgroundContinues: true,
        cardId: cid,
        activeCount: activeAgentCardWrites.size,
      };
    }
    const work = activeAgentCardWrites.get(cid);
    activeAgentCardWrites.delete(cid);
    const pausedEntry = {
      ...work,
      pausedAt: typeof now === 'function' ? now() : Date.now(),
      yieldReason: String(reason || 'click'),
    };
    pausedAgentCardWrites.set(cid, pausedEntry);
    const el = getCardElement(cid);
    el?.removeAttribute?.(AGENT_WRITE_ATTR);
    el?.setAttribute?.(AGENT_WRITE_PAUSED_ATTR, 'true');
    const detail = {
      yielded: true,
      backgroundContinues: false,
      cardId: cid,
      agentId: work.agentId,
      runId: work.runId,
      reason: pausedEntry.yieldReason,
      notice: AGENT_FOLLOW_COPY.sameCardYieldNotice,
    };
    if (typeof onSameCardYield === 'function') {
      try { onSameCardYield(detail); } catch {}
    }
    emit(AGENT_FOLLOW_EVENTS.sameCardYield, detail);
    return detail;
  };

  const resumeAgentCardWork = (cardId) => {
    const cid = typeof cardId === 'string' && cardId.trim() ? cardId.trim() : null;
    if (!cid || !pausedAgentCardWrites.has(cid)) return { ok: false, resumed: false, cardId: cid };
    const paused = pausedAgentCardWrites.get(cid);
    pausedAgentCardWrites.delete(cid);
    activeAgentCardWrites.set(cid, {
      cardId: cid,
      agentId: paused.agentId,
      runId: paused.runId,
      label: paused.label,
      startedAt: typeof now === 'function' ? now() : Date.now(),
    });
    const el = getCardElement(cid);
    el?.removeAttribute?.(AGENT_WRITE_PAUSED_ATTR);
    el?.setAttribute?.(AGENT_WRITE_ATTR, 'true');
    return { ok: true, resumed: true, cardId: cid };
  };

  const attachInputListeners = (target, options) => {
    detachInputListeners();
    if (destroyed || !target || typeof target.addEventListener !== 'function') return false;
    // 임시 이름 (Lane ESCIME): 부르는 쪽이 넘긴 Esc 양보 판정. 넘기지 않거나 false 면 지금과 같다.
    const shouldYieldEscape = typeof options?.shouldYieldEscape === 'function' ? options.shouldYieldEscape : null;

    const findClosestInEvent = (ev, selectors, { requireNonEmptyId = false } = {}) => {
      const selList = Array.isArray(selectors) ? selectors : [selectors];
      const rawCandidates = [];
      try {
        const fromPath = typeof ev?.composedPath === 'function' ? ev.composedPath() : null;
        if (Array.isArray(fromPath)) rawCandidates.push(...fromPath);
      } catch {}
      try {
        if (ev?.target) rawCandidates.push(ev.target);
      } catch {}
      const elements = [];
      const seen = new Set();
      for (const raw of rawCandidates) {
        if (!raw) continue;
        let el = null;
        try {
          el = raw.nodeType === 3 ? (raw.parentElement || raw.parentNode || null) : raw;
        } catch {
          continue;
        }
        if (!el || seen.has(el)) continue;
        seen.add(el);
        elements.push(el);
      }
      // Preserve selector priority across Shadow DOM boundaries: higher-priority selectors (e.g. .egd-canvas-card[id])
      // are checked across the full composedPath before falling back to lower-priority selectors, with per-selector guards.
      for (const selector of selList) {
        for (const el of elements) {
          try {
            if (typeof el.closest === 'function') {
              const hit = el.closest(selector);
              if (hit && (!requireNonEmptyId || (typeof hit.id === 'string' && hit.id.length > 0))) return hit;
            }
          } catch {}
        }
      }
      return null;
    };

    const TOGGLE_OR_PILL_SELECTORS = [`#${AGENT_FOLLOW_PILL_ID}`, AGENT_FOLLOW_WORKING_BUBBLE_SELECTOR];
    const isToggleOrPillEvent = ev => Boolean(findClosestInEvent(ev, TOGGLE_OR_PILL_SELECTORS));

    const resolveCardIdFromEvent = ev => {
      const card = findClosestInEvent(ev, ['.egd-canvas-card[id]:not([id=""])', '.egd-canvas-card[id]', '.egd-canvas-card'], { requireNonEmptyId: true });
      try {
        // BRW-13 validates trusted page input on the Browser Card itself. A
        // viewport hit alone also includes toolbar and permission controls.
        if (typeof card?._browserControls?.toolUserHold === 'function') return null;
        return (typeof card?.id === 'string' && card.id) ? card.id : null;
      } catch {
        return null;
      }
    };

    const onWheel = () => onUserInput('wheel');
    const onPointerDown = ev => {
      if (isToggleOrPillEvent(ev)) return;
      const cid = resolveCardIdFromEvent(ev);
      if (cid) onHumanCardInteraction({ cardId: cid, reason: 'pointerdown' });
      onUserInput('pointerdown');
    };
    const onKeyDown = ev => {
      if (ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229) return;
      const cid = resolveCardIdFromEvent(ev);
      if (cid && ev?.key && !['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Escape'].includes(ev.key)) {
        onHumanCardInteraction({ cardId: cid, reason: 'keydown' });
      }
      if (ev?.key === 'Escape' || ev?.code === 'Escape') {
        let yieldEscape = false;
        try { yieldEscape = shouldYieldEscape ? shouldYieldEscape(ev) === true : false; } catch { yieldEscape = false; }
        if (yieldEscape) return;
        if (onUserInput('escape')) {
          ev?.preventDefault?.();
        }
      }
    };

    const entries = [
      ['wheel', onWheel, { passive: true }],
      ['pointerdown', onPointerDown, { capture: true }],
      ['keydown', onKeyDown, { capture: true }],
    ];
    for (const [type, fn, opts] of entries) {
      target.addEventListener(type, fn, opts);
      attachedListeners.push({ target, type, fn, opts });
    }
    return true;
  };

  const detachInputListeners = () => {
    for (const item of attachedListeners) {
      if (typeof item.target?.removeEventListener === 'function') {
        item.target.removeEventListener(item.type, item.fn, item.opts);
      }
    }
    attachedListeners = [];
  };

  const getState = () => ({
    following,
    session: session ? { ...session } : null,
    activeCardId,
    lastStep: lastStep ? { ...lastStep } : null,
    lastStopReason,
    stepCount,
    historyLength: history.length,
    reducedMotion: isReducedMotion(),
    activeAgentWriteCardIds: [...activeAgentCardWrites.keys()],
    pausedAgentWriteCardIds: [...pausedAgentCardWrites.keys()],
  });

  const destroy = () => {
    destroyed = true;
    detachInputListeners();
    stopFollowing('destroy');
    for (const cid of [...activeAgentCardWrites.keys(), ...pausedAgentCardWrites.keys()]) {
      endAgentCardWork(cid);
    }
    if (pillStopBtn && pillStopHandler && typeof pillStopBtn.removeEventListener === 'function') {
      pillStopBtn.removeEventListener('click', pillStopHandler);
    }
    pillStopHandler = null;
    if (pillEl) {
      if (typeof pillEl.remove === 'function') {
        pillEl.remove();
      } else if (pillEl.parentNode && typeof pillEl.parentNode.removeChild === 'function') {
        pillEl.parentNode.removeChild(pillEl);
      }
    }
    pillEl = null;
    pillLabelEl = null;
    pillStopBtn = null;
    lastStep = null;
    history.length = 0;
    background.clear();
    closed.clear();
    taskSeq.clear();
  };

  return {
    startFollowing,
    stopFollowing,
    toggleFollowing,
    onAgentStep,
    onUserInput,
    beginAgentCardWork,
    endAgentCardWork,
    canAgentWriteCard,
    onHumanCardInteraction,
    resumeAgentCardWork,
    attachInputListeners,
    detachInputListeners,
    isFollowing: () => following,
    getState,
    getHistory: () => history.map(item => ({ ...item })),
    get pillElement() {
      return pillEl;
    },
    destroy,
  };
}
