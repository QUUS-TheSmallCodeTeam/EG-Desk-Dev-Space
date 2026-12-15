import { COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';
import { PROGRESSIVE_DISCLOSURE_COPY } from './EGDeskProgressiveDisclosure.sys.mjs';
import {
  CALM_EMPTY_PLACES,
  calmEmptyShapeFor,
  classifyCalmPlaceholderState,
} from './EGDeskShowNotTell.sys.mjs';

// First run: the visible way from the first Browser to the Desk, and the one
// quiet connection line after the first Desk entry. Decisions only; the surface
// (eg-desk-surface.uc.js) owns the DOM and the start page owns its own button.

// The start page (egdesk-start.html) is an EG-Desk chrome page, so it loads in
// the parent process and its DOM events reach the surface window. Web pages
// load in content processes and their events never do; the document address is
// checked as well.
export const START_PAGE_READY_EVENT = 'egdesk-start-ready';
export const START_PAGE_DESK_EVENT = 'egdesk-start-desk';
export const START_PAGE_ENTRY_ATTRIBUTE = 'data-desk-entry';
export const START_PAGE_REVEAL_ATTRIBUTE = 'data-desk-reveal'; // EGDESK_DESK_REVEAL_TRANSITION (default off)
// Settings > 화면·입력 "밝게/어둡게": the window root's forced screen mode, copied
// onto the start page so EG-Desk's own page follows it. Web pages are left alone.
export const START_PAGE_THEME_ATTRIBUTE = 'data-egd-theme';

export function startPageEventDocument(event, startUri) {
  const target = event?.target;
  const doc = target?.nodeType === 9 ? target : target?.ownerDocument;
  return startUri && doc && doc.documentURI === startUri ? doc : null;
}

// 'available' only for the first Browser while it still fills the window.
export function startPageDeskEntry({ initialBrowserFocus, browserCardId, cardId } = {}) {
  return initialBrowserFocus === true && !!cardId && cardId === browserCardId ? 'available' : '';
}

// EGDESK_DESK_REVEAL_TRANSITION (default off): 'on' while the flag is active on the first Browser.
export function startPageDeskReveal({ initialBrowserFocus, browserCardId, cardId, deskRevealTransition } = {}) {
  return deskRevealTransition === true && initialBrowserFocus === true && !!cardId && cardId === browserCardId ? 'on' : '';
}

// 연결 필요 / 연결 중 / 연결됨 / 확인 필요. Before the bridge has answered the
// boot default says 'not logged in', which is not a verdict: 'unknown'.
export function codexConnectionState(codex) {
  if (codex?.connected !== true) return 'unknown';
  if (Array.isArray(codex.engines) && codex.engines.some(e => e && e.isDefault === true && e.id && e.id !== 'codex' && e.status === 'ready')) {
    return 'connected';
  }
  const auth = codex.authStatus || {};
  const access = auth.access?.state;
  if (access === 'authFailed') return 'check';
  if (auth.isLoggedIn) return 'connected';
  if (codex.isStartingLogin || auth.loginInProgress || access === 'loginInProgress') return 'connecting';
  return 'needed';
}

const NOTICE_BY_STATE = Object.freeze({
  needed: Object.freeze({ state: 'needed', text: 'Codex 연결 필요', action: 'login', actionLabel: '로그인' }),
  connecting: Object.freeze({ state: 'connecting', text: 'Codex 연결 중…', action: null, actionLabel: '' }),
  check: Object.freeze({ state: 'check', text: 'Codex 연결 확인 필요', action: 'settings', actionLabel: '계정 설정' }),
});

// One line under the top bar after the first Desk entry. Never a window.
export function firstEntryConnectionNotice({ entered = false, closed = false, codex = null } = {}) {
  if (!entered || closed) return null;
  const view = NOTICE_BY_STATE[codexConnectionState(codex)];
  return view ? { ...view } : null;
}

// The Desk could not start: the three next steps instead of an empty screen.
// The diagnostic text is what [진단 정보 복사] puts on the clipboard. It carries
// the error and where it was thrown, nothing from the user's Desk.
export function startFailureView(error) {
  const message = String(error?.message || (typeof error === 'string' ? error : '')).trim().slice(0, 400) || '원인을 알 수 없습니다';
  const stack = String(error?.stack || '').split('\n').map(line => line.trim()).filter(Boolean).slice(0, 12);
  return {
    title: 'EG-Desk를 시작하지 못했습니다',
    body: '다시 시도해도 같으면 진단 정보를 복사해 문의할 때 붙여 주세요.',
    actions: [
      { id: 'retry', label: COMMON_STATUS_COPY.retry, title: 'EG-Desk를 다시 시작합니다', primary: true },
      { id: 'diagnostics', label: '진단 정보 복사', title: '오류 내용을 클립보드에 복사합니다', primary: false },
      { id: 'quit', label: '종료', title: 'EG-Desk를 끝냅니다', primary: false },
    ],
    copied: '진단 정보를 복사했습니다.',
    copyFailed: '진단 정보를 복사하지 못했습니다.',
    diagnostics: ['EG-Desk 시작 실패', message, ...stack].join('\n'),
  };
}

// Connected: the line has nothing left to say and stops listening.
export function firstEntryConnectionSettled(codex) {
  return codexConnectionState(codex) === 'connected';
}

// W12 (EGDESK_FIRST_RUN_CALM_ONBOARDING, default off): single frozen copy
// constant and pure helpers for V10 calm empty states, P14 empty/loading/error
// separation, P10 quiet milestone unlock announcements, and ⌘K tool discovery.
export const FIRST_RUN_CALM_ONBOARDING_CAPABILITY = 'firstRunCalmOnboarding';
export const FIRST_RUN_CALM_ONBOARDING_CLASS = 'egd-first-run-calm-onboarding';
export const FIRST_RUN_CALM_ONBOARDING_ATTR = 'data-egd-calm-onboarding';

export const FIRST_RUN_CALM_ONBOARDING_COPY = Object.freeze({
  emptyFact: Object.freeze({
    board: '비어 있는 보드',
    memo: '아직 메모 없음',
    search: '일치하는 항목 없음',
    ontology: '기록된 기억 없음',
    chat: '대화 시작 전',
  }),
  emptyCue: Object.freeze({
    board: '카드나 대화를 올려 시작하세요',
    memo: '메모를 적거나 @로 물어보세요',
    search: '다른 검색어를 입력하거나 ⌘K로 요청해 보세요',
    ontology: '대화가 쌓이면 여기에 나타납니다',
    chat: '첫 말을 입력해 시작하세요',
  }),
  loadingLabel: COMMON_STATUS_COPY.loading,
  errorFact: Object.freeze({
    disconnected: '연결 끊김',
    permission: '권한 확인 필요',
    recovery: '복구 기록 확인 필요',
    auth: '로그인 확인 필요',
    generic: '불러오기 실패',
  }),
  unlockLive: Object.freeze({
    workspaceTools: `${PROGRESSIVE_DISCLOSURE_COPY.groupLabels.workspaceTools}가 열렸습니다`,
    engineControl: `${PROGRESSIVE_DISCLOSURE_COPY.groupLabels.engineControl}이 열렸습니다`,
    ontologyMap: `${PROGRESSIVE_DISCLOSURE_COPY.groupLabels.ontologyMap}가 열렸습니다`,
    diagnosticsDebug: `${PROGRESSIVE_DISCLOSURE_COPY.groupLabels.diagnosticsDebug}이 열렸습니다`,
  }),
  searchSection: '도구 열기',
  searchTypeLabel: '도구',
  searchCommands: Object.freeze([
    Object.freeze({
      id: 'terminal',
      group: 'workspaceTools',
      title: '터미널 열기',
      subtitle: `${PROGRESSIVE_DISCLOSURE_COPY.groupLabels.workspaceTools} · 새 터미널 카드`,
      keywords: Object.freeze(['터미널', 'terminal', 'term', '쉘', 'shell', '콘솔', 'console']),
    }),
    Object.freeze({
      id: 'ide',
      group: 'workspaceTools',
      title: '개발(IDE) 열기',
      subtitle: `${PROGRESSIVE_DISCLOSURE_COPY.groupLabels.workspaceTools} · 프로젝트 파일`,
      keywords: Object.freeze(['개발', 'ide', '코드', 'code', '에디터', 'editor']),
    }),
    Object.freeze({
      id: 'minimap',
      group: 'workspaceTools',
      title: '미니맵 열기',
      subtitle: `${PROGRESSIVE_DISCLOSURE_COPY.groupLabels.workspaceTools} · 책상 전체 지도`,
      keywords: Object.freeze(['미니맵', 'minimap', '지도', 'map']),
    }),
    Object.freeze({
      id: 'ontology',
      group: 'ontologyMap',
      title: `${PROGRESSIVE_DISCLOSURE_COPY.groupLabels.ontologyMap} 열기`,
      subtitle: '기억 · 사실과 출처 보기',
      keywords: Object.freeze(['온톨로지', '기억', 'ontology', 'memory', '메모리']),
    }),
    Object.freeze({
      id: 'recovery',
      group: 'diagnosticsDebug',
      title: '복구 기록 보기',
      subtitle: '진단 · 자동 저장 복구',
      keywords: Object.freeze(['복구', 'recovery', '백업', 'backup']),
    }),
    Object.freeze({
      id: 'desk-menu',
      group: 'diagnosticsDebug',
      title: '책상 작업 메뉴',
      subtitle: '진단 · 내보내기 · 가져오기',
      keywords: Object.freeze(['책상 작업', 'desk 작업', '내보내기', '가져오기', 'export', 'import', '디버그', 'debug', '진단']),
    }),
    Object.freeze({
      id: 'settings',
      group: 'diagnosticsDebug',
      title: '설정 열기',
      subtitle: '계정 · 화면 · 데이터',
      keywords: Object.freeze(['설정', 'settings', '계정', '엔진', 'engine']),
    }),
  ]),
});

export function firstRunCalmOnboardingEnabled(bridgeState) {
  return bridgeState?.capabilities?.[FIRST_RUN_CALM_ONBOARDING_CAPABILITY] === true;
}

export function calmEmptyStateView(place, facts = {}) {
  const safePlace = CALM_EMPTY_PLACES.includes(place) ? place : 'board';
  const state = classifyCalmPlaceholderState({ empty: true, ...(facts && typeof facts === 'object' ? facts : {}) });
  if (state === 'error') {
    const custom = typeof facts?.errorMessage === 'string' ? facts.errorMessage.trim() : '';
    const factLine = custom || (
      facts?.disconnected ? FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.disconnected
        : facts?.permissionDenied ? FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.permission
        : (facts?.authNeeded || facts?.needsLogin) ? FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.auth
        : facts?.recoveryNeeded ? FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.recovery
        : FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.generic
    );
    return {
      place: safePlace,
      state: 'error',
      shape: null,
      factLine,
      cueLine: '',
      role: 'alert',
      isError: true,
      isLoading: false,
      isEmpty: false,
    };
  }
  if (state === 'loading') {
    return {
      place: safePlace,
      state: 'loading',
      shape: 'loading-dots',
      factLine: FIRST_RUN_CALM_ONBOARDING_COPY.loadingLabel,
      cueLine: '',
      role: 'status',
      isError: false,
      isLoading: true,
      isEmpty: false,
    };
  }
  if (state === 'empty') {
    return {
      place: safePlace,
      state: 'empty',
      shape: calmEmptyShapeFor(safePlace),
      factLine: FIRST_RUN_CALM_ONBOARDING_COPY.emptyFact[safePlace],
      cueLine: FIRST_RUN_CALM_ONBOARDING_COPY.emptyCue[safePlace],
      role: 'status',
      isError: false,
      isLoading: false,
      isEmpty: true,
    };
  }
  return {
    place: safePlace,
    state: 'content',
    shape: null,
    factLine: '',
    cueLine: '',
    role: null,
    isError: false,
    isLoading: false,
    isEmpty: false,
  };
}

export function matchCalmSearchToolCommands(query) {
  const q = String(query || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const out = [];
  for (const cmd of FIRST_RUN_CALM_ONBOARDING_COPY.searchCommands) {
    const matched = cmd.title.toLowerCase().includes(q)
      || cmd.subtitle.toLowerCase().includes(q)
      || cmd.keywords.some(kw => kw.toLowerCase().includes(q) || q.includes(kw.toLowerCase()));
    if (!matched) continue;
    out.push({
      key: `calm-tool:${cmd.id}`,
      id: cmd.id,
      group: cmd.group,
      type: 'tool',
      section: FIRST_RUN_CALM_ONBOARDING_COPY.searchSection,
      typeLabel: FIRST_RUN_CALM_ONBOARDING_COPY.searchTypeLabel,
      title: cmd.title,
      subtitle: cmd.subtitle,
      active: false,
    });
  }
  return out;
}

// Wave 3-B: Browser-First Clean Launch & Starter Desk Reveal helpers.
// Clean/empty launches ALWAYS open directly into crisp 1.0x full-viewport
// Browser Focus Mode (never an empty lonely desk), and exiting Focus Mode onto
// the Desk for the first time resolves a balanced starter layout with the live
// Browser card + optional Side Space quick-start ready (zero confusing arrows).
export const BROWSER_FIRST_DEFAULT_START_URI = 'chrome://userchrome/content/egdesk-start.html';

export const FIRST_RUN_BROWSER_FOCUS_COPY = Object.freeze({
  focusTitle: '브라우저 집중 보기',
  exitDeskLabel: '책상',
  exitDeskTitle: '책상 시작 · 열어 둔 웹페이지는 그대로 남습니다',
  starterSideDockTitle: '사이드 고정 패널',
  starterSideDockHint: '대화, 메모, 브리프를 오른쪽 사이드 공간에 세로로 쌓아 두고 캔버스와 함께 쓰세요.',
});

function hasNonEmptyLegacyStore(legacyStore) {
  if (!legacyStore) return false;
  if (Array.isArray(legacyStore)) return legacyStore.length > 0;
  if (typeof legacyStore !== 'object') return true;
  const knownCollections = ['cards', 'items', 'boards', 'strokes', 'windows'];
  let sawKnownKey = false;
  for (const key of knownCollections) {
    if (key in legacyStore) {
      sawKnownKey = true;
      if (Array.isArray(legacyStore[key]) && legacyStore[key].length > 0) return true;
    }
  }
  if (sawKnownKey) return false;
  return Object.keys(legacyStore).length > 0;
}

function hasPopulatedDeskBoards(boards) {
  if (!Array.isArray(boards) || !boards.length) return false;
  return boards.some(board => {
    if (!board || typeof board !== 'object') return false;
    return (Array.isArray(board.cards) && board.cards.length > 0)
      || (Array.isArray(board.items) && board.items.length > 0)
      || (Array.isArray(board.strokes) && board.strokes.length > 0);
  });
}

export function isDeskSessionEmpty(deskSession = null, legacyStore = null, liveCards = null) {
  if (Array.isArray(liveCards) && liveCards.filter(Boolean).length > 0) return false;
  if (hasNonEmptyLegacyStore(legacyStore)) return false;
  if (!deskSession || typeof deskSession !== 'object') return true;
  const cards = Array.isArray(deskSession.cards) ? deskSession.cards.filter(Boolean) : [];
  if (cards.length > 0) return false;
  const strokes = Array.isArray(deskSession.strokes) ? deskSession.strokes.filter(Boolean) : [];
  if (strokes.length > 0) return false;
  if (hasPopulatedDeskBoards(deskSession.boards)) return false;
  return true;
}

export function isUntouchedStartBrowserOnly(deskSession = null, startUri = BROWSER_FIRST_DEFAULT_START_URI) {
  if (!deskSession || typeof deskSession !== 'object') return false;
  if (deskSession.surface?.hasEnteredDesk === true) return false;
  const strokes = Array.isArray(deskSession.strokes) ? deskSession.strokes.filter(Boolean) : [];
  if (strokes.length > 0 || hasPopulatedDeskBoards(deskSession.boards)) return false;
  const cards = Array.isArray(deskSession.cards) ? deskSession.cards.filter(Boolean) : [];
  if (cards.length !== 1) return false;
  const only = cards[0];
  const kind = String(only.type || only.kind || '').toLowerCase();
  if (kind !== 'browser') return false;
  const url = String(only.url || only.runtimeState?.url || '').trim();
  return !url || url === startUri || url === 'about:blank';
}

export function shouldLaunchIntoBrowserFocus({
  lifecycle = null,
  deskSession = null,
  legacyStore = null,
  recoveryProtected = false,
  liveCards = null,
  startUri = BROWSER_FIRST_DEFAULT_START_URI,
} = {}) {
  if (recoveryProtected === true) return false;
  if (
    lifecycle?.mode === 'browser'
    || deskSession?.surface?.mode === 'browser'
    || deskSession?.surface?.initialBrowserFocus === true
  ) {
    return true;
  }
  const hasLiveCards = Array.isArray(liveCards) && liveCards.filter(Boolean).length > 0;
  if (!hasLiveCards && !deskSession && !legacyStore && (!lifecycle || lifecycle.mode === 'desk')) return true;
  if (isDeskSessionEmpty(deskSession, legacyStore, liveCards)) return true;
  if (!hasLiveCards && !hasNonEmptyLegacyStore(legacyStore) && isUntouchedStartBrowserOnly(deskSession, startUri)) return true;
  return false;
}

export function buildBrowserFocusLaunchPlan({
  viewport = { width: 1440, height: 900 },
  startUri = BROWSER_FIRST_DEFAULT_START_URI,
  existingBrowserCardId = null,
} = {}) {
  const vw = Number.isFinite(Number(viewport?.width)) && Number(viewport.width) > 0
    ? Math.max(640, Math.round(Number(viewport.width)))
    : 1440;
  const vh = Number.isFinite(Number(viewport?.height)) && Number(viewport.height) > 0
    ? Math.max(480, Math.round(Number(viewport.height)))
    : 900;
  const resolvedStartUri = typeof startUri === 'string' && startUri.trim()
    ? startUri.trim()
    : BROWSER_FIRST_DEFAULT_START_URI;
  const reuseCardId = typeof existingBrowserCardId === 'string' && existingBrowserCardId.trim()
    ? existingBrowserCardId.trim()
    : null;
  return {
    mode: 'focus',
    zoom: 1,
    fullViewport: true,
    chromeHidden: true,
    suppressEmptyCanvasArrows: true,
    startUri: resolvedStartUri,
    reuseCardId,
    viewport: { width: vw, height: vh },
    focusUrlInput: true,
  };
}

export function buildFirstDeskRevealPlan({
  viewport = { width: 1440, height: 900 },
  browserCard = null,
  hasOtherCards = false,
  sideDockHasTabs = false,
  sideDockWidth = 420,
  reducedMotion = false,
} = {}) {
  const vw = Number.isFinite(Number(viewport?.width)) && Number(viewport.width) > 0
    ? Math.max(640, Math.round(Number(viewport.width)))
    : 1440;
  const vh = Number.isFinite(Number(viewport?.height)) && Number(viewport.height) > 0
    ? Math.max(480, Math.round(Number(viewport.height)))
    : 900;

  const topRailPx = 52;
  const leftRailPx = 64;
  const bottomDockPx = 64;
  const openQuickStartSideDock = hasOtherCards !== true && sideDockHasTabs !== true && vw >= 1024;
  const rawDockW = Number.isFinite(Number(sideDockWidth)) && Number(sideDockWidth) > 0
    ? Math.round(Number(sideDockWidth))
    : 420;
  const reservedRightPx = (sideDockHasTabs === true || openQuickStartSideDock)
    ? Math.min(Math.max(320, rawDockW), Math.floor(vw * 0.42))
    : 0;

  const workLeft = leftRailPx + 24;
  const workTop = topRailPx + 20;
  const workWidth = Math.max(420, vw - workLeft - reservedRightPx - 24);
  const workHeight = Math.max(320, vh - workTop - bottomDockPx - 20);

  const defaultW = Math.round(Math.min(880, Math.max(480, workWidth * 0.88)));
  const defaultH = Math.round(Math.min(640, Math.max(380, workHeight * 0.88)));
  const cardW = Number.isFinite(Number(browserCard?.width)) && Number(browserCard.width) >= 320 && Number(browserCard.width) < vw
    ? Math.round(Number(browserCard.width))
    : defaultW;
  const cardH = Number.isFinite(Number(browserCard?.height)) && Number(browserCard.height) >= 240 && Number(browserCard.height) < vh
    ? Math.round(Number(browserCard.height))
    : defaultH;
  const finiteCoord = (val) => val != null && val !== '' && typeof val !== 'boolean' && Number.isFinite(Number(val));
  const cardX = finiteCoord(browserCard?.x) ? Math.round(Number(browserCard.x)) : 120;
  const cardY = finiteCoord(browserCard?.y) ? Math.round(Number(browserCard.y)) : 80;

  const fitScale = Math.min(1, workWidth / Math.max(1, cardW), workHeight / Math.max(1, cardH));
  const zoom = Math.round(Math.max(0.75, fitScale) * 1000) / 1000;
  const panX = Math.round(workLeft + (workWidth - cardW * zoom) / 2 - cardX * zoom);
  const panY = Math.round(workTop + (workHeight - cardH * zoom) / 2 - cardY * zoom);

  return {
    browserRect: { x: cardX, y: cardY, width: cardW, height: cardH },
    camera: { zoom, pan: { x: panX, y: panY } },
    suppressCanvasHintArrows: true,
    sideDock: {
      action: sideDockHasTabs === true
        ? 'preserve'
        : (openQuickStartSideDock ? 'open-empty-quickstart' : 'ready-collapsed'),
      recommendedLayoutMode: 'stack',
      quickStartActions: ['chat', 'memo', 'ontology', 'brief'],
      reservedRightPx,
    },
    transition: {
      animate: reducedMotion !== true,
      durationMs: reducedMotion === true ? 0 : 220,
    },
  };
}
