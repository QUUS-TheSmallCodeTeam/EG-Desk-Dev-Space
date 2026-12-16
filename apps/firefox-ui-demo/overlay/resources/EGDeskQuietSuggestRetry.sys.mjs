// Z-S9 (G2-03; flag EGDESK_QUIET_SUGGEST_RETRY, capability quietSuggestRetry, default off):
// Pure policy and deterministic background retry controller for composer context
// suggestions. When enabled:
//   - Never renders a failure banner or error message in the composer.
//   - Retries transient failures (network/timeout/408/429/5xx) silently up to a
//     bounded limit with short backoff, never retrying AbortError or stale work.
//   - Cancels pending retry timers and aborts in-flight requests immediately on
//     new input, newer suggest requests, thread switch, disconnect, or unload.

export const QUIET_SUGGEST_RETRY_FLAG = 'EGDESK_QUIET_SUGGEST_RETRY';
export const QUIET_SUGGEST_RETRY_CAPABILITY = 'quietSuggestRetry';
export const DEFAULT_QUIET_SUGGEST_MAX_RETRIES = 1;
export const DEFAULT_QUIET_SUGGEST_RETRY_DELAYS_MS = Object.freeze([350, 750]);

const NON_RETRYABLE_CODES = Object.freeze(new Set([
  'ABORT_ERR',
  'IDENTITY_REQUIRED',
  'ACCOUNT_CHANGED',
  'LOGIN_REQUIRED',
  'CONTEXT_LOOPBACK_REQUIRED',
  'INVALID_RESOLVER_SIGNAL',
  'INVALID_RESOLUTION',
]));

const RETRYABLE_CODES = Object.freeze(new Set([
  'ETIMEDOUT',
  'TIMEOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'EAI_AGAIN',
]));

/**
 * True only when the bridge explicitly exposes capabilities.quietSuggestRetry === true.
 */
export function quietSuggestRetryEnabled(bridgeState) {
  return bridgeState?.capabilities?.[QUIET_SUGGEST_RETRY_CAPABILITY] === true;
}

/**
 * True when an error represents an explicit cancellation / AbortError.
 */
export function isAbortSuggestError(error) {
  if (!error || typeof error !== 'object') return false;
  try {
    return error.name === 'AbortError' || error.code === 'ABORT_ERR' || error.aborted === true;
  } catch {
    return false;
  }
}

/**
 * Classifies whether a context-suggest error is transient and safe to retry silently.
 * Never retries AbortError, 404 (unsupported bridge), auth/identity errors, or
 * permanent 4xx client errors.
 */
export function isRetryableSuggestError(error) {
  if (!error || typeof error !== 'object') return false;
  try {
    if (isAbortSuggestError(error)) return false;
    if (error.retryable === false) return false;
    if (typeof error.code === 'string' && NON_RETRYABLE_CODES.has(error.code)) return false;
    const status = typeof error.status === 'number' && Number.isFinite(error.status) ? error.status : null;
    if (status === 404 || status === 401 || status === 403) return false;
    if (error.retryable === true) return true;
    if (error.name === 'TimeoutError' || (typeof error.code === 'string' && RETRYABLE_CODES.has(error.code))) return true;
    if (status !== null) {
      return status === 408 || status === 429 || (status >= 500 && status < 600);
    }
    // Network/transport failure with no HTTP status (e.g., TypeError: Failed to fetch).
    return true;
  } catch {
    return false;
  }
}

/**
 * Bounded retry gate: enforces AbortError exclusion, maxRetries bound, and
 * transient-error classification.
 */
export function shouldRetrySuggestError(error, opts = {}) {
  const { attempt = 0, maxRetries = DEFAULT_QUIET_SUGGEST_MAX_RETRIES, aborted = false } = opts && typeof opts === 'object' ? opts : {};
  if (aborted === true) return false;
  if (isAbortSuggestError(error)) return false;
  const limit = Number.isInteger(maxRetries) && maxRetries >= 0 ? maxRetries : DEFAULT_QUIET_SUGGEST_MAX_RETRIES;
  const currentAttempt = Number.isInteger(attempt) && attempt >= 0 ? attempt : 0;
  if (currentAttempt >= limit) return false;
  return isRetryableSuggestError(error);
}

/**
 * Deterministic short backoff delay (ms) for 0-based retry attempt index.
 */
export function quietSuggestRetryDelayMs(attempt = 0, delays = DEFAULT_QUIET_SUGGEST_RETRY_DELAYS_MS) {
  const list = Array.isArray(delays) && delays.length > 0 ? delays : DEFAULT_QUIET_SUGGEST_RETRY_DELAYS_MS;
  const idx = Number.isInteger(attempt) && attempt >= 0 ? Math.min(attempt, list.length - 1) : 0;
  const raw = list[idx];
  if (raw === null || raw === undefined || typeof raw === 'boolean' || typeof raw === 'symbol') {
    return DEFAULT_QUIET_SUGGEST_RETRY_DELAYS_MS[0];
  }
  if (typeof raw === 'string' && raw.trim() === '') return DEFAULT_QUIET_SUGGEST_RETRY_DELAYS_MS[0];
  let value;
  try { value = Number(raw); } catch { value = NaN; }
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : DEFAULT_QUIET_SUGGEST_RETRY_DELAYS_MS[0];
}

/**
 * Whether buildContextSuggestions should render the legacy error banner.
 * Under quiet mode, this is unconditionally false.
 */
export function shouldShowSuggestErrorBanner(entry, opts = {}) {
  const { quietEnabled = false } = opts && typeof opts === 'object' ? opts : {};
  if (quietEnabled === true) return false;
  if (!entry || typeof entry !== 'object' || entry.dismissed === true || entry.resolution) return false;
  return entry.status === 'error' && typeof entry.error === 'string' && entry.error.length > 0;
}

/**
 * Pure state transition for a context-suggest entry on failure under quiet mode.
 * Never sets status='error' or error text.
 * - phase='retrying': keeps any prior valid resolution undisturbed while retrying silently.
 * - phase='final': hides recommendations quietly (unless preserveResolution is explicitly true).
 */
export function quietSuggestFailureEntry(previous, opts = {}) {
  const { phase = 'final', preserveResolution = false } = opts && typeof opts === 'object' ? opts : {};
  if (phase === 'retrying') {
    return {
      status: 'retrying',
      resolution: previous?.resolution ?? null,
      error: null,
    };
  }
  return {
    status: 'idle',
    resolution: preserveResolution ? (previous?.resolution ?? null) : null,
    error: null,
  };
}

/**
 * Deterministic per-thread controller that coordinates bounded background retries,
 * AbortController cancellation, sequence staleness guards, and leak-free cleanup.
 */
export function createQuietSuggestRetryController(opts = {}) {
  const {
    maxRetries = DEFAULT_QUIET_SUGGEST_MAX_RETRIES,
    retryDelaysMs = DEFAULT_QUIET_SUGGEST_RETRY_DELAYS_MS,
    setTimeout: scheduleTimeout = (...args) => globalThis.setTimeout(...args),
    clearTimeout: cancelTimeout = (id) => globalThis.clearTimeout(id),
    AbortController: AbortControllerCtor = globalThis.AbortController,
  } = opts && typeof opts === 'object' ? opts : {};
  const effectiveMaxRetries = Number.isInteger(maxRetries) && maxRetries >= 0
    ? maxRetries
    : DEFAULT_QUIET_SUGGEST_MAX_RETRIES;
  const effectiveDelays = Array.isArray(retryDelaysMs) && retryDelaysMs.length > 0
    ? retryDelaysMs
    : DEFAULT_QUIET_SUGGEST_RETRY_DELAYS_MS;

  let disposed = false;
  let seqCounter = 0;
  const slotsByThread = new Map();

  function teardownSlot(slot) {
    if (!slot || slot.cancelled) return false;
    slot.cancelled = true;
    if (slot.timerId !== null) {
      const id = slot.timerId;
      slot.timerId = null;
      try { cancelTimeout(id); } catch {}
    }
    if (slot.abortController) {
      const ac = slot.abortController;
      slot.abortController = null;
      try { ac.abort(); } catch {}
    }
    if (slot.cancelResolver) {
      const resolve = slot.cancelResolver;
      slot.cancelResolver = null;
      resolve();
    }
    return true;
  }

  function cancelThread(threadId) {
    if (!threadId || !slotsByThread.has(threadId)) return false;
    const slot = slotsByThread.get(threadId);
    slotsByThread.delete(threadId);
    return teardownSlot(slot);
  }

  function cancelAll() {
    let count = 0;
    const entries = [...slotsByThread.entries()];
    slotsByThread.clear();
    for (const [, slot] of entries) {
      if (teardownSlot(slot)) count++;
    }
    return count;
  }

  function dispose() {
    disposed = true;
    return cancelAll();
  }

  function hasPendingRetry(threadId) {
    const slot = threadId ? slotsByThread.get(threadId) : null;
    return Boolean(slot && !slot.cancelled && slot.timerId !== null);
  }

  function pendingCount() {
    let count = 0;
    for (const slot of slotsByThread.values()) {
      if (!slot.cancelled && slot.timerId !== null) count++;
    }
    return count;
  }

  function run(threadId, task, callbacks = {}) {
    if (disposed || !threadId || typeof task !== 'function') {
      return Promise.resolve({ status: 'cancelled', seq: 0, attempt: 0 });
    }
    const cb = callbacks && typeof callbacks === 'object' ? callbacks : {};
    cancelThread(threadId);
    const seq = ++seqCounter;
    const slot = {
      threadId,
      seq,
      attempt: 0,
      timerId: null,
      abortController: null,
      cancelResolver: null,
      cancelled: false,
    };
    slotsByThread.set(threadId, slot);

    const isCurrent = () => {
      if (disposed || slot.cancelled || slotsByThread.get(threadId) !== slot) return false;
      if (typeof cb.isCurrent === 'function') {
        try { return cb.isCurrent(seq) === true; } catch { return false; }
      }
      return true;
    };

    const clearSlotIfOwner = () => {
      if (slotsByThread.get(threadId) === slot) slotsByThread.delete(threadId);
    };

    const executeAttempt = async (attempt) => {
      if (!isCurrent()) {
        clearSlotIfOwner();
        return { status: 'cancelled', seq, attempt };
      }
      slot.attempt = attempt;
      let ac = null;
      if (typeof AbortControllerCtor === 'function') {
        try { ac = new AbortControllerCtor(); } catch { ac = null; }
      }
      slot.abortController = ac;
      let value;
      let failed = false;
      let failureError = null;
      try {
        value = await task({ attempt, seq, signal: ac ? ac.signal : undefined });
      } catch (error) {
        failed = true;
        failureError = error;
      }
      if (slot.abortController === ac) slot.abortController = null;
      if (!failed) {
        if (!isCurrent() || ac?.signal?.aborted) {
          clearSlotIfOwner();
          return { status: 'stale', seq, attempt };
        }
        clearSlotIfOwner();
        if (typeof cb.onSuccess === 'function') cb.onSuccess(value, { seq, attempt });
        return { status: 'ok', value, seq, attempt };
      }
      const error = failureError;
      const aborted = !isCurrent() || Boolean(ac?.signal?.aborted) || isAbortSuggestError(error);
      if (aborted) {
        clearSlotIfOwner();
        if (typeof cb.onAbort === 'function') cb.onAbort(error, { seq, attempt });
        return { status: 'aborted', error, seq, attempt };
      }
      if (typeof cb.onFatalError === 'function' && cb.onFatalError(error, { seq, attempt }) === true) {
        clearSlotIfOwner();
        return { status: 'fatal', error, seq, attempt };
      }
      if (shouldRetrySuggestError(error, { attempt, maxRetries: effectiveMaxRetries, aborted: false })) {
        const delayMs = quietSuggestRetryDelayMs(attempt, effectiveDelays);
        if (typeof cb.onRetryScheduled === 'function') {
          try { cb.onRetryScheduled(error, { seq, attempt, nextAttempt: attempt + 1, delayMs }); } catch {}
        }
        if (!isCurrent()) {
          clearSlotIfOwner();
          return { status: 'cancelled', seq, attempt: attempt + 1 };
        }
        return await new Promise((resolve, reject) => {
          let timerId = null;
          let fired = false;
          slot.cancelResolver = () => resolve({ status: 'cancelled', seq, attempt: attempt + 1 });
          try {
            timerId = scheduleTimeout(() => {
              fired = true;
              if (slot.timerId === timerId) slot.timerId = null;
              slot.cancelResolver = null;
              if (!isCurrent()) {
                clearSlotIfOwner();
                resolve({ status: 'cancelled', seq, attempt: attempt + 1 });
                return;
              }
              void executeAttempt(attempt + 1).then(resolve, reject);
            }, delayMs);
          } catch {
            slot.cancelResolver = null;
            slot.timerId = null;
            clearSlotIfOwner();
            try { if (typeof cb.onQuietFailure === 'function') cb.onQuietFailure(error, { seq, attempt }); } catch {}
            resolve({ status: 'quiet-failed', error, seq, attempt });
            return;
          }
          if (!fired && !slot.cancelled && timerId !== undefined && timerId !== null) slot.timerId = timerId;
        });
      }
      clearSlotIfOwner();
      if (typeof cb.onQuietFailure === 'function') cb.onQuietFailure(error, { seq, attempt });
      return { status: 'quiet-failed', error, seq, attempt };
    };

    return executeAttempt(0);
  }

  return Object.freeze({
    run,
    cancelThread,
    cancelAll,
    dispose,
    hasPendingRetry,
    pendingCount,
  });
}
