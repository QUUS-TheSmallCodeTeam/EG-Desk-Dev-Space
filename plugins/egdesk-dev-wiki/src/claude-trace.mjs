// Claude Code records context as a typed attachment. A hook response, a
// rendered reminder or a quotation in a reply cannot establish receipt.
import fs from 'node:fs'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { indirectAuthor, indirectMessage, isDirectText, unwrapT3Prompt } from './conversation.mjs'
import { rootKeyOf } from './indexer.mjs'
import { promptDigest, tracePreparation } from './prompt-trace.mjs'
import { capabilityDeliveryScope, findRepo } from './readers.mjs'
import { containsSecret } from './sanitizer.mjs'
import { assertPlainAncestors } from './schema.mjs'
import { openPromptTraceStore, validHookSession } from './store.mjs'

const MAX_BYTES = 16 * 1024 * 1024
const unavailable = () => ({ status: 'unavailable', entries: [] })
const canonical = value => typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === value
const owned = info => info.isFile() && info.nlink === 1 && (!process.getuid || info.uid === process.getuid())
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs

export function validClaudeSession(id) {
  return validHookSession(id) && /^[a-zA-Z0-9_-]+$/.test(id) && !containsSecret(id)
}

// Never search for a session under another checkout. Distinct working
// directories can encode to the same name, so also verify cwd on each row.
function expectedFile(env, sessionId, root) {
  const home = env.HOME || env.USERPROFILE
  if (!canonical(home) || !canonical(root) || !validClaudeSession(sessionId)) return
  return path.join(home, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'), sessionId + '.jsonl')
}

export function claudeTranscriptPath(env, sessionId, root) {
  const file = expectedFile(env, sessionId, root)
  if (!file) return
  try {
    assertPlainAncestors(path.dirname(file))
    if (owned(fs.lstatSync(file)) && fs.realpathSync.native(file) === file) return file
  } catch { /* No trusted transcript yet. */ }
}

/**
 * Claude Code가 작업자나 대화에 따로 만들어 준 작업 사본이면, 그것을 부른 대화의 저장소. 대화 기록은 이 저장소의 이름으로 남는다.
 * 부른 대화가 T3처럼 연결된 작업 사본에서 돌아도 새 사본은 본 저장소 아래에 생긴다. 그때는 대화를 시작한 자리로 안다.
 */
export function worktreeOwner(env, root) {
  const repo = /^(.+)\/\.claude\/worktrees\/[^/]+$/.exec(root ?? '')?.[1]
  const start = repo && env.CLAUDE_PROJECT_DIR && findRepo(env.CLAUDE_PROJECT_DIR)?.root
  return start && start !== root ? start : repo
}

export const claudeHostSession = env => env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID

export function isClaudeHook(env, payload, root) {
  // A nested Codex shell can inherit all of the Claude environment.
  if (env.CODEX_THREAD_ID !== undefined || env.CODEX_SESSION_ID !== undefined) return false
  if (payload.transcript_path !== undefined) return [root, worktreeOwner(env, root)].some(owner => owner && payload.transcript_path === expectedFile(env, payload.session_id, owner))
  return !!(env.CLAUDE_PROJECT_DIR || claudeHostSession(env) || env.CLAUDECODE)
}

function readTranscript(file) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const info = fs.fstatSync(fd)
    const current = () => fs.realpathSync.native(file) === file && sameFile(info, fs.lstatSync(file))
    if (!owned(info) || !current()) return
    let offset = Math.max(0, info.size - MAX_BYTES)
    let data = Buffer.alloc(info.size - offset)
    if (fs.readSync(fd, data, 0, data.length, offset) !== data.length || !current()) return
    if (offset) {
      const skip = data.indexOf(10) + 1
      if (!skip) return
      offset += skip
      data = data.subarray(skip)
    }
    // Neither a complete-looking JSON value nor a partial UTF-8 character
    // at the append boundary belongs to the last committed line.
    data = data.subarray(0, data.lastIndexOf(10) + 1)
    if (isUtf8(data)) return { transcript: data.toString('utf8'), offset, current }
  } catch { /* Preserve only the local preparations. */ }
  finally { if (fd !== undefined) fs.closeSync(fd) }
}

const truncated = value => value?.truncated || value?.isTruncated || value?.is_truncated ||
  [value?.truncatedFields, value?.truncated_fields].some(keys => keys != null && (!Array.isArray(keys) || keys.length))
const wrongSession = (row, id) => [row?.sessionId, row?.session_id, row?.conversationId, row?.conversation_id,
  row?.rootConversationId, row?.root_conversation_id].some(value => value != null && value !== id)
const hostNotice = text => /<\/?(?:teammate-message|command-name|local-command-stdout|local-command-caveat)\b/i.test(text)
const directSources = ['user', 'human', 'sdk', 'cli', 'repl']
const indirect = row => indirectMessage(row) || row.isCompactSummary || row.isVisibleInTranscriptOnly ||
  row.toolUseResult != null || row.sourceToolAssistantUUID != null || truncated(row) || truncated(row.message) ||
  (row.userType != null && row.userType !== 'external') || (row.rowSource != null && row.rowSource !== 'local') ||
  (row.promptSource != null && row.promptSource !== 'typed' && !directSources.includes(row.promptSource)) ||
  (row.turnOrigin != null && !directSources.includes(row.turnOrigin))

function promptId(row) {
  const ids = [row.promptId, row.prompt_id, row.turnPromptId, row.turnId, row.turn_id].filter(id => id != null)
  if (!ids.length) return null
  // A host identifier must never reproduce the local fallback namespace.
  if (ids.every(id => id === ids[0]) && validHookSession(ids[0]) && !/^(?:local|first|unbound):/.test(ids[0])) return ids[0]
}

// Capture a file boundary only from the canonical host file, never from a
// caller's byte count. A local serial alone is not a host turn identifier.
export function claudePreparation({ env, root, store, delivery, payload, hostPrompt }, serial, observed, selected) {
  const { sessionId } = delivery
  if (!serial || !observed.scope || !validClaudeSession(sessionId) || !store.claudePromptSince(sessionId) ||
      indirect(payload) || hostNotice(payload.prompt) || payload.cwd !== root || (env.CLAUDE_PROJECT_DIR && env.CLAUDE_PROJECT_DIR !== root) ||
      wrongSession(payload, sessionId) || [claudeHostSession(env), env.EGDESK_DEV_WIKI_CLAUDE_SESSION]
        .some(id => id != null && id !== sessionId) ||
      [payload.hook_event_name, payload.hookEventName].some(name => name != null && name !== 'UserPromptSubmit')) return
  const id = promptId(payload)
  if (id === undefined) return
  const expected = expectedFile(env, sessionId, root)
  if (payload.transcript_path != null && payload.transcript_path !== expected) return
  // With a native prompt ID, asynchronous queue writes make a byte
  // position both unnecessary and unreliable.
  const file = id == null && claudeTranscriptPath(env, sessionId, root)
  const cursor = file ? fs.lstatSync(file).size || undefined : undefined
  const turnId = id ?? (cursor ? 'local:' : file ? 'first:' : 'unbound:') + serial
  const record = tracePreparation({ ...observed, sessionId, serial, turnId, cursor, prompt: hostPrompt, selected })
  return (target, text, included, rendered) => {
    // Reuse the formatter's ordered edition fingerprints. Directives may
    // precede the block but have no numbered edition of their own.
    const channel = { recordPromptTrace: (id, scope, fields) => target.recordPromptTrace(id, scope, fields, 'claude') }
    record(channel, text, rendered?.included.length ?? 0, rendered)
  }
}

const instant = value => typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value

// Claude adds attachments for file references, reminders and other host
// features. Only cross the main user's uninterrupted chain. Another hook
// or a queued command closes the current question's receipt window.
function turnAttachment(row) {
  const a = row.attachment
  return row.userType === 'external' && row.isSidechain === false && row.message == null &&
    typeof a?.type === 'string' && /^[a-z][a-z0-9_-]*$/.test(a.type) &&
    !/^(?:hook|queued[_-]commands?|command[_-]queue|queue[_-]operation)(?:[_-]|$)/.test(a.type) &&
    [row, a].every(part => part.hookEvent == null && part.hookName == null &&
      part.hookEventName == null && part.hook_event_name == null) && !truncated(a) && !indirectMessage(a)
}

function userPrompt(row, sessionId) {
  const { message } = row
  if (message?.role !== 'user' || indirectAuthor(row, sessionId)) return
  // Judge only what the person wrote inside a T3 envelope. The fingerprint
  // still covers the host's own text, exactly as recorded.
  const text = unwrapT3Prompt(message.content)
  if (!isDirectText(text) || hostNotice(text)) return
  return message.content
}

// The renderer wraps this array in system-reminder tags. Match the raw
// individual item, without trimming, joining items or searching rendered text.
function hookBlock(row) {
  const a = row.attachment
  if (row.message != null || row.tool_calls != null || row.toolCalls != null ||
      [row.role, row.renderedRole, a?.role].some(role => role != null && role !== 'system') ||
      [row.hookEventName, row.hook_event_name, a?.hookEventName].some(name => name != null && name !== 'UserPromptSubmit') ||
      [row.source, a?.source].some(source => source != null && source !== 'system') ||
      a?.type !== 'hook_additional_context' || a.hookEvent !== 'UserPromptSubmit' ||
      a.hookName !== 'UserPromptSubmit' || a.isStartup || indirectMessage(a) || truncated(a) ||
      !Array.isArray(a.content) || !a.content.length || a.content.length > 256 || !a.content.every(text => typeof text === 'string' && text)) return
  return a.content
}

// A clock reversal makes every conflicting request ambiguous, even when the
// two adjacent rows in timestamp order have increasing request numbers.
function connectEditions(entries, traces) {
  const submitted = entry => entry.submittedAt ?? entry.at
  const newer = (i, j) => traces[i].serial > traces[j].serial && entries[i].at > entries[j].at &&
    submitted(entries[i]) > submitted(entries[j])
  const settled = entries.map((_, i) => entries.every((_, j) => i === j || newer(Math.min(i, j), Math.max(i, j))))
  const nearest = new Map()
  for (let i = entries.length - 1; i >= 0; --i) {
    const entry = entries[i], pages = traces[i].editions
    if (!entry.hookReceipt || !pages) continue
    entry.editions = pages.map((page, slot) => {
      const { rev, stale, pageHash, editionHash } = page
      const mark = { rev, stale }
      const prior = nearest.get(pageHash)
      // Remember even an uncertain occurrence. Never skip over it to
      // manufacture a connection to an older, more convenient edition.
      nearest.set(pageHash, { i, slot: slot + 1, rev, editionHash })
      if (!prior || prior.i <= i || !settled[i] || !settled[prior.i]) return mark
      const { submittedAt, receivedAt } = entries[prior.i]
      if (receivedAt < entry.submittedAt && (rev === prior.rev) === (editionHash === prior.editionHash)) {
        mark.prior = { submittedAt, receivedAt, slot: prior.slot }
      }
      return mark
    })
  }
}

export const matchClaudeReceipts = input => compareReceipts(input).entries

function compareReceipts({ root, sessionId, scope, traces: rows, transcript = '', offset = 0, now }) {
  if (!validClaudeSession(sessionId) || !canonical(root)) return { entries: [], complete: false }
  const digest = (kind, value) => promptDigest(scope, sessionId, kind, value)
  const traces = rows.toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.serial - a.serial)
  const entries = traces.map(({ at, preparedAt, route, pick_s1, pick_s2, classify_turn, selected, included }) =>
    ({ status: 'prepared', at, preparedAt, route, pick_s1, pick_s2, classify_turn, selected, included }))
  const incomplete = { entries, complete: false }
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof transcript !== 'string' || Buffer.byteLength(transcript) > MAX_BYTES) return incomplete
  const seen = new Set(), receipts = new Map()
  let pending, previous = -1, previousTurn = -1
  for (let from = 0, end; (end = transcript.indexOf('\n', from)) !== -1; from = end + 1) {
    const line = transcript.slice(from, end + 1)
    const start = offset
    offset += Buffer.byteLength(line)
    const user = pending
    pending = undefined
    let row
    try { row = JSON.parse(line) } catch { continue }
    const compact = row?.type === 'system' && row.subtype === 'compact_boundary'
    if (!compact && row?.type !== 'user' && row?.type !== 'attachment') continue
    if (row.sessionId !== sessionId || row.cwd !== root || indirect(row) || !instant(row.timestamp) ||
        [row, row.message, row.attachment].some(part => wrongSession(part, sessionId) ||
          (part?.cwd != null && part.cwd !== root))) continue
    if (compact) {
      // Compaction restarts the turn counter, never UUID or step identity.
      previousTurn = -1
      continue
    }
    // Native records use UUIDs and parent pointers, not array indices.
    // Never re-use a record or walk a broken chain to reach another turn.
    if (!validHookSession(row.uuid) || seen.has(row.uuid) || row.uuid === row.parentUuid) return incomplete
    seen.add(row.uuid)
    const step = row.step_index ?? row.stepIndex ?? row.step
    if (step != null) {
      if (!Number.isSafeInteger(step) || step <= previous ||
          [row.step, row.stepIndex].some(n => n != null && n !== step)) return incomplete
      previous = step
    }
    if (row.type === 'user') {
      const text = userPrompt(row, sessionId)
      if (text && row.turnPosition != null) {
        const { turnIndex } = row.turnPosition
        if (!Number.isSafeInteger(turnIndex) || turnIndex <= previousTurn) return incomplete
        previousTurn = turnIndex
      }
      const id = promptId(row)
      if (text && id !== undefined) pending = { uuid: row.uuid, id, start, step, submittedAt: row.timestamp,
        promptHash: digest('prompt', text), positions: new Set([start, offset]) }
      continue
    }
    if (!user) continue
    const turn = promptId(row)
    if (turn !== null && (turn === undefined || turn !== user.id)) continue
    if (row.parentUuid !== user.uuid || (user.step != null && step !== user.step + 1)) return incomplete
    if (turnAttachment(row)) {
      user.positions.add(offset)
      pending = { ...user, uuid: row.uuid, step }
      continue
    }
    const block = hookBlock(row)
    const receivedAt = row.timestamp
    if (!block || receivedAt < user.submittedAt || Date.parse(receivedAt) > now ||
        Date.parse(receivedAt) - Date.parse(user.submittedAt) > 600_000) continue
    const hashes = block.map(text => digest('context', text))
    // Only bind a preparation bracketed by the two observed host clocks.
    // Never replace an early submission with the later preparation time.
    const candidates = traces.filter(trace => {
      if (!trace.turnHash || trace.promptHash !== user.promptHash || !trace.textHash ||
          !instant(trace.at) || !instant(trace.preparedAt) || trace.at > trace.preparedAt ||
          user.submittedAt > trace.at || trace.preparedAt > receivedAt ||
          hashes.indexOf(trace.textHash) < 0 || hashes.indexOf(trace.textHash) !== hashes.lastIndexOf(trace.textHash)) return false
      // Older indexes can have a cursor even for a native ID. Only local
      // stand-ins need the hook's byte boundary to identify this turn.
      if (user.id != null && trace.turnHash === digest('turn', user.id)) return true
      return trace.cursor != null ? user.positions.has(trace.cursor) && trace.turnHash === digest('turn', 'local:' + trace.serial)
        : user.start === 0 && trace.turnHash === digest('turn', 'first:' + trace.serial)
    })
    if (candidates.length !== 1) continue
    const [trace] = candidates
    receipts.set(trace, receipts.has(trace) ? null : { submittedAt: user.submittedAt, receivedAt })
  }
  const matched = traces.map(trace => receipts.get(trace))
  for (const [i, receipt] of matched.entries()) {
    if (receipt) Object.assign(entries[i], { status: 'matched', hookReceipt: true, ...receipt })
  }
  connectEditions(entries, traces)
  return { entries, complete: true }
}

export function claudePromptTrace({ env, root, sessionId, onValidate }) {
  if (!validClaudeSession(sessionId) || !canonical(root)) return unavailable()
  try {
    const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
    if (!scope || env.EGDESK_DEV_WIKI_HOOKS === 'off') return unavailable()
    const read = () => {
      const store = openPromptTraceStore({ env })
      try {
        store.rootKey = rootKeyOf(root)
        const since = store.claudePromptSince(sessionId)
        if (since) return { since, traces: store.promptTraces(sessionId, scope, { channel: 'claude', includeEditions: true }) }
      } finally { store.close() }
    }
    const snapshot = read()
    if (!snapshot) return unavailable()
    const file = claudeTranscriptPath(env, sessionId, root)
    const window = file && readTranscript(file)
    const { entries, complete } = compareReceipts({ root, sessionId, scope, traces: snapshot.traces, ...window, now: Date.now() })
    const before = JSON.stringify(snapshot)
    const validate = () => {
      try {
        return env.EGDESK_DEV_WIKI_HOOKS !== 'off' && capabilityDeliveryScope(env, root, { pinnedOnly: true }) === scope &&
          claudeTranscriptPath(env, sessionId, root) === file && (!window || window.current()) && JSON.stringify(read()) === before
      } catch { return false }
    }
    if (!validate()) return unavailable()
    onValidate?.(validate)
    return { status: 'available', provider: 'claude', hostAvailable: !!window && complete, trimmed: !!window?.offset, entries }
  } catch { return unavailable() }
}
