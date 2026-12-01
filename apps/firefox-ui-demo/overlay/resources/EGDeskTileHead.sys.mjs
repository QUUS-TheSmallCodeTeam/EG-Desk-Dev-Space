// Round n design ninth pass (lane TILES, critique n #9). At a far zoom the Browser card keeps its two head rows at screen
// size (--egd-browser-ui-scale), so in the fit view each tile spends a large share of its height on three grey dots, a cut
// title and an empty address. With the canonical look on and the canvas at or under TILE_HEAD_MAX_ZOOM the card carries one
// attribute; the V9-TILES CSS block then rests the head as one title row. Pure: no DOM lookups, no timers, no words.
// The attribute never changes the card's own box (left, top, width, height), so saved coordinates and obstacle boxes are the same.
export const TILE_HEAD_ATTRIBUTE = 'data-egd-tile-head';
export const TILE_HEAD_COMPACT = 'compact';
/** Head rows are at least twice their nominal size in card units from here down. */
export const TILE_HEAD_MAX_ZOOM = 0.5;

/** True only with the look on and a finite zoom in (0, TILE_HEAD_MAX_ZOOM]. */
export function tileHeadCompact({ designOn, zoom } = {}) {
  return designOn === true && typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0 && zoom <= TILE_HEAD_MAX_ZOOM + 1e-9;
}

/** Puts or removes the one attribute, writing only on a change. A card that never had it is not touched when compact is false. */
export function applyTileHead(card, compact) {
  try {
    const has = card?.getAttribute?.(TILE_HEAD_ATTRIBUTE) === TILE_HEAD_COMPACT;
    if (compact === true) { if (!has) card.setAttribute(TILE_HEAD_ATTRIBUTE, TILE_HEAD_COMPACT); }
    else if (card?.hasAttribute?.(TILE_HEAD_ATTRIBUTE)) card.removeAttribute(TILE_HEAD_ATTRIBUTE);
  } catch {}
  return compact === true;
}
