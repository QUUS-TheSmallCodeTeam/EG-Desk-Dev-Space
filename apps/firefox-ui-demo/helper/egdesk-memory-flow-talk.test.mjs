import test from 'node:test'
import assert from 'node:assert/strict'
import { MEMORY_FLOW_QUESTION, askMemoryFlow, buildMemoryFlow, createMemoryFlowTalk } from './egdesk-memory-flow-talk.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { flowLayout,drawFlowGroup } from '../overlay/resources/EGDeskMemoryFlow.sys.mjs'
const snapshots = ['future','past','present'].map(timeSlice => ({subjectId:'sub',snapshotId:'s-'+timeSlice, rootRef:'root-'+timeSlice, timeSlice,label:'서버',occurrences:[]}))
const occurrences = snapshots.flatMap(s => [{snapshotId:s.snapshotId,refId:s.rootRef,parentRef:null,conceptId:'root',label:'서버'}, {snapshotId:s.snapshotId,refId:s.rootRef+'-cpu',parentRef:s.rootRef,conceptId:'cpu',layer:'physical',label:'CPU',order:20}])
const graph = {subjects:[{subjectId:'sub',label:'서버'}],snapshots,occurrences,nodes:[{id:'root',label:'서버'}, {id:'old',type:'fact',about:'root',value:'8GB',supersededBy:'new'},{id:'new',type:'fact',about:'root',value:'16GB'}],membrainLog:['old','new'].map((key,i)=>({kind:'fact_note',at:`2026-12-0${i+1}`,added:[{collection:'nodes',key}],provenance:{turn:{conversationId:'room',answerId:'a'+i}}}))}
test('root occurrence resolves subject; order, parts, fact dates, replacement and answer sources survive',()=>{
 const f=buildMemoryFlow(graph,'root'); assert.deepEqual(f.snapshots.map(s=>s.time),['past','present','future']);assert.equal(f.snapshots[1].parts[0].layer,'physical');assert.equal(f.facts[0].next,'new');assert.deepEqual(f.facts[0].source,{at:'2026-12-01',conversationId:'room',answerId:'a0'});assert.equal(buildMemoryFlow(graph,'missing'),null)
})
test('limits hold across large records',()=>{ const g=structuredClone(graph); for(let i=0;i<12;i++){g.snapshots.push({...snapshots[1],snapshotId:'p'+i,occurrences:occurrences.slice(2,4)});g.occurrences.push({...occurrences[1],refId:'cpu'+i});g.nodes.push({...g.nodes[1],id:'f'+i})}const f=buildMemoryFlow(g,'root');assert.equal(f.snapshots.length,4);assert.equal(f.snapshots.at(-1).parts.length,8);assert.equal(f.facts.length,8) })
test('decision maps number once, does not send ids or values; flag off never reads graph',async()=>{
 let calls=0;const body={clientThreadId:'room',turn:{runId:'run'},message:'서버 기억을 흐름도로 정리해줘'};const opts={graph:()=>graph,client:{decide:async req=>{calls++;assert.equal(req.questions[0].name,'memory_flow_pick');assert.doesNotMatch(JSON.stringify(req),/16GB|8GB|root|room/);return {answers:{memory_flow_pick:{type:'choice',choice:'concept_1',confidence:.99,probabilities:[{value:'concept_1',probability:.99},{value:'none',probability:.01}]}}}}}};assert.equal((await createMemoryFlowTalk(opts).intent(body)).status,'none'); const t=createMemoryFlowTalk({...opts,enabled:()=>true});assert.equal((await t.intent(body)).flow.title,'서버');assert.equal((await t.intent(body)).status,'none');assert.equal(calls,1)
})
test('ordinary label boxes and arrow: ten shapes, undo only removes this group',()=>{const layout=flowLayout(buildMemoryFlow(graph,'root')),desk=new Set(['chat']);const undo=drawFlowGroup(layout,s=>{desk.add(s);return s},s=>desk.delete(s));assert.equal(desk.size,11);assert.equal(layout.shapes.filter(s=>s.type==='arrow').length,1);undo();undo();assert.deepEqual([...desk],['chat'])})

test('Z-TALK-REL-B: 4s foreground timeout, prompt hardening, logger isolation, signal/client guards, concept_ambiguous, and fallback retry', async () => {
  const choice = (value, confidence = 0.99) => ({
    answers: {
      memory_flow_pick: {
        type: 'choice',
        choice: value,
        confidence,
        probabilities: [{ value, probability: confidence }, { value: value === 'none' ? 'concept_1' : 'none', probability: Math.max(0.01, 1 - confidence) }],
      },
    },
  })
  const calls = []
  const body = { clientThreadId: 'room-rel', turn: { runId: 'run-1' }, message: '서버 기억을 흐름도로 정리해줘' }

  // Default timeoutMs is FOREGROUND_DECISION_TIMEOUT_MS and prompt removes "정리해서 보여줘"
  assert.equal(MEMORY_FLOW_QUESTION.includes('정리해서 보여줘'), false)
  assert.equal(MEMORY_FLOW_QUESTION.includes('흐름도로 정리해줘'), true)
  assert.equal(MEMORY_FLOW_QUESTION.includes('타임라인으로 데스크에 펼쳐줘'), true)
  assert.match(MEMORY_FLOW_QUESTION, /plain text summary|prose/i)
  assert.match(MEMORY_FLOW_QUESTION, /pure negations/i)
  assert.match(MEMORY_FLOW_QUESTION, /quoted/i)

  const okTalk = createMemoryFlowTalk({
    enabled: () => true,
    graph: () => graph,
    client: { decide: async req => { calls.push(req); return choice('concept_1') } },
    log: () => { throw new Error('logger boom') },
  })
  const res = await okTalk.intent(body)
  assert.equal(res.status, 'flow')
  assert.equal(res.apply, true)
  assert.equal(res.flow.title, '서버')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].timeoutMs, FOREGROUND_DECISION_TIMEOUT_MS)
  assert.equal(calls[0].questions[0].instructions.includes('정리해서 보여줘'), false)

  // Non-function client.decide returns fallback/not_configured
  assert.deepEqual(await askMemoryFlow({ message: body.message, graph, client: {} }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await createMemoryFlowTalk({ enabled: () => true, graph: () => graph, client: { decide: 'bad' } }).intent(body), { status: 'fallback', reason: 'not_configured' })

  // Pre-aborted and mid-call aborted signal returns fallback/aborted without polluting seen
  const preAbort = new AbortController()
  preAbort.abort()
  let abortCalled = 0
  const abortClient = { decide: async () => { abortCalled += 1; return choice('concept_1') } }
  assert.deepEqual(await askMemoryFlow({ message: body.message, graph, client: abortClient, signal: preAbort.signal }), { status: 'fallback', reason: 'aborted' })
  assert.deepEqual(await createMemoryFlowTalk({ enabled: () => true, graph: () => graph, client: abortClient, signal: preAbort.signal }).intent(body), { status: 'fallback', reason: 'aborted' })
  assert.equal(abortCalled, 0)

  const midAbort = new AbortController()
  const midTalk = createMemoryFlowTalk({
    enabled: () => true,
    graph: () => graph,
    client: { decide: async () => { midAbort.abort(); throw new Error('aborted') } },
  })
  assert.deepEqual(await midTalk.intent(body, { signal: midAbort.signal }), { status: 'fallback', reason: 'aborted' })

  // Duplicate concept title (NFKC + lowercase) blocked as concept_ambiguous
  const dupGraph = {
    ...graph,
    nodes: [
      { id: 'c1', label: 'ＡＰＩ' },
      { id: 'c2', label: 'api' },
    ],
    occurrences: [
      { snapshotId: 's-present', refId: 'r1', parentRef: null, conceptId: 'c1', label: 'API' },
      { snapshotId: 's-present', refId: 'r2', parentRef: null, conceptId: 'c2', label: 'api' },
    ],
  }
  const ambigAsk = await askMemoryFlow({ message: 'API 흐름도로 정리해줘', graph: dupGraph, client: { decide: async () => choice('concept_1') } })
  assert.equal(ambigAsk.status, 'none')
  assert.equal(ambigAsk.reason, 'concept_ambiguous')
  const ambigIntent = await createMemoryFlowTalk({ enabled: () => true, graph: () => dupGraph, client: { decide: async () => choice('concept_1') } }).intent(body)
  assert.deepEqual(ambigIntent, { status: 'none', reason: 'concept_ambiguous' })

  // Fallback and uncertain clear seen so same turn retries; accepted none stays cached
  let attempt = 0
  const flakyTalk = createMemoryFlowTalk({
    enabled: () => true,
    graph: () => graph,
    client: {
      decide: async () => {
        attempt += 1
        if (attempt === 1) throw new Error('timeout')
        if (attempt === 2) return choice('concept_1', 0.5)
        return choice('concept_1', 0.99)
      },
    },
  })
  const retryBody = { ...body, turn: { runId: 'run-retry' } }
  assert.deepEqual(await flakyTalk.intent(retryBody), { status: 'fallback', reason: 'unreachable' })
  assert.deepEqual(await flakyTalk.intent(retryBody), { status: 'none' })
  const recovered = await flakyTalk.intent(retryBody)
  assert.equal(recovered.status, 'flow')
  assert.equal(attempt, 3)

  let noneCount = 0
  const noneTalk = createMemoryFlowTalk({
    enabled: () => true,
    graph: () => graph,
    client: { decide: async () => { noneCount += 1; return choice('none', 0.99) } },
  })
  const noneBody = { ...body, turn: { runId: 'run-none-cache' } }
  assert.deepEqual(await noneTalk.intent(noneBody), { status: 'none' })
  assert.deepEqual(await noneTalk.intent(noneBody), { status: 'none' })
  assert.equal(noneCount, 1)
})
