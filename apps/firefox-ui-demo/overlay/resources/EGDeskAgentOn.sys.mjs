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

const nameOf = value => (typeof value === 'string' && value.trim() ? value.trim() : '');

/** Browser card: working only while the badge is 'operating' and the bindings resolved an Agent ('recent' shows a remembered one: not working). */
export function browserFact(badgeView, identityView) {
  const name = nameOf(identityView?.name);
  if (badgeView?.mode !== 'operating' || identityView?.shown !== true || !name) return null;
  return { working: true, name, avatar: identityView.avatar || null };
}

/** File card: working only while the badge's run is in progress. */
export function fileFact(badge) {
  const name = nameOf(badge?.name);
  if (badge?.busy !== true || !name) return null;
  return { working: true, name, avatar: badge.avatar || null };
}

/**
 * createAgentOn({ isOn, setTimer, clearTimer, face, make }) → { sync }.
 * - face(avatar, name) → { text, photo, toneClass }: the chat's own face view.
 * - make({ className, name, text, photo }) → a new element (the surface builds it; nothing is looked up here).
 * - sync(card, fact): fact from browserFact / fileFact (null: no work). True while a mark is on the card.
 */
export function createAgentOn({ isOn, setTimer, clearTimer, face, make } = {}) {
  const on = () => { try { return typeof isOn === 'function' && isOn() === true; } catch { return false; } };
  const leaving = new WeakMap(); // mark → timer id
  const find = card => { try { return [...(card?.children || [])].find(child => child?.classList?.contains(AGENTON_CLASS)) || null; } catch { return null; } };
  const drop = mark => {
    try {
      const timer = leaving.get(mark);
      if (timer !== undefined) { leaving.delete(mark); if (typeof clearTimer === 'function') clearTimer(timer); }
      mark.remove();
    } catch { /* the mark is gone */ }
  };
  return {
    sync(card, fact) {
      const mark = find(card);
      if (!on()) { if (mark) drop(mark); return false; }
      if (!card || typeof card.appendChild !== 'function') return false;
      if (fact?.working === true && nameOf(fact.name)) {
        if (typeof face !== 'function' || typeof make !== 'function') return false;
        let view = null;
        try { view = face(fact.avatar || null, fact.name); } catch { return false; }
        const text = typeof view?.text === 'string' ? view.text : '';
        const photo = typeof view?.photo === 'string' && view.photo ? view.photo : null;
        const toneClass = typeof view?.toneClass === 'string' ? view.toneClass : '';
        if (!text && !photo) return false;
        const signature = [fact.name, photo || text, toneClass].join('\u0000');
        if (mark && mark.getAttribute(AGENTON_STATE_ATTR) === 'working' && mark.getAttribute(AGENTON_SIGNATURE_ATTR) === signature) return true;
        try {
          const next = make({ className: `${AGENTON_AVATAR_CLASS} ${AGENTON_CLASS}${toneClass}`, name: fact.name, text, photo });
          if (!next || typeof next.setAttribute !== 'function') return false;
          next.setAttribute(AGENTON_STATE_ATTR, 'working');
          next.setAttribute(AGENTON_SIGNATURE_ATTR, signature);
          if (mark) drop(mark);
          card.appendChild(next);
          return true;
        } catch { return false; }
      }
      if (!mark) return false;
      if (leaving.has(mark)) return true; // the ring is running
      if (typeof setTimer !== 'function') { drop(mark); return false; } // without a timer the ring could never be taken off
      try {
        mark.setAttribute(AGENTON_STATE_ATTR, 'done');
        leaving.set(mark, setTimer(() => { leaving.delete(mark); try { mark.remove(); } catch { /* gone */ } }, AGENTON_RING_MS));
        return true;
      } catch { drop(mark); return false; }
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
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const chars = [...clean];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean;
}

export function agentColorSlot(identity) {
  const key = nameOf(typeof identity === 'string' ? identity : (identity?.agentKey || identity?.profileId || identity?.agentId || identity?.name));
  if (!key) return 0;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % AGENT_ONSITE_COLOR_SLOTS;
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
  if (!run || typeof run !== 'object') return null;
  const status = String(run.status || '');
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
  if (!AGENT_ONSITE_CARD_KINDS.includes(kind) || !input || typeof input !== 'object') return null;
  if (kind === 'browser') {
    const badgeView = input.badgeView || null;
    const identityView = input.identityView || null;
    const name = nameOf(identityView?.name || input.name);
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
    const name = nameOf(badge?.name);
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
    const name = nameOf(input.name || input.agent?.name || input.run?.authorName);
    if (!name) return null;
    const mapped = normalizedState(input.state)
      ? { state: input.state, statusText: trimOnsiteLine(input.statusText) || AGENT_ONSITE_TEXT[input.state] || AGENT_ONSITE_TEXT.chatWorking }
      : mapRunPresenceState(input.run, { connected: input.connected !== false, kind: 'chat', line: input.statusText });
    if (!mapped) return null;
    const agentKey = nameOf(input.agentKey || input.agent?.profileId || input.run?.agentProfileId || name);
    return Object.freeze({ kind, state: mapped.state, name, agentKey, avatar: input.avatar || input.agent?.avatar || input.run?.authorAvatar || null, colorSlot: agentColorSlot(agentKey), statusText: mapped.statusText });
  }
  if (kind === 'terminal') {
    const name = nameOf(input.name || input.agent?.name || input.run?.authorName);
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
      const name = nameOf(input.name);
      if (!name) return null;
      const agentKey = nameOf(input.agentKey || name);
      const statusText = trimOnsiteLine(input.statusText) || AGENT_ONSITE_TEXT[explicit] || AGENT_ONSITE_TEXT.memoWorking;
      return Object.freeze({ kind, state: explicit, name, agentKey, avatar: input.avatar || null, colorSlot: agentColorSlot(agentKey), statusText });
    }
    if (pending.length > 0) {
      const first = pending[0];
      const profile = typeof input.agentOf === 'function' ? input.agentOf(first.agentId) : null;
      const name = nameOf(profile?.name || first.agentName || input.fallbackName);
      if (!name) return null;
      const agentKey = nameOf(profile?.id || first.agentId || name);
      return Object.freeze({ kind, state: AGENT_ONSITE_STATES.working, name, agentKey, avatar: profile?.avatar || null, colorSlot: agentColorSlot(agentKey), statusText: AGENT_ONSITE_TEXT.memoWorking });
    }
    if (failed.length > 0) {
      const first = failed[0];
      const profile = typeof input.agentOf === 'function' ? input.agentOf(first.agentId) : null;
      const name = nameOf(profile?.name || first.agentName || input.fallbackName);
      if (!name) return null;
      const agentKey = nameOf(profile?.id || first.agentId || name);
      return Object.freeze({ kind, state: AGENT_ONSITE_STATES.failed, name, agentKey, avatar: profile?.avatar || null, colorSlot: agentColorSlot(agentKey), statusText: AGENT_ONSITE_TEXT.failed });
    }
    return null;
  }
  return null;
}

export function onsiteEdgeLabel(baseLabel, entry) {
  const suffix = entry?.state === AGENT_ONSITE_STATES.done ? AGENT_ONSITE_TEXT.edgeDoneSuffix
    : entry?.state === AGENT_ONSITE_STATES.failed ? AGENT_ONSITE_TEXT.edgeFailedSuffix
    : entry?.state === AGENT_ONSITE_STATES.interrupted ? AGENT_ONSITE_TEXT.edgeInterruptedSuffix
    : AGENT_ONSITE_TEXT.edgeWorkingSuffix;
  const who = nameOf(entry?.name);
  const head = trimOnsiteLine(baseLabel, 80);
  return [head, who ? `${who} ${suffix}` : suffix].filter(Boolean).join(' · ');
}

export const AGENT_ONSITE_EDGE_LAYOUT = Object.freeze({
  defaultOnsiteWidth: 144,
  defaultOnsiteHeight: 28,
  defaultTopOnsiteHeight: 22,
  defaultRegularWidth: 22,
  defaultRegularHeight: 22,
  defaultMoreMinWidth: 32,
  dockGap: 12,
  dotGap: 8,
  laneGap: 8,
  edgePad: 8,
  topCardGap: 2,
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

function estimateDotSize(dot, measured, isOnsite) {
  const mw = Number(measured?.width);
  const mh = Number(measured?.height);
  const topOnsite = isOnsite && dot?.side === 'top';
  if (Number.isFinite(mw) && mw > 0 && Number.isFinite(mh) && mh > 0) {
    return {
      width: Math.max(isOnsite ? 28 : AGENT_ONSITE_EDGE_LAYOUT.defaultRegularWidth, Math.ceil(mw)),
      height: Math.max(topOnsite ? AGENT_ONSITE_EDGE_LAYOUT.defaultTopOnsiteHeight : (isOnsite ? 24 : AGENT_ONSITE_EDGE_LAYOUT.defaultRegularHeight), Math.ceil(mh)),
    };
  }
  if (isOnsite) {
    return {
      width: AGENT_ONSITE_EDGE_LAYOUT.defaultOnsiteWidth,
      height: topOnsite ? AGENT_ONSITE_EDGE_LAYOUT.defaultTopOnsiteHeight : AGENT_ONSITE_EDGE_LAYOUT.defaultOnsiteHeight,
    };
  }
  if (dot?.type === 'more' || Number(dot?.count) > 1) {
    const labelLen = String(dot?.text || '+9').length;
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

export function onsiteEdgeDotRect(dot, size = null, isOnsite = false) {
  const s = estimateDotSize(dot, size, isOnsite);
  const x = Math.round(Number(dot?.x) || 0);
  const y = Math.round(Number(dot?.y) || 0);
  if (isOnsite) {
    if (dot?.side === 'left') return { left: x, top: y - s.height / 2, right: x + s.width, bottom: y + s.height / 2, width: s.width, height: s.height };
    if (dot?.side === 'right') return { left: x - s.width, top: y - s.height / 2, right: x, bottom: y + s.height / 2, width: s.width, height: s.height };
    if (dot?.side === 'top') return { left: x - s.width / 2, top: y, right: x + s.width / 2, bottom: y + s.height, width: s.width, height: s.height };
  }
  return { left: x - s.width / 2, top: y - s.height / 2, right: x + s.width / 2, bottom: y + s.height / 2, width: s.width, height: s.height };
}

export function edgeRectsOverlapArea(a, b) {
  if (!a || !b) return 0;
  const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return ox > 0 && oy > 0 ? ox * oy : 0;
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

/**
 * Pure non-overlapping layout for W4 onsite edge pills alongside regular edge dots and
 * viewport chrome (#egd-dock, left rail/zoom indicator, top rail, right HUD).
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
} = {}) {
  const list = Array.isArray(dots) ? dots : [];
  if (!list.length || typeof isOnsite !== 'function') return list;
  const vw = Number(viewport?.width);
  const vh = Number(viewport?.height);
  if (!(vw > 0) || !(vh > 0)) return list;

  const dockBox = finiteRect(dock);
  const safeBox = finiteRect(safe);
  const leftBoxes = (Array.isArray(avoidLeft) ? avoidLeft : []).map(finiteRect).filter(Boolean);
  const rightBoxes = (Array.isArray(avoidRight) ? avoidRight : []).map(finiteRect).filter(Boolean);
  const topBoxes = (Array.isArray(avoidTop) ? avoidTop : []).map(finiteRect).filter(Boolean);
  const cardBoxes = (Array.isArray(avoidCards) ? avoidCards : []).map(finiteRect).filter(Boolean);

  const entries = list.map((dot, index) => {
    const onsite = Boolean(dot && isOnsite(dot));
    const measured = typeof measure === 'function' ? measure(dot) : null;
    const size = estimateDotSize(dot, measured, onsite);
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
      x: Math.round(Number(dot?.x) || 0),
      y: Math.round(Number(dot?.y) || 0),
      half(axis) { return axis === 'x' ? this.halfW : this.halfH; },
    };
  });

  if (!entries.some(e => e.onsite)) return list;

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

  // 1. Bottom side with dock: keep every W4 pill (and companion bottom dots) strictly outside dock & viewport/left-rail bounds.
  const bottomEntries = bySide.get('bottom');
  if (bottomEntries.length && bottomEntries.some(e => e.onsite)) {
    if (dockBox) {
      const dockY = Math.round(dockBox.top + dockBox.height / 2);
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
        const minRegTop = regs.length ? Math.min(...regs.map(e => onsiteEdgeDotRect(e, e.size, false).top)) : (vh - edgePad);
        const onsHalfH = Math.max(...ons.map(e => e.halfH));
        const laneY = Math.max(edgePad + onsHalfH, Math.floor(minRegTop - laneGap - onsHalfH));
        packEntriesIntoLanes(ons, 'x', 'y', minX, maxX, dotGap, laneY, -(onsHalfH * 2 + laneGap));
      }
    }
  }

  // 2. Top side: separate W4 pills and regular dots along x (or move W4 pills to inner lane if crowded),
  // and keep top W4 pills clear of visible card top borders whenever vertical gutter or horizontal space permits.
  const topEntries = bySide.get('top');
  const layoutTopEntries = (extraLo = -Infinity, extraHi = Infinity) => {
    if (!topEntries.length || !topEntries.some(e => e.onsite)) return;
    const railBottom = topBoxes.length ? Math.max(...topBoxes.map(r => Math.ceil(r.bottom))) : 0;
    const minTopY = Math.max(edgePad, railBottom ? railBottom + 6 : edgePad);
    const tightTopY = Math.max(edgePad, railBottom ? railBottom + 1 : edgePad);
    for (const e of topEntries) {
      if (e.onsite && e.y < minTopY) e.y = minTopY;
    }
    const bandTop = Math.min(...topEntries.map(e => onsiteEdgeDotRect(e, e.size, e.onsite).top));
    const bandBottom = Math.max(...topEntries.map(e => onsiteEdgeDotRect(e, e.size, e.onsite).bottom));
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
      const maxRegBottom = regs.length ? Math.max(...regs.map(e => onsiteEdgeDotRect(e, e.size, false).bottom)) : minTopY;
      const maxOnsH = Math.max(...ons.map(e => e.size.height));
      const laneY = Math.max(minTopY, Math.ceil(maxRegBottom + laneGap));
      packEntriesIntoLanes(ons, 'x', 'y', lo, hi, dotGap, laneY, maxOnsH + laneGap);
    }

    if (!cardBoxes.length) return;
    const topPillRectAt = (x, y, size) => ({ left: x - size.width / 2, top: y, right: x + size.width / 2, bottom: y + size.height, width: size.width, height: size.height });
    const hitsCards = (x, y, size, gap = topCardGap) => {
      const r = topPillRectAt(x, y, size);
      const pad = Math.max(0, Number(gap) || 0);
      return cardBoxes.filter(c => {
        const padded = pad > 0 ? { left: c.left, top: c.top - pad, right: c.right, bottom: c.bottom } : c;
        return edgeRectsOverlapArea(r, padded) > 0;
      });
    };
    const hitsSibling = (entry, x, y) => {
      const r = topPillRectAt(x, y, entry.size);
      const padded = { left: r.left - dotGap, top: r.top, right: r.right + dotGap, bottom: r.bottom };
      for (const other of topEntries) {
        if (other === entry) continue;
        const ro = onsiteEdgeDotRect(other, other.size, other.onsite);
        if (edgeRectsOverlapArea(padded, ro) > 0) return true;
      }
      return false;
    };
    const findFreeX = (entry, y) => {
      const blocked = [];
      for (const c of cardBoxes) {
        if (bandOverlaps(c, y, y + entry.size.height + topCardGap, true)) {
          blocked.push([c.left - topCardGap, c.right + topCardGap]);
        }
      }
      for (const other of topEntries) {
        if (other === entry) continue;
        const ro = onsiteEdgeDotRect(other, other.size, other.onsite);
        if (bandOverlaps(ro, y, y + entry.size.height, true)) {
          blocked.push([ro.left - dotGap, ro.right + dotGap]);
        }
      }
      blocked.sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const seg of blocked) {
        if (!merged.length || seg[0] > merged[merged.length - 1][1]) merged.push([...seg]);
        else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], seg[1]);
      }
      let cursor = lo;
      let bestX = null;
      let bestDist = Infinity;
      const testSpan = (spanLo, spanHi) => {
        const minCenter = Math.ceil(spanLo + entry.halfW);
        const maxCenter = Math.floor(spanHi - entry.halfW);
        if (maxCenter < minCenter) return;
        const candX = Math.min(Math.max(entry.x, minCenter), maxCenter);
        const dist = Math.abs(candX - entry.x);
        if (dist < bestDist && hitsCards(candX, y, entry.size, topCardGap).length === 0 && !hitsSibling(entry, candX, y)) {
          bestDist = dist;
          bestX = candX;
        }
      };
      for (const [bLo, bHi] of merged) {
        if (bLo > cursor) testSpan(cursor, Math.min(bLo, hi));
        cursor = Math.max(cursor, bHi);
        if (cursor >= hi) break;
      }
      if (cursor < hi) testSpan(cursor, hi);
      return bestX;
    };

    for (const e of sorted) {
      if (!e.onsite) continue;
      const hit = hitsCards(e.x, e.y, e.size, topCardGap);
      if (!hit.length) continue;

      // Pass A: fit vertically in the clear gutter between #egd-desk-rail and the card's top border with topCardGap clearance.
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
        if (candY !== null && hitsCards(e.x, candY, e.size, topCardGap).length === 0 && !hitsSibling(e, e.x, candY)) {
          e.y = candY;
          continue;
        }
      }

      // Pass B: slide horizontally along the top edge to the nearest card-free slot.
      let placedHorizontally = false;
      for (const candY of minTopY === tightTopY ? [minTopY] : [minTopY, tightTopY]) {
        const candX = findFreeX(e, candY);
        if (candX !== null) {
          e.x = candX;
          e.y = candY;
          placedHorizontally = true;
          break;
        }
      }
      if (placedHorizontally) continue;

      // Pass B2: if no horizontal slot exists, still prefer a 0px-overlap tight vertical gutter over overlapping the card.
      if (hit.every(c => c.top > railBottom)) {
        const minCardTop = Math.min(...hit.map(c => Math.floor(c.top)));
        if (minCardTop - railBottom >= e.size.height + 1) {
          const candY = Math.min(
            minCardTop - e.size.height,
            Math.max(tightTopY, Math.floor(railBottom + (minCardTop - railBottom - e.size.height) / 2)),
          );
          if (hitsCards(e.x, candY, e.size, 0).length === 0 && !hitsSibling(e, e.x, candY)) {
            e.y = candY;
            continue;
          }
        }
      }

      // Pass C: card covers full width right up to the top rail -> tuck cleanly below the top rail.
      const fallbackY = Math.max(edgePad, railBottom ? railBottom + 2 : edgePad);
      if (fallbackY < e.y && !hitsSibling(e, e.x, fallbackY)) {
        e.y = fallbackY;
      }
    }
  };
  layoutTopEntries();

  // 3. Left and Right sides: separate along y (clearing top/bottom corner occupants, or move W4 pills to inner lane if crowded)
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

    const sideMinX = Math.min(...sideEntries.map(e => onsiteEdgeDotRect(e, e.size, e.onsite).left));
    const sideMaxX = Math.max(...sideEntries.map(e => onsiteEdgeDotRect(e, e.size, e.onsite).right));
    for (const t of topEntries) {
      const rt = onsiteEdgeDotRect(t, t.size, t.onsite);
      if (bandOverlaps(rt, sideMinX, sideMaxX, false)) lo = Math.max(lo, Math.ceil(rt.bottom) + dotGap);
    }
    for (const b of bottomEntries) {
      const rb = onsiteEdgeDotRect(b, b.size, b.onsite);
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
        const maxRegRight = regs.length ? Math.max(...regs.map(e => onsiteEdgeDotRect(e, e.size, false).right)) : edgePad;
        const laneX = Math.min(Math.floor(vw - edgePad - maxOnsW), Math.ceil(maxRegRight + laneGap));
        packEntriesIntoLanes(ons, 'y', 'x', yLo, yHi, dotGap, laneX, maxOnsW + laneGap);
      } else {
        const minRegLeft = regs.length ? Math.min(...regs.map(e => onsiteEdgeDotRect(e, e.size, false).left)) : (vw - edgePad);
        const laneX = Math.max(Math.ceil(edgePad + maxOnsW), Math.floor(minRegLeft - laneGap));
        packEntriesIntoLanes(ons, 'y', 'x', yLo, yHi, dotGap, laneX, -(maxOnsW + laneGap));
      }
    }
  }

  // 4. Cross-side corner check: if a top W4 pill overlaps an untouched left/right regular dot, tighten top bounds and re-pack top.
  if (topEntries.length && topEntries.some(e => e.onsite)) {
    let extraLo = -Infinity;
    let extraHi = Infinity;
    for (const p of topEntries) {
      if (!p.onsite) continue;
      const rp = onsiteEdgeDotRect(p, p.size, true);
      for (const q of [...bySide.get('left'), ...bySide.get('right')]) {
        const rq = onsiteEdgeDotRect(q, q.size, q.onsite);
        if (edgeRectsOverlapArea(rp, rq) <= 0) continue;
        if (q.side === 'left') extraLo = Math.max(extraLo, Math.ceil(rq.right + dotGap));
        if (q.side === 'right') extraHi = Math.min(extraHi, Math.floor(rq.left - dotGap));
      }
    }
    if (extraLo > -Infinity || extraHi < Infinity) layoutTopEntries(extraLo, extraHi);
  }

  return entries.map(e => (e.x === e.dot.x && e.y === e.dot.y ? e.dot : { ...e.dot, x: e.x, y: e.y }));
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
  const clearEdgeTrace = cardId => {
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
      if (card?.isConnected === false) dropCard(card, { clearEdge: true });
    }
  };
  const setEdgeTrace = (cardId, payload, ttlMs = 0) => {
    if (!cardId || !payload) return;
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
    if (ttlMs > 0 && typeof setTimer === 'function') {
      next.timer = setTimer(() => {
        if (edges.get(cardId) === next) {
          edges.delete(cardId);
          notifyEdge();
        }
      }, ttlMs);
    }
    edges.set(cardId, next);
    notifyEdge();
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
          rec.liveTimer = undefined;
          if (marks.get(card) !== rec || rec.mark !== next) return;
          try { update(next, rec.payload); } catch { /* ignore */ }
        };
        if (typeof setTimer === 'function') {
          rec.liveTimer = setTimer(applyLiveText, 0);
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
      if (card.isConnected === false) {
        dropCard(card, { clearEdge: true });
        return false;
      }
      const cardId = nameOf(card.id);
      const existing = marks.get(card);

      if (fact && normalizedState(fact.state) && nameOf(fact.name)) {
        const faceView = resolveFace(fact.avatar, fact.name);
        if (!faceView) return false;
        const payload = {
          kind: fact.kind || 'chat',
          state: fact.state,
          name: nameOf(fact.name),
          agentKey: nameOf(fact.agentKey || fact.name),
          avatar: fact.avatar || null,
          colorSlot: Number.isInteger(fact.colorSlot) ? fact.colorSlot : agentColorSlot(fact.agentKey || fact.name),
          statusText: trimOnsiteLine(fact.statusText) || AGENT_ONSITE_TEXT[fact.state] || AGENT_ONSITE_TEXT.workingDefault,
          face: faceView,
        };
        if (existing) dropTimer(existing);
        const mark = renderMark(card, payload);
        if (!mark) return false;
        const rec = marks.get(card);

        if (payload.state === AGENT_ONSITE_STATES.working) {
          if (emitEdge && cardId) setEdgeTrace(cardId, payload, 0);
          return true;
        }
        const holdMs = payload.state === AGENT_ONSITE_STATES.done ? doneMs : stoppedMs;
        if (emitEdge && cardId && payload.state === AGENT_ONSITE_STATES.done) {
          setEdgeTrace(cardId, payload, edgeMs);
        } else if (emitEdge && cardId) {
          setEdgeTrace(cardId, payload, holdMs);
        }
        if (typeof setTimer !== 'function') {
          dropMark(card);
          return false;
        }
        rec.timer = setTimer(() => {
          if (marks.get(card) === rec) dropMark(card);
        }, holdMs);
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
      if (!mark) { dropMark(card); return false; }
      const rec = marks.get(card);
      rec.timer = setTimer(() => {
        if (marks.get(card) === rec) dropMark(card);
      }, doneMs);
      if (cardId) setEdgeTrace(cardId, donePayload, edgeMs);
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
      if (!on() || !card?.id) return false;
      const info = edges.get(card.id);
      if (!info || info.state !== AGENT_ONSITE_STATES.done) return false;
      clearEdgeTrace(card.id);
      this.pulseArrival(card, info);
      return true;
    },

    edgeInfo(cardId) {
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
