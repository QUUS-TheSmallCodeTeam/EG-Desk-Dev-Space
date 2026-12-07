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
