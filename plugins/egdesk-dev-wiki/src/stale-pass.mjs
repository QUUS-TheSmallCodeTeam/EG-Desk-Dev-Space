// 시험을 돌린 뒤 코드를 또 고쳤는데 답이 통과했다고 말하면, 마지막 고침 뒤에는 기록이 없다는 사실과 그 명령을 한 번 알린다.
// 통과를 말하지 않은 답, 다시 돌리지 않았다고 밝힌 답, 글만 고친 일, 돌린 적 없는 시험에는 붙이지 않는다.
import { createHash } from 'node:crypto'
import { memoRepo, memoTests } from './file-memos.mjs'
import { shorten, testCommands } from './formatter.mjs'
import { isDoc } from './reader-copy-review.mjs'
import { matchFiles } from './selector.mjs'

const TEST = /시험|테스트|\b(?:unit )?(?:tests?|specs?|test suite)\b/i
const PASSED = /통과(?!\s*(?:하지|하면|하려면|해야|할|하는지|하도록|시키|될|되면|되지|되도록|못|여부|기준|율|(?:가|를|에)\s*(?:안|못|실패|필요|위해)|실패))|모두 성공|(?:실패|fail(?:ed|ures?)?)\s*(?:은|는|이|가|:)?\s*0(?!\d)|(?<!\d)0\s*(?:fail(?:ed|ures?)?|failing)\b|(?<!\b(?:not|never|to|should|must|will|would|can|cannot|until|if|n't)\s+(?:they\s+|it\s+)?)\bpass(?:ed|es|ing)?\b/i
// 마지막 고침 뒤에 다시 돌리지 않았다고 답이 스스로 밝힌 말.
const TOLD = /(?:다시|아직|재실행|뒤에는?|뒤로는?|이후에?는?|마지막)[^.!?\n]{0,40}(?:돌리지|실행하지|확인하지|하지)\s*(?:않|못)|(?:not|haven't|didn't|without)\s+(?:been\s+)?(?:re-?r[ua]n|run\s+again)/i

/** 답이 시험이 통과했다고 말하는지. 인용과 코드 묶음에 적힌 말은 답의 말이 아니다. */
export function saysPassed(answer) {
  if (typeof answer !== 'string' || TOLD.test(answer)) return false
  return answer.replace(/^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1/gm, '').split(/\n|(?<=[.!?。])\s+/).some(line => !/^\s*>/.test(line) && TEST.test(line) && PASSED.test(line))
}

/** 이 대화에서 돌린 적은 있지만, 맞물린 코드의 마지막 고침보다 앞서 돌린 시험과 그 고침의 판. */
function staleTests({ store, delivery, env, root, channel = 'common' }) {
  const { edits, requests, unspecified } = store.testActivity(delivery.sessionId, channel)
  const asked = new Map(requests.map(({ file, rev }) => [file, rev]))
  const last = Math.max(unspecified ?? -1, ...asked.values())
  const stale = new Map()
  // 파일을 밝히지 않고 돌린 시험이 뒤에 있으면 돌리지 않았다고 말할 수 없다.
  const open = last < 0 ? [] : edits.filter(({ file, rev }) => !isDoc(file) && (unspecified ?? -1) < rev)
  if (!open.length) return stale
  const pages = store.listPages(), noted = memoTests(open.map(({ file }) => file), env, memoRepo(root))
  for (const { file, rev } of open) {
    const tests = matchFiles(pages, [file]).flatMap(match => match.pages.flatMap(page => page.pairedTests ?? []))
    // 전체 시험만 돌렸고 그 뒤로 아무 시험도 없으면, 이 코드의 짝 시험도 그때 돌린 것이다.
    const whole = unspecified !== null && last < rev ? unspecified : undefined
    for (const test of new Set([file, ...tests, ...noted.get(file)])) {
      if ((asked.get(test) ?? (test === file ? undefined : whole)) < rev) stale.set(test, Math.max(rev, stale.get(test) ?? 0))
    }
  }
  return stale
}

export function stalePass(context, { max, agentKey }) {
  if (!context.delivery.recording || !saysPassed(context.answer)) return ''
  const stale = staleTests(context)
  if (!stale.size) return ''
  const key = createHash('sha256').update(JSON.stringify([...stale].sort())).digest('hex')
  if (!context.delivery.once('stop:' + key, { agentKey })) return ''
  return shorten(`마지막 고침 뒤에는 이 시험을 돌린 기록이 없습니다: ${testCommands([...stale.keys()], context.root).join(' / ')}`, max)
}
