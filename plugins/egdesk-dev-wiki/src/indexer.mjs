// 씨앗 목록을 위키에 반영하고, 씨앗이 가리키는 원문 절이 그대로인지 살핀다.
// 본문은 사람이 읽고 쓴 요지다. 원문 절의 지문(sha256)이 씨앗에 적힌 것과 다르면 그 쪽은 낡음, 절이나 파일이 없으면 없음으로 표시한다.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const CATALOG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'catalog', 'egdesk-seed.json')
const sha256 = text => createHash('sha256').update(text).digest('hex')
/** 저장소에는 긴 대시를 적지 않으므로, 원문 제목의 긴 대시는 붙임표와 같은 글자로 본다. */
const headingKey = text => text.normalize('NFC').replace(/[\u2010-\u2015]/g, '-').replace(/\s+/g, ' ').trim()

export function loadCatalog(file = CATALOG_PATH) {
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'))
  return { version: catalog.version, pages: catalog.pages.map(page => ({ ...page, body: page.body.join('\n') })) }
}

/** 제목으로 절을 찾는다. 절은 같은 단계나 더 큰 다음 제목 앞까지이고, 코드 울타리 안의 #은 제목이 아니다. */
export function readSections(text, headings) {
  const lines = text.split(/\r?\n/)
  const found = []
  let fence = null
  lines.forEach((line, index) => {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) fence = fence ? null : mark
    const heading = !fence && line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) found.push({ level: heading[1].length, key: headingKey(heading[2]), index })
  })
  const result = { text: '', lines: [], missing: [] }
  const parts = []
  for (const heading of headings) {
    const at = found.findIndex(item => item.key === headingKey(heading))
    if (at < 0) { result.missing.push(heading); continue }
    let end = found.slice(at + 1).find(item => item.level <= found[at].level)?.index ?? lines.length
    while (end > found[at].index + 1 && !lines[end - 1].trim()) end -= 1
    parts.push(lines.slice(found[at].index, end).map(line => line.trimEnd()).join('\n'))
    result.lines.push([found[at].index + 1, end])
  }
  result.text = parts.join('\n\n')
  return result
}

/** worktree마다 원문이 다를 수 있어 상태를 따로 둔다. 경로 자체는 저장하지 않고 지문만 쓴다. */
export const rootKeyOf = root => sha256(root.normalize('NFC')).slice(0, 16)

/** 씨앗을 반영하고 원문을 살핀다. 시각과 크기가 그대로인 파일은 다시 읽지 않는다. */
export function indexRepo(store, root, { catalog = loadCatalog(), force = false } = {}) {
  const pages = store.putSeedPages(catalog.pages, { catalogVersion: catalog.version, force })
  store.rootKey = rootKeyOf(root)
  const before = new Map(store.sourceStates().map(row => [`${row.page_id}\n${row.path}`, row]))
  const texts = new Map()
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
      if (stat && !texts.has(file)) texts.set(file, fs.readFileSync(file, 'utf8'))
      const section = stat ? readSections(texts.get(file), source.headings) : { text: '', lines: [], missing: source.headings }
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

/** 원문을 다시 읽고 요지를 고친 사람이 부른다. 지금 원문 절의 지문을 씨앗 목록에 적는다. */
export function stampCatalog(file, root) {
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'))
  const missing = new Set()
  let stamped = 0
  for (const source of catalog.pages.flatMap(page => page.sources)) {
    const target = path.join(root, source.path)
    const section = fs.existsSync(target) ? readSections(fs.readFileSync(target, 'utf8'), source.headings) : { missing: source.headings }
    if (section.missing.length) { missing.add(source.path); continue }
    const now = sha256(section.text)
    if (source.sha256 !== now) { source.sha256 = now; stamped += 1 }
  }
  if (missing.size) return { stamped: 0, missing: [...missing] }
  if (stamped) fs.writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`)
  return { stamped, missing: [] }
}
