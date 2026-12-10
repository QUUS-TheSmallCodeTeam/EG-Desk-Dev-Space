// EGDeskDragSnap: pure hit-zone + hysteresis physics and lightweight translucent
// preview overlay controller for OS-style Drag-to-Snap (Focus Mode & Side-Dock).
// Pure ES module: cross-realm safe (no built-in instanceof checks, no DOM globals
// required for pure math helpers).

export const DRAG_SNAP_TOP_THRESHOLD_PX = 28;
export const DRAG_SNAP_SIDE_THRESHOLD_PX = 32;
export const DRAG_SNAP_HYSTERESIS_PX = 18;
export const DRAG_SNAP_PREVIEW_INSET_PX = 10;
export const DRAG_SNAP_PREVIEW_ID = 'egd-drag-snap-preview';
export const DRAG_SNAP_DEFAULT_SIDE_DOCK_WIDTH = 420;
export const DRAG_SNAP_MIN_SIDE_DOCK_WIDTH = 320;
export const DRAG_SNAP_MAX_SIDE_DOCK_WIDTH = 640;

export const DRAG_SNAP_LABELS = Object.freeze({
  focus: '놓으면 전체 집중 보기',
  sideDock: '놓으면 사이드 공간에 고정',
  sideDockLeft: '놓으면 왼쪽 사이드 공간에 고정',
  sideDockRight: '놓으면 오른쪽 사이드 공간에 고정',
  cancelHint: 'Option 또는 ESC로 취소',
});

function finiteNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampSideDockPreviewWidth(rawWidth, viewportWidth) {
  const maxByViewport = Math.max(
    DRAG_SNAP_MIN_SIDE_DOCK_WIDTH,
    Math.min(Math.floor(viewportWidth * 0.5), Math.floor(viewportWidth - 320)),
  );
  const maxWidth = Math.min(DRAG_SNAP_MAX_SIDE_DOCK_WIDTH, maxByViewport);
  const base = finiteNumber(rawWidth, DRAG_SNAP_DEFAULT_SIDE_DOCK_WIDTH);
  const clamped = Math.round(Math.max(DRAG_SNAP_MIN_SIDE_DOCK_WIDTH, Math.min(maxWidth, base)));
  return Math.max(80, Math.min(clamped, Math.floor(viewportWidth * 0.8)));
}

function buildFocusResult({ viewportWidth, viewportHeight, side, dockWidth, sideDockOpen, insetPx }) {
  const reserved = sideDockOpen ? dockWidth : 0;
  const availableWidth = Math.max(80, viewportWidth - reserved);
  const width = Math.max(80, Math.round(availableWidth - insetPx * 2));
  const left = Math.round((sideDockOpen && side === 'left' ? reserved : 0) + insetPx);
  const top = Math.round(insetPx);
  const height = Math.max(80, Math.round(viewportHeight - insetPx * 2));
  return {
    zone: 'focus',
    side: null,
    label: DRAG_SNAP_LABELS.focus,
    cancelHint: DRAG_SNAP_LABELS.cancelHint,
    previewRect: { left, top, width, height },
    sideDockReservedPx: reserved,
  };
}

function buildSideDockResult({ viewportWidth, viewportHeight, side, dockWidth, insetPx }) {
  const width = Math.max(80, Math.round(Math.min(dockWidth, viewportWidth - insetPx * 2)));
  const left = side === 'left'
    ? Math.round(insetPx)
    : Math.max(Math.round(insetPx), Math.round(viewportWidth - width - insetPx));
  const top = Math.round(insetPx);
  const height = Math.max(80, Math.round(viewportHeight - insetPx * 2));
  return {
    zone: 'side-dock',
    side,
    label: side === 'left' ? DRAG_SNAP_LABELS.sideDockLeft : DRAG_SNAP_LABELS.sideDockRight,
    cancelHint: DRAG_SNAP_LABELS.cancelHint,
    previewRect: { left, top, width, height },
    sideDockReservedPx: 0,
  };
}

/**
 * Resolves the active OS-style Drag-to-Snap zone ('focus' or 'side-dock') with
 * hysteresis so hovering near the threshold never flickers, and cleanly cancels
 * when Alt is held or the pointer moves back past the hysteresis margin.
 */
export function resolveDragSnapZone({
  clientX,
  clientY,
  viewportWidth,
  viewportHeight,
  sideDockSide = 'right',
  sideDockWidth = DRAG_SNAP_DEFAULT_SIDE_DOCK_WIDTH,
  sideDockOpen = false,
  altKey = false,
  cardEligibleForFocus = true,
  cardEligibleForSideDock = true,
  activeZone = null,
  topThresholdPx = DRAG_SNAP_TOP_THRESHOLD_PX,
  sideThresholdPx = DRAG_SNAP_SIDE_THRESHOLD_PX,
  hysteresisPx = DRAG_SNAP_HYSTERESIS_PX,
  insetPx = DRAG_SNAP_PREVIEW_INSET_PX,
} = {}) {
  if (altKey === true) return null;

  const x = Number(clientX);
  const y = Number(clientY);
  const vw = Number(viewportWidth);
  const vh = Number(viewportHeight);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(vw) || !Number.isFinite(vh)) {
    return null;
  }
  if (vw <= 0 || vh <= 0) return null;

  const focusAllowed = cardEligibleForFocus !== false;
  const sideAllowed = cardEligibleForSideDock !== false;
  if (!focusAllowed && !sideAllowed) return null;

  const side = sideDockSide === 'left' ? 'left' : 'right';
  const topThreshold = Math.max(0, finiteNumber(topThresholdPx, DRAG_SNAP_TOP_THRESHOLD_PX));
  const sideThreshold = Math.max(0, finiteNumber(sideThresholdPx, DRAG_SNAP_SIDE_THRESHOLD_PX));
  const hysteresis = Math.max(0, finiteNumber(hysteresisPx, DRAG_SNAP_HYSTERESIS_PX));
  const safeInset = Math.max(
    0,
    Math.min(finiteNumber(insetPx, DRAG_SNAP_PREVIEW_INSET_PX), Math.floor(Math.min(vw, vh) / 4)),
  );
  const dockWidth = clampSideDockPreviewWidth(sideDockWidth, vw);
  const dockOpen = sideDockOpen === true;
  const currentZone = activeZone === 'focus' || activeZone === 'side-dock'
    ? activeZone
    : (activeZone && typeof activeZone === 'object' && (activeZone.zone === 'focus' || activeZone.zone === 'side-dock')
      ? activeZone.zone
      : null);

  const inTopEntry = focusAllowed && y <= topThreshold;
  const inSideEntry = sideAllowed && (
    side === 'left' ? x <= sideThreshold : x >= vw - sideThreshold
  );

  let resolvedZone = null;

  if (inTopEntry && inSideEntry) {
    if (currentZone === 'focus' || currentZone === 'side-dock') {
      resolvedZone = currentZone;
    } else {
      const topDist = Math.max(0, y);
      const sideDist = side === 'left' ? Math.max(0, x) : Math.max(0, vw - x);
      resolvedZone = sideDist < topDist ? 'side-dock' : 'focus';
    }
  } else if (inTopEntry) {
    resolvedZone = 'focus';
  } else if (inSideEntry) {
    resolvedZone = 'side-dock';
  } else if (currentZone === 'focus' && focusAllowed && y <= topThreshold + hysteresis) {
    resolvedZone = 'focus';
  } else if (currentZone === 'side-dock' && sideAllowed) {
    const insideSideHysteresis = side === 'left'
      ? x <= sideThreshold + hysteresis
      : x >= vw - (sideThreshold + hysteresis);
    if (insideSideHysteresis) resolvedZone = 'side-dock';
  }

  if (resolvedZone === 'focus') {
    return buildFocusResult({
      viewportWidth: vw,
      viewportHeight: vh,
      side,
      dockWidth,
      sideDockOpen: dockOpen,
      insetPx: safeInset,
    });
  }
  if (resolvedZone === 'side-dock') {
    return buildSideDockResult({
      viewportWidth: vw,
      viewportHeight: vh,
      side,
      dockWidth,
      insetPx: safeInset,
    });
  }
  return null;
}

function prefersReducedMotion(doc, override) {
  if (typeof override === 'boolean') return override;
  try {
    return doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

/**
 * Lightweight DOM preview overlay controller managing `#egd-drag-snap-preview`.
 * Renders a frosted translucent preview rect with a centered Korean pill hint
 * and honors prefers-reduced-motion.
 */
export function createDragSnapPreview(doc, options = {}) {
  let root = null;
  let rectEl = null;
  let pillEl = null;
  let pillLabelEl = null;
  let pillHintEl = null;
  let visible = false;
  let current = null;

  const ensureNodes = () => {
    if (root && root.isConnected !== false) return root;
    if (!doc || typeof doc.createElement !== 'function') return null;

    const existing = typeof doc.getElementById === 'function'
      ? doc.getElementById(DRAG_SNAP_PREVIEW_ID)
      : null;

    if (existing) {
      root = existing;
      rectEl = existing.querySelector?.('.egd-drag-snap-preview-rect') || null;
      pillEl = existing.querySelector?.('.egd-drag-snap-preview-pill') || null;
      pillLabelEl = pillEl?.querySelector?.('.egd-drag-snap-preview-label') || null;
      pillHintEl = pillEl?.querySelector?.('.egd-drag-snap-preview-hint') || null;
    } else {
      root = doc.createElement('div');
      root.id = DRAG_SNAP_PREVIEW_ID;
      root.className = 'egd-drag-snap-preview';
      root.setAttribute('role', 'status');
      root.setAttribute('aria-live', 'polite');
      root.setAttribute('aria-hidden', 'true');
      root.hidden = true;
    }

    if (!rectEl) {
      rectEl = doc.createElement('div');
      rectEl.className = 'egd-drag-snap-preview-rect';
      root.appendChild(rectEl);
    }
    if (!pillEl) {
      pillEl = doc.createElement('span');
      pillEl.className = 'egd-drag-snap-preview-pill';
      rectEl.appendChild(pillEl);
    }
    if (!pillLabelEl) {
      pillLabelEl = doc.createElement('span');
      pillLabelEl.className = 'egd-drag-snap-preview-label';
      pillEl.appendChild(pillLabelEl);
    }
    if (!pillHintEl) {
      pillHintEl = doc.createElement('span');
      pillHintEl.className = 'egd-drag-snap-preview-hint';
      pillEl.appendChild(pillHintEl);
    }

    const mountRoot = options.mountRoot || doc.body || doc.documentElement;
    if (mountRoot && root.parentNode !== mountRoot && typeof mountRoot.appendChild === 'function') {
      mountRoot.appendChild(root);
    }
    return root;
  };

  const hide = () => {
    visible = false;
    current = null;
    if (!root) return false;
    root.classList?.remove?.('egd-drag-snap-preview-visible');
    root.hidden = true;
    root.setAttribute?.('aria-hidden', 'true');
    root.removeAttribute?.('data-zone');
    root.removeAttribute?.('data-side');
    return false;
  };

  const show = snapResult => {
    if (!snapResult || typeof snapResult !== 'object' || !snapResult.previewRect) {
      return hide();
    }
    const { left, top, width, height } = snapResult.previewRect;
    if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height)) {
      return hide();
    }
    const host = ensureNodes();
    if (!host || !rectEl || !pillEl) return false;

    const reduced = prefersReducedMotion(doc, options.reducedMotion);
    host.setAttribute?.('data-reduced-motion', reduced ? 'true' : 'false');
    host.setAttribute?.('data-zone', String(snapResult.zone || ''));
    if (snapResult.side) {
      host.setAttribute?.('data-side', String(snapResult.side));
    } else {
      host.removeAttribute?.('data-side');
    }

    if (rectEl.style) {
      rectEl.style.left = `${Math.round(left)}px`;
      rectEl.style.top = `${Math.round(top)}px`;
      rectEl.style.width = `${Math.max(0, Math.round(width))}px`;
      rectEl.style.height = `${Math.max(0, Math.round(height))}px`;
      rectEl.style.transition = reduced ? 'none' : '';
    }

    const labelText = String(snapResult.label || '');
    const hintText = String(snapResult.cancelHint ?? DRAG_SNAP_LABELS.cancelHint ?? '');
    if (pillLabelEl) pillLabelEl.textContent = labelText;
    if (pillHintEl) {
      pillHintEl.textContent = hintText;
      pillHintEl.hidden = !hintText;
    }
    host.hidden = false;
    host.setAttribute?.('aria-hidden', 'false');
    host.classList?.add?.('egd-drag-snap-preview-visible');
    visible = true;
    current = snapResult;
    return true;
  };

  const destroy = () => {
    hide();
    if (root && typeof root.remove === 'function') {
      root.remove();
    } else if (root?.parentNode && typeof root.parentNode.removeChild === 'function') {
      root.parentNode.removeChild(root);
    }
    root = null;
    rectEl = null;
    pillEl = null;
    pillLabelEl = null;
    pillHintEl = null;
  };

  return {
    show,
    hide,
    destroy,
    isVisible: () => visible,
    getCurrent: () => current,
    get element() {
      return root;
    },
  };
}
