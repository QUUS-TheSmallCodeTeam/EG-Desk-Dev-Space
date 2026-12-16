import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'

// L1 c21, owner decision (2), provisional: POST /chat/room-account { clientThreadId, engineProfileId } switches THIS room to another account of
// its engine (the runtime's switchRoomAccount: same room, new native thread on the next message). Off (404) unless EGDESK_ROOM_ACCOUNT=on.
// Loopback JSON only. The answer is closed: { status, clientThreadId, engineProfileId } or { status: 'refused', code }.
export const ROOM_ACCOUNT_PATH = '/chat/room-account'
const PUBLIC_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/
const ALLOWED_KEYS = new Set(['clientThreadId', 'engineProfileId'])
const CONTROL_CHAR = /[\u0000-\u001f\u007f]/
const validFieldId = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !CONTROL_CHAR.test(value) && value.isWellFormed()
export function createRoomAccountHttpHandler({ chat, enabled = () => false, port = 39218 } = {}) {
  if (!chat) throw new TypeError('chat is required')
  return async (req, res, url) => {
    if (url.pathname !== ROOM_ACCOUNT_PATH) return false
    const reply = (code, body) => { if (!res.destroyed && !res.writableEnded && !res.headersSent) sendJson(res, code, body); return true }
    if (!guardBridgeRequest(req, port)) return reply(403, { status: 'refused', code: 'LOOPBACK_REQUIRED' })
    let on = false
    try { on = enabled() === true } catch { on = false }
    if (!on) return reply(404, { status: 'off' })
    if (req.method !== 'POST') {
      if (!res.destroyed && !res.writableEnded && !res.headersSent) res.setHeader?.('Allow', 'POST')
      return reply(405, { status: 'refused', code: 'POST_REQUIRED' })
    }
    if (url.search) return reply(400, { status: 'refused', code: 'INVALID' })
    const contentType = typeof req.headers?.['content-type'] === 'string' ? req.headers['content-type'] : ''
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return reply(415, { status: 'refused', code: 'JSON_REQUIRED' })
    let body
    try { body = await readJsonBody(req, { maxBytes: 2048 }) } catch (error) {
      if (error?.code === 'BODY_TOO_LARGE') return reply(413, { status: 'refused', code: 'BODY_TOO_LARGE' })
      return reply(400, { status: 'refused', code: 'INVALID' })
    }
    if (!body || typeof body !== 'object' || Array.isArray(body) || ![Object.prototype, null].includes(Object.getPrototypeOf(body)) || Object.keys(body).some(k => !ALLOWED_KEYS.has(k))) {
      return reply(400, { status: 'refused', code: 'INVALID' })
    }
    const clientThreadId = Object.hasOwn(body, 'clientThreadId') ? body.clientThreadId : undefined
    const engineProfileId = Object.hasOwn(body, 'engineProfileId') ? body.engineProfileId : undefined
    if ((clientThreadId !== undefined && !validFieldId(clientThreadId)) || (engineProfileId !== undefined && engineProfileId !== null && !validFieldId(engineProfileId))) {
      return reply(400, { status: 'refused', code: 'INVALID' })
    }
    try {
      const out = await chat.switchRoomAccount({ clientThreadId, engineProfileId })
      if (!out || typeof out !== 'object') return reply(500, { status: 'refused', code: 'FAILED' })
      return reply(200, { status: out.status, clientThreadId: out.clientThreadId, engineProfileId: out.engineProfileId })
    } catch (error) {
      const code = typeof error?.code === 'string' && PUBLIC_ERROR_CODE.test(error.code) ? error.code : 'FAILED'
      const http = Number.isInteger(error?.httpStatus) ? error.httpStatus : Number.isInteger(error?.status) ? error.status : 409
      return reply(http >= 400 && http < 600 ? http : 409, { status: 'refused', code })
    }
  }
}
