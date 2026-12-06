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
export function createOntologyTurnRead({ enabled, readGraph, options }) {
  const grants = new WeakMap()
  return {
    providerId: 'egdesk-ontology-turn-read',
    specs: route => enabled() && ['codex', 'claude'].includes(route?.engineId) ? [structuredClone(SPEC)] : [],
    bindDelivery(run, result, engineContext, current) {
      grants.delete(run)
      const entry = engineContext?.[DECISION_CONTEXT_KEY]
      if (!enabled() || entry?.kind !== 'application' || !entry.value || entry.value !== result?.extraContext?.[DECISION_CONTEXT_KEY] ||
          result.status !== 'ready' || !(result.deliveredKeys instanceof Map) || typeof current !== 'function') return
      const refs = new Map([...result.deliveredKeys].filter(([id]) => id.startsWith('ontology:') || id.startsWith('ontology-snapshot:')))
      if (refs.size) grants.set(run, { refs, current, actor: run.profileBinding?.profileId ?? null })
    },
    cancelRun: run => grants.delete(run),
    dispatch(run, event) {
      try {
        const grant = grants.get(run), args = event.arguments, ref = args?.ref
        if (!grant || !enabled() || event.tool !== TURN_READ_TOOL || event.namespace || event.threadId !== run.conversationId || event.turnId !== run.runId ||
            typeof ref !== 'string' || !Object.hasOwn(args, 'ref') || Object.keys(args).length !== 1 || !grant.refs.has(ref) || grant.current() !== true ||
            grant.actor !== (run.profileBinding?.profileId ?? null)) return denied()
        // Authority is host-only. Reconstruct from the current scoped graph, not stored plaintext. Even a previously delivered item can disappear.
        const view = options(grant.actor), agentProfileId = view.agentScope?.agentProfileId === grant.actor ? grant.actor : null
        const row = candidatesFromOntologyGraph(readGraph(), { ...view, agentScope: { agentProfileId } }).find(row => row.id === ref)
        if (!row) return denied()
        const evidence = ontologyDeliveryBlock(row), revision = evidence && sha256Hex(evidence)
        if (!revision || revision !== grant.refs.get(ref)) return denied()
        return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ ref, revision, evidence }) }] }
      } catch { return denied() }
    },
  }
}
