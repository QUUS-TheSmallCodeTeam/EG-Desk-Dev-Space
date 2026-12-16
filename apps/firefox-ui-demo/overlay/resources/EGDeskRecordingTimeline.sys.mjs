// Lane P6c: Chrome-side coordinator for recording-synchronized timeline logging.
// Temporary module/flag names (임시 이름).
//
// Lifecycle:
//   - Requires BOTH the master flag EGDESK_SCREEN_RECORDING (env 'on' or bridge capability
//     screenRecording === true; the egdesk.screenRecording pref alone is NOT enough) AND the
//     temporary timeline flag. When off, nothing is attached: no JSWindowActor, no
//     NetworkObserver, no listeners.
//   - Dormant until a P6a recording session starts via:
//       * window CustomEvent('egdesk-recording-state', { detail: { state, id, startedAtMs, dir } })
//       * OR bridge broadcast { type: 'recording', state, id, startedAtMs, dir }
//     Only state/status 'started' starts; every other value stops (Lane P6S-b contract).
//   - No standalone enable/start option exists independent of recording.
//   - Single writer: the bridge. Entries are POSTed to the bridge ingest route; while the bridge
//     session is not open yet (409) they wait briefly in memory, then are dropped. Nothing is
//     written locally. A bridge 404 (timeline off at the bridge) stops the session.
//   - On stop (or window unload): detaches desk listeners from the exact object they were
//     attached to, destroys the NetworkObserver, tells content actors to stop, and unregisters
//     the JSWindowActor once no session in any window still needs it.

import {
  RECORDING_STATE_DOM_EVENT,
  RECORDING_TIMELINE_ACTOR_NAME,
  RECORDING_TIMELINE_CONSOLE_TEXT_FLAG,
  RECORDING_TIMELINE_CONSOLE_TEXT_PREF,
  RECORDING_TIMELINE_FLAG,
  RECORDING_TIMELINE_INGEST_PATH,
  RECORDING_TIMELINE_PREF,
  SCREEN_RECORDING_FLAG,
  buildTimelineEntry,
  createKeyInputCoalescer,
  describeTouchedElement,
  isPrefFlagOn,
  isRecordingActiveState,
  isSafeAbsoluteDir,
  isSafeRecordingId,
  normalizeRecordingSessionEvent,
  parseFiniteInt,
  sanitizeHeaders,
  sanitizeUrl,
} from './EGDeskRecordingTimelineCore.sys.mjs';
import { registerTimelineParentController } from './EGDeskRecordingTimelineParent.sys.mjs';
import { setSystemTimeout, clearSystemTimeout } from './EGDeskSystemTimer.sys.mjs';

const FLUSH_INTERVAL_MS = 250;
const FLUSH_BATCH_SIZE = 40;
const FLUSH_MAX_POST_BATCH = 200; // Matches bridge INGEST_MAX_EVENTS
const QUEUE_MAX_ENTRIES = 2000;
const CHANNEL_ATTR_LIMIT = 1500;
const MAX_CHROME_ANCESTOR_WALK = 64;
// 임시 이름 (Lane P6S-b): in-memory wait while the bridge session is not open yet (409 / unreachable).
export const PENDING_MAX_ENTRIES = 400;
export const PENDING_MAX_AGE_MS = 10_000;
const PENDING_RETRY_MS = 500;

// Module-wide actor registration shared by every window's controller (ref-counted).
let actorUsers = 0;
let actorRegistered = false;

function actorOptions() {
  return {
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
  };
}

function registerTimelineActor() {
  if (actorRegistered) return true;
  try {
    const { ActorManagerParent } = ChromeUtils.importESModule('resource://gre/modules/ActorManagerParent.sys.mjs');
    ActorManagerParent.addJSWindowActors({ [RECORDING_TIMELINE_ACTOR_NAME]: actorOptions() });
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

function unregisterTimelineActor() {
  if (!actorRegistered) return;
  try { ChromeUtils.unregisterWindowActor(RECORDING_TIMELINE_ACTOR_NAME); } catch {}
  actorRegistered = false;
}

/** Default acquire: registers the actor for the first active session in any window. */
function acquireTimelineActor() {
  actorUsers += 1;
  if (registerTimelineActor()) return true;
  actorUsers = Math.max(0, actorUsers - 1);
  return false;
}

/** Default release: unregisters the actor when the last active session ends. */
function releaseTimelineActor() {
  actorUsers = Math.max(0, actorUsers - 1);
  if (actorUsers === 0) unregisterTimelineActor();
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
  if (!target || typeof target !== 'object') return { tag: 'chrome' };
  let readError = false;
  let el = null;
  try {
    el = target.nodeType === 1 ? target : target.parentElement;
  } catch {
    return { tag: 'chrome', sensitiveAttr: true };
  }
  if (!el || typeof el !== 'object') return { tag: 'chrome' };
  const safeStr = v => {
    if (typeof v === 'string') return v;
    if (v === null || v === undefined || typeof v === 'symbol') return '';
    try { return String(v); } catch { return ''; }
  };
  const attr = (node, name) => {
    try {
      const v = node.getAttribute?.(name);
      return v == null ? '' : safeStr(v);
    } catch {
      readError = true;
      return '';
    }
  };
  const hasAttr = (node, name) => {
    try {
      return node.hasAttribute?.(name) === true;
    } catch {
      readError = true;
      return false;
    }
  };
  let tag = 'element';
  try {
    const raw = safeStr(el.localName || el.tagName || 'element').toLowerCase();
    const colon = raw.lastIndexOf(':');
    tag = (colon >= 0 ? raw.slice(colon + 1) : raw) || 'element';
  } catch {
    readError = true;
  }
  let propType = '';
  try {
    if (typeof el.type === 'string') propType = el.type.toLowerCase();
  } catch {
    readError = true;
  }
  const attrType = tag === 'input' ? attr(el, 'type').toLowerCase() : '';
  const inputType = tag === 'input' ? (propType === 'password' || attrType === 'password' ? 'password' : (attrType || propType || 'text')) : '';

  let sensitiveAttr = hasAttr(el, 'data-sensitive')
    || attr(el, 'data-egd-sensitive-input') === 'true'
    || attr(el, 'data-codex-role') === 'auth';
  let privateAttr = hasAttr(el, 'data-private');
  try {
    if (el.dataset?.egdSensitiveInput === 'true' || el.dataset?.codexRole === 'auth') sensitiveAttr = true;
  } catch {
    readError = true;
  }

  if (!sensitiveAttr && !privateAttr && !readError) {
    const seen = new Set([el]);
    let cur = el;
    for (let depth = 0; depth < MAX_CHROME_ANCESTOR_WALK; depth++) {
      let parent = null;
      try { parent = cur.parentElement || cur.parentNode || cur.host || null; } catch { readError = true; break; }
      if (!parent || typeof parent !== 'object') break;
      if (seen.has(parent)) { readError = true; break; }
      seen.add(parent);
      if (hasAttr(parent, 'data-sensitive') || attr(parent, 'data-egd-sensitive-input') === 'true' || attr(parent, 'data-codex-role') === 'auth') {
        sensitiveAttr = true;
        break;
      }
      if (hasAttr(parent, 'data-private')) {
        privateAttr = true;
        break;
      }
      try {
        if (parent.dataset?.egdSensitiveInput === 'true' || parent.dataset?.codexRole === 'auth') {
          sensitiveAttr = true;
          break;
        }
      } catch {
        readError = true;
        break;
      }
      cur = parent;
    }
  }

  let key = '';
  try {
    if (event?.type === 'keydown' && !sensitiveAttr && !readError) key = safeStr(event.key);
  } catch {
    readError = true;
  }
  return {
    tag,
    id: attr(el, 'id'),
    name: attr(el, 'name'),
    role: attr(el, 'role'),
    inputType,
    autocomplete: attr(el, 'autocomplete'),
    placeholder: attr(el, 'placeholder'),
    ariaLabel: attr(el, 'aria-label'),
    sensitiveAttr: sensitiveAttr || readError,
    privateAttr,
    key: (sensitiveAttr || readError) ? '' : key,
  };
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
 *   1) Master flag EGDESK_SCREEN_RECORDING (default off): env 'on' OR bridge capability
 *      screenRecording === true. The egdesk.screenRecording pref alone does NOT count.
 *   2) Temporary timeline flag (EGDESK_RECORDING_TIMELINE env, egdesk.recordingTimeline pref,
 *      or bridge capability recordingTimeline === true).
 */
export function isChromeRecordingTimelineEnabled(opts) {
  const {
    prefs = globalThis.Services?.prefs,
    env = globalThis.Services?.env,
    bridgeCapabilities = null,
  } = opts && typeof opts === 'object' ? opts : {};
  const masterOn = readEnvValue(env, SCREEN_RECORDING_FLAG) === 'on'
    || bridgeCapabilities?.screenRecording === true;
  if (!masterOn) return false;
  return isPrefFlagOn(readPrefValue(prefs, RECORDING_TIMELINE_PREF))
    || readEnvValue(env, RECORDING_TIMELINE_FLAG) === 'on'
    || bridgeCapabilities?.recordingTimeline === true;
}

/**
 * 임시 이름 (Lane TLREDACT2): opt-in debug gate for redacted console/js.error body text (default off).
 * Inactive unless chrome recording timeline itself is enabled.
 */
export function isChromeRecordingTimelineConsoleTextEnabled(opts) {
  const {
    prefs = globalThis.Services?.prefs,
    env = globalThis.Services?.env,
    bridgeCapabilities = null,
  } = opts && typeof opts === 'object' ? opts : {};
  if (!isChromeRecordingTimelineEnabled({ prefs, env, bridgeCapabilities })) return false;
  return isPrefFlagOn(readPrefValue(prefs, RECORDING_TIMELINE_CONSOLE_TEXT_PREF))
    || readEnvValue(env, RECORDING_TIMELINE_CONSOLE_TEXT_FLAG) === 'on';
}

/**
 * Creates a chrome-side timeline controller bound to a single Desk window.
 *
 * deps:
 *   window, document, fetch?, bridgeUrl?, prefs?, env?, bridgeCapabilities?() -> object,
 *   now?, setTimeout?, clearTimeout?,
 *   isEnabled?() -> boolean,
 *   ensureActor?() -> boolean      (acquire; default ref-counted JSWindowActor registration)
 *   releaseActor?() -> void        (release; default unregisters when the last session ends)
 *   createNetworkObserver?(opts) -> { setSaveRequestAndResponseBodies?, destroy() }
 * (deps.IOUtils is ignored: the chrome side never writes the timeline file itself.)
 */
export function createRecordingTimelineController(rawDeps) {
  const deps = rawDeps && typeof rawDeps === 'object' ? rawDeps : {};
  const win = deps.window;
  const doc = deps.document;
  const fetchFn = Object.hasOwn(deps, 'fetch')
    ? deps.fetch
    : (typeof win?.fetch === 'function' ? win.fetch.bind(win) : globalThis.fetch);
  const resolveBridgeUrl = deps.bridgeUrl || (u => u);
  const rawNow = typeof deps.now === 'function' ? deps.now : (() => Date.now());
  const now = () => {
    try {
      const n = rawNow();
      if (typeof n === 'number' && Number.isFinite(n)) return n;
    } catch {}
    return Date.now();
  };
  const setTimer = deps.setTimeout || (typeof win?.setTimeout === 'function' ? win.setTimeout.bind(win) : setSystemTimeout);
  const clearTimer = deps.clearTimeout || (typeof win?.clearTimeout === 'function' ? win.clearTimeout.bind(win) : clearSystemTimeout);
  const safeClearTimer = t => {
    if (t == null) return;
    try { clearTimer(t); } catch {}
  };
  const checkEnabled = deps.isEnabled || (() => isChromeRecordingTimelineEnabled({
    prefs: deps.prefs,
    env: deps.env,
    bridgeCapabilities: typeof deps.bridgeCapabilities === 'function' ? deps.bridgeCapabilities() : null,
  }));
  const checkConsoleTextEnabled = deps.isConsoleTextEnabled || (() => isChromeRecordingTimelineConsoleTextEnabled({
    prefs: deps.prefs,
    env: deps.env,
    bridgeCapabilities: typeof deps.bridgeCapabilities === 'function' ? deps.bridgeCapabilities() : null,
  }));
  const acquireActor = deps.ensureActor || acquireTimelineActor;
  const releaseActor = deps.releaseActor || (deps.ensureActor ? () => {} : releaseTimelineActor);

  let session = null; // { id, dir, startedAtMs, stepSeq, cardSeq, cardPrefixes, bcToCard, channelAttribution, queue, pending, pendingSinceMs, flushTimer, writeChain, writerMode, closed, actorHeld }
  let unregisterParent = null;
  let networkObserver = null;
  let canvasObserver = null;
  let deskPointerListener = null;
  let deskKeyListener = null;
  let deskListenerTarget = null;
  let domRecordingListener = null;
  let unloadListener = null;
  let sessionUnloadListener = null;
  let lastActiveCardId = null;
  let bridgeOffId = null;
  let destroyed = false;
  let lifecycleGen = 0;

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
        includeConsoleText: s.includeConsoleText === true,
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
        includeConsoleText: s.includeConsoleText === true,
      });
    } catch {
      return;
    }
    if (s.queue.length >= QUEUE_MAX_ENTRIES) {
      const overflow = (s.queue.length - QUEUE_MAX_ENTRIES) + 1;
      s.queue.splice(0, overflow);
      s.droppedCount += overflow;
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

  /**
   * Keeps entries the bridge could not take yet (session not open: 409, or unreachable) in memory
   * for a short while. Bounded by PENDING_MAX_ENTRIES and PENDING_MAX_AGE_MS; past either bound
   * (or when the session ends) they are dropped. Never written anywhere else.
   */
  function holdPending(s, failedBatch, { drainQueue = false } = {}) {
    if (!s.pendingSinceMs) s.pendingSinceMs = now();
    // Preserve exact order: failedBatch (oldest) -> existing s.pending -> queued newer entries.
    if (failedBatch.length) s.pending.unshift(...failedBatch);
    if (drainQueue && s.queue.length) s.pending.push(...s.queue.splice(0, s.queue.length));
    if (s.pending.length > PENDING_MAX_ENTRIES) {
      s.droppedCount += s.pending.length - PENDING_MAX_ENTRIES;
      s.pending.splice(0, s.pending.length - PENDING_MAX_ENTRIES);
    }
    if (now() - s.pendingSinceMs > PENDING_MAX_AGE_MS) {
      dropPending(s);
      return;
    }
    if (!s.closed && !s.flushTimer) {
      s.flushTimer = setTimer(() => {
        s.flushTimer = null;
        void flushSession(s);
      }, PENDING_RETRY_MS);
    }
  }

  function dropPending(s) {
    s.droppedCount += s.pending.length;
    s.pending = [];
    s.pendingSinceMs = 0;
  }

  function flushSession(s, { allowWhenClosing = false } = {}) {
    if (!s) return Promise.resolve();
    if (s.closed && !allowWhenClosing) return s.writeChain;
    if (s.flushTimer) {
      safeClearTimer(s.flushTimer);
      s.flushTimer = null;
    }
    if (!s.queue.length && !s.pending.length) return s.writeChain;
    s.writeChain = s.writeChain.then(async () => {
      while (s.pending.length || s.queue.length) {
        // Pending (older) entries go first so order is kept; cap each POST at FLUSH_MAX_POST_BATCH.
        const fromPending = s.pending.splice(0, FLUSH_MAX_POST_BATCH);
        const room = FLUSH_MAX_POST_BATCH - fromPending.length;
        const fromQueue = room > 0 ? s.queue.splice(0, room) : [];
        const batch = fromPending.length && fromQueue.length
          ? [...fromPending, ...fromQueue]
          : (fromPending.length ? fromPending : fromQueue);
        if (!batch.length) return;
        if (s.writerMode === 'off') {
          s.droppedCount += batch.length;
          continue;
        }
        if (typeof fetchFn !== 'function') {
          // No bridge: nothing records (single writer is the bridge).
          s.droppedCount += batch.length;
          continue;
        }
        let resp = null;
        try {
          const url = resolveBridgeUrl(`http://127.0.0.1:39218${RECORDING_TIMELINE_INGEST_PATH}`);
          resp = await fetchFn(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: s.id, events: batch }),
          });
        } catch {
          resp = null;
        }
        if (resp?.ok) {
          s.writerMode = 'bridge';
          if (!s.pending.length) s.pendingSinceMs = 0;
          continue;
        }
        if (resp?.status === 404) {
          // Timeline (or the master flag) is off at the bridge: stop observing entirely.
          // Not awaited: stopSession's final flush chains after this callback.
          s.writerMode = 'off';
          s.droppedCount += batch.length;
          if (!s.closed) void stopSession(s.id, 'bridge-off');
          return;
        }
        if (s.closed) {
          // Final flush after stop: whatever the bridge refuses now is dropped.
          s.droppedCount += batch.length;
          continue;
        }
        // 409 (bridge session not open yet), other errors, or unreachable: wait briefly in memory.
        holdPending(s, batch, { drainQueue: true });
        return;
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
          let loadInfo = null;
          try { loadInfo = channel?.loadInfo || null; } catch {}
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
                ...(Number.isFinite(timingMs) && timingMs >= 0 ? { timingMs: Math.round(timingMs) } : {}),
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
                meta.status = parseFiniteInt(rawStatus);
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
    // Remember the exact object: detach must use it, not a fresh lookup (the layer can be replaced).
    deskListenerTarget = layer;
    s.keyCoalescer = createKeyInputCoalescer();
    s.knownCardIds = new Set();
    try {
      for (const existing of doc?.querySelectorAll?.('.egd-canvas-card') || []) {
        if (existing?.id) s.knownCardIds.add(existing.id);
      }
    } catch {}

    deskPointerListener = event => {
      let isTrusted = false;
      let target = null;
      let evType = 'pointerdown';
      try {
        isTrusted = event?.isTrusted === true;
        target = event?.target;
        evType = typeof event?.type === 'string' && event.type ? event.type : 'pointerdown';
      } catch {
        return;
      }
      if (!isActive() || session !== s || !isTrusted) return;
      let card = null;
      try { card = cardElementFromNode(target); } catch { return; }
      if (!card?.id) return;
      const kind = cardKindOf(card);
      // Clicking inside a browser card's XUL <browser> is handled synchronously in the content process actor.
      let isBrowserContentTarget = false;
      try { isBrowserContentTarget = target?.localName === 'browser' && kind === 'browser'; } catch {}
      const selectedChanged = lastActiveCardId !== card.id;
      lastActiveCardId = card.id;

      const targetInfo = safeChromeTargetInfo(target, event);
      const touched = describeTouchedElement(targetInfo, evType);

      if (selectedChanged || !isBrowserContentTarget) {
        const stepId = nextDeskStepId(s);
        s.keyCoalescer?.notePointerOrFormEvent({
          eventType: evType,
          targetRef: target,
          targetKey: `${card.id}:${touched.selectorHint}`,
          sensitiveField: touched.sensitiveField,
          stepId,
        });
        queueEntry(s, {
          source: 'desk',
          cardId: card.id,
          stepId,
          kind: selectedChanged ? 'card.select' : 'step.start',
          data: {
            actor: 'human',
            trigger: selectedChanged ? 'card-select' : 'pointer',
            cardKind: kind,
            element: touched,
          },
        });
        if (kind === 'browser' && selectedChanged) {
          notifyCardExternalStep(card, stepId, 'card-select');
        }
      } else {
        s.keyCoalescer?.notePointerOrFormEvent({
          eventType: evType,
          targetRef: target,
          targetKey: `${card.id}:${touched.selectorHint}`,
          sensitiveField: false,
          stepId: null,
        });
      }
    };

    deskKeyListener = event => {
      let isTrusted = false;
      let target = null;
      let evKey = '';
      let ctrlKey = false;
      let metaKey = false;
      let altKey = false;
      let isComposing = false;
      let keyCode = 0;
      let which = 0;
      try {
        isTrusted = event?.isTrusted === true;
        target = event?.target;
        evKey = typeof event?.key === 'string' ? event.key : '';
        ctrlKey = event?.ctrlKey === true;
        metaKey = event?.metaKey === true;
        altKey = event?.altKey === true;
        isComposing = event?.isComposing === true;
        keyCode = event?.keyCode;
        which = event?.which;
      } catch {
        return;
      }
      if (!isActive() || session !== s || !isTrusted) return;
      if (isComposing || keyCode === 229 || which === 229 || evKey === 'Process') return;
      let card = null;
      try { card = cardElementFromNode(target); } catch { return; }
      if (!card?.id) return;
      const kind = cardKindOf(card);
      try { if (target?.localName === 'browser' && kind === 'browser') return; } catch {}
      const targetInfo = safeChromeTargetInfo(target, event);
      const touched = describeTouchedElement(targetInfo, 'keydown');
      const decision = s.keyCoalescer.handleKeydown({
        targetRef: target,
        targetKey: `${card.id}:${touched.selectorHint}`,
        sensitiveField: touched.sensitiveField,
        key: evKey,
        ctrlKey,
        metaKey,
        altKey,
        nowMs: now(),
        allocStepId: () => nextDeskStepId(s),
      });
      if (!decision.emit) return;
      const element = decision.reason === 'sensitive-entry'
        ? describeTouchedElement({ ...targetInfo, key: '' }, 'sensitive-input')
        : decision.reason === 'typing-burst-start'
          ? describeTouchedElement({ ...targetInfo, key: '' }, 'typing')
          : touched;
      queueEntry(s, {
        source: 'desk',
        cardId: card.id,
        stepId: decision.stepId,
        kind: 'step.start',
        data: {
          actor: 'human',
          trigger: decision.trigger,
          cardKind: kind,
          element,
        },
      });
    };

    try { layer.addEventListener('pointerdown', deskPointerListener, { capture: true, passive: true }); } catch {}
    try { layer.addEventListener('keydown', deskKeyListener, { capture: true, passive: true }); } catch {}

    if (typeof win?.MutationObserver === 'function' && layer.nodeType === 1) {
      try {
        canvasObserver = new win.MutationObserver(records => {
          if (!isActive() || session !== s) return;
          for (const rec of records || []) {
            for (const node of rec.addedNodes || []) {
              if (node?.nodeType === 1 && node.classList?.contains?.('egd-canvas-card') && node.id && !s.knownCardIds.has(node.id)) {
                s.knownCardIds.add(node.id);
                queueEntry(s, {
                  source: 'desk',
                  cardId: node.id,
                  stepId: nextDeskStepId(s),
                  kind: 'card.open',
                  data: {
                    trigger: 'canvas-add',
                    cardKind: cardKindOf(node),
                  },
                });
              }
            }
          }
          scanBrowserCards(s);
        });
        canvasObserver.observe(layer, { childList: true, subtree: false });
      } catch {
        canvasObserver = null;
      }
    }
  }

  function detachDeskListeners() {
    const layer = deskListenerTarget;
    if (layer && deskPointerListener) {
      try { layer.removeEventListener('pointerdown', deskPointerListener, { capture: true }); } catch {}
    }
    if (layer && deskKeyListener) {
      try { layer.removeEventListener('keydown', deskKeyListener, { capture: true }); } catch {}
    }
    deskListenerTarget = null;
    deskPointerListener = null;
    deskKeyListener = null;
    session?.keyCoalescer?.reset?.();
    if (canvasObserver) {
      try { canvasObserver.disconnect(); } catch {}
      canvasObserver = null;
    }
  }

  const parentControllerCallbacks = {
    window: win || null,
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
          includeConsoleText: session.includeConsoleText === true,
        });
      } catch {}
    },
    onBrowserActorEvent(info, payload) {
      if (!isActive() || !session || !payload || typeof payload !== 'object' || !info || typeof info !== 'object') return;
      let sessionId;
      let kind;
      let data;
      let stepId;
      let wallMs;
      let source;
      let cardId;
      try {
        sessionId = payload.sessionId;
        kind = payload.kind;
        data = payload.data;
        stepId = payload.stepId;
        wallMs = payload.wallMs;
        source = payload.source;
        cardId = info.cardId;
      } catch {
        return;
      }
      if (sessionId && sessionId !== session.id) return;
      if (kind === 'network.request' && data?.channelId) {
        session.channelAttribution.set(String(data.channelId), {
          stepId,
          attribution: data.attribution,
        });
        if (session.channelAttribution.size > CHANNEL_ATTR_LIMIT) {
          const oldest = session.channelAttribution.keys().next().value;
          session.channelAttribution.delete(oldest);
        }
      }
      queueEntry(session, {
        wallMs: wallMs ?? now(),
        source: source === 'desk' ? 'desk' : 'browser',
        cardId,
        stepId,
        kind,
        data,
      });
    },
  };

  async function startSession(detail, triggerOrigin = 'dom') {
    if (destroyed) return { ok: false, reason: 'destroyed' };
    // Flag off: return before anything is attached (no actor, no observer, no listeners).
    if (!checkEnabled()) return { ok: false, reason: 'disabled' };
    if (!isSafeRecordingId(detail.id) || !isSafeAbsoluteDir(detail.dir)) {
      return { ok: false, reason: 'invalid-session' };
    }
    if (session && !session.closed && session.id === detail.id) {
      return { ok: true, id: session.id, deduplicated: true };
    }
    if (bridgeOffId && bridgeOffId === detail.id) {
      // The bridge already answered 404 for this recording: do not observe it again.
      return { ok: false, reason: 'bridge-off' };
    }
    const myGen = ++lifecycleGen;
    if (session && !session.closed) {
      await stopSession(session.id, 'replaced', { fromStart: true });
    }
    if (destroyed) return { ok: false, reason: 'destroyed' };
    if (myGen !== lifecycleGen) {
      if (session && !session.closed && session.id === detail.id) {
        return { ok: true, id: session.id, deduplicated: true };
      }
      return { ok: false, reason: 'superseded' };
    }

    // Defensive cleanup before re-attaching in case any prior resource remained.
    detachDeskListeners();
    stopParentNetworkObserver();
    detachSessionUnload();
    if (unregisterParent) {
      const fn = unregisterParent;
      unregisterParent = null;
      try { fn(); } catch {}
    }

    const actorHeld = acquireActor() === true;
    const includeConsoleText = checkConsoleTextEnabled() === true;
    const s = {
      id: detail.id,
      dir: detail.dir,
      startedAtMs: detail.startedAtMs,
      includeConsoleText,
      triggerOrigin,
      ...(typeof detail.userInitiated === 'boolean' ? { userInitiated: detail.userInitiated } : {}),
      stepSeq: 0,
      cardSeq: 0,
      cardPrefixes: new Map(),
      bcToCard: new Map(),
      channelAttribution: new Map(),
      queue: [],
      pending: [],
      pendingSinceMs: 0,
      droppedCount: 0,
      flushTimer: null,
      writeChain: Promise.resolve(),
      writerMode: 'auto', // 'auto' | 'bridge' | 'off' (single writer: the bridge)
      actorHeld,
      closed: false,
    };
    session = s;
    lastActiveCardId = null;

    unregisterParent = registerTimelineParentController(parentControllerCallbacks);
    scanBrowserCards(s);
    startParentNetworkObserver(s);
    attachDeskListeners(s);
    attachSessionUnload(s);

    queueEntry(s, {
      wallMs: s.startedAtMs,
      source: 'desk',
      cardId: null,
      kind: 'recording.start',
      data: {
        recordingId: s.id,
        startedAtMs: s.startedAtMs,
        ...(typeof detail.userInitiated === 'boolean' ? { userInitiated: detail.userInitiated } : {}),
      },
    });

    return { ok: true, id: s.id };
  }

  /** Closing the Desk window stops the session (NetworkObserver, actor, listeners released). */
  function attachSessionUnload(s) {
    if (!win || typeof win.addEventListener !== 'function') return;
    sessionUnloadListener = () => {
      if (session === s && !s.closed) void stopSession(s.id, 'window-unload');
      else detachSessionUnload();
    };
    try { win.addEventListener('unload', sessionUnloadListener, { once: true }); } catch {}
  }

  function detachSessionUnload() {
    if (win && sessionUnloadListener) {
      try { win.removeEventListener('unload', sessionUnloadListener); } catch {}
    }
    sessionUnloadListener = null;
  }

  async function stopSession(id = null, reason = 'stopped', { fromStart = false } = {}) {
    if (!fromStart) lifecycleGen += 1;
    const s = session;
    if (!s || s.closed) return { ok: false, reason: 'not-recording' };
    if (id && s.id !== id) return { ok: false, reason: 'id-mismatch' };
    if (reason === 'bridge-off') bridgeOffId = s.id;

    // Stop all listeners & actors immediately before flushing final bookend line
    detachDeskListeners();
    stopParentNetworkObserver();
    deactivateBrowserCards();
    detachSessionUnload();
    if (unregisterParent) {
      const fn = unregisterParent;
      unregisterParent = null;
      try { fn(); } catch {}
    }
    if (s.actorHeld) {
      s.actorHeld = false;
      try { releaseActor(); } catch {}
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
    if (s.flushTimer) {
      safeClearTimer(s.flushTimer);
      s.flushTimer = null;
    }
    dropPending(s);
    s.channelAttribution?.clear?.();
    s.knownCardIds?.clear?.();
    if (session === s) session = null;
    return { ok: true, id: s.id, writerMode: s.writerMode, dropped: s.droppedCount };
  }

  function handleRecordingState(raw, triggerOrigin = 'dom') {
    const ev = normalizeRecordingSessionEvent(raw, now());
    if (!ev) return Promise.resolve({ ok: false, reason: 'invalid-event' });
    // Contract: only 'started' starts; every other value stops.
    if (isRecordingActiveState(ev.state)) {
      return startSession(ev, triggerOrigin);
    }
    return stopSession(ev.id || null, ev.state);
  }

  function attachWindowListeners() {
    if (destroyed || !win || domRecordingListener) return;
    // Flag off: attach nothing at all.
    if (!checkEnabled()) return;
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
    destroyed = true;
    lifecycleGen += 1;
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
    status: () => (session ? { id: session.id, closed: session.closed, writerMode: session.writerMode, pending: session.pending.length } : null),
    /** Test/diagnostic view of what is attached right now (all zero when idle or flag off). */
    attachments: () => ({
      networkObserver: networkObserver ? 1 : 0,
      deskListeners: (deskPointerListener ? 1 : 0) + (deskKeyListener ? 1 : 0),
      canvasObserver: canvasObserver ? 1 : 0,
      parentController: unregisterParent ? 1 : 0,
      sessionUnload: sessionUnloadListener ? 1 : 0,
    }),
    flush: () => (session ? flushSession(session) : Promise.resolve()),
    destroy,
  };
}
