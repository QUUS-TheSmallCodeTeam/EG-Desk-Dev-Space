// Settings '계정' tab view models (SUB-05, SUB-01): bridge snapshots in, rows
// and confirmation copy out. Pure: no request, no DOM, no credential. The
// screen keeps every actual call (bridge().signOut(), startLogin(),
// refreshAuthStatus(), reconnectNow()) and asks here only what to show.
//
// Sources of truth: /v1/state auth (ChatGPT account, SUB-03), /v1/state
// engines[] rows with profiles[].auth from claude-engine-auth (SUB-08), the
// bridge connection notice (RT-05) and the chat protocol runs (SUB-02). A
// value the bridge did not report reads '확인 안 됨', never a guess.
import { ANTIGRAVITY_UI_TEXT, BRIDGE_PROGRAM_NAME, COMMON_STATUS_COPY, LOGIN_CREDENTIAL_PRIVACY_NOTE, isRunBusy, runsForThread, requestBelongsToThread, usageRingView, withoutBrowserEnglish } from './EGDeskChatState.sys.mjs';
export { ANTIGRAVITY_UI_TEXT };

const EMAIL = /^[^\s@]+@[^\s@]+$/;
const ACCOUNT_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;
const ACCOUNT_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const ACCOUNT_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ACCOUNT_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|Cookie|Set-Cookie|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|비밀번호|패스워드|암호|시크릿|토큰|키|[\u1100-\u11ff])/i;
const ACCOUNT_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const ACCOUNT_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const ACCOUNT_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const ACCOUNT_SECRET_COOKIE_RE = /\b((?:set-)?cookie)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+(?:;\s*(?:[A-Za-z0-9_.-]+(?:=[^\s,;]*)?))*)/gi;
const ACCOUNT_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const ACCOUNT_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const ACCOUNT_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const ACCOUNT_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀번호|패스워드|암호|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|시크릿\s*키|비밀\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

const safeStr = value => {
  if (value === null || value === undefined || typeof value === 'symbol') return '';
  if (typeof value === 'string') return value;
  try { return String(value); } catch { return ''; }
};

function sliceAccountUtf16Safe(str, max) {
  if (typeof str !== 'string' || !str || !(max > 0)) return '';
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function redactAccountSecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !ACCOUNT_SECRET_QUICK_RE.test(value)) return typeof value === 'string' ? value : '';
  let out = value
    .replace(ACCOUNT_SECRET_PEM_RE, placeholder)
    .replace(ACCOUNT_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(ACCOUNT_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(ACCOUNT_SECRET_COOKIE_RE, `$1$2 ${placeholder}`)
    .replace(ACCOUNT_SECRET_JWT_RE, placeholder)
    .replace(ACCOUNT_SECRET_TOKEN_RE, placeholder)
    .replace(ACCOUNT_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(ACCOUNT_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(ACCOUNT_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}

function sanitizeAccountText(value, max = 0) {
  const raw = typeof value === 'string' ? value : '';
  if (!raw) return '';
  const cleaned = redactAccountSecrets(raw.replace(ACCOUNT_UNSAFE_CTRL_RE, '').replace(ACCOUNT_LONE_SURROGATE_RE, '')).trim();
  return max > 0 ? sliceAccountUtf16Safe(cleaned, max) : cleaned;
}

const hasUnsafeAccountChars = value => typeof value === 'string' && (ACCOUNT_UNSAFE_CTRL_RE.test(value) || ACCOUNT_LONE_SURROGATE_RE.test(value));
const text = value => typeof value === 'string' ? value.trim() : '';
const publicEmail = value => {
  const email = text(value);
  if (!email || email.length > 320 || hasUnsafeAccountChars(email) || !EMAIL.test(email)) return null;
  return email;
};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeRead = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

export const SETTINGS_CONNECTION_STATES = Object.freeze(['online', 'checking', 'offline']);

/**
 * Whether the ChatGPT card may show account rows. `bridgeState` is the
 * EGDeskSurfaceState.bridgeConnectionNotice state ('online' | 'mismatch' |
 * 'reconnecting' | 'offline'): quiet reconnects and the first connection are
 * '확인 중', exhausted reconnects are '연결 끊김'. A stale account from before
 * the break is never shown as current.
 */
export function settingsConnectionView({ connected = false, bridgeState = null } = {}) {
  if (connected === true) return { state: 'online', title: null, sub: null, action: null, actionLabel: null };
  if (bridgeState === 'offline') {
    return {
      state: 'offline', title: '연결이 끊겼습니다',
      sub: '이 컴퓨터의 Codex 연결 프로그램에 닿지 않습니다. 마지막으로 본 계정은 지금 상태가 아니므로 표시하지 않습니다.',
      action: 'reconnect', actionLabel: '다시 연결',
    };
  }
  return {
    state: 'checking', title: '연결 확인 중…',
    sub: '이 컴퓨터의 Codex 연결 프로그램에 연결하고 있습니다. 계정과 사용 한도는 연결된 뒤 보여 드립니다.',
    action: null, actionLabel: null,
  };
}

/** ChatGPT account menu rows; nothing while signed out (the card's login button stands alone). */
export function accountMenuItems(auth) {
  if (auth?.isLoggedIn !== true) return [];
  return [
    { id: 'refresh', label: '상태 새로고침', tone: 'default' },
    { id: 'switch', label: '다른 계정으로 로그인', tone: 'default' },
    { id: 'signout', label: '로그아웃', tone: 'danger' },
  ];
}

/**
 * Work a sign-out would interrupt: busy runs and still-unconfirmed sends,
 * per Chat room (helper contract: protocol.runs / protocol.requests).
 */
export function busyRunSummary({ threads = [], protocol = null } = {}) {
  const rows = [];
  const requests = safeRead(() => (object(protocol?.requests) ? Object.values(protocol.requests) : []), []);
  for (const thread of Array.isArray(threads) ? threads : []) {
    if (!object(thread)) continue;
    try {
      const runs = object(protocol?.runs) ? runsForThread(protocol, thread).filter(isRunBusy).length : 0;
      const pending = requests.filter(request => object(request) && requestBelongsToThread(request, thread)
        && ['submitting', 'unconfirmed'].includes(request.status)).length;
      const count = runs + pending;
      if (count > 0) rows.push({ id: thread.id ?? null, title: sanitizeAccountText(thread.title, 80) || '제목 없는 대화', count });
    } catch { /* skip corrupt thread */ }
  }
  return { count: rows.reduce((sum, row) => sum + row.count, 0), threads: rows };
}

export const ACCOUNT_ACTIONS = Object.freeze(['signout', 'switch']);
// Codex CLI, the IDE extension and EG-Desk share one cached ChatGPT login
// (learn.chatgpt.com/docs/auth), so a sign-out here reaches them too.
const SHARED_LOGIN_LINE = '이 컴퓨터의 Codex 로그인을 함께 쓰므로 터미널의 `codex`와 IDE 확장도 같이 로그아웃됩니다.';

function busyLine(busy) {
  const rows = Array.isArray(busy?.threads) ? busy.threads.filter(row => object(row) && text(row.title)) : [];
  const count = Number.isSafeInteger(busy?.count) && busy.count > 0 ? busy.count : rows.reduce((sum, row) => sum + (Number.isSafeInteger(row.count) ? row.count : 0), 0);
  if (count <= 0) return { count: 0, line: '진행 중인 실행은 없습니다.' };
  const names = rows.slice(0, 3).map(row => `'${text(row.title)}'`);
  const more = rows.length > 3 ? ` 외 ${rows.length - 3}개 대화방` : '';
  const where = names.length ? ` (${names.join(', ')}${more})` : '';
  return { count, line: `진행 중인 실행 ${count}개가 중단될 수 있습니다${where}. 끝날 때까지 기다리거나 먼저 중지해 주세요.` };
}

/**
 * The confirmation shown before a sign-out or an account switch: who signs
 * out, what else it reaches, and which running work it would cut. The
 * person decides; nothing switches quietly (HUM-ENGINE-001 settled part).
 */
export function accountActionConfirm(action, { email = null, busy = null } = {}) {
  if (!ACCOUNT_ACTIONS.includes(action)) return null;
  const who = publicEmail(email) ? `${publicEmail(email)} 계정` : '지금 계정';
  const running = busyLine(busy);
  const tone = running.count > 0 ? 'danger' : 'warning';
  if (action === 'signout') {
    return {
      action, tone, busyCount: running.count, title: `${who}에서 로그아웃할까요?`,
      lines: [SHARED_LOGIN_LINE, running.line, '로그아웃한 뒤에는 다시 로그인할 때까지 이 계정의 대화를 이어서 보낼 수 없습니다.'],
      confirmLabel: running.count > 0 ? '그래도 로그아웃' : '로그아웃', cancelLabel: '취소',
    };
  }
  return {
    action, tone, busyCount: running.count, title: '다른 계정으로 로그인할까요?',
    lines: [`${who}에서 먼저 로그아웃한 뒤 ChatGPT 로그인 창을 엽니다. ${SHARED_LOGIN_LINE}`, running.line,
      '진행 중인 실행을 새 계정으로 옮기지 않습니다. 이전 계정의 대화는 그 계정으로 다시 로그인해야 이어집니다.'],
    confirmLabel: running.count > 0 ? '그래도 로그아웃 후 로그인' : '로그아웃 후 로그인', cancelLabel: '취소',
  };
}

/**
 * What the account rows say after the bridge answered a sign-out (and, for a
 * switch, a login start). `auth` is the auth state read back from the bridge;
 * `error` the client's last request error, if any.
 * phase: 'signedOut' (sign-out done, nothing more to do or login still to
 * start) | 'loginStarted' | 'error' | 'unknown' (the bridge still reports a login).
 */
export function accountActionOutcome(action, auth, { error = null, loginStarted = false } = {}) {
  if (!ACCOUNT_ACTIONS.includes(action)) return null;
  const failure = sanitizeAccountText(safeRead(() => error, ''));
  if (failure) {
    return { action, phase: 'error', text: `${action === 'switch' ? '계정을 바꾸지' : '로그아웃하지'} 못했습니다: ${withoutBrowserEnglish(failure) || '연결 프로그램 오류'}` };
  }
  if (auth?.isLoggedIn !== false) {
    return { action, phase: 'unknown', text: '로그아웃 결과를 확인하지 못했습니다. 상태 새로고침으로 다시 확인해 주세요.' };
  }
  if (action === 'switch') {
    if (loginStarted || auth.loginInProgress === true) {
      return { action, phase: 'loginStarted', text: '로그아웃했습니다. 브라우저 카드에서 새 계정으로 로그인을 마쳐 주세요.' };
    }
    return { action, phase: 'signedOut', text: '로그아웃했습니다. 새 로그인이 시작되지 않았으니 로그인 버튼으로 다시 시작해 주세요.' };
  }
  return { action, phase: 'signedOut', text: '로그아웃했습니다. 터미널의 `codex`도 다시 로그인해야 합니다.' };
}

// claude-engine-auth public methods → what pays for a turn (D-S1/D-S4).
const CLAUDE_METHOD_LABELS = Object.freeze({
  claudeai: 'Claude 구독',
  apiKey: 'Anthropic API 키',
  gateway: '사용자 지정 게이트웨이',
  external: '외부 클라우드 제공자',
});
const CLAUDE_LOGIN_HINT = '로그인을 눌러 터미널에서 Claude 로그인을 마친 뒤 다시 확인해 주세요. 이 컴퓨터의 Claude와 같은 로그인을 씁니다.';

/**
 * The Claude account card from the bridge's engines[] row (profiles[].auth is
 * the allow-listed `claude auth status` answer). status: 'disconnected' (no
 * bridge) | 'noReport' | 'notInstalled' | 'unavailable' | 'signedIn' | 'signedOut' | 'unknown'.
 */
export function claudeAccountView(engines, { connected = false } = {}) {
  const base = { methodLabel: null, method: null, account: null, planType: null, hint: null, billingLabel: null };
  if (connected !== true) {
    return { ...base, status: 'disconnected', title: '연결 안 됨', sub: 'EG-Desk 연결 프로그램에 닿지 않아 Claude 로그인 상태를 확인할 수 없습니다.', action: null };
  }
  const rows = (Array.isArray(engines) ? engines : []).filter(row => safeRead(() => object(row) && row.id === 'claude', false));
  const row = rows.length === 1 ? rows[0] : null;
  if (!row) return { ...base, status: 'noReport', title: 'Claude 연결 확인 중', sub: '잠시 후 다시 확인해 주세요.', action: 'refresh' };
  try {
    if (row.installed === false || row.status === 'notInstalled') {
      return { ...base, status: 'notInstalled', title: 'Claude Code 설치 필요', sub: '이 컴퓨터에 Claude Code를 설치한 뒤 다시 확인해 주세요.', action: 'refresh' };
    }
    const profiles = (Array.isArray(row.profiles) ? row.profiles : []).filter(profile => safeRead(() => object(profile) && profile.active === true, false));
    const profile = profiles.length === 1 ? profiles[0] : null;
    const auth = object(profile?.auth) ? profile.auth : null;
    const versionNotice = engineVersionBadge(engines, 'claude');
    const blocked = versionNotice?.title || (row.status === 'disabled' ? 'Claude 연결이 중지됐습니다. 연결 프로그램을 다시 켠 뒤 확인해 주세요.'
      : row.status === 'decisionPending' ? '아직 이 연결로는 Claude 대화를 시작할 수 없습니다.' : null);
    if (auth?.status === 'signedIn') {
      const method = Object.hasOwn(CLAUDE_METHOD_LABELS, auth.method) ? auth.method : null;
      const account = publicEmail(auth.account);
      const label = sanitizeAccountText(profile.label, 80) || 'Claude';
      const rawPlanType = method === 'claudeai' ? sanitizeAccountText(auth.planType, 40) : '';
      return {
        status: blocked ? 'unavailable' : 'signedIn', title: label, method, account, hint: blocked || null, action: 'refresh',
        sub: account || '로그인됨',
        methodLabel: method ? CLAUDE_METHOD_LABELS[method] : null,
        planType: rawPlanType || null,
        billingLabel: engineBillingLabel(auth),
      };
    }
    if (blocked) return { ...base, status: 'unavailable', title: 'Claude를 사용할 수 없습니다', sub: blocked, action: 'refresh' };
    if (auth?.status === 'signedOut') {
      const shared = profile.id === 'claude-default' && profile.owned !== true;
      const owned = profile.owned === true && profile.id !== 'claude-default' && /^claude-[a-z0-9]{1,40}$/.test(profile.id);
      return { ...base, status: 'signedOut', title: '로그인되어 있지 않습니다',
        sub: owned ? `${sanitizeAccountText(profile.label, 60) || 'Claude'} · EG-Desk 전용 로그인` : 'Claude에 로그인하면 대화를 시작할 수 있습니다.',
        hint: owned ? '로그인을 눌러 이 계정 전용 터미널에서 로그인을 마친 뒤 다시 확인해 주세요. 컴퓨터의 공유 로그인은 바뀌지 않습니다.'
          : shared ? CLAUDE_LOGIN_HINT : '사용할 계정을 확인한 뒤 다시 확인을 눌러 주세요.',
        action: 'refresh', login: shared || owned, loginProfileId: shared || owned ? profile.id : null };
    }
    return { ...base, status: 'unknown', title: '로그인 상태 확인 안 됨', sub: '이 계정의 로그인 상태를 다시 확인해 주세요.', action: 'refresh' };
  } catch {
    return { ...base, status: 'unknown', title: '로그인 상태 확인 안 됨', sub: '이 계정의 로그인 상태를 다시 확인해 주세요.', action: 'refresh' };
  }
}

const activeProfile = (engines, engineId) => {
  const rows = (Array.isArray(engines) ? engines : []).filter(row => safeRead(() => object(row) && row.id === engineId, false));
  const row = rows.length === 1 ? rows[0] : null;
  const profiles = (Array.isArray(safeRead(() => row?.profiles, null)) ? row.profiles : []).filter(profile => safeRead(() => object(profile) && profile.active === true, false));
  return { row, profile: profiles.length === 1 ? profiles[0] : null };
};

/**
 * SUB-15 label: a profile paid by an API key is billed per use. Codex reports
 * the app-server authMode ('apikey'), engines[] rows the public method
 * ('apiKey'). EG-Desk never takes or stores an engine key (D-S4); this only
 * names what the CLI's own login already is.
 */
export function engineBillingLabel(auth) {
  if (!object(auth)) return null;
  return auth.method === 'apiKey' || auth.authMode === 'apikey' || auth.authMode === 'apiKey' ? '종량 과금' : null;
}

/** The Codex profile's billing badge from the live auth or the engines[] row. */
export function codexBillingLabel(auth, engines) {
  return engineBillingLabel(auth) || engineBillingLabel(activeProfile(engines, 'codex').profile?.auth);
}

const ENGINE_NAMES = Object.freeze({ codex: 'Codex', claude: 'Claude', antigravity: ANTIGRAVITY_UI_TEXT.label });

/**
 * Antigravity account card view from /v1/state engines[]. Returns null when
 * the bridge does not advertise an `antigravity` row (flag off → zero UI).
 */
export function antigravityAccountView(engines, { connected = false } = {}) {
  const rows = (Array.isArray(engines) ? engines : []).filter(row => safeRead(() => object(row) && row.id === 'antigravity', false));
  const row = rows.length === 1 ? rows[0] : null;
  if (!row) return null;
  const T = ANTIGRAVITY_UI_TEXT;
  const base = { methodLabel: null, method: null, account: null, planType: null, hint: null, billingLabel: null };
  if (connected !== true) {
    return { ...base, status: 'disconnected', title: T.disconnectedTitle, sub: T.disconnectedSub, action: null };
  }
  try {
    if (row.installed === false || row.status === 'notInstalled') {
      return { ...base, status: 'notInstalled', title: T.notInstalledTitle, sub: T.notInstalledSub, action: 'refresh' };
    }
    const profiles = (Array.isArray(row.profiles) ? row.profiles : []).filter(profile => safeRead(() => object(profile) && profile.active === true, false));
    const profile = profiles.length === 1 ? profiles[0] : null;
    const auth = object(profile?.auth) ? profile.auth : null;
    const versionNotice = engineVersionBadge(engines, 'antigravity');
    const blocked = versionNotice?.title || (row.status === 'disabled' ? T.disabledReason : null);
    if (auth?.status === 'signedIn') {
      const label = sanitizeAccountText(profile?.label, 80) || T.label;
      const rawMethod = typeof auth.method === 'string' && !ACCOUNT_FORBIDDEN_KEYS.has(auth.method) && /^[a-z0-9_-]{1,32}$/i.test(auth.method)
        ? auth.method
        : 'google';
      return {
        ...base,
        status: blocked ? 'unavailable' : 'signedIn',
        title: label,
        sub: T.signedInSub,
        method: rawMethod,
        methodLabel: T.signedInMethodLabel,
        hint: blocked || null,
        action: 'refresh',
      };
    }
    if (blocked) return { ...base, status: 'unavailable', title: T.versionUnsupportedTitle, sub: blocked, action: 'refresh' };
    if (auth?.status === 'signedOut' || row.status === 'loginRequired') {
      return { ...base, status: 'signedOut', title: T.signedOutTitle, sub: T.signedOutSub, hint: T.signedOutHint, loginCommand: T.loginCommand, action: 'refresh', login: true };
    }
    return { ...base, status: 'unknown', title: T.unknownTitle, sub: T.unknownSub, action: 'refresh' };
  } catch {
    return { ...base, status: 'unknown', title: T.unknownTitle, sub: T.unknownSub, action: 'refresh' };
  }
}

/** Types `agy acp --login` into a Terminal card (official Google Antigravity CLI login). */
export function runAntigravityLoginInTerminal({ requestCommand, openTerminal, ...options } = {}) {
  return runClaudeLoginInTerminal({
    ...options,
    method: 'google',
    requestCommand,
    openTerminal,
    checkLine: command => command?.line === 'agy acp --login' ? command.line : null,
    startedText: ANTIGRAVITY_UI_TEXT.loginStarted,
  });
}

/** A compatibility check is not a failed login. Surface only an actionable result. */
export function engineVersionBadge(engines, engineId) {
  if (!Object.hasOwn(ENGINE_NAMES, engineId)) return null;
  const { row } = activeProfile(engines, engineId);
  if (!row || row.installed === false) return null;
  if (engineId === 'claude' && row.status === 'versionUnsupported') {
    const title = row.statusReason === 'belowMinimum' ? '지금 버전으로는 대화를 시작할 수 없습니다. Claude Code를 업데이트한 뒤 다시 확인해 주세요.'
      : row.statusReason === 'versionUnknown' ? 'Claude Code 버전을 읽을 수 없어 대화를 시작할 수 없습니다. 설치 상태를 확인한 뒤 다시 확인해 주세요.'
        : '지금 설치된 Claude Code로는 대화를 시작할 수 없습니다. Claude Code를 업데이트한 뒤 다시 확인해 주세요.';
    return { engineId, status: 'unsupported', tone: 'danger', label: row.statusReason === 'versionUnknown' ? '설치 확인 필요' : '업데이트 필요', title };
  }
  if (engineId === 'antigravity' && row.status === 'versionUnsupported') {
    const T = ANTIGRAVITY_UI_TEXT;
    const title = row.statusReason === 'belowMinimum' ? T.versionBelowMinimum
      : row.statusReason === 'versionUnknown' ? T.versionUnknown : T.versionUnsupportedOther;
    return { engineId, status: 'unsupported', tone: 'danger', label: row.statusReason === 'versionUnknown' ? T.versionBadgeUnknown : T.versionBadgeUpdate, title };
  }
  // D-S6: Codex still runs below the recommended minimum; don't imply a gate.
  return engineId === 'codex' && row.versionStatus === 'unsupported'
    ? { engineId, status: 'unsupported', tone: 'warning', label: 'Codex 업데이트 권장', title: '대화는 계속할 수 있지만 일부 기능이 동작하지 않을 수 있습니다.' } : null;
}

/**
 * SUB-03 (Claude): the Claude profile's usage (claude-engine-adapter usage(),
 * engines[].profiles[].usage) in the same ring shape as the ChatGPT one.
 * null while Claude is not signed in; '확인 안 됨' before the first report.
 */
export function claudeUsageView(engines) {
  const { profile } = activeProfile(engines, 'claude');
  if (profile?.auth?.status !== 'signedIn') return null;
  const usage = object(profile.usage) ? profile.usage : null;
  const view = usageRingView({ isLoggedIn: true, usage, rateLimits: null });
  if (!view) return null;
  return {
    ...view,
    windowLabel: typeof usage?.windowLabel === 'string' ? sanitizeAccountText(usage.windowLabel, 80) : null,
    percentLabel: typeof usage?.percentLabel === 'string' ? sanitizeAccountText(usage.percentLabel, 40) : null,
    creditsRequired: usage?.creditsRequired === true,
    label: usage?.creditsRequired ? 'Claude 추가 사용량 필요' : `Claude ${view.label}`,
    title: usage?.creditsRequired ? 'Claude를 계속 사용하려면 추가 사용량이 필요합니다.' : `Claude · ${view.title}`,
  };
}

const CLAUDE_KEY_ENV_NAMES = Object.freeze(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);

/**
 * SUB-15 confirmation (D-S4): an Anthropic key in EG-Desk's environment stops
 * Claude starts until the person chooses. `apiKeyEnv` is the
 * /engines/claude/api-key-env answer (variable names only, never values).
 * Confirm = run on the subscription with the key left out (the helper's
 * 'strip' policy, this helper run only); cancel = keep Claude stopped.
 */
export function claudeApiKeyEnvConfirm(engines, apiKeyEnv = null) {
  const { row } = activeProfile(engines, 'claude');
  const confirmed = apiKeyEnv?.confirmed === true;
  if (confirmed || row?.statusReason !== 'CLAUDE_API_KEY_DETECTED') return null;
  const names = (Array.isArray(apiKeyEnv?.detected) ? apiKeyEnv.detected : []).filter(name => CLAUDE_KEY_ENV_NAMES.includes(name));
  const which = names.length ? names.join(', ') : 'Anthropic API 키 변수';
  return {
    tone: 'warning', billingLabel: '종량제', names,
    title: 'Anthropic API 키가 설정되어 있습니다',
    lines: [
      `EG-Desk 환경에 ${which}가 있습니다. 이 키로 Claude를 실행하면 구독 한도가 아니라 쓴 만큼 요금이 붙는 종량제로 과금됩니다.`,
      'EG-Desk는 이 키를 Claude에 넘기지 않습니다. 계속하면 키를 빼고 이 컴퓨터의 Claude 구독 로그인으로만 실행합니다. 이 선택은 EG-Desk 연결 프로그램을 다시 켤 때까지 유지됩니다.',
      'EG-Desk는 API 키를 받거나 저장하지 않습니다.',
    ],
    confirmLabel: '키 빼고 구독으로 실행', cancelLabel: '실행하지 않음',
  };
}

// The two lines claude-engine-auth claudeLoginTerminalCommand() can return;
// nothing else from the bridge is ever typed into a shell.
const CLAUDE_LOGIN_LINES = Object.freeze({ claudeai: 'claude auth login --claudeai', console: 'claude auth login --console' });

/**
 * SUB-08 login button: asks the bridge for the login line
 * (GET /engines/claude/login-command), opens a Terminal card and types the
 * line + Enter there. The person finishes Anthropic's own login in that
 * terminal; the CLI keeps the credential and EG-Desk never sees it.
 * Injected: requestCommand(method) → bridge answer, openTerminal() → card,
 * terminalApi(card) → its terminalAPI or null, sleep(ms), now().
 * Returns { phase: 'started' | 'error', text }.
 */
export async function runClaudeLoginInTerminal({ requestCommand, openTerminal, terminalApi = card => card?._termBrowser?.contentWindow?.terminalAPI ?? null,
  sleep = null, now = Date.now, method = 'claudeai', timeoutMs = 15000, quietMs = 400, readyTimeoutMs = 8000, signinCardMs = 0,
  isCurrent = () => true,
  checkLine = command => Object.hasOwn(CLAUDE_LOGIN_LINES, method) && command?.method === method && command.line === CLAUDE_LOGIN_LINES[method] ? command.line : null,
  startedText = `터미널에서 Anthropic 공식 로그인을 마친 뒤 다시 확인을 눌러 주세요. ${LOGIN_CREDENTIAL_PRIVACY_NOTE}` } = {}) {
  const changed = () => ({ phase: 'error', text: '로그인할 계정이나 연결 상태가 바뀌어 명령을 입력하지 않았습니다. 현재 계정에서 다시 눌러 주세요.' });
  const safeCurrent = () => { try { return typeof isCurrent === 'function' ? Boolean(isCurrent()) : true; } catch { return false; } };
  const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? Math.min(timeoutMs, 300_000) : 15000;
  const safeReadyTimeoutMs = Number.isFinite(readyTimeoutMs) && readyTimeoutMs >= 0 ? Math.min(readyTimeoutMs, 60_000) : 8000;
  const safeSigninCardMs = Number.isFinite(signinCardMs) && signinCardMs >= 0 ? Math.min(signinCardMs, 60_000) : 0;
  if (!safeCurrent()) return changed();
  let command;
  try { command = await requestCommand(method); } catch (error) {
    return { phase: 'error', text: '로그인 명령을 받지 못했습니다.', detail: sanitizeAccountText(safeRead(() => error?.message, '')) || '연결 프로그램 오류' };
  }
  let line;
  try { line = checkLine(command); } catch { line = null; }
  if (!line) return { phase: 'error', text: '연결 프로그램이 알 수 없는 로그인 명령을 보냈습니다. 터미널에 입력하지 않았습니다.' };
  if (!safeCurrent()) return changed();
  let card;
  try { card = openTerminal(); } catch { card = null; }
  if (!card) return { phase: 'error', text: '터미널 카드를 열지 못했습니다.' };
  // Firefox system modules do not have a window-global setTimeout. The
  // Terminal's own chrome window supplies the timer while its PTY connects.
  const ownerWindow = card.ownerDocument?.defaultView;
  const wait = sleep || (typeof ownerWindow?.setTimeout === 'function' ? ms => new Promise(resolve => ownerWindow.setTimeout(resolve, ms)) : null);
  const started = now();
  let api = null;
  while (now() - started < safeTimeoutMs) {
    if (!safeCurrent()) return changed();
    try { api = terminalApi(card); } catch { api = null; }
    if (typeof api?.write === 'function' && api.isConnected?.() === true) break;
    api = null;
    if (card.isConnected === false || !wait) break;
    try { await wait(50); } catch { break; }
  }
  // c35 / u1: a line typed before the shell's line editor is up is echoed twice (by the tty, then again by the editor). c35 waited for 400 ms of silence after the first output; a real shell
  // proved that wrong: the first output is often a start-up file's warning (e.g. nvm's), followed by silence while the rest of the start-up runs, and the line went in too early.
  // The signal is the editor itself: it switches bracketed paste on when it starts reading a line (see shellReadyToType). Bounded by readyTimeoutMs; a terminal API that reports neither
  // output timing nor the editor is typed to at once, as before.
  if (api && (typeof api.outputIdleMs === 'function' || typeof api.lineEditorReady === 'function') && wait) {
    const readyStarted = now();
    while (now() - readyStarted < safeReadyTimeoutMs) {
      if (!safeCurrent()) return changed();
      let idle = null, editor = null;
      try { idle = api.outputIdleMs?.() ?? null; } catch { idle = null; }
      try { editor = api.lineEditorReady?.() ?? null; } catch { editor = null; }
      if (shellReadyToType({ idleMs: idle, editorReady: editor }, { quietMs })) break;
      if (card.isConnected === false) break;
      try { await wait(50); } catch { break; }
    }
  }
  if (!safeCurrent()) return changed();
  if (!api) return { phase: 'error', text: `터미널 준비를 확인하지 못했습니다. 터미널에서 ${line} 을 직접 실행해 주세요.` };
  try { await api.write(`${line}\r`); } catch {
    return { phase: 'error', text: `터미널에 입력하지 못했습니다. 터미널에서 ${line} 을 직접 실행해 주세요.` };
  }
  // c36 (flag, capability terminal-open-url): the CLI opens its sign-in page within a second or two; when no Browser Card was opened for this terminal within `signinCardMs`, say so now
  // (the existing "terminal not ready" sentence: the line is to be run by hand) instead of leaving the person with nothing to do for minutes.
  if (safeSigninCardMs > 0 && wait && typeof card._linkedSigninCount === 'function') {
    const typedAt = now();
    let opened = false;
    while (now() - typedAt < safeSigninCardMs) {
      if (!safeCurrent()) return changed();
      try { opened = card._linkedSigninCount() > 0; } catch { opened = false; }
      if (opened || card.isConnected === false) break;
      try { await wait(100); } catch { break; }
    }
    if (!opened) return { phase: 'error', text: `터미널 준비를 확인하지 못했습니다. 터미널에서 ${line} 을 직접 실행해 주세요.` };
  }
  return { phase: 'started', text: startedText };
}

// --- SUB-11 Engine Profiles (several ChatGPT / Claude accounts) ---
// Rows come from the /v1/state engines[] row (profiles[]). The shared login
// is the CLI's own (~/.claude, ~/.codex); an added profile has an EG-Desk-owned
// private login folder and logs in through the official CLI in a Terminal
// card. Switching is explicit and refused while a conversation runs; a chat
// keeps the profile it started with.
export const ENGINE_PROFILE_MARKERS = Object.freeze({ shared: '이 컴퓨터 로그인 공유', owned: 'EG-Desk 전용 로그인' });
const PROFILE_AUTH_TEXT = Object.freeze({ signedIn: '로그인됨', signedOut: COMMON_STATUS_COPY.loginRequired, signingIn: '로그인 중', unknown: COMMON_STATUS_COPY.unknown });
const PROFILE_ID = /^(codex|claude)-[a-z0-9]{1,40}$/;

/**
 * engineProfilesView(engines, engineId, { connected }) → { engineId, rows, canAdd, note }
 * rows: [{ id, label, marker, owned, active, status, authText, canActivate, canRemove, canLogin }]
 */
export const ENGINE_PROFILE_LABEL_ERROR = '계정 이름을 1~60자로 입력해 주세요.';
export function engineProfileLabel(value) {
  if (typeof value !== 'string' || hasUnsafeAccountChars(value)) return null;
  const label = value.replace(/\s+/g, ' ').trim();
  return label && label.length <= 60 ? label : null;
}

export function engineProfilesView(engines, engineId, { connected = false } = {}) {
  const name = Object.hasOwn(ENGINE_NAMES, engineId) ? ENGINE_NAMES[engineId] : engineId;
  const row = connected === true ? (Array.isArray(engines) ? engines : []).find(candidate => safeRead(() => object(candidate) && candidate.id === engineId, false)) : null;
  const seen = new Set();
  const rows = (Array.isArray(safeRead(() => row?.profiles, null)) ? row.profiles : []).filter(profile => safeRead(() => object(profile) && PROFILE_ID.test(profile.id) && profile.id.startsWith(`${engineId}-`) && !seen.has(profile.id) && seen.add(profile.id), false))
    .map((profile) => {
      const owned = profile.owned === true;
      const notYet = profile.status === 'notYet';
      const active = profile.active === true;
      const isolatedCodex = engineId === 'codex' && owned;
      const auth = (active || isolatedCodex) && object(profile.auth) && Object.hasOwn(PROFILE_AUTH_TEXT, profile.auth.status) ? profile.auth.status : 'unknown';
      return {
        id: profile.id, owned, active,
        label: sanitizeAccountText(profile.label, 60) || (owned ? `${name} 계정` : name),
        marker: owned ? ENGINE_PROFILE_MARKERS.owned : ENGINE_PROFILE_MARKERS.shared,
        status: notYet ? 'notYet' : active ? 'active' : 'available',
        authText: notYet ? '준비 중' : active ? '선택됨' : isolatedCodex ? PROFILE_AUTH_TEXT[auth] : '선택하면 이 로그인으로 새 대화를 시작합니다',
        canActivate: !active && !notYet && !isolatedCodex,
        canRemove: owned && !active,
        // The active Claude account already owns the bound login action on its card.
        canLogin: owned && !notYet && !(engineId === 'claude' && active),
      };
    });
  return {
    engineId, rows, canAdd: row?.profileAddAndLogin === true,
    addUnavailable: row && row.profileAddAndLogin !== true ? '지금은 이 엔진에 새 계정을 추가해 로그인할 수 없습니다.' : null,
    note: engineId === 'codex'
      ? '추가한 ChatGPT 계정은 Agent별로 선택할 수 있습니다. 이 컴퓨터의 기본 로그인은 바뀌지 않습니다.'
      : '계정을 바꾸면 새 대화부터 적용됩니다. 진행 중인 대화는 시작한 계정에서 끝나고, 다른 계정으로 옮겨지지 않습니다.',
  };
}

const CLAUDE_PROFILE_LOGIN_LINE = /^CLAUDE_CONFIG_DIR='(\/[^'\r\n\0]{1,4000})' claude auth login --(?:claudeai|console)$/;
const CODEX_PROFILE_LOGIN_LINE = /^env -i HOME="\$HOME" PATH="\$PATH" CODEX_HOME='(\/[^'\r\n\0]{1,4000})' codex -c cli_auth_credentials_store=file login$/;
const SAFE_LOGIN_HOME_PATH = pathStr => typeof pathStr === 'string' && !hasUnsafeAccountChars(pathStr) && !/(?:^|\/)\.\.(?:\/|$)/.test(pathStr);
/** The login command must match both the allowlist and the requested account. */
export function engineProfileLoginLine(command, { engineId, profileId } = {}) {
  const line = typeof command?.line === 'string' ? command.line : '';
  if (engineId && command?.engine !== engineId || profileId && command?.profileId !== profileId) return null;
  if (Object.values(CLAUDE_LOGIN_LINES).includes(line)) return !profileId || profileId === 'claude-default' ? line : null;
  if (line === 'codex login') return !profileId || profileId === 'codex-default' ? line : null;
  const codexHome = CODEX_PROFILE_LOGIN_LINE.exec(line)?.[1];
  if (codexHome) {
    if (!SAFE_LOGIN_HOME_PATH(codexHome) || engineId !== 'codex' || !/^codex-[a-z0-9]{8,32}$/.test(profileId) || command.env !== 'CODEX_HOME') return null;
    return codexHome.endsWith('/engines/' + profileId) ? line : null;
  }
  const claudeHome = CLAUDE_PROFILE_LOGIN_LINE.exec(line)?.[1];
  if (!claudeHome || !SAFE_LOGIN_HOME_PATH(claudeHome) || command.env !== 'CLAUDE_CONFIG_DIR' || command.engine !== 'claude') return null;
  return !profileId || claudeHome.endsWith('/engines/' + profileId) ? line : null;
}

/** Types an Engine Profile's login line into a Terminal card (official CLI login for that folder). */
export function runEngineProfileLoginInTerminal({ requestCommand, engineId, profileId, method = 'claudeai', ...options } = {}) {
  return runClaudeLoginInTerminal({ ...options, method, requestCommand, checkLine: command => {
    const line = engineProfileLoginLine(command, { engineId, profileId });
    return line && (engineId !== 'claude' || Object.hasOwn(CLAUDE_LOGIN_LINES, method) && line.endsWith(CLAUDE_LOGIN_LINES[method])) ? line : null;
  },
    startedText: '터미널에서 공식 로그인을 마친 뒤 다시 확인을 눌러 주세요. 로그인 정보는 이 계정 전용 폴더에만 저장되고 EG-Desk는 읽지 않습니다.' });
}

/** Korean text for a refused profile change (bridge error codes). */
const ENGINE_PROFILE_ERROR_TEXT = Object.freeze({
  ENGINE_PROFILE_BUSY: '진행 중인 대화가 있어 계정을 바꾸지 않았습니다. 끝난 뒤 다시 선택해 주세요.',
  ENGINE_PROFILE_NOT_YET: '지금은 이 엔진에 새 계정을 추가해 로그인할 수 없습니다.',
  ENGINE_PROFILE_ACTIVE: '사용 중인 계정은 삭제할 수 없습니다. 다른 계정을 먼저 선택해 주세요.',
  ENGINE_PROFILE_DEFAULT: '이 컴퓨터 로그인은 삭제할 수 없습니다.',
  ENGINE_PROFILE_IN_USE: '이 계정으로 진행 중인 대화가 있어 삭제하지 않았습니다.',
  ENGINE_PROFILE_LIMIT: '이 엔진에는 계정을 더 추가할 수 없습니다.',
  INVALID_PROFILE_LABEL: ENGINE_PROFILE_LABEL_ERROR,
  ENGINE_PROFILES_UNAVAILABLE: '이 컴퓨터에 계정 설정을 저장할 수 없습니다.',
});
export function engineProfileErrorText(error) {
  const code = text(safeRead(() => error?.code, ''));
  return (Object.hasOwn(ENGINE_PROFILE_ERROR_TEXT, code) ? ENGINE_PROFILE_ERROR_TEXT[code] : null)
    || `계정 설정을 바꾸지 못했습니다: ${withoutBrowserEnglish(sanitizeAccountText(safeRead(() => error?.message, ''))) || '연결 프로그램 오류'}`;
}


// --- 결정 모델 · OpenAI Decisions (DECISION_MODEL_CONTEXT_SETUP.md) ---------
// A section of its own, apart from the engine cards: the key for the decision
// model, its verification result and the mode. The key is typed into a
// password field the screen clears right after POST /decision/credential;
// only the bridge's hint (…끝 4자) is ever shown.
// L121 (flag EGDESK_DECISION_PROVIDER_UI): every new word of the provider status line and the per-provider key rows, in one place (awaiting approval).
// Particles: 이/가 and 을/를 follow the last syllable of the name (Gemini, OpenAI end in a vowel sound).
export const DECISION_PROVIDER_UI_TEXT = Object.freeze({
  names: Object.freeze({ gemini: 'Gemini', openai: 'OpenAI' }),
  main: provider => `주력 ${provider}`,
  fallbackLabel: '대체',
  fallbackOff: '꺼짐',
  fallbackReady: '준비됨',
  fallbackActive: detail => `지금 대체 중${detail ? ` (${detail})` : ''}`,
  reasons: Object.freeze({ rate_limited: '요청 한도', spend_limit_reached: '사용 한도', no_credit: '크레딧 없음', server_error: '서버 오류', timeout: '응답 지연',
    unreachable: '연결 안 됨', not_configured: '키 없음', invalid_key: '키 오류', model_unavailable: '모델 사용 불가', other: '오류' }),
  untilToday: clock => `오늘 ${clock}까지`,
  untilTomorrow: clock => `내일 ${clock}까지`,
  untilSoon: '잠시 동안',
  keyRow: (name, saved, fromFile) => `${name} 키 ${saved ? (fromFile ? '저장됨 (키 파일)' : '저장됨') : '없음'}`,
  keyRowWithDot: (name, saved, fromFile) => `${name} 키 · ${saved ? (fromFile ? '저장됨 (키 파일)' : '저장됨') : '없음'}`,
  deleteKey: name => `${name} 키 삭제`,
  targetLabel: '저장할 키',
  placeholder: Object.freeze({ gemini: 'AIza… 또는 AQ.…', openai: 'sk-proj-…' }),
  inputLabel: name => `${name} API 키`,
  fileInUse: '키 파일의 키를 쓰고 있어 덮어쓰지 않았습니다.',
  keyInvalid: 'API 키 형식이 아닙니다.',
  // A key that is plainly another company's (the bridge looks at its first letters only and sends nothing): whose it looks like, where it was not sent, which field takes it.
  keyLooksLike: name => `${name} 키로 보입니다.`,
  keyLooksOther: 'OpenAI나 Gemini의 키가 아닌 것으로 보입니다.',
  keyNotSent: name => `${name}에 보내지 않았습니다.`,
  keyGoesAbove: labels => `위의 ${labels} 칸에 넣어 주세요.`,
  keyGoesBelow: name => `아래 ${name} 키 칸에 넣어 주세요.`,
  keyGoesPicked: name => `위에서 ${name}를 고른 뒤 다시 넣어 주세요.`,
  keyFieldTakes: name => `이 칸에는 ${name} 키를 넣어 주세요.`,
  verifyNote: name => `확인 후 저장을 누르면 키 확인을 위해 ${name}에 요청을 보냅니다.`,
  deleted: name => `${name} 키를 삭제했습니다.`,
  // L133: the panel and the choice panel name the main provider (OpenAI keeps its old words exactly). destinations: how the screen calls where a request goes.
  destinations: Object.freeze({ gemini: 'Gemini', openai: 'OpenAI Decisions' }),
  destinationUnknown: '결정 모델', // while the company is not known yet
  sectionTitle: dest => `결정 모델 · ${dest}`,
  modeOffNote: dest => `자동 선별에 ${dest}를 사용하지 않습니다.`,
  modeSendNote: name => `지원되는 요청에서 메시지와 후보 설명을 ${name}에 보낼 수 있습니다. API 비용이 들 수 있으며, `,
  modeNoMainKeyFallback: (main, other) => `${main} 키는 없지만 대체가 켜져 있어 지금은 ${other}로 요청할 수 있습니다.`,
  modeNoOpenAiKeyVisualGemini: 'OpenAI 키가 없어 자동 선별은 요청하지 않지만, 저장된 Gemini 키로 화면 점검은 Gemini에 요청할 수 있습니다.',
  modeNoMainKeyIdle: main => `${main} 키가 없어 지금은 요청하지 않습니다.`,
  settingsOpenFailed: dest => `설정의 계정 화면에서 ${dest}를 열 수 없습니다. 설정에서 직접 확인해 주세요. 대화에는 API 키를 입력하지 마세요.`,
  unreachable: dest => `${dest}에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도할 수 있습니다.`,
  destinationLine: dest => `수신처: ${dest} · 저장한 API 키 사용. 사용량에 따라 API 비용이 청구됩니다. 위 질문과 보기만 보내며, 대화 기록이나 자료는 보내지 않습니다.`,
});

export const DECISION_FEEDBACK_TEXT = Object.freeze({
  modeSaved: label => (text(label) ? `결정 모델 모드를 '${text(label)}' 상태로 저장했습니다.` : '결정 모델 모드를 저장했습니다.'),
  emptyKey: '저장할 API 키를 입력해 주세요.',
  refreshed: '연결 상태를 다시 확인했습니다.',
  profileActivated: name => (text(name) ? `'${text(name)}' 계정으로 전환했습니다.` : '선택한 계정으로 전환했습니다.'),
  profileRemoved: name => (text(name) ? `'${text(name)}' 계정을 삭제했습니다.` : '계정을 삭제했습니다.'),
});

const DECISION_SECTION_NAME = DECISION_PROVIDER_UI_TEXT.destinationUnknown; // the title while the company is not known yet
export const DECISION_SECTION_TITLE = DECISION_PROVIDER_UI_TEXT.sectionTitle(DECISION_PROVIDER_UI_TEXT.destinations.openai);
export const DECISION_MODES = Object.freeze([
  Object.freeze({ value: 'off', label: '끔', note: DECISION_PROVIDER_UI_TEXT.modeOffNote(DECISION_PROVIDER_UI_TEXT.destinations.openai) }),
  Object.freeze({ value: 'advisory', label: '기록만', note: `${DECISION_PROVIDER_UI_TEXT.modeSendNote(DECISION_PROVIDER_UI_TEXT.names.openai)}결과는 해당 실행의 활동 기록에만 남기고 답변 입력에는 붙이지 않습니다.` }),
  Object.freeze({ value: 'on', label: '사용', note: `${DECISION_PROVIDER_UI_TEXT.modeSendNote(DECISION_PROVIDER_UI_TEXT.names.openai)}선별에 성공하면 허용된 선택 자료를 답변 입력에 붙입니다. Codex DM의 이전 대화 원문을 주제 선별에 보내려면 그 DM의 기억 근거에서 별도로 허용해야 합니다.` }),
]);
export const DECISION_CREDIT_NOTE = 'ChatGPT Pro·Business 요금제의 API 크레딧은 연결한 API 조직의 project key에만 적용됩니다. Plus는 대상이 아닙니다.';
export const DECISION_FAILURE_COPY = Object.freeze({
  no_credit: 'OpenAI API 크레딧이 부족해 추천을 받지 못했습니다. OpenAI 결제 설정에서 크레딧을 확인해 주세요.',
  rate_limited: 'OpenAI가 요청을 잠시 제한했습니다. 잠시 뒤 다시 시도할 수 있습니다.',
  timeout: '제한 시간 안에 추천이 도착하지 않았습니다. 요청은 이미 보냈으므로 비용이 청구될 수 있고, 다시 시도하면 요청을 한 번 더 보냅니다.',
  timeout_unsent: '제한 시간 안에 요청을 보내지 못해 아무것도 전송하지 않았습니다. 비용은 없습니다. 다시 시도할 수 있습니다.',
  budget_exceeded: '이번 달 EG-Desk 결정 모델 사용 한도에 도달해 요청을 보내지 않았습니다.',
  spend_limit_reached: 'OpenAI의 지출·사용 한도에 도달해 추천을 받지 못했습니다. OpenAI에서 한도를 올리거나 다음 달 초기화 뒤에 쓸 수 있습니다.',
  invalid_key: 'OpenAI가 저장한 API 키를 받아들이지 않았습니다. 설정에서 키를 확인해 주세요.',
  unreachable: DECISION_PROVIDER_UI_TEXT.unreachable(DECISION_PROVIDER_UI_TEXT.destinations.openai),
  server_error: 'OpenAI 서버 오류로 추천을 받지 못했습니다. 잠시 뒤 다시 시도할 수 있습니다.',
  model_unavailable: '이 키로 결정 모델을 쓸 수 없습니다. 설정과 OpenAI 계정의 모델 접근 권한을 확인해 주세요.',
  bad_response: '결정 모델의 답이 보기와 맞지 않아 추천으로 쓰지 않았습니다.',
});

// The one place that says which company a Decisions request goes to. Every screen that names the company asks here, so a sentence never names a company that is not asked.
// The addresses and the first words of the model names are the bridge's (DECISION_PROVIDERS in helper/egdesk-decision-client.mjs; a test keeps the two together).
const DECISION_COMPANIES = Object.freeze({
  openai: Object.freeze({ endpoint: 'https://api.openai.com/v1/decisions', model: /^gpt-/ }),
  gemini: Object.freeze({ endpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions', model: /^gemini-/ }),
});
/**
 * decisionProviderOf(status) → { provider, name, destination, endpoint, model } or null when the company is not known.
 * status: GET /decision/status, or any object with the same `model` word. Nothing is guessed: no model, an unknown one, or a named main provider that does not fit the model gives null.
 */
export function decisionProviderOf(status) {
  const model = object(status) && typeof status.model === 'string' ? status.model : '';
  const provider = Object.keys(DECISION_COMPANIES).find(word => DECISION_COMPANIES[word].model.test(model));
  if (!provider || (object(status.providers) && status.providers.main?.provider !== provider)) return null;
  return { provider, name: DECISION_PROVIDER_UI_TEXT.names[provider], destination: DECISION_PROVIDER_UI_TEXT.destinations[provider], endpoint: DECISION_COMPANIES[provider].endpoint, model };
}
/** The DECISION_FAILURE_COPY sentence for a closed reason, with the name of the company that was asked (null for an unknown reason). */
export function decisionFailureText(reason, provider = null) {
  if (typeof reason !== 'string' || !Object.hasOwn(DECISION_FAILURE_COPY, reason)) return null;
  return provider === 'gemini' ? DECISION_FAILURE_COPY[reason].replaceAll('OpenAI Decisions', DECISION_PROVIDER_UI_TEXT.destinations.gemini).replaceAll('OpenAI', DECISION_PROVIDER_UI_TEXT.names.gemini) : DECISION_FAILURE_COPY[reason];
}
const DECISION_VERIFICATION_TEXT = Object.freeze({
  verified: '확인됨',
  no_credit: '크레딧 없음 · 키는 저장했습니다. 크레딧이 생기면 바로 쓸 수 있습니다.',
  spend_limit_reached: '지출·사용 한도에 도달 · 키는 저장했습니다. OpenAI에서 한도를 올리거나 다음 달 초기화 뒤에 쓸 수 있습니다.',
  rate_limited: '요청 한도에 걸림 · 키는 저장했습니다. 잠시 뒤 다시 시도하세요.',
  invalid_key: '키가 올바르지 않습니다',
  not_verified: 'OpenAI가 키 확인 질문에 통과시키지 않았습니다',
  server_error: 'OpenAI 서버 오류입니다. 잠시 뒤 다시 시도해 주세요.',
  bad_response: 'OpenAI의 답을 해석하지 못했습니다',
  budget_exceeded: '이번 달 로컬 사용 한도에 도달해 확인하지 못했습니다',
  model_unavailable: '이 키로는 결정 모델(gpt-6-luna)을 쓸 수 없습니다',
  unreachable: 'OpenAI에 연결하지 못했습니다',
  timeout: 'OpenAI가 제때 답하지 않았습니다',
});

// Why a new key was not swapped in while a saved key exists (it could be saved on its own).
const DECISION_NOT_REPLACED_TEXT = Object.freeze({
  no_credit: '새 키에 크레딧이 없습니다',
  spend_limit_reached: '새 키가 지출·사용 한도에 막혀 있습니다',
  rate_limited: '새 키가 요청 한도에 걸렸습니다',
});

const KST_MS = 9 * 3600 * 1000, DAY_MS = 24 * 3600 * 1000;
function untilText(until, now) {
  const T = DECISION_PROVIDER_UI_TEXT;
  if (!Number.isFinite(until) || until < 0) return T.untilSoon;
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const kst = until + KST_MS, today = Math.floor((safeNow + KST_MS) / DAY_MS), day = Math.floor(kst / DAY_MS);
  const msOfDay = ((kst % DAY_MS) + DAY_MS) % DAY_MS;
  const h = Math.floor(msOfDay / 3600000), m = Math.floor((msOfDay % 3600000) / 60000);
  const clock = m === 0 ? `${h}시` : `${h}시 ${m}분`;
  return day > today ? T.untilTomorrow(clock) : T.untilToday(clock);
}

/**
 * decisionProviderView(providers, { now, geminiTier }) → { line, rows } for the provider block of GET /decision/status (null when absent or malformed).
 * line: one line, e.g. '주력 Gemini gemini-… · 대체 준비됨 · Gemini 키 저장됨 · OpenAI 키 없음'. rows: per provider, with the name and whether its key can be saved or removed.
 * When geminiTier is active, the Gemini segment of line reflects the selected tier slot (e.g. 'Gemini 유료 키 없음' / 'Gemini 무료 키 저장됨').
 */
export function decisionProviderView(providers, { now = Date.now(), geminiTier = null } = {}) {
  if (!object(providers) || !object(providers.main) || !object(providers.fallback) || !object(providers.keys)) return null;
  const T = DECISION_PROVIDER_UI_TEXT, nameOf = word => (Object.hasOwn(T.names, word) ? T.names[word] : null);
  const mainName = nameOf(providers.main.provider);
  if (!mainName) return null;
  const model = sanitizeAccountText(providers.main.model, 80);
  const fb = providers.fallback;
  const fallbackReason = Object.hasOwn(T.reasons, fb.reason) ? T.reasons[fb.reason] : (fb.reason ? T.reasons.other : '');
  const fallback = fb.state === 'ready' ? T.fallbackReady
    : fb.state === 'active' ? T.fallbackActive([fallbackReason, fb.ongoing === true && !Number.isFinite(fb.until) ? '' : untilText(fb.until, now)].filter(Boolean).join(', '))
      : T.fallbackOff;
  const tierView = geminiTier && Array.isArray(geminiTier.slots) ? geminiTier : decisionGeminiTierView(geminiTier);
  const rows = ['gemini', 'openai'].map(word => {
    const key = Object.hasOwn(providers.keys, word) && object(providers.keys[word]) ? providers.keys[word] : {};
    const saved = key.saved === true, fromFile = saved && key.source === 'file';
    const rowModel = object(providers.models) && Object.hasOwn(providers.models, word) ? sanitizeAccountText(providers.models[word], 80) : '';
    return { provider: word, name: T.names[word], model: rowModel,
      saved, fromFile, text: T.keyRow(T.names[word], saved, fromFile), ...(tierView ? { displayText: T.keyRowWithDot(T.names[word], saved, fromFile) } : {}), canDelete: saved && !fromFile, canSave: !fromFile };
  });
  const activeGeminiSlot = tierView?.slots?.find(slot => slot.active) || null;
  const lineParts = rows.map(row => (row.provider === 'gemini' && activeGeminiSlot
    ? `${activeGeminiSlot.label} ${activeGeminiSlot.saved ? DECISION_GEMINI_TIER_TEXT.statusSaved(null) : DECISION_GEMINI_TIER_TEXT.statusEmpty}`
    : row.text.replace(/ \(키 파일\)$/, '')));
  return { main: providers.main.provider, line: [`${T.main(mainName)} ${model}`.trim(), `${T.fallbackLabel} ${fallback}`, ...lineParts].join(' · '), rows };
}

export const DECISION_GEMINI_TIER_TEXT = Object.freeze({
  groupLabel: 'Gemini API 키 선택',
  tiers: Object.freeze({
    paid: '유료 키 (권장 · 학습 미사용)',
    free: '무료 키 (테스트용)',
  }),
  slotLabels: Object.freeze({
    gemini_paid: 'Gemini 유료 키',
    gemini_free: 'Gemini 무료 키',
  }),
  placeholder: 'AIza… 또는 AQ.…',
  saveButton: '확인 후 저장',
  changeButton: '키 변경',
  savingButton: '확인하는 중…',
  deleteButton: '삭제',
  activeBadge: '사용 중',
  statusSaved: hint => (hint ? `저장됨 (${hint})` : '저장됨'),
  statusFile: hint => (hint ? `키 파일 (${hint})` : '키 파일'),
  statusEmpty: '없음',
  missingWarning: Object.freeze({
    paid: '현재 유료 키가 선택되어 있지만 저장된 유료 키가 없습니다. 유료 키를 저장하거나 무료 키로 전환해 주세요.',
    free: '현재 무료 키가 선택되어 있지만 저장된 무료 키가 없습니다. 무료 키를 저장하거나 유료 키로 전환해 주세요.',
  }),
  switched: Object.freeze({
    paid: 'Gemini 유료 키로 전환했습니다.',
    free: 'Gemini 무료 키로 전환했습니다.',
  }),
  switchFailed: 'Gemini 키 선택을 저장하지 못했습니다.',
  deleted: Object.freeze({
    gemini_paid: 'Gemini 유료 키를 삭제했습니다.',
    gemini_free: 'Gemini 무료 키를 삭제했습니다.',
  }),
  savedOutcome: Object.freeze({
    verified: (label, hint) => `${label || ''}${hint ? `(${hint})` : ''}를 확인하고 저장했습니다.`,
    no_credit: (label, hint) => `${label || ''}${hint ? `(${hint})` : ''}를 저장했습니다. 크레딧이 없어 크레딧이 생기면 바로 사용할 수 있습니다.`,
    spend_limit_reached: (label, hint) => `${label || ''}${hint ? `(${hint})` : ''}를 저장했습니다. 지출·사용 한도에 도달해 한도를 올리거나 다음 달 초기화 뒤에 사용할 수 있습니다.`,
    rate_limited: (label, hint) => `${label || ''}${hint ? `(${hint})` : ''}를 저장했습니다. 요청 한도에 걸려 잠시 뒤 다시 시도해 주세요.`,
  }),
  verifyNote: '확인 후 저장을 누르면 키 확인을 위해 Gemini에 요청을 보냅니다.',
});

const GEMINI_TIER_WORDS = Object.freeze(['paid', 'free']);

/**
 * decisionGeminiTierView(geminiTier) → pure view model for dual-slot Gemini paid/free keys (Z-GEMINI-DUAL-KEY).
 * Returns null when absent or malformed (flag off → zero UI change).
 */
export function decisionGeminiTierView(geminiTier) {
  if (!object(geminiTier) || !GEMINI_TIER_WORDS.includes(geminiTier.tier) || !object(geminiTier.keys)) return null;
  const T = DECISION_GEMINI_TIER_TEXT;
  const activeTier = geminiTier.tier;
  const tiers = GEMINI_TIER_WORDS.map(value => ({
    value,
    label: T.tiers[value],
    selected: value === activeTier,
  }));
  const slots = [
    { tier: 'paid', provider: 'gemini_paid' },
    { tier: 'free', provider: 'gemini_free' },
  ].map(({ tier, provider }) => {
    const key = object(geminiTier.keys[tier]) ? geminiTier.keys[tier] : {};
    const saved = key.saved === true;
    const fromFile = saved && key.source === 'file';
    const hint = saved && typeof key.hint === 'string' && key.hint.startsWith('…') && key.hint.length <= 8 ? key.hint : null;
    const statusText = !saved ? T.statusEmpty : fromFile ? T.statusFile(hint) : T.statusSaved(hint);
    const active = tier === activeTier;
    return {
      tier,
      provider,
      label: T.slotLabels[provider],
      active,
      activeBadge: active && saved ? T.activeBadge : null,
      saved,
      fromFile,
      hint,
      statusText,
      placeholder: T.placeholder,
      saveLabel: saved ? T.changeButton : T.saveButton,
      canSave: !fromFile,
      canDelete: saved && !fromFile,
    };
  });
  const activeSlot = slots.find(slot => slot.tier === activeTier);
  const warning = activeSlot && !activeSlot.saved ? T.missingWarning[activeTier] : null;
  return {
    tier: activeTier,
    persisted: geminiTier.persisted !== false,
    groupLabel: T.groupLabel,
    tiers,
    slots,
    warning,
    verifyNote: T.verifyNote,
  };
}

/** Korean line for a /decision/credential verification status. */
export function decisionVerificationText(status, provider = null) {
  const base = Object.hasOwn(DECISION_VERIFICATION_TEXT, status) ? DECISION_VERIFICATION_TEXT[status] : DECISION_VERIFICATION_TEXT.unreachable;
  // L121 / Z-GEMINI-DUAL-KEY: with a Gemini provider named (flag on) the same sentences speak of Gemini; without one, exactly the old text
  if (provider !== 'gemini' && provider !== 'gemini_paid' && provider !== 'gemini_free') return base;
  return base.replaceAll('OpenAI', DECISION_PROVIDER_UI_TEXT.names.gemini).replace('gpt-6-luna', 'Gemini 결정 모델');
}

/**
 * decisionSettingsView(status, { connected }) → what the section shows.
 * status: GET /decision/status (or null while unknown).
 */
export function decisionSettingsView(status, { connected = false, now = Date.now() } = {}) {
  const known = connected && object(status);
  const configured = known && status.configured === true;
  const mode = known && DECISION_MODES.some(choice => choice.value === status.mode) ? status.mode : null;
  const storeBroken = known && ['unreadable', 'unsupported', 'unavailable'].includes(status.store);
  const rawHint = configured && typeof status.keyHint === 'string' ? status.keyHint : null;
  const hint = rawHint ? (() => {
    const cleaned = sanitizeAccountText(rawHint, 24);
    return cleaned && cleaned !== '[REDACTED]' ? cleaned : null;
  })() : null;
  const budget = known && object(status.budget) && Number.isSafeInteger(status.budget.inputTokens) ? status.budget : null;
  const geminiTier = known ? decisionGeminiTierView(status.geminiTier) : null;
  const providers = known ? decisionProviderView(status.providers, { now, geminiTier }) : null;
  // L133 (flag on only: `providers` exists): title and mode notes name the main provider; the OpenAI credit note does not apply to a Gemini key
  // Without the block the model still tells the company: Gemini gets the same words, OpenAI keeps the old ones, and before the status is read no company is named.
  const T = DECISION_PROVIDER_UI_TEXT, mainWord = providers ? providers.main : decisionProviderOf(known ? status : null)?.provider === 'gemini' ? 'gemini' : null, gemini = mainWord === 'gemini';
  const modeChoices = !mainWord ? DECISION_MODES : DECISION_MODES.map(choice => {
    if (choice.value === 'off') return { ...choice, note: T.modeOffNote(T.destinations[mainWord]) };
    return { ...choice, note: choice.note.replace(/^지원되는 요청에서 메시지와 후보 설명을 OpenAI에 보낼 수 있습니다\. API 비용이 들 수 있으며, /, T.modeSendNote(T.names[mainWord])) };
  });
  const mainKeyName = mainWord ? T.names[mainWord] : T.names.openai;
  const otherWord = gemini ? 'openai' : 'gemini';
  const otherName = T.names[otherWord];
  const fallbackState = providers && object(status.providers?.fallback) ? status.providers.fallback.state : 'off';
  const fallbackUsable = providers !== null && (fallbackState === 'ready' || fallbackState === 'active');
  const usableGeminiKey = geminiTier ? geminiTier.slots.some(slot => slot.active && slot.saved) : providers?.rows.some(row => row.provider === 'gemini' && row.saved) === true;
  const otherSaved = otherWord === 'gemini' ? usableGeminiKey : providers?.rows.some(row => row.provider === 'openai' && row.saved) === true;
  const budgetExhausted = budget?.cap != null && budget.inputTokens + (Number.isSafeInteger(budget.estimatedInputTokens) ? budget.estimatedInputTokens : 0) >= budget.cap;
  const modeSuffix = !mode || mode === 'off' ? ''
    : !configured ? (
      fallbackUsable
        ? (budgetExhausted ? ' 이번 달 설정한 한도에 도달해 새 선별 요청을 보내지 않습니다.' : ` ${T.modeNoMainKeyFallback(mainKeyName, otherName)}`)
        : (!gemini && usableGeminiKey && mode === 'on'
          ? (budgetExhausted ? ' 이번 달 설정한 한도에 도달해 새 선별 요청을 보내지 않습니다.' : ` ${T.modeNoOpenAiKeyVisualGemini}`)
          : (otherSaved ? ` ${T.modeNoMainKeyIdle(mainKeyName)}` : ' 저장된 키가 없어 지금은 요청하지 않습니다.'))
    )
      : budgetExhausted ? ' 이번 달 설정한 한도에 도달해 새 선별 요청을 보내지 않습니다.' : '';
  return {
    ...(providers ? { providers } : {}),
    ...(mainWord ? { title: T.sectionTitle(T.destinations[mainWord]) } : !known ? { title: DECISION_SECTION_NAME } : {}),
    // The words of the one key field when the provider block does not give them (null: the OpenAI words of the screen).
    ...(!known ? { keyField: { placeholder: '', label: 'API 키' } } : gemini && !providers ? { keyField: { placeholder: T.placeholder.gemini, label: T.inputLabel(T.names.gemini) } } : {}),
    ...(geminiTier ? { geminiTier } : {}),
    scopeNote: '일반 대화나 보드에서 일부 자동 선별에 쓰는 별도 API입니다. 이 설정과 관계없이 자료를 직접 고르거나 로컬 기록을 볼 수 있습니다.',
    keyActionNote: known ? T.verifyNote(T.names[gemini ? 'gemini' : 'openai']) : null,
    status: !known ? 'unknown' : configured ? 'configured' : 'empty',
    keyLine: !known ? `확인할 수 없음 · ${BRIDGE_PROGRAM_NAME}이 준비되면 다시 확인합니다.`
      : configured ? `저장된 키 ${hint || ''}`.trim() : '저장된 키 없음',
    storeNote: storeBroken ? '이 컴퓨터에서는 키를 저장할 수 없습니다.' : null,
    canSave: known && !storeBroken,
    canDelete: configured,
    mode,
    // Without a key only '끔' applies; the choice is kept for when one is saved.
    modeEnabled: known && status.mode !== null && status.mode !== undefined,
    modes: modeChoices.map(choice => ({ ...choice, selected: choice.value === mode })),
    modeNote: !mode ? '저장된 모드를 확인할 수 없습니다.' : modeChoices.find(choice => choice.value === mode).note + modeSuffix,
    budgetLine: budget ? (() => {
      const estTokens = Number.isSafeInteger(budget.estimatedInputTokens) && budget.estimatedInputTokens > 0 ? budget.estimatedInputTokens : 0;
      const unmetered = Number.isSafeInteger(budget.unmeteredRequests) && budget.unmeteredRequests >= 0 ? budget.unmeteredRequests : 0;
      return `이번 달 집계된 입력 ${budget.inputTokens.toLocaleString('en-US')} 토큰${estTokens > 0 ? ` + 응답 없이 보낸 요청 ${unmetered}건 추정 ${estTokens.toLocaleString('en-US')}` : ''}${Number.isSafeInteger(budget.cap) ? ` / 상한 ${budget.cap.toLocaleString('en-US')}` : ''}`;
    })() : null,
    creditNote: gemini || !known ? null : DECISION_CREDIT_NOTE,
  };
}

const isGeminiTierProvider = provider => provider === 'gemini_paid' || provider === 'gemini_free';
function geminiTierSlotHint(result, provider) {
  const slotTier = provider === 'gemini_paid' ? 'paid' : provider === 'gemini_free' ? 'free' : null;
  if (!slotTier || !object(result)) return null;
  const raw = object(result.geminiTier?.keys)
    ? result.geminiTier.keys[slotTier]?.hint
    : (typeof result.keyHint === 'string' ? result.keyHint : result.hint);
  return typeof raw === 'string' && raw.startsWith('…') && raw.length <= 8 ? raw : null;
}

// The sentence for a key refused before sending. view: decisionSettingsView of the same screen (which fields it shows); without one only this field is spoken of.
const KEY_COMPANY_CODES = Object.freeze({ DECISION_KEY_IS_GEMINI: 'gemini', DECISION_KEY_IS_OPENAI: 'openai', DECISION_KEY_IS_OTHER: 'other' });
function keyElsewhereText(company, provider, view) {
  const T = DECISION_PROVIDER_UI_TEXT, own = provider === 'gemini' || isGeminiTierProvider(provider) ? 'gemini' : 'openai';
  const slots = company === 'gemini' && view?.geminiTier ? view.geminiTier.slots.filter(slot => slot.canSave).map((slot, at) => (at ? slot.label.replace(/^Gemini /, '') : slot.label)) : [];
  const row = view?.providers?.rows.some(item => item.provider === company && item.canSave) === true;
  const where = slots.length ? T.keyGoesAbove(slots.join('나 '))
    : row && view.geminiTier && company === 'openai' ? T.keyGoesBelow(T.names.openai)
      : row && !view.geminiTier ? T.keyGoesPicked(T.names[company])
        : T.keyFieldTakes(T.names[own]);
  return [company === 'other' ? T.keyLooksOther : T.keyLooksLike(T.names[company]), T.keyNotSent(T.names[own]), where].join(' ');
}

/**
 * decisionCredentialOutcome({ result?, error? }) → { phase: 'done'|'error', text }
 * result: the 200 answer of POST /decision/credential; error: a failed request
 * ({ status, code, verification }).
 */
export function decisionCredentialOutcome({ result = null, error = null, provider = null, view = null } = {}) {
  if (result && !error) {
    const verification = typeof result.verification === 'string' ? result.verification : 'verified';
    // A key alone does nothing while the mode is 끔: say so next to the switch the person has to use.
    const slotLabel = isGeminiTierProvider(provider) ? DECISION_GEMINI_TIER_TEXT.slotLabels[provider] : null;
    const base = slotLabel && Object.hasOwn(DECISION_GEMINI_TIER_TEXT.savedOutcome, verification)
      ? DECISION_GEMINI_TIER_TEXT.savedOutcome[verification](slotLabel, geminiTierSlotHint(result, provider))
      : decisionVerificationText(verification, provider);
    const modeHint = result.mode === 'off' ? `${/[.。]$/.test(base) ? ' ' : ' · '}모드가 ‘끔’이라 아직 쓰이지 않습니다. 아래에서 ‘사용’을 고르면 쓸 수 있습니다.` : '';
    return { phase: verification === 'verified' ? 'done' : 'warning', verification, text: base + modeHint };
  }
  if (error?.code === 'DECISION_KEY_NOT_REPLACED') {
    const verification = typeof error.verification === 'string' ? error.verification : 'unreachable';
    const why = (Object.hasOwn(DECISION_NOT_REPLACED_TEXT, verification) ? DECISION_NOT_REPLACED_TEXT[verification] : null) || decisionVerificationText(verification, provider);
    return { phase: 'error', verification, text: `${why} · 새 키로 바꾸지 않았습니다. 지금 쓰는 키는 그대로입니다. 기존 키를 삭제한 뒤에는 이 키도 저장할 수 있습니다.` };
  }
  if (error?.code === 'DECISION_KEY_REJECTED') {
    const verification = typeof error.verification === 'string' ? error.verification : 'unreachable';
    return { phase: 'error', verification, text: `${decisionVerificationText(verification, provider)} · 키를 저장하지 않았습니다.` };
  }
  if (error?.code === 'DECISION_KEY_FILE_IN_USE') return { phase: 'error', verification: null, text: DECISION_PROVIDER_UI_TEXT.fileInUse };
  if (typeof error?.code === 'string' && Object.hasOwn(KEY_COMPANY_CODES, error.code)) return { phase: 'error', verification: null, text: keyElsewhereText(KEY_COMPANY_CODES[error.code], provider, view) };
  if (error?.code === 'DECISION_KEY_INVALID' && provider) return { phase: 'error', verification: null, text: DECISION_PROVIDER_UI_TEXT.keyInvalid };
  if (error?.code === 'DECISION_KEY_INVALID') return { phase: 'error', verification: null, text: 'API 키 형식이 아닙니다. sk-로 시작하는 키를 붙여 넣어 주세요.' };
  if (error?.code === 'DECISION_STORE_UNAVAILABLE' || error?.code === 'DECISION_STORE_FAILED') return { phase: 'error', verification: null, text: '이 컴퓨터에서 키를 저장하지 못했습니다.' };
  return { phase: 'error', verification: null, text: `${BRIDGE_PROGRAM_NAME}에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.` };
}

// c36 (flag): after the login line was typed the Claude section waits visibly and the screen checks the engine itself, so a successful sign-in shows at once and a login that ended without
// success shows an error at once. watchClaudeLogin polls `refresh()` every pollMs (the bridge coalesces checks), for at most boundMs:
//   'signedIn' (isSignedIn() true), 'ended' (sessionEnded() true and not signed in: the terminal's session exited or lost its connection), 'changed' (isCurrent() false), 'timeout' (the bound).
// The words of 'ended' are the existing error form (no new copy); a better sentence is a proposal in the report.
export const CLAUDE_LOGIN_WATCH = Object.freeze({ pollMs: 3000, boundMs: 300_000, terminalReadyMs: 5000, signinCardMs: 10_000 });
export const CLAUDE_LOGIN_ENDED_TEXT = 'Claude 상태를 바꾸지 못했습니다: 연결 프로그램 오류';
export async function watchClaudeLogin({ refresh, isSignedIn, sessionEnded, isCurrent = () => true, wait, now = Date.now, pollMs = CLAUDE_LOGIN_WATCH.pollMs, boundMs = CLAUDE_LOGIN_WATCH.boundMs } = {}) {
  const safeBoundMs = Number.isFinite(boundMs) && boundMs >= 0 ? Math.min(boundMs, 600_000) : CLAUDE_LOGIN_WATCH.boundMs;
  const safePollMs = Number.isFinite(pollMs) && pollMs >= 0 ? pollMs : CLAUDE_LOGIN_WATCH.pollMs;
  const started = now();
  while (now() - started < safeBoundMs) {
    try { await refresh(); } catch { /* a failed check is tried again at the next poll */ }
    // u1: signed in is checked first: once the login worked, the Settings row no longer offers a login (isCurrent turns false) and that is not "the account changed"
    let signed = false;
    try { signed = isSignedIn() === true; } catch { signed = false; }
    if (signed) return 'signedIn';
    let current = false;
    try { current = typeof isCurrent === 'function' ? Boolean(isCurrent()) : true; } catch { current = false; }
    if (!current) return 'changed';
    let ended = false;
    try { ended = sessionEnded() === true; } catch { ended = false; }
    if (ended) return 'ended';
    try { await wait(safePollMs); } catch { return 'changed'; }
  }
  return 'timeout';
}

// u1: may a login line be typed now? `editorReady` is the terminal's report of the shell's line editor (true while it reads a line; false before; null when unknown), `idleMs` the time since
// the shell last printed (null: nothing yet).
//  - editor up (true): yes, once the prompt has settled (PROMPT_SETTLE_MS) - the exact moment, however long the start-up files took.
//  - editor not up (false): the shell may be a slow start-up (wait on) or a shell without bracketed paste (bash 3.2: the editor never reports); only a long silence (NO_EDITOR_IDLE_MS) says it is
//    at its prompt. A start-up silent for longer than that is typed into early, as c35 did for every shell; the caller's bound ends the wait.
//  - unknown (null): c35's rule: some output, then `quietMs` of silence.
export const PROMPT_SETTLE_MS = 120;
export const NO_EDITOR_IDLE_MS = 2500;
export function shellReadyToType({ idleMs = null, editorReady = null } = {}, { quietMs = 400, settleMs = PROMPT_SETTLE_MS, noEditorIdleMs = NO_EDITOR_IDLE_MS } = {}) {
  if (editorReady === true) return idleMs === null || idleMs >= settleMs;
  if (editorReady === false) return idleMs !== null && idleMs >= noEditorIdleMs;
  return idleMs !== null && idleMs >= quietMs;
}

// --- Settings Tab 4 ('데이터와 초기화'): Advanced Diagnostics disclosure -----
// Quiet, collapsed-by-default home for developer/diagnostic tools (debug drawer
// and recovery log) so regular users see zero extra chrome noise on the topbar
// or Settings screen.
export const SETTINGS_ADVANCED_DIAGNOSTICS_COPY = Object.freeze({
  sectionTitle: '고급 · 진단',
  summary: '고급 · 개발자 진단',
  hint: '일반 사용에서는 열 필요가 없습니다. 연결·상태 점검이나 복구 기록을 확인할 때만 사용합니다.',
  openDebugDrawerLabel: '진단 서랍 열기',
  openRecoveryLabel: '복구 기록 보기',
});

export const SETTINGS_ADVANCED_DIAGNOSTICS_TESTIDS = Object.freeze({
  section: 'settings-advanced-diagnostics',
  disclosure: 'settings-advanced-diagnostics-details',
  summary: 'settings-advanced-diagnostics-summary',
  openDebugDrawer: 'settings-open-debug-drawer',
  openRecovery: 'settings-open-recovery',
});

/**
 * Pure view model for the collapsed Advanced Diagnostics section inside
 * Settings Tab 4 ('데이터와 초기화').
 */
export function advancedDiagnosticsView({ onOpenDebugDrawer = null, onOpenRecovery = null, open = false } = {}) {
  const C = SETTINGS_ADVANCED_DIAGNOSTICS_COPY;
  const T = SETTINGS_ADVANCED_DIAGNOSTICS_TESTIDS;
  return {
    sectionTitle: C.sectionTitle,
    summary: C.summary,
    hint: C.hint,
    open: open === true,
    sectionTestId: T.section,
    disclosureTestId: T.disclosure,
    summaryTestId: T.summary,
    actions: [
      {
        id: 'debug-drawer',
        label: C.openDebugDrawerLabel,
        testid: T.openDebugDrawer,
        enabled: typeof onOpenDebugDrawer === 'function',
        run: () => onOpenDebugDrawer?.(),
      },
      {
        id: 'recovery',
        label: C.openRecoveryLabel,
        testid: T.openRecovery,
        enabled: typeof onOpenRecovery === 'function',
        run: () => onOpenRecovery?.(),
      },
    ],
  };
}

/**
 * Builds the collapsed-by-default Advanced Diagnostics disclosure section for
 * Settings Tab 4 ('데이터와 초기화') using the surface's `el(tag, props, ...children)`.
 */
export function buildAdvancedDiagnosticsSection(el, {
  onOpenDebugDrawer = null,
  onOpenRecovery = null,
  open = false,
  onToggle = null,
} = {}) {
  if (typeof el !== 'function') return null;
  const view = advancedDiagnosticsView({ onOpenDebugDrawer, onOpenRecovery, open });
  const buttons = view.actions.map(action => el('button', {
    class: 'egd-settings-btn',
    type: 'button',
    disabled: action.enabled ? null : 'true',
    data: { testid: action.testid },
    onclick: () => { action.run(); },
  }, action.label));
  return el('section', {
    class: 'egd-settings-section egd-settings-advanced-section',
    'aria-label': view.sectionTitle,
    data: { testid: view.sectionTestId },
  },
    el('details', {
      class: 'egd-settings-pending-line egd-settings-tech-details egd-settings-advanced-details',
      open: view.open ? '' : null,
      data: { testid: view.disclosureTestId },
      ontoggle: typeof onToggle === 'function'
        ? (event) => {
          if (event?.currentTarget?.isConnected !== false) onToggle(Boolean(event?.currentTarget?.open));
        }
        : null,
    },
      el('summary', {
        class: 'egd-settings-advanced-summary',
        data: { testid: view.summaryTestId },
      }, view.summary),
      el('p', { class: 'egd-settings-form-hint' }, view.hint),
      el('div', { class: 'egd-settings-reset-row egd-settings-advanced-actions' }, ...buttons)));
}

// --- Settings Tab 1 ('계정'): Local Expiring Quota Reset Windows (Phase R5) ---
// Calm management card for user-entered subscription reset windows wired to
// GET/POST/DELETE /v1/resource-utilization/quotas. Paid credits are always
// protected on the bridge and never harvested as expiring quotas.
export const LOCAL_QUOTA_SETTINGS_LIMITS = Object.freeze({
  maxNameLength: 40,
  minRemainingPct: 0,
  maxRemainingPct: 100,
  minResetHours: 1,
  maxResetHours: 720,
});

export const LOCAL_QUOTA_SETTINGS_COPY = Object.freeze({
  sectionTitle: '할당량 초기화 일정',
  description: '초기화 전 남은 구독 사용량을 적어두면 자원 현황과 기억 지도의 기기·사용량에 함께 반영됩니다.',
  nameLabel: '서비스 이름',
  namePlaceholder: '예: Claude 주간',
  remainingPctLabel: '남은 비율(%)',
  resetHoursLabel: '초기화까지(시간)',
  addButton: '추가',
  addingButton: '추가하는 중…',
  deleteButton: '삭제',
  deletingButton: '삭제하는 중…',
  refreshButton: '다시 확인',
  loadingText: '저장된 할당량 일정을 불러오는 중입니다.',
  emptyText: '등록된 할당량 초기화 일정이 없습니다.',
  offlineText: '연결 프로그램에 닿지 않아 할당량 일정을 불러올 수 없습니다. 연결된 뒤 다시 확인해 주세요.',
  loadErrorText: '할당량 일정을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  saveErrorText: '할당량 일정을 저장하지 못했습니다. 입력값을 확인하거나 잠시 뒤 다시 시도해 주세요.',
  deleteErrorText: '할당량 일정을 삭제하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  storeUnavailableText: '이 컴퓨터에 할당량 일정을 저장할 수 없습니다.',
  notFoundText: '이미 삭제된 일정입니다. 목록을 새로고침했습니다.',
  expiredCountdown: '초기화 시간 지남',
  unknownCountdown: '초기화 시간 확인 안 됨',
  remainingText: pct => `${pct}% 남음`,
  deleteAriaLabel: label => (text(label) ? `${text(label)} 일정 삭제` : '할당량 일정 삭제'),
  addedText: label => (text(label) ? `'${text(label)}' 일정을 추가했습니다.` : '할당량 일정을 추가했습니다.'),
  deletedText: label => (text(label) ? `'${text(label)}' 일정을 삭제했습니다.` : '할당량 일정을 삭제했습니다.'),
  errors: Object.freeze({
    emptyName: '서비스 이름을 1~40자로 입력해 주세요.',
    tooLongName: '서비스 이름은 40자 이하로 입력해 주세요.',
    sensitiveName: '서비스 이름에는 이메일이나 키 정보를 넣을 수 없습니다.',
    invalidPct: '남은 비율은 0에서 100 사이의 숫자로 입력해 주세요.',
    invalidHours: '초기화까지 남은 시간은 1에서 720 사이의 숫자로 입력해 주세요.',
    offline: '연결 프로그램에 닿지 않아 일정을 변경할 수 없습니다. 연결된 뒤 다시 시도해 주세요.',
  }),
});

export const LOCAL_QUOTA_SETTINGS_TESTIDS = Object.freeze({
  section: 'settings-local-quotas',
  description: 'settings-local-quotas-desc',
  list: 'settings-local-quotas-list',
  row: 'settings-local-quota-row',
  empty: 'settings-local-quotas-empty',
  offline: 'settings-local-quotas-offline',
  refreshBtn: 'settings-local-quotas-refresh',
  form: 'settings-local-quota-form',
  nameInput: 'settings-local-quota-name',
  pctInput: 'settings-local-quota-pct',
  hoursInput: 'settings-local-quota-hours',
  addBtn: 'settings-local-quota-add',
  deleteBtn: 'settings-local-quota-delete',
  feedback: 'settings-local-quota-feedback',
});

const LOCAL_QUOTA_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const LOCAL_QUOTA_SECRET_RE = /sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|ghp_[A-Za-z0-9]{30,}|Bearer\s+[A-Za-z0-9._-]{16,}/i;
const LOCAL_QUOTA_EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

function fnv1aHex32(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function parseFiniteNumberInput(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const trimmed = value.trim();
  if (!trimmed) return NaN;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function parseQuotaResetMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function inferLocalQuotaIdentity(label, hours) {
  const lower = label.toLowerCase();
  let windowName = null;
  if (/5\s*(?:시간|h|hr)\b|5시간/i.test(lower)) windowName = '5h';
  else if (/(?:일간|하루|매일|daily|day|24h|1d)/i.test(lower)) windowName = 'daily';
  else if (/(?:주간|매주|weekly|week|7d)/i.test(lower)) windowName = 'weekly';
  else if (/(?:월간|매월|한\s*달|monthly|month|30d)/i.test(lower)) windowName = 'monthly';
  else windowName = hours <= 6 ? '5h' : hours <= 36 ? 'daily' : hours <= 240 ? 'weekly' : 'monthly';

  let provider = null;
  if (/claude|클로드/i.test(lower)) provider = 'claude';
  else if (/codex|chatgpt|코덱스/i.test(lower)) provider = 'codex';
  else if (/antigravity|안티그래비티|\bagy\b/i.test(lower)) provider = 'antigravity';
  else if (/gemini|제미나이/i.test(lower)) provider = 'gemini';
  else {
    const asciiSlug = lower.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20);
    provider = asciiSlug && LOCAL_QUOTA_SLUG_RE.test(asciiSlug) ? asciiSlug : `custom-${fnv1aHex32(lower)}`;
  }

  return { provider, window: windowName, id: `${provider}-${windowName}`.slice(0, 64) };
}

/**
 * Formats a quota reset timestamp into a concise Korean countdown string
 * (e.g. '14시간 후 초기화', '3일 2시간 후 초기화', '45분 후 초기화').
 */
export function formatLocalQuotaResetCountdown(resetAt, { nowMs = Date.now() } = {}) {
  const C = LOCAL_QUOTA_SETTINGS_COPY;
  const resetMs = parseQuotaResetMs(resetAt);
  if (resetMs === null) return C.unknownCountdown;
  const effectiveNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const diffMs = resetMs - effectiveNow;
  if (diffMs <= 0) return C.expiredCountdown;
  const totalMinutes = Math.max(1, Math.round(diffMs / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}분 후 초기화`;
  const totalHours = Math.round(diffMs / 3_600_000);
  if (totalHours < 48) return `${totalHours}시간 후 초기화`;
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}일 ${remHours}시간 후 초기화` : `${days}일 후 초기화`;
}

/**
 * Validates form inputs and constructs the exact POST /v1/resource-utilization/quotas payload.
 */
export function validateAndBuildLocalQuotaPayload({ name = '', remainingPct = '', resetHours = '' } = {}, { nowMs = Date.now() } = {}) {
  const C = LOCAL_QUOTA_SETTINGS_COPY;
  const L = LOCAL_QUOTA_SETTINGS_LIMITS;
  const cleanedName = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (!cleanedName || hasUnsafeAccountChars(cleanedName)) {
    return { ok: false, field: 'name', error: C.errors.emptyName };
  }
  if (cleanedName.length > L.maxNameLength) {
    return { ok: false, field: 'name', error: C.errors.tooLongName };
  }
  if (LOCAL_QUOTA_EMAIL_RE.test(cleanedName) || LOCAL_QUOTA_SECRET_RE.test(cleanedName) || redactAccountSecrets(cleanedName) !== cleanedName) {
    return { ok: false, field: 'name', error: C.errors.sensitiveName };
  }

  const pct = parseFiniteNumberInput(remainingPct);
  if (!Number.isFinite(pct) || pct < L.minRemainingPct || pct > L.maxRemainingPct) {
    return { ok: false, field: 'remainingPct', error: C.errors.invalidPct };
  }

  const hours = parseFiniteNumberInput(resetHours);
  if (!Number.isFinite(hours) || hours < L.minResetHours || hours > L.maxResetHours) {
    return { ok: false, field: 'resetHours', error: C.errors.invalidHours };
  }

  const effectiveNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const identity = inferLocalQuotaIdentity(cleanedName, hours);
  const remainingRatio = Math.round((pct / 100) * 10000) / 10000;
  const resetAt = Math.round(effectiveNow + hours * 3_600_000);

  return {
    ok: true,
    payload: {
      id: identity.id,
      provider: identity.provider,
      window: identity.window,
      label: cleanedName,
      remainingRatio,
      resetAt,
      isExpiring: true,
    },
  };
}

/** Maps bridge/network errors for local quota actions into calm Korean copy. */
export function localQuotaErrorText(error, action = 'load') {
  const C = LOCAL_QUOTA_SETTINGS_COPY;
  const code = text(error?.code);
  const status = Number.isInteger(error?.status) ? error.status : null;
  if (status === 0 || error?.offline === true) return action === 'load' ? C.offlineText : C.errors.offline;
  if (code === 'QUOTA_STORE_UNAVAILABLE') return C.storeUnavailableText;
  if (code === 'QUOTA_WINDOW_NOT_FOUND' || status === 404) return C.notFoundText;
  if (code === 'INVALID_QUOTA_WINDOW' || status === 400) return C.saveErrorText;
  if (action === 'save') return C.saveErrorText;
  if (action === 'delete') return C.deleteErrorText;
  return C.loadErrorText;
}

/**
 * Pure view model for the Settings Tab 1 ('계정') local quota reset schedule card.
 */
export function localQuotaSettingsView({
  quotas = [],
  connected = false,
  loading = false,
  offline = false,
  busy = false,
  deletingId = null,
  feedback = null,
  nowMs = Date.now(),
} = {}) {
  const C = LOCAL_QUOTA_SETTINGS_COPY;
  const effectiveNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const isOffline = offline === true || connected !== true;
  const safeFeedback = (() => {
    try {
      if (!object(feedback)) return null;
      const cleanedText = sanitizeAccountText(feedback.text);
      return cleanedText ? { ...feedback, text: cleanedText } : null;
    } catch { return null; }
  })();
  if (isOffline) {
    return {
      status: 'offline',
      title: C.sectionTitle,
      description: C.description,
      rows: [],
      canMutate: false,
      busy: false,
      statusNote: C.offlineText,
      feedback: safeFeedback,
    };
  }
  const rawList = Array.isArray(quotas) ? quotas.slice(0, 200) : [];
  const rows = [];
  for (const item of rawList) {
    if (!object(item)) continue;
    try {
      const id = text(item.id) || text(item.engineId);
      if (!id) continue;
      const label = sanitizeAccountText(item.label, 64) || id;
      const rawPct = Number.isFinite(item.remainingPct)
        ? item.remainingPct
        : Number.isFinite(item.remainingRatio)
          ? item.remainingRatio * 100
          : Number.isFinite(item.usedRatio)
            ? (1 - item.usedRatio) * 100
            : null;
      const clampedPct = rawPct === null ? null : Math.round(Math.max(0, Math.min(100, rawPct)));
      const resetMs = parseQuotaResetMs(item.resetsAtMs ?? item.resetsAt ?? item.resetAt);
      const deleting = deletingId === id;
      rows.push({
        id,
        label,
        remainingPct: clampedPct,
        remainingText: clampedPct === null ? COMMON_STATUS_COPY.unknown : C.remainingText(clampedPct),
        resetMs,
        countdownText: formatLocalQuotaResetCountdown(resetMs, { nowMs: effectiveNow }),
        deleting,
        canDelete: !busy && !deletingId,
      });
    } catch { /* skip hostile quota entry */ }
  }
  rows.sort((a, b) => {
    const aFuture = a.resetMs !== null && a.resetMs > effectiveNow;
    const bFuture = b.resetMs !== null && b.resetMs > effectiveNow;
    if (aFuture && bFuture) return a.resetMs - b.resetMs;
    if (aFuture) return -1;
    if (bFuture) return 1;
    return a.label.localeCompare(b.label);
  });
  const status = loading && rows.length === 0 ? 'loading' : rows.length > 0 ? 'ready' : 'empty';
  return {
    status,
    title: C.sectionTitle,
    description: C.description,
    rows,
    canMutate: !busy && !deletingId,
    busy: busy === true,
    statusNote: status === 'loading' ? C.loadingText : status === 'empty' ? C.emptyText : null,
    feedback: safeFeedback,
  };
}

/**
 * Builds the calm Settings Tab 1 ('계정') '할당량 초기화 일정' management section
 * using the surface's `el(tag, props, ...children)`.
 */
export function buildLocalQuotaSettingsSection(el, {
  view = null,
  formState = null,
  onInputChange = null,
  onSubmit = null,
  onDelete = null,
  onRefresh = null,
} = {}) {
  if (typeof el !== 'function') return null;
  const C = LOCAL_QUOTA_SETTINGS_COPY;
  const L = LOCAL_QUOTA_SETTINGS_LIMITS;
  const T = LOCAL_QUOTA_SETTINGS_TESTIDS;
  const resolvedView = object(view) ? view : localQuotaSettingsView();
  const state = object(formState) ? formState : {};
  const nameVal = typeof state.name === 'string' ? state.name : '';
  // Nobody has measured these for the reader: an empty box stays empty, so a number that was never typed is never saved.
  const pctVal = safeStr(state.remainingPct);
  const hoursVal = safeStr(state.resetHours);
  const fb = resolvedView.feedback;
  const feedbackId = 'egd-settings-local-quota-feedback';
  const formDisabled = !resolvedView.canMutate || resolvedView.status === 'offline';

  let listBlock = null;
  if (resolvedView.status === 'offline') {
    listBlock = el('div', {
      class: 'egd-settings-quota-status egd-settings-quota-offline',
      role: 'status',
      data: { testid: T.offline },
    },
      el('span', { class: 'egd-settings-quota-status-text' }, resolvedView.statusNote),
      typeof onRefresh === 'function'
        ? el('button', {
          class: 'egd-settings-btn',
          type: 'button',
          data: { testid: T.refreshBtn },
          onclick: () => { onRefresh(); },
        }, C.refreshButton)
        : null);
  } else if (resolvedView.status === 'loading') {
    listBlock = el('div', { class: 'egd-settings-empty', role: 'status' }, resolvedView.statusNote);
  } else if (resolvedView.rows.length === 0) {
    listBlock = el('div', { class: 'egd-settings-empty', data: { testid: T.empty } }, resolvedView.statusNote);
  } else {
    listBlock = el('ul', { class: 'egd-settings-quota-list', data: { testid: T.list } },
      ...resolvedView.rows.map(row => el('li', {
        class: 'egd-settings-quota-row',
        data: { testid: T.row, quotaId: row.id },
      },
        el('div', { class: 'egd-settings-quota-copy' },
          el('div', { class: 'egd-settings-quota-name' }, row.label),
          el('div', { class: 'egd-settings-quota-meta' },
            el('span', { class: 'egd-settings-plan-badge egd-settings-quota-pct' }, row.remainingText),
            el('span', { class: 'egd-settings-quota-countdown' }, row.countdownText))),
        el('button', {
          class: 'egd-settings-btn egd-settings-quota-delete',
          type: 'button',
          disabled: row.canDelete ? null : 'true',
          'aria-label': C.deleteAriaLabel(row.label),
          data: { testid: T.deleteBtn, quotaId: row.id },
          onclick: () => { if (row.canDelete && typeof onDelete === 'function') onDelete(row); },
        }, row.deleting ? C.deletingButton : C.deleteButton))));
  }

  const nameInput = el('input', {
    type: 'text',
    class: 'egd-settings-input egd-settings-quota-input',
    maxlength: String(L.maxNameLength),
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: C.namePlaceholder,
    value: nameVal,
    disabled: formDisabled ? 'true' : null,
    'aria-label': C.nameLabel,
    'aria-invalid': fb?.field === 'name' ? 'true' : null,
    'aria-describedby': fb?.field === 'name' ? feedbackId : null,
    data: { testid: T.nameInput },
    oninput: (ev) => { onInputChange?.('name', ev?.target?.value ?? nameInput.value ?? ''); },
  });
  const pctInput = el('input', {
    type: 'number',
    class: 'egd-settings-input egd-settings-quota-input',
    min: String(L.minRemainingPct),
    max: String(L.maxRemainingPct),
    step: '1',
    inputmode: 'numeric',
    value: pctVal,
    disabled: formDisabled ? 'true' : null,
    'aria-label': C.remainingPctLabel,
    'aria-invalid': fb?.field === 'remainingPct' ? 'true' : null,
    'aria-describedby': fb?.field === 'remainingPct' ? feedbackId : null,
    data: { testid: T.pctInput },
    oninput: (ev) => { onInputChange?.('remainingPct', ev?.target?.value ?? pctInput.value ?? ''); },
  });
  const hoursInput = el('input', {
    type: 'number',
    class: 'egd-settings-input egd-settings-quota-input',
    min: String(L.minResetHours),
    max: String(L.maxResetHours),
    step: '1',
    inputmode: 'numeric',
    value: hoursVal,
    disabled: formDisabled ? 'true' : null,
    'aria-label': C.resetHoursLabel,
    'aria-invalid': fb?.field === 'resetHours' ? 'true' : null,
    'aria-describedby': fb?.field === 'resetHours' ? feedbackId : null,
    data: { testid: T.hoursInput },
    oninput: (ev) => { onInputChange?.('resetHours', ev?.target?.value ?? hoursInput.value ?? ''); },
  });

  const form = el('form', {
    class: 'egd-settings-quota-form',
    novalidate: 'true',
    data: { testid: T.form },
    onsubmit: (ev) => {
      ev?.preventDefault?.();
      if (formDisabled) return;
      onSubmit?.({
        name: nameInput.value ?? nameVal,
        remainingPct: pctInput.value ?? pctVal,
        resetHours: hoursInput.value ?? hoursVal,
      });
    },
  },
    el('label', { class: 'egd-settings-quota-field egd-settings-quota-field-name' },
      el('span', { class: 'egd-settings-quota-field-label' }, C.nameLabel),
      nameInput),
    el('label', { class: 'egd-settings-quota-field egd-settings-quota-field-num' },
      el('span', { class: 'egd-settings-quota-field-label' }, C.remainingPctLabel),
      pctInput),
    el('label', { class: 'egd-settings-quota-field egd-settings-quota-field-num' },
      el('span', { class: 'egd-settings-quota-field-label' }, C.resetHoursLabel),
      hoursInput),
    el('button', {
      class: 'egd-settings-btn egd-settings-btn-primary egd-settings-quota-add-btn',
      type: 'submit',
      disabled: formDisabled ? 'true' : null,
      data: { testid: T.addBtn },
    }, resolvedView.busy ? C.addingButton : C.addButton));

  const feedbackNode = fb
    ? el('div', {
      id: feedbackId,
      class: `egd-settings-account-result egd-settings-inline-feedback egd-settings-account-result-${fb.phase}${fb.phase === 'done' ? ' egd-settings-inline-feedback-ok' : ''}`,
      role: fb.phase === 'error' ? 'alert' : 'status',
      data: { testid: T.feedback, phase: fb.phase, ...(fb.field ? { field: fb.field } : {}) },
    }, fb.text)
    : null;

  return el('section', {
    class: 'egd-settings-section egd-settings-quota-section',
    'aria-label': resolvedView.title,
    data: { testid: T.section, state: resolvedView.status },
  },
    el('div', { class: 'egd-settings-section-title' }, resolvedView.title),
    el('p', { class: 'egd-settings-section-sub egd-settings-quota-desc', data: { testid: T.description } }, resolvedView.description),
    listBlock,
    form,
    feedbackNode);
}
