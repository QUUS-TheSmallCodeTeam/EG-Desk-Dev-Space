import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createEgdeskClaudeMcp } from './egdesk-claude-mcp.mjs'
import { createOntologyTurnRead } from './egdesk-ontology-turn-read.mjs'
import { DECISION_CONTEXT_KEY, candidatesFromOntologyGraph, contextDeliveryKey } from './egdesk-context-setup.mjs'
const tool = 'egdesk_read_turn_ontology', ref = 'ontology:one'
async function fixture() {
  let active = true, on = true, reads = 0
  const graph = { nodes: [{ id: 'one', body: 'one fact', scope: { agentProfileId: 'A' } }], edges: [] }
  const provider = createOntologyTurnRead({ enabled: () => on, readGraph: () => { reads++; return graph }, options: () => ({ agentScope: { agentProfileId: 'A' } }) })
  const run = { runId: 't', conversationId: 'c', profileBinding: { profileId: 'A' } }
  const block = '[item id=ontology:one kind=document time=unknown]\none fact'
  const packet = `prefix\n\n${block}`, key = await contextDeliveryKey(candidatesFromOntologyGraph(graph, { agentScope: { agentProfileId: 'A' } })[0])
  const result = { status: 'ready', deliveredKeys: new Map([[ref, key]]), extraContext: { [DECISION_CONTEXT_KEY]: packet } }
  const bind = (value = packet) => provider.bindDelivery(run, result, { [DECISION_CONTEXT_KEY]: { kind: 'application', value } }, () => active)
  bind()
  const call = (id = ref, r = run) => provider.dispatch(r, { threadId: 'c', turnId: 't', tool, arguments: { ref: id } })
  return { provider, call, graph, run, bind, block, active: () => { active = false }, off: () => { on = false }, reads: () => reads }
}
test('Codex dynamic spec and Claude SDK MCP return one identical delivered revision and block', async () => {
  const f = await fixture(), specs = f.provider.specs({ engineId: 'codex' })
  assert.equal(specs[0].name, tool)
  const codex = await f.call(), mcp = createEgdeskClaudeMcp({ threadId: 'c', tools: specs })
  const req = mcp.handle({ type: 'control_request', request_id: 'r', request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: { ref } } } } }, { turnId: 't' }).serverRequest
  const reply = mcp.respond(req.id, await f.provider.dispatch(f.run, req.params)).write.response.response.mcp_response.result
  assert.equal(codex.success, true); assert.equal(reply.content[0].text, codex.contentItems[0].text)
  assert.deepEqual(JSON.parse(reply.content[0].text), { ref, revision: createHash('sha256').update(f.block).digest('hex'), evidence: f.block })
})
const denied = { success: false, contentItems: [] }
test('undelivered, foreign run, foreign Agent and revoked grant return zero evidence', async () => {
  const f = await fixture(); assert.deepEqual(await f.call('ontology:absent'), denied); assert.deepEqual(await f.call(ref, { ...f.run }), denied); assert.equal(f.reads(), 0)
  f.graph.nodes[0].scope.agentProfileId = 'B'; assert.deepEqual(await f.call(), denied)
  f.graph.nodes[0].scope.agentProfileId = 'A'; f.active(); assert.deepEqual(await f.call(), denied)
})
test('changed revision, replaced packet, cancelled run, off and Antigravity fail closed', async () => {
  const f = await fixture(); f.graph.nodes[0].body = 'new'; assert.deepEqual(await f.call(), denied); f.graph.nodes[0].body = 'one fact'
  f.bind('replacement'); assert.deepEqual(await f.call(), denied); f.bind(); f.provider.cancelRun(f.run); assert.deepEqual(await f.call(), denied)
  assert.deepEqual(f.provider.specs({ engineId: 'antigravity' }), []); f.bind(); f.off(); assert.deepEqual(await f.call(), denied); assert.deepEqual(f.provider.specs({ engineId: 'codex' }), [])
})

import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { claudeTurnContent } from './claude-engine-adapter.mjs'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { prepareTurnContext } from './egdesk-context-setup.mjs'
import { TURN_READ_FLAG } from './egdesk-ontology-turn-read.mjs'

// No native process: preserve the exact thread/start and turn/start parameters at the adapter boundary.
async function nativeTurn(Runtime, on) {
  const calls = [], replies = [], graph = { nodes: [{ id: 'one', body: 'one fact' }] }
  const provider = createOntologyTurnRead({ enabled: () => on, readGraph: () => graph, options: () => ({}) })
  const result = await prepareTurnContext({ message: 'read', candidates: candidatesFromOntologyGraph(graph), client: { decide: async req => ({
    answers: Object.fromEntries(req.questions.map(q => [q.name, q.type === 'predicate' ? { type: 'predicate', probability: 0.99 } : { type: 'choice', value: q.name === 'answer_type' ? 'answer' : 'present', confidence: 0.99, probabilities: [] }])), latencyMs: 1, model: 'fixture', usage: {} }) } })
  assert.equal(result.status, 'ready'); assert.ok(result.deliveredKeys.has(ref))
  const other = { providerId: 'fixture', specs: () => [{ type: 'function', name: 'read_fixture', inputSchema: { type: 'object', properties: {} } }] }
  const chat = new Runtime({ request: async (method, params) => {
    calls.push([method, structuredClone(params)])
    if (method === 'thread/start') return { thread: { id: 'c' }, cwd: '/work' }
    if (method === 'turn/start') return { turn: { id: 't', status: 'inProgress', items: [] } }
    assert.fail(method)
  }, respond: (...args) => { replies.push(args); return true }, toolProviders: [other], decisionContext: { mode: () => 'on', configured: () => true } })
  if (on) chat.registerToolProvider(provider)
  chat.prepareDecisionContext = async () => ({ mode: 'on', generation: null, result })
  chat.setConnection(true)
  const accepted = await chat.send({ clientThreadId: 'ui', message: 'read', requestId: 'request' })
  assert.equal(accepted.accepted, true)
  const specs = calls.find(([m]) => m === 'thread/start')[1].dynamicTools, turn = calls.find(([m]) => m === 'turn/start')[1]
  const mcp = createEgdeskClaudeMcp({ threadId: 'c', tools: specs })
  assert.ok(turn.additionalContext[DECISION_CONTEXT_KEY].value.includes('one fact'))
  const bytes = Buffer.from(JSON.stringify([calls, mcp.listTools(), claudeTurnContent(turn)]))
  if (on) {
    const request = { id: 11, method: 'item/tool/call', params: { threadId: 'c', turnId: 't', callId: 'call', tool, arguments: { ref } } }
    await chat.handleServerRequest(request); await new Promise(resolve => setImmediate(resolve))
    assert.equal(replies.at(-1)?.[1]?.success, true)
    const first = replies.at(-1)[1].contentItems[0].text
    const req = mcp.handle({ type: 'control_request', request_id: 'r', request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: tool, arguments: { ref } } } } }, { turnId: 't' }).serverRequest
    await chat.handleServerRequest(req); await new Promise(resolve => setImmediate(resolve))
    const out = mcp.respond(req.id, replies.at(-1)[1]).write.response.response.mcp_response.result
    assert.equal(out.content[0].text, first)
  }
  chat.setConnection(false)
  return bytes
}
test('accepted runtime turn binds the assembled decision receipt to dynamic and MCP requests', async () => { await nativeTurn(CodexChatRuntime, true) })

test('flag off: b86bebf2 git show native catalog, engine params and Claude projection are byte identical', async (t) => {
  // A guarded run cannot spawn git. Supply the pre-extracted blob; verify the immutable Git object ID in *both* cases.
  let source
  try {
    source = process.env.EGDESK_O7_BASE_BLOB ? readFileSync(process.env.EGDESK_O7_BASE_BLOB) :
      execFileSync('git', ['show', 'b86bebf2:apps/firefox-ui-demo/helper/codex-chat-runtime.mjs'], { cwd: new URL('.', import.meta.url), maxBuffer: 2 ** 23 })
  } catch (error) {
    if (error?.code === 'EGUARD') return t.skip('gate guard blocks git')
    throw error
  }
  assert.equal(createHash('sha1').update(`blob ${source.length}\0`).update(source).digest('hex'), 'fa45fe01f5a383e02cafa97bc34b1dd5ac4da1c8')
  const linked = source.toString().replace(/(from\s+['"])(\.\.?\/[^'"]+)(['"])/g, (_, pre, rel, end) => pre + new URL(rel, import.meta.url).href + end)
  const base = await import('data:text/javascript;base64,' + Buffer.from(linked).toString('base64'))
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /if \(process\.env\[TURN_READ_FLAG\] === 'on'\) chat\.registerToolProvider\(createOntologyTurnRead\(/)
  assert.equal(TURN_READ_FLAG, 'EGDESK_ONTOLOGY_TURN_READ')
  assert.deepEqual(await nativeTurn(CodexChatRuntime, false), await nativeTurn(base.CodexChatRuntime, false))
})
