// EGDeskCardChromeA11y.sys.mjs (임시 이름: Lane A11Y card chrome bar keyboard and ARIA module)
//
// Side module for #egd-card-chrome-layer (EGDeskCardChromeLayer.sys.mjs). It only reads and decorates the
// chrome layer's own DOM; it never starts a move or a resize and never touches card content:
//   - the move grip is a named button with the same role description and key hint the in-card window header
//     carried at 2732dac1; its arrow keys are handled by the surface's window-header keys (UX-05),
//   - each bar is one toolbar named with the card title; its window buttons are one Tab stop with arrow keys
//     (EGDeskFocusNavigation.bindToolbar, the project's own roving toolbar),
//   - the layer sits before the canvas layer in the document and its items follow the cards' document order,
//     so Tab reaches every card's bar in card order,
//   - when a control the keyboard just used leaves the layer (card folded, pinned, closed), focus is handed
//     on to the control that took its place instead of falling back to the page, and goes back to the bar
//     when a folded card is opened again by keyboard,
//   - when a focus view that the keyboard opened with the bar's maximize button ends by keyboard, focus
//     returns to that button (the in-card dot got it back at 2732dac1; the camera exit skips the surface's own restore).
//
// Gecko ChromeUtils.importESModule + Node.js ESM dual-compatible.

import { bindToolbar } from './EGDeskFocusNavigation.sys.mjs';

// 임시 이름: A11Y constants. '창 머리' and the key hint are the strings the in-card window header already had at
// 2732dac1 (SurfaceKeys.WINDOW_HEADER_KEY_HINT; a test pins them equal); '창 제어' is the bar's existing label.
export const CHROME_A11Y_GRIP_ROLE_DESCRIPTION = '창 머리';
export const CHROME_A11Y_GRIP_KEY_HINT = '방향키: 24px씩 옮기기 · Shift+방향키: 120px · Option+방향키: 1px(격자 해제) · Shift+Space: 선택에 더하기/빼기 · ⌘Z: 되돌리기';
export const CHROME_A11Y_BAR_LABEL = '창 제어';
export const CHROME_A11Y_GRIP_LABEL = '카드 이동';
export const CHROME_A11Y_FOCUS_MEMORY_MS = 3000;
export const CHROME_A11Y_RETURN_MEMORY_MS = 120000;

const ITEM_SELECTOR = '.egd-card-chrome-item';
const BUTTON_SELECTOR = '.egd-card-chrome-btn';
const GRIP_SELECTOR = '.egd-card-chrome-grip';
// 임시 이름 (Lane N4FIX2): 크롬 층이 옛 제목 줄에서 바로 옮겨 온 보드 메뉴(lane N4FIX). 바 안에 있을 때만 이 바의 항목이다.
const BOARD_MENU_CLASS = 'egd-desk-window-board-menu';
const MAX_HANDOFF_LOG = 200;
const CONTROL_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const safeActiveElement = (doc) => {
  try { return doc?.activeElement || null; } catch { return null; }
};
const safeContains = (parent, node) => {
  if (!parent || !node || typeof parent.contains !== 'function') return false;
  try { return parent.contains(node) === true; } catch { return false; }
};
const safeQueryAll = (root, sel) => {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  try { return Array.from(root.querySelectorAll(sel) || []); } catch { return []; }
};
const isDrawnControl = (el) => {
  if (!el || typeof el !== 'object') return false;
  try {
    if (typeof el.checkVisibility === 'function') return el.checkVisibility();
    if (typeof el.getClientRects === 'function') return el.getClientRects().length > 0;
    return true;
  } catch {
    return false;
  }
};

/**
 * 임시 이름 (Lane N4FIX2): 바의 roving 항목 = 바로 옮겨 온 보드 메뉴 + 창 단추, 문서 순서(보드 메뉴는 늘 창 단추 묶음 앞에 놓인다).
 * IE2E(93cf4ab2) 결함: 밀도 CSS(compact 의 pin·sidepanel·minimize, tight 의 max 까지, tight·narrow 의 보드 메뉴)는 hidden 속성 없이
 * display:none 으로 숨기므로, 그려지지 않는 항목은 목록에서 뺀다. 밀도가 바뀌어 다시 그려지면 목록에 돌아온다.
 * 그리기 정보가 없는 대역 문서(checkVisibility·getClientRects 없음)에서는 예전처럼 모두 넣는다.
 */
export function chromeBarRovingItems(bar) {
  const menus = safeQueryAll(bar, '.' + BOARD_MENU_CLASS);
  const buttons = safeQueryAll(bar, BUTTON_SELECTOR);
  return [...menus, ...buttons].filter(isDrawnControl);
}

/** 임시 이름 (Lane N4FIX2): roving 이 기억하는 마지막 항목의 열쇠. 목록이 줄거나 늘어도 같은 단추를 가리키게 위치가 아닌 이름으로. */
export function chromeBarRovingKey(el) {
  return el?.dataset?.chromeAction || (el?.classList?.contains?.(BOARD_MENU_CLASS) ? 'board-menu' : '');
}

// 임시 이름 (Lane A11YFOCUSKEEP): 크롬 바 roving 묶음에 속하는 제어(창 단추 또는 옮겨 온 보드 메뉴) 판별.
const isRovingControl = (el) => Boolean(el?.classList?.contains?.('egd-card-chrome-btn') || el?.classList?.contains?.(BOARD_MENU_CLASS));
const isDisabledControl = (el) => el?.disabled === true || el?.hasAttribute?.('disabled') === true;

/**
 * 임시 이름 (Lane A11YFOCUSKEEP): 포커스가 있던 바 단추가 밀도 변경(compact/tight/narrow) 등으로 그려지지 않게 되었을 때,
 * 같은 바에서 가장 가까운 그려진 roving 단추(모두 숨은 narrow 에서는 그려진 이동 손잡이)를 고른다.
 */
export function findNearestDrawnBarControl(bar, lostControl) {
  if (!bar || !lostControl) return null;
  const item = bar.closest?.(ITEM_SELECTOR);
  if (item && (isItemHiddenLike(item) || item.getAttribute?.('data-chrome-focus-excluded') === '1')) return null;
  const all = [
    ...Array.from(bar.querySelectorAll?.('.' + BOARD_MENU_CLASS) || []),
    ...Array.from(bar.querySelectorAll?.(BUTTON_SELECTOR) || []),
  ].filter(el => el === lostControl || (shown(el) && !isDisabledControl(el)));
  const isCandidate = (el) => Boolean(el) && el !== lostControl && shown(el) && isDrawnControl(el) && !isDisabledControl(el);
  const at = all.indexOf(lostControl);
  if (at >= 0) {
    for (let d = 1; d < all.length; d += 1) {
      if (at + d < all.length && isCandidate(all[at + d])) return all[at + d];
      if (at - d >= 0 && isCandidate(all[at - d])) return all[at - d];
    }
  } else {
    const first = all.find(isCandidate);
    if (first) return first;
  }
  const grip = bar.querySelector?.(GRIP_SELECTOR) || null;
  if (grip && grip !== lostControl && shown(grip) && isDrawnControl(grip) && grip.tabIndex >= 0) return grip;
  return null;
}

/** The toolbar name: the card title first, so several cards' bars are told apart. */
export function chromeBarLabel(title) {
  let raw = '';
  if (typeof title === 'string') raw = title;
  else if (title != null && typeof title !== 'symbol') {
    try { raw = String(title); } catch { raw = ''; }
  }
  const clean = raw.replace(CONTROL_BIDI_RE, '').replace(/[\uD800-\uDFFF]/gu, '').replace(/\s+/g, ' ').trim();
  return clean ? `${clean} ${CHROME_A11Y_BAR_LABEL}` : CHROME_A11Y_BAR_LABEL;
}

/**
 * Document order of the cards the layer serves: ids of the layer's direct card children, then any extra ids
 * (a card shown full screen outside the layer) in the order given.
 */
export function cardOrderIds(layer, extraIds = []) {
  const ids = [];
  let kids = [];
  try { kids = Array.from(layer?.children || []); } catch { kids = []; }
  for (const child of kids) {
    try {
      if (child?.classList?.contains?.('egd-canvas-card') && child.id) ids.push(child.id);
    } catch {}
  }
  for (const id of Array.isArray(extraIds) ? extraIds : []) if (id && !ids.includes(id)) ids.push(id);
  return ids;
}

/**
 * Items sorted by card order; items of cards the order does not know keep their relative place at the end.
 * `firstId` (the card shown full screen) goes in front of all the others.
 */
export function sortChromeItems(items, orderIds, opts = {}) {
  const { firstId = null } = opts && typeof opts === 'object' ? opts : {};
  const list = Array.isArray(items) ? items : [];
  const order = Array.isArray(orderIds) ? orderIds : [];
  const rank = new Map(order.map((id, index) => [id, index]));
  const keyed = list.map((item, index) => ({
    item,
    index,
    rank: firstId && item?.dataset?.cardId === firstId ? -1
      : rank.has(item?.dataset?.cardId) ? rank.get(item.dataset.cardId) : Number.MAX_SAFE_INTEGER,
  }));
  keyed.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return keyed.map(entry => entry.item);
}

function shown(node) {
  try {
    return Boolean(node) && node.isConnected !== false && !node.closest?.('[hidden], [data-chrome-soft-hidden="1"]'); // 임시 이름 (Lane PERFCHROME): 화면 밖 표시도 숨김
  } catch {
    return false;
  }
}

// 임시 이름 (Lane PERFCHROME): 크롬 층 플래그 EGDESK_CARD_CHROME_PARTIAL_SYNC 켜짐에서 화면 밖 항목은 hidden 속성 대신
// data-chrome-soft-hidden="1" 로 숨긴다. 이 모듈의 판정에서는 hidden 과 같이 다룬다(꺼짐에서는 이 표시가 붙지 않는다).
const isItemHiddenLike = (item) => {
  try {
    return item?.hidden === true || item?.getAttribute?.('data-chrome-soft-hidden') === '1';
  } catch {
    return true;
  }
};

/**
 * True when keyboard focus has no home: nothing focused, the page body, a detached node, or the very control
 * the layer has just hidden (the layer hides before the browser moves focus away).
 */
export function focusIsLost(doc, lastControl = null) {
  const active = safeActiveElement(doc);
  let body = null, docEl = null;
  try { body = doc?.body; docEl = doc?.documentElement; } catch {}
  if (!active || active === body || active === docEl) return true;
  try { if (active.isConnected === false) return true; } catch { return true; }
  return Boolean(lastControl) && active === lastControl && (!shown(lastControl) || !isDrawnControl(lastControl));
}

/**
 * Where keyboard focus goes when the control it was on left the layer. Pure decision over the live DOM:
 *   1. the same control, still (or again) in the layer,
 *   2. a folded card: its tile (a focusable group; Enter on it opens the card again),
 *   3. a card pinned beside the canvas: its own pin control,
 *   4. a card that is gone: the grip of the nearest bar that is left (the one after it first).
 * `key` is a data-chrome-action value or 'grip'. Returns { element, via, returnKey? } or null.
 */
export function planFocusHandoff(opts = {}) {
  const { doc, host, cardId, key, order = [] } = opts && typeof opts === 'object' ? opts : {};
  if (!doc || !host || !cardId) return null;
  const items = safeQueryAll(host, ITEM_SELECTOR);
  const itemOf = id => items.find(item => item?.dataset?.cardId === id && !isItemHiddenLike(item) && item.getAttribute?.('data-chrome-focus-excluded') !== '1') || null;
  const own = itemOf(cardId);
  if (own) {
    const same = key === 'grip'
      ? own.querySelector?.(GRIP_SELECTOR)
      : key === 'board-menu'
        ? own.querySelector?.('.' + BOARD_MENU_CLASS)
        : safeQueryAll(own, BUTTON_SELECTOR).find(btn => btn?.dataset?.chromeAction === key && shown(btn) && isDrawnControl(btn) && !isDisabledControl(btn));
    if (same && shown(same) && isDrawnControl(same) && !isDisabledControl(same)) return { element: same, via: 'same-control' };
  }
  let card = null;
  try { card = doc.getElementById?.(cardId) || null; } catch { card = null; }
  if (card && card.isConnected !== false && card.hidden !== true) {
    if (card.classList?.contains?.('egd-card-collapsed')) {
      const tile = card.querySelector?.('.egd-minimized-tile') || null;
      return shown(tile) ? { element: tile, via: 'tile', returnKey: 'minimize' } : null;
    }
    if (card.classList?.contains?.('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') {
      const pin = card.querySelector?.('.egd-desk-window-pin-side, [data-testid="window-pin-side-dock"]') || null;
      if (shown(pin)) return { element: pin, via: 'side-dock-pin' };
    }
    return null;
  }
  const safeOrder = Array.isArray(order) ? order : [];
  const at = safeOrder.indexOf(cardId);
  if (at < 0) return null;
  for (const id of [...safeOrder.slice(at + 1), ...safeOrder.slice(0, at).reverse()]) {
    const grip = itemOf(id)?.querySelector?.(GRIP_SELECTOR) || null;
    if (grip && shown(grip) && isDrawnControl(grip)) return { element: grip, via: 'neighbor-grip' };
  }
  return null;
}

function setAttr(node, name, value) {
  try {
    if (node?.getAttribute?.(name) !== value) node?.setAttribute?.(name, value);
  } catch {}
}

/** Role, name and key hint of one move grip (idempotent). */
export function decorateChromeGrip(grip) {
  if (!grip) return;
  setAttr(grip, 'role', 'button');
  setAttr(grip, 'aria-roledescription', CHROME_A11Y_GRIP_ROLE_DESCRIPTION);
  setAttr(grip, 'aria-description', CHROME_A11Y_GRIP_KEY_HINT);
  try {
    if (!grip.getAttribute?.('aria-label')) grip.setAttribute?.('aria-label', CHROME_A11Y_GRIP_LABEL);
  } catch {}
}

function tryFocus(element) {
  try { element.focus({ preventScroll: true }); } catch { try { element.focus(); } catch { /* not focusable now */ } }
}

/**
 * Attach the A11Y module to the chrome layer host. Returns { runPass, getState, destroy } or null.
 * options: window, document, host (#egd-card-chrome-layer), layer (#egd-canvas-layer),
 *          bindToolbar (test seam), now (test seam).
 */
export function attachCardChromeA11y(opts = {}) {
  const {
    window: win,
    document: doc,
    host,
    layer,
    bindToolbar: bind = bindToolbar,
    now = () => Date.now(),
  } = opts && typeof opts === 'object' ? opts : {};
  if (!doc || !host || !layer) return null;

  let destroyed = false;
  let queued = false;
  let running = false;
  let lastInputKeyboard = false;
  let activeBarFocus = null; // 임시 이름 (Lane A11YFOCUSKEEP): { item, bar, element } 현재 바 roving 안에 포커스가 있던 제어
  let focusMemory = null; // { cardId, key, element, at, order } the chrome control that last had focus
  let returnMemory = null; // { cardId, key, element, at } where a hand-off went to a place that the person may leave again
  let focusViewOpener = null; // { cardId } a focus view that the keyboard opened with the bar's maximize button
  const pressedByCard = new Map(); // cardId -> the maximize button was pressed at the last pass
  const handoffLog = [];
  const pushHandoff = (entry) => {
    handoffLog.push(entry);
    if (handoffLog.length > MAX_HANDOFF_LOG) handoffLog.splice(0, handoffLog.length - MAX_HANDOFF_LOG);
  };
  const safeNow = () => {
    try { const t = now(); return Number.isFinite(t) ? t : NaN; } catch { return NaN; }
  };

  const ObserverCtor = win?.MutationObserver || (typeof globalThis.MutationObserver === 'function' ? globalThis.MutationObserver : null);
  const itemList = () => safeQueryAll(host, ITEM_SELECTOR);
  const focusInHost = () => {
    const active = safeActiveElement(doc);
    return Boolean(active) && safeContains(host, active);
  };

  const decorateHost = () => {
    try {
      setAttr(host, 'role', 'group');
      // The layer comes before the canvas layer in the document: bars are the first Tab stops, in card order.
      const parent = host.parentNode;
      if (parent && layer.parentNode === parent && !focusInHost()) {
        const kids = Array.from(parent.children || []);
        if (kids.indexOf(host) > kids.indexOf(layer)) parent.insertBefore(host, layer);
      }
    } catch {}
  };

  const reorderItems = () => {
    try {
      const items = itemList();
      if (items.length < 2) return;
      const fullscreenId = items.find(item => item?.dataset?.fullscreen === '1')?.dataset?.cardId || null;
      const sorted = sortChromeItems(items, cardOrderIds(layer, fullscreenId ? [fullscreenId] : []), { firstId: fullscreenId });
      if (sorted.every((item, index) => item === items[index])) return;
      // The item that holds focus is never moved (moving a node drops its focus): the others are put before or after it.
      const active = safeActiveElement(doc);
      const pivot = items.find(item => safeContains(item, active)) || null;
      let afterPivot = false;
      for (const item of sorted) {
        if (item === pivot) { afterPivot = true; continue; }
        if (pivot && !afterPivot) host.insertBefore(item, pivot); else host.appendChild(item);
      }
    } catch {}
  };

  const decorateItems = () => {
    for (const item of itemList()) {
      try {
        const excluded = item.getAttribute?.('data-chrome-focus-excluded') === '1'; // 임시 이름 (Lane FOCUSTAB)
        const grip = item.querySelector?.(GRIP_SELECTOR);
        decorateChromeGrip(grip);
        const bar = item.querySelector?.('.egd-card-chrome-bar');
        if (!bar) continue;
        const title = item.querySelector?.('.egd-card-chrome-title')?.textContent || '';
        try {
          bind(bar, { label: chromeBarLabel(title), selector: BUTTON_SELECTOR, items: chromeBarRovingItems, itemKey: chromeBarRovingKey }); // 임시 이름 (Lane N4FIX2): items·itemKey
        } catch { /* a stand-in document without what the toolbar binder needs */ }
        if (excluded) {
          if (grip) {
            try { grip.tabIndex = -1; } catch {}
            setAttr(grip, 'tabindex', '-1');
          }
          // 임시 이름 (FOCUSTAB 병합, N4FIX2 계약): roving 묶음에 든 옮긴 보드 메뉴도 함께 뺀다.
          const excludedControls = new Set([...safeQueryAll(bar, BUTTON_SELECTOR), ...safeQueryAll(bar, '.' + BOARD_MENU_CLASS)]);
          for (const btn of excludedControls) {
            try { btn.tabIndex = -1; } catch {}
            setAttr(btn, 'tabindex', '-1');
          }
        }
      } catch {}
    }
  };

  // 임시 이름 (Lane A11YFOCUSKEEP): 포커스가 있던 바 단추가 밀도 변경(display:none) 등으로 그려지지 않게 되면,
  // 포커스가 그 바 안에 있었고 키보드 사용자일 때만 같은 바의 가장 가까운 그려진 단추(새 정지점)로 옮긴다.
  const keepBarFocus = () => {
    try {
      const active = safeActiveElement(doc);
      let candidate = activeBarFocus;
      if (!candidate && active && safeContains(host, active) && isRovingControl(active)) {
        const item = active.closest?.(ITEM_SELECTOR);
        const bar = active.closest?.('.egd-card-chrome-bar');
        if (item && bar) candidate = { item, bar, element: active };
      }
      if (!candidate) return;
      const { item, bar, element } = candidate;
      if (!lastInputKeyboard) {
        if (!shown(element) || !isDrawnControl(element)) activeBarFocus = null;
        return;
      }
      if (!item?.isConnected || !bar?.isConnected || !safeContains(host, bar)) {
        activeBarFocus = null;
        return;
      }
      if (isItemHiddenLike(item) || item.getAttribute?.('data-chrome-focus-excluded') === '1' || !shown(bar) || !isDrawnControl(bar)) {
        activeBarFocus = null;
        return;
      }
      const stillOnElement = active === element;
      const dropped = !active || active === doc.body || active === doc.documentElement || active.isConnected === false;
      if (!stillOnElement && !dropped) {
        activeBarFocus = null;
        return;
      }
      if (shown(element) && isDrawnControl(element)) {
        if (dropped) activeBarFocus = null;
        return;
      }
      const next = findNearestDrawnBarControl(bar, element);
      activeBarFocus = null;
      if (!next) return;
      if (isRovingControl(next)) {
        for (const ctrl of chromeBarRovingItems(bar)) {
          try { ctrl.tabIndex = ctrl === next ? 0 : -1; } catch {}
        }
      }
      tryFocus(next);
      const cardId = item.dataset?.cardId || '';
      const fromKey = chromeBarRovingKey(element);
      const toKey = next.classList?.contains?.('egd-card-chrome-grip') ? 'grip' : chromeBarRovingKey(next);
      pushHandoff({ cardId, key: fromKey, to: toKey, via: 'bar-density-keep' });
    } catch {
      activeBarFocus = null;
    }
  };

  const handOffFocus = () => {
    const t = safeNow();
    if (!lastInputKeyboard || !Number.isFinite(t)) return;
    if (focusMemory && Number.isFinite(focusMemory.at) && t >= focusMemory.at && t - focusMemory.at <= CHROME_A11Y_FOCUS_MEMORY_MS && focusIsLost(doc, focusMemory.element)) {
      const memory = focusMemory;
      const plan = planFocusHandoff({ doc, host, cardId: memory.cardId, key: memory.key, order: memory.order });
      if (plan?.element) {
        focusMemory = null;
        tryFocus(plan.element);
        pushHandoff({ cardId: memory.cardId, key: memory.key, via: plan.via });
        returnMemory = plan.returnKey ? { cardId: memory.cardId, key: plan.returnKey, element: plan.element, at: t } : null;
        return;
      }
    }
    if (returnMemory && Number.isFinite(returnMemory.at) && t >= returnMemory.at && t - returnMemory.at <= CHROME_A11Y_RETURN_MEMORY_MS && focusIsLost(doc, returnMemory.element)) {
      const memory = returnMemory;
      const plan = planFocusHandoff({ doc, host, cardId: memory.cardId, key: memory.key, order: [] });
      if (plan?.via === 'same-control') {
        returnMemory = null;
        tryFocus(plan.element);
        pushHandoff({ cardId: memory.cardId, key: memory.key, via: 'return-to-bar' });
      }
    }
  };

  // The surface's camera exit skips its own focus restore, so keyboard focus is put back on the opener here.
  const trackFocusView = () => {
    const seen = new Set();
    for (const item of itemList()) {
      try {
        const cardId = item.dataset?.cardId;
        const button = item.querySelector?.('[data-chrome-action="maximize"]');
        if (!cardId || !button) continue;
        seen.add(cardId);
        const pressed = button.getAttribute?.('aria-pressed') === 'true';
        const was = pressedByCard.get(cardId) === true;
        pressedByCard.set(cardId, pressed);
        if (pressed && !was) {
          focusViewOpener = lastInputKeyboard && focusMemory?.cardId === cardId && focusMemory.key === 'maximize' ? { cardId } : null;
        } else if (!pressed && was && focusViewOpener?.cardId === cardId) {
          focusViewOpener = null;
          if (lastInputKeyboard && safeActiveElement(doc) !== button) {
            tryFocus(button);
            pushHandoff({ cardId, key: 'maximize', via: 'focus-view-exit' });
          }
        }
      } catch {}
    }
    for (const id of Array.from(pressedByCard.keys())) if (!seen.has(id)) pressedByCard.delete(id);
  };

  const runPass = () => {
    queued = false;
    if (destroyed || running) return;
    running = true;
    try {
      decorateHost();
      reorderItems();
      decorateItems();
      keepBarFocus();
      trackFocusView();
      handOffFocus();
    } finally {
      running = false;
    }
  };

  const schedule = () => {
    if (destroyed || queued) return;
    queued = true;
    Promise.resolve().then(runPass);
  };

  const onFocusIn = (ev) => {
    if (destroyed || !ev || typeof ev !== 'object') return;
    let target;
    try { target = ev.target; } catch { return; }
    if (!target || typeof target !== 'object') {
      activeBarFocus = null;
      return;
    }
    try {
      const item = target.closest?.(ITEM_SELECTOR);
      if (item && safeContains(host, target)) {
        const bar = target.closest?.('.egd-card-chrome-bar') || null;
        activeBarFocus = bar && isRovingControl(target) ? { item, bar, element: target } : null;
        const cardId = item.dataset?.cardId || '';
        const key = target.classList?.contains?.('egd-card-chrome-grip') ? 'grip' : chromeBarRovingKey(target);
        const t = safeNow();
        if (cardId && key && Number.isFinite(t)) focusMemory = { cardId, key, element: target, at: t, order: cardOrderIds(layer) };
        return;
      }
      activeBarFocus = null;
      // Focus went somewhere that is not the layer: the way back to the bar is only for a hand-off that is still untouched.
      if (returnMemory && target !== returnMemory.element && !safeContains(returnMemory.element, target)) returnMemory = null;
    } catch {
      activeBarFocus = null;
    }
  };
  // 임시 이름 (Lane A11YFOCUSKEEP): 그려지지 않게 된 단추에서 브라우저가 포커스를 먼저 뺐을 때만 바 안 포커스 기록을 유지하고 패스를 예약한다.
  const onFocusOut = (ev) => {
    if (destroyed || !ev || typeof ev !== 'object') return;
    try {
      const target = ev.target;
      const relatedTarget = ev.relatedTarget;
      const stillVisible = shown(target) && isDrawnControl(target);
      if (!relatedTarget && stillVisible && focusMemory?.element === target) focusMemory = null;
      if (!activeBarFocus || target !== activeBarFocus.element) return;
      if (relatedTarget || stillVisible) {
        activeBarFocus = null;
        return;
      }
      schedule();
    } catch {
      activeBarFocus = null;
    }
  };
  const onKeyDown = () => {
    if (destroyed) return;
    lastInputKeyboard = true;
    // The memory is the last use of the control, not the moment it got focus.
    const t = safeNow();
    if (focusMemory && Number.isFinite(t) && safeActiveElement(doc) === focusMemory.element) focusMemory.at = t;
  };
  const onPointer = () => {
    if (destroyed) return;
    lastInputKeyboard = false;
  };

  try { doc.addEventListener?.('focusin', onFocusIn, true); } catch {}
  try { doc.addEventListener?.('focusout', onFocusOut, true); } catch {}
  try { win?.addEventListener?.('keydown', onKeyDown, true); } catch {}
  try { win?.addEventListener?.('mousedown', onPointer, true); } catch {}
  try { win?.addEventListener?.('pointerdown', onPointer, true); } catch {}

  let observer = null;
  if (typeof ObserverCtor === 'function') {
    try {
      observer = new ObserverCtor(schedule);
      // What changes which controls exist or show; the style writes of every camera frame are not watched.
      observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-pressed', 'data-chrome-density'], characterData: true }); // 임시 이름 (Lane N4FIX2): 밀도가 바뀌면 그려진 단추가 바뀐다
    } catch {
      observer = null;
    }
  }

  runPass();

  return {
    runPass,
    getState: () => ({ handoffs: handoffLog.slice(), hasFocusMemory: Boolean(focusMemory), hasReturnMemory: Boolean(returnMemory) }),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      activeBarFocus = null;
      focusMemory = null;
      returnMemory = null;
      focusViewOpener = null;
      pressedByCard.clear();
      try { observer?.disconnect(); } catch { /* already gone */ }
      try { doc.removeEventListener?.('focusin', onFocusIn, true); } catch {}
      try { doc.removeEventListener?.('focusout', onFocusOut, true); } catch {}
      try { win?.removeEventListener?.('keydown', onKeyDown, true); } catch {}
      try { win?.removeEventListener?.('mousedown', onPointer, true); } catch {}
      try { win?.removeEventListener?.('pointerdown', onPointer, true); } catch {}
    },
  };
}
