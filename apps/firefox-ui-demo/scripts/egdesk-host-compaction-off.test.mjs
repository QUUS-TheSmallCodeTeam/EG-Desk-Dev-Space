// Snapshot both implementations by immutable object id: never resolve a movable ref as a comparator.
// A later merge can rerun with EGDESK_COMPACT_TEST_COMMIT=<exact sha of the tree under test>.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const base = process.env.EGDESK_COMPACT_TEST_BASE ?? 'f5e496cd', lane = process.env.EGDESK_COMPACT_TEST_COMMIT ?? '22eb99c6d11bac88577de713984605f8068971f2'
const app = 'apps/firefox-ui-demo', helper = `${app}/helper`, cwd = fileURLToPath(new URL('../../..', import.meta.url))
const git = args => execGitSyncCached(args, { cwd, maxBuffer: 64*1024*1024 })
const scenario = `
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { buildCodexAppServerLaunch } from './egdesk-native-capabilities.mjs'
import { createDream } from './egdesk-membrain-dream.mjs'
const wire=[], events=[], legacy=[], audits=[], prompts=[]; let turns=0
const chat = new CodexChatRuntime({ now:()=>123456789, respond(){}, emit:e=>events.push(e), emitLegacy:e=>legacy.push(e),
  request:async(method,params)=>{wire.push([method,params]); if(method==='thread/start')return {thread:{id:'thread'}};
  if(method==='turn/start')return {turn:{id:'turn'+ ++turns,status:'inProgress'}}; throw Error(method)} })
chat.streamId='fixed'; chat.setConnection(true)
const store={ readGraph:()=>({nodes:[],snapshots:[],edges:[],membrainLog:[]}), dreamAudit:(...args)=>audits.push(args) }
chat.dream=createDream({store:()=>store,engine:async(run,prompt)=>{ prompts.push(prompt);return '{"operations":[]}'}})
const send=(id,cid)=>chat.send({message:'keep '+id,clientThreadId:'room',requestId:id,...(cid?{conversationId:cid}:{})})
const note=(method,p)=>chat.handleNotification({method,params:{threadId:'thread',...p}},'codex')
const r=await send('first'); await note('thread/tokenUsage/updated',{turnId:r.runId,tokenUsage:{modelContextWindow:258400,total:{totalTokens:999999},last:{totalTokens:180000}}})
await note('turn/completed',{turn:{id:r.runId,status:'completed',items:[]}}); await chat.dream.flush('thread');
await note('item/completed',{turnId:r.runId,item:{type:'contextCompaction',id:'native'}})
const next=await send('second','thread'); await note('turn/completed',{turn:{id:next.runId,status:'completed',items:[]}}); await chat.dream.flush('thread');
process.stdout.write(JSON.stringify({launch:buildCodexAppServerLaunch({listen:'stdio://'}),wire,events,legacy,audits,prompts}))`
function build(dir, sha, probe = scenario) {
  // Archive unchanged dependencies. git show supplies the actual implementation being exercised.
  execFileSync('tar',['-x','-C',dir],{input:git(['archive',sha,helper,app+'/overlay/resources'])})
  for (const file of ['codex-chat-runtime.mjs','egdesk-native-capabilities.mjs','egdesk-membrain-dream.mjs']) {
    const blob=git(['show',`${sha}:${helper}/${file}`]); writeFileSync(path.join(dir,helper,file),blob)
  }
  const entry=path.join(dir,helper,'probe.mjs'); writeFileSync(entry,probe); return entry
}
test('flag off produces byte-identical launch, RPCs, public events and DREAM work at two immutable commits',t=>{
  assert.match(base,/^[a-f0-9]{8,40}$/); assert.match(lane,/^[a-f0-9]{8,40}$/); assert.notEqual(lane,base)
  const root=mkdtempSync(path.join(tmpdir(),'compact-off-'))
  try {
    const entries=[base,lane].map(sha=>{const d=path.join(root,sha); mkdirSync(d);return build(d,sha)})
    const env={...process.env}; for(const k of Object.keys(env)) if(k.startsWith('EGDESK_'))delete env[k]
    env.EGDESK_COMPACT_BY_EGDESK_AT_TOKENS='1' // even a triggering threshold stays inert without opt-in
    for(const flag of [undefined,'off']) {
      if(flag)env.EGDESK_COMPACT_BY_EGDESK=flag
      const [a,b]=entries.map(entry=>execFileSync(process.execPath,[entry],{env}))
      assert.equal(b.toString(),a.toString()); const out=JSON.parse(b)
      assert.equal(out.wire.filter(([m])=>m==='turn/start').length,2); assert.equal(out.prompts.length,2); assert.ok(out.events.length>0)
    }
  } catch (error) {
    if (error.code === 'EGUARD') return t.skip('Required subprocess prohibited by the process-free gate')
    throw error
  } finally {rmSync(root,{recursive:true,force:true})}
})

// DREAM remains ON in both objects: the ASK_NEXT switch alone must not alter any foreground or writer byte.
test('ASK_NEXT unset/off: RPC context, public events, DREAM prompts and stored question match 5b0541dd', t => {
  const candidate=process.env.EGDESK_ASK_NEXT_TEST_COMMIT || '4fbc966f4d394d07eb50d5919ef559ffcc358425'
  assert.match(candidate,/^[a-f0-9]{8,40}$/); assert.notEqual(candidate,'5b0541dd')
  const root=mkdtempSync(path.join(tmpdir(),'ask-next-off-'))
  const code=scenario.replace('const store={', 'const writes=[]; const store={ applyDream(args){writes.push(args);return {changeId:"stored"}},')
    .replace("return '{\"operations\":[]}'", 'return JSON.stringify({operations:[{kind:"question",about:"bench",reason:"which bench?",evidence:[{turnId:run.runId,quote:"keep"}]}]})')
    .replace('wire,events,legacy,audits,prompts}', 'wire,events,legacy,audits,prompts,writes}')
  try {
    const entries=['5b0541dd',candidate].map(sha=>{const dir=path.join(root,sha);mkdirSync(dir);return build(dir,sha,code)})
    const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('EGDESK_'))delete env[k];env.EGDESK_MEMBRAIN_DREAM='on'
    for(const flag of [undefined,'off']){if(flag)env.EGDESK_MEMBRAIN_DREAM_ASK_NEXT=flag;const [a,b]=entries.map(file=>execFileSync(process.execPath,[file],{env}));assert.deepEqual(b,a);const out=JSON.parse(b);assert.equal(out.writes.length,2);assert.equal(out.writes[0].op.kind,'question');assert.equal(out.wire.filter(([m])=>m==='turn/start').length,2)}
  } catch (error) {
    if (error.code === 'EGUARD') return t.skip('Required subprocess prohibited by the process-free gate')
    throw error
  } finally {rmSync(root,{recursive:true,force:true})}
})
