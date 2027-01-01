// 바탕 문서의 절이 다른 문서로 옮겨졌거나, 나뉘었거나, 제목이 바뀌었을 때 새 자리를 찾는다.
// 글이 얼마나 겹치는지로만 고른다. 뜻이 그대로인지는 정리 담당이 쪽의 글과 견준다.
import { headingKey, readSections, sourceSections } from './indexer.mjs'

const MAX_PLACES = 4
const MAX_FILES = 24
// 옛 글의 절반은 새 자리에서 보여야 옮긴 것으로 본다. 제목이 그대로면 고쳐 쓴 절이라도 다섯에 하나면 된다.
const COVERED = 0.5
const COVERED_SAME_TITLE = 0.2
const MIN_SHARE = 0.15

const bodyLines = text => text.split('\n').map(line => line.trim()).filter(line => line && !/^#{1,6}\s/.test(line))
/** 견줄 만큼 긴 줄. 짧은 줄과 표의 금은 어느 문서에나 있다. */
const telling = text => new Set(bodyLines(text).filter(line => line.replace(/[\s\p{P}\p{S}]/gu, '').length >= 6))
const sameBody = (a, b) => bodyLines(a).join('\n') === bodyLines(b).join('\n')

/** 이름으로 찾을 수 있는 절. 같은 제목이 되풀이되면 첫 번째만 가리킬 수 있다. */
function sectionsOf(text) {
  const seen = new Set()
  return sourceSections(text).filter(({ key }) => !seen.has(key) && seen.add(key))
}

/** 옛 절 하나의 새 자리들. 한 절이 여럿으로 나뉘었으면 겹치는 줄을 차례로 덮는 절을 모은다. */
function placesOf(before, key, sections) {
  const original = telling(before)
  if (!original.size) return []
  const left = new Set(original)
  const chosen = []
  while (chosen.length < MAX_PLACES && left.size) {
    let best = null
    for (const section of sections) {
      const shared = [...left].filter(line => section.telling.has(line)).length
      // 문서 전체를 감싸는 큰 제목보다 그 글만 담은 절이 앞선다.
      const score = 2 * shared / (left.size + section.telling.size)
      if (shared / original.size >= MIN_SHARE && (!best || score > best.score)) best = { section, score }
    }
    if (!best) break
    chosen.push(best.section)
    for (const line of best.section.telling) left.delete(line)
  }
  const covered = 1 - left.size / original.size
  return covered >= (chosen.some(section => section.key === key) ? COVERED_SAME_TITLE : COVERED) ? chosen : []
}

/**
 * 원문 하나(base: 경로와 제목들)를 지금 읽을 자리. oldFile은 요지를 쓸 때의 그 문서 전체, files는 옮겨 갔을 만한 문서의 [경로, 지금 글]이다.
 * same은 제목과 글이 모두 그대로 자리만 바뀌었다는 뜻이고, lost는 새 자리를 찾지 못한 제목이다. 새로 견줄 것이 없으면 null이다.
 */
export function relocate(base, oldFile, files) {
  const before = new Map(sectionsOf(oldFile).map(section => [section.key, section.text]))
  const sections = files.flatMap(([path, content]) => sectionsOf(content)
    .map(({ key, title, lines, text }) => ({ path, key, title, lines, text, telling: telling(text) })))
  const chosen = []
  const lost = []
  let same = true
  let news = false
  for (const heading of base.headings) {
    const key = headingKey(heading)
    const old = before.get(key) ?? ''
    const stays = sections.find(section => section.path === base.path && section.key === key)
    const places = stays ? [stays] : placesOf(old, key, sections)
    if (!places.length) { lost.push(heading); continue }
    const kept = places.length === 1 && places[0].key === key && sameBody(old, places[0].text)
    chosen.push(...places)
    same &&= kept
    news ||= !stays || !kept
  }
  if (!news) return null
  const texts = new Map(files)
  const to = [...Map.groupBy(new Set(chosen), section => section.path)].map(([path, items]) => {
    // 이미 담긴 절 안의 작은 절은 다시 적지 않는다.
    const headings = items.filter(item => !items.some(other => other !== item && other.lines[0] <= item.lines[0] && item.lines[1] <= other.lines[1]))
      .map(item => item.title)
    const { text, lines } = readSections(texts.get(path), headings)
    return { path, headings, lines, text }
  })
  return { same: same && !lost.length, lost, to }
}

/** 옮겨 갔을 만한 문서의 경로. git이 알아본 자리, 그 절이 사라진 커밋에서 함께 바뀐 문서, 같은 제목이나 같은 글이 있는 문서 차례다. */
export function likelyPlaces(git, revision, base, oldFile, here, change) {
  const list = (...args) => (git(...args) ?? '').split('\n').filter(Boolean)
  const still = new Set(sourceSections(here ?? '').map(section => section.key))
  const wanted = new Set(base.headings.map(headingKey))
  const gone = sectionsOf(oldFile).filter(({ key }) => wanted.has(key) && !still.has(key))
  const files = new Set([base.path, change.to, ...(change.destinations ?? [])].filter(Boolean))
  const commits = change.commit ? [change.commit] : gone.flatMap(({ title }) => list('log', '-1', '--first-parent', '--diff-merges=first-parent',
    '--no-patch', '--format=%H', '-S' + title, revision, '--', base.path))
  for (const commit of new Set(commits)) {
    for (const file of list('diff-tree', '-r', '--no-commit-id', '--name-only', '--diff-filter=AMR', `${commit}^1`, commit, '--', '*.md')) files.add(file)
  }
  for (const { title, text } of gone) {
    const longest = [...telling(text)].sort((a, b) => b.length - a.length).slice(0, 2)
    const terms = [title, ...longest].flatMap(term => ['-e', term])
    for (const hit of list('grep', '-l', '-F', ...terms, revision, '--', '*.md')) files.add(hit.slice(revision.length + 1))
  }
  return [...files].slice(0, MAX_FILES)
}
