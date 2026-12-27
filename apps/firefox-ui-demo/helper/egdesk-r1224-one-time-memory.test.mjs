// r1224: '기록 없이 시작'한 대화의 글은 첫 말부터 끝까지 기억 판단으로 가지 않는다(Codex와 Claude 모두). 여느 대화는 전처럼 말마다 간다.
//   - 보내기 전과 뒤의 대화 기억(turn memory), 보내기 전의 기억 취소·금지 판단(membrainPreTurn), 답 뒤에 화면이 묻는 기억 제안(propose)
//   - 답에 붙일 자료를 고르는 판단(prepareDecisionContext). 사람이 직접 붙인 것은 그 판단이 없어도 여느 대화와 똑같이 AI에게 간다
// 가짜 Codex와 가짜 Claude, 가짜 판단 모델. 저장소와 엔진 연결부, 붙인 자료의 저장과 전달은 진짜다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { ContextRuntime } from './egdesk-context-runtime.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { buildWiki } from './egdesk-wiki-reconstruction.mjs'
import { SYNTHETIC_PAGES, mockJudge } from './egdesk-wiki-reconstruction.fixture.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
const SAID = ['PostgreSQL 마이그레이션 배포 끝났어', 'PostgreSQL 마이그레이션 계획 알려줘', '아까 말한 배포 기록은 취소해 줘']
const profiles = { runProfile: profileId => ({ binding: { profileId, revision: 1, hash: 'a'.repeat(64) }, developerInstructions: '존댓말로 답한다', toolCeiling: null, model: null }) }

// 무엇이든 맞다고 답하는 판단 모델: 고를 자료가 있으면 고른다.
const agrees = async request => ({ answers: Object.fromEntries(request.questions.map(q => [q.name, q.type === 'choice'
  ? { type: 'choice', choice: q.choices[0].value, confidence: 0.95, probabilities: [{ value: q.choices[0].value, probability: 0.95 }] } : { type: 'predicate', probability: 0.95 }])), model: 'syn', usage: { inputTokens: 1 }, latencyMs: 1 })
const PLAN = { id: 'ontology:plan', kind: 'plan', title: 'PostgreSQL 마이그레이션 계획', summary: '전에 기록한 계획', timeSlice: 'planned', loadText: () => '전에 기록한 계획의 본문' }

function desk(t, { memoryMode = 'on', materials = null } = {}) {
  const dataDir = createPrivateQaTempDirectory('egdesk-one-time-memory-')
  const d = { asked: [], preTurn: [], got: [], transports: [], store: openChatStore({ dataDir: path.join(dataDir, 'chat'), ownerScope: 'one-time-memory' }) }
  let threads = 0, turns = 0, requests = 0
  const codex = createCodexEngineAdapter({ respond: () => true, request: async (method, params) => {
    if (method === 'thread/start') return { thread: { id: `codex-${++threads}`, ephemeral: params.ephemeral === true }, cwd: '/work' }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
    if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
    if (method === 'config/read') return { config: { developer_instructions: null } }
    if (method === 'turn/start') d.got.push(Object.fromEntries(Object.entries(params.additionalContext ?? {}).map(([key, entry]) => [key, entry.value])))
    if (method === 'turn/start') return { turn: { id: `codex-turn-${++turns}`, status: 'inProgress', items: [] } }
    throw new Error(`Unexpected Codex call: ${method}`)
  } })
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.300', versionStatus: 'untested', auth: { status: 'signedIn', method: 'claudeai', account: 'a\x40example.com', label: 'Claude Max' } }),
    env: {}, defaultCwd: '/work', residentLimit: 2, forkEphemeral: () => true, resolveExecutable: () => '/fake/claude', setTimer: () => ({}), clearTimer: () => {},
    createTransport: options => {
      const transport = { options, async start() {}, sendUserMessage(content) { d.got.push(Object.fromEntries((Array.isArray(content) ? content : []).map(block => /^\[EG-Desk context: (\w+)\]\n([\s\S]*)$/.exec(block.text)).filter(Boolean).map(found => [found[1], found[2]]))) }, respondControl: () => true, info: () => ({ init: { billsApiKey: false } }), async interrupt() {}, async close() { if (!this.closed) { this.closed = true; options.onExit() } } }
      d.transports.push(transport); return transport },
  })
  const judge = mockJudge(), wiki = buildWiki(SYNTHETIC_PAGES)
  d.files = materials ? new ImmutableContextStore({ dataDir: path.join(dataDir, 'context'), allowedRoots: [dataDir] }) : null
  d.contexts = materials ? new ContextRuntime({ store: d.files, reader: { read() { assert.fail('Reader') }, disconnect() {} }, getOwnerKey: () => 'codex:synthetic:qa', getAuthority: hints => d.chat.contextAuthority(hints), schemaReady: () => true }) : null
  const chat = d.chat = new CodexChatRuntime({ engines: [codex, claude], ...(materials ? { contexts: d.contexts } : {}), store: d.store, requireStore: true, getOwnerKey: () => 'codex:synthetic:qa', profiles, emit: () => {}, verifyFile: async () => null, resolveProjectWorkspace: async () => null,
    decisionContext: { mode: () => materials ?? 'on', configured: () => true, settingsGeneration: () => 0, budgetMs: 800,
      collect: async ({ body, memoryEvidenceFor, speech }) => materials ? [...(await collectDecisionCandidates({ body, memoryEvidenceFor, speech })).candidates, PLAN] : [],
      client: { model: 'syn', decide: async request => { d.asked.push(request.input.map(row => typeof row.content === 'string' ? row.content : '').join('\n')); return materials ? agrees(request) : judge.decide(request) } },
      turnMemory: { mode: () => materials ? 'off' : memoryMode, wiki: async () => wiki, scope: () => ({ allowedScopes: ['dm:this-room'], writeScope: 'dm:this-room' }) } } })
  chat.membrainPreTurn = async input => { d.preTurn.push(input.message); return null }
  const unsubscribe = claude.subscribe({ notification: (_, message) => chat.handleNotification(message), serverRequest: () => {}, connection: (id, state) => chat.setConnection(id, state.ready, state) })
  claude.syncStatus(); chat.setConnection(true)
  const settle = async () => { await chat.queue; await tick(); await chat.queue; await chat.turnMemoryIdle(); await chat.turnMemoryIdle() }
  t.after(async () => { unsubscribe(); await claude.dispose(); await settle(); d.store.close(); await rm(dataDir, { recursive: true, force: true }) })
  /** 한 대화에서 말 셋을 차례로 보내고 답을 받는다. 말마다 판단 모델이 그 글을 받았는지와 끝난 실행을 돌려준다. */
  d.talk = async ({ engineId, stateless, attach = () => ({}), room = `${engineId}-${stateless ? 'once' : 'plain'}` }) => {
    const seen = [], runs = []
    let conversationId = null
    for (const message of SAID) {
      const asked = d.asked.length, before = d.preTurn.length
      const sent = await chat.send({ message, engineId, clientThreadId: room, requestId: `req-${++requests}`, profileId: 'agent-1', replyDestination: 'direct', ...attach({ engineId, clientThreadId: room, ...(conversationId ? { conversationId } : {}) }), ...(conversationId ? { conversationId } : stateless ? { stateless: true } : {}) })
      assert.ok(sent.runId, JSON.stringify(sent))
      conversationId = sent.conversationId
      if (engineId === 'claude') {
        const { options } = d.transports.at(-1), session_id = options.sessionId || options.resume
        options.onMessage({ type: 'assistant', session_id, message: { id: `m-${requests}`, role: 'assistant', content: [{ type: 'text', text: '네' }] } })
        options.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id, result: '네' })
      } else {
        const say = (method, params) => chat.handleNotification({ method, params: { threadId: conversationId, ...params } }), item = { id: `a-${requests}`, type: 'agentMessage', phase: 'final_answer', text: '네' }
        await say('item/completed', { turnId: sent.runId, item })
        await say('turn/completed', { turn: { id: sent.runId, status: 'completed', items: [] } })
      }
      await settle()
      seen.push({ memory: d.asked.length > asked, preTurn: d.preTurn.length > before })
      runs.push([...chat.runs.values()].find(run => run.runId === sent.runId && run.conversationId === conversationId))
    }
    assert.deepEqual(runs.map(run => [run.status, run.stateless === true]), SAID.map(() => ['completed', stateless]))
    return { seen, runs, conversationId }
  }
  return d
}

const NEVER = SAID.map(() => ({ memory: false, preTurn: false })), ALWAYS = SAID.map(() => ({ memory: true, preTurn: true }))
for (const engineId of ['codex', 'claude']) for (const memoryMode of ['on', 'advisory']) {
  test(`${engineId}, 대화 기억 ${memoryMode}: '기록 없이 시작'한 Agent 대화는 둘째 말부터도 기억 판단으로 글이 가지 않는다`, async t => {
    const d = desk(t, { memoryMode })
    assert.deepEqual((await d.talk({ engineId, stateless: true })).seen, NEVER)
    assert.deepEqual(d.asked, [], '판단 모델이 받은 글이 하나도 없다')
    assert.deepEqual((await d.talk({ engineId, stateless: false })).seen, ALWAYS, '여느 대화는 전과 같다')
  })
}

test('앱을 다시 켠 뒤에는 저장된 대화의 기록으로 안다', t => {
  const { chat } = desk(t)
  assert.equal(chat.oneTimeConversation('codex-9', { conversationId: 'codex-9', stateless: true }), true)
  assert.equal(chat.oneTimeConversation('codex-9', { conversationId: 'codex-9', stateless: false }), false)
  assert.equal(chat.oneTimeConversation('codex-9', { conversationId: 'codex-8', stateless: true }), false, '다른 대화의 기록')
  assert.equal(chat.oneTimeConversation(null, { conversationId: null, stateless: true }), false, '아직 이어지지 않은 새 대화')
})

test("답 뒤에 화면이 묻는 기억 제안도 '기록 없이 시작'한 대화의 글은 판단 모델에 보내지 않는다", async t => {
  const d = desk(t), dir = createPrivateQaTempDirectory('egdesk-one-time-propose-')
  const ontology = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  ontology.importGraph(JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8')))
  t.after(async () => { ontology.close(); await rm(dir, { recursive: true, force: true }) })
  for (const auto of [false, true]) {
    const judged = []
    const membrain = createMembrainOntology({ enabled: () => true, createEnabled: () => true, factsEnabled: () => true, auto: () => auto, store: () => ontology, writeText: async () => null, oneTimeOf: turn => d.chat.oneTimeConversation(turn?.conversationId),
      client: { decide: async request => { judged.push(request.input); return { answers: Object.fromEntries(request.questions.map(q => [q.name, { type: 'choice', choice: q.choices.at(-1).value, confidence: 0.99, probabilities: [] }])), model: 'fake', usage: {}, latencyMs: 1 } } } })
    for (const stateless of [true, false]) {
      const { runs } = await d.talk({ engineId: 'codex', stateless, room: `propose-${auto}-${stateless}` })
      for (const [index, run] of runs.entries()) {
        const had = judged.length, answer = await membrain.propose({ message: SAID[index], turn: { conversationId: run.conversationId, runId: run.runId, answerId: run.answerId } })
        assert.equal(judged.length > had, !stateless, `자동 ${auto}, 기록 없이 ${stateless}, ${index + 1}번째 말`)
        if (stateless) assert.deepEqual(answer, { status: 'skipped', reason: 'one_time' })
      }
    }
  }
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /createMembrainOntology\(\{[^\n]*oneTimeOf: turn => chat\.oneTimeConversation\(turn\?\.conversationId\)/)
})

// 사람이 붙인 카드의 글(고른 부분)과 파일의 글
const ATTACHED = [
  { kind: 'browser', label: '붙인 카드', sourceRef: { resourceId: 'card-1', viewId: 'view-1', url: 'https://example.invalid/note' }, captureScope: { type: 'selection' }, content: { text: '붙인 카드의 글', truncated: false } },
  { kind: 'browser', label: '붙인 글', sourceRef: { resourceId: 'card-2', viewId: 'view-2', url: 'https://example.invalid/memo' }, captureScope: { type: 'selection' }, content: { text: '붙인 글의 본문', truncated: false } },
]
for (const engineId of ['codex', 'claude']) for (const materials of ['on', 'advisory']) {
  test(`${engineId}, 자료 고르기 ${materials}: '기록 없이 시작'한 대화의 글은 자료를 고르는 판단으로 가지 않고, 직접 붙인 것은 여느 대화와 똑같이 간다`, async t => {
    const d = desk(t, { materials })
    const attach = route => {
      if (engineId === 'codex') return { attachments: ATTACHED, contextCapabilities: { read: true } }
      const pinned = { ...route, engineProfileId: 'claude-default' }
      return { engineProfileId: 'claude-default', attachments: ATTACHED, contextCapabilities: { reader: false }, expectedContextScope: d.contexts.capabilities(d.chat.contextAuthority(pinned)).expectedContextScope }
    }
    const talk = async stateless => {
      const from = d.got.length, { seen, runs } = await d.talk({ engineId, stateless, attach })
      const got = d.got.slice(from), sent = []
      for (const [index, context] of got.entries()) {
        const { captures } = JSON.parse(context.egdesk_context), bound = d.contexts.bindings.get(d.contexts.bindingKey(runs[index]))
        assert.deepEqual(bound.captures.map(capture => capture.sourceId), captures.map(capture => capture.sourceId))
        const texts = []
        for (const capture of captures) texts.push((await d.files.readProjection(bound.ownerKey, capture.sourceId)).text)
        sent.push(captures.map((capture, at) => [capture.label, capture.hash, texts[at]]))
      }
      return { asked: seen.map(row => row.memory), chosen: got.map(context => Object.hasOwn(context, 'egdesk_decision_context')), sent }
    }
    const once = await talk(true)
    assert.deepEqual(once.asked, [false, false, false])
    assert.deepEqual(d.asked, [], '판단 모델이 받은 글이 하나도 없다')
    assert.deepEqual(once.chosen, [false, false, false])
    const plain = await talk(false)
    assert.deepEqual(plain.asked, [true, true, true], '여느 대화는 전과 같다')
    assert.deepEqual(plain.chosen, plain.asked.map(() => materials === 'on'))
    assert.deepEqual(once.sent, plain.sent)
    assert.deepEqual(once.sent.map(row => row.map(([label, , text]) => [label, text])), SAID.map(() => [['붙인 카드', '붙인 카드의 글'], ['붙인 글', '붙인 글의 본문']]))
  })
}
