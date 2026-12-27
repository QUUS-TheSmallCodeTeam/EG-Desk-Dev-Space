'use strict';
(async () => {
  const { createTerminalCloseController, createTerminalWriteQueue, createTerminalKeyEventGuard, createTerminalCompositionGate, createTerminalScriptRun, terminalExitEvidence, terminalResponsePacket } = await import('chrome://userchrome/content/EGDeskTerminalState.sys.mjs');
  const HELPER_PORT = 39218;
  // the card passes pref egdesk.bridge.port as ?bridgePort= (1024-65535) only when set; absent or invalid keeps HELPER_PORT
  const bridgePortParam = Number(new URLSearchParams(window.location.search).get('bridgePort'));
  const HELPER_ORIGIN = `http://127.0.0.1:${Number.isInteger(bridgePortParam) && bridgePortParam >= 1024 && bridgePortParam <= 65535 ? bridgePortParam : HELPER_PORT}`;
  const statusEl = document.getElementById('status-overlay');
  const containerEl = document.getElementById('terminal-container');
  const shellSelect = document.getElementById('terminal-shell-select');
  const shellButton = document.getElementById('terminal-shell-start');
  const shellLabel = document.getElementById('terminal-shell-label');
  const operationStatus = document.getElementById('terminal-operation-status');

  // This key belongs to this document, not the reusable iframe WindowProxy.
  const hostEventKey = window.crypto.randomUUID();
  function canPostToTerminalHost() {
    try {
      const parentWin = window.parent;
      if (!parentWin || parentWin === window || typeof parentWin.postMessage !== 'function') return false;
      const loc = parentWin.location;
      if (loc && typeof loc === 'object') {
        const proto = typeof loc.protocol === 'string' ? loc.protocol : '';
        const href = typeof loc.href === 'string' ? loc.href : '';
        if (proto && proto !== 'chrome:') return false;
        if (href && !href.startsWith('chrome://')) return false;
      }
      return true;
    } catch { return false; }
  }
  function notifyTerminalHost(message) {
    try {
      if (!canPostToTerminalHost()) return false;
      window.parent.postMessage({ ...message, hostEventKey }, '*');
      return true;
    } catch { return false; }
  }

  // ---- Host colours (A23) ----
  // The page cannot inherit the Desk stylesheet, so it reads the Terminal
  // window's own tokens from the frame element that hosts it. Opened alone, the
  // page keeps the fallbacks declared in terminal.html.
  const TERMINAL_TOKENS = ['bg', 'ink', 'muted', 'line', 'control', 'control-line'];
  const hostTokens = (() => {
    const found = {};
    try {
      const frame = window.frameElement;
      const hostStyle = frame ? window.parent.getComputedStyle(frame) : null;
      for (const name of TERMINAL_TOKENS) {
        const value = hostStyle?.getPropertyValue('--egd-terminal-' + name).trim();
        if (!value) continue;
        found[name] = value;
        document.documentElement.style.setProperty('--egd-terminal-' + name, value);
      }
    } catch {}
    return found;
  })();

  // ---- Virtual look (design v4) ----
  // Only while the host root carries egd-design-virtual: this page mirrors the class on its own root (terminal.html keys
  // its pill shapes on it) and takes the three opaque shell-row values the host Terminal window prepared
  // (--egdv-a2-frame-*) as line / control / control-line. Without the class nothing is written, so the page is exactly
  // what it was. The host can gain or lose the class after this page loaded (pref change, bridge capability reported
  // late), so the host root's class is watched; turning the look off puts the host's own three values back.
  const DESIGN_VIRTUAL_CLASS = 'egd-design-virtual';
  const DESIGN_VIRTUAL_FRAME_TOKENS = [['frame-line', 'line'], ['frame-control', 'control'], ['frame-control-line', 'control-line']];
  let designVirtualApplied = false;
  // EGD-DESIGN-V9-TERM-BEGIN canonical look only (critique n #12): the middle line of a window with no session is one short
  // sentence. Look off: the earlier sentence, written exactly as before. New words live here only (awaiting approval).
  const TERMINAL_IDLE_HINT = '유지 중인 터미널에 다시 연결하거나 새 터미널을 열 수 있습니다.';
  const DESIGN_V9_TERM_WORDS = Object.freeze({ idleHint: '새 터미널을 열 수 있습니다.' });
  const idleHintText = () => designVirtualApplied ? DESIGN_V9_TERM_WORDS.idleHint : TERMINAL_IDLE_HINT;
  // The look can change after the page loaded: only the idle sentence is swapped, any other status text is left alone.
  function syncIdleHint() {
    try {
      const node = document.getElementById('status-overlay');
      if (node && (node.textContent === TERMINAL_IDLE_HINT || node.textContent === DESIGN_V9_TERM_WORDS.idleHint)
          && node.textContent !== idleHintText()) node.textContent = idleHintText();
      // Look on: the button above already says it, so the sentence stands down until there is something else to say.
      if (node && node.textContent === idleHintText()) node.classList?.toggle('hidden', designVirtualApplied);
    } catch {}
  }
  // EGD-DESIGN-V9-TERM-END
  function syncDesignVirtual() {
    try {
      const frame = window.frameElement;
      const hostRoot = frame?.ownerDocument?.documentElement || null;
      const on = hostRoot?.classList?.contains(DESIGN_VIRTUAL_CLASS) === true;
      if (on === designVirtualApplied) return hostRoot;
      const root = document.documentElement;
      const hostStyle = on ? window.parent.getComputedStyle(frame) : null;
      for (const [from, to] of DESIGN_VIRTUAL_FRAME_TOKENS) {
        const value = on ? hostStyle.getPropertyValue('--egdv-a2-' + from).trim() : '';
        if (value) root.style.setProperty('--egd-terminal-' + to, value);
        else if (hostTokens[to]) root.style.setProperty('--egd-terminal-' + to, hostTokens[to]);
        else root.style.removeProperty('--egd-terminal-' + to);
      }
      root.classList.toggle(DESIGN_VIRTUAL_CLASS, on);
      designVirtualApplied = on;
      syncIdleHint(); // EGD-DESIGN-V9-TERM
      return hostRoot;
    } catch { return null; }
  }
  const designVirtualHostRoot = syncDesignVirtual();
  let designVirtualObserver = null;
  try {
    if (designVirtualHostRoot && typeof window.MutationObserver === 'function') {
      designVirtualObserver = new window.MutationObserver(() => { syncDesignVirtual(); });
      designVirtualObserver.observe(designVirtualHostRoot, { attributes: true, attributeFilter: ['class'] });
      window.addEventListener('pagehide', () => {
        try { designVirtualObserver?.disconnect(); } catch {}
        designVirtualObserver = null;
      }, { once: true });
    }
  } catch {}

  // ---- xterm.js setup ----
  const parseSafeHttpUri = (uri) => {
    if (typeof uri !== 'string') return null;
    const trimmed = uri.trim();
    if (!trimmed || trimmed.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
          || !parsed.hostname || parsed.username || parsed.password) return null;
      return parsed.href;
    } catch { return null; }
  };
  const handleTerminalLink = (event, uri) => {
    const safeHref = parseSafeHttpUri(uri);
    if (!safeHref) return undefined;
    if (shellCatalog?.openUrl === true) {
      try { event?.preventDefault?.(); notifyTerminalHost({ type: 'terminal-open-url', sessionId: ptyId, urls: [safeHref] }); } catch {}
      return undefined;
    }
    try { window.open?.(safeHref, '_blank', 'noopener,noreferrer'); } catch {}
    return undefined;
  };
  // Before a session is up nothing can be typed, so no cursor is drawn until then.
  const terminalTheme = {
    background: hostTokens.bg || '#262925',
    foreground: hostTokens.ink || '#EDECE7',
    cursor: '#f8f8f2',
    selectionBackground: 'rgba(248,248,242,0.2)',
    black: '#21222c',
    red: '#ff5555',
    green: '#50fa7b',
    yellow: '#f1fa8c',
    blue: '#bd93f9',
    magenta: '#ff79c6',
    cyan: '#8be9fd',
    white: '#f8f8f2',
    brightBlack: '#6272a4',
    brightRed: '#ff6e6e',
    brightGreen: '#69ff94',
    brightYellow: '#ffffa5',
    brightBlue: '#d6acff',
    brightMagenta: '#ff92df',
    brightCyan: '#a4ffff',
    brightWhite: '#ffffff',
  };
  const term = new Terminal({
    cursorBlink: true,
    disableStdin: true,
    cursorStyle: 'bar',
    fontSize: 13,
    fontFamily: '"JetBrains Mono", "Fira Code", "SF Mono", Menlo, Monaco, "Courier New", monospace',
    theme: { ...terminalTheme, cursor: '#00000000' },
    allowProposedApi: true,
    scrollback: 5000,
    // Guard OSC 8 hyperlinks inside chrome:// principal: disallow non-http(s) and xterm's raw window.open fallback.
    linkHandler: {
      allowNonHttpProtocols: false,
      activate: (event, uri) => handleTerminalLink(event, uri),
    },
  });

  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);

  if (typeof WebLinksAddon !== 'undefined') {
    // c35: with the bridge's open-url flag (the shell catalog says openUrl) a click on an address in the terminal opens it in an EG-Desk Browser Card (the card's own terminal-open-url
    // handling, http(s) only); without it opens safely with noopener,noreferrer.
    term.loadAddon(new WebLinksAddon.WebLinksAddon((event, uri) => {
      handleTerminalLink(event, uri);
    }));
  }

  term.open(containerEl);

  // Initial fit
  const initialFitRaf = requestAnimationFrame(() => {
    if (unloaded) return;
    fitAddon.fit();
    if (!managed) return connectBridge();
  });

  // ---- HTTP PTY bridge ----
  let ptyId = null;
  let readTimer = null;
  let connected = false;
  let exitConfirmed = false;
  let confirmedExitSessionId = null;
  let closeRequested = false;
  let unloaded = false, connectionGeneration = 0, connectPending = null, readPending = false;
  let shellCatalog = null, sessionInfo = null, lastOutputAtMs = 0;
  let activeScript = null;
  let inputRevision = 0;
  let frameWheelHandler = null;
  let spawnPhase = 'idle', noSessionClosed = false;
  const definiteSpawnRejection = error => [
    'WINDOWS_PTY_UNAVAILABLE', 'WINDOWS_CONPTY_UNSUPPORTED', 'INVALID_TERMINAL_SHELL',
    'TERMINAL_SHELL_UNAVAILABLE', 'INVALID_TERMINAL_SIZE',
  ].includes(error.code) && Number.isInteger(error.httpStatus) && error.httpStatus >= 400;
  const managed = new URLSearchParams(window.location.search).get('managed') === '1';
  let scopedFetch = null, bridgeInstance = null, detachSupported = false, detachPending = null, detachUnconfirmed = false;
  let pendingAttach = null, resumed = false, renderingResumedOutput = 0;
  const requestedShellId = new URLSearchParams(window.location.search).get('shellId');
  const autoFocus = new URLSearchParams(window.location.search).get('autofocus') !== '0';
  const shellIdIsValid = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);
  const TERMINAL_MAX_WRITE_CHARS = 1048576;
  const TERM_KO_SECRET_LABELS = [
    '비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키',
  ];
  const TERM_KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
  const TERM_KO_SECRET_RE = new RegExp(
    `(?<![0-9](?:[kKmM]|${TERM_KO_COUNT_UNIT})?)(?:${[...new Set(TERM_KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|email|phone|account|redacted|REDACTED)\\])\\S+`,
    'g',
  );
  const TERM_BASIC_AUTH_RE = /\bBasic[ \t]{1,8}([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi;
  const termIsPlausibleBasicToken = tok =>
    /^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok)
    || (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)));
  const TERM_SECRET_PATTERNS = [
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
    ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi],
    ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
    ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
    ['[token]', TERM_KO_SECRET_RE],
  ];
  function redactTerminalErrorText(raw) {
    let text = typeof raw === 'string' ? raw : String(raw ?? '');
    if (typeof text.toWellFormed === 'function') text = text.toWellFormed();
    text = text
      .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    for (const [mark, re] of TERM_SECRET_PATTERNS) text = text.replace(re, mark);
    return text.replace(TERM_BASIC_AUTH_RE, (match, tok) => (termIsPlausibleBasicToken(tok) ? '[token]' : match));
  }
  const reportAsyncError = error => console.warn('EG-Desk Terminal:', redactTerminalErrorText(error?.message || error));

  async function postTerminal(path, body, options = {}) {
    const controller = options.timeoutMs ? new AbortController() : null;
    const timeout = controller ? setTimeout(() => controller.abort(), options.timeoutMs) : null;
    try {
      if (managed && !scopedFetch) throw new Error('터미널 소유 범위를 확인하지 못했습니다.');
      const response = await (scopedFetch || fetch)(`${HELPER_ORIGIN}${path}`, {
        method: options.method || 'POST', headers: { 'Content-Type': 'application/json' },
        ...(options.method === 'GET' ? {} : { body: JSON.stringify(body || {}) }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const result = await response.json().catch(() => ({}));
      // Preserve the native body status (EXITED/UNKNOWN/STOP_REQUESTED).
      // Transport status is a separate field, never an overwrite of body.status.
      const packet = terminalResponsePacket(result, response.status);
      if (options.passErrors) return packet;
      if (!response.ok || result.error || result.ok === false) {
        const error = new Error(typeof result.error === 'string' ? result.error
          : result.error?.message || result.code || 'HTTP ' + response.status);
        error.code = result.code || result.error?.code || 'TERMINAL_REQUEST_FAILED';
        error.httpStatus = response.status;
        throw error;
      }
      return packet;
    } finally { if (timeout) clearTimeout(timeout); }
  }

  function stopPolling() {
    if (readTimer) {
      clearInterval(readTimer);
      readTimer = null;
    }
  }

  function invalidateScriptRun() {
    if (!activeScript) return;
    activeScript.cancelled = true;
    activeScript.run?.cancel();
  }

  // Only the PTY output transport feeds the receipt collector. term.onData is
  // keyboard/input traffic, even when it happens to contain an exit marker.
  function receiveTerminalOutput(data, sessionId) {
    if (typeof data !== 'string' || !data) return;
    lastOutputAtMs = Date.now(); // c35: the shell's own output (its prompt) tells when it is ready for a typed line
    // xterm may emit device replies during output parsing. A restored view
    // must never send those replies (or any previously queued input) to the PTY.
    if (resumed) { renderingResumedOutput++; term.write(data, () => { renderingResumedOutput--; }); }
    else term.write(data);
    if (activeScript && !activeScript.cancelled && activeScript.sessionId === sessionId
        && activeScript.generation === connectionGeneration) activeScript.run?.onData(data);
  }

  function showDisconnected(message) {
    if (closeRequested) { renderCloseState({ phase: 'offline', error: message }); return; }
    // The window bar shows the session state; tell it the connection is lost.
    try { notifyTerminalHost({ type: 'terminal-disconnected' }); } catch {}
    statusEl.textContent = message || '연결이 끊겼습니다. 눌러서 다시 연결합니다.';
    statusEl.classList.remove('hidden');
    statusEl.style.pointerEvents = 'auto';
    statusEl.style.cursor = 'pointer';
    statusEl.onclick = () => {
      statusEl.style.pointerEvents = 'none';
      statusEl.style.cursor = 'default';
      statusEl.onclick = null;
      connectBridge();
    };
  }

  async function readTerminalOutput() {
    if (!ptyId || !connected || readPending || unloaded) return;
    const sessionAtRead = ptyId;
    const generationAtRead = connectionGeneration;
    readPending = true;
    try {
      const result = await postTerminal('/terminal/read', { sessionId: sessionAtRead }, { timeoutMs: 5000 });
      if (ptyId !== sessionAtRead || connectionGeneration !== generationAtRead || unloaded) return;
      if (result.sessionId !== sessionAtRead || result.status === 'UNKNOWN') throw new Error('터미널 출력의 세션을 확인하지 못했습니다.');
      receiveTerminalOutput(result.data, sessionAtRead);
      if (result.outputTruncated && resumed) showOperationError('일부 출력은 보존 한도를 초과해 생략되었습니다.');
      if (result.status !== 'RUNNING') detachSupported = false;
      // CODE-06: a test/build result the bridge read from this session's own output.
      if (result.runResult && typeof result.runResult === 'object') {
        try { notifyTerminalHost({ type: 'terminal-run-result', sessionId: sessionAtRead, runResult: result.runResult }); } catch {}
      }
      // c34 (bridge flag EGDESK_TERMINAL_OPEN_URL): addresses a program of this session asked to open (the Claude CLI's sign-in page); the card opens a Browser Card for them.
      if (Array.isArray(result.openUrls) && result.openUrls.length) {
        try { notifyTerminalHost({ type: 'terminal-open-url', sessionId: sessionAtRead, urls: result.openUrls.slice(0, 4) }); } catch {}
      }
      if (terminalExitEvidence(result, sessionAtRead)) {
        invalidateScriptRun();
        exitConfirmed = true;
        confirmedExitSessionId = sessionAtRead;
        spawnPhase = 'exited';
        // The words the card's head and a run result already use, in the terminal's own ink: bright black is too dark to read on it.
        const failedCode = Number.isInteger(result.exitCode) && result.exitCode !== 0 ? ` · 종료 코드 ${result.exitCode}` : '';
        term.write(`\r\n\x1b[0m[종료됨${failedCode}]\r\n`);
        connected = false;
        term.options.disableStdin = true;
        ptyId = null;
        stopPolling();
        writeQueue.invalidate();
        composition.invalidate();
        notifyTerminalExit();
      }
    } catch (e) {
      if (ptyId !== sessionAtRead || connectionGeneration !== generationAtRead || closeRequested || unloaded) return;
      invalidateScriptRun();
      connected = false;
      term.options.disableStdin = true;
      stopPolling();
      writeQueue.invalidate();
      composition.invalidate();
      showDisconnected('연결이 끊겼습니다. 눌러서 같은 세션 연결을 다시 확인합니다.');
      showStatusDetail(e.message);
    } finally { readPending = false; }
  }

  function notifyTerminalExit() {
    try { notifyTerminalHost({ type: 'terminal-exit-confirmed' }); } catch {}
  }

  function renderCloseState(closeState) {
    statusEl.classList.remove('hidden');
    statusEl.textContent = closeState.phase === 'confirmed'
      ? '터미널 세션 종료 확인됨'
      : closeState.phase === 'offline' ? '연결이 끊겨 종료 여부를 확인하지 못했습니다.'
      : closeState.phase === 'unknown' ? '세션이 조회되지 않지만 실행 종료는 확인되지 않았습니다.'
      : closeState.phase === 'timeout' ? '아직 실행 종료가 확인되지 않았습니다.' : '터미널 종료 확인 중…';
    statusEl.style.pointerEvents = 'none';
    statusEl.onclick = null;
    if (['offline', 'timeout', 'unknown'].includes(closeState.phase)) {
      const retry = document.createElement('button');
      retry.textContent = '종료 상태 다시 확인';
      retry.setAttribute('aria-label', '터미널 종료 상태 다시 확인');
      retry.dataset.testid = 'terminal-close-retry';
      retry.style.cssText = 'display:block;margin:10px auto;padding:6px 10px;pointer-events:auto;';
      retry.onclick = () => { void closeForBoard(); };
      statusEl.appendChild(retry);
    }
  }

  const terminalCloser = createTerminalCloseController({
    requestKill: sessionId => postTerminal('/terminal/kill', { sessionId }, { timeoutMs: 1500, passErrors: true }),
    readStatus: sessionId => postTerminal('/terminal/read', { sessionId }, { timeoutMs: 1500, passErrors: true }),
    wait: ms => new Promise(resolve => window.setTimeout(resolve, ms)),
    onOutput: data => receiveTerminalOutput(data, terminalCloser.snapshot().sessionId),
    onState: closeState => {
      if (ptyId && closeState.sessionId !== ptyId) return;
      renderCloseState(closeState);
      if (closeState.phase === 'confirmed') {
        invalidateScriptRun();
        exitConfirmed = true;
        confirmedExitSessionId = closeState.sessionId;
        spawnPhase = 'exited';
        connected = false;
        term.options.disableStdin = true;
        ptyId = null;
        stopPolling();
        writeQueue.invalidate();
        composition.invalidate();
        notifyTerminalExit();
      }
    },
  });

  function canDetach() {
    return !!(scopedFetch && bridgeInstance && detachSupported && ptyId && !closeRequested
      && !unloaded && !activeScript && (connected || detachUnconfirmed));
  }

  function detachLocal() {
    if (detachPending) return detachPending;
    if (!canDetach()) return Promise.resolve({ ok: false, code: 'TERMINAL_DETACH_UNAVAILABLE' });
    const sessionId = ptyId;
    detachUnconfirmed = true;
    connected = false;
    term.options.disableStdin = true;
    writeQueue.invalidate();
    composition.invalidate();
    connectionGeneration++;
    stopPolling();
    detachPending = (async () => {
      try {
        const result = await postTerminal('/terminal/detach', { sessionId, bridgeInstance }, { timeoutMs: 3000, passErrors: true });
        if (result.httpStatus !== 200 || result.ok !== true || result.status !== 'HELD' ||
            result.sessionId !== sessionId || result.bridgeInstance !== bridgeInstance || !Number.isFinite(result.expiresAt)) {
          if (result.code === 'TERMINAL_DETACH_LIMIT') {
            detachUnconfirmed = false;
            markConnected();
          }
          return { ok: false, code: result.code || 'TERMINAL_DETACH_UNCONFIRMED' };
        }
        ptyId = null;
        connected = false;
        spawnPhase = 'idle';
        return { ok: true, sessionId, bridgeInstance, expiresAt: result.expiresAt, shellLabel: sessionInfo?.shellLabel };
      } catch { return { ok: false, code: 'TERMINAL_DETACH_UNCONFIRMED' }; }
    })().finally(() => {
      detachPending = null;
      if (!ptyId || closeRequested || unloaded) return;
      // A lost ACK may have left the original held. Do not enable input until
      // a distinct retry/read has proved its attached channel is still owned.
      showOperationError('창 분리 여부를 확인하지 못했습니다. 다시 시도할 수 있습니다.');
    });
    return detachPending;
  }

  async function attachLocal(ref) {
    if (!ref || typeof ref !== 'object' || typeof ref.sessionId !== 'string' || !ref.sessionId
        || typeof ref.bridgeInstance !== 'string' || !ref.bridgeInstance) {
      return { ok: false, code: 'TERMINAL_REENTRY_UNAVAILABLE' };
    }
    if (!managed || !scopedFetch || unloaded || closeRequested || ptyId || connectPending || spawnPhase !== 'idle'
        || (pendingAttach && pendingAttach.sessionId !== ref.sessionId)) return { ok: false, code: 'TERMINAL_REENTRY_UNAVAILABLE' };
    pendingAttach = ref;
    shellButton.disabled = true;
    try {
      const result = await postTerminal('/terminal/attach', { sessionId: ref.sessionId, bridgeInstance: ref.bridgeInstance },
        { timeoutMs: 3000, passErrors: true });
      const isWindows = shellCatalog?.platform === 'win32' || result.windowsBuildNumber != null;
      const validTransport = result.usePty === true || (!isWindows && result.transport === 'pipe');
      if (result.httpStatus !== 200 || result.ok !== true || result.status !== 'RUNNING' || !validTransport ||
          result.sessionId !== ref.sessionId || result.bridgeInstance !== ref.bridgeInstance) {
        pendingAttach = null;
        return { ok: false, code: result.code || 'TERMINAL_REENTRY_UNAVAILABLE' };
      }
      if (unloaded || closeRequested) {
        void postTerminal('/terminal/kill', { sessionId: ref.sessionId }).catch(reportAsyncError);
        return { ok: false, code: 'TERMINAL_REENTRY_UNAVAILABLE' };
      }
      pendingAttach = null;
      ptyId = ref.sessionId;
      setSessionInfo(result);
      resumed = true;
      spawnPhase = 'active';
      // This is an explicit attach. No spawn path or queued writes are used.
      markConnected();
      return { ok: true };
    } catch { return { ok: false, code: 'TERMINAL_REENTRY_UNCONFIRMED' }; }
    finally { if (!closeRequested && !pendingAttach) shellButton.disabled = false; }
  }

  async function closeForBoard() {
    if (detachPending) return false;
    if (exitConfirmed) return true;
    closeRequested = true;
    invalidateScriptRun();
    term.options.disableStdin = true;
    shellButton.disabled = true;
    connectionGeneration++;
    writeQueue.invalidate();
    composition.invalidate();
    if (!ptyId) {
      if (pendingAttach) {
        // A lost attach ACK can have transferred ownership only to this view.
        // Kill is view-scoped and cannot stop a session still held or elsewhere.
        const prior = pendingAttach;
        return terminalCloser.close(prior.sessionId);
      }
      if (spawnPhase === 'idle' || spawnPhase === 'rejected') {
        noSessionClosed = true;
        statusEl.textContent = '실행된 터미널 세션이 없어 카드를 닫을 수 있습니다.';
        statusEl.classList.remove('hidden');
        return true; // Card closure permission, not a native EXITED receipt.
      }
      return false;
    }
    const sessionAtClose = ptyId;
    // Replace normal output polling with a bounded observation loop; a kill ACK
    // alone never resolves the close. No spawn or command replay occurs on retry.
    stopPolling();
    const confirmed = await terminalCloser.close(sessionAtClose);
    return confirmed || confirmedExitSessionId === sessionAtClose;
  }

  const writeQueue = createTerminalWriteQueue({
    write: (sessionId, data) => postTerminal('/terminal/write', { sessionId, data }, { timeoutMs: 10000 }),
    onError: (error, sessionId) => {
      if (ptyId !== sessionId || unloaded) return;
      invalidateScriptRun();
      connected = false;
      term.options.disableStdin = true;
      stopPolling();
      composition.invalidate();
      showDisconnected('입력을 보내지 못했습니다. 명령을 자동으로 다시 보내지 않습니다.');
      showStatusDetail(error.message);
    },
  });
  const writeToTerminal = data => { inputRevision++; return writeQueue.enqueue(data); };
  const composition = createTerminalCompositionGate({
    send: writeToTerminal,
    sessionKey: () => writeQueue.snapshot().generation,
    onFallback: () => {
      const textarea = containerEl.querySelector('.xterm-helper-textarea');
      if (textarea) textarea.value = '';
    },
    onError: reportAsyncError,
  });

  async function runScript(request = {}) {
    const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
    if (!request || typeof request !== 'object' || Object.keys(request).some(key => !['boardId', 'projectId', 'rootId', 'script'].includes(key))) {
      fail('TERMINAL_RUN_REQUEST', '프로젝트 검사에는 임의 실행 경로를 전달할 수 없습니다.');
    }
    const { boardId, projectId, rootId } = request;
    const script = request.script ? { ...request.script } : null;
    if (![boardId, projectId, rootId].every(id => typeof id === 'string' && id && id.length <= 512)
        || !script || typeof script.id !== 'string' || typeof script.name !== 'string' || typeof script.command !== 'string') {
      fail('TERMINAL_RUN_REQUEST', '프로젝트와 저장된 검사 명령이 필요합니다.');
    }
    if (activeScript) fail('TERMINAL_RUN_BUSY', '이 터미널에서 이미 검사를 진행 중입니다.');
    if (!ptyId || !connected || closeRequested || unloaded) fail('TERMINAL_INPUT_INACTIVE', '연결된 터미널이 없습니다.');
    const runContext = { sessionId: ptyId, generation: connectionGeneration, inputRevision, cancelled: false, run: null };
    // Human input can take an idle shell into a REPL during either authority
    // lookup or queue wait. Fence only undispatched scripts, not that input or
    // the receipt collection for a command already sent to the terminal.
    const current = () => activeScript === runContext && !runContext.cancelled && connected && !unloaded && !closeRequested
      && ptyId === runContext.sessionId && connectionGeneration === runContext.generation && inputRevision === runContext.inputRevision;
    activeScript = runContext;
    // Expected IDs bind the existing live root; the helper must not reconnect
    // or authorize a replacement during either verification.
    const verifyProject = () => postTerminal('/v1/files/projects/open',
      { boardId, expectedProjectId: projectId, expectedRootId: rootId }, { timeoutMs: 5000 });
    try {
      // Resolve authority from the existing helper-owned Board association.
      // A display path supplied by the File renderer is never executable input.
      const packet = await verifyProject();
      const project = packet.ok === true ? packet.result?.project : null;
      if (!current()) fail('TERMINAL_INPUT_STALE', '터미널 연결이 바뀌었거나 사용자 입력이 발생해 검사를 시작하지 않았습니다.');
      if (project?.status !== 'connected' || project.projectId !== projectId || project.rootId !== rootId
          || typeof project.displayPath !== 'string' || /[\u0000-\u001f\u007f]/.test(project.displayPath)
          || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(project.displayPath)
          || !project.scripts?.some(saved => saved.id === script.id && saved.name === script.name && saved.command === script.command)) {
        fail('TERMINAL_PROJECT_CHANGED', '프로젝트 폴더 또는 저장된 명령을 다시 확인하세요.');
      }
      const shell = shellCatalog?.platform === 'win32'
        ? ['powershell', 'pwsh'].includes(sessionInfo?.shellId) ? 'powershell' : null
        : /(?:^|[\s/(])(bash|zsh|sh|dash|ksh)(?:$|[\s)])/i.test(sessionInfo?.shellLabel || '') ? 'posix' : null;
      if (!shell) fail('TERMINAL_RUN_SHELL', '이 셸에서는 프로젝트 검사를 지원하지 않습니다.');
      const cwd = project.displayPath;
      const run = createTerminalScriptRun({ command: script.command, cwd, shell,
        write: data => writeQueue.enqueue(data, {
          isCurrent: () => current() && run.active,
          beforeWrite: async () => {
            // The queue may have waited behind human input. Revalidate at its
            // dispatch point, then fence again before the transport call.
            try {
              const fresh = await verifyProject();
              const checked = fresh.ok === true ? fresh.result?.project : null;
              return checked?.status === 'connected' && checked.projectId === projectId && checked.rootId === rootId && checked.displayPath === cwd
                && checked.scripts?.some(saved => saved.id === script.id && saved.name === script.name && saved.command === script.command)
                ? { ok: true } : { ok: false, code: 'TERMINAL_PROJECT_CHANGED' };
            } catch { return { ok: false, code: 'TERMINAL_PROJECT_UNCONFIRMED' }; }
          },
        }) });
      runContext.run = run;
      const result = await run.start();
      return { ...result, projectId, rootId, sessionId: runContext.sessionId, cwd };
    } finally { if (activeScript === runContext) activeScript = null; }
  }

  function exposeTerminalApi() {
    window.terminalAPI = {
      get hostEventKey() { return hostEventKey; },
      closeForBoard,
      configureLocal: (transport, idle) => {
        if (!managed || scopedFetch || typeof transport !== 'function') return;
        scopedFetch = transport;
        if (!idle) { void connectBridge(); return; }
        statusEl.textContent = idleHintText();
        syncIdleHint();
        shellButton.dataset.alone = 'true'; // the one thing to do here, so it is drawn as a button (terminal.html)
        shellLabel.textContent = ''; // nothing is connecting yet: the page's first words would say it is
        shellButton.textContent = '새 터미널 열기';
        shellButton.disabled = true;
        void loadShellCatalog().catch(error => showStatusDetail(error.message));
        notifyTerminalHost({ type: 'terminal-no-session' });
      },
      canDetach, detachLocal, attachLocal,
      runScript,
      closeState: () => terminalCloser.snapshot(),
      get ptyId() {
        return ptyId;
      },
      isConnected: () => connected,
      recheckConnection: () => {
        if (unloaded || closeRequested || connected || connectPending || pendingAttach || detachPending) return false;
        if (exitConfirmed || spawnPhase === 'unknown') return false;
        if (!statusEl || statusEl.classList?.contains?.('hidden') || typeof statusEl.onclick !== 'function') return false;
        void recheckAfterBridgeRecovery().catch(reportAsyncError);
        return true;
      },
      // c35: ms since the session last printed anything, or null when it has printed nothing yet (a shell that is still starting up has not shown its prompt)
      outputIdleMs: () => (lastOutputAtMs ? Date.now() - lastOutputAtMs : null),
      // u1: true while the shell's line editor is reading a line (zsh's zle and bash 5's readline switch bracketed paste on at each prompt: xterm's `modes.bracketedPasteMode`), false before
      // that (the shell is still running its start-up files), null when this terminal cannot tell. A line typed before the editor is up is echoed by the tty and again by the editor.
      lineEditorReady: () => { try { const on = term.modes?.bracketedPasteMode; return typeof on === 'boolean' ? on : null; } catch { return null; } },
      bufferText: () => {
        const buffer = term.buffer.active;
        const lines = [];
        for (let index = 0; index < buffer.length; index += 1) {
          lines.push(buffer.getLine(index)?.translateToString(true) || '');
        }
        return lines.join('\n');
      },
      write: (data) => {
        if (typeof data !== 'string' || data.length > TERMINAL_MAX_WRITE_CHARS) {
          return Promise.resolve({ ok: false, skipped: true, code: 'INVALID_TERMINAL_WRITE' });
        }
        const safeData = typeof data.toWellFormed === 'function' ? data.toWellFormed() : data;
        composition.boundary();
        return writeToTerminal(safeData);
      },
      focus: () => {
        term.focus();
      },
      setWheelHandler: handler => {
        if (handler !== null && typeof handler !== 'function') throw new TypeError('Wheel handler must be a function');
        frameWheelHandler = handler;
      },
      paste: (data) => {
        let safePaste = String(data ?? '');
        if (safePaste.length > TERMINAL_MAX_WRITE_CHARS) safePaste = safePaste.slice(0, TERMINAL_MAX_WRITE_CHARS);
        if (typeof safePaste.toWellFormed === 'function') safePaste = safePaste.toWellFormed();
        composition.boundary();
        term.paste(safePaste);
      },
      dataEventCount: () => dataEvents,
      inputRevision: () => inputRevision,
      kill: async () => {
        const sessionId = ptyId || confirmedExitSessionId;
        const confirmed = await closeForBoard();
        if (noSessionClosed) return { ok: true, sessionId: null, status: 'NO_SESSION', exited: false, exitConfirmed: false };
        return { ok: confirmed, sessionId, status: confirmed ? 'EXITED' : 'STOP_UNCONFIRMED', exitConfirmed: confirmed };
      },
      resize: resizeTerminal,
      sessionInfo: () => sessionInfo ? { ...sessionInfo } : null,
    };
  }

  function showOperationError(message) {
    operationStatus.textContent = redactTerminalErrorText(message);
    operationStatus.classList.remove('hidden');
  }

  let pipeResizeLogged = false;
  const TERMINAL_UI_COPY = Object.freeze({
    resizeUnsupported: '이 연결에서는 터미널 크기 변경을 지원하지 않습니다.',
    pipeUnsupported: '대화형 입력과 창 크기 변경을 지원하지 않는 연결입니다.',
  });

  async function resizeTerminal(cols, rows) {
    if (!Number.isSafeInteger(cols) || cols < 2 || cols > 1000
        || !Number.isSafeInteger(rows) || rows < 1 || rows > 1000) {
      return { ok: false, code: 'INVALID_TERMINAL_SIZE' };
    }
    if (!ptyId || !connected || closeRequested || unloaded) return { ok: false, code: 'TERMINAL_INPUT_INACTIVE' };
    // c35: a pipe session cannot be resized: nothing is asked of the bridge and nothing is shown (the connection line already says "pipe"); logged once
    if (sessionInfo && sessionInfo.usePty === false) {
      if (!pipeResizeLogged) { pipeResizeLogged = true; try { console.warn('[terminal] resize skipped: this session is a pipe, not a PTY'); } catch {} }
      return { ok: true, resized: false, skipped: 'pipe' };
    }
    const sessionId = ptyId;
    try {
      const result = await postTerminal('/terminal/resize', { sessionId, cols, rows });
      if (result.resized === false || result.resizeSupported === false) throw new Error(TERMINAL_UI_COPY.resizeUnsupported);
      if (ptyId === sessionId && !unloaded) operationStatus.classList.add('hidden');
      return result;
    } catch (error) {
      if (ptyId === sessionId && !unloaded) showOperationError('크기 변경을 적용하지 못했습니다. ' + error.message);
      throw error;
    }
  }

  async function loadShellCatalog() {
    const result = await postTerminal('/terminal/shells', null, { method: 'GET', timeoutMs: 5000 });
    if (!Array.isArray(result.shells) || result.shells.length > 16
        || result.shells.some(shell => !shellIdIsValid(shell.id) || typeof shell.label !== 'string'
          || shell.label.length > 80 || typeof shell.available !== 'boolean')
        || new Set(result.shells.map(shell => shell.id)).size !== result.shells.length
        || !shellIdIsValid(result.defaultShellId)) throw new Error('셸 목록을 확인하지 못했습니다.');
    const priorSelection = shellSelect.value;
    shellCatalog = result;
    while (shellSelect.firstChild) shellSelect.removeChild(shellSelect.firstChild);
    for (const shell of result.shells) {
      const option = document.createElement('option');
      option.value = shell.id;
      option.textContent = shell.label + (shell.available ? '' : ' (사용 불가)');
      option.disabled = !shell.available;
      shellSelect.appendChild(option);
    }
    shellSelect.value = shellIdIsValid(priorSelection) ? priorSelection
      : shellIdIsValid(requestedShellId) ? requestedShellId : result.defaultShellId;
    shellSelect.disabled = false;
    shellButton.disabled = false;
    const selected = result.shells.find(shell => shell.id === shellSelect.value && shell.available);
    if (!selected) throw new Error('선택한 셸이 설치되어 있지 않습니다.');
    if (result.platform === 'win32' && result.transport !== 'conpty') {
      throw new Error('이 Windows 환경에서 ConPTY 터미널을 사용할 수 없습니다. ' + (result.reason || ''));
    }
    return result;
  }

  function showSpawnUnconfirmed() {
    statusEl.textContent = '터미널 시작 요청이 접수됐는지 확인하지 못했습니다. 중복 실행을 막기 위해 다시 시작하지 않습니다.';
    statusEl.classList.remove('hidden');
    statusEl.style.pointerEvents = 'none';
    statusEl.onclick = null;
    shellButton.disabled = true;
  }

  // The raw error under the status line, folded. Opening it never reconnects.
  function showStatusDetail(raw) {
    if (!raw || closeRequested) return;
    const details = document.createElement('details'), summary = document.createElement('summary'), text = document.createElement('div');
    summary.textContent = '자세히';
    text.textContent = redactTerminalErrorText(raw);
    details.appendChild(summary); details.appendChild(text);
    details.addEventListener('click', event => event.stopPropagation());
    statusEl.appendChild(details);
    statusEl.classList.remove('hidden');
  }

  function setSessionInfo(result, shellId = null) {
    bridgeInstance = typeof result.bridgeInstance === 'string' ? result.bridgeInstance : null;
    detachSupported = result.detachSupported === true;
    const build = result.windowsBuildNumber ?? shellCatalog?.windowsBuildNumber;
    if (result.transport === 'conpty' && Number.isSafeInteger(build) && build > 0) {
      term.options.windowsPty = { backend: 'conpty', buildNumber: build };
    }
    sessionInfo = { shellId: result.shellId || shellId,
      shellLabel: result.shellLabel || shellCatalog?.shells.find(shell => shell.id === shellId)?.label || '터미널',
      transport: result.transport || (result.usePty ? 'pty' : 'pipe'),
      usePty: result.usePty === true, degraded: result.degraded === true,
      windowsBuildNumber: Number.isSafeInteger(build) ? build : null };
    shellLabel.textContent = ''; // the head and the shell list name the shell; a pipe says its limits in the line below
    if (!sessionInfo.usePty) showOperationError(TERMINAL_UI_COPY.pipeUnsupported);
  }

  function markConnected() {
    stopPolling();
    connected = true;
    term.options.disableStdin = false;
    term.options.theme = terminalTheme;
    exitConfirmed = false;
    confirmedExitSessionId = null;
    composition.invalidate();
    writeQueue.bind(ptyId);
    statusEl.classList.add('hidden');
    if (sessionInfo?.usePty) operationStatus.classList.add('hidden');
    shellButton.textContent = '새 터미널 열기';
    notifyTerminalHost({ type: 'terminal-ready', ptyId,
      shellId: sessionInfo?.shellId, shellLabel: sessionInfo?.shellLabel, resumed });
    readTimer = setInterval(readTerminalOutput, 80);
    void readTerminalOutput();
    if (autoFocus && window.parent === window) term.focus();
  }

  async function connectBridge() {
    if (unloaded || closeRequested || pendingAttach || detachPending) return false;
    if (spawnPhase === 'unknown' && !ptyId) {
      showSpawnUnconfirmed();
      return false;
    }
    if (connectPending) return connectPending;
    invalidateScriptRun();
    const generation = ++connectionGeneration;
    const current = () => !unloaded && !closeRequested && generation === connectionGeneration;
    statusEl.textContent = ptyId ? '같은 터미널 세션 연결 확인 중…' : '터미널 연결 중…';
    // The window bar and the shell line say the same thing as the middle of the window.
    try { notifyTerminalHost({ type: 'terminal-connecting' }); } catch {}
    if (!sessionInfo) shellLabel.textContent = '연결 준비 중';
    delete shellButton.dataset?.alone;
    statusEl.classList.remove('hidden');
    statusEl.style.pointerEvents = 'none';
    statusEl.onclick = null;
    stopPolling();
    connectPending = (async () => {
      try {
        // Reconnecting a known PTY only reads that PTY; no replacement shell,
        // command replay, or automatic kill is allowed after a network error.
        if (ptyId) {
          const sessionId = ptyId;
          const result = await postTerminal('/terminal/read', { sessionId }, { timeoutMs: 5000 });
          if (!current() || ptyId !== sessionId) return false;
          if (result.sessionId !== sessionId || result.status === 'UNKNOWN') throw new Error('터미널 출력의 세션을 확인하지 못했습니다.');
          receiveTerminalOutput(result.data, sessionId);
          if (terminalExitEvidence(result, sessionId)) {
            exitConfirmed = true; confirmedExitSessionId = sessionId; ptyId = null;
            spawnPhase = 'exited';
            notifyTerminalExit();
            statusEl.textContent = '터미널 세션 종료 확인됨';
            return false;
          }
        } else {
          await loadShellCatalog();
          if (!current()) return false;
          const shellId = shellSelect.value;
          spawnPhase = 'pending';
          const result = await postTerminal('/terminal/spawn', {
            shellId, cols: term.cols, rows: term.rows,
          }, { timeoutMs: 10000 });
          if (!current()) {
            if (typeof result.sessionId === 'string' && result.sessionId) {
              if (unloaded) {
                void postTerminal('/terminal/kill', { sessionId: result.sessionId }).catch(reportAsyncError);
              } else if (closeRequested) {
                ptyId = result.sessionId;
                spawnPhase = 'active';
                void closeForBoard().catch(reportAsyncError);
              }
            }
            return false;
          }
          if (typeof result.sessionId !== 'string' || !result.sessionId) throw new Error('터미널 세션 ID를 확인하지 못했습니다.');
          ptyId = result.sessionId;
          spawnPhase = 'active';
          if (shellCatalog.platform === 'win32'
              && (result.transport !== 'conpty' || result.usePty !== true || result.degraded === true)) {
            showOperationError('Windows ConPTY 연결이 아닙니다. 소유한 세션의 종료를 확인하고 있습니다.');
            await closeForBoard();
            return false;
          }
          setSessionInfo(result, shellId);
        }
        if (!current() || !ptyId) return false;
        markConnected();
        return true;
      } catch (error) {
        if (spawnPhase === 'pending') spawnPhase = definiteSpawnRejection(error) ? 'rejected' : 'unknown';
        if (!current()) {
          if (closeRequested && !unloaded && spawnPhase === 'rejected') {
            notifyTerminalHost({ type: 'terminal-no-session' });
          }
          return false;
        }
        connected = false;
        term.options.disableStdin = true;
        writeQueue.invalidate();
        composition.invalidate();
        shellButton.disabled = false;
        if (spawnPhase === 'unknown') showSpawnUnconfirmed();
        else {
          // One Korean line; the raw transport error stays folded under '자세히'.
          showDisconnected('터미널을 연결하지 못했습니다. 눌러서 다시 연결합니다.');
          if (!sessionInfo) shellLabel.textContent = '연결 실패';
          showStatusDetail(error.message);
        }
        return false;
      }
    })();
    try { return await connectPending; }
    finally { connectPending = null; }
  }

  async function recheckAfterBridgeRecovery() {
    if (unloaded || closeRequested || connected || connectPending || pendingAttach || detachPending) return false;
    if (exitConfirmed || spawnPhase === 'unknown') return false;
    const hadSession = Boolean(ptyId);
    const reconnected = await connectBridge();
    if (reconnected || unloaded || closeRequested || exitConfirmed || !hadSession) return reconnected;
    // Bridge is reachable again, but the prior PTY is gone (e.g. bridge restarted).
    // Never auto-spawn a replacement shell or replay input; refresh shell catalog so '새 터미널 열기' works cleanly.
    try { await loadShellCatalog(); } catch {}
    return false;
  }

  shellButton.addEventListener('click', () => {
    if (pendingAttach || detachPending || detachUnconfirmed || closeRequested || unloaded) return;
    if (ptyId || sessionInfo) {
      if (!shellCatalog?.shells.some(shell => shell.id === shellSelect.value && shell.available)) return;
      notifyTerminalHost({ type: 'terminal-new-session', shellId: shellSelect.value });
    } else if (!unloaded && !closeRequested) {
      void connectBridge().catch(reportAsyncError);
    }
  });

  // ---- Terminal input -> PTY ----
  let dataEvents = 0; // 진단용: xterm이 사용자 입력을 인식한 횟수
  const keyGuard = createTerminalKeyEventGuard();
  term.attachCustomKeyEventHandler(event => keyGuard.keyEvent(event));
  term.onKey(event => keyGuard.onKey(event));
  term.onData((data) => {
    if (renderingResumedOutput) return;
    dataEvents += 1;
    void composition.data(data).catch(reportAsyncError);
  });

  // 프레임 내부 어디를 클릭해도 xterm으로 포커스 복귀
  // (chrome host의 프레임 포커스 핸드오프는 부모(eg-desk-surface)가 담당)
  const activateTerminalCard = () => {
    if (!unloaded) notifyTerminalHost({ type: 'terminal-activate' });
  };
  let focusTimeout = null;
  const onWindowMouseDown = event => {
    activateTerminalCard();
    if (event.target?.closest?.('#terminal-toolbar, #status-overlay button')) return;
    if (focusTimeout != null) clearTimeout(focusTimeout);
    focusTimeout = setTimeout(() => { focusTimeout = null; if (!unloaded) term.focus(); }, 0);
  };
  const onWindowWheel = event => {
    if (frameWheelHandler?.(event) !== true) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onWindowBlur = () => keyGuard.reset();
  window.addEventListener('mousedown', onWindowMouseDown);
  window.addEventListener('wheel', onWindowWheel, { capture: true, passive: false });

  // xterm's target listener schedules native composition output at timer(0).
  // Observe at bubble phase and retain a delayed, session-bound fallback for
  // privileged frames where native onData was previously absent.
  containerEl.addEventListener('compositionstart', () => {
    keyGuard.reset();
    activateTerminalCard();
    composition.start();
  }, true);
  containerEl.addEventListener('compositionend', event => composition.end(event.data));
  containerEl.addEventListener('keydown', event => {
    activateTerminalCard();
    if (!event.isComposing && event.keyCode !== 229) composition.boundary();
  }, true);
  containerEl.addEventListener('input', event => keyGuard.input(event), true);
  containerEl.addEventListener('paste', () => {
    keyGuard.reset();
    activateTerminalCard();
    composition.boundary();
  }, true);
  window.addEventListener('blur', onWindowBlur);

  // ---- Resize handling ----
  let resizeTimeout = null;
  const doResize = () => {
    try { fitAddon.fit(); } catch { return; }
    if (ptyId && connected
        && Number.isSafeInteger(term.cols) && term.cols >= 2 && term.cols <= 1000
        && Number.isSafeInteger(term.rows) && term.rows >= 1 && term.rows <= 1000) {
      void resizeTerminal(term.cols, term.rows).catch(reportAsyncError);
    }
  };

  const ro = new ResizeObserver(() => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(doResize, 50);
  });
  ro.observe(containerEl);

  // ---- Cleanup on unload ----
  exposeTerminalApi();
  notifyTerminalHost({ type: 'terminal-api-ready' });
  window.addEventListener('unload', () => {
    unloaded = true;
    frameWheelHandler = null;
    if (typeof cancelAnimationFrame === 'function' && initialFitRaf != null) {
      try { cancelAnimationFrame(initialFitRaf); } catch {}
    }
    try { designVirtualObserver?.disconnect(); designVirtualObserver = null; } catch {}
    try {
      window.removeEventListener?.('mousedown', onWindowMouseDown);
      window.removeEventListener?.('wheel', onWindowWheel, { capture: true });
      window.removeEventListener?.('blur', onWindowBlur);
    } catch {}
    if (focusTimeout != null) { clearTimeout(focusTimeout); focusTimeout = null; }
    keyGuard.reset();
    invalidateScriptRun();
    connected = false;
    term.options.disableStdin = true;
    connectionGeneration++;
    writeQueue.invalidate();
    composition.invalidate();
    clearTimeout(resizeTimeout);
    stopPolling();
    const cleanupId = ptyId || pendingAttach?.sessionId;
    if (cleanupId && !detachPending) {
      void postTerminal('/terminal/kill', { sessionId: cleanupId }).catch(reportAsyncError);
    }
    try { ro.disconnect(); term.dispose?.(); } catch (error) { reportAsyncError(error); }
  });
})();
