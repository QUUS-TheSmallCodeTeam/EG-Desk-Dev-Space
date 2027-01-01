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

const FOCUS_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g;

function safeFocusText(raw, maxChars = 0) {
  let s = '';
  if (typeof raw === 'string') s = raw;
  else if (raw !== null && raw !== undefined) {
    try { s = String(raw); } catch { s = ''; }
  }
  const clean = s.replace(FOCUS_UNSAFE_CTRL_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || !(maxChars > 0)) return clean;
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

function isImeComposingEvent(ev) {
  return Boolean(ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229);
}

export const FOCUS_STAGE_TEXT = Object.freeze({
  exitLabel: '집중 보기 종료',
  exitTitle: '집중 보기 종료 (Esc)',
  sideDockToggleLabel: '사이드 패널',
  sideDockToggleTitle: '사이드 패널 열기/접기 (⌘⇧\\)',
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
  const availW = Math.max(0, vw - leftOff - rightOff);
  const tight = availW > 0 && availW - 36 < 200;
  const marginPx = tight ? 8 : 18;
  const maxWidthPx = tight
    ? Math.max(120, availW - marginPx * 2)
    : Math.max(200, availW - 36);
  const safeRightPx = vw - rightOff - marginPx;
  const safeLeftPx = Math.max(leftOff + marginPx, safeRightPx - maxWidthPx);
  return {
    rightPx: 18 + rightOff,
    maxWidthPx,
    safeLeftPx,
    safeRightPx,
    compact: availW > 0 && availW < 460,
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
  const hasFiniteWidth = Number.isFinite(safeRect?.width) && safeRect.width > 0;
  const totalW = hasFiniteWidth ? Math.max(120, Math.round(safeRect.width)) : 1280;
  const hasFiniteHeight = Number.isFinite(safeRect?.height) && safeRect.height > 0;
  const totalH = hasFiniteHeight ? Math.max(120, Math.round(safeRect.height)) : 720;
  const gap = Math.max(0, Math.min(Math.max(0, totalW - 2), Math.round(Number.isFinite(dividerPx) ? dividerPx : FOCUS_SPLIT_DIVIDER_PX)));
  const clampedRatio = clampFocusSplitRatio(ratio);
  const availW = Math.max(2, totalW - gap);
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
  try {
    if (typeof target.closest === 'function' && target.closest(blockedSelector)) return false;
  } catch {
    return false;
  }
  return true;
}

/**
 * IME-safe and macOS Option-key-safe keyboard shortcut resolver for Focus Split + Side-Dock workbench.
 * Returns 'primary' for Alt+1, 'secondary' for Alt+2, 'side-dock' for Alt+3, or null otherwise.
 */
export function focusSplitPaneKeyTarget(ev) {
  if (!ev || isImeComposingEvent(ev) || ev.repeat || ev.defaultPrevented) return null;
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
  const safeZoom = value => { const n = Number(value); return Number.isFinite(n) && n > 0 ? Math.max(0.001, n) : 1; };
  const safePan = value => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
  const fromZoom = safeZoom(fromCamera?.zoom);
  const toZoom = safeZoom(toCamera?.zoom);
  const zoom = fromZoom * Math.pow(toZoom / fromZoom, u);
  const s = Math.abs(toZoom - fromZoom) > 1e-6
    ? (zoom - fromZoom) / (toZoom - fromZoom)
    : u;
  const fromX = safePan(fromCamera?.pan?.x);
  const fromY = safePan(fromCamera?.pan?.y);
  const toX = safePan(toCamera?.pan?.x);
  const toY = safePan(toCamera?.pan?.y);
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
    const total = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.max(16, rawDuration) : FOCUS_TRANSITION_MS;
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
  const safeIndex = Number.isFinite(index) ? Math.trunc(index) : 0;
  const clamped = ((safeIndex % items.length) + items.length) % items.length;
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
      if (open || isImeComposingEvent(ev) || (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp')) return;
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
      if (!open || isImeComposingEvent(ev)) return;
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
    let rawCards = [];
    try { rawCards = listCards?.(); } catch { rawCards = []; }
    const cards = Array.isArray(rawCards) ? rawCards.filter((c) => c && typeof c === 'object') : [];
    renderedEntries = cards;
    if (!cards.length) {
      activeIdx = 0;
      menuEl.replaceChildren(el('div', { class: 'egd-focus-switcher-empty', role: 'note' }, FOCUS_STAGE_TEXT.switcherEmpty));
      return [];
    }
    const items = cards.map((entry, idx) => {
      const kindLabel = safeFocusText(entry.kindLabel || '');
      const titleText = safeFocusText(entry.title || entry.id || '');
      return el('button', {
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
      kindLabel ? el('span', { class: 'egd-focus-switcher-item-kind' }, kindLabel) : null,
      el('span', { class: 'egd-focus-switcher-item-title' }, titleText));
    });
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
    const text = safeFocusText(currentTitle || '');
    const shortTitle = text ? safeFocusText(text, 22) : FOCUS_STAGE_TEXT.switcherLabel;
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
    renderedEntries = [];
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
      if (splitActive || menuOpen || isImeComposingEvent(ev) || (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp')) return;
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
      if (!menuOpen || isImeComposingEvent(ev)) return;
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
    if (!dragState || !Number.isFinite(ev?.clientX)) return;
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
    win?.removeEventListener?.('blur', stopDrag);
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
      stopDrag();
      dragState = { startX: ev.clientX };
      if (dividerEl.dataset) dividerEl.dataset.resizing = 'true';
      win?.addEventListener?.('mousemove', onDragMove, true);
      win?.addEventListener?.('mouseup', stopDrag, true);
      win?.addEventListener?.('blur', stopDrag);
    },
    ondblclick: (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      ratio = FOCUS_SPLIT_DEFAULT_RATIO;
      try { onRatioChange(ratio); } catch {}
    },
    onkeydown: (ev) => {
      if (!splitActive || isImeComposingEvent(ev) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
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
    let rawCandidates = [];
    try { rawCandidates = listCandidates?.(); } catch { rawCandidates = []; }
    const candidates = Array.isArray(rawCandidates) ? rawCandidates.filter((c) => c && typeof c === 'object') : [];
    renderedCandidates = candidates;
    let items = [];
    if (!candidates.length) {
      splitMenuIdx = 0;
      menuEl.replaceChildren(el('div', { class: 'egd-focus-switcher-empty', role: 'note' }, FOCUS_STAGE_TEXT.splitEmpty));
    } else {
      items = candidates.map((entry, idx) => {
        const tooltipText = safeFocusText(entry.tooltip || entry.title || entry.id || '');
        const kindLabel = safeFocusText(entry.kindLabel || '');
        const titleText = safeFocusText(entry.title || entry.id || '');
        return el('button', {
          type: 'button',
          role: 'menuitem',
          class: 'egd-focus-switcher-item egd-focus-menu-item',
          title: tooltipText,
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
        kindLabel ? el('span', { class: 'egd-focus-switcher-item-kind' }, kindLabel) : null,
        el('span', { class: 'egd-focus-switcher-item-title' }, titleText));
      });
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
    if (safeRect && typeof safeRect === 'object') {
      const sLeft = Number(safeRect.left);
      const sWidth = Number(safeRect.width);
      safeSpan = {
        left: Number.isFinite(sLeft) ? sLeft : 0,
        width: Number.isFinite(sWidth) && sWidth > 0 ? sWidth : 1280,
      };
    }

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

    const validDividerRect = Boolean(
      dividerRect && typeof dividerRect === 'object'
      && Number.isFinite(dividerRect.left)
      && Number.isFinite(dividerRect.top)
      && Number.isFinite(dividerRect.width) && dividerRect.width >= 0
      && Number.isFinite(dividerRect.height) && dividerRect.height > 0,
    );
    dividerEl.hidden = !(splitActive && validDividerRect);
    if (splitActive && validDividerRect && dividerEl.style) {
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
    renderedCandidates = [];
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

// 임시 이름 (Lane LOOKOFFFOCUS, 기본 꺼짐): 룩 꺼짐에서 집중 보기 알약(#egd-focus-capsule)과 그 안의 '집중 보기 종료' 단추,
// 분할·카드 전환 메뉴, 카드 자석 포트(.egd-desk-port)에 룩 켬과 같은 자리 규칙을 기존 --egd-* 토큰만으로 준다.
// 이 요소들의 위치 규칙은 모두 :root.egd-design-virtual 아래에만 있어, 룩 꺼짐에서는 캡슐이 흐름 속(뷰포트 아래)에 놓이고
// 인라인 transform 때문에 고정 위치 종료 단추까지 캡슐 기준으로 화면 밖에 놓이며, 포트 4개는 카드 아래에 띠로 쌓인다.
// CSS 파일 동결 구간(1~17856행)과 V9 블록 규약(블록 안 선택자는 :root.egd-design-virtual 로 시작)을 건드리지 않도록
// LOOKOFFCHROME 과 같은 방식으로 플래그가 켜졌을 때만 <style> 을 붙이고, 선택자는 룩 꺼짐 + 플래그 루트 속성으로 한정한다.
export const FOCUS_LOOKOFF_FLAG = 'EGDESK_FOCUS_LOOKOFF';
export const FOCUS_LOOKOFF_CAPABILITY = 'focusLookOff';
export const FOCUS_LOOKOFF_ROOT_ATTR = 'data-egd-focus-lookoff';
export const FOCUS_LOOKOFF_STYLE_ID = 'egd-focus-lookoff-style';
const FOCUS_LOOKOFF_LOOK_CLASS = 'egd-design-virtual';
const FOCUS_LOOKOFF_XHTML_NS = 'http://www.w3.org/1999/xhtml';

// 임시 이름 (Lane LOOKOFFFOCUS): 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isFocusLookOffCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[FOCUS_LOOKOFF_CAPABILITY] === true;
}

// 임시 이름 (Lane LOOKOFFFOCUS): 룩 꺼짐 + 플래그 켬에서만 맞는 토큰 전용 스타일.
// 룩 켬 전용(--egdv-*) 토큰·색 리터럴·outline:none 을 쓰지 않고 기본 :root 의 --egd-* 토큰만 쓴다.
export function buildFocusLookOffCss() {
  const P = `:root:not(.${FOCUS_LOOKOFF_LOOK_CLASS})[${FOCUS_LOOKOFF_ROOT_ATTR}="1"]`;
  const CAPSULE_BTNS = ':is(#egd-focus-split-swap, #egd-focus-split-toggle, #egd-focus-switcher-btn, #egd-focus-side-dock-toggle, #egd-focus-view-exit)';
  const MENUS = ':is(#egd-focus-split-menu, #egd-focus-switcher-menu)';
  const MENU_ITEMS = ':is(.egd-focus-switcher-item, .egd-focus-menu-item)';
  return [
    // 집중 보기 알약: 화면 아래 가운데 고정(가로 자리는 기존 인라인 left/transform 이 정한다).
    `${P} #egd-focus-capsule { position: fixed; top: auto; right: auto; bottom: 14px; left: 50%; transform: translateX(-50%); z-index: 100125; display: inline-flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 2px; max-width: calc(100vw - 36px); box-sizing: border-box; overflow: hidden; padding: 4px; border: 1px solid var(--egd-outline); border-radius: 999px; background: var(--egd-surface-elevated); color: var(--egd-on-surface); box-shadow: var(--egd-shadow); opacity: .88; }`,
    `${P} #egd-focus-capsule[data-egd-capsule-compact="1"] { border-radius: var(--egd-radius-md); }`,
    `${P} #egd-focus-capsule > #egd-focus-switcher-btn { flex: 0 1 auto; min-width: 0; max-width: min(196px, calc(100% - 8px)); overflow: hidden; text-overflow: ellipsis; }`,
    `${P} #egd-focus-capsule:is(:hover, :focus-within) { opacity: 1; }`,
    `${P}:not(.egd-card-focus-active) #egd-focus-capsule, ${P}.egd-initial-browser-focus #egd-focus-capsule, ${P} #egd-focus-capsule[hidden] { display: none; }`,
    // 알약 안 단추: 각자의 고정 위치를 풀고 알약 안에 나란히 둔다(종료 단추의 기본 fixed/left 50%/translateX 포함).
    `${P} #egd-focus-capsule > ${CAPSULE_BTNS} { position: static; top: auto; right: auto; bottom: auto; left: auto; transform: none; min-height: 28px; padding: 0 11px; border: 1px solid transparent; border-radius: 999px; background: transparent; color: var(--egd-on-surface); box-shadow: none; font: 600 12px/1 var(--egd-font); opacity: 1; cursor: pointer; white-space: nowrap; }`,
    `${P} #egd-focus-capsule > ${CAPSULE_BTNS}:hover { background: var(--egd-hover); }`,
    `${P} #egd-focus-capsule > ${CAPSULE_BTNS}:focus-visible { outline: var(--egd-focus-outline); outline-offset: var(--egd-focus-outline-offset); }`,
    `${P} #egd-focus-capsule > :is(#egd-focus-split-toggle, #egd-focus-side-dock-toggle)[aria-pressed="true"] { background: var(--egd-primary-container); color: var(--egd-on-surface); }`,
    `${P} #egd-focus-capsule > #egd-focus-view-exit { margin-inline-start: 2px; border-color: var(--egd-outline); }`,
    // 분할·카드 전환 메뉴: 알약 위에 고정(자리·최대 크기는 기존 인라인 값).
    `${P} ${MENUS} { position: fixed; top: auto; bottom: 58px; z-index: 100130; min-width: 220px; max-width: min(320px, calc(100vw - 36px)); max-height: min(320px, 55vh); overflow-y: auto; display: flex; flex-direction: column; gap: 2px; box-sizing: border-box; padding: 6px; border: 1px solid var(--egd-outline); border-radius: var(--egd-radius-md); background: var(--egd-surface-elevated); color: var(--egd-on-surface); box-shadow: var(--egd-shadow); }`,
    `${P} ${MENUS}[hidden] { display: none; }`,
    `${P} ${MENUS} ${MENU_ITEMS} { display: flex; align-items: center; gap: 6px; min-height: 28px; padding: 0 8px; border: none; border-radius: var(--egd-radius-sm); background: transparent; color: var(--egd-on-surface); font: 500 12px/1.2 var(--egd-font); text-align: start; cursor: pointer; }`,
    `${P} ${MENUS} ${MENU_ITEMS}:hover { background: var(--egd-hover); }`,
    `${P} ${MENUS} ${MENU_ITEMS}[data-active="true"] { background: var(--egd-primary-container); }`,
    `${P} ${MENUS} ${MENU_ITEMS}:focus-visible { outline: var(--egd-focus-outline); outline-offset: var(--egd-focus-outline-offset); }`,
    // 카드 자석 포트: 흐름에서 빼 카드 가장자리에 두고 평소에는 잘라 숨긴다(룩 켬과 같은 자리·같은 노출 조건). 이 플래그가 꺼진 룩 꺼짐에서는 CSS가 포트를 아예 감춘다.
    `${P} .egd-desk-port { display: block; position: absolute; top: 50%; width: 14px; height: 14px; margin: -7px 0 0; padding: 0; box-sizing: border-box; border-radius: 999px; border: 2px solid var(--egd-primary); background: var(--egd-surface-elevated); box-shadow: var(--egd-shadow); cursor: crosshair; z-index: 12; clip-path: circle(0% at 50% 50%); }`,
    `${P} .egd-desk-port-left { left: -7px; }`,
    `${P} .egd-desk-port-right { right: -7px; }`,
    `${P} .egd-desk-port-top { top: -7px; left: 50%; margin: 0 0 0 -7px; }`,
    `${P} .egd-desk-port-bottom { top: auto; bottom: -7px; left: 50%; margin: 0 0 0 -7px; }`,
    `${P} .egd-canvas-card:hover > .egd-desk-port, ${P} .egd-entity-frame:is(:hover, :focus-within) > .egd-desk-port, ${P} #egd-canvas-layer:is([data-desk-connecting="true"], [data-desk-connect-mode="true"]) .egd-desk-port, ${P} .egd-desk-port:focus-visible { clip-path: none; }`,
    `${P} #egd-canvas-layer:not([data-desk-connecting="true"], [data-desk-connect-mode="true"]) > .egd-canvas-card > .egd-desk-port:not(:hover, :focus-visible) { border-color: transparent; background: transparent; box-shadow: none; }`,
    `${P} .egd-desk-port:hover, ${P} .egd-desk-port:focus-visible { background: var(--egd-primary); }`,
    `${P} .egd-desk-port:focus-visible { outline: var(--egd-focus-outline); outline-offset: var(--egd-focus-outline-offset); }`,
    `${P}:is(.egd-card-fullscreen-active, .egd-card-focus-active, .egd-card-focus-split, .egd-initial-browser-focus, .egd-card-focus-stage) .egd-desk-port, ${P} .egd-side-dock-card > .egd-desk-port, ${P} #egd-side-dock .egd-desk-port { display: none; }`,
    // 임시 이름 (Lane LOOKOFFSPLIT, 같은 플래그): 룩 꺼짐 2분할 오른쪽 칸 카드. 룩 꺼짐에는 "크게 보기 중 다른 카드 숨김" 동결 규칙(CSS 1960행 근처, visibility: hidden)만 있고
    // 룩 켬(CSS 28767행 근처)이 되살리는 규칙이 없어 오른쪽 칸 카드가 안 보인다. 룩 켬이 되살리는 것(보임·불투명·포인터·테두리 없음·모서리 0·그림자 없음)과 머리줄 모서리만 같은 값으로 되살린다.
    // 동결 규칙이 아이디(#egd-canvas-layer)를 포함하므로, 이기려면 룩 켬과 같은 두 번째 선택자(#egd-canvas-layer 포함)가 필요하다. 테두리 0 은 칸 맞춤에도 필요하다(이 카드는 content-box 라 테두리 1px 이면 가로·세로 2px 가 칸 밖으로 넘친다).
    // 일부러 뺀 것: 활성 칸 표시(룩 켬 CSS 29534행, 룩 꺼짐은 기존 윤곽선이 활성 칸을 이미 표시한다). 칸 최소 크기는 아래 별도 규칙.
    `${P}.egd-card-focus-split .egd-canvas-card.egd-card-focus-split-secondary, ${P}.egd-card-fullscreen-active.egd-card-focus-split #egd-canvas-layer .egd-canvas-card.egd-card-focus-split-secondary { visibility: visible; opacity: 1; pointer-events: auto; border: 0; border-radius: 0; box-shadow: none; }`,
    `${P}.egd-card-focus-split .egd-canvas-card.egd-card-focus-split-secondary :is(.egd-card-header, .egd-chat-card-header, .egd-desk-window-head) { border-radius: 0; }`,
    // 임시 이름 (Lane LOOKOFFSPLIT, 같은 플래그, 후속): 오른쪽 칸 카드의 최소 크기. 룩 켬 CSS 29239행(min-width/min-height 0)과 같은 값을 오른쪽 칸에만 준다.
    // 이 카드는 기본 min-width 320px(CSS 1737행)라, 구분선을 맨 오른쪽(75%)으로 끌어 칸이 320px 아래로 줄면 카드가 칸 밖으로 넘친다(1280 폭 2px, 1024 폭 66px, 800 폭 80px).
    // 왼쪽 칸 카드는 크게 보기 카드 기본 규칙(CSS 1935행)에 이미 0 이 있어 넣지 않는다. 선택자는 룩 켬 29239행의 오른쪽 칸 가지와 같고 접두만 다르다.
    `${P}.egd-card-fullscreen-active.egd-card-focus-split #egd-canvas-layer .egd-canvas-card.egd-card-focus-split-secondary { min-width: 0; min-height: 0; }`,
    // 같은 플래그, 후속: 오른쪽 칸 카드의 머리줄 한 줄. 구분선을 맨 오른쪽(75%)으로 끌어 칸이 줄면(1024 폭 254px, 800 폭 240px) 파일 카드 머리줄의 최소 폭(약 308px + 오른쪽 여백 12px)이 칸보다 커서
    // 고정(pin) 단추가 카드 밖(1024 폭 54px, 800 폭 68px)으로 잘린다(머리줄 바깥이 overflow: hidden). 위 min 0 규칙은 카드 상자만 칸에 맞춘다. 아래 세 줄은 룩 켬이 이미 쓰는 값
    // (CSS 34466·34469 identity, 34490-34492 pin)을 오른쪽 칸 카드에만 주고, 보드 메뉴·actions 에 줄어들 자리를 준다. 새 모양은 없다.
    // min-width 는 쓰지 않는다: overflow: hidden 이 flex 의 자동 최소 폭을 0 으로 만들고, 시험 9 가 오른쪽 칸 min 규칙을 정확히 1개로 센다.
    // 한계: 파일 제목(identity)은 칸이 약 320px 아래이면 지금도 0px 이고(1280 폭 75% 끝 318px 포함) 이 규칙으로도 0px 이다(flex-basis 0). 이 규칙은 pin 을 칸 안에 두는 것이지 제목을 읽히게 하는 것이 아니다.
    `${P}.egd-card-focus-split .egd-canvas-card.egd-card-focus-split-secondary .egd-desk-window-titlebar > .egd-desk-window-identity { flex: 1 1 0%; overflow: hidden; }`,
    `${P}.egd-card-focus-split .egd-canvas-card.egd-card-focus-split-secondary .egd-desk-window-titlebar > :is(.egd-desk-window-board-menu, .egd-desk-window-actions) { flex-shrink: 1; overflow: hidden; }`,
    `${P}.egd-card-focus-split .egd-canvas-card.egd-card-focus-split-secondary .egd-desk-window-titlebar > .egd-desk-window-pin-side { flex: 0 0 auto; }`,
    // 임시 이름 (Lane LOOKOFFSPLIT, 같은 플래그): 분할 구분선 자리. 룩 꺼짐에는 구분선 규칙이 없어 흐름 속(화면 아래)에 놓여 보이지도 끌 수도 없다.
    // 룩 켬(CSS 28779행 근처)의 자리 규칙(고정 위치·겹침 순서·끌기 커서)만 같은 값으로 준다. 바탕·1px 선·손잡이 점·가리킴 색은 모양이라 넣지 않았다(보고서의 선택지).
    `${P} #egd-focus-split-divider { position: fixed; top: 0; bottom: 0; width: 8px; z-index: 100075; cursor: col-resize; }`,
  ].join('\n');
}

// 임시 이름 (Lane LOOKOFFFOCUS): 플래그 켬이면 루트 속성과 토큰 전용 <style> 을 한 번만 붙이고, 끔이면 흔적 없이 거둔다.
// 선택자가 룩 꺼짐(:root:not(.egd-design-virtual))으로 한정되어 룩 켬에서는 붙어 있어도 아무 규칙도 맞지 않는다.
export function syncFocusLookOffStyle(doc, enabled) {
  const root = doc?.documentElement || null;
  if (!doc || !root) return false;
  const want = enabled === true;
  let styleNode = null;
  try { styleNode = doc.getElementById?.(FOCUS_LOOKOFF_STYLE_ID) || null; } catch { styleNode = null; }
  if (want) {
    try { root.setAttribute?.(FOCUS_LOOKOFF_ROOT_ATTR, '1'); } catch {}
    if (!styleNode) {
      try {
        styleNode = typeof doc.createElementNS === 'function'
          ? doc.createElementNS(FOCUS_LOOKOFF_XHTML_NS, 'style')
          : doc.createElement('style');
      } catch {
        try { styleNode = doc.createElement('style'); } catch { styleNode = null; }
      }
      if (styleNode) {
        styleNode.id = FOCUS_LOOKOFF_STYLE_ID;
        styleNode.setAttribute?.('data-testid', 'focus-lookoff-style');
        styleNode.textContent = buildFocusLookOffCss();
        const mountTarget = doc.head || root;
        try { mountTarget?.appendChild?.(styleNode); } catch {}
      }
    }
    return true;
  }
  try { root.removeAttribute?.(FOCUS_LOOKOFF_ROOT_ATTR); } catch {}
  if (styleNode) {
    try { styleNode.remove?.(); } catch {}
  }
  return false;
}
