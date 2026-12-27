// Lane P6c: bridge-side recording-synchronized timeline writer.
// Flag EGDESK_RECORDING_TIMELINE and names here are temporary names (임시 이름).
//
// Contract:
//   - Inactive unless BOTH EGDESK_SCREEN_RECORDING === 'on' AND EGDESK_RECORDING_TIMELINE === 'on'.
//   - No independent enable/start toggle: opens <dir>/<id>.timeline.jsonl ONLY when a P6a
//     recording session starts (broadcast type 'recording' with state/status 'started'; every
//     other value, known or unknown, stops), and flushes & closes the file immediately when
//     recording stops.
//   - Single writer: this bridge service. Chrome-collected events arrive via the ingest route.
//   - Writes one JSONL line per event across all 5 sources:
//       { tMs, wallMs, source: 'browser'|'terminal'|'agent'|'file'|'desk', cardId, stepId?, kind, data }
//   - Terminal output is recorded as byte and line counts only, never as text (Lane P6S-b).
//   - Re-applies privacy redaction & forbidden-key stripping as defense-in-depth (every
//     string in `data` is sanitized again by buildTimelineEntry).

import fs from 'node:fs'
import path from 'node:path'
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { RECORDING_ID, isPidAlive, readLeftoverSidecar } from './egdesk-screen-recording.mjs' // H0CWIN F4 (임시 이름)
import {
  RECORDING_STATE_BRIDGE_TYPE,
  RECORDING_TIMELINE_CONSOLE_TEXT_FLAG,
  RECORDING_TIMELINE_FLAG,
  RECORDING_TIMELINE_INGEST_PATH,
  SCREEN_RECORDING_FLAG,
  buildTimelineEntry,
  formatTimelineJsonlLine,
  isRecordingActiveState,
  isRecordingTimelineConsoleTextEnabled,
  isRecordingTimelineEnabled,
  isSafeAbsoluteDir,
  isSafeRecordingId,
  normalizeRecordingSessionEvent,
  parseFiniteInt,
  sanitizeText,
  sanitizeUrl,
} from '../overlay/resources/EGDeskRecordingTimelineCore.sys.mjs'

export {
  RECORDING_STATE_BRIDGE_TYPE,
  RECORDING_TIMELINE_CONSOLE_TEXT_FLAG,
  RECORDING_TIMELINE_FLAG,
  RECORDING_TIMELINE_INGEST_PATH,
  SCREEN_RECORDING_FLAG,
  isRecordingTimelineConsoleTextEnabled,
  isRecordingTimelineEnabled,
}

const INGEST_BODY_LIMIT = 256 * 1024
const INGEST_MAX_EVENTS = 200
const MAX_INGEST_FUTURE_SKEW_MS = 60_000
/** 임시 이름 (Lane TLFIX): short bridge reordering window (ms) so chrome 250ms batches and immediate bridge events flush in monotonic wallMs order. */
export const DEFAULT_REORDER_WINDOW_MS = 400
const MAX_REORDER_BUFFER = 2000

const DARWIN_SYSTEM_SYMLINKS = new Set(['/tmp', '/var', '/etc'])

function hasSymlinkAncestorSync(cleanDir) {
  const pathImpl = /^[A-Za-z]:[\\/]/.test(cleanDir) ? path.win32 : path.posix
  const root = pathImpl.parse(cleanDir).root
  const rel = cleanDir.slice(root.length)
  if (!rel) return false
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  let cur = root
  for (const part of parts) {
    cur = pathImpl.join(cur, part)
    let st
    try { st = fs.lstatSync(cur) } catch (err) {
      if (err?.code === 'ENOENT') break
      return true
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && DARWIN_SYSTEM_SYMLINKS.has(cur) && st.uid === 0) {
        try { if (fs.realpathSync.native(cur) === `/private${cur}`) continue } catch {}
      }
      return true
    }
    if (!st.isDirectory()) return true
  }
  return false
}

function redactTimelineValue(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return value
  if (typeof value === 'string') return publicText(value, Number.MAX_SAFE_INTEGER)
  if (Array.isArray(value)) return value.map(item => redactTimelineValue(item, depth + 1))
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = redactTimelineValue(v, depth + 1)
    return out
  }
  return value
}

function normalizedSafeDir(dir) {
  if (!isSafeAbsoluteDir(dir) || dir.includes('\0')) return null
  if (dir.split(/[\\/]/).includes('..')) return null
  if (dir === '/' || /^[A-Za-z]:[\\/]$/.test(dir)) return dir
  const pathImpl = /^[A-Za-z]:[\\/]/.test(dir) ? path.win32 : path.posix
  return pathImpl.resolve(dir)
}

const FILE_OPEN_ROUTES = new Map([
  ['/v1/files/read', 'readFile'],
  ['/v1/files/drafts/read', 'readDraft'],
  ['/v1/files/drafts/create', 'createDraft'],
  ['/v1/files/projects/open', 'openProject'],
])

const FILE_SAVE_ROUTES = new Map([
  ['/v1/files/drafts/save', 'saveDraft'],
  ['/v1/files/drafts/save-original', 'saveOriginal'],
  ['/v1/files/save-as', 'saveAs'],
])

function safeSlice(text, max) {
  if (text.length <= max) return text
  let end = max
  if (end > 0 && end < text.length) {
    const hi = text.charCodeAt(end - 1)
    const lo = text.charCodeAt(end)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end -= 1
  }
  return text.slice(0, end)
}

function safeShortString(value, max = 120) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? safeSlice(trimmed, max) : null
}

function safeFilePathMeta(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const trimmed = raw.trim()
  if (/^(?:(?:blob|view-source|jar):)?file:/i.test(trimmed)) {
    return sanitizeUrl(trimmed, 240).url || null
  }
  const cleaned = sanitizeText(trimmed, { maxChars: 240 }).text
  return cleaned || null
}

function extractActivity(details) {
  if (!details || typeof details !== 'object') return null
  const act = details.activity && typeof details.activity === 'object' ? details.activity : details
  return act && typeof act === 'object' ? act : null
}

// The chat runtime calls every tool of EG-Desk's own and most of an engine's 'dynamicToolCall', and says which one it was in detail.tool. Only a plain
// name is taken from there: what an engine wrote as a sentence, a path or a file, and what looks like a secret, stays the kind.
const PLAIN_TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,119}$/
function dynamicToolName(act) {
  const said = act?.kind === 'dynamicToolCall' ? act.detail?.tool : null
  const name = typeof said === 'string' ? said.trim() : ''
  return PLAIN_TOOL_NAME.test(name) && publicText(name, 120) === name && sanitizeText(name, { maxChars: 120 }).text === name ? name : null
}

function extractCardId(obj) {
  if (!obj || typeof obj !== 'object') return null
  for (const key of ['cardId', 'browserCardId', 'terminalCardId', 'fileCardId']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return safeSlice(obj[key].trim(), 120)
  }
  if (obj.detail && typeof obj.detail === 'object') {
    for (const key of ['cardId', 'browserCardId']) {
      if (typeof obj.detail[key] === 'string' && obj.detail[key].trim()) return safeSlice(obj.detail[key].trim(), 120)
    }
  }
  return null
}

// H0CWIN F4 (임시 이름: closeLeftoverTimelines, TIMELINE_SUFFIX, NO_FOLLOW_APPEND, LEFTOVER_TAIL_BYTES, readTimelineTail, parseTimelineLine and
// the service options recordingsDir / isPidAlive): a bridge killed with SIGKILL never writes
// the stop line, so <id>.timeline.jsonl ends at recording.start (or any later line). When the service is made with recordingsDir and is on,
// each step log there whose recording's bridge is gone (readLeftoverSidecar: same id, sidecar runtime.bridgePid not alive) and whose last line
// is not recording.stop gets the usual stop line (same fields as closeSession; reason 'bridge-closing', the value a closing bridge already
// uses; wallMs = the last time the file shows, so tMs never runs backwards). Append only: existing bytes are never rewritten. Not touched:
// an empty file, a file whose first line is not this recording's recording.start, symlinks/hard links, names not made by start().
const TIMELINE_SUFFIX = '.timeline.jsonl'
const NO_FOLLOW_APPEND = fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW ?? 0)
const NO_FOLLOW_OPEN_APPEND = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW ?? 0)
const LEFTOVER_TAIL_BYTES = 64 * 1024 // 임시 이름 (H0CWIN F4): a closed log is recognised from its tail only; only an open one is read whole
const LEFTOVER_MAX_BYTES = 64 * 1024 * 1024

function readTimelineTail(filePath, size) {
  const start = Math.max(0, size - LEFTOVER_TAIL_BYTES)
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    const buf = Buffer.alloc(size - start)
    const n = fs.readSync(fd, buf, 0, buf.length, start)
    const lines = buf.subarray(0, n).toString('utf8').split('\n')
    if (lines.at(-1) === '') lines.pop()
    // the first line of a window that does not start at 0 may be cut, so it decides nothing
    return start === 0 || lines.length > 1 ? lines.at(-1) : null
  } finally {
    fs.closeSync(fd)
  }
}

function scanLeftoverTimeline(filePath, expectedStat) {
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    const fst = fs.fstatSync(fd)
    if (!fst.isFile() || fst.nlink !== 1 || fst.dev !== expectedStat.dev || fst.ino !== expectedStat.ino || fst.size === 0 || fst.size > LEFTOVER_MAX_BYTES) {
      return null
    }
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, fst.size))
    let offset = 0
    let firstLine = null
    let firstPrefix = ''
    let newlineCount = 0
    let lastByte = 0
    let tailBuf = Buffer.alloc(0)
    while (offset < fst.size) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, fst.size - offset), offset)
      if (n <= 0) break
      const slice = chunk.subarray(0, n)
      if (firstLine === null && firstPrefix.length < LEFTOVER_TAIL_BYTES) {
        const nl = slice.indexOf(0x0a)
        if (nl !== -1) {
          firstLine = firstPrefix + slice.subarray(0, nl).toString('utf8')
        } else {
          firstPrefix += slice.toString('utf8')
        }
      }
      for (let i = 0; i < n; i++) if (slice[i] === 0x0a) newlineCount += 1
      lastByte = slice[n - 1]
      const copy = Buffer.from(slice)
      const combined = tailBuf.length ? Buffer.concat([tailBuf, copy]) : copy
      tailBuf = combined.length > LEFTOVER_TAIL_BYTES ? combined.subarray(combined.length - LEFTOVER_TAIL_BYTES) : combined
      offset += n
    }
    if (offset === 0 || firstLine === null) return null
    const endsWithNewline = lastByte === 0x0a
    const lineCount = endsWithNewline ? newlineCount : newlineCount + 1
    const tailText = tailBuf.toString('utf8')
    const tailLines = tailText.split('\n')
    if (tailLines.at(-1) === '') tailLines.pop()
    const tailCut = offset > tailBuf.length && tailLines.length > 0
    const usableTail = tailCut ? tailLines.slice(1) : tailLines
    return { firstLine, lineCount, endsWithNewline, tailLines: usableTail }
  } finally {
    fs.closeSync(fd)
  }
}

function parseTimelineLine(line) {
  try {
    const value = JSON.parse(line)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/** 임시 이름 (H0CWIN F4): closes leftover step logs in `dir`; returns the recording ids it closed. */
export function closeLeftoverTimelines(options = {}) {
  const closed = []
  const opts = options && typeof options === 'object' ? options : {}
  const { dir, reason = 'bridge-closing', ownPid = process.pid, isAlive = isPidAlive, now = Date.now } = opts
  const cleanDir = normalizedSafeDir(dir)
  if (!cleanDir || hasSymlinkAncestorSync(cleanDir)) return closed
  let names = []
  try {
    const dirSt = fs.lstatSync(cleanDir)
    if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) return closed
    names = fs.readdirSync(cleanDir)
  } catch { return closed }
  for (const name of names) {
    const id = name.endsWith(TIMELINE_SUFFIX) ? name.slice(0, -TIMELINE_SUFFIX.length) : ''
    if (!RECORDING_ID.test(id)) continue
    const filePath = path.join(cleanDir, name)
    try {
      const st = fs.lstatSync(filePath)
      if (!st.isFile() || st.nlink !== 1 || st.size === 0 || st.size > LEFTOVER_MAX_BYTES) continue
      const tailLine = readTimelineTail(filePath, st.size)
      if (tailLine !== null && parseTimelineLine(tailLine)?.kind === 'recording.stop') continue
      if (!readLeftoverSidecar(cleanDir, id, { ownPid, isAlive })) continue
      const scanned = scanLeftoverTimeline(filePath, st)
      if (!scanned) continue
      const start = scanned.firstLine ? parseTimelineLine(scanned.firstLine) : null
      if (!start || start.kind !== 'recording.start' || start.source !== 'desk' || start.data?.recordingId !== id) continue
      if (parseTimelineLine(scanned.tailLines.at(-1))?.kind === 'recording.stop') continue
      const startedAtMs = parseFiniteInt(start.data?.startedAtMs) ?? parseFiniteInt(start.wallMs)
      let lastWallMs = null
      for (let i = scanned.tailLines.length - 1; i >= 0 && lastWallMs === null; i--) {
        lastWallMs = parseFiniteInt(parseTimelineLine(scanned.tailLines[i])?.wallMs)
      }
      const wallMs = Math.max(lastWallMs ?? startedAtMs ?? now(), startedAtMs ?? -Infinity)
      const entry = buildTimelineEntry({
        startedAtMs: startedAtMs ?? wallMs,
        wallMs,
        source: 'desk',
        cardId: null,
        kind: 'recording.stop',
        data: { recordingId: id, reason: safeShortString(reason, 64) || 'stopped', lines: scanned.lineCount + 1 },
      })
      const fd = fs.openSync(filePath, NO_FOLLOW_APPEND)
      try {
        const wst = fs.fstatSync(fd)
        if (!wst.isFile() || wst.nlink !== 1 || wst.dev !== st.dev || wst.ino !== st.ino) continue
        fs.writeSync(fd, (scanned.endsWithNewline ? '' : '\n') + formatTimelineJsonlLine(entry))
      } finally {
        fs.closeSync(fd)
      }
      closed.push(id)
    } catch {}
  }
  return closed
}

function closeWriteStream(stream) {
  if (!stream) return Promise.resolve()
  return new Promise(resolve => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }
    stream.once('finish', done)
    stream.once('close', done)
    stream.once('error', done)
    try {
      if (stream.writableEnded || stream.closed || stream.destroyed) done()
      else stream.end()
    } catch {
      done()
    }
  })
}

/**
 * Creates the bridge-side recording timeline service.
 *
 * Options:
 *   env?: process.env (checked via EGDESK_SCREEN_RECORDING && EGDESK_RECORDING_TIMELINE)
 *   enabled?: () => boolean
 *   port?: number (for loopback HTTP guard)
 *   now?: () => number
 *   onAgentStepStart?: ({ stepId, cardId, tool, runId }) => void
 */
export function createRecordingTimelineService(options = {}) {
  const {
    env = process.env,
    enabled = () => isRecordingTimelineEnabled(env),
    includeConsoleText = () => isRecordingTimelineConsoleTextEnabled(env),
    port = 39218,
    now = Date.now,
    onAgentStepStart = null,
    reorderWindowMs = DEFAULT_REORDER_WINDOW_MS,
    setTimeout: setTimer = setTimeout,
    clearTimeout: clearTimer = clearTimeout,
    recordingsDir = null, // 임시 이름 (H0CWIN F4)
    isPidAlive: pidAlive = isPidAlive, // 임시 이름 (H0CWIN F4)
    recordingDirOf = null, // 임시 이름 (round 20261215 RECPATH): id -> folder of that recording, asked when a 'started' event has no dir
  } = options && typeof options === 'object' ? options : {}
  const windowMs = Number.isFinite(reorderWindowMs) && reorderWindowMs >= 0 ? Math.round(reorderWindowMs) : DEFAULT_REORDER_WINDOW_MS
  let session = null // { id, dir, filePath, startedAtMs, stream, closed, closePromise, agentStepSeq, activitySteps, lineCount, buffer, entrySeq, reorderTimer, lastFlushedWallMs }
  let lastFinished = null

  const isOn = () => {
    try { return enabled() === true } catch { return false }
  }
  const isConsoleTextOn = () => {
    try {
      if (!isOn()) return false
      return typeof includeConsoleText === 'function' ? includeConsoleText() === true : includeConsoleText === true
    } catch {
      return false
    }
  }
  const isActive = () => Boolean(session && !session.closed && isOn())
  // H0CWIN F4 (임시 이름): step logs a killed bridge left open are closed once, here, before this service writes anything (off: nothing is read).
  if (recordingsDir && isOn()) { try { closeLeftoverTimelines({ dir: recordingsDir, isAlive: pidAlive, now }) } catch {} }

  function writeEntryToStream(s, entry) {
    if (!s || s.closed || !s.stream || s.stream.destroyed || s.stream.writableEnded) return false
    let outEntry = entry
    if (outEntry.wallMs < s.lastFlushedWallMs) {
      outEntry = {
        ...outEntry,
        wallMs: s.lastFlushedWallMs,
        tMs: Math.round(s.lastFlushedWallMs - s.startedAtMs),
      }
    } else {
      s.lastFlushedWallMs = outEntry.wallMs
    }
    try {
      s.stream.write(formatTimelineJsonlLine(outEntry))
      s.lineCount += 1
      return true
    } catch {
      return false
    }
  }

  function scheduleReorderFlush(s) {
    if (!s || s.closed || s.reorderTimer || !s.buffer.length || windowMs <= 0) return
    let minWallMs = s.buffer[0].entry.wallMs
    for (let i = 1; i < s.buffer.length; i++) {
      if (s.buffer[i].entry.wallMs < minWallMs) minWallMs = s.buffer[i].entry.wallMs
    }
    const delay = Math.max(10, Math.min(windowMs, (minWallMs + windowMs) - now()))
    const timer = setTimer(() => {
      s.reorderTimer = null
      flushBuffer(s, { flushAll: false })
    }, delay)
    timer?.unref?.()
    s.reorderTimer = timer
  }

  function flushBuffer(s, { flushAll = false } = {}) {
    if (!s || !s.buffer.length) return 0
    s.buffer.sort((a, b) => (a.entry.wallMs - b.entry.wallMs) || (a.seq - b.seq))
    let flushCount = 0
    if (flushAll || windowMs <= 0) {
      flushCount = s.buffer.length
    } else {
      const nowMs = now()
      const cutoff = nowMs - windowMs
      while (
        flushCount < s.buffer.length &&
        (s.buffer[flushCount].entry.wallMs <= cutoff || (nowMs - s.buffer[flushCount].enqueuedAtMs) >= windowMs * 2)
      ) {
        flushCount += 1
      }
      if (s.buffer.length - flushCount > MAX_REORDER_BUFFER) {
        flushCount = s.buffer.length - MAX_REORDER_BUFFER
      }
    }
    let written = 0
    if (flushCount > 0) {
      const ready = s.buffer.splice(0, flushCount)
      for (const item of ready) {
        if (writeEntryToStream(s, item.entry)) written += 1
      }
    }
    if (!s.closed && !flushAll && s.buffer.length > 0) {
      scheduleReorderFlush(s)
    }
    return written
  }

  function writeLine(s, raw, { immediate = false } = {}) {
    if (!s || s.closed || !s.stream || s.stream.destroyed || s.stream.writableEnded) return false
    let entry
    try {
      entry = buildTimelineEntry({
        startedAtMs: s.startedAtMs,
        wallMs: raw.wallMs ?? now(),
        source: raw.source,
        cardId: raw.cardId ?? null,
        stepId: raw.stepId,
        kind: raw.kind,
        data: raw.data,
        includeConsoleText: isConsoleTextOn(),
      })
      if (typeof entry.cardId === 'string') entry.cardId = publicText(entry.cardId, 120)
      if (typeof entry.stepId === 'string') entry.stepId = publicText(entry.stepId, 80)
      if (entry.data && typeof entry.data === 'object') entry.data = redactTimelineValue(entry.data)
    } catch {
      return false
    }
    if (immediate || windowMs <= 0) {
      return writeEntryToStream(s, entry)
    }
    s.entrySeq += 1
    s.buffer.push({ entry, enqueuedAtMs: now(), seq: s.entrySeq })
    if (s.buffer.length > MAX_REORDER_BUFFER) {
      flushBuffer(s, { flushAll: false })
    } else {
      scheduleReorderFlush(s)
    }
    return true
  }

  function nextAgentStepId(s) {
    s.agentStepSeq += 1
    return `step-a-${s.agentStepSeq}`
  }

  function openSession(ev) {
    if (!isOn()) return { ok: false, reason: 'disabled' }
    const cleanDir = normalizedSafeDir(ev.dir)
    if (!isSafeRecordingId(ev.id) || !cleanDir) {
      return { ok: false, reason: 'invalid-session' }
    }
    if (session && !session.closed && session.id === ev.id) {
      return { ok: true, id: session.id, filePath: session.filePath, deduplicated: true }
    }

    try {
      if (hasSymlinkAncestorSync(cleanDir)) return { ok: false, reason: 'dir-unwritable' }
      let existingDir = null
      try { existingDir = fs.lstatSync(cleanDir) } catch (err) { if (err?.code !== 'ENOENT') throw err }
      if (existingDir && (!existingDir.isDirectory() || existingDir.isSymbolicLink())) return { ok: false, reason: 'dir-unwritable' }
      if (!existingDir) fs.mkdirSync(cleanDir, { recursive: true, mode: 0o700 })
      if (hasSymlinkAncestorSync(cleanDir)) return { ok: false, reason: 'dir-unwritable' }
      const dirSt = fs.lstatSync(cleanDir)
      if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) return { ok: false, reason: 'dir-unwritable' }
    } catch {
      return { ok: false, reason: 'dir-unwritable' }
    }
    const filePath = path.join(cleanDir, `${ev.id}.timeline.jsonl`)
    let fd = null
    let stream
    try {
      fd = fs.openSync(filePath, NO_FOLLOW_OPEN_APPEND, 0o600)
      const fst = fs.fstatSync(fd)
      if (!fst.isFile() || fst.nlink !== 1) {
        fs.closeSync(fd)
        return { ok: false, reason: 'file-unwritable' }
      }
      stream = fs.createWriteStream(null, { fd, encoding: 'utf8', autoClose: true })
      fd = null
      stream.on('error', () => {})
    } catch {
      if (fd !== null) { try { fs.closeSync(fd) } catch {} }
      return { ok: false, reason: 'file-unwritable' }
    }

    if (session && !session.closed) {
      void closeSession(session.id, 'replaced')
    }

    const s = {
      id: ev.id,
      dir: cleanDir,
      filePath,
      startedAtMs: ev.startedAtMs,
      stream,
      closed: false,
      closePromise: null,
      agentStepSeq: 0,
      activitySteps: new Map(),
      lineCount: 0,
      buffer: [],
      entrySeq: 0,
      reorderTimer: null,
      lastFlushedWallMs: ev.startedAtMs,
    }
    session = s
    writeLine(s, {
      wallMs: s.startedAtMs,
      source: 'desk',
      cardId: null,
      kind: 'recording.start',
      data: {
        recordingId: s.id,
        startedAtMs: s.startedAtMs,
        ...(typeof ev.userInitiated === 'boolean' ? { userInitiated: ev.userInitiated } : {}),
      },
    }, { immediate: true })
    return { ok: true, id: s.id, filePath }
  }

  function closeSession(id = null, reason = 'stopped') {
    const s = session
    if (!s) return Promise.resolve({ ok: false, reason: 'not-recording' })
    if (id && s.id !== id) return Promise.resolve({ ok: false, reason: 'id-mismatch' })
    if (s.closePromise) return s.closePromise

    if (s.reorderTimer) {
      clearTimer(s.reorderTimer)
      s.reorderTimer = null
    }
    flushBuffer(s, { flushAll: true })
    writeLine(s, {
      wallMs: Math.max(now(), s.lastFlushedWallMs),
      source: 'desk',
      cardId: null,
      kind: 'recording.stop',
      data: { recordingId: s.id, reason: safeShortString(reason, 64) || 'stopped', lines: s.lineCount + 1 },
    }, { immediate: true })
    s.closed = true
    const stream = s.stream
    s.closePromise = closeWriteStream(stream).then(() => {
      lastFinished = { id: s.id, filePath: s.filePath, lineCount: s.lineCount, closed: true }
      if (session === s) session = null
      return { ok: true, id: s.id, filePath: s.filePath, lineCount: s.lineCount }
    })
    return s.closePromise
  }

  /**
   * Handles P6a recording session events (bridge broadcast type 'recording' or fixture payload).
   */
  function onRecordingEvent(raw) {
    if (!raw || typeof raw !== 'object') return Promise.resolve({ ok: false, reason: 'invalid' })
    if (raw.type !== undefined && raw.type !== RECORDING_STATE_BRIDGE_TYPE) {
      return Promise.resolve({ ok: false, reason: 'not-recording-event' })
    }
    if (!isOn()) return Promise.resolve({ ok: false, reason: 'disabled' })
    const ev = normalizeRecordingSessionEvent(raw, now())
    if (!ev) return Promise.resolve({ ok: false, reason: 'invalid' })
    // Contract (Lane P6S-b): only 'started' starts; every other value stops.
    if (isRecordingActiveState(ev.state)) {
      // 임시 이름 (RECPATH): with the bridge flag EGDESK_RECORDING_DIR_BY_ID on the event has no dir; the recording service is asked by id.
      // An event that carries dir (flag off) is never looked up, and no answer leaves dir empty, so nothing opens (invalid-session).
      if (raw.dir === undefined && typeof recordingDirOf === 'function') {
        try { const found = recordingDirOf(ev.id); if (typeof found === 'string') ev.dir = found } catch {}
      }
      return Promise.resolve(openSession(ev))
    }
    return closeSession(ev.id || null, ev.state)
  }

  /**
   * Records terminal output as metadata only: byte count and newline count of the chunk.
   * The text itself is never written (no opt-in text path exists in this round).
   */
  function onTerminalOutput(sessionId, chunk, options = {}) {
    if (!isActive()) return false
    const { cardId = null, wallMs = now() } = options && typeof options === 'object' ? options : {}
    const isBuf = Buffer.isBuffer(chunk) || ArrayBuffer.isView(chunk)
    let bytes = 0
    let lines = 0
    if (isBuf) {
      const view = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      bytes = view.byteLength
      if (!bytes) return false
      for (let i = 0; i < view.length; i++) if (view[i] === 0x0a) lines += 1
    } else if (typeof chunk === 'string' || typeof chunk === 'number' || typeof chunk === 'boolean' || typeof chunk === 'bigint') {
      const str = String(chunk)
      bytes = Buffer.byteLength(str, 'utf8')
      if (!bytes) return false
      for (let i = 0; i < str.length; i++) if (str.charCodeAt(i) === 0x0a) lines += 1
    } else {
      return false
    }
    return writeLine(session, {
      wallMs,
      source: 'terminal',
      cardId: safeShortString(cardId, 120) || safeShortString(sessionId, 120),
      kind: 'terminal.output',
      data: {
        sessionId: safeShortString(sessionId, 120),
        bytes,
        lines,
      },
    })
  }

  function onTerminalExit(receipt, options = {}) {
    if (!isActive() || !receipt || typeof receipt !== 'object') return false
    const { cardId = null, wallMs = now() } = options && typeof options === 'object' ? options : {}
    const sid = safeShortString(receipt.sessionId, 120)
    return writeLine(session, {
      wallMs,
      source: 'terminal',
      cardId: safeShortString(cardId, 120) || sid,
      kind: 'terminal.exit',
      data: {
        sessionId: sid,
        exitCode: Number.isInteger(receipt.exitCode) ? receipt.exitCode : null,
        signal: typeof receipt.signal === 'string' || Number.isInteger(receipt.signal) ? receipt.signal : null,
        exitSource: safeShortString(receipt.exitSource, 64),
      },
    })
  }

  /**
   * Transparently wraps a TerminalSessionRegistry runWatch so terminal output sizes flow to the
   * timeline while recording, without modifying terminal-sessions.mjs.
   * Flag off at wrap time: returns `inner` itself (no Proxy, no per-access bind).
   */
  function wrapTerminalRunWatch(inner) {
    if (!isOn()) return inner
    if (!inner || typeof inner !== 'object') {
      return { observeOutput: (id, chunk) => { onTerminalOutput(id, chunk) } }
    }
    const observeOutput = (id, chunk, ...rest) => {
      try { onTerminalOutput(id, chunk) } catch {}
      return typeof inner.observeOutput === 'function'
        ? inner.observeOutput(id, chunk, ...rest)
        : undefined
    }
    // Bound methods are created once per original function, not on every property read.
    const bound = new Map()
    return new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === 'observeOutput') return observeOutput
        const value = Reflect.get(target, prop, receiver)
        if (typeof value !== 'function') return value
        const cached = bound.get(prop)
        if (cached && cached.fn === value) return cached.bound
        const fn = value.bind(target)
        bound.set(prop, { fn: value, bound: fn })
        return fn
      },
    })
  }

  /**
   * Records agent tool calls, tool results, and approval lifecycle events from chat runtime
   * and browserSteps frames. Agent tool calls open a new stepId.
   */
  function onChatEvent(event) {
    if (!isActive() || !event || typeof event !== 'object') return false
    const s = session
    const wallMs = parseFiniteInt(event.ts) ?? now()

    // Live Browser task step frame (EGDESK_BROWSER_STEPS_UI / egdesk-browser-steps-channel.mjs)
    if (event.type === 'browser.task.step') {
      const stepId = nextAgentStepId(s)
      const cardId = safeShortString(event.cardId, 120)
      const op = safeShortString(event.op, 64) || 'browser-step'
      const stepMs = parseFiniteInt(event.ms)
      writeLine(s, {
        wallMs,
        source: 'desk',
        cardId,
        stepId,
        kind: 'step.start',
        data: {
          actor: 'agent',
          trigger: 'agent-tool',
          tool: `browser.${op}`,
          ...(safeShortString(event.runId, 120) ? { runId: safeShortString(event.runId, 120) } : {}),
        },
      })
      try { onAgentStepStart?.({ stepId, cardId, tool: `browser.${op}`, runId: event.runId ?? null }) } catch {}
      return writeLine(s, {
        wallMs,
        source: 'agent',
        cardId,
        stepId,
        kind: 'agent.tool.call',
        data: {
          ...(safeShortString(event.runId, 120) ? { runId: safeShortString(event.runId, 120) } : {}),
          ...(safeShortString(event.taskId, 120) ? { taskId: safeShortString(event.taskId, 120) } : {}),
          op,
          ...(Number.isSafeInteger(event.seq) ? { seq: event.seq } : {}),
          ...(safeShortString(event.target, 120) ? { target: sanitizeText(event.target, { maxChars: 120 }).text } : {}),
          ...(typeof event.ok === 'boolean' ? { ok: event.ok } : {}),
          ...(stepMs !== null ? { ms: stepMs } : {}),
          ...(safeShortString(event.by, 32) ? { by: safeShortString(event.by, 32) } : {}),
          ...(safeShortString(event.status, 32) ? { status: safeShortString(event.status, 32) } : {}),
          ...(safeShortString(event.reason, 80) ? { reason: safeShortString(event.reason, 80) } : {}),
        },
      })
    }

    if (event.type !== 'chat.event') return false
    const evName = typeof event.event === 'string' ? event.event : ''
    const runId = safeShortString(event.runId, 120)
    const details = event.details && typeof event.details === 'object' ? event.details : {}

    if (evName === 'activity.started' || evName === 'tool.started' || evName === 'tool.call') {
      const act = extractActivity(details)
      const callId = safeShortString(act?.id || details.callId || event.itemId, 120)
      const tool = safeShortString(act?.tool || act?.name || dynamicToolName(act) || act?.kind || details.tool, 120) || 'tool'
      const cardId = extractCardId(act) || extractCardId(details)
      const stepId = nextAgentStepId(s)
      if (callId) {
        s.activitySteps.set(callId, stepId)
        if (s.activitySteps.size > 500) {
          s.activitySteps.delete(s.activitySteps.keys().next().value)
        }
      }
      writeLine(s, {
        wallMs,
        source: 'desk',
        cardId,
        stepId,
        kind: 'step.start',
        data: { actor: 'agent', trigger: 'agent-tool', tool, ...(runId ? { runId } : {}) },
      })
      try { onAgentStepStart?.({ stepId, cardId, tool, runId }) } catch {}
      return writeLine(s, {
        wallMs,
        source: 'agent',
        cardId,
        stepId,
        kind: 'agent.tool.call',
        data: {
          ...(runId ? { runId } : {}),
          ...(callId ? { callId } : {}),
          tool,
          ...(safeShortString(act?.kind, 64) ? { activityKind: safeShortString(act.kind, 64) } : {}),
          ...(safeShortString(act?.status, 32) ? { status: safeShortString(act.status, 32) } : {}),
        },
      })
    }

    if (evName === 'activity.completed' || evName === 'tool.completed' || evName === 'tool.failed' || evName === 'tool.result') {
      const act = extractActivity(details)
      const callId = safeShortString(act?.id || details.callId || event.itemId, 120)
      const tool = safeShortString(act?.tool || act?.name || dynamicToolName(act) || act?.kind || details.tool, 120) || 'tool'
      const cardId = extractCardId(act) || extractCardId(details)
      const stepId = (callId && s.activitySteps.get(callId)) || undefined
      if (callId) s.activitySteps.delete(callId)
      const status = safeShortString(act?.status || details.status, 32) || (evName === 'tool.failed' ? 'failed' : 'completed')
      const ok = typeof act?.ok === 'boolean'
        ? act.ok
        : typeof details.ok === 'boolean'
          ? details.ok
          : !['failed', 'error', 'cancelled', 'refused'].includes(status)
      const errRaw = extractErrorText(act?.error) || extractErrorText(details.error)
      const errorText = errRaw ? sanitizeText(errRaw, { maxChars: 200 }).text : null
      const resultMs = parseFiniteInt(act?.ms ?? details.ms)
      return writeLine(s, {
        wallMs,
        source: 'agent',
        cardId,
        ...(stepId ? { stepId } : {}),
        kind: 'agent.tool.result',
        data: {
          ...(runId ? { runId } : {}),
          ...(callId ? { callId } : {}),
          tool,
          status,
          ok,
          ...(resultMs !== null ? { ms: resultMs } : {}),
          ...(errorText ? { error: errorText } : {}),
        },
      })
    }

    if (evName === 'approval.required' || evName === 'approval.requested') {
      const approvalId = safeShortString(details.approvalId || details.id, 120)
      const cardId = extractCardId(details)
      return writeLine(s, {
        wallMs,
        source: 'agent',
        cardId,
        kind: 'agent.approval.request',
        data: {
          ...(runId ? { runId } : {}),
          ...(approvalId ? { approvalId } : {}),
          ...(safeShortString(details.kind, 64) ? { approvalKind: safeShortString(details.kind, 64) } : {}),
          ...(safeShortString(details.tool, 120) ? { tool: safeShortString(details.tool, 120) } : {}),
        },
      })
    }

    if (evName === 'approval.resolved' || evName === 'approval.answered') {
      const approvalId = safeShortString(details.approvalId || details.id, 120)
      const cardId = extractCardId(details)
      return writeLine(s, {
        wallMs,
        source: 'agent',
        cardId,
        kind: 'agent.approval.result',
        data: {
          ...(runId ? { runId } : {}),
          ...(approvalId ? { approvalId } : {}),
          ...(safeShortString(details.outcome || details.decision, 40) ? { outcome: safeShortString(details.outcome || details.decision, 40) } : {}),
        },
      })
    }

    if (evName === 'browserTask.step') {
      const stepId = nextAgentStepId(s)
      const cardId = extractCardId(details)
      const stepMs = parseFiniteInt(details.ms)
      return writeLine(s, {
        wallMs,
        source: 'agent',
        cardId,
        stepId,
        kind: 'agent.tool.call',
        data: {
          ...(runId ? { runId } : {}),
          op: safeShortString(details.op, 64) || 'browser-step',
          ...(typeof details.ok === 'boolean' ? { ok: details.ok } : {}),
          ...(stepMs !== null ? { ms: stepMs } : {}),
        },
      })
    }

    return false
  }

  /**
   * Records numbers-only decision model call metrics (egdesk-decision-call-log.mjs contract).
   */
  function onDecisionCall(requestId, row) {
    if (!isActive() || !row || typeof row !== 'object') return false
    return writeLine(session, {
      wallMs: now(),
      source: 'agent',
      cardId: null,
      kind: 'agent.decision.call',
      data: {
        ...(safeShortString(requestId, 120) ? { requestId: safeShortString(requestId, 120) } : {}),
        kind: safeShortString(row.kind, 40) || 'other',
        startMs: Number.isFinite(row.startMs) ? Math.round(row.startMs) : null,
        endMs: Number.isFinite(row.endMs) ? Math.round(row.endMs) : null,
        inputTokens: Number.isFinite(row.inputTokens) ? Math.round(row.inputTokens) : null,
        cachedTokens: Number.isFinite(row.cachedTokens) ? Math.round(row.cachedTokens) : null,
        outcome: safeShortString(row.outcome, 32) || 'ok',
        ...(safeShortString(row.provider, 32) ? { provider: safeShortString(row.provider, 32) } : {}),
      },
    })
  }

  /**
   * Records file card open/save metadata (NEVER file contents).
   */
  function onFileOperation(input = {}) {
    if (!isActive()) return false
    const {
      operation,
      kind = null,
      ok = true,
      status = 200,
      cardId = null,
      fileId = null,
      draftId = null,
      rootId = null,
      name = null,
      filePath = null,
      savedRevision = null,
      bytes = null,
      wallMs = now(),
    } = input && typeof input === 'object' ? input : {}
    const resolvedKind = kind || (
      ['saveDraft', 'saveOriginal', 'saveAs'].includes(operation) ? 'file.save' : 'file.open'
    )
    const safeBytes = parseFiniteInt(bytes)
    return writeLine(session, {
      wallMs,
      source: 'file',
      cardId: safeShortString(cardId, 120),
      kind: resolvedKind,
      data: {
        operation: safeShortString(operation, 48) || resolvedKind,
        ok: ok === true,
        ...(Number.isInteger(status) ? { status } : {}),
        ...(safeShortString(fileId, 120) ? { fileId: safeShortString(fileId, 120) } : {}),
        ...(safeShortString(draftId, 120) ? { draftId: safeShortString(draftId, 120) } : {}),
        ...(safeShortString(rootId, 120) ? { rootId: safeShortString(rootId, 120) } : {}),
        ...(safeFilePathMeta(name) ? { name: safeFilePathMeta(name) } : {}),
        ...(safeFilePathMeta(filePath) ? { path: safeFilePathMeta(filePath) } : {}),
        ...(safeShortString(savedRevision, 80) ? { savedRevision: safeShortString(savedRevision, 80) } : {}),
        ...(safeBytes !== null ? { bytes: safeBytes } : {}),
      },
    })
  }

  /**
   * Non-invasive HTTP observer for /v1/files/* open/save routes.
   * Zero overhead when inactive; does not touch request or response bodies.
   * cardId is null: no client sends a card id header, so none is read (Lane P6S-b removed the
   * unsent x-egdesk-card-id path rather than trusting an unsent header).
   */
  function observeFileHttp(req, res, url) {
    if (!isActive() || !url?.pathname) return
    const openOp = FILE_OPEN_ROUTES.get(url.pathname)
    const saveOp = FILE_SAVE_ROUTES.get(url.pathname)
    if (!openOp && !saveOp) return
    const operation = openOp || saveOp
    const kind = saveOp ? 'file.save' : 'file.open'
    res?.once?.('finish', () => {
      if (!isActive()) return
      const status = Number.isInteger(res.statusCode) ? res.statusCode : 200
      onFileOperation({ operation, kind, ok: status >= 200 && status < 400, status, cardId: null })
    })
  }

  /**
   * Bridge HTTP route for chrome-collected browser/desk events ONLY while recording is active.
   * Never enables or starts recording independently.
   */
  async function handleHttp(req, res, url) {
    if (url?.pathname !== RECORDING_TIMELINE_INGEST_PATH) return false
    const reply = (code, body) => {
      if (res && !res.destroyed && !res.writableEnded && !res.headersSent) sendJson(res, code, body)
      return true
    }
    if (!isOn()) return reply(404, { status: 'off' })
    if (!guardBridgeRequest(req, port)) return reply(403, { status: 'refused', reason: 'loopback-required' })
    if (req.method !== 'POST') {
      if (res && !res.destroyed && !res.writableEnded && !res.headersSent) res.setHeader('Allow', 'POST')
      return reply(405, { status: 'refused', reason: 'post-required' })
    }
    const contentType = typeof req?.headers?.['content-type'] === 'string' ? req.headers['content-type'] : ''
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return reply(415, { status: 'refused', reason: 'json-required' })
    }
    let body
    try {
      body = await readJsonBody(req, { maxBytes: INGEST_BODY_LIMIT })
    } catch (error) {
      if (error?.code === 'BODY_TOO_LARGE' || error?.httpStatus === 413) {
        return reply(413, { status: 'too-large' })
      }
      return reply(400, { status: 'invalid' })
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return reply(400, { status: 'invalid' })
    }
    if (!isActive() || !session || body.id !== session.id) {
      return reply(409, { ok: false, reason: 'not-recording' })
    }
    const events = Array.isArray(body.events) ? body.events.slice(0, INGEST_MAX_EVENTS) : []
    let accepted = 0
    for (const item of events) {
      if (!item || typeof item !== 'object') continue
      // Bridge owns recording.start / recording.stop bookends when bridge is the single writer
      const normKind = typeof item.kind === 'string' ? item.kind.trim().slice(0, 80) : ''
      if (item.source === 'desk' && (normKind === 'recording.start' || normKind === 'recording.stop')) continue
      const parsedWallMs = parseFiniteInt(item.wallMs)
      const nowMs = now()
      const maxWallMs = Math.max(nowMs, session.lastFlushedWallMs) + MAX_INGEST_FUTURE_SKEW_MS
      const safeWallMs = parsedWallMs !== null && parsedWallMs <= maxWallMs ? parsedWallMs : nowMs
      if (writeLine(session, {
        wallMs: safeWallMs,
        source: item.source,
        cardId: item.cardId,
        stepId: item.stepId,
        kind: item.kind,
        data: item.data,
      })) {
        accepted += 1
      }
    }
    return reply(200, { ok: true, writer: 'bridge', accepted })
  }

  function closing() {
    if (!session) return Promise.resolve({ ok: false, reason: 'not-recording' })
    return closeSession(session.id, 'bridge-closing')
  }

  return {
    enabled: isOn,
    active: isActive,
    status: () => (session
      ? { active: !session.closed, id: session.id, filePath: session.filePath, lineCount: session.lineCount }
      : { active: false, last: lastFinished }),
    onRecordingEvent,
    onTerminalOutput,
    onTerminalExit,
    wrapTerminalRunWatch,
    onChatEvent,
    onDecisionCall,
    onFileOperation,
    observeFileHttp,
    handleHttp,
    flush: () => (session && !session.closed ? flushBuffer(session, { flushAll: false }) : 0),
    closing,
  }
}
