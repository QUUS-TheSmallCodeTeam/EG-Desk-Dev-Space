import { TERMINAL_STATE_NAMES, runObjectiveLoop, terminalFactRow } from './egdesk-terminal-judge.mjs'

// Read-only fact providers that let the objective loops feed a heartbeat (egdesk-heartbeat.mjs). They observe; they never
// change what a loop does, decides or returns: every wrapped call passes its arguments and its result through untouched, and an
// observer that throws is ignored. Facts are numbers, booleans and closed labels (the heartbeat drops anything else).

// ---- Browser task loop (egdesk-browser-task.mjs) ----

/**
 * The ONE browser-task fact provider: the task store's own read-only facts() (egdesk-browser-task.mjs), reduced to what a heartbeat
 * takes (numbers, booleans, closed labels; no task id, no nested counts). Null unless a task of the conversation is running or paused.
 *
 * A paused task is in one of two states, and the heartbeat must tell them apart:
 * - handing off (facts.asked false): the loop stopped and the subjective model is still wording the question. The person has not
 *   been asked yet, so the row says phase 'handing_off' and waitingOnUser false: a slow wording turn can still be explained.
 * - waiting (facts.asked true): the question is posted and the run is held open for the reply. Now the person really is awaited:
 *   phase 'waiting_user', waitingOnUser true, and nothing more is said until they answer.
 * `awaiting` names what was handed off in both.
 */
const CLOSED_LABEL_RE = /^[a-z][a-z0-9_]{0,47}$/
const nonNegNum = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const closedLabel = v => (typeof v === 'string' && CLOSED_LABEL_RE.test(v) ? v : null)

export function browserTaskRow(facts) {
  if (!facts || typeof facts !== 'object') return null
  try {
    if (facts.active !== true) return null
    const paused = facts.status === 'paused', waiting = paused && facts.asked === true
    return {
      active: true,
      phase: waiting ? 'waiting_user' : paused ? 'handing_off' : 'objective_step',
      waitingOnUser: waiting,
      stepsDone: nonNegNum(facts.stepsDone),
      stepsRemaining: nonNegNum(facts.stepsRemaining),
      task: waiting ? 'waiting_user' : paused ? 'handing_off' : 'running',
      awaiting: paused ? closedLabel(facts.waitingKind) : null,
      awaitingCode: paused ? closedLabel(facts.waitingCode) : null,
      lastActionAgeMs: nonNegNum(facts.lastActionAgeMs),
      idleMs: nonNegNum(facts.idleMs),
    }
  } catch {
    return null
  }
}

/**
 * Registers the browser task of a conversation with a heartbeat (read-only; the store is used as is, nothing wraps it).
 * conversationKey defaults to the heartbeat's own key (the runtime keys both by the local chat id).
 * Returns { store, unregister, facts }: `store` is the same object that was passed in.
 */
export function feedBrowserTask(heartbeat, store, conversationKey = null) {
  let snapKey = null
  if (conversationKey == null && typeof heartbeat?.snapshot === 'function') {
    try { snapKey = heartbeat.snapshot()?.key ?? null } catch { snapKey = null }
  }
  const key = conversationKey ?? snapKey
  const facts = () => { try { return browserTaskRow(typeof key === 'string' && key && typeof store?.facts === 'function' ? store.facts(key) : null) } catch { return null } }
  let rawUnregister = () => {}
  if (typeof heartbeat?.register === 'function') {
    try {
      const fn = heartbeat.register('browser_task', facts)
      if (typeof fn === 'function') rawUnregister = fn
    } catch { /* observer failure never breaks the caller */ }
  }
  const unregister = () => { try { rawUnregister() } catch { /* ignore observer teardown errors */ } }
  return { store, unregister, facts }
}

// ---- Terminal objective loop (egdesk-terminal-judge.mjs) ----

/** deps that behave exactly like `deps` while recording where the loop is. Returns { deps, facts() }. */
export function observeTerminalLoop(deps) {
  const safeDeps = deps && typeof deps === 'object' ? deps : {}
  const seen = { started: false, polls: 0, state: null, waiting: false, repairs: 0, done: false }
  const safe = fn => { try { fn() } catch { /* observing never changes the loop */ } }
  const human = safeDeps.human && typeof safeDeps.human === 'object' ? {
    ...safeDeps.human,
    ...(typeof safeDeps.human.approve === 'function' ? { approve: async args => { safe(() => { seen.waiting = true }); try { return await safeDeps.human.approve(args) } finally { seen.waiting = false } } } : {}),
    ...(typeof safeDeps.human.answer === 'function' ? { answer: async kind => { safe(() => { seen.waiting = true }); try { return await safeDeps.human.answer(kind) } finally { seen.waiting = false } } } : {}),
  } : safeDeps.human
  const runtime = safeDeps.runtime && typeof safeDeps.runtime === 'object' ? {
    ...safeDeps.runtime,
    ...(typeof safeDeps.runtime.start === 'function' ? { start: async command => { const handle = await safeDeps.runtime.start(command); safe(() => { seen.started = true }); return handle } } : {}),
  } : safeDeps.runtime
  const observed = {
    ...safeDeps, human, runtime,
    ...(typeof safeDeps.judge === 'function' ? { judge: async snap => { const judged = await safeDeps.judge(snap); safe(() => { seen.polls++; seen.state = TERMINAL_STATE_NAMES.includes(judged?.state) ? judged.state : null }); return judged } } : {}),
    ...(typeof safeDeps.applyFix === 'function' ? { applyFix: async fix => { const out = await safeDeps.applyFix(fix); safe(() => { seen.repairs++ }); return out } } : {}),
  }
  const facts = () => {
    if (seen.done) return null
    // The one terminal fact-row shape (terminalFactRow), shared with the engine-command and Terminal-card facts; this loop adds its own counts.
    const { active, phase, waitingOnUser, terminal, terminalState } = terminalFactRow({ kind: 'objective', running: true, started: seen.started, asking: seen.waiting, state: seen.state })
    return { active, phase, waitingOnUser, stepsDone: seen.polls, repairs: seen.repairs, terminal, ...(terminalState ? { terminalState } : {}) }
  }
  return { deps: observed, facts, finish() { seen.done = true } }
}

/** runObjectiveLoop with its progress fed to a heartbeat. Same arguments, same result. */
export async function runTerminalLoopWithHeartbeat(heartbeat, args) {
  const watch = observeTerminalLoop(args?.deps)
  let rawUnregister = () => {}
  if (typeof heartbeat?.register === 'function') {
    try {
      const fn = heartbeat.register('terminal_loop', watch.facts)
      if (typeof fn === 'function') rawUnregister = fn
    } catch { /* observer failure never blocks the objective loop */ }
  }
  try {
    return await runObjectiveLoop({ ...args, deps: watch.deps })
  } finally {
    watch.finish()
    try { rawUnregister() } catch { /* observer teardown never alters the loop result */ }
  }
}
