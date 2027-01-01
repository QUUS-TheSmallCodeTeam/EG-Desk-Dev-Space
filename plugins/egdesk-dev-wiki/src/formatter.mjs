// 다른 AI의 문맥에 붙을 글 모양. 시키는 말이 아니라 사실과 이름표로 적고, 차례와 길이를 늘 같게 지킨다.
import fs from 'node:fs'
import path from 'node:path'
import { clip } from './sanitizer.mjs'

/** 넘치는 글을 문장이나 줄이 끝나는 자리에서 줄인다. 그런 자리가 너무 앞이면 낱말 사이에서 끊고 …로 덜 왔음을 보인다. 나머지를 볼 자리는 부르는 쪽이 적는다. */
export function shorten(text, max) {
  if (text.length <= max) return text
  const room = clip(text, max - 2)
  const end = [...room.matchAll(/(?<!\d)[.!?](?=\s)|\n/g)].at(-1)?.index ?? 0
  if (end >= max * 0.4) return room.slice(0, end + 1).trimEnd()
  const space = room.lastIndexOf(' ')
  return (space > 0 ? room.slice(0, space) : room) + ' …'
}

const phrases = line => line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').split(/(?<=[.!?])\s+/)
/** 요지에 적은 문장을 본문이 글자 그대로 되풀이하면 본문에서는 뺀다. 하위 항목이 딸린 줄과 코드는 그대로 둔다. */
export function sayOnce(summary, body) {
  const said = new Set(summary.split('\n').flatMap(phrases).filter(text => text.length >= 8))
  let code = false
  const lines = body.split('\n')
  return lines.flatMap((line, at) => {
    if (/^\s*```/.test(line)) code = !code
    const all = phrases(line), kept = all.filter(text => !said.has(text))
    const parent = (lines[at + 1] ?? '').search(/\S/) > line.search(/\S/)
    if (code || parent || kept.length === all.length) return [line]
    return kept.length ? [line.match(/^\s*(?:(?:[-*]|\d+[.)])\s+)?/)[0] + kept.join(' ')] : []
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
/** 붙일 본문. 정정과 결정을 옮긴 쪽은 첫 문단이 요지라, 이미 겹쳐 저장된 쪽도 한 번만 보인다. */
export function bodyOf(page) {
  const at = page.authoredBy === 'ai' ? page.body.indexOf('\n\n') : -1
  return at < 0 ? page.body : page.body.slice(0, at) + '\n\n' + sayOnce(page.body.slice(0, at), page.body.slice(at + 2))
}

const STATUS_NOTE = { Proposed: ' (제안, 승인 전)', Sunset: ' (걷어 내는 중)' }

export const deadlineClock = until => new Date(Date.parse(until) + 9 * 3600_000).toISOString().slice(0, 16).replace('T', ' ') + ' KST'

/** 사람이 직접 한 말과 대조해 확인된 결정이거나, 그런 정정을 옮긴 쪽인지. */
export const decidedByUser = page => page.decidedBy === 'user' && ['said', 'approval_exception', 'applied'].includes(page.provenance?.verified)

/** AI가 사람의 말이라고 전하기만 한 글. 그 말 전체와 대조하지 않았거나 기록에서 찾지 못했으니, 사람이 정한 것도 지킬 본래 글도 아니다. */
export const hearsay = page => page?.authoredBy === 'ai' && page.provenance?.kind === 'said' && !page.provenance.verified
export const hearsayNote = page => hearsay(page) ? ' (AI가 전한 말, 확인 필요)' : ''

/** 묻지 않고 늘 붙는 쪽. 저장소에 고정한 글과, 사람이 어느 일에나 늘 지키라고 말로 정한 규칙이다. */
export const alwaysAttached = page => page.pinned || (page.kind === 'rule' && !page.sources.length && !page.corrects && !page.provenance.directive && decidedByUser(page))

/** 이 글이 얼마나 힘이 있는지. AI가 적은 것은 갈래가 규칙이어도 적용 기준으로 올리지 않는다. */
export function labelOf(page) {
  const day = at => `${new Date(at).getMonth() + 1}/${new Date(at).getDate()}`
  const date = page.decidedBy === 'user' && page.saidAt ? day(page.saidAt) : ''
  const said = date && ` (사람이 정함, ${date}${page.laterSaidAt ? `. 본문은 그 뒤 ${day(page.laterSaidAt)}에 한 말이라 부딪히면 본문이 맞음` : ''})`
  if (page.correctionState === 'pending') return `대기 정정 -> ${page.corrects}${said || hearsayNote(page)}`
  if (page.authoredBy === 'ai') return decidedByUser(page) ? `사람이 정한 것 (${date})` : `AI 작성 참고 자료${said}`
  return `${page.kind === 'rule' || page.pinned ? '적용 기준' : '참고 자료'}${said}`
}
const orderOf = page => (page.correctionState === 'pending' ? 0 : page.authoredBy === 'ai' && !decidedByUser(page) ? 3 : page.kind === 'rule' || page.pinned ? 1 : 2)
const sorted = pages => [...new Map(pages.map(page => [page.id, page])).values()].sort((a, b) => orderOf(a) - orderOf(b) || a.rankTier - b.rankTier || (a.id < b.id ? -1 : 1))

// 옛 판을 git show로 꺼내 견주는 시험은 한 번에 하나씩 돌린다(rule/hygiene-tests). 쓰지 않는다고 적은 주석은 세지 않게 부르는 모양만 본다.
const CALLS_GIT_SHOW = /[[(]\s*['"]show['"]\s*,|['"`]git show |\bgitShow\w*\(/
const callers = new Map()
/** 오래 떠 있는 MCP 서버도 고친 시험을 다시 읽게 파일의 시각과 함께 기억한다. 못 읽는 파일은 아니라고 본다. */
export function callsGitShow(file) {
  try {
    const { mtimeMs } = fs.statSync(file)
    if (callers.get(file)?.mtimeMs !== mtimeMs) callers.set(file, { mtimeMs, calls: CALLS_GIT_SHOW.test(fs.readFileSync(file, 'utf8')) })
    return callers.get(file).calls
  } catch { return false }
}

/** 짝 시험을 돌리는 명령. root(저장소 폴더)를 주면 git show를 부르는 시험을 가려 한 번에 하나씩 돌리는 명령으로 따로 적는다. */
export function testCommands(files, root) {
  const unique = [...new Set(files ?? [])]
  const node = unique.filter(file => file.endsWith('.mjs'))
  const alone = root ? node.filter(file => callsGitShow(path.join(root, file))) : []
  const run = (list, count) => list.length ? [`node --test --test-concurrency=${count} ${list.join(' ')}`] : []
  return [...run(node.filter(file => !alone.includes(file)), 2), ...run(alone, 1), ...unique.filter(file => file.endsWith('.py')).map(file => `python3 ${file}`)]
}

export function staleNotes(page) {
  const list = name => page.sources.filter(source => source[name]).map(source => source.path).join(', ')
  return [
    ...(list('stale') ? [`요지를 쓴 뒤 원문이 바뀜: ${list('stale')} (원문이 우선)`] : []),
    ...(list('missing') ? [`이 작업 폴더에서 원문이나 절을 찾지 못함: ${list('missing')}`] : []),
  ]
}

export const untilText = until => until.kind === 'date' ? `${deadlineClock(until.at)}까지`
  : `${until.kind === 'pr' ? 'PR #' + until.number : '커밋 ' + until.commit.slice(0, 12)}이 main에 들어올 때까지`
const lifetimeLine = page => page.until && `적용 기한: ${untilText(page.until)}${page.until.by === 'ai' ? ' (기록한 AI가 적은 때예요. 사람의 말에서는 찾지 못했어요)' : ''}`

const testLines = (files, root) => testCommands(files, root).map(command => `짝 시험: ${command}`)

const headingOf = page => `## ${labelOf(page)}: ${page.title}${STATUS_NOTE[page.docStatus] ?? ''} [${page.id}, ${page.rev}판]${page.openedBy ? `\n걸린 파일: ${page.openedBy}` : ''}`

/** noteLimit을 주면 AI가 적은 긴 글은 앞부분만 싣는다. 저장소 문서의 요지는 자르지 않는다. tests가 false면 짝 시험 줄을 뺀다. */
export function renderPage(page, { noteLimit = Infinity, tests = true, root } = {}) {
  const text = bodyOf(page), long = page.authoredBy === 'ai' && text.length > noteLimit
  return [
    headingOf(page),
    long ? `${shorten(text, noteLimit)}\n(이어지는 글은 wiki_get)` : text,
    ...(page.sources.length ? [`원문: ${page.sources.map(source => `${source.path} (${source.headings.join('; ')})`).join(', ')}`] : []),
    ...staleNotes(page),
    ...(page.until ? [lifetimeLine(page)] : []),
    ...(tests ? testLines(page.pairedTests, root) : []),
  ].join('\n')
}

// 한 주제의 쪽들은 짝 시험이 거의 같다. 쪽마다 되풀이하지 않고 모아서 끝에 한 번만 적는다.
const sharedTests = (pages, root) => { const lines = testLines(pages.flatMap(page => page.pairedTests ?? []), root); return lines.length ? '\n\n' + lines.join('\n') : '' }

/** 독립 배정에는 시점과 근거를 먼저 싣는다. 남은 칸은 주제별 요지를
 * 확보하고 관련도가 높은 쪽부터 전문으로 넓힌다. 요지를 전문으로 기록하지 않는다. */
export function renderAssignment(pages, { max, header, root }) {
  const included = []
  const isFull = block => block.text === block.full
  const tests = () => sharedTests(included.filter(isFull).map(block => block.page), root)
  const fits = () => header.length + included.reduce((sum, block) => sum + block.text.length, 0) + tests().length <= max
  for (const page of pages) {
    const full = '\n\n' + renderPage(page, { tests: false })
    const compact = page.summary?.trim() && [
      '\n\n' + headingOf(page), '요지 · ' + page.summary.trim(), ...staleNotes(page), ...(page.until ? [lifetimeLine(page)] : []),
      '전문은 wiki_get으로 확인할 수 있어요.',
    ].join('\n')
    included.push({ page, full, text: compact && compact.length < full.length + sharedTests([page], root).length ? compact : full })
    if (!fits()) included.pop()
  }
  for (const block of included) {
    const brief = block.text
    block.text = block.full
    if (!fits()) block.text = brief
  }
  return {
    text: included.length ? header + included.map(block => block.text).join('') + tests() : '',
    included: included.map(block => ({ page: block.page, brief: !isFull(block) })),
  }
}

/** Pages with direct authority get body space before ordinary references. */
export const hasContextAuthority = page => page.pinned || decidedByUser(page) ||
  (page.kind === 'rule' && page.authoredBy !== 'ai')
export const needsBody = page => hasContextAuthority(page) || page.correctionState === 'pending'

function splitBody(body, firstRoom, nextRoom) {
  const low = Math.max(Math.floor(body.length / 3), body.length - nextRoom)
  const high = Math.min(firstRoom, body.length - 1)
  if (low > high) return null
  for (const marker of ['\n## ', '\n\n', '\n', ' ']) {
    const at = body.lastIndexOf(marker, high)
    if (at >= low) return [body.slice(0, at), body.slice(at)]
  }
  // A hard split must not divide a UTF-16 surrogate pair.
  const at = /^[\uDC00-\uDFFF]/u.test(body[high]) ? high - 1 : high
  return at >= low ? [body.slice(0, at), body.slice(at)] : null
}

// An immediate referral explains why the model needs the source now. Prompt
// referrals also keep the edition eligible for the next turn of this topic.
export function renderPriorityContext(pages, { max, extra = 0, header, tests, follow = false, compact = false, root }) {
  const caps = extra ? [max - 55, extra - 55] : [max]
  const chunks = caps.map(cap => ({ cap, size: header.length, blocks: [] }))
  const important = pages.filter(needsBody).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  const ordinary = pages.filter(page => !needsBody(page))
  const full = new Set()
  const omitted = new Set()
  const referred = new Set()
  const room = item => item.cap - item.size - 2

  function append(chunk, page, text) {
    chunk.blocks.push({ page, text })
    chunk.size += text.length + 2
  }
  function put(page, text) {
    const chunk = chunks.find(item => text.length <= room(item))
    if (!chunk) return false
    append(chunk, page, text)
    return true
  }

  // If citations would crowd out the operative text, give that room to bodies first.
  const editions = important.map(page => renderPage(page, { tests: false }))
  const references = ordinary.map(page => [page, renderPage(page, { noteLimit: 900, tests: false })])
  const plain = [...editions, ...references.map(([, text]) => text)].reduce((size, text) => size + text.length + 2, 0) > max - header.length
  for (const [index, page] of important.entries()) {
    const remaining = important.length - index - 1
    const reserved = Math.min(remaining * 135, Math.floor(chunks.reduce((sum, item) => sum + Math.max(0, room(item)), 0) / 2))
    const fitsWithReserve = text => chunks.reduce((sum, item) => sum + Math.max(0, room(item)), 0) - text.length >= reserved
    const heading = headingOf(page)
    const whole = bodyOf(page), body = heading + '\n' + whole
    const first = plain ? body : editions[index]
    if ((fitsWithReserve(first) && put(page, first)) || (!plain && fitsWithReserve(body) && put(page, body))) {
      full.add(page)
      continue
    }
    if (extra && fitsWithReserve(body) && whole.length > Math.max(...caps) - heading.length - header.length) {
      const length = heading.length + '\n (1/2)'.length
      const parts = splitBody(whole, room(chunks[0]) - length, room(chunks[1]) - length)
      if (parts) {
        parts.forEach((part, at) => append(chunks[at], page, `${heading} (${at + 1}/2)\n${part}`))
        full.add(page)
        continue
      }
    }
    omitted.add(page)
    const guide = '전문은 wiki_get으로 확인하세요.'
    const guideRoom = Math.max(...chunks.map(room)) - heading.length - guide.length - 2
    if (guideRoom >= 32) {
      const summary = shorten(page.summary?.trim() || page.body, Math.min(320, guideRoom))
      if (put(page, [heading, summary, guide].join('\n'))) referred.add(page)
    }
  }

  const needsReferral = omitted.size > referred.size ||
    references.reduce((size, [, text]) => size + text.length + 2, 0) > chunks.reduce((size, chunk) => size + Math.max(0, room(chunk)), 0)
  const last = chunks.at(-1)
  const reserve = needsReferral ? Math.min(350, Math.max(0, Math.floor(room(last) / 2))) : 0
  last.cap -= reserve
  for (const [page, edition] of references) {
    if (put(page, edition)) full.add(page)
    else omitted.add(page)
  }
  last.cap += reserve

  const withoutSummary = [...omitted].filter(page => !referred.has(page))
  const pending = withoutSummary.filter(page => follow && !needsBody(page))
  const urgent = withoutSummary.filter(page => !pending.includes(page))
  for (const [list, reason] of [
    [urgent, compact ? '요약 직후 적용할 글은 wiki_get에서 먼저 읽으세요.' : '지금 적용할 글은 wiki_get에서 먼저 읽으세요.'],
    [pending, '같은 주제의 다음 말에 이어집니다. 이번에 필요하면 wiki_get에서 읽으세요.'],
  ]) {
    if (!list.length) continue
    const lines = list.map(page => '- ' + page.id)
    while (lines.length && !put(null, [reason, ...lines, ...(lines.length < list.length ? [`그 밖에 ${list.length - lines.length}쪽`] : [])].join('\n'))) {
      lines.pop()
    }
  }

  for (const chunk of chunks) {
    if (!tests) continue
    const commands = sharedTests(chunk.blocks.filter(block => full.has(block.page)).map(block => block.page), root)
    if (commands.length <= room(chunk)) chunk.commands = commands
  }

  const texts = chunks.map(chunk => chunk.blocks.length
    ? header + chunk.blocks.map(block => '\n\n' + block.text).join('') + (chunk.commands ?? '')
    : '')
  return { text: texts[0], extra: texts[1] ?? '', included: [...full], omitted: [...omitted],
    primary: [...full].filter(page => chunks[0].blocks.some(block => block.page === page) &&
      !chunks[1]?.blocks.some(block => block.page === page)) }
}

/**
 * 여러 쪽을 이어 붙인다. 넘치면 받은 차례의 뒤쪽부터 통째로 빼고(자르지 않음) 뺀 쪽의 이름을 끝에 남긴다.
 * 보이는 차례는 받은 차례와 상관없이 늘 이름표 차례다. 짝 시험은 싣는 쪽의 것을 모아 끝에 한 번 적고, tests가 false면 적지 않는다.
 * told(이미 알린 쪽의 id)를 주면 자리가 모자란 쪽은 처음 한 번만 요지와 짝 시험으로 알리고, 그 뒤로는 이름도 다시 적지 않는다.
 */
export function renderContext(pages, { max, header = 'EG-Desk 개발 위키에서 이 작업에 걸리는 글이에요.', noteLimit, tests = true, told, root }) {
  const blocks = new Map(pages.map(page => [page.id, { page, text: `\n\n${renderPage(page, { noteLimit, tests: false })}` }]))
  if (!blocks.size) return { text: '', included: [], omitted: [] }
  const commands = list => tests ? sharedTests(list, root) : ''
  const size = list => list.reduce((sum, block) => sum + block.text.length, header.length) + commands(list.map(block => block.page)).length
  const room = size([...blocks.values()]) <= max ? max : max - Math.min(400, Math.floor(max / 4))
  const kept = new Map()
  for (const [id, block] of blocks) if (size([...kept.values(), block]) <= room) kept.set(id, block)
  const included = sorted(pages).filter(page => kept.has(page.id))
  const omitted = [...blocks.keys()].filter(id => !kept.has(id))
  const missing = told ? omitted.filter(id => !told.has(id)) : omitted
  if (!included.length && !missing.length) return { text: '', included, omitted: omitted.map(id => blocks.get(id).page), noted: [] }
  let body = header + included.map(page => blocks.get(page.id).text).join('')
  let checks = commands(included)
  const briefs = []
  if (told) for (const id of missing) {
    const { page } = blocks.get(id)
    const brief = summary => ['\n\n' + headingOf(page), ...(summary ? ['요지 · ' + summary] : []), ...staleNotes(page), '전문은 wiki_get으로 확인할 수 있어요.'].join('\n')
    // 짝 시험까지 실을 자리가 없으면 요지만이라도 싣는다.
    for (const next of [commands([...included, ...briefs, page]), checks]) {
      const free = max - body.length - next.length - brief('').length - '요지 · \n'.length
      if (free < 60) continue
      body += brief(shorten(page.summary?.trim() || page.body, Math.min(600, free)))
      checks = next
      briefs.push(page)
      break
    }
  }
  let text = body + checks
  const names = missing.filter(id => !briefs.includes(blocks.get(id).page))
  if (names.length) {
    const line = count => `\n\n생략 ${names.length}쪽 (wiki_get으로 읽을 수 있음): ${names.slice(0, count).join(', ')}${count < names.length ? ' 등' : ''}`
    let count = names.length
    while (count > 0 && text.length + line(count).length > max) count -= 1
    text = clip(text + line(count), max)
  }
  return { text, included, omitted: omitted.map(id => blocks.get(id).page), noted: missing.map(id => blocks.get(id).page) }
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
