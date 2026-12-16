import { chatError } from './codex-chat-values.mjs'
import { CODEX_ENGINE_PROFILE_ID } from './codex-engine-adapter.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'

function sanitizeAuthError(error) {
  if (!error || typeof error !== 'object') return error
  let rawMessage = ''
  try { rawMessage = typeof error.message === 'string' ? error.message : '' } catch { rawMessage = '' }
  if (!rawMessage) return error
  const cleaned = maskSecrets(rawMessage).toWellFormed()
  if (cleaned === rawMessage) return error
  try {
    error.message = cleaned
    return error
  } catch {
    const wrapped = new Error(cleaned)
    try { if (typeof error.code === 'string') wrapped.code = error.code } catch {}
    try { if (Number.isInteger(error.httpStatus)) wrapped.httpStatus = error.httpStatus } catch {}
    return wrapped
  }
}

// Existing chats authenticate their durable route, never the default or an
// untrusted hint. Agent resolution is enabled only for Chat send routes.
export function createChatEngineAuth({ chat, refreshCodexAccount, getCodexAuth }) {
  return async (rawBody = {}, rawOptions = {}) => {
    const body = rawBody && typeof rawBody === 'object' ? rawBody : {}
    const opts = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    const { useAgent = false, allowIsolated = useAgent === true, requireClientPair = false, profileRun } = opts
    const canIsolate = allowIsolated === true
    const route = verifyAccount => {
      const resolved = chat.requestEngineRoute
        ? chat.requestEngineRoute(body, { verifyAccount, useAgent: useAgent === true, requireClientPair: requireClientPair === true, profileRun })
        : { engineId: chat.requestEngine(body, { verifyAccount }), engineProfileId: null }
      if (!resolved || typeof resolved !== 'object' || typeof resolved.engineId !== 'string' || !resolved.engineId) {
        throw chatError('ENGINE_MISMATCH', 'Conversation engine route is invalid', 409)
      }
      return resolved
    }
    try {
      const { engineId, engineProfileId } = route(false)
      chat.assertEngineContext(body, engineId)
      const scopedCodex = engineId === 'codex' && engineProfileId != null && engineProfileId !== CODEX_ENGINE_PROFILE_ID
      if (scopedCodex) {
        if (!canIsolate) throw chatError('ENGINE_PROFILE_MISMATCH', 'This operation does not support isolated Codex profiles', 409)
        const adapter = chat.engines?.get?.(engineId)
        if (!adapter?.ensureReady) throw chatError('ENGINE_PROFILE_MISMATCH', 'The selected Codex profile is unavailable', 409)
        await adapter.ensureReady(engineProfileId)
      } else {
        chat.assertReady(engineId)
        if (engineId === 'codex') {
          await refreshCodexAccount()
          if (!getCodexAuth()?.isLoggedIn) throw chatError('LOGIN_REQUIRED', 'Codex ChatGPT login is required', 401)
          if (getCodexAuth()?.isLoggedIn !== true) throw chatError('LOGIN_REQUIRED', 'Codex ChatGPT login is required', 401)
        } else chat.engines.assertReady(engineId)
      }
      // Account refresh can invalidate a binding. Re-read and verify before
      // dispatch; do not retry against another engine/profile on any failure.
      const verified = route(true)
      if (verified.engineId !== engineId) throw chatError('ENGINE_MISMATCH', 'Conversation engine changed during authentication', 409)
      if (verified.engineProfileId !== engineProfileId) throw chatError('ENGINE_PROFILE_MISMATCH', 'Conversation profile changed during authentication', 409)
      return engineId
    } catch (error) {
      throw sanitizeAuthError(error)
    }
  }
}
