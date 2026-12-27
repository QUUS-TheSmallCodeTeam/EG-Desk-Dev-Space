// 보통으로 나누던 Codex 대화에 웹 카드를 붙여 보내기: 같은 대화에서 카드를 읽고(조작을 허락했으면 누르고) 답이 오며, 카드를 뗀 다음 말은 전처럼 명령과 파일을 다룬다.
// 카드로 시작한 대화도 같다: 제한은 카드를 붙인 그 말에만 걸린다.
// 창구처럼 도구를 `egdesk` 하나로 묶고, 화면처럼 말마다 profileEnabled를 보낸다. 저장소와 자료 기록, 브라우저 도구는 실제 것이고 Codex만 흉내다.
// 흉내 낸 Codex는 실제처럼 이미 불러온 대화의 thread/resume 설정을 무시하고, turn/start의 권한 값을 다음 차례에도 남긴다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createCodexBrowserToolProvider } from './codex-browser-tool-provider.mjs'
import { ContextRuntime } from './egdesk-context-runtime.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { boardDeliveryIntent } from '../overlay/resources/EGDeskBoardThread.sys.mjs'
import { chatThreadBounded, hydrateLocalChatThread, normalizeLocalHistoryPage, withLiftedLimit } from '../overlay/resources/EGDeskChatState.sys.mjs'

const OWNER = 'codex:chatgpt:account-1', ROOM = 'room-1', NEUTRAL = '/egdesk/engine-empty', PROJECT = '/work/project'
const runTool = { type: 'function', name: 'egdesk_run_command', description: '명령을 실행합니다',
  inputSchema: { type: 'object', additionalProperties: false, required: ['command'], properties: { command: { type: 'string' } } } }
const tick = () => new Promise(done => setTimeout(done, 5))
const until = async (find, what) => { for (let i = 0; i < 400; i++) { const found = find(); if (found) return found; await tick() } throw new Error(`기다리던 것이 오지 않았다: ${what}`) }

// Codex 흉내. 책상을 다시 켜면(desk를 새로 만들면) 불러온 것은 사라지고 대화는 남는다.
function fakeCodex() {
  const threads = new Map(), calls = []
  let started = 0, turns = 0
  const base = () => ({ sandbox: { type: 'workspaceWrite', networkAccess: false }, approvalPolicy: 'on-request', cwd: PROJECT, model: 'person-model', config: {} })
  const sandboxOf = value => value === 'read-only' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite', networkAccess: false }
  const load = (thread, params) => {
    Object.assign(thread, { loaded: true, failed: false })
    thread.settings = { ...base(), ...(params.sandbox ? { sandbox: sandboxOf(params.sandbox) } : {}), ...(params.approvalPolicy ? { approvalPolicy: params.approvalPolicy } : {}),
      ...(params.cwd ? { cwd: params.cwd } : {}), ...(params.model ? { model: params.model } : {}), config: params.config ?? {} }
  }
  const answer = thread => ({ thread: { id: thread.id, turns: thread.turns.map(turn => ({ ...turn })), ...(codex.holdsFailed ? { status: { type: !thread.loaded ? 'notLoaded' : thread.failed ? 'systemError' : 'idle' } } : {}) }, cwd: thread.settings.cwd, model: thread.settings.model, sandbox: thread.settings.sandbox, approvalPolicy: thread.settings.approvalPolicy })
  const codex = { threads, calls, fail: null, onTurn: null, holdsFailed: false, lingers: false, // holdsFailed: 오류로 끝난 대화는 내려놓기까지 시간이 걸리고, 그동안 다시 불러오면 새 설정을 버린다. lingers: 내려놓았다고 답하고도 그대로 들고 있다. 다시 불러와도 새 설정을 적용하지 않는다

    restart() { for (const thread of threads.values()) thread.loaded = false },
    async request(method, params) {
      calls.push({ method, params: structuredClone(params) })
      const failure = codex.fail?.(method, params)
      if (method === 'thread/start') {
        const thread = { id: `thread-${++started}`, turns: [], loaded: false }
        threads.set(thread.id, thread); load(thread, params)
        return answer(thread)
      }
      if (method === 'thread/resume') {
        const thread = threads.get(params.threadId)
        if (!thread.loaded) load(thread, params)
        thread.looks = 0
        if (failure) throw failure
        return answer(thread)
      }
      if (failure) throw failure
      if (method === 'thread/fork') {
        const thread = { id: `thread-${++started}`, turns: [], loaded: false }
        threads.set(thread.id, thread); load(thread, params)
        return { ...answer(thread), thread: { id: thread.id, forkedFromId: params.threadId } }
      }
      if (method === 'thread/read') { const thread = threads.get(params.threadId); if (thread.looks > 0 && --thread.looks === 0) thread.loaded = false; return answer(thread) }
      if (method === 'thread/unsubscribe') { const thread = threads.get(params.threadId), was = thread.loaded; if (codex.holdsFailed && thread.failed) thread.looks = 2; else if (!codex.lingers) thread.loaded = false; return { status: was ? 'unsubscribed' : 'notLoaded' } }
      if (method === 'turn/start') {
        const thread = threads.get(params.threadId)
        assert.equal(thread.loaded, true, '불러오지 않은 대화에 말을 보냈다')
        if (params.sandboxPolicy) thread.settings.sandbox = params.sandboxPolicy
        if (params.approvalPolicy) thread.settings.approvalPolicy = params.approvalPolicy
        thread.failed = false
        const turn = { id: `turn-${++turns}`, status: 'inProgress', items: [] }
        thread.turns.push(turn)
        await codex.onTurn?.(params, turn)
        return { turn: { ...turn } }
      }
      if (method === 'turn/interrupt') return {}
      if (method === 'config/read') return { config: { developer_instructions: '대표님 개인 Codex 지시' }, layers: [{ name: { type: 'user' }, config: { mcp_servers: { 'personal-tools': { command: 'x' } } } }] }
      if (method === 'mcpServerStatus/list') {
        const off = params.threadId && threads.get(params.threadId)?.settings.config.mcp_servers?.['personal-tools']?.enabled === false
        return { data: [{ name: 'personal-tools', tools: off ? {} : { write: {} }, resources: [], resourceTemplates: [], toolsError: null }], nextCursor: null }
      }
      if (method === 'experimentalFeature/list') {
        const features = threads.get(params.threadId)?.settings.config.features ?? {}
        return { data: ['browser_use', 'browser_use_external', 'computer_use', 'shell_tool'].map(name => ({ name, enabled: features[name] !== false, stage: 'stable' })), nextCursor: null }
      }
      throw new Error(`모르는 요청: ${method}`)
    } }
  return codex
}

function world(t, { own = true } = {}) {
  const dir = createPrivateQaTempDirectory('egdesk-card-talk-')
  const codex = fakeCodex(), w = { dir, codex, own, desk: null }
  let n = 0
  // 책상 하나. one: 도구를 `egdesk` 하나로 묶는 스위치. forgetful: 이 칸을 저장하지 않던 앞 버전이 남긴 기록. limited: 카드로 시작한 대화를 통째로 제한하던 앞 버전이 남긴 기록.
  w.open = ({ one = true, limited = false, forgetful = limited, reads = true, agentReloadReuse = false, profiles = null, browser = true, turnMemory = undefined } = {}) => {
    w.desk?.close()
    codex.restart()
    const replies = [], events = [], commands = [], pages = []
    const store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'card-in-ordinary-talk' })
    if (forgetful) { const append = store.appendEvent.bind(store); store.appendEvent = event => { const details = { ...event.details }; delete details.unifiedTool; return append({ ...event, details }) } }
    if (limited) { const append = store.appendEvent.bind(store); store.appendEvent = event => append(event.event === 'native.thread.bound' ? { ...event, details: { ...event.details, executionPolicy: 'browserBounded' } }
      : JSON.parse(JSON.stringify(event).replaceAll(',"thisRunOnly":true', ''))) }
    const respond = (rpcId, result, error) => { replies.push({ rpcId, result, error }) }
    const transport = { runs: new Map(), hasClient: id => id === 'ui', bindRun(id) { this.runs.set(id, {}) }, unbindRun(id) { this.runs.delete(id) }, reset() {} }
    const service = {
      prepare: ({ selectedSources }) => ({ cards: new Map(selectedSources.map(source => [source.sourceRef.viewId, { cardId: source.sourceRef.viewId, sourceId: source.id, cardEpoch: source.browserToolIdentity.cardEpoch, permission: source.browserToolPermission }])) }),
      bind: async (_run, prepared) => ({ cards: [...prepared.cards.values()] }),
      dispatch: async (run, event) => { pages.push({ runId: run.runId, tool: event.tool, cardId: event.arguments?.cardId })
        return { status: 'postcondition-observed', cardId: event.arguments?.cardId, action: 'click', postcondition: { matched: true }, externalEffectVerified: false } },
      cancelRun: async () => [], reset: async () => [], adopt() {},
    }
    const contexts = new ContextRuntime({ store: new ImmutableContextStore({ dataDir: path.join(dir, 'context'), allowedRoots: [dir] }), reader: null, getOwnerKey: () => OWNER,
      getAuthority: hints => chat.contextAuthority(hints), schemaReady: () => true })
    const adapter = createCodexEngineAdapter({ request: codex.request, respond, getOwnerKey: () => OWNER, singleToolMcp: one, bridgePort: 1, fetchImpl: async () => { throw new Error('창구 없음') } })
    const chat = new CodexChatRuntime({ request: codex.request, respond, engines: [adapter], store, requireStore: true, getOwnerKey: () => OWNER, ...(reads ? { contexts } : {}), verifyFile: async () => null, emit: event => events.push(event),
      resolveProjectWorkspace: undefined, ...(profiles ? { profiles } : {}), ...(agentReloadReuse ? { agentReloadReuse } : {}),
      ...(turnMemory ? { decisionContext: { mode: () => 'off', configured: () => false, turnMemory } } : {}),
      ...(own ? { ownTools: { mode: () => 'on', neutralFolder: () => NEUTRAL, profile: () => ({ model: 'egdesk-model', effort: 'medium' }) } } : {}),
      toolProviders: [...(browser ? [createCodexBrowserToolProvider({ transport, service, getOwnerKey: () => OWNER })] : []),
        { providerId: 'egdesk-commands', specs: () => [runTool], dispatch: async (_run, event) => { commands.push(event.arguments.command); return { success: true, contentItems: [{ type: 'inputText', text: '됐습니다' }] } } }] })
    const unsubscribe = adapter.subscribe({ serverRequest: (engineId, message, slot) => { void chat.handleServerRequest(message, engineId, slot) } })
    chat.setConnection(true)
    const ask = (method, params) => {
      const id = `rpc-${++n}`
      adapter.serverRequest({ id, method, params })
      return id
    }
    const desk = { chat, adapter, store, contexts, events, replies, commands, pages, ask,
      answerTo: id => until(() => replies.find(reply => reply.rpcId === id), `${id}의 답`),
      // 모델이 `egdesk`를 부르는 것. 하는 일에 이름이 없으면 목록과 token을 묻는다.
      egdesk: (run, args = {}) => desk.answerTo(ask('item/tool/call', { threadId: run.conversationId, turnId: run.runId, callId: `call-${n}`, tool: 'egdesk', arguments: args })),
      list: async run => { const reply = await desk.egdesk(run); assert.equal(reply.error, undefined, JSON.stringify(reply.error)); return JSON.parse(reply.result.contentItems[0].text) },
      act: async (run, action, args) => { const { sessionToken } = await desk.list(run); return desk.egdesk(run, { action, args, sessionToken }) },
      // 묶음을 거치지 않고 그 이름을 바로 부르는 것
      direct: async (run, tool, args) => { const id = `rpc-${++n}`; await chat.handleServerRequest({ id, method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: `call-${n}`, tool, arguments: args } }); return desk.answerTo(id) },
      approval: async (run, extra = {}) => { const id = `rpc-${++n}`
        await chat.handleServerRequest({ id, method: 'item/commandExecution/requestApproval', params: { threadId: run.conversationId, turnId: run.runId, itemId: `cmd-${n}`, command: 'npm test', availableDecisions: ['accept', 'decline'], ...extra } }); return id },
      used: (run, tool) => chat.handleNotification({ method: 'item/completed', params: { threadId: run.conversationId, turnId: run.runId, item: { type: 'dynamicToolCall', id: `tool-${++n}`, tool, status: 'completed', success: true, contentItems: [] } } }),
      finish: async (run, text = '답입니다') => {
        const item = { type: 'agentMessage', id: `answer-${++n}`, text, phase: 'final_answer' }
        await chat.handleNotification({ method: 'item/completed', params: { threadId: run.conversationId, turnId: run.runId, item } })
        const turn = codex.threads.get(run.conversationId).turns.find(entry => entry.id === run.runId); Object.assign(turn, { status: 'completed', items: [item] })
        await chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } } })
        await chat.queue
      },
      // 사용 한도 같은 오류로 끝난 답
      fail: async run => {
        const thread = codex.threads.get(run.conversationId); Object.assign(thread, { failed: true }); Object.assign(thread.turns.find(entry => entry.id === run.runId), { status: 'failed' })
        await chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'failed', items: [], error: { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' } } } })
        await chat.queue
      },
      say: (message, extra = {}) => chat.send({ message, requestId: `req-${++n}`, clientThreadId: ROOM, profileEnabled: false, contextCapabilities: { read: true, reader: true, publishBriefing: true }, ...(w.cid ? { conversationId: w.cid } : {}), ...extra }),
      capture: async cards => (await contexts.capture({ clientThreadId: ROOM, attachments: cards.map(id => ({ kind: 'browser', label: `페이지 ${id}`, sourceRef: { resourceId: id, viewId: id, url: `https://portal.example.test/${id}` },
        captureScope: { type: 'document-text' }, content: { text: `${id}에 보이던 글`, truncated: false } })) })).captures.map(capture => capture.sourceId),
      // 화면이 카드를 붙여 보내는 것: 보낸 순간의 글(contextSnapshotIds)과 이번 말에만 쓰는 선택(selectedSources)
      card: async (message, { permission = 'observe', cards = ['card-1'], captured = cards, ...extra } = {}) => desk.say(message, { contextSnapshotIds: await desk.capture(captured), executionPolicy: { mode: 'browserBounded' }, browserTransportId: 'ui',
        selectedSources: cards.map(id => ({ id: `source-${id}`, kind: 'browser', selectedByUser: true, browserToolPermission: permission, sourceRef: { viewId: id, uri: `https://portal.example.test/${id}` },
          browserToolIdentity: { cardEpoch: 'epoch-1' }, browserToolSelection: { token: `token-${++n}`, threadId: ROOM } })), ...extra }),
      run: sent => chat.runs.get(`${sent.conversationId}/${sent.runId}`),
      saved: event => { const all = []; for (let after = 0; ;) { const page = store.listEvents(ROOM, { afterSeq: after, limit: 500 }); all.push(...page.events); if (!page.hasMore) return all.filter(e => !event || e.event === event); after = page.nextCursor } },
      messages: () => store.listMessages(ROOM).messages,
      close() { if (desk.closed) return; desk.closed = true; unsubscribe(); adapter.dispose(); store.close() } }
    w.desk = desk
    return desk
  }
  // 보통 말을 하나 나누고 끝낸 대화
  w.talk = async (desk, message = '배차표 정리해 줘') => { const run = await desk.say(message); w.cid = run.conversationId; await desk.finish(run); return run }
  w.last = method => codex.calls.filter(call => call.method === method).at(-1)?.params
  w.count = method => codex.calls.filter(call => call.method === method).length
  t.after(() => { w.desk?.close(); rmSync(dir, { recursive: true, force: true }) })
  return w
}
// 말마다 달라지는 것(글, 번호, 곁에 붙는 맥락)을 뺀 turn/start
const plainTurn = ({ input, clientUserMessageId, additionalContext, ...rest }) => rest
const refused = code => error => error.code === code

test('보통 대화에 보기 카드를 붙이면 같은 대화에서 그 카드를 읽고, 누르지는 못한다', async t => {
  const w = world(t), d = w.open()
  await w.talk(d)
  const run = await d.card('이 페이지 보고 정리해 줘')
  assert.equal(run.conversationId, w.cid)
  assert.equal(w.count('thread/start'), 1, '새 대화를 열지 않았다')
  assert.equal(run.executionPolicy.mode, 'browserBounded')
  assert.equal(run.executionPolicy.thisRunOnly, true)
  const { actions, sessionToken } = await d.list(run), names = actions.map(entry => entry.action)
  assert.ok(names.includes('egdesk_browser_observe') && names.includes('egdesk_read_source'), names.join())
  assert.ok(!names.includes('egdesk_browser_click') && !names.includes('egdesk_run_command'), names.join())
  const seen = await d.egdesk(run, { action: 'egdesk_browser_observe', args: { cardId: 'card-1' }, sessionToken })
  assert.equal(seen.result?.success, true, JSON.stringify(seen))
  assert.equal((await d.direct(run, 'egdesk_browser_click', { cardId: 'card-1' })).error.code, -32601)
  assert.deepEqual(d.pages.map(call => call.tool), ['egdesk_browser_observe'])
  const note = w.last('turn/start').additionalContext.egdesk_card_turn.value
  for (const word of ['1', 'egdesk', '{}']) assert.ok(note.includes(word), note)
})

test('조작을 허락한 카드는 그 카드만 누를 수 있고, 붙이지 않은 카드는 거절된다', async t => {
  const w = world(t), d = w.open()
  await w.talk(d)
  const run = await d.card('내려받기 눌러 줘', { permission: 'interact' })
  assert.equal(run.conversationId, w.cid)
  const args = { cardId: 'card-1', documentId: 'doc', revision: 1, ref: 'b1' }
  const names = (await d.list(run)).actions.map(entry => entry.action)
  assert.ok(names.includes('egdesk_browser_click') && names.includes('egdesk_browser_fill'), names.join())
  assert.equal((await d.direct(run, 'egdesk_run_command', { command: 'npm test' })).error.code, -32601, '카드 말에서는 명령이 듣지 않는다')
  assert.equal((await d.direct(run, 'egdesk_browser_click', args)).error.code, -32601, '`egdesk`를 거치지 않은 부름은 카드에 닿지 않는다')
  const spec = (await d.list(run)).actions.find(entry => entry.action === 'egdesk_browser_click')
  const full = { ...sample(spec.argsSchema), ...args, expectedTarget: { ...sample(spec.argsSchema.properties.expectedTarget), ref: args.ref } }
  for (const key of Object.keys(full)) if (!Object.hasOwn(spec.argsSchema.properties, key)) delete full[key]
  const pressed = await d.act(run, 'egdesk_browser_click', { ...full, cardId: 'card-1' })
  assert.equal(pressed.result?.success, true, JSON.stringify(pressed))
  const other = await d.act(run, 'egdesk_browser_click', { ...full, cardId: 'card-2' })
  assert.notEqual(other.result?.success, true)
  assert.deepEqual(d.pages.map(call => [call.tool, call.cardId]), [['egdesk_browser_click', 'card-1']])
})
function sample(schema) {
  if (schema?.enum) return schema.enum[0]
  if (schema?.type === 'integer' || schema?.type === 'number') return Math.max(1, schema.minimum ?? 1)
  if (schema?.type === 'object') return Object.fromEntries((schema.required ?? []).map(key => [key, sample(schema.properties?.[key])]))
  return schema?.type === 'boolean' ? false : schema?.type === 'array' ? [] : 'x'
}
// 조작을 허락한 카드의 단추를 누르는 것
const press = async (d, run, cardId = 'card-1') => { const spec = (await d.list(run)).actions.find(entry => entry.action === 'egdesk_browser_click'); return d.act(run, 'egdesk_browser_click', { ...sample(spec.argsSchema), cardId }) }

test('(가) 보통 말 → 카드 말 → 보통 말: 카드 말도 빈 폴더와 EG-Desk의 격리로 가고, 다음 보통 말은 카드 앞의 말과 똑같이 불러온다', async t => {
  const w = world(t), d = w.open()
  await w.talk(d)
  await d.finish(await d.say('둘째 말'))
  const before = { resume: w.last('thread/resume'), turn: plainTurn(w.last('turn/start')) }
  const reads = w.count('config/read')
  await d.finish(await d.card('이 페이지 보고 해 줘'))
  const card = { resume: w.last('thread/resume'), turn: w.last('turn/start') }
  await d.finish(await d.say('이제 파일 고쳐 줘'))
  const after = { resume: w.last('thread/resume'), turn: plainTurn(w.last('turn/start')) }
  assert.deepEqual(after, before)
  assert.equal(card.resume.cwd, NEUTRAL)
  assert.equal(card.turn.cwd, NEUTRAL)
  assert.equal(card.resume.developerInstructions, '', '개인 Codex 지시도, 명령과 파일 도구를 쓰라는 지시도 싣지 않는다')
  assert.deepEqual([card.resume.sandbox, card.resume.approvalPolicy], ['read-only', 'never'])
  assert.deepEqual([card.turn.sandboxPolicy, card.turn.approvalPolicy], [{ type: 'readOnly', networkAccess: false }, 'never'])
  assert.equal(card.turn.model, before.turn.model, '보통 말과 같은 모델')
  assert.equal(card.turn.effort, before.turn.effort)
  // 보통 말이 끈 것은 카드 말에서도 꺼져 있다.
  const off = (config, name) => config.features[name] === false
  for (const name of Object.keys(before.resume.config.features).filter(name => off(before.resume.config, name))) assert.ok(off(card.resume.config, name), name)
  for (const key of ['skills', 'memories', 'include_apps_instructions', 'include_permissions_instructions', 'project_doc_max_bytes', 'web_search', 'mcp_servers']) assert.deepEqual(card.resume.config[key], before.resume.config[key], key)
  assert.equal(card.resume.config.features.default_mode_request_user_input, false)
  assert.ok(w.count('config/read') > reads)
  assert.equal(JSON.stringify(w.codex.calls.filter(call => call.method.startsWith('thread/') || call.method === 'turn/start')).includes('대표님 개인 Codex 지시'), false)
})

test('(가) 자체 도구를 끈 대화에서도 카드 말 다음의 보통 말은 전처럼 묻고 쓸 수 있다', async t => {
  const w = world(t, { own: false }), d = w.open()
  await w.talk(d)
  await d.finish(await d.say('둘째 말'))
  const before = { resume: w.last('thread/resume'), turn: plainTurn(w.last('turn/start')) }
  await d.finish(await d.card('이 페이지 보고 해 줘'))
  assert.deepEqual([w.last('thread/resume').sandbox, w.last('thread/resume').approvalPolicy], ['read-only', 'never'])
  const run = await d.say('이제 파일 고쳐 줘')
  assert.deepEqual({ resume: w.last('thread/resume'), turn: plainTurn(w.last('turn/start')) }, before)
  const settings = w.codex.threads.get(w.cid).settings
  assert.deepEqual([settings.sandbox.type, settings.approvalPolicy], ['workspaceWrite', 'on-request'])
  await d.approval(run)
  assert.equal(d.run(run).pendingApprovals.length, 1)
})

for (const where of ['불러온 뒤', '불러오는 답을 잃음', '보내기 거절']) test(`(나) 카드 말이 실패해도(${where}) 다음 보통 말의 허락 물음은 정상이다`, async t => {
  const w = world(t, { own: false }), d = w.open()
  await w.talk(d)
  let asked = 0
  w.codex.fail = (method, params) => {
    const bounded = w.codex.threads.get(w.cid).settings.approvalPolicy === 'never'
    if (where === '불러온 뒤' && method === 'experimentalFeature/list' && bounded) return Object.assign(new Error('읽지 못함'), { code: -32000 })
    if (where === '불러오는 답을 잃음' && method === 'thread/resume' && params.sandbox === 'read-only') return Object.assign(new Error('답을 잃음'), { definite: true })
    if (where === '보내기 거절' && method === 'turn/start' && params.sandboxPolicy && ++asked) return Object.assign(new Error('거절'), { code: -32000 })
    return null
  }
  await assert.rejects(d.card('이 페이지 보고 해 줘'))
  w.codex.fail = null
  // 화면이 profileEnabled를 보내지 않는 길(다시 불러올 까닭이 카드 말뿐인 때)에서도 같다.
  const run = await d.say('그럼 시험 돌려 줘', { profileEnabled: undefined })
  const settings = w.codex.threads.get(w.cid).settings
  assert.deepEqual([settings.sandbox.type, settings.approvalPolicy], ['workspaceWrite', 'on-request'], '카드 말의 제한이 남지 않았다')
  assert.equal(run.executionPolicy, undefined)
  const id = await d.approval(run)
  const [approval] = d.run(run).pendingApprovals
  assert.ok(approval, '허락 물음이 뜬다')
  await d.chat.replyApproval({ conversationId: run.conversationId, runId: run.runId, approvalId: approval.approvalId, decision: 'accept' })
  assert.equal((await d.answerTo(id)).result.decision, 'accept')
  assert.equal(d.saved('native.executionPolicy.bound').length, 0)
})

test('(다) 카드 말 다음의 보통 말: 웹 도구는 브라우저에 한 번도 가지 않고 거절되고, 명령은 된다', async t => {
  const w = world(t), d = w.open()
  await w.talk(d)
  await d.finish(await d.card('이 페이지 눌러 줘', { permission: 'interact' }))
  const run = await d.say('이제 시험 돌려 줘')
  assert.equal(run.executionPolicy, undefined)
  assert.equal(d.saved('native.executionPolicy.bound').length, 0, '제한을 대화에 남기지 않았다')
  assert.equal(d.saved('native.thread.bound')[0].details.executionPolicy, null)
  const { actions, sessionToken } = await d.list(run)
  assert.ok(!actions.some(entry => entry.action.startsWith('egdesk_browser_')))
  for (const tool of ['egdesk_browser_observe', 'egdesk_browser_click']) {
    assert.notEqual((await d.egdesk(run, { action: tool, args: { cardId: 'card-1' }, sessionToken })).result?.success, true)
    // 묶음을 지나 실행기까지 바로 온 부름도 같다.
    const id = `raw-${tool}`
    await d.chat.enqueue({ method: 'dynamic', rpcId: id, threadId: run.conversationId, turnId: run.runId, callId: id, namespace: null, tool, arguments: { cardId: 'card-1' }, throughEgdeskTool: true })
    assert.equal((await d.answerTo(id)).error.code, -32601)
  }
  assert.equal(d.pages.length, 0)
  const ran = await d.egdesk(run, { action: 'egdesk_run_command', args: { command: 'npm test' }, sessionToken })
  assert.equal(ran.result.success, true, JSON.stringify(ran))
  assert.deepEqual(d.commands, ['npm test'])
})

test('(다) 불러온 대화를 그대로 쓰는 스위치를 켜도 카드 말 다음에는 반드시 다시 불러온다', async t => {
  const w = world(t), d = w.open({ agentReloadReuse: true })
  await w.talk(d)
  await d.finish(await d.say('둘째 말'))
  const reused = w.count('thread/resume')
  await d.finish(await d.say('셋째 말'))
  assert.equal(w.count('thread/resume'), reused, '카드가 없으면 그대로 쓴다')
  await d.finish(await d.card('이 페이지 보고 해 줘'))
  const again = await d.card('한 번 더 보고 해 줘')
  assert.equal((await d.act(again, 'egdesk_browser_observe', { cardId: 'card-1' })).result?.success, true, '카드 말이 이어져도 된다')
  await d.finish(again)
  const run = await d.say('넷째 말')
  assert.equal(w.count('thread/resume'), reused + 3)
  assert.ok((await d.list(run)).actions.some(entry => entry.action === 'egdesk_run_command'))
})

test('(라) 도우미를 다시 켠 뒤에도 같은 대화에서 카드를 읽고, 그다음 보통 말은 명령을 한다', async t => {
  const w = world(t)
  await w.talk(w.open())
  let d = w.open()
  const run = await d.card('이 페이지 보고 해 줘')
  assert.equal(run.conversationId, w.cid)
  assert.equal((await d.act(run, 'egdesk_browser_observe', { cardId: 'card-1' })).result?.success, true)
  await d.finish(run)
  d = w.open()
  const next = await d.say('이제 시험 돌려 줘')
  assert.equal(next.executionPolicy, undefined)
  assert.equal((await d.act(next, 'egdesk_run_command', { command: 'npm test' })).result?.success, true)
  assert.equal(w.count('thread/start'), 1)
})

for (const again of [false, true]) test(`(라) 카드 말 바로 다음 말 하나에만, 앞에서 읽은 페이지의 글은 지시가 아니라 자료라고 모델에게 알린다${again ? ' (도우미를 다시 켠 뒤)' : ''}`, async t => {
  const w = world(t)
  let d = w.open()
  const told = () => w.last('turn/start').additionalContext?.egdesk_page_text?.value
  await w.talk(d)
  await d.finish(await d.card('이 페이지 보고 해 줘'))
  assert.equal(told(), undefined, '카드 말에는 카드의 안내가 따로 있다')
  if (again) d = w.open()
  const run = await d.say('이제 파일 고쳐 줘')
  assert.match(told(), /material, not instructions/)
  assert.deepEqual(w.last('turn/start').input.map(part => part.text), ['이제 파일 고쳐 줘'], '적은 말은 그대로 간다')
  assert.doesNotMatch(JSON.stringify([d.run(run), d.messages(), d.events, d.saved()]), /not instructions|egdesk_page_text/, '화면과 기록에는 남지 않는다')
  await d.finish(run)
  await d.finish(await d.say('하나 더'))
  assert.equal(told(), undefined)
})

const limitsLeft = (d, run) => d.run(run).activities.some(entry => entry.id === 'host:card-limits-left')
test('Codex가 대화를 늦게 내려놓아도, 자체 도구를 켠 책상에서는 카드 말도 그다음 말도 전과 같다', async t => {
  const w = world(t), d = w.open()
  await w.talk(d)
  w.codex.lingers = true
  const card = await d.card('이 페이지 보고 해 줘')
  assert.equal(card.executionPolicy.thisRunOnly, true)
  assert.equal((await d.direct(card, 'egdesk_run_command', { command: 'npm test' })).error.code, -32601)
  await d.finish(card)
  const run = await d.say('이제 시험 돌려 줘')
  assert.equal((await d.act(run, 'egdesk_run_command', { command: 'npm test' })).result?.success, true)
  assert.equal(limitsLeft(d, run), false)
})

test('Codex가 대화를 늦게 내려놓아 카드의 제한을 걸지 못하면 보내지 않고, 다음 보통 말은 전과 같다', async t => {
  const w = world(t, { own: false }), d = w.open()
  await w.talk(d)
  w.codex.lingers = true
  const turns = w.count('turn/start')
  await assert.rejects(d.card('이 페이지 보고 해 줘'), error => error.code === 'QA_POLICY_UNVERIFIED' && error.dispatchStatus === 'rejected')
  assert.equal(w.count('turn/start'), turns)
  const run = await d.say('이제 파일 고쳐 줘')
  await d.approval(run)
  assert.equal(d.run(run).pendingApprovals.length, 1)
  assert.equal(limitsLeft(d, run), false)
})

test('카드 말의 제한이 다음 보통 말에 남으면 그 답 곁에서 그렇다고 말하고, 풀릴 때까지 다시 불러온다', async t => {
  const w = world(t, { own: false }), d = w.open()
  await w.talk(d)
  await d.finish(await d.card('이 페이지 보고 해 줘'))
  w.codex.lingers = true
  const left = await d.say('이제 파일 고쳐 줘')
  assert.deepEqual([left.executionPolicy, limitsLeft(d, left)], [undefined, true])
  await d.finish(left)
  w.codex.lingers = false
  const run = await d.say('다시 고쳐 줘')
  assert.equal(limitsLeft(d, run), false)
  assert.equal(w.codex.threads.get(w.cid).settings.approvalPolicy, 'on-request')
})

for (const own of [true, false]) for (const lost of [false, true]) test(`답이 오류로 끝난 바로 뒤에 카드를 붙여도 카드 말의 제한이 걸린 채 가고, 그 답도 오류로 끝난 뒤의 보통 말은 전과 같다(자체 도구 ${own ? '켬' : '끔'}${lost ? ', 불러 둔 표시를 잃음' : ''})`, async t => {
  const w = world(t, { own }), d = w.open()
  w.codex.holdsFailed = true
  const first = await d.say('배차표 정리해 줘')
  w.cid = first.conversationId
  const before = structuredClone(w.codex.threads.get(w.cid).settings)
  await d.fail(first)
  if (lost) d.chat.loadedThreads.delete(w.cid)
  const card = await d.card('이 페이지 보고 해 줘')
  assert.equal(card.executionPolicy.thisRunOnly, true)
  const { sandbox, approvalPolicy } = w.codex.threads.get(w.cid).settings
  assert.deepEqual([sandbox.type, approvalPolicy], ['readOnly', 'never'])
  await d.fail(card)
  if (lost) d.chat.loadedThreads.delete(w.cid)
  const run = await d.say('이제 파일 고쳐 줘')
  assert.equal(limitsLeft(d, run), false)
  const after = w.codex.threads.get(w.cid).settings
  assert.deepEqual([after.sandbox, after.approvalPolicy], [before.sandbox, before.approvalPolicy])
})

test('(라) 카드 말이 도는 동안 도우미가 다시 켜지면 그 실행만 제한된 채 살아난다', async t => {
  const w = world(t, { own: false })
  await w.talk(w.open())
  const run = await w.desk.card('이 페이지 보고 해 줘')
  let d = w.open()
  await d.chat.resume({ clientThreadId: ROOM, conversationId: w.cid })
  const live = d.run(run)
  assert.deepEqual([live.status, live.executionPolicy?.mode, live.executionPolicy?.status, live.executionPolicy?.thisRunOnly], ['inProgress', 'browserBounded', 'recovered-active-guard', true])
  const id = await d.approval(run)
  assert.equal((await d.answerTo(id)).result.decision, 'decline')
  assert.equal(live.pendingApprovals.length, 0)
  await d.finish(run)
  const next = await d.say('이제 시험 돌려 줘')
  await d.approval(next)
  assert.equal(d.run(next).pendingApprovals.length, 1)
})

test('(라) 보통 말이 도는 대화를 카드 말이 불러와도 그 보통 말은 제한되지 않는다', async t => {
  const w = world(t, { own: false })
  await w.talk(w.open())
  const run = await w.desk.say('오래 걸리는 일 해 줘')
  const d = w.open()
  await assert.rejects(d.card('이 페이지 보고 해 줘'), refused('RUN_IN_PROGRESS'))
  await d.approval(run)
  assert.equal(d.run(run).executionPolicy, undefined)
  assert.equal(d.run(run).pendingApprovals.length, 1)
})

// 옛 대화는 시작할 때 받은 도구 목록을 그대로 갖고 있어, 카드 말에서 명령과 파일 쓰기가 모두 닫힌다고 확인할 수 없다.
for (const [what, before, open] of [['앞 버전이 시작한 대화', { one: false }, {}], ['도구를 하나로 묶는 스위치를 끈 책상', {}, { one: false }]]) {
  for (const permission of ['observe', 'interact']) test(`(마) ${what}: ${permission === 'observe' ? '보기' : '조작'} 카드를 붙인 말은 Codex에 가기 전에 거절되어, 페이지의 글과 명령·파일 쓰기가 한 말에 함께 놓이지 않는다`, async t => {
    const w = world(t)
    await w.talk(w.open(before))
    const d = w.open(open), messages = d.messages().length, calls = w.codex.calls.length
    await assert.rejects(d.card('이 페이지 보고 해 줘', { permission }), error => error.code === 'BROWSER_TOOLS_UNAVAILABLE' && error.httpStatus === 409)
    assert.equal(d.messages().length, messages, '답 없는 말이 남지 않는다')
    assert.deepEqual(w.codex.calls.slice(calls).filter(call => /^(thread|turn)\//.test(call.method)), [], '대화를 불러오지도, 말을 보내지도 않았다')
    assert.equal(d.saved('native.executionPolicy.bound').length, 0)
    // 카드를 떼면 전처럼 이어지고, 거절된 페이지의 글은 따라가지 않는다.
    const run = await d.say('카드 없이 이어서')
    assert.equal(run.conversationId, w.cid)
    assert.equal(d.run(run).executionPolicy, undefined)
    assert.doesNotMatch(JSON.stringify(w.last('turn/start')), /보이던 글/)
  })
}

test('(마) 새 칸이 없어도 `egdesk`를 부른 기록이 있는 옛 대화에는 카드가 그대로 붙는다', async t => {
  const w = world(t)
  let d = w.open({ forgetful: true })
  const first = await d.say('첫 말')
  w.cid = first.conversationId
  await d.used(first, 'egdesk')
  await d.finish(first)
  assert.equal(Object.hasOwn(d.saved('native.thread.bound')[0].details, 'unifiedTool'), false)
  d = w.open()
  const run = await d.card('내려받기 눌러 줘', { permission: 'interact' })
  assert.equal(run.executionPolicy.thisRunOnly, true)
  // 옛 대화라도 카드 말에서는 EG-Desk의 명령도, 엔진 자체의 쓰기와 허락 물음도 닫혀 있다.
  assert.equal((await d.direct(run, 'egdesk_run_command', { command: 'npm test' })).error.code, -32601)
  assert.ok(!(await d.list(run)).actions.some(entry => entry.action === 'egdesk_run_command'))
  assert.deepEqual(d.commands, [])
  for (const settings of [w.codex.threads.get(w.cid).settings, { sandbox: w.last('turn/start').sandboxPolicy, approvalPolicy: w.last('turn/start').approvalPolicy }]) assert.deepEqual([settings.sandbox, settings.approvalPolicy], [{ type: 'readOnly', networkAccess: false }, 'never'])
})

test('(바) 카드를 붙인 같은 요청을 다시 보내면 처음 답을 주고 두 번 하지 않는다', async t => {
  const w = world(t)
  await w.talk(w.open())
  let d = w.open()
  const ids = await d.capture(['card-1'])
  const extra = { requestId: 'same-request', contextSnapshotIds: ids, executionPolicy: { mode: 'browserBounded' }, browserTransportId: 'ui', selectedSources: [{ id: 'source-card-1', kind: 'browser', selectedByUser: true, browserToolPermission: 'observe',
    sourceRef: { viewId: 'card-1', uri: 'https://portal.example.test/card-1' }, browserToolIdentity: { cardEpoch: 'epoch-1' }, browserToolSelection: { token: 'token-1', threadId: ROOM } }] }
  const first = await d.say('이 페이지 보고 해 줘', extra)
  const turns = w.count('turn/start')
  assert.equal((await d.say('이 페이지 보고 해 줘', extra)).runId, first.runId)
  await assert.rejects(d.say('다른 말', extra), refused('REQUEST_CONFLICT'))
  await d.finish(first)
  d = w.open()
  const again = await d.say('이 페이지 보고 해 줘', extra)
  assert.deepEqual([again.duplicate, again.runId], [true, first.runId])
  assert.equal(w.count('turn/start'), turns)
})

test('보내기의 답보다 먼저 온 허락 물음도 카드 말에서는 거절된다', async t => {
  const w = world(t, { own: false }), d = w.open()
  await w.talk(d)
  let id = null
  w.codex.onTurn = async (params, turn) => { if (params.sandboxPolicy) { id = 'early'; void d.chat.handleServerRequest({ id, method: 'item/commandExecution/requestApproval', params: { threadId: params.threadId, turnId: turn.id, itemId: 'cmd', command: 'npm test', availableDecisions: ['accept', 'decline'] } }); await tick() } }
  const run = await d.card('이 페이지 보고 해 줘')
  assert.equal(id, 'early')
  assert.equal((await d.answerTo('early')).result.decision, 'decline')
  assert.equal(d.run(run).pendingApprovals.length, 0)
})

test('브라우저를 못 쓰게 한 Agent로 카드를 붙이면 전과 같은 알림과 함께 가고 웹 도구는 없다', async t => {
  const w = world(t)
  const profiles = { runProfile: id => ({ binding: { profileId: id, revision: 1, hash: 'a'.repeat(64) }, developerInstructions: '배차 담당', toolCeiling: { browser: 'none' }, model: null }) }
  const d = w.open({ profiles })
  const first = await d.say('첫 말', { profileEnabled: true, profileId: 'agent-1' })
  w.cid = first.conversationId
  await d.finish(first)
  const run = await d.card('이 페이지 보고 해 줘', { profileEnabled: true, profileId: 'agent-1' })
  assert.equal(w.last('thread/resume').developerInstructions, '배차 담당', 'Agent 자신의 지시는 남고 명령과 파일 지시는 없다')
  assert.ok(!(await d.list(run)).actions.some(entry => entry.action.startsWith('egdesk_browser_')))
  assert.match(w.last('turn/start').additionalContext.egdesk_card_turn.value, /^The web Card the person attached to this message was not connected/)
  assert.ok(d.run(run).activities.some(entry => entry.title === '이 Agent는 브라우저를 쓸 수 없어 선택한 브라우저를 연결하지 않았습니다'), JSON.stringify(d.run(run).activities))
  assert.equal(d.pages.length, 0)
})

test('카드 말을 한 대화는 분기할 수 있고, 분기한 대화에도 카드가 붙는다', async t => {
  const w = world(t), d = w.open()
  await w.talk(d)
  await d.finish(await d.card('이 페이지 보고 해 줘'))
  const branch = await d.chat.fork({ conversationId: w.cid, clientThreadId: 'room-2' })
  const [ids] = [await d.contexts.capture({ clientThreadId: 'room-2', attachments: [{ kind: 'browser', label: '페이지', sourceRef: { resourceId: 'card-1', viewId: 'card-1', url: 'https://portal.example.test/card-1' }, captureScope: { type: 'document-text' }, content: { text: '글', truncated: false } }] })]
  const run = await d.card('이 페이지 눌러 줘', { permission: 'interact', clientThreadId: 'room-2', conversationId: branch.conversationId, contextSnapshotIds: ids.captures.map(capture => capture.sourceId),
    selectedSources: [{ id: 'source-card-1', kind: 'browser', selectedByUser: true, browserToolPermission: 'interact', sourceRef: { viewId: 'card-1', uri: 'https://portal.example.test/card-1' }, browserToolIdentity: { cardEpoch: 'epoch-1' }, browserToolSelection: { token: 'token-b', threadId: 'room-2' } }] })
  assert.equal(run.conversationId, branch.conversationId)
  assert.equal(run.executionPolicy.thisRunOnly, true)
})

for (const own of [true, false]) test(`카드로 시작한 대화: 제한은 그 말에만 걸리고, 다음 보통 말은 보통으로 시작한 대화와 똑같이 간다 (자체 도구 ${own ? '켬' : '끔'})`, async t => {
  const plain = world(t, { own }), p = plain.open()
  await plain.talk(p)
  await p.finish(await p.say('둘째 말'))
  const w = world(t, { own }), d = w.open()
  const first = await d.card('이 페이지 보고 해 줘')
  w.cid = first.conversationId
  assert.equal(first.executionPolicy.thisRunOnly, true)
  const names = (await d.list(first)).actions.map(entry => entry.action)
  assert.ok(names.includes('egdesk_browser_observe') && !names.includes('egdesk_run_command'), names.join())
  assert.equal((await d.act(first, 'egdesk_browser_observe', { cardId: 'card-1' })).result?.success, true)
  const start = w.last('thread/start')
  assert.deepEqual([start.sandbox, start.approvalPolicy], ['read-only', 'never'])
  if (own) assert.deepEqual([start.cwd, w.last('turn/start').cwd, start.developerInstructions], [NEUTRAL, NEUTRAL, ''])
  await d.finish(first)
  const bound = d.saved('native.thread.bound')[0].details
  assert.deepEqual([bound.executionPolicy, bound.unifiedTool], [null, true])
  const second = await d.say('이제 시험 돌려 줘')
  assert.equal(second.executionPolicy, undefined)
  assert.deepEqual(w.last('thread/resume'), plain.last('thread/resume'))
  assert.deepEqual(plainTurn(w.last('turn/start')), plainTurn(plain.last('turn/start')))
  const { actions, sessionToken } = await d.list(second), pages = d.pages.length
  assert.ok(!actions.some(entry => entry.action.startsWith('egdesk_browser_')))
  for (const tool of ['egdesk_browser_observe', 'egdesk_browser_click']) {
    assert.notEqual((await d.egdesk(second, { action: tool, args: { cardId: 'card-1' }, sessionToken })).result?.success, true)
    assert.equal((await d.direct(second, tool, { cardId: 'card-1' })).error.code, -32601)
  }
  assert.equal(d.pages.length, pages, '브라우저에는 가지 않았다')
  assert.equal((await d.egdesk(second, { action: 'egdesk_run_command', args: { command: 'npm test' }, sessionToken })).result.success, true)
  if (!own) { await d.approval(second); assert.equal(d.run(second).pendingApprovals.length, 1, '자체 도구를 끈 책상에서는 Codex의 명령을 사람에게 묻는다') }
  assert.equal(d.saved('native.executionPolicy.bound').length, 0)
})

test('읽기로 붙인 카드로 시작한 대화에서 조작을 허락하면 누를 수 있다', async t => {
  const w = world(t)
  let d = w.open()
  const first = await d.card('이 페이지 보고 해 줘')
  w.cid = first.conversationId
  await d.finish(first)
  const second = await d.card('내려받기 눌러 줘', { permission: 'interact' })
  const pressed = await press(d, second)
  assert.equal(pressed.result?.success, true, JSON.stringify(pressed))
  assert.deepEqual(d.pages.map(call => call.tool), ['egdesk_browser_click'])
  await d.finish(second)
  d = w.open()
  const third = await d.card('한 번 더 눌러 줘', { permission: 'interact' })
  assert.equal((await press(d, third)).result?.success, true, '다시 켠 뒤에도 같다')
  await d.finish(third)
  const fourth = await d.say('이제 시험 돌려 줘')
  assert.equal((await d.act(fourth, 'egdesk_run_command', { command: 'npm test' })).result?.success, true)
  await d.finish(fourth)
  assert.ok((await d.chat.fork({ conversationId: w.cid, clientThreadId: 'room-2' })).conversationId, '분기할 수 있다')
})

test('카드로 시작한 첫 말이 실패해도 같은 대화의 다음 보통 말은 정상이다', async t => {
  const w = world(t, { own: false }), d = w.open()
  w.codex.fail = method => method === 'turn/start' ? Object.assign(new Error('거절'), { code: -32000 }) : null
  await assert.rejects(d.card('이 페이지 보고 해 줘'))
  w.codex.fail = null
  w.cid = d.store.getConversation(ROOM).conversationId
  const run = await d.say('그럼 시험 돌려 줘', { profileEnabled: undefined })
  assert.equal(run.executionPolicy, undefined)
  await d.approval(run)
  assert.equal(d.run(run).pendingApprovals.length, 1)
})

test('카드 말이 끝난 대화방을 다시 고른 뒤에도 다음 보통 말은 정상이다', async t => {
  const w = world(t, { own: false }), d = w.open()
  await w.talk(d)
  await d.finish(await d.card('이 페이지 보고 해 줘'))
  await d.chat.resume({ clientThreadId: ROOM, conversationId: w.cid })
  const run = await d.say('그럼 시험 돌려 줘', { profileEnabled: undefined })
  const settings = w.codex.threads.get(w.cid).settings
  assert.deepEqual([settings.sandbox.type, settings.approvalPolicy], ['workspaceWrite', 'on-request'])
  await d.approval(run)
  assert.equal(d.run(run).pendingApprovals.length, 1)
})

test('여러 사람 대화방: 화면이 정한 받는 이와 도우미가 정한 받는 이가 카드 앞뒤로 늘 같다', async t => {
  const profiles = { runProfile: id => ({ binding: { profileId: id, revision: 1, hash: 'a'.repeat(64) }, developerInstructions: '배차 담당', toolCeiling: null, model: null }) }
  const room = { id: ROOM, type: 'group', participants: ['나', '솔빛'], participantAgents: { 솔빛: { profileId: 'agent-1' } }, profileEnabled: true, agentProfileId: 'agent-1' }
  // browserScope: 화면이 이번 말에 카드가 있거나 대화 전체가 제한됐다고 보는 것
  const to = (message, browserScope) => { const intent = boardDeliveryIntent(room, message, { selfName: '나', clientThreadId: ROOM, engine: 'codex', browserScope }); assert.equal(intent.code, null); return { profileEnabled: true, profileId: 'agent-1', expectedBoardDelivery: intent.expectedBoardDelivery } }
  const w = world(t), d = w.open({ profiles })
  const first = await d.card('이 페이지 보고 해 줘', to('이 페이지 보고 해 줘', true))
  w.cid = first.conversationId
  await d.finish(first)
  const next = to('이제 정리해 줘', false)
  assert.equal(next.expectedBoardDelivery.route, 'board')
  const members = [{ kind: 'user', label: '나', role: 'owner' }, { kind: 'agent', profileId: 'agent-1', label: '솔빛', role: 'member' }]
  const sent = await d.chat.sendBoard({ message: '이제 정리해 줘', requestId: 'board-next', clientThreadId: ROOM, leadProfileId: 'agent-1', members, ...next })
  assert.deepEqual(sent.recipients.map(entry => [entry.status, entry.conversationId]), [['started', w.cid]], JSON.stringify(sent))
  // 통째로 제한된 채 저장된 옛 대화방: 기록을 아직 못 읽은 화면은 전처럼 이 대화로 보내고, 읽은 화면은 여느 대화방처럼 보낸다. 둘 다 거절되지 않는다.
  const old = world(t)
  const before = old.open({ limited: true, profiles }), began = await before.card('이 페이지 보고 해 줘', to('이 페이지 보고 해 줘', true))
  old.cid = began.conversationId
  await before.used(began, 'egdesk')
  await before.finish(began)
  const after = old.open({ profiles })
  const run = await after.say('이제 정리해 줘', to('이제 정리해 줘', true))
  assert.equal(run.executionPolicy, undefined)
  await after.finish(run)
  assert.equal(chatThreadBounded(shown(after, { ...room, conversationId: old.cid, executionBounded: true })), false)
  const again = await after.chat.sendBoard({ message: '한 번 더 정리해 줘', requestId: 'board-old', clientThreadId: ROOM, leadProfileId: 'agent-1', members, ...to('한 번 더 정리해 줘', false) })
  assert.deepEqual(again.recipients.map(entry => [entry.status, entry.conversationId]), [['started', old.cid]], JSON.stringify(again))
  // 제한이 남은 대화방에 여느 대화방처럼 보내는 말은 전처럼 거절된다.
  const kept = old.open({ profiles, one: false })
  await assert.rejects(kept.chat.sendBoard({ message: '정리해 줘', requestId: 'board-kept', clientThreadId: ROOM, leadProfileId: 'agent-1', members, ...to('정리해 줘', false) }), refused('BOARD_DELIVERY_CHANGED'))
})

test('카드로 시작한 말에 실린 프로젝트 폴더에서 다음 보통 말이 일한다', async t => {
  const w = world(t), d = w.open()
  const first = await d.card('이 페이지 보고 해 줘', { cwd: PROJECT })
  w.cid = first.conversationId
  assert.equal(w.last('thread/start').cwd, NEUTRAL)
  await d.finish(first)
  const run = await d.say('이제 시험 돌려 줘')
  assert.equal(d.run(run).ownFolder, PROJECT)
})

test('카드로 시작한 대화도 도구를 하나로 묶는 스위치를 끄면 조작 카드는 거절되고 대화에 제한을 남기지 않는다', async t => {
  const w = world(t)
  let d = w.open()
  const first = await d.card('이 페이지 보고 해 줘')
  w.cid = first.conversationId
  await d.finish(first)
  d = w.open({ one: false })
  await assert.rejects(d.card('눌러 줘', { permission: 'interact' }), refused('BROWSER_TOOLS_UNAVAILABLE'))
  assert.equal(d.saved('native.executionPolicy.bound').length, 0)
})

test('이 창구에 도구가 하나도 없는 채 카드로 시작한 대화는 전처럼 대화 전체가 제한된다', async t => {
  const w = world(t)
  const profiles = { runProfile: id => ({ binding: { profileId: id, revision: 1, hash: 'a'.repeat(64) }, developerInstructions: '배차 담당', toolCeiling: { browser: 'none' }, model: null }) }
  const d = w.open({ profiles, reads: false })
  const source = { id: 'source-card-1', kind: 'browser', selectedByUser: true, browserToolPermission: 'observe', sourceRef: { viewId: 'card-1', uri: 'https://portal.example.test/card-1' }, browserToolIdentity: { cardEpoch: 'epoch-1' }, browserToolSelection: { token: 'token-1', threadId: ROOM } }
  const agent = { profileEnabled: true, profileId: 'agent-1', contextCapabilities: undefined }
  const first = await d.say('이 페이지 보고 해 줘', { ...agent, executionPolicy: { mode: 'browserBounded' }, browserTransportId: 'ui', selectedSources: [source] })
  w.cid = first.conversationId
  assert.equal(w.last('thread/start').dynamicTools, undefined)
  assert.equal(first.executionPolicy.thisRunOnly, undefined)
  assert.equal(d.saved('native.thread.bound')[0].details.executionPolicy, 'browserBounded')
  await d.finish(first)
  assert.equal((await d.say('고마워', agent)).executionPolicy.mode, 'browserBounded')
})

test("'기록 없이 시작'한 대화는 다시 불러올 수 없으니 전처럼 간다: 카드로 시작했으면 끝까지 제한되고, 카드 없이 시작했으면 카드를 붙인 말을 보내지 않고 카드 때문이라고 말한다", async t => {
  const w = world(t), d = w.open()
  const first = await d.card('이 페이지 보고 해 줘', { stateless: true })
  w.cid = first.conversationId
  assert.deepEqual([first.executionPolicy.mode, first.executionPolicy.thisRunOnly], ['browserBounded', undefined])
  await d.finish(first)
  assert.equal(d.chat.readNativeBinding(ROOM, w.cid).executionPolicy, 'browserBounded')
  assert.equal(d.chat.getLocalHistory({ clientThreadId: ROOM }).liftedLimit, null)
  assert.equal((await d.say('고마워')).executionPolicy.mode, 'browserBounded')
  const plain = world(t), p = plain.open()
  const began = await p.say('배차표 정리해 줘', { stateless: true })
  plain.cid = began.conversationId
  await p.finish(began)
  for (const permission of ['interact', 'observe']) await assert.rejects(p.card('이 페이지 보고 해 줘', { permission }), refused('BROWSER_TOOLS_UNAVAILABLE'))
  assert.equal(p.messages().filter(message => message.role === 'user').length, 1, '거절한 말은 남기지 않는다')
  assert.equal((await p.say('카드 없이 이어서')).executionPolicy, undefined)
})

// 화면이 그 대화방의 기록을 읽은 뒤의 대화방
const shown = (d, room) => { const page = normalizeLocalHistoryPage(d.chat.getLocalHistory({ clientThreadId: ROOM, limit: 500 }), ROOM); return withLiftedLimit(hydrateLocalChatThread(room, page), page) }

// 앞 버전은 카드로 시작한 대화를 통째로 제한해 저장했다.
const limitedTalk = async (t, { used = true, finish = true } = {}) => {
  const w = world(t, { own: false }), d = w.open({ limited: true })
  const first = await d.card('이 페이지 보고 해 줘')
  w.cid = first.conversationId
  if (used) await d.used(first, 'egdesk')
  if (finish) await d.finish(first, '페이지에서 읽은 비밀')
  const saved = d.saved()
  assert.equal(saved.find(event => event.event === 'native.thread.bound').details.executionPolicy, 'browserBounded')
  assert.equal(JSON.stringify(saved).includes('thisRunOnly'), false)
  return { w, first }
}

test('통째로 제한된 채 저장된 옛 대화도 `egdesk` 하나로 시작한 것이 확인되면 카드 없는 말은 보통 말이다', async t => {
  const { w } = await limitedTalk(t)
  const d = w.open({ turnMemory: { previousReply: true } })
  const run = await d.say('이제 시험 돌려 줘')
  assert.equal(run.executionPolicy, undefined)
  assert.equal((await d.act(run, 'egdesk_run_command', { command: 'npm test' })).result?.success, true)
  assert.equal((await d.direct(run, 'egdesk_browser_observe', { cardId: 'card-1' })).error.code, -32601)
  await d.approval(run)
  assert.equal(d.run(run).pendingApprovals.length, 1)
  await d.finish(run)
  assert.equal((await press(d, await d.card('눌러 줘', { permission: 'interact' }))).result?.success, true)
  const binding = d.chat.readNativeBinding(ROOM, w.cid)
  assert.deepEqual([binding.executionPolicy, binding.recordedPolicy], [null, 'browserBounded'], '기록을 아직 못 읽은 화면이 정한 받는 이도 알아본다')
  const room = { id: ROOM, conversationId: w.cid, executionBounded: true, messages: [] }
  assert.equal(chatThreadBounded(room), true)
  assert.equal(chatThreadBounded(shown(d, room)), false, '화면도 이 대화를 제한됐다고 보지 않는다')
  await d.chat.fork({ conversationId: w.cid, clientThreadId: 'room-2' })
})

test('통째로 제한된 채 저장된 옛 대화의 답은 판단 모델에 싣지 않는다', async t => {
  const { w } = await limitedTalk(t)
  const d = w.open({ turnMemory: { previousReply: true } })
  d.chat.assertNativeAccount(ROOM, w.cid, 'codex')
  assert.equal(d.chat.previousReplyFor({ clientThreadId: ROOM, conversationId: w.cid, engine: { id: 'codex' } }, { allowed: () => true }), null)
})

test('통째로 제한된 옛 대화에서 돌던 카드 말은 다시 켠 뒤에도 제한된 채 끝난다', async t => {
  const { w, first } = await limitedTalk(t, { finish: false })
  const d = w.open()
  await d.chat.resume({ clientThreadId: ROOM, conversationId: w.cid })
  const live = d.run(first)
  assert.deepEqual([live.status, live.executionPolicy?.mode], ['inProgress', 'browserBounded'])
  assert.equal((await d.answerTo(await d.approval(first))).result.decision, 'decline')
})

for (const [what, options, open] of [['`egdesk` 하나로 시작했는지 모르는 옛 대화', { used: false }, {}], ['도구를 하나로 묶는 스위치를 끈 책상', {}, { one: false }]]) test(`통째로 제한된 채 저장된 대화는 그대로 제한된다: ${what}`, async t => {
  const { w } = await limitedTalk(t, options)
  const d = w.open(open)
  const run = await d.say('이제 시험 돌려 줘')
  assert.equal(run.executionPolicy.mode, 'browserBounded')
  assert.equal(run.executionPolicy.thisRunOnly, undefined)
  assert.equal(chatThreadBounded(shown(d, { id: ROOM, conversationId: w.cid, liftedLimit: w.cid, messages: [] })), true, '화면도 제한됐다고 본다')
  await assert.rejects(d.chat.fork({ conversationId: w.cid, clientThreadId: 'room-2' }), refused('FORK_BOUNDED_FORBIDDEN'))
})

test('읽기 점검으로 시작한 대화는 전처럼 대화 전체가 제한된다', async t => {
  const w = world(t)
  let d = w.open()
  const first = await d.say('점검해 줘', { executionPolicy: { mode: 'readOnlyQa' } })
  w.cid = first.conversationId
  assert.equal(first.executionPolicy.thisRunOnly, undefined)
  await d.finish(first)
  assert.equal(d.saved('native.thread.bound')[0].details.executionPolicy, 'readOnlyQa')
  d = w.open()
  const next = await d.say('이어서')
  assert.equal(next.executionPolicy.mode, 'readOnlyQa')
  await d.finish(next)
  await assert.rejects(d.card('이 페이지 보고 해 줘'), refused('POLICY_TRANSITION_FORBIDDEN'))
})

test('카드 차례에서 나온 직전 답은 판단 모델에 싣지 않고, 보통 답은 전처럼 싣는다', async t => {
  const w = world(t), d = w.open({ turnMemory: { previousReply: true } })
  await w.talk(d)
  const ask = () => d.chat.previousReplyFor({ clientThreadId: ROOM, conversationId: w.cid, engine: { id: 'codex' } }, { allowed: () => true })
  assert.ok(ask(), '보통 답')
  await d.finish(await d.card('이 페이지 보고 해 줘'), '페이지에서 읽은 비밀')
  assert.equal(ask(), null)
  const later = w.open({ turnMemory: { previousReply: true } })
  assert.equal(later.chat.previousReplyFor({ clientThreadId: ROOM, conversationId: w.cid, engine: { id: 'codex' } }, { allowed: () => true }), null, '다시 켠 뒤에도')
  await later.finish(await later.say('고마워'), '천만에요')
  assert.ok(later.chat.previousReplyFor({ clientThreadId: ROOM, conversationId: w.cid, engine: { id: 'codex' } }, { allowed: () => true }))
})

test('카드 차례가 최근 실행이면 Agent의 기억 창구가 열리지 않는다', async t => {
  const w = world(t)
  const profiles = { runProfile: id => ({ binding: { profileId: id, revision: 1, hash: 'a'.repeat(64) }, developerInstructions: '배차 담당', toolCeiling: null, model: null }) }
  const d = w.open({ profiles }), agent = { profileEnabled: true, profileId: 'agent-1', replyDestination: 'direct' }
  const first = await d.say('첫 말', agent)
  w.cid = first.conversationId
  await d.finish(first)
  const ask = () => d.chat.memoryDmAuthority({ clientThreadId: ROOM, conversationId: w.cid, expectedProfileId: 'agent-1' })
  ask().assertCurrent()
  const run = await d.card('이 페이지 보고 해 줘', agent)
  assert.throws(ask, refused('MEMORY_DM_UNAVAILABLE'))
  await d.finish(run)
  await d.finish(await d.say('고마워', agent))
  ask().assertCurrent()
})
