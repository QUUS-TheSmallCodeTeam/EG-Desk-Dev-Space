import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { assertPlainAncestors, storagePaths, WikiError } from './schema.mjs'
import { containsSecret } from './sanitizer.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const key = 'EGDESK_DEV_WIKI_TEAM_'
export const validTeamId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(value) && !containsSecret(value)
export const teamPort = url => {
  const port = typeof url === 'string' && Number(/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/u.exec(url)?.[1])
  return port > 0 && port <= 65535 ? port : null
}
// T3가 맡긴 대화의 주소에는 원래 요청의 번호가 %로 부호화되어 길게 들어간다.
export const t3Thread = ({ T3CODE_THREAD_ID: id }) => typeof id === 'string' && /^[A-Za-z0-9_.:%-]{1,1024}$/.test(id) && !containsSecret(id) ? id : null
export const teamHooksOn = env => env[key + 'MODE'] !== 'off' && env[key + 'HOOKS'] !== 'off' &&
  env.EGDESK_DEV_WIKI_READONLY !== 'on' && (!!env[key + 'URL'] || !!t3Thread(env))
export const teamCommandsOn = env => teamHooksOn(env) && env[key + 'COMMANDS'] !== 'off' &&
  (env[key + 'COMMANDS'] === 'on' || !!t3Thread(env))
export const teamDirectory = env => env[key + 'HOME'] ?? path.join(storagePaths(env).dataDir, 'dev-wiki-team')

export function privateTeamDirectory(dir, create = false) {
  if (!path.isAbsolute(dir)) throw new Error('공동 판 폴더는 절대 경로여야 해요')
  assertPlainAncestors(dir)
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  assertPlainAncestors(dir)
  const info = fs.lstatSync(dir)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('공동 판 폴더는 소유자 전용이어야 해요')
  return dir
}

export function readPrivateTeamFile(file, maxBytes) {
  // A key to import may already be in a normal directory such as Downloads.
  assertPlainAncestors(path.dirname(file))
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const info = fs.fstatSync(fd)
    // No name left means a newer file replaced this one after it was opened.
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink > 1 || (info.mode & 0o077) || info.size > maxBytes) {
      throw new Error('공동 판 파일은 소유자 전용이어야 해요')
    }
    return fs.readFileSync(fd)
  } finally { fs.closeSync(fd) }
}

const connectionPath = dir => path.join(dir, 'connection.json')

export const teamSessionForThread = thread => 'talk:' + hash(thread).slice(0, 32)

const named = env => ['URL', 'DEVICE', 'FILE', 'SESSION'].some(name => env[key + name] !== undefined)

/** 다른 컴퓨터의 공동 판에 연결해 두었으면 그 연결. 연결한 적이 없으면 undefined, 읽을 수 없으면 null이다. */
function savedConnection(env, dir) {
  if (named(env)) return { url: env[key + 'URL'], device: env[key + 'DEVICE'], file: env[key + 'FILE'] }
  try {
    privateTeamDirectory(dir)
    return JSON.parse(readPrivateTeamFile(connectionPath(dir), 4096).toString())
  } catch (error) { return error.code === 'ENOENT' ? undefined : null }
}
const remote = (dir, session, { url, device, file }) => teamPort(url) && validTeamId(device) && typeof file === 'string' && path.isAbsolute(file)
  ? { dir, url, device, file, session } : null

export function teamSettings(env, { worker } = {}) {
  if (env[key + 'MODE'] === 'off') return null
  const thread = t3Thread(env)
  if (!thread && !named(env)) return null
  const dir = teamDirectory(env)
  const connection = savedConnection(env, dir)
  if (connection === null) return null
  const base = thread ? teamSessionForThread(thread) : env[key + 'SESSION']
  if (!validTeamId(base)) return null
  // T3 delegates have their own thread ID. Native workers may share their parent's
  // T3 process and have to carry the hook's worker identity to keep leases apart.
  const session = thread && worker ? 'work:' + hash(JSON.stringify([thread, worker])).slice(0, 32) : base
  return connection ? remote(dir, session, connection) : { dir, device: 'local', session }
}

/**
 * 결정을 나눌 다른 컴퓨터가 있으면 그 연결. 결정은 어느 대화의 것도 아니므로 T3 대화 밖에서도 준다.
 * 다른 컴퓨터의 공동 판에 연결했거나, 공동 판을 맡아 기기 파일을 내준 컴퓨터만 해당한다. 폴더나 파일은 만들지 않는다.
 */
export function linkedTeam(env) {
  if (env[key + 'MODE'] === 'off' || env.EGDESK_DEV_WIKI_READONLY === 'on') return null
  const dir = teamDirectory(env)
  const connection = savedConnection(env, dir)
  if (connection) return remote(dir, 'share', connection)
  try {
    return connection === undefined && fs.readdirSync(dir).some(name => /^device-[0-9a-f]+\.key$/.test(name)) ? { dir, device: 'local', session: 'share' } : null
  } catch { return null }
}

export function saveTeamConnection(dir, { url, device, file }) {
  if (!teamPort(url) || !validTeamId(device)) throw new WikiError('TEAM_INVALID', '공동 판의 루프백 주소와 기기 이름을 확인해 주세요.')
  privateTeamDirectory(dir, true)
  const config = connectionPath(dir)
  const tmp = fs.mkdtempSync(path.join(dir, '.join-'))
  try {
    const staged = path.join(tmp, 'connection.json')
    fs.writeFileSync(staged, JSON.stringify({ url, device, file }), { mode: 0o600, flag: 'wx' })
    fs.renameSync(staged, config)
  } finally { fs.rmdirSync(tmp) }
}
