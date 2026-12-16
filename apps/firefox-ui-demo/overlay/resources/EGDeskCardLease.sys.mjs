// Card operation lock (round f, L54): a single-writer UI lease per Browser Card.
// BROWSER_FRACTURE_ANALYSIS P0 #2 (one actor changes a live surface; owner, generation, start/expiry/handoff) and P0 #6 (explicit handoff).
// Pure logic, no DOM. While state is 'agent' the person's input on the card's page area is blocked; 'person' and 'handoff' never block.
// A stuck lock is worse than none, so every path ends in 'person': pause, task end, handoff, run death, bridge loss, inactivity expiry.
// Flag: pref egdesk.cardLease === 'on' (default off). No user-visible text lives here.

export const CARD_LEASE_PREF = 'egdesk.cardLease';
export const cardLeaseEnabled = (value) => value === 'on';

// Inactivity safety expiry. The Agent's tool requests on the card (observe/act) and every activity frame count as a heartbeat. The decision
// loop issues one every few seconds, a model-driven step with a slow model stays under a minute. 120 s is more than twice a slow step,
// and short enough that a dead run releases the person before they would think the card is broken.
export const CARD_LEASE_EXPIRY_MS = 120000;

export const LEASE_STATES = Object.freeze({ agent: 'agent', person: 'person', handoff: 'handoff' });
const MAX_LEASE_TASKS = 256;
const MAX_LEASE_TIMER_MS = 2_147_483_647;

const isValidNow = (now) => typeof now === 'number' && Number.isFinite(now) && now >= 0 && now <= Number.MAX_SAFE_INTEGER;
const isLeaseObj = (lease) => !!lease && typeof lease === 'object' && !Array.isArray(lease);
const safeGeneration = (lease) => (Number.isSafeInteger(lease?.generation) && lease.generation >= 0 ? lease.generation : 0);
const safeTasks = (lease) => (Array.isArray(lease?.tasks) ? lease.tasks.filter(k => typeof k === 'string' && k).slice(0, MAX_LEASE_TASKS) : []);
const safeReason = (reason, fallback = 'reset') => {
  if (typeof reason === 'string') return reason || fallback;
  if (reason === null || reason === undefined || typeof reason === 'symbol') return fallback;
  try { return String(reason) || fallback; } catch { return fallback; }
};

/** The idle lease: the person holds the card. generation counts agent leases taken on this card. */
export function createLease() {
  return Object.freeze({ state: 'person', owner: 'person', generation: 0, startedAt: 0, lastBeatAt: 0, tasks: Object.freeze([]), reason: 'init' });
}

const frozen = (lease) => Object.freeze({
  state: lease.state,
  owner: lease.owner,
  generation: safeGeneration(lease),
  startedAt: isValidNow(lease.startedAt) ? lease.startedAt : 0,
  lastBeatAt: isValidNow(lease.lastBeatAt) ? lease.lastBeatAt : 0,
  tasks: Object.freeze(safeTasks(lease)),
  reason: safeReason(lease.reason, 'init'),
});
const person = (lease, state, reason) => frozen({ ...(isLeaseObj(lease) ? lease : createLease()), state, owner: 'person', tasks: [], reason });

/** An agent task starts on the card: take the lease (or join it). Refused while the person holds a pause (hold). */
export function leaseStart(lease, taskKey, now, options = {}) {
  const base = isLeaseObj(lease) ? lease : createLease();
  const hold = options && typeof options === 'object' ? Boolean(options.hold) : false;
  if (hold || typeof taskKey !== 'string' || !taskKey || taskKey.length > 512 || !isValidNow(now)) return base;
  if (base.state === 'agent') {
    const tasks = safeTasks(base);
    if (tasks.includes(taskKey)) return frozen({ ...base, tasks, lastBeatAt: now });
    if (tasks.length >= MAX_LEASE_TASKS) return frozen({ ...base, tasks, lastBeatAt: now });
    return frozen({ ...base, tasks: [...tasks, taskKey], lastBeatAt: now });
  }
  return frozen({ state: 'agent', owner: 'agent', generation: safeGeneration(base) + 1, startedAt: now, lastBeatAt: now, tasks: [taskKey], reason: 'start' });
}

/** A task ends (success, failure, abort). The lease returns to the person when the last task is gone.
 * reason 'human_step' (or any handoff) lands in 'handoff': same input rights as 'person', but it records that the agent asked for the person. */
export function leaseStop(lease, taskKey, options = {}) {
  if (!isLeaseObj(lease)) return createLease();
  if (lease.state !== 'agent') return lease;
  const handoff = options && typeof options === 'object' ? Boolean(options.handoff) : false;
  const tasks = safeTasks(lease).filter(key => key !== taskKey);
  if (tasks.length && !handoff) return frozen({ ...lease, tasks });
  return person(lease, handoff ? 'handoff' : 'person', handoff ? 'handoff' : 'task-end');
}

/** A segment of the run's work ended (an activity 'stop'): the run is not over, the chat model may be thinking before the next segment.
 * Keep the lease and push the expiry out. Only the run's terminal event (leaseEnd), a handoff, pause, reset or expiry release it. */
export const leaseSegmentEnd = (lease, taskKey, now) => (isLeaseObj(lease) && lease.state === 'agent' ? leaseBeat(lease, now) : (isLeaseObj(lease) ? lease : createLease()));

/** The run keyed by threadKey reached a terminal state (completed, failed, cancelled, stopped, interrupted, unavailable).
 * Releases only when that thread holds the lease; another thread's run end changes nothing. */
export function leaseEnd(lease, threadKey) {
  if (!isLeaseObj(lease)) return createLease();
  if (lease.state !== 'agent' || !safeTasks(lease).includes(threadKey)) return lease;
  return leaseStop(lease, threadKey);
}

/** The agent hands a step to the person (login, password, code, payment, permission). Releases at once, whatever tasks remain. */
export function leaseHandoff(lease) {
  if (!isLeaseObj(lease)) return createLease();
  return lease.state === 'agent' ? person(lease, 'handoff', 'handoff') : lease;
}

/** The person pressed pause/stop (or took the card back). Always ends the agent lease. */
export function leasePause(lease) {
  if (!isLeaseObj(lease)) return createLease();
  return lease.state === 'agent' ? person(lease, 'person', 'pause') : lease;
}

/** The run died, the bridge disconnected, the transport was cleared, the card was revoked. */
export function leaseReset(lease, reason = 'reset') {
  if (!isLeaseObj(lease)) return createLease();
  return lease.state === 'agent' ? person(lease, 'person', safeReason(reason, 'reset')) : lease;
}

/** The agent did something on this card: push the inactivity expiry out. */
export function leaseBeat(lease, now) {
  if (!isLeaseObj(lease)) return createLease();
  return lease.state === 'agent' && isValidNow(now) ? frozen({ ...lease, lastBeatAt: now }) : lease;
}

/** Inactivity expiry: release when the agent has been silent for ms. */
export function leaseExpire(lease, now, ms = CARD_LEASE_EXPIRY_MS) {
  if (!isLeaseObj(lease)) return createLease();
  if (lease.state !== 'agent') return lease;
  const elapsed = isValidNow(now) && isValidNow(lease.lastBeatAt) ? now - lease.lastBeatAt : NaN;
  if (!Number.isFinite(elapsed) || !Number.isFinite(ms) || ms <= 0 || elapsed >= ms || -elapsed > ms) {
    return person(lease, 'person', 'expired');
  }
  return lease;
}

/** Ms until the lease would expire (0 when it is not an agent lease): the caller's timer delay. */
export function leaseExpiryIn(lease, now, ms = CARD_LEASE_EXPIRY_MS) {
  if (!isLeaseObj(lease) || lease.state !== 'agent') return 0;
  if (!isValidNow(now) || !isValidNow(lease.lastBeatAt) || !Number.isFinite(ms) || ms <= 0) return 1;
  const cap = Math.min(ms, MAX_LEASE_TIMER_MS);
  const remaining = lease.lastBeatAt + ms - now;
  return Number.isFinite(remaining) ? Math.min(cap, Math.max(1, remaining)) : 1;
}

/** The person's real input is blocked only while the agent holds the lease. */
export const leaseBlocksPerson = (lease) => { try { return lease?.state === 'agent'; } catch { return false; } };

/** Does this browser step ask the PERSON to act on the page (human_step)? Other handoffs (needs_value, low_confidence: the chat model takes over;
 * needs_user: a question in chat) keep the lease: the run's terminal event releases it. */
export const stepIsHumanStep = (step) => {
  try { return !!step && typeof step === 'object' && [step.status, step.reason, step.code].includes('human_step'); } catch { return false; }
};

/** Focus must not enter the page area while the agent holds the lease: Gecko sends IME composition straight to the BrowserParent, so chrome DOM
 * listeners never see it. Pure decision for the focus guard. */
export const leaseShouldBlurFocus = (lease, options = {}) => leaseBlocksPerson(lease) && !!(options && typeof options === 'object' && options.inPageArea === true);

/** Real (user) events only: synthetic/untrusted events and non-input events pass. */
export const LEASE_BLOCKED_EVENTS = Object.freeze(['mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'pointerdown', 'pointerup', 'wheel',
  'contextmenu', 'dragstart', 'dragenter', 'dragover', 'drop', 'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart',
  'compositionupdate', 'compositionend', 'paste', 'cut', 'touchstart']);

/** Should this DOM event be swallowed? Only trusted events (a real person, not a dispatched/internal event), only while the agent holds the lease,
 * and only for targets inside the card's page area (never the pause control, frame or other cards). */
export function leaseShouldBlock(lease, event, options = {}) {
  try {
    const inPageArea = !!(options && typeof options === 'object' && options.inPageArea === true);
    if (!leaseBlocksPerson(lease) || !inPageArea) return false;
    if (!event || typeof event !== 'object' || event.isTrusted !== true) return false;
    return LEASE_BLOCKED_EVENTS.includes(event.type);
  } catch {
    return false;
  }
}
