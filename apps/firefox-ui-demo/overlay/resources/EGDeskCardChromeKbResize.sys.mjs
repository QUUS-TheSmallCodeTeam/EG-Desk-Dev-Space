// EGDeskCardChromeKbResize.sys.mjs (임시 이름: Lane KBRESIZE keyboard card resize module, default off)
//
// Pure rules for flag-gated keyboard resizing from the Layer 2 chrome move grip (.egd-card-chrome-grip):
//   - Behind EGDESK_CARD_CHROME_KB_RESIZE / egdesk.cardChromeKbResize (임시 이름, default OFF).
//   - When OFF: returns false / null everywhere so existing key handling is untouched.
//   - When ON and focus is on .egd-card-chrome-grip:
//       Alt+Shift+ArrowRight / ArrowLeft  -> width  +/- 24 world px
//       Alt+Shift+ArrowDown  / ArrowUp    -> height +/- 24 world px
//     (⌘/Ctrl combinations are never taken here; no extra Shift multiplier.)
//   - Reuses EGDeskChatFrame.resizeFrameRect (existing mouse resize clamp math) with the card's minSize.
//   - Blocked in focus view, side-dock, collapsed cards, agent-held cards, and fixed-frame non-resizable cards.
//
// Gecko ChromeUtils.importESModule + Node.js ESM dual-compatible.

import { resizeFrameRect } from './EGDeskChatFrame.sys.mjs';

// 임시 이름: Lane KBRESIZE flag, pref, selector, and step constants.
export const CARD_CHROME_KB_RESIZE_FLAG = 'EGDESK_CARD_CHROME_KB_RESIZE';
export const CARD_CHROME_KB_RESIZE_PREF = 'egdesk.cardChromeKbResize';
export const CARD_CHROME_KB_RESIZE_TARGET_SELECTOR = '.egd-card-chrome-grip';
export const CARD_CHROME_KB_RESIZE_STEP_PX = 24;

const RESIZE_ARROWS = Object.freeze(Object.assign(Object.create(null), {
  ArrowRight: Object.freeze({ dw: 1, dh: 0 }),
  ArrowLeft: Object.freeze({ dw: -1, dh: 0 }),
  ArrowDown: Object.freeze({ dw: 0, dh: 1 }),
  ArrowUp: Object.freeze({ dw: 0, dh: -1 }),
}));

function parseFlagToken(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value !== 'string') return null;
  const norm = value.trim().toLowerCase();
  if (!norm) return null;
  if (norm === 'on' || norm === 'true' || norm === '1' || norm === 'yes' || norm === 'enabled') return true;
  if (norm === 'off' || norm === 'false' || norm === '0' || norm === 'no' || norm === 'disabled') return false;
  return null;
}

/**
 * Temporary flag reader (임시 이름): default OFF.
 * Env EGDESK_CARD_CHROME_KB_RESIZE overrides pref egdesk.cardChromeKbResize when explicitly set.
 */
export function isCardChromeKbResizeEnabled({ env = null, prefs = null, readPref = null } = {}) {
  try {
    if (env && typeof env.get === 'function') {
      const envParsed = parseFlagToken(env.get(CARD_CHROME_KB_RESIZE_FLAG));
      if (envParsed !== null) return envParsed;
    }
  } catch { /* ignore env read error */ }

  try {
    if (typeof readPref === 'function') {
      const prefParsed = parseFlagToken(readPref(CARD_CHROME_KB_RESIZE_PREF));
      if (prefParsed !== null) return prefParsed;
    }
  } catch { /* ignore pref read error */ }

  try {
    if (prefs) {
      const boolType = Number.isInteger(prefs.PREF_BOOL) ? prefs.PREF_BOOL : 128;
      const strType = Number.isInteger(prefs.PREF_STRING) ? prefs.PREF_STRING : 32;
      const type = typeof prefs.getPrefType === 'function' ? prefs.getPrefType(CARD_CHROME_KB_RESIZE_PREF) : 0;
      if (type === boolType && typeof prefs.getBoolPref === 'function') {
        return prefs.getBoolPref(CARD_CHROME_KB_RESIZE_PREF, false) === true;
      }
      if ((type === strType || type === 0) && typeof prefs.getStringPref === 'function') {
        const raw = prefs.getStringPref(CARD_CHROME_KB_RESIZE_PREF, '');
        const prefParsed = parseFlagToken(raw);
        if (prefParsed !== null) return prefParsed;
      }
    }
  } catch { /* ignore pref read error */ }

  return false;
}

/** True only when the event target is the Layer 2 chrome bar grip. */
export function isCardChromeKbResizeTarget(target) {
  return Boolean(target?.matches?.(CARD_CHROME_KB_RESIZE_TARGET_SELECTOR));
}

/**
 * Matches Alt+Shift+Arrow keys for keyboard resize.
 * Returns { type: 'resize', dw, dh } or null.
 * ⌘/Ctrl combinations and IME composition are never handled here.
 */
export function cardChromeKbResizeAction(ev) {
  if (!ev || ev.defaultPrevented) return null;
  if (ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return null;
  if (ev.metaKey || ev.ctrlKey) return null;
  if (!ev.altKey || !ev.shiftKey) return null;
  if (typeof ev.key !== 'string' || !Object.hasOwn(RESIZE_ARROWS, ev.key)) return null;
  const delta = RESIZE_ARROWS[ev.key];
  return { type: 'resize', dw: delta.dw, dh: delta.dh };
}

/**
 * Guard for card states where keyboard resize must NOT operate:
 * focus view, side-dock pinned, collapsed card, agent-held card, and non-resizable fixed-frame cards (memo).
 */
export function canCardChromeKbResizeCard(card, { layer = null, isFullscreen = null } = {}) {
  if (!card || !card.id || card.isConnected === false) return false;
  if (layer && card.parentNode !== layer) return false;
  if (typeof isFullscreen === 'function' && isFullscreen(card)) return false;
  if (card.classList?.contains?.('egd-card-fullscreen')) return false;
  if (card.classList?.contains?.('egd-card-focus-split-secondary')) return false;
  if (card.classList?.contains?.('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') return false;
  if (card.classList?.contains?.('egd-card-collapsed')) return false;
  if (card.dataset?.egdCardLease === 'agent' || card.dataset?.egdAgentControl === 'operating') return false;
  if (card.classList?.contains?.('egd-memo-card')) return false;
  const shellHits = card._deskWindowShell?.resizeHits;
  if (Array.isArray(shellHits) && !shellHits.some(hit => hit && hit.isConnected !== false)) return false;
  return true;
}

/**
 * Computes the next world rect for one 24 world px resize step, reusing EGDeskChatFrame.resizeFrameRect
 * and the same card-specific minimum size limits as mouse resize.
 */
export function computeCardChromeKbResizeRect(rect, action, {
  minWidth = 320,
  minHeight = 250,
  stepPx = CARD_CHROME_KB_RESIZE_STEP_PX,
} = {}) {
  if (!rect || !action || action.type !== 'resize') return null;
  if (!Number.isFinite(action.dw) || !Number.isFinite(action.dh)) return null;
  if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) {
    return null;
  }
  const step = Number.isFinite(stepPx) && stepPx > 0 ? stepPx : CARD_CHROME_KB_RESIZE_STEP_PX;
  const edges = { right: action.dw !== 0, bottom: action.dh !== 0 };
  const resized = resizeFrameRect(
    { left: rect.x, top: rect.y, width: rect.width, height: rect.height },
    edges,
    action.dw * step,
    action.dh * step,
    { minWidth, minHeight },
  );
  const next = {
    x: Math.round(resized.left),
    y: Math.round(resized.top),
    width: Math.round(resized.width),
    height: Math.round(resized.height),
  };
  const changed = next.width !== Math.round(rect.width) || next.height !== Math.round(rect.height);
  return { rect: next, changed };
}

/**
 * Temporary status helper (임시 이름): reuses the existing #egd-window-key-status polite live region
 * with numeric dimensions only, without inventing new Korean UI phrases.
 */
export function cardChromeKbResizeStatus(rect) {
  if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return '';
  return `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
}
