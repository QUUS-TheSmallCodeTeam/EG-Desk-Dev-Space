// 훅이 대화마다 적어 두는 작은 파일. 엔진의 대화 번호는 지문으로만 남긴다.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { privateTeamDirectory, teamDirectory } from './team-connection.mjs'

const STALE = 10 * 60_000
const KEEP = 14 * 86_400_000
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32)
/** 공동 판 폴더를 지켜보는 쪽이 이 파일들 때문에 깨지 않게 한 칸 안에 둔다. */
export const talkFile = (dir, kind, native) => path.join(dir, 'hooks', kind + '-' + digest(native))

export function talkFolder(dir) {
  const folder = path.join(privateTeamDirectory(dir, true), 'hooks')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  return folder
}

/** 오래 쉰 대화의 파일을 치운다. 다시 열리면 새로 적힌다. */
export function sweepTalkFiles(env) {
  const folder = path.join(teamDirectory(env), 'hooks')
  if (!fs.existsSync(folder)) return
  for (const name of fs.readdirSync(folder)) {
    const file = path.join(folder, name)
    if (fs.lstatSync(file).mtimeMs < Date.now() - KEEP) fs.rmSync(file, { force: true })
  }
}

/** 다음 모델 호출에서 전할 말을 둔다. 한 번에 여러 도구가 돌 수 있어 한 줄씩 이어 적는다. */
export function appendNote(env, native, text) {
  if (!text) return
  const dir = teamDirectory(env)
  talkFolder(dir)
  fs.appendFileSync(talkFile(dir, 'later', native), JSON.stringify({ at: Date.now(), text }) + '\n', { mode: 0o600 })
}

export function takeNotes(env, native) {
  const file = talkFile(teamDirectory(env), 'later', native)
  const taken = file + '.' + randomUUID()
  try { fs.renameSync(file, taken) } catch { return [] }
  try {
    const rows = fs.readFileSync(taken, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    return [...new Set(rows.filter(row => row.at > Date.now() - STALE).map(row => row.text))]
  } catch { return [] }
  finally { fs.rmSync(taken, { force: true }) }
}
