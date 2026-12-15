// Lane P6c: Browser Card content-process actor for recording-synchronized timeline events.
// Temporary module/actor name (임시 이름).
//
// Dormant (zero listeners, zero observers) until the chrome parent sends
// 'EGDeskRecordingTimeline:Start' for an active recording session. Immediately
// tears down all listeners on 'EGDeskRecordingTimeline:Stop' or didDestroy().

import {
  TIMELINE_LIMITS,
  attributeBrowserEvent,
  buildConsoleEventData,
  buildJsErrorEventData,
  createKeyInputCoalescer,
  describeTouchedElement,
  normalizeStackFrames,
  parseFiniteInt,
  resolveConsoleMessageWallMs,
  sanitizeUrl,
} from 'chrome://userchrome/content/EGDeskRecordingTimelineCore.sys.mjs';

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ConsoleAPIListener: 'chrome://remote/content/shared/listeners/ConsoleAPIListener.sys.mjs',
  ConsoleListener: 'chrome://remote/content/shared/listeners/ConsoleListener.sys.mjs',
});

const INPUT_EVENTS = ['pointerdown', 'click', 'keydown', 'submit', 'change'];
const POINTER_CLICK_COALESCE_MS = 650;
const ALT_STACK_TTL_MS = 10_000;
const MAX_ALT_STACKS = 200;

function contentPolicyName(type) {
  try {
    const P = Ci.nsIContentPolicy;
    switch (type) {
      case P.TYPE_DOCUMENT: return 'document';
      case P.TYPE_SUBDOCUMENT: return 'subdocument';
      case P.TYPE_FETCH: return 'fetch';
      case P.TYPE_XMLHTTPREQUEST: return 'xhr';
      case P.TYPE_SCRIPT: return 'script';
      case P.TYPE_STYLESHEET: return 'stylesheet';
      case P.TYPE_IMAGE:
      case P.TYPE_IMAGESET: return 'image';
      case P.TYPE_FONT: return 'font';
      case P.TYPE_MEDIA: return 'media';
      case P.TYPE_WEBSOCKET: return 'websocket';
      case P.TYPE_BEACON: return 'beacon';
      case P.TYPE_PING: return 'ping';
      default: return 'other';
    }
  } catch {
    return 'other';
  }
}

function captureCurrentStackFrames(maxRaw = 24) {
  const frames = [];
  try {
    let frame = Components.stack;
    if (frame?.caller) frame = frame.caller;
    while (frame && frames.length < maxRaw) {
      frames.push({
        filename: frame.filename || '',
        lineNumber: frame.lineNumber,
        columnNumber: frame.columnNumber,
        functionName: frame.name || '',
        asyncCause: frame.asyncCause || null,
      });
      frame = frame.caller || frame.asyncCaller;
    }
  } catch {}
  return normalizeStackFrames(frames, TIMELINE_LIMITS.stackMaxFrames);
}

function parseAlternateStackJson(rawJson) {
  const frames = [];
  try {
    let frame = JSON.parse(rawJson);
    while (frame && frames.length < 24) {
      frames.push({
        filename: frame.source || '',
        lineNumber: frame.line,
        columnNumber: frame.column,
        functionName: frame.functionDisplayName || '',
        asyncCause: frame.asyncCause || null,
      });
      frame = frame.parent || frame.asyncParent;
    }
  } catch {}
  return normalizeStackFrames(frames, TIMELINE_LIMITS.stackMaxFrames);
}

function safeElementInfo(target, event) {
  if (!target || typeof target !== 'object') {
    return { tag: 'document' };
  }
  const el = target.nodeType === 1 ? target : target.parentElement;
  if (!el) return { tag: 'document' };
  const attr = name => {
    try { return el.getAttribute?.(name) || ''; } catch { return ''; }
  };
  let textLabel = '';
  try {
    const aria = attr('aria-label');
    if (aria) textLabel = aria;
    else if (el.localName === 'button' || el.localName === 'a' || attr('role') === 'button') {
      textLabel = String(el.textContent || '').trim().slice(0, 120);
    } else if (attr('title')) {
      textLabel = attr('title');
    }
  } catch {}
  return {
    tag: String(el.localName || el.tagName || 'element').toLowerCase(),
    id: attr('id'),
    name: attr('name'),
    role: attr('role'),
    inputType: el.localName === 'input' ? attr('type') || 'text' : '',
    autocomplete: attr('autocomplete'),
    placeholder: attr('placeholder'),
    ariaLabel: attr('aria-label'),
    label: textLabel,
    sensitiveAttr: el.hasAttribute?.('data-sensitive') === true,
    privateAttr: el.hasAttribute?.('data-private') === true,
    key: event?.type === 'keydown' ? String(event.key || '') : '',
  };
}

function safeConsoleArgSummary(args) {
  if (!Array.isArray(args)) return [];
  return args.slice(0, 12).map(arg => {
    if (arg === null || arg === undefined) return arg;
    const t = typeof arg;
    if (t === 'string' || t === 'number' || t === 'boolean' || t === 'bigint') return arg;
    if (t === 'object') {
      try {
        const cls = ChromeUtils.getClassName(arg);
        if (cls === 'Error' || cls === 'DOMException') {
          return { name: String(arg.name || cls), message: String(arg.message || '') };
        }
        return `[${cls || 'Object'}]`;
      } catch {
        return '[Object]';
      }
    }
    return `[${t}]`;
  });
}

const BaseJSWindowActorChild = globalThis.JSWindowActorChild || class {};

export class EGDeskRecordingTimelineChild extends BaseJSWindowActorChild {
  #active = false;
  #sessionId = null;
  #cardId = null;
  #stepPrefix = 'step-b';
  #stepSeq = 0;
  #startedAtMs = 0;
  #includeConsoleText = false;

  #syncStepStack = [];
  #lastStep = null;
  #lastPointerStep = null;
  #keyCoalescer = createKeyInputCoalescer();

  #consoleApiListener = null;
  #consoleErrorListener = null;
  #consoleListenersReady = false;
  #captureHandler = null;
  #bubbleHandler = null;
  #inputListenerWin = null;
  #httpObserver = null;
  #altStacks = new Map();
  #seenOpeningChannels = new Set();

  actorCreated() {
    try {
      this.sendAsyncMessage('EGDeskRecordingTimeline:ChildReady', {
        browsingContextId: this.browsingContext?.id ?? null,
        innerWindowId: this.manager?.innerWindowId ?? null,
      });
    } catch {}
  }

  handleEvent() {
    // DOMWindowCreated trigger ensures newly navigated documents inside a Browser Card
    // instantiate the child actor during an active recording; dormant otherwise.
  }

  receiveMessage(message) {
    if (!message || typeof message !== 'object') return null;
    if (message.name === 'EGDeskRecordingTimeline:Start') {
      this.#start(message.data || {});
      return { ok: true, active: this.#active };
    }
    if (message.name === 'EGDeskRecordingTimeline:Stop') {
      this.#stop();
      return { ok: true, active: false };
    }
    if (message.name === 'EGDeskRecordingTimeline:BeginExternalStep') {
      this.#beginExternalStep(message.data || {});
      return { ok: true };
    }
    return null;
  }

  didDestroy() {
    this.#stop();
  }

  #safeContentWindow() {
    try { return this.contentWindow || null; } catch { return null; }
  }

  #start(config) {
    if (this.#active && this.#sessionId === config.id) return;
    this.#stop();
    const win = this.#safeContentWindow();
    if (!win) return;

    this.#active = true;
    this.#sessionId = String(config.id || '');
    this.#cardId = typeof config.cardId === 'string' ? config.cardId : null;
    this.#stepPrefix = typeof config.stepPrefix === 'string' && config.stepPrefix
      ? config.stepPrefix
      : 'step-b';
    this.#stepSeq = 0;
    this.#startedAtMs = parseFiniteInt(config.startedAtMs) ?? Date.now();
    this.#includeConsoleText = config.includeConsoleText === true;
    this.#syncStepStack = [];
    this.#lastStep = null;
    this.#lastPointerStep = null;
    this.#keyCoalescer.reset();
    this.#altStacks.clear();
    this.#seenOpeningChannels.clear();

    this.#attachInputListeners(win);
    this.#attachConsoleListeners(win);
    this.#attachNetworkObservers();
  }

  #stop() {
    if (!this.#active) return;
    this.#active = false;
    this.#includeConsoleText = false;
    this.#consoleListenersReady = false;
    this.#detachInputListeners();
    this.#detachConsoleListeners();
    this.#detachNetworkObservers();
    this.#syncStepStack = [];
    this.#lastStep = null;
    this.#lastPointerStep = null;
    this.#keyCoalescer.reset();
    this.#altStacks.clear();
    this.#seenOpeningChannels.clear();
    this.#sessionId = null;
  }

  #emit(payload) {
    if (!this.#active) return;
    try {
      this.sendAsyncMessage('EGDeskRecordingTimeline:Event', {
        sessionId: this.#sessionId,
        wallMs: Date.now(),
        ...payload,
      });
    } catch {}
  }

  #beginExternalStep(data) {
    if (!this.#active) return;
    const stepId = typeof data.stepId === 'string' && data.stepId.trim() ? data.stepId.trim() : null;
    if (!stepId) return;
    const nowMs = parseFiniteInt(data.atMs) ?? Date.now();
    this.#lastStep = {
      stepId,
      trigger: String(data.trigger || 'agent-tool'),
      startedAtMs: nowMs,
    };
  }

  #currentSyncStep() {
    return this.#syncStepStack.length ? this.#syncStepStack[this.#syncStepStack.length - 1] : null;
  }

  #attachInputListeners(win) {
    this.#inputListenerWin = win;
    this.#captureHandler = event => {
      if (!this.#active || !event) return;
      // Only trusted user/WebDriver inputs open human steps; page scripts calling el.click() do not.
      if (event.isTrusted !== true) return;

      const nowMs = Date.now();
      const target = event.target;
      const targetInfo = safeElementInfo(target, event);
      const touched = describeTouchedElement(targetInfo, event.type);
      let step = null;
      let reusedStep = false;
      let shouldEmitStep = true;
      let shouldEmitInput = true;
      let stepTrigger = event.type;
      let emittedTouched = touched;

      if (event.type === 'keydown') {
        const decision = this.#keyCoalescer.handleKeydown({
          targetRef: target,
          targetKey: touched.selectorHint,
          sensitiveField: touched.sensitiveField,
          key: String(event.key || ''),
          ctrlKey: event.ctrlKey === true,
          metaKey: event.metaKey === true,
          altKey: event.altKey === true,
          nowMs,
          allocStepId: () => `${this.#stepPrefix}-${++this.#stepSeq}`,
        });
        const resolvedStepId = decision.stepId || this.#lastStep?.stepId || null;
        if (resolvedStepId) {
          step = {
            stepId: resolvedStepId,
            trigger: decision.trigger || 'key',
            startedAtMs: nowMs,
          };
        }
        if (!decision.emit) {
          shouldEmitStep = false;
          shouldEmitInput = false;
        } else {
          stepTrigger = decision.trigger;
          if (decision.reason === 'sensitive-entry') {
            emittedTouched = describeTouchedElement({ ...targetInfo, key: '' }, 'sensitive-input');
          } else if (decision.reason === 'typing-burst-start') {
            emittedTouched = describeTouchedElement({ ...targetInfo, key: '' }, 'typing');
          }
        }
      } else {
        if (
          event.type === 'click' &&
          this.#lastPointerStep &&
          (nowMs - this.#lastPointerStep.startedAtMs) <= POINTER_CLICK_COALESCE_MS &&
          this.#lastStep?.stepId === this.#lastPointerStep.stepId
        ) {
          try {
            const prevTarget = this.#lastPointerStep.targetWeak?.get?.() ?? null;
            if (
              prevTarget &&
              (prevTarget === target ||
                prevTarget.contains?.(target) ||
                target?.contains?.(prevTarget))
            ) {
              step = {
                stepId: this.#lastPointerStep.stepId,
                trigger: 'click',
                startedAtMs: nowMs,
              };
              reusedStep = true;
            }
          } catch {}
        }

        if (!step) {
          const stepId = `${this.#stepPrefix}-${++this.#stepSeq}`;
          step = {
            stepId,
            trigger: event.type,
            startedAtMs: nowMs,
          };
        }

        this.#keyCoalescer.notePointerOrFormEvent({
          eventType: event.type,
          targetRef: target,
          targetKey: touched.selectorHint,
          sensitiveField: touched.sensitiveField,
          stepId: step.stepId,
        });

        if (reusedStep) {
          shouldEmitStep = false;
          // Sensitive field: entering via pointerdown+click emits only 1 entry, never 2.
          if (touched.sensitiveField) shouldEmitInput = false;
        }
      }

      if (step) {
        const token = {
          stepId: step.stepId,
          trigger: step.trigger,
          eventType: event.type,
          startedAtMs: nowMs,
          popped: false,
        };
        this.#syncStepStack.push(token);
        this.#lastStep = { stepId: step.stepId, trigger: step.trigger, startedAtMs: nowMs };
        if (event.type === 'pointerdown') {
          let targetWeak = null;
          try {
            if (target && typeof Cu?.getWeakReference === 'function') {
              targetWeak = Cu.getWeakReference(target);
            }
          } catch {}
          this.#lastPointerStep = {
            stepId: step.stepId,
            startedAtMs: nowMs,
            targetWeak,
          };
        } else if (event.type === 'click') {
          this.#lastPointerStep = null;
        }

        const popToken = () => {
          if (token.popped) return;
          token.popped = true;
          const idx = this.#syncStepStack.lastIndexOf(token);
          if (idx !== -1) this.#syncStepStack.splice(idx, 1);
        };
        token.pop = popToken;
        // Macrotask safety net (never runs between capture and target listeners like a microtask would).
        try { Services.tm.dispatchToMainThread(popToken); } catch {}
      }

      if (!shouldEmitStep && !shouldEmitInput) return;

      try {
        if (shouldEmitStep && step) {
          this.#emit({
            source: 'desk',
            stepId: step.stepId,
            kind: 'step.start',
            data: {
              actor: 'human',
              trigger: stepTrigger,
              element: emittedTouched.selectorHint,
              sensitiveField: emittedTouched.sensitiveField,
            },
          });
        }
        if (shouldEmitInput && step) {
          this.#emit({
            source: 'browser',
            stepId: step.stepId,
            kind: 'input.element',
            data: emittedTouched,
          });
        }
      } catch {}
    };

    this.#bubbleHandler = event => {
      const evType = event?.type;
      for (let i = this.#syncStepStack.length - 1; i >= 0; i--) {
        const token = this.#syncStepStack[i];
        if (!token.popped && (!evType || token.eventType === evType)) {
          token.pop?.();
          break;
        }
      }
    };

    for (const type of INPUT_EVENTS) {
      try { win.addEventListener(type, this.#captureHandler, { capture: true, passive: true }); } catch {}
      // System-group bubble listener fires synchronously AFTER all content listeners even when
      // content calls event.stopPropagation(), and BEFORE any Promise.then() microtasks run.
      try { win.addEventListener(type, this.#bubbleHandler, { capture: false, passive: true, mozSystemGroup: true }); } catch {
        try { win.addEventListener(type, this.#bubbleHandler, { capture: false, passive: true }); } catch {}
      }
    }
  }

  #detachInputListeners() {
    // Lane P6S-b: detach from the exact window the listeners were attached to.
    const win = this.#inputListenerWin || this.#safeContentWindow();
    this.#inputListenerWin = null;
    if (win) {
      for (const type of INPUT_EVENTS) {
        if (this.#captureHandler) {
          try { win.removeEventListener(type, this.#captureHandler, { capture: true }); } catch {}
        }
        if (this.#bubbleHandler) {
          try { win.removeEventListener(type, this.#bubbleHandler, { capture: false, mozSystemGroup: true }); } catch {}
          try { win.removeEventListener(type, this.#bubbleHandler, { capture: false }); } catch {}
        }
      }
    }
    this.#captureHandler = null;
    this.#bubbleHandler = null;
  }

  #attachConsoleListeners(win) {
    const innerWindowId = this.manager?.innerWindowId ?? win?.windowGlobalChild?.innerWindowId;
    if (!Number.isFinite(innerWindowId)) return;

    this.#consoleListenersReady = false;

    let apiListener = null;
    try {
      apiListener = new lazy.ConsoleAPIListener(innerWindowId);
      apiListener.on('message', (_eventName, data = {}) => {
        if (!this.#active) return;
        const wallMs = resolveConsoleMessageWallMs({
          timeStamp: data.timeStamp,
          startedAtMs: this.#startedAtMs,
          nowMs: Date.now(),
          listenersReady: this.#consoleListenersReady,
        });
        if (wallMs === null) return;
        const frames = Array.isArray(data.stacktrace) && data.stacktrace.length
          ? normalizeStackFrames(data.stacktrace, TIMELINE_LIMITS.stackMaxFrames)
          : captureCurrentStackFrames();
        let hasGesture = false;
        try { hasGesture = Boolean(this.#safeContentWindow()?.document?.hasValidTransientUserGestureActivation); } catch {}
        const { stepId, attribution } = attributeBrowserEvent({
          activeSyncStep: this.#currentSyncStep(),
          lastStep: this.#lastStep,
          nowMs: wallMs,
          hasValidUserGestureActivation: hasGesture,
          stackFrames: frames,
        });
        const consoleData = buildConsoleEventData({
          level: data.level,
          args: safeConsoleArgSummary(data.arguments),
          filename: data.filename ? String(data.filename) : '',
          lineNumber: data.lineNumber,
          columnNumber: data.columnNumber,
          attribution,
          includeConsoleText: this.#includeConsoleText,
          maxChars: TIMELINE_LIMITS.consoleMaxChars,
        });
        this.#emit({
          wallMs,
          source: 'browser',
          ...(stepId ? { stepId } : {}),
          kind: 'console',
          data: consoleData,
        });
      });
      apiListener.startListening();
      this.#consoleApiListener = apiListener;
    } catch {
      try { apiListener?.destroy?.(); } catch {}
    }

    let errListener = null;
    try {
      errListener = new lazy.ConsoleListener(innerWindowId);
      const onError = (level, data = {}) => {
        if (!this.#active) return;
        if (level !== 'error' && level !== 'warn') return;
        const wallMs = resolveConsoleMessageWallMs({
          timeStamp: data.timeStamp,
          startedAtMs: this.#startedAtMs,
          nowMs: Date.now(),
          listenersReady: this.#consoleListenersReady,
        });
        if (wallMs === null) return;
        const frames = normalizeStackFrames(data.stacktrace || [], TIMELINE_LIMITS.stackMaxFrames);
        let hasGesture = false;
        try { hasGesture = Boolean(this.#safeContentWindow()?.document?.hasValidTransientUserGestureActivation); } catch {}
        const { stepId, attribution } = attributeBrowserEvent({
          activeSyncStep: this.#currentSyncStep(),
          lastStep: this.#lastStep,
          nowMs: wallMs,
          hasValidUserGestureActivation: hasGesture,
          stackFrames: frames,
        });
        const rawFile = typeof data.filename === 'string' && data.filename
          ? data.filename
          : typeof data.sourceName === 'string' && data.sourceName
            ? data.sourceName
            : '';
        const errData = buildJsErrorEventData({
          level,
          message: String(data.message || ''),
          filename: rawFile,
          lineNumber: data.lineNumber,
          columnNumber: data.columnNumber,
          stack: frames,
          attribution,
          includeConsoleText: this.#includeConsoleText,
          maxChars: TIMELINE_LIMITS.errorMaxChars,
        });
        this.#emit({
          wallMs,
          source: 'browser',
          ...(stepId ? { stepId } : {}),
          kind: 'js.error',
          data: errData,
        });
      };
      errListener.on('error', onError);
      errListener.on('warn', onError);
      errListener.startListening();
      this.#consoleErrorListener = errListener;
    } catch {
      try { errListener?.destroy?.(); } catch {}
    }

    // Cached messages from before recording started are dropped above (timeStamp < startedAtMs);
    // cached messages from AFTER recording started (during DOMWindowCreated -> ChildReady -> Start IPC)
    // are replayed with their original timestamp; enabling here captures all subsequent live messages.
    this.#consoleListenersReady = true;
  }

  #detachConsoleListeners() {
    if (this.#consoleApiListener) {
      try { this.#consoleApiListener.destroy(); } catch {}
      this.#consoleApiListener = null;
    }
    if (this.#consoleErrorListener) {
      try { this.#consoleErrorListener.destroy(); } catch {}
      this.#consoleErrorListener = null;
    }
  }

  #attachNetworkObservers() {
    if (this.#httpObserver) return;
    // Plain JS observer object (JSWindowActorChild inherits native nsISupports without nsIObserver).
    this.#httpObserver = {
      observe: (subject, topic, data) => this.#onHttpObserve(subject, topic, data),
    };
    try { Services.obs.addObserver(this.#httpObserver, 'http-on-opening-request'); } catch {}
    try { Services.obs.addObserver(this.#httpObserver, 'http-on-resource-cache-response'); } catch {}
    try { Services.obs.addObserver(this.#httpObserver, 'http-on-failed-opening-request'); } catch {}
    try { Services.obs.addObserver(this.#httpObserver, 'network-monitor-alternate-stack'); } catch {}
  }

  #detachNetworkObservers() {
    if (!this.#httpObserver) return;
    const obs = this.#httpObserver;
    this.#httpObserver = null;
    for (const topic of [
      'http-on-opening-request',
      'http-on-resource-cache-response',
      'http-on-failed-opening-request',
      'network-monitor-alternate-stack',
    ]) {
      try { Services.obs.removeObserver(obs, topic); } catch {}
    }
  }

  #channelMatchesWindow(channel) {
    try {
      const loadInfo = channel?.loadInfo;
      if (!loadInfo) return false;
      const bcId = this.browsingContext?.id;
      const innerId = this.manager?.innerWindowId ?? this.contentWindow?.windowGlobalChild?.innerWindowId;
      if (Number.isFinite(bcId)) {
        if (loadInfo.browsingContextID === bcId) return true;
        if (loadInfo.frameBrowsingContextID === bcId) return true;
        if (loadInfo.topBrowsingContextID === bcId) return true;
      }
      if (Number.isFinite(innerId)) {
        const docInnerId = loadInfo.loadingDocument?.defaultView?.windowGlobalChild?.innerWindowId;
        if (docInnerId === innerId) return true;
      }
    } catch {}
    return false;
  }

  #pruneAltStacks(nowMs) {
    if (this.#altStacks.size <= MAX_ALT_STACKS) return;
    for (const [k, v] of this.#altStacks) {
      if (nowMs - v.atMs > ALT_STACK_TTL_MS) this.#altStacks.delete(k);
    }
    while (this.#altStacks.size > MAX_ALT_STACKS) {
      const oldest = this.#altStacks.keys().next().value;
      this.#altStacks.delete(oldest);
    }
  }

  #onHttpObserve(subject, topic, data) {
    if (!this.#active) return;

    if (topic === 'network-monitor-alternate-stack') {
      try {
        const channel = subject.QueryInterface(Ci.nsIIdentChannel);
        if (!this.#channelMatchesWindow(channel)) return;
        const nowMs = Date.now();
        this.#altStacks.set(String(channel.channelId), {
          atMs: nowMs,
          frames: parseAlternateStackJson(data),
        });
        this.#pruneAltStacks(nowMs);
      } catch {}
      return;
    }

    let channel;
    try {
      channel = subject.QueryInterface(Ci.nsIHttpChannel);
    } catch {
      return;
    }
    if (!this.#channelMatchesWindow(channel)) return;

    const channelId = String(channel.channelId ?? '');
    if (!channelId) return;

    if (topic === 'http-on-failed-opening-request') {
      const urlInfo = sanitizeUrl(channel.URI?.spec || '');
      const nowMs = Date.now();
      const alt = this.#altStacks.get(channelId);
      const frames = alt?.frames?.length ? alt.frames : captureCurrentStackFrames();
      const hasGesture = Boolean(channel.loadInfo?.hasValidUserGestureActivation);
      const { stepId, attribution } = attributeBrowserEvent({
        activeSyncStep: this.#currentSyncStep(),
        lastStep: this.#lastStep,
        nowMs,
        hasValidUserGestureActivation: hasGesture,
        stackFrames: frames,
      });
      this.#emit({
        source: 'browser',
        ...(stepId ? { stepId } : {}),
        kind: 'network.response',
        data: {
          channelId,
          method: String(channel.requestMethod || 'GET').slice(0, 16),
          url: urlInfo.url,
          origin: urlInfo.origin,
          path: urlInfo.path,
          queryRedacted: urlInfo.queryRedacted,
          failed: true,
          status: 0,
          errorCode: Number.isFinite(channel.status) ? channel.status : null,
          attribution,
        },
      });
      return;
    }

    if (this.#seenOpeningChannels.has(channelId)) return;
    this.#seenOpeningChannels.add(channelId);
    if (this.#seenOpeningChannels.size > 1000) {
      const first = this.#seenOpeningChannels.values().next().value;
      this.#seenOpeningChannels.delete(first);
    }

    const nowMs = Date.now();
    const alt = this.#altStacks.get(channelId);
    const liveFrames = captureCurrentStackFrames();
    const stackFrames = liveFrames.length ? liveFrames : (alt?.frames || []);
    const loadInfo = channel.loadInfo;
    const hasGesture = Boolean(loadInfo?.hasValidUserGestureActivation);
    const { stepId, attribution } = attributeBrowserEvent({
      activeSyncStep: this.#currentSyncStep(),
      lastStep: this.#lastStep,
      nowMs,
      hasValidUserGestureActivation: hasGesture,
      stackFrames,
    });

    const urlInfo = sanitizeUrl(channel.URI?.spec || '');
    const resourceType = contentPolicyName(loadInfo?.externalContentPolicyType);
    const fromMemoryCache = topic === 'http-on-resource-cache-response';

    this.#emit({
      source: 'browser',
      ...(stepId ? { stepId } : {}),
      kind: 'network.request',
      data: {
        channelId,
        method: String(channel.requestMethod || 'GET').slice(0, 16),
        url: urlInfo.url,
        origin: urlInfo.origin,
        path: urlInfo.path,
        queryRedacted: urlInfo.queryRedacted,
        resourceType,
        isTopDocument: loadInfo?.isTopLevelLoad === true,
        ...(fromMemoryCache ? { fromCache: true } : {}),
        attribution,
      },
    });
  }
}
