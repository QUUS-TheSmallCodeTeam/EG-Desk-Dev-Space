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
  const on = () => { try { return typeof isOn === 'function' && isOn() === true; } catch { return false; } };
  const marks = new WeakMap(); // card -> { mark, timer, payload }
  const cards = new Set(); // mounted cards (for clearAll)
  const edges = new Map(); // cardId -> { cardId, state, name, agentKey, avatar, colorSlot, face, timer }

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
  const dropCard = card => {
    const entry = marks.get(card);
    if (entry) {
      dropTimer(entry);
      try { entry.mark?.remove(); } catch { /* gone */ }
      marks.delete(card);
      cards.delete(card);
    }
    const stray = findExisting(card);
    if (stray) { try { stray.remove(); } catch { /* gone */ } }
  };
  const clearEdgeTrace = cardId => {
    if (!cardId || !edges.has(cardId)) return false;
    const entry = edges.get(cardId);
    dropTimer(entry);
    edges.delete(cardId);
    notifyEdge();
    return true;
  };
  const setEdgeTrace = (cardId, payload, ttlMs = 0) => {
    if (!cardId || !payload) return;
    const prev = edges.get(cardId);
    if (prev) dropTimer(prev);
    const next = {
      cardId,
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
      if (existing) existing.payload = payload;
      return mark;
    }
    if (mark && typeof update === 'function') {
      try {
        update(mark, payload);
        mark.setAttribute(AGENT_ONSITE_STATE_ATTR, payload.state);
        mark.setAttribute(AGENT_ONSITE_COLOR_ATTR, String(payload.colorSlot));
        mark.setAttribute(AGENT_ONSITE_KIND_ATTR, payload.kind);
        mark.setAttribute(AGENT_ONSITE_SIG_ATTR, signature);
        const rec = existing || { mark, timer: undefined, payload };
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
      next.setAttribute(AGENT_ONSITE_STATE_ATTR, payload.state);
      next.setAttribute(AGENT_ONSITE_COLOR_ATTR, String(payload.colorSlot));
      next.setAttribute(AGENT_ONSITE_KIND_ATTR, payload.kind);
      next.setAttribute(AGENT_ONSITE_SIG_ATTR, signature);
      if (mark) { try { mark.remove(); } catch { /* gone */ } }
      card.appendChild(next);
      const rec = existing || { mark: next, timer: undefined, payload };
      rec.mark = next;
      rec.payload = payload;
      marks.set(card, rec);
      cards.add(card);
      return next;
    } catch { return null; }
  };

  return {
    sync(card, fact, { completeOnClear = true } = {}) {
      if (!on()) {
        if (card) dropCard(card);
        if (card?.id) clearEdgeTrace(card.id);
        return false;
      }
      if (!card || typeof card.appendChild !== 'function') return false;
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
          if (cardId) setEdgeTrace(cardId, payload, 0);
          return true;
        }
        const holdMs = payload.state === AGENT_ONSITE_STATES.done ? doneMs : stoppedMs;
        if (cardId && payload.state === AGENT_ONSITE_STATES.done) {
          setEdgeTrace(cardId, payload, edgeMs);
        } else if (cardId) {
          setEdgeTrace(cardId, payload, holdMs);
        }
        if (typeof setTimer !== 'function') {
          dropCard(card);
          return false;
        }
        rec.timer = setTimer(() => {
          if (marks.get(card) === rec) dropCard(card);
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
        dropCard(card);
        if (cardId) clearEdgeTrace(cardId);
        return false;
      }
      const donePayload = {
        ...existing.payload,
        state: AGENT_ONSITE_STATES.done,
        statusText: AGENT_ONSITE_TEXT.done,
      };
      const mark = renderMark(card, donePayload);
      if (!mark) { dropCard(card); return false; }
      const rec = marks.get(card);
      rec.timer = setTimer(() => {
        if (marks.get(card) === rec) dropCard(card);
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
      });
    },

    edgeInfo(cardId) {
      if (!on() || !cardId) return null;
      return edges.get(cardId) || null;
    },

    activeEdgeIds() {
      if (!on()) return [];
      return [...edges.keys()];
    },

    clearEdgeTrace,

    clearAll() {
      for (const card of [...cards]) dropCard(card);
      for (const entry of edges.values()) dropTimer(entry);
      const hadEdges = edges.size > 0;
      edges.clear();
      if (hadEdges) notifyEdge();
    },
  };
}
// EGDESK_AGENT_ONSITE_PRESENCE-END
