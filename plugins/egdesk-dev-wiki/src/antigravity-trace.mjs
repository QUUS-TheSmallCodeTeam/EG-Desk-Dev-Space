// The transcript belongs to the host. Neither a hook return nor a planner
// mentioning a wiki title establishes receipt or compliance.
import fs from 'node:fs'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { indirectAuthor, indirectMessage, isDirectText, linesFromEnd, unwrapT3Prompt } from './conversation.mjs'
import { rootKeyOf } from './indexer.mjs'
import { promptDigest } from './prompt-trace.mjs'
import { capabilityDeliveryScope } from './readers.mjs'
import { containsSecret } from './sanitizer.mjs'
import { assertPlainAncestors } from './schema.mjs'
import { openPromptTraceStore, validHookSession } from './store.mjs'

const MAX_BYTES = 16 * 1024 * 1024
const SDK_BANNER = 'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n'
const unavailable = () => ({ status: 'unavailable', entries: [] })

export function validAntigravitySession(sessionId) {
  return validHookSession(sessionId) && /^[a-zA-Z0-9_-]+$/.test(sessionId) && !containsSecret(sessionId)
}

export function* clientDirectories(home) {
  for (const client of ['antigravity-cli', 'antigravity', 'antigravity-ide']) yield path.join(home, '.gemini', client)
  // Only enumerate provider profiles. Never search other conversations
  // or accept a directory supplied by a transcript or a hook payload.
  const providers = path.join(home, '.t3', 'userdata', 'providers', 'antigravity')
  try {
    assertPlainAncestors(providers)
    if (fs.realpathSync.native(providers) !== providers) return
    for (const entry of fs.readdirSync(providers, { withFileTypes: true })) {
      if (entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name)) {
        yield path.join(providers, entry.name, 'antigravity-acp')
      }
    }
  } catch { /* T3 is optional. */ }
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs
const ownedFile = info => info.isFile() && info.nlink === 1 && (!process.getuid || info.uid === process.getuid())

// A full and a compact transcript in one directory are two views of the
// same session. Two distinct directories would make the owner ambiguous.
export function antigravityTranscriptPath(env, sessionId) {
  const home = env.HOME || env.USERPROFILE
  if (!home || !path.isAbsolute(home) || path.resolve(home) !== home || !validAntigravitySession(sessionId)) return
  let found
  for (const client of clientDirectories(home)) {
    const dir = path.join(client, 'brain', sessionId, '.system_generated', 'logs')
    try {
      assertPlainAncestors(dir)
    } catch { continue }
    try {
      let preferred
      for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
        const file = path.join(dir, name)
        const info = fs.lstatSync(file, { throwIfNoEntry: false })
        if (!info) continue
        if (found || !ownedFile(info) || fs.realpathSync.native(file) !== file) return
        preferred ??= file
      }
      found ??= preferred
    } catch { return }
  }
  return found
}

// Only inspect the named conversation. A missing or untrusted file leaves
// the index's preparations intact, with no attributed host events.
function readTranscript(file, { final = false, bytes = final ? 1024 * 1024 : MAX_BYTES } = {}) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const info = fs.fstatSync(fd)
    const current = () => fs.realpathSync.native(file) === file && sameFile(info, fs.lstatSync(file))
    if (!ownedFile(info) || !current()) return
    let offset = Math.max(0, info.size - bytes)
    let data = Buffer.alloc(info.size - offset)
    if (fs.readSync(fd, data, 0, data.length, offset) !== data.length || !current()) return
    if (offset) {
      const skip = data.indexOf(10) + 1
      if (!skip) return
      offset += skip
      data = data.subarray(skip)
    }
    // A concurrent append may stop inside a UTF-8 character. Only validate
    // complete lines, so an unfinished tail cannot hide earlier receipts.
    if (final && data.at(-1) !== 10) return
    data = data.subarray(0, data.lastIndexOf(10) + 1)
    if (isUtf8(data)) return { transcript: data.toString('utf8'), offset, current }
  } catch { /* No receipt. */ }
  finally { if (fd !== undefined) fs.closeSync(fd) }
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) return
  const time = Date.parse(value)
  if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)) return time
}

// The SDK drops fractions of a second. '03Z' covers that whole second, while
// '03.000Z' is one instant. Keep the reported form so a reader can tell them
// apart, and use the end of the second only as a comparison bound.
const wholeSecond = value => value.length === 20
const latest = value => Date.parse(value) + (wholeSecond(value) ? 999 : 0)

function hostStep(row, sessionId) {
  if (row?.status !== 'DONE' || typeof row.content !== 'string' || row.tool_calls?.length || row.toolCalls?.length ||
      !Number.isSafeInteger(row.step_index) || row.step_index < 0 || indirectMessage(row)) return
  if (row.truncated_fields != null && (!Array.isArray(row.truncated_fields) || row.truncated_fields.includes('content'))) return
  for (const key of ['conversationId', 'conversation_id', 'rootConversationId', 'root_conversation_id', 'sessionId', 'session_id']) {
    if (Object.hasOwn(row, key) && row[key] !== sessionId) return
  }
  const at = timestamp(row.created_at)
  const turn = row.turn_id ?? row.turnId
  if (at == null || (row.turn_id != null && row.turnId != null && row.turn_id !== row.turnId)) return
  if (turn != null && !validHookSession(turn) && !(Number.isSafeInteger(turn) && turn >= 0)) return
  return { index: row.step_index, at, latest: latest(row.created_at), turn,
    reported: wholeSecond(row.created_at) ? row.created_at : new Date(at).toISOString() }
}

function userPrompt(row, sessionId, allowIndirect = false) {
  if (!allowIndirect && (row.source !== 'USER_EXPLICIT' || indirectAuthor(row, sessionId))) return
  const request = row.content.match(/^\s*<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)
  const text = request?.[1]
  // Judge only what the person wrote inside a T3 envelope. The fingerprint
  // still covers the host's own text, exactly as recorded. A caller that
  // allows indirect text checks it against the T3 record, so a person may
  // paste these tags there.
  if (!text || (!allowIndirect && (/<\/?(?:USER_REQUEST|SYSTEM_MESSAGE)>/.test(text) || !isDirectText(unwrapT3Prompt(text))))) return
  // Consume each known trailer at most once, in host order. Never include
  // environment or settings text in the prompt fingerprint.
  let rest = row.content.slice(request[0].length).trim()
  for (const tag of ['ADDITIONAL_METADATA', 'USER_SETTINGS_CHANGE']) {
    if (!rest.startsWith('<' + tag + '>')) continue
    const close = '</' + tag + '>'
    const end = rest.indexOf(close)
    if (end < 0) return
    rest = rest.slice(end + close.length).trimStart()
  }
  if (rest) return
  return text.replace(/^\r?\n|\r?\n$/g, '')
}

// Stop 본문에는 답변이 없다. 호스트가 지정한 대화의 끝이 완전한 경우만 읽는다.
// 차례가 길면 그 차례의 요청은 읽은 범위보다 위에 있으므로 요청이 적힌 줄만 더 거슬러 찾는다. 이전 답으로 대신하지 않는다.
export function antigravityFinalAnswer(env, sessionId, supplied, { allowIndirect = false } = {}) {
  const file = antigravityTranscriptPath(env, sessionId)
  if (!file || typeof supplied !== 'string') return
  const named = supplied.startsWith('~/') ? path.join(env.HOME || env.USERPROFILE, supplied.slice(2)) : supplied
  if (file !== named && (named !== path.join(path.dirname(file), 'transcript.jsonl') || !fs.existsSync(named))) return
  const read = readTranscript(file, { final: true })
  if (!read) return
  const lines = read.transcript.trimEnd().split('\n')
  let reply
  const asked = row => {
    const step = hostStep(row, sessionId)
    if (!step || step.index >= reply.index || step.at > reply.latest || step.turn !== reply.turn) return
    const prompt = userPrompt(row, sessionId, allowIndirect)
    if (prompt && read.current()) return { prompt: unwrapT3Prompt(prompt), answer: reply.answer, answered: reply.latest }
  }
  try {
    for (let i = lines.length - 1; i >= 0; i--) {
      const row = JSON.parse(lines[i])
      if (!reply) {
        if (row?.type !== 'PLANNER_RESPONSE' || row.source !== 'MODEL' || typeof row.content !== 'string' || !row.content.trim()) return
        const step = hostStep(row, sessionId)
        if (!step) return
        reply = { ...step, answer: row.content }
      } else if (row?.type === 'USER_INPUT') return asked(row)
    }
    for (const line of linesFromEnd(file, ['"type":"USER_INPUT"'], { end: read.offset, until: Date.now() + 1500 })) {
      const row = JSON.parse(line)
      if (row?.type === 'USER_INPUT') return asked(row)
    }
  } catch { /* 온전하지 않은 줄이 있으면 이 답을 어느 요청의 것이라고 하지 않는다. */ }
}

/**
 * 뒤에서 돈 명령이 끝나면 호스트는 새 말 없이 모델을 다시 부르고, 호출 번호를 0으로 되돌린 채 앞선 말(prompt)을 그대로 보낸다.
 * 기록에서 같은 말 뒤에 이미 모델이 일했을 때만 그런 호출로 본다. 기록이 이번 호출 직전(steps)까지 적히지 않았거나 말이 다르면 새 말이다.
 */
export function antigravityContinues(env, sessionId, steps, prompt) {
  const file = antigravityTranscriptPath(env, sessionId)
  if (!file || !Number.isSafeInteger(steps) || typeof prompt !== 'string') return false
  // 앞선 말은 대개 끝의 1MB 안에 있다. 도구가 오래 돌아 더 멀면 한 번 더 읽는다.
  for (const bytes of [1024 * 1024, MAX_BYTES]) {
    const read = readTranscript(file, { final: true, bytes })
    if (!read) return false
    const lines = read.transcript.trimEnd().split('\n')
    let worked = false
    for (let i = lines.length - 1; i >= 0; i--) {
      if (worked && !/"source":\s*"USER_EXPLICIT"/.test(lines[i])) continue
      let row
      try { row = JSON.parse(lines[i]) } catch { return false }
      if (i === lines.length - 1 && !(row?.step_index >= steps - 1)) return false
      if (row.source === 'USER_EXPLICIT') return worked && userPrompt(row, sessionId, true)?.trim() === prompt.trim()
      if (row.source === 'MODEL') worked = true
      else if (row.source !== 'SYSTEM' && row.source !== 'SYSTEM_SDK') return false
    }
    if (!worked || !read.offset) return false
  }
  return false
}

function systemBlock(row) {
  if (!['SYSTEM', 'SYSTEM_SDK'].includes(row.source) || row.type !== 'SYSTEM_MESSAGE' ||
      (row.role != null && !['system', 'SYSTEM'].includes(row.role))) return
  const content = row.content.startsWith(SDK_BANNER) ? row.content.slice(SDK_BANNER.length) : row.content
  const body = content.match(/^<SYSTEM_MESSAGE>(?:\r?\n)?([\s\S]*?)(?:\r?\n)?<\/SYSTEM_MESSAGE>$/)?.[1]
  if (!body || /<\/?SYSTEM_MESSAGE>/.test(body)) return
  const header = body.match(/^The following system message was injected by a (SessionStart|PreInvocation) hook:\r?\n/)
  const label = header ?? body.match(/^(?:PreInvocation(?: hook)?|\[PreInvocation\]|\[Hook: PreInvocation\]):?\r?\n/)
  const event = header?.[1] ?? (label ? 'PreInvocation' : row.hook_event_name ?? row.hookEventName)
  for (const name of [row.hook_event_name, row.hookEventName]) if (name != null && name !== event) return
  const text = body.slice(label?.[0].length ?? 0)
  if (!text) return
  if (event === 'SessionStart') return { startup: true }
  if (event != null && event !== 'PreInvocation') return
  for (const n of [row.invocation_num, row.invocationNum]) if (n != null && n !== 0) return
  return { text, hook: event === 'PreInvocation' }
}

// Mirror the Codex reader's rules. A link carries only two observed clocks
// and an ordinal, to the nearest earlier receipt of the same page. Entries
// run from the newest to the oldest, with the request number of each.
function connectEditions(entries, serials, snapshots) {
  const submitted = row => Date.parse(row.submittedAt ?? row.at)
  // A question has one place only if its submission clock is its own and the
  // hook clock agrees with the request numbers. After a clock change neither
  // order can say which copy of a page came last.
  const settled = row => entries.every((other, i) => other === row || (submitted(other) !== submitted(row) &&
    Math.sign(serials[i] - serials[entries.indexOf(row)]) === Math.sign(Date.parse(other.at) - Date.parse(row.at))))
  for (const [i, row] of entries.entries()) {
    const pages = snapshots.get(row)
    if (!pages) continue
    row.editions = pages.map(({ pageHash, editionHash, rev, stale }) => {
      const mark = { rev, stale }
      if (!settled(row)) return mark
      for (const prior of entries.slice(i + 1)) {
        const earlier = snapshots.get(prior)
        const slot = earlier?.findIndex(page => page.pageHash === pageHash) ?? -1
        if (slot < 0) continue
        // The whole reported receipt, which its preparation never outlasts,
        // must be over before the next question. A revision that disagrees
        // with its digest is not evidence. Never skip an unclear receipt to
        // reach an older copy of the page.
        const { submittedAt, receivedAt } = prior
        if (settled(prior) && latest(receivedAt) < submitted(row) &&
            (rev === earlier[slot].rev) === (editionHash === earlier[slot].editionHash)) {
          mark.prior = { submittedAt, receivedAt, slot: slot + 1 }
        }
        break
      }
      return mark
    })
  }
}

// Pure comparison. Inputs are validated, channel-scoped rows from the index
// and a bounded host JSONL window. Never return a row, a hash or a message.
export const matchAntigravityReceipts = input => compareReceipts(input).entries

// Report separately whether the host window could be read to its end.
function compareReceipts({ sessionId, scope, traces: rows, transcript = '', offset = 0, now }) {
  const digest = (kind, value) => promptDigest(scope, sessionId, kind, value)
  // The reader shows the latest hook first. Do not rely on the caller's order.
  const traces = rows.toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.serial - a.serial)
  const entries = traces.map(({ at, preparedAt, route, pick_s1, pick_s2, classify_turn, selected, included }) =>
    ({ status: 'prepared', at, preparedAt, route, pick_s1, pick_s2, classify_turn, selected, included }))
  const matches = new Map()
  if (!Number.isSafeInteger(now) || typeof transcript !== 'string' || Buffer.byteLength(transcript) > MAX_BYTES) {
    return { entries, complete: false }
  }
  let user, previous = -1
  for (let from = 0, end; (end = transcript.indexOf('\n', from)) !== -1; from = end + 1) {
    const line = transcript.slice(from, end + 1)
    const start = offset
    offset += Buffer.byteLength(line)
    const pending = user
    // A planner response (even a tool call), another user or a damaged
    // line closes the window. Never search a reply for a copied block.
    user = undefined
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row?.type !== 'USER_INPUT' && row?.type !== 'SYSTEM_MESSAGE') continue
    const step = hostStep(row, sessionId)
    if (!step) continue
    if (step.index <= previous) return { entries, complete: false }
    previous = step.index
    if (row.type === 'USER_INPUT') {
      const prompt = userPrompt(row, sessionId)
      if (prompt) user = { ...step, start, promptHash: digest('prompt', prompt) }
      continue
    }
    if (!pending || step.index !== pending.index + 1 || step.latest < (pending.startupAt ?? pending.at) || step.at > now ||
        step.at - pending.at > 600_000 || step.turn !== pending.turn) continue
    const block = systemBlock(row)
    if (!block) continue
    // SessionStart can insert a step before PreInvocation. Only a native
    // trajectory count can bind a later block across such a boundary.
    if (block.startup) {
      user = { ...pending, index: step.index, startupAt: step.at }
      continue
    }
    const textHash = digest('context', block.text)
    const stepHash = digest('turn', 'PreInvocation:' + step.index)
    const candidates = traces.filter(trace => {
      if (!trace.turnHash || trace.promptHash !== pending.promptHash || trace.textHash !== textHash ||
          pending.at > Date.parse(trace.at) || Date.parse(trace.preparedAt) > Math.min(step.latest, now)) return false
      if (trace.cursor != null && trace.cursor !== start && trace.cursor !== pending.start) return false
      if (step.turn != null) return pending.startupAt == null && trace.turnHash === digest('turn', step.turn)
      // Without a native turn ID, compare the trajectory count captured
      // before injection, or require the exact file position for old hosts.
      return trace.turnHash === stepHash || (pending.startupAt == null && trace.cursor != null &&
        trace.turnHash === digest('turn', 'local:' + trace.serial))
    })
    if (candidates.length !== 1) continue
    const trace = candidates[0]
    matches.set(trace, matches.has(trace) ? null : { submittedAt: pending.reported, receivedAt: step.reported,
      hook: block.hook || (step.turn == null && trace.turnHash === stepHash && trace.cursor === start) })
  }
  const snapshots = new Map()
  for (const [trace, match] of matches) {
    if (!match) continue
    const entry = entries[traces.indexOf(trace)]
    Object.assign(entry, { status: 'matched', submittedAt: match.submittedAt, receivedAt: match.receivedAt })
    if (!match.hook) continue
    entry.hookReceipt = true
    if (trace.editions) snapshots.set(entry, trace.editions)
  }
  connectEditions(entries, traces.map(trace => trace.serial), snapshots)
  return { entries, complete: true }
}

// The result ends at the injected message. It carries no reply, citation or
// tool event, because this comparison never attributes one.
export function antigravityPromptTrace({ env, root, sessionId, onValidate }) {
  if (!validAntigravitySession(sessionId)) return unavailable()
  const read = () => {
    const store = openPromptTraceStore({ env })
    try {
      store.rootKey = rootKeyOf(root)
      const since = store.antigravityPromptSince(sessionId)
      if (!since) return
      const traces = store.promptTraces(sessionId, scope, { channel: 'antigravity', includeEditions: true })
      return { since, traces }
    } finally { store.close() }
  }
  let scope
  try {
    scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
    if (!scope || env.EGDESK_DEV_WIKI_HOOKS === 'off') return unavailable()
    const snapshot = read()
    if (!snapshot) return unavailable()
    const file = antigravityTranscriptPath(env, sessionId)
    const window = file && readTranscript(file)
    const { entries, complete } = compareReceipts({ scope, sessionId, traces: snapshot.traces, ...window, now: Date.now() })
    // Reopen the active index in case consent was withdrawn or the WAL
    // changed while reading the transcript, or later while rendering a copy.
    // The host file must also still be the one compared above.
    const before = JSON.stringify(snapshot)
    const validate = () => {
      try {
        return env.EGDESK_DEV_WIKI_HOOKS !== 'off' && capabilityDeliveryScope(env, root, { pinnedOnly: true }) === scope &&
          antigravityTranscriptPath(env, sessionId) === file && (!window || window.current()) && JSON.stringify(read()) === before
      } catch { return false }
    }
    if (!validate()) return unavailable()
    onValidate?.(validate)
    // As in the Codex reader, trimmed describes the host file alone. It does
    // not say whether the index has dropped an older preparation.
    return { status: 'available', provider: 'antigravity', hostAvailable: !!window && complete,
      trimmed: !!window?.offset, entries }
  } catch { return unavailable() }
}
