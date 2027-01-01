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

function safeProp(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
}

function safeLower(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}

export function normalizeProgressiveState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_PROGRESSIVE_STATE, directUnlocked: { ...EMPTY_UNLOCKS } };
  }
  const rawUnlocks = safeProp(raw, 'directUnlocked');
  const srcUnlocks = rawUnlocks && typeof rawUnlocks === 'object' ? rawUnlocks : {};
  return {
    version: 1,
    deskEntered: nonNegInt(safeProp(raw, 'deskEntered')),
    cardCreatedCount: nonNegInt(safeProp(raw, 'cardCreatedCount')),
    chatTurnCount: nonNegInt(safeProp(raw, 'chatTurnCount')),
    memoryEventCount: nonNegInt(safeProp(raw, 'memoryEventCount')),
    settingsOpenedCount: nonNegInt(safeProp(raw, 'settingsOpenedCount')),
    multiEngineReady: safeProp(raw, 'multiEngineReady') === true,
    expandedAll: safeProp(raw, 'expandedAll') === true,
    directUnlocked: {
      workspaceTools: safeProp(srcUnlocks, 'workspaceTools') === true,
      engineControl: safeProp(srcUnlocks, 'engineControl') === true,
      ontologyMap: safeProp(srcUnlocks, 'ontologyMap') === true,
      diagnosticsDebug: safeProp(srcUnlocks, 'diagnosticsDebug') === true,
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
  if (safeProp(snapshot, 'existingProfile') === true) {
    next.expandedAll = true;
  }
  if (safeProp(snapshot, 'deskVisible') === true) {
    if (safeProp(snapshot, 'deskSessionEntry') === true) {
      next.deskEntered = nonNegInt(next.deskEntered + 1);
    } else if (next.deskEntered < 1) {
      next.deskEntered = 1;
    }
  }
  const cards = nonNegInt(safeProp(snapshot, 'cardCount'));
  if (cards > next.cardCreatedCount) next.cardCreatedCount = cards;
  const turns = nonNegInt(safeProp(snapshot, 'chatTurnCount'));
  if (turns > next.chatTurnCount) next.chatTurnCount = turns;
  const memoryEvents = nonNegInt(safeProp(snapshot, 'memoryEventCount'));
  if (memoryEvents > next.memoryEventCount) next.memoryEventCount = memoryEvents;
  const readyEngines = nonNegInt(safeProp(snapshot, 'readyEngineCount'));
  if (readyEngines >= PROGRESSIVE_DISCLOSURE_MILESTONES.engineMinReadyCount) {
    next.multiEngineReady = true;
  }
  if (safeProp(snapshot, 'deskVisible') === true
      && next.chatTurnCount >= PROGRESSIVE_DISCLOSURE_MILESTONES.debugChatTurns
      && next.cardCreatedCount >= PROGRESSIVE_DISCLOSURE_MILESTONES.debugCardsCreated
      && next.deskEntered < PROGRESSIVE_DISCLOSURE_MILESTONES.debugDeskEntered) {
    next.deskEntered = PROGRESSIVE_DISCLOSURE_MILESTONES.debugDeskEntered;
  }
  if (safeProp(snapshot, 'hasTerminalOrIde') === true) next.directUnlocked.workspaceTools = true;
  if (safeProp(snapshot, 'hasOntologyCard') === true) next.directUnlocked.ontologyMap = true;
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
  const d = disclosure && typeof disclosure === 'object' ? disclosure : evaluateDisclosure(DEFAULT_PROGRESSIVE_STATE);
  const expanded = safeProp(d, 'expandedAll') === true;
  const totalCount = nonNegInt(safeProp(d, 'totalCount')) || PROGRESSIVE_DISCLOSURE_GROUPS.length;
  const revealedCount = Math.min(totalCount, nonNegInt(safeProp(d, 'revealedCount')));
  const allRevealed = safeProp(d, 'allRevealed') === true || revealedCount >= totalCount;
  const detail = allRevealed
    ? PROGRESSIVE_DISCLOSURE_COPY.escapeAllOpenDetail
    : `${revealedCount}/${totalCount} ${PROGRESSIVE_DISCLOSURE_COPY.escapeCountSuffix}`;
  return {
    checked: expanded,
    label: expanded ? PROGRESSIVE_DISCLOSURE_COPY.escapeCollapseLabel : PROGRESSIVE_DISCLOSURE_COPY.escapeExpandLabel,
    detail,
    title: expanded ? PROGRESSIVE_DISCLOSURE_COPY.escapeCollapseTitle : PROGRESSIVE_DISCLOSURE_COPY.escapeExpandTitle,
    ariaLabel: PROGRESSIVE_DISCLOSURE_COPY.escapeAriaLabel,
  };
}

export function countReadyEngines(engines) {
  if (!engines || typeof engines !== 'object') return 0;
  let list = [];
  if (Array.isArray(engines)) list = engines;
  else { try { list = Object.values(engines); } catch { list = []; } }
  return list.filter(item => item && typeof item === 'object' && (
    safeLower(safeProp(item, 'status')) === 'ready'
    || safeProp(item, 'available') === true
    || safeProp(item, 'selectable') === true
    || safeProp(item, 'authenticated') === true
    || safeProp(item, 'isLoggedIn') === true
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
    if (safeProp(readiness, 'ready') === false || safeProp(readiness, 'permissionDenied') === true || safeProp(readiness, 'disconnected') === true) return true;
  }
  const c = codex && typeof codex === 'object' ? codex : {};
  if (Boolean(safeProp(c, 'bridgeError')) || safeProp(c, 'permissionDenied') === true || safeProp(c, 'connected') === false) return true;
  const rawEngines = safeProp(c, 'engines');
  let engines = [];
  if (Array.isArray(rawEngines)) engines = rawEngines;
  else if (rawEngines && typeof rawEngines === 'object') { try { engines = Object.values(rawEngines); } catch { engines = []; } }
  const rEngId = safeProp(readiness, 'engineId');
  const tEngId = safeProp(thread, 'engineId');
  const recEngId = safeProp(c, 'recentEngineId');
  const engineId = (typeof rEngId === 'string' && rEngId)
    || (typeof chipEngineId === 'string' && chipEngineId)
    || (typeof tEngId === 'string' && tEngId)
    || (typeof recEngId === 'string' && recEngId)
    || 'codex';
  if (engineId === 'codex') {
    if (Boolean(safeProp(c, 'error'))) return true;
    const authStatus = safeProp(c, 'authStatus');
    if (authStatus && typeof authStatus === 'object') {
      if (safeProp(authStatus, 'isLoggedIn') === false) return true;
      const accessState = safeLower(safeProp(safeProp(authStatus, 'access'), 'state'));
      if (accessState && ['authfailed', 'permissiondenied', 'loginrequired'].includes(accessState)) return true;
    }
  }
  const row = engines.find(item => item && safeProp(item, 'id') === engineId) || null;
  if (!row) return false;
  if (safeProp(row, 'statusReason') || safeProp(row, 'error') || safeProp(row, 'permissionDenied') === true || safeProp(row, 'disconnected') === true) return true;
  const status = safeLower(safeProp(row, 'status'));
  if (status && ENGINE_ERROR_STATUSES.has(status)) return true;
  const profiles = safeProp(row, 'profiles');
  if (Array.isArray(profiles)) {
    const active = profiles.filter(p => p && safeProp(p, 'active') === true);
    if (active.some(p => {
      const auth = safeProp(p, 'auth');
      return auth && typeof auth === 'object'
        && ['signedout', 'error', 'expired', 'permissiondenied', 'unauthorized'].includes(safeLower(safeProp(auth, 'status')));
    })) {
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
    const rawMsgs = safeProp(thread, 'messages');
    const msgs = Array.isArray(rawMsgs) ? rawMsgs : [];
    for (const msg of msgs) {
      if (!msg || typeof msg !== 'object') continue;
      if (safeProp(msg, 'role') === 'user') chatTurnCount += 1;
      const memRec = safeProp(msg, 'memoryReceipts');
      const ontoRec = safeProp(msg, 'ontologyReceipts');
      const memUsed = safeProp(msg, 'memoryUsed');
      if ((Array.isArray(memRec) && memRec.length > 0)
          || (Array.isArray(ontoRec) && ontoRec.length > 0)
          || (memUsed && typeof memUsed === 'object' && (safeProp(memUsed, 'count') > 0 || safeProp(memUsed, 'used') === true))) {
        memoryEventCount += 1;
      }
    }
    try {
      if (typeof thread.turnCount === 'number' && Number.isFinite(thread.turnCount) && thread.turnCount > 0) {
        chatTurnCount = Math.max(chatTurnCount, Math.floor(thread.turnCount));
      }
    } catch {}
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
    '#egd-desk-rail .egd-rail-icon[data-egd-pd-tool="minimap"]',
    '#egd-dock .egd-dock-btn[data-id="create"]',
    '#egd-dock-menu .egd-dock-menu-item[data-id="terminal"]',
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
export function diffNewlyUnlockedGroups(prevDisclosure, nextDisclosure, opts = {}) {
  const { allowExpandedAll = false } = opts && typeof opts === 'object' ? opts : {};
  if (!prevDisclosure || !nextDisclosure) return [];
  if (!allowExpandedAll && safeProp(nextDisclosure, 'expandedAll') === true && safeProp(prevDisclosure, 'expandedAll') !== true) {
    return [];
  }
  return PROGRESSIVE_DISCLOSURE_GROUPS.filter(
    group => safeProp(prevDisclosure, group) === false && safeProp(nextDisclosure, group) === true,
  );
}

const DRAW_TOOL_IDS = new Set(['draw', 'pencil', 'highlighter', 'line', 'arrow', 'rect', 'ellipse', 'text']);

export function disclosureSignalForToolAction(toolId) {
  const id = safeLower(toolId);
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
export function shortcutToolActionFromKeyEvent(ev, opts = {}) {
  const isEditable = safeProp(opts, 'isEditable') === true;
  if (!ev || typeof ev !== 'object' || isEditable) return null;
  const isComposing = safeProp(ev, 'isComposing') === true
    || safeProp(ev, 'keyCode') === 229
    || safeProp(ev, 'which') === 229
    || safeProp(ev, 'key') === 'Process';
  if (isComposing || safeProp(ev, 'repeat') === true) return null;
  if (!(safeProp(ev, 'metaKey') || safeProp(ev, 'ctrlKey')) || !safeProp(ev, 'altKey') || safeProp(ev, 'shiftKey')) return null;
  const rawCode = safeProp(ev, 'code');
  const code = typeof rawCode === 'string' ? rawCode : '';
  const key = safeLower(safeProp(ev, 'key'));
  if (code === 'KeyT' || key === 't') return 'terminal';
  if (code === 'KeyI' || key === 'i') return 'ide';
  if (code === 'KeyM' || key === 'm') return 'minimap';
  if (code === 'KeyO' || key === 'o') return 'ontology';
  if (code === 'KeyD' || key === 'd') return 'debug';
  return null;
}

// Unified P7 fact-exception evaluator for Stage 0 protection: engine errors,
// recovery needed, connection loss, and permission denial are never hidden.
export function evaluateP7FactExceptions(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const thread = safeProp(safeOpts, 'thread') ?? null;
  const codex = safeProp(safeOpts, 'codex') ?? null;
  const readiness = safeProp(safeOpts, 'readiness') ?? null;
  const chipEngineId = safeProp(safeOpts, 'chipEngineId') ?? null;
  const recoveryRecordCount = safeProp(safeOpts, 'recoveryRecordCount') ?? 0;
  const recoveryProtected = safeProp(safeOpts, 'recoveryProtected') === true;
  const recoveryBackupKey = safeProp(safeOpts, 'recoveryBackupKey') ?? null;
  const recoveryAcknowledged = safeProp(safeOpts, 'recoveryAcknowledged') === true;
  const bridgeDisconnected = safeProp(safeOpts, 'bridgeDisconnected') === true;
  const permissionDenied = safeProp(safeOpts, 'permissionDenied') === true;

  const c = codex && typeof codex === 'object' ? codex : {};
  const engineError = isEngineChipErrorState(thread, c, readiness, chipEngineId);
  const threadEngineId = safeProp(thread, 'engineId');
  const connectionLost = Boolean(
    bridgeDisconnected === true
    || safeProp(c, 'bridgeError')
    || (safeProp(c, 'connected') === false && (!threadEngineId || threadEngineId === 'codex')),
  );
  const permissionMissing = Boolean(
    permissionDenied === true
    || safeProp(c, 'permissionDenied') === true
    || safeProp(readiness, 'permissionDenied') === true
    || safeLower(safeProp(safeProp(safeProp(c, 'authStatus'), 'access'), 'state')) === 'permissiondenied',
  );
  const recoveryNeeded = Boolean(
    (typeof recoveryRecordCount === 'number' && Number.isFinite(recoveryRecordCount) && recoveryRecordCount > 0)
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
