// What the memory upkeep did, with the words a person reads beside each id (flag EGDESK_MEMORY_UPKEEP; only the window's '기억' tab asks for it).
// It only reads. What was there stays as it is: fields are added, none is changed. A memory that may not be shown any more gets no words, and what cannot be taken back is not offered.
import { stripProhibitedFromGraph } from './egdesk-ontology-agent-scope.mjs'
import { newestInSlot } from './egdesk-ontology-window-log.mjs'
import { isPutAwayNode } from './egdesk-memory-expiry.mjs'
import { isStandingFact } from './egdesk-memory-tidy.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'

export const UPKEEP_LABEL_MAX = 160
const SHARED_AGENT = 'agent-main', SHARED_LABEL = '공통'
const PUT_AWAY = new Set(['expire_overdue', 'memory_shelve'])
const list = value => (Array.isArray(value) ? value : [])

/** One line, without secrets, cut between two letters. */
export function upkeepLabel(value) {
  if (typeof value !== 'string') return ''
  const line = maskSecrets(value).replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim()
  return line.length <= UPKEEP_LABEL_MAX ? line : `${line.slice(0, UPKEEP_LABEL_MAX - 1).replace(/[\ud800-\udbff]$/, '')}…`
}
const wordsOf = node => upkeepLabel([node?.displayFact, node?.value, node?.summary, node?.label].find(value => typeof value === 'string' && value.trim()))
const some = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value))

/**
 * factsForPeople({ graph, log, rows, changes, windowLog }) -> changes, each item with
 *   label, aboutLabel       the memory and the thing it is about
 *   mode, oldValue          a new value: 'replace' with the earlier one; 'conflict' stands beside another (otherValue)
 *   currentStatus           'expired' | 'shelved' (put away now), 'active', 'superseded' (a later one took its place), 'reverted' (this change was taken back)
 *   actionKind, canUndo     'restore_fact' | 'revert_change' | 'none', and whether that would work now. A change is taken back through the window log:
 *                           not while that is off, and only the newest of the upkeep's records there, whichever memory that is about.
 * log: every change record, the oldest first; rows: those of the upkeep.
 */
export function factsForPeople({ graph, log, rows, changes, windowLog = false }) {
  // A value that was taken back is only in its record: it is held against what must not be shown like any other memory.
  const present = new Set(list(graph?.nodes).map(node => node?.id))
  const taken = rows.filter(row => row.redacted !== true).flatMap(row => list(row.added)).filter(add => add.collection === 'nodes' && add.record && !present.has(add.key)).map(add => add.record)
  const shown = stripProhibitedFromGraph(taken.length ? { ...graph, nodes: [...list(graph?.nodes), ...taken] } : graph)
  const nodes = new Map(list(shown?.nodes).map(node => [node.id, node])), byId = new Map(rows.map(row => [row.changeId, row])), lastAway = new Map()
  for (const row of rows) if (PUT_AWAY.has(row.kind) && !row.revertedAt) for (const change of list(row.changes)) lastAway.set(change.key, row.changeId)
  const factWords = id => wordsOf(nodes.get(id))

  function describe(item, row) {
    const node = nodes.get(item.id), added = list(row.added), putAway = PUT_AWAY.has(row.kind)
    const link = added.find(add => add.collection === 'edges' && add.record?.relation === 'contradicts')?.record ?? null
    const written = row.kind === 'fact_note' && added.some(add => add.collection === 'nodes' && add.key === item.id), marked = row.kind === 'memory_disagreement' && Boolean(link)
    const actionKind = putAway ? 'restore_fact' : written || marked ? 'revert_change' : 'none'
    if (!node) return { ...item, actionKind, canUndo: false }
    const mode = !written && !marked ? null : row.provenance?.conflict === 'replace' ? 'replace' : link ? 'conflict' : null
    const newest = lastAway.get(item.id) === row.changeId
    const currentStatus = row.revertedAt || (putAway && isPutAwayNode(node) && !newest) ? 'reverted' : isPutAwayNode(node) ? node.status : node.supersededBy ? 'superseded' : 'active'
    const canUndo = putAway ? !row.revertedAt && newest && isPutAwayNode(node)
      : (written || marked) && windowLog === true && isStandingFact(node) && newestInSlot(log, row)?.changeId === row.changeId
    return { ...item, ...some({ mode, label: wordsOf(node), aboutLabel: upkeepLabel(nodes.get(node.about)?.label),
      oldValue: mode === 'replace' ? factWords(list(row.changes).find(change => change.collection === 'nodes')?.key) : '', otherValue: mode === 'conflict' ? factWords(marked ? link.source : link.target) : '' }),
    currentStatus, actionKind, canUndo }
  }
  return changes.map(change => { const row = byId.get(change.changeId); return row ? { ...change, items: change.items.map(item => describe(item, row)) } : change })
}

/** pagesForPeople({ wiki, pages, agentLabelOf }) -> pages, each with title, agentLabel (only when they are known and may be shown) and canUndo.
 *  What cannot be read is left out of its own row: a wiki takes ids of an Agent that the profile store refuses, and one of them must not empty the whole list. */
export function pagesForPeople({ wiki, pages, agentLabelOf = () => null }) {
  if (!pages.length) return pages
  const policy = wiki?.aclPolicy?.() ?? null
  function pageOf({ agentId, pageId }) {
    if (!wiki?.hasStore?.(agentId)) return null // no wiki, no page: none is made by asking
    const page = wiki.getStore(agentId).getPage(pageId)
    return page && wiki.checkSourceAcl(page.sourceRef, { agentId, policy }).allowed ? page : null
  }
  const known = read => { try { return read() } catch { return null } }
  return pages.map(row => {
    const page = known(() => pageOf(row))
    return { ...row, ...some({ title: upkeepLabel(page?.title), agentLabel: row.agentId === SHARED_AGENT ? SHARED_LABEL : upkeepLabel(known(() => agentLabelOf(row.agentId))) }), canUndo: !row.backAt && page?.state === 'archived' && !page.supersededBy }
  })
}
