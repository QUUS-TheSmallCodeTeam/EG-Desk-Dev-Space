import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { assertPlainAncestors } from '../schema.mjs'

export const wrapperPath = 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki'
export const commitId = /^[a-f0-9]{40}$/
export const transactionId = /^[a-f0-9-]{36}$/
export const own = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
export const json = value => JSON.stringify(value, null, 2) + '\n'
export const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))

export function absolute(file) {
  if (!file || !path.isAbsolute(file) || path.normalize(file) !== file || /[\r\n\0]/.test(file))
    throw new Error('실제 폴더의 절대 경로를 지정해 주세요.')
  return file
}

export function installHome(env = process.env) {
  return absolute(path.join(fs.realpathSync(absolute(env.HOME || env.USERPROFILE)), '.local/share/egdesk-dev-wiki'))
}

export function privateDir(dir, { create = false } = {}) {
  assertPlainAncestors(dir)
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const info = stat(dir)
  if (!info?.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0)
    throw new Error('이 폴더를 본인만 읽고 쓸 수 있는 실제 폴더로 만들어 주세요.')
  return dir
}

export function fileText(file, limit = 2 * 1024 * 1024) {
  assertPlainAncestors(path.dirname(file))
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.size > limit || info.nlink !== 1) throw new Error('설정 파일의 종류나 크기를 확인해 주세요.')
    return fs.readFileSync(fd, 'utf8')
  } finally { fs.closeSync(fd) }
}

export function readJson(file) {
  try {
    const value = JSON.parse(fileText(file))
    if (!own(value)) throw new Error('JSON 설정에는 객체가 필요해요.')
    return value
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export function atomicFile(file, body, mode = 0o600) {
  const draft = path.join(path.dirname(file), '.egdesk-' + randomUUID())
  try {
    fs.writeFileSync(draft, body, { mode, flag: 'wx' })
    fs.chmodSync(draft, mode)
    fs.renameSync(draft, file)
  } finally { fs.rmSync(draft, { force: true }) }
}

export function atomicLink(file, target) {
  const draft = path.join(path.dirname(file), '.egdesk-' + randomUUID())
  try {
    fs.symlinkSync(target, draft)
    fs.renameSync(draft, file)
  } finally { fs.rmSync(draft, { force: true }) }
}

export function releaseState(base) {
  const current = path.join(base, 'current')
  if (!stat(current)) return null
  const target = fs.readlinkSync(current)
  if (!target.startsWith('activations/') || !transactionId.test(target.slice('activations/'.length)))
    throw new Error('개발 위키의 현재 판을 읽을 수 없어요.')
  const activation = privateDir(path.join(base, target))
  const state = readJson(path.join(activation, 'state.json'))
  if (!commitId.test(state?.commit ?? '') || (state.previous !== null && !commitId.test(state.previous ?? '')) ||
      fs.readlinkSync(path.join(activation, 'release')) !== '../../releases/' + state.commit)
    throw new Error('개발 위키의 현재 판을 읽을 수 없어요.')
  return state
}

export function managedRelease(url) {
  const root = fileURLToPath(url)
  const parts = root.split(path.sep)
  const index = parts.lastIndexOf('releases')
  if (index < 1 || !commitId.test(parts[index + 1] ?? '') ||
      parts.slice(index + 2, index + 4).join('/') !== 'plugins/egdesk-dev-wiki') return null
  return { base: parts.slice(0, index).join(path.sep), commit: parts[index + 1] }
}

/** 대화에 알려 주는 이 플러그인의 명령. 이름이나 저장소 안의 경로만 적으면 켜진 Claude 플러그인의 셸이나 이 플러그인이 든 작업 폴더에서만 찾는다. 고정판은 판이 바뀌어도 남는 자리를 적는다. */
export function ownCommand() {
  const release = managedRelease(import.meta.url)
  return '"' + (release ? path.join(release.base, 'bin/egdesk-dev-wiki') : fileURLToPath(new URL('../../bin/egdesk-dev-wiki', import.meta.url))) + '"'
}
