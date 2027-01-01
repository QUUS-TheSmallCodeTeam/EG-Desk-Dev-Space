// 손질은 한 번에 한 쪽이다. 작업 중 파일은 근거가 될 수 없다.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { readSections } from './indexer.mjs'
import { runningRelease } from './install/notices.mjs'
import { decidedByUser, hearsay } from './formatter.mjs'
import { clip } from './sanitizer.mjs'
import { findRepo } from './readers.mjs'
import { messageHash } from './t3-decision-source.mjs'
import { likelyPlaces, relocate } from './wiki-source-moves.mjs'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))

export const protectedPage = page => !page || page.pinned || page.corrects || page.provenance?.directive ||
  (!hearsay(page) && (page.saidAt || decidedByUser(page) || ['rule', 'vision', 'decision'].includes(page.kind)))
/** 정리 담당이 글을 고쳐도 되는 쪽: AI가 적은 참고 자료이고, 사람이나 앱이 손대지 않은 것. */
export const editableReference = page => page?.authoredBy === 'ai' && !protectedPage(page) && !page.appEdited
  && !page.until && !page.lifetimeRetired && !page.sources.length
/** 정리 담당이 원문이나 새 커밋을 읽고 붙인 정정. 읽을 때마다 새로 맞추며, 사람이 옮기거나 닫을 것이 아니다. */
export const editorUpdate = page => ['document_update', 'commit_update'].includes(page?.provenance?.kind)
/** 사람이 한 말로 확인된 정정. 이것이 열려 있으면 그 말이 먼저라 정리 담당이 덧붙이지 않는다. AI가 남긴 정정은 함께 보이고 이어서 견준다. */
export const saidByPerson = page => Boolean(page?.provenance?.verified)

const details = page => [page.kind, page.area, page.title, page.summary, page.body, page.readWhen,
  page.fileGlobs, page.sources, page.aliases, page.links, page.pairedTests, page.docStatus, page.provenance]
export const samePageForMerge = (a, b) => a?.authoredBy === 'ai' && b?.authoredBy === 'ai'
  && !protectedPage(a) && !protectedPage(b) && isDeepStrictEqual(details(a), details(b))

/** 저장소를 읽기만 한다. 실패하면 null이다. 훅과 도구가 기다리는 자리에서는 짧은 기본 한도를 쓴다. */
export const wikiGit = (root, args, { timeout = 600, maxBuffer = 512 * 1024 } = {}) => {
  try {
    return execFileSync('git', ['-C', root, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', timeout, maxBuffer,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch { return null }
}
export const readWikiGit = (root, ...args) => wikiGit(root, args)
// 뒤에서 도는 손질은 기다리는 사람이 없어 git을 오래 기다린다. 늦었다고 넘기면 그 문서가 바뀐 것을 놓친다.
export const patientGit = root => (...args) => wikiGit(root, args, { timeout: 5000, maxBuffer: 4 * 1024 * 1024 })
const quickGit = root => (...args) => wikiGit(root, args)
const relative = file => typeof file === 'string' && /^[\p{L}\p{N}_. /-]+$/u.test(file)
  && !file.startsWith('/') && !file.split('/').includes('..')
const committedFile = (git, revision, file) => relative(file) ? git('show', `${revision}:${file}`) : null
/** 한 문서에 기댄 쪽이 수십 개일 수 있다. 한 번 읽은 문서는 다시 읽지 않는다. */
function committedFiles(git, revision) {
  const files = new Map()
  return file => {
    if (!files.has(file)) files.set(file, committedFile(git, revision, file))
    return files.get(file)
  }
}
export const sameSource = (a, b) => a.path === b.path && JSON.stringify(a.headings) === JSON.stringify(b.headings)

/**
 * 요지를 쓸 때 본 절과 그때의 문서. 지문은 씨앗이 온 커밋(seed)의 글로 적으므로 거기부터 거슬러 찾는다. 날마다 고치는 문서는 지금 커밋에서만 찾으면 곧 서른 번을 넘긴다.
 * 어디에도 없으면 이 커밋보다 새 문서를 보고 쓴 요지라 null이다. 바뀐 원문으로 세면 옛 내용으로 되돌리게 된다.
 */
function writtenFrom(git, revision, seed, { path: file, headings, sha256 }) {
  for (const start of new Set([seed ?? revision, revision])) {
    for (const commit of (git('log', '-n', '30', '--format=%H', start, '--', file) ?? '').split('\n').filter(Boolean)) {
      const content = committedFile(git, commit, file) ?? ''
      const { text } = readSections(content, headings ?? [])
      if (messageHash(text) === sha256) return { text, content }
    }
  }
  return null
}

/** 원문의 절이 정정을 달기 전의 글로 돌아왔는지. 그러면 요지가 다시 맞고 정정이 틀린 말이 된다. */
export function sourceRestored(repo, revision, evidence) {
  const git = patientGit(repo.root)
  return evidence.length > 0 && evidence.every(({ before, from, ...proof }) => {
    const { path: file, headings } = from ?? proof
    const content = committedFile(git, revision, file)
    return content !== null && messageHash(readSections(content, headings ?? []).text) === before
  })
}

/** 원문이 모두 없어져 거둔 쪽에서 돌아온 원문이 있는지. git이 답하지 않은 것은 돌아오지 않은 것으로 본다. */
export const anySourceBack = (repo, revision, sources) => sources.some(({ path: file }) => committedFile(patientGit(repo.root), revision, file) !== null)

/** 적어 둔 새 자리를 아직 쓸 수 있는지. 옛 자리가 돌아왔거나 새 자리의 절이 없어졌으면 버리고 다시 찾는다. */
export function movedPlacesHold(repo, revision, places) {
  const git = patientGit(repo.root)
  const has = ({ path: file, headings }) => {
    const content = committedFile(git, revision, file)
    return content !== null && !readSections(content, headings).missing.length
  }
  return places.every(({ from, to }) => !has(from) && to.every(has))
}

function sourceChange(git, revision, seed, old, state, prior, read) {
  const file = state.path
  if (!relative(file)) return null
  const content = read(file)
  if (content !== null) {
    const section = readSections(content, old.headings ?? [])
    if (!section.missing.length && messageHash(section.text) === old.sha256) return null
    const origin = writtenFrom(git, revision, seed, { ...old, path: file })
    if (!origin) return null
    return { path: file, state: section.missing.length ? 'sectionMissing' : 'changed', lines: section.lines,
      headings: old.headings, sha256: messageHash(section.text), text: section.text, before: origin.text }
  }
  // git show가 실패했다는 이유만으로 파일이 삭제됐다고 하지 않는다.
  if (git('ls-tree', '--full-tree', revision, '--', file) !== '') return null
  const deleted = git('log', '-1', '--format=%H', '--diff-filter=D', '--first-parent', '--diff-merges=first-parent', '--no-patch', revision, '--', file)?.trim()
  if (!/^[a-f0-9]{40,64}$/.test(deleted ?? '')) return null
  const diff = git('diff-tree', '-r', '-M10%', '--no-commit-id', '--name-status', `${deleted}^1`, deleted) ?? ''
  const moved = diff.trim().split('\n').map(line => line.split('\t')).find(([status, from, to]) =>
    /^R\d+$/.test(status) && from === file && relative(to))
  if (moved && committedFile(git, revision, moved[2]) !== null) return { path: file, state: 'moved', to: moved[2], commit: deleted }
  const signature = prior ? committedFile(git, `${deleted}^1`, file) : null
  const affected = diff.trim().split('\n').map(line => line.split('\t')).filter(([status, from]) => /^[AM]$/.test(status) && relative(from))
  const original = new Set((signature ?? '').split('\n').map(line => line.trim()).filter(line => line.length >= 12))
  const overlap = new Set()
  const destinations = []
  if (original.size > 0) for (const [, candidate] of affected.slice(0, 12)) {
    const next = new Set((committedFile(git, deleted, candidate) ?? '').split('\n').map(line => line.trim()))
    const common = [...original].filter(line => next.has(line))
    if (common.length / original.size < 0.1) continue
    for (const line of common) overlap.add(line)
    destinations.push(candidate)
  }
  if (destinations.length && overlap.size / original.size >= 0.5) return { path: file, state: 'splitOrMoved', destinations, commit: deleted }
  return { path: file, state: 'deleted', commit: deleted, affected: affected.map(([, candidate]) => candidate).slice(0, 12) }
}

/** 제자리에 없는 절을 새 자리에서 읽는다. known은 앞서 찾아 적어 둔 자리다. 그 글이 그대로면 null, 새 자리를 찾지 못하면 change 그대로다. */
function movedChange(git, revision, seed, source, known, change, read) {
  const now = known?.to.map(({ path: file, headings }) => ({ path: file, headings, ...readSections(read(file) ?? '', headings) }))
  if (now?.every((place, i) => messageHash(place.text) === known.to[i].sha256)) return null
  const origin = writtenFrom(git, revision, seed, source)
  if (!origin) return change
  const found = now?.every(place => !place.missing.length) ? { same: false, lost: known.lost, to: now }
    : relocate(source, origin.content, likelyPlaces(git, revision, source, origin.content, read(source.path), change)
      .flatMap(file => { const text = relative(file) && read(file); return text ? [[file, text]] : [] }))
  return found ? { path: source.path, headings: source.headings, state: 'relocated', same: found.same, lost: found.lost,
    to: found.to.map(({ path: file, headings, lines, text }) => ({ path: file, headings, lines, sha256: messageHash(text) })),
    text: found.to.map(place => place.text).join('\n\n'), before: origin.text } : change
}

const task = (page, action, next, detail = {}) => ({ pageId: page.id, baseRev: page.rev, action, next, ...detail })

// 기준이 되는 커밋을 묻는 것도 오래 기다린다. 늦었다고 넘기면 작업 폴더의 합치지 않은 가지를 main으로 읽고, 어디까지 보았는지도 그 가지로 옮긴다.
const commitOf = (root, name) => {
  const hash = patientGit(root)('rev-parse', '--verify', name + '^{commit}')?.trim()
  return /^[a-f0-9]{40,64}$/.test(hash ?? '') ? hash : null
}

/** 지금 도는 씨앗이 온 커밋. 요지의 지문은 이 커밋의 문서로 적혀 있다. 이 저장소에서 온 것이 아니면 null이다. */
export function seedCommit(repo, plugin = PLUGIN) {
  const release = runningRelease(import.meta.url)?.commit
  if (release) return commitOf(repo.root, release)
  const checkout = findRepo(plugin)
  return checkout?.commonDir && checkout.commonDir === repo.commonDir ? commitOf(checkout.root, 'HEAD') : null
}

// main이 씨앗의 커밋을 담기 전에는 main의 문서가 더 옛것이다.
export function wikiSourceRevision(repo, plugin = PLUGIN) {
  const main = commitOf(repo.root, 'refs/heads/main') ?? commitOf(repo.root, 'HEAD')
  const seed = seedCommit(repo, plugin)
  return seed && seed !== main && patientGit(repo.root)('merge-base', '--is-ancestor', seed, main) === null ? seed : main
}

const DAY = 24 * 60 * 60 * 1000

/**
 * 바탕 문서가 요지와 달라진 쪽을 하나씩 낸다. 절이 옮겨졌으면 새 자리에서 견주고(sourceMoved), places에 적어 둘 자리를 함께 준다.
 * same이면 제목과 글이 그대로 자리만 바뀐 것이라 물을 것이 없다. 새 자리를 찾지 못한 원문은 빼고 견주며, 사람이 볼 목록에 남는다.
 */
export function* documentJobs(store, repo, revision = wikiSourceRevision(repo), seed = seedCommit(repo)) {
  if (!revision) return
  const git = patientGit(repo.root)
  const read = committedFiles(git, revision)
  const pages = store.listPages({ forUpkeep: true })
  const open = Map.groupBy(pages.filter(page => page.corrects), page => page.corrects)
  for (const page of pages) {
    if (protectedPage(page) || page.appEdited || page.lifetimeRetired || (page.until && page.lifetimeState !== 'current') || !page.sources.length) continue
    if (open.get(page.id)?.some(saidByPerson)) continue
    const known = page.sourceMoves ?? []
    const changes = page.sources.flatMap(source => {
      const change = sourceChange(git, revision, seed, source, source, source.sha256, read)
      if (!change || change.state === 'changed') return change ?? []
      const searched = messageHash(JSON.stringify(['source-place', revision, page.id, source.path, source.headings, source.sha256]))
      if (store.editorQueue.upkeepSeen(searched)) return change
      const found = movedChange(git, revision, seed, source, known.find(({ from }) => sameSource(from, source)), change, read)
      if (found === change) store.editorQueue.restUpkeep(searched, DAY)
      return found ?? []
    })
    const deleted = changes.filter(change => change.state === 'deleted')
    const gone = deleted.length > 0 && deleted.length === page.sources.length && !page.provenance.pr && !open.has(page.id)
    const chosen = gone ? deleted : changes.filter(change => ['changed', 'relocated'].includes(change.state))
    if (!chosen.length) continue
    const moved = chosen.filter(change => change.state === 'relocated')
    const action = gone ? 'allSourcesDeleted' : moved.length ? 'sourceMoved' : 'sourceChanged'
    const evidence = chosen.flatMap(({ path, headings, lines, sha256, commit, state, to }) => (state === 'relocated'
      ? to.map(place => ({ ...place, from: { path, headings } })) : [{ path, headings, lines, sha256, commit }]))
    // 글이 같으면 같은 일이다. 다른 절에 줄이 늘어 줄 번호만 밀린 것까지 열쇠에 넣으면 문서가 바뀔 때마다 이미 견준 쪽을 모두 다시 묻는다.
    const key = messageHash(JSON.stringify([action, page.id, page.rev, page.sources.map(({ path, headings, sha256 }) => [path, headings, sha256]),
      evidence.map(({ lines, ...proof }) => proof)]))
    if (store.editorQueue.upkeepSeen(key)) continue
    const places = moved.map(({ path, headings, same, lost, to }) => ({
      from: { path, headings, sha256: page.sources.find(source => sameSource(source, { path, headings })).sha256 }, same, lost, to }))
    const sources = gone ? chosen.map(change => ({
      ...change, title: git('show', '-s', '--format=%s', change.commit)?.trim(),
      patch: git('diff', '--no-ext-diff', '--no-textconv', '--unified=2', change.commit + '^1', change.commit,
        '--', change.path, ...change.affected)?.slice(0, 16000),
    })) : chosen
    yield { action, key, page, revision, evidence, sources, same: moved.length === chosen.length && moved.every(change => change.same),
      ...(places.length && { places: [...known.filter(({ from }) => !places.some(place => sameSource(place.from, from))), ...places] }) }
  }
}

/** 프로그램이 묻지 않고 하는 손질. */
export const SELF_UPKEEP = new Set(['mergeDuplicate', 'replaceLinks'])
/** 제목은 글자와 숫자만으로 견준다. 찾는 말(다른 이름)은 여러 쪽이 함께 쓸 수 있어 견주지 않는다. */
export const titleKey = title => String(title ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** 정리 담당에게 물어서 하는 손질의 열쇠. 쪽이 새 판이 되면 새 일이다. */
export const tidyKey = ({ action, pageId, baseRev, otherId, otherRev }) => messageHash(JSON.stringify(['tidy', action, pageId, baseRev, otherId, otherRev]))

// 원문 하나를 견주는 데 git을 여러 번 부른다. 답을 기다리는 쪽이 있으므로 몇 쪽만 자세히 보고 나머지는 수만 센다.
function sourceTasks(store, repo, pages, limit) {
  const states = store.sourceStates().filter(row => row.missing || row.stale)
  const revision = states.length ? wikiSourceRevision(repo) : null
  if (!revision) return { tasks: [], left: 0 }
  const git = quickGit(repo.root)
  const read = committedFiles(git, revision)
  const seed = seedCommit(repo)
  const mapped = Map.groupBy(states, state => state.page_id)
  const started = performance.now()
  const tasks = []
  let left = 0
  for (const page of pages) {
    if (protectedPage(page) || !mapped.has(page.id)) continue
    if (tasks.length >= limit || performance.now() - started > 700) { left += 1; continue }
    const changed = mapped.get(page.id).slice(0, 8).flatMap(state => {
      const old = page.sources.find(item => item.path === state.path)
      const delta = old && sourceChange(git, revision, seed, old, state, state.base_sha256, read)
      if (!delta) return []
      const { text, before, ...detail } = delta
      return [detail]
    })
    if (!changed.length) continue
    const moved = changed.some(item => item.state === 'moved' || item.state === 'splitOrMoved')
    const deleted = changed.filter(item => item.state === 'deleted')
    const allGone = deleted.length === page.sources.length && !page.provenance?.pr
    const action = moved ? 'sourceMoved' : allGone ? 'allSourcesDeleted' : 'sourceChanged'
    tasks.push(task(page, action, allGone ? '삭제 커밋과 함께 바뀐 파일을 읽고 기능이 사라졌는지 확인한 뒤 씨앗을 고쳐요.'
      : '지금 원문과 쪽을 견주고 씨앗의 요지와 원문 위치를 고쳐요.', { revision, changed }))
  }
  return { tasks, left }
}

/**
 * 지금 있는 손질 거리. self는 프로그램이 스스로 하고, tidy는 정리 담당에게 물어서 하고, manual은 사람이 본다.
 * 한 거리가 끝나지 않아도 뒤의 거리가 가려지지 않게 모두 모은다.
 */
export function wikiUpkeep(store, repo, { sources = 3 } = {}) {
  const pages = store.listPages()
  const self = []
  const tidy = []
  const manual = []
  for (const { page, spokenRev, saidAt, gone, back } of store.saidBreaks(pages)) {
    const day = `${new Date(saidAt).getMonth() + 1}/${new Date(saidAt).getDate()}`
    const lines = gone ?? back, line = lines.find(text => !text.startsWith('#')) ?? lines[0]
    const what = `“${clip(line.replace(/^[-*] |\.$/g, ''), 160)}”${lines.length > 1 ? ` 외 ${lines.length - 1}줄` : ''}`
    manual.push(gone ? task(page, 'saidLineGone', `사람이 ${day}에 정한 줄이 저장소의 새 글에서 빠졌어요: ${what}. 그때 글은 wiki_get에 rev ${spokenRev}로 보고, 씨앗에 되살리면 “사람이 정함”도 돌아와요.`)
      : task(page, 'saidLineBack', `사람이 ${day}에 뺀 줄이 저장소의 새 글에 다시 들어왔어요: ${what}. 씨앗에서 빼면 “사람이 정함”도 돌아와요.`))
  }
  const waiting = Map.groupBy(pages.filter(page => page.correctionState === 'pending'), page => page.corrects)
  for (const [id, corrections] of waiting) {
    const open = corrections.filter(page => !page.provenance.directive && !editorUpdate(page))
    const target = open.some(page => page.provenance.verified === 'said') && pages.find(page => page.id === id)
    if (target) manual.push(task(target, 'pendingCorrection', 'wiki_get으로 본문과 대기 정정을 읽고 wiki_apply_correction으로 옮겨요.', {
      pending: open.map(page => page.id),
    }))
  }
  for (const { page, note, files } of store.editorNotices()) {
    manual.push(task(page, 'differsFromCode', `정해 둔 글이라 고치지 않았어요. 새 코드에서는 이렇게 보여요: ${note}`, { files: files.map(file => file.path) }))
  }
  const changed = sourceTasks(store, repo, pages, sources)
  manual.push(...changed.tasks)
  const titles = Map.groupBy(pages.filter(page => !page.corrects && !page.provenance.directive), page => titleKey(page.title))
  for (const page of pages) {
    if (protectedPage(page) || waiting.has(page.id)) continue
    if (page.body.length > 6000) (editableReference(page) ? tidy : manual).push(task(page, 'longPage', '주제별로 나누고 원래 쪽에 요지와 연결을 남겨요.'))
    const replacements = store.upkeepLinkReplacements(page.id)
    if (replacements.length) self.push(task(page, 'replaceLinks', 'wiki-upkeep --apply로 바뀐 쪽을 가리키게 해요.', { replacements }))
    const match = page.authoredBy === 'ai' && pages.find(other => other.id > page.id && !waiting.has(other.id) && samePageForMerge(page, other))
    if (match) self.push(task(match, 'mergeDuplicate', 'wiki-upkeep --apply로 같은 글을 한 쪽에서 읽게 해요.', { replacementId: page.id, replacementRev: page.rev }))
  }
  const merging = new Set(self.filter(item => item.action === 'mergeDuplicate').map(item => item.pageId))
  for (const group of titles.values()) {
    const same = group.filter(page => !merging.has(page.id))
    if (same.length < 2) continue
    const own = same.findLast(page => editableReference(page) && !waiting.get(page.id)?.some(item => !editorUpdate(item)))
    const page = own ?? same[0]
    const other = same.find(item => item !== page)
    const list = own ? tidy : manual
    list.push(task(page, 'nameCollision', '두 쪽의 제목이 같아 어느 쪽인지 가를 수 없어요. 뜻을 읽고 제목을 고쳐요.', { otherId: other.id, otherRev: other.rev }))
  }
  const expired = store.upkeepExpired()
  if (expired) manual.push(task(expired, 'expired', '기한이 끝난 쪽이에요. 이어받는 쪽이 필요한지 살피고 해당 쪽에 근거를 남겨요.', { expiredAt: expired.expiredAt }))
  // 이미 새 자리에서 읽고 있어 급하지 않다. 씨앗은 정리 담당이 고치지 않는다.
  for (const page of pages) {
    const moved = page.sources.filter(source => source.movedFrom)
    if (moved.length) manual.push(task(page, 'sourceMoved', moved.some(source => source.lost) ? '옮긴 자리에서 읽고 있지만 찾지 못한 절이 있어요. 원문을 확인하고 씨앗을 고쳐요.'
      : '옮긴 자리에서 읽고 있어요. 씨앗의 원문 위치만 고치면 돼요.', {
      changed: moved.map(({ path: to, movedFrom }) => ({ path: movedFrom, state: 'moved', to })) }))
  }
  return { self, tidy, manual, left: changed.left }
}

/** 다음에 할 손질 하나. 스스로 할 수 있는 것이 먼저다. */
export function nextWikiUpkeep(store, repo) {
  const { self, tidy, manual } = wikiUpkeep(store, repo, { sources: 1 })
  return self[0] ?? manual[0] ?? tidy[0] ?? null
}

/**
 * doctor와 wiki_sync에 보일 모양. 다음에 스스로 할 것 하나와, 사람이 볼 것의 짧은 목록이다.
 * editor는 정리 담당이 켜져 있는지다. 꺼져 있거나 거듭 되지 않은 거리는 사람이 볼 것에 넣는다.
 */
export function wikiUpkeepStatus(store, repo, { limit = 5, editor = false } = {}) {
  const { self, tidy, manual: seen, left } = wikiUpkeep(store, repo)
  const asked = editor ? tidy.filter(item => !store.editorQueue.gaveUp(tidyKey(item))) : []
  const manual = [...seen, ...tidy.filter(item => !asked.includes(item))]
  const titles = new Map(store.listPages({ forUpkeep: true }).map(page => [page.id, page.title]))
  // 거둔 쪽은 어느 목록에도 없다. 잘못 거둔 쪽을 되살리려면 그 ID가 여기 보여야 한다.
  const shown = new Set(store.listPages().map(page => page.id))
  const shelved = store.editorPageWork('shelf').filter(({ pageId }) => titles.has(pageId) && !shown.has(pageId))
  return {
    upkeep: self[0] ?? asked[0] ?? null,
    manualUpkeep: manual.slice(0, limit).map(({ pageId, action, next, otherId, files, changed }) => ({ pageId, title: titles.get(pageId), action, next,
      ...(otherId && { otherId }), ...(files && { files: files.slice(0, 3) }), ...(changed && { sources: changed.slice(0, 3).map(({ path, state, to }) => ({ path, state, to })) }) })),
    manualUpkeepLeft: Math.max(0, manual.length - limit),
    // 작업 폴더와 달라 보이지만 아직 견주지 못한 쪽. 바뀌지 않았을 수 있어 사람이 볼 것으로 세지 않는다.
    ...(left && { manualUpkeepUnchecked: left }),
    ...(shelved.length && { shelved: shelved.map(({ pageId }) => ({ pageId, title: titles.get(pageId) })) }),
  }
}
