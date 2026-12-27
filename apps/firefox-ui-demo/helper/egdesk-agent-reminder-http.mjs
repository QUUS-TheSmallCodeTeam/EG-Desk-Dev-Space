// Flag EGDESK_AGENT_REMINDERS (default off): the routes of the reminders an Agent keeps. The bridge makes this handler only while the switch is on; off, these paths are as unknown as any other.
// GET  /chat/reminders[?agentId=&projectId=&clientThreadId=&status=pending] → { ok, reminders } (the earliest first, at most 100)
// POST /chat/reminders/propose { text, now?, tzOffsetMin? }                 → { ok, proposal, notice? }; reads the words only and keeps nothing
// POST /chat/reminders { agentId, projectId?, clientThreadId, conversationId?, dueAt, tzOffsetMin?, summary, sourceMessageId? } → 201 { ok, reminder }: only after the person pressed the button
// POST /chat/reminders/:id/cancel                                          → { ok, reminder }; 404 when there is none, 409 when it no longer waits
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { workflowStoreError } from './egdesk-workflow-store.mjs'

const BASE = '/chat/reminders'
const CANCEL = /^\/chat\/reminders\/(rem-[0-9a-f-]{1,76})\/cancel$/
const QUERY = ['agentId', 'projectId', 'clientThreadId', 'status']
const PROPOSE = ['text', 'now', 'tzOffsetMin']
const CREATE = ['agentId', 'projectId', 'clientThreadId', 'conversationId', 'dueAt', 'tzOffsetMin', 'summary', 'sourceMessageId']
const invalid = message => workflowStoreError('INVALID_REMINDER', message, 400)
const only = (names, allowed) => { if (names.some(name => !allowed.includes(name)) || new Set(names).size !== names.length) throw invalid('Unexpected field in a reminder request') }

/** Bridge mount: `if (await handle(req, res, url)) return`. */
export function createAgentReminderHttpHandler({ service, port }) {
  async function answer(req, url) {
    const { pathname } = url, body = async allowed => { const given = await readJsonBody(req); only(Object.keys(given), allowed); return given }
    if (req.method === 'GET' && pathname === BASE) {
      only([...url.searchParams.keys()], QUERY)
      return [200, { reminders: service.list(Object.fromEntries([...url.searchParams].filter(([, value]) => value !== ''))) }]
    }
    if (req.method === 'POST' && pathname === `${BASE}/propose`) {
      const { proposal, notice } = service.propose(await body(PROPOSE))
      return [200, { proposal, ...(notice ? { notice } : {}) }]
    }
    if (req.method === 'POST' && pathname === BASE) return [201, { reminder: (await service.create(await body(CREATE))).reminder }]
    const cancel = req.method === 'POST' ? CANCEL.exec(pathname) : null
    if (cancel) { await body([]); return [200, { reminder: service.cancel(cancel[1]) }] }
    throw workflowStoreError('REMINDER_ROUTE_NOT_FOUND', 'Unknown reminder endpoint', 404)
  }
  return async (req, res, url) => {
    if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) return false
    if (!guardBridgeRequest(req, typeof port === 'function' ? port() : port)) {
      sendJson(res, 403, { ok: false, code: 'REMINDER_LOOPBACK_REQUIRED', error: 'Untrusted reminder request origin' })
      return true
    }
    try {
      const [status, data] = await answer(req, url)
      sendJson(res, status, { ok: true, ...data })
    } catch (error) {
      const known = typeof error?.code === 'string' && Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus <= 599
      const failed = 'The reminder request could not be completed'
      sendJson(res, known ? error.httpStatus : 500, { ok: false, code: known ? error.code : 'REMINDER_ERROR', error: known ? publicText(extractErrorText(error), 2000) || failed : failed })
    }
    return true
  }
}
