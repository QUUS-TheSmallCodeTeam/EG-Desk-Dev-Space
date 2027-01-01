// 명령이 실제로 향하는 저장소를 가린다. git이나 gh를 부르지 않고 폴더와 .git의 글만 읽는다.
import fs from 'node:fs'
import path from 'node:path'
import { findRepo } from './readers.mjs'
import { folderAt, HOLE } from './team-shell.mjs'

const read = file => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
const isFolder = dir => { try { return fs.statSync(dir).isDirectory() } catch { return false } }
const real = file => { try { return fs.realpathSync.native(file) } catch { return file } }

/** 원격 주소에서 견줄 자리(호스트/주인/이름)만 남긴다. 주소에 섞인 계정과 열쇠는 버린다. 폴더 경로면 null. */
function address(value) {
  const found = /^(?!file:)[a-z+]+:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/+(.+)$/iu.exec(value) ?? /^(?:[^@/:]+@)?([^@/:.][^@/:]*):(?!\/\/)\/*(.+)$/u.exec(value)
  return found && (found[1] + '/' + found[2]).toLowerCase().replace(/(?:\.git)?\/*$/u, '')
}

function remotes(commonDir) {
  const found = new Map()
  let name = null
  for (const line of read(path.join(commonDir, 'config')).split('\n')) {
    const section = /^\s*\[(.+?)\]\s*$/u.exec(line)
    if (section) name = /^remote "(.+)"$/u.exec(section[1])?.[1] ?? null
    const url = name && /^\s*(?:push)?url\s*=\s*(.+?)\s*$/iu.exec(line)?.[1]
    if (url) found.set(name, [...found.get(name) ?? [], url])
  }
  return found
}

/**
 * 명령이 이지데스크 저장소(와 그 사본, worktree)로 향하면 그 자리, 아니면 null.
 * 변수나 명령 치환이라 어느 폴더인지 알 수 없거나 아직 없는 폴더이면 명령을 돌린 폴더로 본다.
 */
export function commandRepo({ dir, gitDir, remote, repo }, cwd) {
  const asked = gitDir ? folderAt(dir, gitDir) : dir
  const placed = asked !== null && isFolder(asked)
  let found = findRepo(placed ? asked : cwd)
  if (!found?.known) found = null
  if (repo && !repo.includes(HOLE)) { // gh의 --repo나 PR 주소는 폴더보다 앞선다.
    found ??= findRepo(cwd)
    if (!found?.known) return null
    const wanted = address(repo) ?? repo.toLowerCase().replace(/\.git$/u, '')
    const known = [...remotes(found.commonDir).values()].flat().map(address)
    return known.some(url => url && ('/' + url).endsWith('/' + wanted)) ? found : null
  }
  if (found && remote && !remote.includes(HOLE) && /[/:]|^\.+$/u.test(remote)) {
    const known = remotes(found.commonDir)
    if (known.has(remote)) return found
    const wanted = address(remote) ?? real(folderAt(asked, remote) ?? remote)
    return [...known.values()].flat().some(url => (address(url) ?? real(folderAt(found.root, url))) === wanted) ? found : null
  }
  return found
}

/** 이 사본만의 git 폴더. 이어 만든 worktree는 .git이 폴더가 아니라 자리를 적은 글이다. */
export function gitFolder(root) {
  const mark = path.join(root, '.git')
  const linked = /^gitdir: (.+?)\s*$/mu.exec(isFolder(mark) ? '' : read(mark))?.[1]
  return linked ? path.resolve(root, linked) : mark
}

/** 가지의 끝 커밋. 다른 가지를 가리키는 이름(origin/HEAD)이면 그 이름을, 없으면 null을 준다. */
export function refTip(commonDir, ref) {
  const loose = read(path.join(commonDir, ref)).trim()
  if (loose) return loose.replace(/^ref: /u, '')
  return read(path.join(commonDir, 'packed-refs')).split('\n').find(line => line.endsWith(' ' + ref))?.split(' ')[0] ?? null
}

/** 지금 그 폴더가 서 있는 브랜치. 브랜치 위가 아니면 null. */
export const currentBranch = root => /^ref: refs\/heads\/(.+?)\s*$/u.exec(read(path.join(gitFolder(root), 'HEAD')))?.[1] ?? null
