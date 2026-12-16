import { createHash } from 'node:crypto'
import { choiceQuestion, decisionThresholds, predicateQuestion, readChoice, readPredicate, tableOptions } from './egdesk-decision-questions.mjs'
import { stripAnsi } from './egdesk-run-result-parse.mjs'

// Terminal state judge (system level; Decision Model design Pillar 2). The Decision model is not a recommender shown to the user:
// the RUNTIME enumerates the states that are possible for this process right now, the model picks one, and the
// SYSTEM responds per state (wait / hand the answer to the human / quit the pager / report / repair).
//   Options exist first: they come from process facts (alive, exit code) and the real output tail, never from the model.
//   Rules stay: a password prompt is recognised by rule and the tail is then not sent anywhere.
//   Mode: off = zero calls and today's behaviour. advisory = the model is asked and the result is only recorded; the
//   system still acts on the deterministic fallback. on = the system acts on an accepted choice.
//   Any failure (deadline, budget, bad answer, the run's model permissions do not allow terminal output) falls back to today's behaviour: wait for the
//   process, and let the reasoning model read the output itself.
export const TERMINAL_STATES = Object.freeze({
  running_output: 'The command is still running and printing progress or logs. Nothing is asked of the person.',
  waiting_yn_input: 'The command stopped and waits for a yes or no answer (y/n, [Y/n], confirm, continue?).',
  waiting_password: 'The command waits for a password, passphrase, token or other secret.',
  stuck_in_pager: 'A pager (less, more, man, a git log or diff view, (END), --More--) holds the terminal and waits for a key.',
  completed_ok: 'The command finished and its output shows success.',
  completed_error: 'The command finished and its output shows a failure, error or failed tests, even if the exit code is 0.',
  need_user_context: 'The output asks for information only the user can give (a choice, a value, a path) that is not a plain yes or no and not a secret.',
  cannot_proceed: 'The command cannot continue and no listed action will fix it (missing tool, permission denied, no network).',
})
export const TERMINAL_STATE_NAMES = Object.freeze(Object.keys(TERMINAL_STATES))
export const TERMINAL_JUDGE_TIMEOUT_MS = 1500
export const TERMINAL_JUDGE_LIMITS = Object.freeze({ tailLines: 30, tailChars: 2400, lineChars: 200, blocks: 12, blockChars: 700, picked: 4, pickedChars: 4000, quietMs: 1500, maxQuietMs: 30_000 })

const PASSWORD_PROMPT = /(?:password|passphrase|passcode|pin|token|secret|비밀번호|패스워드|암호|인증번호|보안코드)[^\n]{0,160}[:?]$/i
const PEM_FULL = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/gi
const PEM_TAIL = /(?:^|\n)(?:[A-Za-z0-9+/=]{16,80}\n){1,80}-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----/gi
const BASIC_AUTH_RE = /\bBasic[ \t]{1,8}([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi
const isPlausibleBasicToken = tok =>
  /^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok) ||
  (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)))
const STRUCTURED_SECRETS = [
  /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{1,24}:\/\/[^\s/@:]{1,128}:[^\s/@]{1,256}@/gi,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_\-]{10,}/gi,
  /\b(?:gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza)[A-Za-z0-9_\-]{10,}/gi,
  /\bya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi,
  /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{5,}={0,2}/g,
  /\bBearer[ \t]{1,8}[A-Za-z0-9._\-~+/=]{8,}/gi,
  /(^|[\s([{"',;])(?:set-)?cookie[ \t]{0,4}:[ \t]{0,4}[^"'\r\n]{1,512}/gi,
  /(^|[\s([{"',;])(?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|비밀번호|패스워드|비번|암호|인증번호|토큰|인증[ \t]?키|api[ \t]?키)[ \t]{0,8}[=:][ \t]{0,8}(?:"[^"\n]{1,512}"|'[^'\n]{1,512}'|[^\s"'`,;]{1,512})/gi,
]
const GENERIC_LONG_TOKEN = /\b[A-Za-z0-9+/_\-]{40,}={0,2}/g

function safeSliceStart(text, max) {
  if (text.length <= max) return text
  let end = max
  if (end > 0 && end < text.length) {
    const hi = text.charCodeAt(end - 1), lo = text.charCodeAt(end)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end--
  }
  return text.slice(0, end)
}

function safeSliceEnd(text, max) {
  if (text.length <= max) return text
  let start = text.length - max
  if (start > 0 && start < text.length) {
    const hi = text.charCodeAt(start - 1), lo = text.charCodeAt(start)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) start++
  }
  return text.slice(start)
}

function normalizeNfcFast(text) {
  return /[^\x00-\x7f]/.test(text) ? text.normalize('NFC') : text
}

function redactLines(lines, { lineCap = Infinity, includeGenericLong = false } = {}) {
  const work = lines.map(line => (Number.isFinite(lineCap) && line.length > lineCap ? safeSliceStart(line, lineCap) : line))
  // Cross-line soft-wrap stitching: detect structured secrets split across 80/200-column wraps
  // BEFORE per-line masking can consume one half and expose the remainder.
  let i = 0
  while (i < work.length) {
    let end = i
    while (end + 1 < work.length && work[end].length > 0 && !/\s$/.test(work[end]) && work[end + 1].length > 0 && !/^\s/.test(work[end + 1])) {
      end++
    }
    if (end > i) {
      const spans = []
      let stitched = ''
      for (let k = i; k <= end; k++) {
        const start = stitched.length
        stitched += work[k]
        spans.push({ k, start, end: stitched.length })
        if (stitched.length >= 32768) break
      }
      const masks = new Map()
      for (const pattern of STRUCTURED_SECRETS) {
        pattern.lastIndex = 0
        let m
        while ((m = pattern.exec(stitched)) !== null) {
          const leadOffset = typeof m[1] === 'string' ? m[1].length : 0
          const mStart = m.index + leadOffset
          const mEnd = m.index + m[0].length
          if (mEnd <= mStart) { if (pattern.lastIndex === m.index) pattern.lastIndex++; continue }
          const firstSpan = spans.findIndex(sp => mStart < sp.end)
          const lastSpan = spans.findIndex(sp => mEnd <= sp.end)
          const lastIdx = lastSpan < 0 ? spans.length - 1 : lastSpan
          if (firstSpan >= 0 && lastIdx > firstSpan) {
            for (let s = firstSpan; s <= lastIdx; s++) {
              const sp = spans[s]
              const ls = Math.max(0, mStart - sp.start)
              const le = Math.min(sp.end - sp.start, mEnd - sp.start)
              if (le > ls) {
                let list = masks.get(sp.k)
                if (!list) { list = []; masks.set(sp.k, list) }
                list.push([ls, le])
              }
            }
          }
        }
      }
      BASIC_AUTH_RE.lastIndex = 0
      for (let m; (m = BASIC_AUTH_RE.exec(stitched)) !== null; ) {
        if (!isPlausibleBasicToken(m[1])) continue
        const mStart = m.index
        const mEnd = m.index + m[0].length
        const firstSpan = spans.findIndex(sp => mStart < sp.end)
        const lastSpan = spans.findIndex(sp => mEnd <= sp.end)
        const lastIdx = lastSpan < 0 ? spans.length - 1 : lastSpan
        if (firstSpan >= 0 && lastIdx > firstSpan) {
          for (let s = firstSpan; s <= lastIdx; s++) {
            const sp = spans[s]
            const ls = Math.max(0, mStart - sp.start)
            const le = Math.min(sp.end - sp.start, mEnd - sp.start)
            if (le > ls) {
              let list = masks.get(sp.k)
              if (!list) { list = []; masks.set(sp.k, list) }
              list.push([ls, le])
            }
          }
        }
      }
      for (const [k, intervals] of masks) {
        intervals.sort((a, b) => a[0] - b[0])
        const merged = []
        for (const iv of intervals) {
          if (!merged.length || iv[0] > merged[merged.length - 1][1]) merged.push([...iv])
          else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], iv[1])
        }
        let out = '', pos = 0
        const src = work[k]
        for (const [s, e] of merged) { out += src.slice(pos, s) + '[redacted]'; pos = e }
        work[k] = out + src.slice(pos)
      }
    }
    i = end + 1
  }
  for (let idx = 0; idx < work.length; idx++) {
    let out = work[idx]
    for (const pattern of STRUCTURED_SECRETS) {
      pattern.lastIndex = 0
      out = out.replace(pattern, (_match, lead) => (typeof lead === 'string' ? lead + '[redacted]' : '[redacted]'))
    }
    BASIC_AUTH_RE.lastIndex = 0
    out = out.replace(BASIC_AUTH_RE, (match, tok) => (isPlausibleBasicToken(tok) ? '[redacted]' : match))
    if (includeGenericLong) {
      GENERIC_LONG_TOKEN.lastIndex = 0
      out = out.replace(GENERIC_LONG_TOKEN, '[redacted]')
    }
    work[idx] = out
  }
  return work
}

/** Linear-time, wrap-aware, PEM/URI/AWS/GitHub/JWT/Korean-NFC-NFD structured secret redaction (preserves benign text lengths). */
export function redactStructuredSecrets(text) {
  if (typeof text !== 'string' || !text) return ''
  const clean = normalizeNfcFast(stripAnsi(text).replace(/\r\n/g, '\n'))
    .replace(PEM_FULL, '[redacted]')
    .replace(PEM_TAIL, '\n[redacted]')
  return redactLines(clean.split('\n'), { includeGenericLong: false }).join('\n')
}

function capLines(lines, lineChars) {
  const cap = Number.isFinite(lineChars) && lineChars > 0 ? Math.floor(lineChars) : TERMINAL_JUDGE_LIMITS.lineChars
  return lines.map(out => (out.length > cap ? safeSliceStart(out, cap) + '…' : out))
}

/** The states that are possible for this process now. Decided from process facts only. */
// `failed`: the runtime was told the command failed without an exit code (an engine reports only a failed status).
export function enumerateStateOptions({ alive, exitCode = null, failed = false } = {}) {
  if (alive) return ['running_output', 'waiting_yn_input', 'waiting_password', 'stuck_in_pager', 'need_user_context', 'cannot_proceed']
  if (failed === true || (Number.isInteger(exitCode) && exitCode !== 0)) return ['completed_error', 'need_user_context', 'cannot_proceed']
  return ['completed_ok', 'completed_error', 'need_user_context', 'cannot_proceed']
}

/** Bounded, ANSI-free, secret-masked tail. This is the only terminal text a judge request may carry. */
export function redactTail(text, limits = TERMINAL_JUDGE_LIMITS) {
  const cap = Number.isFinite(limits?.lineChars) && limits.lineChars > 0 ? Math.floor(limits.lineChars) : TERMINAL_JUDGE_LIMITS.lineChars
  const tailLines = Number.isFinite(limits?.tailLines) && limits.tailLines > 0 ? Math.floor(limits.tailLines) : TERMINAL_JUDGE_LIMITS.tailLines
  const tailChars = Number.isFinite(limits?.tailChars) && limits.tailChars > 0 ? Math.floor(limits.tailChars) : TERMINAL_JUDGE_LIMITS.tailChars
  const raw = String(text ?? '')
  const bounded = raw.length > 131_072 ? safeSliceEnd(raw, 131_072) : raw
  const clean = normalizeNfcFast(stripAnsi(bounded).replace(/\r(?!\n)/g, '\n'))
    .replace(PEM_FULL, '[redacted]')
    .replace(PEM_TAIL, '\n[redacted]')
  const lines = clean.split('\n').map(line => line.trimEnd())
  while (lines.length && !lines.at(-1)) lines.pop()
  const recent = lines.slice(-tailLines)
  const masked = capLines(redactLines(recent, { lineCap: cap + 4096, includeGenericLong: true }), cap)
  const out = masked.join('\n')
  return out.length > tailChars ? safeSliceEnd(out, tailChars) : out
}

/** What the system does for each state. `key`/`input` are instructions for the runtime, never text from the model. */
export function stateResponse(state, { agentOwned = false } = {}) {
  switch (state) {
    case 'running_output': return { action: 'wait' }
    case 'waiting_yn_input': return { action: 'handoff_human', input: 'yes_no' }
    case 'waiting_password': return { action: 'handoff_human', input: 'secret' }
    case 'stuck_in_pager': return agentOwned ? { action: 'send_key', key: 'q' } : { action: 'handoff_human', input: 'close_pager' }
    case 'completed_ok': return { action: 'report', result: 'ok' }
    case 'completed_error': return { action: 'repair' }
    case 'need_user_context': return { action: 'handoff_subjective', reason: 'need_user_context' }
    case 'cannot_proceed': return { action: 'handoff_subjective', reason: 'cannot_proceed' }
    default: return { action: 'wait' }
  }
}

const boundJudgeNum = (value, fallback, min = 1, max = 1_000_000) =>
  (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? Math.floor(value) : fallback)
function safeJudgeLimits(limits) {
  const src = limits && typeof limits === 'object' ? limits : TERMINAL_JUDGE_LIMITS
  return {
    tailLines: boundJudgeNum(src.tailLines, TERMINAL_JUDGE_LIMITS.tailLines, 1, 200),
    tailChars: boundJudgeNum(src.tailChars, TERMINAL_JUDGE_LIMITS.tailChars, 1, 32_768),
    lineChars: boundJudgeNum(src.lineChars, TERMINAL_JUDGE_LIMITS.lineChars, 1, 4096),
    blocks: boundJudgeNum(src.blocks, TERMINAL_JUDGE_LIMITS.blocks, 1, 64),
    blockChars: boundJudgeNum(src.blockChars, TERMINAL_JUDGE_LIMITS.blockChars, 1, 16_384),
    picked: boundJudgeNum(src.picked, TERMINAL_JUDGE_LIMITS.picked, 1, 32),
    pickedChars: boundJudgeNum(src.pickedChars, TERMINAL_JUDGE_LIMITS.pickedChars, 1, 65_536),
    quietMs: boundJudgeNum(src.quietMs, TERMINAL_JUDGE_LIMITS.quietMs, 0, 3_600_000),
    maxQuietMs: boundJudgeNum(src.maxQuietMs, TERMINAL_JUDGE_LIMITS.maxQuietMs, 1, 3_600_000),
  }
}
const safeErrorCode = value => (typeof value === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : 'unreachable')

const hashOf = text => createHash('sha256').update(text).digest('hex').slice(0, 16)
const fallbackState = ({ alive, exitCode, failed, quietMs }, limits) => {
  if (!alive) return failed === true || (Number.isInteger(exitCode) && exitCode !== 0) ? 'completed_error' : 'completed_ok'
  return quietMs >= limits.maxQuietMs ? 'need_user_context' : 'running_output' // long silence: let the reasoning model look
}

function record(calibration, mode, judgments, fallback) {
  try { calibration?.record?.({ feature: 'terminal_state', mode, judgments, ...(fallback ? { fallback } : {}) }) } catch { /* never changes behaviour */ }
}

/**
 * judgeTerminalState({ tail, alive, exitCode, quietMs, mode, client, thresholds?, timeoutMs?, signal?, calibration?, egress?, cache?, limits? })
 *  → { state, source: 'runtime'|'rule'|'decision'|'fallback', requests, fallback?, shadow? }
 * `egress` is the run's shared gate (egdesk-decision-egress.mjs): terminal text leaves only when the models of this run may receive terminal output; there is no Decision-specific consent. Without a gate nothing is sent.
 */
export async function judgeTerminalState({ tail = '', alive, exitCode = null, failed = false, egressKind = 'terminal_output', quietMs = 0, mode = 'off', client = null, thresholds, timeoutMs = TERMINAL_JUDGE_TIMEOUT_MS,
  signal, calibration = null, egress = null, cache = null, limits = TERMINAL_JUDGE_LIMITS } = {}) {
  const lim = safeJudgeLimits(limits)
  const safeTimeoutMs = boundJudgeNum(timeoutMs, TERMINAL_JUDGE_TIMEOUT_MS, 1, 60_000)
  const safeQuietMs = Number.isFinite(quietMs) && quietMs >= 0 ? quietMs : 0
  const options = enumerateStateOptions({ alive, exitCode, failed })
  const base = fallbackState({ alive, exitCode, failed, quietMs: safeQuietMs }, lim)
  const text = redactTail(tail, lim)
  // Rule first: a secret prompt is never sent to a model.
  const rawTail = String(tail ?? '')
  const promptSample = rawTail.length > 4096 ? rawTail.slice(-4096) : rawTail
  const lastLine = normalizeNfcFast(stripAnsi(promptSample).replace(/\r(?!\n)/g, '\n').trimEnd().split('\n').at(-1) || '').trimEnd()
  if (alive && PASSWORD_PROMPT.test(lastLine.slice(-512))) return { state: 'waiting_password', source: 'rule', requests: 0 }
  if (options.length === 1) return { state: options[0], source: 'runtime', requests: 0 }
  // Silence has not lasted long enough to say anything yet; a still-running process with no output is just running.
  if (alive && (safeQuietMs < lim.quietMs || !text)) return { state: 'running_output', source: 'runtime', requests: 0 }
  if (mode !== 'advisory' && mode !== 'on') return { state: base, source: 'fallback', fallback: 'mode_off', requests: 0 }
  if (!client?.decide) return { state: base, source: 'fallback', fallback: 'not_configured', requests: 0 }
  if (egress?.allows?.(egressKind) !== true) return { state: base, source: 'fallback', fallback: 'evidence_unavailable', requests: 0 }
  if (signal?.aborted) return { state: base, source: 'fallback', fallback: 'aborted', requests: 0 }
  const key = `${mode}|${Boolean(alive)}|${exitCode}|${failed === true}|${safeQuietMs >= lim.maxQuietMs}|${hashOf(text)}`
  if (mode === 'on') {
    const cached = cache?.get(key)
    if (cached) return { ...cached, requests: 0, cached: true }
  }
  const done = (result, store = true) => { if (store && mode === 'on' && cache) cache.set(key, result); return result }
  const th = decisionThresholds(thresholds)
  let answer
  try {
    answer = await client.decide({
      input: [{ role: 'user', content: [{ type: 'input_json', data: { process: { alive, exit_code: exitCode, quiet_ms: Math.round(safeQuietMs) }, output_tail: text } }] }],
      questions: [choiceQuestion('terminal_state', 'Which state is this terminal process in, judging from the output tail and process facts? Pick only a listed state.',
        tableOptions(Object.fromEntries(options.map(name => [name, TERMINAL_STATES[name]]))))],
      timeoutMs: safeTimeoutMs, signal })
  } catch (error) {
    const code = safeErrorCode(error?.code)
    record(calibration, mode, [], code)
    return { state: base, source: 'fallback', fallback: code, requests: 1 }
  }
  const read = readChoice(answer?.answers, 'terminal_state', { minConfidence: th.choice, minMargin: th.margin })
  const valid = read.state === 'accepted' && options.includes(read.value)
  record(calibration, mode, [{ q: 'terminal_state', would: valid ? 'act' : 'hold', top: read.ranked[0]?.probability, second: read.ranked[1]?.probability, threshold: th.choice,
    minMargin: th.margin, confidence: read.confidence, margin: read.margin, options: options.length }])
  if (mode === 'advisory') return { state: base, source: 'fallback', fallback: 'advisory', shadow: valid ? read.value : null, requests: 1 }
  return done(valid ? { state: read.value, source: 'decision', requests: 1 } : { state: base, source: 'fallback', fallback: 'low_confidence', requests: 1 })
}

/** Runtime-enumerated log blocks: paragraphs and failure markers, each with the runtime's own facts. */
// A failure line that starts at column 0 opens a block of its own; its indented details (message, stack) stay with it; the block
// ends when plain output resumes. Everything else is split at blank lines.
const BLOCK_START = /^(?:not ok|✖|FAIL\b|AssertionError|Error:|TypeError:)/
const FAILURE_WORDS = /(?:not ok|✖|FAIL\b|AssertionError|Error:|error TS\d+|expected|actual)/i
const BLOCK_LINES = 12
// R3 (real measurement 2026-11-24: the npm script header '> demo-app@1.0.0 build / > tsc -p .' was picked at 0.58): lines the runtime
// can read itself are not candidates. A block made only of a script runner's echo of the command it runs (npm, yarn, pnpm: '> name@version
// script' and '> command') or of passing progress lines (ok N, ✔, PASS, [n/m], a bare percentage, the counts of a summary) is dropped
// before anything is asked. A block with a failure mark is always kept.
const SCRIPT_HEADER = /^> \S/
const PASSING_PROGRESS = /^(?:ok \d+\b|✔ |✓ |PASS\b|\[\d+\/\d+\] |\s*\d{1,3}%(?:\s|$)|#\s*(?:tests|suites|pass|cancelled|skipped|todo|duration_ms)\b)/
export const runtimeReadable = text => !FAILURE_WORDS.test(text) && text.split('\n').filter(line => line.trim()).every(line => SCRIPT_HEADER.test(line) || PASSING_PROGRESS.test(line))
/** The head of a block: a failure is at the top of its block, so the first lines are kept (never the last), bounded and secret-masked. */
function blockHead(text, limits) {
  const cap = Number.isFinite(limits?.lineChars) && limits.lineChars > 0 ? Math.floor(limits.lineChars) : TERMINAL_JUDGE_LIMITS.lineChars
  const blockChars = Number.isFinite(limits?.blockChars) && limits.blockChars > 0 ? Math.floor(limits.blockChars) : TERMINAL_JUDGE_LIMITS.blockChars
  const clean = normalizeNfcFast(text).replace(PEM_FULL, '[redacted]').replace(PEM_TAIL, '\n[redacted]')
  const lines = clean.split('\n')
  const masked = capLines(redactLines(lines.slice(0, BLOCK_LINES), { lineCap: cap + 4096, includeGenericLong: true }), cap)
  const out = masked.join('\n')
  const cut = out.length > blockChars
  return (cut ? safeSliceStart(out, blockChars) : out) + (cut || lines.length > BLOCK_LINES ? '\n…' : '')
}
export function enumerateLogBlocks(output, limits = TERMINAL_JUDGE_LIMITS) {
  const lim = safeJudgeLimits(limits)
  const cleaned = normalizeNfcFast(stripAnsi(String(output ?? '')).replace(/\r\n?/g, '\n'))
    .replace(PEM_FULL, '[redacted]')
    .replace(PEM_TAIL, '\n[redacted]')
  const lines = cleaned.split('\n')
  const blocks = []
  let current = []
  const flush = () => { const text = current.join('\n').trim(); if (text) blocks.push(text); current = [] }
  for (const line of lines) {
    if (!line.trim()) { flush(); continue }
    const opens = BLOCK_START.test(line)
    if (current.length && (opens || (BLOCK_START.test(current[0]) && !/^\s/.test(line)))) flush()
    current.push(line)
  }
  flush()
  for (let index = blocks.length - 1; index >= 0; index--) if (runtimeReadable(blocks[index])) blocks.splice(index, 1)
  // At most lim.blocks blocks, in output order: the blocks the runtime marks as failures are kept first, the rest are the latest ones.
  const marked = blocks.map((text, index) => (FAILURE_WORDS.test(text) ? index : -1)).filter(index => index >= 0).slice(-lim.blocks)
  const keep = new Set(marked)
  for (let index = blocks.length - 1; index >= 0 && keep.size < lim.blocks; index--) keep.add(index)
  return [...keep].sort((x, y) => x - y).map((index, i) => ({ id: `b${i + 1}`, text: blockHead(blocks[index], lim), failureMarker: FAILURE_WORDS.test(blocks[index]) }))
}

/**
 * pickRelevantBlocks({ blocks, command, exitCode, mode, client, ... }) → { blocks, source, requests }
 * One predicate per runtime block. Fallback (and advisory): the blocks the runtime marked as failures plus the last block.
 */
export async function pickRelevantBlocks({ blocks = [], mode = 'off', client = null, thresholds, timeoutMs = TERMINAL_JUDGE_TIMEOUT_MS, signal, calibration = null,
  egress = null, egressKind = 'terminal_output', limits = TERMINAL_JUDGE_LIMITS } = {}) {
  const lim = safeJudgeLimits(limits)
  const safeTimeoutMs = boundJudgeNum(timeoutMs, TERMINAL_JUDGE_TIMEOUT_MS, 1, 60_000)
  const safeBlocks = Array.isArray(blocks) ? blocks.filter(b => b && typeof b.id === 'string' && typeof b.text === 'string') : []
  const fallback = () => {
    const marked = safeBlocks.filter(b => b.failureMarker), last = safeBlocks.at(-1)
    return [...new Map([...marked, ...(last ? [last] : [])].map(b => [b.id, b])).values()].slice(0, lim.picked)
  }
  const trim = list => {
    let total = 0
    const out = []
    for (const b of list) {
      if (total + b.text.length > lim.pickedChars) continue
      total += b.text.length
      out.push(b)
    }
    return out
  }
  if (!safeBlocks.length) return { blocks: [], source: 'runtime', requests: 0 }
  if ((mode !== 'advisory' && mode !== 'on') || !client?.decide || egress?.allows?.(egressKind) !== true || signal?.aborted) return { blocks: trim(fallback()), source: 'fallback', requests: 0 }
  const th = decisionThresholds(thresholds)
  let answer
  try {
    const safe = safeBlocks.slice(0, lim.blocks).map(b => ({ id: b.id, text: safeSliceStart(redactStructuredSecrets(b.text), lim.blockChars) }))
    answer = await client.decide({ input: [{ role: 'user', content: [{ type: 'input_json', data: { blocks: safe } }] }],
      questions: safe.map(b => predicateQuestion(`log_${b.id}`, `Is log block ${b.id} needed to understand and fix the failure of this command?`)), timeoutMs: safeTimeoutMs, signal })
  } catch (error) {
    const code = safeErrorCode(error?.code)
    try { calibration?.record?.({ feature: 'terminal_state', mode, judgments: [], fallback: code }) } catch { /* ignore */ }
    return { blocks: trim(fallback()), source: 'fallback', requests: 1 }
  }
  const verdicts = safeBlocks.map(b => ({ id: b.id, ...readPredicate(answer?.answers, `log_${b.id}`, th.relevant) }))
  try { calibration?.record?.({ feature: 'terminal_state', mode, judgments: verdicts.map(v => ({ q: 'log_block', would: v.state === 'yes' ? 'attach' : 'skip', p: v.probability ?? undefined, threshold: th.relevant })) }) } catch { /* ignore */ }
  const picked = safeBlocks.filter(b => verdicts.find(v => v.id === b.id)?.state === 'yes').slice(0, lim.picked)
  // Advisory acts on the runtime's own marks; `shadow` says which blocks the model's answers would have chosen.
  if (mode === 'advisory') return { blocks: trim(fallback()), source: 'fallback', requests: 1, shadow: trim(picked).map(b => b.id) }
  return { blocks: trim(picked.length ? picked : fallback()), source: picked.length ? 'decision' : 'fallback', requests: 1 }
}

/**
 * Objective loop: run a command, judge its state, answer per state, and on an error hand a reconstructed context to the
 * subjective model, then come back and run the same command again. The loop has fixed exits that hand control to the chat
 * (need_user_context / cannot_proceed); the subjective model never decides what runs next, it only writes the fix.
 * deps: { assess(command) → gate result, judge(snapshot) → state result, pick(blocks, snapshot) → { blocks },
 *   runtime.start(command) → { poll() → { alive, exitCode, tail, output?, quietMs }, write(data) },
 *   human.approve({ command, reasons }) → boolean, human.answer(kind) → string | null,
 *   subjective({ task, ... }) → { fix } | { ask_user } | null, applyFix(fix) }
 * Returns { status, repairs, subjectiveTurns, humanHandoffs, trace } with no command text, answer or secret in `trace`.
 */
export async function runObjectiveLoop({ command, agentOwned = true, deps, maxRepairs = 2, maxPolls = 60 } = {}) {
  const repairLimit = Number.isInteger(maxRepairs) && maxRepairs >= 0 ? Math.min(maxRepairs, 100) : 2
  const pollLimit = Number.isInteger(maxPolls) && maxPolls >= 1 ? Math.min(maxPolls, 10_000) : 60
  const trace = []
  const out = { repairs: 0, subjectiveTurns: 0, humanHandoffs: 0, trace }
  const finish = (status, extra = {}) => ({ status, ...out, ...extra })
  for (;;) {
    const gate = await deps.assess(command)
    // Fail closed: unless the gate explicitly returns approval === false, require human approval.
    const needsApproval = gate?.approval !== false
    trace.push({ step: 'gate', approval: needsApproval, source: typeof gate?.source === 'string' ? gate.source : 'unknown' })
    if (needsApproval) {
      out.humanHandoffs++
      if (await deps.human.approve({ command, reasons: Array.isArray(gate?.reasons) ? gate.reasons : ['unverified_gate'] }) !== true) return finish('declined')
    }
    const handle = await deps.runtime.start(command)
    let rerun = false
    for (let poll = 0; poll < pollLimit && !rerun; poll++) {
      const snap = await handle.poll()
      const judged = await deps.judge(snap)
      trace.push({ step: 'state', state: judged.state, source: judged.source })
      const response = stateResponse(judged.state, { agentOwned })
      switch (response.action) {
        case 'wait': continue
        case 'handoff_human': {
          out.humanHandoffs++
          const answer = await deps.human.answer(response.input)
          if (typeof answer !== 'string') return finish('waiting_for_human')
          await handle.write(answer) // typed by the human; never placed in the trace
          continue
        }
        case 'send_key': await handle.write(response.key); trace.push({ step: 'key', key: response.key }); continue
        case 'report': return finish('completed_ok')
        case 'handoff_subjective': out.subjectiveTurns++; await deps.subjective({ task: response.reason, command }); return finish('handoff', { reason: response.reason })
        case 'repair': {
          if (out.repairs >= repairLimit) { out.subjectiveTurns++; await deps.subjective({ task: 'cannot_proceed', command }); return finish('handoff', { reason: 'cannot_proceed' }) }
          const blocks = enumerateLogBlocks(snap.output ?? snap.tail)
          const picked = await deps.pick(blocks, snap)
          trace.push({ step: 'context', blocks: picked.blocks.length, source: picked.source })
          out.subjectiveTurns++
          const fix = await deps.subjective({ task: 'fix', command, exitCode: snap.exitCode, blocks: picked.blocks })
          if (!fix || fix.ask_user) return finish('handoff', { reason: 'need_user_context' })
          await deps.applyFix(fix)
          out.repairs++
          rerun = true
        }
      }
    }
    if (!rerun) return finish('timed_out_waiting')
  }
}

// ---- One fact row for every terminal-like source (heartbeat providers and fact readers) ----
// Numbers, booleans and closed labels only, with keys the heartbeat accepts (egdesk-heartbeat.mjs sanitize):
//   active         a command / loop is running now
//   phase          'waiting_user' | 'objective_step' (EG-Desk's own loop) | 'tool_running' (an engine's or a person's command); absent when idle
//   waitingOnUser  true only when the person is really being asked through EG-Desk
//   terminal       'gate' (before the command starts) | 'running' | 'waiting' (a judged waiting state or a pending human answer) | 'idle'
//   terminalState / terminalSource / terminalWould   the judged state, where it came from and what the system would do (absent until judged)
//   runningMs / quietMs / exitCode                    how long the command has run, the age of its last output, the last exit code (null when unknown)
const WAITING_STATES = new Set(['waiting_yn_input', 'waiting_password', 'need_user_context'])
const FACT_KINDS = new Set(['objective', 'engine', 'card'])
const elapsed = value => (Number.isFinite(value) && value >= 0 ? Math.round(value) : null)
export function terminalFactRow({ kind = 'engine', running = true, started = true, asking = false, state = null, source = null, would = null,
  runningMs = null, quietMs = null, exitCode = null } = {}) {
  const loop = FACT_KINDS.has(kind) ? kind : 'engine'
  const judged = TERMINAL_STATE_NAMES.includes(state) ? state : null
  const waitingState = WAITING_STATES.has(judged) || (loop !== 'objective' && judged === 'stuck_in_pager')
  // Only EG-Desk's own loop asks the person itself; an engine's command or a person's own terminal is not answered through EG-Desk.
  const waitingOnUser = asking === true || (loop === 'objective' && waitingState)
  const row = { active: running === true, waitingOnUser,
    terminal: !started ? 'gate' : waitingOnUser || (running && waitingState) ? 'waiting' : running ? 'running' : 'idle' }
  if (waitingOnUser) row.phase = 'waiting_user'
  else if (running) row.phase = loop === 'objective' ? 'objective_step' : 'tool_running'
  if (judged) row.terminalState = judged
  if (judged && typeof source === 'string') row.terminalSource = source
  if (judged && typeof would === 'string') row.terminalWould = would
  if (loop !== 'objective') { row.runningMs = running ? elapsed(runningMs) : null; row.quietMs = running ? elapsed(quietMs) : null; row.exitCode = Number.isInteger(exitCode) ? exitCode : null }
  return row
}
