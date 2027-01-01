// 켜져 있는 EG-Desk의 로컬 브리지와 이야기하는 한 곳. 이 컴퓨터 안의 주소로만 보내고, 꺼져 있어도 오류가 아니다.
// - readBridge: 준비 상태와 카드 수만 읽는다. 카드 제목, 주소, 메모, 대화, Agent의 개인 기억은 묻지도 옮기지도 않는다.
// - askDecision: 결정 모델에 물을 자료를 앱에 맡기고 확률만 받는다. 열쇠는 앱에만 있고 여기에는 오지 않는다.
import http from 'node:http'
import { decisionWire } from './decision-privacy.mjs'

const TIMEOUT_MS = 1500
const MAX_BYTES = 4 * 1024 * 1024

/** 이 컴퓨터 안의 주소만 받는다. 아니면 null. */
export function bridgeOrigin(env = process.env) {
  const port = /^\d{1,5}$/.test(env.EGDESK_BRIDGE_PORT ?? '') ? env.EGDESK_BRIDGE_PORT : '39218'
  let url
  try { url = new URL(env.EGDESK_BRIDGE_URL || `http://127.0.0.1:${port}`) } catch { return null }
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.username && !url.password ? url.origin : null
}

/** 다른 프로그램의 설정에 적어 남길 주소. egdesk MCP의 isLoopbackOrigin과 같은 조건(포트 1024~65535, 경로 없음)으로 본다. 아니면 null. */
export function configuredOrigin(env = process.env) {
  const given = env.EGDESK_BRIDGE_URL?.trim().replace(/\/+$/, '') || `http://127.0.0.1:${env.EGDESK_BRIDGE_PORT}`
  const origin = bridgeOrigin({ EGDESK_BRIDGE_URL: given })
  const { port, pathname, search, hash } = origin ? new URL(given) : {}
  return port >= 1024 && pathname === '/' && !search && !hash ? origin : null
}

const because = reason => Object.assign(new Error(reason), { reason })

function getJson(url, signal) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { agent: false, signal }, response => {
      if (response.statusCode !== 200) { reject(because('unexpected_reply')); request.destroy(); return }
      const chunks = []
      let size = 0
      response.on('data', chunk => {
        size += chunk.length
        if (size > MAX_BYTES) { reject(because('unexpected_reply')); request.destroy(); return }
        chunks.push(chunk)
      })
      response.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { reject(because('unexpected_reply')) } })
      response.on('error', reject)
    })
    request.on('error', reject)
  })
}

export async function readBridge(env = process.env) {
  const origin = bridgeOrigin(env)
  if (!origin) return { reachable: false, reason: 'not_loopback' }
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  const [health, desk] = await Promise.allSettled([getJson(`${origin}/health`, signal), getJson(`${origin}/v1/desk/current`, signal)])
  if (health.status === 'rejected') return { reachable: false, reason: signal.aborted ? 'timeout' : health.reason.reason ?? 'not_running' }
  if (health.value?.ok !== true) return { reachable: false, reason: 'unexpected_reply' }
  const { appServerReady, chatStorageReady, ontology, agentWiki } = health.value
  const cards = desk.value?.state?.cards
  return {
    reachable: true,
    ready: { appServer: appServerReady === true, chatStorage: chatStorageReady === true, ontology: ontology?.ready === true, agentWiki: agentWiki?.ready === true },
    desk: Array.isArray(cards)
      ? { generation: Number(desk.value.generation) || null, cards: cards.length, byType: Object.fromEntries(Object.entries(Object.groupBy(cards, card => (/^[a-z][a-z_-]{0,23}$/i.test(card?.type ?? '') ? card.type : 'other'))).map(([type, list]) => [type, list.length])) }
      : null,
  }
}

/** 보낸 자료가 바깥으로 나갔는지 모를 때는 나간 것으로 친다. 값을 적게 세는 것보다 낫다. */
const refused = (code, dispatched = true, extra = {}) => ({ ok: false, code, dispatched, ...extra })
const CODE = /^[a-z_]{1,40}$/
const isProbability = value => typeof value === 'number' && value >= 0 && value <= 1
const isTable = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(isProbability)
const isPlace = item => Number.isInteger(item?.sentence) && item.sentence >= 1 && item.sentence <= 200 && isProbability(item.probability)
const isReview = ({ allowedStop, left, unchecked, findings } = {}) => isProbability(allowedStop) && (left === undefined || isProbability(left)) &&
  (unchecked === undefined || isPlace(unchecked)) &&
  Array.isArray(findings) && findings.length <= 18 &&
  findings.every(item => item && ['rule', 'deferred', 'handoff', 'repeated_question', 'draft', 'delayed', 'unexplained_name'].includes(item.kind) &&
    isPlace(item) &&
    (item.kind !== 'rule' || (Number.isInteger(item.rule) && item.rule >= 0 && item.rule < 10)))
const isIndex = (value, most) => Number.isInteger(value) && value >= 0 && value < most
const isAsked = cards => Array.isArray(cards) && cards.length > 0 && cards.length <= 4 && cards.every(card => isProbability(card?.permission) &&
  (card.said === undefined || (isIndex(card.said, 32) && isProbability(card.probability) && isProbability(card.settled))) &&
  (card.waiting === undefined || (isIndex(card.waiting, 6) && isProbability(card.same))))
const isAnswer = value => Number.isSafeInteger(value.usage?.inputTokens) && typeof value.model === 'string' && (value.stage === 'turn'
  ? isProbability(value.turn?.fix) && isProbability(value.turn.miss1) && ['miss2', 'miss3', 'blame'].every(key => value.turn[key] === null || isProbability(value.turn[key])) && ['kind', 'strength'].every(key => value.turn[key] === null || isTable(value.turn[key]))
  : value.stage === 'review' ? isReview(value.review ?? undefined) : value.stage === 'asked' ? isAsked(value.cards)
    : Array.isArray(value.picks) && value.picks.length > 0 && value.picks.every(pick => isProbability(pick?.none) && isTable(pick.pages)))

/**
 * 앱의 중계에 물음 하나를 보낸다. 던지지 않고 늘 { ok: true, ... } 또는 { ok: false, code, dispatched }를 준다.
 * 앱이 기한을 지켜 답하지만, 앱이 멈춰 있을 수 있어 여기서도 조금 뒤에 끊는다.
 */
export function askDecision(env, body, { timeoutMs, signal }) {
  const origin = bridgeOrigin(env)
  if (!origin) return Promise.resolve(refused('not_loopback', false))
  const wire = decisionWire(body)
  if (!wire) return Promise.resolve(refused('secret_blocked', false))
  if (wire.length > 1024 * 1024) return Promise.resolve(refused('input_too_large', false))
  return new Promise(resolve => {
    const timer = setTimeout(() => done(refused('timeout')), timeoutMs + 250)
    const stop = () => done(refused('aborted'))
    const request = http.request(`${origin}/v1/decision/select`, { method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': wire.length } }, response => {
      const chunks = []
      let size = 0
      response.on('data', chunk => { if ((size += chunk.length) > MAX_BYTES) done(refused('unexpected_reply')); else chunks.push(chunk) })
      response.on('error', () => done(refused('unreachable')))
      response.on('end', () => {
        if (response.statusCode === 404) return done(refused('relay_off', false))
        let value
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return done(refused('unexpected_reply')) }
        if (value?.ok === true && value.stage === body.stage && isAnswer(value)) return done(value)
        const usage = Number.isSafeInteger(value?.usage?.inputTokens) ? { usage: value.usage } : {}
        if (value?.ok !== false || !CODE.test(value.code ?? '')) return done(refused('unexpected_reply', true, usage))
        done(refused(value.code, value.dispatched !== false, { ...usage, ...(Number.isSafeInteger(value.estimatedTokens) ? { estimatedTokens: value.estimatedTokens } : {}) }))
      })
    })
    function done(result) {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      resolve(result)
      request.destroy()
    }
    request.on('error', error => done(error.code === 'ECONNREFUSED' ? refused('bridge_not_running', false) : refused('unreachable')))
    if (signal?.aborted) return stop()
    signal?.addEventListener('abort', stop, { once: true })
    request.end(wire)
  })
}
