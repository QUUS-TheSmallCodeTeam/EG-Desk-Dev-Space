/**
 * EGDeskSpatialTour.sys.mjs
 *
 * Trademark-neutral Spatial Camera Arc & Opt-In `Storyline` Choreography Controller
 * (Phase 2 of Briefing-as-Principle & Unified Canvas Design Tools).
 *
 * Unifies multi-altitude spatial transitions (Macro -> Unfold -> Micro -> Macro)
 * across any 1st-class Desk Cards and Entity Frames while strictly honoring
 * Philosophy #5 (Opt-In Camera: never steals camera focus without explicit user play).
 */

import {
  PREZI_HIERARCHY_LEVELS,
  PREZI_HIERARCHY_LABELS,
  PREZI_LEVEL_ZOOM_BANDS,
  easeInOutCubic,
  computeRectFramingCamera,
  planPreziCameraArc,
  samplePreziArc,
  createPreziArcPlayer,
  buildHierarchyPath,
  planHierarchyTransition,
  computeHierarchyConnectorPath,
} from './EGDeskPreziTour.sys.mjs';

export const SPATIAL_HIERARCHY_LEVELS = PREZI_HIERARCHY_LEVELS;
export const SPATIAL_HIERARCHY_LABELS = PREZI_HIERARCHY_LABELS;
export const SPATIAL_LEVEL_ZOOM_BANDS = PREZI_LEVEL_ZOOM_BANDS;
export const STORYLINE_ZOOM_MODES = Object.freeze(['macro', 'meso', 'micro']);
export const STORYLINE_MAX_STEPS = 12;
export const STORYLINE_MAX_FEEDBACK_LEN = 400;

export {
  easeInOutCubic,
  computeRectFramingCamera,
  buildHierarchyPath,
  planHierarchyTransition,
  computeHierarchyConnectorPath,
};

export const planSpatialCameraArc = planPreziCameraArc;
export const sampleSpatialArc = samplePreziArc;
export const createSpatialArcPlayer = createPreziArcPlayer;

const ZOOM_TO_HIERARCHY_LEVEL = Object.freeze({
  macro: 'board',
  meso: 'entity-frame',
  micro: 'card',
});

const ST_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const ST_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
// A private key and a "Basic" sign-in are looked for as EGDeskNativeBriefBuilders does it: the key by its first line, in capitals or small letters, and
// "basic" only where what follows is not plainly words ("basic information", "Basic guide").
const ST_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gi;
const ST_PLAIN_WORD = '(?:[A-Za-z][a-z]{0,19}|[A-Z]{2,14}|20[0-9]{2})';
const ST_BASIC_RE = new RegExp(String.raw`\b[Bb][Aa][Ss][Ii][Cc]\s+(?!${ST_PLAIN_WORD}(?:[-._/]${ST_PLAIN_WORD}){0,12}[-._/]{0,3}(?![A-Za-z0-9._~+/=-]))[A-Za-z0-9._~+/=-]{8,}`, 'g');
const ST_SECRET_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b|\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{16,})\b|(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9._-]{20,}(?![A-Za-z0-9._-])|\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd|secret)\s*[:=]\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const ST_KO_SECRET_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀\s*번호|패스워드|비번|암호(?!화)|시크릿(?:\s*키)?|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|비밀\s*키|보안\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

function sliceStUtf16Safe(str, max) {
  if (!str || !(max > 0)) return '';
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function cleanText(raw, maxLen = 120) {
  if (typeof raw !== 'string') return '';
  let out = raw
    .replace(ST_UNSAFE_CTRL_RE, ' ')
    .replace(ST_LONE_SURROGATE_RE, '')
    .replace(ST_PRIVATE_KEY_RE, '[REDACTED]')
    .replace(ST_BASIC_RE, '[REDACTED]')
    .replace(ST_SECRET_RE, '[REDACTED]');
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(ST_KO_SECRET_RE, '$1$2 [REDACTED]');
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(ST_KO_SECRET_RE, '$1$2 [REDACTED]');
  }
  const collapsed = out.replace(/\s{2,}/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length <= maxLen ? collapsed : `${sliceStUtf16Safe(collapsed, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export { cleanText as cleanStorylineText };

/**
 * Validate and normalize a Storyline choreography payload (`desk_choreograph`).
 */
export function normalizeStoryline(raw, opts) {
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '스토리라인 객체가 필요합니다.' };
  }
  let rawSteps;
  let rawId;
  let rawTitle;
  let rawCreatedAt;
  try {
    rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
    rawId = raw.id;
    rawTitle = raw.title;
    rawCreatedAt = raw.createdAt;
  } catch {
    return { ok: false, error: '스토리라인 객체가 필요합니다.' };
  }
  if (rawSteps.length === 0) {
    return { ok: false, error: '스토리라인에는 최소 1개 이상의 단계(steps)가 필요합니다.' };
  }
  const steps = [];
  for (let i = 0; i < Math.min(rawSteps.length, STORYLINE_MAX_STEPS); i += 1) {
    let step;
    try { step = rawSteps[i]; } catch { continue; }
    if (!step || typeof step !== 'object') continue;
    let targetId = '';
    let zoom = 'micro';
    let targetKind = 'auto';
    let caption = '';
    try {
      targetId = cleanText(step.targetId || step.id || '', 96);
      zoom = STORYLINE_ZOOM_MODES.includes(step.zoom) ? step.zoom : 'micro';
      targetKind = step.targetKind === 'frame' || step.targetKind === 'card' ? step.targetKind : 'auto';
      caption = cleanText(step.caption || step.label || '', 120);
    } catch {
      continue;
    }
    if (!targetId) continue;
    steps.push({
      index: steps.length,
      targetId,
      targetKind,
      zoom,
      level: Object.hasOwn(ZOOM_TO_HIERARCHY_LEVEL, zoom) ? ZOOM_TO_HIERARCHY_LEVEL[zoom] : 'card',
      caption,
    });
  }
  if (steps.length === 0) {
    return { ok: false, error: '유효한 targetId를 가진 스토리라인 단계가 없습니다.' };
  }
  const ts = Number.isFinite(now) ? now : Date.now();
  return {
    ok: true,
    storyline: {
      id: cleanText(rawId || '', 64) || `story-${ts.toString(36)}`,
      title: cleanText(rawTitle || '', 72) || '책상 흐름 보기',
      steps,
      createdAt: Number.isFinite(rawCreatedAt) ? rawCreatedAt : ts,
    },
  };
}

/**
 * Opt-in Storyline playback controller + quiet top-center HUD.
 * Registering a Storyline NEVER moves the camera; only explicit play/step glides.
 */
export function createStorylineController(opts) {
  const {
    document: doc,
    window: win,
    mountHost = null,
    getCamera = () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera = () => {},
    getViewport = () => ({ left: 0, top: 0, width: 1280, height: 810 }),
    resolveTarget = () => null,
    getEntityFrames = () => null,
    onStepChange = null,
    onStateChange = null,
    onBeforePlay = null, // 임시 이름: 발표 단계 이동 직전 기존 카메라 추종 양보 훅
    hasHigherOverlay = null,
    reducedMotion = false,
    stepFeedbackEnabled = false, // EGDESK_DESK_AUTHORING_PLUS: boolean or () => boolean
    onStepFeedback = null, // ({ storyline, step, stepIndex, feedbackText }) => { ok, message?, viewChat? } or a promise of it
    getFeedbackScope = () => '',
    getAuthorCaption = null,
    bindAuthorTitle = null,
  } = opts && typeof opts === 'object' ? opts : {};
  let activeStoryline = null;
  let playing = false;
  let stepIndex = -1;
  let activeHighlightEl = null;
  let hudEl = null;
  let disposed = false;
  let humanListenersBound = false;
  let escapeListenerBound = false;
  let lastHandledEscapeEv = null;
  let stepFeedback = stepFeedbackEnabled;
  let feedbackLine = null;
  let editorOpen = false;
  const feedbackDrafts = new Map(); // Only for this registration. Each step keeps its own unfinished line.
  const inEditor = target => stepFeedbackOn() && (target?.closest?.('#egd-storyline-author-popover, [data-testid="design-tool-storyline"]')
    || (editorOpen && doc?.documentElement?.hasAttribute?.('data-egd-storyline-pick')));
  const autoUnfoldedFrameIds = new Set();
  const autoPinnedOpenFrameIds = new Set();

  const arcPlayer = createSpatialArcPlayer({
    setCamera: (pose) => applyCamera({ pan: pose.pan, zoom: pose.zoom }),
    requestAnimationFrame: win?.requestAnimationFrame ? (fn) => win.requestAnimationFrame(fn) : undefined,
    cancelAnimationFrame: win?.cancelAnimationFrame ? (id) => win.cancelAnimationFrame(id) : undefined,
    now: () => (win?.performance?.now ? win.performance.now() : Date.now()),
  });

  function emitState(reason) {
    if (typeof onStateChange === 'function') {
      try {
        onStateChange({
          reason,
          registered: Boolean(activeStoryline),
          playing,
          stepIndex,
          totalSteps: activeStoryline?.steps?.length || 0,
          storylineId: activeStoryline?.id || null,
        });
      } catch {}
    }
  }

  function setHighlightedTarget(elNode) {
    if (activeHighlightEl && activeHighlightEl !== elNode) {
      activeHighlightEl.classList?.remove?.('egd-storyline-target-active');
      activeHighlightEl.removeAttribute?.('data-storyline-active');
      activeHighlightEl = null;
    }
    if (elNode) {
      elNode.classList?.add?.('egd-storyline-target-active');
      elNode.setAttribute?.('data-storyline-active', 'true');
      activeHighlightEl = elNode;
    }
  }

  function restoreAutoUnfoldedFrames(keepFrameId = null) {
    const frames = typeof getEntityFrames === 'function' ? getEntityFrames() : null;
    if (!frames) {
      autoUnfoldedFrameIds.clear();
      autoPinnedOpenFrameIds.clear();
      return;
    }
    for (const fid of Array.from(autoPinnedOpenFrameIds)) {
      if (keepFrameId && fid === keepFrameId) continue;
      try { frames.togglePinOpen?.(fid, false); } catch {}
      autoPinnedOpenFrameIds.delete(fid);
    }
    for (const fid of Array.from(autoUnfoldedFrameIds)) {
      if (keepFrameId && fid === keepFrameId) continue;
      const frame = frames.getFrame?.(fid);
      const isPinned = Boolean(frame?.pinnedOpen || frames.isPinnedOpen?.(fid));
      if (frame && !frame.collapsed && !isPinned) {
        try { frames.toggleCollapse?.(fid, true, { reason: 'restore' }); } catch {}
      }
      autoUnfoldedFrameIds.delete(fid);
    }
  }

  // An event may come from the window, which is no Node: `contains` throws on it.
  function inFeedbackLine(target) {
    try { return Boolean(target && feedbackLine?.panel?.contains?.(target)); } catch { return false; }
  }

  const onHumanWheel = (ev) => {
    if (!playing || inFeedbackLine(ev?.target) || inEditor(ev?.target)) return;
    stop({ reason: 'human-wheel', keepHud: true });
  };

  const onHumanPointerDown = (ev) => {
    if (!playing) return;
    if (inEditor(ev?.target) || (hudEl && ev?.target && hudEl.contains?.(ev.target))) return;
    // Moving the HUD back onto the reopen button between press and release would swallow its click.
    if (stepFeedbackOn() && ev?.target?.closest?.('#egd-dock > .egd-reopen-chip')) return;
    stop({ reason: 'human-pointer', keepHud: true });
  };

  const FOCUS_HIDE_CLASSES = [
    'egd-card-fullscreen-active',
    'egd-card-focus-active',
    'egd-card-focus-split',
    'egd-initial-browser-focus',
    'egd-card-focus-stage',
  ];

  function isProtectedEscapeNode(node) {
    if (!node) return false;
    try {
      const tag = String(node.localName || node.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
      if (tag === 'browser' || tag === 'iframe' || tag === 'webview') {
        if (typeof node.closest === 'function' && node.closest('#tabbrowser-tabbox, #tabbrowser-tabpanels')) {
          return false;
        }
        return true;
      }
      if (node.isContentEditable) return true;
      if (typeof node.closest === 'function') {
        if (node.closest('#tabbrowser-tabbox, #tabbrowser-tabpanels')) return false;
        if (node.closest('input, textarea, select, [contenteditable], browser, iframe, webview, .xterm')) {
          return true;
        }
      }
      return false;
    } catch {
      return true; // Fail safe: do not hijack Escape from an unreadable node.
    }
  }

  function isHudVisiblyShown() {
    if (!hudEl || hudEl.isConnected === false || hudEl.hidden === true) return false;
    const rootList = doc?.documentElement?.classList;
    if (rootList && typeof rootList.contains === 'function') {
      for (const cls of FOCUS_HIDE_CLASSES) {
        if (rootList.contains(cls)) return false;
      }
    }
    if (typeof win?.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(hudEl);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch {}
    }
    return true;
  }

  function isOverlayActuallyVisible(el) {
    if (!el || el.isConnected === false || el.hidden === true) return false;
    if (typeof win?.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) return false;
      } catch {}
    }
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const r = el.getBoundingClientRect();
        if (r && (r.width <= 0 || r.height <= 0)) return false;
      } catch {}
    }
    return true;
  }

  function hasBlockingOverlay() {
    if (typeof hasHigherOverlay === 'function') {
      try {
        if (hasHigherOverlay()) return true;
      } catch {}
    }
    if (!doc) return false;
    const blockingIds = ['egd-agenda-switcher', 'egd-rail-search-results', 'egd-desk-minimap', 'egd-portable-dialog', 'egd-unified-debug-drawer'];
    for (const id of blockingIds) {
      const el = doc.getElementById?.(id);
      if (isOverlayActuallyVisible(el)) return true;
    }
    if (typeof doc.querySelectorAll === 'function') {
      const modals = doc.querySelectorAll('.egd-board-menu, .egd-browser-menu, .egd-store-panel, .egd-review-dialog, .egd-placement-dialog, .egd-board-agent-ask-dialog');
      for (const modal of modals) {
        if (isOverlayActuallyVisible(modal)) return true;
      }
    }
    return false;
  }

  const safeActiveElement = () => {
    try { return doc?.activeElement || null; } catch { return { isContentEditable: true }; }
  };

  const onHumanKeyDownCapture = (ev) => {
    if (inFeedbackLine(ev?.target)) return; // Escape there closes the line only
    if (disposed || !playing || !ev || ev.repeat || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
    if (ev.key !== 'Escape') return;
    if (isProtectedEscapeNode(ev.target) || isProtectedEscapeNode(safeActiveElement())) return;
    if (hasBlockingOverlay()) return;
    lastHandledEscapeEv = ev;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    stop({ reason: 'escape', keepHud: true });
  };

  const onPausedEscapeBubble = (ev) => {
    if (disposed || playing || !ev || ev === lastHandledEscapeEv) return;
    if (!activeStoryline || hudEl?.isConnected === false) {
      unbindEscapeListener();
      return;
    }
    if (ev.repeat || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
    if (ev.key !== 'Escape') return;
    if (!isHudVisiblyShown()) return;
    if (isProtectedEscapeNode(ev.target) || isProtectedEscapeNode(safeActiveElement())) return;
    if (hasBlockingOverlay()) return;
    lastHandledEscapeEv = ev;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    dismiss();
  };

  function bindEscapeListener() {
    if (disposed || escapeListenerBound || !win?.addEventListener) return;
    escapeListenerBound = true;
    try { win.addEventListener('keydown', onPausedEscapeBubble, false); } catch { escapeListenerBound = false; }
  }

  function unbindEscapeListener() {
    if (!escapeListenerBound) return;
    escapeListenerBound = false;
    try { win?.removeEventListener?.('keydown', onPausedEscapeBubble, false); } catch {}
  }

  function bindHumanInterrupts() {
    bindEscapeListener();
    if (disposed || humanListenersBound || !win?.addEventListener) return;
    humanListenersBound = true;
    try {
      win.addEventListener('wheel', onHumanWheel, { capture: true, passive: true });
      win.addEventListener('pointerdown', onHumanPointerDown, true);
      win.addEventListener('keydown', onHumanKeyDownCapture, true);
    } catch {}
  }

  function unbindHumanInterrupts() {
    if (!humanListenersBound) return;
    humanListenersBound = false;
    try { win?.removeEventListener?.('wheel', onHumanWheel, true); } catch {}
    try { win?.removeEventListener?.('pointerdown', onHumanPointerDown, true); } catch {}
    try { win?.removeEventListener?.('keydown', onHumanKeyDownCapture, true); } catch {}
  }

  function ensureHud() {
    if (!doc) return null;
    if (hudEl && hudEl.isConnected !== false) return hudEl;
    hudEl = doc.createElement('div');
    hudEl.id = 'egd-storyline-hud';
    hudEl.className = 'egd-storyline-hud';
    hudEl.setAttribute('role', 'region');
    hudEl.setAttribute('aria-label', '책상 스토리라인');
    hudEl.setAttribute('data-testid', 'storyline-hud');
    hudEl.hidden = true;
    const host = mountHost || doc.documentElement || doc.body;
    host?.appendChild?.(hudEl);
    return hudEl;
  }

  function stepFeedbackOn() {
    return typeof onStepFeedback === 'function' && (typeof stepFeedback === 'function' ? stepFeedback() : stepFeedback) === true;
  }

  function closeFeedbackLine({ refocus = false, preserve = false } = {}) {
    if (!feedbackLine) return;
    const { panel, toggle, input, index, scope } = feedbackLine;
    if (preserve && input.value) feedbackDrafts.set(index, { scope, text: input.value });
    feedbackLine = null;
    panel.remove();
    toggle.setAttribute('aria-expanded', 'false');
    if (refocus) toggle.focus?.({ preventScroll: true });
  }

  function openFeedbackLine(toggle, makeBtn, restore = false) {
    const index = stepIndex, scope = getFeedbackScope();
    const saved = feedbackDrafts.get(index);
    feedbackDrafts.delete(index);
    const panel = doc.createElement('div');
    panel.className = 'egd-storyline-hud-feedback';
    panel.setAttribute('data-testid', 'storyline-feedback-panel');
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'egd-storyline-hud-feedback-input';
    for (const [name, value] of Object.entries({
      maxlength: STORYLINE_MAX_FEEDBACK_LEN, placeholder: '이 단계에 대해 Agent에게 남길 의견...', 'aria-label': '현재 단계 의견', 'data-testid': 'storyline-feedback-input',
    })) input.setAttribute(name, String(value));
    const status = doc.createElement('span');
    status.className = 'egd-storyline-hud-feedback-status';
    for (const [name, value] of Object.entries({ role: 'status', 'aria-live': 'polite', 'data-testid': 'storyline-feedback-status' })) status.setAttribute(name, value);
    const line = { panel, toggle, input, scope, index };
    if (saved?.scope === scope) input.value = saved.text;
    let viewChat = null;
    const primary = 'egd-storyline-hud-btn-primary';
    const view = makeBtn('채팅 보기', primary, 'storyline-feedback-view-chat', () => {
      if (feedbackLine !== line || !viewChat) return;
      const message = viewChat();
      if (message) status.textContent = message;
      else {
        arcPlayer.cancel();
        closeFeedbackLine();
      }
    });
    const clearStatus = () => {
      status.textContent = '';
      if (viewChat) submitBtn.classList.add(primary);
      viewChat = null;
      view.remove();
    };
    input.addEventListener('input', clearStatus);

    const submit = () => {
      if (submitBtn.disabled || composing || feedbackLine !== line) return;
      clearStatus();
      if (scope !== getFeedbackScope()) {
        status.textContent = '대화 창을 먼저 확인해 주세요. 의견을 쓰던 곳이 바뀌었습니다.';
        return;
      }
      const written = input.value;
      const feedbackText = cleanText(written, STORYLINE_MAX_FEEDBACK_LEN);
      if (!feedbackText) {
        status.textContent = '남길 의견을 입력해 주세요.';
        return;
      }
      const settle = (result) => {
        if (feedbackLine !== line) return; // another step is shown, or the line was closed
        submitBtn.disabled = false;
        if (input.value !== written || composing || scope !== getFeedbackScope()) return;
        const done = result?.ok === true;
        if (done) {
          input.value = '';
          if (typeof result.viewChat === 'function') {
            viewChat = result.viewChat;
            submitBtn.classList.remove(primary);
            footer.appendChild(view);
          }
        }
        status.textContent = result?.message || (done ? '채팅 입력칸에 넣었습니다.' : '의견을 넣지 못했습니다. 다시 시도해 주세요.');
      };
      submitBtn.disabled = true;
      status.textContent = '';
      let result = null;
      try { result = onStepFeedback({ storyline: activeStoryline, step: activeStoryline.steps[stepIndex], stepIndex, feedbackText }); } catch {}
      if (typeof result?.then === 'function') result.then(settle, () => settle(null));
      else settle(result);
    };
    const submitBtn = makeBtn('채팅에 넣기', primary, 'storyline-feedback-submit', submit);
    const cancelBtn = makeBtn('취소', '', 'storyline-feedback-cancel', () => closeFeedbackLine({ refocus: true }));

    let composing = false;
    let composedAt = 0;
    input.addEventListener('compositionstart', () => { composing = true; clearStatus(); });
    input.addEventListener('compositionend', () => { composing = false; composedAt = Date.now(); });
    input.addEventListener('keyup', (ev) => { if (ev.key === 'Enter') composedAt = 0; });
    const onKeyDown = (ev) => {
      ev.stopPropagation?.(); // what is typed here is not a shortcut of the Desk
      if (composing || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
      if (ev.key === 'Escape') {
        ev.preventDefault?.();
        closeFeedbackLine({ refocus: true });
      } else if (ev.key === 'Enter' && ev.currentTarget === input) {
        ev.preventDefault?.();
        if (Date.now() - composedAt < 60) composedAt = 0; // the Enter that ended a letter
        else submit();
      }
    };
    const footer = doc.createElement('div');
    footer.className = 'egd-storyline-hud-feedback-footer';
    footer.appendChild(status);
    for (const node of [input, submitBtn, cancelBtn, view]) node.addEventListener('keydown', onKeyDown);
    for (const node of [input, submitBtn, cancelBtn, footer]) panel.appendChild(node);
    hudEl.appendChild(panel);
    feedbackLine = line;
    toggle.setAttribute('aria-expanded', 'true');
    if (!restore) input.focus?.({ preventScroll: true });
  }

  function setStepFeedbackEnabled(enabled) {
    const before = stepFeedbackOn();
    stepFeedback = enabled === true;
    if (!disposed && activeStoryline && stepFeedbackOn() !== before) renderHud();
  }

  function setEditorOpen(open) {
    editorOpen = open;
    if (hudEl) hudEl.hidden = !activeStoryline || (editorOpen && !playing);
  }

  function captionWords() {
    const current = playing && stepIndex >= 0 ? activeStoryline?.steps[stepIndex] : null;
    if (stepFeedbackOn() && getAuthorCaption) return getAuthorCaption(activeStoryline, current);
    return current?.caption || activeStoryline?.title || '';
  }

  function refreshCaption(caption = hudEl?.querySelector?.('.egd-storyline-hud-caption')) {
    if (!caption || !activeStoryline) return;
    const words = captionWords();
    caption.textContent = words || '제목 가림';
    if (stepFeedbackOn() && bindAuthorTitle) bindAuthorTitle(caption, captionWords);
  }

  function renderHud() {
    const preserve = !!activeStoryline && stepFeedbackOn();
    closeFeedbackLine({ preserve });
    if (!preserve) feedbackDrafts.clear();
    else if (feedbackDrafts.size) {
      const scope = getFeedbackScope();
      for (const [index, saved] of feedbackDrafts) if (saved.scope !== scope) feedbackDrafts.delete(index);
    }
    if (!activeStoryline) {
      if (hudEl) hudEl.hidden = true;
      return;
    }
    if (disposed) return;
    const node = ensureHud();
    if (!node) return;
    node.hidden = editorOpen && !playing;
    node.setAttribute('data-playing', String(playing));
    if (typeof node.replaceChildren === 'function') node.replaceChildren();
    else while (node.firstChild) node.removeChild(node.firstChild);

    const total = activeStoryline.steps.length;

    const badge = doc.createElement('span');
    badge.className = 'egd-storyline-hud-badge';
    badge.textContent = playing ? `${stepIndex + 1} / ${total}` : `${total}단계`;
    node.appendChild(badge);

    const caption = doc.createElement('span');
    caption.className = 'egd-storyline-hud-caption';
    caption.setAttribute('data-testid', 'storyline-hud-caption');
    node.appendChild(caption);
    refreshCaption(caption);

    const makeBtn = (label, cls, testid, onclick) => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = cls ? `egd-storyline-hud-btn ${cls}` : 'egd-storyline-hud-btn';
      btn.textContent = label;
      btn.setAttribute('data-testid', testid);
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation?.();
        onclick();
      });
      return btn;
    };

    if (!playing) {
      node.appendChild(makeBtn('흐름 따라가기 ▶', 'egd-storyline-hud-btn-primary', 'storyline-play', () => start(0)));
    } else {
      if (stepIndex > 0) {
        node.appendChild(makeBtn('이전', '', 'storyline-prev', () => prev()));
      }
      if (stepIndex < total - 1) {
        node.appendChild(makeBtn('다음', 'egd-storyline-hud-btn-primary', 'storyline-next', () => next()));
      } else {
        node.appendChild(makeBtn('완료', 'egd-storyline-hud-btn-primary', 'storyline-finish', () => stop({ reason: 'finish', keepHud: true })));
      }
      node.appendChild(makeBtn('잠시 멈춤', '', 'storyline-stop', () => stop({ reason: 'stop-btn', keepHud: true })));
      if (stepFeedbackOn()) {
        const toggle = makeBtn('의견 남기기', '', 'storyline-feedback-toggle', () => (feedbackLine ? closeFeedbackLine() : openFeedbackLine(toggle, makeBtn)));
        toggle.setAttribute('aria-expanded', 'false');
        node.appendChild(toggle);
        if (feedbackDrafts.has(stepIndex)) openFeedbackLine(toggle, makeBtn, true);
      }
    }
    node.appendChild(makeBtn('닫기', '', 'storyline-dismiss', () => dismiss()));
  }

  function register(rawStoryline) {
    if (disposed) return { ok: false, error: 'disposed' };
    const checked = normalizeStoryline(rawStoryline);
    if (!checked.ok) return checked;
    stop({ reason: 'replace', keepHud: false });
    activeStoryline = checked.storyline;
    playing = false;
    stepIndex = -1;
    renderHud();
    emitState('registered');
    // Strictly opt-in: NEVER moves camera on register!
    return {
      ok: true,
      storyline: activeStoryline,
      cameraMoved: false,
      entryChipLabel: `[${captionWords() || '제목 가림'} · 흐름 따라가기 ▶]`,
    };
  }

  function goToStep(index) {
    if (disposed || !activeStoryline) return false;
    const total = activeStoryline.steps.length;
    if (!Number.isInteger(index) || index < 0 || index >= total) return false;
    const step = activeStoryline.steps[index];
    const frames = typeof getEntityFrames === 'function' ? getEntityFrames() : null;

    // Auto-unfold enclosing or directly targeted Entity Frame if collapsed or Macro-Folded (except explicit macro overview steps).
    let enclosingFrameId = null;
    let newlyUnfoldedId = null;
    let newlyPinnedOpenId = null;
    if (frames) {
      const ownerFrame = step.targetKind === 'frame'
        ? (step.zoom !== 'macro' ? frames.getFrame?.(step.targetId) : null)
        : (frames.getFrameForCard?.(step.targetId)
          || (step.targetKind === 'auto' && step.zoom !== 'macro' ? frames.getFrame?.(step.targetId) : null));
      if (ownerFrame) {
        enclosingFrameId = ownerFrame.id || ownerFrame.frameId;
        if (ownerFrame.collapsed) {
          try {
            // 임시 이름: storyline-auto-unfold (발표 임시 펼침을 수동 펼침 Esc 스택과 구분)
            frames.toggleCollapse?.(enclosingFrameId, false, { reason: 'storyline-auto-unfold' });
            autoUnfoldedFrameIds.add(enclosingFrameId);
            newlyUnfoldedId = enclosingFrameId;
          } catch {}
        } else if (frames.isMacroFolded?.(enclosingFrameId) && !frames.isPinnedOpen?.(enclosingFrameId)) {
          try {
            frames.togglePinOpen?.(enclosingFrameId, true);
            autoPinnedOpenFrameIds.add(enclosingFrameId);
            newlyPinnedOpenId = enclosingFrameId;
          } catch {}
        }
      }
    }

    const rollbackNewlyOpened = () => {
      if (newlyUnfoldedId) {
        try { frames?.toggleCollapse?.(newlyUnfoldedId, true, { reason: 'storyline-auto-unfold' }); } catch {}
        autoUnfoldedFrameIds.delete(newlyUnfoldedId);
      }
      if (newlyPinnedOpenId) {
        try { frames?.togglePinOpen?.(newlyPinnedOpenId, false); } catch {}
        autoPinnedOpenFrameIds.delete(newlyPinnedOpenId);
      }
    };

    let resolved = null;
    try { resolved = resolveTarget(step.targetId, step.targetKind); } catch { resolved = null; }
    const rect = resolved?.rect;
    const validRect = !!rect && [rect.x, rect.y, rect.width, rect.height, rect.x + rect.width, rect.y + rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
    if (!validRect) {
      rollbackNewlyOpened();
      return false;
    }

    let fromCamera = null;
    let rawViewport = null;
    try { fromCamera = getCamera(); } catch { fromCamera = null; }
    try { rawViewport = getViewport(); } catch { rawViewport = null; }
    const viewport = {
      left: Number.isFinite(rawViewport?.left) ? rawViewport.left : 0,
      top: Number.isFinite(rawViewport?.top) ? rawViewport.top : 0,
      width: Number.isFinite(rawViewport?.width) && rawViewport.width > 0 ? rawViewport.width : 1280,
      height: Number.isFinite(rawViewport?.height) && rawViewport.height > 0 ? rawViewport.height : 810,
    };
    const targetBand = Object.hasOwn(SPATIAL_LEVEL_ZOOM_BANDS, step.level)
      ? SPATIAL_LEVEL_ZOOM_BANDS[step.level]
      : SPATIAL_LEVEL_ZOOM_BANDS.card;
    const toCamera = computeRectFramingCamera(rect, viewport, {
      minZoom: Math.min(0.22, targetBand.min),
      maxZoom: Math.max(1.35, targetBand.max),
      padding: 56,
    });
    // Respect requested macro/meso/micro altitude gently while still keeping target readable.
    const rawZoom = Number.isFinite(toCamera?.zoom) ? toCamera.zoom : targetBand.ideal;
    const clampedZoom = Math.max(targetBand.min, Math.min(targetBand.max, Math.min(rawZoom, targetBand.ideal)));
    const centerWorldX = rect.x + rect.width / 2;
    const centerWorldY = rect.y + rect.height / 2;
    const goalPanX = Math.round(viewport.left + viewport.width / 2 - centerWorldX * clampedZoom);
    const goalPanY = Math.round(viewport.top + viewport.height / 2 - centerWorldY * clampedZoom);
    const goalZoom = Math.round(clampedZoom * 1000) / 1000;
    if (![centerWorldX, centerWorldY, goalPanX, goalPanY, goalZoom].every(Number.isFinite) || goalZoom <= 0) {
      rollbackNewlyOpened();
      return false;
    }
    restoreAutoUnfoldedFrames(enclosingFrameId);
    const goalCamera = {
      pan: {
        x: goalPanX,
        y: goalPanY,
      },
      zoom: goalZoom,
    };
    if (typeof onBeforePlay === 'function') {
      try { onBeforePlay({ step, stepIndex: index, totalSteps: total, resolved, goalCamera }); } catch {}
    }

    playing = true;
    stepIndex = index;
    setHighlightedTarget(resolved.element || null);
    bindHumanInterrupts();
    renderHud();

    const isReducedMotion = typeof reducedMotion === 'function' ? Boolean(reducedMotion()) : Boolean(reducedMotion);
    const arc = planSpatialCameraArc({
      fromCamera,
      toCamera: goalCamera,
      viewport,
      reducedMotion: isReducedMotion,
    });
    if (isReducedMotion || !arc || arc.durationMs <= 0) {
      arcPlayer.cancel();
      applyCamera(goalCamera);
    } else {
      arcPlayer.play(arc);
    }

    if (typeof onStepChange === 'function') {
      try { onStepChange({ step, stepIndex, totalSteps: total, resolved, goalCamera }); } catch {}
    }
    emitState('step');
    return true;
  }

  function start(index = 0) {
    if (disposed || !activeStoryline) return false;
    const total = activeStoryline.steps.length;
    const from = Number.isInteger(index) ? Math.max(0, index) : 0;
    for (let i = from; i < total; i += 1) {
      if (goToStep(i)) return true;
    }
    return false;
  }

  function next() {
    if (disposed || !activeStoryline) return false;
    if (!playing) return start(0);
    const total = activeStoryline.steps.length;
    for (let i = stepIndex + 1; i < total; i += 1) {
      if (goToStep(i)) return true;
    }
    stop({ reason: 'target-missing', keepHud: true });
    return false;
  }

  function prev() {
    if (disposed || !activeStoryline || !playing) return false;
    for (let i = stepIndex - 1; i >= 0; i -= 1) {
      if (goToStep(i)) return true;
    }
    return false;
  }

  function stop(stopOpts) {
    const { reason = 'stop', keepHud = true } = stopOpts && typeof stopOpts === 'object' ? stopOpts : {};
    const wasPlaying = playing;
    arcPlayer.cancel();
    setHighlightedTarget(null);
    playing = false;
    stepIndex = -1;
    unbindHumanInterrupts();
    restoreAutoUnfoldedFrames(null);
    if (!keepHud) {
      activeStoryline = null;
      lastHandledEscapeEv = null;
      unbindEscapeListener();
    }
    renderHud();
    if (wasPlaying || !keepHud) emitState(reason);
    return wasPlaying;
  }

  function dismiss() {
    if (disposed) return false;
    stop({ reason: 'dismiss', keepHud: false });
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stop({ reason: 'dispose', keepHud: false });
    lastHandledEscapeEv = null;
    hudEl?.remove?.();
    hudEl = null;
  }

  return {
    register,
    start,
    goToStep,
    next,
    prev,
    stop,
    dismiss,
    isRegistered: () => Boolean(activeStoryline),
    isPlaying: () => playing,
    hasEscapeListener: () => escapeListenerBound, // 임시 이름 (Lane ESCCOMBO)
    getStepIndex: () => stepIndex,
    getStoryline: () => activeStoryline,
    setStepFeedbackEnabled,
    setEditorOpen,
    refreshCaption,
    dispose,
  };
}
