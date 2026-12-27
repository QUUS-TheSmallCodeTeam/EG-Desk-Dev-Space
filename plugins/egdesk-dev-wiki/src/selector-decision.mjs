// 결정 모델로 한 번 더 고르기. 공용 설정과 명시적으로 켠 현재 Codex 질문에만 쓴다.
//
// 열쇠는 이 프로세스에 없다. 켜져 있는 EG-Desk 앱의 중계(POST /v1/decision/select)에 목차와 말을 보내고 확률만 받는다. 묻는 문장도 앱 쪽에 고정돼 있다.
//   1차: 목차 전체에서 16쪽을 추린다. 2차: 그 본문 앞 500자를 읽혀 5% 이상만 붙인다. 맡기는 일은 1차만 묻고 4% 이상을 붙인다.
//   함께: 이번 말이 바로잡음인지, 앞 답에 어떤 반응인지 묻는다.
// 한 번에 7초, 모두 9초 안에 끝내고 다시 부르지 않는다. 막히면 부른 쪽이 이 컴퓨터 안에서 고른 결과를 쓴다.
import { askDecision } from './bridge-client.mjs'
import { TALK_LIMITS, forModel } from './conversation.mjs'
import { monthlyCapUsd } from './decision-ledger.mjs'
import { clip } from './sanitizer.mjs'

export const SELECT_LIMITS = Object.freeze({ shortlist: 16, bodyChars: 500, bodyFloor: 0.05, workFloor: 0.04, callMs: 7000, totalMs: 9000, workMs: 3500, entryChars: 1600, pages: 2000 })
/** 장치가 고장 난 것. 꺼져 있거나 한도에 찬 것은 사람이 정한 것이라 고장이 아니다. */
export const BROKEN = Object.freeze(['format', 'timeout', 'server_error', 'unexpected_reply', 'unreachable'])
const NONE_FLOOR = 0.0001

/**
 * 묶음마다 따로 나온 확률을 한 줄로 세운다. 묶음마다 none이 따로 있어, none에 견준 비율로 바꾼 다음 모두 합쳐 다시 1로 맞춘다.
 * 점수가 같으면 받은 차례(목차 차례)가 앞선 쪽이 먼저다.
 */
export function rankPicks(picks, pages) {
  const ratios = new Map(picks.flatMap(({ none, pages: given }) => Object.entries(given).map(([id, p]) => [id, p / Math.max(none, NONE_FLOOR)])))
  const total = 1 + [...ratios.values()].reduce((sum, ratio) => sum + ratio, 0)
  // 비율로 바꿨다 되돌린 값이라 끝자리가 흔들린다. 문턱에 딱 걸린 쪽이 떨어지지 않게 다듬는다.
  return pages.map(page => ({ page, score: Number(((ratios.get(page.id) ?? 0) / total).toFixed(9)) })).sort((a, b) => b.score - a.score)
}

/** 목차. 늘 붙는 쪽은 고를 까닭이 없어 빼고, 대기 정정은 그 쪽의 줄에 제목만 얹는다. 차례와 글이 늘 같아야 공급자의 캐시를 쓴다. */
function catalogOf(pages) {
  const pending = Map.groupBy(pages.filter(page => page.correctionState === 'pending'), page => page.corrects)
  return pages.filter(page => page.correctionState !== 'pending' && (!page.pinned || pending.has(page.id))).slice(0, SELECT_LIMITS.pages).map(page => {
    const names = [...page.aliases, ...(pending.get(page.id) ?? []).map(item => item.title)]
    return { page, text: clip(`${page.title} - ${page.readWhen || page.summary}${names.length ? ` (${names.join(', ')})` : ''}`, SELECT_LIMITS.entryChars) }
  })
}
/** 자료의 어림 토큰과, 앱이 붙이는 고정 문장의 몫. 넉넉하게 잡는다. */
const estimateOf = body => Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 3) + 1500
const entry = ({ page, text }) => ({ id: page.id, text })
const opening = page => ({ id: page.id, text: `${page.title} - ${page.readWhen || page.summary}\n${clip(page.body, SELECT_LIMITS.bodyChars)}` })
const present = value => Object.fromEntries(Object.entries(value).filter(([, item]) => item?.length))

const switchOn = env => env.EGDESK_DEV_WIKI_DECISION === 'on'
/** 읽기 전용이면 쓴 값을 장부에 적을 수 없으므로 결정 모델도 부르지 않는다. */
const isOn = (env, store) => switchOn(env) && !store.readOnly

// 훅에는 셸의 환경변수가 없을 수 있다. 훅이 준 원래 대화 번호가 우선이며,
// 셸에도 번호가 있으면 둘이 일치해야 한다. 환경에서 끈 설정은 덮어쓰지 않는다.
export function codexPromptMode(env, store, sessionId) {
  if (store.readOnly || env.EGDESK_DEV_WIKI_HOOKS === 'off') return 'off'
  if (env.EGDESK_DEV_WIKI_DECISION !== undefined) return switchOn(env) ? 'environment' : 'off'
  if (env.CLAUDE_PROJECT_DIR || env.CLAUDE_SESSION_ID || env.CLAUDECODE ||
      [env.CODEX_THREAD_ID, env.CODEX_SESSION_ID].some(id => id !== undefined && id !== sessionId)) return 'off'
  try { return store.codexPromptOptIn(sessionId) ? 'session' : 'off' }
  catch { return 'off' }
}

/** enabled는 이 플러그인에서 시도할 수 있는 설정이다. 열쇠, 앱 동의, 한도 통과와 실제 응답은 별개다. */
export const decisionSummary = (env, store) => ({
  switchOn: switchOn(env), enabled: isOn(env, store), provider: 'gemini', model: 'gemini-decision-2',
  ...store.ledger.summary(), monthlyCapUsd: monthlyCapUsd(env),
})

export function createDecider({ env = process.env, store, now = Date.now, observe }) {
  if (!isOn(env, store)) return null
  const { ledger } = store
  const capUsd = monthlyCapUsd(env)
  const slower = Number(env.EGDESK_DEV_WIKI_DECISION_TIMEOUT_MS)
  const callMs = slower >= 1 && slower < SELECT_LIMITS.callMs ? Math.floor(slower) : SELECT_LIMITS.callMs
  // 훅으로 건너가는 것은 단계 이름뿐이다. 질문·모델 답·장부 번호·실패 본문은 넘기지 않는다.
  const mark = (event, kind) => {
    try { observe?.(event, kind) } catch { /* 보조 계측이 선택과 비용 정산을 바꾸지 않는다. */ }
  }

  /** 물음 하나. 자리를 잡고, 보내고, 쓴 값을 적는다. 답이 없으면 까닭을 던진다. */
  async function ask(kind, body, until, signal) {
    const timeoutMs = Math.min(callMs, until - now())
    const refuse = code => Object.assign(new Error(code), { code })
    if (timeoutMs < 1) {
      mark('blocked', kind)
      throw refuse('timeout')
    }
    const { id, code } = ledger.reserve({ kind, estimate: estimateOf(body), optional: kind === 'classify_turn', capUsd })
    if (code) {
      mark('blocked', kind)
      throw refuse(code)
    }
    const started = now()
    mark('attempted', kind)
    let answer
    try {
      answer = await askDecision(env, { v: 1, timeoutMs, ...body }, { timeoutMs, signal })
    } catch (error) {
      mark('unconfirmed', kind)
      throw error
    }
    // 비용 쪽은 전송 여부를 모르면 보수적으로 청구를 가정한다. 이는 전송 증거가 아니다.
    const meteredFormatError = answer.code === 'format' && Number.isSafeInteger(answer.usage?.inputTokens)
      && answer.usage.inputTokens >= 0
    mark(answer.ok ? 'answered' : answer.dispatched === false ? 'blocked'
      : meteredFormatError ? 'invalidReply' : 'unconfirmed', kind)
    ledger.settle(id, { inputTokens: answer.usage?.inputTokens, code: answer.ok ? null : answer.code, dispatched: answer.ok || answer.dispatched, estimated: answer.estimatedTokens, model: answer.model, latencyMs: now() - started })
    if (!answer.ok) throw refuse(answer.code)
    return answer
  }

  return {
    /** 질문에 필요한 쪽의 id. 아무 쪽도 필요 없으면 빈 목록이다. */
    async pick({ pages, talk, until = now() + SELECT_LIMITS.totalMs, signal }) {
      const catalog = catalogOf(pages)
      if (!catalog.length) return []
      const context = present({ earlierMessages: talk.earlierMessages, previousAnswer: talk.previousAnswer, replyingTo: talk.replyingTo, latestMessage: talk.latestMessage })
      const first = await ask('pick_s1', { stage: 'catalog', pages: catalog.map(entry), ...context }, until, signal)
      const shortlist = rankPicks(first.picks, catalog.map(item => item.page)).slice(0, SELECT_LIMITS.shortlist).map(item => item.page)
      const blocks = talk.speech?.replyBlocks ?? []
      const replies = blocks.length >= 2 && blocks.length <= TALK_LIMITS.replies ? blocks.map(({ quote, reply }) => ({ quote: forModel(quote, TALK_LIMITS.reply), reply: forModel(reply, TALK_LIMITS.reply) })) : []
      const second = await ask('pick_s2', { stage: 'body', pages: shortlist.map(opening), ...context, ...present({ replies }) }, until, signal)
      return shortlist.filter(page => second.picks.some(pick => pick.pages[page.id] >= SELECT_LIMITS.bodyFloor)).map(page => page.id)
    },

    /** 하위 작업자에게 맡기는 일에 필요한 쪽의 id. */
    async pickForWork({ pages, work, until = now() + SELECT_LIMITS.workMs, signal }) {
      const catalog = catalogOf(pages)
      if (!catalog.length) return []
      const { picks } = await ask('delegate', { stage: 'delegate', pages: catalog.map(entry), work: forModel(work, TALK_LIMITS.message) }, until, signal)
      return rankPicks(picks, catalog.map(item => item.page)).filter(item => item.score >= SELECT_LIMITS.workFloor).map(item => item.page.id)
    },

    /** 이번 말이 바로잡음인지, 앞 답에 어떤 반응인지. 새로 쓴 글이 없거나 답을 못 받으면 null이다. */
    async readTurn({ talk, turnNo = 1, until = now() + SELECT_LIMITS.totalMs, signal }) {
      const own = talk.speech.pieces.filter(piece => piece.kind === 'own')
      if (!own.length) return null
      const pieces = (talk.speech.pieces.length > TALK_LIMITS.pieces ? own.slice(0, TALK_LIMITS.pieces) : talk.speech.pieces).map(piece => ({ kind: piece.kind, text: forModel(piece.text.trim(), TALK_LIMITS.answer) }))
      try {
        const { turn } = await ask('classify_turn', { stage: 'turn', turnNo, pieces, ...present({ previousAnswer: talk.previousAnswer, replyingTo: talk.replyingTo, latestMessage: forModel(talk.speech.ownText, TALK_LIMITS.message) }) }, until, signal)
        return turn
      } catch { return null }
    },
  }
}
