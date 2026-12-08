// Gemini dual-slot API key tier selector (Z-GEMINI-DUAL-KEY; flag EGDESK_DECISION_GEMINI_TIER=on, default off).
export {
  DECISION_GEMINI_TIER_FLAG,
  DECISION_GEMINI_TIER_PROVIDERS,
  createDecisionGeminiTier,
  decisionGeminiTierEnabled,
} from './egdesk-decision-http.mjs'
