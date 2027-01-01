// Commit the portable notes. Keep local revisions in the existing code-map database.
import { createHash, randomBytes } from 'node:crypto'
import { execFile, spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { codeMapFile, findRepo, locateFile, readCodeMap } from './readers.mjs'
import { assertPlainAncestors, openReadOnlyDatabase, WikiError } from './schema.mjs'
import { clip, containsSecret, scrubPersonal } from './sanitizer.mjs'
import { isMemoPath } from './file-memo-paths.mjs'
import { searchItems } from './selector.mjs'

export const MEMO_CATALOG = 'plugins/egdesk-dev-wiki/catalog/file-memos.jsonl'
const MAX_BYTES = 8 * 1024 * 1024
const MAX_NOTES = 6
const MAX_CHARS = 4000
const PENDING = 'file-memo-path:'
const GIT_WAIT = 180
// 파일을 여는 훅이 그 뒤의 커밋을 세는 데 쓰는 시간. 넘으면 바뀌었다고만 적는다.
const SINCE_WAIT = 300
const CODE_MAP_CLI = fileURLToPath(new URL('../../code-map/bin/code-map', import.meta.url))
const PYTHON_CLI = fileURLToPath(new URL('../../code-map/bin/code_map.py', import.meta.url))
const exec = promisify(execFile)
const validId = id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)
const sourceFile = memo => memo.path.split('#')[0]
const validRepoPath = file => isMemoPath(file) && !path.isAbsolute(file) && !file.includes('\\') &&
  file.split('/').every(part => part && !['.', '..', '.git'].includes(part)) && !containsSecret(file)

function boundedFile(file, max = MAX_BYTES) {
  try {
    const stat = lstatSync(file)
    return stat.isFile() && stat.size <= max && realpathSync(file) === file ? readFileSync(file) : null
  } catch { return null }
}

const hash = (algorithm, value) => createHash(algorithm).update(value).digest('hex')
const gitBlob = (data, algorithm) => createHash(algorithm).update(`blob ${data.length}\0`).update(data).digest('hex')
/** 글이 같으면 같은 판이다. 근거만 새로 적었거나 파일이 바뀌었다고 같은 글을 또 붙이지 않는다. */
const stamp = memo => Number.parseInt(hash('sha256', memo.text).slice(0, 12), 16)
export const age = memo => Number.isSafeInteger(memo.updated_at) && memo.updated_at > 0 ? memo.updated_at : 1
const rank = memo => ['rule', 'decision'].includes(memo.kind) ? 0 : 1
const sortNotes = ({ memo: a }, { memo: b }) => rank(a) - rank(b) || age(b) - age(a) || a.id.localeCompare(b.id)
const noteLabel = author => author === 'person' || author === 'human' ? '참고 자료' : 'AI 작성 참고 자료'
const staleIn = (memo, data) => memo.anchor_blob && !memo.path.includes('#')
  ? gitBlob(data, memo.anchor_blob.length === 64 ? 'sha256' : 'sha1') !== memo.anchor_blob : !!memo.stale
export const writtenAt = memo => /^git:([a-f0-9]{40}|[a-f0-9]{64})$/.exec(memo.source ?? '')?.[1]
/** 로컬 메모는 모든 작업 폴더가 함께 쓴다. 옛 커밋을 연 폴더에는 그 폴더의 코드를 보고 쓴 저장소의 판이 맞다. */
const fitting = (memo, seed, data) => seed && staleIn(memo, data) && !staleIn(seed, data) ? seed : memo
const validMemo = memo => memo && validId(memo.id) && typeof memo.path === 'string' && validRepoPath(sourceFile(memo)) &&
  typeof memo.text === 'string' && memo.text.trim() && memo.text.length <= 4000 && !containsSecret(memo.text)

export const seedRows = text => text.split(/\r?\n/).flatMap(line => {
  try {
    const row = JSON.parse(line)
    return validMemo(row) ? [row] : []
  } catch { return [] }
})
const checkoutSeeds = root => seedRows(boundedFile(path.join(root, MEMO_CATALOG))?.toString('utf8') ?? '')

function localRows(env, repo) {
  const file = codeMapFile(env, repo)
  let db
  try {
    if (!file || !statSync(file, { throwIfNoEntry: false })?.isFile()) return []
    db = openReadOnlyDatabase(file)
    return db.prepare(`SELECT id, path, text, kind, time_state, author, source, anchor_blob, created_at, updated_at, replaced_by, stale
      FROM notes ORDER BY updated_at DESC, id`).all()
  } catch { return [] } finally { db?.close() }
}

/** 저장소에 담긴 메모와 로컬 코드 지도의 메모를 합친다. 씨앗은 이 작업 폴더의 것이고, 정리 담당은 자기가 보는 커밋의 것을 준다. */
export function mergedNotes(env, repo, seedList = checkoutSeeds(repo.root)) {
  const local = new Map(localRows(env, repo).map(row => [row.id, row]))
  const seeds = new Map(seedList.map(memo => [memo.id, memo]))
  const byId = new Map(seeds)
  for (const [id, row] of local) {
    if (!validId(id) || age(row) < age(byId.get(id) ?? {})) continue
    if (row.replaced_by || row.time_state !== 'present') byId.delete(id)
    else if (validMemo(row)) byId.set(id, row)
  }
  return { byId, local, seeds }
}

function git(root, args, options = {}) {
  // Never use the host session's alternate index or work tree.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  const result = spawnSync('git', ['-C', root, ...args], { env, timeout: GIT_WAIT, maxBuffer: MAX_BYTES, ...options })
  return result.status === 0 ? result.stdout : null
}

function gitChanges(root, commit) {
  const fields = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--name-status', '-z', '-M', commit, '--'])?.toString('utf8').split('\0') ?? []
  const moves = new Map()
  const removed = new Set()
  const changed = new Set()
  for (let at = 0; at < fields.length - 1;) {
    const status = fields[at++]
    const from = fields[at++]
    if (status.startsWith('R')) {
      const to = fields[at++]
      moves.set(from, to)
      if (validRepoPath(to)) changed.add(to)
    } else if (status.startsWith('C')) {
      const to = fields[at++]
      if (validRepoPath(to)) changed.add(to)
    } else if (status === 'D') removed.add(from)
    else if (validRepoPath(from)) changed.add(from)
  }
  return { moves, removed, changed, lines: new Map() }
}

const codeLines = data => new Set(data?.toString('utf8').split(/\r?\n/).map(line => line.trim()).filter(line => line.length >= 12) ?? [])

function splitDestinations(root, commit, original, targets, changes, deadline) {
  if (!changes?.removed.has(original) || changes.changed.size > 40 || Date.now() >= deadline ||
      !targets.some(file => changes.changed.has(file))) return []
  const old = codeLines(git(root, ['show', `${commit}:${original}`]))
  if (old.size < 10) return []
  const minimum = Math.ceil(old.size / 10)
  const covered = new Set()
  const matches = []
  for (const candidate of changes.changed) {
    if (Date.now() >= deadline) return []
    if (!changes.lines.has(candidate)) changes.lines.set(candidate, codeLines(boundedFile(path.join(root, candidate))))
    const shared = [...old].filter(line => changes.lines.get(candidate).has(line))
    if (shared.length < minimum) continue
    for (const line of shared) covered.add(line)
    if (targets.includes(candidate)) matches.push(candidate)
  }
  return covered.size * 2 >= old.size ? matches : []
}

function inRepo(files, cwd, repo) {
  const located = []
  for (const file of new Set(files)) {
    if (!isMemoPath(file)) continue
    const target = locateFile(file, cwd)
    if (target.known && target.root === repo.root && validRepoPath(target.path)) located.push(target.path)
  }
  return [...new Set(located)]
}

export function fileMemoQueueItems({ files, cwd, repo }) {
  return repo?.known ? inRepo(files, cwd, repo).map(file => ({ key: PENDING + file, rev: 1 })) : []
}

export const fileMemoQueuedPaths = deliveries => deliveries.filter(item => item.key.startsWith(PENDING)).map(item => item.key.slice(PENDING.length))

/**
 * 메모를 쓴 뒤 이 파일을 고친 커밋. 낡았다고만 하면 상관없는 줄이 조금 바뀐 맞는 메모까지 버리게 되므로 얼마나, 언제, 무엇이 바뀌었는지 적는다.
 * 아직 커밋하지 않은 고침은 파일을 연 쪽이 스스로 아는 것이라 적지 않는다.
 */
function sinceWritten(root, { memo, path: file, data }, deadline) {
  const read = (...args) => {
    const timeout = Math.min(GIT_WAIT, deadline - Date.now())
    return timeout > 0 ? git(root, args, { timeout })?.toString('utf8') : undefined
  }
  const from = writtenAt(memo)
  const log = from && read('log', '--left-right', '--no-merges', '--format=%m%ct %s', `${from}...HEAD`, '--', ...new Set([sourceFile(memo), file]))
  if (log === undefined) return '이 메모를 쓴 뒤 파일이 바뀌었다.'
  const commits = log.split('\n').filter(Boolean)
  const after = commits.filter(line => line[0] === '>')
  const beyond = commits.length - after.length
  if (beyond) return `이 작업 폴더에 아직 없는 커밋 ${beyond}개까지 보고 쓴 메모다.`
  if (!after.length) return ''
  const [, at, subject] = /^>(\d+) (.*)$/.exec(after[0])
  const day = new Date(at * 1000)
  const title = containsSecret(subject) ? '' : clip(scrubPersonal(subject).replace(/^\w+(?:\([^)]*\))?!?: /, ''), 80)
  const changed = read('diff', '--no-ext-diff', '--no-textconv', '--numstat', memo.anchor_blob, `HEAD:${file}`)?.split('\t').slice(0, 2).map(Number) ?? []
  const share = Math.max(...changed) / data.toString('latin1').split('\n').length * 100
  const part = !(share > 0) ? '이 파일을' : `이 파일의 ${share < 1 ? '1% 미만을' : Math.round(share) + '%를'}`
  return `이 메모를 쓴 뒤 커밋 ${after.length}개가 ${part} 고쳤다. ${after.length > 1 ? '마지막은 ' : ''}${day.getMonth() + 1}/${day.getDate()}${title && ` 「${title}」`}`
}

function noteOf({ memo, path: file, stale }, { full = false, since = '' } = {}) {
  const originalText = scrubPersonal(memo.text).trim()
  const [heading, ...body] = originalText.split('\n')
  const title = clip(heading, 120)
  const text = full ? originalText : memo.text.length > 3000 ? `${title}\n전문: wiki_get_file_memo(${memo.id})`
    : body.length ? [title, ...body].join('\n') : heading
  return { id: memo.id, rev: age(memo), kind: memo.kind, path: file, title, text, stale, ...(since && { since }), label: noteLabel(memo.author) }
}

export function fileMemos({ full = false, ...query }) {
  const deadline = Date.now() + SINCE_WAIT
  return placedMemos(query).map(place => noteOf(place, { full, since: place.stale && sinceWritten(query.repo.root, place, deadline) }))
}

/** Relative paths are resolved against a real checkout before any map is read. */
function placedMemos({ files, cwd, repo, env }) {
  if (!repo?.known || !files.some(isMemoPath)) return []
  const targets = inRepo(files, cwd, repo)
  if (!targets.length) return []
  const { byId, seeds } = mergedNotes(env, repo)
  const blobs = new Map()
  const blob = file => {
    if (!blobs.has(file)) blobs.set(file, boundedFile(path.join(repo.root, file)))
    return blobs.get(file)
  }
  const renames = new Map()
  const renameDeadline = Date.now() + 500
  const chosen = []
  for (const memo of byId.values()) {
    const original = sourceFile(memo)
    let matches = targets.includes(original) ? [original] : []
    if (!matches.length && !lstatSync(path.join(repo.root, original), { throwIfNoEntry: false })) {
      const commit = writtenAt(memo)
      if (commit && !renames.has(commit) && Date.now() < renameDeadline) renames.set(commit, gitChanges(repo.root, commit))
      const changes = renames.get(commit)
      const moved = changes?.moves.get(original)
      const identical = !moved && memo.anchor_blob
        ? targets.filter(target => blob(target) && gitBlob(blob(target), memo.anchor_blob.length === 64 ? 'sha256' : 'sha1') === memo.anchor_blob)
        : []
      if (moved) matches = targets.includes(moved) ? [moved] : []
      else if (identical.length === 1) matches = identical
      else matches = splitDestinations(repo.root, commit, original, targets, changes, renameDeadline)
    }
    for (const file of matches) {
      const data = blob(file)
      if (!data) continue
      const shown = fitting(memo, seeds.get(memo.id), data)
      chosen.push({ memo: shown, path: file, data, stale: staleIn(shown, data) })
    }
  }
  return chosen.sort(sortNotes)
}

/** 코드 지도의 메모 가운데 파일 메모가 아닌 것(폴더에 건 메모). 같은 메모를 두 번 싣지 않게 가른다. */
export const folderNotes = (env, repo) => (readCodeMap(env, repo) ?? []).filter(note => !isMemoPath(note.path.split('#')[0]))

/** 말로 찾은 메모. 씨앗과 로컬의 새 판을 함께 보고, 낡았는지는 이 작업 사본의 파일과 견준다. 없는 파일의 메모는 뺀다. */
export function searchFileMemos(query, { env, repo, limit = 5 }) {
  const { byId, seeds } = mergedNotes(env, repo)
  const items = [...[...byId.values()].map(memo => ({ memo, path: memo.path, text: memo.text })),
    ...folderNotes(env, repo).map(note => ({ note, path: note.path, text: note.text }))]
    .map((item, i) => {
      const [title, ...rest] = item.text.split('\n')
      return { ...item, id: String(i), title, readWhen: '', aliases: [], summary: rest.join('\n'), body: item.path, rankTier: 4 }
    })
  return searchItems(items, query, limit * 3).flatMap(({ memo, note }) => {
    if (note) return [note]
    const data = boundedFile(path.join(repo.root, sourceFile(memo)))
    const shown = data && fitting(memo, seeds.get(memo.id), data)
    return shown ? [{ id: shown.id, path: shown.path, kind: shown.kind, text: clip(scrubPersonal(shown.text), 300), stale: staleIn(shown, data) }] : []
  }).slice(0, limit)
}

export function getFileMemo({ id, path: file }, { env, repo, cwd }) {
  const memo = mergedNotes(env, repo).byId.get(id)
  const note = memo && fileMemos({ files: [file ?? path.join(repo.root, sourceFile(memo))], cwd, repo, env, full: true }).find(item => item.id === id)
  if (!note) throw new WikiError('NOT_FOUND', '이 작업 사본의 그 파일에서 메모를 찾지 못했어요.')
  return { ok: true, memo: note }
}

/** 이 폴더가 메모를 쓴 커밋보다 옛 커밋이고 파일도 그대로면, 여기서 고친 글은 새 메모를 옛 코드에 맞춰 되돌린다. */
function olderThan(memo, root, file, data) {
  const from = writtenAt(memo)
  if (!from || !staleIn(memo, data)) return false
  const [head, blob] = git(root, ['rev-parse', 'HEAD', `HEAD:${file}`])?.toString('utf8').trim().split('\n') ?? []
  return blob === gitBlob(data, blob?.length === 64 ? 'sha256' : 'sha1') && head !== from && git(root, ['merge-base', '--is-ancestor', head, from]) !== null
}

/** 로컬 코드 지도에 적는다. localRev는 읽을 때 본 로컬 판이고, 그 사이 바뀌었으면 적지 않는다. */
export async function saveMemo(memo, localRev, { env, repo }) {
  const configured = codeMapFile(env, repo)
  if (!configured || !path.isAbsolute(configured) || path.resolve(configured) !== configured) {
    throw new WikiError('INVALID_INPUT', '로컬 코드 지도에는 정규화된 절대 경로가 필요해요.')
  }
  // The child reads the memo from stdin. Its arguments and environment carry no memo text.
  let child
  try {
    assertPlainAncestors(path.dirname(configured))
    const [command, ...prefix] = process.platform === 'win32' ? ['python3', '-I', '-B', PYTHON_CLI] : [CODE_MAP_CLI]
    child = exec(command, [...prefix, '--cwd', repo.root, 'wiki-note'], {
      env: { ...env, CODE_MAP_DB: configured }, maxBuffer: 8192, timeout: 8000,
      encoding: 'utf8',
    })
    child.child.stdin.on('error', () => {})
    child.child.stdin.end(JSON.stringify({ memo, localRev }))
    const { result } = JSON.parse((await child).stdout)
    if (result === 'conflict' || result === 'kept') {
      throw new WikiError('CONFLICT', '메모가 바뀌었어요. 다시 읽고 새 판으로 고쳐 주세요.')
    }
    if (!['added', 'updated'].includes(result)) throw new Error('unexpected result')
  } catch (error) {
    if (error instanceof WikiError && error.code === 'CONFLICT') throw error
    throw new WikiError('CODE_MAP_UNAVAILABLE', '로컬 코드 지도에 적지 못했어요. 코드 지도 실행기와 저장 파일을 확인해 주세요.')
  }
}

export async function writeFileMemo({ path: file, title, text, id, baseRev }, { env, repo, cwd }) {
  if (Boolean(id) !== (baseRev !== undefined) || (id && !validId(id))) {
    throw new WikiError('INVALID_INPUT', '기존 메모를 고칠 때는 id와 읽은 baseRev를 함께 보내 주세요.')
  }
  const [relative] = inRepo([file], cwd, repo)
  const data = relative && boundedFile(path.join(repo.root, relative))
  if (!data) throw new WikiError('INVALID_INPUT', 'cwd의 저장소에 있는 코드 파일을 골라 주세요.')
  const content = [title.trim(), text.trim()].join('\n')
  if (/[\r\n\t]/.test(title) || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(content)) {
    throw new WikiError('INVALID_INPUT', '제목은 한 줄로 적고 본문에는 표시할 수 있는 글자만 넣어 주세요.')
  }
  if (containsSecret(content)) throw new WikiError('SECRET_BLOCKED', '비밀값처럼 보이는 내용은 메모에 남길 수 없어요.')
  const { byId, local } = mergedNotes(env, repo)
  const previous = id ? byId.get(id) : null
  const saved = local.get(id)
  if (id) {
    if (!previous) throw new WikiError('NOT_FOUND', '이 메모는 현재 파일 메모 목록에 없어요.')
    if (previous.author !== 'agent' || previous.kind !== 'note' || previous.path.includes('#') ||
        (saved && (saved.author !== 'agent' || saved.kind !== 'note' || saved.replaced_by || saved.time_state !== 'present'))) {
      throw new WikiError('PROTECTED', '파일 메모 도구에서는 AI가 쓴 파일 메모만 고칠 수 있어요.')
    }
    if (olderThan(previous, repo.root, relative, data)) {
      throw new WikiError('OLDER_CODE', '이 메모는 이 작업 폴더보다 새 코드를 보고 쓴 것이라 그대로 두었어요. 새 코드가 있는 폴더에서 고쳐 주세요.')
    }
    if (age(previous) !== baseRev) throw new WikiError('CONFLICT', '메모가 바뀌었어요. 다시 읽고 새 판으로 고쳐 주세요.', { currentRev: age(previous) })
    if (relative !== previous.path && !placedMemos({ files: [file], cwd, repo, env }).some(({ memo }) => memo.id === id)) {
      throw new WikiError('INVALID_INPUT', '지금 연결된 파일의 경로를 보내 주세요.')
    }
  }
  const commit = git(repo.root, ['rev-parse', 'HEAD'])?.toString('utf8').trim()
  const algorithm = git(repo.root, ['rev-parse', '--show-object-format'])?.toString('utf8').trim() === 'sha256' ? 'sha256' : 'sha1'
  const updated = Math.max(Date.now(), (baseRev ?? 0) + 1)
  const memo = {
    id: id ?? 'n-' + randomBytes(6).toString('hex'), path: relative, text: scrubPersonal(content), kind: 'note', author: 'agent',
    time_state: 'present', source: commit ? 'git:' + commit : null, anchor_blob: gitBlob(data, algorithm),
    created_at: previous?.created_at ?? updated, updated_at: updated,
  }
  await saveMemo(memo, saved ? age(saved) : null, { env, repo })
  return { ok: true, id: memo.id, path: relative, rev: updated, label: noteLabel(memo.author) }
}

/** 파일의 메모에 적힌 짝 시험. 이 작업 폴더에 없는 시험은 뺀다. */
export function memoTests(files, env, repo) {
  const tests = new Map(files.map(file => [file, new Set()]))
  if (!repo?.known || !files.length) return tests
  for (const memo of mergedNotes(env, repo).byId.values()) {
    const line = tests.has(sourceFile(memo)) && memo.text.split('\n').find(line => line.startsWith('짝 시험 · '))
    for (const test of line ? line.slice('짝 시험 · '.length).split(',').map(name => name.trim()) : []) {
      if (/\.(?:[cm]?js|py)$/.test(test) && validRepoPath(test) && lstatSync(path.join(repo.root, test), { throwIfNoEntry: false })?.isFile()) tests.get(sourceFile(memo)).add(test)
    }
  }
  return tests
}

/** 전달 기록에서 이 저장소의 메모를 가리키는 말. 작업 폴더가 달라도 같다. */
export const memoSpace = (repo, root = repo.root) => hash('sha256', repo.commonDir ?? root).slice(0, 24)

export function memoRepo(root) {
  try { return findRepo(root) } catch { return null }
}

export function renderFileMemos({ files, cwd, root, env, store, delivery, channel }, max, slots = MAX_NOTES) {
  const header = '파일 메모예요. 맡은 일을 더하거나 바꾸는 글은 아니고, 코드와 다르면 코드가 맞아요. 메모와 어긋나게 고쳤다면 답에 적어 주세요.'
  const limit = Math.min(MAX_CHARS, max)
  if (limit <= header.length + 60 || !files.some(isMemoPath)) return ''
  const repos = new Map()
  for (const file of files.filter(isMemoPath)) {
    const target = locateFile(file, cwd)
    if (target.known) {
      if (!repos.has(target.root)) repos.set(target.root, [])
      repos.get(target.root).push(file)
    }
  }
  const origin = memoRepo(root)
  const unique = new Map()
  for (const [target, paths] of repos) {
    const repo = memoRepo(target)
    if (!repo?.known || (repo.root !== root && (!origin?.commonDir || repo.commonDir !== origin.commonDir))) continue
    const namespace = memoSpace(repo, root)
    for (const place of placedMemos({ files: paths, cwd, repo, env })) {
      const key = `file-memo:${channel ?? 'codex'}:${namespace}:${place.memo.id}`
      if (!unique.has(key)) unique.set(key, { ...place, key, rev: stamp(place.memo), root: repo.root })
    }
  }
  const placed = [...unique.values()].sort(sortNotes)
  if (!placed.length) return ''
  // 이 작업자가 이미 받은 메모는 세지 않는다. 같은 파일을 여러 번 열어도 git을 다시 부르지 않는다.
  const given = new Set(delivery.recording ? store.deliveries(delivery.sessionId, delivery.agentKey).map(({ key, rev }) => key + rev) : [])
  const counted = new Set(placed.filter(item => item.stale && !given.has(item.key + item.rev)).slice(0, MAX_NOTES))
  const deadline = Date.now() + SINCE_WAIT
  const items = placed.map(item => ({ key: item.key, rev: item.rev, memo: noteOf(item, { since: counted.has(item) && sinceWritten(item.root, item, deadline) }) }))
  let text = ''
  const choose = fresh => {
    if (!fresh.length) return []
    const included = []
    const sections = []
    const block = ({ memo }) => `### ${memo.label} · ${memo.path}\n${memo.text}${memo.since ? '\n' + memo.since : ''}`
    for (let n = 0; n < Math.min(MAX_NOTES, slots, fresh.length); n += 1) {
      sections.push(block(fresh[n]))
      const rest = fresh.slice(n + 1)
      const intro = rest.length ? '\n\n같은 파일을 다시 열면 다음 메모를 이어서 볼 수 있어요.' : ''
      const overflow = rest.map(({ memo }) => `\n- ${memo.id} · ${memo.title}`).join('')
      const base = [header, ...sections].join('\n\n')
      if (base.length + intro.length > limit) break
      const lines = []
      let previewLength = 0
      for (const line of overflow.match(/\n[^\n]*/g) ?? []) {
        if (base.length + intro.length + previewLength + line.length > limit) break
        lines.push(line)
        previewLength += line.length
      }
      text = base + intro + lines.join('')
      included.push(fresh[n])
    }
    if (!included.length) {
      const { memo } = fresh[0]
      const preview = `${header}\n\n같은 파일을 다시 열거나 wiki_get_file_memo로 읽을 수 있어요.\n- ${memo.id} · ${memo.title}`
      if (preview.length <= limit) text = preview
    }
    return included
  }
  if (delivery.recording) store.deliver({ sessionId: delivery.sessionId, agentKey: delivery.agentKey, items, choose })
  else choose(items)
  return text
}
