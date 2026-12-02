import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {entriesOf,paced,parseArgs,bridge,sentence,summary,compare} from './membrain-world-sim.mjs';
const args=['--binding','fixture','--conversation','room 1'];
const o=parseArgs(args), entry={id:'A1',category:'A',text:'서버가 있어.',expect:'서버 존재'};
const wait=async()=>{};
function fixture(outputs) {
  const calls=[];
  const call=bridge({version:1,profileId:'profile',token:'fixture'},async(url,opts)=>{
    calls.push({path:url.replace('http://127.0.0.1:39228',''),...opts,body:opts.body && JSON.parse(opts.body)});
    if (!outputs.length) throw Error('unexpected request');
    return Response.json(outputs.shift());
  });
  return {calls,call};
}
test('defaults, filtering, runs and offline compare',()=>{
  assert.equal(o.runs,1); assert.equal(o.conversation,'room 1');
  assert.deepEqual(parseArgs([...args,'--real','--only','A1,D1','--runs','2']).only,['A1','D1']);
  assert.throws(()=>parseArgs([...args,'--runs','0'])); assert.throws(()=>parseArgs(['--binding','x']));
  assert.deepEqual(parseArgs(['--compare','a,b']).compare,['a','b']);
});
test('propose, poll until done, then resolve receipt target and name; unique turn ids',async()=>{
  const f=fixture([{status:'proposal',kind:'fact',auto:true,jobId:'job/id',receiptText:'대기'},{status:'running'},{status:'done',changeId:'c',receiptText:'기록'},
    {receipts:[{changeId:'c',target:{snapshotId:'s'}}]},{snapshots:[{snapshotId:'s',subjectId:'k'}],nodes:[{id:'k',label:'서버'}]}, {status:'none'}]);
  const r=await sentence(entry,o,f.call,wait), n=await sentence(entry,o,f.call,wait);
  assert.deepEqual(f.calls.map(x=>x.path),['/ontology/transitions/propose','/ontology/transitions/jobs/job%2Fid','/ontology/transitions/jobs/job%2Fid','/ontology/transitions/receipts?conversationId=room%201','/ontology/graph','/ontology/transitions/propose']);
  assert.deepEqual(f.calls.map(x=>x.method),['POST','GET','GET','GET','GET','POST']);
  assert.deepEqual(f.calls[0].body,{message:entry.text,turn:{conversationId:o.conversation,runId:r.runId,answerId:r.answerId}});
  for(const c of f.calls) {assert.equal(c.headers['X-EGDesk-Ontology-Profile'],'profile');assert.equal(c.headers['X-EGDesk-Ontology-Token'],'fixture');}
  assert.notEqual(n.runId,r.runId); assert.notEqual(n.answerId,r.answerId);
  assert.deepEqual([r.outcome,r.kind,r.status,r.targetId,r.targetName,r.receiptText],['recorded','fact','done','k','서버','기록']);
});
test('real: await answer for matching accepted run before proposing, no ontology token on chat',async()=>{
  const ids={conversationId:o.conversation,runId:'r',answerId:'a'};
  const f=fixture([{runs:[{conversationId:o.conversation,clientThreadId:'local'}]}, {accepted:true,...ids}, {runs:[{...ids,status:'running'}]}, {runs:[{...ids,status:'completed'}]}, {status:'uncertain',receipt:{statement:{value:'plan'}}}]);
  const r=await sentence(entry,{...o,real:true},f.call,wait);
  assert.deepEqual(f.calls.map(c=>c.path.split('?')[0]),['/chat/state','/chat/send','/chat/state','/chat/state','/ontology/transitions/propose']);
  assert.equal(f.calls[1].body.clientThreadId,'local'); assert.equal(f.calls[1].body.engineId,'codex'); assert.equal(f.calls[1].body.message,entry.text); assert.ok(f.calls[1].body.requestId);
  assert.equal(f.calls[1].headers['X-EGDesk-Ontology-Token'],undefined); assert.deepEqual(f.calls.at(-1).body.turn,ids);
  assert.equal(r.statement,'plan'); assert.equal(r.outcome,'uncertain');
});
test('failed auto job preserves decision plus job reason, not counted as recorded',async()=>{
  const f=fixture([{status:'proposal',auto:true,jobId:'j',receipt:{statement:{value:'plan'}}},{status:'failed',kind:'create',reason:'engine_draft_rejected',reasonDetail:'components_empty'}]);
  const r=await sentence(entry,o,f.call,wait);
  assert.deepEqual([r.proposeStatus,r.status,r.reason,r.reasonDetail,r.statement],['proposal','failed','engine_draft_rejected','components_empty','plan']);
  const n={...r,outcome:'none',status:'none'};
  assert.deepEqual(summary([r,n]),[{category:'A',recorded:0,uncertain:0,none:1,failed:1}]);
  const group=(name,rows)=>({name,rows});
  for(const [rows,match] of [[[r],'같음'],[[n],'다름'],[[],'누락']]) assert.equal(compare([group('1',[r]),group('2',rows)])[0].match,match);
});
test('reviewed fictional corpus: 30 unique prompts, 5 per category, no identifying names or em dash',async()=>{
  const corpus=JSON.parse(await readFile(new URL('./membrain-world-corpus.json',import.meta.url),'utf8'));
  assert.deepEqual(corpus.map(x=>x.id),[...'ABCDEF'].flatMap(c=>[1,2,3,4,5].map(i=>c+i)));
  assert.equal(new Set(corpus.map(x=>x.text)).size,30);
  for(const r of corpus) {assert.equal(r.category,r.id[0]);assert.ok(r.expect.trim());assert.doesNotMatch(JSON.stringify(r),/[\u2014@]|https?:\/\//);}
  // Pin the reviewed text and notes: name detection cannot verify that arbitrary future names are fictional.
  assert.equal(createHash('sha256').update(JSON.stringify(corpus)).digest('hex'),'6b939488ea8fc656102a4b15fec73255836147eaef17676d0eb5dedda2cd08e3');
});

test('alternate corpus and pacing between turns including run boundaries',async()=>{
  const alt=parseArgs([...args,'--corpus','alternate.json','--delay-ms','17']);
  assert.equal(alt.corpus,'alternate.json'); assert.equal(o.delayMs,0);
  assert.throws(()=>parseArgs([...args,'--delay-ms','-1']));
  const items=[entry,{...entry,id:'B1'}]; assert.equal(entriesOf(items),items);
  const events=[]; for await (const {run,entry:r} of paced(entriesOf({entries:items,uiSubset:['A1']}),2,alt.delayMs,async n=>events.push(n))) events.push(run+r.id);
  assert.deepEqual(events,['1A1',17,'1B1',17,'2A1',17,'2B1']);
});
