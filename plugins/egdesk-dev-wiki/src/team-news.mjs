// 일하는 중인 대화에 새로 온 알림의 첫 줄을 붙인다. 도구를 쓸 때마다 불리므로, 판이 바뀌지 않았으면 작은 파일 둘만 보고 끝낸다.
import fs from 'node:fs'
import path from 'node:path'
import { teamDirectory, teamHooksOn, teamSettings } from './team-connection.mjs'
import { hookConversation } from './team-conversation.mjs'
import { talkFile, talkFolder } from './team-later.mjs'
import { signalStamp } from './team-signal.mjs'

const REST = 10_000 // 판이 잠겨 있거나 공동 판을 쓰지 않는 대화면 이만큼 묻지 않는다.
// 다른 기기의 판이 바뀐 것은 이 기기의 파일로 알 수 없어 시각으로만 묻는다. 연결이 끊겼으면 더 드물게 묻는다.
const REMOTE = 20_000
const REMOTE_REST = 120_000

/** 알림만 주고받는 가벼운 길. 위키 색인과 정리 담당을 읽지 않는다. */
export async function mailRequest(settings, request, { signal, timeoutMs = 650 } = {}) {
  if (settings.url) return (await import('./team-transport.mjs')).sendTeamRequest({ ...settings, request, signal, timeoutMs })
  const [{ openTeamDatabase }, { createReleaseCoordination }] = await Promise.all([import('./schema.mjs'), import('./release-coordination.mjs')])
  const db = openTeamDatabase(settings.dir, { timeoutMs })
  try { return createReleaseCoordination(db)(settings, request) } finally { db.close() }
}

const saved = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

export async function workingNews(env, native, { codex = false } = {}) {
  const dir = teamDirectory(env)
  const file = talkFile(dir, 'heard', native)
  const stamp = signalStamp(dir) // 판을 읽기 전에 잰다. 읽는 사이에 온 것은 다음 도구에서 다시 묻게 된다.
  const last = saved(file)
  if (last && (last.resting || last.stamp === stamp) && (last.nextAt === null || Date.now() < last.nextAt)) return ''
  // 아직 아무도 쓰지 않은 공동 판을 여기서 만들지 않는다.
  if (!stamp && !env.EGDESK_DEV_WIKI_TEAM_URL && !fs.existsSync(path.join(dir, 'connection.json'))) return ''
  const who = hookConversation(env, native, { codex })
  const settings = who.own && teamHooksOn(who.env) ? teamSettings(who.env) : null
  let reply = null
  try { reply = settings && await mailRequest(settings, { action: 'news' }, { timeoutMs: 300 }) } catch { /* 잠긴 판은 쉬었다가 다시 본다. */ }
  const now = Date.now()
  const heard = reply?.ok
    ? { stamp, nextAt: settings.url ? now + REMOTE : reply.nextAt === null ? null : now + Math.max(1000, reply.nextAt - reply.at) }
    : { stamp, nextAt: now + (settings?.url ? REMOTE_REST : REST), resting: true }
  // 이미 전한 것으로 적혔으므로, 다음에 물을 때를 적지 못했어도 받은 글은 붙인다.
  try {
    talkFolder(dir)
    fs.writeFileSync(file, JSON.stringify(heard), { mode: 0o600 })
  } catch { /* 다음 도구에서 한 번 더 물을 뿐이다. */ }
  if (!reply?.ok) return ''
  const ready = reply.ready?.length ? (await import('./team-command-observer.mjs')).postponed(who.env, settings, reply.ready) : []
  return (await import('./team-notice.mjs')).noticeText(who.env, settings, { ...reply, ready })
}
