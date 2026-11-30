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
export function createDecisionProviderUi({ main, stores, verifiers, fallback = null, now = Date.now } = {}) {
  const keyView = store => ({ saved: store.getApiKey() !== null, source: store.getApiKey() === null ? null : (store.source === 'file' ? 'file' : 'saved') })
  const fallbackView = () => {
    const other = main === 'gemini' ? 'openai' : 'gemini'
    if (!fallback || stores[other].getApiKey() === null) return { state: 'off', reason: null, until: null }
    const s = fallback.status()
    // Round l (L135): the last decision call answered by the other provider keeps the line on 'active' whatever the time; one main-provider success ends it.
    const ongoing = !s.degraded && s.lastProvider === s.other
    if (!s.degraded && !ongoing) return { state: 'ready', reason: null, until: null }
    const until = s.pinned ? s.pinnedUntil : (Number.isFinite(s.lastAt) ? s.lastAt + 60_000 : null)
    return { state: 'active', reason: s.pinned ? s.pinnedCode : s.lastCode, until: Number.isFinite(until) && until > now() ? until : null, ...(ongoing ? { ongoing: true } : {}) }
  }
  return Object.freeze({
    status: () => ({ main: { provider: main, model: DECISION_PROVIDERS[main].model },
      models: { gemini: DECISION_PROVIDERS.gemini.model, openai: DECISION_PROVIDERS.openai.model },
      fallback: fallbackView(), keys: { gemini: keyView(stores.gemini), openai: keyView(stores.openai) } }),
    store: provider => (DECISION_PROVIDER_WORDS_UI.includes(provider) ? stores[provider] : null),
    verify: provider => (DECISION_PROVIDER_WORDS_UI.includes(provider) ? verifiers[provider] : null),
    main,
  })
}
