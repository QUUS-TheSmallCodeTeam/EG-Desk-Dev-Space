import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import { scenario } from '../helper/egdesk-engine-wait-fixture.mjs'
const js = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url),'utf8')
const section = js.slice(js.indexOf('  // EGD-DESIGN-V9-ENGINEWAIT-JS-BEGIN'), js.indexOf('  // EGD-DESIGN-V9-ENGINEWAIT-JS-END'))
const env = vm.runInNewContext(`${section}\n({ draw: appendEngineWait, bridge: bridgeEngineWaitField })`, { ChatState, designVirtualWatch: { isOn: () => look }, el: (tag,attrs,text) => ({tag,attrs,text}) })
let look = true
const draw = (run, flag = true) => { const nodes = []; env.bridge({ capabilities: { engineWaitStatus: flag } }); env.draw({ appendChild: n => nodes.push(n) }, run); return nodes }
test('actual bridge events through chat reducer and renderer: one quiet status, known retry only, no stop clone; clears on first answer text', async t => {
  const w = await scenario(t, undefined, { engineWaitStatus: true }), state = ChatState.createChatProtocolState(); let i=0, run
  const drain = () => { for (;i<w.events.length;i++) run = ChatState.reduceChatEvent(state,w.events[i]) || run; return run }
  assert.deepEqual(draw(drain()), []); w.advance(60000); let nodes = draw(drain()); assert.equal(nodes.length,1); assert.equal(nodes[0].attrs.role,'status'); assert.equal(nodes[0].attrs.data.runId,'t1'); assert.equal(nodes[0].text,'엔진 응답을 기다리고 있습니다.'); assert.equal(nodes[0].tag,'p')
  await w.notify('error',{ error:{message:'Selected model is at capacity. Try again in 337s'} }); const retryEvent=w.events.at(-1); nodes=draw(drain()); assert.equal(nodes[0].text,'선택한 모델이 혼잡해 응답을 기다리고 있습니다. 엔진이 알린 재시도 대기 시간: 337초'); const old=w.chat.snapshot('c1')
  const reconnect=ChatState.createChatProtocolState(); assert.equal(draw(ChatState.mergeChatSnapshot(reconnect,old,'ui')[0])[0].text,nodes[0].text)
  assert.deepEqual(draw(run,false),[]); look=false; assert.deepEqual(draw(run),[]); look=true
  await w.notify('error',{ error:{message:'Too Many Requests'} }); assert.equal(draw(drain())[0].text,'요청이 많아 엔진 응답을 기다리고 있습니다.')
  await w.notify('item/started', { item: { id:'a',type:'agentMessage',phase:'final_answer',text:'answer' } }); assert.deepEqual(draw(drain()),[]); assert.equal(ChatState.reduceChatEvent(state,retryEvent),null); assert.deepEqual(draw(ChatState.mergeChatSnapshot(state,old,'ui')[0]),[])
})
test('hooks for both current and other Board runs; pinned first line intact; only existing look accessor used', () => {
  assert.match(js,/workingAskProps\(rowObj, runObj\),\n +\}\);[\s\S]{0,600}targetEl\.appendChild\(node\);\n +if \(typeof appendEngineWait === 'function'\) appendEngineWait\(targetEl, runObj\)/)
  assert.match(js,/appendWorkingRow\(targetEl, working, workingRun\);/); assert.match(js,/appendWorkingRow\(targetEl, row, runsByKey\.get\(rk\)\);/); assert.match(js,/const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/); assert.match(section,/designVirtualWatch\?\.isOn\?\.\(\)/); assert.doesNotMatch(section,/egd-design-virtual|setInterval|setTimeout|onclick/)
})
