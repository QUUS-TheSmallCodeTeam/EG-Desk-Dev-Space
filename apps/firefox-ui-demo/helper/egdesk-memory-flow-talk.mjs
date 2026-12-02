import { memoryShowConcepts, memoryShowInput } from './egdesk-memory-show-talk.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

const list = value => Array.isArray(value) ? value : []
const clip = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const slices = ['past', 'present', 'future']
export function buildMemoryFlow(graph, id) {
  const concept = memoryShowConcepts(graph).find(c => c.id === id)
  if (!concept) return null
  const rows = list(graph.membrainLog), sources = new Map()
  for (const row of rows) for (const item of list(row?.added)) {
    if (!['snapshots', 'occurrences', 'nodes'].includes(item?.collection)) continue
    const turn = row.provenance?.turn || {}
    sources.set(`${item.collection}/${item.key}`, { at: clip(row.at, 40), conversationId: clip(turn.conversationId, 512), answerId: clip(turn.answerId, 512), kind: row.kind })
  }
  const source = (key) => { const row = sources.get(key); return row ? { at: row.at, conversationId: row.conversationId, answerId: row.answerId } : null }
  const occurrences = new Map()
  for (const item of list(graph.occurrences)) { if (!occurrences.has(item.snapshotId)) occurrences.set(item.snapshotId, []); occurrences.get(item.snapshotId).push(item) }
  const local = s => occurrences.get(s.snapshotId) || list(s.occurrences)
  const matches = list(graph.snapshots).filter(s => slices.includes(s.timeSlice) && local(s).some(o => o.refId === s.rootRef && o.conceptId === id))
  const bands = slices.map(slice => matches.filter(s => s.timeSlice === slice).sort((a,b) => (source(`snapshots/${a.snapshotId}`)?.at || '').localeCompare(source(`snapshots/${b.snapshotId}`)?.at || '')))
  // Reserve a slot per represented time band, then prefer its latest remaining records.
  let spare = 4 - bands.filter(b => b.length).length
  const counts = bands.map(b => +!!b.length)
  for (const i of [1,0,2]) { const n = Math.min(spare, Math.max(0,bands[i].length-1)); counts[i] += n; spare -= n }
  const snapshots = bands.flatMap((b,i) => b.slice(-counts[i]).map(s => ({ id: s.snapshotId, time: s.timeSlice, title: clip(s.label,80), source: source(`snapshots/${s.snapshotId}`), parts: local(s).filter(o => o.parentRef != null).sort((a,b) => a.order-b.order).slice(0,8).map(o => ({ title: clip(o.label,80), layer: clip(o.layer,32), source: source(`occurrences/${o.refId}`) })) })))
  const facts = list(graph.nodes).filter(n => n.type === 'fact' && n.about === id).map(n => ({ id:n.id, text:clip(n.value || n.summary), source:source(`nodes/${n.id}`), next:n.supersededBy })).sort((a,b) => (a.source?.at || '').localeCompare(b.source?.at || '')).slice(-8)
  const ids = new Set(facts.map(f => f.id))
  return { title:concept.title, snapshots, facts:facts.map(({next,...f}) => ({...f, next:ids.has(next) ? next : null})) }
}

export function createMemoryFlowTalk({enabled = () => false, client, graph, thresholds, log} = {}) {
  const seen = new Set()
  return { async intent(body) {
    const room = body?.clientThreadId, run = body?.turn?.runId, message = body?.message
    if (!enabled() || !client || !clip(room,300) || room.length>300 || !clip(run,512) || run.length>512 || !clip(message) || message.length>4000) return {status:'none'}
    const key = JSON.stringify([room,run]); if (seen.has(key)) return {status:'none'}
    seen.add(key); if (seen.size>200) seen.delete(seen.values().next().value)
    try {
      const g = await graph(), concepts = memoryShowConcepts(g); if (!concepts.length) return {status:'none'}
      const question = choiceQuestion('memory_flow_pick', 'Does the person ask to arrange a remembered thing visually on the Desk, as a flow diagram or laid-out timeline (e.g. 흐름도로 정리해줘, 정리해서 보여줘)? Select the one clearly intended concept. Just opening the memory map, asking for prose, editing memory or ambiguity means none.', [...concepts.map((_,i) => ({value:`concept_${i+1}`,description:`Lay out concept ${i+1} on the Desk.`})), {value:'none',description:'No diagram requested.'}])
      const result = await client.decide({input:memoryShowInput({message,concepts}), questions:[question]})
      const t = decisionThresholds(typeof thresholds === 'function' ? thresholds() : thresholds)
      const r = readChoice(result?.answers,'memory_flow_pick',{minConfidence:t.choice,minMargin:t.margin})
      log?.({useCase:'chat.memory_flow',usage:result?.usage,value:r.value,state:r.state,confidence:r.confidence})
      const picked = r.state === 'accepted' && /^concept_(\d+)$/.exec(r.value)
      const flow = picked && buildMemoryFlow(g,concepts[Number(picked[1])-1]?.id)
      return flow ? {status:'flow',apply:true,flow} : {status:'none'}
    } catch { return {status:'none'} }
  } }
}
