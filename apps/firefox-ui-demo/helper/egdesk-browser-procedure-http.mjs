import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { procedureFlagOn } from './egdesk-browser-procedure.mjs'
import { procedureAutoOn } from './egdesk-browser-procedure-auto-store.mjs'
import { RECORDING_LIST } from './egdesk-recording-to-procedure.mjs'

// Round g (L59): /v1/procedures routes, loopback only. Flag off: 404 {status:'off'}.
//   GET /v1/procedures -> { procedures: [summary] }     GET /v1/procedures/:id -> { procedure }
//   POST /v1/procedures {procedure} or the procedure itself -> 201 { procedure }     PUT /v1/procedures/:id -> { procedure }
//   DELETE /v1/procedures/:id -> { status: 'deleted' }  POST /v1/procedures/capture {clientThreadId, cardId, runId?, name?} -> { draft } (409 {status:'empty'} when that run has no act)
//   round g2: GET /v1/procedures/runs?days=14[&clientThreadId=..&cardId=..] -> { runs: [{ runId, clientThreadId, cardId, startedAt, endedAt, stepCount, host, title, labels }] } newest first
// Flag EGDESK_BROWSER_PROCEDURE_AUTO (default off: the paths below are unknown ids, 404, and no answer above has `auto`). On, the list and one procedure also carry `auto` (how its runs went), and:
//   PUT /v1/procedures/:id { procedure, expectedRevision?, expectedUpdatedAt? } or a bare procedure with the same checks.
//   A mismatch returns 409 { ok: false, status: 'procedure-changed', error, procedure: { ...current, auto } }. The public auto view is nested at procedure.auto.
//   POST /v1/procedures/:id/suggestion/accept -> { procedure, auto } (409 {status:'no-suggestion'})      POST /v1/procedures/:id/suggestion/dismiss -> { status: 'dismissed', auto }
//   Both take an optional { suggestionId }. If that suggestion is no longer pending, 409 { ok: false, status: 'suggestion-changed', error }.
//   POST /v1/procedures/:id/stale/clear -> { status: 'cleared', auto }      GET /v1/procedures/recordings?limit=20 -> { recordings: [...] } newest first (egdesk-recording-to-procedure.mjs)
//   POST /v1/procedures/from-recording {recordingId, cardId?, name?} -> { draft, stats }, never saved (409 {status:'recording-active'} | {status:'empty', reason, stats}, 413 {status:'too-large'}, 422 {status:'corrupt'})
export const PROCEDURE_HTTP = Object.freeze({ base: '/v1/procedures', bodyBytes: 1024 * 1024 + 4096, talkBodyBytes: 64 * 1024, recordingBodyBytes: 64 * 1024 })
const ID = /^proc-[0-9a-f]{12,32}$/
const AUTO_ACT = /^(proc-[0-9a-f]{12,32})\/(suggestion\/accept|suggestion\/dismiss|stale\/clear)$/

export function createProcedureHttp({ service, enabled = () => procedureFlagOn(), port = 39218, talk = null, auto = () => procedureAutoOn(), recordings = null } = {}) {
  async function handle(req, res, url) {
    const base = PROCEDURE_HTTP.base
    if (!url || (url.pathname !== base && !url.pathname.startsWith(`${base}/`))) return false
    const reply = (code, body) => { if (res && !res.destroyed && !res.writableEnded && !res.headersSent) sendJson(res, code, body); return true }
    if (!guardBridgeRequest(req, port)) return reply(403, { status: 'refused', reason: 'loopback-required' })
    const allow = methods => { if (res && !res.destroyed && !res.writableEnded && !res.headersSent) res.setHeader?.('Allow', methods); return reply(405, { status: 'refused', reason: 'method' }) }
    const body = async (maxBytes = PROCEDURE_HTTP.bodyBytes) => {
      try { return await readJsonBody(req, { maxBytes }) } catch (error) { reply(error?.httpStatus === 413 ? 413 : error?.httpStatus === 415 ? 415 : 400, { status: 'invalid' }); return null }
    }
    const procedurePayload = data => (Object.hasOwn(data, 'procedure') && data.procedure && typeof data.procedure === 'object' && !Array.isArray(data.procedure) ? data.procedure : data)
    const result = (parsed, okCode) => parsed?.notFound ? reply(404, { status: 'not-found' })
      : parsed?.ok ? reply(okCode, { procedure: parsed.procedure }) : reply(400, { status: 'invalid', errors: parsed?.errors ?? [] })
    try {
      if (!(typeof enabled === 'function' ? enabled() : Boolean(enabled))) return reply(404, { status: 'off' })
      const svc = typeof service === 'function' ? service() : service
      if (!svc) return reply(503, { status: 'unavailable' })
      if (url.pathname.includes('//')) return reply(404, { status: 'not-found' })
      const sub = url.pathname.slice(base.length).replace(/^\/|\/$/g, ''), autoOn = auto() === true
      if (sub === '') {
        if (req.method === 'GET') return reply(200, { procedures: autoOn ? svc.listWithAuto() : svc.list() })
        if (req.method !== 'POST') return allow('GET, POST')
        const data = await body(); if (!data) return true
        return result(svc.save(procedurePayload(data)), 201)
      }
      if (sub === 'capture') {
        if (req.method !== 'POST') return allow('POST')
        const data = await body(); if (!data) return true
        if (typeof data.clientThreadId !== 'string' || typeof data.cardId !== 'string' || !data.clientThreadId || !data.cardId) return reply(400, { status: 'invalid', reason: 'thread-and-card' })
        if (data.name !== undefined && typeof data.name !== 'string') return reply(400, { status: 'invalid', reason: 'name' })
        if (data.runId !== undefined && (typeof data.runId !== 'string' || !data.runId)) return reply(400, { status: 'invalid', reason: 'runId' })
        const draft = svc.captureDraft({ clientThreadId: data.clientThreadId, cardId: data.cardId, runId: data.runId ?? null, name: data.name ?? null })
        return draft ? reply(200, { draft }) : reply(409, { status: 'empty' })
      }
      if (sub === 'runs') {
        if (req.method !== 'GET') return allow('GET')
        const rawDays = url.searchParams.get('days')
        let days
        if (rawDays !== null && rawDays !== '') {
          if (!/^[1-9]\d{0,5}$/.test(rawDays)) return reply(400, { status: 'invalid', reason: 'days' })
          days = Number(rawDays)
        }
        const clientThreadId = url.searchParams.get('clientThreadId') || null, cardId = url.searchParams.get('cardId') || null
        return reply(200, { runs: typeof svc.recentRuns === 'function' ? svc.recentRuns({ days, clientThreadId, cardId }) : [] })
      }
      // Flag EGDESK_PROCEDURE_BY_TALK (talk is null without it: these paths stay unknown ids, 404 as before):
      //   POST /v1/procedures/talk { message, clientThreadId, turn } and POST /v1/procedures/talk/answer { pendingId, answer, turn } -> { status: 'changed'|'ask'|'none', ... }
      //   GET /v1/procedures/talk/receipts?conversationId= -> { receipts: [{ runId, answerId, text }] }
      const talking = sub === 'talk' || sub === 'talk/answer' || sub === 'talk/receipts' || sub === 'talk/judgments'
        ? (typeof talk === 'function' ? talk() : talk) : null
      if (talking && (sub === 'talk' || sub === 'talk/answer')) {
        if (req.method !== 'POST') return allow('POST')
        const data = await body(PROCEDURE_HTTP.talkBodyBytes); if (!data) return true // messages are capped at 4000 characters
        try { return reply(200, await (sub === 'talk' ? talking.intent(data) : talking.answer(data))) } catch { return reply(200, { status: 'none' }) }
      }
      if (talking && sub === 'talk/receipts') {
        if (req.method !== 'GET') return allow('GET')
        return reply(200, { status: 'ok', receipts: talking.receipts(url.searchParams.get('conversationId') || '') })
      }
      // GET /v1/procedures/talk/judgments -> { judgments: [{ at, value, confidence, state, step, stepConfidence, stepState, status, result }] }: the last judgments, no message text.
      if (talking && sub === 'talk/judgments' && typeof talking.judgments === 'function') {
        if (req.method !== 'GET') return allow('GET')
        return reply(200, { status: 'ok', judgments: talking.judgments() })
      }
      if (autoOn && (sub === 'recordings' || sub === 'from-recording')) {
        const method = sub === 'recordings' ? 'GET' : 'POST'
        if (req.method !== method) return allow(method)
        const source = typeof recordings === 'function' ? recordings() : recordings
        if (!source) return reply(503, { status: 'unavailable' })
        if (sub === 'recordings') {
          const limit = url.searchParams.get('limit') || String(RECORDING_LIST.limit)
          if (!/^[1-9]\d{0,5}$/.test(limit)) return reply(400, { status: 'invalid', reason: 'limit' })
          return reply(200, { recordings: await source.list({ limit: Number(limit) }) })
        }
        const data = await body(PROCEDURE_HTTP.recordingBodyBytes); if (!data) return true
        for (const key of ['cardId', 'name']) if (data[key] !== undefined && typeof data[key] !== 'string') return reply(400, { status: 'invalid', reason: key })
        const made = source.draft({ recordingId: data.recordingId, cardId: data.cardId || null, name: data.name || null })
        if (made.ok) return reply(200, { draft: made.draft, stats: made.stats })
        if (made.reason === 'invalid') return reply(400, { status: 'invalid', reason: 'recordingId' })
        if (made.reason === 'not-found') return reply(404, { status: 'not-found' })
        if (made.reason === 'too-large') return reply(413, { status: 'too-large' })
        if (made.reason === 'corrupt') return reply(422, { status: 'corrupt' })
        return reply(409, made.reason === 'recording-active' ? { status: 'recording-active' } : { status: 'empty', reason: made.reason, stats: made.stats })
      }
      const [, own, act] = (autoOn && AUTO_ACT.exec(sub)) || []
      if (act) {
        if (req.method !== 'POST') return allow('POST')
        let done
        if (act === 'stale/clear') done = svc.clearStale(own)
        else {
          const data = await body(); if (!data) return true
          const { suggestionId } = data
          if (suggestionId !== undefined && (typeof suggestionId !== 'string' || !suggestionId.trim())) return reply(400, { status: 'invalid', reason: 'suggestionId' })
          done = act === 'suggestion/accept' ? svc.acceptSuggestion(own, suggestionId) : svc.dismissSuggestion(own, suggestionId)
        }
        if (done.notFound) return reply(404, { status: 'not-found' })
        if (done.suggestionChanged) return reply(409, { ok: false, status: 'suggestion-changed', error: 'The suggestion changed or is no longer pending.' })
        if (done.noSuggestion) return reply(409, { status: 'no-suggestion' })
        if (done.errors) return reply(400, { status: 'invalid', errors: done.errors })
        return reply(200, act === 'suggestion/accept' ? { procedure: done.procedure, auto: done.auto } : { status: act === 'stale/clear' ? 'cleared' : 'dismissed', auto: done.auto })
      }
      if (!ID.test(sub)) return reply(404, { status: 'not-found' })
      if (req.method === 'GET') { const procedure = svc.get(sub); return procedure ? reply(200, { procedure, ...(autoOn ? { auto: svc.getAutoMeta(sub) } : {}) }) : reply(404, { status: 'not-found' }) }
      if (req.method === 'PUT') {
        const data = await body(); if (!data) return true
        const procedure = procedurePayload(data)
        if (!autoOn) return result(svc.update(sub, procedure), 200)
        const checks = {}
        for (const key of ['expectedRevision', 'expectedUpdatedAt']) {
          // A wrapped procedure may carry its own checks. Never silently discard a conflicting one.
          if (data[key] !== undefined && procedure[key] !== undefined && data[key] !== procedure[key]) return reply(400, { status: 'invalid', reason: key })
          checks[key] = data[key] === undefined ? procedure[key] : data[key]
        }
        const done = svc.update(sub, procedure, checks)
        if (done.procedureChanged) return reply(409, { ok: false, status: 'procedure-changed',
          error: '그사이 다른 곳에서 절차가 바뀌어 저장하지 않았습니다. 최신 내용을 확인한 뒤 다시 저장해 주세요.', procedure: done.procedure })
        return result(done, 200)
      }
      if (req.method === 'DELETE') return svc.remove(sub) ? reply(200, { status: 'deleted' }) : reply(404, { status: 'not-found' })
      return allow('GET, PUT, DELETE')
    } catch {
      return reply(500, { status: 'error' })
    }
  }
  return { handle }
}
