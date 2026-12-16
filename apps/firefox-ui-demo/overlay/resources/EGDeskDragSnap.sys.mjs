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
  focus: '전체 화면',
  sideDock: '사이드 고정',
  sideDockLeft: '왼쪽 고정',
  sideDockRight: '오른쪽 고정',
  sideDockStack: '스택에 추가',
});

function finiteNumber(value, fallback) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'symbol') return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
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

function buildFocusResult({ viewportWidth, viewportHeight, side, dockWidth, sideDockOpen, insetPx, topInsetPx = insetPx }) {
  const reserved = sideDockOpen ? dockWidth : 0;
  const availableWidth = Math.max(80, viewportWidth - reserved);
  const width = Math.max(80, Math.round(availableWidth - insetPx * 2));
  const left = Math.round((sideDockOpen && side === 'left' ? reserved : 0) + insetPx);
  const top = Math.round(topInsetPx);
  const height = Math.max(80, Math.round(viewportHeight - top - insetPx));
  return {
    zone: 'focus',
    side: null,
    label: DRAG_SNAP_LABELS.focus,
    previewRect: { left, top, width, height },
    sideDockReservedPx: reserved,
  };
}

function buildSideDockResult({ viewportWidth, viewportHeight, side, dockWidth, sideDockOpen = false, insetPx, topInsetPx = insetPx }) {
  const width = Math.max(80, Math.round(Math.min(dockWidth, viewportWidth - insetPx * 2)));
  const left = side === 'left'
    ? Math.round(insetPx)
    : Math.max(Math.round(insetPx), Math.round(viewportWidth - width - insetPx));
  const top = Math.round(topInsetPx);
  const height = Math.max(80, Math.round(viewportHeight - top - insetPx));
  const label = sideDockOpen
    ? DRAG_SNAP_LABELS.sideDockStack
    : (side === 'left' ? DRAG_SNAP_LABELS.sideDockLeft : DRAG_SNAP_LABELS.sideDockRight);
  return {
    zone: 'side-dock',
    side,
    label,
    previewRect: { left, top, width, height },
    sideDockReservedPx: 0,
  };
}

/**
 * Resolves the active OS-style Drag-to-Snap zone ('focus' or 'side-dock') with
 * hysteresis so hovering near the threshold never flickers, and cancels
 * physically (1 gesture = 1 action) as soon as the pointer pulls back past
 * the hysteresis margin before dropping.
 */
const BIDI_AND_CONTROL_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;

function sanitizeLabelText(value) {
  if (value === null || value === undefined || typeof value === 'symbol') return '';
  let raw;
  try { raw = String(value); } catch { return ''; }
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = raw.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += raw[i] + raw[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += raw[i];
  }
  return out.replace(BIDI_AND_CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
}

export function resolveDragSnapZone(opts = {}) {
  const {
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
    topInsetPx = null,
  } = opts && typeof opts === 'object' ? opts : {};
  if (altKey === true) return null;

  const x = finiteNumber(clientX, NaN);
  const y = finiteNumber(clientY, NaN);
  const vw = finiteNumber(viewportWidth, NaN);
  const vh = finiteNumber(viewportHeight, NaN);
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
  const rawTopInset = topInsetPx === null || topInsetPx === undefined
    ? safeInset
    : finiteNumber(topInsetPx, safeInset);
  const safeTopInset = Math.max(safeInset, Math.min(rawTopInset, Math.max(safeInset, vh - 80 - safeInset)));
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
      topInsetPx: safeTopInset,
    });
  }
  if (resolvedZone === 'side-dock') {
    return buildSideDockResult({
      viewportWidth: vw,
      viewportHeight: vh,
      side,
      dockWidth,
      sideDockOpen: dockOpen,
      insetPx: safeInset,
      topInsetPx: safeTopInset,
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
 * Renders an unmistakable translucent preview rect with a crisp single-label
 * Korean pill and honors prefers-reduced-motion.
 */
export function createDragSnapPreview(doc, options = {}) {
  const safeOptions = options && typeof options === 'object' ? options : {};
  let root = null;
  let rectEl = null;
  let pillEl = null;
  let pillLabelEl = null;
  let visible = false;
  let current = null;
  let destroyed = false;

  const ensureNodes = () => {
    if (destroyed) return null;
    try {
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
        const staleHint = pillEl?.querySelector?.('.egd-drag-snap-preview-hint') || null;
        if (staleHint) {
          if (typeof staleHint.remove === 'function') staleHint.remove();
          else staleHint.parentNode?.removeChild?.(staleHint);
        }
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

      const mountRoot = safeOptions.mountRoot || doc.body || doc.documentElement;
      if (mountRoot && root.parentNode !== mountRoot && typeof mountRoot.appendChild === 'function') {
        mountRoot.appendChild(root);
      }
      return root;
    } catch {
      return null;
    }
  };

  const hide = () => {
    visible = false;
    current = null;
    if (!root) return false;
    try {
      root.classList?.remove?.('egd-drag-snap-preview-visible');
      root.hidden = true;
      root.setAttribute?.('aria-hidden', 'true');
      root.removeAttribute?.('data-zone');
      root.removeAttribute?.('data-side');
    } catch {}
    return false;
  };

  const show = snapResult => {
    if (destroyed) return false;
    let previewRect;
    let zone;
    let side;
    let label;
    try {
      if (!snapResult || typeof snapResult !== 'object' || !snapResult.previewRect) {
        return hide();
      }
      previewRect = snapResult.previewRect;
      zone = snapResult.zone;
      side = snapResult.side;
      label = snapResult.label;
    } catch {
      return hide();
    }
    let left, top, width, height;
    try {
      ({ left, top, width, height } = previewRect);
    } catch {
      return hide();
    }
    if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height)) {
      return hide();
    }
    const host = ensureNodes();
    if (!host || !rectEl || !pillEl) return false;

    try {
      const reduced = prefersReducedMotion(doc, safeOptions.reducedMotion);
      host.setAttribute?.('data-reduced-motion', reduced ? 'true' : 'false');
      host.setAttribute?.('data-zone', sanitizeLabelText(zone));
      if (side) {
        host.setAttribute?.('data-side', sanitizeLabelText(side));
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

      const labelText = sanitizeLabelText(label);
      if (pillLabelEl) pillLabelEl.textContent = labelText;
      host.hidden = false;
      host.setAttribute?.('aria-hidden', 'false');
      host.classList?.add?.('egd-drag-snap-preview-visible');
      visible = true;
      current = snapResult;
      return true;
    } catch {
      return hide();
    }
  };

  const destroy = () => {
    destroyed = true;
    hide();
    try {
      if (root && typeof root.remove === 'function') {
        root.remove();
      } else if (root?.parentNode && typeof root.parentNode.removeChild === 'function') {
        root.parentNode.removeChild(root);
      }
    } catch {}
    root = null;
    rectEl = null;
    pillEl = null;
    pillLabelEl = null;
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
