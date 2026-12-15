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
  escapeExpandTitle: '터미널, 개발(IDE), 기억 지도, 엔진 설정, 진단 도구를 한 번에 엽니다',
  escapeCollapseTitle: '사용 단계에 맞춰 필요한 도구부터 차례로 보여 줍니다',
  escapeAriaLabel: '고급 도구 표시 전환',
  groupLabels: Object.freeze({
    workspaceTools: '작업 확장 도구',
    engineControl: 'AI 엔진 선택',
    ontologyMap: '기억 지도',
    diagnosticsDebug: '진단 서랍',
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

function promoteSingleSessionStage4(next) {
  if (next.deskEntered >= PROGRESSIVE_DISCLOSURE_MILESTONES.workspaceDeskEntered
      && next.chatTurnCount >= PROGRESSIVE_DISCLOSURE_MILESTONES.debugChatTurns
      && next.cardCreatedCount >= PROGRESSIVE_DISCLOSURE_MILESTONES.debugCardsCreated
      && next.deskEntered < PROGRESSIVE_DISCLOSURE_MILESTONES.debugDeskEntered) {
    next.deskEntered = PROGRESSIVE_DISCLOSURE_MILESTONES.debugDeskEntered;
  }
  return next;
}

export function recordProgressiveSignal(currentState, signal, payload = null) {
  const next = normalizeProgressiveState(currentState);
  const p = payload && typeof payload === 'object' ? payload : {};
  switch (signal) {
    case 'desk_entered':
      next.deskEntered = nonNegInt(next.deskEntered + 1);
      return promoteSingleSessionStage4(next);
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
      return promoteSingleSessionStage4(next);
    }
    case 'chat_turn': {
      const count = nonNegInt(typeof p.count === 'number' ? p.count : 1);
      next.chatTurnCount = nonNegInt(next.chatTurnCount + (count || 1));
      return promoteSingleSessionStage4(next);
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
  if (snapshot.existingProfile === true) {
    next.expandedAll = true;
  }
  if (snapshot.deskVisible === true) {
    if (snapshot.deskSessionEntry === true) {
      next.deskEntered = nonNegInt(next.deskEntered + 1);
    } else if (next.deskEntered < 1) {
      next.deskEntered = 1;
    }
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
  if (snapshot.deskVisible === true
      && next.chatTurnCount >= PROGRESSIVE_DISCLOSURE_MILESTONES.debugChatTurns
      && next.cardCreatedCount >= PROGRESSIVE_DISCLOSURE_MILESTONES.debugCardsCreated
      && next.deskEntered < PROGRESSIVE_DISCLOSURE_MILESTONES.debugDeskEntered) {
    next.deskEntered = PROGRESSIVE_DISCLOSURE_MILESTONES.debugDeskEntered;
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
  'disconnected',
  'loginrequired',
  'unauthenticated',
  'signedout',
  'authfailed',
  'auth_failed',
  'permissiondenied',
  'permission_denied',
  'forbidden',
  'unauthorized',
  'notinstalled',
  'versionunsupported',
  'disabled',
]);

// P7 fact guard: returns true when the room's active engine is in an error,
// warning, disconnected, permission-denied, or login-required state so
// .egd-codex-engine-chip is never hidden by Stage 0 Progressive Disclosure.
export function isEngineChipErrorState(thread, codex = null, readiness = null, chipEngineId = null) {
  if (readiness && typeof readiness === 'object') {
    if (readiness.ready === false || readiness.permissionDenied === true || readiness.disconnected === true) return true;
  }
  const c = codex && typeof codex === 'object' ? codex : {};
  if (Boolean(c.bridgeError) || c.permissionDenied === true || c.connected === false) return true;
  const engines = Array.isArray(c.engines)
    ? c.engines
    : (c.engines && typeof c.engines === 'object' ? Object.values(c.engines) : []);
  const engineId = (typeof readiness?.engineId === 'string' && readiness.engineId)
    || (typeof chipEngineId === 'string' && chipEngineId)
    || (typeof thread?.engineId === 'string' && thread.engineId)
    || (typeof c.recentEngineId === 'string' && c.recentEngineId)
    || 'codex';
  if (engineId === 'codex') {
    if (Boolean(c.error)) return true;
    if (c.authStatus && typeof c.authStatus === 'object') {
      if (c.authStatus.isLoggedIn === false) return true;
      const accessState = String(c.authStatus.access?.state || '').trim().toLowerCase();
      if (accessState && ['authfailed', 'permissiondenied', 'loginrequired'].includes(accessState)) return true;
    }
  }
  const row = engines.find(item => item && item.id === engineId) || null;
  if (!row) return false;
  if (row.statusReason || row.error || row.permissionDenied === true || row.disconnected === true) return true;
  const status = String(row.status || '').trim().toLowerCase();
  if (status && ENGINE_ERROR_STATUSES.has(status)) return true;
  if (Array.isArray(row.profiles)) {
    const active = row.profiles.filter(p => p && p.active === true);
    if (active.some(p => p.auth && typeof p.auth === 'object'
      && ['signedout', 'error', 'expired', 'permissiondenied', 'unauthorized'].includes(
        String(p.auth.status || '').trim().toLowerCase()
      ))) {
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
    if (typeof thread.turnCount === 'number' && Number.isFinite(thread.turnCount) && thread.turnCount > 0) {
      chatTurnCount = Math.max(chatTurnCount, Math.floor(thread.turnCount));
    }
  }
  return { chatTurnCount, memoryEventCount };
}

// W12 (EGDESK_FIRST_RUN_CALM_ONBOARDING, default off): quiet one-shot milestone
// reveal tracking, shortcut/search natural group unlock mapping, and P7 fact
// protection helpers. Pure: no DOM access, no timers, no user-facing copy here.
export const PROGRESSIVE_UNLOCK_GLOW_ATTR = 'data-egd-pd-just-unlocked';
export const PROGRESSIVE_UNLOCK_GLOW_MS = 1800;
export const PROGRESSIVE_TOOL_ATTR = 'data-egd-pd-tool';
export const PROGRESSIVE_P7_FACT_ATTR = 'data-egd-p7-fact';

export const PROGRESSIVE_GROUP_TARGETS = Object.freeze({
  workspaceTools: Object.freeze([
    '#egd-dock .egd-dock-btn[data-id="terminal"]',
    '#egd-desk-rail .egd-rail-icon[data-egd-pd-tool="minimap"]',
    '#egd-dock .egd-dock-btn[data-id="create"]',
  ]),
  engineControl: Object.freeze([
    '.egd-codex-engine-chip',
  ]),
  ontologyMap: Object.freeze([
    '#egd-dock .egd-dock-btn[data-id="create"]',
    '#egd-dock-menu .egd-dock-menu-item[data-id="ontology"]',
  ]),
  diagnosticsDebug: Object.freeze([
    '#egd-desk-rail .egd-resource-gadget',
    '#egd-desk-rail #egd-desk-menu-open',
    '#egd-desk-rail #egd-recovery-open',
    '#egd-desk-rail #egd-unified-debug-drawer-open',
    '.egd-ontology-human-debug-btn',
  ]),
});

// Returns only groups that transitioned from hidden (false) to visible (true).
// Returns [] on initial/passive derivation (prevDisclosure == null) so returning
// users never see spurious unlock flashes on startup.
export function diffNewlyUnlockedGroups(prevDisclosure, nextDisclosure, { allowExpandedAll = false } = {}) {
  if (!prevDisclosure || !nextDisclosure) return [];
  if (!allowExpandedAll && nextDisclosure.expandedAll === true && prevDisclosure.expandedAll !== true) {
    return [];
  }
  return PROGRESSIVE_DISCLOSURE_GROUPS.filter(
    group => prevDisclosure[group] === false && nextDisclosure[group] === true,
  );
}

const DRAW_TOOL_IDS = new Set(['draw', 'pencil', 'highlighter', 'line', 'arrow', 'rect', 'ellipse', 'text']);

export function disclosureSignalForToolAction(toolId) {
  const id = String(toolId || '').trim().toLowerCase();
  if (!id) return null;
  if (id === 'terminal' || id === 'ide' || id === 'minimap' || DRAW_TOOL_IDS.has(id)) {
    const kind = DRAW_TOOL_IDS.has(id) ? 'draw' : id;
    return { signal: 'card_created', payload: { kind }, group: 'workspaceTools' };
  }
  if (id === 'engine' || id === 'engine-chip' || id === 'engine-menu') {
    return { signal: 'engine_opened', payload: null, group: 'engineControl' };
  }
  if (id === 'ontology' || id === 'memory-map') {
    return { signal: 'ontology_opened', payload: null, group: 'ontologyMap' };
  }
  if (id === 'debug' || id === 'desk-menu' || id === 'recovery' || id === 'resources' || id === 'diagnostics') {
    return { signal: 'debug_opened', payload: null, group: 'diagnosticsDebug' };
  }
  if (id === 'settings') {
    return { signal: 'card_created', payload: { kind: 'settings' }, group: 'diagnosticsDebug' };
  }
  return null;
}

// Non-colliding direct tool shortcuts (Ctrl/Cmd+Alt+T/I/M/O/D) for natural
// unlock when invoking hidden tools via keyboard while outside text fields.
export function shortcutToolActionFromKeyEvent(ev, { isEditable = false } = {}) {
  if (!ev || isEditable === true || ev.isComposing === true || ev.repeat === true) return null;
  if (!(ev.metaKey || ev.ctrlKey) || !ev.altKey || ev.shiftKey) return null;
  const code = String(ev.code || '');
  const key = String(ev.key || '').toLowerCase();
  if (code === 'KeyT' || key === 't') return 'terminal';
  if (code === 'KeyI' || key === 'i') return 'ide';
  if (code === 'KeyM' || key === 'm') return 'minimap';
  if (code === 'KeyO' || key === 'o') return 'ontology';
  if (code === 'KeyD' || key === 'd') return 'debug';
  return null;
}

// Unified P7 fact-exception evaluator for Stage 0 protection: engine errors,
// recovery needed, connection loss, and permission denial are never hidden.
export function evaluateP7FactExceptions({
  thread = null,
  codex = null,
  readiness = null,
  chipEngineId = null,
  recoveryRecordCount = 0,
  recoveryProtected = false,
  recoveryBackupKey = null,
  recoveryAcknowledged = false,
  bridgeDisconnected = false,
  permissionDenied = false,
} = {}) {
  const c = codex && typeof codex === 'object' ? codex : {};
  const engineError = isEngineChipErrorState(thread, c, readiness, chipEngineId);
  const connectionLost = Boolean(
    bridgeDisconnected === true
    || c.bridgeError
    || (c.connected === false && (!thread?.engineId || thread.engineId === 'codex')),
  );
  const permissionMissing = Boolean(
    permissionDenied === true
    || c.permissionDenied === true
    || readiness?.permissionDenied === true
    || String(c.authStatus?.access?.state || '').trim().toLowerCase() === 'permissiondenied',
  );
  const recoveryNeeded = Boolean(
    (Number.isFinite(recoveryRecordCount) && recoveryRecordCount > 0)
    || ((Boolean(recoveryProtected) || Boolean(recoveryBackupKey)) && recoveryAcknowledged !== true),
  );
  return {
    engineError,
    connectionLost,
    permissionMissing,
    recoveryNeeded,
    engineChipExempt: engineError || connectionLost || permissionMissing,
    recoveryExempt: recoveryNeeded,
    anyFact: engineError || connectionLost || permissionMissing || recoveryNeeded,
  };
}
