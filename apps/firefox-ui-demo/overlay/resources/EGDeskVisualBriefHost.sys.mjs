// Surface host controller for EG-Desk Visual Briefs v2.
// Bridges SSE `brief.presented` / `brief.dismissed` events and `GET /v1/brief/*`
// to `EGDeskBriefRenderer.sys.mjs` across both Viewport Side-Dock and Canvas Card hosts.
//
// Security & contract guarantees:
//   - Zero raw HTML string injection; uses DOM createElement/textContent only.
//   - Always dismisses via POST /v1/brief/:id/dismiss (never DELETE, preserving pinned CORS OPTIONS).
//   - Cleanly coexists with Focus Mode and Side-Dock without corrupting saved Canvas coordinates.

import {
  briefToMarkdown,
  createVisualBriefView,
  resolveBriefTargetCard,
} from './EGDeskBriefRenderer.sys.mjs';
import * as BriefSchema from './EGDeskBriefSchema.sys.mjs';
import {
  planPreziCameraArc,
  PREZI_LEVEL_ZOOM_BANDS,
} from './EGDeskPreziTour.sys.mjs';
import {
  buildSpatialBriefChatPrompt,
} from './EGDeskBriefSpatialCanvas.sys.mjs';
import { extractErrorText } from './EGDeskErrorText.sys.mjs';

export { buildSpatialBriefChatPrompt };

const {
  formatBriefPreziBreadcrumb,
  markdownToVisualBrief,
  normalizeBriefUserNotes,
  sanitizeBriefUserNoteText,
  validateVisualBrief,
  VISUAL_BRIEF_LIMITS,
} = BriefSchema;

export const VISUAL_BRIEF_TAB_ID = 'visual-brief';
export const VISUAL_BRIEF_CARD_ID = 'egd-visual-brief-card';
export const VISUAL_BRIEF_RING_CLASS = 'egd-vbrief-canvas-ring';
export const VISUAL_BRIEF_CALLOUT_CLASS = 'egd-vbrief-canvas-callout';
export const VISUAL_BRIEF_PRESENTER_EVENT = ['egdesk', 'brief', 'presenter', 'change'].join('-');
export const VISUAL_BRIEF_SPATIAL_TOGGLE_EVENT = ['egdesk', 'brief', 'spatial', 'toggle'].join('-');
export const VISUAL_BRIEF_STEP_CHANGE_EVENT = ['egdesk', 'brief', 'step', 'change'].join('-');
export const VISUAL_BRIEF_DEFAULT_RING_MS = 6000;
export const VISUAL_BRIEF_BRIDGE_ORIGIN = 'http://127.0.0.1:39218';

export const VISUAL_BRIEF_HOST_TEXT = Object.freeze({
  tabLabel: '브리프',
  cardTitle: 'Visual Brief',
  spotlightMissing: '대상 카드를 캔버스에서 찾지 못했습니다.',
  focusSplitMissing: '분할 보기할 두 카드가 캔버스에 열려 있어야 합니다.',
  calloutNextLabel: '다음 →',
  calloutCloseLabel: '안내 닫기',
  newBriefNotice: (title) => `새 Visual Brief가 도착했습니다: ${title}`,
});

const USER_NOTE_BLOCK_ID_RE = /^user-note-[A-Za-z0-9_.:-]{1,64}$/;
const MAX_BRIEF_CACHE = 64;
const UNSAFE_URL_CHARS_RE = /[\u0000-\u0020\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const UNSAFE_PATH_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const PATH_TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

function safeSliceText(raw, max) {
  const s = String(raw || '');
  if (s.length <= max) return s;
  let cut = max;
  if (cut > 0 && cut < s.length) {
    const hi = s.charCodeAt(cut - 1);
    const lo = s.charCodeAt(cut);
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) cut--;
  }
  return s.slice(0, cut);
}

function isUserNoteBlockId(blockId) {
  return typeof blockId === 'string' && USER_NOTE_BLOCK_ID_RE.test(blockId.trim());
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Strictly allowlist http/https external URLs for Visual Brief actions (blocks javascript:/chrome:/data:/file:).
 */
export function isSafeBriefExternalUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || UNSAFE_URL_CHARS_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (!parsed.hostname || parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide whether a brief opens in Viewport Side-Dock or as a Canvas card.
 */
export function resolveBriefHostMode(brief, { preferSideDock = true } = {}) {
  const mode = brief?.displayMode;
  if (mode === 'canvas') return 'canvas';
  if (mode === 'spatial-canvas') return preferSideDock ? 'side-dock' : 'canvas';
  if (mode === 'side-dock') return preferSideDock ? 'side-dock' : 'canvas';
  return preferSideDock ? 'side-dock' : 'canvas';
}

function normalizeCardType(card) {
  const raw = String(
    card?.dataset?.deskWindowKind
    || card?.dataset?.cardKind
    || card?.dataset?.kind
    || ''
  ).toLowerCase();
  if (raw) {
    if (raw === 'chat' || raw === 'codex-chat') return 'chat';
    if (raw === 'ontology' || raw === 'ontology-map') return 'ontology';
    if (raw === 'file' || raw === 'input-evidence') return 'file';
    if (raw === 'terminal') return 'terminal';
    if (raw === 'memo' || raw === 'note') return 'memo';
    if (raw === 'browser') return 'browser';
    return raw;
  }
  if (card?.classList?.contains?.('egd-chat-card')) return 'chat';
  if (card?.classList?.contains?.('egd-browser-card')) return 'browser';
  if (card?.classList?.contains?.('egd-terminal-card')) return 'terminal';
  if (card?.classList?.contains?.('egd-memo-card')) return 'memo';
  if (card?.classList?.contains?.('egd-file-card')) return 'file';
  if (card?.classList?.contains?.('egd-ontology-card')) return 'ontology';
  return '';
}

function readElementPrimaryText(node) {
  if (!node) return '';
  if (node.childNodes && node.childNodes.length > 0) {
    const textParts = [];
    for (const child of Array.from(node.childNodes)) {
      if (typeof child === 'string') {
        const s = child.trim();
        if (s) textParts.push(s);
      } else if (child?.nodeType === 3) {
        const s = String(child.nodeValue ?? child.textContent ?? '').trim();
        if (s) textParts.push(s);
      }
    }
    if (textParts.length) return textParts.join(' ').replace(/\s+/g, ' ').trim();
  }
  return String(node.textContent || '').replace(/\s+/g, ' ').trim();
}

function readCardTitle(card) {
  if (!card) return '';
  if (typeof card._windowTitle === 'string' && card._windowTitle.trim()) return card._windowTitle.trim();
  const titleEl = card.querySelector?.(
    '.egd-desk-window-title, .egd-desk-window-identity, .egd-codex-thread-active-title, .egd-chat-card-title, .egd-result-card-title, .egd-memo-title, .egd-card-title'
  );
  const titleText = readElementPrimaryText(titleEl);
  if (titleText) return titleText;
  if (typeof card.dataset?.title === 'string' && card.dataset.title.trim()) return card.dataset.title.trim();
  return card.id || '';
}

function readCardUrl(card) {
  if (!card) return '';
  if (typeof card._browserUrl === 'string' && card._browserUrl) return card._browserUrl;
  if (typeof card.dataset?.url === 'string' && card.dataset.url) return card.dataset.url;
  if (typeof card.dataset?.sourceUrl === 'string' && card.dataset.sourceUrl) return card.dataset.sourceUrl;
  return '';
}

/**
 * Build pure card descriptors for `resolveBriefTargetCard(target, cards)`.
 */
export function collectBriefCardDescriptors(cards = [], { getGeometry = null } = {}) {
  const out = [];
  if (!cards) return out;
  for (const card of cards) {
    if (!card || card.isConnected === false) continue;
    const id = String(card.id || card.dataset?.cardId || '');
    if (!id || id === VISUAL_BRIEF_CARD_ID) continue;
    let geometry = null;
    if (typeof getGeometry === 'function') {
      try { geometry = getGeometry(card) || null; } catch { geometry = null; }
    }
    out.push({
      id,
      type: normalizeCardType(card),
      title: readCardTitle(card),
      url: readCardUrl(card),
      geometry,
      element: card,
    });
  }
  return out;
}

/**
 * Compute target `{ pan: { x, y }, zoom }` to center a canvas rect comfortably inside the safe viewport.
 * When optional Prezi `level` or `zoomHint` is provided, honors the requested spatial altitude cleanly.
 */
export function computeSpotlightCameraTarget(rect, viewport, {
  zoom = 1,
  minZoom = 0.45,
  maxZoom = 1.25,
  padding = 48,
  level = null,
  zoomHint = null,
} = {}) {
  const rx = finiteOr(rect?.x, 0);
  const ry = finiteOr(rect?.y, 0);
  const rw = Math.max(120, finiteOr(rect?.width ?? rect?.w, 480));
  const rh = Math.max(100, finiteOr(rect?.height ?? rect?.h, 360));

  const vLeft = finiteOr(viewport?.left, 0);
  const vTop = finiteOr(viewport?.top, 0);
  const vWidth = Math.max(240, finiteOr(viewport?.width, 1280));
  const vHeight = Math.max(200, finiteOr(viewport?.height, 800));

  const safeMinZoom = Math.max(0.1, Math.min(4, finiteOr(minZoom, 0.45)));
  const safeMaxZoom = Math.max(safeMinZoom, Math.min(4, finiteOr(maxZoom, 1.25)));
  const safePadding = Math.max(0, Math.min(400, finiteOr(padding, 48)));

  const availW = Math.max(120, vWidth - safePadding * 2);
  const availH = Math.max(120, vHeight - safePadding * 2);
  const bandKey = level === 'entity' ? 'entity-frame' : level;
  const band = typeof bandKey === 'string' && Object.hasOwn(PREZI_LEVEL_ZOOM_BANDS, bandKey) ? PREZI_LEVEL_ZOOM_BANDS[bandKey] : null;
  const hasZoomHint = typeof zoomHint === 'number' && Number.isFinite(zoomHint) && zoomHint > 0;

  let targetZoom;
  if (hasZoomHint || band) {
    const effectiveMin = Math.max(0.15, Math.min(safeMinZoom, band ? band.min : safeMinZoom, hasZoomHint ? zoomHint : safeMinZoom));
    const effectiveMax = Math.min(2.2, Math.max(safeMaxZoom, band ? band.max : safeMaxZoom, hasZoomHint ? zoomHint : safeMaxZoom));
    const fitZoom = Math.min(availW / rw, availH / rh, effectiveMax);
    const desired = hasZoomHint
      ? zoomHint
      : (level === 'detail' ? band.ideal : Math.min(band.ideal, Math.max(fitZoom, band.min)));
    targetZoom = Math.max(effectiveMin, Math.min(effectiveMax, desired));
  } else {
    const fitZoom = Math.min(availW / rw, availH / rh, safeMaxZoom);
    const currentZoom = finiteOr(zoom, 1);
    // Keep user zoom when the target already fits comfortably; zoom out smoothly if larger than safe viewport.
    targetZoom = Math.max(
      safeMinZoom,
      Math.min(safeMaxZoom, fitZoom < currentZoom ? fitZoom : Math.max(currentZoom, Math.min(1, fitZoom)))
    );
  }
  const roundedZoom = Math.round(targetZoom * 1000) / 1000;

  const centerWorldX = rx + rw / 2;
  const centerWorldY = ry + rh / 2;
  const centerScreenX = vLeft + vWidth / 2;
  const centerScreenY = vTop + vHeight / 2;

  return {
    pan: {
      x: Math.round(centerScreenX - centerWorldX * roundedZoom),
      y: Math.round(centerScreenY - centerWorldY * roundedZoom),
    },
    zoom: roundedZoom,
  };
}

function computeDeskOverviewRect(descriptors) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const d of descriptors || []) {
    const g = d?.geometry;
    if (!g || typeof g !== 'object') continue;
    const x = finiteOr(g.x, NaN);
    const y = finiteOr(g.y, NaN);
    const w = finiteOr(g.width ?? g.w, NaN);
    const h = finiteOr(g.height ?? g.h, NaN);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || maxX <= minX || maxY <= minY) {
    return { x: 0, y: 0, width: 1600, height: 1000 };
  }
  const margin = 64;
  return {
    x: Math.round(minX - margin),
    y: Math.round(minY - margin),
    width: Math.round(maxX - minX + margin * 2),
    height: Math.round(maxY - minY + margin * 2),
  };
}

function summarizeBrief(brief) {
  return {
    id: brief.id,
    title: brief.title || VISUAL_BRIEF_HOST_TEXT.cardTitle,
    subtitle: brief.subtitle || '',
    updatedAt: brief.updatedAt || brief.createdAt || null,
  };
}

function upsertHistory(list, entry, maxItems = 20) {
  if (!entry || !entry.id) return list;
  const next = [entry, ...list.filter(item => item && item.id !== entry.id)];
  return next.slice(0, maxItems);
}

/**
 * Create the Visual Brief Surface Host controller.
 */
export function createVisualBriefHost({
  document: doc,
  window: win = null,
  getSideDock = null,
  spawnCanvasBriefCard = null,
  closeCanvasCard = null,
  listCanvasCards = () => [],
  getCardGeometry = () => null,
  getCamera = () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
  setCamera = () => {},
  getSafeViewport = () => ({ left: 0, top: 0, width: 1280, height: 800 }),
  focusCard = () => {},
  beforeSpotlightCard = null,
  onTourEnd = null,
  onPresentFocus = null,
  onExitPresentFocus = null,
  onSaveAsMemo = null,
  onAskAboutBrief = null,
  onChecklistChange = null,
  onOpenUrl = null,
  onOpenFile = null,
  onFocusSplit = null,
  onAction = null,
  onPreziCameraArc = null,
  onSpatialExpand = null,
  onSpatialCollapse = null,
  onSpatialHighlightNode = null,
  onSpatialNodeNoteSave = null,
  onSpatialAddUserNote = null,
  onSpatialRemoveUserNoteCard = null,
  reducedMotion = false,
  onCalloutEscapeLayerSync = null,
  notify = null,
  fetchJson = null,
  canUseSideDock = () => true,
  ringDurationMs = VISUAL_BRIEF_DEFAULT_RING_MS,
  renderer = null,
} = {}) {
  const createView = renderer?.createVisualBriefView || createVisualBriefView;
  const resolveTarget = renderer?.resolveBriefTargetCard || resolveBriefTargetCard;

  let enabled = true;
  let sideDockAllowed = true;
  let activeBrief = null;
  let hostMode = 'side-dock';
  let history = [];
  const briefCache = new Map();
  let view = null;
  let canvasCard = null;
  let jumpBackCamera = null;
  let ringEl = null;
  let ringTimer = 0;
  let scrollCueRafId = 0;
  let calloutEl = null;
  let calloutCard = null;
  let tourActive = false;
  let tourEndCallback = null;
  let presenterActive = false;
  let presenterReturnMode = null;
  let latestIsNone = false; // the bridge answered the last read, and it holds no brief
  let presenterPressed = false; // '발표' itself was pressed, so the focus goes back to it
  let spatialExpandedBriefId = null;
  let lastNonBriefDockTabId = null;
  let boundTourViewEl = null;
  let lastSyncedSeq = -1;
  let lastPreziArc = null;
  let switchingHost = false;
  let disposed = false;
  const pendingApprovals = new Map();
  // A presentation starts a new lifetime; sequenced updates to it share one cursor.
  const approvalVersions = new WeakMap();
  const syncLifetimes = new WeakMap();
  const checklistSyncState = new WeakMap();
  const resolveExactOrMatch = (ref, descriptors) => {
    const explicitId = typeof ref?.cardId === 'string' && ref.cardId.trim() ? ref.cardId.trim() : '';
    if (explicitId) {
      return descriptors.find(d => d && (d.id === explicitId || d.cardId === explicitId)) || null;
    }
    return resolveTarget(ref, descriptors);
  };
  const pendingSyncs = new Set();
  const pendingSelects = new Set();
  let selectRequestSeq = 0;
  const pendingDismissals = new Set();
  const pendingNoteActions = new Set(); // 임시 이름: 메모 저장 응답이 dismiss 뒤에 브리프를 부활시키지 않게 추적
  const dismissedReads = new Map();
  // Server presentations share a choice epoch. An explicit selection, even of
  // the same id, invalidates pending activation intents without losing data.
  let selection = {};
  // FIFO evidence belongs to the publication, not the active menu choice.
  let awaitingUpdate = null;
  let lastPresentedSeq = -1;
  const pendingPresentations = new WeakMap();
  const dismissedApprovals = new Map();

  const endActiveTour = ({ silent = true } = {}) => {
    if (!tourActive && !tourEndCallback) return;
    const cb = tourEndCallback;
    tourActive = false;
    tourEndCallback = null;
    if (typeof view?.endCanvasTour === 'function') {
      try { view.endCanvasTour({ silent }); } catch {}
    } else if (!silent && typeof cb === 'function') {
      try { cb(); } catch {}
    }
    if (typeof onTourEnd === 'function') {
      try { onTourEnd({ silent }); } catch {}
    }
  };

  const clearCallout = ({ endTour = false } = {}) => {
    const had = Boolean(calloutEl);
    if (calloutEl) {
      try { calloutEl.remove?.(); } catch {}
      calloutEl = null;
    }
    calloutCard = null;
    if (endTour) endActiveTour({ silent: true });
    if (had && typeof onCalloutEscapeLayerSync === 'function') {
      try { onCalloutEscapeLayerSync(false); } catch {}
    }
    return had;
  };

  const mountCallout = (card, meta) => {
    clearCallout();
    const rawText = typeof meta?.callout === 'string'
      ? meta.callout
      : (typeof meta?.step?.callout === 'string' ? meta.step.callout : '');
    const text = rawText.trim();
    if (!text || !card || !doc?.createElement) return null;

    const badge = doc.createElement('div');
    badge.className = VISUAL_BRIEF_CALLOUT_CLASS;
    badge.setAttribute('role', 'status');
    badge.setAttribute('aria-live', 'polite');
    badge.setAttribute('data-testid', 'vbrief-canvas-callout');
    badge.setAttribute('data-no-window-drag', 'true');
    badge.addEventListener('mousedown', (ev) => ev.stopPropagation());
    badge.addEventListener('click', (ev) => ev.stopPropagation());

    const stepIndex = Number.isInteger(meta?.stepIndex) ? meta.stepIndex : null;
    const totalSteps = Number.isInteger(meta?.totalSteps) ? meta.totalSteps : null;
    if (stepIndex !== null && totalSteps !== null && totalSteps > 1) {
      const stepPill = doc.createElement('span');
      stepPill.className = 'egd-vbrief-canvas-callout-step';
      stepPill.setAttribute('data-testid', 'vbrief-callout-step');
      stepPill.textContent = `${stepIndex + 1}/${totalSteps}`;
      badge.appendChild(stepPill);
    }

    const breadcrumbText = typeof meta?.breadcrumb === 'string' ? meta.breadcrumb.trim() : '';
    if (breadcrumbText) {
      const crumbChip = doc.createElement('span');
      crumbChip.className = 'egd-vbrief-badge egd-vbrief-prezi-crumb';
      crumbChip.setAttribute('data-testid', 'vbrief-callout-prezi-crumb');
      if (meta?.level) crumbChip.setAttribute('data-prezi-level', String(meta.level));
      crumbChip.setAttribute('title', breadcrumbText);
      crumbChip.textContent = breadcrumbText;
      badge.appendChild(crumbChip);
    }

    const body = doc.createElement('span');
    body.className = 'egd-vbrief-canvas-callout-text';
    body.textContent = text;
    badge.appendChild(body);

    const hasNext = typeof meta?.nextStep === 'function'
      && (stepIndex === null || totalSteps === null || stepIndex + 1 < totalSteps);
    if (hasNext) {
      const nextBtn = doc.createElement('button');
      nextBtn.setAttribute('type', 'button');
      nextBtn.className = 'egd-vbrief-canvas-callout-next';
      nextBtn.setAttribute('data-testid', 'vbrief-callout-next');
      nextBtn.textContent = VISUAL_BRIEF_HOST_TEXT.calloutNextLabel;
      nextBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        clearCallout();
        try { meta.nextStep(); } catch {}
      });
      badge.appendChild(nextBtn);
    }

    const closeBtn = doc.createElement('button');
    closeBtn.setAttribute('type', 'button');
    closeBtn.className = 'egd-vbrief-canvas-callout-close';
    closeBtn.setAttribute('aria-label', VISUAL_BRIEF_HOST_TEXT.calloutCloseLabel);
    closeBtn.setAttribute('title', VISUAL_BRIEF_HOST_TEXT.calloutCloseLabel);
    closeBtn.setAttribute('data-testid', 'vbrief-callout-close');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      clearCallout({ endTour: true });
    });
    badge.appendChild(closeBtn);

    card.appendChild(badge);
    calloutEl = badge;
    calloutCard = card;
    if (typeof onCalloutEscapeLayerSync === 'function') {
      try { onCalloutEscapeLayerSync(true); } catch {}
    }
    return badge;
  };

  const clearRing = () => {
    if (ringTimer) {
      try { (win?.clearTimeout || clearTimeout)(ringTimer); } catch {}
      ringTimer = 0;
    }
    if (ringEl) {
      ringEl.classList?.remove?.(VISUAL_BRIEF_RING_CLASS);
      ringEl = null;
    }
  };

  const applyRing = (node) => {
    clearRing();
    if (!node || !node.classList) return;
    node.classList.add(VISUAL_BRIEF_RING_CLASS);
    ringEl = node;
    if (ringDurationMs > 0) {
      ringTimer = (win?.setTimeout || setTimeout)(() => {
        if (ringEl === node) clearRing();
      }, ringDurationMs);
    }
  };

  const detachCanvasCard = ({ silent = false } = {}) => {
    const card = canvasCard;
    if (!card) return;
    canvasCard = null;
    const prev = switchingHost;
    if (silent) switchingHost = true;
    try {
      if (typeof closeCanvasCard === 'function') closeCanvasCard(card);
      else card.remove?.();
    } catch {
      try { card.remove?.(); } catch {}
    } finally {
      switchingHost = prev;
    }
  };

  const detachSideDockTab = ({ silent = false } = {}) => {
    const dock = getSideDock?.();
    if (!dock?.isPinned?.(VISUAL_BRIEF_TAB_ID)) return;
    const prev = switchingHost;
    if (silent) switchingHost = true;
    try {
      dock.removeTab(VISUAL_BRIEF_TAB_ID);
    } finally {
      switchingHost = prev;
    }
  };

  const getSpatialHostCtx = (extra = null) => ({
    hostMode,
    brief: activeBrief,
    view,
    listCanvasCards,
    getCardGeometry,
    getCamera,
    setCamera,
    getSafeViewport,
    ...(extra && typeof extra === 'object' ? extra : {}),
  });

  function readSideDockEntries(dock) {
    if (!dock || typeof dock !== 'object') return null;
    if (typeof dock.listEntries === 'function') {
      const list = dock.listEntries();
      if (Array.isArray(list)) return list;
    }
    if (typeof dock.getTabs === 'function') {
      const list = dock.getTabs();
      if (Array.isArray(list)) return list;
    }
    if (typeof dock.listTabs === 'function') {
      const list = dock.listTabs();
      if (Array.isArray(list)) return list;
    }
    if (typeof dock.getTabIds === 'function') {
      const list = dock.getTabIds();
      if (Array.isArray(list)) return list.map(id => ({ id }));
    }
    if (typeof dock.tabCount === 'function') {
      const count = dock.tabCount();
      if (typeof count === 'number' && Number.isFinite(count)) {
        if (count <= 0) return [];
        if (count === 1 && dock.isPinned?.(VISUAL_BRIEF_TAB_ID)) {
          return [{ id: VISUAL_BRIEF_TAB_ID, kind: 'brief' }];
        }
      }
    }
    return null;
  }

  function syncSideDockForSpatialExpand() {
    if (hostMode !== 'side-dock' || !sideDockAvailable()) return;
    const dock = getSideDock?.();
    if (!dock) return;
    dock.setTabHidden?.(VISUAL_BRIEF_TAB_ID, true);
    const entries = readSideDockEntries(dock);
    const otherTabs = Array.isArray(entries)
      ? entries.filter(e => e && typeof e.id === 'string' && e.id && e.id !== VISUAL_BRIEF_TAB_ID)
      : [];
    if (otherTabs.length === 0) {
      dock.setCollapsed?.(true);
      return;
    }
    if (dock.getLayoutMode?.() === 'stack') {
      dock.setStackItemCollapsed?.(VISUAL_BRIEF_TAB_ID, true, { persist: false });
    }
    if (dock.isCollapsed?.() === true) return;
    const activeId = typeof dock.activeEntry === 'function' ? (dock.activeEntry()?.id || null) : null;
    if (!activeId || activeId === VISUAL_BRIEF_TAB_ID) {
      const preferred = lastNonBriefDockTabId && otherTabs.some(e => e.id === lastNonBriefDockTabId)
        ? lastNonBriefDockTabId
        : otherTabs[0].id;
      dock.selectTab?.(preferred);
    }
  }

  function restoreSideDockOnSpatialCollapse() {
    try {
      if (disposed || !enabled || hostMode !== 'side-dock' || !sideDockAvailable()) return;
      const dock = getSideDock?.();
      if (!dock || !dock.isPinned?.(VISUAL_BRIEF_TAB_ID)) return;
      dock.setTabHidden?.(VISUAL_BRIEF_TAB_ID, false);
      dock.setStackItemCollapsed?.(VISUAL_BRIEF_TAB_ID, false, { persist: false });
      dock.setCollapsed?.(false);
      dock.selectTab?.(VISUAL_BRIEF_TAB_ID);
    } catch {}
    scheduleScrollCueSync();
  }

  function expandToSpatialCanvas(briefArg = null, extra = null) {
    if (disposed || !enabled) return false;
    const target = briefArg || activeBrief;
    if (!target) return false;
    const prevExpandedId = spatialExpandedBriefId;
    spatialExpandedBriefId = target.id || null;
    try { view?.setSpatialExpanded?.(true); } catch {}
    syncSideDockForSpatialExpand();
    if (typeof onSpatialExpand === 'function') {
      let expandOk = true;
      try {
        const res = onSpatialExpand(target, getSpatialHostCtx(extra));
        if (res === false || res === null) expandOk = false;
      } catch {
        expandOk = false;
      }
      if (!expandOk) {
        spatialExpandedBriefId = prevExpandedId;
        try { view?.setSpatialExpanded?.(Boolean(prevExpandedId)); } catch {}
        if (!prevExpandedId) {
          restoreSideDockOnSpatialCollapse();
        }
        return false;
      }
    }
    return true;
  }

  function collapseFromSpatialCanvas(briefIdArg = null, extra = null) {
    const targetId = briefIdArg || spatialExpandedBriefId || activeBrief?.id || null;
    if (!targetId) return false;
    const wasExpanded = Boolean(spatialExpandedBriefId && spatialExpandedBriefId === targetId);
    if (!briefIdArg || spatialExpandedBriefId === targetId) {
      spatialExpandedBriefId = null;
    }
    if (!activeBrief || activeBrief.id === targetId) {
      try { view?.setSpatialExpanded?.(false); } catch {}
    }
    if ((wasExpanded || briefIdArg) && typeof onSpatialCollapse === 'function') {
      try { onSpatialCollapse(targetId, getSpatialHostCtx(extra)); } catch {}
    }
    if (extra?.restoreSideDock !== false && (wasExpanded || briefIdArg)) {
      restoreSideDockOnSpatialCollapse();
    }
    return wasExpanded;
  }

  const notifySpatialHighlight = (detail) => {
    if (!spatialExpandedBriefId || !activeBrief || spatialExpandedBriefId !== activeBrief.id) return;
    if (typeof onSpatialHighlightNode !== 'function') return;
    let blockIndex = Number.isInteger(detail?.blockIndex) && detail.blockIndex >= 0 ? detail.blockIndex : -1;
    if (blockIndex < 0 && Array.isArray(activeBrief.blocks)) {
      const targetBlockId = detail?.blockId || (Array.isArray(detail?.blockIds) ? detail.blockIds[0] : '');
      if (targetBlockId) {
        blockIndex = activeBrief.blocks.findIndex(b => b?.id === targetBlockId);
      }
    }
    if (blockIndex < 0 && Number.isInteger(detail?.stepIndex) && detail.stepIndex >= 0) {
      blockIndex = detail.stepIndex;
    }
    if (blockIndex >= 0) {
      try { onSpatialHighlightNode(activeBrief.id, blockIndex); } catch {}
    }
  };

  const onBriefTourStep = (ev) => {
    if (disposed || !enabled) return;
    const detail = ev?.detail;
    if (!detail || typeof detail !== 'object') return;
    notifySpatialHighlight(detail);
    const target = detail.cardRef || detail.target || null;
    if (!target || typeof target !== 'object') return;
    tourActive = true;
    tourEndCallback = typeof detail.endTour === 'function' ? detail.endTour : null;
    handleSpotlight(target, {
      callout: detail.callout || detail.note || detail.title || '',
      title: detail.title || '',
      level: detail.level || target.level || null,
      parentRef: detail.parentRef || target.parentRef || null,
      zoomHint: typeof detail.zoomHint === 'number' ? detail.zoomHint : (typeof target.zoomHint === 'number' ? target.zoomHint : null),
      breadcrumb: detail.breadcrumb || '',
      stepIndex: detail.stepIndex,
      totalSteps: detail.totalSteps,
      nextStep: typeof detail.nextStep === 'function' ? detail.nextStep : null,
      prevStep: typeof detail.prevStep === 'function' ? detail.prevStep : null,
    });
  };

  const onBriefStepChange = (ev) => {
    if (disposed || !enabled) return;
    const detail = ev?.detail;
    if (!detail || typeof detail !== 'object') return;
    notifySpatialHighlight(detail);
  };

  const onBriefSpatialToggle = (ev) => {
    if (disposed || !enabled) return;
    const detail = ev?.detail;
    if (!detail || typeof detail !== 'object') return;
    if (detail.expanded === true) {
      expandToSpatialCanvas(activeBrief);
    } else {
      collapseFromSpatialCanvas(detail.briefId || activeBrief?.id || null);
    }
  };

  const onBriefTourEnd = () => {
    const wasActive = tourActive || Boolean(tourEndCallback);
    tourActive = false;
    tourEndCallback = null;
    clearCallout();
    clearRing();
    if (wasActive && typeof onTourEnd === 'function') {
      try { onTourEnd({ silent: false }); } catch {}
    }
  };

  const onBriefSelectEvent = (ev) => {
    if (disposed || !enabled) return;
    const briefId = typeof ev?.detail?.briefId === 'string' ? ev.detail.briefId.trim() : '';
    if (!briefId || briefId === activeBrief?.id) return;
    void selectBrief(briefId);
  };

  const onBriefPresenterChange = (ev) => {
    if (disposed || !enabled) return;
    const active = ev?.detail?.active === true;
    if (active) {
      if (!presenterActive) presentInFocus(null, { pressed: true });
    } else if (presenterActive) {
      exitPresentFocus({ fromFocusExit: false });
    }
  };

  const unbindTourListeners = () => {
    if (!boundTourViewEl) return;
    try { boundTourViewEl.removeEventListener?.('egdesk-brief-tour-step', onBriefTourStep); } catch {}
    try { boundTourViewEl.removeEventListener?.('egdesk-brief-tour-end', onBriefTourEnd); } catch {}
    try { boundTourViewEl.removeEventListener?.('egdesk-brief-select', onBriefSelectEvent); } catch {}
    try { boundTourViewEl.removeEventListener?.(VISUAL_BRIEF_PRESENTER_EVENT, onBriefPresenterChange); } catch {}
    try { boundTourViewEl.removeEventListener?.(VISUAL_BRIEF_SPATIAL_TOGGLE_EVENT, onBriefSpatialToggle); } catch {}
    try { boundTourViewEl.removeEventListener?.(VISUAL_BRIEF_STEP_CHANGE_EVENT, onBriefStepChange); } catch {}
    boundTourViewEl = null;
  };

  const bindTourListeners = (node) => {
    if (boundTourViewEl === node) return;
    unbindTourListeners();
    if (!node || typeof node.addEventListener !== 'function') return;
    node.addEventListener('egdesk-brief-tour-step', onBriefTourStep);
    node.addEventListener('egdesk-brief-tour-end', onBriefTourEnd);
    node.addEventListener('egdesk-brief-select', onBriefSelectEvent);
    node.addEventListener(VISUAL_BRIEF_PRESENTER_EVENT, onBriefPresenterChange);
    node.addEventListener(VISUAL_BRIEF_SPATIAL_TOGGLE_EVENT, onBriefSpatialToggle);
    node.addEventListener(VISUAL_BRIEF_STEP_CHANGE_EVENT, onBriefStepChange);
    boundTourViewEl = node;
  };

  const clearActivePresentation = () => {
    if (spatialExpandedBriefId) {
      collapseFromSpatialCanvas(spatialExpandedBriefId, { restoreSideDock: false });
    }
    endActiveTour({ silent: true });
    unbindTourListeners();
    tourActive = false;
    tourEndCallback = null;
    presenterActive = false;
    presenterReturnMode = null;
    clearRing();
    clearCallout();
    jumpBackCamera = null;
    activeBrief = null;
    selection = {};
    if (view) {
      try { view.destroy?.(); } catch {}
      view = null;
    }
  };

  const sideDockAvailable = () => {
    if (!sideDockAllowed) return false;
    if (typeof canUseSideDock === 'function' && canUseSideDock() === false) return false;
    return Boolean(getSideDock?.());
  };

  const setBriefCache = (id, brief) => {
    if (!id || !brief) return;
    briefCache.delete(id);
    briefCache.set(id, brief);
    if (briefCache.size <= MAX_BRIEF_CACHE) return;
    for (const key of briefCache.keys()) {
      if (briefCache.size <= MAX_BRIEF_CACHE) break;
      if (key === activeBrief?.id || key === spatialExpandedBriefId || key === id) continue;
      let busyKey = false;
      for (const pKey of pendingApprovals.keys()) {
        if (pKey.startsWith(`${key}::`)) { busyKey = true; break; }
      }
      if (!busyKey) {
        for (const req of pendingSelects) {
          if (req.id === key) { busyKey = true; break; }
        }
      }
      if (!busyKey) briefCache.delete(key);
    }
  };

  const cancelPendingScrollCueRaf = () => {
    if (!scrollCueRafId) return;
    try { (win?.cancelAnimationFrame || globalThis.cancelAnimationFrame)?.(scrollCueRafId); } catch {}
    scrollCueRafId = 0;
  };

  const scheduleScrollCueSync = () => {
    if (disposed || typeof view?.syncScrollCues !== 'function') return;
    try { view.syncScrollCues(); } catch {}
    if (typeof win?.requestAnimationFrame === 'function') {
      cancelPendingScrollCueRaf();
      try {
        let fired = false;
        const id = win.requestAnimationFrame(() => {
          fired = true;
          scrollCueRafId = 0;
          if (!disposed) {
            try { view?.syncScrollCues?.(); } catch {}
          }
        });
        scrollCueRafId = fired ? 0 : id;
      } catch {
        scrollCueRafId = 0;
      }
    }
  };

  function handleSpotlight(target, meta = null) {
    if (disposed || !target || typeof target !== 'object') return false;
    clearCallout();
    if (Number.isInteger(meta?.stepIndex) && Number.isInteger(meta?.totalSteps) && meta.totalSteps > 1) {
      tourActive = true;
    }

    const preziLevel = typeof meta?.level === 'string' && meta.level
      ? meta.level
      : (typeof target.level === 'string' && target.level ? target.level : null);
    const preziParentRef = typeof meta?.parentRef === 'string' && meta.parentRef.trim()
      ? meta.parentRef.trim()
      : (typeof target.parentRef === 'string' && target.parentRef.trim() ? target.parentRef.trim() : null);
    const preziZoomHint = typeof meta?.zoomHint === 'number' && Number.isFinite(meta.zoomHint)
      ? meta.zoomHint
      : (typeof target.zoomHint === 'number' && Number.isFinite(target.zoomHint) ? target.zoomHint : null);
    const preziBreadcrumb = typeof meta?.breadcrumb === 'string' && meta.breadcrumb.trim()
      ? meta.breadcrumb.trim()
      : (preziLevel && typeof formatBriefPreziBreadcrumb === 'function'
          ? formatBriefPreziBreadcrumb({ level: preziLevel, parentRef: preziParentRef || '', title: target.label || meta?.title || '' })
          : '');
    const enrichedMeta = meta && typeof meta === 'object'
      ? {
          ...meta,
          ...(preziLevel ? { level: preziLevel } : {}),
          ...(preziParentRef ? { parentRef: preziParentRef } : {}),
          ...(preziZoomHint !== null ? { zoomHint: preziZoomHint } : {}),
          ...(preziBreadcrumb ? { breadcrumb: preziBreadcrumb } : {}),
        }
      : meta;

    const applySpotlightCamera = (rect) => {
      if (!rect || typeof setCamera !== 'function') return;
      const safeViewport = getSafeViewport?.();
      const currentCam = getCamera?.() || { pan: { x: 0, y: 0 }, zoom: 1 };
      const nextCam = computeSpotlightCameraTarget(rect, safeViewport, {
        zoom: currentCam.zoom,
        ...(preziLevel ? { level: preziLevel } : {}),
        ...(preziZoomHint !== null ? { zoomHint: preziZoomHint } : {}),
      });
      if (preziLevel || preziZoomHint !== null) {
        const isReduced = typeof reducedMotion === 'function' ? Boolean(reducedMotion()) : Boolean(reducedMotion);
        const arc = planPreziCameraArc({
          fromCamera: currentCam,
          toCamera: nextCam,
          viewport: safeViewport,
          reducedMotion: isReduced,
        });
        lastPreziArc = arc;
        if (typeof onPreziCameraArc === 'function') {
          try {
            onPreziCameraArc(arc, {
              level: preziLevel,
              parentRef: preziParentRef,
              zoomHint: preziZoomHint,
              breadcrumb: preziBreadcrumb,
              target,
            });
          } catch {}
        }
        setCamera(nextCam, {
          preziArc: arc,
          level: preziLevel,
          parentRef: preziParentRef,
          zoomHint: preziZoomHint,
          breadcrumb: preziBreadcrumb,
        });
      } else {
        setCamera(nextCam);
      }
    };

    const prepareSpotlightJumpBack = (card = null) => {
      if (typeof beforeSpotlightCard === 'function') {
        try { beforeSpotlightCard(card, { tourActive }); } catch {}
      }
      if (!jumpBackCamera) {
        const cam = getCamera?.();
        if (cam && cam.pan) {
          jumpBackCamera = {
            pan: { x: finiteOr(cam.pan.x, 0), y: finiteOr(cam.pan.y, 0) },
            zoom: finiteOr(cam.zoom, 1),
          };
        }
      }
    };

    const rawCards = listCanvasCards?.() || [];
    const descriptors = collectBriefCardDescriptors(rawCards, { getGeometry: getCardGeometry });
    const matched = resolveExactOrMatch(target, descriptors);
    if (matched?.element) {
      const card = matched.element;
      const dock = getSideDock?.();
      if (dock?.isPinned?.(card)) {
        dock.setCollapsed?.(false);
        dock.selectTab?.(card);
        applyRing(card);
        return true;
      }
      prepareSpotlightJumpBack(card);
      try { focusCard?.(card); } catch {}
      applyRing(card);
      if (enrichedMeta && typeof enrichedMeta === 'object') mountCallout(card, enrichedMeta);
      const rect = getCardGeometry?.(card) || matched.geometry;
      applySpotlightCamera(rect);
      return true;
    }

    if (target.canvasRect && typeof setCamera === 'function') {
      prepareSpotlightJumpBack(null);
      clearRing();
      applySpotlightCamera(target.canvasRect);
      return true;
    }

    if ((preziLevel === 'desk' || preziLevel === 'board') && typeof setCamera === 'function') {
      prepareSpotlightJumpBack(null);
      clearRing();
      applySpotlightCamera(computeDeskOverviewRect(descriptors));
      return true;
    }

    notify?.(VISUAL_BRIEF_HOST_TEXT.spotlightMissing);
    return false;
  }

  function handleJumpBack() {
    clearRing();
    clearCallout();
    if (!jumpBackCamera) return false;
    const target = jumpBackCamera;
    jumpBackCamera = null;
    setCamera?.(target);
    return true;
  }

  function buildCandidateView(brief, targetMode, candidateHistory) {
    let created = null;
    const isLive = () => Boolean(created && view === created);
    try {
      created = createView({
        document: doc,
        window: win,
        brief,
        hostMode: targetMode,
        history: candidateHistory,
        onSpotlight: (target, meta) => { if (isLive()) handleSpotlight(target, meta); },
        onJumpBack: () => { if (isLive()) handleJumpBack(); },
        onPinToSideDock: () => (isLive() ? pinToSideDock() : false),
        onUnpinToCanvas: () => (isLive() ? unpinToCanvas() : false),
        onDismiss: (id) => { if (isLive()) void dismiss(id, { remote: true }); },
        onSelectBrief: (id) => { if (isLive()) void selectBrief(id); },
        ...(typeof onPresentFocus === 'function' ? { onPresentFocus: (b) => (isLive() ? presentInFocus(b, { pressed: true }) : false) } : {}),
        ...(typeof onSaveAsMemo === 'function' ? { onSaveAsMemo: (b, md) => (isLive() ? saveAsMemo(b, md) : false) } : {}),
        ...(typeof onAskAboutBrief === 'function' ? { onAskAboutBrief: (b, prompt) => (isLive() ? askAboutBrief(b, prompt) : false) } : {}),
        ...(typeof onOpenUrl === 'function' ? { onOpenUrl: (url, meta) => (isLive() ? triggerAction({ type: 'open-url', url, ...(meta || {}) }) : false) } : {}),
        ...(typeof onOpenFile === 'function' ? { onOpenFile: (filePath, meta) => (isLive() ? triggerAction({ type: 'open-file', path: filePath, ...(meta || {}) }) : false) } : {}),
        onAction: (action, ctx) => (isLive() ? triggerAction(action, ctx) : false),
        onChecklistChange: (...args) => { if (isLive()) void handleChecklistChange(...args); },
      });
      return { ok: true, view: created, brief: created?.getBrief?.() || brief };
    } catch (error) {
      try { created?.destroy?.(); } catch {}
      return { ok: false, errors: [extractErrorText(error) || 'Failed to render Visual Brief'] };
    }
  }

  function mountInHost(targetMode, brief, { spatialAutoExpand = false, passive = false, targetView = view } = {}) {
    const mountView = targetView || view;
    if (!mountView?.element) return false;

    if (targetMode === 'side-dock' && sideDockAvailable()) {
      const dock = getSideDock();
      const prevActiveId = typeof dock.activeEntry === 'function' ? (dock.activeEntry()?.id || null) : null;
      const prevCollapsed = typeof dock.isCollapsed === 'function' ? Boolean(dock.isCollapsed()) : false;
      const existingEntries = readSideDockEntries(dock);
      const hasOtherTabs = Array.isArray(existingEntries)
        && existingEntries.some(e => e && typeof e.id === 'string' && e.id && e.id !== VISUAL_BRIEF_TAB_ID);
      let ok = false;
      const prevSwitching = switchingHost;
      switchingHost = true;
      try {
        ok = dock.mountCustomTab({
          id: VISUAL_BRIEF_TAB_ID,
          kind: 'brief',
          label: brief?.title ? `${VISUAL_BRIEF_HOST_TEXT.tabLabel}: ${safeSliceText(brief.title, 18)}` : VISUAL_BRIEF_HOST_TEXT.tabLabel,
          node: mountView.element,
          activate: !(spatialAutoExpand && hasOtherTabs),
          hidden: spatialAutoExpand === true,
          onRemove: () => {
            if (switchingHost || view !== mountView) return;
            clearActivePresentation();
          },
        }) === true;
      } catch {
        ok = false;
      } finally {
        switchingHost = prevSwitching;
      }
      if (!ok) return false;
      try { if (mountView.getHostMode?.() !== 'side-dock') mountView.setHostMode?.('side-dock'); } catch {}
      hostMode = 'side-dock';
      if (prevActiveId && prevActiveId !== VISUAL_BRIEF_TAB_ID) {
        lastNonBriefDockTabId = prevActiveId;
      }
      try {
        if (!spatialAutoExpand) {
          dock.setCollapsed?.(false);
        } else if (prevCollapsed && hasOtherTabs) {
          dock.setCollapsed?.(true);
        }
      } catch {}
      detachCanvasCard({ silent: true });
      if (view === mountView) scheduleScrollCueSync();
      return true;
    }

    // Canvas card host
    if (canvasCard && canvasCard.isConnected !== false) {
      const content = canvasCard._deskWindowShell?.slots?.content || canvasCard;
      if (mountView.element.parentNode !== content) {
        try {
          content.replaceChildren?.(mountView.element);
        } catch {
          return false;
        }
      }
      try { if (mountView.getHostMode?.() !== 'canvas') mountView.setHostMode?.('canvas'); } catch {}
      hostMode = 'canvas';
      detachSideDockTab({ silent: true });
      try { canvasCard._deskWindowShell?.setTitle?.(brief?.title || VISUAL_BRIEF_HOST_TEXT.cardTitle); } catch {}
      if (!passive) {
        try { focusCard?.(canvasCard); } catch {}
      }
      if (view === mountView) scheduleScrollCueSync();
      return true;
    }

    if (typeof spawnCanvasBriefCard === 'function') {
      let spawnedCard = null;
      const prevSwitching = switchingHost;
      switchingHost = true;
      try {
        spawnedCard = spawnCanvasBriefCard(brief, mountView.element, {
          cardId: VISUAL_BRIEF_CARD_ID,
          passive,
          activate: !passive,
          reveal: !passive,
          onClose: () => {
            if (switchingHost || view !== mountView) return;
            if (canvasCard === spawnedCard) canvasCard = null;
            clearActivePresentation();
          },
        });
      } catch {
        return false;
      } finally {
        switchingHost = prevSwitching;
      }
      if (!spawnedCard) return false;
      try { if (mountView.getHostMode?.() !== 'canvas') mountView.setHostMode?.('canvas'); } catch {}
      canvasCard = spawnedCard;
      hostMode = 'canvas';
      detachSideDockTab({ silent: true });
      if (view === mountView) scheduleScrollCueSync();
      return true;
    }
    return false;
  }

  function present(rawBrief, options) {
    return renderBrief(rawBrief, options, false);
  }

  function renderBrief(rawBrief, options = {}, fromBridge = true) {
    if (disposed || !enabled || !rawBrief || typeof rawBrief !== 'object') {
      return { ok: false, reason: disposed ? 'disposed' : !enabled ? 'disabled' : 'invalid' };
    }
    const replaceActive = options.replaceActive !== false;
    const baseHistory = Array.isArray(options.history)
      ? options.history
        .filter(item => item && typeof item === 'object' && typeof item.id === 'string' && item.id)
        .map(item => ({ id: item.id, title: item.title || VISUAL_BRIEF_HOST_TEXT.cardTitle, updatedAt: item.updatedAt || null }))
      : history;

    const desiredMode = options.hostMode === 'canvas' || options.hostMode === 'side-dock'
      ? options.hostMode
      : resolveBriefHostMode(rawBrief, { preferSideDock: sideDockAvailable() });

    if (!replaceActive && activeBrief && rawBrief.id && activeBrief.id !== rawBrief.id) {
      history = baseHistory;
      setBriefCache(rawBrief.id, rawBrief);
      history = upsertHistory(history, summarizeBrief(rawBrief));
      if (view && activeBrief) {
        view.updateBrief(activeBrief, { history });
      }
      notify?.(VISUAL_BRIEF_HOST_TEXT.newBriefNotice(rawBrief.title || VISUAL_BRIEF_HOST_TEXT.cardTitle));
      return { ok: true, brief: rawBrief, deferred: true };
    }

    const provisionalHistory = rawBrief.id
      ? upsertHistory(baseHistory, summarizeBrief(rawBrief))
      : baseHistory.slice();
    const hasMountHost = sideDockAvailable()
      || Boolean(canvasCard && canvasCard.isConnected !== false)
      || typeof spawnCanvasBriefCard === 'function';
    const mountHostConfigured = typeof getSideDock === 'function'
      || typeof spawnCanvasBriefCard === 'function'
      || Boolean(canvasCard && canvasCard.isConnected !== false);
    const hasDomOrRenderer = Boolean(doc) || typeof renderer?.createVisualBriefView === 'function';
    const effectiveMode = (desiredMode === 'side-dock' && sideDockAvailable()) ? 'side-dock' : 'canvas';
    const isPassive = Boolean(fromBridge || options?.passive || options?.fromBridge);

    if (!mountHostConfigured && !hasDomOrRenderer) {
      const checked = typeof validateVisualBrief === 'function' ? validateVisualBrief(rawBrief) : { ok: true, brief: rawBrief };
      if (!checked?.ok || !checked.brief) {
        return { ok: false, errors: checked?.errors || ['Invalid Visual Brief'] };
      }
      const normalized = checked.brief;
      const isSameExpandedBrief = Boolean(spatialExpandedBriefId && spatialExpandedBriefId === normalized.id);
      const isSpatialAutoExpand = normalized.displayMode === 'spatial-canvas';
      activeBrief = normalized;
      history = normalized.id
        ? upsertHistory(baseHistory, summarizeBrief(normalized))
        : baseHistory.slice();
      if (!fromBridge) selection = {};
      if (normalized.id) {
        if (rawBrief === briefCache.get(normalized.id)) carryApprovalVersion(rawBrief, normalized);
        setBriefCache(normalized.id, normalized);
      }
      if (spatialExpandedBriefId && !isSameExpandedBrief) {
        collapseFromSpatialCanvas(spatialExpandedBriefId, { restoreSideDock: false });
      }
      if (isSpatialAutoExpand) {
        const expandExtra = {
          ...(isSameExpandedBrief ? { isUpdate: true } : {}),
          ...(options?.skipCamera || isPassive ? { skipCamera: true } : {}),
          ...(isPassive ? { passive: true, fromBridge: true } : {}),
          ...(options?.isHydrate ? { isHydrate: true } : {}),
        };
        expandToSpatialCanvas(normalized, Object.keys(expandExtra).length ? expandExtra : null);
      }
      return {
        ok: true,
        headless: true,
        brief: normalized,
        hostMode,
        spatialExpanded: Boolean(spatialExpandedBriefId && spatialExpandedBriefId === normalized.id),
      };
    }

    const built = buildCandidateView(rawBrief, effectiveMode, provisionalHistory);
    if (!built?.ok || !built.view) {
      return { ok: false, errors: built?.errors || ['Failed to render Visual Brief'] };
    }
    const candidateView = built.view;
    const normalized = built.brief || rawBrief;
    const candidateHistory = normalized.id
      ? upsertHistory(baseHistory, summarizeBrief(normalized))
      : baseHistory.slice();
    if (!rawBrief.id && normalized.id && typeof candidateView.updateBrief === 'function') {
      try { candidateView.updateBrief(normalized, { history: candidateHistory }); } catch {}
    }
    const isSameBrief = Boolean(activeBrief && activeBrief.id === normalized.id);
    const prevView = view;
    const prevHostMode = hostMode;
    const prevScrollTop = isSameBrief && typeof prevView?.element?.scrollTop === 'number' ? prevView.element.scrollTop : 0;
    if (isSameBrief && prevView) {
      const prevStep = typeof prevView.getStepIndex === 'function' ? prevView.getStepIndex() : 0;
      if (prevStep > 0 && Array.isArray(normalized.steps) && normalized.steps.length > 0 && typeof candidateView.selectStep === 'function') {
        try { candidateView.selectStep(Math.min(prevStep, normalized.steps.length - 1), { fireSpotlight: false }); } catch {}
      }
    }

    const isSpatialAutoExpand = normalized.displayMode === 'spatial-canvas';
    const isSameExpandedBrief = Boolean(spatialExpandedBriefId && spatialExpandedBriefId === normalized.id);
    const mounted = hasMountHost
      ? mountInHost(effectiveMode, normalized, {
          spatialAutoExpand: isSpatialAutoExpand,
          passive: isPassive,
          targetView: candidateView,
        })
      : false;
    if (mountHostConfigured && !mounted) {
      try { candidateView.endCanvasTour?.({ silent: true }); } catch {}
      try { candidateView.destroy?.(); } catch {}
      return {
        ok: false,
        brief: normalized,
        hostMode: prevHostMode,
        spatialExpanded: Boolean(spatialExpandedBriefId && spatialExpandedBriefId === activeBrief?.id),
      };
    }

    if (prevView && prevView !== candidateView) {
      if (!isSameBrief) endActiveTour({ silent: true });
      unbindTourListeners();
      try { prevView.endCanvasTour?.({ silent: true }); } catch {}
      try { prevView.destroy?.(); } catch {}
    }

    view = candidateView;
    activeBrief = normalized;
    history = candidateHistory;
    if (!fromBridge) selection = {};
    if (normalized.id) {
      if (rawBrief === briefCache.get(normalized.id)) carryApprovalVersion(rawBrief, normalized);
      setBriefCache(normalized.id, normalized);
    }
    jumpBackCamera = null;
    clearRing();
    clearCallout();
    if (isSameBrief && prevScrollTop > 0 && typeof view.element?.scrollTop === 'number') {
      try { view.element.scrollTop = prevScrollTop; } catch {}
    }
    if (view?.element) bindTourListeners(view.element);
    scheduleScrollCueSync();

    if (spatialExpandedBriefId && !isSameExpandedBrief) {
      collapseFromSpatialCanvas(spatialExpandedBriefId, { restoreSideDock: false });
    }
    if (isSpatialAutoExpand) {
      const expandExtra = {
        ...(isSameExpandedBrief ? { isUpdate: true } : {}),
        ...(options?.skipCamera || isPassive ? { skipCamera: true } : {}),
        ...(isPassive ? { passive: true, fromBridge: true } : {}),
        ...(options?.isHydrate ? { isHydrate: true } : {}),
      };
      expandToSpatialCanvas(normalized, Object.keys(expandExtra).length ? expandExtra : null);
    } else if (spatialExpandedBriefId === normalized.id) {
      try { view?.setSpatialExpanded?.(true); } catch {}
    } else {
      try { view?.setSpatialExpanded?.(false); } catch {}
    }
    return {
      ok: true,
      ...(!hasMountHost ? { headless: true } : {}),
      brief: normalized,
      hostMode,
      spatialExpanded: Boolean(spatialExpandedBriefId && spatialExpandedBriefId === normalized.id),
    };
  }

  function presentLocal(markdownOrBrief, options = {}) {
    if (disposed || !enabled) return { ok: false, reason: disposed ? 'disposed' : 'disabled' };
    // A new local publication is distinct from selecting a history item. Do
    // not use a timestamp generated while normalizing an unstamped document.
    const publish = (brief, mode) => {
      const stamp = brief.createdAt;
      const shown = present(brief, { hostMode: mode, replaceActive: true });
      if (shown.ok) {
        selection = { local: pendingSyncs.size ? shown.brief.id : null, createdAt: stamp, after: lastSyncedSeq };
      }
      return shown;
    };
    if (typeof markdownOrBrief === 'string') {
      const text = markdownOrBrief.trim();
      if (!text) return { ok: false, reason: 'empty' };
      const built = markdownToVisualBrief(text, {
        id: options.id,
        title: options.title,
        subtitle: options.subtitle,
        source: options.source || { agent: 'egdesk', label: 'EG-Desk Chat' },
        displayMode: options.displayMode || 'side-dock',
        layout: options.layout || 'story',
      });
      if (!built?.ok || !built.brief) {
        return { ok: false, errors: built?.errors || ['Markdown conversion failed'] };
      }
      return publish(built.brief, options.hostMode || built.brief.displayMode);
    }
    if (markdownOrBrief && typeof markdownOrBrief === 'object') {
      if (typeof markdownOrBrief.markdown === 'string') {
        return presentLocal(markdownOrBrief.markdown, { ...markdownOrBrief, ...options });
      }
      return publish(markdownOrBrief, options.hostMode || 'side-dock');
    }
    return { ok: false, reason: 'invalid' };
  }

  function presentStarterGuide({ port = 39218, hostMode: targetHost = 'side-dock' } = {}) {
    if (disposed || !enabled) return { ok: false, reason: disposed ? 'disposed' : 'disabled' };
    const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 39218;
    if (typeof BriefSchema.buildAgentConnectGuideBrief === 'function') {
      const built = BriefSchema.buildAgentConnectGuideBrief({ port: safePort });
      const guideBrief = built?.brief || built;
      if (guideBrief && typeof guideBrief === 'object') {
        const shown = presentLocal(guideBrief, { hostMode: targetHost });
        // The button promises the latest brief: that there is none comes first, and how to connect one under it. A read that failed does not know.
        // Only this showing says so. The guide keeps its name in the tab, on the desk and in the list, where the sentence would outlive the first brief.
        if (shown.ok && latestIsNone) view?.setLeadLine?.('표시할 최신 Visual Brief가 아직 없습니다.');
        return shown;
      }
    }
    const fallbackMd = [
      '# EG-Desk Visual Brief 연결 가이드',
      '',
      'Antigravity / Claude Code -> MCP / CLI -> EG-Desk Visual Brief',
      '',
      '```bash',
      `EGDESK_BRIDGE_PORT=${safePort} node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent antigravity`,
      '```',
      '',
      '> [!TIP] 외부 에이전트가 브리프를 보내면 이 사이드 패널에 실시간으로 표시됩니다.',
    ].join('\n');
    return presentLocal(fallbackMd, { title: 'EG-Desk Visual Brief 연결 가이드', hostMode: targetHost });
  }

  function pinToSideDock(briefArg = null) {
    if (disposed || !enabled) return false;
    const target = briefArg || activeBrief;
    try {
      if (!target || !sideDockAvailable()) return false;
      if (spatialExpandedBriefId && (!target.id || spatialExpandedBriefId === target.id)) {
        collapseFromSpatialCanvas(spatialExpandedBriefId, { restoreSideDock: false });
      }
      if (hostMode === 'side-dock' && getSideDock?.()?.isPinned?.(VISUAL_BRIEF_TAB_ID)) {
        getSideDock()?.setTabHidden?.(VISUAL_BRIEF_TAB_ID, false);
        getSideDock()?.setStackItemCollapsed?.(VISUAL_BRIEF_TAB_ID, false, { persist: false });
        try { getSideDock()?.setCollapsed?.(false); } catch {}
        getSideDock()?.selectTab?.(VISUAL_BRIEF_TAB_ID);
        scheduleScrollCueSync();
        return true;
      }
    } catch { return false; }
    switchingHost = true;
    try {
      return mountInHost('side-dock', target);
    } finally {
      switchingHost = false;
    }
  }

  function unpinToCanvas(briefArg = null) {
    if (disposed || !enabled) return false;
    const target = briefArg || activeBrief;
    if (!target) return false;
    switchingHost = true;
    try {
      return mountInHost('canvas', target);
    } finally {
      switchingHost = false;
    }
  }

  function presentInFocus(briefArg = null, { pressed = false } = {}) {
    if (disposed || !enabled) return false;
    const target = briefArg || activeBrief;
    if (!target || typeof onPresentFocus !== 'function') return false;
    if (!presenterActive) {
      presenterReturnMode = hostMode;
      presenterPressed = pressed;
    }
    presenterActive = true;
    try { view?.setPresenterMode?.(true, { silent: true }); } catch {}
    if (hostMode !== 'canvas' || !canvasCard || canvasCard.isConnected === false) {
      if (!unpinToCanvas(target)) {
        presenterActive = false;
        presenterReturnMode = null;
        try { view?.setPresenterMode?.(false, { silent: true }); } catch {}
        return false;
      }
    }
    if (!canvasCard) {
      presenterActive = false;
      presenterReturnMode = null;
      return false;
    }
    try {
      onPresentFocus(canvasCard, target, { pressed });
      return true;
    } catch {
      presenterActive = false;
      presenterReturnMode = null;
      try { view?.setPresenterMode?.(false, { silent: true }); } catch {}
      return false;
    }
  }

  function exitPresentFocus({ fromFocusExit = false } = {}) {
    if (!presenterActive) return false;
    const returnMode = presenterReturnMode;
    const cardRef = canvasCard;
    const briefRef = activeBrief;
    presenterActive = false;
    presenterReturnMode = null;
    try { view?.setPresenterMode?.(false, { silent: true }); } catch {}
    if (!fromFocusExit && typeof onExitPresentFocus === 'function') {
      try { onExitPresentFocus(cardRef, briefRef); } catch {}
    }
    if (returnMode === 'side-dock' && briefRef && sideDockAvailable()) {
      pinToSideDock(briefRef);
    }
    if (presenterPressed) {
      presenterPressed = false;
      // Words being written elsewhere keep the keys.
      const at = doc?.activeElement;
      if (!at?.matches?.('input, textarea, [contenteditable], browser, iframe') || view?.element?.contains?.(at)) {
        const button = view?.element?.querySelector?.('[data-testid="vbrief-present-focus"]');
        try {
          button?.focus?.({ preventScroll: true });
          // The brief stays where it was read to; only someone on the keys has to see where they are.
          if (button?.matches?.(':focus-visible')) button.scrollIntoView?.({ block: 'center' });
        } catch {}
      }
    }
    return true;
  }

  function saveAsMemo(briefArg = null, markdownArg = null) {
    if (disposed || !enabled) return false;
    const target = briefArg || activeBrief;
    if (!target || typeof onSaveAsMemo !== 'function') return false;
    const markdown = typeof markdownArg === 'string' && markdownArg.trim()
      ? markdownArg
      : briefToMarkdown(target);
    if (!markdown) return false;
    try {
      const res = onSaveAsMemo(markdown, target);
      return res !== false;
    } catch {
      return false;
    }
  }

  function askAboutBrief(briefArg = null, promptArg = null) {
    if (disposed || !enabled) return false;
    const target = briefArg || activeBrief;
    if (!target || typeof onAskAboutBrief !== 'function') return false;
    const hasCollaborativeContext = Boolean(
      (Array.isArray(target.userNotes) && target.userNotes.length > 0)
      || (Array.isArray(target.blocks) && target.blocks.some(b =>
        (b?.type === 'checklist' && b.variant !== 'matrix' && Array.isArray(b.items) && b.items.length > 0)
        || (b?.type === 'callout' && isUserNoteBlockId(b.id) && typeof b.body === 'string' && b.body.trim() && b.body.trim() !== '새 메모')
      ))
    );
    const defaultPrompt = hasCollaborativeContext
      ? buildSpatialBriefChatPrompt(target)
      : `[브리프: ${target.title || VISUAL_BRIEF_HOST_TEXT.cardTitle}] 이 내용에 대해 설명하거나 다음 단계를 제안해 주세요.\n`;
    const prompt = typeof promptArg === 'string' && promptArg.trim() ? promptArg : defaultPrompt;
    try {
      const res = onAskAboutBrief(target, prompt);
      return res !== false;
    } catch {
      return false;
    }
  }

  function triggerAction(action, ctx = null) {
    if (disposed || !enabled || !action || typeof action !== 'object') return false;
    const type = String(action.type || action.kind || '').trim().toLowerCase();
    const brief = ctx?.brief || activeBrief;
    if (type === 'approval-decision') {
      void handleApprovalDecision({
        briefId: brief?.id || activeBrief?.id || null,
        blockId: action.blockId || null,
        requestId: action.requestId || null,
        decision: action.decision || action.status || null,
      });
      return true;
    }
    if (type === 'open-url') {
      const url = typeof action.url === 'string' ? action.url.trim() : '';
      if (!isSafeBriefExternalUrl(url)) return false;
      if (typeof onOpenUrl === 'function') {
        try { return onOpenUrl(url, { action, brief }) !== false; } catch { return false; }
      }
      return false;
    }
    if (type === 'open-file') {
      const filePath = typeof action.path === 'string' ? action.path.trim() : (typeof action.filePath === 'string' ? action.filePath.trim() : '');
      if (!filePath || filePath.length > 1024 || UNSAFE_PATH_CHARS_RE.test(filePath) || PATH_TRAVERSAL_RE.test(filePath)) return false;
      if (typeof onOpenFile === 'function') {
        try { return onOpenFile(filePath, { line: action.line, action, brief }) !== false; } catch { return false; }
      }
      return false;
    }
    if (type === 'spotlight-card' || type === 'spotlight') {
      const target = action.target || action.cardRef || (action.cardId || action.titleMatch || action.cardType || action.urlMatch || action.canvasRect ? action : null);
      const meta = action.callout ? { callout: action.callout, ...(ctx || {}) } : ctx;
      return target ? handleSpotlight(target, meta) : false;
    }
    if (type === 'ask-chat' || type === 'ask-brief') {
      const prompt = typeof action.prompt === 'string' ? action.prompt : (typeof action.text === 'string' ? action.text : null);
      return askAboutBrief(brief, prompt);
    }
    if (type === 'focus-split') {
      const primaryRef = action.primary || action.left || null;
      const secondaryRef = action.secondary || action.right || null;
      if (!primaryRef || !secondaryRef || typeof primaryRef !== 'object' || typeof secondaryRef !== 'object') {
        try { notify?.(VISUAL_BRIEF_HOST_TEXT.focusSplitMissing); } catch {}
        return false;
      }
      const rawCards = listCanvasCards?.() || [];
      const descriptors = collectBriefCardDescriptors(rawCards, { getGeometry: getCardGeometry });
      const primaryMatch = resolveExactOrMatch(primaryRef, descriptors);
      const remaining = primaryMatch?.element
        ? descriptors.filter(d => d.element !== primaryMatch.element)
        : descriptors;
      const secondaryMatch = resolveExactOrMatch(secondaryRef, remaining);
      if (!primaryMatch?.element || !secondaryMatch?.element || primaryMatch.element === secondaryMatch.element) {
        try { notify?.(VISUAL_BRIEF_HOST_TEXT.focusSplitMissing); } catch {}
        return false;
      }
      if (typeof onFocusSplit === 'function') {
        try {
          return onFocusSplit(primaryMatch.element, secondaryMatch.element, { ratio: action.ratio, action, brief }) !== false;
        } catch {
          return false;
        }
      }
      return false;
    }
    if (typeof onAction === 'function') {
      try { return onAction(action, { brief, ...(ctx || {}) }) !== false; } catch { return false; }
    }
    return false;
  }

  async function handleChecklistChange(arg0, arg1, arg2, arg3) {
    if (disposed || !enabled) return false;
    let briefId = activeBrief?.id || null;
    let blockId = null;
    let itemIndex = -1;
    let itemId = null;
    let status = null;

    if (arg0 && typeof arg0 === 'object') {
      briefId = arg0.briefId || briefId;
      blockId = arg0.blockId || null;
      itemIndex = Number.isInteger(arg0.itemIndex) ? arg0.itemIndex : -1;
      itemId = arg0.itemId || null;
      status = arg0.status || null;
    } else {
      briefId = typeof arg0 === 'string' && arg0 ? arg0 : briefId;
      blockId = typeof arg1 === 'string' ? arg1 : null;
      if (typeof arg2 === 'number') itemIndex = Number.isInteger(arg2) ? arg2 : -1;
      else if (typeof arg2 === 'string') itemId = arg2;
      status = typeof arg3 === 'string' ? arg3 : null;
    }
    if (!briefId || !blockId || !status) return false;
    if (itemIndex < 0 && !itemId) return false;

    let targetItem = null;
    let itemState = null;
    let reqSeq = 0;
    const cached = briefCache.get(briefId) || (activeBrief?.id === briefId ? activeBrief : null);
    if (cached && Array.isArray(cached.blocks)) {
      const block = cached.blocks.find(b => b && b.id === blockId && b.type === 'checklist');
      if (!block || !Array.isArray(block.items)) return false;
      const item = itemIndex >= 0
        ? block.items[itemIndex]
        : (itemId ? block.items.find(it => it && it.id === itemId) : null);
      if (!item) return false;
      if (item && itemId && item.id && item.id !== itemId) return false;
      targetItem = item;
      itemState = checklistSyncState.get(item);
      if (!itemState) {
        itemState = { confirmedStatus: item.status, confirmedSeq: 0, latestSeq: 0, inFlight: new Set() };
        checklistSyncState.set(item, itemState);
      }
      reqSeq = ++itemState.latestSeq;
      if (typeof fetchJson === 'function') {
        itemState.inFlight.add(reqSeq);
      } else {
        itemState.confirmedStatus = status;
        itemState.confirmedSeq = reqSeq;
      }
      item.status = status;
      if (!itemId && item.id) itemId = item.id;
    }

    if (typeof onChecklistChange === 'function') {
      try { onChecklistChange({ briefId, blockId, itemIndex, itemId, status }); } catch {}
    }

    if (typeof fetchJson === 'function') {
      const resyncIfNoNewerInFlight = () => {
        if (!targetItem || !itemState) return;
        for (const seq of itemState.inFlight) {
          if (seq > reqSeq) return;
        }
        if (targetItem.status !== itemState.confirmedStatus) {
          targetItem.status = itemState.confirmedStatus;
          if (typeof onChecklistChange === 'function') {
            try { onChecklistChange({ briefId, blockId, itemIndex, itemId, status: itemState.confirmedStatus }); } catch {}
          }
        }
      };
      try {
        const res = await fetchJson(`/v1/brief/${encodeURIComponent(briefId)}/checklist`, {
          method: 'POST',
          body: {
            blockId,
            ...(itemIndex >= 0 ? { itemIndex } : {}),
            ...(itemId ? { itemId } : {}),
            status,
          },
        });
        if (!res || res.ok === false) {
          itemState?.inFlight?.delete(reqSeq);
          resyncIfNoNewerInFlight();
          return false;
        }
        itemState?.inFlight?.delete(reqSeq);
        if (itemState && reqSeq >= itemState.confirmedSeq) {
          itemState.confirmedStatus = status;
          itemState.confirmedSeq = reqSeq;
        }
        resyncIfNoNewerInFlight();
      } catch {
        itemState?.inFlight?.delete(reqSeq);
        resyncIfNoNewerInFlight();
        return false;
      }
    }
    return true;
  }

  function hasReceipt(brief) {
    return Array.isArray(brief?.blocks) && brief.blocks.some(b => b?.type === 'approval-receipt');
  }

  function syncLifetime(brief) {
    if (!syncLifetimes.has(brief)) syncLifetimes.set(brief, {});
    return syncLifetimes.get(brief);
  }

  function carrySyncLifetime(previous, next) {
    const lifetime = syncLifetimes.get(previous);
    if (lifetime) syncLifetimes.set(next, lifetime);
  }

  function carryApprovalVersion(previous, normalized) {
    carrySyncLifetime(previous, normalized);
    const version = approvalVersions.get(previous);
    if (version) approvalVersions.set(normalized, version);
  }

  const receiptKey = block => JSON.stringify([block.id, block.requestId]);
  const receipts = brief => Array.isArray(brief?.blocks)
    ? brief.blocks.filter(block => block?.type === 'approval-receipt') : [];

  // A public decision identifies one receipt within a complete snapshot. Older
  // callers supply just the snapshot; neither form can introduce a new target.
  function matchingReceipt(current, message, target = null) {
    if (!current || message.brief?.id !== current.id ||
        ('id' in message && message.id !== current.id)) return false;
    const before = receipts(current), after = receipts(message.brief);
    if (!before.length || !after.length) return false;
    const keys = new Set(before.map(receiptKey));
    const complete = before.length === after.length && after.every(block => keys.delete(receiptKey(block)));
    const receipt = after.find(block => (!target || receiptKey(block) === receiptKey(target)) &&
      (block.status === 'cancelled' || block.status === 'approved') &&
      (!('blockId' in message) || message.blockId === block.id) &&
      (!('requestId' in message) || message.requestId === (block.requestId || null)) &&
      (!('status' in message) || message.status === block.status) &&
      (!('decidedAt' in message) || message.decidedAt === block.decidedAt ||
        (message.alreadySettled && !block.decidedAt && message.decidedAt === message.brief.updatedAt)));
    if (!receipt) return false;
    if (complete) return { receipt, complete };

    // A missing general update may have changed other receipts. Only a fully
    // identified decision can cross this gap; never copy the other blocks.
    if (!Number.isSafeInteger(message.seq) || message.seq <= 0 ||
        !Number.isSafeInteger(message.decidedAt) || message.decidedAt <= 0 ||
        message.decidedAt !== receipt.decidedAt || message.status !== receipt.status ||
        (target && target.status !== message.status) ||
        !message.blockId || !message.requestId || !before.some(b => receiptKey(b) === receiptKey(receipt))) return false;
    for (const blocks of [before, after]) {
      if (blocks.filter(b => b.id === receipt.id || b.requestId === receipt.requestId).length !== 1) return false;
    }
    // A request moving to a different block is ambiguous, not a sibling change.
    if (after.some(b => before.some(old => b.requestId === old.requestId && b.id !== old.id))) return false;
    return { receipt, complete };
  }

  function approvalSeq(version, receipt) {
    const decision = receipt && version?.decisions?.get(receiptKey(receipt));
    return Math.max(version?.seq ?? -1, decision?.seq ?? -1);
  }

  function mergeDecisions(brief, decisions) {
    if (!Array.isArray(brief.blocks)) return brief;
    return { ...brief, blocks: brief.blocks.map(block => {
      const decision = block?.type === 'approval-receipt' && decisions.get(receiptKey(block));
      return decision ? { ...block, status: decision.status, decidedAt: decision.decidedAt } : block;
    }) };
  }

  function applyApprovalSnapshot(current, message, { receipt, complete }) {
    if (complete) return applyInPlaceBriefUpdate(message.brief, { seq: message.seq, approvalOnly: true });
    // Keep the document cursor unchanged so an earlier note or sibling update
    // can still arrive without rolling this decision back.
    const version = approvalVersions.get(current) || { seq: -1 };
    version.decisions ??= new Map();
    version.decisions.set(receiptKey(receipt), {
      seq: message.seq, status: receipt.status, decidedAt: receipt.decidedAt,
    });
    const next = mergeDecisions(current, version.decisions);
    approvalVersions.set(next, version);
    return applyInPlaceBriefUpdate(next, { approvalOnly: true });
  }

  async function handleApprovalDecision(payload = {}) {
    if (disposed || !enabled) return false;
    const briefId = payload?.briefId || activeBrief?.id || null;
    const blockId = typeof payload?.blockId === 'string' && payload.blockId.trim() ? payload.blockId.trim() : null;
    const requestId = typeof payload?.requestId === 'string' && payload.requestId.trim() ? payload.requestId.trim() : null;
    const rawDecision = payload?.decision ?? payload?.status;
    const decision = rawDecision === 'approve' ? 'approved'
      : rawDecision === 'cancel' ? 'cancelled'
      : rawDecision;
    if (!briefId || (!blockId && !requestId) || (decision !== 'approved' && decision !== 'cancelled')) {
      return false;
    }
    const approvalKey = `${briefId}::${blockId || requestId}`;
    const cached = briefCache.get(briefId) || (activeBrief?.id === briefId ? activeBrief : null);
    if (pendingApprovals.has(approvalKey)) {
      // The renderer optimistically changed the button before this duplicate was refused.
      if (cached && activeBrief === cached) applyInPlaceBriefUpdate(cached, { approvalOnly: true });
      return false;
    }
    let target = null;
    let prevStatus = undefined;
    let prevDecidedAt = undefined;
    let hadDecidedAt = false;
    if (cached && Array.isArray(cached.blocks)) {
      target = cached.blocks.find(b => b && b.type === 'approval-receipt' && (
        (blockId && b.id === blockId) || (requestId && b.requestId === requestId)
      )) || null;
      if (target) {
        if (target.status && target.status !== 'pending') {
          return false;
        }
        prevStatus = target.status;
        hadDecidedAt = Object.prototype.hasOwnProperty.call(target, 'decidedAt');
        prevDecidedAt = target.decidedAt;
        target.status = decision;
        target.decidedAt = Date.now();
      }
    }
    const version = approvalVersions.get(cached) || { seq: -1 };
    if (cached) approvalVersions.set(cached, version);
    const sentAtSeq = approvalSeq(version, target);
    const currentBrief = () => activeBrief?.id === briefId ? activeBrief : briefCache.get(briefId);
    const currentReceipt = brief => target && brief?.blocks?.find(b => b?.type === 'approval-receipt' &&
      b.id === target.id && b.requestId === target.requestId);
    const isCurrent = () => !disposed && approvalVersions.get(currentBrief()) === version &&
      (!target || currentReceipt(currentBrief()));
    const rollbackTarget = (authoritativeBrief = null) => {
      // An error cannot undo any server snapshot received since this request began.
      if (!isCurrent() || approvalSeq(version, target) !== sentAtSeq) return;
      const current = currentBrief();
      const receipt = currentReceipt(current);
      if (receipt) {
        receipt.status = prevStatus;
        if (hadDecidedAt) receipt.decidedAt = prevDecidedAt;
        else delete receipt.decidedAt;
      }
      if (authoritativeBrief && matchingReceipt(current, { brief: authoritativeBrief }, target)) {
        applyInPlaceBriefUpdate(authoritativeBrief, { approvalOnly: true });
      } else if (receipt) applyInPlaceBriefUpdate(current, { approvalOnly: true });
    };
    if (typeof fetchJson === 'function') {
      pendingApprovals.set(approvalKey, target && receiptKey(target));
      try {
        const res = await fetchJson(`/v1/brief/${encodeURIComponent(briefId)}/approval`, {
          method: 'POST',
          body: {
            ...(blockId ? { blockId } : {}),
            ...(requestId ? { requestId } : {}),
            decision,
          },
        });
        if (disposed) return false;
        if (!res || res.ok === false) {
          rollbackTarget(res?.brief || null);
          return false;
        }
        if (isCurrent() && res.brief) {
          const sequenced = Number.isSafeInteger(res.seq) && res.seq > 0;
          const latest = approvalSeq(version, target);
          if (sequenced && res.seq <= latest && latest !== sentAtSeq) return true;
          const match = matchingReceipt(currentBrief(), res, target);
          if (!match || (sequenced ? res.seq <= latest : 'seq' in res || latest !== sentAtSeq)) {
            rollbackTarget();
            return false;
          }
          applyApprovalSnapshot(currentBrief(), res, match);
        }
      } catch {
        rollbackTarget(null);
        return false;
      } finally {
        pendingApprovals.delete(approvalKey);
      }
    }
    return true;
  }

  function applyInPlaceBriefUpdate(nextBrief, { seq = null, autoEditNodeId = null, approvalOnly = false, noteOnly = false, passive = false } = {}) {
    if (!nextBrief || typeof nextBrief !== 'object') return false;
    const previous = approvalVersions.get(briefCache.get(nextBrief.id));
    if (Number.isSafeInteger(seq) && (previous || hasReceipt(nextBrief))) {
      if (previous && seq <= previous.seq) return false;
      const version = previous || {};
      version.seq = seq;
      if (version.decisions) {
        for (const [key, decision] of version.decisions) {
          if (decision.seq <= seq) version.decisions.delete(key);
        }
        if (version.decisions.size) nextBrief = mergeDecisions(nextBrief, version.decisions);
      }
      approvalVersions.set(nextBrief, version);
      dismissedApprovals.delete(nextBrief.id);
    }
    if (typeof seq === 'number' && seq > lastSyncedSeq) {
      lastSyncedSeq = seq;
    }
    if (nextBrief.id) {
      carrySyncLifetime(briefCache.get(nextBrief.id), nextBrief);
      setBriefCache(nextBrief.id, nextBrief);
      const summary = summarizeBrief(nextBrief);
      const entry = history.find(item => item?.id === nextBrief.id);
      history = entry ? history.map(item => item === entry ? summary : item) : upsertHistory(history, summary);
      // The menu owns a rendered copy. Keep the chosen document in front while
      // a background edit changes its history entry's label or tooltip.
      if (view && activeBrief && activeBrief.id !== nextBrief.id && entry?.title !== summary.title) {
        view.updateBrief(activeBrief, { history });
      }
    }
    const spatialExtra = {
      isUpdate: true,
      ...(passive ? { skipCamera: true, passive: true, fromBridge: true } : {}),
      ...(typeof autoEditNodeId === 'string' && autoEditNodeId ? { autoEditNodeId } : {}),
    };
    if (activeBrief && nextBrief.id === activeBrief.id) {
      if (view) {
        const prevStep = typeof view.getStepIndex === 'function' ? view.getStepIndex() : 0;
        const prevScrollTop = typeof view.element?.scrollTop === 'number' ? view.element.scrollTop : 0;
        const prevParentScrollTop = typeof view.element?.parentNode?.scrollTop === 'number' ? view.element.parentNode.scrollTop : 0;
        const res = view.updateBrief(nextBrief, { history });
        if (res?.ok && res.brief) {
          activeBrief = res.brief;
          carryApprovalVersion(nextBrief, res.brief);
          if (res.brief.id) setBriefCache(res.brief.id, res.brief);
          if (prevStep > 0 && Array.isArray(res.brief.steps) && res.brief.steps.length > 0 && typeof view.selectStep === 'function') {
            view.selectStep(Math.min(prevStep, res.brief.steps.length - 1), { fireSpotlight: false });
          }
          if (view.element && typeof view.element.scrollTop === 'number') view.element.scrollTop = prevScrollTop;
          if (view.element?.parentNode && typeof view.element.parentNode.scrollTop === 'number') {
            view.element.parentNode.scrollTop = prevParentScrollTop;
          }
          scheduleScrollCueSync();
          if (hostMode === 'side-dock') {
            const label = res.brief.title
              ? `${VISUAL_BRIEF_HOST_TEXT.tabLabel}: ${safeSliceText(res.brief.title, 18)}`
              : VISUAL_BRIEF_HOST_TEXT.tabLabel;
            getSideDock?.()?.refreshTabLabel?.(VISUAL_BRIEF_TAB_ID, label);
          } else if (canvasCard && canvasCard.isConnected !== false) {
            try { canvasCard._deskWindowShell?.setTitle?.(res.brief.title || VISUAL_BRIEF_HOST_TEXT.cardTitle); } catch {}
          }
          if (spatialExpandedBriefId && spatialExpandedBriefId === res.brief.id) {
            try { view?.setSpatialExpanded?.(true); } catch {}
            if (typeof onSpatialExpand === 'function') {
              try { onSpatialExpand(res.brief, getSpatialHostCtx(spatialExtra)); } catch {}
            }
          } else if (!approvalOnly && !noteOnly && res.brief.displayMode === 'spatial-canvas') {
            expandToSpatialCanvas(res.brief, spatialExtra);
          }
          return true;
        }
      } else {
        activeBrief = nextBrief;
        if (spatialExpandedBriefId && spatialExpandedBriefId === nextBrief.id && typeof onSpatialExpand === 'function') {
          try { onSpatialExpand(nextBrief, getSpatialHostCtx(spatialExtra)); } catch {}
        }
        return true;
      }
    }
    return false;
  }

  function resolveSpatialNoteTarget(briefIdArg, payloadArg) {
    if (disposed || !enabled) return { ok: false, reason: disposed ? 'disposed' : 'disabled' };
    const payload = (briefIdArg && typeof briefIdArg === 'object')
      ? briefIdArg
      : (payloadArg && typeof payloadArg === 'object' ? payloadArg : {});
    const briefId = typeof briefIdArg === 'string' && briefIdArg.trim()
      ? briefIdArg.trim()
      : (typeof payload.briefId === 'string' && payload.briefId.trim() ? payload.briefId.trim() : activeBrief?.id || null);
    if (!briefId) return { ok: false, reason: 'invalid-brief-id' };
    return { ok: true, briefId, payload };
  }

  // Register before callbacks can dismiss the brief. Keep the request pending until
  // the caller resumes and can commit the result without another await.
  function beginSpatialNoteAction(briefId) {
    const reqToken = { id: briefId, dismissed: false };
    pendingNoteActions.add(reqToken);
    return reqToken;
  }

  function noteActionInvalid(reqToken) {
    return disposed || !enabled || reqToken.dismissed;
  }

  function finishSpatialNoteAction(reqToken, remote) {
    pendingNoteActions.delete(reqToken);
    return noteActionInvalid(reqToken) ? { ok: false, reason: 'brief-not-found' } : remote;
  }

  async function postSpatialNoteAction(reqToken, body, { getUpdateOpts } = {}) {
    const briefId = reqToken.id;
    try {
      if (noteActionInvalid(reqToken) || typeof fetchJson !== 'function') return null;
      const res = await fetchJson(`/v1/brief/${encodeURIComponent(briefId)}/note`, {
        method: 'POST',
        body,
      });
      if (noteActionInvalid(reqToken)) return null;
      if (res?.ok && res.brief) {
        const extraOpts = typeof getUpdateOpts === 'function' ? getUpdateOpts(res) : null;
        applyInPlaceBriefUpdate(res.brief, { seq: res.seq, noteOnly: true, ...(extraOpts || {}) });
        const finalBrief = activeBrief?.id === briefId ? activeBrief : res.brief;
        return { ok: true, res, brief: finalBrief };
      }
      return res ? { ok: false, res } : null;
    } catch {
      return null;
    }
  }

  function commitLocalBriefCandidate(briefId, buildCandidate) {
    const existing = briefCache.get(briefId) || (activeBrief?.id === briefId ? activeBrief : null);
    if (!existing) return { ok: false, reason: 'brief-not-found' };
    const ts = Math.max(Date.now(), (existing.updatedAt || existing.createdAt || 0) + 1);
    const built = buildCandidate(existing, ts);
    if (built?.error) return built.error;
    const { candidate, updateOpts } = built;
    const checked = validateVisualBrief(candidate, { now: ts, assignId: false });
    const nextBrief = checked?.ok ? { ...checked.brief, createdAt: existing.createdAt, updatedAt: ts } : candidate;
    applyInPlaceBriefUpdate(nextBrief, updateOpts);
    return { ok: true, brief: activeBrief?.id === briefId ? activeBrief : nextBrief };
  }

  async function saveSpatialNodeNote(briefIdArg = null, payloadArg = null) {
    const target = resolveSpatialNoteTarget(briefIdArg, payloadArg);
    if (!target.ok) return target;
    const { briefId, payload } = target;

    const nodeId = typeof payload.nodeId === 'string' && payload.nodeId.trim() ? payload.nodeId.trim() : null;
    const blockId = typeof payload.blockId === 'string' && payload.blockId.trim() ? payload.blockId.trim() : null;
    const blockIndex = Number.isInteger(payload.blockIndex) && payload.blockIndex >= 0 ? payload.blockIndex : null;
    if (!nodeId && blockIndex === null) return { ok: false, reason: 'invalid-note-target' };
    const cleanText = sanitizeBriefUserNoteText(typeof payload.text === 'string' ? payload.text : '');

    const reqToken = beginSpatialNoteAction(briefId);
    if (typeof onSpatialNodeNoteSave === 'function') {
      try {
        onSpatialNodeNoteSave({ briefId, nodeId, blockIndex, blockId, text: cleanText });
      } catch {}
    }

    const remote = finishSpatialNoteAction(reqToken, await postSpatialNoteAction(reqToken, {
      action: 'upsert-note',
      ...(nodeId ? { nodeId } : {}),
      ...(blockIndex !== null ? { blockIndex } : {}),
      ...(blockId ? { blockId } : {}),
      text: cleanText,
    }));
    if (remote?.reason === 'brief-not-found') return remote;
    const outcome = remote?.ok
      ? { ok: true, persisted: true, brief: remote.brief }
      : commitLocalBriefCandidate(briefId, (existing, ts) => {
          const list = Array.isArray(existing.userNotes) ? existing.userNotes.map(n => ({ ...n })) : [];
          const nextBlocks = Array.isArray(existing.blocks)
            ? existing.blocks.map(b => (b && typeof b === 'object' ? { ...b } : b))
            : [];
          let targetBlock = blockId ? nextBlocks.find(b => b && b.id === blockId) || null : null;
          if (!targetBlock && nodeId) targetBlock = nextBlocks.find(b => b && b.id && nodeId === `sb-${existing.id}-${b.id}`) || null;
          if (!targetBlock && blockIndex !== null && nextBlocks[blockIndex]) targetBlock = nextBlocks[blockIndex];
          const isUserNoteCardTarget = Boolean(targetBlock && targetBlock.type === 'callout' && isUserNoteBlockId(targetBlock.id));

          const blockIdCompat = n => !n.blockId || !blockId || n.blockId === blockId;
          let matchIdx = -1;
          if (nodeId) {
            matchIdx = list.findIndex(n => n.nodeId === nodeId);
            if (matchIdx < 0 && blockIndex !== null) {
              matchIdx = list.findIndex(n => !n.nodeId && n.blockIndex === blockIndex && blockIdCompat(n));
            }
          } else if (blockIndex !== null) {
            matchIdx = list.findIndex(n => !n.nodeId && n.blockIndex === blockIndex && blockIdCompat(n));
            if (matchIdx < 0 && blockId) matchIdx = list.findIndex(n => n.blockIndex === blockIndex && n.blockId === blockId);
          }

          if (!cleanText) {
            if (matchIdx >= 0) {
              list.splice(matchIdx, 1);
              if (isUserNoteCardTarget) targetBlock.body = '새 메모';
            }
          } else {
            const resolvedBlockId = blockId || (isUserNoteCardTarget ? targetBlock.id : null);
            const nextEntry = {
              ...(nodeId ? { nodeId } : {}),
              ...(blockIndex !== null ? { blockIndex } : {}),
              ...(resolvedBlockId ? { blockId: resolvedBlockId } : {}),
              text: cleanText,
              updatedAt: ts,
            };
            if (matchIdx >= 0) list[matchIdx] = nextEntry;
            else list.push(nextEntry);
            if (isUserNoteCardTarget) targetBlock.body = cleanText;
          }

          const normalizedNotes = normalizeBriefUserNotes(list, { now: ts });
          const candidate = { ...existing, blocks: nextBlocks, updatedAt: ts, ...(normalizedNotes.length ? { userNotes: normalizedNotes } : {}) };
          if (!normalizedNotes.length) delete candidate.userNotes;
          return { candidate };
        });
    if (!outcome.ok) return outcome;
    const notes = Array.isArray(outcome.brief?.userNotes) ? outcome.brief.userNotes : [];
    return { ok: true, persisted: Boolean(outcome.persisted), brief: outcome.brief, userNotes: notes, userNotesCount: notes.length };
  }

  async function addSpatialUserNoteCard(briefIdArg = null, payloadArg = null) {
    const target = resolveSpatialNoteTarget(briefIdArg, payloadArg);
    if (!target.ok) return target;
    const { briefId, payload } = target;

    const cleanTitle = sanitizeBriefUserNoteText(typeof payload.title === 'string' ? payload.title : '', 120)
      .replace(/\n+/g, ' ')
      .trim() || '내 메모';
    const cleanBody = sanitizeBriefUserNoteText(typeof payload.body === 'string' ? payload.body : '', 600) || '새 메모';
    const requestedBlockId = typeof payload.blockId === 'string' && payload.blockId.trim() ? payload.blockId.trim() : null;

    const reqToken = beginSpatialNoteAction(briefId);
    if (typeof onSpatialAddUserNote === 'function') {
      try {
        onSpatialAddUserNote({ briefId, blockId: requestedBlockId, title: cleanTitle, body: cleanBody });
      } catch {}
    }

    let remoteAddedNodeId = null;
    const remote = finishSpatialNoteAction(reqToken, await postSpatialNoteAction(
      reqToken,
      { action: 'add-card', ...(requestedBlockId ? { blockId: requestedBlockId } : {}), title: cleanTitle, body: cleanBody },
      {
        getUpdateOpts: (res) => {
          const addedBlock = res.block || res.brief?.blocks?.[res.brief.blocks.length - 1] || null;
          remoteAddedNodeId = res.nodeId || (addedBlock?.id ? `sb-${briefId}-${addedBlock.id}` : null);
          return { autoEditNodeId: remoteAddedNodeId };
        },
      },
    ));
    if (remote?.reason === 'brief-not-found') return remote;
    if (remote?.ok) {
      return {
        ok: true, persisted: true, brief: remote.brief,
        block: remote.res.block || remote.brief?.blocks?.[remote.brief.blocks.length - 1] || null,
        blockIndex: Number.isInteger(remote.res.blockIndex) ? remote.res.blockIndex : (remote.brief?.blocks?.length ? remote.brief.blocks.length - 1 : 0),
        nodeId: remoteAddedNodeId,
      };
    }

    // Local state fallback when bridge is offline or unavailable
    const local = commitLocalBriefCandidate(briefId, (existing, ts) => {
      const currentBlocks = Array.isArray(existing.blocks) ? existing.blocks : [];
      if (currentBlocks.length >= (VISUAL_BRIEF_LIMITS?.maxBlocks || 24)) {
        return { error: { ok: false, reason: 'max-blocks-reached' } };
      }
      const usedIds = new Set(currentBlocks.map(b => b?.id).filter(Boolean));
      let chosenBlockId = requestedBlockId && !usedIds.has(requestedBlockId) ? requestedBlockId : '';
      if (!chosenBlockId) {
        let counter = 1;
        while (usedIds.has(`user-note-${counter}`)) counter += 1;
        chosenBlockId = `user-note-${counter}`;
      }
      const newBlock = { id: chosenBlockId, type: 'callout', tone: 'tip', title: cleanTitle, body: cleanBody };
      return {
        candidate: { ...existing, blocks: [...currentBlocks, newBlock], updatedAt: ts },
        updateOpts: { autoEditNodeId: `sb-${briefId}-${chosenBlockId}` },
      };
    });
    if (!local.ok) return local;
    const blockIndex = local.brief.blocks.length - 1;
    const addedBlock = local.brief.blocks[blockIndex];
    return { ok: true, persisted: false, brief: local.brief, block: addedBlock, blockIndex, nodeId: `sb-${briefId}-${addedBlock.id}` };
  }

  async function removeSpatialUserNoteCard(briefIdArg = null, blockIdArg = null) {
    const target = resolveSpatialNoteTarget(briefIdArg, blockIdArg);
    if (!target.ok) return target;
    const { briefId, payload } = target;

    const rawBlockId = typeof blockIdArg === 'string'
      ? blockIdArg
      : (typeof payload.blockId === 'string' ? payload.blockId : '');
    const cleanBlockId = rawBlockId.trim();
    if (!cleanBlockId) return { ok: false, reason: 'invalid-block-id' };
    if (!isUserNoteBlockId(cleanBlockId)) {
      return {
        ok: false,
        code: 'PROTECTED_BLOCK',
        reason: 'protected-block',
        error: 'Only user-added user-note-* cards can be removed',
      };
    }

    const reqToken = beginSpatialNoteAction(briefId);
    if (typeof onSpatialRemoveUserNoteCard === 'function') {
      try {
        onSpatialRemoveUserNoteCard({ briefId, blockId: cleanBlockId });
      } catch {}
    }

    const remote = finishSpatialNoteAction(reqToken, await postSpatialNoteAction(reqToken, { action: 'remove-card', blockId: cleanBlockId }));
    if (remote?.reason === 'brief-not-found') return remote;
    if (remote?.ok) {
      return {
        ok: true, persisted: true, brief: remote.brief,
        removedBlockId: remote.res.removedBlockId || cleanBlockId,
        removedNodeId: remote.res.removedNodeId || `sb-${briefId}-${cleanBlockId}`,
      };
    }
    if (remote?.res && remote.res.ok === false && remote.res.code === 'PROTECTED_BLOCK') {
      return { ok: false, persisted: false, code: remote.res.code, error: remote.res.error };
    }

    // Local state fallback when bridge is offline or unavailable
    const removedNodeId = `sb-${briefId}-${cleanBlockId}`;
    const local = commitLocalBriefCandidate(briefId, (existing, ts) => {
      const currentBlocks = Array.isArray(existing.blocks) ? existing.blocks : [];
      const targetIdx = currentBlocks.findIndex(b => b?.id === cleanBlockId);
      if (targetIdx < 0) return { error: { ok: false, reason: 'block-not-found' } };
      const remainingBlocks = currentBlocks.filter((_, idx) => idx !== targetIdx);
      if (remainingBlocks.length === 0) return { error: { ok: false, reason: 'cannot-remove-last-block' } };

      const candidate = { ...existing, blocks: remainingBlocks, updatedAt: ts };
      if (Array.isArray(existing.userNotes) && existing.userNotes.length > 0) {
        const kept = [];
        for (const note of existing.userNotes) {
          if (note.nodeId === removedNodeId || note.blockId === cleanBlockId || (!note.nodeId && !note.blockId && note.blockIndex === targetIdx)) continue;
          const copy = { ...note };
          if (Number.isInteger(copy.blockIndex) && copy.blockIndex > targetIdx) copy.blockIndex -= 1;
          kept.push(copy);
        }
        const normalizedNotes = normalizeBriefUserNotes(kept, { now: ts });
        if (normalizedNotes.length > 0) candidate.userNotes = normalizedNotes;
        else delete candidate.userNotes;
      }
      return { candidate };
    });
    if (!local.ok) return local;
    return { ok: true, persisted: false, brief: local.brief, removedBlockId: cleanBlockId, removedNodeId };
  }

  async function selectBrief(id) {
    if (disposed || !enabled || !id) return false;
    const reqSeq = ++selectRequestSeq;
    if (briefCache.has(id)) {
      const shown = present(briefCache.get(id), { hostMode });
      if (shown.ok) {
        selection.history = true;
        selection.chosenAt = Date.now();
        selection.afterSeq = Math.max(lastSyncedSeq, lastPresentedSeq);
      }
      return shown.ok;
    }
    if (typeof fetchJson !== 'function') return false;
    const choiceAtStart = selection;
    const dismissedAtStart = dismissedApprovals.get(id);
    const reqToken = { id, seq: reqSeq, dismissed: false };
    pendingSelects.add(reqToken);
    try {
      const res = await fetchJson(`/v1/brief/${encodeURIComponent(id)}`, { method: 'GET' });
      if (disposed || !enabled || reqToken.dismissed || reqSeq !== selectRequestSeq || selection !== choiceAtStart) {
        return false;
      }
      if (dismissedApprovals.get(id) !== dismissedAtStart) return false;
      if (res?.ok && res.brief) {
        const resSeq = Number.isSafeInteger(res.seq) ? res.seq : null;
        if (dismissedAtStart && resSeq !== null && resSeq <= dismissedAtStart.seq) {
          return false;
        }
        const liveCached = briefCache.get(id);
        let targetBrief = res.brief;
        let useLiveCache = false;
        if (liveCached) {
          const liveSeq = approvalVersions.get(liveCached)?.seq ?? -1;
          const liveUpdated = Number.isFinite(liveCached.updatedAt) ? liveCached.updatedAt : 0;
          const resUpdated = Number.isFinite(res.brief.updatedAt) ? res.brief.updatedAt : 0;
          if ((resSeq !== null && liveSeq >= resSeq) || (resSeq === null && liveUpdated >= resUpdated) || liveUpdated > resUpdated) {
            targetBrief = liveCached;
            useLiveCache = true;
          }
        }
        const shown = present(targetBrief, { hostMode });
        if (shown.ok) {
          selection.history = true;
          selection.chosenAt = Date.now();
          selection.afterSeq = Math.max(lastSyncedSeq, lastPresentedSeq, resSeq ?? -1);
          if (!useLiveCache && resSeq !== null) {
            trackBridgePresentation(shown, resSeq);
            if (resSeq > lastSyncedSeq) lastSyncedSeq = resSeq;
          }
        }
        return shown.ok;
      }
    } catch {} finally {
      pendingSelects.delete(reqToken);
    }
    return false;
  }

  function detachAllHostsAndClear() {
    switchingHost = true;
    try {
      detachSideDockTab({ silent: true });
      detachCanvasCard({ silent: true });
    } finally {
      switchingHost = false;
    }
    clearActivePresentation();
  }

  async function dismiss(id = null, { remote = true } = {}) {
    const targetId = id || activeBrief?.id;
    if (!targetId) return false;
    const cached = briefCache.get(targetId);
    if (awaitingUpdate?.id === targetId) awaitingUpdate = null;
    pendingPresentations.delete(cached);
    const closed = dismissedApprovals.get(targetId);
    if (closed) delete closed.reissued;
    if (hasReceipt(cached)) {
      dismissedApprovals.set(targetId, {
        seq: approvalVersions.get(cached)?.seq ?? -1, createdAt: cached.createdAt,
        keys: new Set(receipts(cached).map(receiptKey)),
      });
    }
    // A remote dismissal can arrive before the first GET creates a cache entry.
    // Only already pending reads expire; null cannot match a live or absent token.
    for (const pending of pendingSyncs) pending.set(targetId, null);
    for (const req of pendingSelects) {
      if (req.id === targetId) req.dismissed = true;
    }
    for (const req of pendingNoteActions) {
      if (req.id === targetId) req.dismissed = true;
    }
    briefCache.delete(targetId);
    history = history.filter(item => item.id !== targetId);

    if (activeBrief?.id === targetId) {
      detachAllHostsAndClear();
    } else if (view && activeBrief) {
      view.updateBrief(activeBrief, { history });
    }

    if (remote && typeof fetchJson === 'function') {
      const closing = { id: targetId };
      if (dismissedApprovals.has(targetId)) pendingDismissals.add(closing);
      try {
        // Firefox overlay MUST use POST /v1/brief/:id/dismiss (never DELETE) to preserve pinned CORS OPTIONS.
        await fetchJson(`/v1/brief/${encodeURIComponent(targetId)}/dismiss`, {
          method: 'POST',
          body: {},
        });
      } catch {} finally {
        pendingDismissals.delete(closing);
      }
    }
    return true;
  }

  function trackBridgePresentation(shown, seq) {
    if (!shown?.ok || !hasReceipt(shown.brief) || !Number.isSafeInteger(seq)) return;
    const { brief } = shown;
    approvalVersions.set(brief, { seq });
    dismissedApprovals.delete(brief.id);
    if (!pendingSyncs.size) return;
    // Either GET or brief.presented can establish the first presentation. Never
    // rebind a request that already observed a presentation or a dismissal.
    const lifetime = syncLifetime(brief);
    for (const pending of pendingSyncs) {
      if (!pending.has(brief.id)) pending.set(brief.id, lifetime);
    }
  }

  function isInteractionStamp(brief) {
    const stamp = brief.updatedAt;
    if (!Number.isSafeInteger(stamp)) return false;
    return receipts(brief).some(block => block.decidedAt === stamp) ||
      (Array.isArray(brief.userNotes) && brief.userNotes.some(note => note?.updatedAt === stamp));
  }

  function sameReceiptContent(earlier, later, matchPreview, allowEdit = false) {
    if (!hasReceipt(earlier) || !hasReceipt(later) || earlier.id !== later.id || (!allowEdit && earlier.title !== later.title)) return false;
    if (earlier.createdAt && later.createdAt && earlier.createdAt !== later.createdAt) return false;
    const keys = new Map(receipts(later).map(block => [receiptKey(block), block.previewLines]));
    for (const block of receipts(earlier)) {
      const key = receiptKey(block), lines = keys.get(key);
      if (!keys.delete(key)) return false;
      if (matchPreview && lines !== block.previewLines && (!Array.isArray(lines) || !Array.isArray(block.previewLines) ||
          lines.length !== block.previewLines.length || lines.some((line, i) => line !== block.previewLines[i]))) return false;
    }
    return !keys.size;
  }

  function sameReceiptPresentation(earlier, later, matchPreview = false) {
    if (!sameReceiptContent(earlier, later, matchPreview)) return false;
    // A reissue can reuse both the id and request keys. Only follow a changed
    // timestamp when the snapshot itself accounts for the note or decision.
    const stamp = later.updatedAt;
    if (!stamp || !earlier.updatedAt || stamp === earlier.updatedAt) return true;
    return stamp > earlier.updatedAt && isInteractionStamp(later);
  }

  function confirmedReceipts(brief, summary) {
    // A cold read has no earlier local receipt to compare. Require the server's
    // receipt index and the displayed snapshot to agree before retaining it.
    const blocks = receipts(brief);
    if (!Array.isArray(summary?.receipts) || summary.receipts.length !== blocks.length) return false;
    const keys = new Map(blocks.map(block => [receiptKey(block), block]));
    return summary.receipts.every(item => {
      const key = receiptKey({ id: item?.blockId, requestId: item?.requestId });
      const block = keys.get(key);
      return block && keys.delete(key) && block.status === item.status &&
        (block.decidedAt ?? null) === (item.decidedAt ?? null);
    });
  }

  function followsLocal(brief, seq, watermark = seq) {
    // Present assigns the publication stamp to an embedded, undated note too.
    // Trust the presentation itself, not a newer GET's interaction timestamp.
    const published = !isInteractionStamp(brief) || (seq === watermark &&
      !receipts(brief).some(block => block.decidedAt === brief.updatedAt));
    const stamp = Number.isSafeInteger(brief.updatedAt) && published ? brief.updatedAt : brief.createdAt;
    return seq > selection.after && Number.isSafeInteger(selection.createdAt) &&
      Number.isSafeInteger(stamp) && stamp > selection.createdAt;
  }

  function possibleEdit(earlier, later, allowPreview = false) {
    return later.updatedAt > earlier.updatedAt && sameReceiptContent(earlier, later, !allowPreview, true);
  }

  function confirmsChecklist(event, brief) {
    if (event.type !== 'brief.checklist.updated' || !event.blockId || !event.status) return false;
    const block = brief.blocks.find(item => item.id === event.blockId && item.type === 'checklist');
    const items = block?.items;
    if (!Array.isArray(items)) return false;
    if (event.itemIndex == null && !event.itemId) return false;
    const index = event.itemIndex ?? items.findIndex(item => item.id === event.itemId);
    const target = Number.isInteger(index) && items[index];
    return target && target.status === event.status && (event.itemId == null || target.id === event.itemId);
  }

  function sameChecklist(block, other) {
    if (other?.type !== 'checklist') return false;
    if (block.variant === 'matrix' || other.variant === 'matrix') {
      return block.variant === 'matrix' && other.variant === 'matrix' &&
        Array.isArray(block.columns) && Array.isArray(other.columns) &&
        block.columns.length === other.columns.length &&
        block.columns.every((col, i) => col === other.columns[i]) &&
        Array.isArray(block.rows) && Array.isArray(other.rows) &&
        block.rows.length === other.rows.length &&
        block.rows.every((row, i) => {
          const next = other.rows[i];
          return next && row.label === next.label && Boolean(row.recommended) === Boolean(next.recommended) &&
            Array.isArray(row.cells) && Array.isArray(next.cells) &&
            row.cells.length === next.cells.length &&
            row.cells.every((cell, j) => cell?.text === next.cells[j]?.text && cell?.tone === next.cells[j]?.tone);
        });
    }
    return Array.isArray(block.items) && Array.isArray(other.items) &&
      block.items.length === other.items.length && block.items.every((item, i) =>
        item.id === other.items[i]?.id && item.label === other.items[i]?.label && item.status === other.items[i]?.status);
  }

  function confirmsNotes(event, brief) {
    const notes = brief.userNotes ?? [];
    if (!Array.isArray(notes)) return false;
    const equal = list => Array.isArray(list) && list.length === notes.length && notes.every((note, index) =>
      ['nodeId', 'blockId', 'blockIndex', 'text', 'updatedAt'].every(key => note[key] === list[index]?.[key]));
    return event.type === 'brief.note.updated' && event.userNotesCount === notes.length &&
      equal(event.userNotes) && equal(event.brief.userNotes ?? []);
  }

  // The document's last edit can precede the GET watermark. A matching note
  // snapshot confirms deletion even when another note or a later global edit remains.
  function confirmPendingPresentation(event, waiting) {
    const otherClose = event.type === 'brief.dismissed' && event.id && event.id !== waiting.id &&
      briefCache.has(event.id) && event.seq == null && waiting.seq + 1 === waiting.watermark;
    if (!otherClose && (!Number.isSafeInteger(event.seq) || event.seq <= waiting.seq)) return;
    if (event.seq >= waiting.watermark) awaitingUpdate = null;
    const selected = waiting.selection === selection;
    if (!selected && !(waiting.closed && selectedAnotherBrief(waiting.id))) return;
    if (lastPresentedSeq !== waiting.seq || event.seq > waiting.watermark) return;
    const current = waiting.closed ? waiting.intent.brief : briefCache.get(waiting.id);
    const intent = waiting.closed ? dismissedApprovals.get(waiting.id)?.reissued : pendingPresentations.get(current);
    if (!current || intent !== waiting.intent) return;
    if (!otherClose && (!event.id || event.id !== event.brief?.id ||
        !['brief.updated', 'brief.note.updated', 'brief.approval.updated', 'brief.checklist.updated'].includes(event.type))) return;
    if (event.id === waiting.id) {
      // A checklist or note can follow an edited preview but cannot change it.
      // Observe the matching full edit even if another edit precedes the GET.
      if (waiting.previewChanged) {
        const stamp = event.brief.updatedAt;
        if (event.type !== 'brief.updated' || !Number.isSafeInteger(stamp) ||
            stamp <= waiting.publishedAt || stamp > current.updatedAt ||
            !sameReceiptContent(event.brief, current, true, true)) return;
        waiting.previewChanged = false;
      }
      if (!sameReceiptPresentation(event.brief, current, true)) return;
      // The GET may already contain a decision made after this matching edit.
      // Keep the newer receipt rather than installing the intermediate snapshot.
      if (event.brief.updatedAt !== current.updatedAt) {
        const editedAt = event.brief.updatedAt;
        if (!waiting.edit || event.seq >= waiting.watermark || !Number.isSafeInteger(editedAt) ||
            !Number.isSafeInteger(waiting.publishedAt) || editedAt <= waiting.publishedAt ||
            !Number.isSafeInteger(current.updatedAt) || editedAt >= current.updatedAt ||
            !receipts(current).some(block => block.decidedAt === current.updatedAt)) return;
      }
      if (waiting.edit && (event.brief.subtitle !== current.subtitle || event.brief.blocks.length !== current.blocks.length ||
          current.blocks.some((block, index) => event.brief.blocks[index]?.id !== block.id ||
            event.brief.blocks[index]?.body !== block.body ||
            (block.type === 'checklist' && !sameChecklist(block, event.brief.blocks[index]))))) return;
      if (waiting.edit && event.type !== 'brief.updated' && !confirmsNotes(event, current) &&
          !confirmsChecklist(event, current)) return;
    } else if (waiting.edit || (!otherClose && (event.seq !== waiting.watermark ||
        (!isInteractionStamp(event.brief) && !confirmsNotes(event, event.brief))))) return;
    awaitingUpdate = null;
    pendingPresentations.delete(current);
    if (waiting.closed) {
      const shown = renderBrief(current, { replaceActive: selected && waiting.replaceActive });
      trackBridgePresentation(shown, waiting.watermark);
    } else if (current !== activeBrief) renderBrief(current);
  }

  function selectedAnotherBrief(id) {
    return activeBrief && activeBrief.id !== id && (selection.history || 'createdAt' in selection);
  }

  function handleBridgeEvent(event) {
    if (disposed || !event || typeof event !== 'object') return false;
    if (awaitingUpdate) confirmPendingPresentation(event, awaitingUpdate);
    if (event.type === 'brief.presented' && event.brief) {
      let replaceActive = event.replaceActive !== false;
      if (hasReceipt(event.brief) && Number.isSafeInteger(event.seq)) {
        const id = event.brief.id;
        const closed = dismissedApprovals.get(id);
        if (closed && 'id' in event && event.id !== id) return false;
        if (event.seq <= closed?.seq) {
          const pending = closed.reissued;
          const background = pending && pending.selection !== selection && selectedAnotherBrief(id);
          if (!pending || (pending.selection !== selection && !background) || event.seq <= pending.after || event.seq <= lastPresentedSeq) {
            if (pending?.cold) delete closed.reissued;
            return false;
          }
          if (background) replaceActive = false;
          // An earlier publication in the same FIFO may not be the one GET saw.
          // Advance the floor without consuming the later matching presentation.
          if (pending.brief.createdAt !== event.brief.createdAt || !sameReceiptPresentation(event.brief, pending.brief, true)) {
            if (event.seq < closed.seq) {
              pending.after = event.seq;
              pending.intervening = true;
              // A preview edit can be a candidate, never proof by itself. The
              // subsequent edit must match the GET preview and receipt keys.
              if (possibleEdit(event.brief, pending.brief, true)) {
                awaitingUpdate = { id, selection, intent: pending, seq: event.seq, watermark: closed.seq,
                  publishedAt: event.brief.updatedAt, edit: true, closed: true,
                  previewChanged: !sameReceiptContent(event.brief, pending.brief, true, true),
                  replaceActive: replaceActive && (!pending.local || followsLocal(event.brief, event.seq)) };
                lastPresentedSeq = event.seq;
              }
            } else if (pending.cold) delete closed.reissued;
            return false;
          }
          if (pending.local) replaceActive &&= followsLocal(event.brief, event.seq, closed.seq);
          // The late close removed the cache entry. Restore the confirmed GET,
          // not an earlier presentation payload preceding a decision or note.
          const shown = renderBrief(pending.brief, { replaceActive });
          trackBridgePresentation(shown, closed.seq);
          if (shown.ok && event.seq < closed.seq) {
            pendingPresentations.set(shown.brief, { selection: pending.selection, local: pending.local, after: event.seq, priorSeq: event.seq });
          }
          lastPresentedSeq = event.seq;
          return !background && shown.ok;
        }
        const current = briefCache.get(id);
        const version = approvalVersions.get(current);
        if (event.seq <= version?.seq) {
          // GET seq is a store-wide watermark, not necessarily this presentation's seq.
          const intent = pendingPresentations.get(current);
          if (!intent || intent.selection !== selection || event.seq <= intent.after ||
              event.seq <= lastPresentedSeq || event.seq <= 0) return false;
          const matches = sameReceiptPresentation(event.brief, current, intent.local);
          const edit = !matches && possibleEdit(event.brief, current, true);
          if (!matches && !edit) return false;
          if (replaceActive && (!intent.local || followsLocal(event.brief, event.seq)) && event.seq < version.seq &&
              (edit || (intent.local && isInteractionStamp(event.brief)))) {
            awaitingUpdate = {
              id, selection, intent, seq: event.seq, watermark: version.seq,
              publishedAt: event.brief.updatedAt, edit,
              previewChanged: edit && !sameReceiptContent(event.brief, current, true, true),
            };
            lastPresentedSeq = event.seq;
            return false;
          }
          if (!matches) return false;
          if (intent.local) replaceActive &&= followsLocal(event.brief, event.seq, version.seq);
          // Consume this presentation, not a later one covered by the same GET.
          if (event.seq === version.seq) pendingPresentations.delete(current);
          lastPresentedSeq = event.seq;
          return replaceActive && current !== activeBrief && renderBrief(current).ok;
        }
        // A dismissed GET cannot replace a later explicit selection. The
        // matching publication is still useful as a selectable history entry.
        const read = dismissedReads.get(id);
        const dismissedInFlight = selection.history && Array.from(pendingSyncs).some(request => request.get(id) === null);
        const recreatedAfterHistoryChoice = dismissedInFlight &&
          Number.isSafeInteger(selection.chosenAt) &&
          Number.isSafeInteger(event.brief?.createdAt) &&
          event.brief.createdAt > selection.chosenAt;
        const catchingUp = activeBrief?.id !== id && ((read && event.seq <= read.seq && read.foreground !== selection) ||
          (dismissedInFlight && !recreatedAfterHistoryChoice));
        if (catchingUp && selection.history) replaceActive = false;
        else if ((catchingUp && 'createdAt' in selection) ||
            (selection.local && selection.local !== id && selection.local === activeBrief?.id)) {
          replaceActive = replaceActive && followsLocal(event.brief, event.seq);
        }
      }
      if (typeof event.seq === 'number' && event.seq > lastSyncedSeq) {
        lastSyncedSeq = event.seq;
      }
      if (Number.isSafeInteger(event.seq)) {
        lastPresentedSeq = Math.max(lastPresentedSeq, event.seq);
        for (const [id, read] of dismissedReads) if (read.seq <= lastPresentedSeq) dismissedReads.delete(id);
      }
      const shown = renderBrief(event.brief, { replaceActive });
      trackBridgePresentation(shown, event.seq);
      return true;
    }
    if (event.type === 'brief.approval.updated') {
      const current = briefCache.get(event.id);
      const closed = dismissedApprovals.get(event.id);
      const match = matchingReceipt(current, event);
      if (!match || !Number.isSafeInteger(event.seq) || event.seq <= 0) return false;
      const { receipt } = match;
      if (event.seq <= approvalSeq(approvalVersions.get(current), receipt) ||
          (closed && (event.seq <= closed.seq || closed.keys.has(receiptKey(receipt))))) return false;
      if (!approvalVersions.has(current) &&
          pendingApprovals.get(`${event.id}::${receipt.id}`) === receiptKey(receipt)) return false;
      applyApprovalSnapshot(current, event, match);
      return true;
    }
    if ((event.type === 'brief.checklist.updated' || event.type === 'brief.updated' || event.type === 'brief.note.updated') && event.brief) {
      // A covered edit cannot recreate an explicitly closed receipt. A
      // confirmed reissue has already restored its cache above.
      if (!briefCache.has(event.id) && event.seq <= dismissedApprovals.get(event.id)?.seq &&
          (event.type === 'brief.note.updated' || hasReceipt(event.brief))) return false;
      applyInPlaceBriefUpdate(event.brief, { seq: event.seq, passive: true });
      return true;
    }
    if (event.type === 'brief.dismissed' && typeof event.id === 'string' && event.id) {
      // An unsequenced close can trail a GET of a recreated document. Only a
      // matching, not-yet-delivered presentation may confirm that recreation.
      const brief = briefCache.get(event.id);
      const intent = pendingPresentations.get(brief);
      const previous = dismissedApprovals.get(event.id)?.reissued;
      const background = selectedAnotherBrief(event.id);
      const reissued = (intent?.priorSeq > 0 || intent?.cold) && (intent.selection === selection || background) && event.seq == null;
      const foreground = selection;
      void dismiss(event.id, { remote: false });
      selection = foreground;
      const closed = dismissedApprovals.get(event.id);
      if (reissued && closed) {
        // Both dismiss and present advance the store. The immediately following
        // seq cannot represent a post-dismiss publication, even with a new key.
        // Without an observed first lifetime, creation + dismissal alone need two seqs.
        closed.reissued = { selection: intent.selection, brief, local: intent.local, cold: intent.cold,
          after: Math.max(intent.after, (intent.priorSeq ?? 1) + 1) };
      } else if (previous?.intervening && (previous.selection === selection || background) &&
                 event.seq == null && previous.after + 1 < closed.seq) {
        closed.reissued = { ...previous, after: previous.after + 1, intervening: false };
      }
      return true;
    }
    return false;
  }

  async function syncFromBridge(options = {}) {
    if (disposed || !enabled || typeof fetchJson !== 'function') return false;
    const requested = new Map();
    const ordinaryAtStart = new Map();
    const foreground = selection;
    const readAfter = lastSyncedSeq;
    latestIsNone = false;
    try {
      // The latest response can outlive a dismissal or a new presentation of the same id.
      for (const [id, brief] of briefCache) {
        if (hasReceipt(brief)) requested.set(id, syncLifetime(brief));
        else ordinaryAtStart.set(id, brief);
      }
      // The store may still include a just-dismissed document until its POST settles.
      for (const { id } of pendingDismissals) if (!briefCache.has(id)) requested.set(id, null);
      pendingSyncs.add(requested);
      const res = await fetchJson('/v1/brief/latest?includeHistory=1', { method: 'GET' });
      if (!res?.ok || disposed || !enabled) return false;
      latestIsNone = !res.brief;
      const replaced = id => {
        const current = briefCache.get(id);
        return requested.has(id) ? requested.get(id) !== syncLifetimes.get(current) : hasReceipt(current);
      };
      const id = res.brief?.id;
      if (id && replaced(id)) {
        // Dismissal invalidates the read, not a choice made before its FIFO catches up.
        if (requested.get(id) === null && hasReceipt(res.brief) && Number.isSafeInteger(res.seq) &&
            res.seq > lastPresentedSeq && res.seq > (dismissedReads.get(id)?.seq ?? 0)) {
          dismissedReads.set(id, { seq: res.seq, foreground });
        }
        return false;
      }
      const refresh = requested.has(id);
      // Do not replace a newly selected ordinary document with an old receipt of the same id.
      if (!refresh && hasReceipt(res.brief) && briefCache.get(id) !== ordinaryAtStart.get(id)) return false;
      const seq = typeof res.seq === 'number' ? res.seq : 0;
      const prior = briefCache.get(id);
      const intent = pendingPresentations.get(prior);
      if (refresh && (!Number.isSafeInteger(res.seq) || seq <= (approvalVersions.get(prior)?.seq ?? 0))) {
        // A pre-click read can finish behind a newer read of the same generation.
        if (intent && foreground !== selection && Number.isSafeInteger(res.seq) && sameReceiptPresentation(res.brief, prior, true)) {
          intent.after = Math.max(intent.after, seq);
        }
        return false;
      }
      // A newer document can supersede the global history, but not this receipt's own cursor.
      const useHistory = refresh ? activeBrief?.id === id && seq > lastSyncedSeq
        : !hasReceipt(res.brief) || (foreground === selection && seq > lastSyncedSeq);
      if (Array.isArray(res.history) && useHistory) {
        history = res.history
          .filter(item => item && typeof item === 'object' && typeof item.id === 'string' && item.id && !replaced(item.id))
          .map(item => ({
            id: item.id, title: item.title || VISUAL_BRIEF_HOST_TEXT.cardTitle, updatedAt: item.updatedAt || null,
          }));
      }
      // Overlapping reads for distinct ids can finish in either order. An older
      // background result can fill a missing slot, never replace the foreground.
      const background = activeBrief && activeBrief.id !== id && !prior && hasReceipt(res.brief) &&
        Number.isSafeInteger(res.seq) && seq > readAfter;
      if (res.brief && (refresh || !activeBrief || seq > lastSyncedSeq || background)) {
        const previous = approvalVersions.get(prior) || dismissedApprovals.get(id);
        const after = Math.max(readAfter, previous?.seq ?? -1);
        const priorSeq = hasReceipt(prior) || previous?.keys?.size ? previous?.seq : null;
        if (refresh) {
          // Keep the presentation's cursor, pending requests and newer per-receipt decisions.
          applyInPlaceBriefUpdate(res.brief, { seq, approvalOnly: true, passive: true });
        } else {
          lastSyncedSeq = Math.max(lastSyncedSeq, seq);
          const shown = renderBrief(res.brief, {
            replaceActive: !activeBrief || activeBrief.id === id,
            history,
            ...(options?.skipCamera ? { skipCamera: true } : {}),
            ...(options?.isHydrate ? { isHydrate: true } : {}),
          });
          trackBridgePresentation(shown, res.seq);
        }
        const cached = briefCache.get(id);
        if (hasReceipt(cached) && Number.isSafeInteger(res.seq) && seq > after) {
          const local = foreground !== selection && selection.local && selection.local !== id && selection.local === activeBrief?.id;
          if (!local && intent && sameReceiptPresentation(prior, cached, true)) {
            // Preserve the original activation floor, but remember a lifetime
            // first observed by GET for a subsequent ordered close/present.
            intent.priorSeq ??= priorSeq;
            pendingPresentations.set(cached, intent);
          } else {
            const cold = priorSeq == null && !prior && confirmedReceipts(cached, res.approvalSummary);
            pendingPresentations.set(cached, { selection: local ? selection : foreground, local, after, priorSeq, cold });
          }
        }
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      pendingSyncs.delete(requested);
      if (!pendingSyncs.size) delete selection.local;
    }
  }

  function setCapabilities(capabilities) {
    if (!capabilities || typeof capabilities !== 'object') return;
    if (typeof capabilities.sideDock === 'boolean') {
      sideDockAllowed = capabilities.sideDock;
    }
    if (typeof capabilities.visualBrief === 'boolean') {
      const prev = enabled;
      enabled = capabilities.visualBrief;
      if (prev && !enabled) {
        for (const req of pendingNoteActions) req.dismissed = true;
        detachAllHostsAndClear();
      }
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelPendingScrollCueRaf();
    detachAllHostsAndClear();
    briefCache.clear();
    pendingSyncs.clear();
    pendingSelects.clear();
    pendingNoteActions.clear();
    pendingDismissals.clear();
    dismissedApprovals.clear();
    dismissedReads.clear();
    awaitingUpdate = null;
    history = [];
  }

  return {
    present,
    presentBrief: present,
    presentLocal,
    presentStarterGuide,
    dismiss,
    pinToSideDock,
    unpinToCanvas,
    expandToSpatialCanvas,
    collapseFromSpatialCanvas,
    saveSpatialNodeNote,
    addSpatialUserNoteCard,
    removeSpatialUserNoteCard,
    isSpatialExpanded: () => Boolean(spatialExpandedBriefId && spatialExpandedBriefId === activeBrief?.id),
    presentInFocus,
    exitPresentFocus,
    isPresenting: () => presenterActive,
    saveAsMemo,
    askAboutBrief,
    triggerAction,
    updateChecklist: handleChecklistChange,
    updateApprovalReceipt: handleApprovalDecision,
    spotlight: handleSpotlight,
    clearCallout,
    hasCallout: () => Boolean(calloutEl && calloutEl.isConnected),
    jumpBack: handleJumpBack,
    selectBrief,
    handleBridgeEvent,
    syncFromBridge,
    setCapabilities,
    getActive: () => activeBrief,
    getHistory: () => [...history],
    getHostMode: () => hostMode,
    getLastPreziArc: () => lastPreziArc,
    getState: () => ({
      enabled,
      sideDockAllowed,
      activeBriefId: activeBrief?.id || null,
      hostMode,
      surface: hostMode === 'side-dock' ? 'inspector' : 'deck',
      historyCount: history.length,
      hasSpotlightRing: Boolean(ringEl),
      hasCallout: Boolean(calloutEl && calloutEl.isConnected),
      isPresenting: presenterActive,
      spatialExpanded: Boolean(spatialExpandedBriefId && spatialExpandedBriefId === activeBrief?.id),
      spatialExpandedBriefId,
      hasJumpBack: Boolean(jumpBackCamera),
      lastSyncedSeq,
    }),
    dispose,
  };
}
