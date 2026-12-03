import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createDream, DREAM_COMPACTION_WAIT_MS } from './egdesk-membrain-dream.mjs'
import { createHostCompaction, committedLabels, COMPACT_WAIT_MS, COMPACT_MEMORY_KEY, HOST_COMPACT_TOKENS, NATIVE_COMPACT_TOKENS } from './egdesk-host-compaction.mjs'
import { buildCodexAppServerLaunch } from './egdesk-native-capabilities.mjs'
const tick = () => new Promise(r => setImmediate(r))
function deferred() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
function world(t, opts = {}) {
  t.mock.method(console, 'warn', () => {})
  const old = process.env.EGDESK_COMPACT_BY_EGDESK; process.env.EGDESK_COMPACT_BY_EGDESK = 'on'
  t.after(() => { if (old === undefined) delete process.env.EGDESK_COMPACT_BY_EGDESK; else process.env.EGDESK_COMPACT_BY_EGDESK = old })
  let c = 0, u = 0, i = 0
  const calls = [], events = [], started = deferred()
  const chat = new CodexChatRuntime({ emit: e => events.push(e), respond() {}, request: async (m,p) => {
    calls.push([m, p]); if (m === 'thread/start') return { thread: { id: 'c'+ ++c } }
    if (m === 'turn/start') return { turn: { id: 'u'+ ++u, status: 'inProgress' } }
    if (m === 'thread/compact/start') { started.resolve(); return {} }
    throw new Error(m)
  } })
  chat.setConnection(true)
  if (opts.host) chat.hostCompaction = createHostCompaction(opts.host)
  const msg = (method, params) => chat.handleNotification({ method, params }, 'codex')
  const send = (cid, room = 'room', message = '맥북 회사 서버 RAM은 32GB') => chat.send({ requestId: 'q'+ ++i, clientThreadId: room, message, ...(cid ? { conversationId: cid } : {}) })
  const usage = (r, last, window = 258400) => msg('thread/tokenUsage/updated', { threadId: r.conversationId, turnId: r.runId, tokenUsage: { modelContextWindow: window, last:{totalTokens:last}, total:{totalTokens:10000000} } })
  const end = (cid, tid) => msg('turn/completed', { threadId: cid, turn:{ id: tid, status:'completed', items:[] } })
  const item = (cid, method, id = 'cmp', tid = 'maint') => msg('item/'+method, { threadId:cid, turnId:tid, item:{id,type:'contextCompaction'} })
  const starts = () => calls.filter(([m]) => m === 'turn/start').map(([,p])=>p)
  return { chat, calls, starts, send, usage, end, msg, item, started, events }
}
function dream(t, w, opts={}) {
  const db = openOntologyStore({ dbPath: ':memory:' }); db.importGraph(JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))))
  t.after(() => db.close())
  const writer = deferred(), barrier = deferred()
  const d = createDream({ ...opts, store:()=>db, engine: async (run) => {
    await writer.promise
    return JSON.stringify({ operations: [{kind:'fact', subjectId:'company-server', snapshotId:'company-server@present', timeSlice:'present', occurrenceId:'present.server.computer.macbook.ram', attribute:'capacity', value:'32GB', evidence:[{mood:'statement',turnId:run.runId, quote:'32GB'}]}] })
  }, onCommitted: (cid, profile, graph, id) => w.chat.hostCompaction.record(cid, profile, committedLabels(graph, id, cid, profile)) })
  w.chat.dream = {...d, beforeCompact:cid=>{ barrier.resolve(); return d.beforeCompact(cid) }}
  return { db, writer, barrier, d }
}
test('host threshold waits for the actual pending dream commit, filters maintenance events, restores only id + label once', {timeout:5000}, async t => {
  const w = world(t), d = dream(t,w), first = await w.send(), cid = first.conversationId
  await w.usage(first, HOST_COMPACT_TOKENS); await w.end(cid, first.runId); assert.ok(d.d.pending(cid))
  const next = w.send(cid); await d.barrier.promise; await tick()
  assert.equal(w.calls.some(([m])=>m==='thread/compact/start'), false)
  // A different room can continue while this one is waiting.
  const other = await w.send(null,'other'); assert.equal(other.conversationId, 'c2')
  d.writer.resolve(); await w.started.promise; assert.deepEqual(w.calls.at(-1), ['thread/compact/start',{threadId:cid}]); assert.equal(w.starts().length,2)
  await w.msg('turn/started',{threadId:cid,turn:{id:'maint',status:'inProgress'}}); await w.item(cid,'started'); await w.item(cid,'completed','wrong'); await tick(); assert.equal(w.starts().length,2)
  await w.item(cid,'completed'); await tick(); assert.equal(w.starts().length,2); await w.end(cid,'maint'); const r = await next
  const change = d.db.changeLog().find(x=>x.kind==='dream_fact'); assert.ok(change)
  const row = change.added.find(x=>x.collection==='nodes').record
  assert.ok(JSON.parse(w.starts().at(-1).additionalContext[COMPACT_MEMORY_KEY].value).some(e=>e.id===row.id && e.label===row.label)); assert.ok(JSON.parse(w.starts().at(-1).additionalContext[COMPACT_MEMORY_KEY].value).every(e=>Object.keys(e).join(',')==='id,label'))
  assert.ok(!w.events.some(e=>e.runId==='maint')); await w.end(cid,r.runId); await d.d.flush(cid); await w.send(cid)
  assert.equal(w.starts().at(-1).additionalContext?.[COMPACT_MEMORY_KEY], undefined)
})
test('ordinary turn does not wait, even with a pending dream and high lifetime total', {timeout:5000}, async t=>{
  const w=world(t), d=dream(t,w), r=await w.send(), cid=r.conversationId
  await w.usage(r,HOST_COMPACT_TOKENS-1); await w.end(cid,r.runId); const next=await w.send(cid)
  assert.ok(next.runId); assert.ok(d.d.pending(cid)); assert.ok(!w.calls.some(([m])=>m==='thread/compact/start')); d.writer.resolve(); await d.d.flush(cid)
})
test('both deadlines are bounded; timeout logs, does not cancel dream or invent a completed compaction', {timeout:5000}, async t=>{
  const logs=[], fire=deferred(), wake=deferred()
  const w=world(t,{host:{log:s=>logs.push(s),setTimer:(cb,ms)=>{assert.equal(ms,COMPACT_WAIT_MS); fire.resolve(cb);return 1},clearTimer(){}}})
  const d=dream(t,w,{setTimer:(cb,ms)=>{assert.equal(ms,DREAM_COMPACTION_WAIT_MS);wake.resolve(cb);return 1},clearTimer(){}}), r=await w.send(), cid=r.conversationId
  await w.usage(r,700,1000); await w.end(cid,r.runId); const next=w.send(cid); (await wake.promise)(); await w.started.promise
  await w.item(cid,'started'); (await fire.promise)(); await next; assert.deepEqual(logs,['threshold_tokens=min(120000,70%_of_reported_window)','compaction_timeout']); assert.equal(w.starts().at(-1).additionalContext?.[COMPACT_MEMORY_KEY],undefined)
  assert.ok(d.db.changeLog().some(e=>e.kind==='dream_timeout')); assert.ok(d.d.pending(cid)); d.writer.resolve(); await d.d.flush(cid)
  // A genuinely late completion, unlike a timeout, arms restoration for the next eligible dispatch.
  await w.item(cid,'completed'); await w.end(cid,'maint'); assert.ok(w.chat.hostCompaction.context(cid,null)); assert.equal(w.chat.hostCompaction.context(cid,'other-agent'),null)
})
test('launcher raises only exact opt-in; host uses lower limit',()=>{
  const args=v=>buildCodexAppServerLaunch({env:{EGDESK_COMPACT_BY_EGDESK:v},listen:'stdio://'}).args
  for(const v of [undefined,'off','1','ON']) assert.deepEqual(args(v),['app-server','--listen','stdio://'])
  assert.deepEqual(args('on'),['app-server','-c','model_auto_compact_token_limit='+NATIVE_COMPACT_TOKENS,'--listen','stdio://']); assert.ok(HOST_COMPACT_TOKENS<NATIVE_COMPACT_TOKENS)
})
test('real-engine scenario opt-in raises the scenario child argv only', async()=>{
  const {appServerArgs,BRIDGE_COMPOSITION} = await import('./egdesk-real-engine-check.mjs')
  const options={appServerConfig:[]}, setting='model_auto_compact_token_limit='+NATIVE_COMPACT_TOKENS
  assert.ok(BRIDGE_COMPOSITION.flags.includes('EGDESK_COMPACT_BY_EGDESK'))
  assert.ok(appServerArgs(options,undefined,{EGDESK_COMPACT_BY_EGDESK:'on'}).includes(setting)); assert.ok(!appServerArgs(options).includes(setting))
})
test('wrong thread/turn never releases the barrier; long Korean labels remain intact in per-thread chunks', async()=>{
  const c=createHostCompaction(), started=deferred(), cid='my-thread', other='foreign-thread'
  const labels=Array.from({length:70},(_,i)=>({id:'committed-'+i,label:'기억한 대상 '.repeat(9)+i}))
  c.record(cid,null,labels); c.record(other,null,[{id:'private-foreign-id',label:'다른 방'}]); c.record(cid,'other-profile',[{id:'private-profile-id',label:'다른 에이전트'}])
  const wait=c.prepare(cid,{start:()=>{started.resolve();return {}},check(){}}); await started.promise
  const notify=(method,c,tid,item)=>c1({method,params:{threadId:c,turnId:tid,...(item?{item:{type:'contextCompaction',id:item}}:{turn:{id:tid,status:'completed'}})}})
  const c1=m=>c.observe(m); notify('item/started',cid,'mt','item1'); notify('item/completed',other,'mt','item1'); notify('turn/completed',cid,'other',''); assert.equal(c.ticket(cid),undefined)
  notify('item/completed',cid,'mt','item1'); notify('turn/completed',cid,'mt',''); await wait
  const ctx=Object.values(c.context(cid,null)); assert.ok(ctx.length>1 && ctx.every(e=>Buffer.byteLength(e.value)<=1900)); assert.deepEqual(ctx.flatMap(e=>JSON.parse(e.value)),labels)
  const ticket=c.ticket(cid); c.delivered(cid,{}); assert.equal(c.ticket(cid),ticket); c.delivered(cid,ticket); assert.equal(c.context(cid,null),null)
})
test('threshold override is read once only when opted in; invalid inputs retain the dynamic default', t => {
  const logs = []; t.mock.method(console, 'warn', (...args) => logs.push(args.join(' ')))
  const observe = (host, n, window) => {
    host.observe({ method: 'thread/tokenUsage/updated', params: { threadId: 'c', tokenUsage: { last: {totalTokens: n}, modelContextWindow: window } } })
    return host.due('c')
  }
  for (const [value, threshold, window, valid] of [
    ['17',17,1000,true], ['1',1,1000,true], [String(NATIVE_COMPACT_TOKENS),NATIVE_COMPACT_TOKENS,1000,true],
    ...[undefined,'','0','-1','1.2','1e3','0x10',' 1','no',String(NATIVE_COMPACT_TOKENS+1),'9'.repeat(1000)].map(v=>[v,700,1000,false]),
    [undefined,HOST_COMPACT_TOKENS,null,false],
  ]) {
    let reads=0; logs.length=0
    const compactEnv={ get EGDESK_COMPACT_BY_EGDESK_AT_TOKENS() { reads++; return value } }
    const runtime = enabled => new CodexChatRuntime({ request(){}, respond(){}, compactByEgdesk: enabled, compactEnv })
    assert.equal(runtime(false).hostCompaction, undefined); assert.equal(reads,0); assert.equal(logs.length,0)
    const host=runtime(true).hostCompaction
    assert.equal(observe(host,threshold-1,window),false); assert.equal(observe(host,threshold,window),true)
    assert.equal(reads,1); assert.deepEqual(logs,['[egdesk-compact] threshold_tokens='+(valid ? threshold : 'min(120000,70%_of_reported_window)')])
  }
})
