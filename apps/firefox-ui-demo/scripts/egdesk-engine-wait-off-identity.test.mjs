import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url'
import { scenario } from '../helper/egdesk-engine-wait-fixture.mjs'

const BASE = 'ba0d779a', LANE = '7c5eef23a02ae067bc8e250759310d0027a9d956'
const app = new URL('../', import.meta.url), dir = fileURLToPath(app)
const get = (sha, rel) => execGitSyncCached(['show', `${sha}:apps/firefox-ui-demo/${rel}`], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 })
function canReadGitObjects(t) {
  try { get(BASE, 'helper/codex-chat-runtime.mjs'); return true } catch (error) {
    if (error.code !== 'EGUARD') throw error
    t.skip('Git subprocess prohibited by the process-free gate'); return false
  }
}
// Both versions come from immutable git objects, not from the checked out comparison branch.
// Resolve unchanged dependencies relative to their original source directory, not a data URL.
async function load(sha, rel) {
  const src = get(sha, rel).replace(/from (['"])(\.[^'"]+)\1/g, (_,q,dep) => `from '${new URL(dep,new URL(rel, app)).href}'`)
  return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))
}
async function transcript(t, sha) {
  const { CodexChatRuntime } = await load(sha, 'helper/codex-chat-runtime.mjs')
  const Chat = await load(sha, 'overlay/resources/EGDeskChatState.sys.mjs')
  const w = await scenario(t, CodexChatRuntime); w.advance(59999); w.advance(1)
  await w.notify('error', { willRetry:true, error:{message:'429 Too Many Requests. Try again in 478s'} }); w.advance(1982000)
  const mid = w.chat.snapshot('c1'), state = Chat.createChatProtocolState(); const live = w.events.map(e => JSON.stringify(Chat.reduceChatEvent(state,e)))
  await w.notify('item/started',{item:{type:'agentMessage',phase:'final_answer',id:'a',text:'ok'}})
  await w.notify('turn/completed',{turn:{id:'t1',status:'completed',items:[{type:'agentMessage',phase:'final_answer',id:'a',text:'ok'}]}})
  const end = w.chat.snapshot('c1'); Chat.mergeChatSnapshot(state,end,'ui')
  // Each temp folder is unique; the fake clock, stream, requests and native IDs are already deterministic.
  return JSON.stringify({calls:w.calls,events:w.events,mid,end,live,state}).replaceAll(w.cwd,'<fixture>')
}
test('default off: byte-identical runtime events, RPC sequence, snapshots and reduced chat transcript at both pinned commits',async t=>{
  if (!canReadGitObjects(t)) return
  const base=await transcript(t,BASE), lane=await transcript(t,LANE); assert.equal(lane,base)
})
test('default off: the surface outside the gated section and guarded hooks is byte identical, including the original stop action',t=>{
  if (!canReadGitObjects(t)) return
  const rel='overlay/JS/eg-desk-surface.uc.js', base=get(BASE,rel), lane=get(LANE,rel)
  const stripped=lane.replace(/^  \/\/ EGD-DESIGN-V9-ENGINEWAIT-JS-BEGIN\n[\s\S]*?^  \/\/ EGD-DESIGN-V9-ENGINEWAIT-JS-END\n/m,'').replace(/^.*typeof (?:appendEngineWait|bridgeEngineWaitField) === 'function'.*\n/gm,'')
  assert.equal(stripped===base,true); assert.match(lane,/data: \{ testid: 'chat-stop'/)
})
