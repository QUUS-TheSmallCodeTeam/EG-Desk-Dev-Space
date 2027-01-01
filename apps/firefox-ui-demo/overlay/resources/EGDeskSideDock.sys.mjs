// EGDeskSideDock: fixed 1x right-side viewport dock for pinning Chat, Visual Brief,
// Memo, Ontology, File, Terminal, Browser, or Settings cards alongside the infinite
// Canvas AND Focus Mode without losing live DOM/editor/PTY state or saved coordinates.

import { clipSingleLineText, extractSafeFileBaseName } from './EGDeskTextSanitizer.sys.mjs';

const SIDE_DOCK_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SIDE_DOCK_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g;

function isSafeSideDockKey(key) {
  return typeof key === 'string' && key.length > 0 && !SIDE_DOCK_FORBIDDEN_KEYS.has(key);
}

function ownSideDockWeight(map, key) {
  if (!map || typeof map !== 'object' || !isSafeSideDockKey(key) || !Object.hasOwn(map, key)) return undefined;
  return map[key];
}

function sanitizeSideDockLabel(raw, maxChars = 0) {
  let s = '';
  if (typeof raw === 'string') s = raw;
  else if (raw !== null && raw !== undefined) {
    try { s = String(raw); } catch { s = ''; }
  }
  const clean = s.replace(SIDE_DOCK_UNSAFE_CTRL_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || !(maxChars > 0)) return clean;
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

function isSideDockImeEvent(ev) {
  return Boolean(ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229);
}

function resolveSideDockKindLabel(kind) {
  return typeof kind === 'string' && Object.hasOwn(SIDE_DOCK_TEXT.kindLabels, kind)
    ? SIDE_DOCK_TEXT.kindLabels[kind]
    : SIDE_DOCK_TEXT.kindLabels.card;
}

export const SIDE_DOCK_MIN_WIDTH = 320;
export const SIDE_DOCK_MAX_WIDTH = 640;
export const SIDE_DOCK_DEFAULT_WIDTH = 420;
export const SIDE_DOCK_MAX_VIEWPORT_RATIO = 0.5;
export const SIDE_DOCK_SPLITTER_STEP_PX = 24;
export const SIDE_DOCK_SPLITTER_SHIFT_STEP_PX = 64;
export const SIDE_DOCK_PREF_KEY = 'egdesk.sideDock.v1';
export const SIDE_DOCK_LAYOUT_MODES = Object.freeze(['tabs', 'stack']);
export const SIDE_DOCK_STACK_MAX_VISIBLE = 3;
export const SIDE_DOCK_STACK_MIN_RATIO = 0.15;
export const SIDE_DOCK_STACK_RESIZER_STEP = 0.05;
export const SIDE_DOCK_STACK_RESIZER_SHIFT_STEP = 0.1;

export const SIDE_DOCK_TEXT = Object.freeze({
  panelLabel: '사이드 패널',
  tabsLabel: '고정된 패널 목록',
  splitterLabel: '사이드 패널 너비 조절',
  splitterTitle: '사이드 패널 너비 조절 (더블클릭: 기본 420px)',
  pinButton: '사이드 패널에 고정',
  pinButtonTitle: '오른쪽 사이드 패널에 1배 크기로 고정합니다',
  unpinButton: '캔버스로 보내기',
  unpinButtonTitle: '고정을 풀고 원래 캔버스 자리로 되돌립니다',
  popToCanvasButton: '캔버스로 꺼내기',
  popToCanvasTitle: '이 대화를 캔버스로 꺼내어 프로젝트 공간에서 봅니다',
  sendToSideStackButton: '사이드 패널에 고정',
  expandButton: '사이드 패널 열기',
  expandButtonTitle: '고정된 사이드 패널 펼치기 (⌘⇧\\)',
  flipSideToLeft: '왼쪽으로 옮기기',
  flipSideToRight: '오른쪽으로 옮기기',
  flipSideToLeftTitle: '사이드 패널을 왼쪽으로 옮깁니다',
  flipSideToRightTitle: '사이드 패널을 오른쪽으로 옮깁니다',
  layoutToggleToStack: '스택 보기',
  layoutToggleToTabs: '탭 보기',
  layoutToggleToStackTitle: '최대 3개 카드를 세로 스택으로 함께 봅니다',
  layoutToggleToTabsTitle: '한 번에 한 카드씩 탭으로 봅니다',
  stackCollapseTitle: '스택 카드 접기',
  stackExpandTitle: '스택 카드 펼치기',
  stackResizerLabel: '스택 패널 높이 조절',
  stackResizerTitle: '스택 패널 높이 조절 (더블클릭: 균등 분할)',
  stackSummaryPrefix: '사이드 패널',
  fileUnmountedLabel: '폴더 연결 전',
  tabUnpinTitle: '사이드 패널에서 내리기',
  closeTabTitle: '탭 닫기',
  emptyTitle: '사이드 패널',
  emptyText: '자주 참고하는 카드를 옆에 고정해 두고 책상과 함께 보세요.',
  quickActions: Object.freeze({
    chat: '대화 옆에 두기',
    memo: '메모 옆에 두기',
    ontology: '기억 지도 옆에 두기',
    brief: 'Agent 브리프 보기',
  }),
  kindLabels: Object.freeze({
    chat: '대화',
    brief: '브리프',
    memo: '메모',
    widget: '위젯',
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
  const layoutMode = obj.layoutMode === 'stack' ? 'stack' : 'tabs';
  const stackCollapsedIds = [];
  const collapsedSeen = new Set();
  if (Array.isArray(obj.stackCollapsedIds)) {
    for (const item of obj.stackCollapsedIds) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (!id || id.length > 128 || collapsedSeen.has(id)) continue;
      collapsedSeen.add(id);
      stackCollapsedIds.push(id);
      if (stackCollapsedIds.length >= 12) break;
    }
  }
  const stackWeights = {};
  if (obj.stackWeights && typeof obj.stackWeights === 'object' && !Array.isArray(obj.stackWeights)) {
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(obj.stackWeights)) {
      const id = typeof rawKey === 'string' ? rawKey.trim() : '';
      const num = Number(rawVal);
      if (!isSafeSideDockKey(id) || id.length > 128 || !Number.isFinite(num) || num <= 0) continue;
      stackWeights[id] = Math.round(Math.max(SIDE_DOCK_STACK_MIN_RATIO, Math.min(1, num)) * 10000) / 10000;
      count += 1;
      if (count >= 12) break;
    }
  }
  return {
    width: clampSideDockWidth(obj.width, viewportWidth),
    collapsed: obj.collapsed === true,
    side,
    layoutMode,
    stackCollapsedIds,
    stackWeights,
    pinnedCardIds,
    pinnedCards,
    activeTabId,
    activeCard,
  };
}

/**
 * Selects up to `maxVisible` (default 3) entries to display simultaneously in
 * vertical `stack` mode, preserving entry order while guaranteeing `activeId`
 * is always inside the visible window when more than 3 cards are pinned.
 */
export function computeSideDockStackVisibleIds(entries = [], activeId = null, maxVisible = SIDE_DOCK_STACK_MAX_VISIBLE) {
  if (!Array.isArray(entries) || !entries.length) return [];
  const cap = Number.isInteger(maxVisible) && maxVisible > 0 ? maxVisible : SIDE_DOCK_STACK_MAX_VISIBLE;
  const ids = entries.map(item => (typeof item === 'string' ? item : item?.id)).filter(Boolean);
  if (ids.length <= cap) return ids;
  const activeIdx = activeId ? ids.indexOf(activeId) : -1;
  if (activeIdx < 0 || activeIdx < cap) return ids.slice(0, cap);
  return ids.slice(activeIdx - cap + 1, activeIdx + 1);
}

/**
 * Normalizes vertical stack flex weights for the currently expanded visible panes
 * so they sum to 1.0 and every pane satisfies the minimum height ratio floor.
 */
export function normalizeSideDockStackWeights(ids = [], savedWeights = {}, minRatio = SIDE_DOCK_STACK_MIN_RATIO) {
  const list = Array.isArray(ids) ? ids.filter(isSafeSideDockKey) : [];
  if (!list.length) return {};
  if (list.length === 1) return { [list[0]]: 1 };
  const floor = Math.min(Number.isFinite(minRatio) && minRatio > 0 ? minRatio : SIDE_DOCK_STACK_MIN_RATIO, 1 / list.length);
  const raw = list.map(id => {
    const val = Number(ownSideDockWeight(savedWeights, id));
    return Number.isFinite(val) && val > 0 ? val : (1 / list.length);
  });
  let sum = raw.reduce((acc, v) => acc + v, 0);
  let ratios = raw.map(v => (sum > 0 ? v / sum : 1 / list.length));
  // Enforce floor iteratively without breaking total = 1.
  for (let pass = 0; pass < 3; pass++) {
    let deficit = 0;
    let slack = 0;
    for (let i = 0; i < ratios.length; i++) {
      if (ratios[i] < floor) {
        deficit += floor - ratios[i];
        ratios[i] = floor;
      } else {
        slack += ratios[i] - floor;
      }
    }
    if (deficit <= 1e-6 || slack <= 1e-6) break;
    const scale = Math.max(0, (slack - deficit) / slack);
    for (let i = 0; i < ratios.length; i++) {
      if (ratios[i] > floor) ratios[i] = floor + (ratios[i] - floor) * scale;
    }
  }
  const rounded = ratios.map(v => Math.round(v * 10000) / 10000);
  const roundedSum = rounded.reduce((acc, v) => acc + v, 0);
  const diff = Math.round((1 - roundedSum) * 10000) / 10000;
  if (Math.abs(diff) > 0) {
    rounded[rounded.length - 1] = Math.round((rounded[rounded.length - 1] + diff) * 10000) / 10000;
  }
  const out = {};
  for (let i = 0; i < list.length; i++) out[list[i]] = rounded[i];
  return out;
}

/**
 * Adjusts an adjacent expanded pair (upperId, lowerId) by `deltaRatio`
 * (positive = drag down = taller upper pane, shorter lower pane), preserving
 * their combined weight and keeping both panes above `minRatio`.
 */
export function resizeSideDockStackPair(weights, upperId, lowerId, deltaRatio, minRatio = SIDE_DOCK_STACK_MIN_RATIO) {
  const safeCopy = {};
  if (weights && typeof weights === 'object') {
    for (const [k, v] of Object.entries(weights)) {
      if (isSafeSideDockKey(k)) safeCopy[k] = v;
    }
  }
  if (!weights || typeof weights !== 'object' || !isSafeSideDockKey(upperId) || !isSafeSideDockKey(lowerId) || upperId === lowerId) {
    return safeCopy;
  }
  if (!Object.hasOwn(weights, upperId) || !Object.hasOwn(weights, lowerId)) return safeCopy;
  const upper = Number(weights[upperId]);
  const lower = Number(weights[lowerId]);
  if (!Number.isFinite(upper) || !Number.isFinite(lower)) return safeCopy;
  const combined = upper + lower;
  const floor = Math.min(Number.isFinite(minRatio) && minRatio > 0 ? minRatio : SIDE_DOCK_STACK_MIN_RATIO, combined / 2);
  const delta = Number.isFinite(Number(deltaRatio)) ? Number(deltaRatio) : 0;
  const nextUpper = Math.round(Math.max(floor, Math.min(combined - floor, upper + delta)) * 10000) / 10000;
  const nextLower = Math.round((combined - nextUpper) * 10000) / 10000;
  return {
    ...safeCopy,
    [upperId]: nextUpper,
    [lowerId]: nextLower,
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
  if (!dockRect || !Number.isFinite(dockRect.left) || !Number.isFinite(dockRect.right) || !Number.isFinite(dockRect.width) || dockRect.width <= 0) {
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
  if (!ev || isSideDockImeEvent(ev) || ev.repeat || ev.defaultPrevented) return 0;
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

function clipSideDockLabel(raw, maxLen = 22) {
  const clean = sanitizeSideDockLabel(raw);
  if (!clean) return '';
  return sanitizeSideDockLabel(clipSingleLineText(clean, Math.max(maxLen, 64)), maxLen);
}

function safeFileBaseName(raw) {
  return extractSafeFileBaseName(raw, { collapseAllSlashes: true, stripTraversal: false });
}

const FILE_CARD_TITLE_SELECTOR = '.egdesk-file-title, .egd-file-card-detail-title, .egd-file-editor-title';
const FILE_CARD_ACTIVE_TREE_SELECTOR =
  '.egdesk-file-tree-item[aria-current="true"], .egdesk-file-tree-item[aria-selected="true"], [role="treeitem"][aria-current="true"], [role="treeitem"][aria-selected="true"]';
const FILE_CARD_ACTIVE_TAB_SELECTOR = '.egdesk-file-tab[aria-selected="true"], .egdesk-file-tab.is-active';
const FILE_CARD_IGNORED_TAB_IDS = new Set(['files', 'changes']);
const FILE_CARD_IGNORED_TAB_LABELS = new Set(['파일', '변경']);

function resolveLiveFileCardLabel(card) {
  if (!card) return '';
  const generic = new Set([SIDE_DOCK_TEXT.kindLabels.file, '연결된 폴더', '선택한 카드']);
  const pickClean = (value, { pathLike = false } = {}) => {
    const candidate = pathLike
      ? safeFileBaseName(value)
      : String(value || '').replace(/\s+/g, ' ').trim();
    if (!candidate || generic.has(candidate)) return '';
    return /^(?:file:\/\/|\/|[A-Za-z]:[\\/]|\\\\)/i.test(candidate) ? safeFileBaseName(candidate) : candidate;
  };
  const readActiveTab = () => {
    const activeTab = card.querySelector?.(FILE_CARD_ACTIVE_TAB_SELECTOR);
    if (!activeTab || FILE_CARD_IGNORED_TAB_IDS.has(activeTab.dataset?.tab || '')) return '';
    const tabRaw = String(activeTab.textContent || '').replace(/[×✕]\s*$/, '').trim();
    return tabRaw && !FILE_CARD_IGNORED_TAB_LABELS.has(tabRaw) ? pickClean(tabRaw) : '';
  };
  const candidates = [
    () => pickClean(card.querySelector?.(FILE_CARD_TITLE_SELECTOR)?.textContent),
    () => {
      const item = card.querySelector?.(FILE_CARD_ACTIVE_TREE_SELECTOR);
      return pickClean(item?.dataset?.name || item?.dataset?.relativePath, { pathLike: true });
    },
    readActiveTab,
    () => pickClean(
      card._fileView?.snapshot?.()?.path || card._fileRecord?.path || card._sourceRef?.path || card._filePath || '',
      { pathLike: true },
    ),
    () => pickClean(card._fileRecord?.name) || pickClean(card._fileRecord?.root?.name)
      || pickClean(card.querySelector?.('.egd-file-card-title, .egd-file-card-name, .egd-desk-window-title')?.textContent),
  ];
  for (const read of candidates) {
    const label = read();
    if (label) return clipSideDockLabel(label);
  }
  return '';
}

export function formatSideDockStackHeaderTitle(label, kind = 'card', { card = null } = {}) {
  const kindLabel = resolveSideDockKindLabel(kind);
  const raw = sanitizeSideDockLabel(label);
  if (kind === 'file' && (!raw || raw === kindLabel) && card) {
    const live = resolveLiveFileCardLabel(card);
    if (live) return live;
  }
  if (!raw || raw === kindLabel) {
    return kind === 'file' ? (SIDE_DOCK_TEXT.fileUnmountedLabel || '폴더 연결 전') : '';
  }
  if (kindLabel && raw.startsWith(kindLabel)) {
    const rest = raw.slice(kindLabel.length);
    const stripped = rest.match(/^\s*[·•:\-|/\u2014\u2013]\s*(.+)$/);
    if (stripped && stripped[1].trim()) return stripped[1].trim();
  }
  return raw;
}

function defaultLabelForCard(card, kind) {
  const mapped = resolveSideDockKindLabel(kind);
  if (kind === 'file' || card?.classList?.contains?.('egd-file-card')) {
    const fileLabel = resolveLiveFileCardLabel(card);
    if (fileLabel) return fileLabel;
  }
  if (kind === 'widget' || card?.classList?.contains?.('egd-widget-card')) {
    const wTitle = String(card?._widgetRecord?.title || card?.querySelector?.('.egd-widget-card-title')?.textContent || '').replace(/\s+/g, ' ').trim();
    if (wTitle) return clipSideDockLabel(wTitle);
  }
  const titleEl = card?.querySelector?.('.egd-chat-card-title, .egd-widget-card-title, .egd-file-card-title, .egd-desk-window-title, .egd-memo-title, .egd-card-title');
  const raw = String(titleEl?.textContent || '').replace(/\s+/g, ' ').trim();
  if (!raw) return mapped;
  return clipSideDockLabel(raw);
}

export function createSideDock({
  window: win,
  document: doc,
  el,
  deskIcon = () => null,
  readPref = () => null,
  writePref = () => {},
  onLayoutChange = () => {},
  onCardLeft = null,
  onLayoutChosen = null,
  onUnpinCard = () => {},
  onCardOnDesk = () => {}, // after that: it lies on the Desk again (not when the window goes away)
  onCardTravel = null,
  onRequestCanvasHost = () => doc.getElementById('egd-canvas-layer') || doc.documentElement,
  onCardLabel = null,
  staysInPanel = () => false, // card => true: it has no way out by its tab (EGDESK_AGENT_SIDE_PLACE: the one conversation of the panel)
  quickActions = [],
} = {}) {
  const viewportWidth = () => Number(win?.innerWidth) || Number(doc?.documentElement?.clientWidth) || 1440;
  let initialRawPref = null;
  try { initialRawPref = readPref(SIDE_DOCK_PREF_KEY); } catch { initialRawPref = null; }
  const initial = normalizeSideDockPrefs(initialRawPref, viewportWidth());

  let width = initial.width;
  let collapsed = initial.collapsed;
  let side = initial.side;
  let layoutMode = initial.layoutMode;
  const stackCollapsedIds = new Set(initial.stackCollapsedIds);
  let stackWeights = { ...initial.stackWeights };
  let emptyOpen = false;
  let activeId = null;
  let disposed = false;
  const entries = [];
  const hiddenTabIds = new Set();

  let panel = null;
  let tabsEl = null;
  let stackSummaryEl = null;
  let stageEl = null;
  let emptyEl = null;
  let layoutToggleBtn = null;
  let unpinBtn = null;
  let flipSideBtn = null;
  let splitterEl = null;
  let collapsedTabEl = null;
  let dragState = null;
  let stackDragState = null;
  let stackResizers = [];

  let restoring = false;
  let restoreTimer = 0;
  let restoreSessionCancelled = false;
  let chatScrollRaf = 0;

  const cancelPendingChatScroll = () => {
    if (!chatScrollRaf) return;
    try { win?.cancelAnimationFrame?.(chatScrollRaf); } catch {}
    chatScrollRaf = 0;
  };

  const scrollCardChatTranscriptToBottom = (card) => {
    if (disposed || !card || card.isConnected === false || card.hidden) return false;
    const container = card.querySelector?.('.egd-codex-messages')
      || card.querySelector?.('.egd-codex-thread-messages')
      || card.querySelector?.('.egd-chat-messages');
    if (!container) return false;
    const targetTop = Number(container.scrollHeight);
    if (!Number.isFinite(targetTop) || targetTop < 0) return false;
    try {
      container.scrollTop = targetTop;
      return true;
    } catch {
      return false;
    }
  };

  const scrollVisibleChatCardsToLatest = () => {
    if (disposed || !isVisible()) return;
    const run = () => {
      chatScrollRaf = 0;
      if (disposed || !isVisible()) return;
      const targetEntries = layoutMode === 'stack'
        ? getStackVisibleIds().map(id => findEntry(id)).filter(e => e && !stackCollapsedIds.has(e.id))
        : [findEntry(activeId)].filter(Boolean);
      for (const entry of targetEntries) {
        if (entry?.card && (entry.kind === 'chat' || entry.card.classList?.contains?.('egd-chat-card'))) {
          scrollCardChatTranscriptToBottom(entry.card);
        }
      }
    };
    cancelPendingChatScroll();
    if (typeof win?.requestAnimationFrame === 'function') {
      try {
        chatScrollRaf = win.requestAnimationFrame(run);
        return;
      } catch {}
    }
    run();
  };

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
    const liveIds = new Set(entries.map(e => e.id));
    const savedStackCollapsedIds = [...stackCollapsedIds].filter(id => liveIds.has(id));
    const savedStackWeights = {};
    for (const [id, weight] of Object.entries(stackWeights)) {
      if (liveIds.has(id) && Number.isFinite(weight) && weight > 0) {
        savedStackWeights[id] = Math.round(weight * 10000) / 10000;
      }
    }
    try {
      writePref(SIDE_DOCK_PREF_KEY, {
        width,
        collapsed,
        side,
        layoutMode,
        stackCollapsedIds: savedStackCollapsedIds,
        stackWeights: savedStackWeights,
        pinnedCardIds,
        pinnedCards,
        activeTabId,
        activeCard,
      });
    } catch {}
  };

  const getVisibleEntries = () => entries.filter(e => !hiddenTabIds.has(e.id));
  const hasTabs = () => getVisibleEntries().length > 0;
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
    const isStack = layoutMode === 'stack';
    root.classList?.toggle?.('egd-side-dock-open', visible);
    root.classList?.toggle?.('egd-side-dock-collapsed', hasTabs() && collapsed);
    root.classList?.toggle?.('egd-side-dock-left', isLeft);
    root.classList?.toggle?.('egd-side-dock-stack', visible && isStack && hasTabs());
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
      if (panel.dataset) {
        panel.dataset.side = side;
        panel.dataset.layout = layoutMode;
      }
      if (panel.style) panel.style.width = `${clamped}px`;
    }
    if (stageEl?.dataset) {
      stageEl.dataset.layout = layoutMode;
    }
    if (layoutToggleBtn) {
      layoutToggleBtn.hidden = !hasTabs();
      const label = isStack ? SIDE_DOCK_TEXT.layoutToggleToTabs : SIDE_DOCK_TEXT.layoutToggleToStack;
      const title = isStack ? SIDE_DOCK_TEXT.layoutToggleToTabsTitle : SIDE_DOCK_TEXT.layoutToggleToStackTitle;
      layoutToggleBtn.textContent = label;
      layoutToggleBtn.setAttribute?.('title', title);
      layoutToggleBtn.setAttribute?.('aria-label', label);
      layoutToggleBtn.removeAttribute?.('aria-pressed');
      if (layoutToggleBtn.dataset) layoutToggleBtn.dataset.layoutMode = layoutMode;
    }
    syncStackSummary();
    if (flipSideBtn) {
      const title = isLeft ? SIDE_DOCK_TEXT.flipSideToRightTitle : SIDE_DOCK_TEXT.flipSideToLeftTitle;
      const label = isLeft ? SIDE_DOCK_TEXT.flipSideToRight : SIDE_DOCK_TEXT.flipSideToLeft;
      flipSideBtn.setAttribute?.('title', title);
      flipSideBtn.setAttribute?.('aria-label', label);
      flipSideBtn.textContent = label;
    }
    if (splitterEl) {
      const maxWidth = clampSideDockWidth(SIDE_DOCK_MAX_WIDTH, viewportWidth());
      splitterEl.setAttribute?.('aria-valuemin', String(SIDE_DOCK_MIN_WIDTH));
      splitterEl.setAttribute?.('aria-valuemax', String(maxWidth));
      splitterEl.setAttribute?.('aria-valuenow', String(clamped));
    }
    if (collapsedTabEl) {
      const visibleTotal = getVisibleEntries().length;
      collapsedTabEl.hidden = !(hasTabs() && collapsed);
      const countText = visibleTotal > 1 ? ` (${visibleTotal})` : '';
      collapsedTabEl.textContent = `사이드 패널${countText}`;
      collapsedTabEl.setAttribute?.('aria-label', `${SIDE_DOCK_TEXT.expandButton}${countText}`);
    }
  };

  const getStackVisibleIds = () => (
    layoutMode === 'stack'
      ? computeSideDockStackVisibleIds(getVisibleEntries(), activeId, SIDE_DOCK_STACK_MAX_VISIBLE)
      : []
  );

  const syncStackSummary = () => {
    if (!stackSummaryEl) return;
    const visibleAll = getVisibleEntries();
    const show = layoutMode === 'stack' && visibleAll.length > 0;
    stackSummaryEl.hidden = !show;
    if (show) {
      const total = visibleAll.length;
      const visibleCount = getStackVisibleIds().length;
      const hiddenCount = Math.max(0, total - visibleCount);
      const summaryText = hiddenCount > 0
        ? `${SIDE_DOCK_TEXT.stackSummaryPrefix} · ${visibleCount}/${total} (+${hiddenCount} 숨김)`
        : `${SIDE_DOCK_TEXT.stackSummaryPrefix} · ${total}`;
      stackSummaryEl.textContent = summaryText;
      stackSummaryEl.setAttribute?.(
        'title',
        hiddenCount > 0
          ? `${SIDE_DOCK_TEXT.stackSummaryPrefix} · ${visibleCount}/${total} 표시 중 (${hiddenCount}개 숨김, 클릭해 탭 보기에서 모두 확인)`
          : `${SIDE_DOCK_TEXT.stackSummaryPrefix} · ${total}개 고정됨`,
      );
      if (hiddenCount > 0) {
        stackSummaryEl.setAttribute?.('role', 'button');
        stackSummaryEl.setAttribute?.('tabindex', '0');
        stackSummaryEl.setAttribute?.('aria-label', `${summaryText}, 탭 보기로 전환`);
        stackSummaryEl.setAttribute?.('data-overflow-action', 'switch-tabs');
        if (stackSummaryEl.style) stackSummaryEl.style.cursor = 'pointer';
      } else {
        stackSummaryEl.removeAttribute?.('role');
        stackSummaryEl.removeAttribute?.('tabindex');
        stackSummaryEl.removeAttribute?.('aria-label');
        stackSummaryEl.removeAttribute?.('data-overflow-action');
        if (stackSummaryEl.style) stackSummaryEl.style.cursor = '';
      }
      if (stackSummaryEl.dataset) {
        stackSummaryEl.dataset.count = String(total);
        stackSummaryEl.dataset.visibleCount = String(visibleCount);
        if (hiddenCount > 0) {
          stackSummaryEl.dataset.overflowCount = String(hiddenCount);
          stackSummaryEl.dataset.overflowAction = 'switch-tabs';
        } else {
          delete stackSummaryEl.dataset.overflowCount;
          delete stackSummaryEl.dataset.overflowAction;
        }
      }
    } else {
      stackSummaryEl.textContent = '';
      stackSummaryEl.removeAttribute?.('title');
      stackSummaryEl.removeAttribute?.('role');
      stackSummaryEl.removeAttribute?.('tabindex');
      stackSummaryEl.removeAttribute?.('aria-label');
      stackSummaryEl.removeAttribute?.('data-overflow-action');
      if (stackSummaryEl.style) stackSummaryEl.style.cursor = '';
      if (stackSummaryEl.dataset) {
        delete stackSummaryEl.dataset.count;
        delete stackSummaryEl.dataset.visibleCount;
        delete stackSummaryEl.dataset.overflowCount;
        delete stackSummaryEl.dataset.overflowAction;
      }
    }
  };

  const notifyLayout = (reason) => {
    syncRootState();
    try {
      onLayoutChange({
        reason,
        open: isOpen(),
        hasTabs: hasTabs(),
        tabCount: getVisibleEntries().length,
        visible: isVisible(),
        collapsed,
        side,
        layoutMode,
        stackVisibleCount: getStackVisibleIds().length,
        width: reservedWidth(),
        insets: reservedInsets(),
        activeId,
      });
    } catch {}
  };

  // An iframe or browser that is taken out and put back starts over (a running terminal ends); moveBefore keeps it alive.
  const placeNode = (parent, node, before = null) => {
    if (typeof parent.moveBefore === 'function' && parent.isConnected && node.isConnected) {
      try { parent.moveBefore(node, before); return; } catch {}
    }
    if (before) parent.insertBefore(node, before);
    else parent.appendChild(node);
  };

  const syncStageChildOrder = (desired) => {
    if (!stageEl) return;
    const desiredSet = new Set(desired);
    for (const child of [...(stageEl.children || [])]) {
      if (!desiredSet.has(child)) child.remove?.();
    }
    const current = stageEl.children || [];
    const alreadyInOrder = current.length === desired.length && desired.every((node, i) => current[i] === node);
    if (alreadyInOrder) return;
    for (let i = 0; i < desired.length; i++) {
      const node = desired[i];
      const existingAt = stageEl.children?.[i];
      if (existingAt === node) continue;
      if (typeof stageEl.insertBefore === 'function' && existingAt) {
        placeNode(stageEl, node, existingAt);
      } else {
        stageEl.appendChild(node);
      }
    }
  };

  const applyStackWeightsToDOM = ({ writeBack = true } = {}) => {
    const visibleIds = getStackVisibleIds();
    const expandedIds = visibleIds.filter(id => !stackCollapsedIds.has(id));
    if (!expandedIds.length) return;
    const normalized = normalizeSideDockStackWeights(expandedIds, stackWeights);
    for (const id of expandedIds) {
      if (writeBack) stackWeights[id] = normalized[id];
      const entry = findEntry(id);
      if (entry?._stackItem?.style) {
        entry._stackItem.style.flexGrow = String(normalized[id]);
        entry._stackItem.style.flexShrink = '1';
        entry._stackItem.style.flexBasis = '0px';
      }
    }
    for (const resizer of stackResizers) {
      const upperId = resizer?.dataset?.upperId;
      if (upperId && Number.isFinite(normalized[upperId])) {
        resizer.setAttribute?.('aria-valuenow', String(Math.round(normalized[upperId] * 100)));
      }
    }
  };

  const onStackResizerMove = (ev) => {
    if (!stackDragState || !Number.isFinite(ev?.clientY)) return;
    const dy = ev.clientY - stackDragState.startY;
    const deltaRatio = dy / Math.max(120, stackDragState.stageHeight);
    const updated = resizeSideDockStackPair(
      stackDragState.startWeights,
      stackDragState.upperId,
      stackDragState.lowerId,
      deltaRatio,
      SIDE_DOCK_STACK_MIN_RATIO,
    );
    stackWeights = { ...stackWeights, ...updated };
    applyStackWeightsToDOM();
    notifyLayout('stack-resize');
  };

  const stopStackResizeDrag = ({ persist = true } = {}) => {
    if (!stackDragState) return;
    const resizer = stackDragState.resizer;
    stackDragState = null;
    if (resizer?.dataset) delete resizer.dataset.resizing;
    panel?.classList?.remove?.('egd-side-dock-stack-resizing');
    win?.removeEventListener?.('mousemove', onStackResizerMove, true);
    win?.removeEventListener?.('mouseup', onStackResizerUp, true);
    win?.removeEventListener?.('blur', onStackResizerUp);
    if (persist) persistPrefs();
    notifyLayout('stack-resize-end');
  };

  function onStackResizerUp() {
    stopStackResizeDrag({ persist: true });
  }

  const clearEntryStackWrapper = (entry) => {
    if (!entry) return;
    if (entry._stackItem) {
      entry._stackItem.remove?.();
      entry._stackItem = null;
      entry._stackHead = null;
      entry._stackKindEl = null;
      entry._stackTitleEl = null;
      entry._stackToggleBtn = null;
      entry._stackPopBtn = null;
      entry._stackUnpinBtn = null;
      entry._stackBody = null;
    }
  };

  const ensureStackItem = (entry) => {
    if (entry._stackItem) return entry._stackItem;
    const kindEl = el('span', { class: 'egd-side-dock-stack-kind' });
    const titleEl = el('span', { class: 'egd-side-dock-stack-title' });
    const toggleBtn = el('button', {
      type: 'button',
      class: 'egd-side-dock-stack-toggle',
      tabindex: '-1',
      data: { testid: 'side-dock-stack-toggle', stackId: entry.id },
      onclick: (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        toggleStackItemCollapsed(entry.id);
      },
    }, '▾');
    const popToCanvasBtn = el('button', {
      type: 'button',
      class: 'egd-side-dock-stack-pop',
      title: SIDE_DOCK_TEXT.popToCanvasTitle,
      'aria-label': SIDE_DOCK_TEXT.popToCanvasButton,
      hidden: !(entry.card && entry.kind === 'chat'),
      data: { testid: 'side-dock-pop-to-canvas', stackId: entry.id },
      onmousedown: (ev) => { ev.stopPropagation(); },
      onclick: (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (entry.card) unpinCard(entry.card, { focus: true });
      },
    }, SIDE_DOCK_TEXT.popToCanvasButton);
    const initialCloseLabel = entry.card ? SIDE_DOCK_TEXT.tabUnpinTitle : SIDE_DOCK_TEXT.closeTabTitle;
    const unpinItemBtn = el('button', {
      type: 'button',
      class: 'egd-side-dock-stack-unpin',
      title: initialCloseLabel,
      'aria-label': initialCloseLabel,
      data: { testid: 'side-dock-stack-unpin', stackId: entry.id },
      onmousedown: (ev) => { ev.stopPropagation(); },
      onclick: (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (entry.card) unpinCard(entry.card, { focus: false });
        else removeTab(entry.id);
      },
    }, '×');
    const headEl = el('div', {
      class: 'egd-side-dock-stack-head',
      role: 'button',
      tabindex: '0',
      'aria-expanded': 'true',
      data: { testid: 'side-dock-stack-head', stackId: entry.id },
      onclick: () => toggleStackItemCollapsed(entry.id),
      onkeydown: (ev) => {
        if (isSideDockImeEvent(ev)) return;
        if (ev.target && ev.target !== headEl && ev.target.closest?.('button, a, input, textarea, select')) return;
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        ev.stopPropagation();
        toggleStackItemCollapsed(entry.id);
      },
    }, kindEl, titleEl, popToCanvasBtn, toggleBtn, unpinItemBtn);
    const bodyEl = el('div', {
      class: 'egd-side-dock-stack-body',
      data: { testid: 'side-dock-stack-body', stackId: entry.id },
      onmousedown: () => {
        if (activeId !== entry.id) {
          activeId = entry.id;
          persistPrefs();
          renderTabsAndStage();
          notifyLayout('select');
        }
      },
    });
    const itemEl = el('section', {
      class: 'egd-side-dock-stack-item',
      data: { testid: 'side-dock-stack-item', stackId: entry.id, kind: entry.kind },
    }, headEl, bodyEl);
    entry._stackItem = itemEl;
    entry._stackHead = headEl;
    entry._stackKindEl = kindEl;
    entry._stackTitleEl = titleEl;
    entry._stackToggleBtn = toggleBtn;
    entry._stackPopBtn = popToCanvasBtn;
    entry._stackUnpinBtn = unpinItemBtn;
    entry._stackBody = bodyEl;
    return itemEl;
  };

  const createStackResizer = (upperId, lowerId, upperWeight) => {
    const resizer = el('div', {
      class: 'egd-side-dock-stack-resizer',
      role: 'separator',
      tabindex: '0',
      'aria-orientation': 'horizontal',
      'aria-label': SIDE_DOCK_TEXT.stackResizerLabel,
      'aria-valuemin': String(Math.round(SIDE_DOCK_STACK_MIN_RATIO * 100)),
      'aria-valuemax': String(Math.round((1 - SIDE_DOCK_STACK_MIN_RATIO) * 100)),
      'aria-valuenow': String(Math.round((upperWeight || 0.5) * 100)),
      title: SIDE_DOCK_TEXT.stackResizerTitle,
      data: { testid: 'side-dock-stack-resizer', upperId, lowerId },
      onmousedown: (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (stackDragState) stopStackResizeDrag({ persist: false });
        const visibleIds = getStackVisibleIds();
        const expandedIds = visibleIds.filter(id => !stackCollapsedIds.has(id));
        const normalized = normalizeSideDockStackWeights(expandedIds, stackWeights);
        const stageHeight = Number(stageEl?.clientHeight)
          || Number(stageEl?.getBoundingClientRect?.()?.height)
          || Number(win?.innerHeight)
          || 600;
        stackDragState = {
          resizer,
          upperId,
          lowerId,
          startY: ev.clientY,
          stageHeight,
          startWeights: normalized,
        };
        if (resizer.dataset) resizer.dataset.resizing = 'true';
        panel?.classList?.add?.('egd-side-dock-stack-resizing');
        win?.addEventListener?.('mousemove', onStackResizerMove, true);
        win?.addEventListener?.('mouseup', onStackResizerUp, true);
        win?.addEventListener?.('blur', onStackResizerUp);
      },
      ondblclick: (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (stackDragState) stopStackResizeDrag({ persist: false });
        const visibleIds = getStackVisibleIds();
        const expandedIds = visibleIds.filter(id => !stackCollapsedIds.has(id));
        for (const id of expandedIds) delete stackWeights[id];
        applyStackWeightsToDOM();
        persistPrefs();
        notifyLayout('stack-resize-reset');
      },
      onkeydown: (ev) => {
        if (isSideDockImeEvent(ev)) return;
        if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown' && ev.key !== 'Home' && ev.key !== 'End') return;
        ev.preventDefault();
        ev.stopPropagation();
        const visibleIds = getStackVisibleIds();
        const expandedIds = visibleIds.filter(id => !stackCollapsedIds.has(id));
        const normalized = normalizeSideDockStackWeights(expandedIds, stackWeights);
        const step = ev.shiftKey ? SIDE_DOCK_STACK_RESIZER_SHIFT_STEP : SIDE_DOCK_STACK_RESIZER_STEP;
        let delta = 0;
        if (ev.key === 'ArrowDown') delta = step;
        else if (ev.key === 'ArrowUp') delta = -step;
        else if (ev.key === 'Home') delta = -1;
        else if (ev.key === 'End') delta = 1;
        const updated = resizeSideDockStackPair(normalized, upperId, lowerId, delta, SIDE_DOCK_STACK_MIN_RATIO);
        stackWeights = { ...stackWeights, ...updated };
        applyStackWeightsToDOM();
        persistPrefs();
        notifyLayout('stack-resize');
      },
    });
    return resizer;
  };

  const renderTabsAndStage = () => {
    if (!panel || !tabsEl || !stageEl) return;
    const visibleAll = getVisibleEntries();
    if (visibleAll.length && !visibleAll.some(e => e.id === activeId)) {
      activeId = visibleAll[visibleAll.length - 1].id;
    }
    if (!visibleAll.length) activeId = null;

    for (const entry of visibleAll) {
      if (entry.card && entry.kind === 'file' && (!entry.explicitLabel || entry.label === SIDE_DOCK_TEXT.kindLabels.file)) {
        const fromHook = typeof onCardLabel === 'function' ? onCardLabel(entry.card, entry.kind) : null;
        const liveLabel = (fromHook && fromHook !== SIDE_DOCK_TEXT.kindLabels.file ? fromHook : '')
          || resolveLiveFileCardLabel(entry.card);
        if (liveLabel && liveLabel !== SIDE_DOCK_TEXT.kindLabels.file) {
          entry.label = liveLabel;
        }
      }
    }

    const visibleStackIds = layoutMode === 'stack'
      ? computeSideDockStackVisibleIds(visibleAll, activeId, SIDE_DOCK_STACK_MAX_VISIBLE)
      : [];
    const visibleStackSet = new Set(visibleStackIds);

    const tabNodes = visibleAll.map((entry, idx) => {
      const selected = entry.id === activeId;
      const inStack = visibleStackSet.has(entry.id);
      const stays = !!entry.card && staysInPanel(entry.card) === true;
      const dismissEntry = () => {
        if (stays) return;
        if (entry.card) unpinCard(entry.card, { focus: false });
        else removeTab(entry.id);
      };
      const closeLabel = entry.card ? SIDE_DOCK_TEXT.tabUnpinTitle : SIDE_DOCK_TEXT.closeTabTitle;
      const closeBtn = stays ? null : el('button', {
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
        class: `egd-side-dock-tab${selected ? ' egd-side-dock-tab-active' : ''}${inStack ? ' egd-side-dock-tab-stacked' : ''}`,
        role: 'tab',
        tabindex: selected ? '0' : '-1',
        'aria-selected': String(selected),
        title: entry.label,
        data: { testid: 'side-dock-tab', tabId: entry.id, kind: entry.kind, ...(layoutMode === 'stack' ? { inStack: String(inStack) } : {}) },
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
          if (isSideDockImeEvent(ev)) return;
          if (ev.target && ev.target !== tab && ev.target.closest?.('button, a, input, textarea, select')) return;
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            ev.stopPropagation();
            selectTab(entry.id);
            return;
          }
          const next = nextSideDockTabIndex(ev.key, idx, visibleAll.length);
          if (next < 0) return;
          ev.preventDefault();
          ev.stopPropagation();
          selectTab(visibleAll[next].id);
          tabsEl.querySelectorAll?.('[role="tab"]')?.[next]?.focus?.({ preventScroll: true });
        },
      },
      el('span', { class: 'egd-side-dock-tab-label' }, entry.label),
      closeBtn);
      return tab;
    });
    tabsEl.replaceChildren(...tabNodes);

    const activeEntry = visibleAll.find(e => e.id === activeId) || null;
    if (unpinBtn) {
      unpinBtn.hidden = !(activeEntry && activeEntry.card) || layoutMode === 'stack';
      const isChatActive = Boolean(activeEntry?.card && activeEntry.kind === 'chat');
      const nextUnpinTitle = isChatActive ? SIDE_DOCK_TEXT.popToCanvasButton : SIDE_DOCK_TEXT.unpinButtonTitle;
      unpinBtn.setAttribute?.('title', nextUnpinTitle);
      unpinBtn.setAttribute?.('aria-label', nextUnpinTitle);
    }
    syncStackSummary();

    if (emptyEl) {
      const showEmpty = visibleAll.length === 0 && emptyOpen;
      emptyEl.hidden = !showEmpty;
      if (showEmpty && emptyEl.parentNode !== stageEl) stageEl.appendChild(emptyEl);
    }

    if (layoutMode === 'stack' && visibleAll.length > 0) {
      stackResizers = [];
      const visibleEntries = visibleStackIds.map(id => findEntry(id)).filter(Boolean);
      const hiddenEntries = entries.filter(e => !visibleStackSet.has(e.id));
      const expandedVisibleIds = visibleEntries.filter(e => !stackCollapsedIds.has(e.id)).map(e => e.id);
      const normalized = normalizeSideDockStackWeights(expandedVisibleIds, stackWeights);

      const desiredChildren = [];
      for (let i = 0; i < visibleEntries.length; i++) {
        const entry = visibleEntries[i];
        const node = entry.card || entry.customNode;
        if (!node) continue;
        if (entry.card) clearPinnedCardInlineBox(entry.card);

        const itemEl = ensureStackItem(entry);
        const isItemCollapsed = stackCollapsedIds.has(entry.id);
        const isActive = entry.id === activeId;
        const kindLabel = resolveSideDockKindLabel(entry.kind);
        const closeLabel = entry.card ? SIDE_DOCK_TEXT.tabUnpinTitle : SIDE_DOCK_TEXT.closeTabTitle;
        const toggleTitle = isItemCollapsed ? SIDE_DOCK_TEXT.stackExpandTitle : SIDE_DOCK_TEXT.stackCollapseTitle;

        const stackHeaderTitle = formatSideDockStackHeaderTitle(entry.label, entry.kind, { card: entry.card });
        entry._stackKindEl.textContent = kindLabel;
        entry._stackTitleEl.textContent = stackHeaderTitle;
        entry._stackHead.setAttribute?.('aria-expanded', String(!isItemCollapsed));
        if (entry._stackHead.dataset) entry._stackHead.dataset.collapsed = String(isItemCollapsed);
        entry._stackToggleBtn.textContent = isItemCollapsed ? '▸' : '▾';
        entry._stackToggleBtn.setAttribute?.('aria-expanded', String(!isItemCollapsed));
        entry._stackToggleBtn.setAttribute?.('title', toggleTitle);
        entry._stackToggleBtn.setAttribute?.('aria-label', toggleTitle);
        if (entry._stackPopBtn) {
          entry._stackPopBtn.hidden = !(entry.card && entry.kind === 'chat');
        }
        entry._stackUnpinBtn.hidden = !!entry.card && staysInPanel(entry.card) === true;
        entry._stackUnpinBtn.setAttribute?.('title', closeLabel);
        entry._stackUnpinBtn.setAttribute?.('aria-label', closeLabel);

        if (itemEl.dataset) {
          itemEl.dataset.stackId = entry.id;
          itemEl.dataset.kind = entry.kind;
          itemEl.dataset.collapsed = String(isItemCollapsed);
          itemEl.dataset.active = String(isActive);
        }
        itemEl.classList?.toggle?.('egd-side-dock-stack-item-collapsed', isItemCollapsed);
        itemEl.classList?.toggle?.('egd-side-dock-stack-item-active', isActive);

        if (itemEl.style) {
          if (isItemCollapsed) {
            itemEl.style.flexGrow = '0';
            itemEl.style.flexShrink = '0';
            itemEl.style.flexBasis = 'auto';
          } else {
            const weight = normalized[entry.id] ?? (1 / Math.max(1, expandedVisibleIds.length));
            itemEl.style.flexGrow = String(weight);
            itemEl.style.flexShrink = '1';
            itemEl.style.flexBasis = '0px';
          }
        }
        entry._stackBody.hidden = isItemCollapsed;
        if (node.parentNode !== entry._stackBody) {
          if (itemEl.parentNode !== stageEl && typeof itemEl.moveBefore === 'function') stageEl.appendChild(itemEl); // the new place has to be on the page to keep the card alive
          placeNode(entry._stackBody, node);
        }
        node.hidden = isItemCollapsed;
        node.classList?.toggle?.('egd-side-dock-active-pane', !isItemCollapsed);

        desiredChildren.push(itemEl);

        if (!isItemCollapsed) {
          const nextExpanded = visibleEntries.slice(i + 1).find(e => !stackCollapsedIds.has(e.id));
          if (nextExpanded) {
            const resizer = createStackResizer(entry.id, nextExpanded.id, normalized[entry.id]);
            stackResizers.push(resizer);
            desiredChildren.push(resizer);
          }
        }
      }

      for (const entry of hiddenEntries) {
        const node = entry.card || entry.customNode;
        if (!node) continue;
        if (entry.card) clearPinnedCardInlineBox(entry.card);
        if (node.parentNode !== stageEl) placeNode(stageEl, node);
        clearEntryStackWrapper(entry);
        node.hidden = true;
        node.classList?.toggle?.('egd-side-dock-active-pane', false);
        desiredChildren.push(node);
      }

      if (emptyEl) desiredChildren.push(emptyEl);
      syncStageChildOrder(desiredChildren);
    } else {
      stackResizers = [];
      for (const child of [...(stageEl.children || [])]) {
        if (child.classList?.contains?.('egd-side-dock-stack-resizer')) child.remove?.();
      }
      for (const entry of entries) {
        const node = entry.card || entry.customNode;
        if (!node) continue;
        if (entry.card) clearPinnedCardInlineBox(entry.card);
        const isActive = !hiddenTabIds.has(entry.id) && entry.id === activeId;
        if (node.parentNode !== stageEl) placeNode(stageEl, node);
        clearEntryStackWrapper(entry);
        node.hidden = !isActive;
        node.classList?.toggle?.('egd-side-dock-active-pane', isActive);
      }
    }

    if (activeEntry?.onActivate) {
      try { activeEntry.onActivate(); } catch {}
    }
  };

  const onSplitterMove = (ev) => {
    if (!dragState || !Number.isFinite(ev?.clientX)) return;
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
    win?.removeEventListener?.('blur', stopSplitterDrag);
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
        if (dragState) stopSplitterDrag();
        dragState = { startX: ev.clientX, startWidth: width };
        if (splitterEl?.dataset) splitterEl.dataset.resizing = 'true';
        panel?.classList?.add?.('egd-side-dock-resizing');
        win?.addEventListener?.('mousemove', onSplitterMove, true);
        win?.addEventListener?.('mouseup', stopSplitterDrag, true);
        win?.addEventListener?.('blur', stopSplitterDrag);
      },
      ondblclick: (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (dragState) stopSplitterDrag();
        setWidth(SIDE_DOCK_DEFAULT_WIDTH, { persist: true });
      },
      onkeydown: (ev) => {
        if (isSideDockImeEvent(ev)) return;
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

    stackSummaryEl = el('span', {
      class: 'egd-side-dock-stack-summary',
      hidden: true,
      data: { testid: 'side-dock-stack-summary' },
      onclick: (ev) => {
        if (layoutMode !== 'stack' || entries.length <= getStackVisibleIds().length) return;
        ev?.stopPropagation?.();
        chooseLayoutMode('tabs');
      },
      onkeydown: (ev) => {
        if (layoutMode !== 'stack' || entries.length <= getStackVisibleIds().length) return;
        if (isSideDockImeEvent(ev)) return;
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        ev.stopPropagation();
        chooseLayoutMode('tabs');
      },
    });

    layoutToggleBtn = el('button', {
      type: 'button',
      class: 'egd-side-dock-btn egd-side-dock-layout-btn',
      title: layoutMode === 'stack' ? SIDE_DOCK_TEXT.layoutToggleToTabsTitle : SIDE_DOCK_TEXT.layoutToggleToStackTitle,
      'aria-label': layoutMode === 'stack' ? SIDE_DOCK_TEXT.layoutToggleToTabs : SIDE_DOCK_TEXT.layoutToggleToStack,
      hidden: true,
      data: { testid: 'side-dock-layout-toggle', layoutMode },
      onclick: (ev) => {
        ev.stopPropagation();
        chooseLayoutMode(layoutMode === 'stack' ? 'tabs' : 'stack');
      },
    }, layoutMode === 'stack' ? SIDE_DOCK_TEXT.layoutToggleToTabs : SIDE_DOCK_TEXT.layoutToggleToStack);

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
      'aria-label': side === 'left' ? SIDE_DOCK_TEXT.flipSideToRight : SIDE_DOCK_TEXT.flipSideToLeft,
      data: { testid: 'side-dock-flip-side' },
      onclick: (ev) => {
        ev.stopPropagation();
        toggleSide();
      },
    }, side === 'left' ? SIDE_DOCK_TEXT.flipSideToRight : SIDE_DOCK_TEXT.flipSideToLeft);

    const head = el('div', { class: 'egd-side-dock-head' },
      tabsEl,
      stackSummaryEl,
      el('div', { class: 'egd-side-dock-actions egd-side-dock-controls' }, layoutToggleBtn, unpinBtn, flipSideBtn),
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

  function markPinButton(card, pinned) {
    const button = card.querySelector?.('.egd-desk-window-pin-side');
    button?.setAttribute?.('aria-pressed', String(pinned));
    button?.setAttribute?.('title', pinned ? SIDE_DOCK_TEXT.unpinButtonTitle : SIDE_DOCK_TEXT.pinButtonTitle);
  }

  // Where the cards of the panel stand, for a host that takes a move into or out of the panel back.
  function getPlace() {
    return { ids: entries.map(entry => entry.id), activeId, layoutMode, collapsed, weights: { ...stackWeights }, folded: [...stackCollapsedIds] };
  }

  // Only what the move itself changed goes back: a layout the person chose since stays.
  function restorePlace(id, from, to) {
    const entry = findEntry(id);
    if (entry && Array.isArray(to?.ids)) {
      const after = to.ids.slice(to.ids.indexOf(entry.id) + 1);
      entries.splice(entries.indexOf(entry), 1);
      const next = entries.findIndex(item => after.includes(item.id));
      entries.splice(next < 0 ? entries.length : next, 0, entry);
      if (to.weights?.[entry.id] > 0) stackWeights[entry.id] = to.weights[entry.id];
      if (to.folded?.includes(entry.id)) stackCollapsedIds.add(entry.id);
    }
    if (from?.layoutMode !== to?.layoutMode && layoutMode === from?.layoutMode) layoutMode = to.layoutMode;
    const active = findEntry(to?.activeId);
    if (active && !hiddenTabIds.has(active.id)) activeId = active.id;
    if (getVisibleEntries().length && to?.ids?.length) collapsed = to.collapsed === true;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('activate');
  }

  // `first`: before the cards that stand there. `unfold` false: a panel that is not open stays so. `travel` false: the card was not on the Desk before.
  function pinCard(card, { label = null, kind = null, activate = true, preferStack = false, first = false, unfold = true, travel = true } = {}) {
    if (disposed || !card) return false;
    const folded = !unfold && !isVisible();
    if (!restoring) cancelPendingRestore();
    ensureMounted();
    const existing = findEntry(card);
    if (existing) {
      if (activate) activeId = existing.id;
      if (preferStack === true && getVisibleEntries().length >= 2 && layoutMode !== 'stack') {
        layoutMode = 'stack';
      }
      collapsed = folded;
      persistPrefs();
      renderTabsAndStage();
      notifyLayout('activate');
      scrollVisibleChatCardsToLatest();
      return true;
    }

    const arrive = restoring || !travel ? null : onCardTravel?.(card);
    const cardKind = kind || card.dataset?.deskWindowKind || (card.classList?.contains?.('egd-chat-card') ? 'chat' : 'card');
    if (card._deskWindowShell?.isCollapsed?.()) {
      try { card._deskWindowShell.setCollapsed(false, { quiet: true }); } catch {}
    }
    const snapshot = captureCardSnapshot(card);
    card._sideDockSnapshot = snapshot;
    clearPinnedCardInlineBox(card);
    card.classList?.add?.('egd-side-dock-card');
    if (card.dataset) card.dataset.sideDockPinned = 'true';
    markPinButton(card, true);

    const hookLabel = typeof onCardLabel === 'function' ? onCardLabel(card, cardKind) : null;
    const rawResolvedLabel = label
      || (cardKind === 'file' && hookLabel === SIDE_DOCK_TEXT.kindLabels.file ? '' : hookLabel)
      || defaultLabelForCard(card, cardKind);
    const resolvedLabel = sanitizeSideDockLabel(rawResolvedLabel, 64) || resolveSideDockKindLabel(cardKind);
    const id = card.id || `side-dock-${entries.length + 1}`;
    const entry = { id, kind: cardKind, label: resolvedLabel, explicitLabel: Boolean(label), card, customNode: null, snapshot, onRemove: null, onActivate: null };
    if (first) entries.unshift(entry); else entries.push(entry);
    if (preferStack === true && getVisibleEntries().length >= 2 && layoutMode !== 'stack') {
      layoutMode = 'stack';
    }
    emptyOpen = false;
    if (activate || !activeId) activeId = id;
    collapsed = folded;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('pin');
    arrive?.();
    scrollVisibleChatCardsToLatest();
    return true;
  }

  function unpinCard(cardOrId, { focus = true, restoreToHost = true, travel = true } = {}) {
    if (!restoring) cancelPendingRestore();
    const entry = findEntry(cardOrId);
    if (!entry || !entry.card) return false;
    const place = getPlace();
    const leave = travel && restoreToHost && !disposed ? onCardTravel?.(entry.card) : null;
    if (stackDragState && (stackDragState.upperId === entry.id || stackDragState.lowerId === entry.id)) {
      stopStackResizeDrag({ persist: false });
    }
    const idx = entries.indexOf(entry);
    if (idx >= 0) entries.splice(idx, 1);

    const card = entry.card;
    const snapshot = card._sideDockSnapshot || entry.snapshot;
    card.hidden = false;
    card.classList?.remove?.('egd-side-dock-card');
    card.classList?.remove?.('egd-side-dock-active-pane');
    if (card.dataset) delete card.dataset.sideDockPinned;
    markPinButton(card, false);
    delete card._sideDockSnapshot;

    if (restoreToHost) {
      const host = onRequestCanvasHost();
      if (host && card.parentNode !== host) placeNode(host, card);
      restoreCardSnapshot(card, snapshot);
    }
    clearEntryStackWrapper(entry);
    hiddenTabIds.delete(entry.id);
    stackCollapsedIds.delete(entry.id);
    delete stackWeights[entry.id];

    if (activeId === entry.id) {
      const visibleRemaining = getVisibleEntries();
      activeId = visibleRemaining[Math.min(idx, visibleRemaining.length - 1)]?.id || null;
    }
    if (!getVisibleEntries().length) collapsed = false;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('unpin');
    if (restoreToHost && !disposed) try { onCardLeft?.(card, place); } catch {}
    try { onUnpinCard(card, { snapshot, focus }); } catch {}
    if (restoreToHost && !disposed) try { onCardOnDesk(card); } catch {}
    leave?.();
    return true;
  }

  function mountCustomTab({ id, kind = 'brief', label = SIDE_DOCK_TEXT.kindLabels.brief, node, activate = true, hidden = false, onRemove = null, onActivate = null } = {}) {
    if (disposed || !id || !node) return false;
    ensureMounted();
    const safeLabel = sanitizeSideDockLabel(label, 64) || resolveSideDockKindLabel(kind);
    const existing = findEntry(id);
    if (existing) {
      if (existing.customNode && existing.customNode !== node) existing.customNode.remove?.();
      existing.customNode = node;
      existing.label = safeLabel;
      existing.kind = kind;
      existing.onRemove = onRemove;
      existing.onActivate = onActivate;
    } else {
      entries.push({ id, kind, label: safeLabel, card: null, customNode: node, snapshot: null, onRemove, onActivate });
    }
    node.classList?.add?.('egd-side-dock-custom');
    if (hidden === true) {
      hiddenTabIds.add(id);
      const visibleRemaining = getVisibleEntries();
      if (activeId === id) {
        activeId = visibleRemaining.length ? visibleRemaining[visibleRemaining.length - 1].id : null;
      }
      if (!visibleRemaining.length) collapsed = false;
    } else {
      hiddenTabIds.delete(id);
      emptyOpen = false;
      if (activate || !activeId) activeId = id;
      collapsed = false;
    }
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('mount-custom');
    return true;
  }

  function setTabHidden(id, hide = true) {
    if (disposed || typeof id !== 'string' || !id) return false;
    const want = hide === true;
    const had = hiddenTabIds.has(id);
    if (had === want) return false;
    if (want) hiddenTabIds.add(id);
    else hiddenTabIds.delete(id);
    const visibleRemaining = getVisibleEntries();
    if (want && activeId === id) {
      activeId = visibleRemaining.length ? visibleRemaining[visibleRemaining.length - 1].id : null;
    }
    if (!visibleRemaining.length) collapsed = false;
    renderTabsAndStage();
    notifyLayout(want ? 'hide-tab' : 'show-tab');
    return true;
  }

  function removeTab(cardOrId, { restoreCard = false } = {}) {
    const entry = findEntry(cardOrId);
    if (!entry) return false;
    if (entry.card) {
      return unpinCard(entry.card, { focus: false, restoreToHost: restoreCard });
    }
    if (stackDragState && (stackDragState.upperId === entry.id || stackDragState.lowerId === entry.id)) {
      stopStackResizeDrag({ persist: false });
    }
    const idx = entries.indexOf(entry);
    if (idx >= 0) entries.splice(idx, 1);
    // A brief may have moved to the canvas before its tab closes.
    if (entry.customNode && (entry.customNode.parentNode === stageEl || entry.customNode.parentNode === entry._stackBody)) {
      entry.customNode.remove?.();
    }
    clearEntryStackWrapper(entry);
    hiddenTabIds.delete(entry.id);
    stackCollapsedIds.delete(entry.id);
    delete stackWeights[entry.id];
    try { entry.onRemove?.(); } catch {}
    if (activeId === entry.id) {
      const visibleRemaining = getVisibleEntries();
      activeId = visibleRemaining[Math.min(idx, visibleRemaining.length - 1)]?.id || null;
    }
    if (!getVisibleEntries().length) collapsed = false;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('remove');
    return true;
  }

  function selectTab(id) {
    const entry = findEntry(id);
    if (!entry || hiddenTabIds.has(entry.id)) return false;
    activeId = entry.id;
    if (layoutMode === 'stack' && stackCollapsedIds.has(entry.id)) {
      stackCollapsedIds.delete(entry.id);
    }
    if (collapsed) collapsed = false;
    persistPrefs();
    renderTabsAndStage();
    notifyLayout('select');
    scrollVisibleChatCardsToLatest();
    return true;
  }

  function cycleTab(delta = 1) {
    const visibleAll = getVisibleEntries();
    if (disposed || !isVisible() || visibleAll.length < 2) return null;
    const step = Number(delta) < 0 ? -1 : 1;
    const cur = visibleAll.findIndex(e => e.id === activeId);
    const nextIdx = ((cur < 0 ? 0 : cur) + step + visibleAll.length) % visibleAll.length;
    const target = visibleAll[nextIdx];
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
    if (!collapsed) scrollVisibleChatCardsToLatest();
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

  function setLayoutMode(nextMode, { persist = true } = {}) {
    const resolved = nextMode === 'stack' ? 'stack' : 'tabs';
    if (layoutMode === resolved) return layoutMode;
    if (stackDragState) stopStackResizeDrag({ persist: false });
    layoutMode = resolved;
    if (persist) persistPrefs();
    renderTabsAndStage();
    notifyLayout('layout-mode');
    scrollVisibleChatCardsToLatest();
    return layoutMode;
  }

  // The person chose how the panel shows its cards.
  function chooseLayoutMode(nextMode) {
    const from = layoutMode;
    if (setLayoutMode(nextMode, { persist: true }) !== from) onLayoutChosen?.(from, layoutMode);
  }

  function toggleLayoutMode() {
    return setLayoutMode(layoutMode === 'stack' ? 'tabs' : 'stack', { persist: true });
  }

  function isStackItemCollapsed(cardOrId) {
    const entry = findEntry(cardOrId);
    if (!entry) return false;
    return stackCollapsedIds.has(entry.id);
  }

  function setStackItemCollapsed(cardOrId, nextCollapsed, { persist = true } = {}) {
    const entry = findEntry(cardOrId);
    if (!entry) return false;
    const want = nextCollapsed === true;
    const cur = stackCollapsedIds.has(entry.id);
    if (cur === want) return false;
    if (want) {
      stackCollapsedIds.add(entry.id);
    } else {
      stackCollapsedIds.delete(entry.id);
      activeId = entry.id;
    }
    if (persist) persistPrefs();
    renderTabsAndStage();
    notifyLayout(want ? 'stack-item-collapse' : 'stack-item-expand');
    if (!want) scrollVisibleChatCardsToLatest();
    return true;
  }

  function toggleStackItemCollapsed(cardOrId) {
    const entry = findEntry(cardOrId);
    if (!entry) return false;
    return setStackItemCollapsed(entry.id, !stackCollapsedIds.has(entry.id), { persist: true });
  }

  function setStackWeights(nextWeights = {}, { persist = true } = {}) {
    if (!nextWeights || typeof nextWeights !== 'object') return { ...stackWeights };
    const merged = { ...stackWeights };
    for (const [id, val] of Object.entries(nextWeights)) {
      const num = Number(val);
      if (isSafeSideDockKey(id) && Number.isFinite(num) && num > 0) merged[id] = num;
    }
    stackWeights = merged;
    if (layoutMode === 'stack') applyStackWeightsToDOM();
    if (persist) persistPrefs();
    notifyLayout('stack-weights');
    return { ...stackWeights };
  }

  function refreshTabLabel(cardOrId, label) {
    const entry = findEntry(cardOrId);
    const cleanLabel = sanitizeSideDockLabel(label ?? (entry?.card && !entry.explicitLabel ? onCardLabel?.(entry.card, entry.kind) : null), 64);
    if (!entry || !cleanLabel) return false;
    if (entry.label === cleanLabel) return true;
    entry.label = cleanLabel;
    renderTabsAndStage();
    return true;
  }

  function restoreSavedSession({ resolveCard = null, listCards = null, retryDelaysMs = [] } = {}) {
    if (disposed || (typeof resolveCard !== 'function' && typeof listCards !== 'function')) {
      return { restored: 0, restoredIds: [], pending: 0 };
    }
    cancelPendingRestore();
    restoreSessionCancelled = false;

    let rawSavedPref = null;
    try { rawSavedPref = readPref(SIDE_DOCK_PREF_KEY); } catch { rawSavedPref = null; }
    const saved = normalizeSideDockPrefs(rawSavedPref || initial, viewportWidth());
    width = saved.width;
    side = saved.side;
    layoutMode = saved.layoutMode;
    stackCollapsedIds.clear();
    stackWeights = {};
    const savedCollapsedSet = new Set(saved.stackCollapsedIds);
    const savedWeightsMap = saved.stackWeights || {};
    const targets = saved.pinnedCards.length
      ? saved.pinnedCards
      : saved.pinnedCardIds.map(id => ({ id, kind: '', sourceKey: null, memoId: null }));
    if (!targets.length) return { restored: 0, restoredIds: [], pending: 0 };

    const restoredByTargetIndex = new Map();
    const restoredIds = [];
    const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs.filter(n => typeof n === 'number' && Number.isFinite(n) && n > 0) : [];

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
            if (savedCollapsedSet.has(desc.id) || savedCollapsedSet.has(actualId)) {
              stackCollapsedIds.add(actualId);
            }
            const savedWeight = ownSideDockWeight(savedWeightsMap, actualId) ?? ownSideDockWeight(savedWeightsMap, desc.id);
            if (Number.isFinite(savedWeight) && savedWeight > 0 && isSafeSideDockKey(actualId)) {
              stackWeights[actualId] = savedWeight;
            }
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
        scrollVisibleChatCardsToLatest();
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
    cancelPendingChatScroll();
    disposed = true;
    stopSplitterDrag();
    stopStackResizeDrag({ persist: false });
    win?.removeEventListener?.('blur', stopSplitterDrag);
    win?.removeEventListener?.('blur', onStackResizerUp);
    win?.removeEventListener?.('resize', onWindowResize);
    for (const entry of [...entries]) {
      if (entry.card) unpinCard(entry.card, { focus: false, restoreToHost: true });
      else removeTab(entry.id);
    }
    panel?.remove?.();
    collapsedTabEl?.remove?.();
    panel = null;
    tabsEl = null;
    stackSummaryEl = null;
    stageEl = null;
    emptyEl = null;
    layoutToggleBtn = null;
    unpinBtn = null;
    flipSideBtn = null;
    splitterEl = null;
    collapsedTabEl = null;
    stackResizers = [];
    stackCollapsedIds.clear();
    hiddenTabIds.clear();
    syncRootState();
  }

  return {
    pinCard,
    unpinCard,
    getPlace,
    restorePlace,
    mountCustomTab,
    setTabHidden,
    isTabHidden: (id) => hiddenTabIds.has(id),
    removeTab,
    selectTab,
    cycleTab,
    openEmpty,
    closeEmpty,
    isEmptyOpen: () => !hasTabs() && emptyOpen,
    tabCount: () => getVisibleEntries().length,
    restoreSavedSession,
    setCollapsed,
    toggleCollapsed,
    setWidth,
    setSide,
    toggleSide,
    getSide: () => side,
    getLayoutMode: () => layoutMode,
    setLayoutMode,
    toggleLayoutMode,
    isStackItemCollapsed,
    setStackItemCollapsed,
    toggleStackItemCollapsed,
    getStackVisibleIds,
    getStackWeights: () => ({ ...stackWeights }),
    setStackWeights,
    refreshTabLabel,
    refreshTabs: renderTabsAndStage,
    getPinnedCard: (id) => findEntry(id)?.card || null,
    isPinned: (cardOrId) => !!findEntry(cardOrId),
    hasTabs,
    isVisible,
    isCollapsed: () => collapsed,
    reservedWidth,
    reservedInsets,
    getWidth: () => width,
    activeEntry: () => getVisibleEntries().find(e => e.id === activeId) || null,
    listEntries: ({ includeHidden = false } = {}) => (includeHidden ? entries : getVisibleEntries()).map(({ id, kind, label, card }) => ({ id, kind, label, isCard: !!card })),
    getElement: () => panel,
    dispose,
  };
}
