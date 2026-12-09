// EGDeskSideDock: fixed 1x right-side viewport dock for pinning Chat, Visual Brief,
// Memo, Ontology, File, Terminal, Browser, or Settings cards alongside the infinite
// Canvas AND Focus Mode without losing live DOM/editor/PTY state or saved coordinates.

export const SIDE_DOCK_MIN_WIDTH = 320;
export const SIDE_DOCK_MAX_WIDTH = 640;
export const SIDE_DOCK_DEFAULT_WIDTH = 420;
export const SIDE_DOCK_MAX_VIEWPORT_RATIO = 0.5;
export const SIDE_DOCK_SPLITTER_STEP_PX = 24;
export const SIDE_DOCK_SPLITTER_SHIFT_STEP_PX = 64;
export const SIDE_DOCK_PREF_KEY = 'egdesk.sideDock.v1';

export const SIDE_DOCK_TEXT = Object.freeze({
  panelLabel: '사이드 고정 패널',
  tabsLabel: '고정된 패널 목록',
  splitterLabel: '사이드 패널 너비 조절',
  splitterTitle: '사이드 패널 너비 조절 (더블클릭: 기본 420px)',
  pinButton: '사이드에 고정',
  pinButtonTitle: '오른쪽 사이드 패널에 1배 크기로 고정합니다',
  unpinButton: '캔버스로 보내기',
  unpinButtonTitle: '고정을 풀고 원래 캔버스 자리로 되돌립니다',
  collapseButton: '접기',
  collapseButtonTitle: '사이드 패널 접기 (⌘⇧\\)',
  expandButton: '사이드 패널 열기',
  expandButtonTitle: '고정된 사이드 패널 펼치기 (⌘⇧\\)',
  flipSideButton: '좌/우 전환',
  flipSideToLeftTitle: '사이드 패널을 왼쪽으로 옮깁니다',
  flipSideToRightTitle: '사이드 패널을 오른쪽으로 옮깁니다',
  tabUnpinTitle: '사이드 패널에서 내리기',
  closeTabTitle: '탭 닫기',
  emptyTitle: '사이드 고정 패널',
  emptyText: '자주 참고하는 창을 오른쪽에 1배 크기로 고정해 두고 캔버스와 함께 보세요.',
  quickActions: Object.freeze({
    chat: '채팅 고정',
    memo: '메모 고정',
    ontology: '기억 지도 고정',
    brief: '최신 브리프 보기',
  }),
  kindLabels: Object.freeze({
    chat: '대화',
    brief: '브리프',
    memo: '메모',
    ontology: '기억 지도',
    file: '파일',
    terminal: '터미널',
    browser: '브라우저',
    settings: '설정',
    card: '카드',
  }),
});

export function clampSideDockWidth(width, viewportWidth = 1440) {
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const maxByViewport = Math.max(
    SIDE_DOCK_MIN_WIDTH,
    Math.min(Math.floor(vw * SIDE_DOCK_MAX_VIEWPORT_RATIO), Math.floor(vw - 360)),
  );
  const maxWidth = Math.min(SIDE_DOCK_MAX_WIDTH, maxByViewport);
  const raw = Number.isFinite(Number(width)) ? Number(width) : SIDE_DOCK_DEFAULT_WIDTH;
  return Math.round(Math.max(SIDE_DOCK_MIN_WIDTH, Math.min(maxWidth, raw)));
}

function sanitizeDescriptor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id.trim() && raw.id.trim().length <= 128 ? raw.id.trim() : '';
  const kind = typeof raw.kind === 'string' && raw.kind.trim() && raw.kind.trim().length <= 48 ? raw.kind.trim().toLowerCase() : '';
  const sourceKey = typeof raw.sourceKey === 'string' && raw.sourceKey.trim() && raw.sourceKey.trim().length <= 240 ? raw.sourceKey.trim() : null;
  const memoId = typeof raw.memoId === 'string' && raw.memoId.trim() && raw.memoId.trim().length <= 128 ? raw.memoId.trim() : null;
  if (!id && !kind && !sourceKey && !memoId) return null;
  return { id, kind, sourceKey, memoId };
}

export function extractSideDockCardDescriptor(card, kind = '') {
  if (!card) return null;
  const resolvedKind = String(
    kind
    || card.dataset?.deskWindowKind
    || (card.classList?.contains?.('egd-chat-card') ? 'chat'
      : card.classList?.contains?.('egd-ontology-card') ? 'ontology'
        : card.classList?.contains?.('egd-memo-card') ? 'memo'
          : card.classList?.contains?.('egd-settings-card') ? 'settings'
            : card.classList?.contains?.('egd-browser-card') ? 'browser'
              : card.classList?.contains?.('egd-file-card') ? 'file'
                : card.classList?.contains?.('egd-terminal-card') ? 'terminal' : '')
  ).toLowerCase();
  return sanitizeDescriptor({
    id: card.id || '',
    kind: resolvedKind,
    sourceKey: card.dataset?.sourceKey || null,
    memoId: card._memoRecord?.id || null,
  });
}

const SINGLETON_RESTORE_KINDS = new Set(['chat', 'ontology', 'settings']);

/**
 * Resolve a persisted Side-Dock card descriptor against live Canvas cards across restarts
 * even when sequential DOM IDs (`egd-ontology-card-N`) change after Firefox reboots.
 */
export function matchSideDockDescriptor(descriptor, cards = []) {
  if (!descriptor || !Array.isArray(cards) || !cards.length) return null;
  const live = cards.filter(c => c && c.isConnected !== false);
  if (descriptor.id) {
    const byId = live.find(c => c.id === descriptor.id);
    if (byId) return byId;
  }
  if (descriptor.memoId) {
    const byMemo = live.find(c => c._memoRecord?.id === descriptor.memoId);
    if (byMemo) return byMemo;
  }
  if (descriptor.sourceKey) {
    const bySource = live.find(c => c.dataset?.sourceKey === descriptor.sourceKey);
    if (bySource) return bySource;
  }
  if (descriptor.kind && SINGLETON_RESTORE_KINDS.has(descriptor.kind)) {
    const byKind = live.find(c => extractSideDockCardDescriptor(c)?.kind === descriptor.kind);
    if (byKind) return byKind;
  }
  return null;
}

export function normalizeSideDockPrefs(raw, viewportWidth = 1440) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const seen = new Set();
  const pinnedCardIds = [];
  if (Array.isArray(obj.pinnedCardIds)) {
    for (const item of obj.pinnedCardIds) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (!id || id.length > 128 || seen.has(id)) continue;
      seen.add(id);
      pinnedCardIds.push(id);
      if (pinnedCardIds.length >= 12) break;
    }
  }
  const pinnedCards = [];
  const descSeen = new Set();
  if (Array.isArray(obj.pinnedCards)) {
    for (const item of obj.pinnedCards) {
      const desc = sanitizeDescriptor(item);
      if (!desc) continue;
      const key = `${desc.id}|${desc.kind}|${desc.sourceKey || ''}|${desc.memoId || ''}`;
      if (descSeen.has(key)) continue;
      descSeen.add(key);
      pinnedCards.push(desc);
      if (pinnedCards.length >= 12) break;
    }
  } else if (pinnedCardIds.length) {
    for (const id of pinnedCardIds) {
      pinnedCards.push({ id, kind: '', sourceKey: null, memoId: null });
    }
  }
  const activeTabId = typeof obj.activeTabId === 'string' && obj.activeTabId.trim() && obj.activeTabId.trim().length <= 128
    ? obj.activeTabId.trim()
    : null;
  const activeCard = sanitizeDescriptor(obj.activeCard);
  const side = obj.side === 'left' ? 'left' : 'right';
  return {
    width: clampSideDockWidth(obj.width, viewportWidth),
    collapsed: obj.collapsed === true,
    side,
    pinnedCardIds,
    pinnedCards,
    activeTabId,
    activeCard,
  };
}

export function sideDockReservedWidth({ open = false, collapsed = false, width = SIDE_DOCK_DEFAULT_WIDTH, viewportWidth = 1440 } = {}) {
  if (!open || collapsed) return 0;
  return clampSideDockWidth(width, viewportWidth);
}

/**
 * Computes the safe inner bounding rect for floating popovers/menus opened from a card
 * pinned inside `#egd-side-dock` (both right-docked and left-docked), keeping 0px spill
 * onto the Canvas.
 */
export function computeSideDockMenuBounds(dockRect, { viewportWidth = 1440, viewportHeight = 900, pad = 8 } = {}) {
  if (!dockRect || !Number.isFinite(dockRect.left) || !Number.isFinite(dockRect.right) || dockRect.width <= 0) {
    return null;
  }
  const margin = Number.isFinite(pad) && pad >= 0 ? Math.round(pad) : 8;
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
  const left = Math.max(margin, Math.round(dockRect.left) + margin);
  const right = Math.max(left + 1, Math.min(vw - margin, Math.round(dockRect.right) - margin));
  const rawTop = Number.isFinite(dockRect.top) ? Math.round(dockRect.top) : 0;
  const rawBottom = Number.isFinite(dockRect.bottom) ? Math.round(dockRect.bottom) : vh;
  const top = Math.max(margin, rawTop + margin);
  const bottom = Math.max(top + 1, Math.min(vh - margin, rawBottom - margin));
  return {
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

export function nextSideDockTabIndex(key, current, count) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const idx = Number.isInteger(current) && current >= 0 && current < count ? current : 0;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (idx + 1) % count;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (idx - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return -1;
}

/**
 * IME-safe and macOS Option-key-safe keyboard shortcut resolver for cycling Side-Dock tabs.
 * Returns -1 for Alt+[, +1 for Alt+], or 0 otherwise.
 */
export function sideDockCycleKeyDelta(ev) {
  if (!ev || ev.isComposing || ev.keyCode === 229 || ev.repeat || ev.defaultPrevented) return 0;
  if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return 0;
  if (ev.code === 'BracketLeft' || ev.key === '[') return -1;
  if (ev.code === 'BracketRight' || ev.key === ']') return 1;
  return 0;
}

function captureCardSnapshot(card) {
  return {
    left: card.style?.left || `${card.offsetLeft || 0}px`,
    top: card.style?.top || `${card.offsetTop || 0}px`,
    width: card.style?.width || `${card.offsetWidth || 420}px`,
    height: card.style?.height || `${card.offsetHeight || 360}px`,
    minWidth: card.style?.minWidth || '',
    minHeight: card.style?.minHeight || '',
    maxWidth: card.style?.maxWidth || '',
    maxHeight: card.style?.maxHeight || '',
    zIndex: card.style?.zIndex || '',
  };
}

function restoreCardSnapshot(card, snapshot) {
  if (!card || !snapshot || !card.style) return;
  card.style.left = snapshot.left;
  card.style.top = snapshot.top;
  card.style.width = snapshot.width;
  card.style.height = snapshot.height;
  if ('minWidth' in snapshot) card.style.minWidth = snapshot.minWidth;
  if ('minHeight' in snapshot) card.style.minHeight = snapshot.minHeight;
  if ('maxWidth' in snapshot) card.style.maxWidth = snapshot.maxWidth;
  if ('maxHeight' in snapshot) card.style.maxHeight = snapshot.maxHeight;
  card.style.zIndex = snapshot.zIndex;
}

function clearPinnedCardInlineBox(card) {
  if (!card?.style) return;
  card.style.left = '';
  card.style.top = '';
  card.style.width = '';
  card.style.height = '';
  card.style.minWidth = '';
  card.style.minHeight = '';
  card.style.maxWidth = '';
  card.style.maxHeight = '';
  card.style.zIndex = '';
}

function defaultLabelForCard(card, kind) {
  const mapped = SIDE_DOCK_TEXT.kindLabels[kind] || SIDE_DOCK_TEXT.kindLabels.card;
  const titleEl = card?.querySelector?.('.egd-chat-card-title, .egd-desk-window-title, .egd-memo-title, .egd-card-title');
  const raw = String(titleEl?.textContent || '').replace(/\s+/g, ' ').trim();
  if (!raw) return mapped;
  return raw.length > 22 ? `${raw.slice(0, 21).trimEnd()}…` : raw;
}

export function createSideDock({
  window: win,
  document: doc,
  el,
  deskIcon = () => null,
  readPref = () => null,
  writePref = () => {},
  onLayoutChange = () => {},
  onUnpinCard = () => {},
  onRequestCanvasHost = () => doc.getElementById('egd-canvas-layer') || doc.documentElement,
  onCardLabel = null,
  quickActions = [],
} = {}) {
  const viewportWidth = () => Number(win?.innerWidth) || Number(doc?.documentElement?.clientWidth) || 1440;
  const initial = normalizeSideDockPrefs(readPref(SIDE_DOCK_PREF_KEY), viewportWidth());

  let width = initial.width;
  let collapsed = initial.collapsed;
  let side = initial.side;
  let emptyOpen = false;
  let activeId = null;
  let disposed = false;
  const entries = [];

  let panel = null;
  let tabsEl = null;
  let stageEl = null;
  let emptyEl = null;
  let unpinBtn = null;
  let flipSideBtn = null;
  let collapseBtn = null;
  let splitterEl = null;
  let collapsedTabEl = null;
  let dragState = null;

  let restoring = false;
  let restoreTimer = 0;
  let restoreSessionCancelled = false;

  const cancelPendingRestore = () => {
    restoreSessionCancelled = true;
    if (restoreTimer) {
      try { (win?.clearTimeout || clearTimeout)(restoreTimer); } catch {}
      restoreTimer = 0;
    }
  };

  const persistPrefs = () => {
    if (restoring || disposed) return;
    const cardEntries = entries.filter(e => e.card && e.id);
    const pinnedCardIds = cardEntries.map(e => e.id);
    const pinnedCards = cardEntries.map(e => extractSideDockCardDescriptor(e.card, e.kind)).filter(Boolean);
    const activeEntry = entries.find(e => e.id === activeId) || null;
    const activeTabId = activeId || null;
    const activeCard = activeEntry?.card ? extractSideDockCardDescriptor(activeEntry.card, activeEntry.kind) : null;
    try { writePref(SIDE_DOCK_PREF_KEY, { width, collapsed, side, pinnedCardIds, pinnedCards, activeTabId, activeCard }); } catch {}
  };

  const hasTabs = () => entries.length > 0;
  const isOpen = () => hasTabs() || emptyOpen;
  const isVisible = () => isOpen() && !collapsed;
  const reservedWidth = () => sideDockReservedWidth({ open: isOpen(), collapsed, width, viewportWidth: viewportWidth() });
  const reservedInsets = () => {
    const w = reservedWidth();
    return { left: side === 'left' ? w : 0, right: side === 'right' ? w : 0 };
  };

  const findEntry = (cardOrId) => {
    if (!cardOrId) return null;
    if (typeof cardOrId === 'string') return entries.find(e => e.id === cardOrId) || null;
    return entries.find(e => e.card === cardOrId || e.id === cardOrId.id) || null;
  };

  const syncRootState = () => {
    const root = doc?.documentElement;
    if (!root) return;
    const clamped = clampSideDockWidth(width, viewportWidth());
    width = clamped;
    const open = isOpen();
    const visible = open && !collapsed;
    const isLeft = side === 'left';
    root.classList?.toggle?.('egd-side-dock-open', visible);
    root.classList?.toggle?.('egd-side-dock-collapsed', hasTabs() && collapsed);
    root.classList?.toggle?.('egd-side-dock-left', isLeft);
    if (root.style?.setProperty) {
      const offset = `${visible ? clamped : 0}px`;
      const leftOff = `${visible && isLeft ? clamped : 0}px`;
      const rightOff = `${visible && !isLeft ? clamped : 0}px`;
      root.style.setProperty('--egd-side-dock-width', offset);
      root.style.setProperty('--egd-side-dock-offset', offset);
      root.style.setProperty('--egd-side-dock-left-offset', leftOff);
      root.style.setProperty('--egd-side-dock-right-offset', rightOff);
    }
    if (panel) {
      panel.hidden = !visible;
      if (panel.dataset) panel.dataset.side = side;
      if (panel.style) panel.style.width = `${clamped}px`;
    }
    if (flipSideBtn) {
      const title = isLeft ? SIDE_DOCK_TEXT.flipSideToRightTitle : SIDE_DOCK_TEXT.flipSideToLeftTitle;
      flipSideBtn.setAttribute?.('title', title);
      flipSideBtn.setAttribute?.('aria-label', title);
      flipSideBtn.setAttribute?.('aria-pressed', String(isLeft));
    }
    if (splitterEl) {
      const maxWidth = clampSideDockWidth(SIDE_DOCK_MAX_WIDTH, viewportWidth());
      splitterEl.setAttribute?.('aria-valuemin', String(SIDE_DOCK_MIN_WIDTH));
      splitterEl.setAttribute?.('aria-valuemax', String(maxWidth));
      splitterEl.setAttribute?.('aria-valuenow', String(clamped));
    }
    if (collapsedTabEl) {
      collapsedTabEl.hidden = !(hasTabs() && collapsed);
      const countText = entries.length > 1 ? ` (${entries.length})` : '';
      collapsedTabEl.textContent = `사이드 패널${countText}`;
      collapsedTabEl.setAttribute?.('aria-label', `${SIDE_DOCK_TEXT.expandButton}${countText}`);
    }
  };

  const notifyLayout = (reason) => {
    syncRootState();
    try { onLayoutChange({ reason, open: isOpen(), hasTabs: hasTabs(), tabCount: entries.length, visible: isVisible(), collapsed, side, width: reservedWidth(), insets: reservedInsets(), activeId }); } catch {}
  };

  const renderTabsAndStage = () => {
    if (!panel || !tabsEl || !stageEl) return;
    if (entries.length && !entries.some(e => e.id === activeId)) {
      activeId = entries[entries.length - 1].id;
    }
    if (!entries.length) activeId = null;

    const tabNodes = entries.map((entry, idx) => {
      const selected = entry.id === activeId;
      const dismissEntry = () => {
        if (entry.card) unpinCard(entry.card, { focus: false });
        else removeTab(entry.id);
      };
      const closeLabel = entry.card ? SIDE_DOCK_TEXT.tabUnpinTitle : SIDE_DOCK_TEXT.closeTabTitle;
      const closeBtn = el('button', {
        type: 'button',
        class: 'egd-side-dock-tab-close',
        tabindex: '-1',
        title: closeLabel,
        'aria-label': closeLabel,
        data: { testid: 'side-dock-tab-close', tabId: entry.id },
        onmousedown: (ev) => { ev.stopPropagation(); },
        onclick: (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          dismissEntry();
        },
      }, '×');
      const tab = el('div', {
        class: `egd-side-dock-tab${selected ? ' egd-side-dock-tab-active' : ''}`,
        role: 'tab',
        tabindex: selected ? '0' : '-1',
        'aria-selected': String(selected),
        title: entry.label,
        data: { testid: 'side-dock-tab', tabId: entry.id, kind: entry.kind },
        onmousedown: (ev) => {
          if (ev.button === 1) ev.preventDefault();
        },
        onauxclick: (ev) => {
          if (ev.button !== 1) return;
          ev.preventDefault();
          ev.stopPropagation();
          dismissEntry();
        },
        onclick: () => selectTab(entry.id),
        onkeydown: (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            ev.stopPropagation();
            selectTab(entry.id);
            return;
          }
          const next = nextSideDockTabIndex(ev.key, idx, entries.length);
          if (next < 0) return;
          ev.preventDefault();
          ev.stopPropagation();
          selectTab(entries[next].id);
          tabsEl.querySelectorAll?.('[role="tab"]')?.[next]?.focus?.({ preventScroll: true });
        },
      },
      el('span', { class: 'egd-side-dock-tab-label' }, entry.label),
      closeBtn);
      return tab;
    });
    tabsEl.replaceChildren(...tabNodes);

    const activeEntry = entries.find(e => e.id === activeId) || null;
    if (unpinBtn) {
      unpinBtn.hidden = !(activeEntry && activeEntry.card);
    }

    if (emptyEl) {
      const showEmpty = entries.length === 0 && emptyOpen;
      emptyEl.hidden = !showEmpty;
      if (showEmpty && emptyEl.parentNode !== stageEl) stageEl.appendChild(emptyEl);
    }

    for (const entry of entries) {
      const node = entry.card || entry.customNode;
      if (!node) continue;
      if (entry.card) clearPinnedCardInlineBox(entry.card);
      const isActive = entry.id === activeId;
      if (node.parentNode !== stageEl) stageEl.appendChild(node);
      node.hidden = !isActive;
      node.classList?.toggle?.('egd-side-dock-active-pane', isActive);
    }

    if (activeEntry?.onActivate) {
      try { activeEntry.onActivate(); } catch {}
    }
  };

  const onSplitterMove = (ev) => {
    if (!dragState) return;
    const dx = side === 'left' ? (ev.clientX - dragState.startX) : (dragState.startX - ev.clientX);
    const next = clampSideDockWidth(dragState.startWidth + dx, viewportWidth());
    if (next === width) return;
    width = next;
    notifyLayout('resize');
  };

  const stopSplitterDrag = () => {
    if (!dragState) return;
    dragState = null;
    if (splitterEl?.dataset) delete splitterEl.dataset.resizing;
    panel?.classList?.remove?.('egd-side-dock-resizing');
    win?.removeEventListener?.('mousemove', onSplitterMove, true);
    win?.removeEventListener?.('mouseup', stopSplitterDrag, true);
    persistPrefs();
    notifyLayout('resize-end');
  };

  const ensureMounted = () => {
    if (panel && panel.isConnected !== false) return panel;
    splitterEl = el('div', {
      id: 'egd-side-dock-splitter',
      class: 'egd-side-dock-splitter',
      role: 'separator',
      tabindex: '0',
      'aria-orientation': 'vertical',
      'aria-label': SIDE_DOCK_TEXT.splitterLabel,
      title: SIDE_DOCK_TEXT.splitterTitle || SIDE_DOCK_TEXT.splitterLabel,
      data: { testid: 'side-dock-splitter' },
      onmousedown: (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        dragState = { startX: ev.clientX, startWidth: width };
        if (splitterEl?.dataset) splitterEl.dataset.resizing = 'true';
        panel?.classList?.add?.('egd-side-dock-resizing');
        win?.addEventListener?.('mousemove', onSplitterMove, true);
        win?.addEventListener?.('mouseup', stopSplitterDrag, true);
      },
      ondblclick: (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (dragState) stopSplitterDrag();
        setWidth(SIDE_DOCK_DEFAULT_WIDTH, { persist: true });
      },
      onkeydown: (ev) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
        ev.preventDefault();
        ev.stopPropagation();
        const step = ev.shiftKey ? SIDE_DOCK_SPLITTER_SHIFT_STEP_PX : SIDE_DOCK_SPLITTER_STEP_PX;
        const widenKey = side === 'left' ? 'ArrowRight' : 'ArrowLeft';
        const narrowKey = side === 'left' ? 'ArrowLeft' : 'ArrowRight';
        if (ev.key === widenKey) setWidth(width + step, { persist: true });
        else if (ev.key === narrowKey) setWidth(width - step, { persist: true });
        else if (ev.key === 'Home') setWidth(SIDE_DOCK_MIN_WIDTH, { persist: true });
        else if (ev.key === 'End') setWidth(SIDE_DOCK_MAX_WIDTH, { persist: true });
      },
    });

    tabsEl = el('div', {
      class: 'egd-side-dock-tabs',
      role: 'tablist',
      'aria-label': SIDE_DOCK_TEXT.tabsLabel,
      data: { testid: 'side-dock-tabs' },
    });

    unpinBtn = el('button', {
      type: 'button',
      class: 'egd-side-dock-btn egd-side-dock-unpin-btn',
      title: SIDE_DOCK_TEXT.unpinButtonTitle,
      'aria-label': SIDE_DOCK_TEXT.unpinButtonTitle,
      data: { testid: 'side-dock-unpin' },
      hidden: true,
      onclick: (ev) => {
        ev.stopPropagation();
        const cur = entries.find(e => e.id === activeId);
        if (cur?.card) unpinCard(cur.card, { focus: true });
      },
    }, deskIcon('detach', 'egd-ui-icon'));

    flipSideBtn = el('button', {
      type: 'button',
      class: 'egd-side-dock-btn egd-side-dock-side-btn',
      title: side === 'left' ? SIDE_DOCK_TEXT.flipSideToRightTitle : SIDE_DOCK_TEXT.flipSideToLeftTitle,
      'aria-label': SIDE_DOCK_TEXT.flipSideButton,
      'aria-pressed': String(side === 'left'),
      data: { testid: 'side-dock-flip-side' },
      onclick: (ev) => {
        ev.stopPropagation();
        toggleSide();
      },
    }, deskIcon('sidepanel', 'egd-ui-icon'));

    collapseBtn = el('button', {
      type: 'button',
      class: 'egd-side-dock-btn egd-side-dock-collapse-btn',
      title: SIDE_DOCK_TEXT.collapseButtonTitle,
      'aria-label': SIDE_DOCK_TEXT.collapseButton,
      data: { testid: 'side-dock-collapse' },
      onclick: (ev) => {
        ev.stopPropagation();
        if (!hasTabs() && emptyOpen) {
          closeEmpty();
          return;
        }
        setCollapsed(true);
        collapsedTabEl?.focus?.({ preventScroll: true });
      },
    }, deskIcon('chevron', 'egd-ui-icon'));

    const head = el('div', { class: 'egd-side-dock-head' },
      tabsEl,
      el('div', { class: 'egd-side-dock-actions' }, unpinBtn, flipSideBtn, collapseBtn),
    );

    const resolvedActions = Array.isArray(quickActions) ? quickActions.filter(a => a && typeof a.run === 'function') : [];
    const quickGrid = resolvedActions.length
      ? el('div', { class: 'egd-side-dock-quick-grid', role: 'group', 'aria-label': SIDE_DOCK_TEXT.panelLabel },
        ...resolvedActions.map(action => el('button', {
          type: 'button',
          class: 'egd-side-dock-quick-btn',
          title: action.title || action.label,
          data: { quickAction: action.id, testid: `side-dock-quick-${action.id}` },
          onclick: (ev) => {
            ev.stopPropagation();
            try { action.run(); } catch {}
          },
        }, action.icon ? deskIcon(action.icon, 'egd-ui-icon') : null, el('span', {}, action.label))))
      : null;

    emptyEl = el('div', {
      id: 'egd-side-dock-empty',
      class: 'egd-side-dock-empty',
      hidden: true,
      data: { testid: 'side-dock-empty' },
    },
    el('div', { class: 'egd-side-dock-empty-title' }, SIDE_DOCK_TEXT.emptyTitle),
    el('p', { class: 'egd-side-dock-empty-desc' }, SIDE_DOCK_TEXT.emptyText),
    quickGrid);

    stageEl = el('div', { class: 'egd-side-dock-stage', data: { testid: 'side-dock-stage' } }, emptyEl);

    panel = el('aside', {
      id: 'egd-side-dock',
      class: 'egd-edge egd-frosted',
      role: 'complementary',
      'aria-label': SIDE_DOCK_TEXT.panelLabel,
      hidden: true,
      data: { testid: 'side-dock' },
    }, splitterEl, head, stageEl);

    collapsedTabEl = el('button', {
      id: 'egd-side-dock-collapsed-tab',
      type: 'button',
      class: 'egd-edge egd-frosted',
      title: SIDE_DOCK_TEXT.expandButtonTitle,
      'aria-label': SIDE_DOCK_TEXT.expandButton,
      hidden: true,
      data: { testid: 'side-dock-expand' },
      onclick: (ev) => {
        ev.stopPropagation();
        setCollapsed(false);
        tabsEl?.querySelector?.('[aria-selected="true"]')?.focus?.({ preventScroll: true });
      },
    }, '사이드 패널');

    doc.documentElement.appendChild(panel);
    doc.documentElement.appendChild(collapsedTabEl);
    syncRootState();
    return panel;
  };

  const onWindowResize = () => {
    if (!hasTabs() && !emptyOpen) return;
    notifyLayout('window-resize');
  };
  win?.addEventListener?.('resize', onWindowResize);

  function pinCard(card, { label = null, kind = null, activate = true } = {}) {
    if (disposed || !card) return false;
    if (!restoring) cancelPendingRestore();
    ensureMounted();
    const existing = findEntry(card);
    if (existing) {
      if (activate) activeId = existing.id;
      collapsed = false;
      persistPrefs();
      renderTabsAndStage();
      notifyLayout('activate');
      return true;
    }

    const cardKind = kind || card.dataset?.deskWindowKind || (card.classList?.contains?.('egd-chat-card') ? 'chat' : 'card');
    if (card._deskWindowShell?.isCollapsed?.()) {
      try { card._deskWindowShell.setCollapsed(false, { quiet: true }); } catch {}
    }
    const snapshot = captureCardSnapshot(card);
    card._sideDockSnapshot = snapshot;
    clearPinnedCardInlineBox(card);
    card.classList?.add?.('egd-side-dock-card');
    if (card.dataset) card.dataset.sideDockPinned = 'true';
    card.querySelector?.('.egd-desk-window-pin-side')?.setAttribute?.('aria-pressed', 'true');

    const resolvedLabel = label || (typeof onCardLabel === 'function' ? onCardLabel(card, cardKind) : null) || defaultLabelForCard(card, cardKind);
    const id = card.id || `side-dock-${entries.length + 1}`;
    const entry = { id, kind: cardKind, label: resolvedLabel, card, customNode: null, snapshot, onRemove: null, onActivate: null };
    entries.push(entry);
    emptyOpen = false;
    if (activate || !activeId) activeId = id;
    collapsed = false;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('pin');
    return true;
  }

  function unpinCard(cardOrId, { focus = true, restoreToHost = true } = {}) {
    if (!restoring) cancelPendingRestore();
    const entry = findEntry(cardOrId);
    if (!entry || !entry.card) return false;
    const idx = entries.indexOf(entry);
    if (idx >= 0) entries.splice(idx, 1);

    const card = entry.card;
    const snapshot = card._sideDockSnapshot || entry.snapshot;
    card.hidden = false;
    card.classList?.remove?.('egd-side-dock-card');
    card.classList?.remove?.('egd-side-dock-active-pane');
    if (card.dataset) delete card.dataset.sideDockPinned;
    card.querySelector?.('.egd-desk-window-pin-side')?.setAttribute?.('aria-pressed', 'false');
    delete card._sideDockSnapshot;

    if (restoreToHost) {
      const host = onRequestCanvasHost();
      if (host && card.parentNode !== host) host.appendChild(card);
      restoreCardSnapshot(card, snapshot);
    }

    if (activeId === entry.id) {
      activeId = entries[Math.min(idx, entries.length - 1)]?.id || null;
    }
    if (!entries.length) collapsed = false;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('unpin');
    try { onUnpinCard(card, { snapshot, focus }); } catch {}
    return true;
  }

  function mountCustomTab({ id, kind = 'brief', label = SIDE_DOCK_TEXT.kindLabels.brief, node, activate = true, onRemove = null, onActivate = null } = {}) {
    if (disposed || !id || !node) return false;
    ensureMounted();
    const existing = findEntry(id);
    if (existing) {
      if (existing.customNode && existing.customNode !== node) existing.customNode.remove?.();
      existing.customNode = node;
      existing.label = label;
      existing.kind = kind;
      existing.onRemove = onRemove;
      existing.onActivate = onActivate;
    } else {
      entries.push({ id, kind, label, card: null, customNode: node, snapshot: null, onRemove, onActivate });
    }
    node.classList?.add?.('egd-side-dock-custom');
    emptyOpen = false;
    if (activate || !activeId) activeId = id;
    collapsed = false;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('mount-custom');
    return true;
  }

  function removeTab(cardOrId, { restoreCard = false } = {}) {
    const entry = findEntry(cardOrId);
    if (!entry) return false;
    if (entry.card) {
      return unpinCard(entry.card, { focus: false, restoreToHost: restoreCard });
    }
    const idx = entries.indexOf(entry);
    if (idx >= 0) entries.splice(idx, 1);
    entry.customNode?.remove?.();
    try { entry.onRemove?.(); } catch {}
    if (activeId === entry.id) {
      activeId = entries[Math.min(idx, entries.length - 1)]?.id || null;
    }
    if (!entries.length) collapsed = false;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('remove');
    return true;
  }

  function selectTab(id) {
    const entry = findEntry(id);
    if (!entry) return false;
    activeId = entry.id;
    if (collapsed) collapsed = false;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('select');
    return true;
  }

  function cycleTab(delta = 1) {
    if (disposed || !isVisible() || entries.length < 2) return null;
    const step = Number(delta) < 0 ? -1 : 1;
    const cur = entries.findIndex(e => e.id === activeId);
    const nextIdx = ((cur < 0 ? 0 : cur) + step + entries.length) % entries.length;
    const target = entries[nextIdx];
    if (!target) return null;
    selectTab(target.id);
    return target.id;
  }

  function setCollapsed(next) {
    const want = next === true;
    if (collapsed === want) return false;
    collapsed = want;
    persistPrefs();
    notifyLayout(collapsed ? 'collapse' : 'expand');
    return true;
  }

  function openEmpty() {
    if (disposed) return false;
    if (hasTabs()) {
      setCollapsed(false);
      return true;
    }
    ensureMounted();
    emptyOpen = true;
    collapsed = false;
    renderTabsAndStage();
    notifyLayout('open-empty');
    return true;
  }

  function closeEmpty() {
    if (!emptyOpen) return false;
    emptyOpen = false;
    renderTabsAndStage();
    notifyLayout('close-empty');
    return true;
  }

  function toggleCollapsed() {
    if (!hasTabs()) {
      return emptyOpen ? closeEmpty() : openEmpty();
    }
    return setCollapsed(!collapsed);
  }

  function setWidth(nextWidth, { persist = true } = {}) {
    const clamped = clampSideDockWidth(nextWidth, viewportWidth());
    if (clamped === width) return width;
    width = clamped;
    if (persist) persistPrefs();
    notifyLayout('width');
    return width;
  }

  function setSide(nextSide, { persist = true } = {}) {
    const resolved = nextSide === 'left' ? 'left' : 'right';
    if (side === resolved) return side;
    side = resolved;
    if (persist) persistPrefs();
    notifyLayout('side');
    return side;
  }

  function toggleSide() {
    return setSide(side === 'left' ? 'right' : 'left', { persist: true });
  }

  function refreshTabLabel(cardOrId, label) {
    const entry = findEntry(cardOrId);
    if (!entry || !label) return false;
    entry.label = label;
    renderTabsAndStage();
    return true;
  }

  function restoreSavedSession({ resolveCard = null, listCards = null, retryDelaysMs = [] } = {}) {
    if (disposed || (typeof resolveCard !== 'function' && typeof listCards !== 'function')) {
      return { restored: 0, restoredIds: [], pending: 0 };
    }
    cancelPendingRestore();
    restoreSessionCancelled = false;

    const saved = normalizeSideDockPrefs(readPref(SIDE_DOCK_PREF_KEY) || initial, viewportWidth());
    width = saved.width;
    side = saved.side;
    const targets = saved.pinnedCards.length
      ? saved.pinnedCards
      : saved.pinnedCardIds.map(id => ({ id, kind: '', sourceKey: null, memoId: null }));
    if (!targets.length) return { restored: 0, restoredIds: [], pending: 0 };

    const restoredByTargetIndex = new Map();
    const restoredIds = [];
    const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs.filter(n => typeof n === 'number' && n > 0) : [];

    const runAttempt = (attemptIndex) => {
      if (disposed || restoreSessionCancelled) return { restored: restoredIds.length, restoredIds: [...restoredIds], pending: 0 };
      const availableCards = typeof listCards === 'function' ? (listCards() || []) : [];
      let newlyRestored = 0;

      restoring = true;
      try {
        for (let i = 0; i < targets.length; i++) {
          if (restoredByTargetIndex.has(i)) continue;
          const desc = targets[i];
          let card = null;
          if (typeof resolveCard === 'function' && desc.id) {
            try { card = resolveCard(desc.id, desc); } catch { card = null; }
          }
          if ((!card || card.isConnected === false) && availableCards.length) {
            card = matchSideDockDescriptor(desc, availableCards);
          }
          if (!card || card.isConnected === false) continue;
          if (findEntry(card)) {
            restoredByTargetIndex.set(i, card.id);
            continue;
          }
          if (pinCard(card, { activate: false })) {
            const actualId = card.id || desc.id;
            restoredByTargetIndex.set(i, actualId);
            restoredIds.push(actualId);
            newlyRestored++;
          }
        }

        if (newlyRestored > 0) {
          let desiredActive = null;
          if (saved.activeTabId && findEntry(saved.activeTabId)) {
            desiredActive = saved.activeTabId;
          } else if (saved.activeCard) {
            const matchedActive = entries.find(e => e.card && matchSideDockDescriptor(saved.activeCard, [e.card]));
            if (matchedActive) desiredActive = matchedActive.id;
          }
          activeId = desiredActive || restoredIds[0] || entries[0]?.id || null;
          collapsed = saved.collapsed === true;
          renderTabsAndStage();
        }
      } finally {
        restoring = false;
      }

      const pending = targets.length - restoredByTargetIndex.size;
      if (newlyRestored > 0) {
        notifyLayout('restore-session');
      }
      if (pending > 0 && attemptIndex < delays.length) {
        const delay = delays[attemptIndex];
        restoreTimer = (win?.setTimeout || setTimeout)(() => {
          restoreTimer = 0;
          runAttempt(attemptIndex + 1);
        }, delay);
      } else if (restoredIds.length > 0 || pending > 0) {
        if (!entries.length) collapsed = false;
        persistPrefs();
        if (!entries.length) syncRootState();
      }
      return { restored: restoredIds.length, restoredIds: [...restoredIds], pending };
    };

    return runAttempt(0);
  }

  function dispose() {
    if (disposed) return;
    cancelPendingRestore();
    disposed = true;
    stopSplitterDrag();
    win?.removeEventListener?.('resize', onWindowResize);
    for (const entry of [...entries]) {
      if (entry.card) unpinCard(entry.card, { focus: false, restoreToHost: true });
      else removeTab(entry.id);
    }
    panel?.remove?.();
    collapsedTabEl?.remove?.();
    panel = null;
    collapsedTabEl = null;
    syncRootState();
  }

  return {
    pinCard,
    unpinCard,
    mountCustomTab,
    removeTab,
    selectTab,
    cycleTab,
    openEmpty,
    closeEmpty,
    isEmptyOpen: () => !hasTabs() && emptyOpen,
    tabCount: () => entries.length,
    restoreSavedSession,
    setCollapsed,
    toggleCollapsed,
    setWidth,
    setSide,
    toggleSide,
    getSide: () => side,
    refreshTabLabel,
    isPinned: (cardOrId) => !!findEntry(cardOrId),
    hasTabs,
    isVisible,
    isCollapsed: () => collapsed,
    reservedWidth,
    reservedInsets,
    getWidth: () => width,
    activeEntry: () => entries.find(e => e.id === activeId) || null,
    listEntries: () => entries.map(({ id, kind, label, card }) => ({ id, kind, label, isCard: !!card })),
    getElement: () => panel,
    dispose,
  };
}
