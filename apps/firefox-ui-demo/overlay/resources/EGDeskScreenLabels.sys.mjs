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

// ---- Names on the world-fixed canvas ----
// There a card shrinks with the camera, and its own title with it. What only names a thing keeps its screen size: the name of a frame at
// every zoom below 100%, and the name of a card once the card's own title is too small to read. Sizes are screen px. The stylesheet draws
// the same numbers ("names seen from far away").
export const FRAME_NAME = Object.freeze({ rowHeight: 36, rowGap: 2, rowMinWidth: 230, rowTop: 10, rowTail: 150, height: 16, gap: 1.5, tightHeight: 13, inset: 12, padX: 6, foldedZoom: 0.42, tileWidth: 214, fontPx: 12 });
export const CARD_NAME = Object.freeze({ readablePx: 7, height: 14, gap: 4, inset: 2, reach: 160, padX: 7, fontPx: 11, pairHeight: 24, pairFontPx: 10, pairPadX: 1.5 });
// The title a card has itself, in canvas px: no kind of card starts it further in or writes it larger.
export const CARD_TITLE = Object.freeze({ left: 62, fontPx: 14 });

const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback);

// Close to the drawn width without asking the page for a layout. Box widths are written from it, so what is compared is what is drawn.
export function nameTextWidth(text, fontPx) {
  let em = 0;
  for (const ch of String(text ?? '')) {
    em += ch >= '\u1100' ? 0.87 : ch === ' ' ? 0.21 : /[MW@%]/.test(ch) ? 0.96 : /[A-Z0-9#&]/.test(ch) ? 0.69 : /[a-z]/.test(ch) ? 0.56 : 0.45;
  }
  return Math.ceil(em * finite(fontPx, 12));
}

// How wide a name must be to stand whole on two lines, broken where its words end. 0: it has one word only.
export function nameTwoLineWidth(text, fontPx) {
  const words = String(text ?? '').trim().split(/\s+/);
  let least = 0;
  for (let i = 1; i < words.length; i += 1) {
    const wide = Math.max(nameTextWidth(words.slice(0, i).join(' '), fontPx), nameTextWidth(words.slice(i).join(' '), fontPx));
    if (!least || wide < least) least = wide;
  }
  return least;
}

/**
 * Where the name of a frame stands, in canvas px from the frame's top left corner. headRoom is the canvas distance from the frame's top edge
 * to its first card. The row with its buttons is shown while it fits into that room, then the name alone; the name keeps to the middle of the
 * room and reaches over the frame's edge when the room gets smaller than it is. It never comes down onto the card.
 * room is the canvas distance from that first card up to the nearest card of another frame. Where the usual place would lie under that card, fit
 * says what the name does: it goes down to its own card ('low'), there it is less high ('tight'), and far out, with room for neither, it lies on
 * the edge of the card above ('over').
 * A folded frame has no room above cards: from foldedZoom down its name covers the tile, which is smaller than the name by then. Nearer, cut says that
 * its title is longer than the tile is wide.
 */
export function frameNameBox({ zoom = 1, headRoom = 96, room = Infinity, width = 0, height = 0, folded = false, text = '' } = {}) {
  const z = Math.min(1, zoom > 0 && Number.isFinite(zoom) ? zoom : 1);
  const head = Math.max(0, finite(headRoom, 96)), free = Math.max(0, finite(room, Infinity)) * z + 0.01;
  const wide = Math.max(0, finite(width, 0));
  const words = nameTextWidth(text, FRAME_NAME.fontPx) + FRAME_NAME.padX * 2 + 2;
  if (folded) {
    if (z >= FRAME_NAME.foldedZoom) return { nameOnly: false, cut: nameTextWidth(text, Math.max(13, 11 / z)) > FRAME_NAME.tileWidth, fit: '', x: 0, y: 0, width: wide, height: Math.max(0, finite(height, 0)) };
    return { nameOnly: true, fit: '', x: 0, y: 0, width: Math.max(wide, words / z), height: Math.max(finite(height, 0), FRAME_NAME.height / z) };
  }
  const { rowHeight, rowGap, rowTop, rowTail, gap, inset } = FRAME_NAME;
  if (free >= rowHeight + rowGap && (z >= 1 || (head * z >= rowHeight + rowGap && wide * z >= FRAME_NAME.rowMinWidth))) {
    const lowest = head - (rowHeight + rowGap) / z, usual = z >= 1 ? rowTop : Math.min(rowTop, lowest), low = (head - usual) * z > free;
    return { nameOnly: false, fit: low ? 'low' : '', x: inset, y: low ? lowest : usual, width: Math.min(Math.max(0, wide - inset * 2), (nameTextWidth(text, 13) + rowTail) / z), height: rowHeight / z };
  }
  let fit = '', tall = FRAME_NAME.height, below = Math.max(gap, (head * z - tall) / 2);
  if (below + tall > free) { fit = 'low'; below = gap; }
  if (below + tall > free) { fit = 'tight'; below = 0; tall = FRAME_NAME.tightHeight; }
  // Nearer, a card is read down to its edge, and nothing lies on it.
  if (tall > free && CARD_NAME.fontPx * z < CARD_NAME.readablePx) fit = 'over';
  return { nameOnly: true, fit, x: inset, y: head - (below + tall) / z, width: Math.min(Math.max(0, wide - inset * 2), words / z), height: tall / z };
}

const meets = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Names of frames against what lies around them. frames: [{ frameId, zoom, headRoom, width, height, folded, text, x, y, cardIds }] in canvas px, the
 * one on top last; cards: [{ id, x, y, width, height }] in canvas px. A name keeps off the cards that end above it (room, see frameNameBox). Of two
 * names in one place the one on top stays and the other is not drawn ('none'). Returns Map frameId -> { fit, room, box }.
 */
export function placeFrameNames({ frames = [], cards = [] } = {}) {
  const out = new Map();
  const used = [];
  for (const frame of frames.slice().reverse()) {
    const at = room => { const box = frameNameBox({ ...frame, room }); return { ...box, x: frame.x + box.x, y: frame.y + box.y }; };
    let room = Infinity, box = at(room);
    if (!frame.folded) {
      const own = new Set(frame.cardIds || []), first = frame.y + Math.max(0, finite(frame.headRoom, 96));
      for (const card of cards) {
        const end = card.y + card.height;
        if (end <= first && !own.has(card.id) && card.x < box.x + box.width && box.x < card.x + card.width) room = Math.min(room, first - end);
      }
      if (room < Infinity) box = at(room);
    }
    let { fit } = box;
    if (used.some(name => meets(box, name))) fit = 'none';
    else used.push(box);
    out.set(frame.frameId, { fit, room, box });
  }
  return out;
}

/**
 * Which card shows its name, and where. Everything is in screen px. cards: [{ id, x, y, width, height, z, picked, inFrame, folded, text, pair, title }], where text
 * is the full width of the name (0: this card only takes up room) and title is how far in from the card's edge its own title ends; taken: names of frames, which are never covered. The picked card is placed
 * first, then the card on top.
 * A name stands above its card, and may be wider than the card where nothing lies beside it. With a card or a name in that place it goes to the
 * card's own top edge, over the title it repeats, and covers all of that title; there too it may reach out over the bare desk, never over a card.
 * On its card a name that would be cut on one line stands on two (pair: the width it needs for that), if all of it goes on them.
 * Without a free place for two letters, and for a card inside a frame, it waits until the card is pointed at or picked (near). So does the name of
 * a folded card (folded) that cannot stand above it: its tile is a picture, and no name is written over that.
 * Of a name that is cut, or that waits, all is drawn while its card is pointed at. rest is the part of it that is there to press: what showed before, or
 * what lies on the card. front is how far to the front the card may come for it: under the cards that lie on it, or null for all the way.
 */
export function placeCardNames({ cards = [], taken = [] } = {}) {
  const { height, gap, inset, reach, pairHeight } = CARD_NAME;
  const used = taken.filter(Boolean).map(box => ({ ...box }));
  const out = new Map();
  const order = cards.filter(card => card.text > 0).sort((a, b) => Number(Boolean(b.picked)) - Number(Boolean(a.picked)) || finite(b.z, 0) - finite(a.z, 0) || (a.id < b.id ? -1 : 1));
  for (const card of order) {
    const own = Math.min(card.text, card.width), wide = Math.min(card.text, Math.max(card.width, reach));
    const above = width => ({ x: card.x, y: card.y - gap - height, width, height });
    const cover = Math.max(card.text, Math.min(finite(card.title, 0), card.width) + 1 - inset);
    const inside = (width, tall = height) => ({ x: card.x + inset, y: card.y + inset, width, height: tall });
    const narrow = Math.min(cover, card.width - inset * 2), broad = Math.min(cover, Math.max(narrow, reach)), least = Math.min(card.text, CARD_NAME.fontPx * 2);
    const pair = !card.folded && finite(card.pair, 0) > 0 ? card.pair : Infinity;
    let spot = null;
    const onTop = cards.filter(other => finite(other.z, 0) > finite(card.z, 0));
    if (!card.inFrame) {
      const clear = (box, others = cards) => !used.some(name => meets(box, name)) && !others.some(other => other !== card && meets(box, other));
      // On its card a name lies over what is under the card. Where it hangs out beside or below the card, it lies over nothing.
      const clearInside = box => {
        const right = box.x + box.width - card.x - card.width, below = box.y + box.height - card.y - card.height;
        return clear(box, onTop) && (right <= 0 || clear({ ...box, x: card.x + card.width, width: right })) && (below <= 0 || clear({ ...box, y: card.y + card.height, height: below }));
      };
      if (clear(above(wide))) spot = { at: 'above', box: above(wide) };
      else if (own < wide && own >= least && clear(above(own))) spot = { at: 'above', box: above(own) };
      else if (!clearInside(inside(broad)) && narrow < card.text && pair <= narrow && pairHeight + inset <= card.height && clearInside(inside(narrow, pairHeight))) spot = { at: 'inside', box: inside(narrow, pairHeight), pair: true };
      else if (!card.folded) for (const width of [broad, narrow]) if (!spot && width >= least && clearInside(inside(width))) spot = { at: 'inside', box: inside(width) };
    }
    if (spot) used.push(spot.box);
    const { at, box: { width } } = spot || { at: 'inside', box: inside(broad) }, lids = onTop.filter(other => meets(card, other)).map(other => other.z);
    out.set(card.id, { at, near: !spot, width, cut: !spot?.pair && width < card.text, ...(spot?.pair ? { pair: true } : {}), rest: spot ? width : card.folded ? 0 : Math.min(width, card.width - inset), front: lids.length ? Math.min(...lids) - 1 : null });
  }
  return out;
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
