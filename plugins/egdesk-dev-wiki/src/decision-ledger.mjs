// 결정 모델에 쓴 값의 장부. 보내기 전에 가장 큰 값으로 자리를 잡아 두고, 끝나면 실제 값으로 바꾼다.
// 훅은 여러 개가 겹쳐 돌므로 더하기와 적기를 한 거래로 한다. 말이나 쪽의 글, 열쇠는 적지 않는다.
import { randomUUID } from 'node:crypto'
import { transaction } from './schema.mjs'

export const PRICE_PER_1M_USD = 0.1
export const MONTHLY_USD_CAP = 5
/** 요청 하나가 쓸 수 있는 가장 큰 입력. 모델의 한도이기도 하다. */
export const RESERVE_TOKENS = 262_144
/** 꼭 필요하지 않은 물음은 한도의 이만큼까지만 쓴다. 남은 몫은 쪽 고르기가 쓴다. */
const OPTIONAL_SHARE = 0.8
/** 훅은 10초 안에 끝난다. 이보다 오래 잡혀 있는 자리는 훅이 죽어 끝을 적지 못한 것이다. */
const ABANDONED_MS = 60_000
/** 공급자가 일을 하지 않고 돌려보낸 까닭. 돈이 들지 않는다. */
const FREE = new Set(['invalid_key', 'no_credit', 'spend_limit_reached', 'rate_limited', 'invalid_request'])

export const monthlyCapUsd = (env = process.env) => {
  const cap = Number(env.EGDESK_DEV_WIKI_MONTHLY_USD_CAP)
  return env.EGDESK_DEV_WIKI_MONTHLY_USD_CAP?.trim() && Number.isFinite(cap) && cap >= 0 ? Math.min(cap, MONTHLY_USD_CAP) : MONTHLY_USD_CAP
}
const usd = tokens => (tokens * PRICE_PER_1M_USD) / 1e6
const isTokenCount = value => Number.isSafeInteger(value) && value >= 0
const SPENT = "SUM(CASE status WHEN 'reserved' THEN reserved_tokens WHEN 'unmetered' THEN reserved_tokens WHEN 'settled' THEN input_tokens ELSE 0 END)"

export function createDecisionLedger(db, now = Date.now) {
  const iso = (at = now()) => new Date(at).toISOString()
  const month = () => iso().slice(0, 7)

  /** 보내도 되면 { id }, 안 되면 { code }. optional은 없어도 되는 물음이다. */
  function reserve({ id = randomUUID(), kind, estimate, optional = false, capUsd = MONTHLY_USD_CAP }) {
    const cap = Math.round((capUsd / PRICE_PER_1M_USD) * 1e6) * (optional ? OPTIONAL_SHARE : 1)
    return transaction(db, () => {
      if (db.prepare('SELECT 1 FROM decision_ledger WHERE request_id = ?').get(id)) return { code: 'duplicate' }
      db.prepare("UPDATE decision_ledger SET status = 'unmetered', error_code = 'abandoned', cost_usd = reserved_tokens * price_per_1m_usd / 1e6, settled_at = ? WHERE status = 'reserved' AND created_at < ?").run(iso(), iso(now() - ABANDONED_MS))
      const spent = db.prepare(`SELECT ${SPENT} AS tokens FROM decision_ledger WHERE month = ?`).get(month()).tokens ?? 0
      const valid = isTokenCount(estimate)
      const code = !valid ? 'invalid_request' : estimate > RESERVE_TOKENS ? 'input_too_large'
        : spent + RESERVE_TOKENS > cap ? 'budget_exceeded' : null
      db.prepare('INSERT INTO decision_ledger (request_id, month, kind, status, reserved_tokens, estimated_tokens, error_code, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, month(), kind, code ? 'denied' : 'reserved', RESERVE_TOKENS, valid ? estimate : 0, code, iso(), code ? iso() : null)
      return code ? { code } : { id }
    })
  }

  /** 이만큼(ms) 안에 보내 놓고 아직 답을 기다리는 물음인지. */
  const isOpen = (id, withinMs) => db.prepare('SELECT status FROM decision_ledger WHERE request_id = ? AND created_at >= ?').get(id, iso(now() - withinMs))?.status === 'reserved'

  /** 사용량을 모르는 전송은 예약액을 유지한다. 추정 토큰과 캐시 토큰은 비용과 별도로 기록한다. */
  function settle(id, { inputTokens, cachedTokens, code = null, dispatched = true, estimated, model = null, latencyMs = null }) {
    const known = isTokenCount(inputTokens)
    const status = known ? 'settled' : dispatched && !FREE.has(code) ? 'unmetered' : 'denied'
    const { estimated_tokens: guess } = db.prepare('SELECT estimated_tokens FROM decision_ledger WHERE request_id = ?').get(id)
    // 중계 추정치가 잘못됐으면 예약 때의 추정치를 쓴다. 둘 다 불명이면 예약량을 유지한다.
    const tokens = Math.min(RESERVE_TOKENS, [estimated, guess].find(isTokenCount) ?? RESERVE_TOKENS)
    const cached = known && isTokenCount(cachedTokens) && cachedTokens <= inputTokens ? cachedTokens : 0
    db.prepare("UPDATE decision_ledger SET status = ?, input_tokens = ?, estimated_tokens = ?, cost_usd = ?, model = coalesce(?, model), latency_ms = ?, error_code = ?, settled_at = ?, cached_tokens = ? WHERE request_id = ? AND status = 'reserved'")
      .run(status, known ? inputTokens : 0, tokens, usd(status === 'settled' ? inputTokens : status === 'unmetered' ? RESERVE_TOKENS : 0), model, latencyMs, code, iso(), cached, id)
  }

  /** 이번 UTC 달의 장부. requests는 전송 전 거절도 포함한 행 수다. 거절 기록만으로 전송 여부를 알 수 없다. */
  function summary() {
    const current = month()
    // 입력량이 확인된 형식 오류도 settled다. 오류 없이 끝난 응답만 세고, 목차와 본문은 각각 한 건으로 센다.
    const total = db.prepare(`
      SELECT count(*) AS requests, sum(input_tokens) AS input, sum(cached_tokens) AS cached, sum(estimated_tokens) FILTER (WHERE status = 'unmetered') AS estimated, sum(cost_usd) AS cost,
        count(*) FILTER (WHERE usable AND kind = 'classify_turn') AS turn,
        count(*) FILTER (WHERE usable AND kind IN ('pick_s1', 'pick_s2')) AS page,
        count(*) FILTER (WHERE usable AND kind IN ('delegate', 'plan')) AS work,
        count(*) FILTER (WHERE usable AND kind = 'search') AS search,
        count(*) FILTER (WHERE usable AND kind = 'review_answer') AS review,
        count(*) FILTER (WHERE usable AND kind = 'asked_before') AS asked,
        count(*) FILTER (WHERE status = 'denied') AS denied,
        count(*) FILTER (WHERE status = 'reserved') AS pending,
        count(*) FILTER (WHERE status = 'settled' AND error_code IS NOT NULL) AS failed,
        count(*) FILTER (WHERE error_code IS NOT NULL AND kind != 'classify_turn') AS fallbacks,
        (SELECT error_code FROM decision_ledger WHERE month = ? AND error_code IS NOT NULL AND kind != 'classify_turn'
          ORDER BY created_at DESC, rowid DESC LIMIT 1) AS lastFallbackReason
      FROM (SELECT *, status = 'settled' AND error_code IS NULL AS usable FROM decision_ledger WHERE month = ?)
    `).get(current, current)
    const { requests, turn, page, work, search, review, asked, denied, pending, failed } = total
    const usableResponses = turn + page + work + search + review + asked
    // 어림값만 남은 행과 용도를 모르는 과거 기록은 성공으로 간주하지 않는다.
    const unknown = requests - usableResponses - denied - pending - failed
    const newest = where => db.prepare(`SELECT kind, model, settled_at AS at, latency_ms AS latencyMs, error_code AS reason
      FROM decision_ledger WHERE settled_at IS NOT NULL AND ${where} ORDER BY settled_at DESC, rowid DESC LIMIT 1`).get() ?? null
    return {
      month: current, requests, ledgerRows: requests, usableResponses, usableByPurpose: { turn, page, work, ...(search && { search }), ...(review && { review }), ...(asked && { asked }) }, denied, unknown, pending, failed,
      inputTokens: total.input ?? 0, cachedTokens: total.cached ?? 0, estimatedTokens: total.estimated ?? 0, costUsd: Math.round((total.cost ?? 0) * 1e6) / 1e6,
      fallbackCount: total.fallbacks, lastFallbackReason: total.lastFallbackReason,
      lastResponse: newest("status = 'settled' AND error_code IS NULL"),
      lastOutcome: newest('1 = 1'),
    }
  }

  /** 마지막으로 답을 받은 뒤 이 까닭들로 거절됐으면 가장 최근의 까닭과 그 까닭으로 처음 거절된 때. 아니면 null. */
  const refused = codes => db.prepare(`SELECT error_code AS code, min(created_at) AS at FROM decision_ledger WHERE error_code IN (${codes.map(() => '?').join(', ')})
    AND created_at > coalesce((SELECT max(created_at) FROM decision_ledger WHERE status = 'settled' AND error_code IS NULL), '')
    GROUP BY error_code ORDER BY max(created_at) DESC LIMIT 1`).get(...codes) ?? null

  const prune = (days = 100) => db.prepare('DELETE FROM decision_ledger WHERE created_at < ?').run(iso(now() - days * 86_400_000))

  return { reserve, isOpen, settle, summary, refused, prune }
}
