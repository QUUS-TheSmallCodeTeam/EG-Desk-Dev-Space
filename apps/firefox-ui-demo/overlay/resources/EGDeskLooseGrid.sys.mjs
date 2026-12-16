// Plan B3 (flag EGDESK_DESIGN_LOOSE_GRID, bridge capability designLooseGrid, default off): looser overview.
// View layer only. A far-out card is drawn as its summary tile (.egd-semantic-proxy[data-lod="outline"]) in screen pixels;
// while the flag is on that tile is drawn a little inside the card's own screen box, so two neighbouring tiles are at least
// LOOSE_GRID_GAP screen pixels apart whatever the camera scale. The card's saved geometry (inline left/top/width/height),
// the camera fit and the arrangement never read this module, so saved coordinates and the fit scale are the same on and off.
// A tile only shrinks inside its own box: it cannot overlap a neighbour or leave the screen because of this.
// Pure: no DOM lookups, no timers, no words.
export const LOOSE_GRID_CLASS = 'egd-design-loose-grid';
export const LOOSE_GRID_CAPABILITY = 'designLooseGrid';
/** Smallest screen gap between two touching tiles, in CSS pixels (plan B3: 16~24px or more). */
export const LOOSE_GRID_GAP = 16;
/** A tile never gives up more than this share of its shorter side per edge, so a small tile stays a readable tile. */
export const LOOSE_GRID_MAX_SHARE = 0.1;

/** True only for an explicit capability true (an older bridge never sends the key). */
export function looseGridOn(bridgeState) {
  return bridgeState?.capabilities?.[LOOSE_GRID_CAPABILITY] === true;
}

/** Puts or removes the one class. Returns whether it is on. Off on a root that never had the class touches nothing. */
export function applyLooseGrid(rootEl, on) {
  const next = on === true;
  try {
    if (next) rootEl?.classList?.add(LOOSE_GRID_CLASS);
    else if (rootEl?.classList?.contains(LOOSE_GRID_CLASS)) rootEl.classList.remove(LOOSE_GRID_CLASS);
  } catch {}
  return next;
}

/** Screen pixels a tile of this size is drawn inside its box, per edge. 0 for a bad size. */
export function looseTileInset(width, height, gap = LOOSE_GRID_GAP) {
  if (![width, height, gap].every(value => Number.isFinite(value) && value > 0)) return 0;
  return Math.max(0, Math.min(gap / 2, Math.min(width, height) * LOOSE_GRID_MAX_SHARE));
}

/** The tile's screen box: the card's screen box moved in by the inset on every edge (same centre). */
export function looseTileRect(rect, gap = LOOSE_GRID_GAP) {
  if (!rect || typeof rect !== 'object') return { x: 0, y: 0, width: 0, height: 0 };
  const x = Number.isFinite(rect.x) ? rect.x : 0;
  const y = Number.isFinite(rect.y) ? rect.y : 0;
  const width = Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 0;
  const height = Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 0;
  const inset = looseTileInset(width, height, gap);
  return { x: x + inset, y: y + inset, width: width - inset * 2, height: height - inset * 2 };
}
