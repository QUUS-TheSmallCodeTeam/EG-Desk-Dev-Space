/**
 * EGDeskCardScrollFrames.sys.mjs
 *
 * Desk-mode wheel lock for EVERY frame of a Browser Card page.
 *
 * Why this exists: the card's wheel lock (a non-passive `wheel` listener that
 * cancels the page's own scrolling so the Desk canvas pans instead) and the
 * hidden native scrollbar used to be applied to the top document only. An
 * iframe is a document of its own, so a wheel over it was not covered: it kept
 * its scrollbar and scrolled itself. So the lock has to exist in each frame's
 * own document, out-of-process frames included.
 *
 * Division of work (the actor child does the DOM work, this module only
 * decides and tells):
 *   - parent (chrome): `setBrowserWheelLock(browser, locked)` records the
 *     state for that `<browser>`, publishes the set of locked browser ids to
 *     the content processes (`sharedData`) and tells the actor of every frame
 *     that exists right now.
 *   - child (each frame): frames and documents created LATER read the same
 *     published set when they appear (see EGDeskCardScrollChild.sys.mjs), so
 *     nothing has to be polled and no page text, URL or DOM node ever leaves
 *     the content process.
 *
 * 임시 이름: every identifier introduced here for this behaviour (the module
 * name, `WHEEL_LOCK_SHARED_KEY`, `setBrowserWheelLock`) is a working name and
 * has not been approved as a product name.
 *
 * Nothing in this file touches the live bridge, profile data or page content.
 */

export const CARD_SCROLL_ACTOR_NAME = 'EGDeskCardScroll';
export const SET_WHEEL_LOCK_MESSAGE = 'EGDeskCardScroll:SetWheelLock';
// 임시 이름: sharedData key holding the browser ids whose card is wheel-locked.
export const WHEEL_LOCK_SHARED_KEY = 'egdesk.cardScroll.wheelLockedBrowsers.v1';

function usableBrowserId(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Pure read of the published set. `raw` is whatever sharedData returned: only
 * an array of positive integers counts, anything else means "nothing locked".
 */
export function lockedBrowserIdsFromShared(raw) {
  if (!Array.isArray(raw)) return [];
  const ids = [];
  for (const value of raw) {
    const id = usableBrowserId(value);
    if (id !== null && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function isBrowserWheelLocked(raw, browserId) {
  const id = usableBrowserId(browserId);
  return id !== null && lockedBrowserIdsFromShared(raw).includes(id);
}

/**
 * Every BrowsingContext of a `<browser>`: the top one first, then all nested
 * frames (same-process and out-of-process alike; the parent process knows
 * the whole tree).
 */
export function browserBrowsingContexts(browser) {
  const top = browser?.browsingContext;
  if (!top) return [];
  try {
    if (typeof top.getAllBrowsingContextsInSubtree === 'function') {
      const all = Array.from(top.getAllBrowsingContextsInSubtree() || []);
      if (all.length) return all;
    }
  } catch {}
  const out = [];
  const seen = new Set();
  const walk = (context, depth) => {
    if (!context || seen.has(context) || depth > 64) return;
    seen.add(context);
    out.push(context);
    for (const child of Array.from(context.children || [])) walk(child, depth + 1);
  };
  walk(top, 0);
  return out;
}

/**
 * Registry of locked Browser Cards for this (parent) process. Created through
 * a factory so a test can hand in a fake `sharedData`; production uses the
 * module-level instance behind `setBrowserWheelLock`.
 */
export function createCardWheelLockRegistry({
  sharedData = globalThis.Services?.ppmm?.sharedData,
  actorName = CARD_SCROLL_ACTOR_NAME,
} = {}) {
  // browserId -> { ref: WeakRef<browser>, locked }
  const entries = new Map();
  let published = null;

  // A card is gone once its `<browser>` was collected or no longer carries the
  // browsing context this entry was recorded for. A browser that is merely
  // detached for a moment keeps its entry.
  function prune() {
    for (const [id, entry] of entries) {
      let browser = null;
      try { browser = entry.ref.deref(); } catch {}
      let alive = false;
      try { alive = !!browser && usableBrowserId(browser.browsingContext?.browserId) === id; } catch {}
      if (!alive) entries.delete(id);
    }
  }

  function publish() {
    const ids = [];
    for (const [id, entry] of entries) if (entry.locked) ids.push(id);
    ids.sort((a, b) => a - b);
    const next = JSON.stringify(ids);
    if (next === published) return;
    published = next;
    try {
      sharedData?.set?.(WHEEL_LOCK_SHARED_KEY, ids);
      // Content processes read this when a frame is created, so do not let it
      // wait for the next idle flush.
      sharedData?.flush?.();
    } catch {}
  }

  function sendToFrames(browser, locked) {
    const result = { frames: 0, sent: 0, skipped: 0 };
    for (const context of browserBrowsingContexts(browser)) {
      result.frames += 1;
      const windowGlobal = context?.currentWindowGlobal;
      if (!windowGlobal) { result.skipped += 1; continue; }
      try {
        // Throws for frames in processes the actor is not allowed in
        // (extension / privileged pages): those are simply left alone.
        windowGlobal.getActor(actorName).sendAsyncMessage(SET_WHEEL_LOCK_MESSAGE, { locked });
        result.sent += 1;
      } catch {
        result.skipped += 1;
      }
    }
    return result;
  }

  return {
    /**
     * Record the state and tell every existing frame. Only the chrome overlay
     * can call this (content processes never reach this module), and only for
     * a `<browser>` it owns.
     */
    setLock(browser, locked) {
      const top = browser?.browsingContext;
      const browserId = usableBrowserId(top?.browserId);
      if (browserId === null) return { ok: false, reason: 'no-browser-id', locked: false, frames: 0, sent: 0, skipped: 0 };
      const next = locked === true;
      prune();
      const known = entries.get(browserId);
      if (known || next) entries.set(browserId, { ref: new WeakRef(browser), locked: next });
      publish();
      // A card that is only ever unlocked needs no entry; an unlock of a known
      // card keeps its entry (locked:false) so the next lock reuses it.
      return { ok: true, locked: next, browserId, ...sendToFrames(browser, next) };
    },
    /** Drop a closed card (also done lazily by `setLock`). */
    forget(browser) {
      const browserId = usableBrowserId(browser?.browsingContext?.browserId);
      if (browserId !== null) entries.delete(browserId);
      publish();
    },
    isLocked(browser) {
      const browserId = usableBrowserId(browser?.browsingContext?.browserId);
      return browserId !== null && entries.get(browserId)?.locked === true;
    },
    lockedBrowserIds() {
      prune();
      const ids = [];
      for (const [id, entry] of entries) if (entry.locked) ids.push(id);
      return ids.sort((a, b) => a - b);
    },
  };
}

let sharedRegistry = null;
function registry() {
  if (!sharedRegistry) sharedRegistry = createCardWheelLockRegistry();
  return sharedRegistry;
}

export function setBrowserWheelLock(browser, locked) {
  return registry().setLock(browser, locked);
}
