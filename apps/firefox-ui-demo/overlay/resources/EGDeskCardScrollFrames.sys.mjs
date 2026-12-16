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

// 임시 이름 (레인 WHEELDEV): EGDESK_WHEEL_BY_INPUT / egdesk.wheelByInput 켬 여부(불리언 하나, 브라우저 id 와 무관).
// 켜져 있으면 잠긴 프레임도 줄(LINE)·쪽(PAGE) 휠은 막지 않아 페이지가 스스로 스크롤한다. 꺼짐·없음·읽기 실패 = 지금처럼 일반 휠을 모두 막는다.
export const WHEEL_LINE_PASS_SHARED_KEY = 'egdesk.cardScroll.wheelLinePass.v1';

/** 공유 값이 정확히 true 일 때만 줄 휠을 통과시킨다. */
export function isWheelLinePassOn(raw) {
  return raw === true;
}

const publishedLinePass = new WeakMap();
/**
 * 임시 이름 (레인 WHEELDEV): 켬 여부를 콘텐츠 프로세스에 알린다(크롬만 부름). 같은 값이면 다시 보내지 않는다.
 * 프레임이 휠 이벤트마다 이 값을 읽으므로 따로 메시지를 보내지 않는다.
 */
export function publishWheelLinePass(on, sharedData = globalThis.Services?.ppmm?.sharedData) {
  const next = on === true;
  try {
    if (!sharedData || typeof sharedData !== 'object' || typeof sharedData.set !== 'function') {
      return { ok: false, on: next, changed: false };
    }
    if (publishedLinePass.get(sharedData) === next) return { ok: true, on: next, changed: false };
    sharedData.set(WHEEL_LINE_PASS_SHARED_KEY, next);
    sharedData.flush?.();
    publishedLinePass.set(sharedData, next);
    return { ok: true, on: next, changed: true };
  } catch {
    return { ok: false, on: next, changed: false };
  }
}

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
  const seen = new Set();
  for (const value of raw) {
    const id = usableBrowserId(value);
    if (id !== null && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function isBrowserWheelLocked(raw, browserId) {
  const id = usableBrowserId(browserId);
  return id !== null && lockedBrowserIdsFromShared(raw).includes(id);
}

const MAX_BROWSING_CONTEXTS = 2048;

/**
 * Every BrowsingContext of a `<browser>`: the top one first, then all nested
 * frames (same-process and out-of-process alike; the parent process knows
 * the whole tree).
 */
export function browserBrowsingContexts(browser) {
  let top = null;
  try { top = browser?.browsingContext || null; } catch { return []; }
  if (!top) return [];
  try {
    if (typeof top.getAllBrowsingContextsInSubtree === 'function') {
      const raw = Array.from(top.getAllBrowsingContextsInSubtree() || []);
      const out = [];
      const seen = new Set();
      for (const ctx of raw) {
        if (!ctx || seen.has(ctx)) continue;
        seen.add(ctx);
        out.push(ctx);
        if (out.length >= MAX_BROWSING_CONTEXTS) break;
      }
      if (out.length) return out;
    }
  } catch {}
  const out = [];
  const seen = new Set();
  const walk = (context, depth) => {
    if (!context || seen.has(context) || depth > 64 || out.length >= MAX_BROWSING_CONTEXTS) return;
    seen.add(context);
    out.push(context);
    let children = [];
    try { children = Array.from(context.children || []); } catch {}
    for (const child of children) {
      if (out.length >= MAX_BROWSING_CONTEXTS) break;
      walk(child, depth + 1);
    }
  };
  walk(top, 0);
  return out;
}

/**
 * Registry of locked Browser Cards for this (parent) process. Created through
 * a factory so a test can hand in a fake `sharedData`; production uses the
 * module-level instance behind `setBrowserWheelLock`.
 */
export function createCardWheelLockRegistry(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const sharedData = safeOpts.sharedData !== undefined ? safeOpts.sharedData : globalThis.Services?.ppmm?.sharedData;
  const actorName = typeof safeOpts.actorName === 'string' && safeOpts.actorName ? safeOpts.actorName : CARD_SCROLL_ACTOR_NAME;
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
    try {
      if (!sharedData || typeof sharedData.set !== 'function') return;
      sharedData.set(WHEEL_LOCK_SHARED_KEY, ids);
      // Content processes read this when a frame is created, so do not let it
      // wait for the next idle flush.
      sharedData.flush?.();
      published = next;
    } catch {}
  }

  function sendToFrames(browser, locked) {
    const result = { frames: 0, sent: 0, skipped: 0 };
    for (const context of browserBrowsingContexts(browser)) {
      result.frames += 1;
      let windowGlobal = null;
      let isClosed = false;
      try {
        windowGlobal = context?.currentWindowGlobal || null;
        isClosed = Boolean(windowGlobal && windowGlobal.isClosed === true);
      } catch {
        result.skipped += 1;
        continue;
      }
      if (!windowGlobal || isClosed) { result.skipped += 1; continue; }
      try {
        // Throws for frames in processes the actor is not allowed in
        // (extension / privileged pages) or destroyed mid-navigation: leave alone.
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
      if (!browser || (typeof browser !== 'object' && typeof browser !== 'function')) {
        return { ok: false, reason: 'no-browser-id', locked: false, frames: 0, sent: 0, skipped: 0 };
      }
      let browserId = null;
      try { browserId = usableBrowserId(browser?.browsingContext?.browserId); } catch {}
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
    /** Drop a closed card (also prunes stale entries even if its browsingContext is already gone). */
    forget(browser) {
      let browserId = null;
      try { browserId = usableBrowserId(browser?.browsingContext?.browserId); } catch {}
      let removed = false;
      if (browserId !== null && entries.delete(browserId)) removed = true;
      if (browser) {
        for (const [id, entry] of entries) {
          let target = null;
          try { target = entry.ref.deref(); } catch {}
          if (target === browser && entries.delete(id)) removed = true;
        }
      }
      const beforePrune = entries.size;
      prune();
      if (entries.size !== beforePrune) removed = true;
      if (removed || published !== null) publish();
    },
    isLocked(browser) {
      let browserId = null;
      try { browserId = usableBrowserId(browser?.browsingContext?.browserId); } catch {}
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

// 임시 이름 (승인 대기): drop a closed or torn-down Browser Card from the published lock set.
export function forgetBrowserWheelLock(browser) {
  return registry().forget(browser);
}
