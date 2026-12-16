// Decision model provider status for the settings screen (round l, lane L121; flag EGDESK_DECISION_PROVIDER_UI=on, default off).
// Off: nothing here is wired and GET /decision/status, POST/DELETE /decision/credential answer exactly as before.
// On: GET /decision/status also carries `providers` (closed words and numbers only, never a key or a hint) and the credential routes take a
// provider word (gemini | openai; default the main provider). The words the screen shows live in EGDeskAccountSettingsView.sys.mjs.
//   providers: { main: { provider, model }, models: { gemini, openai },
//                fallback: { state: 'off' | 'ready' | 'active', reason: <closed error code> | null, until: <ms> | null },
//                keys: { gemini: { saved, source: 'saved' | 'file' | null }, openai: { ... } } }
// fallback.state: 'off' = the fallback flag is off or the other provider has no key; 'ready' = it has a key and the main provider is answering;
// 'active' = the other provider answered recently (or the main provider is pinned off until its limit resets).
import { DECISION_PROVIDERS } from './egdesk-decision-client.mjs'

export const DECISION_PROVIDER_UI_FLAG = 'EGDESK_DECISION_PROVIDER_UI'
export const decisionProviderUiEnabled = (env = process.env) => env?.[DECISION_PROVIDER_UI_FLAG] === 'on'
export const DECISION_PROVIDER_WORDS_UI = Object.freeze(['gemini', 'openai'])

/**
 * createDecisionProviderUi({ main, stores, verifiers, fallback?, now? }) → { status(), store(provider), verify(provider) }
 * main: the main provider word; stores / verifiers: { gemini, openai } (a store and an async key check each);
 * fallback: the fallback client's `fallback` object (null while EGDESK_DECISION_FALLBACK is off).
 */
const CLOSED_REASON_RE = /^[a-z][a-z0-9_]{0,47}$/

export function createDecisionProviderUi(options = {}) {
  const { main, stores, verifiers, fallback = null, now = Date.now } = options && typeof options === 'object' ? options : {}
  if (typeof main !== 'string' || !DECISION_PROVIDER_WORDS_UI.includes(main) || !stores || typeof stores !== 'object' || !verifiers || typeof verifiers !== 'object') {
    throw new TypeError('main, stores and verifiers are required')
  }
  const hasKey = store => {
    try { return Boolean(store && typeof store.getApiKey === 'function' && store.getApiKey() !== null) } catch { return false }
  }
  const keyView = store => {
    const saved = hasKey(store)
    let source = null
    if (saved) {
      try { source = store.source === 'file' ? 'file' : 'saved' } catch { source = 'saved' }
    }
    return { saved, source }
  }
  const safeReason = raw => (typeof raw === 'string' && CLOSED_REASON_RE.test(raw) ? raw : null)
  const safeNow = () => {
    try {
      const t = typeof now === 'function' ? now() : Date.now()
      return Number.isFinite(t) ? t : NaN
    } catch {
      return NaN
    }
  }
  const fallbackView = () => {
    const other = main === 'gemini' ? 'openai' : 'gemini'
    const otherStore = Object.hasOwn(stores, other) ? stores[other] : null
    if (!fallback || typeof fallback.status !== 'function' || !hasKey(otherStore)) return { state: 'off', reason: null, until: null }
    let s
    try { s = fallback.status() } catch { return { state: 'off', reason: null, until: null } }
    if (!s || typeof s !== 'object') return { state: 'off', reason: null, until: null }
    // Round l (L135): the last decision call answered by the other provider keeps the line on 'active' whatever the time; one main-provider success ends it.
    const ongoing = !s.degraded && s.lastProvider === s.other
    if (!s.degraded && !ongoing) return { state: 'ready', reason: null, until: null }
    const until = s.pinned ? s.pinnedUntil : (Number.isFinite(s.lastAt) ? s.lastAt + 60_000 : null)
    const current = safeNow()
    return {
      state: 'active',
      reason: safeReason(s.pinned ? s.pinnedCode : s.lastCode),
      until: Number.isFinite(until) && Number.isFinite(current) && until > current ? until : null,
      ...(ongoing ? { ongoing: true } : {}),
    }
  }
  return Object.freeze({
    status: () => ({
      main: { provider: main, model: DECISION_PROVIDERS[main].model },
      models: { gemini: DECISION_PROVIDERS.gemini.model, openai: DECISION_PROVIDERS.openai.model },
      fallback: fallbackView(),
      keys: {
        gemini: keyView(Object.hasOwn(stores, 'gemini') ? stores.gemini : null),
        openai: keyView(Object.hasOwn(stores, 'openai') ? stores.openai : null),
      },
    }),
    store: provider => (typeof provider === 'string' && DECISION_PROVIDER_WORDS_UI.includes(provider) && Object.hasOwn(stores, provider) ? stores[provider] : null),
    verify: provider => (typeof provider === 'string' && DECISION_PROVIDER_WORDS_UI.includes(provider) && Object.hasOwn(verifiers, provider) ? verifiers[provider] : null),
    main,
  })
}
