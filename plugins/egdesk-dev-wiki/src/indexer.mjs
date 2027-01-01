// 씨앗 목록을 위키에 반영하고, 씨앗이 가리키는 원문 절이 그대로인지 살핀다.
// 본문은 사람이 읽고 쓴 요지다. 원문 절의 지문(sha256)이 씨앗에 적힌 것과 다르면 그 쪽은 낡음, 절이나 파일이 없으면 없음으로 표시한다.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const CATALOG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'catalog', 'egdesk-seed.json')
const sha256 = text => createHash('sha256').update(text).digest('hex')
/** 저장소에는 긴 대시를 적지 않으므로, 원문 제목의 긴 대시는 붙임표와 같은 글자로 본다. */
export const headingKey = text => text.normalize('NFC').replace(/[\u2010-\u2015]/g, '-').replace(/\s+/g, ' ').trim()

/** 씨앗 파일들. 기본 목록 뒤에 같은 폴더의 pages/*.json을 이름 차례로 더한다. */
export function catalogFiles(file = CATALOG_PATH) {
  const folder = path.join(path.dirname(file), 'pages')
  const names = fs.existsSync(folder) ? fs.readdirSync(folder).filter(name => name.endsWith('.json')).sort() : []
  return [file, ...names.map(name => path.join(folder, name))]
}

/** 판은 파일마다 따로 올린다. 그 합이 목록 전체의 판이라, 여럿이 다른 파일을 고쳐도 같은 줄에서 부딪히지 않는다. */
export function loadCatalog(file = CATALOG_PATH) {
  const parts = catalogFiles(file).map(name => ({ name, ...JSON.parse(fs.readFileSync(name, 'utf8')) }))
  const from = new Map()
  for (const { name, version, pages } of parts) {
    if (!Number.isSafeInteger(version) || version < 1) throw new Error(`씨앗 파일의 version은 1 이상의 정수여야 해요: ${path.basename(name)}`)
    for (const { id } of pages) {
      if (from.has(id)) throw new Error(`같은 쪽이 씨앗 파일 두 곳에 있어요: ${id} (${from.get(id)}, ${path.basename(name)})`)
      from.set(id, path.basename(name))
    }
  }
  return { version: parts.reduce((sum, part) => sum + part.version, 0), pages: parts.flatMap(part => part.pages).map(page => ({ ...page, body: page.body.join('\n') })) }
}

/** 문서의 절들. 절은 같은 단계나 더 큰 다음 제목 앞까지이고, 코드 울타리 안의 #은 제목이 아니다. */
export function sourceSections(text) {
  const lines = text.split(/\r?\n/)
  const found = []
  let fence = null
  lines.forEach((line, index) => {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) fence = fence ? null : mark
    const heading = !fence && line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) found.push({ level: heading[1].length, title: heading[2], key: headingKey(heading[2]), index })
  })
  return found.map(({ level, title, key, index }, at) => {
    let end = found.slice(at + 1).find(item => item.level <= level)?.index ?? lines.length
    while (end > index + 1 && !lines[end - 1].trim()) end -= 1
    return { title, key, lines: [index + 1, end], get text() { return lines.slice(index, end).map(line => line.trimEnd()).join('\n') } }
  })
}

/** 제목으로 절을 찾는다. 같은 제목이 여럿이면 첫 번째다. 이미 나눈 절을 주면 글을 다시 나누지 않는다. */
export function readSections(text, headings, sections = sourceSections(text)) {
  const found = headings.map(headingKey).map(key => sections.find(section => section.key === key))
  return { text: found.filter(Boolean).map(section => section.text).join('\n\n'), lines: found.filter(Boolean).map(section => section.lines),
    missing: headings.filter((_, i) => !found[i]) }
}

/** worktree마다 원문이 다를 수 있어 상태를 따로 둔다. 경로 자체는 저장하지 않고 지문만 쓴다. */
export const rootKeyOf = root => sha256(root.normalize('NFC')).slice(0, 16)

/** 씨앗을 반영하고 원문을 살핀다. 시각과 크기가 그대로인 파일은 다시 읽지 않는다. */
export function indexRepo(store, root, { catalog = loadCatalog(), force = false } = {}) {
  const pages = store.putSeedPages(catalog.pages, { catalogVersion: catalog.version, force })
  store.rootKey = rootKeyOf(root)
  store.repoRoot = root
  const before = new Map(store.sourceStates().map(row => [`${row.page_id}\n${row.path}`, row]))
  const split = new Map()
  const rows = []
  const states = []
  for (const page of catalog.pages) {
    for (const source of page.sources) {
      const file = path.join(root, source.path)
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      const seen = before.get(`${page.id}\n${source.path}`)
      const mtimeMs = stat ? Math.trunc(stat.mtimeMs) : null
      if (!force && seen && seen.base_sha256 === source.sha256 && seen.mtime_ms === mtimeMs && seen.size === (stat?.size ?? null)) {
        states.push({ id: page.id, path: source.path, stale: seen.stale === 1, missing: seen.missing === 1 })
        continue
      }
      // 한 문서에 수십 쪽이 걸린다. 쪽마다 다시 나누면 새 작업 폴더에서 여는 대화의 시작 훅이 그만큼 늦는다.
      if (stat && !split.has(file)) split.set(file, sourceSections(fs.readFileSync(file, 'utf8')))
      const section = stat ? readSections('', source.headings, split.get(file)) : { text: '', lines: [], missing: source.headings }
      const now = sha256(section.text)
      const missing = section.missing.length > 0
      const row = { pageId: page.id, path: source.path, sha256: stat ? now : null, baseSha256: source.sha256, lines: section.lines, missing, stale: !missing && now !== source.sha256, mtimeMs, size: stat?.size ?? null }
      rows.push(row)
      states.push({ id: page.id, path: source.path, stale: row.stale, missing })
    }
  }
  store.putSourceStates(rows)
  const pick = name => states.filter(state => state[name]).map(({ id, path: file }) => ({ id, path: file }))
  return { pages, sources: { checked: states.length, read: rows.length, stale: pick('stale'), missing: pick('missing') } }
}

/** 원문을 다시 읽고 요지를 고친 사람이 부른다. 지금 원문 절의 지문을 씨앗 목록에 적는다. 읽기 전용이면 적을 것이 있는지 보기 전에 거절한다. */
export function stampCatalog(file, root, { env = process.env } = {}) {
  if (env.EGDESK_DEV_WIKI_READONLY === 'on') throw new Error('읽기 전용에서는 씨앗 목록에 원문 지문을 적지 않아요.')
  const missing = new Set()
  const parts = catalogFiles(file).map(name => ({ name, catalog: JSON.parse(fs.readFileSync(name, 'utf8')), stamped: 0 }))
  for (const part of parts) {
    for (const source of part.catalog.pages.flatMap(page => page.sources)) {
      const target = path.join(root, source.path)
      const section = fs.existsSync(target) ? readSections(fs.readFileSync(target, 'utf8'), source.headings) : { missing: source.headings }
      if (section.missing.length) { missing.add(source.path); continue }
      const now = sha256(section.text)
      if (source.sha256 !== now) { source.sha256 = now; part.stamped += 1 }
    }
  }
  if (missing.size) return { stamped: 0, missing: [...missing] }
  for (const part of parts) if (part.stamped) fs.writeFileSync(part.name, `${JSON.stringify(part.catalog, null, 2)}\n`)
  return { stamped: parts.reduce((sum, part) => sum + part.stamped, 0), missing: [] }
}
