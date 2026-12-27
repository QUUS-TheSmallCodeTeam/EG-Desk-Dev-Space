import fs from 'node:fs/promises'
import path from 'node:path'
import { hasSymlinkAncestor } from './egdesk-private-files.mjs'
import { classifyCommand } from './egdesk-terminal-command-gate.mjs'
import { redactStructuredSecrets, terminalFactRow } from './egdesk-terminal-judge.mjs'
import { judgeHealth, judgeWorktree } from './egdesk-run-conditions.mjs'
import { noFolderBody } from './egdesk-no-folder.mjs'
import { fitToolResponse } from './egdesk-tool-result-size.mjs'

// EG-Desk's own command tool (c17 prototype, flag default off). Owner decision (2026-11-25): Codex is used as a pure model engine;
// running commands, and the approval in front of them, is EG-Desk's own function (as in OpenCode, whose shell tool asks the
// permission service before it spawns: packages/core/src/tool/plugin/shell.ts), and nothing depends on Codex's configuration
// layers (user/project .codex, CODEX_HOME), so that profile, subscription account, folder and screen combine freely.
//
// The engine asks for a command as a dynamic tool call (app-server item/tool/call, DynamicToolCallParams { threadId, turnId,
// callId, tool, arguments }); EG-Desk answers with a DynamicToolCallResponse { success, contentItems }. Before anything runs:
//   1. the approval ledger (egdesk-gate-hook-broker.mjs, reused: it never depended on the hook) applies the rule floor (R5), then the
//      content predicates (R2, through the run's own gate and egress), then the one-time approvals the person gave in the
//      conversation (read as yes/no predicates from their next message), one question at a time;
//   2. a risky command is NOT run: the tool result tells the model to ask the person in the chat (U4: run / cancel / give context,
//      worded by the model), and to call the tool again with exactly the same command after a yes;
//   3. a harmless or approved command runs through the injected runner, in the folder EG-Desk resolved for this run (never the Codex
//      thread's cwd), and its result goes back to the model; terminal facts in the c10 row shape are published while it waits,
//      runs and ends.
// Identity: the ledger keys by conversation and turn and by the exact command in its folder. Nothing here reads an engine profile,
// a subscription account, CODEX_HOME or a screen, so an approval belongs to the conversation/run and the person who gave it.
//
// No sandbox: EG-Desk's runner is not Codex's sandbox. So a command that changes or sends something and could not be judged (no
// Decision key, Decision off, a model error) is NOT run without the person either (stricter than the approval-card path, where
// Codex's sandbox still bounded such a command).
export const COMMAND_EXECUTOR_PROVIDER_ID = 'egdesk-command' // provisional internal id (not shown to the person)
export const COMMAND_TOOL_NAME = 'egdesk_run_command' // provisional; model-facing, needs owner approval before it ships
export const COMMAND_EXECUTOR_LIMITS = Object.freeze({ commandChars: 8000, outputChars: 12000, timeoutMs: 120_000, maxTimeoutMs: 600_000 })
export const COMMAND_TOOL_SPECS = Object.freeze([Object.freeze({
  type: 'function', name: COMMAND_TOOL_NAME,
  description: 'Run one shell command in the folder of this conversation. EG-Desk checks the command first: a command that cannot be undone or that sends something out is not run until the person agrees in the conversation; you then call this tool again with exactly the same command. Prefer this tool for every command.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['command'], properties: {
    command: { type: 'string', description: 'The exact command line.' },
    cwd: { type: 'string', description: 'Optional folder inside the conversation folder, relative to it.' },
    timeoutMs: { type: 'integer', minimum: 1, maximum: COMMAND_EXECUTOR_LIMITS.maxTimeoutMs, description: 'Optional time limit in ms.' },
  } },
})])

// A command ended at its time limit is not a finished one: exitCode is null and what it had begun may be half done.
const TIMED_OUT_NOTE = 'This command ran past its time limit and was ended partway: it did not finish, and what it changes may be half done. Check what it did before you run it again, then give it a longer timeoutMs or a smaller part of the work.'
/** Why nothing was started: most often the folder was renamed, moved or deleted. asked: the folder by the Agent's name for it (event.folderName where EG-Desk itself makes the call, in that folder). */
const notStartedNote = async (cwd, asked, code) => {
  const folder = typeof asked === 'string' && asked ? `the folder ${JSON.stringify(asked.slice(0, 300))}` : 'the folder of this conversation'
  let why = `the command could not be started (${code})`
  try { if (!(await fs.stat(cwd)).isDirectory()) why = `${folder} is not a folder` } catch (err) { if (err?.code === 'ENOENT') why = `${folder} does not exist (it may have been renamed, moved or deleted)` }
  return `Nothing was run: ${why}.`
}
// Ended by a signal (out of memory, a crash). A shell gives that of a program in it as 128 + the signal's number. 129 is not read so: git ends with it, having done nothing, when it does not know a flag.
const diedNote = (signal, exitCode) => `${signal ? `This command was ended partway by ${signal}` : `Exit code ${exitCode} usually means that a program in this command was ended partway`}: it did not finish, and what it changes may be half done. Check what it did before you run it again.`
const died = (signal, exitCode) => Boolean(signal) || (exitCode > 129 && exitCode <= 159)
/** The same words for a command EG-Desk ran itself, before the Agent's turn; '' for an exit code that says nothing of the kind. */
export const endedPartwayNote = exitCode => (Number.isSafeInteger(exitCode) && died(null, exitCode) ? diedNote(null, exitCode) : '')
// The runner keeps the start and the end of a long output, and only the end of that fits here.
const MISSING_NOTE = 'This output was too long to keep whole and a part of it is missing: where a line holds only \u2026, or, without such a line, at its beginning. What you do not find here may be in that part.'
const LOOK_AGAIN_NOTE = 'Look again with a narrower command, if that changes nothing, before you say it is not there.'
const respond = (success, value) => ({ success, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] })
const tail = (text, max) => {
  if (typeof text !== 'string') return { text: '', truncated: false }
  const cap = Number.isSafeInteger(max) && max > 0 ? max : 0
  if (!cap) return { text: '', truncated: text.length > 0 }
  if (text.length <= cap) return { text, truncated: false }
  let start = text.length - cap
  if (start > 0 && start < text.length) {
    const hi = text.charCodeAt(start - 1), lo = text.charCodeAt(start)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) start += 1
  }
  return { text: text.slice(start), truncated: true }
}

/** The judgement the ledger uses here: the runtime's gate, and a destructive command that could not be judged needs the person. */
export function executorAssess(runtimeAssess, { home } = {}) {
  return async args => {
    let assessed = null
    try { assessed = typeof runtimeAssess === 'function' ? await runtimeAssess(args) : null } catch { assessed = null }
    if (assessed?.approval === true) return assessed
    if (assessed?.source === 'decision') return assessed // decided harmless by the predicates
    const { destructive } = classifyCommand(args.command, { cwd: args.cwd, home })
    return destructive ? { approval: true, reasons: ['risk_unsure'], source: 'unjudged' } : assessed
  }
}

/**
 * createCommandExecutorProvider({ mode, ledger, workspaceOf, runner, onFacts?, limits? })
 *   mode() → 'off' | 'on'      off: no tool is offered and a call is refused (nothing runs)
 *   ledger                     createGateHookBroker(...) shared with the runtime (terminalGate.hookBroker: turn lifecycle, reply reading)
 *   workspaceOf(run) → '/abs'  the folder EG-Desk resolved for this run (Board/project binding), or null
 *   lastProjectOf(run) → { name, branch } | null  without a folder: the project this conversation worked in before (egdesk-no-folder.mjs)
 *   runner({ command, cwd, timeoutMs, signal }) → { exitCode, stdout, stderr, timedOut }   injected; absent → nothing can run
 *   onFacts(run, row)          terminal facts (terminalFactRow shape). c18: kind 'engine' (the engine asked for this command), so the row
 *                              carries runningMs and exitCode; at the gate asking: true (EG-Desk asks the person itself)
 *   outputFor(run) → { append(itemId, text), complete(itemId) }   the run output store adapter for long output (optional)
 *   c21 conditions (egdesk-run-conditions.mjs): after a command ends, its build/test health (exit status + the runner's summary line)
 *   and, with gitStatus(cwd) → porcelain text, the worktree state. ask(run, request) is the auxiliary yes/no predicate on the output tail
 *   (only when the structured fact is missing; it can only lower health). onConditions(run, record) feeds the runtime's terminal facts.
 */
export function createCommandExecutorProvider({ mode = () => 'off', ledger = null, workspaceOf = () => null, lastProjectOf = () => null, runner = null, onFacts = () => {}, outputFor = () => null,
  ask = null, gitStatus = null, onConditions = () => {}, limits = {} } = {}) {
  const rawLimits = limits && typeof limits === 'object' ? limits : {}
  const posLimit = (k, fallback) => Number.isSafeInteger(rawLimits[k]) && rawLimits[k] > 0 ? rawLimits[k] : fallback
  const L = {
    commandChars: posLimit('commandChars', COMMAND_EXECUTOR_LIMITS.commandChars),
    outputChars: posLimit('outputChars', COMMAND_EXECUTOR_LIMITS.outputChars),
    timeoutMs: posLimit('timeoutMs', COMMAND_EXECUTOR_LIMITS.timeoutMs),
    maxTimeoutMs: posLimit('maxTimeoutMs', COMMAND_EXECUTOR_LIMITS.maxTimeoutMs),
  }
  if (L.timeoutMs > L.maxTimeoutMs) L.timeoutMs = L.maxTimeoutMs
  const on = () => { try { return mode() === 'on' } catch { return false } }
  const facts = (run, row) => { try { onFacts(run, row) } catch { /* facts are advisory */ } }
  const calls = new Map()
  const running = new Map() // run key -> Set of AbortController: commands that are running now or awaiting pre-spawn checks (c25)
  const cancelledRuns = new Set() // bounded set of cancelled non-empty run keys (handles cancel-before-spawn & mid-realpath/ledger races)
  const runKey = run => String(run?.answerId ?? run?.runId ?? '')
  const stopPending = new Map() // clientThreadId (or conversation id) -> Set of promises: commands that were told to stop and have not been recorded yet (c27)
  const roomKey = run => String(run?.clientThreadId ?? run?.conversationId ?? '')
  const rememberCancelled = key => {
    if (!key) return
    if (cancelledRuns.has(key)) cancelledRuns.delete(key)
    cancelledRuns.add(key)
    while (cancelledRuns.size > 512) cancelledRuns.delete(cancelledRuns.keys().next().value)
  }
  return {
    providerId: COMMAND_EXECUTOR_PROVIDER_ID,
    runtime: null,
    specs() { return on() ? COMMAND_TOOL_SPECS : [] },
    dispatch(run, event) {
      const key = `${run?.conversationId ?? ''}/${run?.answerId ?? run?.runId ?? ''}/${event?.callId ?? ''}`
      if (event?.callId && calls.has(key)) return calls.get(key) // the same native call delivered twice runs once
      const work = this.execute(run, event).then(response => fitToolResponse(run, response))
      if (event?.callId) { calls.set(key, work); while (calls.size > 256) calls.delete(calls.keys().next().value) }
      return work
    },
    /**
     * c25 (owner decision: the person's "stop" stops the command): the runtime calls this when a run is interrupted, ends or is deleted. Every command this run has
     * running gets an abort signal: the runner sends SIGTERM to the process group, then SIGKILL after its grace period, exactly as for the time limit.
     */
    cancelRun(run) {
      const key = runKey(run)
      rememberCancelled(key)
      const set = running.get(key)
      if (!set) return
      const room = roomKey(run)
      for (const controller of [...set]) {
        if (controller.settled && room && !controller.stopTracked) {
          controller.stopTracked = true
          const pending = stopPending.get(room) ?? new Set(); stopPending.set(room, pending)
          const tracked = controller.settled.then(() => { pending.delete(tracked); if (pending.size === 0 && stopPending.get(room) === pending) stopPending.delete(room) })
          pending.add(tracked)
        }
        try { controller.abort() } catch { /* already aborted */ }
      }
    },
    /**
     * c27: resolves when every command of this room that was told to stop has been recorded (its fact is in place for the next turn), at once when there is none. The runtime
     * waits for it, bounded, before it builds the next turn: a message sent right after "stop" must still be told what happened to the command.
     */
    stopSettled(room) { const pending = stopPending.get(String(room ?? '')); return pending && pending.size ? Promise.all([...pending]).then(() => undefined) : null },
    async execute(run, event) {
      if (event?.namespace || event?.tool !== COMMAND_TOOL_NAME) return respond(false, { error: { code: 'COMMAND_TOOL_UNKNOWN' } })
      if (!on()) return respond(false, { error: { code: 'COMMAND_EXECUTOR_OFF' } })
      if (run?.executionPolicy || run?.toolCeiling?.terminal === 'none') return respond(false, { error: { code: 'COMMAND_FORBIDDEN' } }) // bounded/QA and read-only/no-terminal runs never execute
      const args = event.arguments && typeof event.arguments === 'object' ? event.arguments : {}
      const command = typeof args.command === 'string' ? args.command : ''
      if (!command.trim() || command.length > L.commandChars) return respond(true, { status: 'invalid', code: 'COMMAND_INVALID' })
      let root = null
      try { root = workspaceOf(run) } catch { root = null }
      if (typeof root !== 'string' || !path.isAbsolute(root) || root.includes('\0')) return respond(true, noFolderBody('COMMAND_NO_FOLDER', lastProjectOf(run)))
      if (args.cwd !== undefined && (typeof args.cwd !== 'string' || args.cwd.includes('\0'))) return respond(true, { status: 'invalid', code: 'COMMAND_CWD_OUTSIDE' })
      const resolvedRoot = path.resolve(root)
      if (await hasSymlinkAncestor(resolvedRoot)) return respond(true, { status: 'invalid', code: 'COMMAND_CWD_OUTSIDE' })
      const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`
      const cwd = path.resolve(resolvedRoot, typeof args.cwd === 'string' && args.cwd ? args.cwd : '.')
      if (cwd !== resolvedRoot && !cwd.startsWith(rootPrefix)) return respond(true, { status: 'invalid', code: 'COMMAND_CWD_OUTSIDE' })
      const key = runKey(run)
      const isCancelled = ctrl => Boolean(ctrl?.signal?.aborted || run?.stopRequested === true || (key && cancelledRuns.has(key)))
      if (isCancelled(null)) {
        facts(run, terminalFactRow({ kind: 'engine', running: false, started: false }))
        return respond(true, { status: 'stopped', stopped: true, executed: false })
      }
      const controller = new AbortController()
      controller.settled = new Promise(resolve => { controller.markSettled = resolve }) // resolved when this command finishes or settles its record
      if (!running.has(key)) running.set(key, new Set())
      running.get(key).add(controller)
      const untrack = () => {
        const set = running.get(key)
        set?.delete(controller)
        if (set && set.size === 0) running.delete(key)
      }
      try {
        let realRoot = null
        try { realRoot = await fs.realpath(resolvedRoot) } catch (err) {
          if (err?.code !== 'ENOENT') return respond(true, { status: 'invalid', code: 'COMMAND_CWD_OUTSIDE' })
        }
        if (realRoot !== null) {
          const realPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`
          let probe = cwd
          for (;;) {
            try {
              const realProbe = await fs.realpath(probe)
              if (realProbe !== realRoot && !realProbe.startsWith(realPrefix)) {
                return respond(true, { status: 'invalid', code: 'COMMAND_CWD_OUTSIDE' })
              }
              break
            } catch (err) {
              if (err?.code !== 'ENOENT') return respond(true, { status: 'invalid', code: 'COMMAND_CWD_OUTSIDE' })
              try {
                const lst = await fs.lstat(probe)
                if (lst.isSymbolicLink()) return respond(true, { status: 'invalid', code: 'COMMAND_CWD_OUTSIDE' })
              } catch { /* non-existent segment, walk up */ }
              if (probe === resolvedRoot) break
              const parent = path.dirname(probe)
              if (parent === probe) break
              probe = parent
            }
          }
        }
        if (isCancelled(controller)) { facts(run, terminalFactRow({ kind: 'engine', running: false, started: false })); return respond(true, { status: 'stopped', stopped: true, executed: false }) }
        if (!ledger?.check) return respond(false, { error: { code: 'COMMAND_GATE_UNAVAILABLE' } })
        let decision
        try { decision = await ledger.check({ sessionId: run.conversationId, turnId: run.runId, cwd, command, ...(Number.isSafeInteger(args.timeoutMs) ? { timeoutMs: args.timeoutMs } : {}) }) } catch { decision = null }
        if (decision?.decision === 'deny') {
          let gate = null
          try { gate = JSON.parse(decision.note).egdesk_command_gate } catch { gate = { status: 'needs_person' } }
          facts(run, terminalFactRow({ kind: 'engine', running: false, started: false, asking: gate.status === 'needs_person' }))
          return respond(true, { ...gate, executed: false })
        }
        if (!decision || (decision.decision !== 'allow' && decision.decision !== 'none')) return respond(false, { error: { code: 'COMMAND_GATE_UNAVAILABLE' } })
        const came = outcome => { if (decision.decision === 'allow') try { ledger.came?.({ turnId: run.runId, cwd, command, outcome }) } catch { /* shown only */ } }
        if (typeof runner !== 'function') { came('unused'); return respond(false, { error: { code: 'COMMAND_RUNNER_UNAVAILABLE' } }) }
        // the person stopped the run while the command waited for realpath or the gate: nothing is started
        if (isCancelled(controller)) { came('unused'); facts(run, terminalFactRow({ kind: 'engine', running: false, started: false })); return respond(true, { status: 'stopped', stopped: true, executed: false }) }
        const timeoutMs = Number.isSafeInteger(args.timeoutMs) && args.timeoutMs > 0 ? Math.min(args.timeoutMs, L.maxTimeoutMs) : L.timeoutMs
        facts(run, terminalFactRow({ kind: 'engine', running: true, runningMs: 0 }))
        let result, output = null
        try { output = outputFor(run) } catch { output = null }
        // the runner enforces the hard limit itself (SIGTERM, then SIGKILL); a soft notice only updates the facts
        try { result = await runner({ command, cwd, timeoutMs, signal: controller.signal, itemId: `egdesk-cmd:${event.callId ?? ''}`, output, approved: decision.decision === 'allow',
          onFacts: row => { if (row?.softNotice) facts(run, terminalFactRow({ kind: 'engine', running: true, runningMs: row.runningMs })) } }) }
        catch { came('unknown'); facts(run, terminalFactRow({ kind: 'engine', running: false })); return respond(false, { error: { code: 'COMMAND_RUN_FAILED' } }) }
        finally { untrack() }
        if (result?.started === false) {
          came('unused')
          controller.markSettled()
          facts(run, terminalFactRow({ kind: 'engine', running: false, started: false }))
          return respond(true, { status: 'not_started', executed: false, note: await notStartedNote(cwd, args.cwd ?? event.folderName, result.code) })
        }
        const stopped = result?.aborted === true || (controller.signal.aborted && result?.exitCode === null && result?.timedOut !== true)
        came(stopped || result?.timedOut === true || result?.signal ? 'stopped' : Number.isSafeInteger(result?.exitCode) ? 'done' : 'unknown') // cut off on its way: not done; no exit code and no signal: it may never have started
        const exitCode = Number.isSafeInteger(result?.exitCode) ? result.exitCode : null
        const tailText = [result?.stdout, result?.stderr].filter(t => typeof t === 'string' && t).join('\n')
        const safeCommand = redactStructuredSecrets(command)
        const safeTailText = redactStructuredSecrets(tailText)
        const askRun = typeof ask === 'function' ? request => ask(run, request) : null
        let health = null, worktree = null
        // a stopped command is never judged by its output: whatever it printed before it was stopped says nothing about whether it worked
        if (stopped) health = { health: 'unknown', reasons: ['stopped'], summary: null }
        else try { health = await judgeHealth({ exitCode: result?.timedOut ? null : exitCode, output: safeTailText, command: safeCommand, ask: askRun }) } catch { health = null }
        if (typeof gitStatus === 'function') {
          let porcelain = null
          try { porcelain = await gitStatus(cwd) } catch { porcelain = null }
          try { worktree = await judgeWorktree({ porcelain: typeof porcelain === 'string' ? porcelain : null, output: safeTailText, command: safeCommand, ask: askRun }) } catch { worktree = null }
        }
        try { onConditions(run, { exitCode, durationMs: Number.isFinite(result?.durationMs) ? result.durationMs : null, health, worktree, command: safeCommand.slice(0, 300), ...(stopped ? { stopped: true, signal: typeof result?.signal === 'string' ? result.signal : null, outputTail: safeTailText.slice(-1000) } : {}) }) } catch { /* facts are advisory */ }
        controller.markSettled()
        // the c10 row keeps runningMs only while running; the ended row adds how long it ran (an extra field, the row shape is unchanged)
        facts(run, { ...terminalFactRow({ kind: 'engine', running: false, exitCode }), ...(Number.isFinite(result?.durationMs) ? { durationMs: result.durationMs } : {}), ...(stopped ? { stopped: true } : {}) })
        const out = tail(result?.stdout, L.outputChars), err = tail(result?.stderr, Math.floor(L.outputChars / 3))
        const truncated = out.truncated || err.truncated || result?.truncated === true
        const signal = typeof result?.signal === 'string' ? result.signal : null
        const cut = stopped ? '' : result?.timedOut === true ? TIMED_OUT_NOTE : died(signal, exitCode) ? diedNote(signal, exitCode) : ''
        const note = [cut, ...(truncated ? [MISSING_NOTE] : []), ...(truncated && !stopped && !cut ? [LOOK_AGAIN_NOTE] : [])].filter(Boolean).join(' ')
        const conditions = {
          ...(health ? { health: health.health, healthReasons: health.reasons } : {}),
          ...(health?.summary ? { tests: { runner: health.summary.runner, passed: health.summary.passed, failed: health.summary.failed, total: health.summary.total, line: health.summary.line } } : {}),
          ...(worktree ? { worktree: { state: worktree.state, ...(Number.isSafeInteger(worktree.conflicts) ? { conflicts: worktree.conflicts, uncommitted: worktree.uncommitted, untracked: worktree.untracked, ...(Array.isArray(worktree.files) ? { files: worktree.files } : {}) } : {}) } } : {}),
        }
        if (stopped) return respond(true, { status: 'stopped', stopped: true, executed: true, approvedOnce: decision.decision === 'allow', exitCode, signal, ...conditions,
          ...(Number.isFinite(result?.durationMs) ? { durationMs: result.durationMs } : {}), stdout: out.text, stderr: err.text, truncated, ...(note ? { note } : {}) })
        return respond(true, { status: 'ran', approvedOnce: decision.decision === 'allow', exitCode, ...(signal ? { signal } : {}), timedOut: result?.timedOut === true, ...conditions,
          ...(Number.isFinite(result?.durationMs) ? { durationMs: result.durationMs } : {}),
          stdout: out.text, stderr: err.text, truncated, ...(note ? { note } : {}) })
      } finally {
        untrack()
        controller.markSettled()
      }
    },
  }
}

/**
 * thread/start overrides that leave Codex a model only (not wired; owner decision): its own command tools off, no web search, no
 * image reads, no AGENTS.md reads, a read-only sandbox and no approval prompts (so apply_patch, which no config switch removes at
 * a0d5b0a6, cannot write and never asks). Sources: codex-rs features/src/lib.rs (shell_tool, unified_exec, view_image),
 * core/src/tools/spec_plan.rs:1194-1230 and :1390-1393, core/config.schema.json (web_search, project_doc_max_bytes).
 */
export function pureEngineThreadOverrides() {
  return { sandbox: 'read-only', approvalPolicy: 'never',
    config: { features: { shell_tool: false, unified_exec: false, view_image: false }, web_search: 'disabled', project_doc_max_bytes: 0 } }
}
