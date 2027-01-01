// 위키가 통째로 멎은 까닭을 한 줄로 적는다. 정본을 열 수 없으면 모든 훅이 조용히 비켜서서 대화도 사람도 모른다.
// 알리기만 한다. 자료를 고치거나 지우지 않고, 일을 막지 않는다.
import fs from 'node:fs'
import { ownCommand } from './install/paths.mjs'
import { nowFacts } from './now-facts.mjs'
import { openDevWikiStore } from './store.mjs'
import { teamDirectory } from './team-connection.mjs'
import { talkFile, talkFolder } from './team-later.mjs'

// 다시 열어도 그대로인 것만 든다. 다른 프로세스가 잠깐 잠근 것은 다음 훅에서 풀리므로 말하지 않는다.
const STUCK = {
  WIKI_CORRUPT: 'EG-Desk 개발 위키 자료가 깨져 있어',
  UNSUPPORTED_SCHEMA: 'EG-Desk 개발 위키 자료가 이 플러그인이 아는 모양이 아니어서',
  UNSAFE_PATH: 'EG-Desk 개발 위키 폴더나 파일이 본인만 읽는 실제 폴더와 파일이 아니어서',
  WIKI_OPEN_FAILED: 'EG-Desk 개발 위키 자료를 안전하게 열 수 없어',
}
const why = error => STUCK[error?.code]

// 위키에 적을 수 없으므로 말했다는 것은 대화마다의 작은 파일로 남긴다. 그것도 못 적으면 새로 연 대화에만 말한다.
function firstTime(env, session, source) {
  const opened = !['resume', 'compact'].includes(source)
  if (!session || env.EGDESK_DEV_WIKI_READONLY === 'on') return opened
  try {
    const dir = teamDirectory(env)
    talkFolder(dir)
    fs.closeSync(fs.openSync(talkFile(dir, 'stuck', session), 'wx', 0o600))
    return true
  } catch (error) { return error.code !== 'EEXIST' && opened }
}

/** 대화를 열 때 한 번 붙일 줄. 다른 때, 이미 말한 대화, 곧 풀릴 오류이면 빈 글이다. */
export function troubleAtStart(event, raw, env, error) {
  if (event !== 'SessionStart' || !why(error)) return ''
  try {
    const { session_id: session, conversationId, source } = JSON.parse(raw)
    if (!firstTime(env, session ?? conversationId, source)) return ''
  } catch { return '' }
  return why(error) + ' 이 대화에는 위키 글이 붙지 않아요. 자료는 고치거나 지우지 않고 그대로 두었어요. ' +
    `하던 일은 그대로 하고 사용자에게 이 사실만 알려 주세요. 자세한 상태는 ${ownCommand()} doctor에서 봐요.`
}

/** `이지데스크 지금 상태`에 얹을 줄. 위키를 열 수 있고 위키가 알릴 것이 없으면 비어 있다. */
export function troubleNow(env = process.env) {
  let store
  try {
    store = openDevWikiStore({ env, readOnly: true })
    return nowFacts(store, env)
  } catch (error) { return why(error) ? [why(error) + ' AI들의 대화에 위키 글이 붙지 않음'] : [] } finally { store?.close() }
}
