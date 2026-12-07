// W13 (EGDESK_CHAT_FIRST_COMPOSER, default off): pure chat-first composer state
// and non-intrusive speech-intent helper.
//
// Principles (P1, P5, P7, P12, P13, P17):
// - Never remove manual controls (`+ 첨부`, `실행 프로젝트`, engine selector).
// - Keep the resting composer a calm single input surface.
// - Auto-reveal manual controls when attachments exist, a non-default execution
//   project is active, a P7 fact requires attention (engine error, login/auth,
//   approval/permission wait, invalid/unavailable project), or the user
//   explicitly reveals them via toggle button or keyboard shortcut.
// - Offer a quiet, non-blocking speech-intent hint when natural language
//   expresses card/document attachment or project/folder selection intent.

export const CHAT_FIRST_COMPOSER_CAPABILITY = 'chatFirstComposer';
export const CHAT_FIRST_COMPOSER_ROOT_CLASS = 'egd-chat-first-composer';
export const CHAT_FIRST_COMPOSER_ROOT_ATTR = 'data-egd-chat-first-composer';

// Single frozen constant holding all new user-facing copy for W13.
export const CHAT_FIRST_COMPOSER_COPY = Object.freeze({
  toggleLabel: '＋',
  toggleOpenAria: '첨부 · 실행 프로젝트 도구 열기',
  toggleCloseAria: '첨부 · 실행 프로젝트 도구 접기',
  toggleActiveAria: '첨부 · 실행 프로젝트 도구로 이동',
  toggleP7Aria: '확인 필요한 첨부 · 실행 프로젝트 도구로 이동',
  toggleOpenTitle: '첨부 · 실행 프로젝트 (Alt+.)',
  toggleCloseTitle: '첨부 · 실행 프로젝트 접기 (Alt+.)',
  toggleP7Title: '확인 필요한 상태가 있어 도구가 열려 있습니다',
  controlsGroupAria: '첨부 및 실행 프로젝트 도구',
  speechHintAria: '말로 이어서 할 수 있는 보조 안내',
  speechHintAttachText: '필요하면 자료를 바로 고를 수 있습니다',
  speechHintAttachAction: '자료 첨부',
  speechHintProjectText: '필요하면 실행 프로젝트를 바로 고를 수 있습니다',
  speechHintProjectAction: '실행 프로젝트',
  speechHintBothText: '자료나 실행 프로젝트를 바로 고를 수 있습니다',
  speechHintDismissAria: '안내 닫기',
  speechHintDismissLabel: '닫기',
  p7AttentionLabel: '확인 필요',
});

const ENGINE_ERROR_STATUSES = Object.freeze({
  error: true,
  warning: true,
  warn: true,
  offline: true,
  disconnected: true,
  decisionpending: true,
  decision_pending: true,
  loginrequired: true,
  unauthenticated: true,
  signedout: true,
  authfailed: true,
  auth_failed: true,
  permissiondenied: true,
  permission_denied: true,
  forbidden: true,
  unauthorized: true,
  expired: true,
  notinstalled: true,
  versionunsupported: true,
  disabled: true,
});

const AUTH_ACCESS_ERROR_STATES = Object.freeze({
  authfailed: true,
  auth_failed: true,
  permissiondenied: true,
  permission_denied: true,
  loginrequired: true,
  expired: true,
  unauthorized: true,
  forbidden: true,
});

const PROFILE_AUTH_ERROR_STATUSES = Object.freeze({
  signedout: true,
  error: true,
  expired: true,
  permissiondenied: true,
  permission_denied: true,
  unauthorized: true,
  authfailed: true,
  auth_failed: true,
  loginrequired: true,
});

const NON_DEFAULT_PROJECT_SOURCES = Object.freeze({
  request: true,
  room: true,
  board: true,
});

const P7_PROJECT_SOURCES = Object.freeze({
  error: true,
  unavailable: true,
});

const APPROVAL_RUN_STATUSES = Object.freeze({
  approval_required: true,
  'approval-required': true,
  waiting_approval: true,
  'waiting-approval': true,
  permission_required: true,
  'permission-required': true,
});

const ATTACH_INTENT_PATTERNS = Object.freeze([
  /(?:이|저|방금|열린|옆|현재)?\s*(?:카드|브라우저|웹페이지|페이지|문서|파일|메모|자료|화면|탭|링크|스크린샷|이미지|PDF|표).{0,14}(?:첨부|붙여|붙이|참고|참조|읽어|보고|봐줘|봐|같이|함께|확인|비교|요약|분석)/i,
  /(?:첨부해|첨부할|첨부해서|자료\s*(?:첨부|붙여|붙이|추가|선택)|파일\s*(?:첨부|붙여|붙이|올려|추가)|카드\s*(?:첨부|붙여|붙이|선택|추가)|참고할\s*자료)/i,
  /\b(?:attach|attached|add\s+(?:this\s+|the\s+)?(?:card|file|doc|document|page|tab|source)|refer\s+to\s+(?:this|the)\s+(?:card|file|page|doc|memo|browser)|use\s+(?:this|the)\s+(?:card|browser|file|memo))\b/i,
]);

const PROJECT_INTENT_PATTERNS = Object.freeze([
  /(?:실행\s*프로젝트|작업\s*(?:폴더|디렉토리|경로|공간)|워크스페이스|저장소|레포|리포지토리).{0,14}(?:바꿔|변경|전환|지정|선택|기준|에서|로|열어|실행|작업|진행|확인)/i,
  /(?:실행\s*프로젝트|작업\s*폴더|작업\s*경로)/i,
  /(?:이|다른|해당|특정|새)\s*(?:폴더|디렉토리|프로젝트|저장소|레포)(?:에서|로|을|를)?\s*(?:실행|작업|열어|바꿔|변경|지정|돌려|진행)/i,
  /(?:프로젝트|폴더|저장소|레포)\s*(?:변경|바꿔|전환|지정|선택)/i,
  /\b(?:run\s+project|working\s+(?:folder|directory|dir)|workspace\s+folder|switch\s+project|change\s+project|in\s+(?:this|another)\s+(?:project|repo|folder))\b/i,
]);

function nonNegInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function chatFirstComposerEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CHAT_FIRST_COMPOSER_CAPABILITY] === true;
}

export function isEngineInP7ErrorState(thread, codex = null, readiness = null) {
  if (readiness && typeof readiness === 'object') {
    if (readiness.ready === false || readiness.permissionDenied === true || readiness.disconnected === true) return true;
  }
  const c = codex && typeof codex === 'object' ? codex : {};
  if (Boolean(c.bridgeError) || c.permissionDenied === true) return true;
  const engines = Array.isArray(c.engines)
    ? c.engines
    : (c.engines && typeof c.engines === 'object' ? Object.values(c.engines) : []);
  const engineId = (typeof readiness?.engineId === 'string' && readiness.engineId)
    || (typeof thread?.engineId === 'string' && thread.engineId)
    || (typeof c.recentEngineId === 'string' && c.recentEngineId)
    || 'codex';
  if (engineId === 'codex') {
    if (c.connected === false || Boolean(c.error)) return true;
    if (c.authStatus && typeof c.authStatus === 'object') {
      if (c.authStatus.isLoggedIn === false) return true;
      const accessState = String(c.authStatus.access?.state || '').trim().toLowerCase();
      if (accessState && AUTH_ACCESS_ERROR_STATES[accessState] === true) return true;
    }
  }
  const row = engines.find(item => item && item.id === engineId) || null;
  if (!row) return false;
  if (row.statusReason || row.error || row.permissionDenied === true || row.disconnected === true) return true;
  const status = String(row.status || '').trim().toLowerCase();
  if (status && ENGINE_ERROR_STATUSES[status] === true) return true;
  if (Array.isArray(row.profiles)) {
    const active = row.profiles.filter(p => p && p.active === true);
    if (active.some(p => p.auth && typeof p.auth === 'object'
      && PROFILE_AUTH_ERROR_STATUSES[String(p.auth.status || '').trim().toLowerCase()] === true)) {
      return true;
    }
  }
  return false;
}

function threadHasApprovalOrPermissionWait(thread, codex, waitingAskCount = 0) {
  if (nonNegInt(waitingAskCount) > 0) return true;
  if (thread && typeof thread === 'object') {
    if (Boolean(thread.sendError) || thread.nativeBindingHeld === true || thread.bindingHeld === true) return true;
    if (Array.isArray(thread.pendingApprovals) && thread.pendingApprovals.length > 0) return true;
  }
  const runsMap = codex?.chatProtocol?.runs;
  if (runsMap && typeof runsMap === 'object') {
    const threadId = thread?.id || null;
    const convId = thread?.conversationId || null;
    for (const run of Object.values(runsMap)) {
      if (!run || typeof run !== 'object') continue;
      const runThreadId = run.localThreadId || run.clientThreadId || run.threadId || null;
      const runConvId = run.conversationId || null;
      if (threadId || convId) {
        const matchesThread = Boolean(threadId && runThreadId && runThreadId === threadId);
        const matchesConv = Boolean(convId && runConvId && runConvId === convId);
        if (!matchesThread && !matchesConv && (runThreadId || runConvId)) continue;
      }
      const st = String(run.status || '').trim().toLowerCase();
      if (APPROVAL_RUN_STATUSES[st] === true) return true;
      if (Array.isArray(run.approvals) && run.approvals.some(a => a && a.status === 'pending')) return true;
      if (Array.isArray(run.pendingApprovals) && run.pendingApprovals.length > 0) return true;
    }
  }
  return false;
}

export function extractComposerControlSignals({
  thread = null,
  codex = null,
  readiness = null,
  roomProject = null,
  requestSelection = null,
  hasSendScope = false,
  waitingAskCount = 0,
  manualOpen = false,
  focusInsideTray = false,
} = {}) {
  const inputSources = Array.isArray(thread?.inputSources) ? thread.inputSources.length : 0;
  const briefingInputs = Array.isArray(thread?.briefingInputs) ? thread.briefingInputs.length : 0;
  const fallback = roomProject?.status === 'ready' && roomProject?.value?.status === 'connected'
    ? roomProject.value
    : null;
  const hasRequestTarget = Boolean(requestSelection?.target);
  const projectInvalid = Boolean(requestSelection?.invalid);
  const projectSource = hasRequestTarget || projectInvalid
    ? 'request'
    : (fallback?.source
      || (roomProject?.status === 'ready'
        ? (roomProject?.value?.status === 'none' ? 'none' : 'unavailable')
        : (roomProject?.status || 'none')));
  const projectAttention = projectInvalid || P7_PROJECT_SOURCES[projectSource] === true;
  const engineError = isEngineInP7ErrorState(thread, codex, readiness);
  const approvalRequired = threadHasApprovalOrPermissionWait(thread, codex, waitingAskCount);

  return {
    attachmentCount: inputSources,
    briefingInputCount: briefingInputs,
    hasSendScope: hasSendScope === true,
    projectSource,
    hasRequestProject: hasRequestTarget,
    projectInvalid,
    projectAttention,
    engineError,
    approvalRequired,
    permissionRequired: Boolean(thread?.permissionRequired || codex?.permissionRequired),
    manualOpen: manualOpen === true,
    focusInsideTray: focusInsideTray === true,
  };
}

// Pure decision: should the composer's manual control row (`+ 첨부`, `실행 프로젝트`,
// active chips) be visible right now?
export function shouldRevealComposerControls(input = null) {
  const s = input && typeof input === 'object' ? input : {};
  const attachmentTotal = nonNegInt(s.attachmentCount) + nonNegInt(s.briefingInputCount);
  const hasAttachments = attachmentTotal > 0 || s.hasAttachments === true || s.hasSendScope === true;

  const projectSource = typeof s.projectSource === 'string' ? s.projectSource.trim().toLowerCase() : 'none';
  const hasNonDefaultProject = s.hasRequestProject === true
    || s.hasSelectedProject === true
    || s.hasNonDefaultProject === true
    || NON_DEFAULT_PROJECT_SOURCES[projectSource] === true;

  const needsP7Fact = s.engineError === true
    || s.approvalRequired === true
    || s.permissionRequired === true
    || s.projectInvalid === true
    || s.projectAttention === true
    || s.p7Attention === true
    || P7_PROJECT_SOURCES[projectSource] === true;

  const userOpened = s.manualOpen === true || s.focusInsideTray === true;

  const reasons = [];
  if (hasAttachments) reasons.push('attachments');
  if (hasNonDefaultProject) reasons.push('project');
  if (needsP7Fact) reasons.push('p7');
  if (userOpened) reasons.push('manual');

  const reveal = reasons.length > 0;
  const mode = !reveal
    ? 'collapsed'
    : (needsP7Fact ? 'p7' : ((hasAttachments || hasNonDefaultProject) ? 'active' : 'manual'));

  const canCollapseManually = reveal && userOpened && !hasAttachments && !hasNonDefaultProject && !needsP7Fact;
  const activeCount = attachmentTotal + (hasNonDefaultProject ? 1 : 0);

  return {
    reveal,
    collapsed: !reveal,
    mode,
    reasons,
    hasAttachments,
    hasNonDefaultProject,
    needsP7Fact,
    userOpened,
    canCollapseManually,
    activeCount,
  };
}

// Pure non-intrusive speech-intent detector: recognizes when the draft mentions
// attaching cards/documents or targeting a working folder/project, without ever
// blocking typing or forcing manual setup.
export function detectSpeechIntentHint(draftText, options = null) {
  const empty = {
    active: false,
    kind: null,
    attachIntent: false,
    projectIntent: false,
    message: '',
    primaryAction: null,
    secondaryAction: null,
  };
  if (typeof draftText !== 'string') return empty;
  const text = draftText.trim();
  if (text.length < 2) return empty;

  const opts = options && typeof options === 'object' ? options : {};
  if (opts.dismissed === true) return empty;

  const rawAttach = ATTACH_INTENT_PATTERNS.some(re => re.test(text));
  const rawProject = PROJECT_INTENT_PATTERNS.some(re => re.test(text));
  const attachIntent = rawAttach && opts.hasAttachments !== true;
  const projectIntent = rawProject && opts.hasNonDefaultProject !== true;

  if (!attachIntent && !projectIntent) return empty;

  if (attachIntent && projectIntent) {
    return {
      active: true,
      kind: 'both',
      attachIntent: true,
      projectIntent: true,
      message: CHAT_FIRST_COMPOSER_COPY.speechHintBothText,
      primaryAction: { id: 'attach', label: CHAT_FIRST_COMPOSER_COPY.speechHintAttachAction },
      secondaryAction: { id: 'project', label: CHAT_FIRST_COMPOSER_COPY.speechHintProjectAction },
    };
  }
  if (attachIntent) {
    return {
      active: true,
      kind: 'attach',
      attachIntent: true,
      projectIntent: false,
      message: CHAT_FIRST_COMPOSER_COPY.speechHintAttachText,
      primaryAction: { id: 'attach', label: CHAT_FIRST_COMPOSER_COPY.speechHintAttachAction },
      secondaryAction: null,
    };
  }
  return {
    active: true,
    kind: 'project',
    attachIntent: false,
    projectIntent: true,
    message: CHAT_FIRST_COMPOSER_COPY.speechHintProjectText,
    primaryAction: { id: 'project', label: CHAT_FIRST_COMPOSER_COPY.speechHintProjectAction },
    secondaryAction: null,
  };
}

export function composerToggleView(revealState) {
  const r = revealState && typeof revealState === 'object'
    ? revealState
    : shouldRevealComposerControls(null);
  const expanded = r.reveal === true;
  const attention = r.needsP7Fact === true;
  const canCollapse = r.canCollapseManually === true;
  const ariaLabel = !expanded
    ? CHAT_FIRST_COMPOSER_COPY.toggleOpenAria
    : canCollapse
      ? CHAT_FIRST_COMPOSER_COPY.toggleCloseAria
      : attention
        ? CHAT_FIRST_COMPOSER_COPY.toggleP7Aria
        : CHAT_FIRST_COMPOSER_COPY.toggleActiveAria;
  return {
    expanded,
    mode: r.mode || (expanded ? 'manual' : 'collapsed'),
    attention,
    activeCount: nonNegInt(r.activeCount),
    label: CHAT_FIRST_COMPOSER_COPY.toggleLabel,
    ariaLabel,
    title: attention
      ? CHAT_FIRST_COMPOSER_COPY.toggleP7Title
      : (expanded ? (canCollapse ? CHAT_FIRST_COMPOSER_COPY.toggleCloseTitle : CHAT_FIRST_COMPOSER_COPY.toggleActiveAria) : CHAT_FIRST_COMPOSER_COPY.toggleOpenTitle),
  };
}

export function isComposerRevealShortcut(event) {
  if (!event || typeof event !== 'object') return false;
  if (event.isComposing === true || event.keyCode === 229 || event.repeat === true) return false;
  const key = typeof event.key === 'string' ? event.key : '';
  const code = typeof event.code === 'string' ? event.code : '';
  const isAltPeriod = event.altKey === true
    && event.ctrlKey !== true
    && event.metaKey !== true
    && event.shiftKey !== true
    && (code === 'Period' || key === '.');
  const isModShiftO = (event.ctrlKey === true || event.metaKey === true)
    && event.shiftKey === true
    && event.altKey !== true
    && (code === 'KeyO' || key.toLowerCase() === 'o');
  return isAltPeriod || isModShiftO;
}

export function isComposerCollapseKey(event) {
  if (!event || typeof event !== 'object') return false;
  if (event.isComposing === true || event.keyCode === 229 || event.repeat === true) return false;
  if (event.altKey === true || event.ctrlKey === true || event.metaKey === true || event.shiftKey === true) return false;
  return event.key === 'Escape';
}
