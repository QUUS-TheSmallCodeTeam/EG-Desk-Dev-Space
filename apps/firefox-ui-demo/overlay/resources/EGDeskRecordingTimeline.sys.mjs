// Lane P6c: Chrome-side coordinator for recording-synchronized timeline logging.
// Temporary module/flag names (임시 이름).
//
// Lifecycle:
//   - Requires BOTH EGDESK_SCREEN_RECORDING (master gate) AND the temporary timeline flag.
//   - Dormant until a P6a recording session starts via:
//       * window CustomEvent('egdesk-recording-state', { detail: { state, id, startedAtMs, dir } })
//       * OR bridge broadcast { type: 'recording', state, id, startedAtMs, dir }
//   - No standalone enable/start option exists independent of recording.
//   - Immediately detaches actors, NetworkObserver, DOM listeners, flushes pending events,
//     and closes any fallback writer when recording stops.

import {
  RECORDING_STATE_DOM_EVENT,
  RECORDING_TIMELINE_ACTOR_NAME,
  RECORDING_TIMELINE_FLAG,
  RECORDING_TIMELINE_INGEST_PATH,
  RECORDING_TIMELINE_PREF,
  SCREEN_RECORDING_FLAG,
  SCREEN_RECORDING_PREF,
  buildTimelineEntry,
  describeTouchedElement,
  formatTimelineJsonlLine,
  isPrefFlagOn,
  isRecordingActiveState,
  isRecordingStopState,
  isSafeAbsoluteDir,
  isSafeRecordingId,
  normalizeRecordingSessionEvent,
  sanitizeHeaders,
  sanitizeUrl,
} from './EGDeskRecordingTimelineCore.sys.mjs';
import { registerTimelineParentController } from './EGDeskRecordingTimelineParent.sys.mjs';

const FLUSH_INTERVAL_MS = 250;
const FLUSH_BATCH_SIZE = 40;
const CHANNEL_ATTR_LIMIT = 1500;

let actorRegistered = false;

function ensureTimelineActor() {
  if (actorRegistered) return true;
  try {
    const { ActorManagerParent } = ChromeUtils.importESModule('resource://gre/modules/ActorManagerParent.sys.mjs');
    ActorManagerParent.addJSWindowActors({
      [RECORDING_TIMELINE_ACTOR_NAME]: {
        parent: {
          esModuleURI: 'chrome://userchrome/content/EGDeskRecordingTimelineParent.sys.mjs',
        },
        child: {
          esModuleURI: 'chrome://userchrome/content/EGDeskRecordingTimelineChild.sys.mjs',
          events: {
            DOMWindowCreated: {},
          },
        },
        allFrames: false,
        remoteTypes: ['web', 'file'],
        safeForUntrustedWebProcess: true,
      },
    });
    actorRegistered = true;
    return true;
  } catch (err) {
    const msg = err?.message || String(err);
    if (/already|duplicate|exists/i.test(msg)) {
      actorRegistered = true;
      return true;
    }
    return false;
  }
}

function readPrefValue(prefs, name) {
  if (!prefs) return '';
  try {
    const t = prefs.getPrefType(name);
    if (t === prefs.PREF_BOOL) return prefs.getBoolPref(name);
    if (t === prefs.PREF_INT) return prefs.getIntPref(name);
    if (t === prefs.PREF_STRING) return prefs.getStringPref(name);
  } catch {}
  return '';
}

function cardElementFromNode(node) {
  if (!node || typeof node !== 'object') return null;
  const el = node.nodeType === 1 ? node : node.parentElement;
  return el?.closest?.('.egd-canvas-card') || null;
}

function cardKindOf(card) {
  if (!card?.classList) return 'card';
  if (card.classList.contains('egd-browser-card')) return 'browser';
  if (card.classList.contains('egd-terminal-card')) return 'terminal';
  if (card.classList.contains('egd-file-card')) return 'file';
  if (card.classList.contains('egd-chat-card')) return 'chat';
  return 'card';
}

function safeChromeTargetInfo(target, event) {
  const el = target?.nodeType === 1 ? target : target?.parentElement;
  if (!el) return { tag: 'chrome' };
  const attr = name => {
    try { return el.getAttribute?.(name) || ''; } catch { return ''; }
  };
  return {
    tag: String(el.localName || el.tagName || 'element').toLowerCase(),
    id: attr('id'),
    name: attr('name'),
    role: attr('role'),
    inputType: el.localName === 'input' ? attr('type') || 'text' : '',
    autocomplete: attr('autocomplete'),
    placeholder: attr('placeholder'),
    ariaLabel: attr('aria-label'),
    sensitiveAttr: el.hasAttribute?.('data-sensitive') === true,
    privateAttr: el.hasAttribute?.('data-private') === true,
    key: event?.type === 'keydown' ? String(event.key || '') : '',
  };
}

function joinPath(dir, fileName) {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return `${dir.replace(/[\\/]+$/, '')}${sep}${fileName}`;
}

function readEnvValue(env, name) {
  if (!env) return '';
  try {
    if (typeof env.get === 'function') return String(env.get(name) || '');
    return String(env[name] || '');
  } catch {}
  return '';
}

/**
 * Checks whether chrome-side timeline logging is allowed by BOTH:
 *   1) EGDESK_SCREEN_RECORDING (master gate: env or pref)
 *   2) Temporary timeline flag (EGDESK_RECORDING_TIMELINE env or egdesk.recordingTimeline pref)
 */
export function isChromeRecordingTimelineEnabled({
  prefs = globalThis.Services?.prefs,
  env = globalThis.Services?.env,
  bridgeCapabilities = null,
} = {}) {
  const timelineOn = isPrefFlagOn(readPrefValue(prefs, RECORDING_TIMELINE_PREF))
    || readEnvValue(env, RECORDING_TIMELINE_FLAG) === 'on'
    || bridgeCapabilities?.recordingTimeline === true;
  if (!timelineOn) return false;
  const screenRecordingOn = isPrefFlagOn(readPrefValue(prefs, SCREEN_RECORDING_PREF))
    || readEnvValue(env, SCREEN_RECORDING_FLAG) === 'on'
    || bridgeCapabilities?.screenRecording === true;
  return screenRecordingOn;
}

/**
 * Creates a chrome-side timeline controller bound to a single Desk window.
 *
 * deps:
 *   window, document, IOUtils?, fetch?, bridgeUrl?, prefs?,
 *   now?, setTimeout?, clearTimeout?,
 *   isEnabled?() -> boolean,
 *   ensureActor?() -> boolean,
 *   createNetworkObserver?(opts) -> { setSaveRequestAndResponseBodies?, destroy() }
 */
export function createRecordingTimelineController(deps = {}) {
  const win = deps.window;
  const doc = deps.document;
  const io = deps.IOUtils ?? globalThis.IOUtils ?? null;
  const fetchFn = deps.fetch ?? (typeof win?.fetch === 'function' ? win.fetch.bind(win) : globalThis.fetch);
  const resolveBridgeUrl = deps.bridgeUrl || (u => u);
  const now = deps.now || (() => Date.now());
  const setTimer = deps.setTimeout || (win?.setTimeout ? win.setTimeout.bind(win) : setTimeout);
  const clearTimer = deps.clearTimeout || (win?.clearTimeout ? win.clearTimeout.bind(win) : clearTimeout);
  const checkEnabled = deps.isEnabled || (() => isChromeRecordingTimelineEnabled({ prefs: deps.prefs, env: deps.env }));
  const registerActor = deps.ensureActor || ensureTimelineActor;

  let session = null; // { id, dir, filePath, startedAtMs, stepSeq, cardSeq, cardPrefixes, bcToCard, channelAttribution, queue, flushTimer, writeChain, writerMode, closed }
  let unregisterParent = null;
  let networkObserver = null;
  let canvasObserver = null;
  let deskPointerListener = null;
  let deskKeyListener = null;
  let domRecordingListener = null;
  let unloadListener = null;
  let lastActiveCardId = null;

  const isActive = () => Boolean(session && !session.closed);

  function cardPrefixFor(s, cardId) {
    let prefix = s.cardPrefixes.get(cardId);
    if (!prefix) {
      s.cardSeq += 1;
      prefix = `step-b${s.cardSeq}`;
      s.cardPrefixes.set(cardId, prefix);
    }
    return prefix;
  }

  function nextDeskStepId(s) {
    s.stepSeq += 1;
    return `step-d-${s.stepSeq}`;
  }

  function scanBrowserCards(s) {
    const cards = doc?.querySelectorAll?.('.egd-browser-card') || [];
    for (const card of cards) {
      activateBrowserCard(s, card);
    }
  }

  function activateBrowserCard(s, card) {
    if (!s || s.closed || !card?.isConnected || !card.id) return;
    const browser = card._xulBrowser || card.querySelector?.('browser');
    const bc = browser?.browsingContext;
    const bcId = bc?.id;
    if (Number.isFinite(bcId)) {
      s.bcToCard.set(bcId, card.id);
    }
    const cwg = bc?.currentWindowGlobal;
    if (!cwg) return;
    try {
      const actor = cwg.getActor(RECORDING_TIMELINE_ACTOR_NAME);
      actor.sendAsyncMessage('EGDeskRecordingTimeline:Start', {
        id: s.id,
        cardId: card.id,
        stepPrefix: cardPrefixFor(s, card.id),
        startedAtMs: s.startedAtMs,
      });
    } catch {}
  }

  function deactivateBrowserCards() {
    const cards = doc?.querySelectorAll?.('.egd-browser-card') || [];
    for (const card of cards) {
      const browser = card._xulBrowser || card.querySelector?.('browser');
      const cwg = browser?.browsingContext?.currentWindowGlobal;
      if (!cwg) continue;
      try {
        const actor = cwg.getActor(RECORDING_TIMELINE_ACTOR_NAME);
        actor.sendAsyncMessage('EGDeskRecordingTimeline:Stop', {});
      } catch {}
    }
  }

  function notifyCardExternalStep(card, stepId, trigger) {
    if (!isActive() || !card?.classList?.contains?.('egd-browser-card')) return;
    const browser = card._xulBrowser || card.querySelector?.('browser');
    const cwg = browser?.browsingContext?.currentWindowGlobal;
    if (!cwg) return;
    try {
      const actor = cwg.getActor(RECORDING_TIMELINE_ACTOR_NAME);
      actor.sendAsyncMessage('EGDeskRecordingTimeline:BeginExternalStep', {
        stepId,
        trigger,
        atMs: now(),
      });
    } catch {}
  }

  function queueEntry(s, raw) {
    if (!s || s.closed) return;
    let entry;
    try {
      entry = buildTimelineEntry({
        startedAtMs: s.startedAtMs,
        wallMs: raw.wallMs ?? now(),
        source: raw.source,
        cardId: raw.cardId ?? null,
        stepId: raw.stepId,
        kind: raw.kind,
        data: raw.data,
      });
    } catch {
      return;
    }
    s.queue.push(entry);
    if (s.queue.length >= FLUSH_BATCH_SIZE) {
      void flushSession(s);
    } else if (!s.flushTimer) {
      s.flushTimer = setTimer(() => {
        s.flushTimer = null;
        void flushSession(s);
      }, FLUSH_INTERVAL_MS);
    }
  }

  async function writeLocalJsonl(s, entries) {
    if (!io || !entries.length) return;
    const text = entries.map(formatTimelineJsonlLine).join('');
    const bytes = new TextEncoder().encode(text);
    if (!s.dirEnsured) {
      await io.makeDirectory(s.dir, { createAncestors: true, ignoreExisting: true });
      s.dirEnsured = true;
    }
    await io.write(s.filePath, bytes, { mode: 'appendOrCreate' });
  }

  function flushSession(s, { allowWhenClosing = false } = {}) {
    if (!s) return Promise.resolve();
    if (s.closed && !allowWhenClosing) return s.writeChain;
    if (s.flushTimer) {
      clearTimer(s.flushTimer);
      s.flushTimer = null;
    }
    if (!s.queue.length) return s.writeChain;
    const batch = s.queue.splice(0, s.queue.length);
    s.writeChain = s.writeChain.then(async () => {
      if (s.writerMode === 'off') return;
      if (s.writerMode === 'local') {
        await writeLocalJsonl(s, batch);
        return;
      }
      if (typeof fetchFn === 'function') {
        try {
          const url = resolveBridgeUrl(`http://127.0.0.1:39218${RECORDING_TIMELINE_INGEST_PATH}`);
          const resp = await fetchFn(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: s.id, events: batch }),
          });
          if (resp.ok) {
            s.writerMode = 'bridge';
            return;
          }
          if (resp.status === 404) {
            // Bridge has EGDESK_SCREEN_RECORDING or EGDESK_RECORDING_TIMELINE OFF -> do nothing!
            s.writerMode = 'off';
            return;
          }
          if (resp.status === 409 && s.triggerOrigin === 'dom') {
            // Standalone P6a CustomEvent fixture without bridge recording session -> local IOUtils fallback
            s.writerMode = 'local';
            await writeLocalJsonl(s, batch);
            return;
          }
        } catch {
          if (s.triggerOrigin === 'dom' && io) {
            s.writerMode = 'local';
            await writeLocalJsonl(s, batch);
          }
        }
      } else if (s.triggerOrigin === 'dom' && io) {
        s.writerMode = 'local';
        await writeLocalJsonl(s, batch);
      }
    }).catch(() => {});
    return s.writeChain;
  }

  function startParentNetworkObserver(s) {
    const factory = deps.createNetworkObserver || (opts => {
      const { NetworkObserver } = ChromeUtils.importESModule(
        'resource://devtools/shared/network-observer/NetworkObserver.sys.mjs'
      );
      const obs = new NetworkObserver(opts);
      if (typeof obs.setSaveRequestAndResponseBodies === 'function') {
        obs.setSaveRequestAndResponseBodies(false);
      }
      return obs;
    });

    try {
      networkObserver = factory({
        decodeResponseBodies: false,
        collectSecurityInfo: false,
        bodyLimit: 0,
        ignoreChannelFunction: channel => {
          if (!isActive() || session !== s) return true;
          try {
            const loadInfo = channel?.loadInfo;
            if (!loadInfo) return true;
            const match =
              s.bcToCard.has(loadInfo.browsingContextID) ||
              s.bcToCard.has(loadInfo.topBrowsingContextID) ||
              s.bcToCard.has(loadInfo.frameBrowsingContextID);
            return !match;
          } catch {
            return true;
          }
        },
        onNetworkEvent: (_networkEvent, channel) => {
          const loadInfo = channel?.loadInfo;
          const cardId =
            s.bcToCard.get(loadInfo?.browsingContextID) ||
            s.bcToCard.get(loadInfo?.topBrowsingContextID) ||
            s.bcToCard.get(loadInfo?.frameBrowsingContextID) ||
            null;
          let channelId = '';
          let method = 'GET';
          let rawUrl = '';
          try {
            channelId = String(channel.channelId ?? '');
            method = String(channel.requestMethod || 'GET').slice(0, 16);
            rawUrl = channel.URI?.spec || '';
          } catch {}
          const urlInfo = sanitizeUrl(rawUrl);
          const meta = {
            status: null,
            statusText: '',
            contentType: null,
            fromCache: false,
            emitted: false,
          };
          const emitResponse = timingMs => {
            if (meta.emitted || !isActive() || session !== s || !cardId) return;
            meta.emitted = true;
            const attrInfo = channelId ? s.channelAttribution.get(channelId) : null;
            if (channelId) s.channelAttribution.delete(channelId);
            queueEntry(s, {
              source: 'browser',
              cardId,
              ...(attrInfo?.stepId ? { stepId: attrInfo.stepId } : {}),
              kind: 'network.response',
              data: {
                channelId,
                method,
                url: urlInfo.url,
                origin: urlInfo.origin,
                path: urlInfo.path,
                queryRedacted: urlInfo.queryRedacted,
                status: meta.status,
                ...(meta.statusText ? { statusText: meta.statusText } : {}),
                ...(meta.contentType ? { contentType: meta.contentType } : {}),
                ...(meta.fromCache ? { fromCache: true } : {}),
                ...(Number.isFinite(timingMs) ? { timingMs: Math.round(timingMs) } : {}),
                ...(attrInfo?.attribution ? { attribution: attrInfo.attribution } : {}),
              },
            });
          };
          // Metadata-only owner: ignores request/response bodies, cookies, and auth headers completely.
          return {
            addRequestHeaders() {},
            addRequestCookies() {},
            addRequestPostData() {},
            addRawHeaders() {},
            addResponseHeaders(info) {
              try {
                const safe = sanitizeHeaders(info?.headers || info);
                if (safe['content-type']) meta.contentType = safe['content-type'];
              } catch {}
            },
            addResponseCookies() {},
            addResponseStart(info) {
              const ch = info?.channel || channel;
              if (info && typeof info === 'object') {
                const rawStatus = info.status ?? ch?.responseStatus;
                const code = Number(rawStatus);
                meta.status = Number.isFinite(code) ? code : null;
                const rawText = info.statusText ?? ch?.responseStatusText ?? '';
                meta.statusText = typeof rawText === 'string' ? rawText.slice(0, 64) : '';
                if (info.fromCache) meta.fromCache = true;
              }
              try {
                if (!meta.contentType && ch?.contentType) {
                  meta.contentType = String(ch.contentType).slice(0, 120);
                }
              } catch {}
            },
            addCacheDetails(info) {
              if (info && typeof info === 'object') meta.fromCache = true;
            },
            addResponseCache() { meta.fromCache = true; },
            addResponseContent() {},
            addResponseContentComplete() {},
            addSecurityInfo() {},
            addServerTimings() {},
            addServiceWorkerTimings() {},
            addEventTimings(totalTime) {
              emitResponse(Number(totalTime));
            },
          };
        },
      });
    } catch {
      networkObserver = null;
    }
  }

  function stopParentNetworkObserver() {
    if (!networkObserver) return;
    try { networkObserver.destroy(); } catch {}
    networkObserver = null;
  }

  function attachDeskListeners(s) {
    const layer = doc?.getElementById?.('egd-canvas-layer') || doc;
    if (!layer) return;

    deskPointerListener = event => {
      if (!isActive() || session !== s || event.isTrusted !== true) return;
      const card = cardElementFromNode(event.target);
      if (!card?.id) return;
      const kind = cardKindOf(card);
      // Clicking inside a browser card's XUL <browser> is handled synchronously in the content process actor.
      const isBrowserContentTarget = event.target?.localName === 'browser' && kind === 'browser';
      const selectedChanged = lastActiveCardId !== card.id;
      lastActiveCardId = card.id;

      if (selectedChanged || !isBrowserContentTarget) {
        const stepId = nextDeskStepId(s);
        queueEntry(s, {
          source: 'desk',
          cardId: card.id,
          stepId,
          kind: selectedChanged ? 'card.select' : 'step.start',
          data: {
            actor: 'human',
            trigger: selectedChanged ? 'card-select' : 'pointer',
            cardKind: kind,
            element: describeTouchedElement(safeChromeTargetInfo(event.target, event), event.type),
          },
        });
        if (kind === 'browser' && selectedChanged) {
          notifyCardExternalStep(card, stepId, 'card-select');
        }
      }
    };

    deskKeyListener = event => {
      if (!isActive() || session !== s || event.isTrusted !== true) return;
      const card = cardElementFromNode(event.target);
      if (!card?.id) return;
      const kind = cardKindOf(card);
      if (event.target?.localName === 'browser' && kind === 'browser') return;
      const stepId = nextDeskStepId(s);
      queueEntry(s, {
        source: 'desk',
        cardId: card.id,
        stepId,
        kind: 'step.start',
        data: {
          actor: 'human',
          trigger: 'key',
          cardKind: kind,
          element: describeTouchedElement(safeChromeTargetInfo(event.target, event), 'keydown'),
        },
      });
    };

    try { layer.addEventListener('pointerdown', deskPointerListener, { capture: true, passive: true }); } catch {}
    try { layer.addEventListener('keydown', deskKeyListener, { capture: true, passive: true }); } catch {}

    if (typeof win?.MutationObserver === 'function' && layer.nodeType === 1) {
      try {
        canvasObserver = new win.MutationObserver(() => {
          if (isActive() && session === s) scanBrowserCards(s);
        });
        canvasObserver.observe(layer, { childList: true, subtree: false });
      } catch {
        canvasObserver = null;
      }
    }
  }

  function detachDeskListeners() {
    const layer = doc?.getElementById?.('egd-canvas-layer') || doc;
    if (layer && deskPointerListener) {
      try { layer.removeEventListener('pointerdown', deskPointerListener, { capture: true }); } catch {}
    }
    if (layer && deskKeyListener) {
      try { layer.removeEventListener('keydown', deskKeyListener, { capture: true }); } catch {}
    }
    deskPointerListener = null;
    deskKeyListener = null;
    if (canvasObserver) {
      try { canvasObserver.disconnect(); } catch {}
      canvasObserver = null;
    }
  }

  const parentControllerCallbacks = {
    onChildActorReady(actor, info) {
      if (!isActive() || !session || !info?.cardId) return;
      if (Number.isFinite(info.bcId)) session.bcToCard.set(info.bcId, info.cardId);
      if (Number.isFinite(info.topBcId)) session.bcToCard.set(info.topBcId, info.cardId);
      try {
        actor.sendAsyncMessage('EGDeskRecordingTimeline:Start', {
          id: session.id,
          cardId: info.cardId,
          stepPrefix: cardPrefixFor(session, info.cardId),
          startedAtMs: session.startedAtMs,
        });
      } catch {}
    },
    onBrowserActorEvent(info, payload) {
      if (!isActive() || !session) return;
      if (payload.sessionId && payload.sessionId !== session.id) return;
      if (payload.kind === 'network.request' && payload.data?.channelId) {
        session.channelAttribution.set(String(payload.data.channelId), {
          stepId: payload.stepId,
          attribution: payload.data.attribution,
        });
        if (session.channelAttribution.size > CHANNEL_ATTR_LIMIT) {
          const oldest = session.channelAttribution.keys().next().value;
          session.channelAttribution.delete(oldest);
        }
      }
      queueEntry(session, {
        wallMs: payload.wallMs ?? now(),
        source: payload.source === 'desk' ? 'desk' : 'browser',
        cardId: info.cardId,
        stepId: payload.stepId,
        kind: payload.kind,
        data: payload.data,
      });
    },
  };

  async function startSession(detail, triggerOrigin = 'dom') {
    if (!checkEnabled()) return { ok: false, reason: 'disabled' };
    if (!isSafeRecordingId(detail.id) || !isSafeAbsoluteDir(detail.dir)) {
      return { ok: false, reason: 'invalid-session' };
    }
    if (session && !session.closed && session.id === detail.id) {
      return { ok: true, id: session.id, deduplicated: true };
    }
    if (session && !session.closed) {
      await stopSession(session.id, 'replaced');
    }

    registerActor();
    const s = {
      id: detail.id,
      dir: detail.dir,
      filePath: joinPath(detail.dir, `${detail.id}.timeline.jsonl`),
      startedAtMs: detail.startedAtMs,
      triggerOrigin,
      stepSeq: 0,
      cardSeq: 0,
      cardPrefixes: new Map(),
      bcToCard: new Map(),
      channelAttribution: new Map(),
      queue: [],
      flushTimer: null,
      writeChain: Promise.resolve(),
      writerMode: 'auto', // 'auto' | 'bridge' | 'local' | 'off'
      dirEnsured: false,
      closed: false,
    };
    session = s;
    lastActiveCardId = null;

    unregisterParent = registerTimelineParentController(parentControllerCallbacks);
    scanBrowserCards(s);
    startParentNetworkObserver(s);
    attachDeskListeners(s);

    queueEntry(s, {
      wallMs: s.startedAtMs,
      source: 'desk',
      cardId: null,
      kind: 'recording.start',
      data: { recordingId: s.id, startedAtMs: s.startedAtMs },
    });

    return { ok: true, id: s.id, filePath: s.filePath };
  }

  async function stopSession(id = null, reason = 'stopped') {
    const s = session;
    if (!s || s.closed) return { ok: false, reason: 'not-recording' };
    if (id && s.id !== id) return { ok: false, reason: 'id-mismatch' };

    // Stop all listeners & actors immediately before flushing final bookend line
    detachDeskListeners();
    stopParentNetworkObserver();
    deactivateBrowserCards();
    if (unregisterParent) {
      unregisterParent();
      unregisterParent = null;
    }

    queueEntry(s, {
      wallMs: now(),
      source: 'desk',
      cardId: null,
      kind: 'recording.stop',
      data: { recordingId: s.id, reason: String(reason || 'stopped').slice(0, 64) },
    });

    s.closed = true;
    await flushSession(s, { allowWhenClosing: true });
    if (session === s) session = null;
    return { ok: true, id: s.id, filePath: s.filePath, writerMode: s.writerMode };
  }

  function handleRecordingState(raw, triggerOrigin = 'dom') {
    const ev = normalizeRecordingSessionEvent(raw, now());
    if (!ev) return Promise.resolve({ ok: false, reason: 'invalid-event' });
    if (isRecordingActiveState(ev.state)) {
      return startSession(ev, triggerOrigin);
    }
    if (isRecordingStopState(ev.state)) {
      return stopSession(ev.id || null, ev.state);
    }
    return Promise.resolve({ ok: false, reason: 'ignored-state' });
  }

  function attachWindowListeners() {
    if (!win || domRecordingListener) return;
    domRecordingListener = event => {
      void handleRecordingState(event?.detail, 'dom');
    };
    unloadListener = () => {
      if (isActive()) void stopSession(session?.id, 'window-unload');
    };
    try { win.addEventListener(RECORDING_STATE_DOM_EVENT, domRecordingListener); } catch {}
    try { win.addEventListener('unload', unloadListener, { once: true }); } catch {}
  }

  function destroy() {
    if (win && domRecordingListener) {
      try { win.removeEventListener(RECORDING_STATE_DOM_EVENT, domRecordingListener); } catch {}
    }
    if (win && unloadListener) {
      try { win.removeEventListener('unload', unloadListener); } catch {}
    }
    domRecordingListener = null;
    unloadListener = null;
    return stopSession(session?.id || null, 'destroyed');
  }

  return {
    attachWindowListeners,
    onRecordingEvent: (raw, origin = 'bridge') => handleRecordingState(raw, origin),
    onBrowserActorEvent: (info, payload) => parentControllerCallbacks.onBrowserActorEvent(info, payload),
    notifyCardExternalStep,
    active: isActive,
    status: () => (session ? { id: session.id, filePath: session.filePath, closed: session.closed, writerMode: session.writerMode } : null),
    flush: () => (session ? flushSession(session) : Promise.resolve()),
    destroy,
  };
}
