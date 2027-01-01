import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { privateTeamDirectory, validTeamId } from './team-connection.mjs'

export const noticeSource = '[T3 Code: EG-Desk 개발 위키에서 보낸 자동 알림, 사용자 입력 아님.]'

/** 쉬는 대화를 여는 글. name은 주소를 사람이 알아볼 말로 바꾸는 함수이다. */
export function mailboxNotice({ device, session, stop }, name) {
  if (!validTeamId(device) || !validTeamId(session)) throw new Error('알림을 보낸 대화를 확인하지 못했어요')
  return `새 공동 판 알림 1건 (${name({ device, session })}가 보냄). wiki_team의 read로 확인하세요.` +
    (stop ? '\n사람이 새로 말하기 전에는 남은 일을 정리해 주세요. 연속 알림은 한 시간 뒤에 다시 전합니다.' : '')
}

// Both transports honor this lock. Keep the same inode so a late opener can
// never acquire a different lock. The kernel releases it if the owner dies.
export function lockTeamWake(settings, kind = 'message') {
  const id = createHash('sha256').update(JSON.stringify([settings.device, settings.session, kind])).digest('hex').slice(0, 32)
  const file = path.join(privateTeamDirectory(settings.dir, true), 'wake-' + id + '.lock')
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600)
  let locked = false
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('알림 잠금 파일이 올바르지 않아요')
    const [program, args] = process.platform === 'darwin' ? ['/usr/bin/lockf', ['-s', '-t', '0', '3']] : ['flock', ['-n', '-E', '75', '3']]
    const result = spawnSync(program, args, { stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 1500 })
    if (result.status === 75) return null
    if (result.status !== 0) throw new Error('알림 잠금을 확인하지 못했어요')
    locked = true
    return () => fs.closeSync(fd)
  } finally {
    if (!locked) fs.closeSync(fd)
  }
}
