// S11 (EGDESK_PROGRESSIVE_DISCLOSURE, default off): pure state model and
// milestone decisions for Progressive Disclosure.
// Core tools stay visible from first open; advanced groups reveal naturally
// through real usage milestones or one minimal escape hatch inside the Dock
// [새 카드] menu. Facts (P7) and Desk card placement are never hidden or moved.

export const PROGRESSIVE_DISCLOSURE_PREF = 'egdesk.progressiveDisclosure.v1';

export const PROGRESSIVE_DISCLOSURE_GROUPS = Object.freeze([
  'workspaceTools',
  'engineControl',
  'ontologyMap',
  'diagnosticsDebug',
]);

export const PROGRESSIVE_DISCLOSURE_MILESTONES = Object.freeze({
  workspaceDeskEntered: 1,
  workspaceCardsCreated: 2,
  workspaceChatTurns: 1,
  engineChatTurns: 3,
  engineMinReadyCount: 2,
  ontologyMemoryEvents: 1,
  ontologyChatTurns: 5,
  debugDeskEntered: 2,
  debugChatTurns: 8,
  debugCardsCreated: 4,
  debugSettingsOpened: 2,
});

// Single frozen constant holding all new user-facing copy for S11.
export const PROGRESSIVE_DISCLOSURE_COPY = Object.freeze({
  escapeExpandLabel: '고급 도구 모두 보기',
  escapeCollapseLabel: '기본 도구만 간결히 보기',
  escapeAllOpenDetail: '모두 열림',
  escapeCountSuffix: '열림',
  escapeExpandTitle: '터미널, 개발(IDE), 온톨로지, 엔진 설정, 진단 도구를 한 번에 엽니다',
  escapeCollapseTitle: '사용 단계에 맞춰 필요한 도구부터 차례로 보여 줍니다',
  escapeAriaLabel: '고급 도구 표시 전환',
  groupLabels: Object.freeze({
    workspaceTools: '작업 확장 도구',
    engineControl: 'AI 엔진 선택',
    ontologyMap: '온톨로지 기억 맵',
    diagnosticsDebug: '진단 · 디버그 보기',
  }),
});

const EMPTY_UNLOCKS = Object.freeze({
  workspaceTools: false,
  engineControl: false,
  ontologyMap: false,
  diagnosticsDebug: false,
});

export const DEFAULT_PROGRESSIVE_STATE = Object.freeze({
  version: 1,
  deskEntered: 0,
  cardCreatedCount: 0,
  chatTurnCount: 0,
  memoryEventCount: 0,
  settingsOpenedCount: 0,
  multiEngineReady: false,
  expandedAll: false,
  directUnlocked: EMPTY_UNLOCKS,
});

function nonNegInt(value, cap = 9999) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(cap, Math.floor(value));
}

export function normalizeProgressiveState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_PROGRESSIVE_STATE, directUnlocked: { ...EMPTY_UNLOCKS } };
  }
  const srcUnlocks = raw.directUnlocked && typeof raw.directUnlocked === 'object' ? raw.directUnlocked : {};
  return {
    version: 1,
    deskEntered: nonNegInt(raw.deskEntered),
    cardCreatedCount: nonNegInt(raw.cardCreatedCount),
    chatTurnCount: nonNegInt(raw.chatTurnCount),
    memoryEventCount: nonNegInt(raw.memoryEventCount),
    settingsOpenedCount: nonNegInt(raw.settingsOpenedCount),
    multiEngineReady: raw.multiEngineReady === true,
    expandedAll: raw.expandedAll === true,
    directUnlocked: {
      workspaceTools: srcUnlocks.workspaceTools === true,
      engineControl: srcUnlocks.engineControl === true,
      ontologyMap: srcUnlocks.ontologyMap === true,
      diagnosticsDebug: srcUnlocks.diagnosticsDebug === true,
    },
  };
}

export function isDefaultProgressiveState(state) {
  const s = normalizeProgressiveState(state);
  return s.deskEntered === 0
    && s.cardCreatedCount === 0
    && s.chatTurnCount === 0
    && s.memoryEventCount === 0
    && s.settingsOpenedCount === 0
    && s.multiEngineReady === false
    && s.expandedAll === false
    && PROGRESSIVE_DISCLOSURE_GROUPS.every(group => s.directUnlocked[group] === false);
}

export function parseProgressiveState(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return normalizeProgressiveState(null);
  try {
    return normalizeProgressiveState(JSON.parse(rawText));
  } catch {
    return normalizeProgressiveState(null);
  }
}

export function serializeProgressiveState(state) {
  const normalized = normalizeProgressiveState(state);
  if (isDefaultProgressiveState(normalized)) return null;
  return JSON.stringify(normalized);
}

export function recordProgressiveSignal(currentState, signal, payload = null) {
  const next = normalizeProgressiveState(currentState);
  const p = payload && typeof payload === 'object' ? payload : {};
  switch (signal) {
    case 'desk_entered':
      next.deskEntered = nonNegInt(next.deskEntered + 1);
      return next;
    case 'card_created': {
      next.cardCreatedCount = nonNegInt(next.cardCreatedCount + 1);
      const kind = typeof p.kind === 'string' ? p.kind : '';
      if (kind === 'terminal' || kind === 'ide' || kind === 'minimap' || kind === 'draw') {
        next.directUnlocked.workspaceTools = true;
      } else if (kind === 'ontology') {
        next.directUnlocked.ontologyMap = true;
      } else if (kind === 'settings') {
        next.settingsOpenedCount = nonNegInt(next.settingsOpenedCount + 1);
      }
      return next;
    }
    case 'chat_turn': {
      const count = nonNegInt(typeof p.count === 'number' ? p.count : 1);
      next.chatTurnCount = nonNegInt(next.chatTurnCount + (count || 1));
      return next;
    }
    case 'memory_event': {
      const count = nonNegInt(typeof p.count === 'number' ? p.count : 1);
      next.memoryEventCount = nonNegInt(next.memoryEventCount + (count || 1));
      return next;
    }
    case 'engines_synced': {
      const ready = nonNegInt(typeof p.readyCount === 'number' ? p.readyCount : 0);
      if (ready >= PROGRESSIVE_DISCLOSURE_MILESTONES.engineMinReadyCount) next.multiEngineReady = true;
      return next;
    }
    case 'engine_opened':
      next.directUnlocked.engineControl = true;
      return next;
    case 'ontology_opened':
      next.directUnlocked.ontologyMap = true;
      return next;
    case 'debug_opened':
      next.directUnlocked.diagnosticsDebug = true;
      return next;
    case 'set_expanded':
      next.expandedAll = p.expanded === true;
      return next;
    case 'toggle_expanded':
      next.expandedAll = !next.expandedAll;
      return next;
    default:
      return next;
  }
}

// Merge passive evidence from an already-active Desk / bridge state so
// returning users never regress to Stage 0 when enabling the flag.
export function mergePassiveProgressiveState(currentState, snapshot = null) {
  const next = normalizeProgressiveState(currentState);
  if (!snapshot || typeof snapshot !== 'object') return next;
  if (snapshot.deskVisible === true && next.deskEntered < 1) {
    next.deskEntered = 1;
  }
  const cards = nonNegInt(snapshot.cardCount);
  if (cards > next.cardCreatedCount) next.cardCreatedCount = cards;
  const turns = nonNegInt(snapshot.chatTurnCount);
  if (turns > next.chatTurnCount) next.chatTurnCount = turns;
  const memoryEvents = nonNegInt(snapshot.memoryEventCount);
  if (memoryEvents > next.memoryEventCount) next.memoryEventCount = memoryEvents;
  const readyEngines = nonNegInt(snapshot.readyEngineCount);
  if (readyEngines >= PROGRESSIVE_DISCLOSURE_MILESTONES.engineMinReadyCount) {
    next.multiEngineReady = true;
  }
  if (snapshot.hasTerminalOrIde === true) next.directUnlocked.workspaceTools = true;
  if (snapshot.hasOntologyCard === true) next.directUnlocked.ontologyMap = true;
  return next;
}

export function evaluateDisclosure(currentState) {
  const s = normalizeProgressiveState(currentState);
  const M = PROGRESSIVE_DISCLOSURE_MILESTONES;
  const workspaceTools = s.expandedAll
    || s.directUnlocked.workspaceTools
    || (s.deskEntered >= M.workspaceDeskEntered
      && (s.cardCreatedCount >= M.workspaceCardsCreated || s.chatTurnCount >= M.workspaceChatTurns));
  const engineControl = s.expandedAll
    || s.directUnlocked.engineControl
    || s.chatTurnCount >= M.engineChatTurns
    || s.multiEngineReady === true;
  const ontologyMap = s.expandedAll
    || s.directUnlocked.ontologyMap
    || s.memoryEventCount >= M.ontologyMemoryEvents
    || s.chatTurnCount >= M.ontologyChatTurns;
  const diagnosticsDebug = s.expandedAll
    || s.directUnlocked.diagnosticsDebug
    || (s.deskEntered >= M.debugDeskEntered
      && s.chatTurnCount >= M.debugChatTurns
      && s.cardCreatedCount >= M.debugCardsCreated)
    || s.settingsOpenedCount >= M.debugSettingsOpened;

  const groups = { workspaceTools, engineControl, ontologyMap, diagnosticsDebug };
  const revealedCount = PROGRESSIVE_DISCLOSURE_GROUPS.filter(g => groups[g]).length;
  const totalCount = PROGRESSIVE_DISCLOSURE_GROUPS.length;
  const allRevealed = revealedCount === totalCount;
  return {
    ...groups,
    expandedAll: s.expandedAll,
    revealedCount,
    totalCount,
    allRevealed,
  };
}

export function disclosureRootAttributes(disclosure, active = false) {
  if (active !== true || !disclosure) {
    return {
      'data-egd-pd': null,
      'data-egd-pd-workspace': null,
      'data-egd-pd-engine': null,
      'data-egd-pd-ontology': null,
      'data-egd-pd-debug': null,
      'data-egd-pd-expanded': null,
    };
  }
  return {
    'data-egd-pd': 'on',
    'data-egd-pd-workspace': disclosure.workspaceTools ? '1' : '0',
    'data-egd-pd-engine': disclosure.engineControl ? '1' : '0',
    'data-egd-pd-ontology': disclosure.ontologyMap ? '1' : '0',
    'data-egd-pd-debug': disclosure.diagnosticsDebug ? '1' : '0',
    'data-egd-pd-expanded': disclosure.expandedAll ? '1' : '0',
  };
}

export function disclosureEscapeHatchView(disclosure) {
  const d = disclosure || evaluateDisclosure(DEFAULT_PROGRESSIVE_STATE);
  const expanded = d.expandedAll === true;
  const detail = d.allRevealed
    ? PROGRESSIVE_DISCLOSURE_COPY.escapeAllOpenDetail
    : `${d.revealedCount}/${d.totalCount} ${PROGRESSIVE_DISCLOSURE_COPY.escapeCountSuffix}`;
  return {
    checked: expanded,
    label: expanded ? PROGRESSIVE_DISCLOSURE_COPY.escapeCollapseLabel : PROGRESSIVE_DISCLOSURE_COPY.escapeExpandLabel,
    detail,
    title: expanded ? PROGRESSIVE_DISCLOSURE_COPY.escapeCollapseTitle : PROGRESSIVE_DISCLOSURE_COPY.escapeExpandTitle,
    ariaLabel: PROGRESSIVE_DISCLOSURE_COPY.escapeAriaLabel,
  };
}

export function countReadyEngines(engines) {
  if (!engines) return 0;
  const list = Array.isArray(engines) ? engines : Object.values(engines);
  return list.filter(item => item && (
    String(item?.status || '').trim().toLowerCase() === 'ready'
    || item.available === true
    || item.selectable === true
    || item.authenticated === true
    || item.isLoggedIn === true
  )).length;
}

const ENGINE_ERROR_STATUSES = new Set([
  'error',
  'warning',
  'warn',
  'offline',
  'loginrequired',
  'unauthenticated',
  'signedout',
  'notinstalled',
  'versionunsupported',
  'disabled',
]);

// P7 fact guard: returns true when the room's active engine is in an error,
// warning, disconnected, or login-required state so .egd-codex-engine-chip is
// never hidden by Stage 0 Progressive Disclosure.
export function isEngineChipErrorState(thread, codex = null, readiness = null, chipEngineId = null) {
  if (readiness && typeof readiness === 'object' && readiness.ready === false) return true;
  const c = codex && typeof codex === 'object' ? codex : {};
  if (Boolean(c.bridgeError)) return true;
  const engines = Array.isArray(c.engines)
    ? c.engines
    : (c.engines && typeof c.engines === 'object' ? Object.values(c.engines) : []);
  const engineId = (typeof readiness?.engineId === 'string' && readiness.engineId)
    || (typeof chipEngineId === 'string' && chipEngineId)
    || (typeof thread?.engineId === 'string' && thread.engineId)
    || (typeof c.recentEngineId === 'string' && c.recentEngineId)
    || 'codex';
  if (engineId === 'codex') {
    if (c.connected === false || Boolean(c.error)) return true;
    if (c.authStatus && typeof c.authStatus === 'object' && c.authStatus.isLoggedIn === false) return true;
  }
  const row = engines.find(item => item && item.id === engineId) || null;
  if (!row) return false;
  if (row.statusReason || row.error) return true;
  const status = String(row.status || '').trim().toLowerCase();
  if (status && ENGINE_ERROR_STATUSES.has(status)) return true;
  if (Array.isArray(row.profiles)) {
    const active = row.profiles.filter(p => p && p.active === true);
    if (active.some(p => p.auth && typeof p.auth === 'object'
      && String(p.auth.status || '').trim().toLowerCase() === 'signedout')) {
      return true;
    }
  }
  return false;
}

export function countThreadsTurns(threads) {
  if (!Array.isArray(threads)) return { chatTurnCount: 0, memoryEventCount: 0 };
  let chatTurnCount = 0;
  let memoryEventCount = 0;
  for (const thread of threads) {
    if (!thread || typeof thread !== 'object') continue;
    const msgs = Array.isArray(thread.messages) ? thread.messages : [];
    for (const msg of msgs) {
      if (!msg || typeof msg !== 'object') continue;
      if (msg.role === 'user') chatTurnCount += 1;
      if ((Array.isArray(msg.memoryReceipts) && msg.memoryReceipts.length > 0)
          || (Array.isArray(msg.ontologyReceipts) && msg.ontologyReceipts.length > 0)
          || (msg.memoryUsed && (msg.memoryUsed.count > 0 || msg.memoryUsed.used === true))) {
        memoryEventCount += 1;
      }
    }
    if (typeof thread.turnCount === 'number' && thread.turnCount > 0) {
      chatTurnCount = Math.max(chatTurnCount, Math.floor(thread.turnCount));
    }
  }
  return { chatTurnCount, memoryEventCount };
}
