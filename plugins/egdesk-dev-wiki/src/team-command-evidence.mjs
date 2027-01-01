import fs from 'node:fs'
import path from 'node:path'
import { readT3Team } from './team-direct-input.mjs'
import { t3Thread } from './team-connection.mjs'
import { claudeTranscriptPath } from './claude-trace.mjs'
import { antigravityTranscriptPath } from './antigravity-trace.mjs'
import { isRollout } from './conversation.mjs'
import { teamDigest } from './team-command-state.mjs'
import { printed } from './team-command-result.mjs'

const active = /^(?:running|pending|in_progress|queued|started|backgrounded)$/iu
const finished = /^(?:completed|done|exited|succeeded|success|failed|error|cancelled|canceled|interrupted|stopped|killed|terminated)$/iu
const success = /^(?:completed|done|succeeded|success)$/iu
const broken = /^(?:failed|error)$/iu
const canceled = /^(?:cancelled|canceled|interrupted|stopped|killed)$/iu
const handleOf = object => object?.backgroundTaskId ?? object?.session_id ?? object?.sessionId ??
  object?.commandId ?? object?.CommandId ?? object?.command_id ?? object?.process_id
const exitOf = object => object?.exit_code ?? object?.exitCode ?? object?.ExitCode
const equal = (a, b) => a != null && b != null && String(a) === String(b)
const resultText = result => typeof result === 'string' ? result : result?.content?.length === 1 && result.content[0]?.type === 'text' ? result.content[0].text : ''

export function teamResult(result, { continuation = false, claude = false } = {}) {
  const text = resultText(result)
  // These prefixes belong to Codex's tool result envelope. The command's
  // own text follows Output or Final output, where status lines are data.
  const statusLine = /^Chunk ID: [a-f0-9]+\r?\nWall time: [\d.]+ seconds\r?\n(Process (?:running with session ID|exited with code)) (-?\d+)(?:\r?\n|$)/u.exec(text)
  if (statusLine) return statusLine[1].includes('running') ? { handle: statusLine[2], running: true } : { done: true, successful: statusLine[2] === '0' }
  if (!result || typeof result !== 'object') return {}
  const status = result.status ?? result.Status ?? result.commandStatus ?? result.CommandStatus
  const handle = handleOf(result)
  if (result.isRunning || result.running || active.test(status ?? '') || result.retrieval_status === 'not_ready' ||
    (handle != null && !continuation && !finished.test(status ?? ''))) return { handle, running: true }
  const code = exitOf(result)
  if (Number.isInteger(code)) return { done: true, successful: code === 0, ...(handle != null && { handle }) }
  if (result.interrupted === true || result.isError === true || canceled.test(status ?? '')) return { done: true, successful: false }
  // Claude reports a finished command without a status or an exit code. A failed
  // one never has this shape: it is recorded as is_error with a text result.
  const plain = claude && status == null && result.interrupted === false && typeof result.stdout === 'string'
  if (plain || finished.test(status ?? '')) {
    return { done: true, successful: plain || success.test(status ?? ''), ...(handle != null && { handle }) }
  }
  return { handle }
}

export function commandTranscript(env, { channel, session, root, transcript }) {
  try {
    if (channel === 'antigravity') return antigravityTranscriptPath(env, session)
    // A conversation may have started in a folder below the checkout, so the
    // path in the hook is used when it is this session's own file.
    const claude = channel === 'claude'
    if (claude && transcript === undefined) return claudeTranscriptPath(env, session, root)
    if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return null
    const home = env.HOME || env.USERPROFILE
    const base = fs.realpathSync(claude ? path.join(home, '.claude', 'projects') : path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions'))
    const actual = fs.realpathSync(transcript)
    const name = path.basename(actual)
    return actual.startsWith(base + path.sep) && (claude ? name === session + '.jsonl'
      : isRollout(name, session)) ? actual : null
  } catch { return null }
}

// Claude keeps the calls of its native workers in a file of their own.
function workerTranscript(file, { channel, session, worker }) {
  const agent = channel === 'claude' && /^[A-Za-z0-9_-]{1,100}$/u.exec(worker?.split('/').at(-1) ?? '')?.[0]
  return agent ? [path.join(path.dirname(file), session, 'subagents', 'agent-' + agent + '.jsonl')] : []
}

/** 이 사용자의 보통 파일의 끝부분. cut은 앞이 잘렸는지이다. */
function tail(file, limit) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid()) return null
    const start = Math.max(0, info.size - limit)
    const data = Buffer.alloc(info.size - start)
    const size = fs.readSync(fd, data, 0, data.length, start)
    return { text: data.subarray(0, size).toString('utf8'), cut: start > 0 }
  } catch { return null }
  finally { if (fd != null) fs.closeSync(fd) }
}

function transcriptRows(file) {
  const { text = '', cut } = tail(file, 512 * 1024) ?? {}
  return text.split('\n').slice(cut ? 1 : 0, -1).flatMap(line => {
    try { return [JSON.parse(line)] } catch { return [] }
  })
}

function antigravityCommandEnd(rows, job) {
  if (!job.commandHash || job.shellBackground) return null
  // The Antigravity transcript has no tool-call ID on this pair. Match a
  // unique single run_command step in the owned conversation and read only
  // its immediately adjacent, structured result. Ambiguous repeats expire.
  const calls = rows.filter(row => row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' &&
    row.tool_calls?.length === 1 && row.tool_calls[0]?.name === 'run_command' &&
    Date.parse(row.created_at) >= job.at - 45_000 && Date.parse(row.created_at) <= job.at + 3000 &&
    teamDigest([row.tool_calls[0]?.args?.CommandLine]) === job.commandHash)
  if (calls.length !== 1) return null
  const results = rows.filter(row => row.type === 'GENERIC' && row.source === 'MODEL' &&
    row.step_index === calls[0].step_index + 1 && row.status === 'DONE' && Number.isInteger(row.exit_code))
  return results.length === 1 ? { done: true, successful: results[0].exit_code === 0, output: results[0].content } : null
}

export function transcriptCommandEnd(rows, job) {
  if (job.channel === 'antigravity') return antigravityCommandEnd(rows, job)
  let handle = job.handle
  const polls = new Set()
  for (const row of rows) {
    const payload = row.payload ?? {}
    const item = payload.item ?? {}
    if (job.channel === 'claude') {
      const result = row.toolUseResult
      const content = Array.isArray(row.message?.content) ? row.message.content : []
      if (row.sessionId !== job.session) continue
      const own = row.type === 'user' && content.find(part => part?.type === 'tool_result' && part.tool_use_id === job.id)
      if (own) {
        // A command which failed, was refused or was interrupted gets no
        // PostToolUse hook. Only a part sent behind with & may still run.
        if (own.is_error === true && !job.shellBackground) return { done: true, successful: false }
        handle ??= handleOf(result)
        const state = teamResult(result, { claude: true })
        if (state.done && !job.background) return { ...state, output: printed(result) }
      }
      if (row.type === 'assistant') for (const part of content) {
        if (part?.type === 'tool_use' && ['TaskOutput', 'TaskStop'].includes(part.name) && equal(part.input?.task_id, handle)) polls.add(part.id)
      }
      if (row.type === 'user' && content.some(part => part?.type === 'tool_result' && polls.has(part.tool_use_id))) {
        const state = teamResult(result?.task ?? result, { continuation: true })
        if (state.done && result?.retrieval_status !== 'not_ready') return { ...state, output: printed(result?.task) }
      }
      // A finished background command is first put on the queue of things to tell the model. A conversation which
      // was idle by then has it only there; a working one also gets it in the next request.
      const told = row.type === 'queue-operation' && row.operation === 'enqueue' && typeof row.content === 'string' ? [{ text: row.content }]
        : row.type === 'api-request-blob' && row.message?.role === 'system' ? content : []
      for (const part of told) {
        for (const block of (part?.text ?? '').matchAll(/<task-notification>([^]*?)<\/task-notification>/gu)) {
          const field = key => new RegExp('<' + key + '>([^<]+)</' + key + '>').exec(block[1])?.[1]
          if (field('tool-use-id') === job.id && (!handle || equal(field('task-id'), handle)) && finished.test(field('status') ?? '')) {
            // The notice names the file with what the command printed.
            const said = tail(field('output-file'), 64 * 1024)
            return { done: true, successful: success.test(field('status')), ...(said && { output: said.text }) }
          }
        }
      }
      continue
    }
    if (row.type === 'event_msg' && payload.thread_id === job.session && payload.type === 'item_completed' &&
        item.type === 'CommandExecution' && (item.id === job.id || equal(item.process_id, handle))) {
      const state = teamResult(item, { continuation: true })
      if (state.done && !job.shellBackground) return { ...state, output: printed(item) }
      handle ??= handleOf(item)
    }
    if (row.type !== 'response_item') continue
    if (['function_call', 'custom_tool_call'].includes(payload.type) && payload.name === 'write_stdin') {
      try {
        if (equal(JSON.parse(payload.arguments ?? payload.input).session_id, handle)) polls.add(payload.call_id)
      } catch { /* Ignore an incomplete host entry. */ }
    }
    if (['function_call_output', 'custom_tool_call_output'].includes(payload.type) &&
      (payload.call_id === job.id || polls.has(payload.call_id))) {
      const state = teamResult(payload.output, { continuation: polls.has(payload.call_id) })
      if (state.done && !job.shellBackground && (!job.background || polls.has(payload.call_id))) return { ...state, output: printed(payload.output) }
      if (payload.call_id === job.id) handle ??= state.handle
    }
  }
  return null
}

export function projectedCommandEnd(env, job) {
  const thread = t3Thread(env)
  if (!thread) return null
  return readT3Team(env, db => {
    const since = new Date(job.at - 3000).toISOString()
    const rows = db.prepare(`SELECT i.type,i.status,i.run_id,i.payload_json FROM orchestration_v2_projection_turn_items i
      WHERE thread_id=? AND type IN ('command_execution','dynamic_tool','run_interrupt_request')
        AND updated_at>=? ORDER BY ordinal DESC LIMIT 256`).all(thread, since)
    let start
    const alike = []
    for (const row of rows) {
      const item = JSON.parse(row.payload_json)
      if (job.handle != null && !job.shellBackground && /(?:command[_ ]status|command[_ ]output|write[_ ]stdin)/iu.test(item.name ?? item.title ?? '')) {
        try {
          const recorded = typeof item.input === 'string' ? JSON.parse(item.input) : item.input
          const output = typeof item.output === 'string' && item.output.trim().startsWith('{') ? JSON.parse(item.output) : item.output
          if (equal(handleOf(recorded?.arguments ?? recorded), job.handle)) {
            const state = teamResult(output, { continuation: true })
            if (state.done) return { ...state, output: printed(output) }
          }
        } catch { /* A tool output can be ordinary text. */ }
      }
      if (item.nativeItemRef?.nativeId === job.id || item.id === job.id) {
        start ??= { row, item }
      } else if (job.commandHash && typeof item.input === 'string' && Date.parse(item.startedAt) >= job.at - 3000 &&
          teamDigest([item.input]) === job.commandHash) alike.push({ row, item })
    }
    // Antigravity's hook and T3 may number the same call differently. Match by
    // the command only when one call can be meant.
    if (alike.length === 1) start ??= alike[0]
    if (start && !job.shellBackground) {
      const { row, item } = start
      const output = printed(item.output)
      const state = teamResult(item.output)
      const code = exitOf(item)
      if (finished.test(row.status) && state.done && !job.explicitBackground) return { ...state, output }
      if (canceled.test(row.status)) return { done: true, successful: false }
      // Claude leaves a failed command without an exit code.
      if (broken.test(row.status) && !state.handle) return { done: true, successful: false }
      if (finished.test(row.status) && !state.handle && Number.isInteger(code) && (!job.explicitBackground || job.channel === 'antigravity')) {
        return { done: true, successful: code === 0 && item.isError !== true, output }
      }
      if (row.type === 'dynamic_tool' && finished.test(row.status) && !job.background) {
        return { done: true, successful: success.test(row.status) && item.isError !== true, output }
      }
    }
    const stamp = new Date(job.at).toISOString()
    const runs = `SELECT r.run_id,r.status,json_extract(r.payload_json, '$.delegatedTaskId') AS task FROM orchestration_v2_projection_runs r`
    const during = 'r.requested_at<=? AND (r.completed_at IS NULL OR r.completed_at>=?) ORDER BY r.ordinal DESC LIMIT 1'
    // A command inside a separately started engine is known only by its time.
    const run = start?.row.run_id ? db.prepare(`${runs} WHERE r.thread_id=? AND r.run_id=?`).get(thread, start.row.run_id)
      : db.prepare(`${runs} LEFT JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id=r.provider_thread_id
        WHERE r.thread_id=? AND (r.provider_thread_id=? OR json_extract(p.payload_json, '$.nativeThreadRef.nativeId')=?)
        AND ${during}`).get(thread, job.session, job.session, stamp, stamp) ??
        db.prepare(`${runs} WHERE r.thread_id=? AND ${during}`).get(thread, stamp, stamp)
    if (run && (canceled.test(run.status) || rows.some(row => row.run_id === run.run_id &&
        row.type === 'run_interrupt_request' && row.status === 'completed'))) return { done: true, successful: false }
    // T3 marks the turn as failed when it closed the engine under it.
    if (run && broken.test(run.status) && !job.background) return { done: true, successful: false }
    if (job.worker) {
      const child = db.prepare(`SELECT status FROM orchestration_v2_projection_subagents
        WHERE thread_id=? AND (subagent_id=? OR provider_thread_id=? OR child_thread_id=?
          OR json_extract(payload_json, '$.nativeTaskRef.nativeId')=?) AND updated_at>=?
        ORDER BY updated_at DESC LIMIT 1`).get(thread, job.worker, job.worker, job.worker, job.worker, since)
      if (finished.test(child?.status ?? '')) return { done: true, successful: false }
    }
    // A delegated conversation has one row for each time it was given work. An
    // earlier row can be updated later, so only the row of this turn counts.
    if (run && active.test(run.status)) return null
    const delegated = run?.task ? db.prepare('SELECT s.status FROM orchestration_v2_projection_subagents s WHERE s.subagent_id=?').get(run.task)
      : db.prepare(`SELECT s.status FROM orchestration_v2_projection_subagents s
        WHERE s.child_thread_id=? AND s.updated_at>=? ORDER BY s.started_at DESC LIMIT 1`).get(thread, since)
    return finished.test(delegated?.status ?? '') ? { done: true, successful: false } : null
  })
}

/** 명령이 끝났는지, 성공했는지, 무엇을 찍었는지(output). 끝난 증거가 없으면 null이고, 찍은 글을 모르면 output이 없다. */
export function commandObservedEnd(env, job) {
  const file = commandTranscript(env, job)
  for (const source of file ? [file, ...workerTranscript(file, job)] : []) {
    const state = transcriptCommandEnd(transcriptRows(source), job)
    if (state) return state
  }
  return projectedCommandEnd(env, job)
}
