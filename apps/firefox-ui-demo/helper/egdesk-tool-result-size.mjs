// How large one tool result may be for the engine that reads it, and how a larger one is made to fit without losing what the model
// (and, through it, the person) must know: whether it worked, the id to undo it, the exit code, the question to ask, where to read on.
// Only the long texts and lists give way, and the result says so.
//
// Claude: EG-Desk refuses a result over the MAX_MCP_OUTPUT_TOKENS it gave the process, counted as bytes of the whole MCP result
// (egdesk-claude-limits.mjs), so the text counts after its second JSON escaping. Codex: it keeps 10,000 tokens of 4 bytes and takes the
// middle out of anything longer (openai/codex: models.json truncation_policy, utils/string truncate.rs); ours stays inside that.
//
// Pure: no I/O, no clock.
import { CLAUDE_MCP_OUTPUT_LIMIT_TOKENS, claudeToolResultBound } from './egdesk-claude-limits.mjs'

export const CODEX_TOOL_RESULT_LIMIT_BYTES = 36000

const bytes = text => Buffer.byteLength(text, 'utf8')
const escaped = text => JSON.stringify(text).slice(1, -1)

/** engineId of a run: contexts give it directly, otherwise it is on the run's engine record; a run without one is a Codex run. */
export const runEngineId = run => run?.engineId ?? run?.engine?.id ?? 'codex'

/**
 * toolResultSize(engineId, limit?) → { limit, measure(text), jsonCost(json) , textCost(text) }
 *   measure(text)  what a finished result text counts as        jsonCost(json)  what a piece of JSON adds inside that text
 *   textCost(text) what a string adds as (part of) a JSON string value; costs add up, so a page can be filled piece by piece
 */
export function toolResultSize(engineId, limit = null) {
  const claude = engineId === 'claude'
  const jsonCost = claude ? json => bytes(escaped(json)) : bytes
  return {
    limit: Number.isSafeInteger(limit) && limit > 0 ? limit : claude ? CLAUDE_MCP_OUTPUT_LIMIT_TOKENS : CODEX_TOOL_RESULT_LIMIT_BYTES,
    measure: claude ? text => claudeToolResultBound({ content: [{ type: 'text', text }] }) : bytes,
    jsonCost,
    textCost: text => jsonCost(escaped(text)),
  }
}

const splitsPair = (text, at) => at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at])

/** The longest start (or end) of a text whose cost stays within room, at a line break when one is near. Never half a character. */
export function cutText(text, room, cost, keep = 'start') {
  if (cost(text) <= room) return text
  const part = n => (keep === 'end' ? text.slice(text.length - n) : text.slice(0, n))
  let lo = 0, hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (cost(part(mid)) <= room) lo = mid
    else hi = mid - 1
  }
  if (splitsPair(text, keep === 'end' ? text.length - lo : lo)) lo--
  const cut = part(lo)
  const at = keep === 'end' ? cut.indexOf('\n') + 1 : cut.lastIndexOf('\n') + 1
  if (keep === 'end') return at > 0 && at <= cut.length / 2 ? cut.slice(at) : cut
  return at > cut.length / 2 ? cut.slice(0, at) : cut
}

// The end of a command's output holds its summary and its error; a diff is read from its start.
const LONG_TEXT = Object.freeze({ diff: 'start', stdout: 'end', stderr: 'end' })
const ranToItsEnd = body => body.timedOut !== true && body.stopped !== true && Number.isSafeInteger(body.exitCode) && body.exitCode >= 0 && body.exitCode <= 128 // above: a program in it was ended by a signal
const noteFor = (fields, body) => [
  ...(typeof body.note === 'string' && body.note ? [body.note] : []), // what the tool itself had to say stays, first
  ...(fields.includes('diff') ? [`Only the first part of the diff is shown.${body.status === 'edited' ? ' The whole edit was written; read the file with egdesk_read_file for the rest.' : ' Nothing was written.'}`] : []),
  ...(fields.some(f => f !== 'diff') ? [`Only the last part of the output is shown.${ranToItsEnd(body) ? ' The command itself was not cut short: do not run it again only to see more, unless it changes nothing (then narrow its output).' : ''}`] : []),
].join(' ')

// Any other JSON result (what a card shows, a list of records): a short value stays whole (so do ids, states and what to ask), a long text
// keeps its start, a long list its first items, and a long value without a space (an address, a token) comes whole or not at all.
const WHOLE_COST = 240
const ITEM_COST = 1500 // a list shows fewer items rather than less than this of each
const PLACES = 12
const WHOLE_KEYS = new Set(['note', 'forYouOnly'])
const SHORTENED_NOTE = 'This result was too long for one tool answer, so the places in `shortened` hold only their beginning (shown, of: list items or characters). The call itself finished: do not repeat an action to see more. Read a smaller part if this tool can, and when the answer depends on a part you did not see, say that you did not see it.'

function shortener(cost) {
  const json = value => cost(JSON.stringify(value))
  const isList = Array.isArray, isRecord = value => value !== null && typeof value === 'object' && !isList(value)
  const whole = (key, value) => WHOLE_KEYS.has(key) || (typeof value !== 'string' && !isList(value) && !isRecord(value)) || json(value) <= WHOLE_COST
  const keyCost = key => json(key) + 2 // its colon and comma
  /** What a value takes at the very least. */
  const least = (key, value) => (whole(key, value) ? json(value) : isRecord(value) ? 2 + Object.entries(value).reduce((sum, [k, v]) => sum + keyCost(k) + least(k, v), 0) : json(''))
  // each part gets its least, and what is left is shared out from the shortest up
  const share = (parts, room) => {
    let left = room - parts.reduce((sum, part) => sum + part.least, 0)
    if (left < 0) throw new RangeError('no room')
    const given = new Array(parts.length)
    const order = parts.map((part, i) => ({ i, more: part.cost - part.least })).sort((a, b) => a.more - b.more)
    for (const [n, { i, more }] of order.entries()) { const take = Math.min(more, Math.floor(left / (order.length - n))); given[i] = parts[i].least + take; left -= take }
    return given
  }
  return function shorten(key, value, room, at, places) {
    if (whole(key, value) || json(value) <= room) return value
    if (typeof value === 'string') {
      const kept = /^[\x21-\x7e]+$/.test(value) ? '' : cutText(value, room - json(''), text => json(text) - json(''))
      places.push({ at, shown: kept.length, of: value.length })
      return kept
    }
    if (isList(value)) {
      const parts = []
      let used = 2
      for (const item of value) {
        const full = json(item), part = { cost: full, least: Math.min(full, Math.max(ITEM_COST, least('', item))) }
        if (used + part.least + 1 > room) break
        used += part.least + 1
        parts.push(part)
      }
      if (parts.length < value.length) places.push({ at, shown: parts.length, of: value.length })
      const given = share(parts, room - 2 - parts.length)
      return parts.map((_, i) => shorten('', value[i], given[i], `${at}[${i}]`, places))
    }
    const entries = Object.entries(value)
    const given = share(entries.map(([k, v]) => ({ cost: json(v), least: least(k, v) })), room - 2 - entries.reduce((sum, [k]) => sum + keyCost(k), 0))
    return Object.fromEntries(entries.map(([k, v], i) => [k, shorten(k, v, given[i], at ? `${at}.${k}` : k, places)]))
  }
}

function shortenAnyField(body, size) {
  const shorten = shortener(size.jsonCost)
  let room = size.limit - size.measure('')
  for (let tries = 0; tries < 8; tries++) {
    const places = []
    let next
    try { next = shorten('', body, room, '', places) } catch { return null }
    const text = JSON.stringify({ ...next, truncated: true, shortened: places.slice(0, PLACES), ...(places.length > PLACES ? { shortenedMore: places.length - PLACES } : {}),
      note: [typeof body.note === 'string' ? body.note : '', SHORTENED_NOTE].filter(Boolean).join(' ') })
    const over = size.measure(text) - size.limit
    if (over <= 0) return places.length ? text : null
    room -= over + 16 // what the marking itself takes
  }
  return null
}

/**
 * The same result text within the engine's limit, or null when it cannot be done (then nothing is cut). Without anyField only diff, stdout
 * and stderr give way; with it every long text and list may. The text of a source never goes through here with anyField: it is read in
 * ranges, and the screen checks the range that was read.
 */
export function fitToolResultText(text, engineId, limit = null, { anyField = false } = {}) {
  const size = toolResultSize(engineId, limit)
  if (size.measure(text) <= size.limit) return text
  let body = null
  try { body = JSON.parse(text) } catch { return null }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const fields = Object.keys(LONG_TEXT).filter(key => typeof body[key] === 'string' && body[key]).map(key => ({ key, cost: size.textCost(body[key]) })).sort((a, b) => a.cost - b.cost)
  if (!fields.length) return anyField ? shortenAnyField(body, size) : null
  // room is shared out from the shortest up, so a short stderr stays whole beside a long stdout
  const build = room => {
    const next = { ...body, truncated: true }, cut = []
    let left = room, waiting = fields.length
    for (const { key, cost } of fields) {
      const share = Math.floor(left / waiting--)
      if (cost > share) { next[key] = cutText(body[key], share, size.textCost, LONG_TEXT[key]); cut.push(key); left -= share }
      else left -= cost
    }
    return JSON.stringify({ ...next, note: noteFor(cut, body) })
  }
  const bare = size.measure(JSON.stringify({ ...body, ...Object.fromEntries(fields.map(({ key }) => [key, ''])), truncated: true, note: noteFor(fields.map(f => f.key), body) }))
  if (bare > size.limit) return anyField ? shortenAnyField(body, size) : null
  const fitted = build(size.limit - bare)
  return size.measure(fitted) <= size.limit ? fitted : null
}

/** A tool provider's response for this run's engine. Claude's is fitted where its finished MCP result is measured (egdesk-claude-mcp.mjs). */
export function fitToolResponse(run, response) {
  if (runEngineId(run) === 'claude' || !Array.isArray(response?.contentItems) || response.contentItems.length !== 1) return response
  const text = response.contentItems[0]?.text
  if (typeof text !== 'string') return response
  const fitted = fitToolResultText(text, 'codex')
  return fitted === null || fitted === text ? response : { ...response, contentItems: [{ ...response.contentItems[0], text: fitted }] }
}
