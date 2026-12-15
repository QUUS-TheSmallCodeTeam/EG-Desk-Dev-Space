// Internal helper: native tool and Antigravity ACP MCP transports use this provider. No store object or graph reaches the engine.
import { DECISION_CONTEXT_KEY, candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
import { compactText, sha256Hex } from './egdesk-decision-questions.mjs'

// 가칭, 사용자 승인 필요: flag and tool name. No screen copy.
export const TURN_READ_FLAG = 'EGDESK_ONTOLOGY_TURN_READ'
export const TURN_READ_TOOL = 'egdesk_read_turn_ontology'
export const TURN_READ_SPEC = Object.freeze({
  type: 'function',
  name: TURN_READ_TOOL,
  description: 'Read one ontology evidence reference supplied in this turn.',
  inputSchema: Object.freeze({
    type: 'object',
    properties: Object.freeze({ ref: Object.freeze({ type: 'string' }) }),
    required: Object.freeze(['ref']),
    additionalProperties: false,
  }),
})
const SPEC = TURN_READ_SPEC
const denied = () => ({ success: false, contentItems: [] })
// Conservative reconstruction for one graph projection. A matching receipt from the actual assembler,
// not this reconstruction, determines whether ANY bytes can leave. New/unknown encodings fail closed.
function ontologyDeliveryBlock(row) {
  const header = value => compactText(value, 200).replace(/[[\]]/g, '')
  const loaded = row.loadText?.()
  let text = typeof loaded === 'string' && loaded.trim() ? loaded.trim() : compactText(row.summary, 400)
  if (text.length > 6000) text = text.slice(0, 6000).trimEnd() + '\n[…truncated]'
  return '[item id=' + header(row.id) + ' kind=' + row.kind + ' time=' + row.timeSlice +
    (row.status ? ' status=' + header(compactText(row.status, 40)) : '') + (row.sourceRef ? ' source=' + header(row.sourceRef) : '') + ']\n' + text
}
const SHA256_HEX = /^[0-9a-f]{64}$/
const nonEmptyString = value => typeof value === 'string' && value.length > 0
const actorOf = run => (typeof run?.profileBinding?.profileId === 'string' && run.profileBinding.profileId ? run.profileBinding.profileId : null)

export function createOntologyTurnRead({ enabled, readGraph, options }) {
  const grants = new WeakMap()
  const isEnabled = () => { try { return typeof enabled === 'function' && enabled() === true } catch { return false } }
  return {
    providerId: 'egdesk-ontology-turn-read',
    specs: route => isEnabled() && ['codex', 'claude'].includes(route?.engineId) ? [structuredClone(SPEC)] : [],
    bindDelivery(run, result, engineContext, current) {
      if (!run || typeof run !== 'object') return
      grants.delete(run)
      const entry = engineContext?.[DECISION_CONTEXT_KEY]
      if (!isEnabled() || !nonEmptyString(run.conversationId) || !nonEmptyString(run.runId)
          || entry?.kind !== 'application' || !nonEmptyString(entry.value)
          || entry.value !== result?.extraContext?.[DECISION_CONTEXT_KEY]
          || result.status !== 'ready' || !(result.deliveredKeys instanceof Map) || typeof current !== 'function') return
      const refs = new Map()
      for (const [id, revision] of result.deliveredKeys) {
        if (typeof id === 'string' && (id.startsWith('ontology:') || id.startsWith('ontology-snapshot:'))
            && typeof revision === 'string' && SHA256_HEX.test(revision)) refs.set(id, revision)
      }
      if (refs.size) grants.set(run, { refs, current, actor: actorOf(run), conversationId: run.conversationId, runId: run.runId })
    },
    cancelRun: run => (run && typeof run === 'object' ? grants.delete(run) : false),
    dispatch(run, event) {
      try {
        if (!run || typeof run !== 'object' || !event || typeof event !== 'object') return denied()
        const grant = grants.get(run), args = event.arguments, ref = args?.ref
        if (!grant || !isEnabled() || event.tool !== TURN_READ_TOOL || event.namespace
            || !nonEmptyString(run.conversationId) || !nonEmptyString(run.runId)
            || run.conversationId !== grant.conversationId || run.runId !== grant.runId
            || event.threadId !== grant.conversationId || event.turnId !== grant.runId
            || !args || typeof args !== 'object' || Array.isArray(args)
            || typeof ref !== 'string' || !Object.hasOwn(args, 'ref') || Object.keys(args).length !== 1
            || !grant.refs.has(ref) || grant.current() !== true
            || grant.actor !== actorOf(run)) return denied()
        // Authority is host-only. Reconstruct from the current scoped graph, not stored plaintext. Even a previously delivered item can disappear.
        const view = options(grant.actor), agentProfileId = view?.agentScope?.agentProfileId === grant.actor ? grant.actor : null
        const row = candidatesFromOntologyGraph(readGraph(), { ...view, agentScope: { agentProfileId } }).find(row => row.id === ref)
        if (!row) return denied()
        const evidence = ontologyDeliveryBlock(row), revision = evidence && sha256Hex(evidence)
        if (!revision || revision !== grant.refs.get(ref)) return denied()
        return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ ref, revision, evidence }) }] }
      } catch { return denied() }
    },
  }
}
