// CU-01 host-activity view: what is happening on this Mac outside the Desk,
// who holds its mouse and keyboard, and the controls to pause, stop or hand
// back. The bridge's GET /host/activity and SSE 'host.activity' /
// 'host.control' frames (helper/egdesk-host-control.mjs) come in; Korean rows
// and button states go out, plus a small DOM renderer for the Desk window.
// No request, timer or global document here: the surface owns those.
//
// Privacy boundary (CU-01): rows carry app names, bundle ids, pids, counts,
// epochs and times only. Nothing here reads or shows screenshots, window
// titles, typed text, keys or coordinates; unknown row fields are dropped.
import { COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';

export const HOST_ACTIVITY_PATH = '/host/activity';
export const HOST_CONTROL_PATH = '/host/control';
export const HOST_ACTIVITY_ROW_LIMIT = 200;
export const HOST_ACTIONS = Object.freeze(['pause', 'stop', 'stopApp', 'handBack']);

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (map, key) => (typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined);
const CONTROL_BIDI_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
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
const safeProp = (obj, key) => {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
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
const redactSanitize = value => {
  let out = value
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
    .replace(CONTROL_BIDI_RE, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
  for (const [mark, re] of SECRET_PATTERNS) out = out.replace(re, mark);
  return out;
};
const text = (value, max = 128) => {
  if (typeof value !== 'string') return '';
  const cleaned = redactSanitize(value).replace(/[\r\n\t]+/g, ' ').trim();
  return clipSurrogateSafe(cleaned, max);
};
const int = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const validTimestamp = value => Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
const BUNDLE_ID = /^[A-Za-z0-9.-]{1,255}$/;
const ALLOWED_ACTION_TONES = new Set(['default', 'primary', 'danger']);
const MAX_RAW_ROWS_SCAN = 2000;

export const HOST_ACTIVITY_COPY = Object.freeze({
  factLease: '입력 권한',
  factGate: '조작 잠금',
  factAgent: '화면 감시',
  diagnosticsSummary: '진단 정보',
  epochLabel: epoch => `차례 ${epoch}`,
  epochUnknown: '차례 모름',
  leaseUnknown: '입력 권한 상태 모름',
  leaseRowPrefix: label => `입력 권한: ${label}`,
  gateOpen: '조작 허용됨',
  gateClosed: '조작 잠김',
  stopHint: '모든 Agent 입력을 끊고 조작을 잠급니다. 보내지 않은 동작은 버립니다.',
  handBackNeedMonitorHint: '화면 감시가 연결되어 있어야 조작 잠금을 해제할 수 있습니다.',
  handBackHint: '현재 상태로 Agent에게 다시 넘깁니다.',
  staleEpochError: '그 사이 입력 권한 상태가 바뀌었습니다. 새 상태를 확인한 뒤 다시 눌러 주세요.',
  noHeartbeatResult: '화면 감시 연결이 없어 돌려주지 못했습니다. 조작은 잠겨 있습니다.',
  gateBlockedResult: '조작 잠금을 해제할 수 없어 돌려주지 못했습니다. 새 상태를 확인한 뒤 다시 눌러 주세요.',
});

export const HOST_CONTROLLER_LABELS = Object.freeze({
  'egdesk-agent': { label: 'EG-Desk Agent가 조작 중', tone: 'agent' },
  'codex-computer-use': { label: 'Codex 컴퓨터 조작 중', tone: 'codex' },
  person: { label: '사람이 사용 중', tone: 'person' },
  none: { label: '조작하는 쪽 없음', tone: 'idle' },
});
const LEASE_LABELS = Object.freeze({ ready: '입력 권한 없음', user: '사람이 사용 중', ai: 'Agent가 입력 권한을 가짐', unavailable: 'Agent 입력 막힘' });
const LEASE_REASON_LABELS = Object.freeze({ monitor: '입력 감시 없음', guard: HOST_ACTIVITY_COPY.gateClosed, stopped: '중지됨' });
export const HOST_GATE_REASON_LABELS = Object.freeze({
  initial: '아직 열지 않음',
  'heartbeat-missing': '화면 감시 연결 없음',
  'heartbeat-stale': '화면 감시 응답 지연',
  'heartbeat-replay': '화면 감시 신호 이상',
  'unknown-state': '알 수 없는 입력 권한 상태',
  'stop-request': '중지 요청',
  'emergency-stop': '긴급 중지 키',
  error: '확인 오류',
});
const AGENT_LABELS = Object.freeze({
  idle: '화면 감시 대기', starting: '화면 감시 시작 중', ready: '화면 감시 중 · 입력 없음', restarting: '화면 감시 다시 시작 중',
  stopped: '화면 감시 멈춤', failed: '화면 감시 시작 실패', unavailable: '화면 감시를 쓸 수 없음', unknown: '화면 감시 상태 모름',
});
const AGENT_CODE_LABELS = Object.freeze({
  HOST_AGENT_UNSUPPORTED: '이 컴퓨터는 macOS가 아니라 화면 감시를 쓸 수 없습니다.',
  HOST_AGENT_EXECUTABLE: '화면 감시 프로그램(egdesk-helper)이 아직 빌드되지 않았습니다.',
  HOST_AGENT_FAILED: '화면 감시가 여러 번 멈춰 다시 시작하지 않습니다.',
});
const COMMAND_PHASES = Object.freeze({
  dispatched: '동작 보냄', 'not-dispatched': '동작 보내지 않음', finished: '동작 끝', preempted: '동작 중단됨',
  unknown: '동작 결과 모름', cleanup: '눌린 키·버튼 정리',
});
export const HOST_ACTION_LABELS = Object.freeze({
  pause: '일시중지 · 내가 쓰기', stop: '모두 중지', stopApp: '이 앱만 중지', handBack: 'Agent에게 돌려주기',
});
export const HOST_ACTIVITY_NOTES = Object.freeze({
  privacy: '화면, 창 제목, 입력한 글자는 저장하거나 보여 주지 않습니다. 앱 이름·번호·횟수와 시각만 표시합니다.',
  codexDisplayOnly: 'Codex가 조작하는 중에 사람이 손대도 자동으로 멈추지 않고 표시만 합니다. 멈추려면 [일시중지]나 [모두 중지]를 누르세요.',
  observeOnly: '지금 화면 감시는 입력을 보내지 않고 입력 감시도 없어 EG-Desk Agent의 입력은 계속 막혀 있습니다.',
  chord: '긴급 중지 키 Ctrl+Alt+Shift+.는 입력 모니터링 권한이 필요해 아직 연결되지 않았습니다. 지금은 [모두 중지]를 쓰세요.',
});

function appOf(value) {
  if (!object(value)) return null;
  const rawBundle = safeProp(value, 'bundleId');
  const bundleId = typeof rawBundle === 'string' && BUNDLE_ID.test(rawBundle) ? rawBundle : null;
  const name = text(safeProp(value, 'name')) || null;
  const rawPid = safeProp(value, 'pid');
  const pid = Number.isSafeInteger(rawPid) && rawPid > 0 ? rawPid : null;
  if (!bundleId && !name && !pid) return null;
  const since = safeProp(value, 'since');
  return { bundleId, name, pid, ...(validTimestamp(since) ? { since } : {}) };
}
const appLabel = app => app ? (app.name || app.bundleId || (app.pid ? `pid ${app.pid}` : '알 수 없는 앱')) : '알 수 없는 앱';

// Only the fields each row kind is known to carry; anything else is dropped.
function rowOf(value) {
  try {
    if (!object(value) || !Number.isSafeInteger(value.seq) || !validTimestamp(value.at)) return null;
    const base = { seq: value.seq, at: value.at, kind: value.kind };
    switch (value.kind) {
      case 'front-app': {
        const app = appOf(value.app);
        if (!app) return null;
        return { ...base, app, previous: appOf(value.previous), duringCodex: value.duringCodex === true,
          ...(int(value.returnedAfterMs) !== null ? { returnedAfterMs: value.returnedAfterMs } : {}) };
      }
      case 'service': return { ...base, running: value.running === true, pidCount: int(value.pidCount) ?? 0 };
      case 'codex-computer': return { ...base, runId: text(value.runId), calls: int(value.calls) ?? 0, active: value.active === true };
      case 'control': {
        const event = ['state', 'yielded', 'stopped', 'gate'].includes(value.event) ? value.event : null;
        if (!event) return null;
        return { ...base, event, state: text(value.state, 16) || null, from: text(value.from, 16) || null, epoch: int(value.epoch),
          reason: text(value.reason, 32) || null, scope: value.scope === 'app' ? 'app' : value.scope === 'all' ? 'all' : null,
          app: text(value.app, 256) || null, notDispatched: int(value.notDispatched) ?? 0, inFlight: int(value.inFlight) ?? 0 };
      }
      case 'command': {
        if (typeof value.phase !== 'string' || !Object.hasOwn(COMMAND_PHASES, value.phase)) return null;
        return { ...base, phase: value.phase, app: text(value.app, 256) || null, code: typeof value.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value.code) ? value.code : null,
          steps: int(value.steps) };
      }
      default: return null;
    }
  } catch {
    return null;
  }
}

function controlOf(value) {
  try {
    if (!object(value)) return null;
    const rawLease = value.lease;
    const lease = object(rawLease) ? {
      state: typeof rawLease.state === 'string' && Object.hasOwn(LEASE_LABELS, rawLease.state) ? rawLease.state : null,
      epoch: int(rawLease.epoch),
      yielded: rawLease.yielded === true,
      held: rawLease.held === true,
      reasons: Array.isArray(rawLease.reasons) ? rawLease.reasons.filter(reason => typeof reason === 'string' && Object.hasOwn(LEASE_REASON_LABELS, reason)) : [],
      stoppedApps: Array.isArray(rawLease.stoppedApps) ? rawLease.stoppedApps.slice(0, 64).map(app => text(app, 256)).filter(Boolean).slice(0, 32) : [],
      activeCalls: int(rawLease.activeCalls) ?? 0,
    } : null;
    const rawGate = value.gate;
    const gate = object(rawGate) ? {
      state: rawGate.state === 'open' ? 'open' : 'closed',
      epoch: int(rawGate.epoch),
      reason: typeof rawGate.reason === 'string' && Object.hasOwn(HOST_GATE_REASON_LABELS, rawGate.reason) ? rawGate.reason : null,
      heartbeatAgeMs: int(rawGate.heartbeatAgeMs),
    } : null;
    const rawAgent = value.agent;
    const agent = object(rawAgent) ? {
      state: typeof rawAgent.state === 'string' && Object.hasOwn(AGENT_LABELS, rawAgent.state) ? rawAgent.state : 'unknown',
      alive: rawAgent.alive === true,
      inputMonitor: rawAgent.inputMonitor === true,
      code: text(rawAgent.code, 64) || null,
    } : null;
    const rawCodex = value.codex;
    const codex = object(rawCodex) ? { active: rawCodex.active === true, calls: int(rawCodex.calls) ?? 0, runId: text(rawCodex.runId) || null } : null;
    const rawService = value.service;
    return {
      controller: typeof value.controller === 'string' && Object.hasOwn(HOST_CONTROLLER_LABELS, value.controller) ? value.controller : 'none',
      target: appOf(value.target),
      lease, gate, agent, codex,
      serviceRunning: object(rawService) ? rawService.running === true ? true : rawService.running === false ? false : null : null,
      at: validTimestamp(value.at) ? value.at : null,
    };
  } catch {
    return null;
  }
}

/** A GET /host/activity answer as the view keeps it; null when unusable. */
export function normalizeHostActivity(raw) {
  const control = controlOf(raw);
  if (!control) return null;
  const rawRows = safeProp(raw, 'rows');
  const rows = Array.isArray(rawRows) ? rawRows.slice(-MAX_RAW_ROWS_SCAN).map(rowOf).filter(Boolean) : [];
  return { ...control, rows: rows.slice(-HOST_ACTIVITY_ROW_LIMIT) };
}

/**
 * Apply one SSE frame. 'host.activity' adds a row (a seq already kept is
 * ignored), 'host.control' replaces the state but keeps the rows. Returns
 * the same object when nothing changed.
 */
export function reduceHostActivityEvent(state, event) {
  if (!object(event)) return state;
  const evType = safeProp(event, 'type');
  const existingRows = Array.isArray(safeProp(state, 'rows')) ? state.rows : [];
  if (evType === 'host.control') {
    const control = controlOf(safeProp(event, 'control'));
    if (!control) return state;
    return { ...control, rows: existingRows };
  }
  if (evType === 'host.activity') {
    const row = rowOf(safeProp(event, 'row'));
    if (!row || !state) return state;
    if (existingRows.some(kept => kept?.seq === row.seq)) return state;
    const rows = [...existingRows.filter(Boolean), row].sort((a, b) => a.at - b.at || a.seq - b.seq).slice(-HOST_ACTIVITY_ROW_LIMIT);
    return { ...state, rows };
  }
  return state;
}

function rowView(row, formatTime) {
  const time = formatTime(row.at);
  const view = (title, detail = null, tone = 'default', diagnostic = null) => ({
    id: `host-row-${row.seq}`, kind: row.kind, time, title, detail, tone, ...(diagnostic ? { diagnostic } : {}),
  });
  switch (row.kind) {
    case 'front-app': {
      const parts = [];
      if (row.duringCodex) parts.push('Codex 조작 중');
      if (row.returnedAfterMs !== undefined) parts.push(`${Math.max(1, Math.round(row.returnedAfterMs / 1000))}초 만에 원래 앱으로 돌아옴`);
      if (row.previous) parts.push(`이전: ${appLabel(row.previous)}`);
      return view(`앞 앱: ${appLabel(row.app)}`, parts.join(' · ') || null, row.duringCodex ? 'codex' : 'default');
    }
    case 'service': return view(row.running ? 'OpenAI 컴퓨터 조작 서비스 실행' : 'OpenAI 컴퓨터 조작 서비스 종료', null, 'codex');
    case 'codex-computer':
      return view(row.active ? `Codex 컴퓨터 조작 시작 · ${row.calls}번째` : `Codex 컴퓨터 조작 끝 · 모두 ${row.calls}번`, null, 'codex');
    case 'control': {
      const epoch = row.epoch !== null ? HOST_ACTIVITY_COPY.epochLabel(row.epoch) : null;
      if (row.event === 'state') return view(HOST_ACTIVITY_COPY.leaseRowPrefix(own(LEASE_LABELS, row.state) ?? '알 수 없음'), null, row.state === 'ai' ? 'agent' : 'default', epoch);
      if (row.event === 'yielded') return view(row.reason === 'user-request' ? '일시중지 · 사람에게 넘김' : '사람이 손대서 Agent가 양보함', null, 'person', epoch);
      if (row.event === 'stopped') {
        const what = row.scope === 'app' ? `${row.app ?? '앱'} 중지` : '모든 Agent 입력 중지';
        const detail = [`보내지 않은 동작 ${row.notDispatched}개`, row.inFlight ? `진행 중이던 동작 ${row.inFlight}개 정리` : null].filter(Boolean).join(' · ') || null;
        return view(what, detail, 'danger', epoch);
      }
      const reason = row.reason ? own(HOST_GATE_REASON_LABELS, row.reason) ?? null : null;
      return view(row.state === 'open' ? HOST_ACTIVITY_COPY.gateOpen : HOST_ACTIVITY_COPY.gateClosed, reason, row.state === 'open' ? 'agent' : 'danger', epoch);
    }
    case 'command': {
      const detail = [row.app, row.steps !== null ? `입력 ${row.steps}번` : null, row.code].filter(Boolean).join(' · ');
      return view(own(COMMAND_PHASES, row.phase) ?? COMMAND_PHASES.unknown, detail || null, ['preempted', 'unknown'].includes(row.phase) ? 'danger' : 'agent');
    }
    default: return view('알 수 없는 기록');
  }
}

/**
 * What the Desk window shows. connected false (bridge away) keeps the last
 * rows but disables every control and says the state is not current.
 */
export function hostActivityView(state, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const connected = safeOpts.connected !== undefined ? safeOpts.connected : true;
  const rawFormatTime = typeof safeOpts.formatTime === 'function' ? safeOpts.formatTime : (at => validTimestamp(at) ? new Date(at).toLocaleTimeString('ko-KR') : '');
  const formatTime = at => { try { const out = rawFormatTime(at); return typeof out === 'string' ? out : ''; } catch { return ''; } };
  if (!state || typeof state !== 'object') {
    return { status: connected ? 'loading' : 'offline', title: connected ? COMMON_STATUS_COPY.loading : '연결이 끊겼습니다',
      controller: null, target: null, lease: null, gate: null, agent: null, rows: [], actions: [], notes: [HOST_ACTIVITY_NOTES.privacy] };
  }
  const lease = safeProp(state, 'lease');
  const gate = safeProp(state, 'gate');
  const agent = safeProp(state, 'agent');
  const controllerId = safeProp(state, 'controller');
  const controller = own(HOST_CONTROLLER_LABELS, controllerId) ?? HOST_CONTROLLER_LABELS.none;
  const leaseReasons = Array.isArray(safeProp(lease, 'reasons')) ? lease.reasons : [];
  const leaseStoppedApps = Array.isArray(safeProp(lease, 'stoppedApps')) ? lease.stoppedApps : [];
  const leaseView = lease && typeof lease === 'object' ? {
    label: lease.state ? (own(LEASE_LABELS, lease.state) ?? HOST_ACTIVITY_COPY.leaseUnknown) : HOST_ACTIVITY_COPY.leaseUnknown,
    epoch: lease.epoch ?? null,
    epochLabel: lease.epoch != null ? HOST_ACTIVITY_COPY.epochLabel(lease.epoch) : HOST_ACTIVITY_COPY.epochUnknown,
    reasons: leaseReasons.map(reason => own(LEASE_REASON_LABELS, reason)).filter(Boolean),
    yielded: lease.yielded === true,
    stoppedApps: leaseStoppedApps,
  } : null;
  const gateView = gate && typeof gate === 'object' ? {
    open: gate.state === 'open',
    label: gate.state === 'open' ? HOST_ACTIVITY_COPY.gateOpen : HOST_ACTIVITY_COPY.gateClosed,
    reason: gate.state === 'open' ? null : gate.reason ? (own(HOST_GATE_REASON_LABELS, gate.reason) ?? null) : null,
    epoch: gate.epoch ?? null,
  } : null;
  const agentView = agent && typeof agent === 'object' ? {
    label: own(AGENT_LABELS, agent.state) ?? AGENT_LABELS.unknown,
    detail: agent.code ? own(AGENT_CODE_LABELS, agent.code) ?? null : null,
    alive: agent.alive === true,
  } : null;
  const rawTarget = safeProp(state, 'target');
  const target = rawTarget && typeof rawTarget === 'object' ? {
    label: appLabel(rawTarget),
    sub: [rawTarget.bundleId, rawTarget.pid ? `pid ${rawTarget.pid}` : null].filter(Boolean).join(' · ') || null,
    bundleId: rawTarget.bundleId ?? null,
  } : null;
  const live = connected === true;
  const stopped = Boolean(leaseReasons.includes('stopped'));
  const handBackReady = live && lease?.epoch != null && gate?.epoch != null && (lease.yielded || stopped || gate.state === 'closed');
  const actions = [
    { id: 'pause', label: HOST_ACTION_LABELS.pause, tone: 'default', enabled: live && Boolean(lease) && !lease.yielded,
      hint: '지금 하던 Agent 동작을 멈추고 사람이 Mac을 씁니다. [Agent에게 돌려주기]를 누를 때까지 Agent는 기다립니다.' },
    { id: 'stopApp', label: HOST_ACTION_LABELS.stopApp, tone: 'default', enabled: live && Boolean(target?.bundleId),
      hint: target ? `${target.label}에 대한 Agent 동작만 멈춥니다.` : '앞 앱을 알 수 없어 쓸 수 없습니다.' },
    { id: 'stop', label: HOST_ACTION_LABELS.stop, tone: 'danger', enabled: live,
      hint: HOST_ACTIVITY_COPY.stopHint },
    { id: 'handBack', label: HOST_ACTION_LABELS.handBack, tone: 'primary', enabled: Boolean(handBackReady),
      hint: gate?.state === 'closed' && !agent?.alive ? HOST_ACTIVITY_COPY.handBackNeedMonitorHint : HOST_ACTIVITY_COPY.handBackHint },
  ];
  const notes = [HOST_ACTIVITY_NOTES.privacy, HOST_ACTIVITY_NOTES.codexDisplayOnly];
  if (agent && !agent.inputMonitor) notes.push(HOST_ACTIVITY_NOTES.observeOnly);
  notes.push(HOST_ACTIVITY_NOTES.chord);
  const rawRows = safeProp(state, 'rows');
  const rows = (Array.isArray(rawRows) ? rawRows : []).filter(r => r && typeof r === 'object').map(row => rowView(row, formatTime)).reverse();
  const codex = safeProp(state, 'codex');
  return {
    status: live ? 'live' : 'offline',
    title: live ? null : '연결이 끊겨 지금 상태가 아닙니다',
    controller: { ...controller, id: controllerId },
    target, lease: leaseView, gate: gateView, agent: agentView,
    codex: codex?.active ? `Codex 컴퓨터 조작 ${codex.calls}번째 진행 중` : null,
    rows, actions, notes,
  };
}

/** The POST /host/control request for one button, with the epochs the screen showed. */
export function hostControlRequest(action, state) {
  if (!HOST_ACTIONS.includes(action) || !state || typeof state !== 'object') return null;
  if (action === 'pause' || action === 'stop') return { path: HOST_CONTROL_PATH, body: { action } };
  if (action === 'stopApp') {
    const bundleId = safeProp(safeProp(state, 'target'), 'bundleId');
    return typeof bundleId === 'string' && bundleId ? { path: HOST_CONTROL_PATH, body: { action, target: { bundleId } } } : null;
  }
  const leaseEpoch = safeProp(safeProp(state, 'lease'), 'epoch');
  const gateEpoch = safeProp(safeProp(state, 'gate'), 'epoch');
  if (leaseEpoch == null || gateEpoch == null) return null;
  return { path: HOST_CONTROL_PATH, body: { action, epoch: leaseEpoch, gateEpoch } };
}

// CU-05 in-app emergency stop: Ctrl+Alt+Shift+. while the EG-Desk window has
// focus (the OS-wide hotkey needs input monitoring and is not here). The same
// test as helper/egdesk-host-input-gate.mjs isEmergencyStopChord: the physical
// key (code 'Period') decides, key '.' or '>' only when code is absent, and
// Command must be up. A held key's repeats never send twice.
export const EMERGENCY_STOP_LABEL = 'Ctrl+Alt+Shift+.';
export const EMERGENCY_STOP_REQUEST = Object.freeze({ path: HOST_CONTROL_PATH, body: Object.freeze({ action: 'emergencyStop' }) });
export function isEmergencyStopChord(event) {
  if (!event || typeof event !== 'object') return false;
  try {
    const flag = name => event[`${name}Key`] === true || event[name] === true;
    if (!flag('ctrl') || !flag('alt') || !flag('shift') || flag('meta')) return false;
    if (typeof event.code === 'string' && event.code) return event.code === 'Period';
    return event.key === '.' || event.key === '>';
  } catch {
    return false;
  }
}

/**
 * createEmergencyStopShortcut({ post, notify }) → { keydown(event), busy() }.
 * keydown returns true when it took the chord (the caller then consumes the
 * event); post(body) sends POST /host/control; notify({tone,text}) shows the
 * Korean outcome. One request at a time; repeats of a held chord are taken but
 * not sent again.
 */
export function createEmergencyStopShortcut(opts = {}) {
  const { post, notify = () => {} } = opts && typeof opts === 'object' ? opts : {};
  let inFlight = false;
  const say = notice => { try { notify(notice); } catch {} };
  return {
    keydown(event) {
      if (!isEmergencyStopChord(event)) return false;
      if (safeProp(event, 'repeat') === true || inFlight) return true;
      if (typeof post !== 'function') { say({ tone: 'error', text: '연결이 없어 긴급 중지를 보내지 못했습니다.' }); return true; }
      inFlight = true;
      Promise.resolve().then(() => post({ ...EMERGENCY_STOP_REQUEST.body }))
        .then(result => say({ tone: 'status', text: `긴급 중지(${EMERGENCY_STOP_LABEL}): ${hostControlResultText('emergencyStop', result)}` }),
          error => say({ tone: 'error', text: `긴급 중지를 보내지 못했습니다. ${hostControlErrorText(error)}` }))
        .finally(() => { inFlight = false; });
      return true;
    },
    busy: () => inFlight,
  };
}

/** Korean text for a failed control request. */
export function hostControlErrorText(error) {
  const rawCode = safeProp(error, 'code');
  const code = typeof rawCode === 'string' ? rawCode : '';
  if (code === 'HOST_CONTROL_STALE_EPOCH') return HOST_ACTIVITY_COPY.staleEpochError;
  if (code === 'HOST_CONTROL_INVALID_TARGET') return '중지할 앱을 알 수 없습니다.';
  return '요청을 보내지 못했습니다. 연결을 확인한 뒤 다시 눌러 주세요.';
}

/** Korean text for a control answer the bridge accepted. */
export function hostControlResultText(action, result) {
  if (action === 'handBack') {
    const gateCode = safeProp(result, 'gateCode');
    if (gateCode === 'INPUT_GATE_NO_HEARTBEAT') return HOST_ACTIVITY_COPY.noHeartbeatResult;
    if (gateCode) return HOST_ACTIVITY_COPY.gateBlockedResult;
    if (safeProp(result, 'ok') === false) return safeProp(result, 'code') === 'INPUT_HELD' ? '키나 버튼이 눌려 있어 아직 돌려줄 수 없습니다.' : '돌려주지 못했습니다.';
    return 'Agent에게 돌려줬습니다.';
  }
  if (action === 'pause') return 'Agent를 멈췄습니다. 지금은 사람이 씁니다.';
  if (action === 'stopApp') {
    const appName = text(safeProp(safeProp(result, 'ack'), 'app'), 256) || '이 앱';
    return `${appName}에 대한 Agent 동작을 멈췄습니다.`;
  }
  return `모든 Agent 입력을 멈췄습니다. 보내지 않은 동작 ${int(safeProp(safeProp(result, 'ack'), 'notDispatched')) ?? 0}개를 버렸습니다.`;
}

/**
 * createEGDeskHostActivityView({ document }) → { element, update, dispose }.
 * update(view, { onAction, notice, busy }) redraws from hostActivityView();
 * onAction(id) is called for an enabled button. testids: host-activity,
 * host-activity-controller, host-activity-target, host-activity-lease,
 * host-activity-gate, host-activity-agent, host-activity-action-<id>,
 * host-activity-row, host-activity-notice, host-activity-note.
 */
export function createEGDeskHostActivityView(opts = {}) {
  const { document } = opts && typeof opts === 'object' ? opts : {};
  if (typeof document?.createElement !== 'function') throw new TypeError('A document is required');
  const make = (tag, className = '', value, testid = null) => {
    const node = document.createElement(tag);
    node.className = className;
    if (value !== undefined && value !== null) {
      let str = '';
      if (typeof value === 'string') str = value;
      else if (typeof value !== 'symbol') { try { str = String(value); } catch { str = ''; } }
      node.textContent = str;
    }
    if (testid) node.setAttribute('data-testid', testid);
    return node;
  };
  const element = make('section', 'egd-host-activity', undefined, 'host-activity');
  element.setAttribute('aria-label', 'EG-Desk 밖 조작');
  let listeners = [];
  let disposed = false;
  const clear = () => {
    const current = listeners;
    listeners = [];
    for (const [node, listener] of current) {
      try { node.removeEventListener('click', listener); } catch {}
    }
    try {
      while (element.firstChild) element.removeChild(element.firstChild);
    } catch {}
  };
  const fact = (label, value, sub, testid, tone = null) => {
    const node = make('div', 'egd-host-activity-fact', undefined, testid);
    if (tone) node.setAttribute('data-tone', tone);
    node.append(make('span', 'egd-host-activity-fact-label', label), make('strong', 'egd-host-activity-fact-value', value));
    if (sub) node.append(make('span', 'egd-host-activity-fact-sub', sub));
    return node;
  };
  function update(view, updateOpts = {}) {
    if (disposed) return;
    const { onAction = null, notice = null, busy = false } = updateOpts && typeof updateOpts === 'object' ? updateOpts : {};
    clear();
    element.setAttribute('data-state', view?.status ?? 'loading');
    if (view?.title) element.append(make('div', 'egd-host-activity-banner', view.title, 'host-activity-banner'));
    const facts = make('div', 'egd-host-activity-facts');
    if (view?.controller) facts.append(fact('지금 조작', view.controller.label, view.codex, 'host-activity-controller', view.controller.tone));
    facts.append(fact('대상 앱', view?.target?.label ?? '알 수 없음', view?.target?.sub ?? null, 'host-activity-target'));
    if (view?.lease) facts.append(fact(HOST_ACTIVITY_COPY.factLease, view.lease.label, (Array.isArray(view.lease.reasons) ? view.lease.reasons : []).join(' · ') || null, 'host-activity-lease'));
    if (view?.gate) facts.append(fact(HOST_ACTIVITY_COPY.factGate, view.gate.label, view.gate.reason || null, 'host-activity-gate', view.gate.open ? 'agent' : 'danger'));
    if (view?.agent) facts.append(fact(HOST_ACTIVITY_COPY.factAgent, view.agent.label, view.agent.detail, 'host-activity-agent'));
    element.append(facts);
    if (Array.isArray(view?.actions) && view.actions.length) {
      const bar = make('div', 'egd-host-activity-actions');
      for (const action of view.actions) {
        if (!action || typeof action !== 'object') continue;
        const tone = ALLOWED_ACTION_TONES.has(action.tone) ? action.tone : 'default';
        const actionId = HOST_ACTIONS.includes(action.id) ? action.id : 'unknown';
        const button = make('button', `egd-settings-btn egd-host-activity-action egd-host-activity-action-${tone}`, action.label, `host-activity-action-${actionId}`);
        button.setAttribute('type', 'button');
        button.setAttribute('title', typeof action.hint === 'string' ? action.hint : '');
        const enabled = action.enabled && !busy && typeof onAction === 'function';
        if (!enabled) button.setAttribute('disabled', 'true');
        button.disabled = !enabled;
        if (enabled) {
          const listener = () => { if (!disposed) onAction(action.id); };
          button.addEventListener('click', listener);
          listeners.push([button, listener]);
        }
        bar.append(button);
      }
      element.append(bar);
    }
    if (notice && typeof notice === 'object') {
      const node = make('div', 'egd-host-activity-notice', notice.text, 'host-activity-notice');
      node.setAttribute('role', notice.tone === 'error' ? 'alert' : 'status');
      element.append(node);
    }
    const list = make('ol', 'egd-host-activity-rows');
    list.setAttribute('aria-label', '조작 기록');
    const viewRows = Array.isArray(view?.rows) ? view.rows : [];
    for (const row of viewRows) {
      if (!row || typeof row !== 'object') continue;
      const item = make('li', 'egd-host-activity-row', undefined, 'host-activity-row');
      item.setAttribute('data-kind', typeof row.kind === 'string' ? row.kind : 'unknown');
      item.setAttribute('data-tone', typeof row.tone === 'string' ? row.tone : 'default');
      item.append(make('time', 'egd-host-activity-row-time', row.time), make('span', 'egd-host-activity-row-title', row.title));
      if (row.detail) item.append(make('span', 'egd-host-activity-row-detail', row.detail));
      list.append(item);
    }
    if (!viewRows.length) list.append(make('li', 'egd-host-activity-empty', '아직 기록이 없습니다.'));
    element.append(list);
    const diagLines = [];
    if (view?.lease?.epochLabel) diagLines.push(`${HOST_ACTIVITY_COPY.factLease}: ${view.lease.epochLabel}`);
    if (view?.gate && view.gate.epoch !== null && view.gate.epoch !== undefined) diagLines.push(`${HOST_ACTIVITY_COPY.factGate}: ${HOST_ACTIVITY_COPY.epochLabel(view.gate.epoch)}`);
    for (const row of viewRows) {
      if (row?.diagnostic) diagLines.push(`${row.time} · ${row.title} · ${row.diagnostic}`);
    }
    if (diagLines.length) {
      const diag = make('details', 'egd-host-activity-diagnostics', undefined, 'host-activity-diagnostics');
      diag.append(make('summary', 'egd-host-activity-diagnostics-summary', HOST_ACTIVITY_COPY.diagnosticsSummary));
      for (const line of diagLines) diag.append(make('div', 'egd-host-activity-diagnostics-line', line));
      element.append(diag);
    }
    for (const note of Array.isArray(view?.notes) ? view.notes : []) element.append(make('p', 'egd-host-activity-note', note, 'host-activity-note'));
  }
  function dispose() {
    disposed = true;
    clear();
  }
  return { element, update, dispose };
}
