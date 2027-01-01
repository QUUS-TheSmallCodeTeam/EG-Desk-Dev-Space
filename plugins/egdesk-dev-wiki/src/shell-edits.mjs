// 셸 명령(sed, 파이썬, node)이 고친 저장소 파일을 안다. 명령이 무엇을 하는지는 풀어 읽지 않고, 명령에 이름이 적힌 파일의
// 내용을 돌기 직전과 직후에 견준다. 그래서 읽기만 한 명령, 다른 대화가 고친 파일, git이 합치거나 가지를 바꾸며 쓴 파일은 고침으로 세지 않는다.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { locateFile } from './readers.mjs'
import { containsSecret } from './sanitizer.mjs'
import { storagePaths } from './schema.mjs'
import { shellCommands } from './team-shell.mjs'
import { scriptTexts, testRequest } from './test-outcome.mjs'

const MAX_FILES = 60, MAX_BYTES = 8 * 1024 * 1024
// 뒤 훅이 오지 않은 명령의 지문은 이만큼만 믿는다. 더 지나면 다른 대화가 고친 것과 가를 수 없다.
const TRUSTED = 15 * 60_000
const READS = new Set(('cat head tail less more grep egrep fgrep rg ag awk wc ls stat file diff cmp sort uniq cut tr jq echo printf pwd date sleep true false test [ [[ : which type ' +
  'source . unset alias ps pgrep kill pkill lsof du df tree basename dirname realpath readlink md5 shasum sha1sum sha256sum wait read curl open gh id uname').split(' '))
const GIT_READS = /^(?:status|log|diff|show|add|commit|push|fetch|branch|tag|rev-parse|rev-list|merge-base|merge-tree|ls-files|ls-tree|cat-file|blame|grep|config|remote|describe|reflog|worktree|archive|check-ignore|diff-tree|show-ref|for-each-ref)$/
const GIT_TREE = /^(?:merge|checkout|switch|reset|rebase|pull|cherry-pick|revert|stash|restore|am|clean|bisect|read-tree)$/
const CODE = /\.(?:[cm]?[jt]sx?|css|scss|x?html|jsonl?|py|rs|toml|ya?ml|sh|zsh|sql|ftl|properties|swift|go|c|h|cc|cpp|m|mm|java|kt|rb|php|vue|svelte|svg)$/i
const SCRIPT = /\.(?:py|[cm]?js|sh|bash|zsh|pl|rb|patch|diff)$/i
const WORD = /[\p{L}\p{N}_@%+~./-]+/gu, QUOTED = /'([^'\n]{1,300})'|"([^"\n]{1,300})"/g

const digest = value => createHash('sha256').update(value).digest('hex')
const kindOf = file => { try { const stat = fs.statSync(file); return stat.isFile() ? 'file' : stat.isDirectory() ? 'folder' : '' } catch { return '' } }

/** 글에 적힌 코드 파일의 이름과 폴더의 이름. 문서는 시험과 맞물리지 않아 뺀다. */
function named(text) {
  const files = new Set(), folders = new Set()
  const add = word => { if (CODE.test(word)) files.add(word); else if (word.length > 1 && word.includes('/')) folders.add(word) }
  for (const [word] of text.matchAll(WORD)) add(word)
  for (const [, single, double] of text.matchAll(QUOTED)) if ((single ?? double).includes(' ')) add(single ?? double)
  return { files, folders }
}

const gitVerb = args => args.find((arg, at) => !arg.startsWith('-') && !/^(?:-[Cc]|--git-dir|--work-tree)$/.test(args[at - 1] ?? ''))
function readsOnly([program, ...args]) {
  const name = program.split('/').at(-1)
  if (READS.has(name)) return true
  if (name === 'git') return GIT_READS.test(gitVerb(args) ?? 'status')
  if (name === 'sed') return !args.some(arg => /^-[a-zA-Z]*i|^--in-place/.test(arg))
  return name === 'find' && !args.some(arg => /^-(?:exec|execdir|ok|delete)$/.test(arg))
}

/** 이 명령이 쓸 수도 있는 저장소의 파일. covered는 그 파일을 쓴 뒤에 이 명령이 시험까지 돌리는지다. */
function targets(command, { cwd, root, home }) {
  const parts = shellCommands(command, { dir: cwd, home }), textOf = scriptTexts(parts)
  const tested = parts.map(only => testRequest(command, only.dir, root, home, { parts, only }).requested)
  const found = new Map(), kinds = new Map(), scripts = new Set()
  const kind = file => kinds.get(file) ?? (kinds.set(file, kindOf(file)), kinds.get(file))
  let git = false
  parts.forEach(({ words, dir, input = '', outs = [] }, at) => {
    if (words[0].split('/').at(-1) === 'git' && GIT_TREE.test(gitVerb(words.slice(1)) ?? '')) git = true
    const reads = tested[at] || readsOnly(words)
    if (reads && !outs.length) return
    const text = [...outs, ...(reads ? [] : [...words, input])]
    const script = !reads && words.filter(word => SCRIPT.test(word)).map(word => path.resolve(dir ?? cwd, word)).find(file => textOf(file) !== null)
    if (script && !scripts.has(script)) text.push(textOf(script))
    if (script) scripts.add(script)
    const { files, folders } = named(text.join('\n'))
    for (const word of [...outs, ...(reads ? [] : words)]) if (word.includes(' ') && !word.includes('\n') && CODE.test(word)) files.add(word)
    const near = [...new Set([dir ?? cwd, cwd, root])]
    const bases = [...new Set([...near, ...[...folders].flatMap(folder => near.map(base => path.resolve(base, folder))).filter(folder => folder.startsWith(root + path.sep) && kind(folder) === 'folder').slice(0, 8)])]
    for (const name of files) {
      if (found.size >= MAX_FILES) break
      const places = [...(path.isAbsolute(name) ? [name] : []), ...bases.map(base => path.join(base, name))].filter(file => file.startsWith(root + path.sep))
      const there = places.filter(file => kind(file) === 'file')
      // 아직 없는 이름은 이 명령이 만들 수도 있다.
      for (const file of there.length ? there : places.filter(file => kind(path.dirname(file)) === 'folder').slice(0, 1)) found.set(path.relative(root, file), at)
    }
  })
  return { git, files: [...found].filter(([file]) => !file.split(path.sep).includes('.git') && !containsSecret(file)).map(([file, at]) => ({ file, covered: tested.some((test, i) => test && i > at) })) }
}

function marks(root, files) {
  let left = MAX_BYTES
  return files.map(file => {
    try {
      const target = path.join(root, file), { size, mtimeMs } = fs.statSync(target)
      if (size > left) return `${size}:${mtimeMs}`
      left -= size
      return createHash('sha1').update(fs.readFileSync(target)).digest('base64')
    } catch { return '' }
  })
}

const folder = env => path.join(path.dirname(storagePaths(env).indexPath), 'shell-edits')
// 나란히 도는 명령이 서로의 지문을 덮지 않게 명령마다 따로 적는다.
const owner = ({ session_id: session, agent_id: agent }) => digest(JSON.stringify([session, agent ?? ''])).slice(0, 32) + '-'
const place = (payload, command) => owner(payload) + digest(command).slice(0, 32) + '.json'

/** 명령이 돌기 직전. 이름이 적힌 파일의 지문과, 이 명령이 돌리는 시험을 적어 둔다. */
export function watchShell(command, { env, payload, cwd, root }) {
  if (!payload.session_id || typeof command !== 'string' || !path.isAbsolute(cwd ?? '')) return
  const { git, files } = targets(command, { cwd, root, home: env.HOME })
  if (!files.length) return
  const { requested, files: tests, open } = testRequest(command, cwd, root, env.HOME)
  const before = marks(root, files.map(({ file }) => file))
  fs.mkdirSync(folder(env), { recursive: true, mode: 0o700 })
  for (const name of fs.readdirSync(folder(env)).slice(0, 200)) {
    const old = path.join(folder(env), name)
    if (Date.now() - (fs.statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 86_400_000) fs.rmSync(old, { force: true })
  }
  fs.writeFileSync(path.join(folder(env), place(payload, command)), JSON.stringify({ at: Date.now(), root, git, tests: requested ? { files: tests, open } : null,
    files: files.map(({ file, covered }, at) => [file, before[at], covered]) }), { mode: 0o600 })
}

/** git이 작업 폴더를 바꾼 명령에서는, git이 적어 둔 것과 다르게 남은 파일만 사람이나 AI가 고친 것이다. */
function apartFromGit(root, files) {
  const { status, stdout } = spawnSync('git', ['-C', root, 'status', '--porcelain=v1', '-z', '--no-renames', '--', ...files], { encoding: 'utf8', timeout: 1500 })
  if (status !== 0) return []
  const own = new Set(stdout.split('\0').filter(line => /^(?:[ MARC][MD]|\?\?) /.test(line)).map(line => line.slice(3)))
  return files.filter(file => own.has(file))
}

/** when은 그 명령의 뒤 훅이 온 때(after), 다음 명령의 앞(next), 답을 끝낼 때(end)다. */
function settled(file, when) {
  let saved
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
  if (when !== 'next') fs.rmSync(file, { force: true })
  const { root, tests, git } = saved
  if (Date.now() - saved.at > TRUSTED || (saved.seen && when !== 'after')) return null
  const now = marks(root, saved.files.map(([name]) => name))
  if (when === 'next') fs.writeFileSync(file, JSON.stringify({ ...saved, seen: true, files: saved.files.map(([name, , covered], at) => [name, now[at], covered]) }), { mode: 0o600 })
  const changed = saved.files.filter(([name, mark], at) => now[at] !== mark && locateFile(name, root).root === root)
  const own = git && changed.length ? new Set(apartFromGit(root, changed.map(([name]) => name))) : null
  const kept = changed.filter(([name]) => !own || own.has(name))
  const pick = covered => kept.filter(row => row[2] === covered).map(([name]) => name)
  return kept.length ? { root, tests, before: pick(true), after: pick(false) } : null
}

/** 명령이 돈 직후. 이 명령이 고친 파일을 준다. */
export const editsOf = (command, { env, payload }) => settled(path.join(folder(env), place(payload, command)), 'after')

/**
 * 뒤 훅이 아직 오지 않은 명령들이 고친 파일. 실패한 명령일 수도, 나란히 도는 명령일 수도 있다.
 * 다음 명령 앞에서는 한 번만 미리 셈하고, 그 명령의 뒤 훅이 오면 나머지를 셈한다.
 */
export function editsLeft({ env, payload, end }) {
  let names
  try { names = fs.readdirSync(folder(env)) } catch { return [] }
  return names.filter(name => name.startsWith(owner(payload))).map(name => settled(path.join(folder(env), name), end ? 'end' : 'next')).filter(Boolean)
}
