// EGDeskFocusStage: crisp native 1x Focus Mode framing & smooth ease-out camera
// transitions (honoring prefers-reduced-motion: reduce), preserving original canvas
// card coordinates immutably and sharing remaining viewport width with Side-Dock.

export const FOCUS_STAGE_CLASS = 'egd-card-focus-stage';
export const FOCUS_FRAMED_CLASS = 'egd-card-focus-framed';
export const FOCUS_CAPSULE_ID = 'egd-focus-capsule';
export const FOCUS_SPLIT_CLASS = 'egd-card-focus-split';
export const FOCUS_SPLIT_SECONDARY_CLASS = 'egd-card-focus-split-secondary';
export const FOCUS_SPLIT_ACTIVE_PANE_ATTR = 'data-focus-pane-active';
export const FOCUS_TRANSITION_CLASS = 'egd-focus-transitioning';
export const FOCUS_TRANSITION_MS = 220;
export const FOCUS_SPLIT_MIN_RATIO = 0.25;
export const FOCUS_SPLIT_MAX_RATIO = 0.75;
export const FOCUS_SPLIT_DEFAULT_RATIO = 0.5;
export const FOCUS_SPLIT_DIVIDER_PX = 8;

export const FOCUS_STAGE_TEXT = Object.freeze({
  exitLabel: '집중 보기 종료',
  exitTitle: '집중 보기 종료 (Esc)',
  sideDockToggleLabel: '사이드 패널',
  sideDockToggleTitle: '사이드 고정 패널 열기/접기 (⌘⇧\\)',
  switcherLabel: '집중 보기 카드 전환',
  switcherTitle: '다른 카드로 집중 보기 전환',
  switcherMenuLabel: '열린 카드 목록',
  switcherEmpty: '전환할 다른 카드가 없습니다.',
  splitOpenLabel: '+ 분할 보기',
  splitOpenTitle: '다른 카드를 나란히 2분할로 봅니다',
  splitCloseLabel: '분할 닫기',
  splitCloseTitle: '2분할 보기를 닫고 1개 카드로 돌아갑니다',
  splitSwapLabel: '좌우 전환',
  splitSwapTitle: '분할된 두 카드의 좌우 위치를 바꿉니다',
  splitMenuLabel: '나란히 볼 카드 선택',
  splitEmpty: '분할할 다른 열린 카드가 없습니다.',
  splitDividerLabel: '분할 화면 비율 조절',
});

/**
 * True for user-triggered Focus Mode (`mode === 'focus'`) and green-dot Maximize
 * (`mode === 'maximized'`), excluding the first-run initial Browser screen (whose
 * camera fit contract is pinned).
 */
export function shouldUseCrispFocusStage({ mode = null, initialBrowserFocus = false } = {}) {
  return (mode === 'focus' || mode === 'maximized') && initialBrowserFocus !== true;
}

export function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/** Monotonic cubic ease-out: crisp deceleration, zero bounce or overshoot. */
export function easeOutCubic(t) {
  const u = clamp01(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

/**
 * Computes native 1x viewport framing for a focused canvas card at world origin (x, y).
 * Keeps card world origin fixed, temporarily matches card visual width/height to the
 * available safe rect (0px gutters, 1.0x crisp header/dots/text), and aligns the camera
 * so screen top-left lands exactly on (safe.left, safe.top).
 */
export function computeCrispFocusFrame(worldOrigin, safeRect) {
  const x = Number.isFinite(worldOrigin?.x) ? worldOrigin.x : 0;
  const y = Number.isFinite(worldOrigin?.y) ? worldOrigin.y : 0;
  const left = Number.isFinite(safeRect?.left) ? safeRect.left : 0;
  const top = Number.isFinite(safeRect?.top) ? safeRect.top : 0;
  const width = Math.max(320, Math.round(Number.isFinite(safeRect?.width) ? safeRect.width : 1280));
  const height = Math.max(240, Math.round(Number.isFinite(safeRect?.height) ? safeRect.height : 720));
  return {
    x,
    y,
    width,
    height,
    camera: {
      pan: { x: left - x, y: top - y },
      zoom: 1,
    },
  };
}

export function clampFocusSplitRatio(ratio) {
  const n = Number(ratio);
  if (!Number.isFinite(n)) return FOCUS_SPLIT_DEFAULT_RATIO;
  return Math.round(Math.max(FOCUS_SPLIT_MIN_RATIO, Math.min(FOCUS_SPLIT_MAX_RATIO, n)) * 1000) / 1000;
}

/**
 * Computes safe viewport-clamped bounds for Focus Mode popover menus
 * (`#egd-focus-split-menu` and `#egd-focus-switcher-menu`) sitting above `#egd-focus-capsule`,
 * respecting both right-docked and left-docked Side-Dock reserved insets.
 */
export function computeFocusPopoverClamp(viewportWidth = 1440, viewportHeight = 900, rightOffsetPx = 0, leftOffsetPx = 0) {
  const vw = Math.max(360, Math.round(Number.isFinite(viewportWidth) ? viewportWidth : 1440));
  const vh = Math.max(320, Math.round(Number.isFinite(viewportHeight) ? viewportHeight : 900));
  const rightOff = Number.isFinite(rightOffsetPx) ? Math.max(0, Math.round(rightOffsetPx)) : 0;
  const leftOff = Number.isFinite(leftOffsetPx) ? Math.max(0, Math.round(leftOffsetPx)) : 0;
  const maxWidth = Math.max(200, Math.min(320, vw - rightOff - leftOff - 36));
  const maxHeight = Math.max(160, Math.min(320, vh - 96));
  return {
    rightPx: 18 + rightOff,
    bottomPx: 58,
    maxWidth,
    maxHeight,
  };
}

/**
 * Computes safe horizontal placement & max-width bounds for `#egd-focus-capsule`
 * so it stays strictly inside the Focus stage safe span without overlapping a
 * left-docked or right-docked Side-Dock.
 */
export function computeFocusCapsuleLayout(viewportWidth = 1440, { left = 0, right = 0 } = {}) {
  const vw = Math.max(360, Math.round(Number.isFinite(viewportWidth) ? viewportWidth : 1440));
  const leftOff = Number.isFinite(left) ? Math.max(0, Math.round(left)) : 0;
  const rightOff = Number.isFinite(right) ? Math.max(0, Math.round(right)) : 0;
  const maxWidthPx = Math.max(200, vw - leftOff - rightOff - 36);
  const safeRightPx = vw - rightOff - 18;
  const safeLeftPx = Math.max(leftOff + 18, safeRightPx - maxWidthPx);
  return {
    rightPx: 18 + rightOff,
    maxWidthPx,
    safeLeftPx,
    safeRightPx,
  };
}

/**
 * Computes native 1x side-by-side 2-pane framing for Focus Mode Split View.
 * Primary stays at its world origin `(x, y)`; secondary sits directly to its right
 * separated by `dividerPx`, both at crisp 1.0x zoom inside `safeRect`.
 */
export function computeCrispFocusSplitFrames(worldOrigin, safeRect, ratio = FOCUS_SPLIT_DEFAULT_RATIO, dividerPx = FOCUS_SPLIT_DIVIDER_PX) {
  const x = Number.isFinite(worldOrigin?.x) ? worldOrigin.x : 0;
  const y = Number.isFinite(worldOrigin?.y) ? worldOrigin.y : 0;
  const left = Number.isFinite(safeRect?.left) ? safeRect.left : 0;
  const top = Number.isFinite(safeRect?.top) ? safeRect.top : 0;
  const totalW = Math.max(360, Math.round(Number.isFinite(safeRect?.width) ? safeRect.width : 1280));
  const totalH = Math.max(240, Math.round(Number.isFinite(safeRect?.height) ? safeRect.height : 720));
  const gap = Math.max(0, Math.round(Number.isFinite(dividerPx) ? dividerPx : FOCUS_SPLIT_DIVIDER_PX));
  const clampedRatio = clampFocusSplitRatio(ratio);
  const availW = Math.max(320, totalW - gap);
  const minPaneW = Math.min(240, Math.floor(availW / 2));
  const primaryW = Math.max(minPaneW, Math.min(availW - minPaneW, Math.round(availW * clampedRatio)));
  const secondaryW = Math.max(minPaneW, availW - primaryW);

  return {
    ratio: clampedRatio,
    primary: { x, y, width: primaryW, height: totalH },
    secondary: { x: x + primaryW + gap, y, width: secondaryW, height: totalH },
    divider: { left: left + primaryW, top, width: gap, height: totalH },
    camera: {
      pan: { x: left - x, y: top - y },
      zoom: 1,
    },
  };
}

/**
 * Pure predicate deciding whether a titlebar double-click should toggle 1.0x Focus Mode.
 * Ignores buttons, inputs, traffic lights, rename inputs, resize hits, Side-Dock pinned cards,
 * and board regions / joint-managed shells.
 */
export function isFocusTitlebarDblClickEligible(target, card) {
  if (!target || !card || card.isConnected === false) return false;
  if (card.classList?.contains?.('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') return false;
  if (card.classList?.contains?.('egd-board-region') || card.dataset?.jointManaged === 'true') return false;
  const blockedSelector = [
    'input',
    'textarea',
    'select',
    'button',
    'a',
    '[contenteditable="true"]',
    '[role="button"]',
    '[role="menuitem"]',
    '[data-no-window-drag="true"]',
    '.egd-card-dot',
    '.egd-card-dots-shell',
    '.egd-card-resize-hit',
    '.egd-card-omnibox',
    '.egd-resource-gadget',
    '.egd-desk-window-title-input',
    '.egd-board-rename-input',
  ].join(', ');
  if (typeof target.closest === 'function' && target.closest(blockedSelector)) return false;
  return true;
}

/**
 * IME-safe and macOS Option-key-safe keyboard shortcut resolver for Focus Split + Side-Dock workbench.
 * Returns 'primary' for Alt+1, 'secondary' for Alt+2, 'side-dock' for Alt+3, or null otherwise.
 */
export function focusSplitPaneKeyTarget(ev) {
  if (!ev || ev.isComposing || ev.keyCode === 229 || ev.repeat || ev.defaultPrevented) return null;
  if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return null;
  if (ev.code === 'Digit1' || ev.key === '1') return 'primary';
  if (ev.code === 'Digit2' || ev.key === '2') return 'secondary';
  if (ev.code === 'Digit3' || ev.key === '3') return 'side-dock';
  return null;
}

/**
 * Syncs `data-focus-pane-active="true"` on the active Focus Split pane or Side-Dock panel.
 */
export function syncFocusSplitActivePane(primaryCard, secondaryCard, activePane = null, sideDockPanel = null) {
  const apply = (node, active) => {
    if (!node) return;
    if (active) {
      if (typeof node.setAttribute === 'function') node.setAttribute(FOCUS_SPLIT_ACTIVE_PANE_ATTR, 'true');
      else if (node.dataset) node.dataset.focusPaneActive = 'true';
    } else {
      if (typeof node.removeAttribute === 'function') node.removeAttribute(FOCUS_SPLIT_ACTIVE_PANE_ATTR);
      if (node.dataset && 'focusPaneActive' in node.dataset) delete node.dataset.focusPaneActive;
    }
  };
  apply(primaryCard, activePane === 'primary');
  apply(secondaryCard, activePane === 'secondary');
  if (sideDockPanel) apply(sideDockPanel, activePane === 'side-dock');
}

/**
 * Focuses the most natural interactive editor/control inside a Focus Split pane card.
 */
export function focusBestElementInCard(card) {
  if (!card || card.isConnected === false) return false;
  const preferredSelectors = [
    '.cm-content[contenteditable="true"]',
    '.egd-codex-input',
    '.xterm-helper-textarea',
    'textarea:not([disabled])',
    'browser',
    '.egd-card-url',
    'input:not([disabled]):not([type="hidden"])',
    '[tabindex]:not([tabindex="-1"])',
    'button:not([disabled])',
  ];
  for (const sel of preferredSelectors) {
    let target = null;
    try { target = card.querySelector?.(sel) || null; } catch {}
    if (target && !target.hidden && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
        return true;
      } catch {}
    }
  }
  if (typeof card.focus === 'function') {
    try {
      card.focus({ preventScroll: true });
      return true;
    } catch {}
  }
  return false;
}

/**
 * Exponential zoom + screen-space linear pan camera interpolation (zero drift).
 */
export function interpolateFocusCamera(fromCamera, toCamera, t) {
  const u = easeOutCubic(t);
  const fromZoom = Math.max(0.001, Number(fromCamera?.zoom) || 1);
  const toZoom = Math.max(0.001, Number(toCamera?.zoom) || 1);
  const zoom = fromZoom * Math.pow(toZoom / fromZoom, u);
  const s = Math.abs(toZoom - fromZoom) > 1e-6
    ? (zoom - fromZoom) / (toZoom - fromZoom)
    : u;
  const fromX = Number(fromCamera?.pan?.x) || 0;
  const fromY = Number(fromCamera?.pan?.y) || 0;
  const toX = Number(toCamera?.pan?.x) || 0;
  const toY = Number(toCamera?.pan?.y) || 0;
  return {
    pan: {
      x: fromX + (toX - fromX) * s,
      y: fromY + (toY - fromY) * s,
    },
    zoom,
  };
}

/**
 * Bounded rAF camera glide controller for entering/exiting Focus Mode.
 * Cancels immediately if superseded or stopped; jumps in 0ms under reduced motion.
 */
export function createFocusAnimator({
  window: win = globalThis,
  document: doc = globalThis.document,
  prefersReducedMotion = () => false,
  applyCamera = () => {},
  onTransitionState = null,
  // 임시 이름 (Lane FOCUSFRAME): 전환 시계를 첫 그려지는 프레임(rAF)에서 시작하는 선택 옵션(기본 꺼짐).
  startOnFirstFrame = () => false,
  durationMs = FOCUS_TRANSITION_MS,
} = {}) {
  let rafId = 0;
  let active = false;

  const notifyTransitionState = (phase) => {
    if (typeof onTransitionState !== 'function') return;
    try { onTransitionState(phase); } catch {}
  };

  const cancel = () => {
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      try { win.cancelAnimationFrame(rafId); } catch {}
    }
    rafId = 0;
    if (active) {
      active = false;
      doc?.documentElement?.classList?.remove?.(FOCUS_TRANSITION_CLASS);
      notifyTransitionState('cancel');
    }
  };

  const animate = (fromCamera, toCamera, { onComplete = null, immediate = false } = {}) => {
    cancel();
    const rawDuration = Number(durationMs);
    const nonPositiveDuration = Number.isFinite(rawDuration) && rawDuration <= 0;
    const reduced = immediate === true || prefersReducedMotion() === true || nonPositiveDuration;
    const samePose = fromCamera
      && Math.abs((Number(fromCamera.zoom) || 1) - (Number(toCamera?.zoom) || 1)) < 0.001
      && Math.abs((Number(fromCamera.pan?.x) || 0) - (Number(toCamera?.pan?.x) || 0)) < 0.5
      && Math.abs((Number(fromCamera.pan?.y) || 0) - (Number(toCamera?.pan?.y) || 0)) < 0.5;
    if (reduced || samePose || !fromCamera || typeof win?.requestAnimationFrame !== 'function') {
      applyCamera(toCamera);
      try { onComplete?.(); } catch {}
      return false;
    }

    const clock = () => (typeof win?.performance?.now === 'function' ? win.performance.now() : Date.now());
    const initClock = clock();
    // 임시 이름 (Lane FOCUSFRAME): 기본 꺼짐. 켜면 첫 rAF 프레임 타임스탬프를 시작 시각으로 잡는다.
    const useFirstFrameClock = typeof startOnFirstFrame === 'function'
      ? startOnFirstFrame() === true
      : startOnFirstFrame === true;
    let startTime = null;
    const total = Math.max(16, rawDuration || FOCUS_TRANSITION_MS);
    const maxSameClockDrift = Math.max(total * 2, 1000);
    active = true;
    doc?.documentElement?.classList?.add?.(FOCUS_TRANSITION_CLASS);
    notifyTransitionState('start');

    const step = (timestamp) => {
      rafId = 0;
      if (!active) return;
      const hasRafTs = Number.isFinite(timestamp);
      const ts = hasRafTs ? timestamp : clock();
      if (startTime === null) {
        if (useFirstFrameClock) {
          startTime = ts;
        } else if (hasRafTs) {
          startTime = (Number.isFinite(initClock) && ts >= initClock && (ts - initClock) <= maxSameClockDrift)
            ? initClock
            : ts;
        } else {
          startTime = Number.isFinite(initClock) ? initClock : ts;
        }
      }
      const elapsed = Math.max(0, ts - startTime);
      const t = clamp01(elapsed / total);
      if (t >= 1) {
        active = false;
        doc?.documentElement?.classList?.remove?.(FOCUS_TRANSITION_CLASS);
        notifyTransitionState('settle');
        applyCamera(toCamera);
        try { onComplete?.(); } catch {}
        return;
      }
      notifyTransitionState('frame');
      applyCamera(interpolateFocusCamera(fromCamera, toCamera, t));
      rafId = win.requestAnimationFrame(step);
    };

    rafId = win.requestAnimationFrame(step);
    return true;
  };

  return {
    animate,
    cancel,
    isActive: () => active,
  };
}

/**
 * Shared roving highlight helper for Focus Capsule popovers (`#egd-focus-switcher-menu`
 * and `#egd-focus-split-menu`). Syncs `data-active="true|false"` and moves focus cleanly.
 */
export function syncFocusMenuActiveItem(items, index, { focus = true } = {}) {
  if (!Array.isArray(items) || !items.length) return -1;
  const clamped = ((index % items.length) + items.length) % items.length;
  for (let i = 0; i < items.length; i++) {
    const node = items[i];
    if (!node) continue;
    const isAct = i === clamped;
    if (node.dataset) node.dataset.active = String(isAct);
    node.setAttribute?.('data-active', String(isAct));
  }
  if (focus) items[clamped]?.focus?.({ preventScroll: true });
  return clamped;
}

/**
 * Compact Focus Mode Card Switcher pill + accessible menu popover.
 * Lets users jump cleanly between open Canvas cards in 1x Focus Mode while
 * keeping the Viewport Side-Dock open and intact.
 */
export function createFocusCardSwitcher({
  window: win,
  document: doc,
  el,
  listCards = () => [],
  onSelectCard = () => {},
  onEscapeLayerSync = () => {},
} = {}) {
  let open = false;
  let activeIdx = 0;
  let renderedEntries = [];
  let disposed = false;

  const labelEl = el('span', { class: 'egd-focus-switcher-label' }, FOCUS_STAGE_TEXT.switcherLabel);
  const caretEl = el('span', { class: 'egd-focus-switcher-caret', 'aria-hidden': 'true' }, '▾');

  const buttonEl = el('button', {
    id: 'egd-focus-switcher-btn',
    class: 'egd-focus-switcher-btn',
    type: 'button',
    hidden: true,
    title: FOCUS_STAGE_TEXT.switcherTitle,
    'aria-label': FOCUS_STAGE_TEXT.switcherLabel,
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    data: { testid: 'focus-card-switcher' },
    onkeydown: (ev) => {
      if (open || ev.isComposing || ev.keyCode === 229 || (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp')) return;
      ev.preventDefault();
      ev.stopPropagation();
      openMenu();
    },
    onclick: (ev) => {
      ev.stopPropagation();
      if (open) close({ restoreFocus: false });
      else openMenu();
    },
  }, labelEl, caretEl);

  const selectEntryAt = (idx) => {
    const entry = renderedEntries[idx];
    if (!entry) return;
    close({ restoreFocus: false });
    if (!entry.current) {
      try { onSelectCard(entry); } catch {}
    }
  };

  const menuEl = el('div', {
    id: 'egd-focus-switcher-menu',
    class: 'egd-focus-switcher-menu',
    role: 'menu',
    'aria-label': FOCUS_STAGE_TEXT.switcherMenuLabel,
    hidden: true,
    data: { testid: 'focus-card-switcher-menu' },
    onclick: (ev) => ev.stopPropagation(),
    onkeydown: (ev) => {
      if (!open || ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close({ restoreFocus: true });
        return;
      }
      const items = Array.from(menuEl.querySelectorAll?.('.egd-focus-switcher-item') || []);
      if (!items.length) return;
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        const focusedIdx = items.indexOf(doc?.activeElement);
        const chosenIdx = focusedIdx >= 0 ? focusedIdx : activeIdx;
        selectEntryAt(chosenIdx);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const focusedIdx = items.indexOf(doc?.activeElement);
      const cur = focusedIdx >= 0 ? focusedIdx : activeIdx;
      let next = cur;
      if (ev.key === 'ArrowDown') next = (cur + 1) % items.length;
      else if (ev.key === 'ArrowUp') next = (cur - 1 + items.length) % items.length;
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = items.length - 1;
      activeIdx = syncFocusMenuActiveItem(items, next, { focus: true });
    },
  });

  const onOutsidePointerDown = (ev) => {
    if (!open) return;
    const t = ev?.target;
    if (t && (t === buttonEl || t === menuEl || buttonEl.contains?.(t) || menuEl.contains?.(t))) return;
    close({ restoreFocus: false });
  };

  function renderItems() {
    const cards = Array.isArray(listCards?.()) ? listCards() : [];
    renderedEntries = cards;
    if (!cards.length) {
      activeIdx = 0;
      menuEl.replaceChildren(el('div', { class: 'egd-focus-switcher-empty', role: 'note' }, FOCUS_STAGE_TEXT.switcherEmpty));
      return [];
    }
    const items = cards.map((entry, idx) => el('button', {
      type: 'button',
      role: 'menuitem',
      class: 'egd-focus-switcher-item egd-focus-menu-item',
      'aria-current': entry.current ? 'true' : 'false',
      data: { cardId: entry.id, active: 'false', testid: 'focus-card-switcher-item' },
      onmouseenter: () => {
        activeIdx = syncFocusMenuActiveItem(items, idx, { focus: false });
      },
      onfocus: () => {
        activeIdx = syncFocusMenuActiveItem(items, idx, { focus: false });
      },
      onclick: (ev) => {
        ev.stopPropagation();
        selectEntryAt(idx);
      },
    },
    entry.kindLabel ? el('span', { class: 'egd-focus-switcher-item-kind' }, entry.kindLabel) : null,
    el('span', { class: 'egd-focus-switcher-item-title' }, entry.title || entry.id)));
    menuEl.replaceChildren(...items);
    return items;
  }

  function openMenu() {
    if (disposed || buttonEl.hidden) return false;
    const items = renderItems();
    open = true;
    menuEl.hidden = false;
    buttonEl.setAttribute('aria-expanded', 'true');
    win?.addEventListener?.('mousedown', onOutsidePointerDown, true);
    try { onEscapeLayerSync(true); } catch {}
    if (items.length) {
      const initialIdx = Math.max(0, items.findIndex(btn => btn.getAttribute?.('aria-current') === 'true'));
      activeIdx = syncFocusMenuActiveItem(items, initialIdx, { focus: true });
    }
    return true;
  }

  function close({ restoreFocus = false } = {}) {
    if (!open) return false;
    open = false;
    menuEl.hidden = true;
    buttonEl.setAttribute('aria-expanded', 'false');
    win?.removeEventListener?.('mousedown', onOutsidePointerDown, true);
    try { onEscapeLayerSync(false); } catch {}
    if (restoreFocus && !buttonEl.hidden) {
      buttonEl.focus?.({ preventScroll: true });
    }
    return true;
  }

  function sync({ visible = false, currentTitle = '', sideDockOffsetPx = 0, leftOffsetPx = 0 } = {}) {
    if (disposed) return;
    buttonEl.hidden = !visible;
    const text = String(currentTitle || '').trim();
    const shortTitle = text.length > 22 ? `${text.slice(0, 21).trimEnd()}…` : (text || FOCUS_STAGE_TEXT.switcherLabel);
    labelEl.textContent = shortTitle;
    buttonEl.setAttribute('title', text ? `${text} (${FOCUS_STAGE_TEXT.switcherTitle})` : FOCUS_STAGE_TEXT.switcherTitle);
    const offset = Number.isFinite(sideDockOffsetPx) ? Math.max(0, Math.round(sideDockOffsetPx)) : 0;
    const leftOff = Number.isFinite(leftOffsetPx) ? Math.max(0, Math.round(leftOffsetPx)) : 0;
    const inCapsule = buttonEl.parentNode?.id === FOCUS_CAPSULE_ID;
    if (buttonEl.style) buttonEl.style.right = inCapsule ? '' : `calc(256px + ${offset}px)`;
    if (menuEl.style) {
      menuEl.style.right = inCapsule ? `calc(18px + ${offset}px)` : `calc(256px + ${offset}px)`;
      if (inCapsule) {
        const bounds = computeFocusPopoverClamp(win?.innerWidth, win?.innerHeight, offset, leftOff);
        menuEl.style.bottom = `${bounds.bottomPx}px`;
        menuEl.style.maxWidth = `${bounds.maxWidth}px`;
        menuEl.style.maxHeight = `${bounds.maxHeight}px`;
      }
    }
    if (!visible && open) close({ restoreFocus: false });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    close({ restoreFocus: false });
    buttonEl.remove?.();
    menuEl.remove?.();
  }

  return {
    buttonEl,
    menuEl,
    open: openMenu,
    close,
    sync,
    isOpen: () => open,
    dispose,
  };
}

/**
 * Focus Mode 2-Pane Split View controls: "+ 분할 보기" / "분할 닫기" button,
 * companion card picker menu, and draggable/keyboard-accessible vertical divider.
 */
export function createFocusSplitControls({
  window: win,
  document: doc,
  el,
  listCandidates = () => [],
  onPickSplit = () => {},
  onCloseSplit = () => {},
  onSwapSplit = () => {},
  onRatioChange = () => {},
  onEscapeLayerSync = () => {},
} = {}) {
  let menuOpen = false;
  let splitMenuIdx = 0;
  let renderedCandidates = [];
  let splitActive = false;
  let ratio = FOCUS_SPLIT_DEFAULT_RATIO;
  let safeSpan = { left: 0, width: 1280 };
  let dragState = null;
  let disposed = false;

  const buttonEl = el('button', {
    id: 'egd-focus-split-toggle',
    class: 'egd-focus-split-toggle',
    type: 'button',
    hidden: true,
    title: FOCUS_STAGE_TEXT.splitOpenTitle,
    'aria-label': FOCUS_STAGE_TEXT.splitOpenLabel,
    'aria-pressed': 'false',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    data: { testid: 'focus-split-toggle' },
    onkeydown: (ev) => {
      if (splitActive || menuOpen || ev.isComposing || ev.keyCode === 229 || (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp')) return;
      ev.preventDefault();
      ev.stopPropagation();
      openMenu();
    },
    onclick: (ev) => {
      ev.stopPropagation();
      if (splitActive) {
        closeMenu({ restoreFocus: false });
        try { onCloseSplit(); } catch {}
        return;
      }
      if (menuOpen) closeMenu({ restoreFocus: false });
      else openMenu();
    },
  }, FOCUS_STAGE_TEXT.splitOpenLabel);

  const pickCandidateAt = (idx) => {
    const entry = renderedCandidates[idx];
    if (!entry) return;
    closeMenu({ restoreFocus: false });
    try { onPickSplit(entry); } catch {}
  };

  const swapBtnEl = el('button', {
    id: 'egd-focus-split-swap',
    class: 'egd-focus-split-swap',
    type: 'button',
    hidden: true,
    title: FOCUS_STAGE_TEXT.splitSwapTitle,
    'aria-label': FOCUS_STAGE_TEXT.splitSwapLabel,
    data: { testid: 'focus-split-swap' },
    onclick: (ev) => {
      ev.stopPropagation();
      if (!splitActive) return;
      try { onSwapSplit(); } catch {}
    },
  }, FOCUS_STAGE_TEXT.splitSwapLabel);

  const menuEl = el('div', {
    id: 'egd-focus-split-menu',
    class: 'egd-focus-split-menu',
    role: 'menu',
    'aria-label': FOCUS_STAGE_TEXT.splitMenuLabel,
    hidden: true,
    data: { testid: 'focus-split-menu' },
    onclick: (ev) => ev.stopPropagation(),
    onkeydown: (ev) => {
      if (!menuOpen || ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closeMenu({ restoreFocus: true });
        return;
      }
      const items = Array.from(menuEl.querySelectorAll?.('.egd-focus-switcher-item') || []);
      if (!items.length) return;
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        const focusedIdx = items.indexOf(doc?.activeElement);
        const chosenIdx = focusedIdx >= 0 ? focusedIdx : splitMenuIdx;
        pickCandidateAt(chosenIdx);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const focusedIdx = items.indexOf(doc?.activeElement);
      const cur = focusedIdx >= 0 ? focusedIdx : splitMenuIdx;
      let next = cur;
      if (ev.key === 'ArrowDown') next = (cur + 1) % items.length;
      else if (ev.key === 'ArrowUp') next = (cur - 1 + items.length) % items.length;
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = items.length - 1;
      splitMenuIdx = syncFocusMenuActiveItem(items, next, { focus: true });
    },
  });

  const onDragMove = (ev) => {
    if (!dragState) return;
    const span = Math.max(320, safeSpan.width - FOCUS_SPLIT_DIVIDER_PX);
    const next = clampFocusSplitRatio((ev.clientX - safeSpan.left) / span);
    if (next === ratio) return;
    ratio = next;
    try { onRatioChange(ratio); } catch {}
  };

  const stopDrag = () => {
    if (!dragState) return;
    dragState = null;
    if (dividerEl.dataset) delete dividerEl.dataset.resizing;
    win?.removeEventListener?.('mousemove', onDragMove, true);
    win?.removeEventListener?.('mouseup', stopDrag, true);
  };

  const dividerEl = el('div', {
    id: 'egd-focus-split-divider',
    class: 'egd-focus-split-divider',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': FOCUS_STAGE_TEXT.splitDividerLabel,
    'aria-valuemin': String(Math.round(FOCUS_SPLIT_MIN_RATIO * 100)),
    'aria-valuemax': String(Math.round(FOCUS_SPLIT_MAX_RATIO * 100)),
    'aria-valuenow': String(Math.round(FOCUS_SPLIT_DEFAULT_RATIO * 100)),
    hidden: true,
    data: { testid: 'focus-split-divider' },
    onmousedown: (ev) => {
      if (ev.button !== 0 || !splitActive) return;
      ev.preventDefault();
      ev.stopPropagation();
      dragState = { startX: ev.clientX };
      if (dividerEl.dataset) dividerEl.dataset.resizing = 'true';
      win?.addEventListener?.('mousemove', onDragMove, true);
      win?.addEventListener?.('mouseup', stopDrag, true);
    },
    ondblclick: (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      ratio = FOCUS_SPLIT_DEFAULT_RATIO;
      try { onRatioChange(ratio); } catch {}
    },
    onkeydown: (ev) => {
      if (!splitActive || ev.isComposing || ev.keyCode === 229 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const step = ev.shiftKey ? 0.1 : 0.04;
      if (ev.key === 'ArrowLeft') ratio = clampFocusSplitRatio(ratio - step);
      else if (ev.key === 'ArrowRight') ratio = clampFocusSplitRatio(ratio + step);
      else if (ev.key === 'Home') ratio = FOCUS_SPLIT_MIN_RATIO;
      else if (ev.key === 'End') ratio = FOCUS_SPLIT_MAX_RATIO;
      try { onRatioChange(ratio); } catch {}
    },
  });

  const onOutsidePointerDown = (ev) => {
    if (!menuOpen) return;
    const t = ev?.target;
    if (t && (t === buttonEl || t === menuEl || buttonEl.contains?.(t) || menuEl.contains?.(t))) return;
    closeMenu({ restoreFocus: false });
  };

  function openMenu() {
    if (disposed || buttonEl.hidden || splitActive) return false;
    const candidates = Array.isArray(listCandidates?.()) ? listCandidates() : [];
    renderedCandidates = candidates;
    let items = [];
    if (!candidates.length) {
      splitMenuIdx = 0;
      menuEl.replaceChildren(el('div', { class: 'egd-focus-switcher-empty', role: 'note' }, FOCUS_STAGE_TEXT.splitEmpty));
    } else {
      items = candidates.map((entry, idx) => el('button', {
        type: 'button',
        role: 'menuitem',
        class: 'egd-focus-switcher-item egd-focus-menu-item',
        title: entry.tooltip || entry.title || entry.id,
        data: { cardId: entry.id, active: 'false', testid: 'focus-split-item' },
        onmouseenter: () => {
          splitMenuIdx = syncFocusMenuActiveItem(items, idx, { focus: false });
        },
        onfocus: () => {
          splitMenuIdx = syncFocusMenuActiveItem(items, idx, { focus: false });
        },
        onclick: (ev) => {
          ev.stopPropagation();
          pickCandidateAt(idx);
        },
      },
      entry.kindLabel ? el('span', { class: 'egd-focus-switcher-item-kind' }, entry.kindLabel) : null,
      el('span', { class: 'egd-focus-switcher-item-title' }, entry.title || entry.id)));
      menuEl.replaceChildren(...items);
    }
    menuOpen = true;
    menuEl.hidden = false;
    buttonEl.setAttribute('aria-expanded', 'true');
    win?.addEventListener?.('mousedown', onOutsidePointerDown, true);
    try { onEscapeLayerSync(true); } catch {}
    if (items.length) {
      splitMenuIdx = syncFocusMenuActiveItem(items, 0, { focus: true });
    }
    return true;
  }

  function closeMenu({ restoreFocus = false } = {}) {
    if (!menuOpen) return false;
    menuOpen = false;
    menuEl.hidden = true;
    buttonEl.setAttribute('aria-expanded', 'false');
    win?.removeEventListener?.('mousedown', onOutsidePointerDown, true);
    try { onEscapeLayerSync(false); } catch {}
    if (restoreFocus && !buttonEl.hidden) {
      buttonEl.focus?.({ preventScroll: true });
    }
    return true;
  }

  function sync({
    visible = false,
    isSplit = false,
    splitRatio = FOCUS_SPLIT_DEFAULT_RATIO,
    dividerRect = null,
    safeRect = null,
    rightOffsetPx = 0,
    leftOffsetPx = 0,
  } = {}) {
    if (disposed) return;
    splitActive = Boolean(visible && isSplit);
    ratio = clampFocusSplitRatio(splitRatio);
    if (safeRect) safeSpan = { left: Number(safeRect.left) || 0, width: Number(safeRect.width) || 1280 };

    buttonEl.hidden = !visible;
    buttonEl.textContent = splitActive ? FOCUS_STAGE_TEXT.splitCloseLabel : FOCUS_STAGE_TEXT.splitOpenLabel;
    buttonEl.setAttribute('title', splitActive ? FOCUS_STAGE_TEXT.splitCloseTitle : FOCUS_STAGE_TEXT.splitOpenTitle);
    buttonEl.setAttribute('aria-label', splitActive ? FOCUS_STAGE_TEXT.splitCloseLabel : FOCUS_STAGE_TEXT.splitOpenLabel);
    buttonEl.setAttribute('aria-pressed', String(splitActive));
    const offset = Number.isFinite(rightOffsetPx) ? Math.max(0, Math.round(rightOffsetPx)) : 0;
    const leftOff = Number.isFinite(leftOffsetPx) ? Math.max(0, Math.round(leftOffsetPx)) : 0;
    const inCapsule = buttonEl.parentNode?.id === FOCUS_CAPSULE_ID;
    if (buttonEl.style) buttonEl.style.right = inCapsule ? '' : `calc(432px + ${offset}px)`;
    if (menuEl.style) {
      menuEl.style.right = inCapsule ? `calc(18px + ${offset}px)` : `calc(432px + ${offset}px)`;
      if (inCapsule) {
        const bounds = computeFocusPopoverClamp(win?.innerWidth, win?.innerHeight, offset, leftOff);
        menuEl.style.bottom = `${bounds.bottomPx}px`;
        menuEl.style.maxWidth = `${bounds.maxWidth}px`;
        menuEl.style.maxHeight = `${bounds.maxHeight}px`;
      }
    }
    swapBtnEl.hidden = !splitActive;
    if (swapBtnEl.style) swapBtnEl.style.right = inCapsule ? '' : `calc(532px + ${offset}px)`;

    dividerEl.hidden = !(splitActive && dividerRect);
    if (splitActive && dividerRect && dividerEl.style) {
      dividerEl.style.left = `${Math.round(dividerRect.left)}px`;
      dividerEl.style.top = `${Math.round(dividerRect.top)}px`;
      dividerEl.style.width = `${Math.round(dividerRect.width)}px`;
      dividerEl.style.height = `${Math.round(dividerRect.height)}px`;
      dividerEl.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    }
    if ((!visible || splitActive) && menuOpen) closeMenu({ restoreFocus: false });
    if (!splitActive) stopDrag();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopDrag();
    closeMenu({ restoreFocus: false });
    buttonEl.remove?.();
    swapBtnEl.remove?.();
    menuEl.remove?.();
    dividerEl.remove?.();
  }

  return {
    buttonEl,
    swapBtnEl,
    menuEl,
    dividerEl,
    openMenu,
    closeMenu,
    sync,
    isMenuOpen: () => menuOpen,
    dispose,
  };
}
