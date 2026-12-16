/**
 * EGDeskCardScrollChild.sys.mjs
 *
 * Minimal, zero-content-exposure JSWindowActorChild for EG-Desk Option A
 * right-side scroll rail on remote Browser Cards (`web`, `file`).
 *
 * Strictly exposes only 3 clamped scroll numbers (`scrollTop`, `scrollHeight`,
 * `clientHeight`) and numeric scroll positioning — never reads page text,
 * URLs, cookies, or DOM nodes.
 *
 * Desk-mode wheel lock: one instance of this actor lives in EVERY frame of a
 * Browser Card page (top document, same-process iframes and out-of-process
 * iframes alike; the registration sets `allFrames`). Each instance locks and
 * un-hides only its own document. The parent tells the frames that exist when
 * the lock changes (`SetWheelLock`); frames and documents that appear later
 * read the browser ids the parent published (see EGDeskCardScrollFrames).
 * A page outside a locked Browser Card is never touched.
 */

import { SET_WHEEL_LOCK_MESSAGE, WHEEL_LOCK_SHARED_KEY, WHEEL_LINE_PASS_SHARED_KEY, isBrowserWheelLocked, isWheelLinePassOn } from './EGDeskCardScrollFrames.sys.mjs';

const MAX_CANDIDATE_NODES = 180;
const SCROLL_EPSILON = 4;
const HIDE_SCROLLBAR_SHEET_URI = 'data:text/css;charset=utf-8,*%7Bscrollbar-width%3Anone!important%3B%7D';

function isVerticallyScrollableStyle(overflowY) {
  return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
}

function finitePx(value) {
  try {
    const num = Number(value);
    return Number.isFinite(num) ? num : 0;
  } catch { return 0; }
}

function parseScrollNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const num = Number(raw);
    return Number.isFinite(num) ? num : NaN;
  }
  return NaN;
}

function findPrimaryScroller(win) {
  let doc = null;
  try { doc = win?.document || null; } catch { return null; }
  if (!doc) return null;
  let root = null;
  try { root = doc.scrollingElement || doc.documentElement || doc.body || null; } catch { root = null; }
  if (root && (finitePx(root.scrollHeight) - finitePx(root.clientHeight)) > SCROLL_EPSILON) {
    return { kind: 'root', node: root };
  }
  // App-shell pages (e.g., height: 100vh with an inner overflow:auto scroller)
  let body = null;
  try { body = doc.body || null; } catch { body = null; }
  if (!body) return root ? { kind: 'root', node: root } : null;
  let best = null;
  let bestArea = 0;
  let checked = 0;
  try {
    if (typeof doc.createTreeWalker === 'function') {
      const walker = doc.createTreeWalker(body, 1 /* NodeFilter.SHOW_ELEMENT */);
      let node = walker?.nextNode?.();
      while (node && checked < MAX_CANDIDATE_NODES) {
        checked += 1;
        const ch = finitePx(node.clientHeight);
        const cw = finitePx(node.clientWidth);
        const sh = finitePx(node.scrollHeight);
        if (ch >= 80 && cw >= 120 && (sh - ch) > SCROLL_EPSILON) {
          let ov = '';
          try { ov = win.getComputedStyle(node)?.overflowY || ''; } catch {}
          if (isVerticallyScrollableStyle(ov)) {
            const area = cw * ch;
            if (Number.isFinite(area) && area > bestArea) {
              bestArea = area;
              best = node;
            }
          }
        }
        node = walker.nextNode();
      }
    }
  } catch {}
  if (best) return { kind: 'element', node: best };
  return root ? { kind: 'root', node: root } : null;
}

function readMetrics(win) {
  const target = findPrimaryScroller(win);
  if (!target?.node) {
    return { scrollTop: 0, scrollHeight: 0, clientHeight: 0, maxScroll: 0, scrollable: false };
  }
  const node = target.node;
  const clientHeight = Math.max(0, Math.round(finitePx(node.clientHeight)));
  const scrollHeight = Math.max(clientHeight, Math.round(finitePx(node.scrollHeight)));
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  const scrollTop = Math.max(0, Math.min(maxScroll, Math.round(finitePx(node.scrollTop))));
  return {
    scrollTop,
    scrollHeight,
    clientHeight,
    maxScroll,
    scrollable: maxScroll > SCROLL_EPSILON,
  };
}

export class EGDeskCardScrollChild extends JSWindowActorChild {
  // The state asked for last (by the parent or the published set). Applying it
  // is level-triggered: every call re-asserts it on the document that is
  // current NOW, because a frame can swap in a new document without a new
  // actor (a same-origin iframe leaving its initial about:blank, document.write).
  #wheelLocked = false;
  #wheelListener = null;
  #listenerAttached = false;
  // The document this actor last loaded the hide-scrollbar sheet into (a
  // sheet belongs to one document, so a replaced document needs it again).
  #sheetDocument = null;

  #safeContentWindow() {
    try { return this.contentWindow || null; } catch { return null; }
  }

  #applyScrollbarSheet(win, hide) {
    const wu = win?.windowUtils;
    if (wu && typeof wu.loadSheetUsingURIString === 'function') {
      const sheetType = wu.USER_SHEET ?? 1;
      try {
        if (hide) wu.loadSheetUsingURIString(HIDE_SCROLLBAR_SHEET_URI, sheetType);
        else wu.removeSheetUsingURIString(HIDE_SCROLLBAR_SHEET_URI, sheetType);
      } catch {
        // Loading a sheet that is already there (or removing one that is not)
        // throws: this document already is in the wanted state.
      }
      return true;
    }
    // Fallback only when the windowUtils sheet API is unavailable.
    try {
      const doc = win?.document;
      const id = '__egdesk-hide-desk-scrollbar';
      const existing = doc?.getElementById?.(id);
      if (hide) {
        if (existing) return true;
        if (!doc?.head) return false;
        const st = doc.createElement('style');
        st.id = id;
        st.textContent = '*{scrollbar-width:none!important;}';
        doc.head.appendChild(st);
        return true;
      }
      if (existing) existing.remove();
      return true;
    } catch {
      return false;
    }
  }

  // `force` re-asserts even when this actor believes nothing changed (lock
  // messages and document events); the scroll-rail metrics poll does not.
  #syncHideNativeScrollbar(hide, force = false) {
    const next = hide === true;
    const win = this.#safeContentWindow();
    if (!win) {
      if (!next) this.#sheetDocument = null;
      return;
    }
    let doc = null;
    try { doc = win.document; } catch {}
    if (!force && next && this.#sheetDocument === doc) return;
    if (!force && !next && this.#sheetDocument === null) return;
    const applied = this.#applyScrollbarSheet(win, next);
    this.#sheetDocument = next ? (applied ? doc : null) : null;
  }

  #syncWheelLock(locked) {
    const next = locked === true;
    this.#wheelLocked = next;
    if (!next && !this.#listenerAttached && this.#sheetDocument === null) {
      // Nothing of ours is on this page (never locked, or no window yet): a
      // release has nothing to undo and must not touch it.
      return;
    }
    this.#syncHideNativeScrollbar(next, true);
    const win = this.#safeContentWindow();
    if (!win) {
      if (!next) {
        this.#listenerAttached = false;
        this.#sheetDocument = null;
      }
      return;
    }
    if (next) {
      if (!this.#wheelListener) {
        this.#wheelListener = (ev) => {
          if (!this.#wheelLocked) return;
          // 임시 이름 (레인 WHEELDEV): deltaMode 를 이 리스너에서 가장 먼저 읽는다(deltaX/deltaY 보다 앞).
          // 이 액터는 시스템 권한 코드라 dom.event.wheel-deltaMode-lines.disabled 개입을 받지 않는다(실측은 레인 보고).
          let deltaMode = 0;
          if (!ev) return;
          try { deltaMode = Number(ev.deltaMode) || 0; } catch {}
          try { if (ev.ctrlKey || ev.metaKey) return; } catch { return; }
          // 켬(EGDESK_WHEEL_BY_INPUT / egdesk.wheelByInput)일 때만: 줄(LINE)·쪽(PAGE) 휠(일반 마우스)은 막지 않아
          // 페이지가 포인터 아래를 스스로 스크롤한다. 정밀(PIXEL) 휠은 아래처럼 막는다(캔버스 이동). 꺼짐 = 모두 막음(지금 그대로).
          if ((deltaMode === 1 || deltaMode === 2) && this.#linePassOn()) return;
          // Prevent remote APZ from scrolling the page while the Browser Card
          // is in Desk Mode (non-Focus). Chrome's parent listener pans canvas.
          // The same listener in an iframe keeps that iframe from scrolling on its own.
          try { ev.preventDefault(); } catch {}
        };
      }
      // Adding the same listener again is a no-op, so this also repairs a
      // listener a page removed (document.open()).
      try { win.addEventListener('wheel', this.#wheelListener, { passive: false, capture: true }); this.#listenerAttached = true; } catch {}
    } else if (this.#wheelListener) {
      try { win.removeEventListener('wheel', this.#wheelListener, { capture: true }); } catch {}
      this.#listenerAttached = false;
    }
  }

  // 임시 이름 (레인 WHEELDEV): 크롬이 알린 켬 여부(EGDeskCardScrollFrames.publishWheelLinePass). 읽기 실패 = 꺼짐.
  #linePassOn() {
    try {
      return isWheelLinePassOn(Services.cpmm.sharedData.get(WHEEL_LINE_PASS_SHARED_KEY));
    } catch {
      return false;
    }
  }

  // The parent's published set: true / false, or null when it cannot be read.
  #readPublishedLock() {
    try {
      const browserId = this.browsingContext?.top?.browserId;
      return isBrowserWheelLocked(Services.cpmm.sharedData.get(WHEEL_LOCK_SHARED_KEY), browserId);
    } catch {
      return null;
    }
  }

  // A frame or document that appears while its Browser Card is wheel-locked
  // picks the lock up here. Nothing is asked of the parent and nothing is
  // sent: the parent published which browser ids are locked. Pages outside
  // such a card return at once. A lock a fresh document reads here is only
  // ever raised, never released: that is the parent's SetWheelLock.
  #adoptPublishedLock() {
    // A lock the parent already asked for (a message that arrived before this
    // frame had a window) counts as much as the published one.
    if (this.#wheelLocked || this.#readPublishedLock() === true) this.#syncWheelLock(true);
  }

  handleEvent(event) {
    let type = null, persisted = false;
    try {
      type = event?.type ?? null;
      persisted = event?.persisted === true;
    } catch { return; }
    if (type === 'pageshow') {
      if (!persisted) return;
      // Back from the back/forward cache: lock changes made while the page was
      // stored never reached it, so here the published set decides both ways.
      const published = this.#readPublishedLock();
      if (published !== null) this.#syncWheelLock(published);
      return;
    }
    this.#adoptPublishedLock();
  }

  didDestroy() {
    try { this.#syncWheelLock(false); } catch {}
    this.#wheelListener = null;
    this.#listenerAttached = false;
    this.#sheetDocument = null;
  }

  receiveMessage(message) {
    let name, data;
    try {
      if (!message || typeof message !== 'object') return null;
      name = message.name;
      data = message.data;
    } catch { return null; }
    if (typeof name !== 'string') return null;
    if (name === SET_WHEEL_LOCK_MESSAGE) {
      // Remembered even when this frame has no window yet; applied when it has.
      let locked = false;
      try { locked = data?.locked === true; } catch { locked = false; }
      this.#syncWheelLock(locked);
      return { ok: true, locked: this.#wheelLocked };
    }
    const win = this.#safeContentWindow();
    if (!win) {
      return { scrollTop: 0, scrollHeight: 0, clientHeight: 0, maxScroll: 0, scrollable: false };
    }
    if (name === 'EGDeskCardScroll:Metrics') {
      let hide = null;
      try { if (typeof data?.hideNativeScrollbar === 'boolean') hide = data.hideNativeScrollbar; } catch {}
      if (hide !== null) this.#syncHideNativeScrollbar(hide);
      return readMetrics(win);
    }
    if (name === 'EGDeskCardScroll:Scroll') {
      const target = findPrimaryScroller(win);
      if (target?.node) {
        const node = target.node;
        const maxScroll = Math.max(0, finitePx(node.scrollHeight) - finitePx(node.clientHeight));
        let mode = 'to', rawValue = NaN;
        try {
          mode = data?.mode === 'by' ? 'by' : 'to';
          rawValue = parseScrollNumber(data?.value);
        } catch { rawValue = NaN; }
        if (Number.isFinite(rawValue)) {
          const nextTop = mode === 'by'
            ? finitePx(node.scrollTop) + rawValue
            : rawValue;
          const clamped = Math.max(0, Math.min(maxScroll, Math.round(nextTop)));
          if (target.kind === 'root') {
            try { win.scrollTo({ top: clamped, behavior: 'instant' }); } catch { try { node.scrollTop = clamped; } catch {} }
          } else {
            try { node.scrollTop = clamped; } catch {}
          }
        }
      }
      return readMetrics(win);
    }
    return null;
  }
}
