// Moved verbatim from overlay/JS/eg-desk-surface.uc.js.
// Loaded once per window: ChromeUtils.importESModule(url, { global: 'current' }).
// Never statically import a .sys.mjs here; shared modules arrive through deps.
export function createFileCardZone(deps) {
  const {
    FileCardState,
    allocCardSeq,
    boardNotice,
    bridgeUrl,
    chatBindingNonce,
    chatInputSourceForView,
    clearFileOpenNotice,
    cloneJson,
    el,
    fileConcepts,
    fileOpenAsked,
    focusCanvasCard,
    getCodexThreadById,
    getProjectTarget,
    markAgendaDirty,
    ontologyRecordLinks,
    openChatInputPanel,
    resolveCanvasCardPlacement,
    revealOpenCanvasCard,
    revealPlacedCanvasCard,
    roomShownName,
    spawnDeskWindowShell,
    spawnTerminalCard,
    state,
  } = deps;
  // Only cards created by this zone can receive a watcher event. Weak keys
  // avoid retaining a closed File or its prior root binding.
  const fileWatchHandlers = new WeakMap();
  // CODE-02: cards bound to a Board's project folder follow that Board when
  // its folder changes. Same weak, zone-owned registry as the watcher.
  const boardProjectHandlers = new WeakMap();
  // Which folder each open card shows. The helper stops watching a folder when
  // the last card that shows it leaves; it decides itself whether others use it.
  const shownRoots = new Map();
  function showRoot(card, rootId, service) {
    const before = shownRoots.get(card) || null;
    if (before === rootId) return;
    if (rootId) shownRoots.set(card, rootId); else shownRoots.delete(card);
    if (!before || [...shownRoots.values()].includes(before) || typeof service?.releaseRoot !== 'function') return;
    void Promise.resolve().then(() => service.releaseRoot({ rootId: before })).catch(() => {});
  }

  // The host says only "this Board's folder may have changed". Each bound
  // card re-reads the Board through the helper itself; the caller passes no
  // project, root or path, so nothing here can be steered to another folder.
  async function onBoardProjectChanged(boardId) {
    if (typeof boardId !== 'string' || !boardId) return [];
    const pending = [];
    for (const card of document.querySelectorAll('.egd-file-card')) {
      const handler = boardProjectHandlers.get(card);
      if (handler) pending.push(Promise.resolve().then(() => handler(boardId)).catch(() => 'failed'));
    }
    return (await Promise.all(pending)).filter(result => result !== 'skip');
  }

  async function onWorkflowEvent(frame, streamCurrent) {
    if (frame?.type !== 'workflow.event' || frame.v !== 1 || frame.event?.topic !== 'file.changed' ||
        frame.event.source !== 'file' || !['rename', 'change'].includes(frame.event.payload?.change) ||
        typeof streamCurrent !== 'function') return 0;
    const current = () => { try { return streamCurrent() === true; } catch { return false; } };
    if (!current()) return 0;
    const pending = [];
    for (const card of document.querySelectorAll('.egd-file-card')) {
      if (!current()) break;
      const handler = fileWatchHandlers.get(card);
      if (handler) pending.push(Promise.resolve().then(() => handler(frame.event, current)).catch(() => false));
    }
    return (await Promise.all(pending)).filter(Boolean).length;
  }

  // A change event can be lost before it reaches the screen, and nothing would
  // ever ask again. A card compares its open folders with the disk at moments
  // that cost little: it is looked at again, or an Agent's turn has ended.
  // One comparison per card at a time; a moment during one asks once more.
  const folderRechecks = new WeakMap();
  function recheckCardFolders(card) {
    const running = folderRechecks.get(card);
    if (running) { running.again = true; return running.done; }
    const handler = fileWatchHandlers.get(card);
    // A hidden window or a folded card is compared when it is seen again.
    if (!handler || !card.isConnected || document.hidden || card.classList?.contains?.('egd-card-collapsed')) return Promise.resolve(false);
    const recheck = { again: false, done: null };
    folderRechecks.set(card, recheck);
    recheck.done = (async () => {
      let found = false;
      try {
        do {
          recheck.again = false;
          if (await handler(null, () => true).catch(() => false)) found = true;
        } while (recheck.again && card.isConnected);
      } finally { folderRechecks.delete(card); }
      return found;
    })();
    return recheck.done;
  }
  // macOS can stop sending file events altogether, for every program, until it
  // is restarted. So a card that shows a file also looks at that one file by
  // itself. It is done here and not in the helper because only the card knows
  // which file is open, whether anyone can see it and when it is closed.
  const OPEN_FILE_LOOK_MS = 2000, OPEN_FILE_LOOK_MAX_MS = 8000;
  const openFileLooks = new WeakSet();
  function cardInSight(card) {
    const rect = card.getBoundingClientRect?.();
    return !!rect && rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
      rect.left < window.innerWidth && rect.top < window.innerHeight;
  }
  function lookAtOpenFile(card) {
    if (openFileLooks.has(card)) return;
    openFileLooks.add(card);
    let wait = OPEN_FILE_LOOK_MS;
    const again = () => { window.setTimeout(look, wait)?.unref?.(); };
    const look = async () => {
      // Without an open file nothing runs; opening one starts this again. A
      // window behind another program's asks nothing until it is in front.
      if (!card.isConnected || !fileWatchHandlers.has(card) || !card._fileView?.snapshot?.()?.fileId) { openFileLooks.delete(card); return; }
      if (!document.hidden && document.hasFocus?.() !== false && !card.classList?.contains?.('egd-card-collapsed') && cardInSight(card)) {
        const changed = await fileWatchHandlers.get(card)(null, () => true, true).catch(() => false);
        // A file written without pause is read less and less often.
        wait = changed ? Math.min(wait * 2, OPEN_FILE_LOOK_MAX_MS) : OPEN_FILE_LOOK_MS;
      }
      again();
    };
    again();
  }
  let windowSeenBound = false;
  function recheckWhenSeen(card) {
    if (!windowSeenBound) {
      windowSeenBound = true;
      const onWindowSeen = () => {
        if (!document.hidden) for (const open of document.querySelectorAll('.egd-file-card')) void recheckCardFolders(open);
      };
      if (typeof window !== 'undefined') window.addEventListener?.('focus', onWindowSeen);
      document.addEventListener?.('visibilitychange', onWindowSeen);
    }
    card.addEventListener?.('pointerdown', () => { void recheckCardFolders(card); }, true);
    card.addEventListener?.('focusin', event => { if (!card.contains(event.relatedTarget)) void recheckCardFolders(card); });
    // The Desk calls these: an Agent's turn ended, or the camera came to rest.
    card._recheckFolders = () => recheckCardFolders(card);
    let inSight = false;
    card._cameraSettled = () => {
      const wasInSight = inSight;
      inSight = cardInSight(card);
      if (inSight && !wasInSight) void recheckCardFolders(card);
    };
  }

  // 임시 이름 (TLOBJ3 / R4-L9): 공유 오류 문구 해석기(EGDeskErrorText.sys.mjs)를 FileCardState 경유로 재사용한다.
  const FILE_ERROR_TEXT_OPTIONS = Object.freeze({ ignoreErrorCodes: Object.freeze(['FILE_REQUEST_FAILED']) });
  const formatErrorText = value => FileCardState.extractErrorText(value, FILE_ERROR_TEXT_OPTIONS);

  async function requestLocalFilePacket(path, body, requestOptions = {}) {
    const validPath = typeof path === 'string' && path.length <= 512
      && /^\/v1\/files\/[A-Za-z0-9._~/-]+$/.test(path)
      && !path.includes('//')
      && !path.split('/').some(seg => seg === '.' || seg === '..');
    if (!validPath) throw new Error('허용되지 않은 파일 서비스 경로입니다.');
    const headers = { 'Content-Type': 'application/json' };
    for (const [name, value] of Object.entries(requestOptions?.headers || {})) {
      if (name.toLowerCase() !== 'x-egdesk-picker-channel' || typeof value !== 'string'
          || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new Error('허용되지 않은 파일 채널 헤더입니다.');
      }
      headers['X-EGDesk-Picker-Channel'] = value;
    }
    const controller = new window.AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch((typeof bridgeUrl === 'function' && bridgeUrl(`http://127.0.0.1:39218${path}`)) || `http://127.0.0.1:39218${path}`, {
        method: 'POST', credentials: 'omit', redirect: 'error', signal: controller.signal,
        headers, body: JSON.stringify(body),
      });
      const packet = await response.json().catch(() => null);
      if (!response.ok || packet?.ok !== true) {
        // Preserve helper warnings without passing arbitrary response properties
        // onto the Error object or accepting prototype keys from JSON.
        const sanitizeDetails = (value, depth = 0) => {
          if (value === null || typeof value === 'boolean') return value;
          if (typeof value === 'string') return value.slice(0, 4096);
          if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
          if (depth >= 6 || !value || typeof value !== 'object') return undefined;
          if (Array.isArray(value)) return value.slice(0, 128).map(item => sanitizeDetails(item, depth + 1));
          let entries;
          try { entries = Object.entries(value); } catch { return undefined; }
          return Object.fromEntries(entries.slice(0, 64)
            .filter(([key]) => !['__proto__', 'constructor', 'prototype'].includes(key))
            .map(([key, item]) => [key, sanitizeDetails(item, depth + 1)]));
        };
        let rawDetails;
        try { rawDetails = packet?.details; } catch { rawDetails = undefined; }
        const details = rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)
          ? sanitizeDetails(rawDetails) : undefined;
        const errorText = FileCardState.extractErrorText(packet?.error, { ignoreErrorCodes: ['FILE_REQUEST_FAILED'] });
        const errorCode = FileCardState.extractErrorCode(packet) || undefined;
        throw Object.assign(new Error(errorText || '파일 요청을 완료하지 못했습니다.'),
          { code: errorCode, status: response.status, ...(details ? { details } : {}) });
      }
      return packet;
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('파일 요청의 완료를 확인하지 못했습니다. 편집 내용을 유지하고 상태를 다시 확인하세요.');
      throw error;
    } finally { window.clearTimeout(timer); }
  }

  function pickNativeFileDirectory() {
    return new Promise((resolve, reject) => {
      try {
        const picker = Cc['@mozilla.org/filepicker;1'].createInstance(Ci.nsIFilePicker);
        picker.init(window.browsingContext, 'EG-Desk에 연결할 폴더', Ci.nsIFilePicker.modeGetFolder);
        picker.open(result => {
          try { resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null); }
          catch (error) { reject(error); }
        });
      } catch (error) { reject(error); }
    });
  }

  function pickNativeFileSaveFile({ defaultName = 'copy.txt' } = {}) {
    return new Promise((resolve, reject) => {
      try {
        const picker = Cc['@mozilla.org/filepicker;1'].createInstance(Ci.nsIFilePicker);
        picker.init(window.browsingContext, '작업사본을 새 파일로 저장', Ci.nsIFilePicker.modeSave);
        picker.defaultString = defaultName;
        picker.appendFilters(Ci.nsIFilePicker.filterAll);
        picker.open(result => {
          try {
            if (result === Ci.nsIFilePicker.returnCancel) { resolve(null); return; }
            if (result === Ci.nsIFilePicker.returnReplace || picker.file.exists()) throw new Error('기존 파일은 덮어쓰지 않습니다. 다른 이름을 선택해 주세요.');
            if (result !== Ci.nsIFilePicker.returnOK) throw new Error('저장 위치 선택을 확인하지 못했습니다.');
            resolve({ parentPath: picker.file.parent.path, fileName: picker.file.leafName });
          } catch (error) { reject(error); }
        });
      } catch (error) { reject(error); }
    });
  }

  const verifiedRunOpens = new WeakSet();
  const validRunId = value => typeof value === 'string' && !!value.trim() && value.length <= 300 && !/[\u0000-\u001f\u007f]/.test(value);
  const absoluteRunPath = value => typeof value === 'string' && value.length <= 4096
    && (/^\//.test(value) || /^[A-Za-z]:[\\/]/.test(value)) && !/[\u0000-\u001f\u007f]|\[redacted\]|•••/i.test(value);

  // readOrigin is the activity's account/epoch-bound GET reader. The target's
  // itemId stays in that local fence, never in the server origin query. No
  // supplied path, Board, cached origin or picker can authorize this opening.
  // location {rootOnly: true} opens just the verified run folder (CODE-05: a
  // change that only deleted files has no file left to open).
  // location {given: true}: a file the answer was given, not one a command printed; the card says so.
  // opener: the Chat card it was pressed in, kept in sight when the camera follows.
  // asked: when it was pressed (fileOpenAsked), for a caller that had to read something first; left out: now.
  async function openVerifiedRunFile({ target, location, readOrigin, isCurrent, signal, opener = null, asked = fileOpenAsked?.() } = {}) {
    if (location?.rootOnly === true) location = { rootOnly: true, path: null, line: 1 };
    const candidatePaths = Array.isArray(location?.candidatePaths)
      ? location.candidatePaths.filter(p => absoluteRunPath(p))
      : null; // 임시 이름
    if (!['conversationId', 'runId', 'itemId'].every(key => validRunId(target?.[key]))
        || !(location?.rootOnly === true || (candidatePaths && candidatePaths.length > 0) || absoluteRunPath(location?.path))
        || !Number.isSafeInteger(location?.line) || location.line < 1
        || location.column != null && (!Number.isSafeInteger(location.column) || location.column < 1)
        || typeof readOrigin !== 'function' || typeof isCurrent !== 'function') return { status: 'unavailable' };
    const selected = Object.freeze(Object.fromEntries(['conversationId', 'runId', 'itemId'].map(key => [key, target[key]])));
    const place = Object.freeze({
      path: location.path ?? (candidatePaths ? candidatePaths[0] : null),
      line: location.line,
      column: location.column ?? null,
      rootOnly: location.rootOnly === true,
      ...(location.given === true ? { given: true } : {}),
      ...(candidatePaths ? { candidatePaths: Object.freeze([...candidatePaths]), fallbackRootOnly: location.fallbackRootOnly === true } : {}),
    });
    const current = () => {
      try { return !signal?.aborted && isCurrent(selected) === true; } catch { return false; }
    };
    if (!current()) return { status: 'stale' };
    let response;
    try { response = await readOrigin(selected, { signal }); }
    catch { return { status: current() ? 'unavailable' : 'stale' }; }
    if (!current()) return { status: 'stale' };
    if (response?.protocolVersion !== 1 || response.verified !== true || response.status !== 'verified'
        || response.conversationId !== selected.conversationId || response.runId !== selected.runId
        || !['projectId', 'rootId', 'directoryId'].every(key => validRunId(response[key]))
        || !absoluteRunPath(response.displayPath)) return { status: 'unavailable' };
    const origin = Object.freeze({ projectId: response.projectId, rootId: response.rootId,
      directoryId: response.directoryId, displayPath: response.displayPath });
    const verify = async () => {
      if (!current()) throw new Error('실행 파일 요청이 더 이상 유효하지 않습니다.');
      const latest = await readOrigin(selected, { signal });
      if (!current() || latest?.protocolVersion !== 1 || latest.status !== 'verified' || latest.verified !== true
          || latest.conversationId !== selected.conversationId || latest.runId !== selected.runId
          || Object.keys(origin).some(key => latest[key] !== origin[key])) throw new Error('실행의 현재 폴더 연결이 바뀌었습니다.');
    };
    // A file being edited here is shown where its text is, as long as the file
    // is still the one that was copied; changed since, it opens in a new card. A review keeps its own card.
    if (!candidatePaths && !place.rootOnly) {
      let edited;
      try { edited = await showEditedCopy(place, origin, current, verify, asked); }
      catch { return { status: current() ? 'unavailable' : 'stale' }; }
      if (!current()) return { status: 'stale' };
      if (edited) return { status: 'opened', cardId: edited.id };
    }
    const opening = Object.freeze({ target: selected, location: place, origin, current, verify, signal, opener, asked });
    // L1 c15 (pref egdesk.workPlacement "on"): a bounded wait for the placement's content answer before the viewer opens, then it opens quietly there.
    let workPlacement = null;
    try { workPlacement = (await state.placeWorkSurface?.('file', { kind: 'file', runId: selected.runId, conversationId: selected.conversationId })) ?? null; } catch { workPlacement = null; }
    if (!current()) return { status: 'stale' };
    verifiedRunOpens.add(opening);
    const card = spawnFileCard({ openMode: 'new', verifiedRunOpen: opening, workPlacement });
    const ready = await card._fileReady;
    if (!current() || !card.isConnected || card.dataset.closeState || card._fileOpenStatus === 'stale') return { status: 'stale' };
    return { status: ready === true && card._fileOpenStatus === 'opened' ? 'opened' : 'unavailable', cardId: card.id }; // the card says itself what went wrong
  }

  async function showEditedCopy(place, origin, current, verify, asked) {
    const relativePath = pathInsideProjectRoot(place.path, origin.displayPath, { relative: true });
    if (!relativePath) return null;
    const wanted = { rootId: origin.rootId, relativePath };
    const edited = [...document.querySelectorAll('.egd-file-card')].filter(open => open.isConnected && !open.dataset.closeState
      && open._fileView?.hasEditedCopy?.(wanted));
    if (!edited.length) return null;
    // The same second look at the run's folder a new card takes.
    await verify();
    let card = null;
    for (const open of edited) {
      // The person may be here to read what an Agent just wrote.
      if (await open._fileView.editedCopyIsCurrent(wanted).catch(() => false)) { card = open; break; }
    }
    if (!card) return null;
    let shown = false;
    // A file an answer was given has no line of its own (its line 1 is only the request's shape), and the keys stay where the person has them.
    try { shown = await card._fileView.openAt({ path: wanted.relativePath, ...(place.given === true ? {} : { line: place.line }) }, { asked, focus: place.given !== true }) === true; } catch {}
    if (!shown || !current() || !card.isConnected || card.dataset.closeState) return null;
    if (card._deskWindowShell?.isCollapsed?.()) card._deskWindowShell.setCollapsed(false);
    // A card kept in the side panel is shown there, on its own tab.
    const keepWriting = place.given === true;
    if (state.transitionFocusForTargetCard?.(card, { keepWriting })) return card;
    focusCanvasCard(card, { keepWriting });
    revealOpenCanvasCard?.(card);
    return card;
  }

  // CODE-05 D-X2 stage 2 entry from a Chat change row: the retained rows open
  // in a File Card that re-verified the run origin. The first surviving file
  // is opened; a change that only deleted files opens the verified folder
  // alone so the deletions can still be reviewed (nothing is restored).
  async function openVerifiedRunReview({ target, changes, fileCount, readOrigin, isCurrent } = {}) {
    const rows = Array.isArray(changes) ? changes.map(row => ({ ...row })) : [];
    const kindOf = row => typeof row?.kind === 'string' ? row.kind : row?.kind?.type;
    const diffMovePath = diffText => {
      if (typeof diffText !== 'string') return null;
      let end = diffText.length;
      while (end > 0 && (diffText[end - 1] === '\n' || diffText[end - 1] === '\r')) end--;
      const lineStart = diffText.lastIndexOf('\n', end - 1) + 1;
      const lastLine = diffText.slice(lineStart, end);
      return lastLine.startsWith('Moved to: ') && lastLine.length > 'Moved to: '.length
        ? (lastLine.slice('Moved to: '.length).trim() || null)
        : null;
    };
    const pathOf = row => [row?.movePath, row?.kind?.move_path, diffMovePath(row?.diff), row?.path].find(value => absoluteRunPath(value)) || null;
    if (!rows.length || typeof isCurrent !== 'function' || rows.some(row => typeof row?.path !== 'string' || !row.path)) return { status: 'unavailable' };
    const candidatePaths = [];
    let hasNonDeleteRow = false;
    for (const row of rows) {
      if (kindOf(row) === 'delete') continue;
      hasNonDeleteRow = true;
      const p = pathOf(row);
      if (typeof p === 'string' && p && !candidatePaths.includes(p)) candidatePaths.push(p);
    }
    if (hasNonDeleteRow && !candidatePaths.length) return { status: 'unavailable' };
    const location = candidatePaths.length
      ? { path: candidatePaths[0], line: 1, candidatePaths, fallbackRootOnly: true }
      : { rootOnly: true };
    const opened = await openVerifiedRunFile({ target, location, readOrigin, isCurrent });
    if (opened?.status !== 'opened') return opened || { status: 'unavailable' };
    const view = document.getElementById(opened.cardId)?._fileView;
    if (typeof view?.showChangeReview !== 'function') return { status: 'unavailable' };
    let stillCurrent = false;
    try { stillCurrent = isCurrent(target) === true; } catch { stillCurrent = false; }
    if (!stillCurrent) return { status: 'stale' };
    await view.showChangeReview(rows, { fileCount });
    return { ...opened, ...(candidatePaths.length ? {} : { deletionsOnly: true }) };
  }

  let boardProjectOpening = null, boardProjectRequest = 0, boardProjectPicker = null;
  const validProjectId = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
  const sameProjectSelection = (left, right) => left?.boardId === right?.boardId
    && (left?.projectionId ?? null) === (right?.projectionId ?? null)
    && (left?.selectionRevision ?? null) === (right?.selectionRevision ?? null);

  function pathInsideProjectRoot(filePath, rootPath, { allowSame = false, align = false, relative = false } = {}) {
    const nope = align || relative ? null : false;
    if (typeof filePath !== 'string' || typeof rootPath !== 'string' || !filePath || !rootPath) return nope;
    const isWin = value => /^[A-Za-z]:[\\/]/.test(value);
    const windows = isWin(rootPath);
    if (windows !== isWin(filePath)) return nope;
    if (!windows && (!filePath.startsWith('/') || !rootPath.startsWith('/'))) return nope;
    const normalize = value => {
      const raw = (windows ? value.replace(/\\/g, '/') : value).normalize('NFC');
      const prefix = windows ? raw.slice(0, 2) : '';
      const rest = windows ? raw.slice(2) : raw;
      const parts = [];
      for (const part of rest.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') { if (parts.length) parts.pop(); continue; }
        parts.push(part);
      }
      return { prefix, cmpPrefix: prefix.toLowerCase(), parts, body: '/' + parts.join('/') };
    };
    const file = normalize(filePath), folder = normalize(rootPath);
    if (windows && file.cmpPrefix !== folder.cmpPrefix) return nope;
    const sameSeg = (left, right) => (windows ? left.toLowerCase() === right.toLowerCase() : left === right);
    const relFrom = (fileParts, folderParts) => {
      if (fileParts.length < folderParts.length) return null;
      if (fileParts.length === folderParts.length && !allowSame) return null;
      for (let i = 0; i < folderParts.length; i++) {
        if (!sameSeg(fileParts[i], folderParts[i])) return null;
      }
      return fileParts.slice(folderParts.length).join('/');
    };
    let rel = relFrom(file.parts, folder.parts);
    if (rel === null && !windows) {
      const macAlias = parts => parts.length > 0 && (parts[0] === 'tmp' || parts[0] === 'var' || parts[0] === 'etc');
      const macPrivate = parts => parts.length > 1 && parts[0] === 'private' && (parts[1] === 'tmp' || parts[1] === 'var' || parts[1] === 'etc');
      if (macPrivate(folder.parts) && macAlias(file.parts)) rel = relFrom(['private', ...file.parts], folder.parts);
      else if (macPrivate(file.parts) && macAlias(folder.parts)) rel = relFrom(file.parts, ['private', ...folder.parts]);
    }
    if (rel === null) return nope;
    if (relative) return rel;
    if (!align) return true;
    const sep = windows && rootPath.includes('\\') && !rootPath.includes('/') ? '\\' : '/';
    const base = folder.prefix + folder.body;
    const joined = rel ? (base.endsWith('/') ? `${base}${rel}` : `${base}/${rel}`) : base;
    return sep === '\\' ? joined.replace(/\//g, '\\') : joined;
  }

  // IDE is a Board-project entry, not the generic File action. Resolve the
  // actual Board binding before looking at existing cards or creating one.
  function openBoardProjectFile(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    // A resolved code link belongs to one project, even if another folder
    // with an identical relative path is connected while the map is open.
    const expected = opts.expectedProject;
    const allowPicker = !expected && opts.allowPicker !== false;
    const quiet = opts.quiet === true;
    const containsPath = typeof opts.containsPath === 'string' && opts.containsPath ? opts.containsPath : null;
    const allowSame = opts.allowSame === true;
    let selected;
    try { selected = getProjectTarget?.(); } catch { selected = null; }
    if (!validProjectId(selected?.boardId)) {
      if (allowPicker) { boardProjectRequest++; boardProjectOpening = null; }
      if (!quiet) {
        const fileModule = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskFileView.sys.mjs');
        boardNotice(fileModule.BOARD_PROJECT_SELECT_REQUIRED_TEXT);
      }
      return Promise.resolve({ status: 'no-board' });
    }
    const target = Object.freeze({ boardId: selected.boardId, title: selected.title,
      projectionId: selected.projectionId ?? null, selectionRevision: selected.selectionRevision ?? null });
    if (expected && expected.boardId !== target.boardId) return Promise.resolve({ status: 'stale' });
    if (allowPicker && boardProjectOpening && sameProjectSelection(boardProjectOpening.target, target)) return boardProjectOpening.promise;
    const request = allowPicker ? ++boardProjectRequest : boardProjectRequest;
    const current = () => {
      try { return boardProjectRequest === request && sameProjectSelection(getProjectTarget?.(), target); } catch { return false; }
    };
    const validConnected = project => project?.source === 'board' && project.status === 'connected'
      && ['projectId', 'rootId', 'directoryId'].every(key => validProjectId(project[key]));
    const needsPicker = response => response?.project === null && response?.source === null
      || response?.source === 'board' && response?.project?.source === 'board'
        && validProjectId(response.project.projectId) && response.project.status === 'reconnect-required';
    const unavailable = () => {
      if (!quiet) boardNotice('보드 프로젝트 연결을 확인하지 못했습니다. 보드의 연결 상태를 확인해 주세요.');
      return { status: 'unavailable' };
    };
    const open = (async () => {
      try {
        const fileModule = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskFileView.sys.mjs');
        const service = { ...fileModule.createEGDeskFileServiceCallbacks({ request: requestLocalFilePacket }) };
        // A picker can remain open while the active Board changes. Keep the
        // existing picker flow, but do not dispatch its attachment to a stale
        // Board. An already-dispatched attachment is not claimed rolled back.
        const attachProject = service.attachProject;
        service.attachProject = (...args) => {
          if (!current()) throw Object.assign(new Error('선택한 보드가 바뀌었습니다.'), { code: 'BOARD_PROJECT_STALE' });
          return attachProject(...args);
        };
        let response = await service.openProject({ boardId: target.boardId });
        if (!current()) return { status: 'stale' };
        let project = response?.project;
        if (needsPicker(response) && !allowPicker) return { status: 'no-project' };
        // A native picker already shown for an older intent must finish before
        // another opens. The newer Board is re-read after the wait, so a
        // connection made in the meantime is never replaced by a stale pick.
        if (needsPicker(response) && boardProjectPicker) {
          await boardProjectPicker;
          if (!current()) return { status: 'stale' };
          response = await service.openProject({ boardId: target.boardId });
          if (!current()) return { status: 'stale' };
          project = response?.project;
        }
        if (needsPicker(response)) {
          const pickers = fileModule.createEGDeskNativeFilePickers({ service, pickDirectory: pickNativeFileDirectory, pickSaveFile: pickNativeFileSaveFile });
          const picked = pickers.chooseProjectFolder(target);
          const settled = picked.then(() => {}, () => {});
          boardProjectPicker = settled;
          let attached;
          try { attached = await picked; }
          finally { if (boardProjectPicker === settled) boardProjectPicker = null; }
          if (!current()) return { status: 'stale' };
          if (!attached) return { status: 'cancelled' };
          if (!validConnected(attached)) return unavailable();
          // The picker reply alone does not establish that this Board still
          // points to the same live project/root after attachment.
          const verified = await service.openProject({ boardId: target.boardId });
          if (!current()) return { status: 'stale' };
          project = verified?.project;
          if (verified?.source !== 'board' || !validConnected(project)
              || project.projectId !== attached.projectId || project.rootId !== attached.rootId
              || project.directoryId !== attached.directoryId) return unavailable();
        } else if (response?.source !== 'board' || !validConnected(project)) return unavailable();
        if (expected && (expected.projectId !== project.projectId || expected.rootId !== project.rootId)) return { status: 'stale' };
        if (containsPath && !pathInsideProjectRoot(containsPath, project.displayPath, { allowSame })) {
          return { status: 'outside' };
        }

        // Never reconnect or relabel an existing card. A reused card must have
        // both its saved Board reference and its live view on this exact root.
        const matchesCard = card => {
          const reference = card._fileRecord?.project;
          if (!card.isConnected || card.dataset.closeState || reference?.boardId !== target.boardId
              || reference.projectId !== project.projectId || card._fileRecord?.root?.rootId !== project.rootId) return false;
          try {
            const snapshot = card._fileView?.snapshot();
            return snapshot?.projectId === project.projectId && snapshot.rootId === project.rootId
              && snapshot.sourceConnection !== 'reconnect-required';
          } catch { return false; }
        };
        const verifyBinding = async () => {
          const latest = await service.openProject({ boardId: target.boardId });
          if (!current()) return 'stale';
          return latest?.source === 'board' && validConnected(latest.project)
            && latest.project.projectId === project.projectId && latest.project.rootId === project.rootId
            && latest.project.directoryId === project.directoryId ? 'verified' : 'unavailable';
        };
        const existing = [...document.querySelectorAll('.egd-file-card')].find(matchesCard);
        if (existing) {
          const verification = await verifyBinding();
          if (verification === 'stale') return { status: 'stale' };
          if (verification !== 'verified' || !matchesCard(existing)) return unavailable();
          return { status: 'opened', reused: true, cardId: existing.id };
        }
        // The explicit IDE caller presents the card after its user-intent
        // guard; service latency must not override a newer camera or focus.
        const card = spawnFileCard({ openMode: 'new', project, projectTarget: target, deferPresentation: true });
        const ready = await card._fileReady;
        if (!current()) return { status: 'stale' };
        if (!ready || !card.isConnected || card.dataset.closeState) return unavailable();
        // Read the live Board binding again after the view's asynchronous
        // initialization; the first lookup is not a lease on that binding.
        const verification = await verifyBinding();
        if (verification === 'stale') return { status: 'stale' };
        if (!card.isConnected || card.dataset.closeState || verification !== 'verified') return unavailable();
        const snapshot = card._fileView?.snapshot();
        if (snapshot?.projectId !== project.projectId || snapshot.rootId !== project.rootId) return unavailable();
        return { status: 'opened', reused: false, cardId: card.id };
      } catch (error) {
        if (!current() || error?.code === 'BOARD_PROJECT_STALE') return { status: 'stale' };
        return unavailable();
      }
    })();
    if (allowPicker) {
      boardProjectOpening = { target, promise: open };
      void open.then(() => { if (boardProjectOpening?.promise === open) boardProjectOpening = null; });
    }
    return open;
  }

  // With no folder yet the card holds one button. It opens this small at the corner of the place found for the whole card, and grows into it.
  const NO_FOLDER_SIZE = Object.freeze({ width: 360, height: 240 });

  function spawnFileCard(options = {}) {
    const runFile = options.verifiedRunOpen || null;
    if (runFile && !verifiedRunOpens.delete(runFile)) throw new Error('확인된 실행 파일 요청이 필요합니다.');
    if (options.openMode !== 'new' && !options.restore && !options.project) {
      const existing = document.querySelector('.egd-file-card');
      if (existing) { focusCanvasCard(existing); return existing; }
    }
    const placement = (runFile && options.workPlacement) || resolveCanvasCardPlacement('file', runFile ? { workSurface: { kind: 'file', runId: runFile.target?.runId, conversationId: runFile.target?.conversationId } } : {});
    const opensEmpty = !runFile && !options.restore && !options.record && !options.project && !options.placement;
    const initialPlacement = (!runFile && options.placement) ? options.placement : opensEmpty
      ? { ...placement, width: Math.min(placement.width, NO_FOLDER_SIZE.width), height: Math.min(placement.height, NO_FOLDER_SIZE.height) } : placement;
    const shell = spawnDeskWindowShell({ id: `egd-file-card-${allocCardSeq()}`, kind: 'file', className: 'egd-file-card',
      activate: !options.restore && !options.deferPresentation && !placement.quiet,
      keepWriting: runFile?.location?.given === true, // it comes after a wait, and nobody asked for the keys
      quietDirty: !!options.restore || !!options.quietDirty,
      sourceRef: { kind: 'file-surface', id: `file-view-${chatBindingNonce()}`, scope: 'local-files' },
      style: { left: `${initialPlacement.x}px`, top: `${initialPlacement.y}px`, width: `${initialPlacement.width}px`, height: `${initialPlacement.height}px` } });
    const card = shell.root;
    // L1 c17: a run's file viewer carries which run opened it (pref egdesk.workPlacement not "off"), for the attention trigger when that run finishes
    if (runFile && !options.restore) { try { Object.assign(card.dataset, state.workSurfaceMark?.(runFile.target) || {}); } catch { /* the mark is optional */ } }
    if (!options.restore && !options.deferPresentation) revealPlacedCanvasCard(card, placement, runFile?.opener ? { opener: runFile.opener, kind: 'file' } : {});
    card.dataset.testid = 'file-card';
    card.setAttribute('aria-label', '파일 카드');
    const title = el('strong', { class: 'egd-file-card-title', title: '파일' }, '파일');
    const badge = el('span', { class: 'egd-file-card-state', role: 'status', data: { testid: 'file-card-status' } }, '준비 중');
    shell.slots.identity.append(title, badge);
    let documentOnCard = false;
    // EGDESK_MULTIMODAL_DOCS (default off): a document is on the card, but the bridge takes none now.
    const documentNotNow = () => boardNotice('지금은 이 문서를 첨부할 수 없습니다. 잠시 뒤 다시 눌러 주세요.');
    const currentAttachThread = () => {
      const id = state.codex?.activeThreadId;
      return id ? getCodexThreadById(state.codex, id) : null;
    };
    let shownAttachThreadId = null;
    let shownAttachLabel = '';
    const openAttachPanel = () => {
      const thread = currentAttachThread();
      if (!thread) { boardNotice('대화를 먼저 선택해 주세요. 파일은 첨부되지 않았습니다.'); return; }
      if (thread.id !== shownAttachThreadId) {
        syncAttachTarget();
        boardNotice('선택한 대화가 바뀌었습니다. 첨부할 대화를 확인해 주세요.');
        return;
      }
      if (!chatInputSourceForView(card)) { if (documentOnCard) documentNotNow(); else boardNotice('첨부할 작업사본을 먼저 열어 주세요.'); return; }
      openChatInputPanel(thread.id, { viewIds: [card.id] });
    };
    const attachTargetName = el('span', { class: 'egd-file-attach-target' });
    const attachKind = el('span'); // a narrow card has no room for the word
    const attachAction = el('span', { class: 'egd-file-attach-action' });
    const attachButton = el('button', { type: 'button', class: 'egd-file-chat-attach', disabled: 'true',
      'aria-haspopup': 'dialog', data: { testid: 'file-chat-attach' }, onclick: (event) => {
        event.stopPropagation();
        openAttachPanel();
      } }, attachTargetName, attachKind, attachAction);
    function syncAttachTarget() {
      const thread = currentAttachThread();
      const name = thread ? (roomShownName?.(thread) || thread.title || '이름 없는 대화') : '';
      const source = documentOnCard ? '현재 문서를' : '현재 작업사본을';
      const label = thread ? `${source} ‘${name}’ 대화에 첨부` : '대화를 먼저 선택해 주세요. 파일은 첨부되지 않습니다.';
      shownAttachThreadId = thread?.id ?? null;
      if (shownAttachLabel === label) return;
      shownAttachLabel = label;
      attachTargetName.textContent = thread ? `‘${name}’` : '대화 선택 필요';
      attachKind.textContent = thread ? '\u00A0대화' : '';
      attachAction.textContent = thread ? '에 첨부' : '';
      attachButton.title = label;
      attachButton.setAttribute('aria-label', label);
    }
    shell.slots.actions.appendChild(attachButton);
    syncAttachTarget();
    const stopAttachTargetSync = state.codexBridge?.subscribe?.(syncAttachTarget);
    if (typeof stopAttachTargetSync === 'function') shell.registerCleanup?.(stopAttachTargetSync);
    const notice = el('div', { class: 'egd-file-card-notice', role: 'status', hidden: true, data: { testid: 'file-card-notice' } });
    const mount = el('div', { class: 'egd-file-card-mount' });
    shell.slots.content.append(notice, mount);
    // Wave 2 P1-4: track unscaled layout width (<= 520px) on .egd-file-card-mount so narrow File Cards
    // stack into a single column via class without adding @container at-rules to EGD-DESIGN-VIRTUAL CSS.
    const FILE_CARD_NARROW_MAX_WIDTH = 520;
    const syncNarrowLayout = (measuredWidth) => {
      const rawW = Number.isFinite(measuredWidth) && measuredWidth > 0
        ? measuredWidth
        : (mount.clientWidth || mount.offsetWidth || Number.parseFloat(card.style?.width) || placement.width || 0);
      if (!(rawW > 0)) return;
      mount.classList?.toggle?.('egd-file-card-narrow', rawW <= FILE_CARD_NARROW_MAX_WIDTH);
      attachKind.hidden = rawW < 400;
    };
    syncNarrowLayout();
    // Only the first folder makes the card grow, and only from the size it was opened in: a size the person gave it stays.
    let folderSeen = !!(runFile || options.project || options.record?.root || options.record?.project), folderAwaitsRoom = false;
    const growForFolder = () => {
      if (folderSeen) return;
      // In the focus view, folded or in the side panel the size is not the card's own. It grows when it is back on the Desk.
      folderAwaitsRoom = ['egd-card-fullscreen', 'egd-card-focus-split-secondary', 'egd-card-collapsed', 'egd-side-dock-card'].some(name => card.classList?.contains?.(name));
      if (folderAwaitsRoom) return;
      folderSeen = true;
      if (Number.parseFloat(card.style?.width) !== Math.min(placement.width, NO_FOLDER_SIZE.width) || Number.parseFloat(card.style?.height) !== Math.min(placement.height, NO_FOLDER_SIZE.height)) return;
      card.style.width = `${placement.width}px`; card.style.height = `${placement.height}px`;
      card._egdRectSizeDirty = true;
      try { state.entityFrames?.syncAll?.(); state.canvasConnectors?.syncAll?.(); } catch {}
      const at = { x: Number.parseFloat(card.style.left), y: Number.parseFloat(card.style.top), width: placement.width, height: placement.height };
      if (!options.deferPresentation) revealPlacedCanvasCard(card, at);
    };
    let narrowObserver = null;
    const disconnectNarrowObserver = () => {
      try { narrowObserver?.disconnect?.(); } catch {}
      narrowObserver = null;
    };
    const ResizeObserverCtor = typeof ResizeObserver === 'function'
      ? ResizeObserver
      : (typeof window !== 'undefined' && typeof window.ResizeObserver === 'function' ? window.ResizeObserver : null);
    if (ResizeObserverCtor) {
      let shownWidth = 0;
      try {
        narrowObserver = new ResizeObserverCtor((entries) => {
          const entry = entries?.[entries.length - 1];
          const w = entry?.contentRect?.width || entry?.borderBoxSize?.[0]?.inlineSize || 0;
          syncNarrowLayout(w);
          if (folderAwaitsRoom) growForFolder();
          // No width while folded or put away; getting it back means being seen again.
          if (w > 0 && !(shownWidth > 0)) void recheckCardFolders(card);
          shownWidth = w;
        });
        narrowObserver.observe(mount);
      } catch {
        narrowObserver = null;
      }
    }
    let rootHandle = options.record?.root || null;
    let view = null;
    let fileService = null;
    // The retained-run grant belongs to the root opened from that run, not
    // to a different folder later chosen explicitly in this same File Card.
    let watcherRunBinding = runFile;
    let restoring = !!options.record || !!runFile || !!options.restore;
    let openingCancelled = false, originOpened = false, runFileOrigin = null;
    let fileViewDisposed = false, folderLeft = false;
    const leaveFolder = () => { folderLeft = true; showRoot(card, null, fileService); };
    const disposeFileViewFallback = () => {
      disconnectNarrowObserver();
      if (fileViewDisposed) return;
      fileViewDisposed = true;
      openingCancelled = true;
      const liveView = view || card._fileView;
      if (liveView) {
        try {
          if (typeof liveView.destroySync === 'function') liveView.destroySync();
          else void liveView.close?.().catch?.(() => {});
        } catch {}
      }
      leaveFolder();
    };
    shell.onResize?.(() => syncNarrowLayout());
    shell.registerCleanup?.(disposeFileViewFallback);
    let preserveRestoreRecord = false;
    let rootNeedsReconnect = false;
    let projectTarget = options.projectTarget ? Object.freeze({ boardId: options.projectTarget.boardId, title: options.projectTarget.title }) : null;
    let projectConnection = null;
    let projectReference = FileCardState.fileCardRecord(null, {}, options.record?.project).project || null;
    let ownedRunner = null;
    let followBoardProject = null, boardFollow = Promise.resolve();
    card._fileRecord = cloneJson(options.record || FileCardState.fileCardRecord(null));
    // AGENT-05: the verified project root this card shows, read by the File
    // card Agent badge (display only, never file or run authority).
    Object.defineProperty(card, '_fileAgentScope', { configurable: true, get: () => projectConnection && !rootNeedsReconnect
      ? { projectId: projectConnection.projectId, rootId: projectConnection.rootId, rootPath: projectConnection.displayPath } : null });
    // Non-persisted display path of this card's live connected root (project,
    // run origin or picker), used only as a pre-filter before server resolvePath.
    Object.defineProperty(card, '_fileConnectedRoot', { configurable: true, get: () => {
      if (fileViewDisposed || folderLeft || rootNeedsReconnect) return null;
      const live = view?.connectedRoot?.();
      if (live?.rootId && live?.displayPath) return Object.freeze({ rootId: live.rootId, displayPath: live.displayPath });
      return rootHandle?.rootId && typeof rootHandle?.displayPath === 'string' && (/^\//.test(rootHandle.displayPath) || /^[A-Za-z]:[\\/]/.test(rootHandle.displayPath))
        ? Object.freeze({ rootId: rootHandle.rootId, displayPath: rootHandle.displayPath }) : null;
    } });
    boardProjectHandlers.set(card, boardId => {
      // One follow at a time per card; a later change waits for the earlier one.
      const next = boardFollow.then(() => followBoardProject ? followBoardProject(boardId) : 'skip', () => followBoardProject ? followBoardProject(boardId) : 'skip');
      boardFollow = next.catch(() => {});
      return next;
    });
    recheckWhenSeen(card);
    // change: one watcher event, or null to compare the folders open on screen.
    fileWatchHandlers.set(card, async (change, streamCurrent, openFileOnly = false) => {
      const binding = rootHandle, boundProject = projectConnection, boundTarget = projectTarget,
        boundReference = projectReference, boundView = view, service = fileService, boundRun = watcherRunBinding;
      if (!binding?.rootId || (change && change.payload?.rootId !== binding.rootId) || !boundView) return false;
      const current = () => {
        try {
          if (!streamCurrent() || (boundRun && !boundRun.current()) || watcherRunBinding !== boundRun ||
              !card.isConnected || ['closing', 'closed'].includes(card.dataset.closeState) ||
              view !== boundView || rootHandle !== binding || projectConnection !== boundProject || projectTarget !== boundTarget ||
              projectReference !== boundReference || fileService !== service || rootNeedsReconnect ||
              !boundView.element?.isConnected || boundView.element.inert || boundView.element.getAttribute('aria-busy') === 'true') return false;
          const snapshot = boundView.snapshot();
          return snapshot?.rootId === binding.rootId && snapshot.sourceConnection === 'connected' &&
            (!boundProject || (snapshot.projectId === boundProject.projectId && snapshot.rootId === boundProject.rootId));
        } catch { return false; }
      };
      if (!current()) return false;
      const authorized = async () => {
        if (!current()) return false;
        try {
          if (boundRun) { await boundRun.verify(); return current(); }
          if (!boundProject) return !boundReference && current(); // Explicit ordinary picker root.
          if (!boundTarget?.boardId || !service?.openProject) return false;
          const latest = await service.openProject({ boardId: boundTarget.boardId,
            expectedProjectId: boundProject.projectId, expectedRootId: boundProject.rootId });
          return current() && latest?.source === 'board' && latest.project?.status === 'connected' &&
            latest.project.projectId === boundProject.projectId && latest.project.rootId === boundProject.rootId &&
            latest.project.displayPath === boundProject.displayPath;
        } catch (error) {
          // The Board still holds this folder, but it is not on the disk any more.
          if (['missing', 'identity-changed'].includes(error?.details?.reason) && current()) boundView.noteRootMissing?.(true);
          return false;
        }
      };
      // A live run-origin binding never authorizes implicit Git. After an
      // explicit ordinary-folder selection, use normal File refresh behavior.
      const scope = { isCurrent: current, isAuthorized: authorized, refreshGit: !boundRun };
      if (openFileOnly) return await boundView.recheckOpenFile?.(scope) === true;
      if (!change) return await boundView.recheckFolders(scope) > 0;
      if (!await authorized()) return false;
      return boundView.onFileChanged(change, scope) === true;
    });
    let lastPublishedRecordJson = null, refusedClose = null;
    const publish = (snapshot, publishOptions = null) => {
      if (!folderLeft) showRoot(card, snapshot?.rootId || null, fileService);
      if (snapshot?.fileId) lookAtOpenFile(card);
      if (!card.isConnected || restoring) return;
      // What a refused close said goes once the words it could not write down are written.
      if (refusedClose && snapshot.bufferRevision !== refusedClose.at) { if (notice.textContent === refusedClose.said) notice.hidden = true; refusedClose = null; }
      const prevRecordJson = lastPublishedRecordJson;
      const failedOriginal = preserveRestoreRecord && (!snapshot.fileId || (snapshot.fileId === options.record?.fileId && options.record?.draftId && !snapshot.draftId));
      if (!failedOriginal) {
        card._fileRecord = FileCardState.fileCardRecord(rootHandle, snapshot, projectReference);
        preserveRestoreRecord = false;
      }
      const nextRecordJson = JSON.stringify(card._fileRecord || null);
      lastPublishedRecordJson = nextRecordJson;
      const connectedName = rootHandle?.name || snapshot?.rootName || '';
      const isRootConnected = Boolean(connectedName || snapshot?.rootId);
      // With a file open the card is that file, and its folder stands small behind the name. Three files of one folder are three names.
      // One that cannot be opened now keeps its name until another folder is connected here.
      const sameFolder = !snapshot.rootId || snapshot.rootId === card._fileRecord?.root?.rootId;
      const fileName = snapshot.fileName || (failedOriginal && sameFolder ? card._fileRecord?.name : '') || '';
      if (isRootConnected) growForFolder();
      badge.textContent = failedOriginal ? '복구 확인 필요' : rootNeedsReconnect || snapshot.sourceConnection === 'reconnect-required' ? '보관 사본 · 원본 재연결 필요' : snapshot.dirty ? '작업사본 · 미저장'
        // The title already reads '파일' until a folder is connected; the state must not repeat it.
        : isRootConnected ? (fileName && connectedName) || '파일' : snapshot.fileId ? '파일 열림' : '폴더 연결 전';
      // Said a second time by the '폴더 연결' button in the middle of the card; the look leaves the button (stylesheet).
      badge.toggleAttribute?.('data-egd-said-below', badge.textContent === '폴더 연결 전');
      badge.setAttribute?.('data-egd-dirty', snapshot.dirty ? 'true' : 'false');
      card.setAttribute?.('data-egd-dirty', snapshot.dirty ? 'true' : 'false');
      if (card.dataset) card.dataset.egdDirty = snapshot.dirty ? 'true' : 'false';
      if (runFileOrigin) {
        if (snapshot.rootId === runFileOrigin.rootId && snapshot.fileId === runFileOrigin.fileId && snapshot.sourceConnection !== 'reconnect-required') {
          badge.textContent = snapshot.dirty ? '현재 파일 · 작업사본 미저장' : '현재 파일';
        } else {
          runFileOrigin = null;
          notice.hidden = true; notice.replaceChildren();
        }
      }
      title.textContent = fileName || connectedName || '파일';
      title.title = fileName && connectedName ? `${fileName} · ${connectedName}` : title.textContent;
      title.toggleAttribute?.('data-egd-file', !!fileName);
      badge.toggleAttribute?.('data-egd-folder', !!fileName && badge.textContent === connectedName);
      attachButton.disabled = !snapshot.fileId || !(snapshot.draftId || snapshot.document);
      documentOnCard = !!snapshot.document;
      syncAttachTarget();
      const recordChanged = prevRecordJson === null || nextRecordJson !== prevRecordJson;
      if (!publishOptions?.quietDirty && (!(options.restore || options.quietDirty) || recordChanged)) {
        markAgendaDirty('file-view-state', card);
      }
    };
    const ready = (async () => {
      try {
        const fileModule = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskFileView.sys.mjs');
        const service = { ...fileModule.createEGDeskFileServiceCallbacks({ request: requestLocalFilePacket }) };
        fileService = service;
        if (runFile) {
          // File handles alone can outlive a project detach. Revalidate the
          // pinned origin after each service await before releasing its result
          // to the view. This never registers/reconnects a stored path.
          for (const name of ['listDirectory', 'resolvePath', 'readFile', 'readDraft', 'createDraft']) {
            const read = service[name];
            if (typeof read !== 'function') continue;
            service[name] = async (...args) => {
              if (originOpened) return read(...args);
              const current = () => !openingCancelled && card.isConnected && runFile.current();
              if (!current()) throw new Error('실행 파일 요청이 더 이상 유효하지 않습니다.');
              const value = await read(...args);
              if (!current()) throw new Error('실행 파일 요청이 더 이상 유효하지 않습니다.');
              await runFile.verify();
              if (!current()) throw new Error('실행 파일 요청이 더 이상 유효하지 않습니다.');
              return value;
            };
          }
        }
        const pickers = fileModule.createEGDeskNativeFilePickers({ service, pickDirectory: pickNativeFileDirectory, pickSaveFile: pickNativeFileSaveFile });
        let projectSwitchSeq = 0;
        // A retained draft still needs its old connection for saving. Its
        // concepts stop belonging to the Board as soon as the folder changes.
        let projectSuperseded = false;
        const cardAlive = () => !fileViewDisposed && card.isConnected && !card.dataset?.closeState;
        const rememberProject = (project, target) => {
          projectSuperseded = false;
          projectTarget = Object.freeze({ boardId: target.boardId, title: target.title });
          projectConnection = Object.freeze({ projectId: project.projectId, rootId: project.rootId, displayPath: project.displayPath });
          projectReference = { boardId: target.boardId, projectId: project.projectId };
          rootHandle = { rootId: project.rootId, directoryId: project.directoryId, name: project.title || project.name,
            displayPath: project.displayPath, saveAsAvailable: project.saveAsAvailable };
          rootNeedsReconnect = false; notice.hidden = true;
        };
        const chooseProject = async target => {
          if (!cardAlive()) return null;
          const seq = ++projectSwitchSeq;
          const bound = Object.freeze({ boardId: target.boardId, title: target.title });
          const existing = await service.openProject({ boardId: bound.boardId });
          let project = existing?.project;
          if (!cardAlive() || seq !== projectSwitchSeq) return null;
          if (!project || project.status === 'reconnect-required') project = await pickers.chooseProjectFolder(bound);
          if (!project || !cardAlive() || seq !== projectSwitchSeq) return null;
          if (project.status !== 'connected') throw new Error('프로젝트 폴더 연결을 확인하지 못했습니다.');
          const current = view.snapshot();
          if (current.projectId === project.projectId && current.rootId === project.rootId) {
            rememberProject(project, bound);
            view.setProjectScripts(project.scripts);
            return null; // Keep the selected file, caret and unsaved working copy.
          }
          if (current.dirty || current.originalDirty) {
            const next = spawnFileCard({ openMode: 'new', project, projectTarget: bound });
            if (!await next._fileReady) throw new Error('새 파일 카드에서 프로젝트를 열지 못했습니다. 기존 작업사본은 유지했습니다.');
            return null; // Never overwrite another project's dirty Card.
          }
          rememberProject(project, bound);
          return project;
        };
        // CODE-02 (D-X3): the Board's folder changed (picked again, replaced or
        // detached). A card opened on that Board's project follows it: clean
        // cards open the new folder; a card with unsaved work keeps its folder
        // and offers a separate card (never overwrite another project's draft,
        // same rule as chooseProject). Detach leaves the files shown but stops
        // treating them as the Board's project until a folder is picked again.
        const followNotice = (text, action = null) => {
          notice.replaceChildren(el('p', {}, text), ...(action ? [action] : []));
          notice.hidden = false;
        };
        followBoardProject = async boardId => {
          const boundTarget = projectTarget, boundProject = projectConnection, boundView = view;
          if (!boundTarget || boundTarget.boardId !== boardId || watcherRunBinding || restoring || !boundView
              || !card.isConnected || card.dataset.closeState) return 'skip';
          const unchanged = () => card.isConnected && !card.dataset.closeState && view === boundView
            && projectTarget === boundTarget && projectConnection === boundProject;
          let latest;
          try { latest = await service.openProject({ boardId }); } catch { return unchanged() ? 'unavailable' : 'stale'; }
          if (!unchanged()) return 'stale';
          const next = latest?.source === 'board' ? latest.project : null;
          const validNext = next?.status === 'connected' && ['projectId', 'rootId', 'directoryId'].every(key => validProjectId(next[key]));
          if (validNext && boundProject && next.projectId === boundProject.projectId && next.rootId === boundProject.rootId) {
            if (next.displayPath !== boundProject.displayPath || rootNeedsReconnect || projectSuperseded) {
              rememberProject(next, boundTarget);
              boundView.refreshProjectTarget?.();
              publish(boundView.snapshot());
            }
            return 'same';
          }
          const label = boundTarget.title ? `Board ‘${boundTarget.title}’` : 'Board';
          if (!validNext) {
            if (!boundProject) return 'same';
            // Keep the Board link so a folder picked later is followed again.
            projectConnection = null; projectReference = null; rootNeedsReconnect = true;
            boundView.refreshProjectTarget?.();
            followNotice(next?.status === 'reconnect-required'
              ? `${label}의 프로젝트 폴더를 다시 선택해야 합니다. 이 카드는 이전 폴더 내용을 보여 주지만 보드 프로젝트로 쓰지 않습니다.`
              : `${label}의 프로젝트 폴더 연결이 해제되었습니다. 이 카드는 이전 폴더 내용을 보여 주지만 보드 프로젝트로 쓰지 않습니다.`);
            publish(boundView.snapshot());
            return 'detached';
          }
          projectSuperseded = true;
          boundView.refreshProjectTarget?.();
          const current = boundView.snapshot();
          if (current.dirty || current.originalDirty) {
            const name = next.title || next.name || '새 폴더';
            let followButtonBusy = false;
            const open = el('button', { type: 'button', class: 'egd-file-card-follow-open', data: { testid: 'file-card-follow-open' }, onclick: async event => {
              event.stopPropagation();
              if (followButtonBusy || !cardAlive()) return;
              followButtonBusy = true;
              try {
                const verified = (await service.openProject({ boardId }).catch(() => null))?.project;
                if (!cardAlive()) return;
                if (verified?.status !== 'connected' || verified.projectId !== next.projectId || verified.rootId !== next.rootId) {
                  followNotice(`${label}의 프로젝트 폴더가 다시 바뀌었습니다. 보드 메뉴에서 확인하세요.`); return;
                }
                const other = spawnFileCard({ openMode: 'new', project: verified, projectTarget: boundTarget });
                if (await other._fileReady && cardAlive()) notice.hidden = true;
              } finally { followButtonBusy = false; }
            } }, '새 File 카드에서 열기');
            followNotice(`${label}의 프로젝트 폴더가 ‘${name}’(으)로 바뀌었습니다. 저장하지 않은 작업사본이 있어 이 카드는 이전 폴더를 유지합니다.`, open);
            return 'kept-dirty';
          }
          const opened = await boundView.openProject(next);
          if (!unchanged() || !cardAlive()) return 'stale';
          if (opened) {
            projectSwitchSeq += 1;
            rememberProject(next, boundTarget);
            boundView.refreshProjectTarget?.();
            followNotice(`${label}의 프로젝트 폴더가 바뀌어 ‘${next.title || next.name || '프로젝트'}’을(를) 열었습니다.`);
          }
          publish(boundView.snapshot());
          return opened ? 'followed' : 'unavailable';
        };
        const terminalApiFor = async terminalCard => {
          const started = Date.now();
          while (cardAlive() && view.element.isConnected && terminalCard?.isConnected && Date.now() - started < 15000) {
            const api = terminalCard._termBrowser?.contentWindow?.terminalAPI;
            if (typeof api?.runScript === 'function' && api.isConnected?.()) return api;
            await new Promise(resolve => window.setTimeout(resolve, 50));
          }
          throw Object.assign(new Error('터미널 준비를 확인하지 못했습니다. 명령은 다시 보내지 않습니다.'), { code: 'TERMINAL_NOT_READY' });
        };
        const runCheck = async ({ projectId, rootId, script }) => {
          if (!cardAlive() || !projectTarget?.boardId || !projectConnection || projectConnection.projectId !== projectId || projectConnection.rootId !== rootId || !script?.id) {
            throw Object.assign(new Error('검사할 보드 프로젝트와 저장된 명령을 먼저 선택하세요.'), { code: 'TERMINAL_RUN_REQUEST' });
          }
          // These are the Card's attached Board and root, not the currently
          // selected Board, and not a caller-supplied execution path.
          const target = { ...projectTarget }, connection = { ...projectConnection };
          const verified = (await service.openProject({ boardId: target.boardId }))?.project;
          if (!cardAlive() || verified?.status !== 'connected' || verified.projectId !== projectId || verified.rootId !== rootId
              || verified.displayPath !== connection.displayPath
              || !verified.scripts?.some(saved => saved.id === script.id && saved.name === script.name && saved.command === script.command)) {
            throw Object.assign(new Error('프로젝트 연결 또는 저장된 명령이 바뀌었습니다. 다시 확인한 뒤 검사를 누르세요.'), { code: 'TERMINAL_PROJECT_CHANGED' });
          }
          const reusable = ownedRunner?.idle && ownedRunner.card.isConnected && ownedRunner.projectId === projectId && ownedRunner.rootId === rootId
            && ownedRunner.api.isConnected?.() && ownedRunner.api.ptyId === ownedRunner.sessionId
            && Number.isInteger(ownedRunner.inputRevision) && ownedRunner.api.inputRevision?.() === ownedRunner.inputRevision;
          const terminalCard = reusable ? ownedRunner.card : spawnTerminalCard({ activate: false, reveal: false, projectId, rootId });
          const api = reusable ? ownedRunner.api : await terminalApiFor(terminalCard);
          if (!cardAlive()) {
            throw Object.assign(new Error('터미널 준비를 확인하지 못했습니다. 명령은 다시 보내지 않습니다.'), { code: 'TERMINAL_NOT_READY' });
          }
          const runner = { card: terminalCard, api, projectId, rootId, sessionId: api.ptyId, inputRevision: api.inputRevision?.(), idle: false };
          ownedRunner = runner;
          const running = api.runScript({ boardId: target.boardId, projectId, rootId, script: { ...script } });
          if (typeof state.longWait?.watch === 'function') { state.longWait.watch(card, script.command, running); state.longWait.watch(terminalCard, script.command, running); } // flag EGDESK_LONG_WAIT_LINE (default off)
          const result = await running;
          runner.idle = ['completed', 'failed'].includes(result?.status) && Number.isInteger(result.exitCode)
            && result.projectId === projectId && result.rootId === rootId && result.sessionId === runner.sessionId
            && api.isConnected?.() && api.ptyId === runner.sessionId && api.inputRevision?.() === runner.inputRevision;
          return result;
        };
        view = fileModule.createEGDeskFileView({ document, service,
          chooseRoot: async () => {
            const seq = ++projectSwitchSeq;
            const selected = await pickers.chooseRoot();
            if (!selected || !cardAlive() || seq !== projectSwitchSeq) return null;
            watcherRunBinding = null; rootHandle = selected; projectTarget = null; projectConnection = null; projectReference = null; rootNeedsReconnect = false; notice.hidden = true;
            return selected;
          },
          getProjectTarget: runFile ? undefined : getProjectTarget,
          canLookupConcepts: () => ontologyRecordLinks?.humanMapOn?.() === true &&
            ontologyRecordLinks?.codeLinksOn?.() === true && !watcherRunBinding && !rootNeedsReconnect && !projectSuperseded &&
            !!projectTarget?.boardId && projectTarget.boardId === getProjectTarget?.()?.boardId,
          lookupConcepts: !runFile && typeof fileConcepts === 'function' ? (file, stillOpen) => {
            const target = getProjectTarget?.(), bound = projectTarget, connection = projectConnection;
            const current = () => stillOpen() && cardAlive() && !rootNeedsReconnect && !watcherRunBinding && !projectSuperseded &&
              !!target?.boardId && bound?.boardId === target.boardId && projectTarget === bound &&
              projectConnection === connection && connection?.projectId === file.projectId &&
              connection.rootId === file.rootId && sameProjectSelection(getProjectTarget?.(), target);
            return current() ? fileConcepts({ ...file, boardId: target.boardId }, current) : null;
          } : undefined,
          hasOpenBoard: () => document.documentElement?.dataset?.egdOpenBoards !== '0',
          chooseProject: !runFile && typeof getProjectTarget === 'function' ? chooseProject : undefined,
          chooseSaveAs: options => pickers.chooseSaveAs(options),
          runCheck: typeof spawnTerminalCard === 'function' ? runCheck : undefined,
          onLongWait: typeof state.longWait?.watch === 'function' ? (promise, row) => state.longWait.watch(card, String(row?.textContent || '').trim(), promise) : undefined, // flag EGDESK_LONG_WAIT_LINE (default off): the same promise comes back
          projectChecksOnly: true,
          onState: publish,
          onFolderShown: () => { void recheckCardFolders(card); },
          onFileOpened: asked => { clearFileOpenNotice?.(asked); },
          // The button over a document: straight into the conversation, as when the card is let go on it.
          onAttachDocument: () => {
            if (!chatInputSourceForView(card)) documentNotNow();
            else if (typeof state.cardDragToChat?.attachHere === 'function') state.cardDragToChat.attachHere(card);
            else openAttachPanel();
          },
          fileAsked: () => fileOpenAsked?.(),
          // CODE-04: CodeMirror needs this window's globals, so it loads here (global: 'current').
          loadCodeEditor: () => ChromeUtils.importESModule('chrome://userchrome/content/vendor/codemirror/codemirror.bundle.mjs', { global: 'current' }),
        });
        card._fileView = view;
        view.element.inert = !!options.record || !!runFile;
        view.element.setAttribute('aria-busy', String(!!options.record || !!runFile));
        mount.appendChild(view.element);
        view.element.dataset.testid = 'file-view';
        for (const [selector, testid] of Object.entries({
          '.egdesk-file-connect': 'file-connect-root', '.egdesk-file-tree': 'file-tree', '.egdesk-file-search-input': 'file-search',
          '.egdesk-file-project-connect': 'file-project-connect', '.egdesk-file-script-settings-button': 'file-script-settings',
          '.egdesk-file-project-check': 'file-project-check', '.egdesk-file-check-result': 'file-check-result',
          '.egdesk-file-editor': 'file-editor', '.egdesk-file-code-editor': 'file-code-editor', '.egdesk-file-review-button': 'file-review',
          '.egdesk-file-save-button': 'file-save-copy', '.egdesk-file-save-as-button': 'file-save-as', '.egdesk-file-reconnect-button': 'file-reconnect-source',
        })) view.element.querySelector(selector)?.setAttribute('data-testid', testid);
        if (runFile) {
          const { origin, location, target, asked } = runFile;
          const scope = Object.freeze({ rootId: origin.rootId, signal: runFile.signal,
            isCurrent: () => !openingCancelled && card.isConnected && view.element.isConnected && runFile.current() });
          rootHandle = { rootId: origin.rootId, directoryId: origin.directoryId, displayPath: origin.displayPath,
            name: origin.displayPath.split(/[\\/]/).filter(Boolean).at(-1) || '실행 폴더' };
          if (!scope.isCurrent() || !await view.openRoot(rootHandle, { project: null, scope }) || !scope.isCurrent() || view.snapshot().rootId !== origin.rootId) {
            throw new Error('실행 파일을 여는 동안 연결이 바뀌었습니다.');
          }
          let openedPath = location.path;
          let openedAsRootOnly = location.rootOnly === true;
          if (!openedAsRootOnly) {
            if (Array.isArray(location.candidatePaths) && location.candidatePaths.length > 0) {
              let anyOpened = false;
              for (const candidatePath of location.candidatePaths) {
                if (!scope.isCurrent()) throw new Error('실행 파일을 여는 동안 연결이 바뀌었습니다.');
                let openedCandidate = false;
                try {
                  openedCandidate = await view.openAt({ path: candidatePath, line: location.line, column: location.column }, { scope, asked }) === true;
                } catch {
                  openedCandidate = false;
                }
                if (openedCandidate) {
                  openedPath = candidatePath;
                  anyOpened = true;
                  break;
                }
              }
              if (!anyOpened) {
                if (location.fallbackRootOnly === true) {
                  openedAsRootOnly = true;
                  openedPath = null;
                } else {
                  throw new Error('실행 파일을 여는 동안 연결이 바뀌었습니다.');
                }
              }
            } else {
              const alignedRunPath = location.given === true && location.path
                ? (pathInsideProjectRoot(location.path, origin.displayPath, { align: true }) || location.path)
                : location.path;
              if (!await view.openAt(location.given === true ? { path: alignedRunPath } : location, { scope, asked })) {
                throw new Error('실행 파일을 여는 동안 연결이 바뀌었습니다.');
              }
            }
          }
          if (!scope.isCurrent() || view.snapshot().rootId !== origin.rootId) {
            throw new Error('실행 파일을 여는 동안 연결이 바뀌었습니다.');
          }
          runFileOrigin = openedAsRootOnly ? null : Object.freeze({ rootId: origin.rootId, fileId: view.snapshot().fileId });
          if (location.given === true) notice.replaceChildren(el('p', {}, '현재 파일 · 답할 때의 내용과 다를 수 있습니다.'), el('p', {}, `경로 · ${openedPath}`));
          else notice.replaceChildren(
            el('p', {}, openedAsRootOnly ? '실행 폴더 · 이전 실행의 변경을 검토하려고 열었습니다. 삭제한 파일은 여기서 되살리지 않습니다.'
              : '현재 파일 · 이전 실행의 출력에서 열었습니다. 당시 내용과 다를 수 있습니다.'),
            el('p', {}, openedAsRootOnly ? `폴더 · ${origin.displayPath}` : `경로 · ${openedPath}`),
            el('details', {},
              el('summary', {}, '출처 상세'),
              el('p', {}, `이전 실행 · ${target.runId}`),
              el('p', {}, `원래 대화 · ${target.conversationId} · 명령 항목 · ${target.itemId}`),
              ...(openedAsRootOnly ? [] : [el('p', {}, `당시 행 참조 · ${location.line}행${location.column ? ` ${location.column}열` : ''}. 현재 파일의 행·열과 일치하지 않을 수 있습니다.`)])));
          notice.style.overflowWrap = 'anywhere';
          notice.hidden = false;
          originOpened = true; card._fileOpenStatus = 'opened';
        }
        if (options.project && projectTarget) {
          rememberProject(options.project, projectTarget);
          await view.openProject(options.project);
        }
        if (options.record) {
          const result = await FileCardState.restoreFileCard(view, options.record);
          preserveRestoreRecord = !result.draftRestored && !result.fileRestored && !!(options.record.fileId || options.record.draftId);
          rootNeedsReconnect = result.errors.some(error => error.scope === 'root');
          if (result.errors.length) {
            notice.hidden = false;
            const restoreDetails = result.errors
              .map(error => formatErrorText(typeof error === 'string' ? error : error?.message))
              .filter(Boolean);
            // The helper's own English says the same thing again to nobody here; it stays under the pointer for whoever has to look into it.
            const readable = restoreDetails.filter(text => /[가-힣]/.test(text)).join(' ');
            const said = result.draftRestored
              ? "보관된 작업사본을 열었습니다. 폴더 연결은 이어지지 않았습니다. '원본 다시 연결'을 눌러 그 폴더와 파일을 다시 골라 주세요."
              : readable
                ? `이전 연결을 확인하지 못했습니다. 폴더를 다시 연결해 주세요. ${readable}`
                : '이전 연결을 확인하지 못했습니다. 폴더를 다시 연결해 주세요.';
            notice.replaceChildren(el('span', { title: restoreDetails.join(' ') || null }, said));
          }
          if (projectReference) {
            try {
              const project = (await service.openProject({ boardId: projectReference.boardId }))?.project;
              const restored = view.snapshot();
              const restoredDraft = restored.draftId ? await service.readDraft({ draftId: restored.draftId }) : null;
              if (project?.status !== 'connected' || project.projectId !== projectReference.projectId) {
                throw new Error('저장된 보드의 프로젝트 연결이 이전 파일 카드와 다릅니다.');
              }
              const contentBound = result.rootRestored && project.rootId === options.record.root?.rootId && restored.rootId === project.rootId
                && (!options.record.draftId || result.draftRestored)
                && (!restored.fileId || (restoredDraft?.rootId === project.rootId && restoredDraft.fileId === restored.fileId));
              const target = { boardId: projectReference.boardId, title: project.title };
              const hasManagedDraft = Boolean(options.record.draftId || restored.draftId || restored.dirty);
              // This card takes the project's new root itself; a second card for
              // it would add one more at every restart. What was typed stays in
              // its copy, which this card opens again or leads to. Only text
              // being typed this very moment stays where it is.
              const sameCard = !!restoredDraft && !view.hasInput();
              if (!contentBound && hasManagedDraft && !sameCard) {
                // A helper restart can issue a new opaque root for the same
                // verified project. Open that project separately; never relabel
                // or reconnect an old managed draft by trusting a saved path.
                const existingProjectCard = Array.from(document.querySelectorAll?.('.egd-file-card') || []).find(other => {
                  if (!other || other === card || !other.isConnected || other.dataset?.closeState) return false;
                  const snap = other._fileView?.snapshot?.();
                  return snap?.projectId === project.projectId && snap?.rootId === project.rootId;
                });
                if (!existingProjectCard && cardAlive()) {
                  let recoveryPlacement = null;
                  const cx = Number.parseFloat(card.style?.left);
                  const cy = Number.parseFloat(card.style?.top);
                  const cw = Number.parseFloat(card.style?.width);
                  const ch = Number.parseFloat(card.style?.height);
                  if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cw) && Number.isFinite(ch) && cw > 0 && ch > 0) {
                    const rw = Math.max(320, Math.min(440, Math.round(cw)));
                    const rh = Math.max(220, Math.min(340, Math.round(ch)));
                    const gap = 48;
                    const occupied = [];
                    for (const node of Array.from(document.querySelectorAll?.('.egd-canvas-card, [data-testid="spatial-brief-frame"]') || [])) {
                      if (!node || !node.isConnected || node.hidden) continue;
                      const nx = Number.parseFloat(node.style?.left);
                      const ny = Number.parseFloat(node.style?.top);
                      const nw = Math.max(Number.parseFloat(node.style?.width) || 0, Number(node.offsetWidth) || 0);
                      const nh = Math.max(Number.parseFloat(node.style?.height) || 0, Number(node.offsetHeight) || 0);
                      if (Number.isFinite(nx) && Number.isFinite(ny) && nw > 0 && nh > 0) {
                        occupied.push({ x: nx, y: ny - 36, width: nw, height: nh + 36 });
                      }
                    }
                    const overlapsAny = (r) => occupied.some(o => (
                      r.x < o.x + o.width + 12 && r.x + r.width + 12 > o.x
                      && (r.y - 36) < o.y + o.height + 12 && r.y + r.height + 12 > o.y
                    ));
                    const maxBottom = occupied.reduce((m, o) => Math.max(m, o.y + o.height), cy + ch);
                    const cands = [
                      { x: cx, y: cy + ch + gap, width: rw, height: rh },
                      { x: Math.max(40, cx - rw - 30), y: cy + ch + gap, width: rw, height: rh },
                      { x: cx + cw + gap, y: cy, width: rw, height: rh },
                      { x: cx, y: Math.round(maxBottom + gap), width: rw, height: rh },
                      { x: Math.max(40, cx - rw - gap), y: cy, width: rw, height: rh },
                    ];
                    recoveryPlacement = cands.find(c => !overlapsAny(c)) || cands[3];
                  }
                  const next = spawnFileCard({ restore: true, quietDirty: true, project, projectTarget: target, ...(recoveryPlacement ? { placement: recoveryPlacement } : {}) });
                  if (next?.dataset) next.dataset.egdRecoveryReopened = 'true';
                  if (!await next._fileReady) throw new Error('검증된 프로젝트를 다시 열지 못했습니다.');
                }
                projectReference = null; projectTarget = null; projectConnection = null;
                // The previous content record remains recoverable, but only the
                // new project Card owns automatic project hydration next time.
                if (card._fileRecord) delete card._fileRecord.project;
                rootNeedsReconnect = true;
                notice.hidden = false;
                notice.textContent = '프로젝트 폴더 연결이 갱신되어 새 파일 카드에서 열었습니다. 이 카드에는 이전 파일 연결 정보와 복원 가능한 작업사본을 유지했습니다. 원본 재연결을 확인하세요.';
              } else {
                if (contentBound) await view.openProject(project, { preserveDraft: true });
                // A copy of another root is shown, never taken for the project's.
                else await view.resumeProject(project, restoredDraft, { fromProject: options.record.projectCopy === true || (!!restoredDraft && restoredDraft.rootId === options.record.root?.rootId) });
                rememberProject(project, target);
              }
            } catch (error) {
              rootNeedsReconnect = true;
              notice.hidden = false;
              const detail = formatErrorText(error);
              notice.textContent = detail
                ? `프로젝트 연결 확인 필요 · ${detail} 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.`
                : '프로젝트 연결 확인 필요 · 이전 파일과 작업사본은 유지했습니다. 보드 프로젝트 연결에서 다시 확인하세요.';
            }
          }
          // CODE-04: CodeMirror's scroller when it replaced the textarea.
          const scroller = view.element.querySelector('.egdesk-file-editor-label:not([hidden]) .cm-scroller, .egdesk-file-editor-label:not([hidden]) .egdesk-file-editor:not([hidden]), .egdesk-file-viewer:not([hidden])');
          if (scroller) scroller.scrollTop = options.record.scrollTop || 0;
          card.dataset.restored = 'true';
        }
        restoring = false;
        if (fileViewDisposed) {
          if (view) {
            try {
              if (typeof view.destroySync === 'function') view.destroySync();
              else await view.close?.().catch?.(() => {});
            } catch {}
          }
          return false;
        }
        publish(view.snapshot(), { quietDirty: !!options.restore || !!options.quietDirty });
        return true;
      } catch (error) {
        restoring = false;
        if (runFile) {
          card._fileOpenStatus = openingCancelled || !card.isConnected || !runFile.current() ? 'stale' : 'unavailable';
          // An unfinished origin Card must not retain a usable tree after its
          // source epoch is lost. Only this newly created Card is disposed.
          await view?.close().catch(() => {});
        }
        notice.hidden = false;
        const initDetail = formatErrorText(error);
        notice.textContent = runFile
          ? runFile.location.given === true ? '현재 파일을 열지 못했습니다. 경로와 접근 권한을 확인해 주세요.' : '현재 파일을 열지 못했습니다. 원래 출력은 유지됩니다. 실행의 현재 연결을 확인한 뒤 다시 선택하세요.'
          : initDetail ? `파일 화면을 준비하지 못했습니다: ${initDetail}` : '파일 화면을 준비하지 못했습니다.';
        badge.textContent = '연결 확인 필요';
        return false;
      } finally { if (view) { view.element.inert = !!runFile && !originOpened; view.element.setAttribute('aria-busy', 'false'); } }
    })();
    const stays = message => { notice.hidden = false; notice.textContent = message; refusedClose = { said: message, at: view?.snapshot?.().bufferRevision }; };
    const closeGate = FileCardState.createFileCloseGate({
      dispose: async () => {
        await ready;
        if (view && await view.close() === false) return false;
        fileViewDisposed = true; disconnectNarrowObserver(); leaveFolder();
        return true;
      },
      onState: status => {
        if (runFile && status.status === 'closing') openingCancelled = true;
        // Refused, the card stays on the Desk like any other: links, an Agent and a press on its file go on finding it.
        if (status.status === 'blocked') { delete card.dataset.closeState; stays(status.message); return; }
        card.dataset.closeState = status.status;
        if (status.status !== 'closed') { notice.hidden = false; notice.textContent = status.message; }
      },
    });
    card._beforeClose = () => closeGate.requestClose();
    // Asked before a whole Board or Desk goes away. Its words are written down, and it goes on being used until all of them can close.
    card._mayClose = async () => { await ready; if (await view?.writeDown?.() !== false) return true; stays(FileCardState.FILE_CARD_STAYS); return false; };
    card._fileReady = ready;
    return card;
  }

  // CODE-06: a file:line that a command the person typed in a Terminal printed
  // → the selected Board's project File (opened or reused through the IDE
  // path) at that line, or a file alone when nobody asked for a line. Only a file inside the connected project folder
  // opens; anything else is reported, never resolved elsewhere.
  async function openBoardProjectFileAt(location, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const expectedProject = opts.expectedProject;
    const allowPicker = !expectedProject && opts.allowPicker !== false;
    const quiet = opts.quiet === true;
    const opener = opts.opener || null;
    const asked = opts.asked ?? fileOpenAsked?.();
    const focus = opts.focus !== false; // false: the keys stay where the person has them
    const line = Number.isSafeInteger(location?.line) && location.line > 0 ? location.line : null;
    const validLocPath = (value, { disallowTraversal = false } = {}) => typeof value === 'string' && !!value
      && value.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(value)
      && (!disallowTraversal || !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value));
    const printed = validLocPath(location?.path) ? location.path : null;
    const relativePath = validLocPath(location?.relativePath, { disallowTraversal: true }) ? location.relativePath : null;
    // No line: the file as it opens. A line that is no line is still refused.
    if ((location?.line != null && !line) || !(printed || relativePath)) return { status: 'unavailable' };
    if (expectedProject && (!relativePath || printed)) return { status: 'unavailable' };
    const opened = await openBoardProjectFile({ allowPicker, quiet, expectedProject, ...(!allowPicker && printed && !relativePath ? { containsPath: printed } : {}) });
    if (opened?.status !== 'opened') return opened || { status: 'unavailable' };
    const card = document.getElementById(opened.cardId);
    const view = card?._fileView;
    if (!card?.isConnected || card.dataset.closeState || typeof view?.openAt !== 'function') return { status: 'unavailable' };
    if (allowPicker && opened.reused) focusCanvasCard(card);
    const rawLabel = typeof location?.label === 'string' && location.label ? location.label : (relativePath || printed);
    const cleanLabel = formatErrorText(rawLabel).slice(0, 240);
    const label = cleanLabel || '파일';
    try {
      const rootPath = card._fileConnectedRoot?.displayPath || card._fileAgentScope?.rootPath || null;
      const alignedPrinted = printed && !relativePath && rootPath ? (pathInsideProjectRoot(printed, rootPath, { align: true }) || printed) : printed;
      const shown = await view.openAt({ path: alignedPrinted || relativePath, relativePath, line }, { asked, focus });
      if (shown && !allowPicker) {
        if (card._deskWindowShell?.isCollapsed?.()) card._deskWindowShell.setCollapsed(false);
        if (!state.transitionFocusForTargetCard?.(card, { keepWriting: !focus })) {
          focusCanvasCard(card, { keepWriting: !focus });
          revealOpenCanvasCard?.(card, opener ? { opener, kind: 'file' } : {});
        }
      }
      if (!shown && !quiet) boardNotice(`연결된 프로젝트 폴더에서 찾지 못했습니다 · ${label}`);
      return { status: shown ? 'opened' : 'not-found', cardId: card.id };
    } catch (error) {
      const detail = formatErrorText(error);
      if (!quiet) boardNotice(detail ? `파일을 열지 못했습니다 · ${label} · ${detail}` : `파일을 열지 못했습니다 · ${label}`);
      return { status: 'unavailable', cardId: card.id, code: error?.code || null, detail: detail || null };
    }
  }

  return { spawnFileCard, openVerifiedRunFile, openVerifiedRunReview, openBoardProjectFile, openBoardProjectFileAt, onWorkflowEvent, onBoardProjectChanged };
}
