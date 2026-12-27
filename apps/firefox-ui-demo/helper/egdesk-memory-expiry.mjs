// Memory upkeep (flag EGDESK_MEMORY_UPKEEP, default off): when a memory stops being told. Pure helpers, no store and no clock of their own.
// A memory may carry `expiresAt` (a full ISO date and time with a zone). Once that has passed it is left out of reads at once; the upkeep later marks it
// (status 'expired' + expiredAt). A memory the upkeep put away for another reason is status 'shelved' + shelvedAt. Neither is ever deleted.
// A due time counts only while the switch is on. What was put away stays away also after it is switched off, for reading and for writing alike, like a value that was replaced:
// a store the upkeep never wrote to has no such mark and is read as ever. The ordinary undo of the change log brings it back, with or without the switch.

export const MEMORY_UPKEEP_FLAG = 'EGDESK_MEMORY_UPKEEP'
export const memoryUpkeepOn = (env = process.env) => env?.[MEMORY_UPKEEP_FLAG] === 'on'

const FULL_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
export function validExpiresAt(value) {
  return typeof value === 'string' && value.length <= 40 && !/[\x00-\x1f\x7f]/.test(value) && FULL_ISO_RE.test(value) && Number.isFinite(Date.parse(value))
}

/** Its due time has passed. One the person brought back (keptByPerson) stays, whatever its date. */
export function isExpiredNode(node, nowMs = Date.now()) {
  return typeof node?.expiresAt === 'string' && Date.parse(node.expiresAt) <= nowMs && node.keptByPerson !== true
}

/** Put away by the upkeep: its own mark is there, so a status another writer used is never mistaken for it. */
export function isPutAwayNode(node) {
  return (node?.status === 'expired' && typeof node.expiredAt === 'string') || (node?.status === 'shelved' && typeof node.shelvedAt === 'string')
}

export const UPKEEP_SOURCE = 'memory-upkeep'
/** Replaced by the upkeep: the mark is on the memory itself, so it is known without the change log (which is bounded) and without EGDESK_MEMBRAIN_CONFLICT. */
export const isReplacedByUpkeep = node => typeof node?.supersededBy === 'string' && Boolean(node.supersededBy) && node.supersededSource === UPKEEP_SOURCE

/** Facts whose putting away for their date was taken back: that date no longer counts. */
export function dateTakenBackIds(graph) {
  return new Set((Array.isArray(graph?.membrainLog) ? graph.membrainLog : []).filter(row => row?.kind === 'expire_overdue' && row.revertedAt).flatMap(row => (row.changes ?? []).map(change => change?.key)))
}

/** The ids no read tells: what was put away, and with excludeExpired also what has passed its date, whoever recorded or confirmed it. */
export function leftOutIds(graph, { excludeExpired = false, nowMs = Date.now() } = {}) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes.filter(Boolean) : []
  const out = new Set(nodes.filter(isPutAwayNode).map(node => node.id))
  if (excludeExpired !== true) return out
  const passed = nodes.filter(node => node.status === 'expired' || isExpiredNode(node, nowMs)), takenBack = passed.length ? dateTakenBackIds(graph) : null
  for (const node of passed) if (node.status === 'expired' || !takenBack.has(node.id)) out.add(node.id)
  return out
}

/** The graph without the memories that are not told (leftOutIds) and the relations that touch them. The same object when there are none. */
export function toldGraph(graph, options = {}) {
  if (!Array.isArray(graph?.nodes)) return graph
  const out = leftOutIds(graph, options)
  if (!out.size) return graph
  return { ...graph, nodes: graph.nodes.filter(node => !out.has(node?.id)),
    ...(Array.isArray(graph.edges) ? { edges: graph.edges.filter(edge => !out.has(edge?.source) && !out.has(edge?.target)) } : {}) }
}
