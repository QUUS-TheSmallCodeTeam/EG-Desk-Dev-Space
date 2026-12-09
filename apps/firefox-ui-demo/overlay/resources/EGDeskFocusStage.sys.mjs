// EGDeskFocusStage: crisp native 1x Focus Mode framing & smooth ease-out camera
// transitions (honoring prefers-reduced-motion: reduce), preserving original canvas
// card coordinates immutably and sharing remaining viewport width with Side-Dock.

export const FOCUS_STAGE_CLASS = 'egd-card-focus-stage';
export const FOCUS_FRAMED_CLASS = 'egd-card-focus-framed';
export const FOCUS_TRANSITION_CLASS = 'egd-focus-transitioning';
export const FOCUS_TRANSITION_MS = 220;

export const FOCUS_STAGE_TEXT = Object.freeze({
  exitLabel: '집중 보기 종료',
  exitTitle: '집중 보기 종료 (Esc)',
  sideDockToggleLabel: '사이드 패널',
  sideDockToggleTitle: '사이드 고정 패널 열기/접기 (⌘⇧\\)',
  switcherLabel: '집중 보기 카드 전환',
  switcherTitle: '다른 카드로 집중 보기 전환',
  switcherMenuLabel: '열린 카드 목록',
  switcherEmpty: '전환할 다른 카드가 없습니다.',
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
  durationMs = FOCUS_TRANSITION_MS,
} = {}) {
  let rafId = 0;
  let active = false;

  const cancel = () => {
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      try { win.cancelAnimationFrame(rafId); } catch {}
    }
    rafId = 0;
    if (active) {
      active = false;
      doc?.documentElement?.classList?.remove?.(FOCUS_TRANSITION_CLASS);
    }
  };

  const animate = (fromCamera, toCamera, { onComplete = null, immediate = false } = {}) => {
    cancel();
    const reduced = immediate === true || prefersReducedMotion() === true;
    const samePose = fromCamera
      && Math.abs((Number(fromCamera.zoom) || 1) - (Number(toCamera?.zoom) || 1)) < 0.001
      && Math.abs((Number(fromCamera.pan?.x) || 0) - (Number(toCamera?.pan?.x) || 0)) < 0.5
      && Math.abs((Number(fromCamera.pan?.y) || 0) - (Number(toCamera?.pan?.y) || 0)) < 0.5;
    if (reduced || samePose || !fromCamera || typeof win?.requestAnimationFrame !== 'function') {
      applyCamera(toCamera);
      try { onComplete?.(); } catch {}
      return false;
    }

    const startTime = typeof win?.performance?.now === 'function' ? win.performance.now() : Date.now();
    const total = Math.max(16, Number(durationMs) || FOCUS_TRANSITION_MS);
    active = true;
    doc?.documentElement?.classList?.add?.(FOCUS_TRANSITION_CLASS);

    const step = (now) => {
      rafId = 0;
      if (!active) return;
      const elapsed = Math.max(0, (Number.isFinite(now) ? now : Date.now()) - startTime);
      const t = clamp01(elapsed / total);
      applyCamera(t >= 1 ? toCamera : interpolateFocusCamera(fromCamera, toCamera, t));
      if (t >= 1) {
        active = false;
        doc?.documentElement?.classList?.remove?.(FOCUS_TRANSITION_CLASS);
        try { onComplete?.(); } catch {}
        return;
      }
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
    onclick: (ev) => {
      ev.stopPropagation();
      if (open) close({ restoreFocus: false });
      else openMenu();
    },
  }, labelEl, caretEl);

  const menuEl = el('div', {
    id: 'egd-focus-switcher-menu',
    class: 'egd-focus-switcher-menu',
    role: 'menu',
    'aria-label': FOCUS_STAGE_TEXT.switcherMenuLabel,
    hidden: true,
    data: { testid: 'focus-card-switcher-menu' },
    onclick: (ev) => ev.stopPropagation(),
    onkeydown: (ev) => {
      if (!open) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close({ restoreFocus: true });
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return;
      const items = Array.from(menuEl.querySelectorAll?.('.egd-focus-switcher-item') || []);
      if (!items.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      const idx = Math.max(0, items.indexOf(doc?.activeElement));
      let next = idx;
      if (ev.key === 'ArrowDown') next = (idx + 1) % items.length;
      else if (ev.key === 'ArrowUp') next = (idx - 1 + items.length) % items.length;
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = items.length - 1;
      items[next]?.focus?.({ preventScroll: true });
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
    if (!cards.length) {
      menuEl.replaceChildren(el('div', { class: 'egd-focus-switcher-empty', role: 'note' }, FOCUS_STAGE_TEXT.switcherEmpty));
      return [];
    }
    const items = cards.map((entry) => el('button', {
      type: 'button',
      role: 'menuitem',
      class: 'egd-focus-switcher-item',
      'aria-current': entry.current ? 'true' : 'false',
      data: { cardId: entry.id, testid: 'focus-card-switcher-item' },
      onclick: (ev) => {
        ev.stopPropagation();
        close({ restoreFocus: false });
        if (!entry.current) {
          try { onSelectCard(entry); } catch {}
        }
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
    const currentItem = items.find(btn => btn.getAttribute?.('aria-current') === 'true') || items[0];
    currentItem?.focus?.({ preventScroll: true });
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

  function sync({ visible = false, currentTitle = '', sideDockOffsetPx = 0 } = {}) {
    if (disposed) return;
    buttonEl.hidden = !visible;
    const text = String(currentTitle || '').trim();
    const shortTitle = text.length > 22 ? `${text.slice(0, 21).trimEnd()}…` : (text || FOCUS_STAGE_TEXT.switcherLabel);
    labelEl.textContent = shortTitle;
    buttonEl.setAttribute('title', text ? `${text} (${FOCUS_STAGE_TEXT.switcherTitle})` : FOCUS_STAGE_TEXT.switcherTitle);
    const offset = Number.isFinite(sideDockOffsetPx) ? Math.max(0, Math.round(sideDockOffsetPx)) : 0;
    if (buttonEl.style) buttonEl.style.right = `calc(256px + ${offset}px)`;
    if (menuEl.style) menuEl.style.right = `calc(256px + ${offset}px)`;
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
