import test from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { PassThrough } from 'node:stream'
import { readOntologyTimeline, REPO_MARKERS } from '../../../plugins/egdesk-dev-wiki/src/readers.mjs'
import { timelineProofs } from '../../../plugins/egdesk-dev-wiki/src/capability-evidence.mjs'
import { buildOntologyHumanModel } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createOntologyHttpHandler } from './egdesk-ontology-http.mjs'
import { bindHostObservation, capabilityView, capabilityWorkspace, inspectHookDeclaration, inspectHookSettings, planCapabilityChange,
  planCapabilitySnapshot, probeCodexWikiHooks, projectReaderEvidence, projectWikiReaderGraph, validateCapability } from './egdesk-ontology-capabilities.mjs'

const readme = readFileSync(new URL('../../../plugins/egdesk-dev-wiki/README.md',import.meta.url))
const readmeHash = createHash('sha256').update(readme).digest('hex')
const row = (change = {}) => ({
  feature:'hooks', target:'egdesk-dev-wiki', provider:'antigravity', version:'checkout', environment:'workspace',
  aspect:'declaration', layer:'virtual', kind:'document_claim', source:'readme', state:'no', at:'2024-02-01T00:00:00.000Z',
  timeSlice:'present', sourceHash:readmeHash, ...change,
})
function fixture(t, graph, profile) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(),'egdesk-capabilities-')))
  if (profile) mkdirSync(path.join(root,profile),{mode:0o700})
  const dbPath = path.join(root,profile ?? '','ontology.sqlite')
  const store = openOntologyStore({dbPath})
  store.importGraph(graph ?? { schemaVersion: 1, nodes:[], edges:[], snapshots:[], occurrences:[], referenceEdges:[] })
  t.after(()=>{store.close(); rmSync(root,{recursive:true,force:true})})
  const record = change => store.recordCapability({record:row(change),expectedGraphHash:store.status().graphHash})
  return {store,record,dbPath}
}

test('claims, concepts, plans, and virtual observations remain distinct in SQLite', t => {
  const {store,record,dbPath} = fixture(t)
  const definition = record({kind:'definition',source:'definition',state:'unknown'})
  assert.equal(definition.snapshotId,null)
  const doc = record()
  assert.equal(doc.snapshotId,null)
  assert.equal(store.readGraph().occurrences.length,0)
  const plan = record({kind:'plan',source:'roadmap',state:'yes',timeSlice:'future'})
  const proof = record(inspectHookDeclaration('antigravity'))
  assert.equal(proof.graphHash,store.status().graphHash)
  const view = store.readCapabilities()
  assert.deepEqual(view.conflicts,[{claim:doc.id,observation:proof.id}])
  assert.equal(view.records.find(r=>r.id===plan.id).status,'planned')
  assert.equal(view.records.find(r=>r.id===proof.id).layer,'virtual')
  assert.equal(new Set(view.records.map(r=>r.conceptId)).size,1)
  assert.equal(view.records.filter(r=>r.status==='observed').length,1)
  assert.equal(store.integrity().ok,true)
  const reader=openOntologyStore({dbPath})
  try { assert.deepEqual(reader.readCapabilities(),view) } finally {reader.close()}
})

test('undo removes only the report being withdrawn and preserves an independently used concept', t=>{
  const {store,record}=fixture(t)
  const first=record()
  assert.equal(store.revertChange(first.changeId).changed,3)
  assert.equal(store.readGraph().nodes.length,0)
  const doc=record()
  const proof=record({kind:'observation',source:'inspection',state:'yes'})
  assert.equal(store.revertChange(doc.changeId).changed,2)
  assert.deepEqual(store.readCapabilities().records.map(r=>r.id),[proof.id])
  assert.deepEqual(store.readCapabilities().conflicts,[])
  assert.equal(store.readGraph().edges.length,1)
  assert.equal(store.integrity().ok,true)
  assert.equal(store.revertChange(proof.changeId).changed,4)
  assert.deepEqual(store.readCapabilities().records,[])
  assert.equal(store.readGraph().occurrences.length,0)
  assert.equal(store.readGraph().edges.length,0)
  assert.equal(store.integrity().ok,true)
})

test('supersession changes live rows, preserves history and supports exact undo and replay',t=>{
  const {store,record}=fixture(t)
  const initial=record({kind:'observation',source:'runtime',aspect:'execution'})
  const before=store.readCapabilities()
  const change={kind:'observation',source:'runtime',aspect:'execution',state:'yes',at:'2024-03-01T00:00:00.000Z'}
  const latest=record(change)
  const after=store.readCapabilities()
  assert.equal(after.records[0].timeSlice,'past')
  assert.equal(after.records[0].status,'superseded')
  assert.equal(after.records[1].status,'observed')
  assert.equal(store.readGraph().snapshots[1].continuesFrom,initial.snapshotId)
  assert.equal(record(change).unchanged,true)
  assert.throws(()=>record({...change,at:'2024-02-02T00:00:00.000Z'}),{code:'CAPABILITY_OUT_OF_ORDER'})
  assert.throws(()=>store.recordCapability({record:row(),expectedGraphHash:before.graphHash}),{code:'ONTOLOGY_CHANGED_SINCE'})
  assert.deepEqual(store.readCapabilities(),after)
  store.revertChange(latest.changeId)
  assert.deepEqual(store.readCapabilities().records,before.records)
  assert.equal(store.integrity().ok,true)
})

test('scope, facet, version, layer and historical evidence do not bleed into another observation',t=>{
  const {store,record}=fixture(t)
  record()
  for (const variant of [{aspect:'support'},{target:'platform'},{version:'1.6.4'},{layer:'physical'},{provider:'codex'},
    {environment:'simulation'},{timeSlice:'past'}]) record({kind:'observation',source:'inspection',state:'yes',...variant})
  const view=store.readCapabilities()
  assert.equal(view.conflicts.length,0)
  assert.equal(view.records.find(r=>r.layer==='physical').status,'observed')
  assert.equal(capabilityView(store.readGraph(),{workspace:'0'.repeat(64)}).records.length,0)
  const graph=store.readGraph()
  graph.nodes.find(n=>n.id===view.records[0].conceptId).scope={agentProfileId:'other'}
  assert.deepEqual(capabilityView(graph).records,[])
  assert.throws(()=>record({kind:'plan',source:'roadmap'}),{code:'CAPABILITY_INVALID'})
  assert.throws(()=>record({target:'path/to/a/file'}),{code:'CAPABILITY_INVALID'})
  assert.throws(()=>record({freeText:'not a structured report'}),{code:'CAPABILITY_INVALID'})
})

test('counts are an optional pair only for the three Codex inspection stages, never an authority to write', t=>{
  const {store,dbPath}=fixture(t)
  const list=row({kind:'observation',source:'inspection',version:'1.2.3',provider:'codex',target:'codex-hook-list',
    environment:'session',aspect:'presence',state:'yes'})
  const counted={...list,observedCount:4,expectedCount:4}
  const validate=e=>validateCapability(e,{allowObservation:true})
  const fields=['feature','target','provider','version','environment','aspect','layer','kind','source','state','at','sourceHash','timeSlice']
  assert.deepEqual(Object.keys(validate(list)),fields)
  assert.deepEqual(Object.keys(validate(counted)),[...fields,'observedCount','expectedCount'])
  assert.deepEqual(validate(Object.fromEntries(Object.entries(counted).reverse())),counted)
  assert.deepEqual(validate({...counted,state:'no',observedCount:0}),{...counted,state:'no',observedCount:0})
  for(const aspect of ['trust','activation']){
    const mixed={...counted,target:'codex-wiki-hooks',aspect,observedCount:2,state:'unknown'}
    assert.deepEqual(validate(mixed),mixed)
  }
  for(const invalid of [
    {...list,observedCount:4}, {...list,expectedCount:4},
    ...[{provider:'claude'}, {target:'codex-wiki-hooks'}, {target:'workspace-settings'}, {feature:'runtime'},
      {aspect:'activation'}, {aspect:'execution'}, {layer:'physical'}, {environment:'simulation'}, {source:'runtime'},
      {timeSlice:'past'}, {kind:'plan',source:'roadmap',timeSlice:'future'}, {kind:'document_claim',source:'manual'},
      {source:'runtime',aspect:'receipt',target:'wiki-hook-delivery',timeSlice:'past'}, {version:'checkout'},
      {observedCount:null}, {observedCount:'4'}, {expectedCount:0}, {expectedCount:-1}, {expectedCount:4.5},
      {expectedCount:Number.MAX_SAFE_INTEGER+1}, {observedCount:-1}, {observedCount:-0,state:'no'},
      {observedCount:1.5,state:'unknown'}, {observedCount:5}, {observedCount:1}, {observedCount:0,state:'unknown'},
      {state:'no'}, {state:'unknown'}, {summary:'unverified'}, {command:'unverified'}].map(p=>({...counted,...p})),
  ]) assert.throws(()=>validate(invalid),{code:'CAPABILITY_INVALID'})
  const before=store.status().graphHash
  assert.throws(()=>validateCapability(counted),{code:'CAPABILITY_PROBE_REQUIRED'})
  assert.throws(()=>bindHostObservation(counted,path.dirname(dbPath)),{code:'CAPABILITY_PROBE_REQUIRED'})
  assert.throws(()=>store.recordCapability({record:counted,expectedGraphHash:before}),{code:'CAPABILITY_PROBE_REQUIRED'})
  assert.equal(store.status().graphHash,before)
})

test('schema 1 listing IDs stay stable and unmeasured summaries cannot retrofit counts',t=>{
  const {store,record}=fixture(t)
  const list=row({kind:'observation',source:'inspection',version:'1.2.3',provider:'codex',target:'codex-hook-list',
    environment:'session',aspect:'presence',state:'yes'})
  const saved=record(list)
  const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
  const subject='cap-'+hash([capabilityWorkspace(),'hooks','codex-hook-list','codex','1.2.3','session','presence','virtual'])
  assert.equal(saved.subjectId,subject)
  assert.equal(saved.id,'capability-evidence.'+hash([subject,{
    feature:'hooks',target:'codex-hook-list',provider:'codex',version:'1.2.3',environment:'session',aspect:'presence',
    layer:'virtual',kind:'observation',source:'inspection',state:'yes',at:list.at,sourceHash:list.sourceHash,timeSlice:'present',
  }]))
  const graph=wikiGraph(store)
  const doc=graph.nodes.find(n=>n.id===saved.id)
  const invented={observedCount:4,expectedCount:4}
  graph.readerEvidence=[{...invented,refId:doc.rootRef}]
  Object.assign(doc,invented,{summary:'4/4'})
  Object.assign(graph.occurrences[0],invented)
  const reader=projectWikiReaderGraph(graph)
  assert.equal(reader.readerEvidence.length,1)
  assert.doesNotMatch(JSON.stringify(reader),/observedCount|expectedCount|4\/4/)
  Object.assign(doc.capability.record,invented)
  assert.deepEqual(capabilityView(graph).records,[])
  assert.deepEqual(projectWikiReaderGraph(graph).readerEvidence,[])
})

test('generic text completion cannot overwrite an observation and a cancelled plan stays historical', t=>{
  const {store,record}=fixture(t)
  record()
  record({kind:'observation',source:'inspection',state:'yes'})
  const plan=record({kind:'plan',source:'roadmap',timeSlice:'future'})
  const before=store.readCapabilities()
  const transition={snapshotId:plan.snapshotId,expectedGraphHash:before.graphHash,provenance:{confirmationId:'confirmed'}}
  for (const kind of ['complete','change']) {
    assert.throws(()=>store.applySnapshotTransition({...transition,kind,body:'done'}),{code:'ONTOLOGY_CHANGE_REFUSED'})
    assert.deepEqual(store.readCapabilities(),before)
  }
  const {changeId}=store.applySnapshotTransition({...transition,kind:'cancel'})
  const after=store.readCapabilities()
  assert.deepEqual(after.conflicts,before.conflicts)
  assert.equal(after.records.find(r=>r.id===plan.id).status,'cancelled')
  store.revertChange(changeId)
  assert.deepEqual(store.readCapabilities().records,before.records)
})

test('generic present, plan and history cannot displace measured capability evidence', t=>{
  const {store,record}=fixture(t)
  record()
  const proof=record({kind:'observation',source:'inspection',state:'yes'})
  const before=store.readCapabilities()
  assert.equal(before.conflicts.length,1)
  for (const mode of ['present','plan','past']) {
    assert.throws(()=>store.applySnapshotCreate({mode,subject:{existingId:proof.subjectId},body:'unverified',
      expectedGraphHash:before.graphHash,provenance:{confirmationId:'confirmed'}}),
    {code:'ONTOLOGY_CHANGE_REFUSED',message:/capability/})
    assert.deepEqual(store.readCapabilities(),before)
  }
})

test('undo of cancellation must not reopen two capability plans for one subject', t=>{
  const {store,record}=fixture(t)
  const plan={kind:'plan',source:'roadmap',timeSlice:'future'}
  const first=record(plan)
  const original=store.readCapabilities().records
  const cancellation=store.applySnapshotTransition({snapshotId:first.snapshotId,kind:'cancel',
    expectedGraphHash:first.graphHash,provenance:{confirmationId:'confirmed'}})
  const next=record({...plan,at:'2024-03-01T00:00:00.000Z'})
  const pending=store.readCapabilities()
  assert.throws(()=>store.revertChange(cancellation.changeId),{code:'ONTOLOGY_CHANGED_SINCE'})
  assert.deepEqual(store.readCapabilities(),pending)
  store.revertChange(next.changeId)
  store.revertChange(cancellation.changeId)
  assert.deepEqual(store.readCapabilities().records,original)
  const revision=record({...plan,at:'2024-04-01T00:00:00.000Z'})
  store.revertChange(revision.changeId)
  assert.deepEqual(store.readCapabilities().records,original)
})

test('independent current publications keep their own revisions', t=>{
  const {store,record}=fixture(t)
  const claim=record()
  const proof=record({kind:'observation',source:'inspection',state:'yes'})
  record({source:'manual',state:'yes',at:'2024-05-01T00:00:00.000Z'})
  assert.deepEqual(store.readCapabilities().conflicts,[{claim:claim.id,observation:proof.id}])
  record({source:'manual',state:'unknown',at:'2024-06-01T00:00:00.000Z'})
  assert.deepEqual(store.readCapabilities().records.map(r=>r.status),['documented','observed','superseded','documented'])
})

test('file changes revoke present applicability without erasing the observation or creating negative evidence',t=>{
  const {store,dbPath}=fixture(t)
  const root=path.dirname(dbPath), workspace=capabilityWorkspace(root)
  const folder=path.join(root,'plugins/egdesk-dev-wiki/hooks')
  mkdirSync(folder,{recursive:true})
  const docFile=path.join(folder,'../README.md')
  writeFileSync(docFile,readme)
  const file=path.join(folder,'antigravity-hooks.json')
  const command='"/local/bin/egdesk-dev-wiki" hook-agy PreToolUse'
  const save=(value,enabled=true)=>writeFileSync(file,JSON.stringify({'egdesk-dev-wiki':{enabled,
    PreToolUse:[{hooks:[{type:'command',command:value}]}]}}))
  save('echo '+command)
  assert.equal(inspectHookDeclaration('antigravity',root).state,'unknown')
  save(command,false)
  assert.equal(inspectHookDeclaration('antigravity',root).state,'unknown')
  save(command)
  const graph=store.readGraph()
  for (const e of [row(),inspectHookDeclaration('antigravity',root)]) {
    const {added}=planCapabilityChange(graph,e,workspace)
    for (const {collection,record} of added) graph[collection].push(record)
  }
  const view=()=>capabilityView(graph,{root})
  const project=()=>projectWikiReaderGraph({...graph,wikiWorkspaces:[workspace]},{root})
  const original=project()
  assert.equal(Object.hasOwn(original,'readerNeedsRecheck'),false)
  assert.equal(view().conflicts.length,1)
  assert.equal(view().records[1].stale,false)
  writeFileSync(docFile,'An updated statement')
  assert.equal(view().records[0].stale,true)
  assert.deepEqual(view().conflicts,[])
  rmSync(docFile)
  assert.deepEqual(view().conflicts,[])
  assert.equal(Object.hasOwn(project(),'readerNeedsRecheck'),false)
  writeFileSync(docFile,readme)
  assert.equal(view().conflicts.length,1)
  save(command,false)
  assert.equal(view().records[1].stale,true)
  assert.equal(view().records[1].state,'yes')
  assert.deepEqual(view().conflicts,[])
  const changed=project()
  assert.equal(changed.readerNeedsRecheck,true)
  assert.deepEqual(changed.snapshots,[])
  rmSync(file)
  assert.equal(view().records[1].stale,true)
  assert.deepEqual(view().conflicts,[])
  assert.deepEqual(project(),changed)
  save(command)
  assert.deepEqual(project(),original)
})

// A readable Claude settings file usually holds unrelated preferences. Only a
// file that exists but cannot be checked safely leaves the source unavailable.
function claudeSettings(t) {
  const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'egdesk-claude-settings-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const folder=path.join(root,'.claude')
  mkdirSync(folder)
  const shared=path.join(folder,'settings.json'), local=path.join(folder,'settings.local.json')
  const save=(file,value)=>writeFileSync(file,typeof value==='string'?value:JSON.stringify(value))
  const hooks=(command,event='SessionStart')=>({hooks:{[event]:[{matcher:'startup',hooks:[{type:'command',command}]}]}})
  const inspect=()=>inspectHookSettings('claude',root)
  const refused=()=>assert.throws(inspect,{code:'CAPABILITY_SOURCE_UNAVAILABLE',httpStatus:409})
  return {root,folder,shared,local,save,hooks,inspect,refused}
}
const wikiCommand='"/fixture/bin/egdesk-dev-wiki" hook SessionStart'

test('Claude project settings prove a declaration only, from either file and without writing to them',t=>{
  const {shared,local,save,hooks,inspect,refused}=claudeSettings(t)
  refused()
  const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
  save(shared,{permissions:{allow:['Read']},...hooks(wikiCommand)})
  const before=[lstatSync(shared).mtimeMs,readFileSync(shared,'utf8')]
  const {at,...found}=inspect()
  assert.deepEqual(found,{feature:'hooks',target:'workspace-settings',provider:'claude',version:'checkout',
    environment:'workspace',aspect:'declaration',layer:'virtual',kind:'observation',source:'inspection',state:'yes',
    sourceHash:digest(shared),timeSlice:'present'})
  assert.ok(Date.parse(at)<=Date.now())
  assert.deepEqual([lstatSync(shared).mtimeMs,readFileSync(shared,'utf8')],before)
  assert.doesNotMatch(JSON.stringify(found),/fixture|settings\.json|Read/)
  save(shared,hooks('"${CLAUDE_PROJECT_DIR}/plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki" hook SessionStart'))
  assert.equal(inspect().state,'yes')
  // Claude Code merges the hook entries of both files.
  save(shared,{})
  save(local,hooks(wikiCommand))
  const merged=inspect()
  assert.equal(merged.state,'yes')
  assert.notEqual(merged.sourceHash,digest(local))
  save(shared,{model:'changed'})
  assert.notEqual(inspect().sourceHash,merged.sourceHash)
  rmSync(shared)
  assert.equal(inspect().state,'yes')
  assert.equal(inspect().sourceHash,digest(local))
})

test('Claude settings without a wiki hook stay unknown, never a negative or an approval',t=>{
  const {shared,local,save,hooks,inspect}=claudeSettings(t)
  for (const value of [{},{hooks:{}},{permissions:{allow:['Bash']}},hooks('echo '+wikiCommand),hooks('"/fixture/other-tool" hook SessionStart'),
    hooks(wikiCommand,'Stop'),hooks('"/fixture/bin/egdesk-dev-wiki" hook-agy SessionStart'),hooks(wikiCommand+' && true'),
    {hooks:{SessionStart:[{hooks:[{type:'prompt',command:wikiCommand}]}]}},
    {'egdesk-dev-wiki':hooks(wikiCommand).hooks}]) {
    save(shared,value)
    assert.equal(inspect().state,'unknown',JSON.stringify(value))
  }
  // The local file wins for a single value, whichever way it points.
  save(shared,{...hooks(wikiCommand),disableAllHooks:true})
  assert.equal(inspect().state,'unknown')
  save(local,{disableAllHooks:false})
  assert.equal(inspect().state,'yes')
  save(shared,hooks(wikiCommand))
  save(local,{disableAllHooks:true})
  assert.equal(inspect().state,'unknown')
})

test('a Claude hook switch that is not a boolean makes the settings unavailable in either file',t=>{
  const {shared,local,save,hooks,inspect,refused}=claudeSettings(t)
  for (const value of ['true','false',null,0,1,[],{}]) {
    save(shared,{...hooks(wikiCommand),disableAllHooks:value})
    refused()
    // A valid value in the other file cannot hide the broken one.
    for (const other of [true,false]) {
      save(local,{disableAllHooks:other})
      refused()
    }
    save(shared,{...hooks(wikiCommand),disableAllHooks:true})
    save(local,{disableAllHooks:value})
    refused()
    // It is just as unreadable when no wiki hook is declared at all.
    save(shared,{})
    refused()
    rmSync(local)
  }
  save(shared,hooks(wikiCommand))
  assert.equal(inspect().state,'yes')
  for (const [value,state] of [[true,'unknown'],[false,'yes']]) {
    save(shared,{...hooks(wikiCommand),disableAllHooks:value})
    assert.equal(inspect().state,state)
  }
})

test('broken, oversized or linked Claude settings are unavailable even beside a valid declaration',t=>{
  const {root,folder,shared,local,save,hooks,inspect,refused}=claudeSettings(t)
  const outside=path.join(root,'elsewhere.json')
  save(outside,hooks(wikiCommand))
  for (const [file,peer] of [[shared,local],[local,shared]]) {
    save(peer,hooks(wikiCommand))
    for (const value of ['{"hooks":','null','[]','{"hooks":null}','{"hooks":[]}',' '.repeat(65537)]) {
      save(file,value)
      refused()
    }
    rmSync(file)
    mkdirSync(file)
    refused()
    rmSync(file,{recursive:true})
    symlinkSync(outside,file)
    refused()
    rmSync(file)
    symlinkSync(path.join(root,'missing.json'),file)
    refused()
    rmSync(file)
    assert.equal(inspect().state,'yes')
    rmSync(peer)
  }
  save(shared,hooks(wikiCommand))
  renameSync(folder,path.join(root,'moved'))
  symlinkSync(path.join(root,'moved'),folder,'dir')
  refused()
  for (const provider of ['gemini','toString',['claude'],undefined]) {
    assert.throws(()=>inspectHookSettings(provider,root),{code:'CAPABILITY_INVALID'})
  }
})

test('a Claude settings observation follows its files without touching the Codex or Antigravity checks',t=>{
  const {root,shared,local,save,hooks,inspect}=claudeSettings(t)
  for (const [folder,value] of [['.codex',hooks(wikiCommand)],['.agents',{'egdesk-dev-wiki':{SessionStart:[
    {type:'command',command:'"/fixture/bin/egdesk-dev-wiki" hook-agy SessionStart'}]}}]]) {
    mkdirSync(path.join(root,folder))
    save(path.join(root,folder,'hooks.json'),value)
  }
  const stable=()=>['codex','antigravity'].map(name=>{
    const {at,...rest}=inspectHookSettings(name,root)
    return rest
  })
  const others=stable()
  assert.deepEqual(others.map(e=>[e.provider,e.state]),[['codex','yes'],['antigravity','yes']])
  save(shared,hooks(wikiCommand))
  const workspace=capabilityWorkspace(root)
  const graph={schemaVersion:1,nodes:[],edges:[],snapshots:[],occurrences:[],referenceEdges:[],wikiWorkspaces:[workspace]}
  for (const {collection,record} of planCapabilityChange(graph,inspect(),workspace).added) graph[collection].push(record)
  const project=()=>projectWikiReaderGraph(graph,{root})
  assert.deepEqual(project().readerEvidence.map(e=>[e.provider,e.aspect,e.state,e.stale]),[['claude','declaration','yes',false]])
  assert.equal(project().readerNeedsRecheck,undefined)
  save(local,{disableAllHooks:true})
  assert.deepEqual(project().snapshots,[])
  assert.equal(project().readerNeedsRecheck,true)
  rmSync(local)
  assert.equal(project().snapshots.length,1)
  assert.deepEqual(stable(),others)
})

test('an incomplete, changed or private record cannot become current through a second write',t=>{
  const {store,record}=fixture(t)
  const doc=record()
  const proof=record({kind:'observation',source:'inspection',state:'yes'})
  for (const alter of [
    graph=>{graph.nodes.find(n=>n.id===proof.id).capability.record.state='no'},
    graph=>{graph.nodes.find(n=>n.id===proof.id).occurrences[0].scope={agentProfileId:'other'}},
    graph=>{graph.edges.find(e=>e.source===proof.id).scope={agentProfileId:'other'}},
    graph=>{graph.occurrences[0].redacted=true},
    graph=>{graph.snapshots[0].occurrences[0].layer='physical'},
    graph=>{graph.edges=graph.edges.filter(e=>e.source!==proof.id)},
  ]) {
    const graph=store.readGraph()
    alter(graph)
    assert.deepEqual(capabilityView(graph).records.map(r=>r.id),[doc.id])
    assert.throws(()=>planCapabilityChange(graph,row({kind:'observation',source:'inspection',at:'2024-05-01T00:00:00.000Z'})),
      {code:'CAPABILITY_UNAVAILABLE'})
  }
  assert.equal(store.readCapabilities().conflicts.length,1)
})

test('bound loopback API records what a document said and inspects only the checked-out manifest',async t=>{
  const {store}=fixture(t)
  const binding={profileId:'b'.repeat(64),token:'d'.repeat(64)}
  let handler
  const server=createServer((req,res)=>void handler(req,res,new URL(req.url,'http://127.0.0.1')))
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  t.after(()=>{server.closeAllConnections();server.close()})
  const {port}=server.address()
  handler=createOntologyHttpHandler({binding,store,port})
  const headers={'x-egdesk-ontology-profile':binding.profileId,'x-egdesk-ontology-token':binding.token,'content-type':'application/json'}
  const url='http://127.0.0.1:'+port+'/ontology/capabilities'
  const call=async (input,status=200,extra={})=>{
    const r=await fetch(url,{headers:{...headers,...extra},...input && {method:'POST',body:JSON.stringify(input)}})
    assert.equal(r.status,status)
    return r.json()
  }
  const first=await call()
  await call(null,409,{'x-egdesk-ontology-profile':'e'.repeat(64)})
  await call(null,403,{'x-egdesk-ontology-token':''})
  const wrote=await call({record:row(),expectedGraphHash:first.graphHash})
  await call({record:row(),expectedGraphHash:first.graphHash},409)
  await call({record:inspectHookDeclaration('codex'),expectedGraphHash:wrote.graphHash},403)
  await call({inspectHooks:'other',expectedGraphHash:wrote.graphHash},400)
  let graphHash=wrote.graphHash
  for(const provider of ['antigravity','codex','claude']){
    const result=await call({inspectHooks:provider,expectedGraphHash:graphHash})
    graphHash=result.graphHash
  }
  const view=await call()
  assert.equal(view.records.length,4)
  assert.equal(view.conflicts.length,1)
  assert.ok(view.records.filter(r=>r.kind==='observation').every(r=>r.state==='yes' && r.aspect==='declaration'))
  assert.ok(!JSON.stringify(view).includes(process.cwd()))
  const readMap=async()=> (await fetch(url.replace('/capabilities','/graph'),{headers})).json()
  assert.equal((await readMap()).readerEvidence,undefined)
  handler=createOntologyHttpHandler({binding,store,port,mapV2:true})
  const map=await readMap()
  assert.equal(map.readerEvidence.length,3)
  const current=map.readerEvidence.find(e=>e.statements)
  assert.equal(current.aspect,'declaration')
  assert.equal(current.source,'manifest')
  assert.equal(current.statements[0].source,'readme')
  assert.equal(current.statements[0].state,'no')
  assert.doesNotMatch(JSON.stringify(map.readerEvidence),/sourceHash|wikiWorkspace|payload|filePath|recordId/)
  assert.equal(store.readGraph().readerEvidence,undefined)
})

const take = (store, parts, options={}) => store.recordCapabilitySnapshot({
  subject:'project-wiki', concept:'dev-wiki', layer:'virtual', timeSlice:'present', parts,
  expectedGraphHash:store.status().graphHash, ...options,
})
const observed = {kind:'observation',source:'inspection',state:'yes',version:'1.3'}
const part = (key, record, parentKey=null)=>({key,evidenceId:record.id,parentKey})
const wikiGraph = (store, wikiWorkspaces = [capabilityWorkspace()]) => ({ ...store.readGraph(), wikiWorkspaces })
const readerFrame = (graph, {subjectId,snapshotId}, options={}) => buildOntologyHumanModel(graph,{subjectId,...options})
  .focusedTopic.reader.byKey.get('snapshot:'+snapshotId)

test('undo restores a runtime observation beside the independent inspection',t=>{
  const {store,record}=fixture(t)
  record(observed)
  record({...observed,source:'runtime',state:'no'})
  const before=store.readCapabilities()
  const revision=record({...observed,source:'runtime',at:'2024-03-01T00:00:00.000Z'})
  assert.deepEqual(store.readCapabilities().sourceConflicts,[])
  assert.equal(store.revertChange(revision.changeId).reverted,true)
  const restored=store.readCapabilities()
  assert.deepEqual(restored.records,before.records)
  assert.deepEqual(restored.sourceConflicts,before.sourceConflicts)
  assert.deepEqual(restored.sourceConflicts.map(c=>c.kind),['observation_vs_observation'])
  assert.equal(store.integrity().ok,true)
})

test('undo after a two-source recapture restores both proofs and exactly one live composition',t=>{
  const {store}=fixture(t)
  const capture=(at,state)=>take(store,[
    {key:'settings',observation:row({...observed,at})},
    {key:'running',observation:row({...observed,source:'runtime',state,at})},
  ])
  const first=capture('2024-02-01T00:00:00.000Z','no')
  const before=projectWikiReaderGraph(wikiGraph(store))
  const next=capture('2024-03-01T00:00:00.000Z','yes')
  assert.equal(store.readCapabilities().records.filter(r=>r.status==='superseded').length,2)
  assert.equal(store.revertChange(next.changeId).reverted,true)
  const restored=projectWikiReaderGraph(wikiGraph(store))
  assert.deepEqual(restored,before)
  assert.deepEqual(restored.snapshots.map(s=>s.id),[first.id])
  assert.deepEqual(restored.readerEvidence.map(r=>r.source),['inspection','runtime'])
  assert.equal(store.integrity().ok,true)
})

test('undo cannot reopen an older revision over a newer observation from the same source',t=>{
  const {store,record}=fixture(t)
  record(observed)
  const revision=record({...observed,state:'no',at:'2024-03-01T00:00:00.000Z'})
  record({...observed,at:'2024-04-01T00:00:00.000Z'})
  const before=store.readGraph()
  assert.throws(()=>store.revertChange(revision.changeId),{code:'ONTOLOGY_CHANGED_SINCE',httpStatus:409})
  assert.deepEqual(store.readGraph(),before)
})

test('conflict order is stable across opposite evidence insertion orders',t=>{
  const rows=[
    {...observed,kind:'document_claim',source:'manual',state:'no'},
    {...observed,kind:'document_claim',source:'release_notes'},
    {...observed,source:'runtime',state:'no'}, observed, {...observed,source:'device'},
  ]
  const collect=order=>{
    const {store,record}=fixture(t)
    for(const value of order) record(value)
    const {sourceConflicts,conflicts}=store.readCapabilities()
    const map=projectWikiReaderGraph(wikiGraph(store))
    const entry=map.readerEvidence.find(r=>r.source==='runtime')
    const proof=readerFrame(map,map.snapshots.find(s=>s.snapshotId===entry.snapshotId)).root.proof
    return {sourceConflicts,conflicts,annotation:entry.conflicts,display:proof.conflicts}
  }
  const forward=collect(rows)
  assert.deepEqual(collect(rows.toReversed()),forward)
  assert.deepEqual(forward.sourceConflicts.map(c=>[c.kind,c.left.source,c.right.source]),[
    ['claim_vs_claim','manual','release_notes'],
    ['claim_vs_observation','manual','device'],
    ['claim_vs_observation','manual','inspection'],
    ['claim_vs_observation','release_notes','runtime'],
    ['observation_vs_observation','device','runtime'],
    ['observation_vs_observation','inspection','runtime'],
  ])
  assert.deepEqual(forward.display,forward.annotation)
})

test('source conflicts survive public projection, while time revisions supersede only their own source',t=>{
  const {store,record}=fixture(t)
  const at='2024-03-01T00:00:00.000Z', later='2024-04-01T00:00:00.000Z'
  const manual=record({source:'manual',version:'1.3'})
  record({source:'release_notes',version:'1.3',state:'yes',at})
  assert.deepEqual(store.readCapabilities().sourceConflicts,[{
    subjectId:manual.subjectId,kind:'claim_vs_claim',
    left:{source:'manual',state:'no',observedAt:row().at},
    right:{source:'release_notes',state:'yes',observedAt:at},
  }])
  assert.equal(store.readGraph().occurrences.length,0)
  const first=record(observed)
  const second=record({...observed,source:'runtime',state:'no',at})
  const view=store.readCapabilities()
  assert.deepEqual(new Set(view.records.map(r=>r.subjectId)),new Set([first.subjectId]))
  assert.equal(view.records.filter(r=>r.status==='observed').length,2)
  assert.equal(view.conflicts.length,2)
  assert.deepEqual(view.sourceConflicts.map(c=>c.kind).sort(),
    ['claim_vs_claim','claim_vs_observation','claim_vs_observation','observation_vs_observation'])
  const standalone=projectWikiReaderGraph(wikiGraph(store))
  assert.deepEqual(new Set(standalone.snapshots.map(s=>s.id)),new Set([first.id,second.id]))
  const frame=take(store,[part('check',first),part('process',second)])
  const graph=wikiGraph(store)
  const map=projectWikiReaderGraph(graph)
  for(const projection of [map,projectReaderEvidence(graph)]){
    const rows=projection.readerEvidence.filter(r=>r.snapshotId===frame.snapshotId)
    assert.equal(rows.length,2)
    for(const entry of rows){
      assert.deepEqual(entry.conflicts.map(c=>c.kind).sort(),
        ['claim_vs_claim','claim_vs_observation','observation_vs_observation'])
      assert.deepEqual(entry.conflicts.find(c=>c.kind==='observation_vs_observation'),{
        kind:'observation_vs_observation',
        left:{source:'inspection',state:'yes',observedAt:row().at},
        right:{source:'runtime',state:'no',observedAt:at},
      })
      assert.ok(Object.isFrozen(entry.conflicts))
      assert.doesNotMatch(JSON.stringify(entry),/sourceHash|workspaceId|capability-evidence|[a-f0-9]{64}/)
    }
  }
  const rendered=readerFrame(JSON.parse(JSON.stringify(map)),frame)
  for(const entry of map.readerEvidence){
    const proof=rendered.byKey.get('part:'+entry.refId).proof
    assert.deepEqual(proof.conflicts,entry.conflicts)
    assert.ok(Object.isFrozen(proof.conflicts) && proof.conflicts.every(c=>
      Object.isFrozen(c) && Object.isFrozen(c.left) && Object.isFrozen(c.right)))
    assert.ok(proof.statements.some(s=>s.includes('관측과 문서 내용이 다릅니다')))
  }
  const forged=structuredClone(map)
  const target=forged.readerEvidence[0]
  target.conflicts.find(c=>c.kind==='claim_vs_claim').right.observedAt=later
  target.conflicts.find(c=>c.kind==='observation_vs_observation').left.state='no'
  target.conflicts.find(c=>c.kind==='claim_vs_observation').right.sourceHash='private'
  assert.equal(readerFrame(forged,frame).byKey.get('part:'+target.refId).proof.conflicts,undefined)
  const hidden=projectWikiReaderGraph({...graph,prohibitions:[manual.id,second.id]})
  assert.ok(hidden.readerEvidence.length)
  assert.ok(hidden.readerEvidence.every(e=>!e.conflicts))
  assert.doesNotMatch(JSON.stringify(hidden),/manual|runtime/)
  const revision=record({...observed,source:'runtime',state:'yes',at:later})
  record({source:'manual',version:'1.3',state:'yes',at:later})
  const updated=store.readCapabilities()
  assert.deepEqual(updated.conflicts,[])
  assert.deepEqual(updated.sourceConflicts,[])
  assert.deepEqual(updated.records.filter(r=>r.status==='observed').map(r=>r.id),[first.id,revision.id])
  const current=projectWikiReaderGraph(wikiGraph(store))
  assert.equal(current.snapshots.find(s=>s.id===revision.id).continuesFrom,second.snapshotId)
  assert.ok(current.readerEvidence.every(r=>!r.conflicts))
  assert.equal(store.integrity().ok,true)
})

test('only a visible current observation of the same capability can substantiate a peer conflict',t=>{
  const {store,record}=fixture(t)
  const inspected=record(observed)
  const runtime=record({...observed,source:'runtime',state:'no'})
  const frame=take(store,[part('file',inspected),part('process',runtime)])
  const view=projectWikiReaderGraph(wikiGraph(store))
  const local=view.readerEvidence.find(r=>r.source==='inspection')
  const peer=view.readerEvidence.find(r=>r.source==='runtime')
  const proof=(graph,options)=>readerFrame(graph,frame,options).byKey.get('part:'+local.refId).proof
  assert.deepEqual(proof(view).conflicts,local.conflicts)
  const full=projectReaderEvidence(store.readGraph())
  assert.deepEqual(proof(full).conflicts,local.conflicts)
  assert.equal(proof(full,{prohibitedIds:[runtime.id]}).conflicts,undefined)
  for(const id of [peer.refId,runtime.id]){
    const filtered=proof(view,{prohibitedIds:new Set([id])})
    assert.equal(filtered.conflicts,undefined)
    assert.doesNotMatch(JSON.stringify(filtered),/runtime/)
  }
  for(const patch of [{target:'another'},{provider:'other'},{version:'1.4'},{state:'yes'},
    {stale:true},{timeSlice:'past'},{at:'2024-01-01T00:00:00.000Z'}]){
    const copy=structuredClone(view)
    Object.assign(copy.readerEvidence.find(r=>r.refId===peer.refId),patch)
    assert.equal(proof(copy).conflicts,undefined)
  }
  const forged=structuredClone(view)
  const pair=forged.readerEvidence.find(r=>r.refId===local.refId).conflicts[0]
  pair.right.source='manifest'
  assert.equal(proof(forged).conflicts,undefined)
  const withoutPeer={...view,readerEvidence:[local]}
  assert.equal(proof(withoutPeer).conflicts,undefined)
  assert.equal(proof({...view,readerEvidence:[...view.readerEvidence,peer]}).conflicts,undefined)
  assert.deepEqual(proof(view).conflicts,local.conflicts)
})

test('a masked version cannot supply the hidden peer of another version measured at the same time',t=>{
  const {store,record}=fixture(t)
  const version='a'.repeat(32)
  const first=record({...observed,version})
  const peer=record({...observed,version,source:'runtime',state:'no'})
  const other=record({...observed,version:'b'.repeat(32),source:'runtime',state:'no'})
  const otherFile=record({...observed,version:'b'.repeat(32)})
  const frame=take(store,[part('file',first),part('process',peer),part('other',other),part('second-file',otherFile)])
  const view=projectWikiReaderGraph(wikiGraph(store))
  assert.ok(view.readerEvidence.every(r=>r.version==='unversioned'))
  const key='part:'+view.readerEvidence.find(r=>r.source==='inspection').refId
  assert.equal(readerFrame(view,frame).byKey.get(key).proof.conflicts.length,1)
  const filtered=readerFrame(view,frame,{prohibitedIds:[peer.id]})
  assert.equal(filtered.parts.length,3)
  assert.equal(filtered.parts.filter(p=>p.proof.conflicts?.length).length,2)
  assert.equal(filtered.byKey.get(key).proof.conflicts,undefined)
  assert.doesNotMatch(JSON.stringify(filtered.byKey.get(key).proof),/conflictGroup/)
  assert.doesNotMatch(JSON.stringify(view),/a{32}|b{32}|sourceHash/)
})

test('a past composition cannot borrow current conflicts from the observation it retains',t=>{
  const {store,record}=fixture(t)
  const proof=record(observed)
  const peer=record({...observed,source:'runtime',state:'no'})
  record({...observed,kind:'document_claim',source:'manual',state:'no'})
  const parts=[part('file',proof),part('process',peer)]
  const old=take(store,parts)
  const next=take(store,[...parts,part('extra',record({...observed,target:'extra',at:'2024-03-01T00:00:00.000Z'}))])
  const map=projectWikiReaderGraph(wikiGraph(store))
  const past=map.readerEvidence.find(r=>r.snapshotId===old.snapshotId && r.source==='inspection')
  const current=map.readerEvidence.find(r=>r.snapshotId===next.snapshotId && r.source==='inspection')
  assert.equal(past.timeSlice,'present')
  assert.equal(map.occurrences.find(o=>o.refId===past.refId).timeSlice,'past')
  assert.equal(current.conflicts.length,2)
  past.conflicts=current.conflicts
  const shown=readerFrame(map,old).byKey.get('part:'+past.refId).proof
  assert.equal(shown.conflicts,undefined)
  assert.doesNotMatch(shown.statements[0],/관측과 문서 내용이 다릅니다/)
  assert.deepEqual(readerFrame(map,next).byKey.get('part:'+current.refId).proof.conflicts,current.conflicts)
})

test('a peer left out of the next composition stays current beside it and keeps their conflict',t=>{
  const {store,record}=fixture(t)
  const later='2024-03-01T00:00:00.000Z'
  const file=record(observed)
  const process=record({...observed,source:'runtime',state:'no'})
  const first=take(store,[part('file',file),part('process',process)])
  const revised=record({...observed,at:later})
  const next=take(store,[part('file',revised)])
  const graph=wikiGraph(store)
  const map=projectWikiReaderGraph(graph)
  // The recaptured file does not gain a second, standalone copy beside the
  // composition that holds it, and neither does its superseded revision.
  assert.deepEqual(map.snapshots.map(s=>s.id).sort(),[first.id,next.id,process.id].sort())
  const find=id=>map.snapshots.find(s=>s.id===id)
  assert.equal(find(first.id).status,'superseded')
  assert.equal(find(next.id).continuesFrom,first.snapshotId)
  assert.equal(find(process.id).status,'observed')
  const pair={kind:'observation_vs_observation',left:{source:'inspection',state:'yes',observedAt:later},
    right:{source:'runtime',state:'no',observedAt:row().at}}
  assert.deepEqual(readerFrame(map,next).parts.map(p=>p.proof.conflicts),[[pair]])
  assert.deepEqual(readerFrame(map,process).root.proof.conflicts,[pair])
  assert.ok(readerFrame(map,first).parts.every(p=>p.proof.conflicts===undefined))
  const hidden=projectWikiReaderGraph({...graph,prohibitions:[process.id]})
  // Without the first composition, the older file check has no other place.
  assert.deepEqual(hidden.snapshots.map(s=>s.id).sort(),[next.id,file.id,revised.id].sort())
  assert.ok(hidden.readerEvidence.every(e=>!e.conflicts))
  assert.doesNotMatch(JSON.stringify(hidden),/runtime/)
  assert.equal(readerFrame(map,next,{prohibitedIds:new Set([process.id])}).parts[0].proof.conflicts,undefined)
  // Once a live composition uses the peer again, no separate copy remains.
  const extra=record({...observed,target:'extra',at:'2024-04-01T00:00:00.000Z'})
  const joined=take(store,[part('file',revised),part('process',process),part('extra',extra)])
  assert.deepEqual(projectWikiReaderGraph(wikiGraph(store)).snapshots.map(s=>s.id).sort(),
    [first.id,next.id,joined.id].sort())
  store.revertChange(joined.changeId)
  store.revertChange(extra.changeId)
  assert.deepEqual(projectWikiReaderGraph(wikiGraph(store)),map)
  assert.equal(store.integrity().ok,true)
})

test('a peer that returns to its own entry brings its whole history and no other source',t=>{
  const {store,record}=fixture(t)
  const early=record({...observed,source:'runtime',at:'2024-01-15T00:00:00.000Z'})
  const original=record({...observed,at:'2024-01-15T00:00:00.000Z'})
  const base=take(store,[part('file',original),part('process',early)])
  const file=record({...observed,at:'2024-03-01T00:00:00.000Z'})
  const process=record({...observed,source:'runtime',state:'no',at:'2024-03-01T00:00:00.000Z'})
  const next=take(store,[part('file',file),part('process',process)])
  const final=take(store,[part('file',record({...observed,at:'2024-04-01T00:00:00.000Z'}))])
  const map=projectWikiReaderGraph(wikiGraph(store))
  assert.deepEqual(map.snapshots.map(s=>s.id).sort(),[base.id,next.id,final.id,early.id,process.id].sort())
  assert.equal(map.snapshots.find(s=>s.id===process.id).continuesFrom,early.snapshotId)
  // A plan is no competing source. It still shares the subject's timeline.
  const goal=record({...roadmap,at:'2024-05-01T00:00:00.000Z'})
  assert.equal(goal.subjectId,file.subjectId)
  const ids=projectWikiReaderGraph(wikiGraph(store)).snapshots.map(s=>s.id)
  assert.equal(new Set(ids).size,ids.length)
  assert.ok([goal,file,original].every(e=>ids.includes(e.id)))
})

test('cancelling a whole planned composition does not list its parts as open plans again',t=>{
  const {store,record}=fixture(t)
  const goal=record(roadmap), other=record({...roadmap,provider:'other'})
  const plan=take(store,[part('hook',goal),part('other',other)],{timeSlice:'future'})
  const statuses=()=>projectWikiReaderGraph(wikiGraph(store)).snapshots.map(s=>[s.id,s.status])
  assert.deepEqual(statuses(),[[plan.id,'planned']])
  store.applySnapshotTransition({snapshotId:plan.snapshotId,kind:'cancel',expectedGraphHash:store.status().graphHash,
    provenance:{confirmationId:'cancel-whole-plan'}})
  assert.deepEqual(statuses(),[[plan.id,'cancelled']])
})

test('the reader drops reversed peer pairs and displays each canonical conflict once',t=>{
  const {store,record}=fixture(t)
  const first=record(observed)
  record({...observed,source:'runtime',state:'no'})
  record({...observed,kind:'document_claim',source:'manual',state:'no'})
  record({...observed,kind:'document_claim',source:'release_notes'})
  const view=projectWikiReaderGraph(wikiGraph(store))
  const entry=view.readerEvidence.find(r=>r.source==='inspection')
  const pairs=entry.conflicts
  const reversed=pairs.filter(p=>p.kind!=='claim_vs_observation').map(({kind,left,right})=>({kind,left:right,right:left}))
  assert.equal(reversed.length,2)
  entry.conflicts=reversed
  assert.equal(readerFrame(view,first).root.proof.conflicts,undefined)
  entry.conflicts=[...reversed,...pairs,...structuredClone(pairs)]
  assert.deepEqual(readerFrame(view,first).root.proof.conflicts,pairs)
})

test('one capture keeps two independent probes but never treats unknown or past evidence as disagreement',t=>{
  const {store,record}=fixture(t)
  record({...observed,source:'device',state:'unknown'})
  record({...observed,source:'runtime',state:'no',timeSlice:'past'})
  const frame=take(store,[
    {key:'file',observation:row(observed)},
    {key:'process',observation:row({...observed,source:'runtime',state:'no'})},
  ])
  const map=projectWikiReaderGraph(wikiGraph(store))
  assert.equal(store.readCapabilities().sourceConflicts.length,1)
  assert.equal(map.readerEvidence.filter(r=>r.snapshotId===frame.snapshotId).length,2)
  for(const entry of map.readerEvidence){
    if(entry.timeSlice==='past' || entry.state==='unknown') assert.equal(entry.conflicts,undefined)
    else assert.deepEqual(entry.conflicts.map(c=>c.kind),['observation_vs_observation'])
  }
  assert.ok(store.revertChange(frame.changeId).changed)
  assert.deepEqual(store.readCapabilities().sourceConflicts,[])
})

// Legacy observations with no event counts. Only synthetic records enter the
// host binding, without launching the CLI or inspecting checkout settings.
const hookStage=(aspect,change={})=>bindHostObservation(row({...observed,provider:'codex',version:'1.2.3',
  target:aspect==='presence'?'codex-hook-list':'codex-wiki-hooks',environment:'session',aspect,
  sourceHash:'a'.repeat(64),...change}),new URL('../../../',import.meta.url))
const hookSettings={key:'config',observation:row({...observed,provider:'codex',target:'workspace-settings',
  version:'1.2.3',sourceHash:'c'.repeat(64)})}
const hookList={key:'listing',parentKey:'config',observation:hookStage('presence')}

// Exercise the trusted process binding without launching a CLI or reading an
// installed profile. Each reply describes the synthetic checkout in the fixture.
async function measuredStages(t,root,listed=true) {
  mkdirSync(path.join(root,'.git'))
  for (const file of REPO_MARKERS) {
    mkdirSync(path.dirname(path.join(root,file)),{recursive:true})
    writeFileSync(path.join(root,file),'')
  }
  const events=['SessionStart','UserPromptSubmit','PreToolUse','SubagentStart','PostToolUse','Stop']
  const hooks=listed ? events.map((name,i)=>({
    handlerType:'command',eventName:name[0].toLowerCase()+name.slice(1),source:'project',
    command:'"'+path.join(root,'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki')+'" hook '+name,
    sourcePath:path.join(root,'.codex/hooks.json'),isManaged:false,enabled:false,
    trustStatus:i<4?'trusted':'untrusted',key:String(i),currentHash:'example',displayOrder:i,timeoutSec:10,
  })) : []
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
  child.stdin.on('finish',()=>child.emit('close'))
  child.stdin.on('data',chunk=>{
    const {id}=JSON.parse(chunk)
    if (!id) return
    const result=id===1?{userAgent:'Fixture/1.2.3'}:{data:[{cwd:root,hooks,errors:[],warnings:[]}]}
    queueMicrotask(()=>child.stdout.write(JSON.stringify({id,result})+'\n'))
  })
  const launch=t.mock.method(childProcess,'spawn',()=>child)
  try {
    const report=await probeCodexWikiHooks({cwd:root,launch})
    assert.equal(report.error,null)
    return report.records
  } finally { launch.mock.restore() }
}

test('partial approval, zero activation and an empty listing survive a composite capture and both readers',async t=>{
  for(const listed of [true,false]){
    const {store,dbPath}=fixture(t)
    const root=path.dirname(dbPath), workspace=capabilityWorkspace(root)
    const records=await measuredStages(t,root,listed)
    const parts=records.map(observation=>({key:observation.aspect,observation,
      parentKey:observation.aspect==='presence'?null:'presence'}))
    const input={subject:'project-wiki',concept:'dev-wiki',layer:'virtual',timeSlice:'present',parts}
    const planned=parts.map(({key,parentKey,observation:{target,version,aspect,environment,provider}})=>{
      const record=row({...roadmap,target,version,aspect,environment,provider})
      return part(key,store.recordCapability({record,expectedGraphHash:store.status().graphHash},{root}),parentKey)
    })
    const plan=store.recordCapabilitySnapshot({...input,timeSlice:'future',parts:planned,
      expectedGraphHash:store.status().graphHash},{root})
    const save=parts=>store.recordCapabilitySnapshot({...input,parts,expectedGraphHash:store.status().graphHash},{root})
    const frame=save(parts)
    const graph=wikiGraph(store,[workspace])
    const saved=graph.snapshots.find(s=>s.id===frame.id)
    assert.equal(save(saved.occurrences.slice(1).map(o=>({key:o.role,evidenceId:o.evidenceId,
      parentKey:o.role==='presence'?null:'presence'}))).unchanged,true)
    const summary=rows=>rows.map(r=>[r.state,r.observedCount,r.expectedCount])
    const expected=listed?[['yes',6,6],['unknown',4,6],['no',0,6]]:
      [['no',0,6],['unknown',undefined,undefined],['unknown',undefined,undefined]]
    assert.deepEqual(summary(store.readCapabilities({root}).records.filter(r=>r.kind==='observation')),expected)
    const map=projectWikiReaderGraph(graph,{root})
    for(const view of [map,projectReaderEvidence(graph,{root})]){
      assert.deepEqual(summary(view.readerEvidence.filter(r=>r.snapshotId===frame.snapshotId)),expected)
    }
    const reader=readerFrame(map,frame)
    assert.deepEqual(summary(records.map(e=>reader.byKey.get('part:'+saved.rootRef+'.'+e.aspect).proof)),expected)
    const future=readerFrame(map,plan)
    assert.deepEqual(future.parts.map(p=>p.proof.planStatus),listed?
      ['matched','unobserved','verified_absent']:['verified_absent','unobserved','unobserved'])
    assert.equal(store.integrity().ok,true)
  }
})

test('bad observation states and contradictory counts reject the whole capture with 400',t=>{
  const {store}=fixture(t)
  const before=store.readGraph()
  const list={...hookList.observation,observedCount:4,expectedCount:6,state:'unknown'}
  for(const patch of [{state:''},{state:'absent'},{state:null},{state:false},{state:'yes'},{state:'no'},
    {observedCount:0},{observedCount:6},{observedCount:7},{observedCount:-1},{observedCount:2.5},
    {observedCount:'4'},{expectedCount:0},{expectedCount:null},{expectedCount:undefined},{totalCount:6}]){
    assert.throws(()=>take(store,[hookSettings,{...hookList,observation:{...list,...patch}}]),
      {code:'CAPABILITY_INVALID',httpStatus:400})
  }
  assert.throws(()=>take(store,[hookSettings,{...hookList,observation:list}]),{httpStatus:403})
  assert.deepEqual(store.readGraph(),before)
})

test('Codex approval and activation require the exact direct listing parent before any part is committed',t=>{
  const {store}=fixture(t)
  const before=store.readGraph()
  for (const aspect of ['trust','activation']) {
    const stage={key:'result',parentKey:'listing',observation:hookStage(aspect)}
    const invalid=[
      [{...stage,parentKey:null}],
      [hookSettings,hookList,{...stage,parentKey:'config'}],
      [hookSettings,hookList,{key:'intermediate',parentKey:'listing',observation:hookStage('trust')},
        {...stage,parentKey:'intermediate'}],
      ...[{version:'1.2.4'},{at:'2024-02-02T00:00:00.000Z'},{sourceHash:'b'.repeat(64)},{target:'another-list'}]
        .map(change=>[hookSettings,{...hookList,observation:hookStage('presence',change)},stage]),
    ]
    for (const parts of invalid) {
      assert.throws(()=>take(store,parts),{code:'CAPABILITY_INVALID'})
      assert.deepEqual(store.readGraph(),before)
    }
  }
  const save=record=>store.recordCapability({record,expectedGraphHash:store.status().graphHash})
  const trust=save(hookStage('trust')), activation=save(hookStage('activation'))
  assert.deepEqual(projectWikiReaderGraph(wikiGraph(store)).readerEvidence.map(e=>e.aspect),['trust','activation'])
  const list=save(hookList.observation)
  const parts=[part('listing',list),part('approval',trust,'listing'),part('enabled',activation,'listing')]
  assert.throws(()=>take(store,[...parts.slice(0,2),part('enabled',activation,'approval')]),{code:'CAPABILITY_INVALID'})
  const frame=take(store,parts)
  assert.equal(take(store,parts).unchanged,true)
  const view=projectWikiReaderGraph(wikiGraph(store))
  assert.deepEqual(view.snapshots.map(s=>s.id),[frame.id])
  assert.deepEqual(view.readerEvidence.map(e=>e.aspect),['presence','trust','activation'])
  assert.equal(store.integrity().ok,true)
})

test('both readers drop a misbound stored Codex composition while retaining its independent observations',t=>{
  const {store}=fixture(t)
  take(store,[hookSettings,hookList,{key:'approval',parentKey:'listing',observation:hookStage('trust')},
    {key:'enabled',parentKey:'listing',observation:hookStage('activation')}])
  const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
  // Model a complete older archive. Recompute the revision IDs, including
  // ancestry, so an invalid digest cannot mask a missing parent check.
  const archive=({role='approval',parent='listing',counted=false,change={}}={})=>{
    let graph=wikiGraph(store)
    delete graph.membrainLog
    for (const aspect of ['presence','trust','activation']) {
      const doc=graph.nodes.find(n=>n.capability?.record.aspect===aspect)
      const e=doc.capability.record
      if (counted) Object.assign(e,{observedCount:6,expectedCount:6})
      if (aspect==='trust') Object.assign(e,change)
      const revision=hash([doc.subjectId,e])
      graph=JSON.parse(JSON.stringify(graph).replaceAll(doc.rootRef.slice('occ.'.length),revision))
    }
    const s=graph.snapshots.find(s=>s.capabilitySubject)
    const doc=graph.nodes.find(n=>n.id===s.id)
    const [root,...children]=s.occurrences
    const parentRef=children.find(o=>o.role===parent).refId
    for (const copy of [s.occurrences,doc.occurrences,graph.occurrences]) copy.find(o=>o.role===role).parentRef=parentRef
    const roles=new Map(s.occurrences.map(o=>[o.refId,o.role??null]))
    const tuples=children.map(o=>[o.role,roles.get(o.parentRef),o.evidenceId])
    const revision=hash([s.subjectId,root.conceptId,root.layer,s.timeSlice,tuples])
    const input={subject:s.capabilitySubject,concept:'dev-wiki',layer:root.layer,timeSlice:s.timeSlice,
      parts:tuples.map(([key,parentKey,evidenceId])=>({key,parentKey,evidenceId}))}
    return {input,graph:JSON.parse(JSON.stringify(graph).replaceAll(s.rootRef.slice('system.'.length),revision))}
  }
  for (const counted of [false,true]) {
    const good=archive({counted})
    assert.equal(planCapabilitySnapshot(good.graph,good.input).unchanged,true)
    assert.equal(projectWikiReaderGraph(good.graph).snapshots[0].occurrences.length,5)
    for (const options of [
      {parent:'config'},{role:'enabled',parent:'config'},{role:'enabled',parent:'approval'},
      {change:{at:'2024-01-01T00:00:00.000Z'}},{change:{sourceHash:'b'.repeat(64)}},
      {change:{observedCount:4,expectedCount:4}},
    ]) {
      const {graph,input}=archive({counted,...options})
      const ids=capabilityView(graph).records.map(r=>r.snapshotId)
      assert.equal(ids.length,4)
      assert.throws(()=>planCapabilitySnapshot(graph,input),{code:'CAPABILITY_INVALID'})
      const map=projectWikiReaderGraph(graph)
      assert.deepEqual(map.snapshots.map(s=>s.snapshotId),ids)
      assert.deepEqual(map.referenceEdges,[])
      for (const view of [map,projectReaderEvidence(graph)]) {
        assert.deepEqual(view.readerEvidence.map(e=>e.snapshotId),ids)
      }
    }
  }
})

test('only the map V2 GET for a marked hook DB returns the read-only schema, without other integrations',async t=>{
  const {store,record}=fixture(t)
  const proof=record(observed)
  const graph=wikiGraph(store)
  const original=structuredClone(graph)
  const binding={profileId:'b'.repeat(64),token:'d'.repeat(64)}
  const headers={'x-egdesk-ontology-profile':binding.profileId,'x-egdesk-ontology-token':binding.token}
  let handler, extras=0
  const server=createServer((req,res)=>void handler(req,res,new URL(req.url,'http://127.0.0.1')))
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  t.after(()=>{server.closeAllConnections();server.close()})
  const {port}=server.address()
  const read=async(raw,mapV2,options={},query='',status=200)=>{
    handler=createOntologyHttpHandler({binding,port,store:{readGraph:()=>raw},mapV2,...options})
    const response=await fetch('http://127.0.0.1:'+port+'/ontology/graph'+query,{headers})
    assert.equal(response.status,status)
    return response.json()
  }
  const off=await read(graph,false,{},'',503)
  assert.equal(off.code,'ONTOLOGY_STORE_UNAVAILABLE')
  assert.deepEqual(Object.keys(off).sort(),['code','error'])
  const ordinary=await read(store.readGraph(),true)
  assert.equal(ordinary.schemaVersion,1)
  assert.equal(ordinary.readerOnly,undefined)
  const regular=await read({...graph,schemaVersion:3},true,{windowLog:true})
  assert.equal(regular.windowLog,true)
  assert.equal(regular.readerOnly,undefined)
  const map=await read(graph,()=>true,{
    windowLog:true,logLink:true,lint:true,factSplit:true,membrain:{recordLinks:()=>true},upkeep:{on:()=>true},
    readResourceNodes:()=>{extras++},resolveVpcSource:()=>{extras++},
  },'?includeResources=1')
  assert.deepEqual(Object.keys(map).sort(),['edges','mapV2','nodes','occurrences','readerEvidence','readerOnly','referenceEdges','schemaVersion','snapshots'])
  assert.equal(map.schemaVersion,3)
  assert.equal(map.readerOnly,true)
  assert.equal(map.mapV2,true)
  assert.equal(map.snapshots[0].snapshotId,proof.snapshotId)
  assert.equal(map.readerEvidence[0].refId,map.snapshots[0].rootRef)
  assert.equal(extras,0)
  assert.deepEqual(graph,original)
  const malformed=await read({...graph,wikiWorkspaces:['wrong']},true,{},'',503)
  assert.equal(malformed.code,'ONTOLOGY_STORE_UNAVAILABLE')
  assert.throws(()=>projectWikiReaderGraph(store.readGraph()),{code:'CAPABILITY_INVALID'})
})

test('wiki reader selects the bridge checkout in a shared DB and returns no rows for an unlisted checkout',t=>{
  const {store,record,dbPath}=fixture(t)
  const root=path.dirname(dbPath)
  const mine=take(store,[part('local',record(observed))])
  const otherProof=store.recordCapability({record:row({...observed,provider:'other-provider'}),
    expectedGraphHash:store.status().graphHash},{root})
  const other=store.recordCapabilitySnapshot({subject:'other-system',concept:'dev-wiki',layer:'virtual',
    timeSlice:'present',parts:[part('other-part',otherProof)],expectedGraphHash:store.status().graphHash},{root})
  const graph=wikiGraph(store,[capabilityWorkspace(root),capabilityWorkspace()])
  const local=projectWikiReaderGraph(graph), remote=projectWikiReaderGraph(graph,{root})
  assert.deepEqual(local.snapshots.map(s=>s.snapshotId),[mine.snapshotId])
  assert.deepEqual(remote.snapshots.map(s=>s.snapshotId),[other.snapshotId])
  assert.doesNotMatch(JSON.stringify(local),/other-provider|other-system|other-part/)
  assert.doesNotMatch(JSON.stringify(remote),/project-wiki|antigravity/)
  const denied=projectWikiReaderGraph({...graph,wikiWorkspaces:[capabilityWorkspace(root)]})
  assert.deepEqual(denied,{schemaVersion:3,mapV2:true,readerOnly:true,nodes:[],edges:[],snapshots:[],
    occurrences:[],referenceEdges:[],readerEvidence:[]})
})

test('only a complete public checkout observation can add the anonymous recheck flag to the wiki reader',t=>{
  const {store,dbPath}=fixture(t)
  const root=path.dirname(dbPath), workspace=capabilityWorkspace(root)
  const folder=path.join(root,'.codex'), file=path.join(folder,'hooks.json')
  mkdirSync(folder)
  writeFileSync(file,JSON.stringify({hooks:{SessionStart:[{hooks:[{type:'command',
    command:'"/fixture/bin/egdesk-dev-wiki" hook SessionStart'}]}]}}))
  const observed=inspectHookSettings('codex',root)
  const project=g=>projectWikiReaderGraph(g,{root})
  const blank=wikiGraph(store,[workspace])
  const empty=project(blank)
  assert.equal(Object.hasOwn(empty,'readerNeedsRecheck'),false)
  assert.deepEqual(project({...blank,readerNeedsRecheck:true,readerEvidence:[{stale:true}]}),empty)
  const capture=change=>{
    const g=structuredClone(blank)
    const {added}=planCapabilityChange(g,{...observed,...change},workspace)
    for (const {collection,record} of added) g[collection].push(record)
    return g
  }
  const graph=capture()
  assert.equal(project(graph).snapshots.length,1)
  const original=structuredClone(graph)
  rmSync(file)
  assert.deepEqual(project(graph),{...empty,readerNeedsRecheck:true})
  assert.equal(Object.hasOwn(projectReaderEvidence(graph,{root}),'readerNeedsRecheck'),false)
  assert.deepEqual(graph,original)
  const foreign=capabilityWorkspace(folder)
  assert.deepEqual(project({...graph,wikiWorkspaces:[foreign]}),empty)
  assert.deepEqual(projectWikiReaderGraph({...graph,wikiWorkspaces:[workspace,foreign]},{root:folder}),empty)
  const proof=g=>g.nodes.find(n=>n.capability)
  for (const hide of [
    g=>g.tombstones=[proof(g).id],
    g=>g.membrainLog=[{kind:'memory_forbid',changes:[{key:proof(g).id}]}],
    g=>proof(g).capability.redacted=true,
    g=>proof(g).capability.workspace=foreign,
    g=>proof(g).capability.record.sourceHash='0'.repeat(64),
    g=>proof(g).occurrences[0].provenance={ownerAgentId:'other'},
    g=>g.snapshots[0].occurrences[0].label='wrong',
    g=>g.occurrences[0].scope='agent',
    g=>g.edges[0].declaredBy='wrong',
    g=>g.occurrences.pop(),
  ]) {
    const copy=structuredClone(graph)
    hide(copy)
    assert.deepEqual(project(copy),empty)
  }
  assert.equal(project(capture({provider:'claude'})).readerNeedsRecheck,true)
  for (const change of [{timeSlice:'past'},{provider:'gemini'},{layer:'physical'},{state:'no'}]) {
    assert.equal(Object.hasOwn(project(capture(change)),'readerNeedsRecheck'),false)
  }
})

test('wiki reader keeps explicit history, layer changes, distinct roles and evidence without copying the source',t=>{
  const {store,record}=fixture(t)
  record({...observed,kind:'document_claim',source:'manual',state:'no'})
  const host=record({...observed,feature:'computer',layer:'physical',source:'device',environment:'device',aspect:'presence'})
  const proof=record(observed)
  const first=take(store,[part('host',host),part('hook',proof,'host')])
  const plan=record({kind:'plan',source:'roadmap',timeSlice:'future',state:'yes',version:'2.0'})
  const future=take(store,[part('hook',plan)],{timeSlice:'future'})
  const later=record({...observed,at:'2024-03-05T00:00:00.000Z',sourceHash:'a'.repeat(64)})
  const current=take(store,[part('host',host),part('hook',later,'host'),part('extra',later,'host')])
  const sole=record({...observed,feature:'standalone',version:'abcdeffedcba1234567890123456789012345678'})
  const graph=wikiGraph(store)
  const internal='/private/hidden-reader-fixture'
  graph.readerEvidence=[{refId:'fake',payload:internal}]
  graph.nodes.push({id:'internal',type:'fact',value:internal})
  for(const collection of ['nodes','edges','snapshots','occurrences','referenceEdges']){
    for(const item of graph[collection]){
      item.payload={internal}
      item.body=internal
      item.sourcePath=internal
      for(const child of [...(item.occurrences??[]),...(item.referenceEdges??[])]) child.extra={internal}
    }
  }
  const original=structuredClone(graph)
  const map=projectWikiReaderGraph(graph)
  assert.deepEqual(graph,original)
  const find=id=>map.snapshots.find(s=>s.snapshotId===id)
  const before=find(first.snapshotId), after=find(current.snapshotId), next=find(future.snapshotId)
  assert.equal(map.snapshots.length,4)
  assert.equal(find(sole.snapshotId).status,'observed')
  assert.equal(before.timeSlice,'past')
  assert.equal(before.status,'superseded')
  assert.equal(after.continuesFrom,before.snapshotId)
  assert.equal(after.evidenceAt,'2024-03-05T00:00:00.000Z')
  assert.equal(next.continuesFrom,before.snapshotId)
  assert.equal(next.status,'planned')
  const [root,machine,hook,extra]=after.occurrences
  assert.equal(root.refId,after.rootRef)
  assert.equal(machine.layer,'physical')
  assert.equal(hook.layer,'virtual')
  assert.equal(hook.parentRef,machine.refId)
  assert.equal(hook.conceptId,extra.conceptId)
  assert.notEqual(hook.refId,extra.refId)
  assert.equal(map.readerEvidence.find(e=>e.refId===hook.refId).statements[0].source,'manual')
  assert.equal(map.readerEvidence.filter(e=>e.snapshotId===current.snapshotId).length,3)
  assert.ok(map.edges.some(e=>e.source===later.id && e.target===hook.conceptId))
  assert.ok(map.referenceEdges.some(e=>e.sourceRef===before.rootRef && e.targetRef===root.refId && e.relation==='continues_as'))
  assert.ok(map.referenceEdges.some(e=>e.targetRef===hook.refId && e.relation==='reconfigured_as'))
  const publicRefs=new Set(map.occurrences.map(o=>o.refId))
  assert.ok(map.referenceEdges.every(e=>publicRefs.has(e.sourceRef) && publicRefs.has(e.targetRef)))
  assert.ok(map.readerEvidence.every(e=>publicRefs.has(e.refId)))
  assert.doesNotMatch(JSON.stringify(map),/hidden-reader-fixture|abcdeffedcba|[a-f0-9]{64}|sourceHash|wikiWorkspace|payload|Path|ontology\/|membrainLog/)
  graph.snapshots.find(s=>s.id===first.id).scope={agentProfileId:'hidden'}
  const redacted=projectWikiReaderGraph(graph)
  assert.equal(redacted.snapshots.find(s=>s.id===current.id).continuesFrom,null)
  assert.ok(!JSON.stringify(redacted).includes(first.snapshotId))
  assert.ok(!JSON.stringify(redacted).includes(before.rootRef))
})

test('wiki reader preserves an independent proof history and only links its explicitly used revision',t=>{
  const {store,record}=fixture(t)
  const prior=record(observed)
  const recent=record({...observed,at:'2024-06-01T00:00:00.000Z',sourceHash:'d'.repeat(64)})
  const made=take(store,[part('feature',recent)])
  const graph=wikiGraph(store)
  const map=projectWikiReaderGraph(graph)
  const after=map.snapshots.find(s=>s.id===recent.id)
  assert.equal(after.continuesFrom,prior.snapshotId)
  assert.equal(map.snapshots.find(s=>s.id===prior.id).status,'superseded')
  const links=map.referenceEdges.filter(e=>e.declaredBy===made.id)
  assert.equal(links.length,1)
  assert.equal(links[0].relation,'refers_to')
  assert.equal(links[0].targetRef,after.rootRef)
  graph.prohibitions=[prior.id]
  const masked=projectWikiReaderGraph(graph)
  assert.deepEqual(masked.snapshots.map(s=>s.id),[made.id])
  assert.ok(!JSON.stringify(masked).includes(prior.snapshotId))
})

test('wiki reader rejects incomplete, restricted and inconsistent trees, including embedded copies',t=>{
  const {store,record}=fixture(t)
  const host=record({...observed,feature:'host',layer:'physical',source:'device',aspect:'presence'})
  const proof=record(observed)
  const made=take(store,[part('host',host),part('child',proof,'host')])
  const original=wikiGraph(store)
  const doc=g=>g.nodes.find(n=>n.id===made.id)
  const snapshot=g=>g.snapshots.find(s=>s.id===made.id)
  const child=g=>g.occurrences.find(o=>o.role==='child')
  const evidence=g=>g.nodes.find(n=>n.id===proof.id)
  const other='f'.repeat(64)
  assert.equal(projectWikiReaderGraph(original).snapshots[0].id,made.id)
  const changes={
    'blocked proof':g=>g.tombstones=[proof.id],
    'blocked member':g=>g.prohibitions=[{refId:child(g).refId}],
    'blocked concept':g=>g.forbidRules=[{conceptId:'capability.host'}],
    'prohibition in audit metadata':g=>g.membrainLog=[{kind:'memory_forbid',changes:[{key:proof.id}]}],
    'private provenance':g=>evidence(g).provenance={provenance:{ownerAgentId:'other'}},
    'foreign proof':g=>evidence(g).capability.workspace=other,
    'foreign system':g=>doc(g).wikiWorkspace=snapshot(g).wikiWorkspace=other,
    'foreign embedded copy':g=>snapshot(g).occurrences[1].wikiWorkspace=other,
    'restricted concept':g=>g.nodes.find(n=>n.id==='system.dev-wiki').visibility='private',
    'restricted statement link':g=>g.edges.find(e=>e.source===proof.id).scope='agent',
    'restricted proof':g=>evidence(g).capability.redacted=true,
    'restricted proof root':g=>evidence(g).occurrences[0].prohibited=true,
    'restricted ancestor':g=>g.occurrences.find(o=>o.role==='host').scope='agent',
    'restricted child':g=>child(g).scope='agent',
    'hidden child in both copies':g=>doc(g).occurrences[2].scope=snapshot(g).occurrences[2].scope='agent',
    'foreign embedded snapshot':g=>snapshot(g).occurrences[1].snapshotId='foreign',
    'foreign embedded owner':g=>doc(g).referenceEdges[0].declaredBy='foreign',
    'restricted link':g=>g.referenceEdges[0].provenance={forbidden:true},
    'missing link':g=>g.referenceEdges.pop(),
    'missing embedded link':g=>snapshot(g).referenceEdges.pop(),
    'mismatched embedded link':g=>doc(g).referenceEdges[0].targetRef=child(g).refId,
    'duplicate reference':g=>g.referenceEdges.push(g.referenceEdges[0]),
    'duplicate occurrence':g=>g.occurrences.push(child(g)),
    'orphan':g=>child(g).parentRef='unrelated-root',
    'wrong layer':g=>snapshot(g).occurrences[1].layer='virtual',
    'hidden ancestor label':g=>doc(g).occurrences[0].label='/private/wrong-root',
    'wrong status':g=>snapshot(g).status='historical',
    'altered timestamp':g=>snapshot(g).evidenceAt=doc(g).evidenceAt='2024-02-02T00:00:00.000Z',
    'altered proof':g=>evidence(g).capability.record.sourceHash='0'.repeat(64),
    'silently truncated tree':g=>{
      g.occurrences=g.occurrences.filter(o=>o.role!=='child')
      g.referenceEdges.pop()
      for(const row of [doc(g),snapshot(g)]){row.occurrences.pop();row.referenceEdges.pop()}
    },
  }
  for(const [name,alter] of Object.entries(changes)){
    const g=structuredClone(original)
    alter(g)
    const result=projectWikiReaderGraph(g)
    assert.ok(!JSON.stringify(result).includes(made.snapshotId),name)
    assert.ok(!result.nodes.some(n=>n.id===made.id),name)
    assert.ok(!result.occurrences.some(o=>o.role==='child'),name)
    assert.ok(!result.referenceEdges.some(e=>e.declaredBy===made.id),name)
  }
})

test('reader evidence is scoped, revision-bound and attached only to complete, public compositions',t=>{
  const {store,record,dbPath}=fixture(t)
  const proof=record(observed)
  const host=record({...observed,feature:'host',layer:'physical',source:'device',aspect:'presence'})
  const made=take(store,[part('host',host),part('plugin',proof,'host')])
  const original=store.readGraph()
  const forFrame=g=>(projectReaderEvidence(g).readerEvidence??[]).filter(r=>r.snapshotId===made.snapshotId)
  assert.equal(forFrame(original).length,2)
  assert.equal(projectReaderEvidence(original,{root:path.dirname(dbPath)}).readerEvidence,undefined)
  for(const alter of [
    g=>g.nodes.find(n=>n.id===proof.id).scope={agentProfileId:'other'},
    g=>g.snapshots.find(s=>s.snapshotId===made.snapshotId).occurrences[1].redacted=true,
    g=>g.referenceEdges=g.referenceEdges.filter(e=>e.relation!=='refers_to'),
    g=>g.occurrences.find(o=>o.role==='plugin').parentRef=null,
    g=>g.nodes.find(n=>n.id===made.id).evidenceAt='2020-02-02T00:00:00.000Z',
  ]){
    const graph=structuredClone(original)
    alter(graph)
    assert.deepEqual(forFrame(graph),[])
  }
  assert.deepEqual(store.readGraph(),original)
})

test('a stable subject has its own timeline across versioned proofs, with separate references to a shared concept',t=>{
  const {store,record,dbPath}=fixture(t)
  const host=record({...observed,feature:'computer',aspect:'presence',layer:'physical',environment:'device',source:'device'})
  const a=record(observed)
  const b=record({...observed,provider:'codex'})
  const parts=[part('host',host),part('agy',a,'host'),part('codex',b,'host')]
  const first=take(store,parts)
  assert.equal(take(store,parts).unchanged,true)
  const plan=record({kind:'plan',source:'roadmap',state:'yes',version:'2.0',timeSlice:'future'})
  const future=take(store,[part('agy',plan)],{timeSlice:'future'})
  const updated=record({...observed,version:'1.4',at:'2024-03-15T00:00:00.000Z',
    sourceHash:createHash('sha256').update('different settings').digest('hex')})
  assert.notEqual(a.subjectId,updated.subjectId)
  const next=take(store,[part('host',host),part('agy',updated,'host'),part('codex',b,'host')])
  assert.equal(first.subjectId,next.subjectId)
  assert.equal(future.subjectId,next.subjectId)
  assert.notEqual(first.subjectId,a.subjectId)
  const reader=openOntologyStore({dbPath})
  try{
    const g=reader.readGraph()
    const own=g.snapshots.filter(s=>s.subjectId===first.subjectId)
    assert.equal(own.length,3)
    const pick=slice=>own.find(s=>s.timeSlice===slice)
    assert.equal(pick('future').status,'planned')
    assert.equal(pick('past').snapshotId,first.snapshotId)
    assert.equal(pick('past').status,'superseded')
    assert.equal(pick('present').continuesFrom,first.snapshotId)
    assert.equal(pick('future').continuesFrom,first.snapshotId) // the plan's recorded basis is immutable
    const now=g.occurrences.filter(o=>o.snapshotId===next.snapshotId)
    const features=now.filter(o=>o.conceptId==='capability.hooks')
    assert.equal(features.length,2)
    assert.notEqual(features[0].refId,features[1].refId)
    assert.ok(features.every(o=>o.parentRef===now.find(x=>x.layer==='physical').refId))
    const links=g.referenceEdges.filter(e=>e.declaredBy===pick('present').id)
    assert.ok(links.some(e=>e.relation==='continues_as' && e.sourceRef===pick('past').rootRef && e.targetRef===pick('present').rootRef))
    const agy=features.find(o=>o.evidenceId===updated.id)
    assert.ok(links.some(e=>e.relation==='reconfigured_as' && e.targetRef===agy.refId))
    assert.ok(links.some(e=>e.sourceRef===agy.refId && e.relation==='refers_to' && e.targetRef===g.nodes.find(n=>n.id===updated.id).rootRef))
    assert.equal(reader.integrity().ok,true)
  } finally {reader.close()}
  assert.ok(store.revertChange(next.changeId).changed>0)
  assert.equal(store.readGraph().snapshots.find(s=>s.snapshotId===first.snapshotId).status,'observed')
  assert.equal(store.integrity().ok,true)
})

test('only compatible observations can become parts of an observed subject, including negative and unknown states', t=>{
  const {store,record}=fixture(t)
  const proof=record(observed)
  const forbidden=[
    record(), record({kind:'definition',source:'definition',state:'unknown'}),
    record({...observed,environment:'simulation'}),
    record({...observed,aspect:'presence',timeSlice:'past'}),
    record({kind:'plan',source:'roadmap',state:'yes',timeSlice:'future'}),
  ]
  const old=store.status().graphHash
  for (const row of forbidden) assert.throws(()=>take(store,[part('one',row)]),{code:'CAPABILITY_UNAVAILABLE'})
  assert.throws(()=>take(store,[part('loop',proof,'loop')]),{code:'CAPABILITY_INVALID'})
  assert.throws(()=>take(store,[part('one',proof),part('one',proof)]),{code:'CAPABILITY_INVALID'})
  assert.throws(()=>take(store,[]),{code:'CAPABILITY_INVALID'})
  assert.throws(()=>take(store,[part('one',proof)],{expectedGraphHash:'0'.repeat(64)}),{code:'ONTOLOGY_CHANGED_SINCE'})
  assert.equal(store.status().graphHash,old)
  const absent=record({...observed,state:'no',aspect:'trust'})
  const unknown=record({...observed,state:'unknown',aspect:'execution'})
  const now=take(store,[part('one',proof),part('two',absent),part('three',unknown)])
  assert.deepEqual(projectWikiReaderGraph(wikiGraph(store)).readerEvidence.filter(r=>r.snapshotId===now.snapshotId)
    .map(r=>r.state),['yes','no','unknown'])
  assert.throws(()=>take(store,[part('one',proof)],{concept:'other'}),{code:'CAPABILITY_UNAVAILABLE'})
  assert.throws(()=>store.applySnapshotCreate({mode:'present',subject:{existingId:now.subjectId},components:[],
    body:'Prose cannot constitute an observation.',provenance:{confirmationId:'unmeasured'},expectedGraphHash:now.graphHash}),{code:'ONTOLOGY_CHANGE_REFUSED'})
})

test('a backfill becomes the earlier state only by explicit reference and never by a label or import order',t=>{
  const {store,record}=fixture(t)
  const past=record({...observed,timeSlice:'past'})
  const current=record({...observed,version:'1.5',at:'2024-04-01T00:00:00.000Z'})
  const draft=take(store,[part('agy',past)],{timeSlice:'past'})
  const other=take(store,[part('agy',past)],{subject:'different-system',timeSlice:'past'})
  assert.throws(()=>take(store,[part('agy',current)],{continuesFrom:other.snapshotId}),{code:'CAPABILITY_UNAVAILABLE'})
  assert.throws(()=>take(store,[part('agy',current)],{continuesFrom:'unregistered'}),{code:'CAPABILITY_UNAVAILABLE'})
  const first=take(store,[part('agy',current)],{continuesFrom:draft.snapshotId})
  const g=store.readGraph()
  const snapshot=g.snapshots.find(s=>s.snapshotId===first.snapshotId)
  assert.equal(snapshot.continuesFrom,draft.snapshotId)
  assert.ok(g.referenceEdges.some(e=>e.declaredBy===snapshot.id && e.relation==='continues_as'))
  const separate=take(store,[part('agy',current)],{subject:'different-system'})
  assert.equal(store.readGraph().snapshots.find(s=>s.snapshotId===separate.snapshotId).continuesFrom,null)
  assert.equal(store.integrity().ok,true)
})

test('restoring a cancelled composition cannot reopen it beside a newer plan',t=>{
  const {store,record}=fixture(t)
  const plan={kind:'plan',source:'roadmap',state:'yes',timeSlice:'future'}
  const initial=take(store,[part('target',record({...plan,version:'1'}))],{timeSlice:'future'})
  const cancellation=store.applySnapshotTransition({snapshotId:initial.snapshotId,kind:'cancel',
    expectedGraphHash:initial.graphHash,provenance:{confirmationId:'cancel-frame'}})
  const replacement=take(store,[part('target',record({...plan,version:'2'}))],{timeSlice:'future'})
  const hash=store.status().graphHash
  assert.throws(()=>store.revertChange(cancellation.changeId),{code:'ONTOLOGY_CHANGED_SINCE'})
  assert.equal(store.status().graphHash,hash)
  store.revertChange(replacement.changeId)
  store.revertChange(cancellation.changeId)
  assert.equal(store.readGraph().snapshots.find(s=>s.snapshotId===initial.snapshotId).status,'planned')
})

const roadmap={kind:'plan',source:'roadmap',state:'yes',timeSlice:'future',version:'1.3'}
const revisedPlan={...roadmap,at:'2024-04-01T00:00:00.000Z',sourceHash:'b'.repeat(64)}

const hostProof={...observed,feature:'computer',target:'machine',source:'device',environment:'device',
  layer:'physical',aspect:'presence'}
const osProof={...observed,feature:'operating-system',target:'platform',aspect:'presence'}
const connect=(sourceRole,relation,targetRole)=>({sourceRole,relation,targetRole})
const systemInput={subject:'project-wiki',concept:'dev-wiki',layer:'virtual',timeSlice:'present'}

test('explicit relations bind only the selected OS occurrence and preserve the original key for empty input',t=>{
  const {store,record,dbPath}=fixture(t)
  const a=record(hostProof), b=record({...hostProof,target:'machine-b'}), shared=record(osProof)
  const parts=[part('host-a',a),part('os-a',shared,'host-a'),part('host-b',b),part('os-b',shared,'host-b')]
  const relations=[connect('os-b','runs_on','host-b'),connect('os-b','implemented_by','host-b')]
  const before=store.readGraph()
  const input={...systemInput,parts}
  const legacy=planCapabilitySnapshot(before,input)
  assert.deepEqual(planCapabilitySnapshot(before,{...input,relations:[]}),legacy)
  const fields=[legacy.subjectId,'system.dev-wiki','virtual','present',parts.map(p=>[p.key,p.parentKey,p.evidenceId])]
  const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
  assert.equal(legacy.id,'capability-system.'+hash(fields))
  assert.deepEqual(legacy.added.filter(x=>x.collection==='referenceEdges').map(x=>x.record.relation),Array(4).fill('refers_to'))
  const made=take(store,parts,{relations})
  const key=hash([...fields,[['os-b','implemented_by','host-b'],['os-b','runs_on','host-b']]])
  assert.equal(made.id,'capability-system.'+key)
  assert.equal(made.snapshotId,legacy.subjectId+'@'+key)
  const saved=store.readGraph()
  assert.equal(take(store,parts,{relations:relations.toReversed()}).unchanged,true)
  assert.throws(()=>take(store,parts,{relations:relations.slice(1)}),{code:'CAPABILITY_OUT_OF_ORDER'})
  assert.deepEqual(store.readGraph(),saved)
  const root=path.dirname(dbPath)
  const graph=wikiGraph(store,[capabilityWorkspace(),capabilityWorkspace(root)])
  const view=projectWikiReaderGraph(graph)
  assert.deepEqual(view.snapshots.map(s=>s.id),[made.id])
  assert.deepEqual(projectWikiReaderGraph(graph,{root}).snapshots,[])
  assert.throws(()=>planCapabilitySnapshot(graph,{...input,relations},{root}),{code:'CAPABILITY_UNAVAILABLE'})
  const edges=['implemented_by','runs_on'].map(relation=>({
    sourceRef:'system.'+key+'.os-b',relation,targetRef:'system.'+key+'.host-b',
  }))
  for (const g of [graph,view]) {
    const s=g.snapshots.find(s=>s.id===made.id)
    assert.equal(s.rootRef,'system.'+key)
    assert.equal(s.continuesFrom,null)
    assert.deepEqual(s.referenceEdges.slice(-2),edges)
    assert.deepEqual(g.nodes.find(n=>n.id===made.id).referenceEdges,s.referenceEdges)
    assert.deepEqual(g.referenceEdges.filter(e=>e.relation!=='refers_to'),
      edges.map((edge,i)=>({...edge,id:made.id+'.reference.'+(4+i),declaredBy:made.id})))
  }
  store.revertChange(made.changeId)
  for (const name of ['nodes','snapshots','occurrences','edges','referenceEdges']) assert.deepEqual(store.readGraph()[name],before[name])
  assert.equal(store.integrity().ok,true)
})

test('invalid role links reject the entire observation batch and private proof copies cannot be linked',t=>{
  const {store}=fixture(t)
  const parts=[{key:'host',observation:row(hostProof)},{key:'os',parentKey:'host',observation:row(osProof)},
    {key:'other',observation:row(osProof)}]
  const link=connect('os','runs_on','host')
  const before=store.readGraph()
  for (const relations of [null,{},[null],new Array(1),[link,{...link}],[{...link,extra:'value'}],
    [{sourceRole:'os',relation:'runs_on'}],[{...link,relation:'continues_as'}],[{...link,relation:'refers_to'}],
    [{...link,sourceRole:'root'}],[{...link,targetRole:'missing'}],[{...link,targetRole:'system.other.host'}],
    [{...link,targetRole:'os'}],[{...link,targetRole:'other'}],[connect('host','implemented_by','os')]]) {
    assert.throws(()=>take(store,parts,{relations}),{code:'CAPABILITY_INVALID'})
    assert.deepEqual(store.readGraph(),before)
  }
  for (const hidden of [{scope:'agent'},{provenance:{ownerAgentId:'other'}},{wikiWorkspace:'f'.repeat(64)}]) {
    assert.throws(()=>take(store,[{...parts[0],...hidden},...parts.slice(1)],{relations:[link]}),{code:'CAPABILITY_UNAVAILABLE'})
    assert.deepEqual(store.readGraph(),before)
  }
  const made=take(store,parts,{relations:[link]})
  assert.equal(take(store,parts,{relations:[link]}).unchanged,true)
  assert.equal(store.changeLog().length,1)
  const graph=wikiGraph(store)
  const savedParts=graph.snapshots.find(s=>s.id===made.id).occurrences.slice(1)
    .map(o=>({key:o.role,evidenceId:o.evidenceId,parentKey:o.role==='os'?'host':null}))
  graph.nodes.find(n=>n.id===savedParts[0].evidenceId).occurrences[0].provenance={ownerAgentId:'other'}
  assert.throws(()=>planCapabilitySnapshot(graph,{...systemInput,parts:savedParts,relations:[link]}),{code:'CAPABILITY_UNAVAILABLE'})
  assert.ok(!projectWikiReaderGraph(graph).snapshots.some(s=>s.id===made.id))
  store.revertChange(made.changeId)
  for (const name of ['nodes','snapshots','occurrences','edges','referenceEdges']) assert.deepEqual(store.readGraph()[name],[])
  assert.equal(store.integrity().ok,true)
})

test('all 24 local relations survive independently of the 25 predecessor links in a full composition',t=>{
  const {store,record}=fixture(t)
  const host=record(hostProof)
  const indexes=Array.from({length:12},(_,i)=>i)
  const parts=os=>indexes.flatMap(i=>[part('host-'+i,host),part('os-'+i,os,'host-'+i)])
  const relations=indexes.flatMap(i=>['runs_on','implemented_by'].map(r=>connect('os-'+i,r,'host-'+i)))
  const first=take(store,parts(record(osProof)),{relations:relations.slice(0,1)})
  const next=parts(record({...osProof,at:'2024-03-01T00:00:00.000Z'}))
  const before=store.readGraph()
  assert.throws(()=>take(store,next,{relations:[...relations,connect('os-0','runs_on','host-1')]}),{code:'CAPABILITY_INVALID'})
  assert.deepEqual(store.readGraph(),before)
  const made=take(store,next,{relations:relations.toReversed()})
  const graph=wikiGraph(store)
  const current=g=>g.snapshots.find(s=>s.id===made.id)
  const saved=current(graph)
  assert.equal(saved.referenceEdges.length,73)
  const local=saved.referenceEdges.slice(-24)
  const expected=relations.map(r=>JSON.stringify([r.sourceRole,r.relation,r.targetRole])).sort()
  assert.deepEqual(local.map(e=>JSON.stringify([e.sourceRef.split('.').at(-1),e.relation,e.targetRef.split('.').at(-1)])),expected)
  const visible=current(projectWikiReaderGraph(graph))
  assert.equal(visible.continuesFrom,first.snapshotId)
  assert.equal(visible.referenceEdges.length,49)
  assert.deepEqual(visible.referenceEdges.slice(-24),local)
  const history=e=>e.declaredBy===made.id && e.relation==='continues_as'
  // When the older composition drops out, its unused OS proof brings the
  // independent proof timeline back, including the current OS revision.
  const osRefs=saved.referenceEdges.filter(e=>e.relation==='refers_to' && e.sourceRef.startsWith(saved.rootRef+'.os-'))
  const checkLocal=(view,priorVisible)=>{
    const expected=priorVisible?local:[...osRefs,...local]
    assert.equal(current(view).continuesFrom,null)
    assert.deepEqual(current(view).referenceEdges,expected)
    assert.equal(view.referenceEdges.filter(e=>e.declaredBy===made.id).length,expected.length)
  }
  for (const hide of [
    g=>{
      // The predecessor pointer alone does not prove any temporal edge.
      const keep=e=>e.sourceRef.startsWith(saved.rootRef+'.')
      for (const copy of [current(g),g.nodes.find(n=>n.id===made.id)]) copy.referenceEdges=copy.referenceEdges.filter(keep)
      g.referenceEdges=g.referenceEdges.filter(e=>e.declaredBy!==made.id || keep(e))
      g.referenceEdges.filter(e=>e.declaredBy===made.id).forEach((e,i)=>{e.id=made.id+'.reference.'+i})
    },
    g=>g.referenceEdges.find(history).scope='agent',
    g=>current(g).referenceEdges[0].redacted=true,
    g=>g.nodes.find(n=>n.id===made.id).referenceEdges[0].visibility='private',
  ]) {
    const copy=structuredClone(graph)
    hide(copy)
    const view=projectWikiReaderGraph(copy)
    assert.ok(view.snapshots.some(s=>s.id===first.id))
    checkLocal(view,true)
  }
  for (const hide of [
    g=>g.snapshots.find(s=>s.id===first.id).scope={agentProfileId:'other'},
    g=>g.referenceEdges.find(e=>e.declaredBy===first.id && e.relation==='runs_on').targetRef=saved.rootRef+'.host-0',
  ]) {
    const copy=structuredClone(graph)
    hide(copy)
    const view=projectWikiReaderGraph(copy)
    assert.ok(!view.snapshots.some(s=>s.id===first.id))
    checkLocal(view,false)
  }
  const restricted=structuredClone(graph)
  restricted.referenceEdges.find(e=>e.declaredBy===made.id && e.relation==='runs_on').scope='agent'
  const isolated=projectWikiReaderGraph(restricted)
  assert.equal(current(isolated),undefined)
  assert.ok(isolated.snapshots.some(s=>s.id===first.id))
})

test('damaged or forged relation copies isolate the composition and leave public standalone proofs intact',t=>{
  const {store,record}=fixture(t)
  const host=record(hostProof), platform=record(osProof)
  const parts=[part('host',host),part('spare',host),part('os',platform,'host')]
  const relations=[connect('os','runs_on','host'),connect('os','implemented_by','host')]
  const made=take(store,parts,{relations})
  const original=wikiGraph(store)
  const snapshot=g=>g.snapshots.find(s=>s.id===made.id)
  const doc=g=>g.nodes.find(n=>n.id===made.id)
  const copies=g=>[doc(g).referenceEdges,snapshot(g).referenceEdges,g.referenceEdges]
  const assertIsolated=g=>{
    const view=projectWikiReaderGraph(g)
    assert.deepEqual(view.snapshots.map(s=>s.id),[host.id,platform.id])
    assert.deepEqual(view.referenceEdges,[])
    assert.ok(!JSON.stringify(view).includes(made.id))
    assert.throws(()=>planCapabilitySnapshot(g,{...systemInput,parts,relations}),{code:'CAPABILITY_UNAVAILABLE'})
  }
  for (let i=0;i<3;i++) for (const damage of [
    edges=>edges.pop(),
    edges=>edges.at(-1).targetRef=snapshot(original).rootRef+'.spare',
    edges=>edges.at(-1).wikiWorkspace='f'.repeat(64),
    edges=>edges.at(-1).provenance={ownerAgentId:'other'},
  ]) {
    const g=structuredClone(original)
    damage(copies(g)[i])
    assertIsolated(g)
  }
  for (const damage of [
    edges=>edges.splice(-2),
    edges=>edges.at(-1).targetRef=snapshot(original).rootRef+'.spare',
    edges=>edges.at(-1).targetRef=original.snapshots.find(s=>s.id===host.id).rootRef,
    edges=>edges.at(-1).sourceRef=snapshot(original).rootRef,
    edges=>edges.at(-1).relation='implemented_by',
    edges=>{edges.at(-1).relation='implemented_by';edges.at(-2).relation='runs_on'},
  ]) {
    const g=structuredClone(original)
    copies(g).forEach(damage)
    assertIsolated(g)
  }
  const legacy=take(store,parts,{subject:'legacy'})
  const graph=wikiGraph(store)
  const s=graph.snapshots.find(s=>s.id===legacy.id)
  const forged={sourceRef:s.rootRef+'.os',relation:'runs_on',targetRef:s.rootRef+'.host'}
  graph.referenceEdges.push({...forged,id:s.id+'.reference.'+s.referenceEdges.length,declaredBy:s.id})
  graph.nodes.find(n=>n.id===legacy.id).referenceEdges.push(forged)
  s.referenceEdges.push(forged)
  assert.deepEqual(projectWikiReaderGraph(graph).snapshots.map(row=>row.id),[made.id])
  assert.throws(()=>planCapabilitySnapshot(graph,{...systemInput,subject:'legacy',parts}),{code:'CAPABILITY_UNAVAILABLE'})
})

test('planned relations stay plans through cancellation, evidence revision, replanning and undo',t=>{
  const {store,record}=fixture(t)
  const host=record({...hostProof,...roadmap}), platform=record({...osProof,...roadmap})
  const parts=os=>[part('host',host),part('os',os,'host')]
  const options={timeSlice:'future',relations:[connect('os','runs_on','host')]}
  const made=take(store,parts(platform),options)
  const check=status=>{
    const view=projectWikiReaderGraph(wikiGraph(store))
    const frame=view.snapshots.find(s=>s.id===made.id)
    assert.equal(frame.status,status)
    assert.equal(frame.timeSlice,status==='planned'?'future':'past')
    assert.deepEqual(frame.referenceEdges.filter(e=>e.relation==='runs_on'),[
      {sourceRef:frame.rootRef+'.os',relation:'runs_on',targetRef:frame.rootRef+'.host'},
    ])
    assert.deepEqual(view.readerEvidence.filter(e=>e.snapshotId===made.snapshotId).map(e=>e.kind),['plan','plan'])
    assert.ok(view.snapshots.every(s=>s.timeSlice!=='present'))
  }
  check('planned')
  assert.equal(take(store,parts(platform),options).unchanged,true)
  const cancel=store.applySnapshotTransition({snapshotId:made.snapshotId,kind:'cancel',
    expectedGraphHash:made.graphHash,provenance:{confirmationId:'cancel-local-links'}})
  check('cancelled')
  store.revertChange(cancel.changeId)
  check('planned')
  const revised=record({...osProof,...revisedPlan})
  check('cancelled')
  const replacement=take(store,parts(revised),options)
  assert.equal(take(store,parts(revised),options).unchanged,true)
  assert.throws(()=>store.revertChange(revised.changeId),{code:'ONTOLOGY_CHANGED_SINCE'})
  store.revertChange(replacement.changeId)
  store.revertChange(revised.changeId)
  check('planned')
  assert.equal(store.integrity().ok,true)
})

function assertPlanMatches(view, expected) {
  const marked = view.readerEvidence.filter(e=>Object.hasOwn(e,'planMatch'))
  assert.deepEqual(marked.map(e=>e.refId).sort(),expected.toSorted())
  for (const entry of marked) {
    assert.equal(entry.planMatch,true)
    assert.equal(entry.kind,'plan')
    assert.equal(entry.timeSlice,'future')
  }
  assert.equal(JSON.stringify(view).match(/"planMatch":/g)?.length??0,expected.length)
}

test('a planned role distinguishes absent, unresolved and missing evidence without changing positive counts',t=>{
  const {store,record}=fixture(t)
  const at='2024-04-01T00:00:00.000Z'
  const roles=['found','absent','unknown','missing','different','earlier','inspected']
  const spec=key=>({target:key,aspect:key==='inspected'?'execution':'presence'})
  const planned=roles.map(key=>part(key,record({...roadmap,...spec(key)})))
  const plan=take(store,planned,{timeSlice:'future'})
  const check=(map,expected)=>{
    const future=map.snapshots.find(s=>s.id===plan.id)
    const annotations=new Map(map.readerEvidence.map(e=>[e.refId,e]))
    const frame=readerFrame(JSON.parse(JSON.stringify(map)),plan)
    for (const role of roles) {
      const ref=future.rootRef+'.'+role
      const state=expected[role]??'unobserved'
      assert.equal(annotations.get(ref).planStatus,state,role)
      assert.equal(frame.byKey.get('part:'+ref).proof.planStatus,state,role)
    }
    assert.ok(map.readerEvidence.filter(e=>e.kind==='observation').every(e=>!Object.hasOwn(e,'planStatus')))
    assert.deepEqual(frame.planComparison,future.planComparison)
    return frame
  }
  const before=projectWikiReaderGraph(wikiGraph(store))
  assert.equal(check(before,{}).planComparison,undefined)
  const actual=(key,patch={})=>({key,observation:row({...observed,...spec(key),at,state:'no',...patch})})
  const current=take(store,[actual('absent'),actual('found',{state:'yes'}),actual('unknown',{state:'unknown'}),
    actual('different',{version:'1.4'}),actual('earlier',{at:row().at}),actual('inspected')])
  const map=projectWikiReaderGraph(wikiGraph(store))
  const frame=check(map,{found:'matched',absent:'verified_absent'})
  assert.deepEqual(frame.planComparison,{observedAt:at,matched:1,total:7,relationsMatched:0,relationsTotal:0})
  assert.equal(frame.planPairs.length,1)
  assertPlanMatches(map,[map.snapshots.find(s=>s.id===plan.id).rootRef+'.found'])
  assert.doesNotMatch(JSON.stringify(store.readGraph()),/planStatus|planComparison|planMatch/)
  const forged=structuredClone(map)
  const entry=forged.readerEvidence.find(e=>e.snapshotId===plan.snapshotId && e.target==='unknown')
  entry.planStatus='verified_absent'
  assert.notEqual(readerFrame(forged,plan).byKey.get('part:'+entry.refId).proof.planStatus,'verified_absent')
  store.revertChange(current.changeId)
  assert.deepEqual(projectWikiReaderGraph(wikiGraph(store)),before)
})

test('a zero-match comparison can verify absence only on an eligible path',t=>{
  const {store,record}=fixture(t)
  const wanted=record(roadmap), at='2024-03-01T00:00:00.000Z'
  const parts=e=>[part('parent',e),part('nested',e,'parent')]
  const plan=take(store,parts(wanted),{timeSlice:'future'})
  take(store,parts(record({...observed,at,state:'no'})))
  const map=projectWikiReaderGraph(wikiGraph(store))
  assertPlanMatches(map,[])
  const frame=readerFrame(map,plan)
  assert.deepEqual(frame.planComparison,{observedAt:at,matched:0,total:2,relationsMatched:0,relationsTotal:0})
  assert.equal(frame.planPairs,undefined)
  assert.deepEqual(frame.parts.map(p=>p.proof.planStatus),['verified_absent','unobserved'])
})

test('only the public plan snapshot compares the later machine, OS, Codex stages and runtime without closing the plan',t=>{
  const {store,record}=fixture(t)
  const basis=take(store,[{...hookSettings,observation:{...hookSettings.observation,at:'2024-01-01T00:00:00.000Z'}}])
  const plannedAt='2024-02-01T00:00:00.000Z', at='2024-03-01T00:00:00.000Z', observedAt='2024-03-02T00:00:00.000Z'
  const parts=[
    {key:'host',observation:row({...hostProof,at})},
    {key:'os',parentKey:'host',observation:row({...osProof,at})},
    {key:'config',parentKey:'os',observation:{...hookSettings.observation,at}},
    {key:'listing',parentKey:'os',observation:hookStage('presence',{at})},
    {key:'trust',parentKey:'listing',observation:hookStage('trust',{at})},
    {key:'activation',parentKey:'listing',observation:hookStage('activation',{at})},
    {key:'callback',parentKey:'os',observation:row({...observed,provider:'codex',target:'wiki-runtime',
      version:'1.2.3',environment:'session',aspect:'execution',source:'runtime',at:observedAt})},
  ]
  const planned=parts.map(({key,parentKey,observation})=>part(key,record({...observation,...roadmap,
    version:observation.version,at:plannedAt,sourceHash:'f'.repeat(64)}),parentKey))
  const relations=[connect('os','runs_on','host'),connect('callback','implemented_by','host')]
  const plan=take(store,planned,{timeSlice:'future',relations})
  const before=projectWikiReaderGraph(wikiGraph(store))
  assert.ok(before.snapshots.every(s=>!Object.hasOwn(s,'planComparison')))
  assertPlanMatches(before,[])
  const current=take(store,parts,{relations})
  const graph=wikiGraph(store)
  const saved=structuredClone(graph)
  const view=projectWikiReaderGraph(graph)
  assert.deepEqual(graph,saved)
  const future=view.snapshots.find(s=>s.snapshotId===plan.snapshotId)
  assert.deepEqual(future.planComparison,{observedAt,matched:7,total:7,relationsMatched:2,relationsTotal:2})
  assertPlanMatches(view,future.occurrences.slice(1).map(o=>o.refId))
  assert.equal(future.evidenceAt,plannedAt)
  assert.equal(future.continuesFrom,basis.snapshotId)
  assert.equal(future.status,'planned')
  assert.equal(future.timeSlice,'future')
  assert.deepEqual(view.readerEvidence.filter(r=>r.snapshotId===plan.snapshotId).map(r=>r.kind),Array(7).fill('plan'))
  assert.equal(view.snapshots.find(s=>s.id===current.id).status,'observed')
  assert.equal(JSON.stringify(view).match(/"planComparison"/g).length,1)
  assert.doesNotMatch(JSON.stringify(view),/sourceHash|wikiWorkspace|membrainLog|[a-f0-9]{64}/)
  assert.equal(take(store,planned,{timeSlice:'future',relations}).unchanged,true)
  assert.deepEqual(wikiGraph(store),saved)
  store.revertChange(current.changeId)
  assert.deepEqual(projectWikiReaderGraph(wikiGraph(store)),before)
})

test('plan comparison counts only later matched paths and the exact explicit links between paired roles',t=>{
  const {store,record}=fixture(t)
  const earlier='2024-01-01T00:00:00.000Z', plannedAt='2024-02-01T00:00:00.000Z', at='2024-03-01T00:00:00.000Z'
  const parts=(a,b,os,hook,plan)=>[
    part('a',a),part('os-a',os,'a'),part('child',hook,'os-a'),
    part('b',b),part('os-b',os,'b'),part('moved',os,plan?'b':'os-b'),
    part('sibling',os,'b'),part(plan?'missing':'extra',os,'b'),
  ]
  const planned=parts(record({...hostProof,...roadmap,at:earlier}),record({...hostProof,...roadmap,target:'machine-b'}),
    record({...osProof,...roadmap}),record({...roadmap,at:plannedAt}),true)
  const common=[connect('os-a','runs_on','a'),connect('os-b','runs_on','b'),
    connect('os-b','implemented_by','a'),connect('os-a','implemented_by','b')]
  const plan=take(store,planned,{timeSlice:'future',relations:[...common,connect('sibling','implemented_by','b')]})
  // A was measured after its individual plan proof, but not after the whole
  // plan. Its newer OS and grandchild therefore cannot count either.
  const actual=parts(record({...hostProof,at:plannedAt}),record({...hostProof,target:'machine-b',at}),
    record({...osProof,at}),record({...observed,at}),false)
  take(store,actual,{relations:[...common,connect('sibling','runs_on','b'),connect('os-b','implemented_by','b')]})
  const view=projectWikiReaderGraph(wikiGraph(store))
  const future=view.snapshots.find(s=>s.id===plan.id)
  assert.deepEqual(future.planComparison,{
    observedAt:at,matched:3,total:8,relationsMatched:1,relationsTotal:5,
  })
  assertPlanMatches(view,['b','os-b','sibling'].map(role=>future.rootRef+'.'+role))
})

test('planMatch follows the original version and parent of each role despite identical public labels and injected hints',t=>{
  const {store,record}=fixture(t)
  const version='a'.repeat(32), observedAt='2024-03-01T00:00:00.000Z'
  const expected=record({...roadmap,version})
  const plan=take(store,[part('left',expected),part('right',expected),part('nested',expected,'left')],{timeSlice:'future'})
  const pending=take(store,[part('right',expected)],{timeSlice:'future',subject:'other-system'})
  const exact=record({...observed,version,at:observedAt})
  const different=record({...observed,version:'b'.repeat(32),at:observedAt})
  take(store,[part('right',exact),part('left',different),part('nested',exact,'left')])
  const graph=wikiGraph(store)
  const future=graph.snapshots.find(s=>s.id===plan.id)
  const right=future.rootRef+'.right'
  const clean=projectWikiReaderGraph(graph)
  assert.ok(clean.readerEvidence.some(e=>e.snapshotId===pending.snapshotId))
  assert.deepEqual(clean.snapshots.find(s=>s.id===plan.id).planComparison,{
    observedAt,matched:1,total:3,relationsMatched:0,relationsTotal:0,
  })
  assertPlanMatches(clean,[right])
  assert.ok(clean.readerEvidence.every(e=>e.version==='unversioned'))
  assert.equal(new Set(clean.occurrences.filter(o=>o.parentRef).map(o=>o.label)).size,1)
  assert.doesNotMatch(JSON.stringify(clean),/a{32}|b{32}|sourceHash|wikiWorkspace|planPairs/)
  assert.doesNotMatch(JSON.stringify(store.readGraph()),/planMatch/)

  graph.readerEvidence=clean.readerEvidence.map(e=>({...e,planMatch:e.refId!==right}))
  const doc=graph.nodes.find(n=>n.id===plan.id)
  for (const entry of [doc,future,...doc.occurrences,...future.occurrences,...graph.occurrences]) {
    entry.planMatch=entry.refId!==right
  }
  const saved=structuredClone(graph)
  assert.deepEqual(projectWikiReaderGraph(graph),clean)
  assert.ok(projectReaderEvidence(graph).readerEvidence.every(e=>!Object.hasOwn(e,'planMatch')))
  assert.deepEqual(graph,saved)
  // Even consistent copies of the wrong role cannot reassign the proof.
  for (const list of [doc.occurrences,future.occurrences,graph.occurrences]) {
    list.find(o=>o.refId===right).role='renamed'
  }
  assertPlanMatches(projectWikiReaderGraph(graph),[])
})

test('a later frame can match zero roles when proof dimensions differ or execution has only inspection evidence',t=>{
  const {store,record}=fixture(t)
  const scope={target:'wiki-runtime',provider:'codex',version:'a'.repeat(32),aspect:'execution',environment:'session'}
  const expected=record({...roadmap,...scope})
  const differences={feature:{feature:'other'},target:{target:'other'},provider:{provider:'other'},
    version:{version:'b'.repeat(32)},environment:{environment:'workspace'},aspect:{aspect:'activation'},
    layer:{layer:'physical'},inspection:{source:'inspection'}}
  const plan=take(store,Object.keys(differences).map(key=>part(key,expected)),{timeSlice:'future'})
  const at='2024-04-01T00:00:00.000Z'
  take(store,Object.entries(differences).toReversed().map(([key,change])=>({
    key,observation:row({...observed,...scope,source:'runtime',at,...change}),
  })))
  const view=projectWikiReaderGraph(wikiGraph(store))
  assert.deepEqual(view.snapshots.find(s=>s.id===plan.id).planComparison,{
    observedAt:at,matched:0,total:8,relationsMatched:0,relationsTotal:0,
  })
  assertPlanMatches(view,[])
  assert.doesNotMatch(JSON.stringify(view),/a{32}|b{32}/)
})

test('comparison needs a unique later observation of the same public system, checkout, root concept and layer',t=>{
  const {store,record,dbPath}=fixture(t)
  const root=path.dirname(dbPath)
  const parts=r=>[part('hook',r)]
  const expected=record(roadmap)
  const earlier=record({...observed,version:'1.1',at:'2024-01-01T00:00:00.000Z'})
  const simultaneous=record({...observed,version:'1.2'})
  const actual=record({...observed,at:'2024-03-01T00:00:00.000Z'})
  const none=g=>{
    const view=projectWikiReaderGraph(g)
    assert.ok(view.snapshots.every(s=>!Object.hasOwn(s,'planComparison')))
    assertPlanMatches(view,[])
  }
  none(wikiGraph(store)) // Standalone plan and observation proofs share their own subject.
  const otherConcept=planCapabilitySnapshot(store.readGraph(),{...systemInput,concept:'another',parts:parts(actual)})
  const secondPlan=planCapabilitySnapshot(store.readGraph(),{...systemInput,concept:'another',timeSlice:'future',parts:parts(expected)})
  const foreign=store.recordCapability({record:row({...observed,at:'2024-04-01T00:00:00.000Z'}),
    expectedGraphHash:store.status().graphHash},{root})
  store.recordCapabilitySnapshot({...systemInput,parts:parts(foreign),expectedGraphHash:store.status().graphHash},{root})
  const plan=take(store,parts(expected),{timeSlice:'future'})
  const pending=wikiGraph(store,[capabilityWorkspace(),capabilityWorkspace(root)])
  none(pending)
  // Independent valid proposals let the reader encounter an ambiguous archive
  // without bypassing the store's one-open-frame check on real writes.
  const propose=(proof,options={})=>planCapabilitySnapshot(pending,{...systemInput,parts:parts(proof),...options})
  const archive=(...proposals)=>{
    const graph=structuredClone(pending)
    for (const proposal of proposals) for (const {collection,record} of proposal.added) graph[collection].push(record)
    return graph
  }
  const valid=propose(actual)
  const checked=projectWikiReaderGraph(archive(valid))
  assert.equal(checked.snapshots.find(s=>s.id===plan.id).planComparison.matched,1)
  for (const wrong of [propose(earlier),propose(simultaneous),propose(actual,{subject:'other'}),
    propose(actual,{layer:'physical'}),otherConcept]) none(archive(wrong))
  none(archive(valid,propose(earlier)))
  none(archive(valid,secondPlan))
})

test('plan comparison disappears on hidden or invalid evidence, cancellation and revision, and is recomputed on undo',t=>{
  const {store,record}=fixture(t)
  const expected=record(roadmap)
  const plan=take(store,[part('hook',expected)],{timeSlice:'future'})
  const observedAt='2024-03-01T00:00:00.000Z'
  const proof=record({...observed,at:observedAt})
  const now=take(store,[part('hook',proof)])
  const original=wikiGraph(store)
  const compare=g=>{
    const view=projectWikiReaderGraph(g)
    const plans=view.snapshots.filter(s=>Object.hasOwn(s,'planComparison'))
    assertPlanMatches(view,plans.map(s=>s.rootRef+'.hook'))
    return plans.map(s=>[s.id,s.planComparison])
  }
  const match=[[plan.id,{observedAt,matched:1,total:1,relationsMatched:0,relationsTotal:0}]]
  assert.deepEqual(compare(original),match)
  const doc=(g,id)=>g.nodes.find(n=>n.id===id)
  for (const hide of [
    g=>doc(g,expected.id).scope={agentProfileId:'other'},
    g=>doc(g,proof.id).capability.record.environment='simulation',
    g=>doc(g,proof.id).capability.record.state='unknown',
    g=>doc(g,now.id).occurrences[1].redacted=true,
    g=>g.referenceEdges.find(e=>e.declaredBy===now.id).scope='agent',
    g=>g.snapshots.find(s=>s.id===now.id).wikiWorkspace='f'.repeat(64),
    g=>g.prohibitions=[now.id],
  ]) {
    const copy=structuredClone(original)
    copy.snapshots.find(s=>s.id===plan.id).planComparison={observedAt,matched:99}
    hide(copy)
    assert.deepEqual(compare(copy),[])
  }
  const cancel=store.applySnapshotTransition({kind:'cancel',snapshotId:plan.snapshotId,
    expectedGraphHash:now.graphHash,provenance:{confirmationId:'cancel-compared'}})
  assert.deepEqual(compare(wikiGraph(store)),[])
  store.revertChange(cancel.changeId)
  assert.deepEqual(compare(wikiGraph(store)),match)
  const revision=record(revisedPlan)
  const replacement=take(store,[part('hook',revision)],{timeSlice:'future'})
  assert.deepEqual(compare(wikiGraph(store)),[])
  store.revertChange(replacement.changeId)
  store.revertChange(revision.changeId)
  assert.deepEqual(compare(wikiGraph(store)),match)
  assert.equal(store.integrity().ok,true)
})

// Only the test joins these two independently installed readers. Both see
// the same pinned SQLite revision, through their own public validation paths.
function comparisonReaders(t, graph) {
  const root=realpathSync(new URL('../../../',import.meta.url))
  const profile='b'.repeat(64)
  const {store,record,dbPath}=fixture(t,graph??{schemaVersion:1,wikiWorkspaces:[capabilityWorkspace(root)],
    nodes:[],edges:[],snapshots:[],occurrences:[],referenceEdges:[]},profile)
  const env={EGDESK_DEV_WIKI_ONTOLOGY_DIR:path.dirname(path.dirname(dbPath)),EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:profile}
  const comparisons=view=>Object.fromEntries(view.snapshots.filter(s=>Object.hasOwn(s,'planComparison')).map(s=>{
    assert.equal(s.timeSlice,'future')
    assert.equal(s.status,'planned')
    return [s.snapshotId,s.planComparison]
  }))
  const check=expected=>{
    const hash=store.status().graphHash
    const host=projectWikiReaderGraph(store.readGraph(),{root})
    const wiki=readOntologyTimeline(env,root,rows=>timelineProofs(rows,root))
    assert.ok(wiki)
    const actual=comparisons(host)
    assert.deepEqual(comparisons(wiki),actual)
    assert.deepEqual(actual,expected)
    assert.equal(store.status().graphHash,hash)
    return [host,wiki]
  }
  return {store,record,check}
}

test('host and wiki compare the same OS occurrences, matched ancestors and exact local relations',t=>{
  const {store,record,check}=comparisonReaders(t)
  const a=record(hostProof)
  const basis=take(store,[part('a',a)])
  const b={...hostProof,target:'machine-b'}
  const run={...observed,provider:'codex',target:'wiki-runtime',environment:'session',aspect:'execution'}
  const parts=(left,right,os,hook)=>[part('a',left),part('os-a',os,'a'),part('b',right),part('os-b',os,'b'),
    part('callback',hook,'os-b')]
  const relations=[connect('os-a','runs_on','a'),connect('os-b','runs_on','b'),connect('callback','implemented_by','b')]
  const goal=parts(record({...hostProof,...roadmap,at:'2024-01-01T00:00:00.000Z'}),record({...b,...roadmap}),
    record({...osProof,...roadmap}),record({...run,...roadmap}))
  const plan=take(store,goal,{timeSlice:'future',relations})
  const compare=(observedAt,matched)=>{
    const views=check({[plan.snapshotId]:{observedAt,matched,total:5,relationsMatched:1,relationsTotal:3}})
    for (const view of views) {
      const future=view.snapshots.find(s=>s.snapshotId===plan.snapshotId)
      assert.equal(future.continuesFrom,basis.snapshotId)
      assert.equal(future.evidenceAt,'2024-02-01T00:00:00.000Z')
    }
  }
  // A is as old as the plan. Its OS shares the newer proof on B. Inspection
  // alone cannot establish the callback, even with the right relation.
  const at='2024-03-01T00:00:00.000Z'
  const right=record({...b,at}), platform=record({...osProof,at})
  take(store,parts(a,right,platform,record({...run,at})),{relations})
  compare(at,2)
  // All five roles now match, but one link changed target and another type.
  const later='2024-04-01T00:00:00.000Z'
  take(store,parts(record({...hostProof,at:later}),right,platform,record({...run,source:'runtime',at:later})),
    {relations:[connect('os-a','runs_on','b'),connect('os-b','implemented_by','b'),relations[2]]})
  compare(later,5)
})

test('host and wiki require the same role and every evidence field even when parts share a proof',t=>{
  const {store,record,check}=comparisonReaders(t)
  const scope={provider:'codex',target:'wiki-runtime',environment:'session',aspect:'execution'}
  const goal=record({...roadmap,...scope})
  const variants={exact:{},feature:{feature:'other'},target:{target:'other'},provider:{provider:'lab'},
    version:{version:'1.4'},environment:{environment:'workspace'},aspect:{aspect:'activation'},layer:{layer:'physical'}}
  const plan=take(store,[...Object.keys(variants),'missing'].map(key=>part(key,goal)),{timeSlice:'future'})
  const observedAt='2024-04-01T00:00:00.000Z'
  take(store,Object.entries({...variants,extra:{}}).toReversed().map(([key,change])=>({
    key,observation:row({...observed,...scope,source:'runtime',at:observedAt,...change}),
  })))
  check({[plan.snapshotId]:{observedAt,matched:1,total:9,relationsMatched:0,relationsTotal:0}})
})

test('host and wiki distinguish no later observation, zero matches and a withdrawn or restored plan',t=>{
  const {store,record,check}=comparisonReaders(t)
  const target={aspect:'execution',environment:'session',target:'wiki-runtime'}
  const plan=take(store,[part('callback',record({...roadmap,...target}))],{timeSlice:'future'})
  const observe=(at,source)=>take(store,[part('callback',record({...observed,...target,at,source}))])
  observe('2024-02-01T00:00:00.000Z','runtime')
  check({})
  const inspected='2024-02-02T00:00:00.000Z', observedAt='2024-02-03T00:00:00.000Z'
  observe(inspected,'inspection')
  check({[plan.snapshotId]:{observedAt:inspected,matched:0,total:1,relationsMatched:0,relationsTotal:0}})
  const now=observe(observedAt,'runtime')
  const full={[plan.snapshotId]:{observedAt,matched:1,total:1,relationsMatched:0,relationsTotal:0}}
  check(full)
  const cancel=store.applySnapshotTransition({kind:'cancel',snapshotId:plan.snapshotId,expectedGraphHash:now.graphHash,
    provenance:{confirmationId:'withdraw-plan'}})
  for (const view of check({})) {
    const history=view.snapshots.find(s=>s.snapshotId===plan.snapshotId)
    assert.equal(history.status,'cancelled')
    assert.equal(history.timeSlice,'past')
    assert.equal(view.snapshots.find(s=>s.snapshotId===now.snapshotId).status,'observed')
  }
  store.revertChange(cancel.changeId)
  check(full)
  const revision=record({...revisedPlan,...target})
  for (const view of check({})) assert.equal(view.snapshots.find(s=>s.snapshotId===plan.snapshotId).status,'cancelled')
  store.revertChange(revision.changeId)
  check(full)
})

test('host and wiki discard injected comparison counts when a required observation link is private',t=>{
  const {store,record,check}=comparisonReaders(t)
  const relations=[connect('os','runs_on','host')]
  const parts=change=>[part('host',record({...hostProof,...change})),part('os',record({...osProof,...change}),'host')]
  const plan=take(store,parts(roadmap),{timeSlice:'future',relations})
  const observedAt='2024-03-01T00:00:00.000Z'
  const now=take(store,parts({at:observedAt}),{relations})
  check({[plan.snapshotId]:{observedAt,matched:2,total:2,relationsMatched:1,relationsTotal:1}})
  const graph=store.readGraph()
  graph.referenceEdges.find(e=>e.declaredBy===now.id && e.relation==='runs_on').scope={agentProfileId:'hidden-link'}
  graph.snapshots.find(s=>s.id===plan.id).planComparison={matched:99,sourceHash:'hidden-payload'}
  const restricted=comparisonReaders(t,graph)
  for (const view of restricted.check({})) {
    assert.equal(view.snapshots.find(s=>s.snapshotId===plan.snapshotId).status,'planned')
    assert.ok(!view.snapshots.some(s=>s.snapshotId===now.snapshotId))
    assert.doesNotMatch(JSON.stringify(view),/hidden-link|hidden-payload|sourceHash|wikiWorkspace|membrainLog/)
  }
})

test('host and wiki withhold comparison when either side has two valid open configurations',t=>{
  const {store,record,check}=comparisonReaders(t)
  const observedAt='2024-03-01T00:00:00.000Z'
  const goal=record(roadmap), actual=record({...observed,at:observedAt})
  const base=store.readGraph()
  const plan=take(store,[part('hook',goal)],{timeSlice:'future'})
  const now=take(store,[part('hook',actual)])
  check({[plan.snapshotId]:{observedAt,matched:1,total:1,relationsMatched:0,relationsTotal:0}})
  for (const [timeSlice,proof,peer] of [['future',goal,now],['present',actual,plan]]) {
    const alternative=planCapabilitySnapshot(base,{...systemInput,timeSlice,parts:[part('other',proof)]})
    const archive=store.readGraph()
    for (const {collection,key,record} of alternative.added) {
      if (collection==='nodes' && key==='system.dev-wiki') continue
      archive[collection].push(record)
    }
    const ambiguous=comparisonReaders(t,archive)
    for (const view of ambiguous.check({})) assert.ok(view.snapshots.some(s=>s.snapshotId===peer.snapshotId))
  }
})

test('one roadmap revision closes every dependent plan and keeps its original basis through replanning and undo',t=>{
  const {store,record}=fixture(t)
  const basis=take(store,[part('hook',record(observed))])
  const proof=record(roadmap)
  const independent=record({...roadmap,provider:'other'})
  const parts=[part('hook',proof),part('second',proof,'hook'),part('other',independent)]
  const future={timeSlice:'future'}
  const first=take(store,parts,future)
  const shared=take(store,[part('part',proof)],{...future,subject:'shared-system'})
  const separate=take(store,[part('other',independent)],{...future,subject:'separate-system'})
  const current=take(store,[part('hook',record({...observed,at:'2024-03-01T00:00:00.000Z'}))])
  const before=store.readGraph()
  assert.equal(record(roadmap).unchanged,true)
  assert.equal(take(store,parts,future).unchanged,true)
  for (const at of ['2024-01-01T00:00:00.000Z','2024-02-01T00:00:00.000Z']) {
    assert.throws(()=>record({...revisedPlan,at}),{code:'CAPABILITY_OUT_OF_ORDER'})
  }
  assert.deepEqual(store.readGraph(),before)

  const revision=record(revisedPlan)
  const graph=store.readGraph()
  const find=(g,frame)=>g.snapshots.find(s=>s.id===frame.id)
  assert.equal(graph.membrainLog.length,before.membrainLog.length+1)
  assert.equal(find(graph,proof).status,'superseded')
  assert.equal(find(graph,revision).status,'planned')
  assert.equal(find(graph,first).continuesFrom,basis.snapshotId)
  assert.deepEqual(find(graph,current),find(before,current))
  assert.deepEqual(find(graph,separate),find(before,separate))
  const map=projectWikiReaderGraph(wikiGraph(store))
  for (const frame of [first,shared]) {
    assert.deepEqual(find(graph,frame),{...find(before,frame),timeSlice:'past',status:'cancelled'})
    assert.equal(graph.nodes.find(n=>n.id===frame.id).snapshotStatus,'cancelled')
    assert.ok(graph.occurrences.filter(o=>o.snapshotId===frame.snapshotId)
      .every(o=>o.timeSlice==='past' && o.status==='cancelled'))
    assert.equal(find(map,frame).status,'cancelled')
    const annotations=map.readerEvidence.filter(e=>e.snapshotId===frame.snapshotId)
    assert.equal(annotations.length,find(graph,frame).occurrences.length-1)
    assert.ok(annotations.every(e=>e.kind==='plan'))
  }
  assert.equal(find(map,first).continuesFrom,basis.snapshotId)
  assert.equal(find(map,shared).continuesFrom,null)
  assert.equal(record(revisedPlan).unchanged,true)
  assert.equal(record(roadmap).unchanged,true)
  assert.throws(()=>take(store,parts,future),{code:'CAPABILITY_UNAVAILABLE'})
  assert.throws(()=>take(store,[part('hook',revision)]),{code:'CAPABILITY_UNAVAILABLE'})
  assert.deepEqual(store.readGraph(),graph)

  const nextParts=[part('hook',revision)]
  const replacement=take(store,nextParts,future)
  assert.equal(find(store.readGraph(),replacement).continuesFrom,current.snapshotId)
  assert.equal(take(store,nextParts,future).unchanged,true)
  assert.throws(()=>take(store,[part('other',independent)],future),{code:'CAPABILITY_UNAVAILABLE'})
  store.revertChange(replacement.changeId)
  // Independent evidence leaves no reference to the new proof. The undo
  // guard must still notice the other subject's new open composition.
  const other=take(store,[part('other',independent)],{...future,subject:'shared-system'})
  const pending=store.readGraph()
  assert.throws(()=>store.revertChange(revision.changeId),{code:'ONTOLOGY_CHANGED_SINCE'})
  assert.deepEqual(store.readGraph(),pending)
  store.revertChange(other.changeId)
  store.revertChange(revision.changeId)
  const restored=store.readGraph()
  for (const name of ['nodes','edges','snapshots','occurrences','referenceEdges']) assert.deepEqual(restored[name],before[name])
  assert.equal(store.integrity().ok,true)
})

test('a nonpositive plan revision cannot create an observation or close private or foreign compositions',t=>{
  const {store,record,dbPath}=fixture(t)
  const root=path.dirname(dbPath)
  const proof=record(roadmap)
  const role='build-0123456789abcdef'
  const local=take(store,[part(role,proof)],{timeSlice:'future'})
  const foreignProof=store.recordCapability({record:row(roadmap),expectedGraphHash:local.graphHash},{root})
  const foreign=store.recordCapabilitySnapshot({subject:'project-wiki',concept:'dev-wiki',layer:'virtual',
    timeSlice:'future',parts:[part('hook',foreignProof)],expectedGraphHash:foreignProof.graphHash},{root})
  const graph=store.readGraph()
  const restricted={...graph,occurrences:graph.occurrences.map(o=>o.snapshotId===local.snapshotId && o.role===role
    ? {...o,scope:{agentProfileId:'other'}} : o)}
  const input={...revisedPlan,state:'unknown'}
  const changes=planCapabilityChange(restricted,row(input)).changes
  assert.deepEqual(changes.map(c=>c.key),[proof.id,proof.snapshotId,graph.snapshots.find(s=>s.id===proof.id).rootRef])
  const revision=record(input)
  const after=store.readGraph()
  assert.equal(after.snapshots.find(s=>s.id===local.id).status,'cancelled')
  assert.equal(after.snapshots.find(s=>s.id===foreign.id).status,'planned')
  assert.ok(after.snapshots.every(s=>s.timeSlice!=='present'))
  assert.throws(()=>take(store,[part('hook',revision)],{timeSlice:'future'}),{code:'CAPABILITY_UNAVAILABLE'})
  const map=projectWikiReaderGraph(wikiGraph(store,[capabilityWorkspace(),capabilityWorkspace(root)]))
  assert.ok(!JSON.stringify(map).includes(foreign.snapshotId))
  assert.ok(!JSON.stringify(map).includes(role))
  assert.equal(store.integrity().ok,true)
})

test('replanning repairs shared slots left open by an older writer only when supersession is proven',t=>{
  const {store,record}=fixture(t)
  const proof=record(roadmap)
  const future={timeSlice:'future'}
  const first=take(store,[part('hook',proof)],future)
  const second=take(store,[part('hook',proof)],{...future,subject:'second-system'})
  const pending=store.readGraph()
  const revision=record(revisedPlan)
  const revised=store.readGraph()
  // The former writer updated the proof rows alone. Keep both systems
  // exactly as captured, with their original evidence IDs still attached.
  const legacy={schemaVersion:1,edges:revised.edges,referenceEdges:pending.referenceEdges}
  for (const name of ['nodes','snapshots','occurrences']) {
    legacy[name]=[...revised[name].filter(r=>r.subjectId===proof.subjectId),
      ...pending[name].filter(r=>r.subjectId!==proof.subjectId)]
  }
  const {store:old}=fixture(t,legacy)
  const map=projectWikiReaderGraph(wikiGraph(old))
  assert.ok(!map.snapshots.some(s=>s.id===first.id || s.id===second.id))
  assert.ok(!projectReaderEvidence(legacy).readerEvidence.some(e=>e.snapshotId===first.snapshotId))
  const replacement=take(old,[part('hook',revision)],future)
  const frames=old.readGraph().snapshots.filter(s=>s.capabilitySubject)
  assert.deepEqual(frames.filter(s=>s.status==='cancelled').map(s=>s.id),[first.id,second.id])
  assert.deepEqual(frames.filter(s=>s.timeSlice==='future').map(s=>s.id),[replacement.id])
  old.revertChange(replacement.changeId)
  assert.deepEqual(old.readGraph().snapshots,legacy.snapshots)
  assert.equal(old.integrity().ok,true)

  const {store:hidden}=fixture(t,{...legacy,prohibitions:[proof.id]})
  assert.throws(()=>take(hidden,[part('hook',revision)],future),{code:'CAPABILITY_UNAVAILABLE'})
  assert.deepEqual(hidden.readGraph().snapshots,legacy.snapshots)
})

test('a changed checkout settings file cannot supersede a working composition',t=>{
  const {store,dbPath}=fixture(t)
  const root=path.dirname(dbPath)
  mkdirSync(path.join(root,'.agents'))
  const filename=path.join(root,'.agents/hooks.json')
  const save=n=>{
    const source=JSON.stringify({'egdesk-dev-wiki':{SessionStart:[{type:'command',
      command:'"/test/bin/egdesk-dev-wiki" hook-agy SessionStart',timeout:n}]}})
    writeFileSync(filename,source)
    const base=row({...observed,target:'workspace-settings',version:'checkout',
      at:'2024-05-0'+n+'T00:00:00.000Z',sourceHash:createHash('sha256').update(source).digest('hex')})
    return store.recordCapability({record:base,expectedGraphHash:store.status().graphHash},{root})
  }
  const snap=id=>store.recordCapabilitySnapshot({subject:'settings',concept:'project',layer:'virtual',timeSlice:'present',
    parts:[{key:'agy',evidenceId:id}],expectedGraphHash:store.status().graphHash},{root})
  const first=snap(save(1).id)
  const captured=wikiGraph(store,[capabilityWorkspace(root)])
  assert.equal(projectWikiReaderGraph(captured,{root}).snapshots[0].snapshotId,first.snapshotId)
  const last=save(2)
  writeFileSync(filename,'{}')
  const before=store.status().graphHash
  assert.equal(store.readCapabilities({root}).records.find(r=>r.id===last.id).stale,true)
  const removed=projectWikiReaderGraph(captured,{root})
  assert.deepEqual(removed.snapshots,[])
  assert.equal(removed.readerNeedsRecheck,true)
  assert.ok(!projectWikiReaderGraph(wikiGraph(store,[capabilityWorkspace(root)]),{root}).snapshots.some(s=>s.timeSlice==='present'))
  assert.throws(()=>snap(last.id),{code:'CAPABILITY_UNAVAILABLE'})
  assert.equal(store.status().graphHash,before)
  assert.equal(store.readGraph().snapshots.find(s=>s.snapshotId===first.snapshotId).timeSlice,'present')
})

test('rereading unchanged registration bytes at another revision is continuity, not a reconfiguration',t=>{
  const {store,record}=fixture(t)
  const then=record({...observed,version:'abc1234',timeSlice:'past'})
  const before=take(store,[part('agy',then)],{timeSlice:'past'})
  const now=record({...observed,version:'checkout',at:'2024-04-01T00:00:00.000Z'})
  const after=take(store,[part('agy',now)],{continuesFrom:before.snapshotId})
  const links=store.readGraph().referenceEdges.filter(e=>e.declaredBy===after.id)
  assert.equal(links.filter(e=>e.relation==='continues_as').length,2)
  assert.equal(links.filter(e=>e.relation==='reconfigured_as').length,0)
})

test('roadmap plans allow unversioned only for the presence of a physical computer',()=>{
  const plan=row({...hostProof,...roadmap,version:'unversioned'})
  assert.deepEqual(validateCapability(plan),plan)
  for (const patch of [
    {feature:'operating-system'}, {feature:'operating-system',layer:'virtual'}, {feature:'sensor'},
    {layer:'virtual'}, {environment:'workspace'},
    {aspect:'installation'}, {timeSlice:'present'}, {source:'device'}, {kind:'observation'},
    {kind:'document_claim',source:'manual',timeSlice:'present'}, {version:''},
  ]) assert.throws(()=>validateCapability({...plan,...patch},{allowObservation:true}),{code:'CAPABILITY_INVALID'})
  const device=row({...hostProof,feature:'sensor',version:'unversioned'})
  assert.deepEqual(validateCapability(device,{allowObservation:true}),device)
})

test('unversioned computer plans match only original unversioned observations and their OS links',t=>{
  const {store,record}=fixture(t)
  const observedAt='2024-03-01T00:00:00.000Z'
  const none='unversioned', hidden='b'.repeat(32)
  const versions=[
    ['both',none,none], ['version-plan','1.3',none], ['version-device',none,'1.3'],
    ['hidden-plan',hidden,none], ['hidden-device',none,hidden],
  ]
  const relations=versions.map(([role])=>connect('os-'+role,'runs_on',role))
  const capture=planned=>{
    const change=planned?roadmap:{...observed,source:'device',at:observedAt}
    const os=record({...osProof,...change,environment:'device'})
    const parts=versions.flatMap(([role,wanted,measured])=>{
      const host=record({...hostProof,...change,target:role,version:planned?wanted:measured})
      return [part(role,host),part('os-'+role,os,role)]
    })
    return take(store,parts,{timeSlice:planned?'future':'present',relations})
  }
  const goal=capture(true)
  capture(false)
  const view=projectWikiReaderGraph(wikiGraph(store))
  const plan=view.snapshots.find(s=>s.id===goal.id)
  assert.deepEqual(plan.planComparison,{observedAt,matched:2,total:10,relationsMatched:1,relationsTotal:5})
  assertPlanMatches(view,[plan.rootRef+'.both',plan.rootRef+'.os-both'])
  const masked=view.readerEvidence.filter(e=>e.target.startsWith('hidden-'))
  assert.equal(masked.length,4)
  assert.ok(masked.every(e=>e.version===none))
  assert.doesNotMatch(JSON.stringify(view),/b{32}|sourceHash/)
})

test('an observed machine without a software version can host a virtual system without inventing a release number',t=>{
  const {store,record}=fixture(t)
  const machine={...observed,feature:'computer',target:'local-machine',provider:'device',
    version:'unversioned',environment:'device',layer:'physical',source:'device',aspect:'presence'}
  assert.throws(()=>record({...machine,layer:'virtual'}),{code:'CAPABILITY_INVALID'})
  assert.throws(()=>record({...machine,environment:'simulation'}),{code:'CAPABILITY_INVALID'})
  const host=record(machine)
  const os=record({...machine,feature:'operating-system',target:'local-os',version:'3.2.1',layer:'virtual'})
  const after=take(store,[part('host',host),part('os',os,'host')])
  const s=store.readGraph().snapshots.find(s=>s.snapshotId===after.snapshotId)
  const device=s.occurrences.find(o=>o.role==='host')
  const system=s.occurrences.find(o=>o.role==='os')
  assert.equal(device.layer,'physical')
  assert.equal(system.layer,'virtual')
  assert.equal(system.parentRef,device.refId)
  assert.doesNotMatch(device.label,/checkout|unversioned/)
})

test('a measured composition, its new observations and their predecessor are one reversible change',t=>{
  const {store,dbPath}=fixture(t)
  const host={key:'host',observation:row({...observed,feature:'computer',aspect:'presence',layer:'physical',
    source:'device',environment:'device',target:'machine',provider:'maker',version:'unversioned'})}
  const initial={key:'hook-a',parentKey:'host',observation:row(observed)}
  const first=take(store,[host,initial])
  const before=store.readCapabilities()
  assert.equal(store.changeLog().length,1)
  assert.equal(before.records.length,2)
  const later={...initial,observation:row({...observed,at:'2024-06-03T00:00:00.000Z',sourceHash:'c'.repeat(64)})}
  const retained=part('host',before.records.find(e=>e.feature==='computer'))
  const items=[retained,later,{...later,key:'hook-b'}]
  const second=take(store,items)
  assert.equal(take(store,items).unchanged,true)
  assert.equal(store.changeLog().length,2)
  assert.equal(first.subjectId,second.subjectId)
  assert.throws(()=>take(store,items,{expectedGraphHash:before.graphHash}),{code:'ONTOLOGY_CHANGED_SINCE'})
  const reader=openOntologyStore({dbPath})
  try {
    const frame=reader.readGraph().snapshots.find(x=>x.snapshotId===second.snapshotId)
    assert.equal(frame.continuesFrom,first.snapshotId)
    const roles=frame.occurrences.filter(r=>r.parentRef!==null && r.role!=='host')
    assert.equal(roles.length,2)
    assert.equal(roles[0].evidenceId,roles[1].evidenceId)
    assert.notEqual(roles[0].refId,roles[1].refId)
    assert.ok(frame.referenceEdges.some(e=>e.targetRef===roles[0].refId && e.relation==='reconfigured_as'))
    assert.equal(reader.readCapabilities().records.length,3)
    assert.equal(reader.readCapabilities().records.filter(r=>r.timeSlice==='present').length,2)
    assert.equal(reader.integrity().ok,true)
  } finally { reader.close() }
  store.revertChange(second.changeId)
  assert.deepEqual(store.readCapabilities().records,before.records)
  assert.equal(store.readGraph().snapshots.find(s=>s.snapshotId===first.snapshotId).timeSlice,'present')
  assert.equal(store.integrity().ok,true)
  store.revertChange(first.changeId)
  assert.equal(store.readGraph().occurrences.length,0)
  assert.equal(store.readCapabilities().records.length,0)
  assert.equal(store.integrity().ok,true)
})

test('a refused composition leaves no partial observations or history',t=>{
  const {store,record}=fixture(t)
  const old=record(observed)
  take(store,[part('plugin',old)])
  const current=store.status().graphHash
  const next={key:'plugin',observation:row({...observed,at:'2024-07-02T00:00:00.000Z'})}
  const rejected=[
    [next,{key:'unknown',evidenceId:'capability-evidence.'+'0'.repeat(32)}],
    [next,{...next,key:'another',observation:row({...next.observation,at:'2024-07-03T00:00:00.000Z'})}],
    [next,{...next,key:'another',parentKey:'nobody'}],
    [{...next,evidenceId:old.id}],
    [{...next,observation:row()}],
    [{...next,observation:{...next.observation,environment:'simulation'}}],
    [{...next,observation:{...next.observation,state:'invalid'}}],
    [{...next,observation:{...next.observation,version:'checkout',source:'manifest',sourceHash:'f'.repeat(64)}}],
  ]
  for(const parts of rejected) {
    assert.throws(()=>take(store,parts),error=>error.code?.startsWith('CAPABILITY_'))
    assert.equal(store.status().graphHash,current)
    assert.equal(store.readCapabilities().records.length,1)
    assert.equal(store.changeLog().length,2)
    assert.equal(store.integrity().ok,true)
  }
})

test('a confirmed revision retires compositions sharing the old proof without inventing a new state for another system',t=>{
  for (const inline of [true,false]){
    const {store,record}=fixture(t)
    const same=record(observed)
    const a=take(store,[part('shared',same)],{subject:'system-a'})
    const b=take(store,[part('shared',same)],{subject:'system-b'})
    const c=take(store,[part('independent',record({...observed,provider:'other'}))],{subject:'system-c'})
    const updated=row({...observed,at:'2024-08-01T00:00:00.000Z',sourceHash:'e'.repeat(64)})
    const replacement=inline?{key:'shared',observation:updated}:part('shared',record(updated))
    const current=take(store,[replacement],{subject:'system-a'})
    const state=()=>store.readGraph().snapshots
    const slice=frame=>state().find(s=>s.snapshotId===frame.snapshotId).timeSlice
    assert.equal(slice(a),'past')
    assert.equal(slice(b),'past')
    assert.equal(slice(c),'present')
    assert.equal(state().filter(s=>s.subjectId===b.subjectId).length,1)
    const proof=store.readCapabilities().records.find(r=>r.at===updated.at)
    const next=take(store,[part('shared',proof)],{subject:'system-b',continuesFrom:b.snapshotId})
    assert.equal(state().find(s=>s.snapshotId===next.snapshotId).continuesFrom,b.snapshotId)
    const beforeUndo=store.status().graphHash
    assert.throws(()=>store.revertChange(current.changeId),{code:'ONTOLOGY_CHANGED_SINCE'})
    assert.equal(store.status().graphHash,beforeUndo)
    store.revertChange(next.changeId)
    store.revertChange(current.changeId)
    assert.equal(slice(a),'present')
    assert.equal(slice(b),'present')
    assert.equal(slice(c),'present')
    assert.equal(store.integrity().ok,true)
  }
})
