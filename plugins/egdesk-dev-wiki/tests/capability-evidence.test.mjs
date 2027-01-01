import assert from 'node:assert/strict'
import childProcess, { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { openOntologyStore } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs'
import { bindHostObservation, capabilityWorkspace, inspectHookDeclaration, inspectHookSettings, planCapabilityChange, planCapabilitySnapshot,
  probeCodexWikiHooks, projectWikiReaderGraph } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-capabilities.mjs'
import { readCapabilityRows, readOntology, readOntologyTimeline } from '../src/readers.mjs'
import { capabilityContext, questionProjection, timelineProofs } from '../src/capability-evidence.mjs'
import { questionContext } from '../src/ontology-context.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { fixtureRepo, hookRunner, isolatedEnv, mcpClient, REPO_ROOT, skipMeasuring, WRAPPER } from './helpers.mjs'

const readme = fs.readFileSync(path.join(REPO_ROOT,'plugins/egdesk-dev-wiki/README.md'))
const base = { feature:'hooks',provider:'antigravity',target:'egdesk-dev-wiki',aspect:'declaration',layer:'virtual',version:'checkout',
  environment:'workspace',kind:'document_claim',source:'readme',state:'no',at:'2024-01-01T00:00:00.000Z',timeSlice:'present',
  sourceHash:createHash('sha256').update(readme).digest('hex') }

function open(t) {
  const env = isolatedEnv()
  const profiles = path.join(env.EGDESK_DATA_DIR,'ontology','profiles')
  const name='b'.repeat(64)
  fs.mkdirSync(path.join(profiles,name),{recursive:true,mode:0o700})
  skipMeasuring(env,name)
  const dbPath=fs.realpathSync(path.join(profiles,name))+'/ontology.sqlite'
  const store=openOntologyStore({dbPath})
  t.after(()=>store.close())
  store.importGraph({schemaVersion:1,nodes:[],edges:[],snapshots:[],occurrences:[],referenceEdges:[]})
  const add = change => {
    const r = {...base,...change}
    const record = r.kind==='observation' ? bindHostObservation(r,REPO_ROOT) : r
    return store.recordCapability({record,expectedGraphHash:store.status().graphHash})
  }
  const doc=add()
  const proof=add(inspectHookDeclaration('antigravity'))
  const hook=hookRunner(env,REPO_ROOT)
  const agy = (event,data={})=>{
    const p=spawnSync(WRAPPER,['hook-agy',event],{cwd:REPO_ROOT,env,encoding:'utf8',input:JSON.stringify({
      conversationId:'isolated-agy',hookEventName:event,cwd:REPO_ROOT,workspacePaths:[REPO_ROOT],...data,
    })})
    assert.equal(p.status,0)
    assert.equal(p.stderr,'')
    return p.stdout ? JSON.parse(p.stdout).injectSteps[0].systemMessage.systemMessage : ''
  }
  return {env,hook,agy,store,add,profiles,name,dbPath,doc,proof}
}

test('a hook question attributes the README and the local declaration separately, files and commands get neither', t=>{
  const {env,hook,store}=open(t)
  const before=store.status().graphHash
  assert.equal(readCapabilityRows(env).length,2)
  const start=hook('SessionStart',{source:'startup'})
  assert.doesNotMatch(start,/온톨로지 근거/)
  const text=hook('UserPromptSubmit',{prompt:'훅은?'})
  assert.match(text,/문서와 관측 불일치/)
  assert.match(text,/문서 · README/)
  assert.match(text,/관측 · 등록 파일/)
  assert.match(text,/따로 확인/)
  assert.ok(!text.includes(REPO_ROOT))
  assert.doesNotMatch(hook('UserPromptSubmit',{prompt:'훅은?'}),/온톨로지 근거/)
  // 훅 파일을 열거나 훅을 고치는 명령은 훅이 도는지 묻는 말이 아니다. 근거를 아직 받지 않은 대화에서도 붙지 않는다.
  const filename='plugins/egdesk-dev-wiki/hooks/hooks.json'
  for(const file_path of ['plugins/egdesk-dev-wiki/README.md','plugins/egdesk-dev-wiki/src/readers.mjs',filename])
    assert.doesNotMatch(hook.tool('Read',{file_path},{session_id:'files'}),/온톨로지 근거/)
  for(const cmd of ['cat '+filename,'git log --oneline -3 -- '+filename])
    assert.doesNotMatch(hook.tool('exec_command',{cmd},{session_id:'codex'}),/온톨로지 근거/)
  assert.equal(store.status().graphHash,before)
})

test('a Codex session list records visibility only in that list across hook and MCP delivery',async t=>{
  const {hook,agy,env,add,store}=open(t)
  const list={provider:'codex',target:'codex-hook-list',version:'0.180.0',environment:'session',aspect:'presence',
    kind:'observation',source:'inspection',timeSlice:'past',state:'no'}
  add(list)
  const query='Codex 세션 훅 목록은?'
  const before=store.status().graphHash
  const mcp=mcpClient(t,{env,cwd:REPO_ROOT})
  const result=await mcp.call('wiki_search',{query})
  const boot=await mcp.call('wiki_bootstrap',{topic:query})
  for (const text of [hook('UserPromptSubmit',{prompt:query}),agy('PreInvocation',{invocationNum:0,lastUserInput:query}),
    result.data.capabilityEvidence,boot.data.capabilityEvidence]) {
    const line=text.split('\n').find(s=>s.includes('codex-hook-list'))
    assert.ok(line)
    assert.match(line,/0\.180\.0 \/ 세션 \u2014 이 목록에서 보이지 않았음/)
    assert.match(line,/설치·지원·실행은 별도 확인/)
    assert.match(line,/가상 · 과거 · 관측 · 점검/)
    assert.doesNotMatch(line,/존재 없음|미설치|미지원|미실행/)
  }
  assert.equal(store.status().graphHash,before)
  for(const [state,expected] of [['yes',/이 목록에 표시됨/],['unknown',/목록에 표시됐는지 미확인/]]) {
    add({...list,version:'0.181.0',state,timeSlice:'present',at:state==='yes'?'2024-02-01T00:00:00.000Z':'2024-03-01T00:00:00.000Z'})
    const text=hook('UserPromptSubmit',{prompt:query})
    const current=text.split('\n').find(s=>s.includes('0.181.0') && s.includes('현재 기록'))
    assert.match(current,expected)
    assert.match(current,/설치·지원·실행은 별도 확인/)
  }
  add({...list,target:'node',feature:'runtime',state:'yes',timeSlice:'present'})
  const other=hook('UserPromptSubmit',{prompt:'runtime'})
  assert.match(other,/node \/ runtime .*존재 있음/)
  assert.doesNotMatch(other,/이 목록에 표시됨/)
})

// Rebuild the revision key even for records the host would reject on write.
function proof(e) {
  const workspace=capabilityWorkspace(REPO_ROOT)
  const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
  const subjectId='cap-'+hash([workspace,e.feature,e.target,e.provider,e.version,e.environment,e.aspect,e.layer])
  const key=hash([subjectId,e])
  return {id:'capability-evidence.'+key,refId:'occ.'+key,subjectId,workspace,conceptId:'capability.'+e.feature,
    timeSlice:e.timeSlice,status:e.kind==='plan'?'planned':'observed',type:'composite_snapshot',record:e}
}

test('the independent reader verifies count types, stage, original slice and revision digest together',()=>{
  const record={feature:'hooks',target:'codex-wiki-hooks',provider:'codex',version:'1.2.3',environment:'session',
    aspect:'trust',layer:'virtual',kind:'observation',source:'inspection',state:'unknown',at:base.at,
    sourceHash:base.sourceHash,timeSlice:'present',observedCount:2,expectedCount:4}
  const read=row=>timelineProofs([row],REPO_ROOT).get(row.id)
  const row=proof(record)
  assert.equal(read(row).observedCount,2)
  const past=read({...row,timeSlice:'past',status:'superseded',record:Object.fromEntries(Object.entries(record).reverse())})
  assert.equal(past.expectedCount,4)
  assert.equal(past.timeSlice,'past')
  const {observedCount,expectedCount,...legacy}=record
  assert.ok(!Object.hasOwn(read(proof(legacy)),'expectedCount'))
  assert.equal(read({...row,record:{...record,observedCount:3}}),undefined)
  assert.equal(read({...row,workspace:'0'.repeat(64)}),undefined)
  for(const e of [
    {...legacy,observedCount}, {...legacy,expectedCount},
    ...[{provider:'gemini'}, {target:'codex-hook-list'}, {aspect:'presence'}, {source:'runtime'}, {version:'checkout'},
      {state:'yes'}, {state:'no'}, {observedCount:0}, {observedCount:5}, {observedCount:'2'}, {observedCount:1.5},
      {expectedCount:0}, {expectedCount:NaN}, {expectedCount:Number.MAX_SAFE_INTEGER+1}, {command:'private'}]
      .map(p=>({...record,...p})),
  ]) assert.equal(read(proof(e)),undefined)
  assert.equal(read({...proof({...record,timeSlice:'past'}),timeSlice:'past',status:'historical'}),undefined)
  assert.equal(read({...proof({...record,kind:'plan',source:'roadmap',timeSlice:'future'}),timeSlice:'future',status:'planned'}),undefined)
})

const measuredAt=day=>'2025-01-0'+day+'T00:00:00.000Z'

const computerPlan={feature:'computer',target:'case-one',provider:'lab',version:'unversioned',environment:'device',
  aspect:'presence',layer:'physical',kind:'plan',source:'roadmap',state:'yes',at:measuredAt(1),
  sourceHash:'a'.repeat(64),timeSlice:'future'}

test('only a physical computer presence roadmap can omit a version in a plan',()=>{
  const read=change=>{
    const row=proof({...computerPlan,...change})
    return timelineProofs([row],REPO_ROOT).get(row.id)
  }
  const device={kind:'observation',source:'device',timeSlice:'present'}
  assert.equal(read({}).label,'lab · case-one · 존재')
  assert.equal(read(device).version,'unversioned')
  assert.equal(read({...device,feature:'display'}).version,'unversioned')
  const os={feature:'operating-system',layer:'virtual'}
  for (const change of [
    {feature:'display'}, {feature:'operating-system'}, {environment:'workspace'}, {layer:'virtual'},
    {aspect:'installation'}, {kind:'observation'}, {timeSlice:'present'}, {source:'device'},
    {...device,source:'inspection'}, os, {...device,...os}, {version:''}, {serial:'not-a-model'},
  ]) assert.equal(read(change),undefined)
  assert.equal(read({...os,version:'1.0'}).version,'1.0')
  assert.equal(read({...device,...os,version:'1.0'}).version,'1.0')
})

test('the public hook compares original computer versions by role without claiming device identity',t=>{
  const {env,name,store,add,hook}=open(t)
  env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE=name
  // A revision can be hidden in a display label. It still has a version in the proof.
  const versions=[
    ['bare','unversioned','unversioned'],
    ['release-a','unversioned','1.0'], ['release-b','1.0','unversioned'],
    ['revision-a','unversioned','abc1234'], ['revision-b','abc1234','unversioned'],
  ]
  const capture=planned=>{
    const axis=planned?computerPlan:{...computerPlan,kind:'observation',source:'device',timeSlice:'present',
      at:measuredAt(2),sourceHash:'b'.repeat(64)}
    const parts=versions.map(([key,goal,actual])=>({key,
      evidenceId:add({...axis,target:'case-'+key,version:planned?goal:actual}).id}))
    return store.recordCapabilitySnapshot({subject:'lab-rig',concept:'lab',layer:'physical',timeSlice:axis.timeSlice,
      parts,expectedGraphHash:store.status().graphHash})
  }
  const planned=capture(true)
  const first=hook('UserPromptSubmit',{prompt:'case-bare 계획은?'})
  assert.match(first,/lab \/ case-bare \/ computer \/ 기기 .*존재 계획 있음 .*물리 · 예정 · 계획.*근거 기록 시각/)
  assert.doesNotMatch(first,/unversioned|현재 관측|계획·관측 대조/)
  capture(false)
  const {graph,planMatches}=questionProjection({env,root:REPO_ROOT},false)
  const plan=graph.snapshots.find(s=>s.snapshotId===planned.snapshotId)
  assert.deepEqual(plan.planComparison,{observedAt:measuredAt(2),matched:1,total:5,relationsMatched:0,relationsTotal:0})
  assert.deepEqual(plan.refs.filter(r=>planMatches.has(r)).map(r=>[r.role,planMatches.get(r).role]),[['bare','bare']])
  const text=hook('UserPromptSubmit',{prompt:'lab-rig의 계획과 관측을 비교해 줘'})
  assert.match(text,/lab-rig · 계획·관측 대조 .*일치한 역할 1\/5개, 명시 관계 0\/0개/)
  assert.match(text,/완료·실행·인과관계는 별도 확인/)
  assert.doesNotMatch(text,/unversioned|일련번호|같은 기기|동일한 기기|sourceHash|evidenceId/)
})

// Two occurrences of the same OS deliberately share one proof. The branch,
// role and measured frame are the only way to tell them apart.
function relationFixture(t) {
  const env=isolatedEnv(), root=env.HOME
  env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE='b'.repeat(64)
  const dir=path.join(env.EGDESK_DATA_DIR,'ontology','profiles',env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE)
  skipMeasuring(env,env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE)
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const dbPath=path.join(dir,'ontology.sqlite')
  const store=openOntologyStore({dbPath})
  t.after(()=>store.close())
  store.importGraph({schemaVersion:1,nodes:[],edges:[],snapshots:[],occurrences:[],referenceEdges:[]})
  const parts=(day,timeSlice='present',changes={})=>{
    const plan=timeSlice==='future'
    const add=(feature,target,layer='virtual')=>{
      const hook=feature==='hooks'
      const record={feature,target,layer,provider:hook?'codex':'lab',aspect:hook?'installation':'presence',
        version:'1.0',environment:'device',kind:plan?'plan':'observation',source:plan?'roadmap':'inspection',
        state:'yes',at:measuredAt(day),sourceHash:String(day).repeat(64),timeSlice,...changes[target]}
      return store.recordCapability({record:plan?record:bindHostObservation(record,root),
        expectedGraphHash:store.status().graphHash},{root}).id
    }
    const os=add('operating-system','same-os')
    return [
      {key:'host-a',evidenceId:add('computer','case-a','physical')},
      {key:'os-a',parentKey:'host-a',evidenceId:os},
      {key:'host-b',evidenceId:add('computer','case-b','physical')},
      {key:'os-b',parentKey:'host-b',evidenceId:os},
      {key:'hook',parentKey:'os-b',evidenceId:add('hooks','lab-hook')},
    ]
  }
  const save=(subject,items,relations,timeSlice='present',layer='virtual')=>{
    const result=store.recordCapabilitySnapshot({subject,concept:'lab',layer,timeSlice,parts:items,
      ...(relations===undefined?{}:{relations}),expectedGraphHash:store.status().graphHash},{root})
    return {...result,rootRef:'system.'+result.id.split('.')[1]}
  }
  const direct=onProof=>readOntologyTimeline(env,root,rows=>timelineProofs(rows,root),onProof)
  const project=hooks=>questionProjection({env,root},hooks)
  const edit=()=>{
    const db=new DatabaseSync(dbPath)
    t.after(()=>db.close())
    return db
  }
  const readCopy=(graph,letter)=>{
    const profile=letter.repeat(64), folder=path.join(path.dirname(dir),profile)
    fs.mkdirSync(folder,{mode:0o700})
    const copy=openOntologyStore({dbPath:path.join(folder,'ontology.sqlite')})
    try { copy.importGraph(graph) } finally { copy.close() }
    const source={...env,EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:profile}
    return readOntologyTimeline(source,root,rows=>timelineProofs(rows,root))
  }
  return {env,root,parts,save,direct,project,edit,store,readCopy}
}

const runOn=letter=>({sourceRole:'os-'+letter,relation:'runs_on',targetRole:'host-'+letter})
const implementation={sourceRole:'hook',relation:'implemented_by',targetRole:'host-b'}
const linkAt=(frame,{sourceRole,relation,targetRole})=>({
  sourceRef:frame.rootRef+'.'+sourceRole,relation,targetRef:frame.rootRef+'.'+targetRole,
})

test('general, hook and direct readers keep only the explicit OS occurrence and preserve unlinked revisions',t=>{
  const {parts,save,direct,project,env,root}=relationFixture(t)
  const items=parts(1)
  const plain=save('inventory',items)
  const empty=save('inventory',items,[])
  assert.equal(empty.id,plain.id)
  assert.equal(empty.graphHash,plain.graphHash)
  const linked=save('linked',items,[runOn('b'),implementation,runOn('a')])
  assert.equal(save('linked',items,[implementation,runOn('a'),runOn('b')]).id,linked.id)
  const keyFor=(frame,...suffix)=>createHash('sha256').update(JSON.stringify([frame.subjectId,'system.lab','virtual',
    'present',items.map(p=>[p.key,p.parentKey??null,p.evidenceId]),...suffix])).digest('hex').slice(0,32)
  assert.equal(plain.rootRef,'system.'+keyFor(plain))
  assert.equal(linked.rootRef,'system.'+keyFor(linked,[
    ['hook','implemented_by','host-b'],['os-a','runs_on','host-a'],['os-b','runs_on','host-b'],
  ]))
  const expected=[linkAt(linked,implementation),linkAt(linked,runOn('a')),linkAt(linked,runOn('b'))]
  const callbacks=new Map()
  const checked=direct((ref,id)=>callbacks.set(ref,id))
  assert.deepEqual(checked,direct())
  const frame=checked.snapshots.find(s=>s.snapshotId===linked.snapshotId)
  const os=frame.refs.filter(r=>r.conceptId==='capability.operating-system')
  assert.deepEqual(os.map(r=>r.role),['os-a','os-b'])
  assert.equal(os[0].label,os[1].label)
  assert.deepEqual(os.map(r=>callbacks.get(r)),[items[1].evidenceId,items[1].evidenceId])
  for (const graph of [checked,project(false).graph,project(true).graph]) {
    assert.equal(graph.snapshots.length,2)
    assert.deepEqual(graph.edges,expected)
    assert.doesNotMatch(JSON.stringify(graph),/evidenceId|capability-evidence\.|sourceHash|wikiWorkspace/)
  }
  const selected=ref=>questionContext({env,root,refId:ref.refId},'운영체제의 직계 항목만')
  const b=selected(os[1])
  assert.match(b.timeline,/same-os.*실행 환경.*case-b/)
  assert.match(b.timeline,/lab-hook.*구현 수단.*case-b/)
  assert.doesNotMatch(b.timeline,/case-a|inventory|refId|[a-f0-9]{32}/)
  assert.equal(b.evidence,'')
  const a=selected(os[0])
  assert.match(a.timeline,/same-os.*실행 환경.*case-a/)
  assert.doesNotMatch(a.timeline,/case-b|lab-hook|구현 수단/)
  const unlinked=selected({refId:plain.rootRef+'.os-b'})
  assert.match(unlinked.timeline,/case-b.*same-os/)
  assert.doesNotMatch(unlinked.timeline,/실행 환경|구현 수단/)
  assert.deepEqual(questionProjection({env,root:path.dirname(root)},true).graph,{snapshots:[],edges:[]})
  assert.equal(questionProjection({env:{...env,EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:undefined},root},false).graph,null)
})

test('a hidden predecessor or time link cannot remove the current B relation or create a link from A',t=>{
  const {parts,save,direct,project,edit}=relationFixture(t)
  const past=save('shared',parts(1),[runOn('a')])
  const now=save('shared',parts(2),[runOn('b')])
  const graph=direct()
  assert.equal(graph.snapshots.find(s=>s.snapshotId===now.snapshotId).continuesFrom,past.snapshotId)
  assert.ok(graph.edges.some(e=>e.relation==='continues_as' && e.sourceRef===past.rootRef && e.targetRef===now.rootRef))
  assert.equal(graph.edges.filter(e=>e.relation==='runs_on').length,2)
  const db=edit()
  db.prepare("UPDATE ontology_concepts SET payload_json=json_set(payload_json,'$.referenceEdges[0].scope','private') WHERE id=?").run(now.id)
  const detached=direct()
  assert.equal(detached.snapshots.length,2)
  assert.ok(detached.snapshots.every(s=>s.continuesFrom===null))
  assert.deepEqual(detached.edges,[linkAt(now,runOn('b')),linkAt(past,runOn('a'))])
  db.prepare("UPDATE ontology_concepts SET payload_json=json_remove(payload_json,'$.referenceEdges[0].scope') WHERE id=?").run(now.id)
  db.prepare("UPDATE ontology_reference_edges SET payload_json=json_set(payload_json,'$.scope','private') WHERE declared_by=? AND relation='runs_on'").run(past.id)
  const seen=[]
  for (const view of [direct(ref=>seen.push(ref)),project(false).graph,project(true).graph]) {
    assert.deepEqual(view.snapshots.map(s=>s.snapshotId),[now.snapshotId])
    assert.deepEqual(view.edges,[linkAt(now,runOn('b'))])
    assert.ok(!JSON.stringify(view).includes(past.rootRef))
  }
  assert.equal(seen.length,5)
  assert.ok(seen.every(r=>r.snapshotId===now.snapshotId))
})

test('a future relation belongs to the plan even when its two roles already exist today',t=>{
  const {parts,save,direct,project}=relationFixture(t)
  const current=save('shared',parts(1))
  const future=save('shared',parts(2,'future'),[runOn('b')],'future')
  for (const graph of [direct(),project(false).graph,project(true).graph]) {
    const plan=graph.snapshots.find(s=>s.snapshotId===future.snapshotId)
    assert.equal(plan.timeSlice,'future')
    assert.equal(plan.status,'planned')
    assert.equal(plan.continuesFrom,current.snapshotId)
    assert.ok(!Object.hasOwn(plan,'planComparison'))
    assert.deepEqual(graph.edges.filter(e=>e.relation==='runs_on'),[linkAt(future,runOn('b'))])
    for (const r of plan.refs) if (r.proof) assert.equal(r.proof.kind,'plan')
  }
})

test('only the open plan gains public comparison counts, retaining its original date and basis',t=>{
  const {parts,save,direct,project,store}=relationFixture(t)
  const basis=save('shared',parts(1),[runOn('a')])
  const plan=save('shared',parts(2,'future'),[runOn('b'),implementation],'future')
  const before=direct().snapshots.find(s=>s.snapshotId===plan.snapshotId)
  assert.equal(before.continuesFrom,basis.snapshotId)
  const observed=parts(3,'present',{'lab-hook':{at:measuredAt(4)}})
  // Sibling order, a spare role and an extra edge do not change the plan.
  save('shared',[...observed.slice(2),...observed.slice(0,2),{key:'spare',evidenceId:observed[0].evidenceId}],
    [runOn('a'),runOn('b'),implementation])
  const hash=store.status().graphHash
  const expected={observedAt:measuredAt(4),matched:5,total:5,relationsMatched:2,relationsTotal:2}
  const graph=direct()
  assert.deepEqual(graph.snapshots.find(s=>s.snapshotId===plan.snapshotId),{...before,planComparison:expected})
  for (const view of [graph,project(false).graph,project(true).graph]) {
    const compared=view.snapshots.filter(s=>Object.hasOwn(s,'planComparison'))
    assert.deepEqual(compared.map(s=>s.snapshotId),[plan.snapshotId])
    assert.deepEqual(compared[0].planComparison,expected)
    assert.equal(compared[0].timeSlice,'future')
    assert.equal(compared[0].status,'planned')
  }
  assert.equal(store.status().graphHash,hash)
  assert.ok(!JSON.stringify(store.readGraph()).includes('planComparison'))
})

test('the plan clock, matched ancestry, runtime proof and exact local links independently bound counts',t=>{
  const {parts,save,direct}=relationFixture(t)
  const links=[runOn('a'),runOn('b'),implementation]
  const goal=parts(1,'future',{'lab-hook':{aspect:'execution',at:measuredAt(3)}})
  const plan=save('shared',goal,links,'future')
  const check=(day,matched,relationsMatched)=>{
    const current=direct().snapshots.find(s=>s.snapshotId===plan.snapshotId)
    assert.deepEqual(current.planComparison,{observedAt:measuredAt(day),matched,total:5,relationsMatched,relationsTotal:3})
  }
  // A was measured after its individual goal, but exactly at the plan's
  // final evidence time. Its OS shares B's newer proof. Only B and its OS fit.
  save('shared',parts(4,'present',{'case-a':{at:measuredAt(3)},'lab-hook':{aspect:'execution'}}),links)
  check(4,2,1)
  const runtime={'lab-hook':{aspect:'execution',source:'runtime'}}
  const moved=parts(5,'present',runtime)
  moved.find(p=>p.key==='os-b').parentKey='host-a'
  save('shared',moved,links)
  check(5,3,1)
  // All roles now match. The first two links changed target and type.
  save('shared',parts(6,'present',runtime),[
    {...runOn('a'),targetRole:'host-b'},{...runOn('b'),relation:'implemented_by'},implementation,
  ])
  check(6,5,1)
})

test('each capability identity field and the role must agree even when the other fields match',t=>{
  const {root,store,parts,save,direct}=relationFixture(t)
  const goal=parts(1,'future').at(-1), observed=parts(2).at(-1)
  const template=store.readGraph().nodes.find(n=>n.id===observed.evidenceId).capability.record
  const changes=[{feature:'editor'},{target:'other'},{provider:'lab'},{version:'2.0'},
    {environment:'session'},{aspect:'support'},{layer:'physical'}]
  const planned=changes.map((_,i)=>({key:'slot-'+i,evidenceId:goal.evidenceId}))
  const actual=changes.map((change,i)=>({
    key:planned[i].key,
    evidenceId:store.recordCapability({record:bindHostObservation({...template,...change},root),
      expectedGraphHash:store.status().graphHash},{root}).id,
  }))
  const plan=save('shared',[...planned,{key:'original',evidenceId:goal.evidenceId}],[],'future')
  save('shared',[...actual,{key:'renamed',evidenceId:observed.evidenceId}])
  const result=direct().snapshots.find(s=>s.snapshotId===plan.snapshotId)
  assert.deepEqual(result.planComparison,{observedAt:measuredAt(2),matched:0,total:8,relationsMatched:0,relationsTotal:0})
})

test('missing peers, equal timestamps, incompatible roots and private or invalid observations have no comparison',t=>{
  const {env,root,parts,save,direct,edit}=relationFixture(t)
  const goal=parts(1,'future'), current=parts(2,'present',{'case-a':{at:measuredAt(1)}})
  save('plan-only',goal,[],'future')
  save('observed-only',current)
  save('equal',goal.slice(0,1),[],'future')
  save('equal',current.slice(0,1))
  save('different-root',goal,[],'future')
  save('different-root',current,[],'present','physical')
  assert.ok(direct().snapshots.every(s=>!Object.hasOwn(s,'planComparison')))
  const plan=save('paired',goal,[runOn('b')],'future')
  const now=save('paired',current,[runOn('b')])
  const comparison=graph=>graph.snapshots.find(s=>s.snapshotId===plan.snapshotId)
  assert.equal(comparison(direct()).planComparison.matched,3)
  const patched=(id,change)=>readOntologyTimeline(env,root,rows=>{
    const proofs=timelineProofs(rows,root)
    proofs.set(id,{...proofs.get(id),...change})
    return proofs
  })
  const host=current[2].evidenceId
  for (const change of [{environment:'simulation'},{stale:true},{state:'absent'},{state:''},{state:null},{state:true},
    {state:'toString'},{kind:'plan'}]) {
    const graph=patched(host,change)
    assert.ok(!graph.snapshots.some(s=>s.snapshotId===now.snapshotId))
    assert.ok(!Object.hasOwn(comparison(graph),'planComparison'))
  }
  // A checked absence or an unresolved result stays in the composition. It
  // matches neither its own role nor the parts below it.
  for (const [state,text] of [['no','없음'],['unknown','미확인']]) {
    const graph=patched(host,{state})
    const frame=graph.snapshots.find(s=>s.snapshotId===now.snapshotId)
    assert.equal(frame.refs.length,6)
    assert.equal(frame.refs.find(r=>r.role==='host-b').label,'lab · case-b · 1.0 · 존재: '+text)
    assert.deepEqual(comparison(graph).planComparison,
      {observedAt:measuredAt(2),matched:0,total:5,relationsMatched:0,relationsTotal:1})
    assert.deepEqual(comparison(patched(current[4].evidenceId,{state})).planComparison,
      {observedAt:measuredAt(2),matched:2,total:5,relationsMatched:1,relationsTotal:1})
    // A plan has no measured absence, so its own state must stay positive.
    assert.ok(!patched(goal[0].evidenceId,{state}).snapshots.some(s=>s.snapshotId===plan.snapshotId))
  }
  const db=edit()
  db.prepare("UPDATE ontology_reference_edges SET payload_json=json_set(payload_json,'$.scope','private') WHERE declared_by=? AND relation='runs_on'").run(now.id)
  db.prepare("UPDATE ontology_snapshots SET payload_json=json_set(payload_json,'$.planComparison.matched',99) WHERE snapshot_id=?").run(plan.snapshotId)
  assert.ok(!Object.hasOwn(comparison(direct()),'planComparison'))
})

test('a composition keeps absent and unresolved parts in place without listing them as present',t=>{
  const {env,root,store,parts,save,direct,project}=relationFixture(t)
  const found=save('shared',parts(1),[runOn('a')])
  const goal=save('shared',parts(2,'future'),[runOn('a')],'future')
  const items=parts(3,'present',{'case-a':{state:'no'},'same-os':{state:'unknown'},'lab-hook':{state:'no'}})
  const now=save('shared',items,[runOn('a')])
  const expected=['lab · case-a · 1.0 · 존재: 없음','lab · same-os · 1.0 · 존재: 미확인','lab · case-b · 1.0 · 존재',
    'lab · same-os · 1.0 · 존재: 미확인','codex · lab-hook · 1.0 · 설치: 없음']
  const ids=[found,goal,now].map(s=>s.snapshotId).sort()
  const comparison=snapshots=>snapshots.find(s=>s.snapshotId===goal.snapshotId).planComparison
  for (const graph of [direct(),project(false).graph,project(true).graph]) {
    assert.deepEqual(graph.snapshots.map(s=>s.snapshotId).sort(),ids)
    // Only the second host was found, so nothing on or below the others counts.
    assert.deepEqual(comparison(graph.snapshots),
      {observedAt:measuredAt(3),matched:1,total:5,relationsMatched:0,relationsTotal:1})
    const frame=graph.snapshots.find(s=>s.snapshotId===now.snapshotId)
    assert.deepEqual(frame.refs.slice(1).map(r=>r.label),expected)
    assert.ok(graph.snapshots.find(s=>s.snapshotId===found.snapshotId).refs.every(r=>!/없음|미확인/.test(r.label)))
    assert.ok(graph.edges.some(e=>e.relation==='runs_on' && e.sourceRef===now.rootRef+'.os-a'))
  }
  // The app's reader must reach the same view from the same saved graph.
  const app=projectWikiReaderGraph({...store.readGraph(),wikiWorkspaces:[capabilityWorkspace(root)]},{root})
    .snapshots.filter(s=>s.id.startsWith('capability-system.'))
  assert.deepEqual(app.map(s=>s.snapshotId).sort(),ids)
  assert.deepEqual(comparison(app),comparison(direct().snapshots))
  const general=questionContext({env,root},'shared 구성의 과거와 현재는?').timeline
  const current=general.split('\n').find(line=>line.includes('현재 관측'))
  assert.match(current,/case-a · 1\.0 · 존재: 없음\[물리\].*same-os · 1\.0 · 존재: 미확인\[가상\].*lab-hook · 1\.0 · 설치: 없음\[가상\]/)
  assert.match(general,/과거 기록.*case-a · 1\.0 · 존재\[물리\]/)
  // Short hook names would otherwise claim that the device or OS exists.
  const hook=questionContext({env,root},'Codex 훅 설치는?')
  const path=hook.timeline.split('\n').find(line=>line.includes('현재 관측'))
  assert.match(path,/기기 lab case-b\[물리\].*same-os · 1\.0 · 존재: 미확인\[가상\].*lab-hook · 1\.0 · 설치: 없음\[가상\]/)
  assert.doesNotMatch(path,/OS lab same-os|설치\[가상\]/)
  assert.doesNotMatch(hook.timeline+hook.evidence,/설치 있음/)
})

// The reply comes from a synthetic process, never from an installed CLI. Four
// of the listed hooks are trusted and none is enabled.
async function codexStages(t,listed) {
  const {env,root,dir}=fixtureRepo()
  env.EGDESK_DEV_WIKI_ONTOLOGY_DIR=path.join(dir,'world')
  env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE='e'.repeat(64)
  const folder=path.join(env.EGDESK_DEV_WIKI_ONTOLOGY_DIR,env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE)
  fs.mkdirSync(folder,{recursive:true,mode:0o700})
  const store=openOntologyStore({dbPath:path.join(folder,'ontology.sqlite')})
  t.after(()=>store.close())
  store.importGraph({schemaVersion:1,nodes:[],edges:[],snapshots:[],occurrences:[],referenceEdges:[]})
  const names=['SessionStart','UserPromptSubmit','PreToolUse','SubagentStart','PostToolUse','Stop']
  const hooks=!listed ? [] : names.map((name,i)=>({handlerType:'command',eventName:name[0].toLowerCase()+name.slice(1),
    command:'"'+path.join(root,'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki')+'" hook '+name,source:'project',
    sourcePath:path.join(root,'.codex/hooks.json'),isManaged:false,enabled:false,trustStatus:i<4?'trusted':'untrusted',
    key:String(i),currentHash:'example',displayOrder:i,timeoutSec:10}))
  const launch=t.mock.method(childProcess,'spawn',()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
    child.stdin.on('finish',()=>child.emit('close'))
    child.stdin.on('data',chunk=>{
      const {id}=JSON.parse(chunk)
      if (!id) return
      const result=id===1?{userAgent:'Fixture/1.2.3'}:{data:[{cwd:root,hooks,errors:[],warnings:[]}]}
      queueMicrotask(()=>child.stdout.write(JSON.stringify({id,result})+'\n'))
    })
    return child
  })
  try {
    const {error,records}=await probeCodexWikiHooks({cwd:root,launch})
    assert.equal(error,null)
    const frame=store.recordCapabilitySnapshot({subject:'project-wiki',concept:'dev-wiki',layer:'virtual',timeSlice:'present',
      parts:records.map(observation=>({key:observation.aspect,observation,
        parentKey:observation.aspect==='presence'?null:'presence'})),expectedGraphHash:store.status().graphHash},{root})
    return {env,root,store,frame}
  } finally { launch.mock.restore() }
}

test('partial approval, zero activation and an empty Codex listing reach the hook with their exact counts',async t=>{
  for (const [listed,labels,line] of [
    [true,['존재','신뢰: 4/6개','활성화: 0/6개'],/세션 훅 목록에 표시 6\/6개\[가상\] \(신뢰 승인 4\/6개\[가상\], 활성화 0\/6개\[가상\]\)/],
    [false,['존재: 이 목록에 0/6개','신뢰: 미확인','활성화: 미확인'],
      /세션 훅 목록에 표시 0\/6개\[가상\] \(신뢰 승인 미확인 \(개수 미기록\)\[가상\], 활성화 미확인 \(개수 미기록\)\[가상\]\)/],
  ]) {
    const {env,root,store,frame}=await codexStages(t,listed)
    const hash=store.status().graphHash
    const verify=rows=>timelineProofs(rows,root)
    const read=change=>readOntologyTimeline(env,root,rows=>{
      const proofs=verify(rows)
      if (change) for (const [id,proof] of proofs) if (change[proof.aspect]) proofs.set(id,{...proof,...change[proof.aspect]})
      return proofs
    }).snapshots.map(s=>s.snapshotId)
    const [saved]=readOntologyTimeline(env,root,verify).snapshots
    assert.equal(saved.snapshotId,frame.snapshotId)
    assert.deepEqual(saved.refs.slice(1).map(r=>r.label.split(' · ').at(-1)),labels)
    const {timeline}=questionContext({env,root},'Codex 훅 목록과 승인, 활성화는?')
    assert.match(timeline,line)
    assert.match(timeline,/실행·수신은 별도 확인/)
    assert.doesNotMatch(timeline,/표시 \(개수 미기록\)|신뢰 승인 \(개수 미기록\)|활성화 \(개수 미기록\)/)
    const text=hookRunner(env,root)('UserPromptSubmit',{prompt:'Codex 훅 목록과 승인, 활성화는?'})
    assert.match(text,line)
    assert.doesNotMatch(text,/신뢰 승인 있음|활성화 있음|승인 6\/6개|활성화 6\/6개/)
    // The reader checks the pair again, even if the evidence module did not.
    const aspect=listed?'trust':'presence'
    for (const bad of [{state:'yes'},{state:'absent'},{state:listed?'no':'unknown'},{observedCount:7},{observedCount:'0'},
      {observedCount:-1},{observedCount:6},{expectedCount:0},{expectedCount:undefined},
      // This pair is sound by itself but disagrees with the listing's total.
      ...(listed?[{expectedCount:4},{expectedCount:5}]:[])]) {
      assert.deepEqual(read({[aspect]:bad}),[],JSON.stringify(bad))
    }
    assert.deepEqual(read(),[frame.snapshotId])
    // Only an unresolved result can lack a total that the listing recorded.
    const uncounted={observedCount:undefined,expectedCount:undefined}
    assert.deepEqual(read({activation:{...uncounted,state:'unknown'}}),[frame.snapshotId])
    for (const state of ['yes','no']) assert.deepEqual(read({activation:{...uncounted,state}}),[])
    // The listing itself always needs its total once a stage below has one.
    if (listed) for (const state of ['yes','unknown']) assert.deepEqual(read({presence:{...uncounted,state}}),[])
    assert.equal(store.status().graphHash,hash)
  }
})

test('uncounted Codex stages say that approval was absent or unresolved instead of only omitting the count',t=>{
  const {env,root,store}=relationFixture(t)
  const stage=(aspect,state)=>({key:aspect,parentKey:aspect==='presence'?null:'presence',observation:bindHostObservation({
    feature:'hooks',provider:'codex',target:aspect==='presence'?'codex-hook-list':'codex-wiki-hooks',version:'1.2.3',
    environment:'session',layer:'virtual',aspect,kind:'observation',source:'inspection',state,at:measuredAt(1),
    sourceHash:'a'.repeat(64),timeSlice:'present'},root)})
  store.recordCapabilitySnapshot({subject:'project-wiki',concept:'dev-wiki',layer:'virtual',timeSlice:'present',
    parts:[stage('presence','yes'),stage('trust','no'),stage('activation','unknown')],
    expectedGraphHash:store.status().graphHash},{root})
  const {timeline}=questionContext({env,root},'Codex 훅 승인과 활성화는?')
  assert.match(timeline,/목록에 표시 \(개수 미기록\)\[가상\] \(신뢰 승인 없음 \(개수 미기록\)\[가상\], 활성화 미확인 \(개수 미기록\)\[가상\]\)/)
  const general=readOntologyTimeline(env,root,rows=>timelineProofs(rows,root)).snapshots[0].refs.map(r=>r.label)
  assert.deepEqual(general.slice(1).map(s=>s.split(' · ').at(-1)),['존재','신뢰: 없음','활성화: 미확인'])
})

const conflictLine=(text,source)=>text.split('\n').find(line=>line.includes('· '+source+','))

test('current observations from separate sources coexist and every disagreement names both kinds of source',t=>{
  const {env,store}=open(t)
  const root=REPO_ROOT, at='2024-02-01T00:00:00.000Z'
  const runtime={provider:'codex',target:'wiki-runtime',version:'1.2.3',environment:'session',aspect:'activation'}
  const save=change=>{
    const e={...base,...runtime,...change}
    return store.recordCapability({record:e.kind==='observation'?bindHostObservation(e,root):e,
      expectedGraphHash:store.status().graphHash})
  }
  const watch={kind:'observation',at}
  const query='Codex wiki-runtime 훅 활성화는?'
  const ask=(q=query,max=4000)=>capabilityContext({env,root},{phase:'question',query:q,max})
  save({...watch,source:'inspection',state:'yes'})
  save({...watch,source:'runtime',state:'no',at:'2024-01-01T00:00:00.000Z'})
  let text=ask()
  assert.match(conflictLine(text,'점검'),/^- 관측끼리 불일치 · .*활성화 있음/)
  assert.match(conflictLine(text,'실행 기록'),/^- 관측끼리 불일치 · .*활성화 없음/)
  assert.doesNotMatch(text,/문서와 관측 불일치|문서끼리 불일치/)
  // Records dated between the two sides must not use up a short budget.
  for (let i=1;i<9;i++) save({...watch,source:'inspection',target:'other-tool-'+i,state:'yes',at:'2024-01-15T00:00:00.000Z'})
  const short=ask(query,700)
  assert.match(conflictLine(short,'점검'),/관측끼리 불일치 · .*wiki-runtime.*활성화 있음/)
  assert.match(conflictLine(short,'실행 기록'),/관측끼리 불일치 · .*wiki-runtime.*활성화 없음/)
  assert.ok(!short.includes('other-tool-1 '))
  // An unresolved source is current too, but it does not contradict anyone.
  save({...watch,source:'device',state:'unknown'})
  assert.match(conflictLine(ask(),'기기'),/^- codex .*활성화 미확인/)
  const manual=save({source:'manual',state:'no'})
  save({source:'release_notes',state:'yes',at})
  text=ask()
  assert.match(conflictLine(text,'설명서'),/^- 문서와 관측 불일치 · 문서끼리 불일치 · .*활성화 없음/)
  assert.match(conflictLine(text,'판올림 기록'),/^- 문서와 관측 불일치 · 문서끼리 불일치 · .*활성화 있음/)
  for (const source of ['점검','실행 기록']) assert.match(conflictLine(text,source),/^- 문서와 관측 불일치 · 관측끼리 불일치 · /)
  // The next revision only replaces the record of its own source.
  save({...watch,source:'runtime',state:'yes',at:'2024-03-01T00:00:00.000Z'})
  store.revertChange(manual.changeId)
  text=ask('Codex wiki-runtime 훅 활성화의 과거와 현재는?')
  assert.doesNotMatch(text,/불일치/)
  assert.equal(text.split('\n').filter(line=>line.includes('wiki-runtime') && line.includes('현재 기록 · 관측')).length,3)
  assert.match(text,/활성화 없음 \(가상 · 과거 · 관측 · 실행 기록/)
})

test('a short budget keeps every side of a leading conflict before newer records, notes and hints',t=>{
  const {env,root:home,store}=relationFixture(t)
  const query='Codex 훅 활성화가 승인됐고 실제로 적용됐어?'
  const at=month=>'2024-0'+month+'-01T00:00:00.000Z'
  const conflicts=text=>text.split('\n').filter(line=>line.includes('불일치 · '))
  const states=lines=>lines.map(line=>/활성화 (있음|없음)/.exec(line)[1])
  // The repository adds several general notes that an empty folder does not have.
  for (const root of [home,REPO_ROOT]) {
    const save=change=>{
      const e={feature:'hooks',provider:'codex',target:'wiki-runtime',version:'1.2.3',environment:'session',aspect:'activation',
        layer:'virtual',kind:'observation',source:'inspection',state:'yes',at:at(2),sourceHash:'a'.repeat(64),timeSlice:'present',...change}
      return store.recordCapability({record:e.kind==='observation'?bindHostObservation(e,root):e,
        expectedGraphHash:store.status().graphHash},{root})
    }
    const ask=(max,q=query)=>capabilityContext({env,root},{phase:'question',query:q,max})
    save({})
    save({source:'runtime',state:'no',at:at(1)})
    // As relevant as the pair and newer, but it does not disagree with anything.
    save({target:'newer-tool',at:at(3)})
    for (let max=260;max<=1200;max+=20)
      assert.deepEqual(states(conflicts(ask(max))).sort(),['없음','있음'],(root===home?'home ':'repo ')+max)
    const whole=ask(1600).split('\n')
    const place=text=>whole.findIndex(line=>line.includes(text))
    const first=place('불일치 · ')
    assert.match(whole[first+1],/불일치 · /)
    assert.ok(first+1<place('질문에서 지목한 대상') && first+1<place('newer-tool'))
    assert.ok(place('하나씩 따로 확인하세요')>0)
    // Two sources against one. The first two lines always oppose each other.
    save({kind:'document_claim',source:'manual',state:'no',at:at(2)})
    for (let max=280;max<=1200;max+=20) {
      const sides=states(conflicts(ask(max)))
      assert.equal(new Set(sides.slice(0,2)).size,2,String(max))
      if (max>=400) assert.deepEqual(sides.toSorted(),['없음','없음','있음'],String(max))
    }
    const lines=ask(1600).split('\n')
    const start=lines.findIndex(line=>line.includes('불일치 · '))
    assert.ok(lines.slice(start,start+3).every(line=>line.includes('불일치 · ')))
    assert.match(lines[start+3],/질문에서 지목한 대상/)
    // A plan that the question asks for still comes before the conflict.
    save({kind:'plan',source:'roadmap',timeSlice:'future',at:at(1)})
    assert.match(ask(420,'Codex 훅 활성화 계획은?').split('\n')[1],/활성화 계획 있음/)
  }
})

test('hints never separate a conflict that follows one more relevant record',t=>{
  const {env,root,store}=relationFixture(t)
  const save=change=>store.recordCapability({record:bindHostObservation({feature:'hooks',provider:'codex',target:'wiki-runtime',
    version:'1.2.3',environment:'session',aspect:'installation',layer:'virtual',kind:'observation',source:'inspection',state:'yes',
    at:measuredAt(1),sourceHash:'a'.repeat(64),timeSlice:'present',...change},root),expectedGraphHash:store.status().graphHash},{root})
  save({})
  for (const source of ['runtime','device']) save({source,state:'no'})
  save({target:'asked-tool',aspect:'trust',at:measuredAt(2)})
  const ask=max=>capabilityContext({env,root},{phase:'question',query:'Codex 훅 신뢰 승인은 적용됐어?',max}).split('\n')
  const whole=ask(1600), first=whole.findIndex(line=>line.includes('asked-tool'))
  assert.ok(first>0)
  assert.ok(whole.slice(first+1,first+4).every(line=>line.includes('관측끼리 불일치 · ')))
  assert.match(whole[first+4],/질문에서 지목한 대상/)
  for (let max=520;max<=1200;max+=20) {
    const lines=ask(max)
    assert.ok(lines.some(line=>line.includes('asked-tool')),String(max))
    assert.equal(lines.filter(line=>line.includes('불일치 · ')).length,3,String(max))
  }
})

test('a composition cannot hide a conflicting current source or the past of that source',t=>{
  const {env,root,store}=relationFixture(t)
  const record={feature:'hooks',provider:'codex',target:'lab-hook',version:'1.0',environment:'device',aspect:'installation',
    layer:'virtual',kind:'observation',source:'inspection',state:'yes',at:measuredAt(2),sourceHash:'a'.repeat(64),timeSlice:'present'}
  const add=change=>store.recordCapability({record:bindHostObservation({...record,...change},root),
    expectedGraphHash:store.status().graphHash},{root})
  const save=id=>store.recordCapabilitySnapshot({subject:'shared',concept:'lab',layer:'virtual',timeSlice:'present',
    parts:[{key:'hook',evidenceId:id}],expectedGraphHash:store.status().graphHash},{root})
  save(add({}).id)
  add({source:'device',state:'no',timeSlice:'past',at:measuredAt(1)})
  const query='Codex 훅 설치 확인'
  let {timeline,evidence}=questionContext({env,root},query)
  assert.match(timeline,/현재 관측.*lab-hook/)
  assert.doesNotMatch(evidence,/불일치|점검/)
  // One source's present cannot retire a different source's past.
  assert.match(evidence,/설치 없음 \(가상 · 과거 · 관측 · 기기/)
  add({source:'runtime',state:'no',at:measuredAt(1)})
  ;({timeline,evidence}=questionContext({env,root},query))
  assert.match(timeline,/현재 관측.*lab-hook · 1\.0 · 설치\[가상\]/)
  assert.match(conflictLine(evidence,'점검'),/관측끼리 불일치 · .*설치 있음/)
  assert.match(conflictLine(evidence,'실행 기록'),/관측끼리 불일치 · .*설치 없음/)
  // A simulation neither confirms nor contradicts a real observation.
  add({environment:'simulation'})
  add({environment:'simulation',source:'runtime',state:'no'})
  assert.ok(questionContext({env,root},query,4000).evidence.split('\n').filter(line=>line.includes('모의 환경'))
    .every(line=>!line.includes('불일치')))
})

test('Claude project settings are read like the host does, as a declaration without approval or execution',t=>{
  const {env,root,dir}=fixtureRepo()
  env.EGDESK_DEV_WIKI_ONTOLOGY_DIR=path.join(dir,'world')
  env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE='f'.repeat(64)
  const folder=path.join(env.EGDESK_DEV_WIKI_ONTOLOGY_DIR,env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE)
  fs.mkdirSync(folder,{recursive:true,mode:0o700})
  const store=openOntologyStore({dbPath:path.join(folder,'ontology.sqlite')})
  t.after(()=>store.close())
  store.importGraph({schemaVersion:1,nodes:[],edges:[],snapshots:[],occurrences:[],referenceEdges:[]})
  const shared=path.join(root,'.claude/settings.json'), local=path.join(root,'.claude/settings.local.json')
  fs.mkdirSync(path.dirname(shared),{recursive:true})
  const put=(file,value)=>fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value))
  const wiki={hooks:{SessionStart:[{matcher:'startup',hooks:[
    {type:'command',command:'"/outside-name/bin/egdesk-dev-wiki" hook SessionStart'}]}]}}
  const ask=()=>capabilityContext({env,root},{phase:'question',query:'Claude 위키 훅은 등록됐나?',max:1600})
  const configured=/이 작업 폴더의 claude 설정에 위키 훅 명령이 있습니다/
  const fresh=/claude \/ workspace-settings \/ hooks \/ checkout \/ 작업 폴더 .*훅 등록 선언 (?:있음|미확인) \(가상 · 현재 기록 · 관측 · 점검/
  assert.match(ask(),/claude의 훅을 판단할 공개 근거가 이 범위에 없습니다/)
  const cases=[
    [{permissions:{allow:['Read']}},null,'unknown'],
    [{hooks:{SessionStart:[{hooks:[{type:'command',command:'echo hello'}]}]}},null,'unknown'],
    [wiki,null,'yes'],
    [null,wiki,'yes'],
    [wiki,{permissions:{}},'yes'],
    [wiki,{disableAllHooks:true},'unknown'],
    [{...wiki,disableAllHooks:true},{disableAllHooks:false},'yes'],
  ]
  let day=1
  for (const [first,second,state] of cases) {
    for (const [file,value] of [[shared,first],[local,second]]) value===null ? fs.rmSync(file,{force:true}) : put(file,value)
    const seen={...inspectHookSettings('claude',root),at:'2025-02-0'+day+++'T00:00:00.000Z'}
    assert.equal(seen.state,state)
    store.recordCapability({record:bindHostObservation(seen,root),expectedGraphHash:store.status().graphHash},{root})
    const text=ask()
    // Both sides must agree on the hash, or the plugin drops a current record.
    assert.match(text,fresh,JSON.stringify([first,second]))
    assert.equal(configured.test(text),state==='yes')
    assert.doesNotMatch(text,/원본이 바뀌었거나|outside-name|승인 있음|활성화 있음|실행 있음|수신 있음/)
  }
  // A switch that is not a boolean cannot be read either way.
  const broken=['"true"','"false"','null','0','{}'].map(value=>'{"disableAllHooks":'+value+'}')
  for (const value of ['{"hooks":','[]','{"hooks":[]}',...broken]) {
    put(local,value)
    assert.throws(()=>inspectHookSettings('claude',root),{code:'CAPABILITY_SOURCE_UNAVAILABLE'})
    assert.doesNotMatch(ask(),configured)
    assert.doesNotMatch(ask(),fresh)
  }
  fs.rmSync(local)
  put(shared,wiki)
  assert.match(ask(),configured)
  for (const [first,second] of [[{...wiki,disableAllHooks:'true'},null],[{...wiki,disableAllHooks:null},{disableAllHooks:false}],
    [{...wiki,disableAllHooks:true},{disableAllHooks:'true'}],[{...wiki,disableAllHooks:true},{disableAllHooks:null}]]) {
    put(shared,first)
    if (second) put(local,second)
    assert.throws(()=>inspectHookSettings('claude',root),{code:'CAPABILITY_SOURCE_UNAVAILABLE',httpStatus:409})
    assert.doesNotMatch(ask(),configured)
    assert.doesNotMatch(ask(),fresh)
    fs.rmSync(local,{force:true})
  }
  put(shared,wiki)
  fs.symlinkSync(shared,local)
  assert.doesNotMatch(ask(),configured)
  fs.rmSync(local)
  assert.match(ask(),/원본이 바뀌었거나/)
})

test('two otherwise valid open plans or observations prevent a comparison in either order',t=>{
  const {root,store,parts,save,direct,readCopy}=relationFixture(t)
  const goal=parts(1,'future'), observed=parts(2)
  const base=store.readGraph()
  save('shared',goal,[],'future')
  save('shared',observed)
  assert.equal(direct().snapshots.find(s=>s.status==='planned').planComparison.matched,5)
  // Compose each alternative against the original proofs, then import the
  // conflicting public revisions together in an isolated profile.
  for (const [letter,timeSlice,items] of [['c','future',goal],['d','present',observed]]) {
    const extra=planCapabilitySnapshot(base,{subject:'shared',concept:'lab',layer:'virtual',
      timeSlice,parts:items.slice(0,2)},{root})
    const graph=store.readGraph()
    for (const {collection,key,record} of extra.added) {
      if (collection==='nodes' && key==='system.lab') continue
      graph[collection].push(record)
    }
    const checked=readCopy(graph,letter)
    assert.equal(checked.snapshots.length,3)
    assert.ok(checked.snapshots.every(s=>!Object.hasOwn(s,'planComparison')))
  }
})

test('cancelling a plan removes the comparison while retaining the dated plan history',t=>{
  const {parts,save,direct}=relationFixture(t)
  const original=save('shared',parts(1,'future'),[runOn('b')],'future')
  save('shared',parts(3),[runOn('b')])
  const read=()=>direct().snapshots.find(s=>s.snapshotId===original.snapshotId)
  assert.equal(read().planComparison.relationsMatched,1)
  parts(2,'future')
  const retired=read()
  assert.equal(retired.status,'cancelled')
  assert.equal(retired.timeSlice,'past')
  assert.equal(retired.evidenceAt,measuredAt(1))
  assert.ok(!Object.hasOwn(retired,'planComparison'))
})

test('missing, hidden and forged relation copies drop only the invalid frame before callbacks or suppression',t=>{
  const {parts,save,direct,project,edit}=relationFixture(t)
  const items=parts(1)
  const keep=save('independent',items.slice(2,4),[runOn('b')])
  const frame=save('linked',items,[runOn('b')])
  const db=edit()
  const id=frame.id+'.reference.'+items.length
  const original=linkAt(frame,runOn('b'))
  const slot='$.referenceEdges['+items.length+']'
  const doc=db.prepare('UPDATE ontology_concepts SET payload_json=json_set(payload_json,?,json(?)) WHERE id=?')
  const snap=db.prepare('UPDATE ontology_snapshots SET payload_json=json_set(payload_json,?,json(?)) WHERE document_id=?')
  const row=db.prepare('UPDATE ontology_reference_edges SET source_ref=?,relation=?,target_ref=?,payload_json=? WHERE id=?')
  const write=(document,snapshot,edge)=>{
    doc.run(slot,JSON.stringify(document),frame.id)
    snap.run(slot,JSON.stringify(snapshot),frame.id)
    row.run(edge.sourceRef,edge.relation,edge.targetRef,JSON.stringify({...edge,id,declaredBy:frame.id}),id)
  }
  const excluded=()=>{
    const callbacks=[]
    const hook=project(true)
    for (const graph of [direct(ref=>callbacks.push(ref)),project(false).graph,hook.graph]) {
      assert.deepEqual(graph.snapshots.map(s=>s.snapshotId),[keep.snapshotId])
      assert.deepEqual(graph.edges,[linkAt(keep,runOn('b'))])
    }
    assert.deepEqual(callbacks.map(r=>r.snapshotId),[keep.snapshotId,keep.snapshotId])
    assert.match(hook.capability({phase:'question',query:'Codex 훅 설치',max:820}),/lab-hook.*설치 있음/)
  }
  assert.equal(direct().snapshots.length,2)
  const hidden={...original,scope:{agentProfileId:'only-one'}}
  const redirected={...original,targetRef:frame.rootRef+'.host-a'}
  for (const changed of [hidden,redirected]) for (let i=0;i<3;i++) {
    const copies=[original,original,original]
    copies[i]=changed
    write(...copies)
    excluded()
  }
  for (const forged of [
    redirected, // Same three public copies and eligible layers, wrong revision key.
    {...original,targetRef:keep.rootRef+'.host-b'},
    {...original,sourceRef:frame.rootRef},
    {...original,targetRef:original.sourceRef},
    {...original,sourceRef:original.targetRef,targetRef:original.sourceRef},
    {...original,relation:'continues_as'},
    {...original,extra:'unregistered'},
  ]) {
    write(forged,forged,forged)
    excluded()
  }
  write(original,original,original)
  assert.equal(direct().snapshots.length,2)
  db.prepare('DELETE FROM ontology_reference_edges WHERE id=?').run(id)
  excluded()
  // Even stripping the link from both remaining copies cannot turn the
  // committed composition into a legacy tree with the same identity.
  db.prepare('UPDATE ontology_concepts SET payload_json=json_remove(payload_json,?) WHERE id=?').run(slot,frame.id)
  db.prepare('UPDATE ontology_snapshots SET payload_json=json_remove(payload_json,?) WHERE document_id=?').run(slot,frame.id)
  excluded()
})

test('a matching revision cannot excuse reversed, repeated, unordered or excessive relations',t=>{
  const {parts,save,store,readCopy}=relationFixture(t)
  const items=parts(1)
  const virtual=Array.from({length:13},(_,i)=>({key:'os-'+String(i).padStart(2,'0'),evidenceId:items[1].evidenceId}))
  const wide=[items[0],items[2],...virtual]
  const tuples=virtual.flatMap(p=>['host-a','host-b'].map(target=>[p.key,'runs_on',target]))
  const valid=save('full',wide,tuples.slice(0,24).map(([sourceRole,relation,targetRole])=>({sourceRole,relation,targetRole})))
  const invalid=[
    [['host-a','runs_on','os-00']], [['os-00','implemented_by','os-01']],
    [['os-00','depends_on','host-a']], [tuples[0],tuples[0]], [tuples[1],tuples[0]], tuples.slice(0,25),
  ]
  const bases=invalid.map((_,i)=>save('synthetic-'+i,wide))
  let graph=store.readGraph()
  // Import into a second isolated profile with all three copies in agreement
  // and the digest recomputed from the forbidden tuples themselves.
  for (const [i,links] of invalid.entries()) {
    const frame=bases[i], doc=graph.nodes.find(n=>n.id===frame.id), snap=graph.snapshots.find(s=>s.id===frame.id)
    for (const [sourceRole,relation,targetRole] of links) {
      const edge=linkAt(frame,{sourceRole,relation,targetRole})
      const id=frame.id+'.reference.'+snap.referenceEdges.length
      snap.referenceEdges.push(edge)
      doc.referenceEdges.push(edge)
      graph.referenceEdges.push({...edge,id,declaredBy:frame.id})
    }
    const fields=[frame.subjectId,'system.lab','virtual','present',wide.map(p=>[p.key,null,p.evidenceId]),links]
    const key=createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0,32)
    graph=JSON.parse(JSON.stringify(graph).replaceAll(frame.rootRef.slice('system.'.length),key))
  }
  const checked=readCopy(graph,'c')
  assert.deepEqual(checked.snapshots.map(s=>s.snapshotId),[valid.snapshotId])
  assert.equal(checked.edges.length,24)
})

test('bounded hook context separates listing, trust, actual receipt and use of a title in one past reply', async t=>{
  const {env,add,hook,agy,store}=open(t)
  const record={provider:'codex',version:'0.180.0',environment:'session',kind:'observation',source:'inspection',state:'yes'}
  const run={...record,source:'runtime',timeSlice:'past',target:'wiki-hook-delivery'}
  add({...run,aspect:'receipt'})
  add({...run,aspect:'citation',at:'2024-01-01T00:00:01.000Z'})
  for (const state of ['no','yes']) add({...record,target:'codex-hook-list',aspect:'presence',state,
    timeSlice:state==='no'?'past':'present',at:state==='no'?'2024-01-02T00:00:00.000Z':'2024-02-01T00:00:00.000Z'})
  for (const aspect of ['trust','activation']) add({...record,target:'codex-wiki-hooks',aspect,at:'2024-02-02T00:00:00.000Z'})
  for(let i=1;i<14;i++) add({...record,aspect:'activation',target:'another-tool',version:'1.0.'+i,at:'2024-02-03T00:00:00.000Z'})
  const ask=(query,coverage={})=>capabilityContext({env,root:REPO_ROOT},{query,phase:'question',max:820,coverage})
  const query='코덱스 훅 자동 수신이 되나요?'
  const before=store.status().graphHash
  const mcp=mcpClient(t,{env,cwd:REPO_ROOT})
  for (const text of [ask(query),hook('UserPromptSubmit',{prompt:query}),agy('PreInvocation',{lastUserInput:query,invocationNum:0}),
    (await mcp.call('wiki_search',{query})).data.capabilityEvidence]) {
    assert.match(text,/과거 시험 세션에서 위키 근거 수신 있음.*다른 세션은 별도 확인.*가상 · 과거/)
    assert.match(text,/답변의 위키 제목 인용 있음.*정확성은 별도 확인/)
    assert.doesNotMatch(text,/antigravity \/ egdesk-dev-wiki/i)
  }
  const listing=ask('Codex 훅 목록이 과거랑 지금 다른가요?')
  assert.match(listing,/이 목록에서 보이지 않았음/)
  assert.match(listing,/이 목록에 표시됨/)
  const trust=ask('Codex 훅 승인됐나?')
  assert.match(trust,/codex-wiki-hooks.*신뢰 승인 있음/)
  assert.match(trust,/codex-wiki-hooks.*활성화 있음/)
  const activation=ask('Codex 훅 활성화')
  assert.match(activation,/codex-wiki-hooks.*활성화 있음/)
  const coverage={}
  const gemini=ask('Gemini에 훅이 없어?',coverage)
  assert.match(gemini,/gemini의 훅을 판단할 공개 근거가 이 범위에 없습니다/)
  assert.match(gemini,/별도 실행기 · .*antigravity/)
  assert.doesNotMatch(gemini,/codex/i)
  assert.ok(!coverage.hasHookProof)
  assert.ok(gemini.length<=820)
  assert.equal(store.status().graphHash,before)
})

test('a change of question adds only the hook facts this conversation has not been told', t=>{
  const {hook,store}=open(t)
  const before=store.status().graphHash
  const ask=prompt=>hook('UserPromptSubmit',{prompt})
  const evidence=/EG-Desk 온톨로지 근거/, told=/문서 · README|관측 · 등록 파일|하나씩 따로 확인/
  const first=ask('훅은?')
  for(const fact of [/문서 · README/,/관측 · 등록 파일/,/하나씩 따로 확인/]) assert.match(first,fact)
  assert.doesNotMatch(ask('훅은?'),evidence)
  const platform=ask('Gemini는 훅이 없어요? Codex 사용은 승인했어요.')
  assert.match(platform,/공식 문서/)
  assert.match(platform,/신뢰 상태/)
  assert.doesNotMatch(platform,told)
  const correction=ask('리드미는 당시 상황을 말한 것 아닌가요?')
  assert.match(correction,/README.*시점/)
  assert.doesNotMatch(correction,told)
  assert.doesNotMatch(ask('리드미는 당시 상황을 말한 것 아닌가요?'),evidence)
  // 훅을 만들라는 말과 다른 이야기에는 훅이 도는지에 대한 근거가 답을 바꾸지 않는다.
  for(const q of ['온톨로지에 구현해서 훅을 연결하자', '사용량 리셋은 언제예요?', '계정 두 개를 같이 쓰나요?', '이 파일의 README는 현재 어느 판인가요?'])
    assert.doesNotMatch(ask(q),evidence)
  const assessment=ask('훅이 정말 작동하나요? 답변에 활용했는지 따로 평가하나요?')
  assert.match(assessment,/전달.*답변/)
  assert.doesNotMatch(assessment,told)
  assert.doesNotMatch(ask('훅이 정말 작동하나요? 답변에 활용했는지 따로 평가하나요?'),evidence)
  assert.doesNotMatch(ask('훅은?'),evidence)
  // 대화가 요약돼 앞의 글이 사라지면 다시 준다.
  hook('SessionStart',{source:'compact'})
  assert.match(ask('훅은?'),/관측 · 등록 파일/)
  assert.equal(store.status().graphHash,before)
})

test('a short document follow-up is local to one question, agent, session, epoch and checkout',t=>{
  const {hook,env,agy}=open(t)
  const ask=(prompt,data={})=>hook('UserPromptSubmit',{prompt,...data})
  const brief='README는 지금 상황을 적은 거죠?'
  const evidence=/EG-Desk 온톨로지 근거/
  assert.doesNotMatch(ask(brief),evidence)
  assert.match(ask('위키 훅을 지원하나요?'),evidence)
  assert.doesNotMatch(ask(brief,{session_id:'other-session'}),evidence)
  assert.doesNotMatch(ask(brief,{agent_id:'other-worker'}),evidence)
  const other=fixtureRepo()
  assert.doesNotMatch(hookRunner(env,other.root)('UserPromptSubmit',{prompt:brief}),evidence)
  assert.doesNotMatch(ask(brief),evidence)
  ask('위키 훅을 지원하나요?')
  hook('SessionStart',{source:'compact'})
  assert.doesNotMatch(ask(brief),evidence)
  const invoke=lastUserInput=>agy('PreInvocation',{lastUserInput,invocationNum:0})
  const start=invoke('위키 훅이 있나요?')
  assert.match(start,/관측 · 등록 파일/)
  assert.match(start,/공식 문서/)
  const follow=invoke(brief)
  assert.match(follow,/README.*시점/)
  assert.doesNotMatch(follow,/관측 · 등록 파일/)
  assert.doesNotMatch(invoke('이제 README 설명을 요약하세요.'),evidence)
  invoke('위키 훅은?')
  assert.doesNotMatch(invoke('그럼 다른 컴퓨터에 회의 앱을 설치해요.'),evidence)
  assert.doesNotMatch(invoke('그럼 지금 작동해요?'),evidence)
  invoke('위키 훅은?')
  assert.match(invoke('그럼 지금 작동해요?'),/전달.*답변/)
  invoke('위키 훅은?')
  assert.match(invoke('그럼 지금 적용돼?'),/적용.*확인/)
  invoke('위키 훅은?')
  assert.match(invoke('그럼 Gemini도 지원해?'),/지목한 대상은 Gemini/)
  invoke('위키 훅은?')
  assert.match(invoke('그럼 Codex도 지원하나요?'),/지목한 대상은 Codex/)
  invoke('위키 훅은?')
  assert.doesNotMatch(invoke('그럼 Gemini도 사용량 초기화해?'),evidence)
})

test('a delegated T3 task gets hook evidence for a question about the hooks, not for naming them',t=>{
  const {env}=open(t)
  const evidence=/온톨로지 근거|온톨로지 구성/
  const named='훅이 붙이는 글에서 되풀이를 걷어 낸다. 시험은 `tests/antigravity-hooks.test.mjs`를 돌린다. 온톨로지 창의 글자는 건드리지 않는다.'
  const asked='훅이 붙이는 글을 읽는다.\nCodex 훅이 지금 승인됐는지 확인해 줘.'
  for (const extra of [{},{CLAUDE_PROJECT_DIR:REPO_ROOT}]) {
    const hook=hookRunner({...env,...extra},REPO_ROOT)
    const assign=(task,id)=>hook('UserPromptSubmit',{session_id:id+Object.keys(extra).length,
      prompt:'[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n'+task})
    assert.doesNotMatch(assign(named,'named'),evidence)
    assert.match(assign(asked,'asked'),/온톨로지 근거[^]*신뢰 상태/)
  }
})

test('topic hints expire, cannot store free text and do not count as deliveries',t=>{
  let now=Date.now()
  const wiki=openDevWikiStore({env:isolatedEnv(),now:()=>now})
  t.after(()=>wiki.close())
  const swap=key=>wiki.exchangeQuestionTopic('turns','main',key)
  const key='d'.repeat(64)
  assert.equal(swap('arbitrary text'),null)
  assert.equal(swap(key),null)
  assert.deepEqual(wiki.deliveries('turns'),[])
  assert.equal(swap(null),key)
  assert.equal(swap(null),null)
  swap(key)
  now+=601_000
  assert.equal(swap(key),null)
  now-=1_000
  assert.equal(swap(null),null)
  swap(key)
  wiki.newEpoch('turns')
  assert.equal(swap(null),null)
})

test('a new evidence revision is delivered without repeating old pages or conflating time and layer', t=>{
  const {hook,add}=open(t)
  const ask=()=>hook('UserPromptSubmit',{prompt:'개발 위키의 hooks 동작 확인'})
  assert.match(ask(),/문서와 관측 불일치/)
  add({state:'yes',at:'2024-02-01T00:00:00.000Z'})
  add({aspect:'activation',kind:'plan',source:'roadmap',timeSlice:'future',state:'yes'})
  add({aspect:'presence',layer:'physical',environment:'device',kind:'observation',source:'device'})
  const next=ask()
  assert.doesNotMatch(next,/문서와 관측 불일치/)
  assert.match(next,/과거 · 문서/)
  assert.match(next,/예정 · 계획/)
  assert.match(next,/물리 · 현재 기록 · 관측/)
  assert.match(next,/가상 · 현재 기록 · 관측/)
  assert.doesNotMatch(hook('UserPromptSubmit',{prompt:'새 카드의 색상은 어떻게 바꿔요?',session_id:'other'}),/온톨로지 근거/)
})

test('Antigravity brings hook evidence to a question alone, reading permissions again at invocation',t=>{
  const {agy,dbPath,proof}=open(t)
  const evidence=/온톨로지 근거/
  const file={toolCall:{name:'read_file',args:{Path:path.join(REPO_ROOT,'plugins/egdesk-dev-wiki/hooks/hooks.json')}}}
  const shell={toolCall:{name:'run_command',args:{CommandLine:'cat plugins/egdesk-dev-wiki/hooks/hooks.json',Cwd:REPO_ROOT}}}
  assert.doesNotMatch(agy('SessionStart'),evidence)
  for (const [n,call] of [file,shell].entries()) {
    assert.equal(agy('PreToolUse',call),'')
    assert.doesNotMatch(agy('PreInvocation',{invocationNum:n+1}),evidence)
  }
  const db=new DatabaseSync(dbPath)
  try {
    db.prepare("UPDATE ontology_occurrences SET payload_json=json_set(payload_json, '$.scope', 'private') WHERE snapshot_id=?").run(proof.snapshotId)
  } finally {db.close()}
  const reply=agy('PreInvocation',{invocationNum:0,lastUserInput:'훅은?'})
  assert.match(reply,/문서 · README/)
  assert.doesNotMatch(reply,/문서와 관측 불일치|관측 · 등록 파일/)
  assert.doesNotMatch(agy('PreInvocation',{invocationNum:1}),evidence)
  assert.equal(agy('PreInvocation',{invocationNum:2}),'')
})

test('explicit MCP lookups use the same scope and current permissions without consuming hook delivery',async t=>{
  const {env,hook,store,dbPath,proof}=open(t)
  const mcp=mcpClient(t,{env,cwd:REPO_ROOT})
  const query='Antigravity 훅은?'
  const before=store.status().graphHash
  for (const [name,args,limit] of [
    ['wiki_bootstrap',{topic:query},8000],
    ['wiki_bootstrap',{files:['plugins/egdesk-dev-wiki/hooks/hooks.json']},8000],
    ['wiki_search',{query},10000],
    ['wiki_search',{query},10000],
  ]) {
    const {data,text,isError}=await mcp.call(name,args)
    assert.equal(isError,false)
    assert.ok(text.length<=limit)
    assert.match(data.capabilityEvidence,/문서와 관측 불일치/)
    assert.match(data.capabilityEvidence,/문서 · README/)
    assert.match(data.capabilityEvidence,/관측 · 등록 파일/)
    assert.ok(!data.capabilityEvidence.includes(REPO_ROOT))
    assert.doesNotMatch(text,/capability-evidence\.|capability\.hooks/)
  }
  assert.equal((await mcp.call('wiki_search',{query:'보드에 그림 붙이기'})).data.capabilityEvidence,undefined)
  const outside=fixtureRepo()
  const files=[path.join(outside.root,'plugins/egdesk-dev-wiki/README.md')]
  assert.equal((await mcp.call('wiki_bootstrap',{files})).data.capabilityEvidence,undefined)
  assert.match(hook('UserPromptSubmit',{prompt:query}),/문서와 관측 불일치/)
  assert.equal(store.status().graphHash,before)
  const db=new DatabaseSync(dbPath)
  try {
    db.prepare("UPDATE ontology_edges SET payload_json=json_set(payload_json,'$.scope','private') WHERE source=?").run(proof.id)
  } finally {db.close()}
  const next=(await mcp.call('wiki_search',{query})).data.capabilityEvidence
  assert.match(next,/문서 · README/)
  assert.doesNotMatch(next,/문서와 관측 불일치|관측 · 등록 파일/)
  assert.equal(await mcp.close(),0)
  assert.equal(mcp.stderr,'')
})

test('ambiguous profiles and unrelated worktrees cannot supply live observations',t=>{
  const {profiles,env,name}=open(t)
  const second=path.join(profiles,'c'.repeat(64))
  fs.mkdirSync(second)
  // 앱은 온톨로지를 쓰지 않은 프로필에도 폴더와 옛 그래프 파일을 남긴다.
  fs.writeFileSync(path.join(second,'legacy-graph.json'),'{}')
  assert.equal(readCapabilityRows(env).length,2)
  fs.writeFileSync(path.join(second,'ontology.sqlite'),'')
  assert.deepEqual(readCapabilityRows(env),[])
  assert.deepEqual(readCapabilityRows({...env,EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:'missing'}),[])
  const bound={...env,EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:name}
  assert.equal(readCapabilityRows(bound).length,2)
  const other=fixtureRepo()
  assert.doesNotMatch(hookRunner(bound,other.root)('UserPromptSubmit',{prompt:'훅은?'}),/문서와 관측 불일치|관측 · 등록 파일/)
})

test('a dedicated wiki ontology uses only the explicitly pinned profile without moving the wiki or falling back',async t=>{
  const project=open(t), personal=open(t)
  const env = { ...personal.env, EGDESK_DEV_WIKI_ONTOLOGY_DIR:project.profiles, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:project.name }
  const live = /물리 · 현재 기록 · 관측 · 기기/
  project.add({aspect:'presence',kind:'observation',source:'device',environment:'device',layer:'physical',state:'yes'})
  const read=opts=>readCapabilityRows(opts)
  assert.equal(read(env).length,3)
  assert.equal(read(personal.env).length,2)
  const hook=hookRunner(env,REPO_ROOT)
  assert.match(hook('UserPromptSubmit',{prompt:'훅은?'}),live)
  const caller=mcpClient(t,{env,cwd:REPO_ROOT})
  const {data}=await caller.call('wiki_search',{query:'훅은?',cwd:REPO_ROOT})
  assert.match(data.capabilityEvidence,live)
  const alias=path.join(personal.profiles,'alias')
  fs.symlinkSync(project.profiles,alias,'dir')
  for (const extra of [{EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:undefined},{EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:'bad'},
    {EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:'a'.repeat(64)},{EGDESK_DEV_WIKI_ONTOLOGY_DIR:''},
    {EGDESK_DEV_WIKI_ONTOLOGY_DIR:'relative'},{EGDESK_DEV_WIKI_ONTOLOGY_DIR:alias},
    {EGDESK_DEV_WIKI_ONTOLOGY_DIR:alias+'/../profiles'}]) {
    assert.deepEqual(read({...env,...extra}),[])
    assert.equal(readOntology({...env,...extra}),null)
  }
  assert.equal(read(personal.env).length,2)
})

test('a command or a file brings no hook evidence, whichever checkout it runs in', t=>{
  const {env,hook,agy}=open(t)
  const other=fixtureRepo()
  const file='plugins/egdesk-dev-wiki/hooks/hooks.json', cmd='cat '+file, evidence=/온톨로지 근거|관측 · 등록 파일/
  const alias=path.join(other.root,'sibling')
  fs.symlinkSync(REPO_ROOT,alias,'dir')
  const foreign=hookRunner(env,other.root)
  for (const [n,[run,name,input]] of [
    [hook,'exec_command',{cmd,workdir:other.root}], [hook,'Bash',{command:cmd}],
    [foreign,'exec_command',{cmd,workdir:REPO_ROOT}], [foreign,'shell',{command:cmd,cwd:'sibling'}],
    [foreign,'Read',{file_path:path.join(alias,file)}],
  ].entries()) assert.doesNotMatch(run.tool(name,input,{session_id:'tool-'+n}),evidence)
  assert.equal(agy('PreToolUse',{toolCall:{name:'run_command',args:{CommandLine:cmd,Cwd:alias}},cwd:other.root}),'')
  assert.doesNotMatch(agy('PreInvocation',{invocationNum:1}),evidence)
  // 물을 때는 그 대화가 도는 작업 폴더의 것만 온다.
  assert.match(hook('UserPromptSubmit',{prompt:'훅은?'}),evidence)
  assert.doesNotMatch(foreign('UserPromptSubmit',{prompt:'훅은?',session_id:'elsewhere'}),/관측 · 등록 파일/)
})

test('a changed README loses its conflict and another publication never inherits its warning',t=>{
  const {hook,add}=open(t)
  add({source:'manual',state:'yes',at:'2024-03-01T00:00:00.000Z'})
  const text=hook('UserPromptSubmit',{prompt:'훅은?'})
  assert.match(text,/문서와 관측 불일치.*문서 · README/)
  assert.match(text,/문서 · 설명서/)
  assert.doesNotMatch(text,/문서와 관측 불일치.*문서 · 설명서/)
  add({sourceHash:'e'.repeat(64),at:'2024-04-01T00:00:00.000Z'})
  const after=hook('UserPromptSubmit',{prompt:'훅은?'})
  assert.doesNotMatch(after,/문서와 관측 불일치/)
  assert.match(after,/원본이 바뀌었거나/)
})

test('an Antigravity topic cannot cross a worktree boundary within one conversation',t=>{
  const {agy}=open(t)
  const other=fixtureRepo()
  fs.mkdirSync(path.join(other.root,'.agents'),{recursive:true})
  fs.writeFileSync(path.join(other.root,'.agents/hooks.json'),JSON.stringify({'egdesk-dev-wiki':{SessionStart:[
    {type:'command',command:'"/different/bin/egdesk-dev-wiki" hook-agy SessionStart'}]}}))
  assert.equal(agy('PreToolUse',{toolCall:{name:'read_file',args:{Path:path.join(REPO_ROOT,'plugins/egdesk-dev-wiki/hooks/hooks.json')}}}),'')
  const reply=agy('PreInvocation',{invocationNum:1,cwd:other.root,workspacePaths:[other.root]})
  assert.doesNotMatch(reply,/온톨로지 근거|작업 폴더의 antigravity 설정/)
})

test('an unchanged disabled declaration stays unknown rather than reporting a changed file',t=>{
  const {env,root}=fixtureRepo()
  const hooks=path.join(root,'plugins/egdesk-dev-wiki/hooks')
  fs.mkdirSync(hooks,{recursive:true})
  const file=path.join(hooks,'antigravity-hooks.json')
  fs.writeFileSync(file,JSON.stringify({'egdesk-dev-wiki':{enabled:false,SessionStart:[
    {type:'command',command:'"/test/bin/egdesk-dev-wiki" hook-agy SessionStart'}]}}))
  const measurement=inspectHookDeclaration('antigravity',root)
  assert.equal(measurement.state,'unknown')
  const dir=path.join(env.EGDESK_DATA_DIR,'ontology','profiles','a'.repeat(64))
  skipMeasuring(env,'a'.repeat(64))
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const dbPath=path.join(fs.realpathSync(dir),'ontology.sqlite')
  const store=openOntologyStore({dbPath})
  t.after(()=>store.close())
  const graph={schemaVersion:1,nodes:[],edges:[],snapshots:[],occurrences:[],referenceEdges:[]}
  const change=planCapabilityChange(graph,measurement,capabilityWorkspace(root))
  for (const {collection,record} of change.added) graph[collection].push(record)
  store.importGraph(graph)
  const hook=hookRunner(env,root)
  const text=hook('UserPromptSubmit',{prompt:'훅은?'})
  assert.match(text,/훅 등록 선언 미확인/)
  assert.doesNotMatch(text,/원본이 바뀌었거나|antigravity에 거는 훅이 적혀/)
  fs.rmSync(file)
  const next=hook('UserPromptSubmit',{prompt:'훅은?'})
  assert.match(next,/원본이 바뀌었거나/)
  assert.doesNotMatch(next,/훅 등록 선언 미확인/)
})

test('a local hook setting can point at a different checkout without proving a release or a running provider',()=>{
  const {env,root}=fixtureRepo()
  const dir=path.join(root,'.agents')
  fs.mkdirSync(dir,{recursive:true})
  const file=path.join(dir,'hooks.json')
  const set=enabled=>fs.writeFileSync(file,JSON.stringify({'egdesk-dev-wiki':{enabled,SessionStart:[
    {type:'command',command:'"/another-checkout/bin/egdesk-dev-wiki" hook-agy SessionStart'}]}}))
  set(true)
  const hook=hookRunner(env,root)
  const text=hook('UserPromptSubmit',{prompt:'훅은?'})
  assert.match(text,/작업 폴더의 antigravity 설정/)
  assert.doesNotMatch(text,/이 저장소의 개발 위키 플러그인|another-checkout|관측 · 등록 파일/)
  assert.match(text,/따로 확인/)
  set(false)
  assert.doesNotMatch(hook('UserPromptSubmit',{prompt:'훅은?',session_id:'check-again'}),/작업 폴더의 antigravity 설정/)
})

test('Codex distinguishes checkout settings from the main project source without inferring trust or execution',async t=>{
  const {env,root,addWorktree}=fixtureRepo()
  const linked=addWorktree('other-tree')
  const mcp=mcpClient(t,{env,cwd:linked})
  const query='Codex 위키 훅은 등록됐나?'
  const inspect=async cwd=>{
    const {data,isError}=await mcp.call('wiki_search',{cwd,query})
    assert.equal(isError,false)
    const text=data.capabilityEvidence || ''
    assert.doesNotMatch(text,/outside-name|other-tree|egdesk-dev-wiki" hook|승인 있음|활성화 있음|실행 있음/)
    return text
  }
  const put=dir=>{
    fs.mkdirSync(path.join(dir,'.codex'),{recursive:true})
    const file=path.join(dir,'.codex','hooks.json')
    fs.writeFileSync(file,JSON.stringify({hooks:{SessionStart:[{hooks:[
      {type:'command',command:'"/outside-name/bin/egdesk-dev-wiki" hook SessionStart'}]}]}}))
    return file
  }
  const local=/작업 폴더의 codex 설정/, candidate=/본 저장소의 Codex 설정에 위키 훅 명령이 있습니다/
  assert.doesNotMatch(await inspect(linked),candidate)
  const copy=put(linked)
  const copyOnly=await inspect(linked)
  assert.match(copyOnly,local)
  assert.match(copyOnly,/본 저장소의 Codex 설정에서 위키 훅 명령을 확인하지 못했습니다/)
  assert.match(copyOnly,/\/hooks/)
  assert.doesNotMatch(await inspect(root),local)
  const source=put(root)
  const both=await inspect(linked)
  assert.match(both,local)
  assert.match(both,candidate)
  assert.match(both,/따로 확인/)
  assert.doesNotMatch(await inspect(root),candidate)
  fs.unlinkSync(copy)
  assert.doesNotMatch(await inspect(linked),local)
  assert.match(await inspect(linked),candidate)
  const hook=hookRunner(env,linked)
  assert.match(hook('UserPromptSubmit',{prompt:query}),candidate)
  fs.renameSync(source,source+'.elsewhere')
  fs.symlinkSync(source+'.elsewhere',source)
  assert.doesNotMatch(await inspect(linked),candidate)
  fs.unlinkSync(source)
  fs.renameSync(source+'.elsewhere',source)
  const pointer=fs.readFileSync(path.join(linked,'.git'),'utf8').slice('gitdir: '.length).trim()
  const adminDir=path.dirname(pointer)
  fs.symlinkSync(root,path.join(adminDir,'jump'),'dir')
  fs.writeFileSync(path.join(linked,'.git'),'gitdir: '+adminDir+'/jump/../'+path.basename(pointer)+'\n')
  assert.doesNotMatch(await inspect(linked),candidate)
  fs.writeFileSync(path.join(linked,'.git'),'gitdir: '+pointer+'\n')
  assert.match(await inspect(linked),candidate)
  fs.writeFileSync(path.join(pointer,'gitdir'),path.join(root,'.git')+'\n')
  assert.doesNotMatch(await inspect(linked),candidate)
})

test('a past README and a future plan cannot establish a present provider capability',t=>{
  const {hook,add,store,doc}=open(t)
  store.revertChange(doc.changeId)
  add({timeSlice:'past'})
  add({kind:'plan',timeSlice:'future',source:'roadmap',aspect:'support',target:'platform'})
  const text=hook('UserPromptSubmit',{prompt:'Antigravity 훅을 지원하나?'})
  assert.match(text,/과거 · 문서/)
  assert.match(text,/예정 · 계획/)
  assert.doesNotMatch(text,/문서와 관측 불일치|지원 있음/)
})

test('a standalone hook plan dates the evidence and never reads as observed execution',t=>{
  const {env,root,dir}=fixtureRepo()
  const profile='d'.repeat(64)
  const home=path.join(dir,'world')
  const folder=path.join(home,profile)
  fs.mkdirSync(folder,{recursive:true,mode:0o700})
  env.EGDESK_DEV_WIKI_ONTOLOGY_DIR=home
  env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE=profile
  const store=openOntologyStore({dbPath:path.join(folder,'ontology.sqlite')})
  t.after(()=>store.close())
  store.importGraph({schemaVersion:1,nodes:[],edges:[],snapshots:[],occurrences:[],referenceEdges:[]})
  store.recordCapability({record:{...base,provider:'codex',target:'wiki-runtime',version:'1.2.3',environment:'session',
    aspect:'execution',kind:'plan',source:'roadmap',timeSlice:'future',state:'yes'},expectedGraphHash:store.status().graphHash},{root})
  for (const phase of ['question','search']) {
    const output=capabilityContext({env,root},{phase,query:'Codex 위키 훅 계획은?',max:180})
    assert.ok(output.length<=180)
    assert.match(output,/wiki-runtime.*실행 계획 있음.*예정 · 계획.*근거 기록 시각 2024-01-01/)
    assert.doesNotMatch(output,/실행 있음|현재 기록|실행 예정일|[a-f0-9]{32}/)
  }
})
