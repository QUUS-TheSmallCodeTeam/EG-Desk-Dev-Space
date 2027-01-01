// Claude, Codex, Antigravity 구독의 주간 한도에 얼마나 남았는지. 이 맥에 이미 적혀 있는 값만 읽는다: 새로 묻거나 로그인하지 않고,
// 숫자와 때 말고 다른 칸은 보지 않는다. 유료 크레딧과 모델 하나에만 걸린 한도는 섞지 않는다.
// 구독 사용량은 쓴 양이 아니라 남은 양으로 적기로 했다. 창의 모양과 때를 읽는 규칙은 앱의 것을 그대로 쓴다.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { linesFromEnd } from './conversation.mjs'
import { sentences } from './dev-space.mjs'
import { clock } from './team-notice.mjs'

const NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
const WEEK = 7 * 24 * 60
// 훅의 여러 자리가 기다리지 않고 부르므로 바로 불러온다. 플러그인만 복사해 설치했으면 없고, 그때는 잔량을 모르는 것으로 둔다.
const app = () => createRequire(import.meta.url)('../../../apps/firefox-ui-demo/helper/codex-account-usage.mjs')
const json = file => JSON.parse(readFileSync(file, 'utf8'))

/** 한도의 창 하나를 앱의 규칙으로 읽는다. 주간 창이 아니면 null이다. */
function weekly(window, measured, limitId) {
  const { normalizeRateLimits, publicEpochMs } = app()
  const at = publicEpochMs(measured)
  const { primary } = (at && normalizeRateLimits({ rateLimits: { limitId, primary: window } }, at)) || {}
  return primary?.windowMinutes === WEEK ? { left: 100 - Math.floor(primary.usedPercent), at, resetsAt: primary.resetsAt } : null
}

/** T3가 엔진마다 재어 둔 값. 한 모델에만 걸린 한도는 이름이 다르다. */
const fromT3 = (name, ids) => env => {
  const { checkedAt, windows } = json(path.join(env.HOME, '.t3', 'caches', name + '.json')).usageLimits
  return windows.filter(({ id }) => ids.includes(id)).map(window => weekly(window, checkedAt)).find(Boolean)
}

/** Claude Code가 적어 둔 값. */
function fromClaude(env) {
  const { fetchedAtMs, utilization: { seven_day: week } } = json(path.join(env.CLAUDE_CONFIG_DIR || env.HOME, '.claude.json')).cachedUsageUtilization
  return weekly({ usedPercent: week.utilization, windowDurationMins: WEEK, resetsAt: week.resets_at }, fetchedAtMs)
}

/** 요즘 연 Codex 대화의 기록. 대화를 연 날의 폴더에 있다가, T3나 Codex에서 대화를 정리하면 모두 한 보관 폴더로 옮겨진다. */
function codexRecords(env) {
  const home = env.CODEX_HOME || path.join(env.HOME, '.codex')
  const records = dir => existsSync(dir) ? readdirSync(dir).filter(name => /^rollout-.*\.jsonl$/.test(name)).map(name => path.join(dir, name)) : []
  const days = Array.from({ length: 14 }, (_, ago) => {
    const day = new Date()
    day.setDate(day.getDate() - ago)
    return path.join(home, 'sessions', String(day.getFullYear()), ...[day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0')))
  })
  return [...days.flatMap(records), ...records(path.join(home, 'archived_sessions')).sort().slice(-100)] // 이름이 대화를 연 때로 시작한다.
}

/** Codex가 대화 기록에 남긴 마지막 값. 앞서 읽은 값보다 뒤에 적힌 기록만 새것부터 몇 개 본다. */
function fromCodex(env, after = 0) {
  const files = codexRecords(env).map(file => ({ file, at: statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .filter(({ at }) => at > after).sort((a, b) => b.at - a.at).slice(0, 3)
  return newest(files.map(({ file }) => () => {
    for (const line of linesFromEnd(file, ['"rate_limits":{'], { most: 4 * 1024 * 1024 })) {
      const { timestamp, payload } = JSON.parse(line)
      const { limit_id: limitId, primary, secondary } = payload?.rate_limits ?? {}
      const found = [primary, secondary].filter(Boolean).map(window =>
        weekly({ usedPercent: window.used_percent, windowDurationMins: window.window_minutes, resetsAt: window.resets_at }, timestamp, limitId)).find(Boolean)
      if (found) return found
    }
  }))
}

/** 읽히는 값 가운데 가장 나중에 잰 것. 파일이 없거나 모양이 달라진 자리는 건너뛴다. */
function newest(sources) {
  let best = null
  for (const source of sources) {
    try {
      const found = source(best?.at)
      if (found && found.at > (best?.at ?? 0)) best = found
    } catch { /* 다음 자리를 본다. */ }
  }
  return best
}

const SOURCES = { claude: [fromT3('claudeAgent', ['seven_day']), fromClaude], codex: [fromT3('codex', ['primary', 'secondary']), fromCodex],
  // Antigravity에는 제미나이의 창과 그 안에서 쓰는 Claude, GPT의 창(3p-weekly)이 따로 있다. 남의 창은 섞지 않는다.
  antigravity: [fromT3('antigravity', ['gemini-weekly'])] }

/** 엔진마다 { left(남은 %), at(잰 때), resetsAt(다시 차는 때) }, 적힌 값이 없으면 null. */
export const usageLeft = env => Object.fromEntries(Object.entries(SOURCES).map(([engine, sources]) =>
  [engine, env.HOME ? newest(sources.map(source => after => source(env, after))) : null]))

function say(name, value, now) {
  // 한 주를 넘긴 값은 다시 차는 때가 적혀 있지 않아도 지난 창의 것이다.
  if (!value || now - value.at > WEEK * 60_000) return ''
  const { left, at, resetsAt } = value
  if (resetsAt && resetsAt <= now) return `${name} 주간은 ${clock(resetsAt, now)}에 다시 찼고 그 뒤로 잰 값이 없음`
  return `${name} 주간 ${left}% 남음(${clock(at, now)}에 잼${resetsAt ? `, ${clock(resetsAt, now)}에 다시 참` : ''})`
}

/**
 * "Claude 주간 80% 남음(04:01에 잼, 1/6 01:00에 다시 참), Codex ..." 한 줄. 모르는 엔진은 빼지 않고 잰 값이 없다고 적는다.
 * 아는 값이 하나도 없으면 빈 글이고, 잔량을 바로 물은 말(asked)에는 그때도 없다고 답한다.
 */
export function usageLine(env, now = Date.now(), asked = false) {
  const left = usageLeft(env)
  const known = Object.entries(NAMES).map(([engine, name]) => [name, say(name, left[engine], now)])
  return asked || known.some(([, line]) => line) ? known.map(([name, line]) => line || `${name} 주간은 잰 값이 없음`).join(', ') : ''
}
/** `이지데스크 지금 상태`에 더할 줄. */
export const usageRows = env => [usageLine(env)].filter(Boolean).map(line => `- 구독 잔량: ${line}`)

const ENGINE = /클로드|코덱스|안티그래비티|제미나이|오퍼스|\b(?:claude|codex|antigravity|gemini(?!-)|opus)\b/
// 메모리나 서버의 사용량은 구독 이야기가 아니다.
const QUOTA = /(?<!(?:메모리|램|디스크|저장 ?공간|cpu|gpu|ram|서버|기기|컴퓨터|데이터|네트워크|db|api) ?)사용량|구독 ?(?:잔량|한도|[분량])|쿼[터타]|할당량|(?<![가-힣])잔량/
const LIMIT = /주간|리셋|한도|초기화 ?(?:언제|시각|시간|까지|전|되|돼|됐)|언제 ?초기화|남은 ?(?:양|거|것|\d+ ?(?:%|퍼))|얼마나? ?(?:남|썼|쓴)|\d+ ?(?:%|퍼센트)/
// 엔진 이름 없이 '한도'라고만 해도 구독 이야기다: "남은 한도 보고 나눠서 시켜". 글자 수나 파일 크기, 신용카드의 한도는 아니다.
const LEFT = /(?<!(?:글자|수|길이|크기|개수|파일|업로드|용량|메모리|디스크|저장 ?공간|컨텍스트|문맥|토큰|요청|호출|api|카드|결제|이체|대출)[의은는이가에]? ?)(?:남은 ?(?:주간 ?)?한도|(?:주간 ?)?한도[가는도를]? ?(?:(?:얼마나?|많이|조금|아직|거의|다|안|몇 ?(?:퍼센트|퍼|프로|%)) ?)*(?:남|썼|쓴|찼)|한도 ?(?:안 ?넘|아직 ?안 ?넘|넘기 ?전)|한도[를에]? ?(?:보고|봐서|봐 ?가며|보면서|확인하고|생각해서|맞춰서?|맞게|따라)[^.!?\n]{0,20}(?:시[켜키]|맡[겨기]|나[눠누]|배분|몰아)|한도[가는도]? ?(?:괜찮|여유|넉넉|충분|빠듯|걸렸))/
const RESET = /리셋 ?(?:전까지|까지|언제)|언제 ?리셋|한도 ?(?:초기화|리셋)/
// 낱말 하나로는 다른 이야기와 갈리지 않는 말. 얼마나 남았는지, 넉넉한지를 엔진이나 구독, 모델에 바로 붙여 물을 때만 본다.
// "클로드가 다 쓴 글"처럼 글을 쓴 것은 아니다.
const MUCH = String.raw`(?:얼마나?|많이|거의|벌써|아직|제일|가장|더|덜|다|곧|좀|안|몇 ?(?:퍼센트|퍼|프로|%))`
const ROOM = String.raw`(?:(?:${MUCH} ?)+(?:썼|쓴 ?(?:거|것|게|건|쪽|데|모델|엔진|ai)|써 ?가)|(?:${MUCH} ?)*(?:남[았은는]|비[어었]|여유|넉넉(?!하게)|충분(?!히)|빠듯|모자[라랄]|바닥|소진|떨어[졌져지]))`
const ROOMY = new RegExp([
  // 구독이 더 비어 있어, 어느 AI가 제일 많이 남았어, 셋 중에 제일 덜 쓴
  String.raw`(?:구독|(?:어느|어떤) ?(?:ai|모델|엔진)|(?:셋|세 ?(?:ai|모델|엔진)) ?중)(?:에서?|[은는이가을를도])? ?${ROOM}`,
  // 지금 제일 넉넉한 게 어디야, 어느 쪽이 더 여유 있어
  String.raw`(?:제일|가장|어느 ?쪽이?|어디가) ?(?:더 ?)?(?:넉넉한 ?(?:게|쪽|데|모델|엔진)|여유 ?(?:있|많))`,
  // 여유 있는 모델한테 맡겨, 남은 양 많은 쪽으로 몰아줘
  String.raw`(?:여유 ?(?:있|많|로[운우])|넉넉한|많이 ?남은|남은 ?(?:양|게)이? ?많은|덜 ?쓴)\S* ?(?:쪽|데|모델|엔진|ai|애)\S*[^.!?\n]{0,12}(?:시[켜키]|맡[겨기]|나[눠누]|몰아|돌려|배분)`,
  // 남은 토큰 양 보고 배분해, 토큰 얼마나 남았는지. 디자인 토큰과 문맥에 실린 토큰은 아니다.
  String.raw`남은 ?토큰(?! ?(?:색|이름|값|파일|변수))|(?<!(?:디자인|문맥|컨텍스트|색|색상|글자|인증|접근|로그인) ?)토큰 ?(?:양|[이은을])? ?(?:${MUCH} ?)*(?:남[았은]|썼|써 ?가|바닥)`,
  '(?:이번 ?주|주간) ?(?:할당|치 ?(?:얼마|거의|다))',
].join('|'))
// 엔진 이름에 바로 이어 물을 때만 본다: 얼마나 더 쓸 수 있어, 언제 다시 차, 거의 다 썼나, 아직 넉넉해.
const ENGINE_ROOM = new RegExp(String.raw`(?:${ENGINE.source})(?: ?쪽)?(?:에서?|[은는이가을를도])? ?(?:(?:이번|다음) ?주(?:에|까지)? ?)?(?:${ROOM}|(?:${MUCH} ?)*(?:쓸 ?(?:수 ?있|거|것|양|만큼)|막히)|(?:계속 ?)?(?:써|돌려)도 ?(?:돼|되|괜찮)|아[껴끼]|[^.!?\n]{0,8}언제 ?(?:다시 ?|또 ?)?(?:차|찬|풀|쓸 ?수)|리밋|사용률)`)
const WORK = /작업|대화|세션|시험|커밋|할 ?일/
/** 구독 잔량이 걸린 말인지. 유료 크레딧을 묻는 말에는 구독 잔량이 답이 아니다. */
export const aboutUsage = text => sentences(text).some(line => !line.includes('크레딧') &&
  (QUOTA.test(line) || LEFT.test(line) || RESET.test(line) || ROOMY.test(line) || ENGINE_ROOM.test(line) || (ENGINE.test(line) && LIMIT.test(line) && !WORK.test(line))))
// 홈 폴더나 앱의 규칙이 없으면 적힌 값이 있어도 읽지 못한다. 그때는 잰 값이 없다고 말하지 않는다.
const readable = env => { try { return Boolean(env.HOME && app()) } catch { return false } }
/** 구독 잔량이 걸린 말에 붙일 글. 함께 붙는 상태 글(given)에 이미 있으면 되풀이하지 않는다. picked는 결정 모델이 이 글을 고른 것이다. */
export function usageNote(env, text, given, picked = false) {
  const line = (picked || aboutUsage(text)) && usageLine(env, Date.now(), readable(env))
  return line && !given?.includes(line) ? `구독 잔량 (이 맥에 적혀 있는 값): ${line}` : ''
}
