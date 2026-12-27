import { codexDownView, COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';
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

const CONTROL_BIDI_TEST_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const CONTROL_BIDI_STRIP_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const KO_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키'];
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const KO_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(?:${[...new Set(KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|redacted|REDACTED)\\])\\S+`,
  'g',
);
const SECRET_PATTERNS = [
  ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g],
  ['[key]', /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi],
  ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g],
  ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g],
  ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/g],
  ['[key]', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi],
  ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@[^\s)"'`,]*/gi],
  ['[token]', /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi],
  ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
  ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
  ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*(?:[A-Za-z0-9_.-]+=[^\s;"']*(?:;[ \t]*[A-Za-z0-9_.-]+=[^\s;"']*)*|[^\s;"'\r\n]+)/gi],
  ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
  ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
  ['[token]', KO_SECRET_RE],
];
const MAX_LAYOUT_COORD = 1e6;
const safeProp = (obj, key) => {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
};
const safeStr = value => {
  if (typeof value === 'string') return value;
  if (value == null || typeof value === 'symbol') return '';
  try { return String(value); } catch { return ''; }
};
const redactDiagnostic = value => {
  let out = safeStr(value)
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
    .replace(CONTROL_BIDI_STRIP_RE, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
  for (const [mark, re] of SECRET_PATTERNS) out = out.replace(re, mark);
  return out;
};
const clipSurrogateSafe = (value, max) => {
  if (value.length <= max) return value;
  let cut = max;
  if (cut > 0) {
    const last = value.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  }
  return value.slice(0, cut);
};
const finiteDim = (value, max = 32768) => {
  if (value == null || value === '' || typeof value === 'boolean' || typeof value === 'symbol') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= max ? n : null;
};
const finitePos = value => {
  if (value == null || value === '' || typeof value === 'boolean' || typeof value === 'symbol') return null;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= MAX_LAYOUT_COORD ? n : null;
};
const safeStartUri = value => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || CONTROL_BIDI_TEST_RE.test(trimmed) || !trimmed.isWellFormed()) return null;
  if (trimmed === 'about:blank') return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'chrome:') {
      return parsed.hostname === 'userchrome' ? trimmed : null;
    }
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password) {
      return trimmed;
    }
  } catch {}
  return null;
};

export function startPageEventDocument(event, startUri) {
  if (typeof startUri !== 'string' || !startUri) return null;
  try {
    const target = event?.target;
    const doc = target?.nodeType === 9 ? target : target?.ownerDocument;
    return doc && doc.documentURI === startUri ? doc : null;
  } catch {
    return null;
  }
}

// 'available' only for the first Browser while it still fills the window.
export function startPageDeskEntry(opts = {}) {
  const { initialBrowserFocus, browserCardId, cardId } = opts && typeof opts === 'object' ? opts : {};
  return initialBrowserFocus === true && !!cardId && cardId === browserCardId ? 'available' : '';
}

// EGDESK_DESK_REVEAL_TRANSITION (default off): 'on' while the flag is active on the first Browser.
export function startPageDeskReveal(opts = {}) {
  const { initialBrowserFocus, browserCardId, cardId, deskRevealTransition } = opts && typeof opts === 'object' ? opts : {};
  return deskRevealTransition === true && initialBrowserFocus === true && !!cardId && cardId === browserCardId ? 'on' : '';
}

// 연결 필요 / 연결 중 / 연결됨 / 확인 필요. Before the bridge has answered the
// boot default says 'not logged in', which is not a verdict: 'unknown'.
export function codexConnectionState(codex) {
  if (safeProp(codex, 'connected') !== true) return 'unknown';
  const engines = safeProp(codex, 'engines');
  if (Array.isArray(engines) && engines.some(e => e && safeProp(e, 'isDefault') === true && safeProp(e, 'id') && safeProp(e, 'id') !== 'codex' && safeProp(e, 'status') === 'ready')) {
    return 'connected';
  }
  const auth = safeProp(codex, 'authStatus') || {};
  const access = safeProp(safeProp(auth, 'access'), 'state');
  if (access === 'authFailed' || codexDownView(engines, auth)) return 'check';
  if (safeProp(auth, 'isLoggedIn')) return 'connected';
  if (safeProp(codex, 'isStartingLogin') || safeProp(auth, 'loginInProgress') || access === 'loginInProgress') return 'connecting';
  return 'needed';
}

const NOTICE_BY_STATE = Object.freeze({
  needed: Object.freeze({ state: 'needed', text: 'Codex 연결 필요', action: 'login', actionLabel: '로그인' }),
  connecting: Object.freeze({ state: 'connecting', text: 'Codex 연결 중…', action: null, actionLabel: '' }),
  check: Object.freeze({ state: 'check', text: 'Codex 연결 확인 필요', action: 'settings', actionLabel: '계정 설정' }),
});

// One line under the top bar after the first Desk entry. Never a window.
export function firstEntryConnectionNotice(opts = {}) {
  const { entered = false, closed = false, codex = null } = opts && typeof opts === 'object' ? opts : {};
  if (!entered || closed) return null;
  const stateKey = codexConnectionState(codex);
  const view = Object.hasOwn(NOTICE_BY_STATE, stateKey) ? NOTICE_BY_STATE[stateKey] : null;
  return view ? { ...view } : null;
}

// The Desk could not start: the three next steps instead of an empty screen.
// The diagnostic text is what [진단 정보 복사] puts on the clipboard. It carries
// the error and where it was thrown, nothing from the user's Desk.
export function startFailureView(error) {
  const rawMessage = safeProp(error, 'message') || (typeof error === 'string' ? error : '');
  const message = clipSurrogateSafe(redactDiagnostic(rawMessage).replace(/[\r\n]+/g, ' ').trim(), 400) || '원인을 알 수 없습니다';
  const rawStack = safeProp(error, 'stack');
  const stack = (typeof rawStack === 'string' ? rawStack : '')
    .split('\n')
    .map(line => clipSurrogateSafe(redactDiagnostic(line).trim(), 400))
    .filter(Boolean)
    .slice(0, 12);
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
  return safeProp(safeProp(bridgeState, 'capabilities'), FIRST_RUN_CALM_ONBOARDING_CAPABILITY) === true;
}

export function calmEmptyStateView(place, facts = {}) {
  const safePlace = CALM_EMPTY_PLACES.includes(place) ? place : 'board';
  const safeFacts = {};
  if (facts && typeof facts === 'object') {
    for (const key of ['empty', 'loading', 'error', 'errorMessage', 'disconnected', 'permissionDenied', 'authNeeded', 'needsLogin', 'recoveryNeeded', 'hasContent']) {
      const val = safeProp(facts, key);
      if (val !== undefined) safeFacts[key] = val;
    }
  }
  const state = classifyCalmPlaceholderState({ empty: true, ...safeFacts });
  if (state === 'error') {
    const rawCustom = safeFacts.errorMessage;
    const custom = typeof rawCustom === 'string'
      ? clipSurrogateSafe(redactDiagnostic(rawCustom).replace(/[\r\n]+/g, ' ').trim(), 240)
      : '';
    const factLine = custom || (
      safeFacts.disconnected ? FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.disconnected
        : safeFacts.permissionDenied ? FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.permission
        : (safeFacts.authNeeded || safeFacts.needsLogin) ? FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.auth
        : safeFacts.recoveryNeeded ? FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.recovery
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
  const q = safeStr(query).slice(0, 256).normalize('NFC').replace(CONTROL_BIDI_STRIP_RE, '').trim().toLowerCase();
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
  starterSideDockTitle: '사이드 패널',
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
  const shapes = Array.isArray(deskSession.shapes) ? deskSession.shapes.filter(Boolean) : [];
  if (shapes.length > 0) return false;
  const bp = safeProp(deskSession, 'boardProjections');
  const bpMap = safeProp(bp, 'projections');
  if (bpMap && typeof bpMap === 'object' && Object.keys(bpMap).length > 0) return false;
  if (hasPopulatedDeskBoards(deskSession.boards)) return false;
  return true;
}

export function isUntouchedStartBrowserOnly(deskSession = null, startUri = BROWSER_FIRST_DEFAULT_START_URI) {
  if (!deskSession || typeof deskSession !== 'object') return false;
  if (safeProp(safeProp(deskSession, 'surface'), 'hasEnteredDesk') === true) return false;
  const rawStrokes = safeProp(deskSession, 'strokes');
  const strokes = Array.isArray(rawStrokes) ? rawStrokes.filter(Boolean) : [];
  const rawShapes = safeProp(deskSession, 'shapes');
  const shapes = Array.isArray(rawShapes) ? rawShapes.filter(Boolean) : [];
  const bp = safeProp(deskSession, 'boardProjections');
  const bpMap = safeProp(bp, 'projections');
  if (strokes.length > 0 || shapes.length > 0 || (bpMap && typeof bpMap === 'object' && Object.keys(bpMap).length > 0) || hasPopulatedDeskBoards(safeProp(deskSession, 'boards'))) return false;
  const rawCards = safeProp(deskSession, 'cards');
  const cards = Array.isArray(rawCards) ? rawCards.filter(Boolean) : [];
  if (cards.length !== 1) return false;
  const only = cards[0];
  const kind = safeStr(safeProp(only, 'type') || safeProp(only, 'kind')).toLowerCase();
  if (kind !== 'browser') return false;
  const runtimeState = safeProp(only, 'runtimeState');
  const url = safeStr(safeProp(only, 'url') || safeProp(runtimeState, 'url') || safeProp(runtimeState, 'uri')).trim();
  return !url || url === startUri || url === 'about:blank';
}

export function shouldLaunchIntoBrowserFocus(opts = {}) {
  const {
    lifecycle = null,
    deskSession = null,
    legacyStore = null,
    recoveryProtected = false,
    liveCards = null,
    startUri = BROWSER_FIRST_DEFAULT_START_URI,
  } = opts && typeof opts === 'object' ? opts : {};
  if (recoveryProtected === true) return false;
  if (
    safeProp(lifecycle, 'mode') === 'browser'
    || safeProp(safeProp(deskSession, 'surface'), 'mode') === 'browser'
    || safeProp(safeProp(deskSession, 'surface'), 'initialBrowserFocus') === true
  ) {
    return true;
  }
  const hasLiveCards = Array.isArray(liveCards) && liveCards.filter(Boolean).length > 0;
  if (!hasLiveCards && !deskSession && !legacyStore && (!lifecycle || safeProp(lifecycle, 'mode') === 'desk')) return true;
  if (isDeskSessionEmpty(deskSession, legacyStore, liveCards)) return true;
  if (!hasLiveCards && !hasNonEmptyLegacyStore(legacyStore) && isUntouchedStartBrowserOnly(deskSession, startUri)) return true;
  return false;
}

export function buildBrowserFocusLaunchPlan(opts = {}) {
  const {
    viewport = { width: 1440, height: 900 },
    startUri = BROWSER_FIRST_DEFAULT_START_URI,
    existingBrowserCardId = null,
  } = opts && typeof opts === 'object' ? opts : {};
  const rawVw = finiteDim(safeProp(viewport, 'width'));
  const rawVh = finiteDim(safeProp(viewport, 'height'));
  const vw = rawVw !== null ? Math.max(640, Math.round(rawVw)) : 1440;
  const vh = rawVh !== null ? Math.max(480, Math.round(rawVh)) : 900;
  const resolvedStartUri = safeStartUri(startUri) || BROWSER_FIRST_DEFAULT_START_URI;
  const reuseCardId = typeof existingBrowserCardId === 'string' && existingBrowserCardId.trim()
    && !CONTROL_BIDI_TEST_RE.test(existingBrowserCardId) && existingBrowserCardId.isWellFormed()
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

export function buildFirstDeskRevealPlan(opts = {}) {
  const {
    viewport = { width: 1440, height: 900 },
    browserCard = null,
    hasOtherCards = false,
    sideDockHasTabs = false,
    sideDockWidth = 420,
    reducedMotion = false,
  } = opts && typeof opts === 'object' ? opts : {};
  const rawVw = finiteDim(safeProp(viewport, 'width'));
  const rawVh = finiteDim(safeProp(viewport, 'height'));
  const vw = rawVw !== null ? Math.max(640, Math.round(rawVw)) : 1440;
  const vh = rawVh !== null ? Math.max(480, Math.round(rawVh)) : 900;

  const topRailPx = 52;
  const leftRailPx = 64;
  const bottomDockPx = 64;
  const openQuickStartSideDock = hasOtherCards !== true && sideDockHasTabs !== true && vw >= 1024;
  const validDockW = finiteDim(sideDockWidth);
  const rawDockW = validDockW !== null ? Math.round(validDockW) : 420;
  const reservedRightPx = (sideDockHasTabs === true || openQuickStartSideDock)
    ? Math.min(Math.max(320, rawDockW), Math.floor(vw * 0.42))
    : 0;

  const workLeft = leftRailPx + 24;
  const workTop = topRailPx + 20;
  const workWidth = Math.max(420, vw - workLeft - reservedRightPx - 24);
  const workHeight = Math.max(320, vh - workTop - bottomDockPx - 20);

  const defaultW = Math.round(Math.min(880, Math.max(480, workWidth * 0.88)));
  const defaultH = Math.round(Math.min(640, Math.max(380, workHeight * 0.88)));
  const rawCardW = finiteDim(safeProp(browserCard, 'width'));
  const rawCardH = finiteDim(safeProp(browserCard, 'height'));
  const cardW = rawCardW !== null && rawCardW >= 320 && rawCardW < vw ? Math.round(rawCardW) : defaultW;
  const cardH = rawCardH !== null && rawCardH >= 240 && rawCardH < vh ? Math.round(rawCardH) : defaultH;
  const rawCardX = finitePos(safeProp(browserCard, 'x'));
  const rawCardY = finitePos(safeProp(browserCard, 'y'));
  const cardX = rawCardX !== null ? Math.round(rawCardX) : 120;
  const cardY = rawCardY !== null ? Math.round(rawCardY) : 80;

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
