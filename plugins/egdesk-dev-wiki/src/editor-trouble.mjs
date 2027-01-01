// 정리 담당이 못 도는 까닭을 한 줄로 적는다. 뒤에서 도는 일이라 적어 주지 않으면 사람이 정한 말과 새 커밋이 며칠 밀려도 아무도 모른다.
// 알리기만 한다. 다시 부르거나 로그인하거나 설정을 바꾸지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { when } from './decision-trouble.mjs'
import { ownCommand } from './install/paths.mjs'

const HOUR = 3_600_000
const REASONS = {
  login: () => '구독 로그인이 풀림. 터미널에서 claude를 열어 다시 로그인하면 밀린 것부터 저절로 이어짐',
  limit: () => '구독 사용량을 다 씀. 사용량이 다시 차면 밀린 것부터 저절로 이어짐',
  gone: () => `켤 때 적어 둔 실행 파일이 그 자리에 없음. ${ownCommand()} editor on으로 다시 켜면 밀린 것부터 이어짐(쓰지 않으려면 editor off)`,
  silent: () => '물어도 답이 오지 않음. 터미널에서 claude를 열어 답하는지 볼 것',
}
const MEANWHILE = '. 그동안은 대화의 AI가 직접 남긴 것만 위키에 적힘'

/** 답 대신 온 글에서 사람이 손볼 까닭을 고른다. Claude Code의 판마다 글이 달라, 모르는 글은 답이 오지 않은 것으로 둔다. */
export const refusalOf = text => (/\b(?:hit|reached) your (?:[\w-]+ ){0,3}limit|\blimit reached|\bout of (?:extra )?usage/i.test(text) ? 'limit' : /\/login\b/.test(text) ? 'login' : 'silent')

/** 훅 명령에 적은 값이 먼저다. 없으면 editor on으로 이 위키에 켜 둔 실행 파일이다. 켜지 않았거나 껐으면 null이다. */
export function editorPath(env, store) {
  const executable = env.EGDESK_DEV_WIKI_CLAUDE_EDITOR ?? store?.editorProgram?.()
  return typeof executable === 'string' && path.isAbsolute(executable) ? executable : null
}

export function existsExecutable(executable) {
  try {
    fs.accessSync(executable, fs.constants.X_OK)
    return fs.statSync(executable).isFile()
  } catch { return false }
}

function stuckWhy({ why, times, since, last }, program) {
  if (why === 'gone') return existsExecutable(program) ? null : why
  // 까닭을 모르는 것은 잠깐 몰렸거나 끊긴 것일 때가 많다. 한 시간 넘게 이어질 때만 말한다.
  return why !== 'silent' || (times > 2 && last - since >= HOUR) ? why : null
}

/** `이지데스크 지금 상태`, doctor, wiki_sync가 함께 쓰는 줄. 한 번 막힌 것, 사람이 끈 것, 기다리는 것이 없는 때는 적지 않는다. */
export function editorTrouble(store, env = process.env) {
  try {
    if (env.EGDESK_DEV_WIKI_AUTO_RECORD === 'off') return []
    const stuck = what => { const found = store.editorQueue.stuck(what); return found?.times > 1 ? found : null }
    const program = editorPath(env, store), claude = program && stuck('claude'), talk = stuck('t3')
    const why = claude && stuckWhy(claude, program)
    return [
      ...(why ? [`사람이 정한 말과 새 커밋을 개발 위키에 옮기는 정리 담당(Claude Code)이 ${when(claude.since)}부터 못 돌고 있음: ${REASONS[why]()}${MEANWHILE}`] : []),
      ...(talk ? [`T3 대화에서 정한 말을 찾아 개발 위키에 옮기는 일이 ${when(talk.since)}부터 멎어 있음: T3 Code의 기록을 읽을 수 없음. T3 Code가 기록의 모양을 바꿨으면 plugins/egdesk-dev-wiki/src/t3-decision-source.mjs를 맞춰야 이어짐${MEANWHILE}`] : []),
    ]
  } catch { return [] }
}
