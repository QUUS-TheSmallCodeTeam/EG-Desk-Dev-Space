// Browser cards closed while a sign-in, an Await, a download or an Agent's work still runs (flag EGDESK_BROWSER_BACKGROUND_LIVE, default off): which closes ask, which pages are held and for how long, and what of them may be shown.
// Pure state only: no DOM, no storage and no browser globals. The screen moves the page out of sight and closes it (onDisposeEntry); what is held lives in this window's memory and is never written down.
import { extractErrorText } from './EGDeskErrorText.sys.mjs';
import { setSystemTimeout, clearSystemTimeout } from './EGDeskSystemTimer.sys.mjs';

export const DEFAULT_MAX_BACKGROUND_BROWSERS = 4;
export const MAX_ENTRIES = DEFAULT_MAX_BACKGROUND_BROWSERS;
export const DEFAULT_BACKGROUND_TTL_MS = 10 * 60 * 1000;
export const PROTECTED_RECHECK_MS = 60 * 1000;
export const HARD_MAX_PROTECTED_TTL_MS = 60 * 60 * 1000;

/** Why a page is held, the most pressing first. */
export const CLOSE_REASONS = Object.freeze(['await-oauth', 'auth-login', 'download', 'agent-work', 'manual']);
/** Why a held page was closed. */
export const EVICT_REASONS = Object.freeze(['capacity', 'ttl-expired', 'hard-ttl-expired', 'explicit-kill', 'kill-all', 'thread-forgotten', 'popup-self-closed', 'flag-off', 'desk-restore', 'unload']);

const TITLE_MAX = 64;
const TITLE_READ_MAX = 1024; // a page may name itself with a megabyte
const ADDRESS_IN_TEXT = /[a-z][a-z0-9+.-]*:\/\/\S*/gi;
const QUERY_IN_WORD = /[?#]\S*=\S*$/;
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

const addressOf = uri => { try { return typeof uri === 'string' ? new URL(uri) : null; } catch { return null; } };
/** The site alone, of a web page: never its path, query, fragment or sign-in part. */
function siteOf(uri) {
  const url = addressOf(uri);
  return url?.protocol === 'https:' || url?.protocol === 'http:' ? { origin: url.origin, host: url.host } : null;
}

// ---- closing

// Only the web and the empty page a popup starts with can go on out of sight: the browser's own pages and files are not moved.
const canMove = uri => uri == null || uri === '' || uri === 'about:blank' || siteOf(uri) !== null;

/** Whether closing this card asks first. Off, a page at rest, or one that cannot be kept: it closes as it always did. Only an exact true counts as work that runs. */
export function classifyBrowserClosePolicy(signals = {}) {
  const on = signals?.featureEnabled === true, runs = name => on && signals[name] === true;
  const reasons = [
    runs('hasActiveAwait') && 'await-oauth',
    (runs('isAuthLogin') || runs('isSigninLinked')) && 'auth-login',
    runs('hasActiveDownload') && 'download',
    runs('hasAgentWork') && 'agent-work',
  ].filter(Boolean);
  const canKeepBackground = on && signals.isNativeBrowser !== false && canMove(signals.uri);
  const prompt = canKeepBackground && reasons.length > 0;
  return {
    mode: prompt ? 'confirm-keep-or-close' : 'immediate-close',
    prompt,
    canKeepBackground,
    reasons,
    primaryReason: reasons[0] ?? null,
    opaque: Boolean(signals?.isPrivateBrowsing || signals?.isAuthLogin || signals?.isSigninLinked),
  };
}
export const shouldPromptBackgroundClose = signals => classifyBrowserClosePolicy(signals).prompt;

// ---- what may be shown

/** A page names itself, and a page without a name goes by its address: whatever of an address or a credential is in there is taken out. */
function titleOf(title, host) {
  const plain = (typeof title === 'string' ? title.slice(0, TITLE_READ_MAX) : '').replace(/[\t\r\n]+/g, ' ').replace(UNSEEN, '');
  const words = plain.replace(ADDRESS_IN_TEXT, address => siteOf(address)?.host ?? '').split(/\s+/)
    .map(word => host && word.startsWith(`${host}/`) ? host : word.replace(QUERY_IN_WORD, ''));
  return extractErrorText(words.join(' ')).slice(0, TITLE_MAX).replace(/[\ud800-\udbff]$/, '').trim() || host || '브라우저';
}

/** What a list or a log may say of a held page. A private page or a sign-in says only that it is one. */
export function redactBackgroundBrowserMeta(meta = {}) {
  const privateBrowsing = Boolean(meta?.privateBrowsing);
  const authOpaque = Boolean(meta?.authOpaque || meta?.codexRole === 'auth' || meta?.signinSessionId);
  const opaque = privateBrowsing || authOpaque, site = opaque ? null : siteOf(meta?.uri);
  return {
    opaque,
    privateBrowsing,
    authOpaque,
    displayTitle: privateBrowsing ? '비공개 브라우저' : authOpaque ? '로그인 진행 중' : titleOf(meta?.title, site?.host),
    displayHost: site?.host ?? '',
    publicOrigin: site?.origin ?? null,
  };
}

// ---- holding

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CARD_ID_MAX = 256;
const cardIdOf = value => typeof value === 'string' && value.trim() !== '' && value.length <= CARD_ID_MAX && value.search(UNSEEN) < 0 && !PROTO_KEYS.has(value) ? value : null;
const textOf = value => typeof value === 'string' && value !== '' ? value : null;
const oneOf = (list, value, otherwise) => list.includes(value) ? value : otherwise;
const within = (value, low, high, otherwise) => Number.isFinite(value) ? Math.min(high, Math.max(low, Math.trunc(value))) : otherwise;
/** The words in a list or a Set. They come from the window, whose Set is not this module's: they are read, never tested for their type. */
const textsOf = values => { try { return [...new Set(typeof values === 'string' ? [values] : Array.from(values ?? []))].filter(textOf); } catch { return []; } };
const contextOf = browser => { try { return browser.browsingContext ?? null; } catch { return null; } };
/** Tells the screen. What goes wrong there, now or later, stops nothing here. */
function tell(listener, ...args) { try { Promise.resolve(listener?.(...args)).catch(() => {}); } catch { /* the screen's own trouble */ } }

function entryOf(input, runtimeId, at, ttlMs, hardMs) {
  const { privateBrowsing, authOpaque, opaque } = redactBackgroundBrowserMeta(input);
  const uri = textOf(input.uri) ?? '';
  const history = Array.isArray(input.history) ? input.history.filter(textOf) : [];
  if (!history.length && uri) history.push(uri);
  const hardExpiresAt = at + hardMs, last = Math.max(0, history.length - 1), contextId = contextOf(input.browser)?.id;
  return {
    runtimeId,
    cardId: input.cardId,
    openerCardId: cardIdOf(input.openerCardId),
    browser: input.browser,
    slot: input.slot ?? null,
    browsingContextId: Number.isFinite(contextId) ? contextId : null,
    uri,
    internalOrigin: privateBrowsing ? null : siteOf(uri)?.origin ?? null, // a private page is never found by its site
    title: textOf(input.title) ?? '',
    history,
    historyIndex: within(input.historyIndex, 0, last, last),
    sourceRef: input.sourceRef ?? null,
    browserIdentity: input.browserIdentity ?? null,
    codexRole: textOf(input.codexRole),
    codexAuthSessionId: textOf(input.codexAuthSessionId),
    signinSessionId: textOf(input.signinSessionId),
    privateBrowsing,
    authOpaque,
    opaque,
    reason: oneOf(CLOSE_REASONS, input.reason, 'manual'),
    boundClientThreadIds: textsOf(input.boundClientThreadIds),
    boardId: textOf(input.boardId),
    detachedAt: at,
    expiresAt: Math.min(at + ttlMs, hardExpiresAt),
    hardExpiresAt,
    lastActivityAt: at,
    protected: false,
    detachListeners: typeof input.detachListeners === 'function' ? input.detachListeners : null,
  };
}

/**
 * The pages held out of sight. isProtected(entry) says whether work still runs in one: such a page is never closed to make room, and outlives its ten minutes until the work ends or the hour is up.
 * Every page leaves once: given back whole (takeForReattach) or closed (onDisposeEntry(entry, reason), after its detachListeners). onChange(event, summary) carries ids and counts only.
 */
export function createBrowserRuntimePool(opts = {}) {
  const { now = Date.now, isProtected, onDisposeEntry, onChange, setTimer = setSystemTimeout, clearTimer = clearSystemTimeout, schedule = setTimer, cancel = clearTimer } = opts ?? {};
  const maxEntries = within(opts?.maxEntries, 1, 16, MAX_ENTRIES);
  const ttlMs = within(opts?.ttlMs, 1000, HARD_MAX_PROTECTED_TTL_MS, DEFAULT_BACKGROUND_TTL_MS);
  const recheckMs = within(opts?.protectedRecheckMs, 1, HARD_MAX_PROTECTED_TTL_MS, PROTECTED_RECHECK_MS);
  const hardMs = within(opts?.hardMaxProtectedMs, 1, HARD_MAX_PROTECTED_TTL_MS, HARD_MAX_PROTECTED_TTL_MS);
  const records = new Map(); // runtimeId -> { entry, ring, timer, dueAt }, the oldest first
  let disposed = false, count = 0, seen = -Infinity;

  const held = () => [...records.values()];
  const holds = record => records.get(record.entry.runtimeId) === record;
  const find = id => records.get(id) ?? held().find(record => record.entry.cardId === id) ?? null;
  /** The time, which never goes back: a clock that was set back, or cannot be read, keeps no page longer. */
  function clock() {
    let at = NaN;
    try { at = now(); } catch { /* unreadable */ }
    if (Number.isFinite(at)) seen = Math.max(seen, at);
    else if (seen === -Infinity) seen = Date.now();
    return seen;
  }
  const stats = () => ({ size: records.size, maxEntries, protectedCount: held().filter(record => record.entry.protected).length, disposed });
  const changed = (event, { runtimeId, cardId }, more) => tell(onChange, event, { runtimeId, cardId, ...more, ...stats() });
  const endFrom = (entry, at) => Math.min(at + ttlMs, entry.hardExpiresAt); // its usual time, from when its work ends

  function publicItem(entry, at = clock()) {
    const { runtimeId, cardId, openerCardId, reason, detachedAt } = entry;
    const expiresAt = entry.protected ? endFrom(entry, at) : entry.expiresAt;
    return { runtimeId, cardId, openerCardId, ...redactBackgroundBrowserMeta(entry), reason, protected: entry.protected, detachedAt, expiresAt, remainingMs: Math.max(0, expiresAt - at) };
  }

  function disarm(record) {
    if (record.ring) tell(cancel, record.timer);
    record.ring = null;
  }
  function arm(record, at) {
    const { entry } = record, firstLook = entry.detachedAt + ttlMs;
    const dueAt = entry.protected ? Math.min(at < firstLook ? firstLook : at + recheckMs, entry.hardExpiresAt) : entry.expiresAt;
    if (record.ring && record.dueAt === dueAt) return;
    disarm(record);
    const ring = () => {
      if (record.ring !== ring || !holds(record)) return; // cleared too late to stay silent
      record.ring = null;
      seen = Math.max(clock(), dueAt); // it rang: that much time has gone by, whatever the clock says
      settle(record, seen);
    };
    try { record.timer = schedule(ring, Math.max(0, dueAt - at)); record.ring = ring; record.dueAt = dueAt; } catch { /* closed at the next look instead */ }
  }

  function release(record) {
    disarm(record);
    return records.delete(record.entry.runtimeId);
  }
  function evict(record, reason) {
    if (!holds(record) || !release(record)) return false; // a listener was here first
    const { entry } = record, { detachListeners } = entry;
    entry.detachListeners = null;
    tell(detachListeners);
    tell(onDisposeEntry, entry, reason);
    changed('disposed', entry, { reason });
    return true;
  }
  const evictAll = (list, reason) => list.filter(record => evict(record, reason)).map(record => record.entry.runtimeId);

  // Not knowing is no reason to end a sign-in: it counts as running, and the hour still ends it.
  function worksIn(entry) {
    if (typeof isProtected !== 'function') return false;
    try { return isProtected(entry) === true; } catch { return true; }
  }
  /** Looks at one page as it is now: closes it when its time is up, else sets the next look. Says whether its work began or ended. */
  function settle(record, at = clock()) {
    const { entry } = record, before = entry.protected, works = worksIn(entry);
    if (!holds(record)) return false;
    entry.protected = works;
    if (works || before) entry.expiresAt = endFrom(entry, at);
    if (at >= (works ? entry.hardExpiresAt : entry.expiresAt)) evict(record, works ? 'hard-ttl-expired' : 'ttl-expired');
    else arm(record, at);
    return before !== works;
  }
  function settleAll() {
    const turned = held().filter(record => settle(record)), { protectedCount } = stats();
    for (const record of turned) if (holds(record)) changed('protection', record.entry);
    return { changed: turned.length, protectedCount };
  }

  /**
   * Takes a page in. The screen moves the page only after ok, so a page that is refused was never held and nobody is told to close it.
   * isProtected and onDisposeEntry may call back in here: what they may have changed is asked again after them, and nothing of theirs runs between that and the page being held.
   */
  function admit(input) {
    const cardId = cardIdOf(input?.cardId), browser = input?.browser;
    const refusal = () => disposed ? 'POOL_DISPOSED' : !cardId ? 'INVALID_CARD_ID' : !browser || typeof browser !== 'object' ? 'INVALID_BROWSER' : hasCardId(cardId) ? 'DUPLICATE_CARD_ID' : null;
    const isFull = () => records.size >= maxEntries;
    const noRoom = () => ({ ok: false, code: 'POOL_FULL_PROTECTED', maxEntries, protectedCount: stats().protectedCount });
    let code = refusal();
    if (code) return { ok: false, code };
    settleAll(); // whose work ended or began is asked before room is made
    const at = clock(), runtimeId = `brt-${++count}-${Math.trunc(at).toString(36)}`, entry = entryOf(input, runtimeId, at, ttlMs, hardMs);
    entry.protected = worksIn(entry);
    code = refusal();
    if (!code && isFull()) {
      const oldest = held().find(record => !record.entry.protected);
      if (!oldest) return noRoom();
      evict(oldest, 'capacity');
      code = refusal();
    }
    if (code) return { ok: false, code };
    if (isFull()) return noRoom(); // the room went to another meanwhile: no second page is closed for this one
    const record = { entry, ring: null, timer: null, dueAt: 0 };
    records.set(runtimeId, record);
    arm(record, at);
    changed('admitted', entry);
    return { ok: true, runtimeId, item: publicItem(entry, at) };
  }

  /** The page itself and all that puts its card back, once. */
  function takeForReattach(id) {
    const record = disposed ? null : find(id);
    if (!record) return { ok: false, code: disposed ? 'POOL_DISPOSED' : 'NOT_FOUND' };
    release(record);
    changed('taken', record.entry);
    return { ok: true, entry: record.entry };
  }

  /** Where the page went while out of sight. As in a card in view, a new address drops the old title and what was ahead in the history. */
  function updateLocation(id, place) {
    const entry = find(id)?.entry;
    if (!entry) return false;
    const uri = textOf(place?.uri) ?? entry.uri, moved = uri !== entry.uri;
    const title = typeof place?.title === 'string' ? place.title : moved ? '' : entry.title;
    if (!moved && title === entry.title) return true;
    if (moved && entry.history[entry.historyIndex] !== uri) {
      entry.history = [...entry.history.slice(0, entry.historyIndex + 1), uri];
      entry.historyIndex = entry.history.length - 1;
    }
    Object.assign(entry, { uri, title, internalOrigin: entry.privateBrowsing ? null : siteOf(uri)?.origin ?? null, lastActivityAt: clock() });
    changed('location', entry);
    return true;
  }

  const newest = test => held().reverse().find(record => test(record.entry))?.entry ?? null;
  const shown = entry => entry ? publicItem(entry) : null;
  /** The page an Await waits for: its card, else a popup that card opened, else the site. */
  function findForGate(gate) {
    const cardId = cardIdOf(gate?.cardId), origin = siteOf(gate?.origin)?.origin;
    return shown((cardId && (newest(entry => entry.cardId === cardId) ?? newest(entry => entry.openerCardId === cardId))) || (origin ? newest(entry => entry.internalOrigin === origin) : null));
  }
  const findByCodexAuthSession = id => shown(textOf(id) && newest(entry => entry.codexAuthSessionId === id));
  /** Inside this window only: the page as it is held, for its downloads and its listeners. */
  function findByBrowsingContext(context) {
    if (!context) return null;
    return newest(({ browser, browsingContextId }) => {
      const current = contextOf(browser);
      return current === context || Number.isFinite(context.id) && (context.id === current?.id || context.id === browsingContextId);
    });
  }

  function kill(id, reason) {
    const record = find(id), said = oneOf(EVICT_REASONS, reason, 'explicit-kill');
    return record && evict(record, said) ? { ok: true, runtimeId: record.entry.runtimeId, reason: said } : { ok: false };
  }
  const killAll = reason => evictAll(held(), oneOf(EVICT_REASONS, reason, 'kill-all')).length;
  /** A talk that is forgotten takes its pages with it, whatever still runs in them. */
  function disposeByThreadKeys(keys, reason) {
    const gone = new Set(textsOf(keys));
    return evictAll(held().filter(record => record.entry.boundClientThreadIds.some(id => gone.has(id))), oneOf(EVICT_REASONS, reason, 'thread-forgotten'));
  }
  function disposeUnprotected(reason) {
    settleAll();
    return evictAll(held().filter(record => !record.entry.protected), oneOf(EVICT_REASONS, reason, 'desk-restore'));
  }
  function dispose(reason) {
    disposed = true;
    return evictAll(held(), oneOf(EVICT_REASONS, reason, 'unload')).length;
  }
  function hasCardId(cardId) { return held().some(record => record.entry.cardId === cardId); }

  return {
    admit, takeForReattach, updateLocation, refreshProtections: settleAll, findForGate, findByCodexAuthSession, findByBrowsingContext,
    kill, killAll, disposeByThreadKeys, disposeUnprotected, dispose,
    listPublic() { const at = clock(); return held().reverse().map(record => publicItem(record.entry, at)); },
    hasCardId, size: () => records.size, stats,
    // Shorter names for the same four.
    take: takeForReattach, terminate: kill, terminateAll: killAll, terminateByThread: disposeByThreadKeys,
  };
}
