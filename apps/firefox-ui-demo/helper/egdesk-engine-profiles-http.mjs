import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'

// SUB-11 Settings routes for Engine Profiles (loopback only):
//   GET    /settings/engine-profiles                      → { profiles, persisted }
//   POST   /settings/engine-profiles {engine, label}      → { profile, login, profiles }
//   POST   /settings/engine-profiles/active {engine, id}  → { profiles }   (refused while busy)
//   GET    /settings/engine-profiles/login-command?id=&method=  → { line, env, profileId, engine }
//   DELETE /settings/engine-profiles?id=                  → { profiles }
// Answers never carry a login folder path except in the login line itself,
// which the person runs in a Terminal card (the official CLI login).
const ROUTE = '/settings/engine-profiles'

export function createEngineProfilesHttpHandler({ profiles, busy = () => false, inUse = () => false, refresh = null, canAddAndLogin = null, onChange = () => {}, port = 39218 } = {}) {
  const store = () => (typeof profiles === 'function' ? profiles() : profiles)
  const list = () => ({ profiles: store().list(), persisted: store().writable === true })
  const changed = () => { try { onChange() } catch {} }
  return async (req, res, url) => {
    if (url.pathname !== ROUTE && !url.pathname.startsWith(`${ROUTE}/`)) return false
    if (!guardBridgeRequest(req, port)) {
      sendJson(res, 403, { code: 'SETTINGS_LOOPBACK_REQUIRED', error: 'Untrusted settings request origin' })
      return true
    }
    try {
      if (url.pathname === ROUTE && req.method === 'GET') { sendJson(res, 200, list()); return true }
      if (url.pathname === ROUTE && req.method === 'POST') {
        const body = await readJsonBody(req, { maxBytes: 2048 })
        const requireRunnable = body.intent === 'add-and-login'
        if (canAddAndLogin && (!requireRunnable || !canAddAndLogin(body.engine))) {
          sendJson(res, 409, { code: 'ENGINE_PROFILE_NOT_YET', error: 'A private login is not supported for this engine' })
          return true
        }
        const profile = store().add({ engine: body.engine, label: body.label, requireRunnable })
        changed()
        const login = profile.runnable ? store().loginCommand(profile.id) : null
        sendJson(res, 200, { profile, login: login && { line: login.line, env: login.env, engine: login.engine, profileId: login.profileId }, ...list() })
        return true
      }
      if (url.pathname === ROUTE && req.method === 'DELETE') {
        store().remove(url.searchParams.get('id'), { inUse })
        changed()
        sendJson(res, 200, list())
        return true
      }
      if (url.pathname === `${ROUTE}/active` && req.method === 'POST') {
        const body = await readJsonBody(req, { maxBytes: 1024 })
        store().setActive(body.engine, body.id, { busy })
        changed()
        sendJson(res, 200, list())
        return true
      }
      if (url.pathname === `${ROUTE}/refresh` && req.method === 'POST' && refresh) {
        const { id } = await readJsonBody(req, { maxBytes: 1024 })
        const profile = store().get(id)
        if (!profile?.owned || profile.engine !== 'codex' || !profile.runnable) {
          sendJson(res, 404, { code: 'ENGINE_PROFILE_NOT_FOUND', error: 'Unknown or unavailable Codex profile' })
          return true
        }
        sendJson(res, 200, { engine: await refresh(id) })
        return true
      }
      if (url.pathname === `${ROUTE}/login-command` && req.method === 'GET') {
        const login = store().loginCommand(url.searchParams.get('id'), url.searchParams.get('method') ?? undefined)
        sendJson(res, 200, { profileId: login.profileId, engine: login.engine, env: login.env, line: login.line })
        return true
      }
      sendJson(res, 405, { code: 'METHOD_NOT_ALLOWED', error: 'Unsupported engine profile request' })
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'SETTINGS_ERROR'
      sendJson(res, error?.httpStatus || 500, { code, error: publicText(extractErrorText(error), 300) || code })
    }
    return true
  }
}
