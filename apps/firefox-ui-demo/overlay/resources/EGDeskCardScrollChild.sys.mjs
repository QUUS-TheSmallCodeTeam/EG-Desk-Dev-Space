/**
 * EGDeskCardScrollChild.sys.mjs
 *
 * Minimal, zero-content-exposure JSWindowActorChild for EG-Desk Option A
 * right-side scroll rail on remote Browser Cards (`web`, `file`).
 *
 * Strictly exposes only 3 clamped scroll numbers (`scrollTop`, `scrollHeight`,
 * `clientHeight`) and numeric scroll positioning — never reads page text,
 * URLs, cookies, or DOM nodes.
 */

const MAX_CANDIDATE_NODES = 180;
const SCROLL_EPSILON = 4;
const HIDE_SCROLLBAR_SHEET_URI = 'data:text/css;charset=utf-8,*%7Bscrollbar-width%3Anone!important%3B%7D';

function isVerticallyScrollableStyle(overflowY) {
  return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
}

function findPrimaryScroller(win) {
  const doc = win?.document;
  if (!doc) return null;
  const root = doc.scrollingElement || doc.documentElement || doc.body;
  if (root && (root.scrollHeight - root.clientHeight) > SCROLL_EPSILON) {
    return { kind: 'root', node: root };
  }
  // App-shell pages (e.g., height: 100vh with an inner overflow:auto scroller)
  const body = doc.body;
  if (!body) return root ? { kind: 'root', node: root } : null;
  let best = null;
  let bestArea = 0;
  let checked = 0;
  const walker = doc.createTreeWalker(body, 1 /* NodeFilter.SHOW_ELEMENT */);
  let node = walker.nextNode();
  while (node && checked < MAX_CANDIDATE_NODES) {
    checked += 1;
    const ch = node.clientHeight || 0;
    const cw = node.clientWidth || 0;
    const sh = node.scrollHeight || 0;
    if (ch >= 80 && cw >= 120 && (sh - ch) > SCROLL_EPSILON) {
      let ov = '';
      try { ov = win.getComputedStyle(node)?.overflowY || ''; } catch {}
      if (isVerticallyScrollableStyle(ov)) {
        const area = cw * ch;
        if (area > bestArea) {
          bestArea = area;
          best = node;
        }
      }
    }
    node = walker.nextNode();
  }
  if (best) return { kind: 'element', node: best };
  return root ? { kind: 'root', node: root } : null;
}

function readMetrics(win) {
  const target = findPrimaryScroller(win);
  if (!target?.node) {
    return { scrollTop: 0, scrollHeight: 0, clientHeight: 0, maxScroll: 0, scrollable: false };
  }
  const node = target.node;
  const clientHeight = Math.max(0, Math.round(node.clientHeight || 0));
  const scrollHeight = Math.max(clientHeight, Math.round(node.scrollHeight || 0));
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  const scrollTop = Math.max(0, Math.min(maxScroll, Math.round(node.scrollTop || 0)));
  return {
    scrollTop,
    scrollHeight,
    clientHeight,
    maxScroll,
    scrollable: maxScroll > SCROLL_EPSILON,
  };
}

export class EGDeskCardScrollChild extends JSWindowActorChild {
  #wheelLocked = false;
  #wheelListener = null;
  #scrollbarSheetLoaded = false;

  #syncHideNativeScrollbar(hide) {
    const next = hide === true;
    if (this.#scrollbarSheetLoaded === next) return;
    const wu = this.contentWindow?.windowUtils;
    if (!wu) return;
    try {
      const sheetType = wu.USER_SHEET ?? 1;
      if (next) {
        wu.loadSheetUsingURIString(HIDE_SCROLLBAR_SHEET_URI, sheetType);
        this.#scrollbarSheetLoaded = true;
      } else {
        wu.removeSheetUsingURIString(HIDE_SCROLLBAR_SHEET_URI, sheetType);
        this.#scrollbarSheetLoaded = false;
      }
    } catch {
      // Fallback if windowUtils sheet API unavailable
      try {
        const doc = this.contentWindow?.document;
        const id = '__egdesk-hide-desk-scrollbar';
        const existing = doc?.getElementById?.(id);
        if (next && !existing && doc?.head) {
          const st = doc.createElement('style');
          st.id = id;
          st.textContent = '*{scrollbar-width:none!important;}';
          doc.head.appendChild(st);
          this.#scrollbarSheetLoaded = true;
        } else if (!next && existing) {
          existing.remove();
          this.#scrollbarSheetLoaded = false;
        }
      } catch {}
    }
  }

  #syncWheelLock(locked) {
    const next = locked === true;
    this.#syncHideNativeScrollbar(next);
    if (this.#wheelLocked === next) return;
    this.#wheelLocked = next;
    const win = this.contentWindow;
    if (!win) return;
    if (next) {
      if (!this.#wheelListener) {
        this.#wheelListener = (ev) => {
          if (!this.#wheelLocked) return;
          if (ev.ctrlKey || ev.metaKey) return;
          // Prevent remote APZ from scrolling the page while the Browser Card
          // is in Desk Mode (non-Focus). Chrome's parent listener pans canvas.
          ev.preventDefault();
        };
      }
      try { win.addEventListener('wheel', this.#wheelListener, { passive: false, capture: true }); } catch {}
    } else if (this.#wheelListener) {
      try { win.removeEventListener('wheel', this.#wheelListener, { capture: true }); } catch {}
    }
  }

  didDestroy() {
    this.#syncWheelLock(false);
    this.#wheelListener = null;
  }

  receiveMessage(message) {
    const win = this.contentWindow;
    if (!win) {
      return { scrollTop: 0, scrollHeight: 0, clientHeight: 0, maxScroll: 0, scrollable: false };
    }
    if (message.name === 'EGDeskCardScroll:SetWheelLock') {
      this.#syncWheelLock(message.data?.locked === true);
      return { ok: true, locked: this.#wheelLocked };
    }
    if (message.name === 'EGDeskCardScroll:Metrics') {
      if (typeof message.data?.hideNativeScrollbar === 'boolean') {
        this.#syncHideNativeScrollbar(message.data.hideNativeScrollbar);
      }
      return readMetrics(win);
    }
    if (message.name === 'EGDeskCardScroll:Scroll') {
      const target = findPrimaryScroller(win);
      if (target?.node) {
        const node = target.node;
        const maxScroll = Math.max(0, (node.scrollHeight || 0) - (node.clientHeight || 0));
        const mode = message.data?.mode === 'by' ? 'by' : 'to';
        const rawValue = Number(message.data?.value);
        if (Number.isFinite(rawValue)) {
          const nextTop = mode === 'by'
            ? (node.scrollTop || 0) + rawValue
            : rawValue;
          const clamped = Math.max(0, Math.min(maxScroll, Math.round(nextTop)));
          if (target.kind === 'root') {
            try { win.scrollTo({ top: clamped, behavior: 'instant' }); } catch { node.scrollTop = clamped; }
          } else {
            node.scrollTop = clamped;
          }
        }
      }
      return readMetrics(win);
    }
    return null;
  }
}
