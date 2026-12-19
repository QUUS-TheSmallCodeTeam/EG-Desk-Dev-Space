// EGDeskScreenLabels.sys.mjs (임시 이름: Lane P1F-c, Board name tag / connector label / focus-view resource gadget)
//
// Layer rule (docs/VIEWPORT_LAYOUT_INTERACTION_MODEL.md, "층 1 캔버스 / 층 2 카드 크롬 / 층 3 데스크 HUD"):
// a label that only names something keeps one screen size at every zoom and only follows the screen position of
// the thing it names. This module holds the pure numbers for that and the one piece of script it needs
// (the resource gadget in Focus view). It is used only while the card chrome layer is on
// (root attribute data-egd-card-chrome-layer="1" together with the root class egd-design-virtual);
// with the layer off nothing here is read and the base behaviour stays.
//
// Gecko ChromeUtils.importESModule + Node.js ESM dual-compatible.

// 임시 이름: root attribute written by EGDeskCardChromeLayer, root class written by the look, host id of the gadget HUD.
export const SCREEN_LABELS_CHROME_ATTR = 'data-egd-card-chrome-layer';
export const SCREEN_LABELS_LOOK_CLASS = 'egd-design-virtual';
export const SCREEN_LABELS_WORLD_FIXED_ATTR = 'data-egd-world-fixed-canvas';
export const SCREEN_LABELS_GADGET_HOST_ID = 'egd-resource-gadget-hud';
export const SCREEN_LABELS_GADGET_SLOT_CLASS = 'egd-resource-gadget-slot';

const FALLBACK_GADGET_SIZE = Object.freeze({ width: 120, height: 30 });

export function screenLabelsActive(root) {
  if (!root) return false;
  try {
    const worldFixed = typeof root.getAttribute === 'function' ? root.getAttribute(SCREEN_LABELS_WORLD_FIXED_ATTR) : null;
    if (worldFixed === '1' || worldFixed === 'true') return false;
    const attr = typeof root.getAttribute === 'function' ? root.getAttribute(SCREEN_LABELS_CHROME_ATTR) : null;
    const look = Boolean(root.classList?.contains?.(SCREEN_LABELS_LOOK_CLASS));
    return Boolean(attr) && attr !== '0' && attr !== 'false' && look;
  } catch {
    return false;
  }
}

// Board name tag: always the "far" mode of the base (name above the region edge, counter-scaled), no 0.8 threshold.
// The base's own scale is 1 for zoom >= 0.8; here it is 1 / zoom at every zoom, so the tag measures the same on screen.
export function fixedBoardLabelScale(zoom) {
  if (!Number.isFinite(zoom) || zoom <= 0) return { far: false, scale: 1 };
  const scale = 1 / zoom;
  if (!Number.isFinite(scale)) return { far: false, scale: 1 };
  return { far: true, scale };
}

// Size in canvas (world) px that holds a screen-size box at this zoom.
export function screenSizeInWorld(size, zoom) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const width = Number.isFinite(size?.width) && size.width > 0 ? size.width : FALLBACK_GADGET_SIZE.width;
  const height = Number.isFinite(size?.height) && size.height > 0 ? size.height : FALLBACK_GADGET_SIZE.height;
  const w = Math.round(width / z * 100) / 100;
  const h = Math.round(height / z * 100) / 100;
  return {
    width: Number.isFinite(w) && w > 0 ? w : FALLBACK_GADGET_SIZE.width,
    height: Number.isFinite(h) && h > 0 ? h : FALLBACK_GADGET_SIZE.height,
  };
}

// Screen position of a card-bound label from the screen rect of the slot it names.
export function hudPositionForSlot(slotRect) {
  if (!slotRect || typeof slotRect !== 'object') return null;
  let left, top;
  try { ({ left, top } = slotRect); } catch { return null; }
  if (![left, top].every(Number.isFinite)) return null;
  const rl = Math.round(left * 100) / 100;
  const rt = Math.round(top * 100) / 100;
  if (!Number.isFinite(rl) || !Number.isFinite(rt)) return null;
  return { left: rl, top: rt };
}

// The slot copies the states the gadget's visibility rules read, so the base CSS decides show/hide for it as it did for the gadget itself.
const MIRRORED_ATTRS = Object.freeze([
  'data-egd-resource-alert', 'data-egd-resource-severity', 'data-egd-resource-alert-label',
  'data-egd-focus-quiet-hidden', 'data-egd-attention', 'data-state',
]);

// 임시 이름 (Lane LOOKOFF2FIX): Gecko .sys.mjs 공유 전역에는 MutationObserver 가 없으므로 창(win / doc.defaultView / doc.ownerGlobal)에서 먼저 찾는다.
function resolveMutationObserverCtor(doc, win = null) {
  if (typeof win?.MutationObserver === 'function') return win.MutationObserver;
  if (typeof doc?.defaultView?.MutationObserver === 'function') return doc.defaultView.MutationObserver;
  if (typeof doc?.ownerGlobal?.MutationObserver === 'function') return doc.ownerGlobal.MutationObserver;
  if (typeof globalThis.MutationObserver === 'function') return globalThis.MutationObserver;
  return null;
}

export function watchChromeLayerAttr(doc, onChange, MutationObserverCtor = resolveMutationObserverCtor(doc)) {
  const root = doc?.documentElement;
  if (!root || typeof MutationObserverCtor !== 'function' || typeof onChange !== 'function') return () => {};
  const observer = new MutationObserverCtor(() => { try { onChange(); } catch {} });
  try { observer.observe(root, { attributes: true, attributeFilter: [SCREEN_LABELS_CHROME_ATTR] }); } catch { return () => {}; }
  return () => { try { observer.disconnect(); } catch {} };
}

/**
 * Focus view: the resource gadget stays a Desk HUD node (never inside the transformed canvas, no zoom correction).
 * An empty slot inside the Browser toolbar keeps the gadget's place; the gadget follows the slot's screen rect.
 */
export function createResourceGadgetHud(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.document;
  const win = safeOpts.window ?? null;
  const getLayer = typeof safeOpts.getLayer === 'function' ? safeOpts.getLayer : () => null;
  const getZoom = typeof safeOpts.getZoom === 'function' ? safeOpts.getZoom : () => 1;
  const getHostParent = typeof safeOpts.getHostParent === 'function' ? safeOpts.getHostParent : () => null;
  const MutationObserverCtor = safeOpts.MutationObserverCtor !== undefined
    ? safeOpts.MutationObserverCtor
    : resolveMutationObserverCtor(doc, win);
  let host = null;
  let slot = null;
  let gadget = null;
  let rafId = 0;
  let observer = null;
  let observedLayer = null;
  let resizeListening = false;
  let destroyed = false;
  let lastSize = null;
  const styleCache = {}; // 임시 이름: Lane PERF dirty-check cache to avoid redundant forced reflows

  const ensureHost = () => {
    if (destroyed || !doc || typeof doc.createElement !== 'function') return null;
    if (host && host.isConnected !== false) return host;
    const parent = getHostParent() || doc.documentElement;
    if (!parent || typeof parent.appendChild !== 'function') return null;
    host = doc.createElement('div');
    host.id = SCREEN_LABELS_GADGET_HOST_ID;
    host.setAttribute('data-testid', 'resource-gadget-hud');
    host.hidden = true;
    parent.appendChild(host);
    return host;
  };

  const removeSlot = () => {
    try { slot?.remove(); } catch {}
    slot = null;
  };

  const place = () => {
    rafId = 0;
    if (destroyed || !host || !slot || !gadget || slot.isConnected === false || gadget.isConnected === false) {
      if (slot || gadget) release();
      return;
    }
    let zoom = 1;
    try {
      const z = Number(getZoom());
      if (Number.isFinite(z) && z > 0) zoom = z;
    } catch { zoom = 1; }
    // Size first (the slot's own box), then read where it landed.
    if (host.hidden) host.hidden = false;
    try {
      const measured = { width: gadget.offsetWidth, height: gadget.offsetHeight };
      if (Number.isFinite(measured.width) && Number.isFinite(measured.height) && measured.width > 0 && measured.height > 0) {
        lastSize = measured;
      }
    } catch {}
    const world = screenSizeInWorld(lastSize, zoom);
    const slotW = `${world.width}px`;
    const slotH = `${world.height}px`;
    if (styleCache.slotW !== slotW) { styleCache.slotW = slotW; slot.style.width = slotW; }
    if (styleCache.slotH !== slotH) { styleCache.slotH = slotH; slot.style.height = slotH; }
    let slotHidden = false;
    if (win?.getComputedStyle) {
      try { slotHidden = win.getComputedStyle(slot)?.display === 'none'; } catch { slotHidden = false; }
    }
    let rawRect = null;
    try { rawRect = slot.getBoundingClientRect(); } catch { rawRect = null; }
    const pos = hudPositionForSlot(rawRect);
    if (slotHidden || !pos) { if (!host.hidden) host.hidden = true; return; }
    const leftPx = `${pos.left}px`;
    const topPx = `${pos.top}px`;
    if (styleCache.left !== leftPx) { styleCache.left = leftPx; host.style.left = leftPx; }
    if (styleCache.top !== topPx) { styleCache.top = topPx; host.style.top = topPx; }
    if (host.hidden) host.hidden = false;
  };

  const schedule = () => {
    if (destroyed || rafId || !host) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      let fired = false;
      let id = 0;
      try {
        id = win.requestAnimationFrame(() => {
          fired = true;
          place();
        });
      } catch {
        rafId = 0;
        return;
      }
      if (!fired && !destroyed) rafId = id || 0;
    } else {
      place();
    }
  };

  const detachResize = () => {
    if (!resizeListening) return;
    resizeListening = false;
    try { win?.removeEventListener?.('resize', schedule); } catch {}
  };

  const stopObserving = () => {
    try { observer?.disconnect(); } catch {}
    observer = null;
    observedLayer = null;
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      try { win.cancelAnimationFrame(rafId); } catch {}
    }
    rafId = 0;
    detachResize();
  };

  const release = () => {
    stopObserving();
    removeSlot();
    if (host) host.hidden = true;
    gadget = null;
    delete styleCache.slotW;
    delete styleCache.slotH;
    delete styleCache.left;
    delete styleCache.top;
  };

  // Returns true while it holds the gadget (the caller then skips the base move into the toolbar).
  const sync = (syncOpts = {}) => {
    if (destroyed) return false;
    const { gadget: node = null, toolbar = null } = syncOpts && typeof syncOpts === 'object' ? syncOpts : {};
    if (!doc || !node || !toolbar || !screenLabelsActive(doc.documentElement)) {
      if (gadget || slot) release();
      return false;
    }
    if (!ensureHost()) {
      if (gadget || slot) release();
      return false;
    }
    gadget = node;
    if (node.parentElement !== host) host.appendChild(node);
    if (!slot || slot.parentElement !== toolbar) {
      removeSlot();
      slot = doc.createElement('span');
      slot.className = `egd-resource-gadget ${SCREEN_LABELS_GADGET_SLOT_CLASS}`;
      slot.setAttribute('aria-hidden', 'true');
      slot.setAttribute('data-testid', 'resource-gadget-slot');
      slot.style.zoom = '1';
      const before = toolbar.querySelector?.('.egd-card-duplicate') || null;
      toolbar.insertBefore(slot, before);
    }
    for (const name of MIRRORED_ATTRS) {
      const value = node.getAttribute?.(name);
      if (value === null || value === undefined) slot.removeAttribute(name);
      else slot.setAttribute(name, value);
    }
    let layer = null;
    try { layer = getLayer(); } catch { layer = null; }
    if (observer && layer !== observedLayer) {
      try { observer.disconnect(); } catch {}
      observer = null;
      observedLayer = null;
      detachResize();
    }
    if (!observer && layer && typeof MutationObserverCtor === 'function') {
      let nextObserver = null;
      try {
        nextObserver = new MutationObserverCtor(() => schedule());
        nextObserver.observe(layer, { attributes: true, attributeFilter: ['style'] });
        win?.addEventListener?.('resize', schedule);
        resizeListening = true;
        observer = nextObserver;
        observedLayer = layer;
      } catch {
        try { nextObserver?.disconnect?.(); } catch {}
        detachResize();
        observer = null;
        observedLayer = null;
      }
    }
    place();
    return true;
  };

  const destroy = () => {
    destroyed = true;
    release();
    try { host?.remove(); } catch {}
    host = null;
  };

  return {
    sync,
    release,
    destroy,
    schedule,
    getHost: () => host,
    getSlot: () => slot,
    isHolding: () => Boolean(gadget && slot),
  };
}
