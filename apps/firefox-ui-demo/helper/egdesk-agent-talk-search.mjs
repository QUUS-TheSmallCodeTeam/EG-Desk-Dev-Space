// The search through everything said with one Agent (flag EGDESK_AGENT_MULTI_SEARCH, default off; docs/design/EGDESK_SIDE_AGENT_CHAT.md 4.5): how words are compared, the piece shown around them and the place where the next page starts.
// Pure: which conversations may be looked through is the runtime's to say (codex-chat-runtime.mjs agentTalkRooms), and reading them the store's (egdesk-chat-store.mjs talkPlaces, talkWords).
import { publicText, safeSlice } from './codex-chat-values.mjs'
import { textMatch } from '../overlay/resources/EGDeskRailSearchView.sys.mjs'

/** page: stored messages read and compared in one go. scan: how many one call looks through before it answers with what it has and where to go on. */
export const TALK_SEARCH_LIMITS = Object.freeze({ query: 200, results: 50, defaultResults: 30, text: 800, page: 500, scan: 20_000 })
const BEFORE = 40, AFTER = 80 // characters around the words found

// What publicText leaves open and a talk holds now and then: a key after its name in other spellings, and tokens by the head their service gives them.
const LABELLED = /(\b(?:bearer|api[ _-]?key|pass[ _-]?phrase|pwd)[ \t]{0,4}[:=][ \t]{0,4})(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi
const HEADED = /(?<![A-Za-z0-9_-])(?:gl(?:pat|dt|cbt|rt|ptt|oas|ft)-[\w-]{16,}|[rsp]k_(?:live|test)_\w{10,}|xox[a-z]-[\w-]{10,}|dckr_(?:pat|oat)_[\w-]{16,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|pypi-[\w-]{16,}|sb_secret_[\w-]{16,})/g
/** The words of a talk as the search shows them and as they are put on a message: whole, with secrets covered. */
export const coveredTalk = value => publicText(value, Infinity).replace(LABELLED, '$1[REDACTED]').replace(HEADED, '[REDACTED]')

const flat = value => value.normalize('NFC').toLowerCase().replace(/\s+/g, '')
const LEADS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'

// Where a last Korean letter still being typed can stand: after the words before it, a syllable that begins with the same consonant. Whether the letter really grows into that syllable is textMatch's to say, the rule the other searches have.
function stillTyped(wanted) {
  const last = wanted.at(-1), before = wanted.slice(0, -1).replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
  if (!/[ㄱ-ㅣ가-힣]/.test(last)) return null
  const syllable = last.charCodeAt(0) - 0xac00, lead = syllable >= 0 ? Math.floor(syllable / 588) : LEADS.indexOf(last)
  const same = lead < 0 ? '' : `${String.fromCharCode(0xac00 + lead * 588)}-${String.fromCharCode(0xac00 + lead * 588 + 587)}`
  return { last, place: new RegExp(`${before}[ㄱ-ㅣ${same}]`, 'g') }
}

/**
 * talkMatcher(query) → null for a query without words, otherwise value → { text, start, end } or null: the text as it may be shown (covered secrets stay covered) and where the words stand in it.
 * Spacing and case do not count. What is found has to stand in the covered text too, so nobody can guess at a secret letter by letter.
 */
export function talkMatcher(query) {
  const wanted = flat(query)
  if (!wanted) return null
  const typed = stillTyped(wanted)
  const find = text => {
    const at = text.indexOf(wanted)
    if (at >= 0) return [at, at + wanted.length]
    if (!typed) return null
    typed.place.lastIndex = 0
    for (let hit; (hit = typed.place.exec(text)); typed.place.lastIndex = hit.index + 1) {
      const end = hit.index + hit[0].length
      if (textMatch(`\u0001${text.slice(end - 1, end + 5)}`, `\u0001${typed.last}`)) return [hit.index, end]
    }
    return null
  }
  return value => {
    if (!find(flat(value))) return null
    const text = coveredTalk(value).normalize('NFC'), from = []
    let letters = '', at = 0
    for (const letter of text) {
      if (!/\s/.test(letter)) for (const unit of letter.toLowerCase().split('')) { letters += unit; from.push([at, at + letter.length]) }
      at += letter.length
    }
    const hit = find(letters)
    return hit && { text, start: from[hit[0]][0], end: from[hit[1] - 1][1] }
  }
}

/** One line of the words around what was found, and where it stands in that line. */
export function talkSnippet({ text, start, end }) {
  const line = value => value.replace(/\s+/g, ' ')
  const half = at => at > 0 && at < text.length && /[\udc00-\udfff]/.test(text[at]) && /[\ud800-\udbff]/.test(text[at - 1])
  let from = Math.max(0, start - BEFORE), to = Math.min(text.length, end + AFTER)
  if (half(from)) from++
  if (half(to)) to--
  const before = line(text.slice(from, start)).trimStart(), found = line(text.slice(start, end)), after = line(text.slice(end, to)).trimEnd()
  const lead = `${from > 0 ? '…' : ''}${before}`
  return { snippet: `${lead}${found}${after}${to < text.length ? '…' : ''}`, match: { start: lead.length, end: lead.length + found.length } }
}

export const shownText = text => safeSlice(text, TALK_SEARCH_LIMITS.text)

/** The place of a stored message, newest first: when it was first stored, its conversation, its number there. */
export const talkCursor = ({ ts, localConversationId, seq }) => Buffer.from(JSON.stringify([ts, localConversationId, seq])).toString('base64url')
export function readTalkCursor(value) {
  if (typeof value !== 'string' || !value || value.length > 512) return null
  let place = null
  try { place = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) } catch { return null }
  if (!Array.isArray(place) || place.length !== 3) return null
  const [ts, localConversationId, seq] = place
  return Number.isSafeInteger(ts) && Number.isSafeInteger(seq) && typeof localConversationId === 'string' && localConversationId ? { ts, localConversationId, seq } : null
}
