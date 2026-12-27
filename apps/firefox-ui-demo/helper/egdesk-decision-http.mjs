import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { DECISION_GEMINI_TIERS } from './egdesk-bridge-settings.mjs'
import { DECISION_ERROR_CODES } from './egdesk-decision-client.mjs'
import { decisionKeyCompany, validDecisionApiKey } from './egdesk-decision-credential.mjs'

const KNOWN_VERIFICATION_STATUSES = new Set(['verified', 'not_verified', 'unreachable', ...DECISION_ERROR_CODES])

// Gemini dual-slot API key tier selector (Z-GEMINI-DUAL-KEY; flag EGDESK_DECISION_GEMINI_TIER=on, default off).
// Off: nothing here is wired and GET /decision/status, POST/DELETE /decision/credential behave identically to before.
// On: paid ('gemini_paid') and free ('gemini_free') Gemini keys are stored separately, defaulting to 'paid' with manual
// one-click switching via GET/POST /decision/gemini-tier and strict fail-closed isolation (never falls back across tiers).
export const DECISION_GEMINI_TIER_FLAG = 'EGDESK_DECISION_GEMINI_TIER'
export const decisionGeminiTierEnabled = (env = process.env) => env?.[DECISION_GEMINI_TIER_FLAG] === 'on'
export const DECISION_GEMINI_TIER_PROVIDERS = Object.freeze(['gemini_paid', 'gemini_free'])

export function createDecisionGeminiTier(options = {}) {
  const { settings, paidStore, freeStore, verifyKey } = options && typeof options === 'object' ? options : {}
  if (!settings || !paidStore || !freeStore || typeof verifyKey !== 'function') {
    throw new TypeError('settings, paidStore, freeStore and verifyKey are required')
  }
  const stores = { gemini_paid: paidStore, gemini_free: freeStore }
  const keyView = store => {
    const saved = store.getApiKey() !== null
    return {
      saved,
      hint: saved ? store.hint() : null,
      source: saved ? (store.source === 'file' ? 'file' : 'saved') : null,
    }
  }
  return Object.freeze({
    tiers: DECISION_GEMINI_TIERS,
    get tier() { return settings.tier },
    get saved() { return settings.saved },
    get persisted() { return settings.persisted },
    save: tier => settings.save(tier),
    status: () => ({
      tier: settings.tier,
      saved: settings.saved,
      persisted: settings.persisted,
      tiers: [...DECISION_GEMINI_TIERS],
      keys: {
        paid: keyView(paidStore),
        free: keyView(freeStore),
      },
    }),
    store: provider => (typeof provider === 'string' && Object.hasOwn(stores, provider) ? stores[provider] : null),
    verify: provider => (typeof provider === 'string' && Object.hasOwn(stores, provider) ? verifyKey : null),
  })
}

// Local routes for the decision model key (Settings → 결정 모델 · OpenAI Decisions).
//   GET    /decision/status      → { configured, store, keyHint, savedAt, model, budget }
//   POST   /decision/credential  { apiKey } → verifies with one tiny request, then saves
//   DELETE /decision/credential  → removes the saved key
//   GET    /decision/mode        → { mode, saved, persisted, modes }
//   POST   /decision/mode        { mode: 'off'|'advisory'|'on' } → saves the choice
//   POST   /decision/warmup      { reason: 'composer' } → { action, why? } (c18, only when the idle warm-up is wired; closed words only; 404 otherwise)
// status also carries mode (null when no mode setting is wired).
// Same loopback/Origin guard as the other bridge routes. The key is accepted
// only in a POST body, is never echoed, and no response or log contains it.
// A key the provider authenticated but that has no usable balance (no_credit),
// is stopped by a spend or usage limit (spend_limit_reached)
// or is momentarily rate limited is saved and reported, so the person can
// claim credits later without typing it again. A key whose shape is plainly another company's
// (DECISION_KEY_IS_GEMINI, _OPENAI, _OTHER) is refused before anything is sent. With a key already saved, only a
// verified key replaces it (DECISION_KEY_NOT_REPLACED keeps the old one).

const SAVE_ON = new Set(['verified', 'no_credit', 'spend_limit_reached', 'rate_limited'])
const BODY_LIMIT = 4096
const ROUTES = new Set(['/decision/status', '/decision/credential', '/decision/mode', '/decision/warmup', '/decision/gemini-tier'])

// mode: the bridge-settings adapter { mode, saved, persisted, save(mode) } (optional).
// Revoke Board grants synchronously after each successful save, before returning status.
// onSettingsChanged is the existing notifier for the other Decisions surfaces.
export function createDecisionHttpHandler(options = {}) {
  // provider: the company of `store` ('openai' | 'gemini'), for the one key field of a screen without the provider block.
  const { store, verifyKey, provider = null, budget = null, model = null, mode = null, modes = ['off', 'advisory', 'on'], port = 39218, onSettingsChanged = () => {}, boardPresentation = null, warmup = null, providerUi = null, geminiTier = null } = options && typeof options === 'object' ? options : {}
  if (!store || typeof verifyKey !== 'function') throw new TypeError('store and verifyKey are required')
  const modeStatus = () => (mode ? { mode: mode.mode, saved: mode.saved, persisted: mode.persisted, modes: [...modes] } : null)
  const geminiTierStatus = () => (geminiTier ? geminiTier.status() : null)
  const status = () => ({ configured: store.getApiKey() !== null, store: store.status, keyHint: store.hint(), savedAt: store.savedAt(),
    model,
    ...(boardPresentation ? { boardRevision: boardPresentation.settingsRevision() } : {}),
    ...(warmup ? { warmup: warmup.stats() } : {}),
    ...(providerUi ? { providers: providerUi.status() } : {}), // L121 (flag EGDESK_DECISION_PROVIDER_UI): absent while off
    ...(geminiTier ? { geminiTier: geminiTierStatus() } : {}), // Z-GEMINI-DUAL-KEY (flag EGDESK_DECISION_GEMINI_TIER): absent while off
    budget: budget ? budget.snapshot() : null, mode: mode ? mode.mode : null })
  return async (req, res, url) => {
    if (!ROUTES.has(url.pathname)) return false
    if (!guardBridgeRequest(req, port)) { sendJson(res, 403, { error: 'Trusted loopback origin is required', code: 'DECISION_LOOPBACK_REQUIRED' }); return true }
    try {
      if (url.pathname === '/decision/warmup') {
        if (!warmup) { sendJson(res, 404, { error: 'Not found' }); return true }
        if (req.method !== 'POST') { sendJson(res, 405, { error: 'Use POST for the warm-up signal', code: 'METHOD_NOT_ALLOWED' }); return true }
        const body = await readJsonBody(req, { maxBytes: 256 })
        // only the closed word; the composer's text never comes here and is not read if it did
        if (!Object.hasOwn(body, 'reason') || body.reason !== 'composer') { sendJson(res, 400, { error: 'reason must be composer', code: 'DECISION_WARMUP_REASON' }); return true }
        sendJson(res, 200, warmup.trigger('composer'))
        return true
      }
      if (url.pathname === '/decision/mode') {
        if (!mode) { sendJson(res, 404, { error: 'Not found' }); return true }
        if (req.method === 'GET') { sendJson(res, 200, modeStatus()); return true }
        if (req.method !== 'POST') { sendJson(res, 405, { error: 'Use GET or POST for the decision mode', code: 'METHOD_NOT_ALLOWED' }); return true }
        const body = await readJsonBody(req, { maxBytes: BODY_LIMIT })
        if (!Object.hasOwn(body, 'mode') || !modes.includes(body.mode)) { sendJson(res, 400, { error: 'mode must be off, advisory or on', code: 'DECISION_MODE_INVALID' }); return true }
        const previousMode = mode.mode
        if (mode.save(body.mode) !== true) sendJson(res, 500, { error: 'The decision mode could not be saved', code: 'DECISION_MODE_NOT_SAVED', ...modeStatus() })
        else {
          boardPresentation?.invalidate()
          if (mode.mode !== previousMode) onSettingsChanged()
          sendJson(res, 200, modeStatus())
        }
        return true
      }
      if (url.pathname === '/decision/gemini-tier') {
        if (!geminiTier) { sendJson(res, 404, { error: 'Not found' }); return true }
        if (req.method === 'GET') { sendJson(res, 200, geminiTierStatus()); return true }
        if (req.method !== 'POST') { sendJson(res, 405, { error: 'Use GET or POST for the Gemini tier', code: 'METHOD_NOT_ALLOWED' }); return true }
        const body = await readJsonBody(req, { maxBytes: BODY_LIMIT })
        const allowed = Array.isArray(geminiTier.tiers) ? geminiTier.tiers : ['paid', 'free']
        if (!Object.hasOwn(body, 'tier') || !allowed.includes(body.tier)) { sendJson(res, 400, { error: 'tier must be paid or free', code: 'DECISION_GEMINI_TIER_INVALID' }); return true }
        if (geminiTier.save(body.tier) !== true) {
          sendJson(res, 500, { error: 'The Gemini tier could not be saved', code: 'DECISION_GEMINI_TIER_NOT_SAVED', ...geminiTierStatus() })
        } else {
          boardPresentation?.invalidate()
          onSettingsChanged()
          sendJson(res, 200, { ...status(), ...geminiTierStatus() })
        }
        return true
      }
      if (url.pathname === '/decision/status') {
        if (req.method !== 'GET') sendJson(res, 405, { error: 'Use GET for the decision model status', code: 'METHOD_NOT_ALLOWED' })
        else sendJson(res, 200, status())
        return true
      }
      if (req.method !== 'POST' && req.method !== 'DELETE') {
        sendJson(res, 405, { error: 'Use POST or DELETE for the decision credential', code: 'METHOD_NOT_ALLOWED' })
        return true
      }
      // L121 / Z-GEMINI-DUAL-KEY: with providerUi or geminiTier the credential routes name a provider (body.provider on POST, ?provider= on DELETE); without both, `store` and `verifyKey` as before.
      const body0 = req.method === 'POST' ? await readJsonBody(req, { maxBytes: BODY_LIMIT }) : null
      let target = { store, verifyKey, company: provider }
      if (providerUi || geminiTier) {
        const providerMsg = geminiTier && providerUi ? 'provider must be gemini, openai, gemini_paid or gemini_free'
          : providerUi ? 'provider must be gemini or openai'
            : 'provider must be gemini_paid or gemini_free'
        let rawWord
        if (req.method === 'POST') {
          rawWord = Object.hasOwn(body0, 'provider') ? body0.provider : undefined
        } else {
          const allProviders = url.searchParams.getAll('provider')
          if (allProviders.length > 1) { sendJson(res, 400, { error: providerMsg, code: 'DECISION_PROVIDER_INVALID' }); return true }
          rawWord = allProviders.length === 1 ? allProviders[0] : null
        }
        if (rawWord !== null && rawWord !== undefined && typeof rawWord !== 'string') {
          sendJson(res, 400, { error: providerMsg, code: 'DECISION_PROVIDER_INVALID' })
          return true
        }
        const word = rawWord ?? (providerUi ? providerUi.main : null)
        if (word !== null && word !== undefined) {
          const tierPicked = typeof word === 'string' ? (geminiTier?.store?.(word) ?? null) : null
          const picked = tierPicked || (typeof word === 'string' && providerUi ? providerUi.store(word) : null)
          if (!picked) {
            sendJson(res, 400, { error: providerMsg, code: 'DECISION_PROVIDER_INVALID' })
            return true
          }
          target = { store: picked, verifyKey: tierPicked ? geminiTier.verify(word) : providerUi.verify(word), company: word === 'openai' ? 'openai' : 'gemini' }
          if (picked.source === 'file') { sendJson(res, 409, { error: 'The key file is in use and is not overwritten', code: 'DECISION_KEY_FILE_IN_USE' }); return true }
        } else if (target.store.source === 'file') {
          sendJson(res, 409, { error: 'The key file is in use and is not overwritten', code: 'DECISION_KEY_FILE_IN_USE' })
          return true
        }
      }
      if (req.method === 'POST') {
        const body = body0
        if (!Object.hasOwn(body, 'apiKey') || !validDecisionApiKey(body.apiKey)) { sendJson(res, 400, { error: 'This does not look like an API key', code: 'DECISION_KEY_INVALID' }); return true }
        // Checking a key means sending it. One that is plainly another company's is never sent: the screen says where it belongs.
        const keyCompany = decisionKeyCompany(body.apiKey)
        if (keyCompany && target.company && keyCompany !== target.company) { sendJson(res, 400, { error: 'This key belongs to another provider and was not sent', code: `DECISION_KEY_IS_${keyCompany.toUpperCase()}` }); return true }
        if (!target.store.writable) { sendJson(res, 409, { error: 'The key cannot be saved on this computer', code: 'DECISION_STORE_UNAVAILABLE', store: target.store.status }); return true }
        const verified = await target.verifyKey(body.apiKey)
        if (!SAVE_ON.has(verified?.status)) {
          const safeVerification = typeof verified?.status === 'string' && KNOWN_VERIFICATION_STATUSES.has(verified.status) ? verified.status : 'unreachable'
          sendJson(res, 422, { error: 'The provider did not accept this key', code: 'DECISION_KEY_REJECTED', verification: safeVerification })
          return true
        }
        // A saved key stays unless the new one verifies. An authenticated key that cannot
        // be used right now (no credit, limit, rate limit) is only worth saving when there is
        // nothing saved yet; replacing a working key with it would silently stop decisions.
        if (verified.status !== 'verified' && target.store.getApiKey() !== null && body.apiKey !== target.store.getApiKey()) {
          sendJson(res, 422, { error: 'The saved key was kept', code: 'DECISION_KEY_NOT_REPLACED', verification: verified.status })
          return true
        }
        if (!target.store.save(body.apiKey)) { sendJson(res, 500, { error: 'The key could not be saved', code: 'DECISION_STORE_FAILED' }); return true }
        // A successful save is a fresh credential even when key and savedAt match.
        boardPresentation?.invalidate()
        onSettingsChanged()
        sendJson(res, 200, { ...status(), verification: verified.status })
        return true
      }
      if (req.method === 'DELETE') {
        if (target.store.clear()) {
          boardPresentation?.invalidate()
          onSettingsChanged()
          sendJson(res, 200, status())
        }
        else sendJson(res, 500, { error: 'The key could not be removed', code: 'DECISION_STORE_FAILED' })
        return true
      }
      sendJson(res, 405, { error: 'Use POST or DELETE for the decision credential', code: 'METHOD_NOT_ALLOWED' })
      return true
    } catch (error) {
      const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'DECISION_BAD_REQUEST'
      const statusCode = Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus <= 599 ? error.httpStatus : 400
      sendJson(res, statusCode, { error: 'The request could not be read', code })
      return true
    }
  }
}
