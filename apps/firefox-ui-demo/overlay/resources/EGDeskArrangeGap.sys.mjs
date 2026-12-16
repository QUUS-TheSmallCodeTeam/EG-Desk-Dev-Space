// Flag EGDESK_DESIGN_ARRANGE_GAP (bridge capability designArrangeGap, default off): wider clear space between cards
// when a person arranges. The value is the gap wanted ON SCREEN, in CSS pixels ('on' = 24, or a whole number 16~48).
// The canvas' own rule is 24 world pixels, which is 7 screen pixels at a 29% fit view; with the flag on an arranging
// action turns the screen value into world pixels at the camera scale of that moment (never less than the 24 world
// pixels of the old rule), so the cards it places stand at least that far apart at the scale the person is looking at.
// Only arranging actions read this module (tidy the selection, a new card's spot, a card opened beside its opener,
// docking while dragging). Opening a saved Board, restoring a Desk and the fit camera never read it: saved
// coordinates stay as they are, and nothing is written by turning the flag on or off.
// Pure: no DOM lookups, no timers, no words.
export const ARRANGE_GAP_CAPABILITY = 'designArrangeGap';
export const ARRANGE_GAP_FLAG = 'EGDESK_DESIGN_ARRANGE_GAP';
/** The canvas' old rule: 24 world pixels clear (CANVAS_GAP_PX). The flag never goes below it. */
export const ARRANGE_GAP_WORLD_BASE = 24;
export const ARRANGE_GAP_ON_PX = 24;
export const ARRANGE_GAP_MIN_PX = 16;
export const ARRANGE_GAP_MAX_PX = 48;
/** Below this camera scale the world gap stops growing (a 48px wish stays under 192 world pixels). */
export const ARRANGE_GAP_MIN_ZOOM = 0.25;

/** Flag text -> screen pixels, or null (off). Only 'on' and the whole numbers 16~48 turn it on. */
export function parseArrangeGapFlag(value) {
  if (value === 'on') return ARRANGE_GAP_ON_PX;
  if (typeof value !== 'string' || !/^[1-9][0-9]$/.test(value)) return null;
  const px = Number(value);
  return px >= ARRANGE_GAP_MIN_PX && px <= ARRANGE_GAP_MAX_PX ? px : null;
}

/** Screen pixels the bridge reports, or null. An older bridge never sends the key; a value out of range is off. */
export function arrangeGapPx(bridgeState) {
  const value = bridgeState?.capabilities?.[ARRANGE_GAP_CAPABILITY];
  return Number.isInteger(value) && value >= ARRANGE_GAP_MIN_PX && value <= ARRANGE_GAP_MAX_PX ? value : null;
}

/** World pixels to keep clear for an arranging action at this camera scale. Off (px null) is the old 24. */
export function arrangeGapWorld(px, zoom, base = ARRANGE_GAP_WORLD_BASE) {
  const safeBase = Number.isFinite(base) && base >= 0 ? base : ARRANGE_GAP_WORLD_BASE;
  if (!Number.isInteger(px) || px < ARRANGE_GAP_MIN_PX || px > ARRANGE_GAP_MAX_PX) return safeBase;
  const scale = Number.isFinite(zoom) && zoom > 0 ? Math.max(ARRANGE_GAP_MIN_ZOOM, zoom) : 1;
  return Math.max(safeBase, Math.ceil(px / scale));
}

/** Occupied rects grown so that a placement call that keeps its own `gap: base` ends up `world` clear of them. Off returns the same list. */
export function growOccupied(occupied, world, base = ARRANGE_GAP_WORLD_BASE) {
  if (!Number.isFinite(world) || !Number.isFinite(base) || !Array.isArray(occupied)) return occupied;
  const extra = world - base;
  if (!(extra > 0) || !Number.isFinite(extra)) return occupied;
  return occupied.map(rect => {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return rect;
    const next = { ...rect, x: rect.x - extra, y: rect.y - extra, width: rect.width + extra * 2, height: rect.height + extra * 2 };
    return [next.x, next.y, next.width, next.height].every(Number.isFinite) ? next : rect;
  });
}
