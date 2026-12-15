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

function cleanText(raw, maxLen = 120) {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length <= maxLen ? collapsed : `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Validate and normalize a Storyline choreography payload (`desk_choreograph`).
 */
export function normalizeStoryline(raw, { now = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '스토리라인 객체가 필요합니다.' };
  }
  const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
  if (rawSteps.length === 0) {
    return { ok: false, error: '스토리라인에는 최소 1개 이상의 단계(steps)가 필요합니다.' };
  }
  const steps = [];
  for (let i = 0; i < Math.min(rawSteps.length, STORYLINE_MAX_STEPS); i += 1) {
    const step = rawSteps[i];
    if (!step || typeof step !== 'object') continue;
    const targetId = cleanText(step.targetId || step.id || '', 96);
    if (!targetId) continue;
    const zoom = STORYLINE_ZOOM_MODES.includes(step.zoom) ? step.zoom : 'micro';
    const targetKind = step.targetKind === 'frame' || step.targetKind === 'card' ? step.targetKind : 'auto';
    const caption = cleanText(step.caption || step.label || '', 120);
    steps.push({
      index: steps.length,
      targetId,
      targetKind,
      zoom,
      level: ZOOM_TO_HIERARCHY_LEVEL[zoom] || 'card',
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
      id: cleanText(raw.id || '', 64) || `story-${ts.toString(36)}`,
      title: cleanText(raw.title || '', 72) || '책상 흐름 보기',
      steps,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : ts,
    },
  };
}

/**
 * Opt-in Storyline playback controller + quiet top-center HUD.
 * Registering a Storyline NEVER moves the camera; only explicit play/step glides.
 */
export function createStorylineController({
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
  hasHigherOverlay = null,
  reducedMotion = false,
} = {}) {
  let activeStoryline = null;
  let playing = false;
  let stepIndex = -1;
  let activeHighlightEl = null;
  let hudEl = null;
  let disposed = false;
  let humanListenersBound = false;
  let escapeListenerBound = false;
  let lastHandledEscapeEv = null;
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
        try { frames.toggleCollapse?.(fid, true); } catch {}
      }
      autoUnfoldedFrameIds.delete(fid);
    }
  }

  const onHumanWheel = () => {
    if (!playing) return;
    stop({ reason: 'human-wheel', keepHud: true });
  };

  const onHumanPointerDown = (ev) => {
    if (!playing) return;
    if (hudEl && ev?.target && hudEl.contains?.(ev.target)) return;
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

  const onHumanKeyDownCapture = (ev) => {
    if (!playing || !ev || ev.repeat || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
    if (ev.key !== 'Escape') return;
    if (isProtectedEscapeNode(ev.target) || isProtectedEscapeNode(doc?.activeElement)) return;
    if (hasBlockingOverlay()) return;
    lastHandledEscapeEv = ev;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    stop({ reason: 'escape', keepHud: true });
  };

  const onPausedEscapeBubble = (ev) => {
    if (playing || !ev || ev === lastHandledEscapeEv) return;
    if (!activeStoryline || hudEl?.isConnected === false) {
      unbindEscapeListener();
      return;
    }
    if (ev.repeat || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
    if (ev.key !== 'Escape') return;
    if (!isHudVisiblyShown()) return;
    if (isProtectedEscapeNode(ev.target) || isProtectedEscapeNode(doc?.activeElement)) return;
    if (hasBlockingOverlay()) return;
    lastHandledEscapeEv = ev;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    dismiss();
  };

  function bindEscapeListener() {
    if (escapeListenerBound || !win?.addEventListener) return;
    escapeListenerBound = true;
    win.addEventListener('keydown', onPausedEscapeBubble, false);
  }

  function unbindEscapeListener() {
    if (!escapeListenerBound || !win?.removeEventListener) return;
    escapeListenerBound = false;
    win.removeEventListener('keydown', onPausedEscapeBubble, false);
  }

  function bindHumanInterrupts() {
    bindEscapeListener();
    if (humanListenersBound || !win?.addEventListener) return;
    humanListenersBound = true;
    win.addEventListener('wheel', onHumanWheel, { capture: true, passive: true });
    win.addEventListener('pointerdown', onHumanPointerDown, true);
    win.addEventListener('keydown', onHumanKeyDownCapture, true);
  }

  function unbindHumanInterrupts() {
    if (!humanListenersBound || !win?.removeEventListener) return;
    humanListenersBound = false;
    win.removeEventListener('wheel', onHumanWheel, true);
    win.removeEventListener('pointerdown', onHumanPointerDown, true);
    win.removeEventListener('keydown', onHumanKeyDownCapture, true);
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

  function renderHud() {
    const node = ensureHud();
    if (!node) return;
    if (!activeStoryline) {
      node.hidden = true;
      return;
    }
    node.hidden = false;
    node.setAttribute('data-playing', String(playing));
    if (typeof node.replaceChildren === 'function') node.replaceChildren();
    else while (node.firstChild) node.removeChild(node.firstChild);

    const total = activeStoryline.steps.length;
    const current = playing && stepIndex >= 0 ? activeStoryline.steps[stepIndex] : null;

    const badge = doc.createElement('span');
    badge.className = 'egd-storyline-hud-badge';
    badge.textContent = playing ? `${stepIndex + 1} / ${total}` : `${total}단계`;
    node.appendChild(badge);

    const caption = doc.createElement('span');
    caption.className = 'egd-storyline-hud-caption';
    caption.setAttribute('data-testid', 'storyline-hud-caption');
    caption.textContent = current
      ? (current.caption || activeStoryline.title)
      : activeStoryline.title;
    node.appendChild(caption);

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
      entryChipLabel: `[${activeStoryline.title} · 흐름 따라가기 ▶]`,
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
            frames.toggleCollapse?.(enclosingFrameId, false);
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

    const resolved = resolveTarget(step.targetId, step.targetKind);
    const rect = resolved?.rect;
    const validRect = !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
    if (!validRect) {
      if (newlyUnfoldedId) {
        try { frames?.toggleCollapse?.(newlyUnfoldedId, true); } catch {}
        autoUnfoldedFrameIds.delete(newlyUnfoldedId);
      }
      if (newlyPinnedOpenId) {
        try { frames?.togglePinOpen?.(newlyPinnedOpenId, false); } catch {}
        autoPinnedOpenFrameIds.delete(newlyPinnedOpenId);
      }
      return false;
    }
    restoreAutoUnfoldedFrames(enclosingFrameId);

    const fromCamera = getCamera();
    const rawViewport = getViewport();
    const viewport = {
      left: Number.isFinite(rawViewport?.left) ? rawViewport.left : 0,
      top: Number.isFinite(rawViewport?.top) ? rawViewport.top : 0,
      width: Number.isFinite(rawViewport?.width) && rawViewport.width > 0 ? rawViewport.width : 1280,
      height: Number.isFinite(rawViewport?.height) && rawViewport.height > 0 ? rawViewport.height : 810,
    };
    const targetBand = SPATIAL_LEVEL_ZOOM_BANDS[step.level] || SPATIAL_LEVEL_ZOOM_BANDS.card;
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
    const goalCamera = {
      pan: {
        x: Math.round(viewport.left + viewport.width / 2 - centerWorldX * clampedZoom),
        y: Math.round(viewport.top + viewport.height / 2 - centerWorldY * clampedZoom),
      },
      zoom: Math.round(clampedZoom * 1000) / 1000,
    };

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
    if (!activeStoryline) return false;
    const total = activeStoryline.steps.length;
    const from = Number.isInteger(index) ? Math.max(0, index) : 0;
    for (let i = from; i < total; i += 1) {
      if (goToStep(i)) return true;
    }
    return false;
  }

  function next() {
    if (!activeStoryline) return false;
    if (!playing) return start(0);
    const total = activeStoryline.steps.length;
    for (let i = stepIndex + 1; i < total; i += 1) {
      if (goToStep(i)) return true;
    }
    stop({ reason: 'target-missing', keepHud: true });
    return false;
  }

  function prev() {
    if (!activeStoryline || !playing) return false;
    for (let i = stepIndex - 1; i >= 0; i -= 1) {
      if (goToStep(i)) return true;
    }
    return false;
  }

  function stop({ reason = 'stop', keepHud = true } = {}) {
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
    dispose,
  };
}
