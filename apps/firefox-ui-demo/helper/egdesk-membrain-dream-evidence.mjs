// Source coordinates always refer to UTF-16 offsets in the original person's text, never a model's rewrite.
export function dreamSpans(text) {
  if (typeof text !== 'string') return []
  const spans = []
  const re = /[^\n.!?。！？]+(?:[.!?。！？]+(?=\s|$)|(?=\n|$))|[^\n]+/gu
  for (const m of text.matchAll(re)) {
    const raw = m[0],
      chunk = raw.trim()
    if (!chunk) continue
    const start = m.index + raw.indexOf(chunk)
    spans.push({ start, end: start + chunk.length, text: chunk })
  }
  return spans
}
// Restrict equivalence to layout and typographic punctuation. No case/accent/letter folding, fuzzy edit distance,
// digit changes, or reinterpretation of decimal points, numeric signs, question marks or mathematical operators.
const punctuation = new Map(
  Object.entries({
    '“': '"',
    '”': '"',
    '‘': "'",
    '’': "'",
    '，': ',',
    '。': '.',
    '？': '?',
    '！': '!',
    '：': ':',
    '；': ';',
    '（': '(',
    '）': ')',
  }),
)
function indexText(text) {
  let key = ''
  const offsets = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (/\s/u.test(c)) continue
    key += punctuation.get(c) ?? c
    offsets.push(i)
  }
  return { key, offsets }
}
function numericEdges(raw, start, end) {
  const digit = (c) => c !== undefined && /[0-9]/u.test(c)
  const sep = (c) => c !== undefined && /[.,]/u.test(c)
  const badStart =
    (digit(raw[start]) &&
      (digit(raw[start - 1]) ||
        /[+−-]/u.test(raw[start - 1] ?? '') ||
        (sep(raw[start - 1]) && digit(raw[start - 2])))) ||
    (sep(raw[start]) && digit(raw[start - 1]) && digit(raw[start + 1]))
  const badEnd =
    (digit(raw[end - 1]) && (digit(raw[end]) || (sep(raw[end]) && digit(raw[end + 1])))) ||
    (sep(raw[end - 1]) && digit(raw[end - 2]) && digit(raw[end]))
  return !badStart && !badEnd
}
const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code) => code >= 0xdc00 && code <= 0xdfff
const splitsSurrogate = (text, start, end) =>
  (start > 0 && isHighSurrogate(text.charCodeAt(start - 1)) && isLowSurrogate(text.charCodeAt(start))) ||
  (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end)))
export function literalSpan(raw, quote) {
  if (typeof raw !== 'string' || typeof quote !== 'string' || !quote.trim()) return null
  for (let at = raw.indexOf(quote); at >= 0; at = raw.indexOf(quote, at + 1)) {
    const end = at + quote.length
    if (numericEdges(raw, at, end)) return { start: at, end, quote: raw.slice(at, end) }
  }
  const source = indexText(raw),
    key = indexText(quote).key
  if (!key) return null
  for (let at = source.key.indexOf(key); at >= 0; at = source.key.indexOf(key, at + 1)) {
    const start = source.offsets[at],
      end = source.offsets[at + key.length - 1] + 1
    if (numericEdges(raw, start, end)) return { start, end, quote: raw.slice(start, end) }
  }
  return null
}
export function resolveEvidence(turn, e) {
  if (!turn || typeof turn.text !== 'string') throw Error('unquoted')
  const hasRange = e?.start !== undefined || e?.end !== undefined
  let found
  if (hasRange) {
    const { start, end } = e
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > turn.text.length ||
      end - start > 2000 ||
      splitsSurrogate(turn.text, start, end)
    )
      throw Error('bad_span')
    const quote = turn.text.slice(start, end)
    if (
      !numericEdges(turn.text, start, end) ||
      !quote.trim() ||
      (e.quote !== undefined && (typeof e.quote !== 'string' || indexText(quote).key !== indexText(e.quote).key))
    )
      throw Error('unquoted')
    found = { start, end, quote }
  } else {
    if (typeof e?.quote !== 'string' || e.quote.length > 2000) throw Error('unquoted')
    found = literalSpan(turn.text, e.quote)
    if (!found || found.quote.length > 2000) throw Error('unquoted')
  }
  return { turnId: turn.id, ...found }
}
