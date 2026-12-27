// 다른 AI의 문맥에 붙을 글 모양. 시키는 말이 아니라 사실과 이름표로 적고, 차례와 길이를 늘 같게 지킨다.
import { clip } from './sanitizer.mjs'

const STATUS_NOTE = { Proposed: ' (제안, 승인 전)', Sunset: ' (걷어 내는 중)' }

/** 이 글이 얼마나 힘이 있는지. AI가 적은 것은 갈래가 규칙이어도 적용 기준으로 올리지 않는다. */
export function labelOf(page) {
  const said = page.decidedBy === 'user' && page.saidAt ? ` (사람이 정함, ${new Date(page.saidAt).getMonth() + 1}/${new Date(page.saidAt).getDate()})` : ''
  if (page.correctionState === 'pending') return `대기 정정 -> ${page.corrects}${said}`
  if (page.authoredBy === 'ai') return `AI 작성 참고 자료${said}`
  return `${page.kind === 'rule' || page.pinned ? '적용 기준' : '참고 자료'}${said}`
}
const orderOf = page => (page.correctionState === 'pending' ? 0 : page.authoredBy === 'ai' ? 3 : page.kind === 'rule' || page.pinned ? 1 : 2)
const sorted = pages => [...new Map(pages.map(page => [page.id, page])).values()].sort((a, b) => orderOf(a) - orderOf(b) || a.rankTier - b.rankTier || (a.id < b.id ? -1 : 1))

export function testCommands(files) {
  const unique = [...new Set(files ?? [])]
  const node = unique.filter(file => file.endsWith('.mjs'))
  return [...(node.length ? [`node --test --test-concurrency=2 ${node.join(' ')}`] : []), ...unique.filter(file => file.endsWith('.py')).map(file => `python3 ${file}`)]
}

export function staleNotes(page) {
  const list = name => page.sources.filter(source => source[name]).map(source => source.path).join(', ')
  return [
    ...(list('stale') ? [`요지를 쓴 뒤 원문이 바뀜: ${list('stale')} (원문이 우선)`] : []),
    ...(list('missing') ? [`이 작업 폴더에서 원문이나 절을 찾지 못함: ${list('missing')}`] : []),
  ]
}

const headingOf = page => `## ${labelOf(page)}: ${page.title}${STATUS_NOTE[page.docStatus] ?? ''} [${page.id}, ${page.rev}판]`

/** noteLimit을 주면 AI가 적은 긴 글은 앞부분만 싣는다. 저장소 문서의 요지는 자르지 않는다. */
export function renderPage(page, { noteLimit = Infinity } = {}) {
  const long = page.authoredBy === 'ai' && page.body.length > noteLimit
  return [
    headingOf(page),
    long ? `${clip(page.body, noteLimit)} ... (이어지는 글은 wiki_get)` : page.body,
    ...(page.sources.length ? [`원문: ${page.sources.map(source => `${source.path} (${source.headings.join('; ')})`).join(', ')}`] : []),
    ...staleNotes(page),
    ...testCommands(page.pairedTests).map(command => `짝 시험: ${command}`),
  ].join('\n')
}

/** 독립 배정에는 시점과 근거를 먼저 싣는다. 남은 칸은 주제별 요지를
 * 확보하고 관련도가 높은 쪽부터 전문으로 넓힌다. 요지를 전문으로 기록하지 않는다. */
export function renderAssignment(pages, { max, header }) {
  let room = max - header.length
  const included = []
  for (const page of pages) {
    const full = '\n\n' + renderPage(page)
    const compact = page.summary?.trim() && [
      '\n\n' + headingOf(page), '요지 · ' + page.summary.trim(), ...staleNotes(page),
      '전문은 wiki_get으로 확인할 수 있어요.',
    ].join('\n')
    const text = compact && compact.length < full.length ? compact : full
    if (text.length > room) continue
    included.push({ page, text, full })
    room -= text.length
  }
  for (const block of included) {
    const extra = block.full.length - block.text.length
    if (extra > room) continue
    block.text = block.full
    room -= extra
  }
  return {
    text: included.length ? header + included.map(block => block.text).join('') : '',
    included: included.map(({ page, text, full }) => ({ page, brief: text !== full })),
  }
}

/**
 * 여러 쪽을 이어 붙인다. 넘치면 받은 차례의 뒤쪽부터 통째로 빼고(자르지 않음) 뺀 쪽의 이름을 끝에 남긴다.
 * 보이는 차례는 받은 차례와 상관없이 늘 이름표 차례다.
 */
export function renderContext(pages, { max, header = 'EG-Desk 개발 위키에서 이 작업에 걸리는 글이에요.', noteLimit }) {
  const blocks = new Map(pages.map(page => [page.id, { page, text: `\n\n${renderPage(page, { noteLimit })}` }]))
  if (!blocks.size) return { text: '', included: [], omitted: [] }
  const total = [...blocks.values()].reduce((sum, block) => sum + block.text.length, header.length)
  let room = (total <= max ? max : max - Math.min(400, Math.floor(max / 4))) - header.length
  const kept = new Set()
  for (const [id, block] of blocks) if (block.text.length <= room) { kept.add(id); room -= block.text.length }
  const included = sorted(pages).filter(page => kept.has(page.id))
  const omitted = [...blocks.keys()].filter(id => !kept.has(id))
  let text = header + included.map(page => blocks.get(page.id).text).join('')
  if (omitted.length) {
    const line = count => `\n\n생략 ${omitted.length}쪽 (wiki_get으로 읽을 수 있음): ${omitted.slice(0, count).join(', ')}${count < omitted.length ? ' 등' : ''}`
    let count = omitted.length
    while (count > 0 && text.length + line(count).length > max) count -= 1
    text = clip(text + line(count), max)
  }
  return { text, included, omitted: omitted.map(id => blocks.get(id).page) }
}

/** 목록의 앞부분을 한도 안에 들어가는 만큼만 실어 응답을 만든다. build(실을 항목, 뺀 수)가 응답 하나를 만든다. */
export function fitList(items, max, build) {
  const cut = count => build(items.slice(0, count), items.length - count)
  const fits = value => JSON.stringify(value).length <= max
  const whole = cut(items.length)
  if (fits(whole)) return whole
  let low = 0
  let high = items.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(cut(middle))) low = middle
    else high = middle - 1
  }
  return cut(low)
}

/** 목록 하나를 가진 응답을 한도 안의 올바른 JSON으로 맞춘다. 넘치면 뒤 항목부터 빼고 뺀 수를 적는다. */
export const fitJson = (value, listKey, max) => fitList(value[listKey], max, (kept, omitted) => ({ ...value, [listKey]: kept, ...(omitted ? { truncated: true, omitted } : {}) }))

/**
 * 본문 옆에 곁들이는 칸(온톨로지, 코드 지도, 앱 상태)을 room 글자에 맞춘다. 먼저 적은 칸의 뒤 항목부터 덜고, 다 덜어도 넘으면 그 칸을 뺀다.
 * 덜어 낸 칸의 이름은 trimmed에 남긴다.
 */
export function fitExtras(extras, room) {
  let out = extras
  const trimmed = []
  const over = () => JSON.stringify(trimmed.length ? { ...out, trimmed } : out).length > room
  for (const key of Object.keys(extras)) {
    if (!over()) break
    trimmed.push(key)
    while (Array.isArray(out[key]) && out[key].length > 1 && over()) out = { ...out, [key]: out[key].slice(0, -1) }
    if (over()) { const { [key]: _, ...rest } = out; out = rest }
  }
  if (!trimmed.length) return out
  return over() ? {} : { ...out, trimmed }
}
