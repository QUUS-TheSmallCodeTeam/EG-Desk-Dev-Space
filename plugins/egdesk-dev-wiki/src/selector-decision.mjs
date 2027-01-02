// 결정 모델로 한 번 더 고르기. 공용 설정과 명시적으로 켠 현재 Codex 질문에만 쓴다.
//
// 열쇠는 이 프로세스에 없다. 켜져 있는 EG-Desk 앱의 중계(POST /v1/decision/select)에 목차와 말을 보내고 확률만 받는다. 묻는 문장도 앱 쪽에 고정돼 있다.
//   1차: 목차에서 10쪽을 추린다(답장이 여럿이면 16쪽). 문서에서 옮겨 온 쪽은 낱말로 미리 추리지 않고 제목만 모두 싣는다. 2차: 그 본문 앞 500자(까닭을 모은 쪽은 이번 말과 맞는 대목)를 읽혀, 8% 이상이면서 아무 쪽도 필요 없다는 답보다 낮지 않은 쪽만 붙인다.
//   맡기는 일과 직접 찾는 말은 1차만 묻고 4% 이상을 고른다. 글이 길어 낱말이 겹치므로 옮겨 온 쪽은 가까운 것만 싣는다. 번호를 매긴 일이 여럿이면 한 번에 일마다 따로 묻고 15% 이상을 고른다.
//   함께: 이번 말이 바로잡음인지, 앞 답에 어떤 반응인지 묻는다.
// 한 번에 7초, 모두 9초 안에 끝내고 다시 부르지 않는다. 막히면 부른 쪽이 이 컴퓨터 안에서 고른 결과를 쓴다.
import { tasksIn, withoutPreface } from './assigned-work.mjs'
import { askDecision } from './bridge-client.mjs'
import { TALK_LIMITS, forModel } from './conversation.mjs'
import { monthlyCapUsd } from './decision-ledger.mjs'
import { clip } from './sanitizer.mjs'
import { privateDecisionText } from './decision-privacy.mjs'
import { sameQuestion } from './same-question.mjs'
import { SCREEN_GUIDES, SKILL_GUIDE } from './screen-request.mjs'
import { gathersReasons, nearPages, passageFor, reasonPages, splitImported } from './selector.mjs'

// 값을 정한 자료는 README의 '모델을 바꿀 때 다시 맞출 값' 표에 있다.
export const SELECT_LIMITS = Object.freeze({ shortlist: 10, shortlistReplies: 16, bodyChars: 500, bodyFloor: 0.08, workFloor: 0.04, skillFloor: 0.015, tasksFloor: 0.15, tasksShare: 0.03, callMs: 7000, totalMs: 8600, workMs: 3500, entryChars: 1600, pages: 2000, group: 254, near: 24, nearContext: 12, nearPlan: 8, titles: 460, tasks: 8, talkWithin: 200, answers: 3, reasons: 3 })
const SELECT_MODEL = 'gemini-decision-2'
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

/** 둘째 물음에서 붙일 쪽. 8% 이상이면서 아무 쪽도 필요 없다는 답보다 낮지 않아야 한다. 답장이 여럿이면 그 가운데 하나에서만 넘어도 된다. */
export const neededPages = (picks, ids) => ids.filter(id => picks.some(({ none, pages }) => pages[id] >= Math.max(SELECT_LIMITS.bodyFloor, none)))

/** 목차. 늘 붙는 쪽은 고를 까닭이 없어 빼고, 대기 정정은 그 쪽의 줄에 제목만 얹는다. 차례와 글이 늘 같아야 공급자의 캐시를 쓴다. */
function catalogOf(pages, { pinned = false } = {}) {
  const pending = Map.groupBy(pages.filter(page => page.correctionState === 'pending'), page => page.corrects)
  return pages.filter(page => page.correctionState !== 'pending' && (pinned || !page.pinned || pending.has(page.id))).slice(0, SELECT_LIMITS.pages).map(page => {
    const names = [...page.aliases, ...(pending.get(page.id) ?? []).map(item => item.title)]
    return { page, text: clip(`${page.title} - ${page.readWhen || page.summary}${names.length ? ` (${names.join(', ')})` : ''}`, SELECT_LIMITS.entryChars) }
  })
}
/** 자료의 어림 토큰과, 앱이 붙이는 고정 문장의 몫. 넉넉하게 잡는다. */
const estimateOf = body => Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 3) + 1500
const entry = ({ page, text }) => ({ id: page.id, text })
/** 본문 앞부분. 까닭을 모은 쪽은 한 쪽에 기능 열몇 개가 들어 앞부분에 물은 기능이 없기 쉽다. 이번 말과 맞는 대목을 대신 읽힌다. */
const opening = (page, message) => ({ id: page.id, text: `${page.title} - ${page.readWhen || page.summary}\n${(gathersReasons(page) && passageFor(page, message, { max: SELECT_LIMITS.bodyChars })) || clip(page.body, SELECT_LIMITS.bodyChars)}` })
const present = value => Object.fromEntries(Object.entries(value).filter(([, item]) => item?.length))
/** 사람이 방금 화면에서 읽은 답. 알림이나 다른 AI의 말에 이어진 답도 든다. */
const answerRead = talk => talk.lastAnswer ?? talk.previousAnswer

const switchOn = env => env.EGDESK_DEV_WIKI_DECISION === 'on'
export function decisionSetting(env, store) {
  const saved = store.decisionRouting?.() ?? null
  const source = env.EGDESK_DEV_WIKI_DECISION !== undefined ? 'environment' : saved ? 'wiki' : 'default'
  const on = source === 'environment' ? switchOn(env) : saved === 'on'
  const reason = env.EGDESK_DEV_WIKI_HOOKS === 'off' ? 'hooks_off' : store.readOnly ? 'read_only' : on ? null : 'switch_off'
  return { saved, source, switchOn: on, enabled: reason === null, disabledReason: reason }
}
/** 읽기 전용이면 쓴 값을 장부에 적을 수 없으므로 결정 모델도 부르지 않는다. */
const isOn = (env, store) => decisionSetting(env, store).enabled

// 훅에는 셸의 환경변수가 없을 수 있다. 훅이 준 원래 대화 번호가 우선이며,
// 셸에도 번호가 있으면 둘이 일치해야 한다. 환경에서 끈 설정은 덮어쓰지 않는다.
export function codexPromptMode(env, store, sessionId) {
  if (store.readOnly || env.EGDESK_DEV_WIKI_HOOKS === 'off') return 'off'
  if (env.EGDESK_DEV_WIKI_DECISION !== undefined) return switchOn(env) ? 'environment' : 'off'
  const global = decisionSetting(env, store)
  if (global.source === 'wiki') return global.enabled ? 'wiki' : 'off'
  if (env.CLAUDE_PROJECT_DIR || env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID || env.CLAUDECODE ||
      [env.CODEX_THREAD_ID, env.CODEX_SESSION_ID].some(id => id !== undefined && id !== sessionId)) return 'off'
  try { return store.codexPromptOptIn(sessionId) ? 'session' : 'off' }
  catch { return 'off' }
}

/** enabled는 이 플러그인에서 시도할 수 있는 설정이다. 열쇠, 앱 동의, 한도 통과와 실제 응답은 별개다. */
export const decisionSummary = (env, store) => ({
  ...decisionSetting(env, store), provider: 'gemini', model: SELECT_MODEL,
  ...store.ledger.summary(), monthlyCapUsd: monthlyCapUsd(env),
})

/** delivery는 물음이 나온 대화다. 있으면 그 대화에서 같은 물음을 두 번 보내지 않는다. */
export function createDecider({ env = process.env, store, now = Date.now, observe, started, delivery, channel }) {
  if (!isOn(env, store)) return null
  // 훅은 호스트가 정한 시간 안에 끝나야 한다. 위키를 여는 데 쓴 시간까지 넣어 훅이 시작한 때부터 잰다. 오래 떠 있는 MCP는 부른 때부터 잰다.
  const within = ms => (started ?? now()) + ms
  const { ledger } = store
  const find = terms => store.searchText(terms)
  const capUsd = monthlyCapUsd(env)
  const slower = Number(env.EGDESK_DEV_WIKI_DECISION_TIMEOUT_MS)
  const callMs = slower >= 1 && slower < SELECT_LIMITS.callMs ? Math.floor(slower) : SELECT_LIMITS.callMs
  // 훅으로 건너가는 것은 단계 이름뿐이다. 질문·모델 답·장부 번호·실패 본문은 넘기지 않는다.
  const report = (event, kind) => {
    try { observe?.(event, kind) } catch { /* 보조 계측이 선택과 비용 정산을 바꾸지 않는다. */ }
  }

  /** 물음 하나. 자리를 잡고, 보내고, 쓴 값을 적는다. 답이 없으면 까닭을 던진다. late는 앞서 한 말을 다시 묻는 것이라 이번 말의 단계로 알리지 않는다. */
  async function ask(kind, body, until, signal, late = false) {
    const mark = late ? () => {} : report
    const refuse = code => Object.assign(new Error(code), { code })
    const same = late ? null : sameQuestion({ store, delivery, channel }, kind, body)
    const wanted = { kind, estimate: estimateOf(body), optional: ['classify_turn', 'review_answer', 'asked_before'].includes(kind), capUsd }
    // 훅마다 세는 집계에서는 물어서 답을 받은 것과 같다. 실제로 보낸 수와 값은 장부에만 적힌다.
    const reuse = given => { mark('attempted', kind); mark('answered', kind); return given }
    const before = same?.answer()
    if (before) return reuse(before)
    let { id, code } = until - now() < 1 ? { code: 'timeout' } : ledger.reserve({ ...wanted, id: same?.key })
    if (code === 'duplicate') {
      const shared = await same.wait(ledger, until, now)
      if (shared) return reuse(shared)
      // 앞의 물음은 답을 받지 못하고 끝났다. 이번에 새로 묻는다.
      ;({ id, code } = until - now() < 1 ? { code: 'timeout' } : ledger.reserve(wanted))
    }
    const timeoutMs = Math.min(callMs, until - now())
    if (code) {
      mark('blocked', kind)
      throw refuse(code)
    }
    const started = now()
    mark('attempted', kind)
    let answer
    try {
      answer = await askDecision(env, { v: 1, timeoutMs, ...body }, { timeoutMs, signal })
      if (answer.ok && answer.model !== SELECT_MODEL) answer = { ...answer, ok: false, dispatched: true, code: 'format' }
    } catch (error) {
      mark('unconfirmed', kind)
      throw error
    }
    // 비용 쪽은 전송 여부를 모르면 보수적으로 청구를 가정한다. 이는 전송 증거가 아니다.
    const meteredFormatError = answer.code === 'format' && Number.isSafeInteger(answer.usage?.inputTokens)
      && answer.usage.inputTokens >= 0
    mark(answer.ok ? 'answered' : answer.dispatched === false ? 'blocked'
      : meteredFormatError ? 'invalidReply' : 'unconfirmed', kind)
    // 같은 것을 묻고 기다리는 훅이 있다. 끝났다고 적기 전에 답부터 적는다.
    if (answer.ok) same?.keep(answer)
    ledger.settle(id, { inputTokens: answer.usage?.inputTokens, cachedTokens: answer.usage?.cachedTokens, code: answer.ok ? null : answer.code, dispatched: answer.ok || answer.dispatched, estimated: answer.estimatedTokens, model: answer.model, latencyMs: now() - started })
    if (!answer.ok) throw refuse(answer.code)
    return answer
  }

  /** 일마다 따로 매긴 쪽의 차례. 목차는 한 번만 싣고 한 번에 묻는다. */
  async function rankForEach(kind, pages, works, until, signal) {
    const catalog = catalogOf(pages)
    if (!catalog.length) return works.map(() => [])
    const { picks } = await ask(kind, { stage: 'plan', pages: catalog.map(entry), works }, until, signal)
    const groups = Math.ceil(catalog.length / SELECT_LIMITS.group)
    if (picks.length !== works.length * groups) throw Object.assign(new Error('format'), { code: 'format' })
    return works.map((_, i) => rankPicks(picks.slice(i * groups, (i + 1) * groups), catalog.map(item => item.page)))
  }

  /** 맡은 일의 후보. 화면 일을 하는 방법을 적은 쪽은 맡긴 글과 낱말이 겹치지 않아 가까운 쪽에 들지 못한다. 늘 넣고 모델이 가리게 한다. */
  const nearWork = (pages, asked) => [...new Set([...pages.filter(page => SCREEN_GUIDES.includes(page.id)), ...nearPages(pages, asked, find)])]
  /** 디자인 스킬을 쓰라는 쪽은 일의 내용을 적은 쪽들에 확률을 내주어, 꼭 맞는 일에서도 값이 낮다. 문턱을 따로 둔다. */
  const enough = (item, floor) => item.score >= (item.page.id === SKILL_GUIDE ? SELECT_LIMITS.skillFloor : floor)

  /**
   * 번호를 매긴 일이 여럿인 글. 일마다 가장 맞는 쪽 하나씩이 먼저고, 글 전체에 맞는 쪽이 그 뒤다. 한 물음에 답이 하나라, 전체만 물으면 한 가지 일의 쪽만 온다.
   * 일 하나만 떼어 물으면 앞뒤를 몰라 엉뚱한 쪽을 고르기도 한다. 그런 쪽은 글 전체에는 거의 걸리지 않으므로 뺀다. 길어서 가운데를 덜고 물은 글에는 대지 않는다.
   */
  async function pickForEach({ pages, answers, work, tasks, until, signal }) {
    const near = [...nearWork(pages, [[work, SELECT_LIMITS.near], ...tasks.map(text => [text, SELECT_LIMITS.nearPlan])]), ...answers]
    const [whole, ...each] = await rankForEach('delegate', near, [work, ...tasks].map(text => forModel(text, 2000)), until, signal)
    const given = whole.reduce((sum, item) => sum + item.score, 0)
    const fits = new Set(whole.filter(item => work.length > 2000 || item.score >= given * SELECT_LIMITS.tasksShare).map(item => item.page.id))
    const best = each.map(([first]) => first).filter(item => fits.has(item?.page.id))
    const skill = each.flatMap(list => list.filter(item => item.page.id === SKILL_GUIDE))
    return [...new Set([...best, ...whole, ...skill].filter(item => enough(item, SELECT_LIMITS.tasksFloor)).map(item => item.page.id))]
  }

  return {
    async reviewAnswer({ latestMessage, paragraphs, rules, earlierMessages, background, at, terms, previousAnswer, until = now() + 5300, signal }) {
      const review = async more => (await ask('review_answer', {
        stage: 'review', latestMessage, paragraphs, rules, earlierMessages, background, at, terms, ...more,
      }, until, signal)).review
      try {
        // 직전 답을 모르는 앞선 판의 앱은 묻기 전에 요청을 통째로 거절한다. 그때는 직전 답 없이 묻는다.
        return await (previousAnswer ? review({ previousAnswer }).catch(error => { if (error.code !== 'invalid_request') throw error; return review() }) : review())
      } catch { return null }
    },

    /** 띄우려는 물음마다 사용자가 이미 준 답(said의 자리)과 같은 것을 묻고 있는 카드(waiting의 자리). 답을 못 받으면 null이다. */
    async askedBefore({ cards, said, waiting, at, until = within(3000), signal }) {
      try {
        const answer = await ask('asked_before', { stage: 'asked', cards, said, waiting, at }, until, signal)
        return answer.cards.length === cards.length ? answer.cards : null
      } catch { return null }
    },

    /** 질문에 필요한 쪽의 id. 아무 쪽도 필요 없으면 빈 목록이다. answers는 위키 쪽이 아닌 후보(사용자가 다른 대화의 카드에서 고른 답, 물을 때 읽어 붙이는 글)이고, 쪽의 자리를 빼앗지 않게 따로 센다. */
    async pick({ pages, answers = [], talk, until = within(SELECT_LIMITS.totalMs), signal, calibrated = false, groundedIds = [] }) {
      if (talk.externalBlocked) throw Object.assign(new Error('secret_blocked'), { code: 'secret_blocked' })
      const around = [talk.replyingTo, answerRead(talk), ...(talk.earlierMessages ?? [])].filter(Boolean).join('\n')
      const { always, imported } = splitImported(pages)
      const titled = imported.length > SELECT_LIMITS.titles ? splitImported(nearPages(pages, [[talk.latestMessage, SELECT_LIMITS.titles - SELECT_LIMITS.near], [around, SELECT_LIMITS.near]], find)).imported : imported
      const catalog = [...[...catalogOf(always), ...titled.map(page => ({ page, text: page.title }))].slice(0, SELECT_LIMITS.pages - answers.length), ...catalogOf(answers)]
      if (!catalog.length) return []
      const context = present({ earlierMessages: talk.earlierMessages, previousAnswer: answerRead(talk), replyingTo: talk.replyingTo, latestMessage: talk.latestMessage })
      const first = await ask('pick_s1', { stage: 'catalog', pages: catalog.map(entry), ...context }, until, signal)
      const blocks = talk.speech?.replyBlocks ?? []
      const replies = blocks.length >= 2 && blocks.length <= TALK_LIMITS.replies ? blocks.map(({ quote, reply }) => ({ quote: forModel(quote, TALK_LIMITS.reply), reply: forModel(reply, TALK_LIMITS.reply) })) : []
      const most = blocks.length >= 2 ? SELECT_LIMITS.shortlistReplies : SELECT_LIMITS.shortlist, given = new Set(answers)
      // 까닭을 모은 쪽은 제목에 기능의 이름이 없어, 제목만 보는 1차에서 스물다섯째에서 백일흔째로 밀렸다(12/30). 까닭을 묻는 말이면 차례와 상관없이 함께 읽힌다.
      // 이런 쪽이 늘어도 다른 쪽이 읽힐 자리를 지키게 셋까지만 이렇게 더하고, 나머지는 차례대로 겨룬다.
      const reasons = reasonPages(pages, talk.latestMessage).slice(0, SELECT_LIMITS.reasons)
      const ranked = rankPicks(first.picks, catalog.map(item => item.page)).map(item => item.page).filter(page => !reasons.includes(page))
      const extra = ranked.slice(0, most).filter(page => given.has(page)).slice(0, SELECT_LIMITS.answers)
      // 앱의 중계는 본문을 한 번에 열여섯까지만 받고, 넘으면 물음을 통째로 거절한다.
      const room = Math.min(most, SELECT_LIMITS.shortlistReplies - extra.length - reasons.length)
      const shortlist = [...ranked.filter(page => !given.has(page)).slice(0, room), ...extra, ...reasons]
      const second = await ask('pick_s2', { stage: 'body', pages: shortlist.map(page => opening(page, talk.latestMessage)), ...context, ...present({ replies }) }, until, signal)
      const needed = neededPages(second.picks, shortlist.map(page => page.id))
      // 붙일 자리가 모자라면 뒤에 선 쪽은 다음 말로 밀린다. 차례 밖에서 더한 쪽이 가장 맞는다고 나오면 맨 앞에 세운다.
      const weight = id => Math.max(...second.picks.map(pick => pick.pages[id]))
      const best = reasons.map(page => page.id).find(id => needed.includes(id) && needed.every(other => weight(id) >= weight(other)))
      const chosen = best ? [best, ...needed.filter(id => id !== best)] : needed
      const grounded = new Set(groundedIds)
      return calibrated ? [...new Set([...pages.filter(page => page.pinned && grounded.has(page.id)).map(page => page.id), ...chosen])] : chosen
    },

    /**
     * 하위 작업자에게 맡기는 일이나 직접 찾는 말에 필요한 쪽의 id. 직접 찾을 때는 늘 붙는 쪽도 답이 될 수 있다.
     * said는 일을 맡긴 대화에서 사람이 최근에 한 말이고, read는 그 마지막 말을 할 때 읽고 있던 답이다. 중계의 칸은 그대로 두고 맡긴 글 끝에 덧붙인다.
     * 글이 길면 그것만으로 무슨 일인지 알 수 있으므로 덧붙이지 않는다. 맡긴 대화에서 하던 다른 이야기가 고르기를 끌고 간다.
     */
    async pickForWork({ pages, answers = [], work: given, said: heard = [], read: seen = '', search = false, until = within(SELECT_LIMITS.workMs), signal }) {
      if (privateDecisionText(given)) throw Object.assign(new Error('secret_blocked'), { code: 'secret_blocked' })
      const work = search ? given : withoutPreface(given)
      const tasks = search ? [] : tasksIn(work).slice(0, SELECT_LIMITS.tasks)
      if (tasks.length) return pickForEach({ pages, answers, work, tasks, until, signal })
      const [said, read] = work.length > SELECT_LIMITS.talkWithin ? [[], ''] : [heard, seen]
      const asked = [[work, SELECT_LIMITS.near], [[...said, read].join('\n'), SELECT_LIMITS.nearContext]]
      const catalog = catalogOf([...(search ? nearPages(pages, asked, find) : nearWork(pages, asked)), ...answers], { pinned: search })
      if (!catalog.length) return []
      const around = said.length ? `\n\nWhat the user said lately in the conversation that hands out this work, oldest first:\n${said.map(text => `- ${text}`).join('\n')}${read && `\n\nThe answer the user was reading when saying the last of these:\n${read}`}` : ''
      const { picks } = await ask(search ? 'search' : 'delegate', { stage: 'delegate', pages: catalog.map(entry), work: forModel(work, TALK_LIMITS.message - around.length) + around }, until, signal)
      return rankPicks(picks, catalog.map(item => item.page)).filter(item => (search ? item.score >= SELECT_LIMITS.workFloor : enough(item, SELECT_LIMITS.workFloor))).map(item => item.page.id)
    },

    async preparePlan({ pages, items, until = within(SELECT_LIMITS.workMs) }) {
      const works = items.map(item => forModel(item, 2000))
      const ranked = await rankForEach('plan', nearPages(pages, works.map(item => [item, SELECT_LIMITS.nearPlan]), find), works, until)
      return ranked.map(list => list.filter(item => item.score >= SELECT_LIMITS.workFloor).map(item => item.page.id))
    },

    /** 이번 말이 바로잡음인지, 앞 답에 어떤 반응인지. 새로 쓴 글이 없거나 답을 못 받으면 null이다. late면 앞서 한 말을 다시 묻는다. */
    async readTurn({ talk, turnNo = 1, until = within(SELECT_LIMITS.totalMs), signal, late = false }) {
      if (talk.externalBlocked) return null
      const own = talk.speech.pieces.filter(piece => piece.kind === 'own')
      if (!own.length) return null
      const pieces = (talk.speech.pieces.length > TALK_LIMITS.pieces ? own.slice(0, TALK_LIMITS.pieces) : talk.speech.pieces).map(piece => ({ kind: piece.kind, text: forModel(piece.text.trim(), TALK_LIMITS.answer) }))
      const base = { stage: 'turn', turnNo, pieces, ...present({ previousAnswer: answerRead(talk), replyingTo: talk.replyingTo,
        topicMessages: talk.topicMessages, latestMessage: forModel(talk.speech.ownText, TALK_LIMITS.message) }) }
      const treeExtras = present({ topicTree: talk.topicTree, turnPairs: talk.turnPairs })
      const hasTree = Object.keys(treeExtras).length > 0
      try {
        const { turn } = await ask('classify_turn', hasTree ? { ...base, ...treeExtras } : base, until, signal, late)
        return turn
      } catch (error) {
        if (hasTree && (error?.status === 400 || error?.code === 'invalid_request')) {
          try {
            const { turn } = await ask('classify_turn', base, until, signal, late)
            return turn
          } catch { return null }
        }
        return null
      }
    },
  }
}
