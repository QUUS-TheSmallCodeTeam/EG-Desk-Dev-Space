// W11 (EGDESK_UNIFIED_DEBUG_DRAWER, default off): pure viewmodel and non-sensitive
// filter for the power-user unified hidden debug drawer.
// Organizes diagnostics into <= 4 tabs:
//   1) ontology    : World / Ontology Debug (linked to Map V2 3-col view, lint, change log, revert)
//   2) context     : Execution Context & Decision Trace (attached Board/cards/memories + excluded reasons)
//   3) runtime     : Engine / MCP / Resource Status (P7 strict: unmeasured != 0, zero sensitive values)
//   4) diagnostics : Recovery / Bridge Diagnostics (schemaMatch, connection, recent recovery/errors)

import { COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';
import { collectProhibitedRecords, filterProhibitedGraph } from './EGDeskOntologyMapV2.sys.mjs';

export const UNIFIED_DEBUG_DRAWER_FLAG = 'EGDESK_UNIFIED_DEBUG_DRAWER';
export const UNIFIED_DEBUG_DRAWER_CAPABILITY = 'unifiedDebugDrawer';
export const UNIFIED_DEBUG_DRAWER_ROOT_CLASS = 'egd-unified-debug-drawer';

export const UNIFIED_DEBUG_DRAWER_TABS = Object.freeze([
  'ontology',
  'context',
  'runtime',
  'diagnostics',
]);

// Single frozen constant holding all new user-facing copy for W11.
export const UNIFIED_DEBUG_DRAWER_COPY = Object.freeze({
  drawerTitle: '진단 서랍',
  drawerSubtitle: '파워유저 전용 숨김 진단 층',
  drawerAriaLabel: '진단 서랍',
  tablistAriaLabel: '진단 탭',
  triggerLabel: '진단',
  triggerTitle: '진단 서랍 열기 (Alt+Shift+D)',
  triggerAriaLabel: '진단 서랍 열기',
  openFromDetailLabel: '진단 서랍에서 보기',
  refreshLabel: '새로고침',
  closeLabel: '닫기',
  closeAriaLabel: '진단 서랍 닫기',
  keyboardHint: '화살표 좌우로 탭 이동 · Esc로 닫기',
  unmeasured: '미측정',
  none: '없음',
  redactedPath: '비공개 경로 숨김',
  redactedSecret: '비공개 값 숨김',
  redactedPrivateItem: '비공개 항목',
  tabs: Object.freeze({
    ontology: '온톨로지 진단',
    context: '실행 맥락 · 결정',
    runtime: '엔진 · MCP · 자원',
    diagnostics: '복구 · 브리지',
  }),
  ontology: Object.freeze({
    heading: '온톨로지 진단',
    openOntologyCard: '기억 지도 카드 열기',
    mapV2Mounted: 'Map V2 3열 표 · 린트 · 변경 로그 연동됨',
    mapV2Unavailable: '열린 기억 지도 그래프가 아직 없습니다. 기억 지도 카드를 열면 Map V2 표·린트·변경 로그·되돌리기가 여기에 연결됩니다.',
    summaryLabels: Object.freeze({
      subjects: '주체',
      facts: '사실',
      logs: '변경 로그',
      lintFindings: '린트 항목',
      revertable: '되돌리기 가능',
    }),
  }),
  context: Object.freeze({
    heading: '실행 맥락 · 결정 트레이스',
    roomLabel: '현재 대화 · 보드',
    attachedHeading: '이번 턴에 붙은 맥락',
    excludedHeading: '제외 · 누락된 항목',
    decisionHeading: '결정 트레이스',
    missingRun: '선택한 실행 자료가 없습니다.',
    emptyAttached: '이번 턴에 연결된 카드·기억 맥락이 없습니다.',
    emptyExcluded: '제외되거나 누락된 항목이 없습니다.',
    emptyDecisions: '기록된 결정 트레이스가 없습니다.',
    statusAttached: '포함',
    statusExcluded: '제외',
    kinds: Object.freeze({
      board: '보드',
      browser: '브라우저 카드',
      file: '파일 카드',
      memo: '메모 카드',
      memory: '기억 · 온톨로지',
      attachment: '첨부 자료',
      other: '맥락 항목',
    }),
    reasons: Object.freeze({
      unselected: '사용자가 이번 턴 대상으로 선택하지 않음',
      opaque: '인증·로그인·민감 페이지로 읽기 차단됨',
      privateDom: '비공개 영역으로 내용 제외됨',
      interactBlocked: '읽기 전용 MCP 정책으로 쓰기·조작 권한 차단됨',
      claudeBrowserExcluded: 'Claude 엔진 경로에서는 브라우저 라이브 도구를 붙이지 않음',
      unverifiedReceipt: '전달 영수증 검증 전이라 제외됨',
      boundedScope: '기존 실행 범위 제한이 유지됨',
      unknown: '사유 미기록',
    }),
  }),
  runtime: Object.freeze({
    heading: '엔진 · MCP · 자원 상태',
    enginesHeading: '대화 엔진 · 상주 세션',
    mcpHeading: 'MCP 읽기 · 차단 카운터',
    inheritedMcpHeading: '연결된 MCP 서버',
    resourcesHeading: '호스트 자원 상태',
    emptyEngines: '보고된 엔진 상태가 없습니다.',
    emptyInheritedMcp: '보고된 MCP 서버가 없습니다.',
    residentSessionsLabel: '상주 세션',
    versionLabel: '버전',
    resumeLabel: '세션 재개',
    statusLabels: Object.freeze({
      ready: '준비됨',
      loginRequired: COMMON_STATUS_COPY.loginRequired,
      offline: '오프라인',
      notInstalled: '미설치',
      versionUnsupported: '버전 미지원',
      decisionPending: '대기 중',
      disabled: '비활성',
      error: '오류',
      unmeasured: '미측정',
    }),
    mcpLabels: Object.freeze({
      enabled: '카드 MCP 활성',
      calls: '총 호출',
      allowed: '읽기 허용',
      rejected: '도구 거부',
      unsupportedMethods: '미지원 메서드',
      authFailed: '논스 인증 실패',
      listCards: '카드 목록 읽기',
      readCard: '카드 내용 읽기',
      liveObserved: '라이브 관찰 성공',
      liveOpaqueBlocked: '민감·불투명 차단',
      liveFailed: '라이브 관찰 실패',
      permApproved: '읽기 자동 허용',
      permDenied: '권한 자동 거부',
    }),
    resourceLabels: Object.freeze({
      cpu: 'CPU',
      memory: 'RAM (메모리)',
      disk: '디스크 공간',
      network: '네트워크',
    }),
    yes: '켜짐',
    no: '꺼짐',
  }),
  diagnostics: Object.freeze({
    heading: '복구 · 브리지 진단',
    connectionHeading: '브리지 연결 · 스키마',
    errorKinds: Object.freeze({ reset: '연결 끊김 (ECONNRESET)', timeout: '응답 시간 초과 (ETIMEDOUT)', timedOut: '응답 시간 초과 (timed out)' }),
    recoveryHeading: '최근 복구 · 오류 요약',
    openRecoveryAction: '복구 기록 열기',
    labels: Object.freeze({
      connection: '연결 상태',
      schemaMatch: '스키마 일치 (schemaMatch)',
      protocolVersion: '프로토콜 버전',
      buildMismatch: '오버레이-브리지 일치',
      latency: '최근 응답 지연',
      failures: '연속 연결 실패',
      deskStorage: '책상 저장소',
      reconnectState: '앱 서버 재연결',
      recoveryRecords: '복구 시점 수',
    }),
    values: Object.freeze({
      connected: '연결됨',
      disconnected: '연결 끊김',
      matched: '일치',
      mismatched: '불일치',
      ready: '준비됨',
      unavailable: '사용 불가',
      ok: '정상',
      attention: '주의 필요',
      noErrors: '최근 오류 요약이 없습니다.',
      noRecovery: '기록된 복구 시점이 없습니다.',
    }),
  }),
});

const SENSITIVE_KEY_TOKENS = new Set([
  'token', 'secret', 'password', 'passwd', 'pwd', 'cookie', 'cookies',
  'authorization', 'authheader', 'apikey', 'accesstoken', 'refreshtoken',
  'oauth', 'credential', 'credentials', 'privatekey', 'sessionsecret',
  'nonce', 'bearer', 'keychain',
]);
const TOKEN_COUNTER_QUALIFIERS = new Set([
  'input', 'output', 'total', 'max', 'min', 'prompt', 'completion', 'cached', 'cache', 'reasoning',
  'used', 'remaining', 'context', 'new', 'num', 'n',
]);
const SENSITIVE_KEY_COMPOUND_RE = /(?:^|_)(?:api_key|auth_header|access_token|refresh_token|private_key|session_secret|secret_key|x_egdesk_mcp_nonce)s?(?:$|_)/;
const INLINE_SECRET_SOURCE =
  String.raw`(?:-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)` +
  String.raw`|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}` +
  String.raw`|\bBasic\s+[A-Za-z0-9+/=_-]{6,}` +
  String.raw`|\bDigest\s+(?:[A-Za-z0-9_.-]+\s*=\s*(?:\\"(?:[^"\\]|\\.)*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;"]+)(?:\s*,\s*)?)+` +
  String.raw`|\b(?:sk|pk|rk|whsec|ghp|gho|ghu|ghs|ghr|AIza)[-_A-Za-z0-9]{12,}\b` +
  String.raw`|\bgithub_pat_[A-Za-z0-9_]{20,}\b` +
  String.raw`|\bxox[abprs]-[A-Za-z0-9-]{10,}\b` +
  String.raw`|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b` +
  String.raw`|(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{12,}(?![A-Za-z0-9._-])` +
  String.raw`|(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])` +
  String.raw`|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)`;
const INLINE_SECRET_RE = new RegExp(INLINE_SECRET_SOURCE, 'gi');
const INLINE_SECRET_TEST_RE = new RegExp(INLINE_SECRET_SOURCE, 'i');
const KO_SECRET_LABELS = [
  '비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키',
];
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const KO_SENSITIVE_KV_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(${[...new Set(KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!비공개\\s)([^\\s,;'"\`{}\\[\\]]+)`,
  'g',
);
const KO_SENSITIVE_KEY_RE = /(?:비밀번호|패스워드|비번|암호|인증번호|인증키|시크릿|비밀키|^토큰$)/;
const SENSITIVE_PATH_RE = /(?:(?<=")(?:\/(?:Users|home)\/|~\/|[A-Za-z]:\\Users\\)[^"\r\n]+(?=")|(?<=')(?:\/(?:Users|home)\/|~\/|[A-Za-z]:\\Users\\)[^'\r\n]+(?=')|(?<=`)(?:\/(?:Users|home)\/|~\/|[A-Za-z]:\\Users\\)[^`\r\n]+(?=`)|(?:\/(?:Users|home)\/|(?:^|(?<=[\s"'`(=,:]))~\/)(?:[^\s"'`,;:()[\]=/\\]+(?:[ \t]+[^\s"'`,;:()[\]=/\\]+){0,4}\/)*[^\s"'`,;)]+|[A-Za-z]:\\Users\\(?:[^\s"'`,;:()[\]=/\\]+(?:[ \t]+[^\s"'`,;:()[\]=/\\]+){0,4}\\)*[^\s"'`,;)]+|(?:^|(?<=[\s"'`,;)]))[^\s"'`,;)]*(?:cookies\.sqlite|credentials\.json|keychain|\.env(?:\.local)?)\b)/gi;
const SENSITIVE_PATH_TEST_RE = new RegExp(SENSITIVE_PATH_RE.source, 'i');
const OPAQUE_HOST_RE = /(?:^|\.)(?:accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|auth0\.com|okta\.com|appleid\.apple\.com|id\.atlassian\.com|sso\.|signin\.|login\.|auth\.)/i;
const OPAQUE_PATH_RE = /(?:^|\/)(?:login|signin|sign-in|sign_in|logout|oauth|oauth2|authorize|sso|auth|authenticate|password|passwd|reset-password|2fa|mfa|totp|billing|checkout|payment|payments|wallet|bank|banking|credit-card|account\/security)(?:\.[a-z0-9]{1,6})?(?:\/|$)/i;
const SENSITIVE_QUERY_KEY_RE = /(?:token|secret|key|auth|code|session|pass|pwd|cookie|sig|signature|nonce|state|credential|jwt|bearer)/i;
const SENSITIVE_PATH_SEGMENT_KEY_RE = /^(?:token|tokens|secret|secrets|api[-_]?key|api[-_]?keys|access[-_]?token|refresh[-_]?token|session|sessions|credential|credentials|nonce|bearer|keychain|private[-_]?key)$/i;
const PRIVATE_MARKER_SOURCE = String.raw`(?:\[data-private\]|\[data-sensitive\]|data-private|data-sensitive|BROWSER_CARD_OPAQUE)`;
const PRIVATE_MARKER_RE = new RegExp(PRIVATE_MARKER_SOURCE, 'gi');
const PRIVATE_MARKER_TEST_RE = new RegExp(PRIVATE_MARKER_SOURCE, 'i');
const SENSITIVE_INLINE_KEY_PATTERN = String.raw`(?<![A-Za-z0-9_.-])(?=[A-Za-z0-9_.-]*?(?:token|secret|password|passwd|pwd|api[-_]?key|cookie|nonce|authorization|credential|bearer|private[-_]?key))[A-Za-z0-9_.-]+`;
const MULTI_COOKIE_HEADER_RE = /\b((?:set-)?cookies?)\s*[:=]\s*([^\s,;'"`{}[\]]+(?:\s*;\s*(?:[^\s,;'"`{}[\]]+=[^\s,;'"`{}[\]]*|HttpOnly|Secure|Partitioned))+;?)/gi;
const QUOTED_SENSITIVE_KV_RE = new RegExp(
  String.raw`(?:\\?["'` + '`' + String.raw`])?(` + SENSITIVE_INLINE_KEY_PATTERN + String.raw`)(?:\\?["'` + '`' + String.raw`])?\s*[:=]\s*(?:\\"(?:[^"\\]|\\.)*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|` + '`' + String.raw`(?:[^` + '`' + String.raw`\\]|\\.)*` + '`' + String.raw`)`,
  'gi',
);
const AUTH_HEADER_RE = /\b(authorization)\s*[:=]\s*(?:(?:Bearer|Basic)\s+[^\s,;'"`{}[\]]+|Digest\s+(?:[A-Za-z0-9_.-]+\s*=\s*(?:\\"(?:[^"\\]|\\.)*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;"]+)(?:\s*,\s*)?)+|[A-Za-z][A-Za-z0-9_-]*\s+[^\s,;'"`{}[\]]+)/gi;
const PLAIN_SENSITIVE_KV_RE = new RegExp(
  String.raw`(?:\\?["'` + '`' + String.raw`])?(` + SENSITIVE_INLINE_KEY_PATTERN + String.raw`)(?:\\?["'` + '`' + String.raw`])?\s*[:=]\s*([^\s,;'"` + '`' + String.raw`{}[\]]+)`,
  'gi',
);

function safeDecode(text) {
  let out = String(text ?? '');
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(out);
      if (next === out) break;
      out = next;
    } catch {
      break;
    }
  }
  return out;
}

// W17 (same flag EGDESK_UNIFIED_DEBUG_DRAWER, no new flag): the scattered diagnostic/debug entry points open the
// matching tab of this drawer while it is on. Entry id -> drawer tab. Every entry keeps its earlier surface as a fallback.
export const UNIFIED_DEBUG_ENTRY_TABS = Object.freeze({
  recovery: 'diagnostics', // top bar 복구 기록
  deskWork: 'runtime', // top bar Desk 작업 menu
  answerActivity: 'context', // chat answer 기록 link
  ontologyDebug: 'ontology', // ontology card [디버그] switch
});

// Single frozen constant holding all new user-facing copy for W17.
export const UNIFIED_DEBUG_ENTRY_COPY = Object.freeze({
  deskMenuLabel: '진단 서랍 열기…',
  deskMenuTitle: '엔진·연결·자원 상태를 진단 서랍에서 보기',
  activityFallbackLabel: '이 답변의 활동 기록 열기',
});

export function unifiedDebugEntryTab(entryId) {
  return Object.hasOwn(UNIFIED_DEBUG_ENTRY_TABS, entryId) ? UNIFIED_DEBUG_ENTRY_TABS[entryId] : null;
}

export function unifiedDebugDrawerEnabled(bridgeState) {
  return bridgeState?.capabilities?.[UNIFIED_DEBUG_DRAWER_CAPABILITY] === true;
}

export function isSensitiveKey(key) {
  if (typeof key !== 'string' || !key.trim()) return false;
  const nfcKey = key.trim().normalize('NFC');
  if (KO_SENSITIVE_KEY_RE.test(nfcKey)) return true;
  const normalized = nfcKey
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[-.\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  if (!normalized) return false;
  if (SENSITIVE_KEY_COMPOUND_RE.test(normalized)) return true;
  const parts = normalized.split('_');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part && SENSITIVE_KEY_TOKENS.has(part)) return true;
    // Plural forms (tokens, secrets, passwords, refreshTokens). A counter such as inputTokens/maxTokens stays readable.
    if (part && part.length > 3 && part.endsWith('s') && SENSITIVE_KEY_TOKENS.has(part.slice(0, -1))) {
      if (part === 'tokens' && TOKEN_COUNTER_QUALIFIERS.has(parts[i - 1])) continue;
      return true;
    }
  }
  return false;
}

export function isSensitivePath(text) {
  if (typeof text !== 'string' || !text) return false;
  return SENSITIVE_PATH_TEST_RE.test(text);
}

export function isOpaqueOrPrivateUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  const trimmed = rawUrl.trim();
  if (/^(?:file|chrome|about|javascript|data|blob):/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    const host = parsed.hostname.toLowerCase();
    const decodedPath = safeDecode(parsed.pathname);
    const decodedHash = safeDecode(parsed.hash);
    if (OPAQUE_HOST_RE.test(host)) return true;
    if (OPAQUE_PATH_RE.test(decodedPath) || OPAQUE_PATH_RE.test(decodedHash)) return true;
    return false;
  } catch {
    return isSensitivePath(trimmed);
  }
}

function sanitizeDebugUrlPathname(rawPathname) {
  if (typeof rawPathname !== 'string' || !rawPathname) return '';
  const decoded = safeDecode(rawPathname);
  const pathMasked = decoded.replace(SENSITIVE_PATH_RE, `/${UNIFIED_DEBUG_DRAWER_COPY.redactedPath}`);
  const segments = pathMasked.split('/');
  const out = [];
  let redactNext = false;
  for (let i = 0; i < segments.length; i += 1) {
    let seg = segments[i];
    if (!seg) {
      out.push(seg);
      continue;
    }
    if (seg === UNIFIED_DEBUG_DRAWER_COPY.redactedPath) {
      out.push(seg);
      redactNext = false;
      continue;
    }
    if (redactNext) {
      out.push(UNIFIED_DEBUG_DRAWER_COPY.redactedSecret);
      redactNext = false;
      continue;
    }
    if (INLINE_SECRET_TEST_RE.test(seg)) {
      out.push(seg.replace(INLINE_SECRET_RE, UNIFIED_DEBUG_DRAWER_COPY.redactedSecret));
      continue;
    }
    if (SENSITIVE_PATH_TEST_RE.test(seg)) {
      out.push(UNIFIED_DEBUG_DRAWER_COPY.redactedPath);
      continue;
    }
    seg = seg.replace(
      /(^|[;,:])(?=[A-Za-z0-9_.-]*?(?:token|secret|key|auth|session|pass|pwd|cookie|sig|nonce|credential|jwt|bearer))([A-Za-z0-9_.-]+)=([^;,:]+)/gi,
      (_m, sep, k) => `${sep}${k}=${UNIFIED_DEBUG_DRAWER_COPY.redactedSecret}`,
    );
    out.push(seg);
    if (SENSITIVE_PATH_SEGMENT_KEY_RE.test(seg)) {
      redactNext = true;
    }
  }
  return out.join('/');
}

export function sanitizeDebugUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  if (isOpaqueOrPrivateUrl(trimmed)) return UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem;
    }
    // Strip userinfo, fragment, and sensitive query parameters; never leak credentials.
    const safeParams = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      if (SENSITIVE_QUERY_KEY_RE.test(k) || INLINE_SECRET_TEST_RE.test(v) || SENSITIVE_PATH_TEST_RE.test(v)) continue;
      safeParams.push(k);
    }
    const safePath = sanitizeDebugUrlPathname(parsed.pathname);
    const base = `${parsed.origin}${safePath}`;
    return safeParams.length > 0 ? `${base}?[${safeParams.slice(0, 4).join(',')}]` : base;
  } catch {
    return UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem;
  }
}

function structuredDebugText(value, maxLen, depth) {
  if (depth > 4) return UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
  try {
    let parsed = value;
    while (typeof parsed === 'string') {
      if (depth++ > 4 || parsed.length > 65536) return UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
      parsed = JSON.parse(parsed);
    }
    if (!parsed || typeof parsed !== 'object') return UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
    const text = JSON.stringify(sanitizeDebugValue(parsed, depth));
    return text.length > maxLen ? text.slice(0, maxLen - 1) + '…' : text;
  } catch { return UNIFIED_DEBUG_DRAWER_COPY.redactedSecret; }
}

function diagnosticErrorKind(value) {
  // Emit only canonical labels, never a substring of the input or its arguments.
  const kinds = UNIFIED_DEBUG_DRAWER_COPY.diagnostics.errorKinds;
  if (/\bECONNRESET\b/.test(value)) return kinds.reset;
  if (/\bETIMEDOUT\b/.test(value)) return kinds.timeout;
  if (/\btimed out\b/i.test(value)) return kinds.timedOut;
  return UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
}

const SAFE_DIAGNOSTIC_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/;
const DIAGNOSTIC_SENSITIVE_KEY_RE = /(?:token|secret|password|passwd|pwd|passphrase|cookie|authorization|auth[-_]?header|api[-_]?key|oauth|credential|private[-_]?key|nonce|bearer|keychain|jwt)/i;
const ARRAY_BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get;
const SHARED_ARRAY_BUFFER_BYTE_LENGTH = typeof SharedArrayBuffer === 'function'
  ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')?.get
  : null;

function isSafeDiagnosticKey(key) {
  if (typeof key !== 'string' || !SAFE_DIAGNOSTIC_KEY_RE.test(key)) return false;
  if (isSensitiveKey(key)) return false;
  if (DIAGNOSTIC_SENSITIVE_KEY_RE.test(key)) return false;
  if (INLINE_SECRET_TEST_RE.test(key)) return false;
  if (SENSITIVE_PATH_TEST_RE.test(key)) return false;
  if (PRIVATE_MARKER_TEST_RE.test(key)) return false;
  return true;
}

function isBinaryBuffer(item) {
  if (ArrayBuffer.isView(item)) return true;
  const tag = Object.prototype.toString.call(item);
  if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') return true;
  if (ARRAY_BUFFER_BYTE_LENGTH) {
    try { ARRAY_BUFFER_BYTE_LENGTH.call(item); return true; } catch {}
  }
  if (SHARED_ARRAY_BUFFER_BYTE_LENGTH) {
    try { SHARED_ARRAY_BUFFER_BYTE_LENGTH.call(item); return true; } catch {}
  }
  return false;
}

function isErrorLike(item) {
  return (typeof Error.isError === 'function' && Error.isError(item))
    || Object.prototype.toString.call(item) === '[object Error]';
}

function diagnosticErrorText(value) {
  const hidden = UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
  let remaining = 128;
  function visit(item, depth) {
    if (depth > 16 || --remaining < 0) return hidden;
    if (typeof item === 'string') {
      if (item.length > 65536) return hidden;
      if (!/^\s*[\[{"]/.test(item)) return diagnosticErrorKind(item);
      try { return visit(JSON.parse(item), depth + 1); } catch { return hidden; }
    }
    if (Array.isArray(item)) return item.slice(0, 32).map(child => visit(child, depth + 1));
    if (item && typeof item === 'object') {
      if (isBinaryBuffer(item) || (item.type === 'Buffer' && Array.isArray(item.data))) return hidden;
      if (isErrorLike(item)) {
        const msg = item.message ? visit(item.message, depth + 1) : hidden;
        if (msg !== hidden) return msg;
        const code = item.code ? visit(item.code, depth + 1) : hidden;
        if (code !== hidden) return code;
        if (item.cause != null) return visit(item.cause, depth + 1);
        return hidden;
      }
      const safe = Object.create(null);
      for (const key of Object.keys(item).slice(0, 32)) {
        if (isSafeDiagnosticKey(key)) safe[key] = visit(item[key], depth + 1);
      }
      return safe;
    }
    if (item === null || typeof item === 'boolean' || Number.isFinite(item)) return item;
    return hidden;
  }
  try {
    const safe = visit(value, 0);
    if (typeof safe === 'string') return safe;
    if (safe === null || typeof safe !== 'object') return hidden;
    const text = JSON.stringify(safe);
    return text.length > 200 ? text.slice(0, 199) + '…' : text;
  } catch { return hidden; }
}

function safeTruncateDebug(text, maxLen) {
  if (text.length <= maxLen) return text;
  let cut = Math.max(1, maxLen - 1);
  if (cut > 0 && cut < text.length) {
    const hi = text.charCodeAt(cut - 1);
    const lo = text.charCodeAt(cut);
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) cut -= 1;
  }
  return `${text.slice(0, cut).trimEnd()}…`;
}

export function sanitizeDebugText(value, maxLen = 200, depth = 0) {
  if (value == null) return '';
  if (typeof value === 'object' || (typeof value === 'string' && /^\s*[[{"]/.test(value))) return structuredDebugText(value, maxLen, depth);
  let text = String(value)
    .replace(/[\u0080-\u009f\u202a-\u202e\u2066-\u2069]+/g, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
  if (!text) return '';
  if (PRIVATE_MARKER_TEST_RE.test(text)) {
    text = text.replace(PRIVATE_MARKER_RE, UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem);
  }
  // Strip any inline URL query/fragment/userinfo/path secrets inside free text.
  text = text.replace(/https?:\/\/[^\s"'`<>)]+/gi, (match) => {
    const cleaned = sanitizeDebugUrl(match);
    return cleaned || UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem;
  });
  // Strip Authorization headers (Bearer / Basic / Digest / custom schemes), multi-cookie headers, and inline secrets first.
  text = text.replace(AUTH_HEADER_RE, (_m, k) => `${k}=${UNIFIED_DEBUG_DRAWER_COPY.redactedSecret}`);
  text = text.replace(MULTI_COOKIE_HEADER_RE, (_m, k) => `${k}=${UNIFIED_DEBUG_DRAWER_COPY.redactedSecret}`);
  text = text.replace(INLINE_SECRET_RE, UNIFIED_DEBUG_DRAWER_COPY.redactedSecret);
  text = text.replace(SENSITIVE_PATH_RE, UNIFIED_DEBUG_DRAWER_COPY.redactedPath);
  // Strip quoted or JSON-serialized sensitive key/value pairs (including escaped JSON strings).
  text = text.replace(QUOTED_SENSITIVE_KV_RE, (_m, k) => `${k}=${UNIFIED_DEBUG_DRAWER_COPY.redactedSecret}`);
  // Strip plain unquoted key=value / key: value pairs where key looks sensitive.
  text = text.replace(PLAIN_SENSITIVE_KV_RE, (_m, k) => `${k}=${UNIFIED_DEBUG_DRAWER_COPY.redactedSecret}`);
  text = text.replace(KO_SENSITIVE_KV_RE, (_m, k) => `${k}=${UNIFIED_DEBUG_DRAWER_COPY.redactedSecret}`);
  if (text.length > maxLen) return safeTruncateDebug(text, maxLen);
  return text;
}

export function sanitizeDebugValue(value, depth = 0) {
  if (depth > 4) return UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
  if (value == null) return null;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return typeof value === 'number' && !Number.isFinite(value) ? null : value;
  }
  if (typeof value === 'string') return sanitizeDebugText(value, 220, depth);
  if (Array.isArray(value)) {
    return value.slice(0, 32).map(item => {
      try { return sanitizeDebugValue(item, depth + 1); } catch { return UNIFIED_DEBUG_DRAWER_COPY.redactedSecret; }
    });
  }
  if (typeof value === 'object') {
    const out = {};
    let keys;
    try { keys = Object.keys(value).slice(0, 64); } catch { return out; }
    for (const k of keys) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype' || isSensitiveKey(k)) continue;
      let v;
      try { v = value[k]; } catch { continue; }
      if (k === 'url' || k === 'uri' || k === 'href') {
        out[k] = sanitizeDebugUrl(v);
      } else {
        out[k] = sanitizeDebugValue(v, depth + 1);
      }
    }
    return out;
  }
  return null;
}

// P7 strict metric formatter: never converts unmeasured / null / warming / error to 0.
export function formatMetricNumber(value, { unit = '', status = 'ok', decimals = 0 } = {}) {
  if (status !== 'ok') {
    return { measured: false, value: null, text: UNIFIED_DEBUG_DRAWER_COPY.unmeasured };
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { measured: false, value: null, text: UNIFIED_DEBUG_DRAWER_COPY.unmeasured };
  }
  const safeDecimals = typeof decimals === 'number' && Number.isFinite(decimals)
    ? Math.max(0, Math.min(20, Math.trunc(decimals)))
    : 0;
  const rounded = safeDecimals > 0 ? Number(value.toFixed(safeDecimals)) : Math.round(value);
  const text = unit ? `${rounded}${unit}` : String(rounded);
  return { measured: true, value: rounded, text };
}

export function formatByteSize(bytes, { status = 'ok' } = {}) {
  if (status !== 'ok' || typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return { measured: false, value: null, text: UNIFIED_DEBUG_DRAWER_COPY.unmeasured };
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  const text = idx === 0 ? `${Math.round(val)} ${units[idx]}` : `${val.toFixed(1)} ${units[idx]}`;
  return { measured: true, value: bytes, text };
}

function formatCountOrUnmeasured(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return { measured: true, value, text: String(value) };
  }
  return { measured: false, value: null, text: UNIFIED_DEBUG_DRAWER_COPY.unmeasured };
}

function safeItemLabel(item) {
  const isPrivate = item?.opaque === true
    || item?.private === true
    || item?.isPrivate === true
    || item?.sensitive === true
    || item?.dataPrivate === true
    || item?.reason === 'opaque'
    || item?.reason === 'privateDom'
    || item?.code === 'BROWSER_CARD_OPAQUE'
    || isOpaqueOrPrivateUrl(item?.url || item?.uri || item?.sourceRef?.uri);
  if (isPrivate) return UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem;
  const raw = item?.label || item?.title || item?.name || item?.subjectLabel || item?.id || '';
  const cleaned = sanitizeDebugText(raw, 120);
  return cleaned || UNIFIED_DEBUG_DRAWER_COPY.tabs.context;
}

function resolveContextReason(rawReason) {
  if (!rawReason) return UNIFIED_DEBUG_DRAWER_COPY.context.reasons.unknown;
  const key = String(rawReason).trim();
  if (Object.hasOwn(UNIFIED_DEBUG_DRAWER_COPY.context.reasons, key)) {
    return UNIFIED_DEBUG_DRAWER_COPY.context.reasons[key];
  }
  return sanitizeDebugText(key, 140) || UNIFIED_DEBUG_DRAWER_COPY.context.reasons.unknown;
}

function resolveContextKind(rawKind) {
  const key = String(rawKind || '').toLowerCase();
  if (key === 'board' || key === 'place') return UNIFIED_DEBUG_DRAWER_COPY.context.kinds.board;
  if (key === 'browser' || key === 'tab') return UNIFIED_DEBUG_DRAWER_COPY.context.kinds.browser;
  if (key === 'file' || key === 'document') return UNIFIED_DEBUG_DRAWER_COPY.context.kinds.file;
  if (key === 'memo' || key === 'note') return UNIFIED_DEBUG_DRAWER_COPY.context.kinds.memo;
  if (key === 'memory' || key === 'ontology' || key === 'fact') return UNIFIED_DEBUG_DRAWER_COPY.context.kinds.memory;
  if (key === 'attachment' || key === 'briefing') return UNIFIED_DEBUG_DRAWER_COPY.context.kinds.attachment;
  return UNIFIED_DEBUG_DRAWER_COPY.context.kinds.other;
}

// ---- Tab 1: World / Ontology Debug ----
const ONTOLOGY_NON_SUBJECT_TYPES = new Set([
  'goal', 'working_rule', 'open_question', 'hypothesis', 'person_state', 'present_intent', 'future_option',
  'fact', 'world_correction', 'plan_progress', 'schedule', 'event', 'agent_note',
  'composite_snapshot', 'snapshot', 'world_subject', 'world_part',
  'source_statement', 'statement_source', 'document_claim', 'DocumentCarrier', 'ConceptSense', 'Boundary',
  'place', 'reference', 'projection', 'view', 'view_model', 'meta_model', 'facet', 'primary_axis',
  'representative', 'relation_map', 'schema', 'index', 'implementation_plan', 'primitive', 'operation',
  'output', 'action', 'actor', 'architecture', 'world', 'reality',
]);

const ONTOLOGY_FACT_TYPES = new Set([
  'fact', 'world_correction', 'plan_progress', 'schedule', 'event', 'agent_note',
]);

function countOntologyGraphSubjects(graph) {
  if (!graph || typeof graph !== 'object') return null;
  if (graph.counts?.subjects != null) return graph.counts.subjects;
  if (Array.isArray(graph.subjects)) return graph.subjects.length;
  if (Array.isArray(graph.entities)) return graph.entities.length;
  const hasNodes = Array.isArray(graph.nodes);
  const hasSnapshots = Array.isArray(graph.snapshots);
  if (!hasNodes && !hasSnapshots) return null;

  const nodes = hasNodes ? graph.nodes.filter(n => n && typeof n === 'object') : [];
  const snapshots = hasSnapshots ? graph.snapshots.filter(s => s && typeof s === 'object') : [];
  const occurrences = Array.isArray(graph.occurrences) ? graph.occurrences.filter(o => o && typeof o === 'object') : [];
  const rawLog = Array.isArray(graph.membrainLog) ? graph.membrainLog.filter(e => e && typeof e === 'object') : [];

  const occurrencesByRef = new Map(occurrences.map(o => [o.refId, o]));
  const createdNodeIds = new Set();
  for (const raw of rawLog) {
    for (const item of Array.isArray(raw.added) ? raw.added : []) {
      if (item && typeof item === 'object' && item.collection === 'nodes') {
        const key = typeof item.key === 'string' && item.key.trim()
          ? item.key.trim()
          : (typeof item.record?.id === 'string' && item.record.id.trim() ? item.record.id.trim() : '');
        if (key) createdNodeIds.add(key);
      }
    }
  }

  const subjectIds = new Set();
  const occConceptIds = new Set();

  for (const snap of snapshots) {
    const sid = typeof snap.subjectId === 'string' ? snap.subjectId.trim() : '';
    if (!sid) continue;
    subjectIds.add(sid);
    const rootOcc = occurrencesByRef.get(snap.rootRef)
      || occurrences.find(o => o.snapshotId === snap.snapshotId && !o.parentRef)
      || null;
    if (rootOcc?.conceptId) occConceptIds.add(rootOcc.conceptId);
    for (const occ of occurrences) {
      if (occ.snapshotId === snap.snapshotId && occ.conceptId) occConceptIds.add(occ.conceptId);
    }
  }

  let anonymousCount = 0;
  for (const node of nodes) {
    if (node.type === 'world_subject' || node.type === 'subject') {
      const nid = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '';
      if (nid) subjectIds.add(nid);
      else anonymousCount += 1;
    }
  }

  for (const node of nodes) {
    if (ONTOLOGY_NON_SUBJECT_TYPES.has(node.type) || node.type === 'subject' || node.snapshotId != null) continue;
    const id = typeof node.id === 'string' ? node.id.trim() : '';
    const isDreamOrCreated = id.startsWith('dream-') || createdNodeIds.has(id) || node.scope != null;
    if (!isDreamOrCreated) continue;
    if (occConceptIds.has(id)) continue;
    if (id) subjectIds.add(id);
    else anonymousCount += 1;
  }

  return subjectIds.size + anonymousCount;
}

export function buildOntologyDebugSection(input = {}) {
  const ont = input?.ontology && typeof input.ontology === 'object' ? input.ontology : {};
  const rawGraph = ont.graph && typeof ont.graph === 'object' ? ont.graph : null;
  const prohibited = rawGraph ? collectProhibitedRecords(rawGraph) : null;
  const filteredGraph = rawGraph ? filterProhibitedGraph(rawGraph, prohibited.ids) : null;
  const hadProhibited = Boolean(rawGraph && (
    (prohibited?.ids?.size || 0) > 0
    || (Array.isArray(rawGraph.nodes) && rawGraph.nodes.length !== filteredGraph.nodes.length)
    || (Array.isArray(rawGraph.snapshots) && rawGraph.snapshots.length !== filteredGraph.snapshots.length)
    || (Array.isArray(rawGraph.occurrences) && rawGraph.occurrences.length !== filteredGraph.occurrences.length)
    || (Array.isArray(rawGraph.membrainLog) && rawGraph.membrainLog.length !== filteredGraph.membrainLog.length)
    || (Array.isArray(rawGraph.facts) && rawGraph.facts.length !== (filteredGraph.facts?.length ?? 0))
    || (Array.isArray(rawGraph.lint?.findings) && rawGraph.lint.findings.length !== (filteredGraph.lint?.findings?.length ?? 0))
    || (Array.isArray(rawGraph.lint) && rawGraph.lint.length !== (Array.isArray(filteredGraph.lint) ? filteredGraph.lint.length : 0))
  ));
  const graph = filteredGraph && hadProhibited ? { ...filteredGraph, counts: null } : filteredGraph;
  const model = ont.model && typeof ont.model === 'object' ? ont.model : null;
  const counts = (ont.counts && typeof ont.counts === 'object' ? ont.counts : null)
    || (model?.counts && typeof model.counts === 'object' ? model.counts : null)
    || (graph?.counts && typeof graph.counts === 'object' ? graph.counts : null);
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : null;
  const logs = Array.isArray(graph?.membrainLog) ? graph.membrainLog : null;
  const lintList = Array.isArray(ont.lintFindings)
    ? ont.lintFindings
    : Array.isArray(graph?.lint)
      ? graph.lint
      : Array.isArray(graph?.lint?.findings) ? graph.lint.findings : null;

  const rawSubjectCount = counts?.subjects != null
    ? counts.subjects
    : Array.isArray(ont.subjects) ? ont.subjects.length
      : Array.isArray(ont.entities) ? ont.entities.length
        : Array.isArray(model?.subjects) ? model.subjects.length
          : Array.isArray(model?.entities) ? model.entities.length
            : countOntologyGraphSubjects(graph);
  const subjectCount = formatCountOrUnmeasured(rawSubjectCount);
  const factCount = counts?.facts != null
    ? formatCountOrUnmeasured(counts.facts)
    : Array.isArray(ont.facts) ? formatCountOrUnmeasured(ont.facts.length)
      : Array.isArray(model?.facts) ? formatCountOrUnmeasured(model.facts.length)
        : Array.isArray(graph?.facts) ? formatCountOrUnmeasured(graph.facts.length)
          : nodes ? formatCountOrUnmeasured(nodes.filter(n => ONTOLOGY_FACT_TYPES.has(n?.type)).length)
            : formatCountOrUnmeasured(null);
  const logCount = counts?.totalLogs != null
    ? formatCountOrUnmeasured(counts.totalLogs)
    : logs ? formatCountOrUnmeasured(logs.length) : formatCountOrUnmeasured(null);
  const lintCount = counts?.lintFindings != null
    ? formatCountOrUnmeasured(counts.lintFindings)
    : lintList ? formatCountOrUnmeasured(lintList.length) : formatCountOrUnmeasured(null);
  const revertableCount = logs
    ? formatCountOrUnmeasured(logs.filter(l => l && !l.revertedAt && l.canRevert !== false).length)
    : formatCountOrUnmeasured(ont.revertableCount);

  return {
    tabId: 'ontology',
    hasGraph: Boolean(graph || ont.hasMapV2),
    mapV2Available: Boolean(graph?.mapV2 === true || ont.hasMapV2 === true),
    statusText: (graph?.mapV2 === true || ont.hasMapV2 === true)
      ? UNIFIED_DEBUG_DRAWER_COPY.ontology.mapV2Mounted
      : UNIFIED_DEBUG_DRAWER_COPY.ontology.mapV2Unavailable,
    metrics: [
      { key: 'subjects', label: UNIFIED_DEBUG_DRAWER_COPY.ontology.summaryLabels.subjects, ...subjectCount },
      { key: 'facts', label: UNIFIED_DEBUG_DRAWER_COPY.ontology.summaryLabels.facts, ...factCount },
      { key: 'logs', label: UNIFIED_DEBUG_DRAWER_COPY.ontology.summaryLabels.logs, ...logCount },
      { key: 'lintFindings', label: UNIFIED_DEBUG_DRAWER_COPY.ontology.summaryLabels.lintFindings, ...lintCount },
      { key: 'revertable', label: UNIFIED_DEBUG_DRAWER_COPY.ontology.summaryLabels.revertable, ...revertableCount },
    ],
  };
}

// ---- Tab 2: Execution Context & Decision Trace ----
export function buildExecutionContextTrace(input = {}) {
  const ctx = input?.context && typeof input.context === 'object' ? input.context : {};
  const roomName = sanitizeDebugText(ctx.roomName || ctx.boardName || '', 100) || UNIFIED_DEBUG_DRAWER_COPY.none;
  const engineId = sanitizeDebugText(ctx.engineId || '', 40) || UNIFIED_DEBUG_DRAWER_COPY.unmeasured;

  const attached = [];
  const excluded = [];

  if (ctx.boardAttached === true && ctx.boardName) {
    attached.push({
      id: 'board-context',
      kind: UNIFIED_DEBUG_DRAWER_COPY.context.kinds.board,
      label: sanitizeDebugText(ctx.boardName, 100),
      status: UNIFIED_DEBUG_DRAWER_COPY.context.statusAttached,
      detail: ctx.boardRecentCount != null
        ? `${formatCountOrUnmeasured(ctx.boardRecentCount).text}`
        : null,
    });
  }

  for (const raw of Array.isArray(ctx.attached) ? ctx.attached.slice(0, 40) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const isPrivate = raw.opaque === true || raw.private === true || raw.isPrivate === true || raw.sensitive === true
      || raw.dataPrivate === true || isOpaqueOrPrivateUrl(raw.url || raw.uri || raw.sourceRef?.uri);
    if (isPrivate) {
      excluded.push({
        id: sanitizeDebugText(raw.id || `exc-${excluded.length}`, 60),
        kind: resolveContextKind(raw.kind),
        label: UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem,
        status: UNIFIED_DEBUG_DRAWER_COPY.context.statusExcluded,
        reason: raw.dataPrivate === true
          ? UNIFIED_DEBUG_DRAWER_COPY.context.reasons.privateDom
          : UNIFIED_DEBUG_DRAWER_COPY.context.reasons.opaque,
      });
      continue;
    }
    attached.push({
      id: sanitizeDebugText(raw.id || `att-${attached.length}`, 60),
      kind: resolveContextKind(raw.kind),
      label: safeItemLabel(raw),
      status: UNIFIED_DEBUG_DRAWER_COPY.context.statusAttached,
      detail: raw.detail ? sanitizeDebugText(raw.detail, 120) : (raw.url || raw.uri ? sanitizeDebugUrl(raw.url || raw.uri) : null),
    });
  }

  for (const raw of Array.isArray(ctx.excluded) ? ctx.excluded.slice(0, 40) : []) {
    if (!raw || typeof raw !== 'object') continue;
    excluded.push({
      id: sanitizeDebugText(raw.id || `exc-${excluded.length}`, 60),
      kind: resolveContextKind(raw.kind),
      label: safeItemLabel(raw),
      status: UNIFIED_DEBUG_DRAWER_COPY.context.statusExcluded,
      reason: resolveContextReason(raw.reason || raw.code),
    });
  }

  const decisions = [];
  for (const raw of Array.isArray(ctx.decisions) ? ctx.decisions.slice(0, 30) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const step = sanitizeDebugText(raw.step || raw.kind || raw.event || '', 80) || UNIFIED_DEBUG_DRAWER_COPY.context.kinds.other;
    const outcome = sanitizeDebugText(raw.outcome || raw.decision || raw.status || '', 80) || UNIFIED_DEBUG_DRAWER_COPY.unmeasured;
    const reason = raw.reason ? sanitizeDebugText(raw.reason, 160) : null;
    decisions.push({ step, outcome, reason });
  }

  return {
    tabId: 'context',
    ...(ctx.missingRun ? { missingRun: true } : {}),
    roomName,
    engineId,
    attached,
    excluded,
    decisions,
  };
}

// ---- Tab 3: Engine / MCP / Resource Status (P7 strict) ----
export function buildEngineMcpResourceSection(input = {}) {
  const rawEngines = Array.isArray(input?.engines) ? input.engines : [];
  const engines = rawEngines.slice(0, 8).map((eng) => {
    const id = sanitizeDebugText(eng?.id || '', 40) || 'unknown';
    const label = sanitizeDebugText(eng?.label || id, 60) || id;
    const statusKey = typeof eng?.status === 'string' && Object.hasOwn(UNIFIED_DEBUG_DRAWER_COPY.runtime.statusLabels, eng.status)
      ? eng.status
      : 'unmeasured';
    const statusLabel = UNIFIED_DEBUG_DRAWER_COPY.runtime.statusLabels[statusKey];
    const version = typeof eng?.version === 'string' && eng.version.trim()
      ? sanitizeDebugText(eng.version, 40)
      : UNIFIED_DEBUG_DRAWER_COPY.unmeasured;

    const rt = eng?.runtime && typeof eng.runtime === 'object' ? eng.runtime : null;
    const resident = rt ? formatCountOrUnmeasured(rt.residentProcesses) : formatCountOrUnmeasured(null);
    const limit = rt && typeof rt.residentLimit === 'number' && rt.residentLimit > 0
      ? formatCountOrUnmeasured(rt.residentLimit)
      : formatCountOrUnmeasured(null);
    const residentText = resident.measured
      ? (limit.measured ? `${resident.text} / ${limit.text}` : resident.text)
      : UNIFIED_DEBUG_DRAWER_COPY.unmeasured;

    const resume = rt?.resume && typeof rt.resume === 'object' ? {
      enabled: rt.resume.enabled === true,
      lastMode: rt.resume.lastMode ? sanitizeDebugText(rt.resume.lastMode, 40) : null,
      sessionLoad: formatCountOrUnmeasured(rt.resume.counts?.session_load),
      summaryFallback: formatCountOrUnmeasured(rt.resume.counts?.summary_fallback),
    } : null;

    return {
      id,
      label,
      statusKey,
      statusLabel,
      statusReason: eng?.statusReason ? sanitizeDebugText(eng.statusReason, 60) : null,
      version,
      residentMeasured: resident.measured,
      residentText,
      resume,
      isAttention: ['loginRequired', 'offline', 'error', 'versionUnsupported'].includes(statusKey),
    };
  });

  // Extract Antigravity card MCP telemetry (non-sensitive counters only; P7: unmeasured != 0)
  const agy = rawEngines.find(e => e?.id === 'antigravity');
  const mcpRaw = agy?.runtime?.mcp && typeof agy.runtime.mcp === 'object' ? agy.runtime.mcp : (input?.mcp && typeof input.mcp === 'object' ? input.mcp : null);
  const liveRaw = mcpRaw?.live && typeof mcpRaw.live === 'object' ? mcpRaw.live : null;
  const L = UNIFIED_DEBUG_DRAWER_COPY.runtime.mcpLabels;

  const mcpCounters = [
    {
      key: 'enabled',
      label: L.enabled,
      measured: mcpRaw != null && typeof mcpRaw.enabled === 'boolean',
      text: mcpRaw == null || typeof mcpRaw.enabled !== 'boolean'
        ? UNIFIED_DEBUG_DRAWER_COPY.unmeasured
        : (mcpRaw.enabled ? UNIFIED_DEBUG_DRAWER_COPY.runtime.yes : UNIFIED_DEBUG_DRAWER_COPY.runtime.no),
    },
    { key: 'calls', label: L.calls, ...formatCountOrUnmeasured(mcpRaw?.calls) },
    { key: 'allowed', label: L.allowed, ...formatCountOrUnmeasured(mcpRaw?.allowed) },
    { key: 'rejected', label: L.rejected, ...formatCountOrUnmeasured(mcpRaw?.rejected) },
    { key: 'unsupportedMethods', label: L.unsupportedMethods, ...formatCountOrUnmeasured(mcpRaw?.unsupportedMethods) },
    { key: 'authFailed', label: L.authFailed, ...formatCountOrUnmeasured(mcpRaw?.authFailed) },
    { key: 'listCards', label: L.listCards, ...formatCountOrUnmeasured(mcpRaw?.toolCallsByName?.egdesk_list_cards) },
    { key: 'readCard', label: L.readCard, ...formatCountOrUnmeasured(mcpRaw?.toolCallsByName?.egdesk_read_card) },
    { key: 'permApproved', label: L.permApproved, ...formatCountOrUnmeasured(mcpRaw?.permissionAutoApproved) },
    { key: 'permDenied', label: L.permDenied, ...formatCountOrUnmeasured(mcpRaw?.permissionAutoDenied) },
    { key: 'liveObserved', label: L.liveObserved, ...formatCountOrUnmeasured(liveRaw?.enabled === true ? liveRaw.observed : null) },
    { key: 'liveOpaqueBlocked', label: L.liveOpaqueBlocked, ...formatCountOrUnmeasured(liveRaw?.enabled === true ? liveRaw.opaqueBlocked : null) },
    { key: 'liveFailed', label: L.liveFailed, ...formatCountOrUnmeasured(liveRaw?.enabled === true ? liveRaw.failed : null) },
  ];

  // Inherited MCP server list (strictly name, enabled, status; never env/command/paths/secrets)
  const inheritedMcp = (Array.isArray(input?.inheritedMcp) ? input.inheritedMcp : []).slice(0, 20).map(row => ({
    name: sanitizeDebugText(row?.name || '', 80) || UNIFIED_DEBUG_DRAWER_COPY.none,
    enabled: typeof row?.enabled === 'boolean'
      ? (row.enabled ? UNIFIED_DEBUG_DRAWER_COPY.runtime.yes : UNIFIED_DEBUG_DRAWER_COPY.runtime.no)
      : UNIFIED_DEBUG_DRAWER_COPY.unmeasured,
    status: row?.status ? sanitizeDebugText(row.status, 40) : UNIFIED_DEBUG_DRAWER_COPY.unmeasured,
  }));

  // Host resources (P7 strict: only status === 'ok' formats numbers; never 0 for unmeasured)
  const res = input?.resources && typeof input.resources === 'object' ? input.resources : null;
  const cpuFmt = formatMetricNumber(res?.cpu?.percent, { unit: '%', status: res?.cpu?.status });
  const memPctFmt = formatMetricNumber(res?.memory?.percent, { unit: '%', status: res?.memory?.status });
  const memUsedFmt = formatByteSize(res?.memory?.usedBytes, { status: res?.memory?.status });
  const memTotalFmt = formatByteSize(res?.memory?.totalBytes, { status: res?.memory?.status });
  const memText = memPctFmt.measured
    ? (memUsedFmt.measured && memTotalFmt.measured ? `${memPctFmt.text} (${memUsedFmt.text} / ${memTotalFmt.text})` : memPctFmt.text)
    : UNIFIED_DEBUG_DRAWER_COPY.unmeasured;

  const diskPctFmt = formatMetricNumber(res?.disk?.percent, { unit: '%', status: res?.disk?.status });
  const netRxFmt = formatByteSize(res?.network?.rxBytesPerSecond, { status: res?.network?.status });
  const netTxFmt = formatByteSize(res?.network?.txBytesPerSecond, { status: res?.network?.status });
  const netText = netRxFmt.measured && netTxFmt.measured
    ? `${netRxFmt.text}/s / ${netTxFmt.text}/s`
    : UNIFIED_DEBUG_DRAWER_COPY.unmeasured;

  const resources = [
    { key: 'cpu', label: UNIFIED_DEBUG_DRAWER_COPY.runtime.resourceLabels.cpu, measured: cpuFmt.measured, text: cpuFmt.text },
    { key: 'memory', label: UNIFIED_DEBUG_DRAWER_COPY.runtime.resourceLabels.memory, measured: memPctFmt.measured, text: memText },
    { key: 'disk', label: UNIFIED_DEBUG_DRAWER_COPY.runtime.resourceLabels.disk, measured: diskPctFmt.measured, text: diskPctFmt.text },
    { key: 'network', label: UNIFIED_DEBUG_DRAWER_COPY.runtime.resourceLabels.network, measured: netRxFmt.measured && netTxFmt.measured, text: netText },
  ];

  return {
    tabId: 'runtime',
    engines,
    mcpCounters,
    inheritedMcp,
    resources,
  };
}

// ---- Tab 4: Recovery / Bridge Diagnostics ----
export function buildRecoveryBridgeDiagnostics(input = {}) {
  const diag = input?.diagnostics && typeof input.diagnostics === 'object' ? input.diagnostics : {};
  const D = UNIFIED_DEBUG_DRAWER_COPY.diagnostics;

  const connectedKnown = typeof diag.connected === 'boolean';
  const connectionText = !connectedKnown
    ? UNIFIED_DEBUG_DRAWER_COPY.unmeasured
    : (diag.connected ? D.values.connected : D.values.disconnected);

  // schemaMatch: read from explicit schemaMatch, engineConfiguration.schemaMatch, or codex engine versionSupported
  let rawSchemaMatch = diag.schemaMatch;
  if (typeof rawSchemaMatch !== 'boolean' && typeof diag.engineConfiguration?.schemaMatch === 'boolean') {
    rawSchemaMatch = diag.engineConfiguration.schemaMatch;
  }
  if (typeof rawSchemaMatch !== 'boolean' && Array.isArray(input?.engines)) {
    const codex = input.engines.find(e => e?.id === 'codex');
    if (typeof codex?.versionSupported === 'boolean') rawSchemaMatch = codex.versionSupported;
  }
  const schemaMatchKnown = typeof rawSchemaMatch === 'boolean';
  const schemaMatchText = !schemaMatchKnown
    ? UNIFIED_DEBUG_DRAWER_COPY.unmeasured
    : (rawSchemaMatch ? D.values.matched : D.values.mismatched);

  const protocolVersion = typeof diag.protocolVersion === 'number' && Number.isSafeInteger(diag.protocolVersion) && diag.protocolVersion > 0
    ? { measured: true, text: `v${diag.protocolVersion}` }
    : { measured: false, text: UNIFIED_DEBUG_DRAWER_COPY.unmeasured };

  const sourceMismatchKnown = typeof diag.bridgeBuild?.sourceMismatch === 'boolean';
  const buildMismatchText = !sourceMismatchKnown
    ? UNIFIED_DEBUG_DRAWER_COPY.unmeasured
    : (diag.bridgeBuild.sourceMismatch ? D.values.mismatched : D.values.matched);

  const latencyFmt = formatMetricNumber(diag.latencyMs, {
    unit: 'ms',
    status: typeof diag.latencyMs === 'number' && Number.isFinite(diag.latencyMs) && diag.latencyMs >= 0 ? 'ok' : 'unmeasured',
  });

  const failuresFmt = formatCountOrUnmeasured(diag.bridgeFailures);

  const deskStorageKnown = typeof diag.deskStorageReady === 'boolean';
  const deskStorageText = !deskStorageKnown
    ? UNIFIED_DEBUG_DRAWER_COPY.unmeasured
    : (diag.deskStorageReady ? D.values.ready : D.values.unavailable);

  const reconnect = diag.appServerReconnect && typeof diag.appServerReconnect === 'object' ? diag.appServerReconnect : null;
  const reconnectText = reconnect
    ? (reconnect.state ? sanitizeDebugText(reconnect.state, 60) : (reconnect.attempts != null ? `${formatCountOrUnmeasured(reconnect.attempts).text}` : D.values.ok))
    : UNIFIED_DEBUG_DRAWER_COPY.unmeasured;

  const recoveryRecordsFmt = formatCountOrUnmeasured(diag.recoveryRecordCount);

  const rows = [
    { key: 'connection', label: D.labels.connection, measured: connectedKnown, text: connectionText, attention: connectedKnown && !diag.connected },
    { key: 'schemaMatch', label: D.labels.schemaMatch, measured: schemaMatchKnown, text: schemaMatchText, attention: schemaMatchKnown && !rawSchemaMatch },
    { key: 'protocolVersion', label: D.labels.protocolVersion, measured: protocolVersion.measured, text: protocolVersion.text, attention: false },
    { key: 'buildMismatch', label: D.labels.buildMismatch, measured: sourceMismatchKnown, text: buildMismatchText, attention: sourceMismatchKnown && diag.bridgeBuild.sourceMismatch === true },
    { key: 'latency', label: D.labels.latency, measured: latencyFmt.measured, text: latencyFmt.text, attention: false },
    { key: 'failures', label: D.labels.failures, measured: failuresFmt.measured, text: failuresFmt.text, attention: failuresFmt.measured && failuresFmt.value > 0 },
    { key: 'deskStorage', label: D.labels.deskStorage, measured: deskStorageKnown, text: deskStorageText, attention: deskStorageKnown && !diag.deskStorageReady },
    { key: 'reconnectState', label: D.labels.reconnectState, measured: reconnect != null, text: reconnectText, attention: false },
    { key: 'recoveryRecords', label: D.labels.recoveryRecords, measured: recoveryRecordsFmt.measured, text: recoveryRecordsFmt.text, attention: false },
  ];

  const recentErrors = [];
  for (const raw of Array.isArray(diag.recentErrors) ? diag.recentErrors.slice(0, 12) : []) {
    if (!raw) continue;
    const text = diagnosticErrorText(
      typeof raw === 'string' || isErrorLike(raw) || isBinaryBuffer(raw)
        ? raw
        : raw.message || raw.summary || raw.code || raw,
    );
    if (!text) continue;
    recentErrors.push({
      source: ['codex', 'bridge', 'history'].includes(raw?.source) ? raw.source : null,
      text,
    });
  }

  const recentRecoveries = [];
  for (const raw of Array.isArray(diag.recentRecoveries) ? diag.recentRecoveries.slice(0, 12) : []) {
    if (!raw || typeof raw !== 'object') continue;
    recentRecoveries.push({
      time: raw.time ? sanitizeDebugText(raw.time, 40) : UNIFIED_DEBUG_DRAWER_COPY.unmeasured,
      reason: raw.reason ? sanitizeDebugText(raw.reason, 100) : UNIFIED_DEBUG_DRAWER_COPY.none,
      summary: raw.summary ? sanitizeDebugText(raw.summary, 140) : null,
    });
  }

  return {
    tabId: 'diagnostics',
    rows,
    recentErrors,
    recentRecoveries,
    hasAttention: rows.some(r => r.attention) || recentErrors.length > 0,
  };
}

// ---- Keyboard navigation helper for 4-tab roving tabindex ----
export function nextTabForKey(tabIds, currentId, key) {
  const list = Array.isArray(tabIds) && tabIds.length ? tabIds : UNIFIED_DEBUG_DRAWER_TABS;
  if (!list.length) return null;
  const idx = list.indexOf(currentId);
  const safeIdx = idx >= 0 ? idx : 0;
  if (key === 'ArrowRight' || key === 'ArrowDown') return list[(safeIdx + 1) % list.length];
  if (key === 'ArrowLeft' || key === 'ArrowUp') return list[(safeIdx - 1 + list.length) % list.length];
  if (key === 'Home') return list[0];
  if (key === 'End') return list[list.length - 1];
  return null;
}

export function normalizeActiveTab(tabId) {
  return UNIFIED_DEBUG_DRAWER_TABS.includes(tabId) ? tabId : UNIFIED_DEBUG_DRAWER_TABS[0];
}

// ---- Top-level 4-tab viewmodel builder ----
export function buildUnifiedDebugDrawerModel(input = {}) {
  const activeTab = normalizeActiveTab(input?.activeTab);
  const ontology = buildOntologyDebugSection(input);
  const context = buildExecutionContextTrace(input);
  const runtime = buildEngineMcpResourceSection(input);
  const diagnostics = buildRecoveryBridgeDiagnostics(input);

  const tabs = UNIFIED_DEBUG_DRAWER_TABS.map(id => ({
    id,
    label: UNIFIED_DEBUG_DRAWER_COPY.tabs[id],
    selected: id === activeTab,
    tabindex: id === activeTab ? '0' : '-1',
    hasAttention: (id === 'diagnostics' && diagnostics.hasAttention)
      || (id === 'runtime' && runtime.engines.some(e => e.isAttention)),
  }));

  return {
    activeTab,
    tabs,
    sections: {
      ontology,
      context,
      runtime,
      diagnostics,
    },
  };
}
