// 새 판이 놓이지 않은 일을 센다. 준비한 판은 열린 대화마다 바꾸라고 알리므로, 점검에서 떨어지는 판이면 대화마다 같은 실패를 되풀이한다.
// 같은 판이 두 번 이어서 실패하면 그 안내를 거두고 사용자에게 알리게 한다. 다시 놓는 것을 막지는 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { atomicFile, commitId, installHome, json, readJson, stat } from './paths.mjs'

const record = base => path.join(base, 'failed.json')

/** 이어서 두 번 넘게 놓이지 않은 판. 아니면 null. */
export function repeatedFailure(base) {
  const { commit, times, reason } = readJson(record(base)) ?? {}
  return commitId.test(commit ?? '') && times >= 2 ? { commit, times, reason: String(reason) } : null
}
const line = ({ commit, times, reason }) => `개발 위키 새 판(${commit.slice(0, 9)})이 ${times}번 이어서 놓이지 않음: ${reason}`
export const failureText = failed => `${line(failed)} 다시 하지 말고 사용자에게 알려 주세요.`

/** 실패를 적고, 두 번째부터는 까닭에 할 일을 덧붙인 오류를 돌려준다. 파일을 쓰다 난 오류에는 폴더의 경로가 들어 있어 이름만 적는다. */
export function failedRelease(base, commit, error) {
  try {
    const before = readJson(record(base))
    const reason = error.code ? `파일을 놓지 못했어요(${error.code}).` : String(error.message).split('\n')[0].slice(0, 160)
    atomicFile(record(base), json({ commit, times: before?.commit === commit ? before.times + 1 : 1, reason, at: Date.now() }))
    const failed = repeatedFailure(base)
    return failed ? new Error(failureText(failed), { cause: error }) : error
  } catch { return error }
}
export const clearFailure = base => fs.rmSync(record(base), { force: true })

/** `이지데스크 지금 상태`에 얹을 줄. 고정판을 쓰지 않거나 두 번 이어서 실패한 적이 없으면 없다. */
export function installTrouble(env = process.env) {
  try {
    const base = installHome(env), failed = stat(base) && repeatedFailure(base)
    return failed ? [line(failed)] : []
  } catch { return [] }
}
