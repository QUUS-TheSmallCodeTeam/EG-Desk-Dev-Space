// Round n design ninth pass (lane AGENTON; philosophy P16, gap V15: the working Agent is seen on the card it works on). With the
// canonical look on, a card an Agent is working on carries one small mark at its head corner: the Agent's face as the chat draws
// it. The V9-AGENTON CSS block lets it breathe while the work goes on and gives it one ring when the work stops; then it is gone.
// The mark is drawn only from a fact the surface already holds:
//   Browser card: the BRW-13 badge says 'operating' and the run bindings of that card name the Agent (AGENT-05 identity).
//   File card: a run in progress changed files inside the card's verified project root (AGENT-05 file badge, busy).
// No fact, no mark: nothing is guessed for other kinds of card. Paint only: the card's place, size and stacking are never written.
// Look off: sync returns before any write (a mark this module itself put earlier is taken away). Pure: timers are handed in.
export const AGENTON_CLASS = 'egd-agent-on';
export const AGENTON_AVATAR_CLASS = 'egd-codex-message-avatar';
export const AGENTON_STATE_ATTR = 'data-egd-agent-on';
export const AGENTON_SIGNATURE_ATTR = 'data-egd-agent-on-face';
export const AGENTON_RING_MS = 1200; // the CSS block's ring time (kept equal by the lane test)

const AGENT_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const AGENT_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const AGENT_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|Cookie|Set-Cookie|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|\uBE44\uBC00\uBC88\uD638|\uD328\uC2A4\uC6CC\uB4DC|\uC554\uD638|\uC2DC\uD06C\uB9BF|\uD1A0\uD070|\uD0A4|[\u1100-\u11ff])/i;
const AGENT_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const AGENT_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const AGENT_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const AGENT_SECRET_COOKIE_RE = /\b((?:set-)?cookie)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+(?:;\s*(?:[A-Za-z0-9_.-]+(?:=[^\s,;]*)?))*)/gi;
const AGENT_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const AGENT_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const AGENT_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const AGENT_SECRET_KO_KV_RE = /(?<![0-9.,kKmM\uB9CC\uCC9C\uBC31\uC5B5\p{L}])(\uBE44\uBC00\uBC88\uD638|\uD328\uC2A4\uC6CC\uB4DC|\uC554\uD638|\uC778\uC99D\s*\uD1A0\uD070|\uC561\uC138\uC2A4\s*\uD1A0\uD070|\uB9AC\uD504\uB808\uC2DC\s*\uD1A0\uD070|API\s*\uD0A4|\uC2DC\uD06C\uB9BF\s*\uD0A4|\uBE44\uBC00\s*\uD0A4)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

const safeToString = value => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'symbol') return '';
  try { return String(value); } catch { return ''; }
};

function redactAgentSecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !AGENT_SECRET_QUICK_RE.test(value)) return typeof value === 'string' ? value : '';
  let out = value
    .replace(AGENT_SECRET_PEM_RE, placeholder)
    .replace(AGENT_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(AGENT_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(AGENT_SECRET_COOKIE_RE, `$1$2 ${placeholder}`)
    .replace(AGENT_SECRET_JWT_RE, placeholder)
    .replace(AGENT_SECRET_TOKEN_RE, placeholder)
    .replace(AGENT_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(AGENT_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(AGENT_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}

function sanitizeAgentLine(value, max = 0) {
  const raw = safeToString(value);
  if (!raw) return '';
  const clean = redactAgentSecrets(raw.replace(AGENT_UNSAFE_CTRL_RE, ' ').replace(AGENT_LONE_SURROGATE_RE, ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (max > 0) {
    const chars = [...clean];
    return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean;
  }
  return clean;
}

const finiteOr = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const safeConnected = card => {
  try { return card?.isConnected !== false; } catch { return false; }
};

const nameOf = value => (typeof value === 'string' && value.trim() ? value.trim() : '');
const displayNameOf = value => (typeof value === 'string' ? sanitizeAgentLine(value, 80) : '');

/** Browser card: working only while the badge is 'operating' and the bindings resolved an Agent ('recent' shows a remembered one: not working). */
export function browserFact(badgeView, identityView) {
  try {
    const name = displayNameOf(identityView?.name);
    if (badgeView?.mode !== 'operating' || identityView?.shown !== true || !name) return null;
    return { working: true, name, avatar: identityView.avatar || null };
  } catch { return null; }
}

/** File card: working only while the badge's run is in progress. */
export function fileFact(badge) {
  try {
    const name = displayNameOf(badge?.name);
    if (badge?.busy !== true || !name) return null;
    return { working: true, name, avatar: badge.avatar || null };
  } catch { return null; }
}

/**
 * createAgentOn({ isOn, setTimer, clearTimer, face, make }) → { sync, clearAll, dispose }.
 * - face(avatar, name) → { text, photo, toneClass }: the chat's own face view.
 * - make({ className, name, text, photo }) → a new element (the surface builds it; nothing is looked up here).
 * - sync(card, fact): fact from browserFact / fileFact (null: no work). True while a mark is on the card.
 */
export function createAgentOn({ isOn, setTimer, clearTimer, face, make } = {}) {
  let disposed = false;
  const on = () => { if (disposed) return false; try { return typeof isOn === 'function' && isOn() === true; } catch { return false; } };
  const leaving = new WeakMap(); // mark → timer id
  const activeMarks = new Set(); // mounted marks (for clearAll/dispose)
  const find = card => { try { return [...(card?.children || [])].find(child => child?.classList?.contains(AGENTON_CLASS)) || null; } catch { return null; } };
  const drop = mark => {
    if (!mark) return;
    activeMarks.delete(mark);
    const timer = leaving.get(mark);
    if (timer !== undefined) {
      leaving.delete(mark);
      try { if (typeof clearTimer === 'function') clearTimer(timer); } catch { /* timer gone */ }
    }
    try { mark.remove(); } catch { /* the mark is gone */ }
  };
  const clearAll = () => {
    for (const mark of [...activeMarks]) drop(mark);
    activeMarks.clear();
  };
  return {
    sync(card, fact) {
      const mark = find(card);
      if (!on()) { if (mark) drop(mark); return false; }
      if (!card || !safeConnected(card) || typeof card.appendChild !== 'function') return false;
      let working = false;
      let cleanName = '';
      let avatar = null;
      try {
        working = fact?.working === true;
        cleanName = working ? displayNameOf(fact.name) : '';
        avatar = working ? (fact.avatar || null) : null;
      } catch {
        return false;
      }
      if (working && cleanName) {
        if (typeof face !== 'function' || typeof make !== 'function') return false;
        let view = null;
        try { view = face(avatar, cleanName); } catch { return false; }
        const text = typeof view?.text === 'string' ? view.text : '';
        const photo = typeof view?.photo === 'string' && view.photo ? view.photo : null;
        const toneClass = typeof view?.toneClass === 'string' ? view.toneClass : '';
        if (!text && !photo) return false;
        const signature = [cleanName, photo || text, toneClass].join('\u0000');
        if (mark && mark.getAttribute(AGENTON_STATE_ATTR) === 'working' && mark.getAttribute(AGENTON_SIGNATURE_ATTR) === signature) {
          activeMarks.add(mark);
          return true;
        }
        try {
          const next = make({ className: `${AGENTON_AVATAR_CLASS} ${AGENTON_CLASS}${toneClass}`, name: cleanName, text, photo });
          if (!next || typeof next.setAttribute !== 'function') return false;
          next.setAttribute(AGENTON_STATE_ATTR, 'working');
          next.setAttribute(AGENTON_SIGNATURE_ATTR, signature);
          if (mark) drop(mark);
          card.appendChild(next);
          activeMarks.add(next);
          return true;
        } catch { return false; }
      }
      if (!mark) return false;
      if (leaving.has(mark)) return true; // the ring is running
      if (typeof setTimer !== 'function') { drop(mark); return false; } // without a timer the ring could never be taken off
      try {
        mark.setAttribute(AGENTON_STATE_ATTR, 'done');
        activeMarks.add(mark);
        leaving.set(mark, setTimer(() => {
          if (disposed) return;
          leaving.delete(mark);
          activeMarks.delete(mark);
          try { mark.remove(); } catch { /* gone */ }
        }, AGENTON_RING_MS));
        return true;
      } catch { drop(mark); return false; }
    },
    clearAll,
    dispose() {
      disposed = true;
      clearAll();
    },
  };
}

// EGDESK_AGENT_ONSITE_PRESENCE-BEGIN
// W4 (flag EGDESK_AGENT_ONSITE_PRESENCE, capability agentOnsitePresence, default off):
// Unified on-site presence grammar shared across Browser, File, Chat, Terminal and Memo cards:
// breathing dashed card outline in an agent-specific non-primary color token + corner face +
// agent name + 1-line current action + aria-live="polite" status. On completion the card edge
// pulses gently once and recedes; off-screen completed cards emit a short directional edge cue.
// Interrupted, failed, or disconnected runs are never left stuck in 'working'.
export const AGENT_ONSITE_CAPABILITY = 'agentOnsitePresence';
export const AGENT_ONSITE_ROOT_CLASS = 'egd-agent-onsite-presence';
export const AGENT_ONSITE_CLASS = 'egd-agent-onsite';
export const AGENT_ONSITE_STATE_ATTR = 'data-egd-onsite-state';
export const AGENT_ONSITE_COLOR_ATTR = 'data-egd-agent-color';
export const AGENT_ONSITE_SIG_ATTR = 'data-egd-onsite-sig';
export const AGENT_ONSITE_KIND_ATTR = 'data-egd-onsite-kind';
export const AGENT_ONSITE_COLOR_SLOTS = 6;
export const AGENT_ONSITE_DONE_MS = 1800;
export const AGENT_ONSITE_STOPPED_MS = 4500;
export const AGENT_ONSITE_EDGE_MS = 5500;
export const AGENT_ONSITE_CARD_KINDS = Object.freeze(['browser', 'file', 'chat', 'terminal', 'memo']);
export const AGENT_ONSITE_STATES = Object.freeze({
  working: 'working',
  done: 'done',
  interrupted: 'interrupted',
  failed: 'failed',
});

// Single copy constant for all W4 user-facing labels.
export const AGENT_ONSITE_TEXT = Object.freeze({
  workingDefault: '작업 중',
  browserWorking: '화면 다루는 중',
  browserReading: '화면 읽는 중',
  fileWorking: '파일 다루는 중',
  chatWorking: '답변 작성 중',
  terminalWorking: '명령 실행 중',
  memoWorking: '메모 답 정리 중',
  done: '작업 마침',
  interrupted: '작업 중단됨',
  failed: '작업 실패',
  disconnected: '연결 끊김 · 확인 필요',
  edgeDoneSuffix: '작업 마침 · 클릭해 이동',
  edgeWorkingSuffix: '작업 중 · 클릭해 이동',
  edgeInterruptedSuffix: '작업 중단됨 · 클릭해 이동',
  edgeFailedSuffix: '작업 실패 · 클릭해 이동',
});

export function agentOnsiteEnabled(bridgeState) {
  return bridgeState?.capabilities?.[AGENT_ONSITE_CAPABILITY] === true;
}

export function trimOnsiteLine(value, max = 36) {
  const limit = Number.isFinite(Number(max)) ? Math.floor(Number(max)) : 36;
  if (limit <= 0) return '';
  return sanitizeAgentLine(value, limit);
}

export function agentColorSlot(identity) {
  try {
    const key = nameOf(typeof identity === 'string' ? identity : (identity?.agentKey || identity?.profileId || identity?.agentId || identity?.name));
    if (!key) return 0;
    let hash = 2166136261;
    for (let i = 0; i < key.length; i += 1) {
      hash ^= key.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) % AGENT_ONSITE_COLOR_SLOTS;
  } catch { return 0; }
}

function latestRunActivityLine(run, preferredKind = null) {
  const list = Array.isArray(run?.activities) ? run.activities : [];
  const match = (predicate) => {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const item = list[i];
      if (!item || !predicate(item)) continue;
      const label = trimOnsiteLine(item.title || item.summary || item.detail?.command || item.command || '');
      if (label) return label;
    }
    return '';
  };
  if (preferredKind) {
    const busyPreferred = match(item => item.kind === preferredKind && ['inProgress', 'running', 'streaming'].includes(item.status));
    if (busyPreferred) return busyPreferred;
    const anyPreferred = match(item => item.kind === preferredKind);
    if (anyPreferred) return anyPreferred;
  }
  return match(item => ['inProgress', 'running', 'streaming'].includes(item.status))
    || match(item => item.kind !== 'hostNotice');
}

function isBusyRunStatus(status) {
  return ['running', 'inProgress', 'queued', 'starting', 'stopping', 'submitting'].includes(String(status || ''));
}

export function mapRunPresenceState(run, { connected = true, kind = 'chat', line = '' } = {}) {
  try {
    if (!run || typeof run !== 'object') return null;
    const status = safeToString(run.status || '');
    const fallbackWork = kind === 'terminal' ? AGENT_ONSITE_TEXT.terminalWorking
      : kind === 'browser' ? AGENT_ONSITE_TEXT.browserWorking
      : kind === 'file' ? AGENT_ONSITE_TEXT.fileWorking
      : kind === 'memo' ? AGENT_ONSITE_TEXT.memoWorking
      : AGENT_ONSITE_TEXT.chatWorking;
    if (run.error?.code === 'RUNTIME_LOST' || status === 'unavailable') {
      return Object.freeze({ state: AGENT_ONSITE_STATES.interrupted, statusText: AGENT_ONSITE_TEXT.disconnected });
    }
    if (status === 'failed') {
      return Object.freeze({ state: AGENT_ONSITE_STATES.failed, statusText: AGENT_ONSITE_TEXT.failed });
    }
    if (status === 'interrupted' || status === 'cancelled' || status === 'blocked') {
      return Object.freeze({ state: AGENT_ONSITE_STATES.interrupted, statusText: AGENT_ONSITE_TEXT.interrupted });
    }
    if (status === 'completed') {
      return Object.freeze({ state: AGENT_ONSITE_STATES.done, statusText: AGENT_ONSITE_TEXT.done });
    }
    if (isBusyRunStatus(status) || run.busy === true) {
      if (connected === false || run.stopUnconfirmed === true) {
        return Object.freeze({ state: AGENT_ONSITE_STATES.interrupted, statusText: AGENT_ONSITE_TEXT.disconnected });
      }
      const detail = trimOnsiteLine(line) || latestRunActivityLine(run, kind === 'terminal' ? 'commandExecution' : null) || fallbackWork;
      return Object.freeze({ state: AGENT_ONSITE_STATES.working, statusText: detail });
    }
    return null;
  } catch { return null; }
}

function normalizedState(value) {
  return value && Object.hasOwn(AGENT_ONSITE_STATES, value) ? value : null;
}

function fileBasename(filePath) {
  const clean = nameOf(filePath);
  if (!clean) return '';
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : clean;
}

export function onsiteCardFact(kind, input = {}) {
  try {
    if (!AGENT_ONSITE_CARD_KINDS.includes(kind) || !input || typeof input !== 'object') return null;
    if (kind === 'browser') {
      const badgeView = input.badgeView || null;
      const identityView = input.identityView || null;
      const name = displayNameOf(identityView?.name || input.name);
      if (!name) return null;
      const explicit = normalizedState(input.state);
      if (explicit) {
        const statusText = trimOnsiteLine(input.statusText)
          || (explicit === 'done' ? AGENT_ONSITE_TEXT.done
            : explicit === 'failed' ? AGENT_ONSITE_TEXT.failed
            : explicit === 'interrupted' ? AGENT_ONSITE_TEXT.interrupted
            : AGENT_ONSITE_TEXT.browserWorking);
        const agentKey = nameOf(identityView?.profileId || input.agentKey || name);
        return Object.freeze({ kind, state: explicit, name, agentKey, avatar: identityView?.avatar || input.avatar || null, colorSlot: agentColorSlot(agentKey), statusText });
      }
      if (badgeView?.mode !== 'operating' || identityView?.shown !== true) return null;
      const reading = badgeView.reading === true || badgeView.compactLabel === 'read';
      const statusText = trimOnsiteLine(input.stepLine) || (reading ? AGENT_ONSITE_TEXT.browserReading : AGENT_ONSITE_TEXT.browserWorking);
      const agentKey = nameOf(identityView?.profileId || input.agentKey || name);
      return Object.freeze({ kind, state: AGENT_ONSITE_STATES.working, name, agentKey, avatar: identityView.avatar || null, colorSlot: agentColorSlot(agentKey), statusText });
    }
    if (kind === 'file') {
      const badge = input.badge || input;
      const name = displayNameOf(badge?.name);
      if (!name) return null;
      const explicit = normalizedState(input.state);
      if (!explicit && badge?.busy !== true) return null;
      const state = explicit || AGENT_ONSITE_STATES.working;
      const firstFile = Array.isArray(badge?.files) && badge.files.length ? fileBasename(badge.files[0]) : '';
      const statusText = trimOnsiteLine(input.statusText)
        || (state === 'done' ? AGENT_ONSITE_TEXT.done
          : state === 'failed' ? AGENT_ONSITE_TEXT.failed
          : state === 'interrupted' ? AGENT_ONSITE_TEXT.interrupted
          : firstFile ? trimOnsiteLine(`${firstFile} · ${AGENT_ONSITE_TEXT.fileWorking}`) : AGENT_ONSITE_TEXT.fileWorking);
      const agentKey = nameOf(badge?.profileId || input.agentKey || name);
      return Object.freeze({ kind, state, name, agentKey, avatar: badge?.avatar || null, colorSlot: agentColorSlot(agentKey), statusText });
    }
    if (kind === 'chat') {
      const name = displayNameOf(input.name || input.agent?.name || input.run?.authorName);
      if (!name) return null;
      const mapped = normalizedState(input.state)
        ? { state: input.state, statusText: trimOnsiteLine(input.statusText) || AGENT_ONSITE_TEXT[input.state] || AGENT_ONSITE_TEXT.chatWorking }
        : mapRunPresenceState(input.run, { connected: input.connected !== false, kind: 'chat', line: input.statusText });
      if (!mapped) return null;
      const agentKey = nameOf(input.agentKey || input.agent?.profileId || input.run?.agentProfileId || name);
      return Object.freeze({ kind, state: mapped.state, name, agentKey, avatar: input.avatar || input.agent?.avatar || input.run?.authorAvatar || null, colorSlot: agentColorSlot(agentKey), statusText: mapped.statusText });
    }
    if (kind === 'terminal') {
      const name = displayNameOf(input.name || input.agent?.name || input.run?.authorName);
      if (!name) return null;
      const explicit = normalizedState(input.state);
      const mapped = explicit
        ? { state: explicit, statusText: trimOnsiteLine(input.statusText || input.command) || AGENT_ONSITE_TEXT[explicit] || AGENT_ONSITE_TEXT.terminalWorking }
        : input.run ? mapRunPresenceState(input.run, { connected: input.connected !== false, kind: 'terminal', line: input.command || input.statusText })
        : input.busy === true ? { state: AGENT_ONSITE_STATES.working, statusText: trimOnsiteLine(input.command || input.statusText) || AGENT_ONSITE_TEXT.terminalWorking }
        : null;
      if (!mapped) return null;
      const agentKey = nameOf(input.agentKey || input.agent?.profileId || input.run?.agentProfileId || name);
      return Object.freeze({ kind, state: mapped.state, name, agentKey, avatar: input.avatar || input.agent?.avatar || input.run?.authorAvatar || null, colorSlot: agentColorSlot(agentKey), statusText: mapped.statusText });
    }
    if (kind === 'memo') {
      const pending = Array.isArray(input.pending) ? input.pending : [];
      const failed = Array.isArray(input.failed) ? input.failed : [];
      const explicit = normalizedState(input.state);
      if (explicit) {
        const name = displayNameOf(input.name);
        if (!name) return null;
        const agentKey = nameOf(input.agentKey || name);
        const statusText = trimOnsiteLine(input.statusText) || AGENT_ONSITE_TEXT[explicit] || AGENT_ONSITE_TEXT.memoWorking;
        return Object.freeze({ kind, state: explicit, name, agentKey, avatar: input.avatar || null, colorSlot: agentColorSlot(agentKey), statusText });
      }
      const lookupMemoAgent = agentId => {
        if (typeof input.agentOf !== 'function') return null;
        try { return input.agentOf(agentId) || null; } catch { return null; }
      };
      const firstPending = pending.find(item => item && typeof item === 'object');
      if (firstPending) {
        const profile = lookupMemoAgent(firstPending.agentId);
        const name = displayNameOf(profile?.name || firstPending.agentName || input.fallbackName);
        if (!name) return null;
        const agentKey = nameOf(profile?.id || firstPending.agentId || name);
        return Object.freeze({ kind, state: AGENT_ONSITE_STATES.working, name, agentKey, avatar: profile?.avatar || null, colorSlot: agentColorSlot(agentKey), statusText: AGENT_ONSITE_TEXT.memoWorking });
      }
      const firstFailed = failed.find(item => item && typeof item === 'object');
      if (firstFailed) {
        const profile = lookupMemoAgent(firstFailed.agentId);
        const name = displayNameOf(profile?.name || firstFailed.agentName || input.fallbackName);
        if (!name) return null;
        const agentKey = nameOf(profile?.id || firstFailed.agentId || name);
        return Object.freeze({ kind, state: AGENT_ONSITE_STATES.failed, name, agentKey, avatar: profile?.avatar || null, colorSlot: agentColorSlot(agentKey), statusText: AGENT_ONSITE_TEXT.failed });
      }
      return null;
    }
    return null;
  } catch { return null; }
}

export function onsiteEdgeLabel(baseLabel, entry) {
  try {
    const suffix = entry?.state === AGENT_ONSITE_STATES.done ? AGENT_ONSITE_TEXT.edgeDoneSuffix
      : entry?.state === AGENT_ONSITE_STATES.failed ? AGENT_ONSITE_TEXT.edgeFailedSuffix
      : entry?.state === AGENT_ONSITE_STATES.interrupted ? AGENT_ONSITE_TEXT.edgeInterruptedSuffix
      : AGENT_ONSITE_TEXT.edgeWorkingSuffix;
    const who = displayNameOf(entry?.name);
    const head = trimOnsiteLine(baseLabel, 80);
    return [head, who ? `${who} ${suffix}` : suffix].filter(Boolean).join(' · ');
  } catch { return ''; }
}

export const AGENT_ONSITE_EDGE_LAYOUT = Object.freeze({
  defaultOnsiteWidth: 144,
  defaultOnsiteHeight: 28,
  defaultTopOnsiteHeight: 22,
  tightTopOnsiteHeight: 18,
  compactOnsiteWidth: 44,
  defaultRegularWidth: 22,
  defaultRegularHeight: 22,
  defaultMoreMinWidth: 32,
  dockGap: 12,
  dotGap: 8,
  laneGap: 8,
  edgePad: 8,
  topCardGap: 2,
  cardGap: 4,
});

function finiteRect(rect) {
  if (!rect || typeof rect !== 'object') return null;
  const left = Number(rect.left);
  const top = Number(rect.top);
  const right = Number.isFinite(Number(rect.right)) ? Number(rect.right) : left + Number(rect.width);
  const bottom = Number.isFinite(Number(rect.bottom)) ? Number(rect.bottom) : top + Number(rect.height);
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return null;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function estimateDotSize(dot, measured, isOnsite, opts = null) {
  const mw = Number(measured?.width);
  const mh = Number(measured?.height);
  const topOnsite = isOnsite && dot?.side === 'top';
  const tightFit = isOnsite && (dot?.fit === 'tight' || dot?.fit === 'tight-compact');
  const compactFit = isOnsite && (dot?.fit === 'compact' || dot?.fit === 'tight-compact');
  const rawTight = Number(opts?.tightTopHeight);
  const rawCompact = Number(opts?.compactWidth);
  const tightH = Number.isFinite(rawTight) && rawTight > 0 ? Math.ceil(rawTight) : AGENT_ONSITE_EDGE_LAYOUT.tightTopOnsiteHeight;
  const compactW = Number.isFinite(rawCompact) && rawCompact > 0 ? Math.ceil(rawCompact) : AGENT_ONSITE_EDGE_LAYOUT.compactOnsiteWidth;
  if (Number.isFinite(mw) && mw > 0 && Number.isFinite(mh) && mh > 0) {
    const rawW = Math.max(isOnsite ? 28 : AGENT_ONSITE_EDGE_LAYOUT.defaultRegularWidth, Math.ceil(mw));
    const rawH = Math.max(
      tightFit ? tightH : (topOnsite ? AGENT_ONSITE_EDGE_LAYOUT.defaultTopOnsiteHeight : (isOnsite ? 24 : AGENT_ONSITE_EDGE_LAYOUT.defaultRegularHeight)),
      Math.ceil(mh),
    );
    return {
      width: compactFit ? Math.min(rawW, compactW) : rawW,
      height: tightFit ? Math.min(rawH, tightH) : rawH,
    };
  }
  if (isOnsite) {
    return {
      width: compactFit ? compactW : AGENT_ONSITE_EDGE_LAYOUT.defaultOnsiteWidth,
      height: tightFit ? tightH : (topOnsite ? AGENT_ONSITE_EDGE_LAYOUT.defaultTopOnsiteHeight : AGENT_ONSITE_EDGE_LAYOUT.defaultOnsiteHeight),
    };
  }
  if (dot?.type === 'more' || Number(dot?.count) > 1) {
    const labelLen = safeToString(dot?.text || '+9').length;
    return {
      width: Math.max(AGENT_ONSITE_EDGE_LAYOUT.defaultMoreMinWidth, 16 + labelLen * 8),
      height: AGENT_ONSITE_EDGE_LAYOUT.defaultRegularHeight,
    };
  }
  return {
    width: AGENT_ONSITE_EDGE_LAYOUT.defaultRegularWidth,
    height: AGENT_ONSITE_EDGE_LAYOUT.defaultRegularHeight,
  };
}

export function onsiteEdgeDotRect(dot, size = null, isOnsite = false, opts = null) {
  const s = estimateDotSize(dot, size, isOnsite, opts);
  const x = Math.round(finiteOr(dot?.x, 0));
  const y = Math.round(finiteOr(dot?.y, 0));
  if (isOnsite) {
    if (dot?.side === 'left') return { left: x, top: y - s.height / 2, right: x + s.width, bottom: y + s.height / 2, width: s.width, height: s.height };
    if (dot?.side === 'right') return { left: x - s.width, top: y - s.height / 2, right: x, bottom: y + s.height / 2, width: s.width, height: s.height };
    if (dot?.side === 'top') return { left: x - s.width / 2, top: y, right: x + s.width / 2, bottom: y + s.height, width: s.width, height: s.height };
  }
  return { left: x - s.width / 2, top: y - s.height / 2, right: x + s.width / 2, bottom: y + s.height / 2, width: s.width, height: s.height };
}

export function edgeRectsOverlapArea(a, b) {
  if (!a || !b) return 0;
  if (![a.left, a.top, a.right, a.bottom, b.left, b.top, b.right, b.bottom].every(Number.isFinite)) return 0;
  const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

export function edgeRectsMinGap(a, b) {
  if (!a || !b) return Infinity;
  if (![a.left, a.top, a.right, a.bottom, b.left, b.top, b.right, b.bottom].every(Number.isFinite)) return Infinity;
  const gx = Math.max(a.left - b.right, b.left - a.right);
  const gy = Math.max(a.top - b.bottom, b.top - a.bottom);
  return Math.max(gx, gy);
}

function packIntervals1D(items, lo, hi, gap) {
  if (!items.length) return [];
  const minLo = Math.ceil(lo);
  const maxHi = Math.floor(hi);
  const off = new Array(items.length);
  off[0] = items[0].half;
  for (let i = 1; i < items.length; i += 1) {
    off[i] = off[i - 1] + items[i - 1].half + gap + items[i].half;
  }
  const totalSpan = off[items.length - 1] + items[items.length - 1].half;
  if (minLo + totalSpan > maxHi) return null;
  const maxU = maxHi - totalSpan;
  const blocks = [];
  for (let i = 0; i < items.length; i += 1) {
    const desired = Math.min(Math.max(items[i].target - off[i], minLo), maxU);
    blocks.push({ sum: desired, count: 1, start: i, end: i });
    while (blocks.length >= 2) {
      const curr = blocks[blocks.length - 1];
      const prev = blocks[blocks.length - 2];
      if (prev.sum * curr.count > curr.sum * prev.count) {
        prev.sum += curr.sum;
        prev.count += curr.count;
        prev.end = curr.end;
        blocks.pop();
      } else {
        break;
      }
    }
  }
  const centers = new Array(items.length);
  for (const b of blocks) {
    const u = Math.min(Math.max(Math.round(b.sum / b.count), minLo), maxU);
    for (let i = b.start; i <= b.end; i += 1) centers[i] = u + off[i];
  }
  return centers;
}

function packEntriesIntoLanes(entries, axis, perpAxis, lo, hi, gap, laneStart, laneStep) {
  if (!entries.length) return;
  const sorted = [...entries].sort((a, b) => a[axis] - b[axis]);
  const span = Math.max(0, Math.floor(hi) - Math.ceil(lo));
  const lanes = [];
  let current = [];
  let used = 0;
  for (const entry of sorted) {
    const width = entry.half(axis) * 2;
    const nextUsed = current.length ? used + gap + width : width;
    if (current.length && nextUsed > span) {
      lanes.push(current);
      current = [entry];
      used = width;
    } else {
      current.push(entry);
      used = nextUsed;
    }
  }
  if (current.length) lanes.push(current);
  lanes.forEach((lane, laneIndex) => {
    const perp = Math.round(laneStart + laneIndex * laneStep);
    const items = lane.map(entry => ({ target: entry[axis], half: entry.half(axis) }));
    const packed = packIntervals1D(items, lo, hi, gap);
    lane.forEach((entry, idx) => {
      entry[perpAxis] = perp;
      entry[axis] = packed ? packed[idx] : Math.round((lo + hi) / 2);
    });
  });
}

function spanFor(list, axis, gap) {
  if (!list.length) return 0;
  let total = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (i > 0) total += gap;
    total += list[i].half(axis) * 2;
  }
  return total;
}

function bandOverlaps(rect, low, high, verticalBand = true) {
  if (!rect) return false;
  return verticalBand ? (rect.bottom > low && rect.top < high) : (rect.right > low && rect.left < high);
}

function findNearestFree1D(target, halfSpan, lo, hi, blockedIntervals, isValid = null) {
  const minLo = Math.ceil(lo);
  const maxHi = Math.floor(hi);
  if (maxHi - minLo < halfSpan * 2) return null;
  const sorted = blockedIntervals
    .filter(seg => Array.isArray(seg) && Number.isFinite(seg[0]) && Number.isFinite(seg[1]) && seg[1] > seg[0])
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const seg of sorted) {
    if (!merged.length || seg[0] > merged[merged.length - 1][1]) merged.push([seg[0], seg[1]]);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], seg[1]);
  }
  let cursor = minLo;
  let best = null;
  let bestDist = Infinity;
  const testSpan = (spanLo, spanHi) => {
    const minCenter = Math.ceil(spanLo + halfSpan);
    const maxCenter = Math.floor(spanHi - halfSpan);
    if (maxCenter < minCenter) return;
    const cand = Math.min(Math.max(Math.round(target), minCenter), maxCenter);
    const dist = Math.abs(cand - target);
    if (dist < bestDist && (!isValid || isValid(cand))) {
      bestDist = dist;
      best = cand;
    }
  };
  for (const [bLo, bHi] of merged) {
    if (bLo > cursor) testSpan(cursor, Math.min(bLo, maxHi));
    cursor = Math.max(cursor, bHi);
    if (cursor >= maxHi) break;
  }
  if (cursor < maxHi) testSpan(cursor, maxHi);
  return best;
}

/**
 * Pure non-overlapping layout for W4 onsite edge pills alongside regular edge dots,
 * viewport chrome (#egd-dock, left rail/zoom indicator, top rail, right HUD), and
 * visible card outer borders on all four sides.
 * Untouched on any side that has zero W4 onsite pills.
 */
export function layoutOnsiteEdgeDots(dots = [], {
  isOnsite = null,
  measure = null,
  viewport = null,
  safe = null,
  dock = null,
  avoidLeft = [],
  avoidRight = [],
  avoidTop = [],
  avoidCards = [],
  dockGap = AGENT_ONSITE_EDGE_LAYOUT.dockGap,
  dotGap = AGENT_ONSITE_EDGE_LAYOUT.dotGap,
  laneGap = AGENT_ONSITE_EDGE_LAYOUT.laneGap,
  edgePad = AGENT_ONSITE_EDGE_LAYOUT.edgePad,
  topCardGap = AGENT_ONSITE_EDGE_LAYOUT.topCardGap,
  cardGap = AGENT_ONSITE_EDGE_LAYOUT.cardGap,
  tightTopHeight = AGENT_ONSITE_EDGE_LAYOUT.tightTopOnsiteHeight,
  compactWidth = AGENT_ONSITE_EDGE_LAYOUT.compactOnsiteWidth,
} = {}) {
  const list = Array.isArray(dots) ? dots : [];
  if (!list.length || typeof isOnsite !== 'function') return list;
  const vw = Number(viewport?.width);
  const vh = Number(viewport?.height);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || !(vw > 0) || !(vh > 0)) return list;
  dockGap = Math.max(0, finiteOr(dockGap, AGENT_ONSITE_EDGE_LAYOUT.dockGap));
  dotGap = Math.max(0, finiteOr(dotGap, AGENT_ONSITE_EDGE_LAYOUT.dotGap));
  laneGap = Math.max(0, finiteOr(laneGap, AGENT_ONSITE_EDGE_LAYOUT.laneGap));
  edgePad = Math.max(0, finiteOr(edgePad, AGENT_ONSITE_EDGE_LAYOUT.edgePad));
  topCardGap = Math.max(0, finiteOr(topCardGap, AGENT_ONSITE_EDGE_LAYOUT.topCardGap));
  cardGap = Math.max(0, finiteOr(cardGap, AGENT_ONSITE_EDGE_LAYOUT.cardGap));
  tightTopHeight = finiteOr(tightTopHeight, AGENT_ONSITE_EDGE_LAYOUT.tightTopOnsiteHeight);
  if (!(tightTopHeight > 0)) tightTopHeight = AGENT_ONSITE_EDGE_LAYOUT.tightTopOnsiteHeight;
  compactWidth = finiteOr(compactWidth, AGENT_ONSITE_EDGE_LAYOUT.compactOnsiteWidth);
  if (!(compactWidth > 0)) compactWidth = AGENT_ONSITE_EDGE_LAYOUT.compactOnsiteWidth;

  const dockBox = finiteRect(dock);
  const safeBox = finiteRect(safe);
  const leftBoxes = (Array.isArray(avoidLeft) ? avoidLeft : []).map(finiteRect).filter(Boolean);
  const rightBoxes = (Array.isArray(avoidRight) ? avoidRight : []).map(finiteRect).filter(Boolean);
  const topBoxes = (Array.isArray(avoidTop) ? avoidTop : []).map(finiteRect).filter(Boolean);
  const cardBoxes = (Array.isArray(avoidCards) ? avoidCards : []).map(finiteRect).filter(Boolean);
  const sizeOpts = { tightTopHeight, compactWidth };

  const entries = list.map((dot, index) => {
    const onsite = Boolean(dot && isOnsite(dot));
    const measured = typeof measure === 'function' ? measure(dot) : null;
    const baseDot = dot && dot.fit ? { ...dot, fit: undefined } : dot;
    const size = estimateDotSize(baseDot, measured, onsite, sizeOpts);
    const halfW = Math.ceil(size.width / 2);
    const halfH = Math.ceil(size.height / 2);
    return {
      index,
      dot,
      side: dot?.side || '',
      onsite,
      size,
      halfW,
      halfH,
      fit: null,
      x: Math.round(finiteOr(dot?.x, 0)),
      y: Math.round(finiteOr(dot?.y, 0)),
      half(axis) { return axis === 'x' ? this.halfW : this.halfH; },
    };
  });

  if (!entries.some(e => e.onsite)) return list;

  const pillRectAt = (side, x, y, size, onsite = true) => {
    const rx = Math.round(finiteOr(x, 0));
    const ry = Math.round(finiteOr(y, 0));
    if (onsite) {
      if (side === 'left') return { left: rx, top: ry - size.height / 2, right: rx + size.width, bottom: ry + size.height / 2, width: size.width, height: size.height };
      if (side === 'right') return { left: rx - size.width, top: ry - size.height / 2, right: rx, bottom: ry + size.height / 2, width: size.width, height: size.height };
      if (side === 'top') return { left: rx - size.width / 2, top: ry, right: rx + size.width / 2, bottom: ry + size.height, width: size.width, height: size.height };
    }
    return { left: rx - size.width / 2, top: ry - size.height / 2, right: rx + size.width / 2, bottom: ry + size.height / 2, width: size.width, height: size.height };
  };
  const entryRect = e => pillRectAt(e.side, e.x, e.y, e.size, e.onsite);
  const inViewport = r => r.left >= edgePad && r.right <= vw - edgePad && r.top >= edgePad && r.bottom <= vh - edgePad;
  const expandRect = (r, padX, padY = padX) => ({
    left: r.left - padX,
    top: r.top - padY,
    right: r.right + padX,
    bottom: r.bottom + padY,
  });
  const hitsCardsRect = r => cardBoxes.filter(c => edgeRectsOverlapArea(r, c) > 0);
  const hitsRectList = (r, boxes, pad = 0) => {
    if (!boxes.length) return false;
    const probe = pad > 0 ? expandRect(r, pad) : r;
    return boxes.some(b => edgeRectsOverlapArea(probe, b) > 0);
  };
  const hitsDockRect = (r, pad = dockGap) => Boolean(dockBox && edgeRectsOverlapArea(pad > 0 ? expandRect(r, pad) : r, dockBox) > 0);
  const hitsDotsPool = (entry, r, pool, padX = dotGap, padY = dotGap) => {
    const probe = expandRect(r, padX, padY);
    for (const other of pool) {
      if (other === entry) continue;
      if (edgeRectsOverlapArea(probe, entryRect(other)) > 0) return true;
    }
    return false;
  };
  const applyFit = (entry, fit, size) => {
    entry.fit = fit;
    entry.size = size;
    entry.halfW = Math.ceil(size.width / 2);
    entry.halfH = Math.ceil(size.height / 2);
  };

  const horizontalBoundsForBand = (bandTop, bandBottom) => {
    let lo = edgePad;
    let hi = Math.floor(vw - edgePad);
    for (const r of leftBoxes) {
      if (bandOverlaps(r, bandTop, bandBottom, true)) lo = Math.max(lo, Math.ceil(r.right) + edgePad);
    }
    for (const r of rightBoxes) {
      if (bandOverlaps(r, bandTop, bandBottom, true)) hi = Math.min(hi, Math.floor(r.left) - edgePad);
    }
    if (hi <= lo + 24) {
      lo = edgePad;
      hi = Math.floor(vw - edgePad);
    }
    return { lo, hi };
  };

  const bySide = new Map([['top', []], ['bottom', []], ['left', []], ['right', []]]);
  for (const e of entries) {
    if (bySide.has(e.side)) bySide.get(e.side).push(e);
  }
  const untouchedSideDots = () => {
    const out = [];
    for (const side of ['left', 'right']) {
      const listSide = bySide.get(side);
      if (listSide.length && !listSide.some(e => e.onsite)) out.push(...listSide);
    }
    return out;
  };

  // 1. Bottom side with dock: keep every W4 pill (and companion bottom dots) strictly outside dock, chrome, and visible cards.
  const bottomEntries = bySide.get('bottom');
  if (bottomEntries.length && bottomEntries.some(e => e.onsite)) {
    const dockY = dockBox ? Math.round(dockBox.top + dockBox.height / 2) : null;
    if (dockBox) {
      const maxHalfH = Math.max(...bottomEntries.map(e => e.halfH));
      const { lo: minX, hi: maxX } = horizontalBoundsForBand(dockY - maxHalfH, dockY + maxHalfH);
      const leftHi = Math.floor(dockBox.left - dockGap);
      const rightLo = Math.ceil(dockBox.right + dockGap);
      const leftCap = Math.max(0, leftHi - minX);
      const rightCap = Math.max(0, maxX - rightLo);
      const dockMid = (dockBox.left + dockBox.right) / 2;

      const sorted = [...bottomEntries].sort((a, b) => a.x - b.x || a.index - b.index);
      const leftList = sorted.filter(e => e.x <= dockMid);
      const rightList = sorted.filter(e => e.x > dockMid);
      const aboveList = [];

      const pickSpill = (arr, cap, fromEnd) => {
        const tooWideIdx = arr.findIndex(e => e.halfW * 2 > cap);
        if (tooWideIdx >= 0) return arr.splice(tooWideIdx, 1)[0];
        return fromEnd ? arr.pop() : arr.shift();
      };

      while (leftList.length && spanFor(leftList, 'x', dotGap) > leftCap) {
        const spilled = pickSpill(leftList, leftCap, true);
        if (spanFor([spilled, ...rightList], 'x', dotGap) <= rightCap) {
          rightList.unshift(spilled);
        } else {
          aboveList.push(spilled);
        }
      }
      while (rightList.length && spanFor(rightList, 'x', dotGap) > rightCap) {
        const spilled = pickSpill(rightList, rightCap, false);
        if (spanFor([...leftList, spilled], 'x', dotGap) <= leftCap) {
          leftList.push(spilled);
        } else {
          aboveList.push(spilled);
        }
      }

      if (leftList.length) {
        const packed = packIntervals1D(leftList.map(e => ({ target: e.x, half: e.halfW })), minX, leftHi, dotGap);
        leftList.forEach((e, i) => {
          e.y = dockY;
          if (packed) e.x = packed[i];
        });
      }
      if (rightList.length) {
        const packed = packIntervals1D(rightList.map(e => ({ target: e.x, half: e.halfW })), rightLo, maxX, dotGap);
        rightList.forEach((e, i) => {
          e.y = dockY;
          if (packed) e.x = packed[i];
        });
      }
      if (aboveList.length) {
        const aboveHalfH = Math.max(...aboveList.map(e => e.halfH));
        const aboveY = Math.max(edgePad + aboveHalfH, Math.floor(Math.min(dockBox.top, dockY - maxHalfH) - dockGap - aboveHalfH));
        const aboveBounds = horizontalBoundsForBand(aboveY - aboveHalfH, aboveY + aboveHalfH);
        packEntriesIntoLanes(aboveList, 'x', 'y', aboveBounds.lo, aboveBounds.hi, dotGap, aboveY, -(aboveHalfH * 2 + laneGap));
      }
    } else {
      // Bottom side without dock
      const maxHalfH = Math.max(...bottomEntries.map(e => e.halfH));
      const yAvg = Math.min(Math.floor(vh - edgePad - maxHalfH), Math.max(...bottomEntries.map(e => e.y)));
      const { lo: minX, hi: maxX } = horizontalBoundsForBand(yAvg - maxHalfH, yAvg + maxHalfH);
      const sorted = [...bottomEntries].sort((a, b) => a.x - b.x || a.index - b.index);
      const packed = packIntervals1D(sorted.map(e => ({ target: e.x, half: e.halfW })), minX, maxX, dotGap);
      if (packed) {
        sorted.forEach((e, i) => { e.x = packed[i]; });
      } else {
        const regs = sorted.filter(e => !e.onsite);
        const ons = sorted.filter(e => e.onsite);
        const regPacked = packIntervals1D(regs.map(e => ({ target: e.x, half: e.halfW })), minX, maxX, dotGap);
        if (regPacked) regs.forEach((e, i) => { e.x = regPacked[i]; });
        const minRegTop = regs.length ? Math.min(...regs.map(e => entryRect(e).top)) : (vh - edgePad);
        const onsHalfH = Math.max(...ons.map(e => e.halfH));
        const laneY = Math.max(edgePad + onsHalfH, Math.floor(minRegTop - laneGap - onsHalfH));
        packEntriesIntoLanes(ons, 'x', 'y', minX, maxX, dotGap, laneY, -(onsHalfH * 2 + laneGap));
      }
    }

    // Bottom card-border clearance: preserve dock/zoom/HUD/dot 0px overlap while clearing visible cards.
    if (cardBoxes.length) {
      const bottomPool = [...bottomEntries, ...untouchedSideDots()];
      const validBottom = (entry, x, y, size) => {
        const r = pillRectAt('bottom', x, y, size, true);
        if (!inViewport(r)) return false;
        if (hitsCardsRect(r).length > 0) return false;
        if (hitsDockRect(r, dockGap)) return false;
        if (hitsRectList(r, topBoxes, 0) || hitsRectList(r, leftBoxes, 0) || hitsRectList(r, rightBoxes, 0)) return false;
        if (hitsDotsPool(entry, r, bottomPool, dotGap, dotGap)) return false;
        return true;
      };
      const findBottomX = (entry, y, size, gap) => {
        const halfW = Math.ceil(size.width / 2);
        const halfH = Math.ceil(size.height / 2);
        const bounds = horizontalBoundsForBand(y - halfH, y + halfH);
        const blocked = [];
        if (dockBox && bandOverlaps(dockBox, y - halfH, y + halfH, true)) {
          blocked.push([dockBox.left - dockGap, dockBox.right + dockGap]);
        }
        for (const c of cardBoxes) {
          if (bandOverlaps(c, y - halfH, y + halfH, true)) blocked.push([c.left - gap, c.right + gap]);
        }
        for (const other of bottomPool) {
          if (other === entry) continue;
          const ro = entryRect(other);
          if (bandOverlaps(ro, y - halfH - dotGap, y + halfH + dotGap, true)) {
            blocked.push([ro.left - dotGap, ro.right + dotGap]);
          }
        }
        return findNearestFree1D(entry.x, halfW, bounds.lo, bounds.hi, blocked, candX => validBottom(entry, candX, y, size));
      };

      const sortedBottom = [...bottomEntries].sort((a, b) => a.x - b.x || a.index - b.index);
      for (const e of sortedBottom) {
        if (!e.onsite) continue;
        const hit = hitsCardsRect(entryRect(e));
        if (!hit.length) continue;

        // Pass B1: shift vertically down into the clear bottom gutter below hitting cards.
        const maxCardBottom = Math.max(...hit.map(c => Math.ceil(c.bottom)));
        let placed = false;
        for (const candY of [
          Math.min(Math.floor(vh - edgePad - e.halfH), maxCardBottom + cardGap + e.halfH),
          Math.min(Math.floor(vh - edgePad - e.halfH), maxCardBottom + e.halfH),
        ]) {
          if (candY - e.size.height / 2 >= maxCardBottom && validBottom(e, e.x, candY, e.size)) {
            e.y = candY;
            placed = true;
            break;
          }
        }
        if (placed) continue;

        // Pass B2: slide horizontally along the bottom band (checking both sides of dock) at full width.
        const bottomYs = [...new Set([
          e.y,
          ...(dockY != null ? [dockY] : []),
          Math.floor(vh - edgePad - e.halfH),
        ])].filter(y => y - e.size.height / 2 >= edgePad && y + e.size.height / 2 <= vh - edgePad);
        for (const gap of cardGap > 0 ? [cardGap, 0] : [0]) {
          for (const candY of bottomYs) {
            const candX = findBottomX(e, candY, e.size, gap);
            if (candX !== null) {
              e.x = candX;
              e.y = candY;
              placed = true;
              break;
            }
          }
          if (placed) break;
        }
        if (placed) continue;

        // Pass B3: tight vertical height in a narrow bottom gutter below hitting cards.
        const tightH = Math.min(e.size.height, Math.ceil(tightTopHeight));
        if (tightH < e.size.height) {
          const tightSize = { width: e.size.width, height: tightH };
          const tightHalfH = Math.ceil(tightH / 2);
          for (const candY of [
            Math.min(Math.floor(vh - edgePad - tightHalfH), maxCardBottom + cardGap + tightHalfH),
            Math.min(Math.floor(vh - edgePad - tightHalfH), maxCardBottom + tightHalfH),
          ]) {
            if (candY - tightH / 2 >= maxCardBottom && validBottom(e, e.x, candY, tightSize)) {
              applyFit(e, 'tight', tightSize);
              e.y = candY;
              placed = true;
              break;
            }
          }
          if (placed) continue;
        }

        // Pass B4: compact pill width in card-free bottom-band margin (beside dock or viewport margin).
        const compactW = Math.min(e.size.width, Math.ceil(compactWidth));
        if (compactW < e.size.width) {
          const compactSize = { width: compactW, height: e.size.height };
          for (const gap of cardGap > 0 ? [cardGap, 0] : [0]) {
            for (const candY of bottomYs) {
              const candX = findBottomX(e, candY, compactSize, gap);
              if (candX !== null) {
                applyFit(e, 'compact', compactSize);
                e.x = candX;
                e.y = candY;
                placed = true;
                break;
              }
            }
            if (placed) break;
          }
          if (placed) continue;
        }

        // Pass B5: above-dock card-free slot when dock-band margins are completely covered by cards.
        if (dockBox) {
          const aboveY = Math.max(edgePad + e.halfH, Math.floor(dockBox.top - dockGap - e.halfH));
          for (const [fitMode, sizeTry] of [
            [null, e.size],
            ...(compactW < e.size.width ? [['compact', { width: compactW, height: e.size.height }]] : []),
          ]) {
            const candX = findBottomX(e, aboveY, sizeTry, 0);
            if (candX !== null) {
              if (fitMode) applyFit(e, fitMode, sizeTry);
              e.x = candX;
              e.y = aboveY;
              break;
            }
          }
        }
      }
    }
  }

  // 2. Top side: separate W4 pills and regular dots along x (or move W4 pills to inner lane if crowded),
  // and keep top W4 pills clear of visible card top borders via normal gutter, horizontal slide,
  // tight-gutter height, or compact margin fit.
  const topEntries = bySide.get('top');
  const topInitial = new WeakMap();
  for (const e of topEntries) {
    topInitial.set(e, { x: e.x, y: e.y, size: { ...e.size }, halfW: e.halfW, halfH: e.halfH, fit: e.fit });
  }
  const layoutTopEntries = (extraLo = -Infinity, extraHi = Infinity) => {
    if (!topEntries.length || !topEntries.some(e => e.onsite)) return;
    if (extraLo > -Infinity || extraHi < Infinity) {
      for (const e of topEntries) {
        const init = topInitial.get(e);
        if (!init) continue;
        e.x = init.x;
        e.y = init.y;
        e.size = { ...init.size };
        e.halfW = init.halfW;
        e.halfH = init.halfH;
        e.fit = init.fit;
        e.omit = false;
      }
    }
    const railBottom = topBoxes.length ? Math.max(...topBoxes.map(r => Math.ceil(r.bottom))) : 0;
    const minTopY = Math.max(edgePad, railBottom ? railBottom + 6 : edgePad);
    const tightTopY = Math.max(edgePad, railBottom ? railBottom + 1 : edgePad);
    for (const e of topEntries) {
      if (e.onsite && e.y < minTopY) e.y = minTopY;
    }
    const bandTop = Math.min(...topEntries.map(e => entryRect(e).top));
    const bandBottom = Math.max(...topEntries.map(e => entryRect(e).bottom));
    const bandBounds = horizontalBoundsForBand(bandTop, bandBottom);
    const baseLo = safeBox ? Math.max(bandBounds.lo, Math.ceil(safeBox.left)) : bandBounds.lo;
    const baseHi = safeBox ? Math.min(bandBounds.hi, Math.floor(safeBox.right)) : bandBounds.hi;
    const lo = Math.max(baseHi > baseLo + 40 ? baseLo : bandBounds.lo, extraLo);
    const hi = Math.min(baseHi > baseLo + 40 ? baseHi : bandBounds.hi, extraHi);

    const sorted = [...topEntries].sort((a, b) => a.x - b.x || a.index - b.index);
    const packed = hi > lo ? packIntervals1D(sorted.map(e => ({ target: e.x, half: e.halfW })), lo, hi, dotGap) : null;
    if (packed) {
      sorted.forEach((e, i) => { e.x = packed[i]; });
    } else {
      const regs = sorted.filter(e => !e.onsite);
      const ons = sorted.filter(e => e.onsite);
      const regPacked = hi > lo ? packIntervals1D(regs.map(e => ({ target: e.x, half: e.halfW })), lo, hi, dotGap) : null;
      if (regPacked) regs.forEach((e, i) => { e.x = regPacked[i]; });
      const maxRegBottom = regs.length ? Math.max(...regs.map(e => entryRect(e).bottom)) : minTopY;
      const maxOnsH = Math.max(...ons.map(e => e.size.height));
      const laneY = Math.max(minTopY, Math.ceil(maxRegBottom + laneGap));
      packEntriesIntoLanes(ons, 'x', 'y', lo, hi, dotGap, laneY, maxOnsH + laneGap);
    }

    if (!cardBoxes.length) return;
    const sideBlockDots = extraLo > -Infinity || extraHi < Infinity
      ? [...bySide.get('left'), ...bySide.get('right')]
      : untouchedSideDots();
    const hitsCardsTop = (r, gap = 0) => {
      const pad = Math.max(0, Number(gap) || 0);
      if (pad <= 0) return hitsCardsRect(r);
      return cardBoxes.filter(c => {
        const padded = { left: c.left, top: c.top - pad, right: c.right, bottom: c.bottom };
        return edgeRectsOverlapArea(r, padded) > 0;
      });
    };
    const hitsSiblingTop = (entry, x, y, size) => {
      const r = pillRectAt('top', x, y, size, true);
      if (hitsDotsPool(entry, r, topEntries, dotGap, 0)) return true;
      if (sideBlockDots.length && hitsDotsPool(entry, r, sideBlockDots, dotGap, dotGap)) return true;
      if (bottomEntries.length && hitsDotsPool(entry, r, bottomEntries, dotGap, dotGap)) return true;
      return false;
    };
    const validTop = (entry, x, y, size, gap = 0) => {
      const r = pillRectAt('top', x, y, size, true);
      if (r.left < edgePad || r.right > vw - edgePad || r.top < tightTopY || r.bottom > vh - edgePad) return false;
      if (hitsCardsTop(r, gap).length > 0) return false;
      if (hitsRectList(r, topBoxes, 0) || hitsRectList(r, leftBoxes, 0) || hitsRectList(r, rightBoxes, 0)) return false;
      if (hitsDockRect(r, dockGap)) return false;
      if (hitsSiblingTop(entry, x, y, size)) return false;
      return true;
    };
    const findFreeX = (entry, y, size, spanLo, spanHi, gap) => {
      const halfW = Math.ceil(size.width / 2);
      const blocked = [];
      for (const c of cardBoxes) {
        if (bandOverlaps(c, y, y + size.height + gap, true)) {
          blocked.push([c.left - gap, c.right + gap]);
        }
      }
      for (const other of topEntries) {
        if (other === entry) continue;
        const ro = entryRect(other);
        if (bandOverlaps(ro, y, y + size.height, true)) {
          blocked.push([ro.left - dotGap, ro.right + dotGap]);
        }
      }
      for (const other of [...sideBlockDots, ...bottomEntries]) {
        const ro = entryRect(other);
        if (bandOverlaps(ro, y - dotGap, y + size.height + dotGap, true)) {
          blocked.push([ro.left - dotGap, ro.right + dotGap]);
        }
      }
      return findNearestFree1D(entry.x, halfW, spanLo, spanHi, blocked, candX => validTop(entry, candX, y, size, gap));
    };

    const topCandYs = [...new Set([minTopY, tightTopY])];
    const searchTopHoriz = (entry, size, candYs = topCandYs) => {
      for (const gap of topCardGap > 0 ? [topCardGap, 0] : [0]) {
        for (const candY of candYs) {
          const candX = findFreeX(entry, candY, size, lo, hi, gap);
          if (candX !== null) return { x: candX, y: candY };
        }
        // Widen to actual top-band horizontal bounds (uses open top-left/top-right margins above side rails).
        for (const candY of candYs) {
          const wide = horizontalBoundsForBand(candY, candY + size.height);
          const wLo = Math.max(wide.lo, extraLo);
          const wHi = Math.min(wide.hi, extraHi);
          if (wLo >= lo && wHi <= hi) continue;
          const candX = findFreeX(entry, candY, size, wLo, wHi, gap);
          if (candX !== null) return { x: candX, y: candY };
        }
      }
      return null;
    };
    const validTopFallback = (entry, x, y, size) => {
      if (!validTop(entry, x, y, size)) return false;
      const r = pillRectAt('top', x, y, size, true);
      if (hitsDotsPool(entry, r, topEntries, dotGap, dotGap)) return false;
      return true;
    };
    const findFreeXFallback = (entry, y, size, gap) => {
      const halfW = Math.ceil(size.width / 2);
      const spanLo = Math.max(edgePad, extraLo);
      const spanHi = Math.min(Math.floor(vw - edgePad), extraHi);
      const blocked = [];
      for (const c of cardBoxes) {
        if (bandOverlaps(c, y, y + size.height, true)) blocked.push([c.left - gap, c.right + gap]);
      }
      for (const b of [...topBoxes, ...leftBoxes, ...rightBoxes]) {
        if (bandOverlaps(b, y, y + size.height, true)) blocked.push([b.left, b.right]);
      }
      if (dockBox && bandOverlaps(dockBox, y - dockGap, y + size.height + dockGap, true)) {
        blocked.push([dockBox.left - dockGap, dockBox.right + dockGap]);
      }
      for (const other of [...topEntries, ...sideBlockDots, ...bottomEntries]) {
        if (other === entry) continue;
        const ro = entryRect(other);
        if (bandOverlaps(ro, y - dotGap, y + size.height + dotGap, true)) {
          blocked.push([ro.left - dotGap, ro.right + dotGap]);
        }
      }
      return findNearestFree1D(entry.x, halfW, spanLo, spanHi, blocked, candX => validTopFallback(entry, candX, y, size));
    };
    const searchTopFallback2D = (entry, size) => {
      const maxY = Math.floor(vh - edgePad - size.height);
      if (maxY < tightTopY) return null;
      const rawYs = [tightTopY, minTopY, maxY];
      for (const b of [...cardBoxes, ...leftBoxes, ...rightBoxes, ...topBoxes]) {
        rawYs.push(Math.ceil(b.bottom) + cardGap, Math.ceil(b.bottom));
      }
      if (dockBox) {
        rawYs.push(
          Math.floor(dockBox.top - dockGap - size.height),
          Math.round(dockBox.top + (dockBox.height - size.height) / 2),
        );
      }
      const candYs = [...new Set(rawYs.filter(y => Number.isFinite(y) && y >= tightTopY && y <= maxY))].sort((a, b) => a - b);
      for (const gap of cardGap > 0 ? [cardGap, 0] : [0]) {
        let best = null;
        for (const candY of candYs) {
          const candX = findFreeXFallback(entry, candY, size, gap);
          if (candX === null) continue;
          const score = (candY - tightTopY) * 2 + Math.abs(candX - entry.x);
          if (!best || score < best.score) best = { x: candX, y: candY, score };
        }
        if (best) return { x: best.x, y: best.y };
      }
      return null;
    };

    for (const e of sorted) {
      if (!e.onsite) continue;
      const hit = hitsCardsTop(entryRect(e), topCardGap);
      if (!hit.length) continue;

      // Pass T1: fit vertically at normal height in the clear gutter between #egd-desk-rail and the card's top border with topCardGap clearance.
      if (hit.every(c => c.top > railBottom)) {
        const minCardTop = Math.min(...hit.map(c => Math.floor(c.top)));
        const clearanceTop = minCardTop - topCardGap;
        let candY = null;
        if (minTopY + e.size.height <= clearanceTop) {
          candY = minTopY;
        } else if (clearanceTop - railBottom >= e.size.height + 1) {
          candY = Math.min(
            clearanceTop - e.size.height,
            Math.max(tightTopY, Math.floor(railBottom + (clearanceTop - railBottom - e.size.height) / 2)),
          );
        }
        if (candY !== null && validTop(e, e.x, candY, e.size, topCardGap)) {
          e.y = candY;
          continue;
        }
      }

      // Pass T2: slide horizontally along the top edge (keeping >= 1px rail clearance) to the nearest card-free slot at full width.
      const horizFull = searchTopHoriz(e, e.size, topCandYs);
      if (horizFull) {
        e.x = horizFull.x;
        e.y = horizFull.y;
        continue;
      }

      // Pass T2b: if no horizontal slot exists, still prefer a 0px-overlap normal-height vertical gutter over flush-rail or shrinking.
      if (hit.every(c => c.top > railBottom)) {
        const minCardTop = Math.min(...hit.map(c => Math.floor(c.top)));
        if (minCardTop - railBottom >= e.size.height + 1) {
          const candY = Math.min(
            minCardTop - e.size.height,
            Math.max(tightTopY, Math.floor(railBottom + (minCardTop - railBottom - e.size.height) / 2)),
          );
          if (validTop(e, e.x, candY, e.size, 0)) {
            e.y = candY;
            continue;
          }
        }
      }

      // Pass T3: tight vertical height (18px) in a narrow top gutter keeping full agent name (centered first, then horizontal slide).
      const tightH = Math.min(e.size.height, Math.ceil(tightTopHeight));
      const tightSize = tightH < e.size.height ? { width: e.size.width, height: tightH } : null;
      if (tightSize) {
        if (hit.every(c => c.top > railBottom)) {
          const minCardTop = Math.min(...hit.map(c => Math.floor(c.top)));
          const gutter = minCardTop - railBottom;
          if (minCardTop - tightTopY >= tightH) {
            const candY = Math.max(tightTopY, railBottom + Math.floor((gutter - tightH) / 2));
            if (validTop(e, e.x, candY, tightSize, 0)) {
              applyFit(e, 'tight', tightSize);
              e.y = candY;
              continue;
            }
          }
        }
        const horizTight = searchTopHoriz(e, tightSize, [tightTopY]);
        if (horizTight) {
          applyFit(e, 'tight', tightSize);
          e.x = horizTight.x;
          e.y = horizTight.y;
          continue;
        }
      }

      // Pass T4: compact pill width in card-free top-left/top-right margin (normal height first, then tight-compact).
      const compactW = Math.min(e.size.width, Math.ceil(compactWidth));
      const compactSize = compactW < e.size.width ? { width: compactW, height: e.size.height } : null;
      if (compactSize) {
        const horizCompact = searchTopHoriz(e, compactSize);
        if (horizCompact) {
          applyFit(e, 'compact', compactSize);
          e.x = horizCompact.x;
          e.y = horizCompact.y;
          continue;
        }
      }
      const tightCompactSize = compactW < e.size.width && tightH < e.size.height
        ? { width: compactW, height: tightH }
        : null;
      if (tightCompactSize) {
        const horizTightCompact = searchTopHoriz(e, tightCompactSize, [tightTopY]);
        if (horizTightCompact) {
          applyFit(e, 'tight-compact', tightCompactSize);
          e.x = horizTightCompact.x;
          e.y = horizTightCompact.y;
          continue;
        }
      }

      // Pass T4c: top gutter < 18px with no card-free slot in the top band -> nearest non-overlapping side/lower/bottom slot.
      const fallbackTries = [
        [null, e.size],
        ...(tightSize ? [['tight', tightSize]] : []),
        ...(compactSize ? [['compact', compactSize]] : []),
        ...(tightCompactSize ? [['tight-compact', tightCompactSize]] : []),
      ];
      let placedFallback = false;
      for (const [fitMode, sizeTry] of fallbackTries) {
        const found = searchTopFallback2D(e, sizeTry);
        if (found) {
          if (fitMode) applyFit(e, fitMode, sizeTry);
          e.x = found.x;
          e.y = found.y;
          placedFallback = true;
          break;
        }
      }
      if (placedFallback) continue;

      // No legal slot remains. Never cover a card or touch the top rail.
      e.omit = true;
    }
    for (let i = topEntries.length - 1; i >= 0; i--) if (topEntries[i].omit) topEntries.splice(i, 1);
  };
  layoutTopEntries();

  // 3. Left and Right sides: separate along y (clearing top/bottom corner occupants, or move W4 pills to inner lane if crowded)
  // and avoid visible card outer borders via edge nudge, vertical slide, or compact side-margin fit.
  for (const side of ['left', 'right']) {
    const sideEntries = bySide.get(side);
    if (!sideEntries.length || !sideEntries.some(e => e.onsite)) continue;
    const minTopY = Math.max(edgePad, topBoxes.length ? Math.max(...topBoxes.map(r => Math.ceil(r.bottom) + 6)) : edgePad);
    let lo = Math.max(minTopY, safeBox ? Math.ceil(safeBox.top) : edgePad);
    let hi = Math.min(Math.floor(vh - edgePad), safeBox ? Math.floor(safeBox.bottom) : Math.floor(vh - edgePad));

    for (const e of sideEntries) {
      if (!e.onsite) continue;
      if (side === 'left') {
        const minLeftX = Math.max(edgePad, safeBox ? Math.ceil(safeBox.left) : edgePad);
        const maxLeftX = Math.max(minLeftX, Math.floor(vw - edgePad - e.size.width));
        e.x = Math.min(Math.max(e.x, minLeftX), maxLeftX);
      } else {
        const maxRightX = Math.min(Math.floor(vw - edgePad), safeBox ? Math.floor(safeBox.right) : Math.floor(vw - edgePad));
        const minRightX = Math.min(maxRightX, Math.ceil(edgePad + e.size.width));
        e.x = Math.min(Math.max(e.x, minRightX), maxRightX);
      }
    }

    const sideMinX = Math.min(...sideEntries.map(e => entryRect(e).left));
    const sideMaxX = Math.max(...sideEntries.map(e => entryRect(e).right));
    for (const t of topEntries) {
      const rt = entryRect(t);
      if (rt.top < (lo + hi) / 2 && bandOverlaps(rt, sideMinX, sideMaxX, false)) lo = Math.max(lo, Math.ceil(rt.bottom) + dotGap);
    }
    for (const b of bottomEntries) {
      const rb = entryRect(b);
      if (bandOverlaps(rb, sideMinX, sideMaxX, false)) hi = Math.min(hi, Math.floor(rb.top) - dotGap);
    }
    const yLo = hi > lo + 40 ? lo : minTopY;
    const yHi = hi > lo + 40 ? hi : Math.floor(vh - edgePad);

    const sorted = [...sideEntries].sort((a, b) => a.y - b.y || a.index - b.index);
    const packed = packIntervals1D(sorted.map(e => ({ target: e.y, half: e.halfH })), yLo, yHi, dotGap);
    if (packed) {
      sorted.forEach((e, i) => { e.y = packed[i]; });
    } else {
      const regs = sorted.filter(e => !e.onsite);
      const ons = sorted.filter(e => e.onsite);
      const regPacked = packIntervals1D(regs.map(e => ({ target: e.y, half: e.halfH })), yLo, yHi, dotGap);
      if (regPacked) regs.forEach((e, i) => { e.y = regPacked[i]; });
      const maxOnsW = Math.max(...ons.map(e => e.size.width));
      if (side === 'left') {
        const maxRegRight = regs.length ? Math.max(...regs.map(e => entryRect(e).right)) : edgePad;
        const laneX = Math.min(Math.floor(vw - edgePad - maxOnsW), Math.ceil(maxRegRight + laneGap));
        packEntriesIntoLanes(ons, 'y', 'x', yLo, yHi, dotGap, laneX, maxOnsW + laneGap);
      } else {
        const minRegLeft = regs.length ? Math.min(...regs.map(e => entryRect(e).left)) : (vw - edgePad);
        const laneX = Math.max(Math.ceil(edgePad + maxOnsW), Math.floor(minRegLeft - laneGap));
        packEntriesIntoLanes(ons, 'y', 'x', yLo, yHi, dotGap, laneX, -(maxOnsW + laneGap));
      }
    }

    if (!cardBoxes.length) continue;
    const otherSide = side === 'left' ? 'right' : 'left';
    const sideDotPool = [...sideEntries, ...topEntries, ...bottomEntries, ...bySide.get(otherSide)];
    const railBottom = topBoxes.length ? Math.max(...topBoxes.map(r => Math.ceil(r.bottom))) : 0;
    const sideTopFloor = Math.max(edgePad, railBottom ? railBottom + 1 : edgePad);
    const sideBotCeil = Math.floor(vh - edgePad);

    const validSide = (entry, x, y, size) => {
      const r = pillRectAt(side, x, y, size, true);
      if (!inViewport(r) || r.top < sideTopFloor) return false;
      if (hitsCardsRect(r).length > 0) return false;
      if (hitsDockRect(r, dockGap)) return false;
      if (hitsRectList(r, topBoxes, 0) || hitsRectList(r, leftBoxes, 0) || hitsRectList(r, rightBoxes, 0)) return false;
      if (hitsDotsPool(entry, r, sideDotPool, dotGap, dotGap)) return false;
      return true;
    };
    const findSideY = (entry, x, size, gap) => {
      const halfH = Math.ceil(size.height / 2);
      const xLo = side === 'left' ? x : x - size.width;
      const xHi = side === 'left' ? x + size.width : x;
      const blocked = [];
      for (const c of cardBoxes) {
        if (bandOverlaps(c, xLo, xHi, false)) blocked.push([c.top - gap, c.bottom + gap]);
      }
      if (dockBox && bandOverlaps(dockBox, xLo - dockGap, xHi + dockGap, false)) {
        blocked.push([dockBox.top - dockGap, dockBox.bottom + dockGap]);
      }
      for (const b of [...leftBoxes, ...rightBoxes]) {
        if (bandOverlaps(b, xLo - edgePad, xHi + edgePad, false)) blocked.push([b.top - edgePad, b.bottom + edgePad]);
      }
      for (const other of sideDotPool) {
        if (other === entry) continue;
        const ro = entryRect(other);
        if (bandOverlaps(ro, xLo - dotGap, xHi + dotGap, false)) {
          blocked.push([ro.top - dotGap, ro.bottom + dotGap]);
        }
      }
      return findNearestFree1D(entry.y, halfH, sideTopFloor, sideBotCeil, blocked, candY => validSide(entry, x, candY, size));
    };

    const outerEdgeX = side === 'left' ? edgePad : Math.floor(vw - edgePad);
    for (const e of sorted) {
      if (!e.onsite) continue;
      const hit = hitsCardsRect(entryRect(e));
      if (!hit.length) continue;

      const rowBounds = horizontalBoundsForBand(e.y - e.halfH, e.y + e.halfH);
      const bandOuterX = side === 'left' ? rowBounds.lo : rowBounds.hi;
      const candXs = [...new Set([
        e.x,
        bandOuterX,
        outerEdgeX,
        ...(side === 'left'
          ? [Math.max(edgePad, Math.min(...hit.map(c => Math.floor(c.left))) - cardGap - e.size.width)]
          : [Math.min(Math.floor(vw - edgePad), Math.max(...hit.map(c => Math.ceil(c.right))) + cardGap + e.size.width)]),
      ])].filter(x => (side === 'left' ? x >= edgePad && x + e.size.width <= vw - edgePad : x - e.size.width >= edgePad && x <= vw - edgePad));

      // Pass LR1: horizontal nudge toward outer viewport gutter at the same y.
      let placed = false;
      for (const candX of candXs) {
        if (validSide(e, candX, e.y, e.size)) {
          e.x = candX;
          placed = true;
          break;
        }
      }
      if (placed) continue;

      // Pass LR2: slide vertically along the side edge at full width (preferring minimal vertical travel).
      let bestMove = null;
      for (const gap of cardGap > 0 ? [cardGap, 0] : [0]) {
        for (const candX of [...new Set([e.x, bandOuterX, outerEdgeX])]) {
          const candY = findSideY(e, candX, e.size, gap);
          if (candY === null) continue;
          const dist = Math.abs(candY - e.y) + (candX === e.x ? 0 : 1);
          if (!bestMove || dist < bestMove.dist) bestMove = { x: candX, y: candY, dist };
        }
        if (bestMove) break;
      }
      if (bestMove) {
        e.x = bestMove.x;
        e.y = bestMove.y;
        continue;
      }

      // Pass LR3: compact pill width in the side gutter (at current y first, then nearest vertical slot).
      const compactW = Math.min(e.size.width, Math.ceil(compactWidth));
      if (compactW < e.size.width) {
        const compactSize = { width: compactW, height: e.size.height };
        const compactXs = [...new Set([bandOuterX, outerEdgeX, e.x])].filter(x => (
          side === 'left' ? x >= edgePad && x + compactW <= vw - edgePad : x - compactW >= edgePad && x <= vw - edgePad
        ));
        for (const candX of compactXs) {
          if (validSide(e, candX, e.y, compactSize)) {
            applyFit(e, 'compact', compactSize);
            e.x = candX;
            placed = true;
            break;
          }
        }
        if (placed) continue;

        let bestCompact = null;
        for (const gap of cardGap > 0 ? [cardGap, 0] : [0]) {
          for (const candX of compactXs) {
            const candY = findSideY(e, candX, compactSize, gap);
            if (candY === null) continue;
            const dist = Math.abs(candY - e.y) + (candX === outerEdgeX ? 0 : 1);
            if (!bestCompact || dist < bestCompact.dist) bestCompact = { x: candX, y: candY, dist };
          }
          if (bestCompact) break;
        }
        if (bestCompact) {
          applyFit(e, 'compact', compactSize);
          e.x = bestCompact.x;
          e.y = bestCompact.y;
        }
      }
    }
  }

  // 4. Cross-side corner check: if a top W4 pill overlaps an untouched left/right regular dot, tighten top bounds and re-pack top.
  if (topEntries.length && topEntries.some(e => e.onsite)) {
    let extraLo = -Infinity;
    let extraHi = Infinity;
    for (const p of topEntries) {
      if (!p.onsite) continue;
      const rp = entryRect(p);
      for (const q of [...bySide.get('left'), ...bySide.get('right')]) {
        const rq = entryRect(q);
        if (edgeRectsOverlapArea(rp, rq) <= 0) continue;
        if (q.side === 'left') extraLo = Math.max(extraLo, Math.ceil(rq.right + dotGap));
        if (q.side === 'right') extraHi = Math.min(extraHi, Math.floor(rq.left - dotGap));
      }
    }
    if (extraLo > -Infinity || extraHi < Infinity) layoutTopEntries(extraLo, extraHi);
  }

  return entries.filter(e => !e.omit).map(e => (
    e.x === e.dot.x && e.y === e.dot.y && !e.fit
      ? e.dot
      : { ...e.dot, x: e.x, y: e.y, ...(e.fit ? { fit: e.fit } : {}) }
  ));
}

export function createOnsitePresence({
  isOn,
  setTimer,
  clearTimer,
  face,
  make,
  update,
  onEdgeChange,
  doneMs = AGENT_ONSITE_DONE_MS,
  stoppedMs = AGENT_ONSITE_STOPPED_MS,
  edgeMs = AGENT_ONSITE_EDGE_MS,
} = {}) {
  let disposed = false;
  const safeDoneMs = Number.isFinite(doneMs) && doneMs >= 0 ? doneMs : AGENT_ONSITE_DONE_MS;
  const safeStoppedMs = Number.isFinite(stoppedMs) && stoppedMs >= 0 ? stoppedMs : AGENT_ONSITE_STOPPED_MS;
  const safeEdgeMs = Number.isFinite(edgeMs) && edgeMs >= 0 ? edgeMs : AGENT_ONSITE_EDGE_MS;
  const on = () => { if (disposed) return false; try { return typeof isOn === 'function' && isOn() === true; } catch { return false; } };
  const marks = new WeakMap(); // card -> { mark, timer, payload }
  const cards = new Set(); // mounted cards (for clearAll)
  const edges = new Map(); // cardId -> { cardId, kind, state, name, agentKey, avatar, colorSlot, face, timer }

  const findExisting = card => {
    try { return [...(card?.children || [])].find(child => child?.classList?.contains(AGENT_ONSITE_CLASS)) || null; }
    catch { return null; }
  };
  const dropLegacyAgentOn = card => {
    try {
      for (const child of [...(card?.children || [])]) {
        if (child?.classList?.contains(AGENTON_CLASS)) child.remove();
      }
    } catch { /* ignore */ }
  };
  const notifyEdge = () => { try { if (typeof onEdgeChange === 'function') onEdgeChange(); } catch { /* display only */ } };
  const dropTimer = entry => {
    if (!entry || entry.timer === undefined) return;
    const id = entry.timer;
    entry.timer = undefined;
    try { if (typeof clearTimer === 'function') clearTimer(id); } catch { /* gone */ }
  };
  const dropLiveTimer = entry => {
    if (!entry || entry.liveTimer === undefined) return;
    const id = entry.liveTimer;
    entry.liveTimer = undefined;
    try { if (typeof clearTimer === 'function') clearTimer(id); } catch { /* gone */ }
  };
  const dropMark = card => {
    if (!card) return false;
    let removed = false;
    const entry = marks.get(card);
    if (entry) {
      dropTimer(entry);
      dropLiveTimer(entry);
      try { entry.mark?.remove(); } catch { /* gone */ }
      marks.delete(card);
      cards.delete(card);
      removed = true;
    } else {
      cards.delete(card);
    }
    const stray = findExisting(card);
    if (stray) {
      try { stray.remove(); } catch { /* gone */ }
      removed = true;
    }
    return removed;
  };
  const clearEdgeTrace = rawCardId => {
    const cardId = nameOf(rawCardId);
    if (!cardId || !edges.has(cardId)) return false;
    const entry = edges.get(cardId);
    dropTimer(entry);
    edges.delete(cardId);
    notifyEdge();
    return true;
  };
  const dropCard = (card, { clearEdge = true } = {}) => {
    const removedMark = dropMark(card);
    const cardId = nameOf(card?.id);
    const removedEdge = clearEdge !== false && cardId ? clearEdgeTrace(cardId) : false;
    return removedMark || removedEdge;
  };
  const pruneDisconnected = () => {
    for (const card of [...cards]) {
      if (!safeConnected(card)) dropCard(card, { clearEdge: true });
    }
  };
  const setEdgeTrace = (cardId, payload, ttlMs = 0) => {
    if (disposed || !cardId || !payload) return;
    const prev = edges.get(cardId);
    if (prev) dropTimer(prev);
    const next = {
      cardId,
      kind: payload.kind || 'chat',
      state: payload.state,
      name: payload.name,
      agentKey: payload.agentKey,
      avatar: payload.avatar,
      colorSlot: payload.colorSlot,
      statusText: payload.statusText,
      face: payload.face,
      timer: undefined,
    };
    if (ttlMs > 0) {
      if (typeof setTimer !== 'function') {
        if (prev) {
          edges.delete(cardId);
          notifyEdge();
        }
        return;
      }
      try {
        next.timer = setTimer(() => {
          if (disposed) return;
          if (edges.get(cardId) === next) {
            edges.delete(cardId);
            notifyEdge();
          }
        }, ttlMs);
      } catch {
        if (prev) {
          edges.delete(cardId);
          notifyEdge();
        }
        return;
      }
    }
    const edgeUnchanged = Boolean(
      prev
      && prev.kind === next.kind
      && prev.state === next.state
      && prev.name === next.name
      && prev.agentKey === next.agentKey
      && prev.avatar === next.avatar
      && prev.colorSlot === next.colorSlot
      && prev.statusText === next.statusText
      && (prev.face?.photo || '') === (next.face?.photo || '')
      && (prev.face?.text || '') === (next.face?.text || '')
      && (prev.face?.toneClass || '') === (next.face?.toneClass || '')
    );
    edges.set(cardId, next);
    while (edges.size > 256) {
      const oldestKey = edges.keys().next().value;
      const oldest = edges.get(oldestKey);
      dropTimer(oldest);
      edges.delete(oldestKey);
    }
    if (!edgeUnchanged) notifyEdge();
  };

  const resolveFace = (avatar, name) => {
    if (typeof face !== 'function') return null;
    try {
      const view = face(avatar || null, name);
      const text = typeof view?.text === 'string' ? view.text : '';
      const photo = typeof view?.photo === 'string' && view.photo ? view.photo : null;
      const toneClass = typeof view?.toneClass === 'string' ? view.toneClass : '';
      if (!text && !photo) return null;
      return { text, photo, toneClass };
    } catch { return null; }
  };

  const renderMark = (card, payload) => {
    dropLegacyAgentOn(card);
    const signature = [payload.kind, payload.state, payload.name, payload.colorSlot, payload.statusText, payload.face.photo || payload.face.text, payload.face.toneClass].join('\u0000');
    const existing = marks.get(card);
    const mark = existing?.mark || findExisting(card);
    if (mark && mark.getAttribute(AGENT_ONSITE_SIG_ATTR) === signature) {
      const rec = existing || { mark, timer: undefined, payload };
      rec.mark = mark;
      rec.payload = payload;
      marks.set(card, rec);
      cards.add(card);
      return mark;
    }
    if (mark && typeof update === 'function') {
      try {
        dropLiveTimer(existing);
        update(mark, payload);
        mark.setAttribute(AGENT_ONSITE_STATE_ATTR, payload.state);
        mark.setAttribute(AGENT_ONSITE_COLOR_ATTR, String(payload.colorSlot));
        mark.setAttribute(AGENT_ONSITE_KIND_ATTR, payload.kind);
        mark.setAttribute(AGENT_ONSITE_SIG_ATTR, signature);
        const rec = existing || { mark, timer: undefined, liveTimer: undefined, payload };
        rec.mark = mark;
        rec.payload = payload;
        marks.set(card, rec);
        cards.add(card);
        return mark;
      } catch { /* fall through to recreate */ }
    }
    if (typeof make !== 'function') return null;
    try {
      const next = make(payload);
      if (!next || typeof next.setAttribute !== 'function') return null;
      if (!next.getAttribute?.('role')) next.setAttribute('role', 'status');
      if (!next.getAttribute?.('aria-live')) next.setAttribute('aria-live', 'polite');
      next.setAttribute(AGENT_ONSITE_STATE_ATTR, payload.state);
      next.setAttribute(AGENT_ONSITE_COLOR_ATTR, String(payload.colorSlot));
      next.setAttribute(AGENT_ONSITE_KIND_ATTR, payload.kind);
      next.setAttribute(AGENT_ONSITE_SIG_ATTR, signature);
      if (mark) { try { mark.remove(); } catch { /* gone */ } }
      card.appendChild(next);
      const rec = existing || { mark: next, timer: undefined, liveTimer: undefined, payload };
      dropLiveTimer(rec);
      rec.mark = next;
      rec.payload = payload;
      marks.set(card, rec);
      cards.add(card);
      if (typeof update === 'function') {
        const applyLiveText = () => {
          if (disposed) return;
          rec.liveTimer = undefined;
          if (marks.get(card) !== rec || rec.mark !== next) return;
          try { update(next, rec.payload); } catch { /* ignore */ }
        };
        if (typeof setTimer === 'function') {
          try { rec.liveTimer = setTimer(applyLiveText, 0); }
          catch { applyLiveText(); }
        } else {
          applyLiveText();
        }
      }
      return next;
    } catch { return null; }
  };

  const clearAll = () => {
    for (const card of [...cards]) dropMark(card);
    for (const entry of edges.values()) dropTimer(entry);
    const hadEdges = edges.size > 0;
    edges.clear();
    if (hadEdges) notifyEdge();
  };

  return {
    sync(card, fact, { completeOnClear = true, emitEdge = true } = {}) {
      if (!on()) {
        if (card) dropCard(card, { clearEdge: true });
        return false;
      }
      pruneDisconnected();
      if (!card || typeof card.appendChild !== 'function') return false;
      if (!safeConnected(card)) {
        dropCard(card, { clearEdge: true });
        return false;
      }
      let cardId = '';
      try { cardId = nameOf(card.id); } catch { cardId = ''; }
      const existing = marks.get(card);

      let parsedFact = null;
      if (fact && typeof fact === 'object') {
        try {
          const st = normalizedState(fact.state);
          const nm = displayNameOf(fact.name);
          if (st && nm) {
            const rawSlot = fact.colorSlot;
            const slot = Number.isInteger(rawSlot)
              ? ((rawSlot % AGENT_ONSITE_COLOR_SLOTS) + AGENT_ONSITE_COLOR_SLOTS) % AGENT_ONSITE_COLOR_SLOTS
              : agentColorSlot(fact.agentKey || nm);
            parsedFact = {
              kind: fact.kind || 'chat',
              state: st,
              name: nm,
              agentKey: nameOf(fact.agentKey || nm) || nm,
              avatar: fact.avatar || null,
              colorSlot: slot,
              statusText: trimOnsiteLine(fact.statusText) || AGENT_ONSITE_TEXT[st] || AGENT_ONSITE_TEXT.workingDefault,
            };
          }
        } catch { parsedFact = null; }
      }

      if (parsedFact) {
        const faceView = resolveFace(parsedFact.avatar, parsedFact.name);
        if (!faceView) {
          if (existing) dropCard(card, { clearEdge: true });
          return false;
        }
        const payload = {
          ...parsedFact,
          face: faceView,
        };
        if (existing) dropTimer(existing);
        const mark = renderMark(card, payload);
        if (!mark) {
          dropCard(card, { clearEdge: true });
          return false;
        }
        const rec = marks.get(card);

        if (payload.state === AGENT_ONSITE_STATES.working) {
          if (emitEdge && cardId) setEdgeTrace(cardId, payload, 0);
          return true;
        }
        const holdMs = payload.state === AGENT_ONSITE_STATES.done ? safeDoneMs : safeStoppedMs;
        if (emitEdge && cardId && payload.state === AGENT_ONSITE_STATES.done) {
          setEdgeTrace(cardId, payload, safeEdgeMs);
        } else if (emitEdge && cardId) {
          setEdgeTrace(cardId, payload, holdMs);
        } else if (cardId && edges.get(cardId)?.state === AGENT_ONSITE_STATES.working) {
          clearEdgeTrace(cardId);
        }
        if (typeof setTimer !== 'function') {
          dropMark(card);
          return false;
        }
        try {
          rec.timer = setTimer(() => {
            if (disposed) return;
            if (marks.get(card) === rec) dropMark(card);
          }, holdMs);
        } catch {
          dropMark(card);
          return false;
        }
        return true;
      }

      // No active fact: if previously working and completeOnClear, emit one gentle done pulse + edge cue.
      if (!existing) {
        const stray = findExisting(card);
        if (stray) { try { stray.remove(); } catch { /* gone */ } }
        return false;
      }
      if (existing.payload?.state !== AGENT_ONSITE_STATES.working) {
        return true; // done / stopped ring is already running down
      }
      if (!completeOnClear || typeof setTimer !== 'function') {
        dropCard(card, { clearEdge: true });
        return false;
      }
      const donePayload = {
        ...existing.payload,
        state: AGENT_ONSITE_STATES.done,
        statusText: AGENT_ONSITE_TEXT.done,
      };
      const mark = renderMark(card, donePayload);
      if (!mark) { dropCard(card, { clearEdge: true }); return false; }
      const rec = marks.get(card);
      try {
        rec.timer = setTimer(() => {
          if (disposed) return;
          if (marks.get(card) === rec) dropMark(card);
        }, safeDoneMs);
      } catch {
        dropCard(card, { clearEdge: true });
        return false;
      }
      if (cardId) setEdgeTrace(cardId, donePayload, safeEdgeMs);
      return true;
    },

    markCardInterrupted(card, reasonText = AGENT_ONSITE_TEXT.disconnected) {
      if (!on() || !card) return false;
      const existing = marks.get(card);
      if (!existing || existing.payload?.state !== AGENT_ONSITE_STATES.working) return false;
      return this.sync(card, {
        ...existing.payload,
        state: AGENT_ONSITE_STATES.interrupted,
        statusText: trimOnsiteLine(reasonText) || AGENT_ONSITE_TEXT.disconnected,
      });
    },

    pulseArrival(card, entry) {
      if (!on() || !card || !entry) return false;
      return this.sync(card, {
        kind: entry.kind || 'chat',
        state: AGENT_ONSITE_STATES.done,
        name: entry.name,
        agentKey: entry.agentKey || entry.name,
        avatar: entry.avatar || null,
        colorSlot: entry.colorSlot,
        statusText: AGENT_ONSITE_TEXT.done,
      }, { emitEdge: false });
    },

    handleEdgeDotClick(card) {
      const cardId = nameOf(card?.id);
      if (!on() || !cardId) return false;
      const info = edges.get(cardId);
      if (!info || info.state !== AGENT_ONSITE_STATES.done) return false;
      clearEdgeTrace(cardId);
      this.pulseArrival(card, info);
      return true;
    },

    edgeInfo(rawCardId) {
      const cardId = nameOf(rawCardId);
      if (!on() || !cardId) return null;
      pruneDisconnected();
      return edges.get(cardId) || null;
    },

    activeEdgeIds() {
      if (!on()) return [];
      pruneDisconnected();
      return [...edges.keys()];
    },

    dropCard,

    clearEdgeTrace,

    clearAll,

    dispose() {
      disposed = true;
      clearAll();
    },
  };
}
// EGDESK_AGENT_ONSITE_PRESENCE-END
