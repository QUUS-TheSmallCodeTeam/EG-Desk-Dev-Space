import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'

// SUB-11 Settings routes for Engine Profiles (loopback only):
//   GET    /settings/engine-profiles                      → { profiles, persisted }
//   POST   /settings/engine-profiles {engine, label}      → { profile, login, profiles }
//   POST   /settings/engine-profiles/active {engine, id}  → { profiles }   (refused while busy)
//   GET    /settings/engine-profiles/login-command?id=&method=  → { line, env, profileId, engine }
//   DELETE /settings/engine-profiles?id=                  → { profiles }
// Answers never carry a login folder path except in the login line itself,
// which the person runs in a Terminal card (the official CLI login).
const ROUTE = '/settings/engine-profiles'
const PUBLIC_CODE = /^[A-Z][A-Z0-9_]{1,63}$/

export function createEngineProfilesHttpHandler({ profiles, busy = () => false, inUse = () => false, refresh = null, canAddAndLogin = null, onChange = () => {}, port = 39218 } = {}) {
  const store = () => (typeof profiles === 'function' ? profiles() : profiles)
  const list = s => ({ profiles: s.list(), persisted: s.writable === true })
  const changed = () => { try { onChange() } catch {} }
  return async (req, res, url) => {
    if (!url || (url.pathname !== ROUTE && !url.pathname.startsWith(`${ROUTE}/`))) return false
    if (!guardBridgeRequest(req, port)) {
      sendJson(res, 403, { code: 'SETTINGS_LOOPBACK_REQUIRED', error: 'Untrusted settings request origin' })
      return true
    }
    try {
      const s = store()
      if (!s) {
        sendJson(res, 503, { code: 'ENGINE_PROFILES_UNAVAILABLE', error: 'Engine profiles are unavailable' })
        return true
      }
      if (url.pathname === ROUTE && req.method === 'GET') { sendJson(res, 200, list(s)); return true }
      if (url.pathname === ROUTE && req.method === 'POST') {
        const body = await readJsonBody(req, { maxBytes: 2048 })
        const intent = Object.hasOwn(body, 'intent') ? body.intent : undefined
        const engine = Object.hasOwn(body, 'engine') ? body.engine : undefined
        const label = Object.hasOwn(body, 'label') ? body.label : undefined
        const requireRunnable = intent === 'add-and-login'
        if (canAddAndLogin && (!requireRunnable || typeof engine !== 'string' || !canAddAndLogin(engine))) {
          sendJson(res, 409, { code: 'ENGINE_PROFILE_NOT_YET', error: 'A private login is not supported for this engine' })
          return true
        }
        const profile = s.add({ engine, label, requireRunnable })
        changed()
        const login = profile.runnable ? s.loginCommand(profile.id) : null
        sendJson(res, 200, { profile, login: login && { line: login.line, env: login.env, engine: login.engine, profileId: login.profileId }, ...list(s) })
        return true
      }
      if (url.pathname === ROUTE && req.method === 'DELETE') {
        const ids = url.searchParams.getAll('id')
        if (ids.length !== 1) {
          sendJson(res, 400, { code: 'INVALID_ENGINE_PROFILE_QUERY', error: 'Exactly one id parameter is required' })
          return true
        }
        s.remove(ids[0], { inUse })
        changed()
        sendJson(res, 200, list(s))
        return true
      }
      if (url.pathname === `${ROUTE}/active` && req.method === 'POST') {
        const body = await readJsonBody(req, { maxBytes: 1024 })
        const engine = Object.hasOwn(body, 'engine') ? body.engine : undefined
        const id = Object.hasOwn(body, 'id') ? body.id : undefined
        s.setActive(engine, id, { busy })
        changed()
        sendJson(res, 200, list(s))
        return true
      }
      if (url.pathname === `${ROUTE}/refresh` && req.method === 'POST' && refresh) {
        const body = await readJsonBody(req, { maxBytes: 1024 })
        const id = Object.hasOwn(body, 'id') ? body.id : undefined
        const profile = typeof id === 'string' ? s.get(id) : null
        if (!profile?.owned || profile.engine !== 'codex' || !profile.runnable) {
          sendJson(res, 404, { code: 'ENGINE_PROFILE_NOT_FOUND', error: 'Unknown or unavailable Codex profile' })
          return true
        }
        sendJson(res, 200, { engine: await refresh(id) })
        return true
      }
      if (url.pathname === `${ROUTE}/login-command` && req.method === 'GET') {
        const ids = url.searchParams.getAll('id')
        const methods = url.searchParams.getAll('method')
        if (ids.length !== 1 || methods.length > 1) {
          sendJson(res, 400, { code: 'INVALID_ENGINE_PROFILE_QUERY', error: 'Invalid login-command query parameters' })
          return true
        }
        const login = s.loginCommand(ids[0], methods[0] ?? undefined)
        sendJson(res, 200, { profileId: login.profileId, engine: login.engine, env: login.env, line: login.line })
        return true
      }
      const allowedMethods = url.pathname === ROUTE
        ? 'GET, POST, DELETE'
        : url.pathname === `${ROUTE}/active`
          ? 'POST'
          : url.pathname === `${ROUTE}/refresh` && refresh
            ? 'POST'
            : url.pathname === `${ROUTE}/login-command`
              ? 'GET'
              : null
      if (allowedMethods && !res.headersSent) res.setHeader?.('Allow', allowedMethods)
      sendJson(res, 405, { code: 'METHOD_NOT_ALLOWED', error: 'Unsupported engine profile request' })
    } catch (error) {
      const rawStatus = error?.httpStatus
      const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500
      const reviewed = status !== 500 && typeof error?.code === 'string' && PUBLIC_CODE.test(error.code)
      if (!reviewed) {
        sendJson(res, 500, { code: 'SETTINGS_ERROR', error: 'Engine profile request could not be completed' })
      } else {
        const cleanErr = publicText(maskSecrets(extractErrorText(error)), 300).toWellFormed()
        sendJson(res, status, { code: error.code, error: cleanErr || error.code })
      }
    }
    return true
  }
}
