// Flag EGDESK_WIKI_AGENT_READ (default off): what an Agent's work left behind (files, commands, web pages) goes to that Agent's own memory, and a one-to-one conversation with
// that Agent reads it before the answer. Real file adapter, wiki store, event bus and chat runtime; only the engine and the Decision model are fakes.
// 1) another conversation with the same Agent knows it, another Agent does not  2) a project taken back, or a source that may not be read, is gone at once
// 3) two Agents with the same project each keep and read their own  4) a plain Codex conversation neither reads nor writes an Agent's memory  5) off: nothing differs
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createAgentWikiRuntime } from './agent-wiki-runtime.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { createWorkflowEventBus } from './egdesk-event-bus.mjs'
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from './egdesk-file-http.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { createWikiAgentMemory, directAgentOf, programOf, wikiAgentReadOn, wikiOfEveryAgent } from './egdesk-wiki-agent-read.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const OWNER = 'egdesk-local'
const clone = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))
const KEY = 'egdesk_decision_context'

// Says yes to every catalog row that holds the word it was given, and no to everything else.
function pickingClient(state) {
  const requests = []
  return {
    requests, model: 'gpt-6-luna',
    async decide(request) {
      requests.push(request)
      await state.during?.()
      const catalog = request.input.flatMap(part => (Array.isArray(part.content) ? part.content : [])).map(part => part.text).find(text => text?.startsWith('Catalog:')) ?? ''
      const rows = catalog.split('\n').filter(line => /^#?\d+/.test(line.trim()) || line.includes('id='))
      const answers = {}
      for (const question of request.questions) {
        if (question.type === 'choice') { const value = question.choices[0].value; answers[question.name] = { type: 'choice', choice: value, confidence: 0.9, probabilities: [{ value, probability: 0.9 }] } }
        else {
          const index = /^rel_(\d+)$/.exec(question.name)?.[1]
          answers[question.name] = { type: 'predicate', probability: index !== undefined && state.word && (rows[Number(index)] ?? '').includes(state.word) ? 0.97 : 0.02 }
        }
      }
      return { answers, model: 'gpt-6-luna', usage: { inputTokens: 10 }, latencyMs: 1 }
    },
  }
}

async function rig(t, { on = true, openProjects = open => open() } = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-wiki-agent-read-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const dirs = {}
  for (const key of ['quote', 'wiring']) { dirs[key] = path.join(base, key); await fs.mkdir(dirs[key]) }
  let clock = Date.parse('2026-12-25T06:20:00Z') // a Friday afternoon in Seoul
  const now = () => (clock += 5)
  const roots = []
  let memory = null
  const files = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(base, 'drafts'), localOwnerScope: OWNER, agentProjects: true,
    resolveRootSelection: async ({ selectionId }) => dirs[selectionId] ?? null,
    onRootRegistered: root => { roots.push(root); memory?.noteRoot(root) },
  })
  t.after(() => files.close())
  const store = openChatStore({ dataDir: path.join(base, 'chat'), ownerScope: 'owner' })
  t.after(() => store.close())
  const profileDir = createPrivateQaTempDirectory('egdesk-wiki-agent-read-profiles-')
  const profiles = openProfileStore({ dataDir: profileDir, ownerHash: 'owner' })
  t.after(() => { profiles.close(); return fs.rm(profileDir, { recursive: true, force: true }) })
  const makeAgent = name => {
    const draft = profiles.createDraft({ name, avatar: { kind: 'initial', value: name[0] }, role: '담당', personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.', model: { engine: 'codex' } })
    profiles.activate(draft.id, 1, null)
    return draft.id
  }
  const jian = makeAgent('지안'), doyun = makeAgent('도윤')

  const calls = []
  let seq = 0
  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      calls.push({ method, params: clone(params ?? {}) })
      const readOnly = params?.sandbox === 'read-only'
      const thread = id => ({ thread: { id, turns: [] }, cwd: params?.cwd || path.join(base, 'elsewhere'), sandbox: { type: readOnly ? 'readOnly' : 'workspaceWrite', networkAccess: !readOnly }, approvalPolicy: params?.approvalPolicy || 'on-request' })
      if (method === 'thread/start') return thread(`codex-t-${++seq}`)
      if (method === 'thread/resume') return thread(params.threadId)
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method === 'turn/start') return { turn: { id: `codex-turn-${++seq}`, status: 'inProgress', items: [] } }
      if (method === 'config/read') return { config: { sandbox_mode: 'workspace-write' }, layers: [] }
      if (method === 'experimentalFeature/list') return { data: ['shell_tool', 'browser_use', 'browser_use_external', 'computer_use'].map(name => ({ name, enabled: !(params?.threadId && name === 'shell_tool'), stage: 'stable' })), nextCursor: null }
      if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
      throw new Error(`unexpected codex method: ${method}`)
    },
    respond: () => true, getThreadDelete: () => true,
  })

  const wiki = createAgentWikiRuntime({ dataDir: base, now })
  t.after(() => wiki.close())
  const bus = createWorkflowEventBus({ now })
  t.after(() => bus.close())
  const picks = { word: null }
  const client = pickingClient(picks)
  const collected = []
  let chat = null
  if (on) {
    memory = createWikiAgentMemory({
      wiki: () => wiki, now,
      openProjects: () => openProjects(() => files.openAgentProjectReader({ ownerScope: OWNER })),
      roomOf: run => ({ board: chat.isSavedBoardTarget(run.clientThreadId), folders: [chat.ownFolders.get(run.conversationId), chat.threads.get(run.conversationId)?.cwd], projectId: chat.store.getConversation(run.clientThreadId)?.project?.projectId ?? null }),
    })
    t.after(() => memory.close())
    memory.attach(bus, { owner: OWNER })
  } else wiki.attachWorkflowEventBus(bus, { owner: OWNER })

  chat = new CodexChatRuntime({
    engines: [codex], store, requireStore: true, profiles, now,
    getOwnerKey: () => 'codex:owner', getThreadDelete: () => true, verifyFile: async () => null,
    resolveProjectWorkspace: scope => files.resolveProjectWorkspace({ ...scope, ownerScope: OWNER }),
    agentProjects: {
      inspect: args => files.inspectAgentProject({ ...args, ownerScope: OWNER }),
      bindRoom: args => files.bindAgentProjectRoom({ ...args, ownerScope: OWNER }),
      unbindRoom: args => files.unbindAgentProjectRoom({ ...args, ownerScope: OWNER }),
    },
    emit: () => {}, emitLegacy: () => {},
    decisionContext: {
      mode: () => 'on', configured: () => true, client, budgetMs: 5000,
      collect: async ({ body, context, memoryEvidenceFor, speech }) => {
        const out = await collectDecisionCandidates({ body, memoryEvidenceFor, speech, clientThreadId: context.clientThreadId, excludeMessageId: context.localMessageId, chatStore: store,
          ...(memory ? { agentMemory: () => memory.candidates({ agentId: directAgentOf({ body, context, boardRoom: chat.isSavedBoardTarget(context.clientThreadId) }), message: body?.message }) } : {}) })
        collected.push(out)
        return out.candidates
      },
    },
  })
  if (memory) { // as the bridge does it
    const emitEvent = chat.emitEvent
    chat.emitEvent = event => { emitEvent(event); memory.onChatEvent(event) }
  }
  chat.setConnection('codex', true)
  const drain = async () => { await chat.queue; await tick(); await chat.queue }
  t.after(drain)

  const post = async (pathname, body) => {
    const res = await files.dispatch({ method: 'POST', pathname, ownerScope: OWNER, body })
    assert.equal(res.status, 200, JSON.stringify(res))
    return res.body.result
  }
  const entrust = (agentId, selectionId, title) => post(EGDESK_FILE_ENDPOINTS.entrustProject, { agentId, selectionId, title })
  const withdraw = (agentId, projectId) => post(EGDESK_FILE_ENDPOINTS.withdrawProject, { agentId, projectId })
  const room = async (agentId, projectId) => (await chat.ensureAgentProjectRoom({ agentId, projectId })).thread.clientThreadId
  const starts = () => calls.filter(call => call.method === 'turn/start')
  // send() answers before the native turn starts.
  const say = async body => {
    const before = starts().length
    const sent = await chat.send({ ...body, ...(body.profileId ? { replyDestination: 'direct' } : {}) })
    for (let i = 0; i < 300 && starts().length === before; i++) await new Promise(resolve => setTimeout(resolve, 10))
    await drain()
    return { ...sent, given: starts().at(-1).params.additionalContext?.[KEY]?.value ?? '' }
  }
  const item = (sent, value) => chat.handleNotification({ method: 'item/completed', params: { threadId: sent.conversationId, turnId: sent.runId, item: value } })
  const finish = async sent => {
    await item(sent, { id: `reply-${++seq}`, type: 'agentMessage', phase: 'final_answer', text: '정리했습니다.' })
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: sent.conversationId, turnId: sent.runId, turn: { id: sent.runId, status: 'completed', items: [] } } })
    await drain()
  }
  const settle = async () => { await bus.flush(); await memory?.flush() }
  const rootOf = folder => roots.findLast(root => root.absolutePath === folder)?.rootId
  const changed = async (folder, relativePath) => { assert.ok(rootOf(folder), 'the folder is connected'); bus.publish({ topic: 'file.changed', owner: OWNER, payload: { rootId: rootOf(folder), relativePath, change: 'change' } }); await settle() }
  const titles = agentId => (existsSync(path.join(base, 'agent-wiki', `${agentId}.sqlite`)) ? wiki.getStore(agentId).listWikiIndex({}).items.map(row => row.title) : [])
  const bodies = agentId => wiki.getStore(agentId).listWikiIndex({}).items.map(row => JSON.parse(wiki.getStore(agentId).getEvent(row.id).body))
  return { base, dirs, files, chat, store, wiki, bus, memory, client, picks, collected, jian, doyun, entrust, withdraw, room, say, item, finish, changed, settle, titles, bodies, rootOf,
    advance: ms => { clock += ms }, at: () => clock }
}

test('장면 1: 지안이 한 대화에서 바꾼 파일을 지안의 다른 대화는 알고, 도윤은 모른다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  const wiring = await r.entrust(r.jian, 'wiring', '배선')
  const work = await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '견적서 3차를 고쳐 줘.' })
  await r.changed(r.dirs.quote, '견적서_3차.xlsx')
  await r.finish(work)

  assert.deepEqual(r.titles(r.jian), ['파일 변경: 견적서_3차.xlsx'])
  assert.deepEqual(r.titles('agent-main'), [], '지안의 일은 공용에 남지 않는다')
  assert.deepEqual(r.bodies(r.jian)[0].work, { agentProfileId: r.jian, projectId: quote.projectId, conversationId: work.conversationId, clientThreadId: work.clientThreadId })

  r.advance(3 * 86400_000)
  r.picks.word = '견적서_3차'
  const later = await r.say({ clientThreadId: await r.room(r.jian, wiring.projectId), profileId: r.jian, message: '금요일에 하던 것 어디까지 했지?' })
  assert.match(later.given, /파일 변경: 견적서_3차\.xlsx/)
  assert.match(later.given, /2026-12-25 \(금요일\) 15:20/)
  assert.match(later.given, /프로젝트: 견적/)
  assert.match(later.given, /time=past/)
  assert.match(later.given, /파일 안의 내용은 이 기록에 없습니다/)
  await r.finish(later)

  const other = await r.say({ clientThreadId: 'thread-doyun', profileId: r.doyun, message: '금요일에 하던 것 어디까지 했지?' })
  assert.doesNotMatch(other.given, /견적서_3차/)
  assert.equal(r.collected.at(-1).sources.agentMemory, 0)
  assert.equal(existsSync(path.join(r.base, 'agent-wiki', `${r.doyun}.sqlite`)), false, '읽기만으로 저장소를 만들지 않는다')
})

test('장면 2: 프로젝트를 거두거나 출처를 볼 수 없게 하면 그 순간부터 안 보이고, 고른 뒤 보내기 전에 거두어도 나가지 않는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  const wiring = await r.entrust(r.jian, 'wiring', '배선')
  const work = await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '견적서를 고쳐 줘.' })
  await r.changed(r.dirs.quote, '견적서_3차.xlsx')
  await r.item(work, { id: 'cmd-1', type: 'commandExecution', status: 'completed', command: 'npm test', cwd: r.dirs.quote, exitCode: 0 })
  await r.settle()
  await r.finish(work)
  const list = () => r.memory.candidates({ agentId: r.jian, message: '견적 어디까지 했지?' })
  const before = await list()
  assert.deepEqual(before.map(row => row.title).sort(), ['명령 끝남: npm (code=0)', '파일 변경: 견적서_3차.xlsx'])
  assert.ok(before.every(row => row.mayRead() === true))

  await r.withdraw(r.jian, quote.projectId)
  assert.ok(before.every(row => row.mayRead() === false), '이미 고른 것도 보내기 직전 확인에서 막힌다')
  assert.deepEqual(await list(), [], '그 프로젝트에서 한 명령도 함께 안 보인다')
  r.picks.word = '견적서_3차'
  const later = await r.say({ clientThreadId: await r.room(r.jian, wiring.projectId), profileId: r.jian, message: '견적서_3차 어디까지 했지?' })
  assert.doesNotMatch(later.given, /견적서_3차/)
  await r.finish(later)

  // Taken back while the Decision model is still choosing: chosen, but not sent.
  await r.entrust(r.jian, 'quote', '견적')
  const roomWiring = later.clientThreadId
  const seen = await r.say({ clientThreadId: roomWiring, conversationId: later.conversationId, profileId: r.jian, message: '견적서_3차 어디까지 했지?' })
  assert.match(seen.given, /견적서_3차\.xlsx/)
  await r.finish(seen)
  r.picks.during = () => r.withdraw(r.jian, quote.projectId)
  const between = await r.say({ clientThreadId: roomWiring, conversationId: later.conversationId, profileId: r.jian, message: '견적서_3차 어디까지 했지?' })
  assert.ok(r.collected.at(-1).candidates.some(row => row.title.includes('견적서_3차')), '고를 때는 있었다')
  assert.doesNotMatch(between.given, /견적서_3차\.xlsx/)
  r.picks.during = null
  await r.finish(between)

  const again = await r.entrust(r.jian, 'quote', '견적')
  assert.equal(again.projectId, quote.projectId)
  const back = (await list()).find(row => row.title.startsWith('파일 변경'))
  assert.equal(back.mayRead(), true, '다시 맡기면 다시 안다')
  r.wiki.revokeSourceAcl({ sourcePattern: `file://${r.rootOf(r.dirs.quote)}/*`, agentId: r.jian })
  assert.equal(back.mayRead(), false)
  assert.equal(await back.loadText(), null)
  assert.ok(!(await list()).some(row => row.title.startsWith('파일 변경')))
})

test('장면 3: 두 Agent가 같은 프로젝트를 맡으면 각자 자기 기억에 남고, 일하지 않은 쪽 기록에는 남의 대화가 없다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  const same = await r.entrust(r.doyun, 'quote', null)
  assert.equal(same.projectId, quote.projectId)
  const work = await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '견적서를 고쳐 줘.' })
  await r.changed(r.dirs.quote, '견적서_3차.xlsx')
  await r.finish(work)
  assert.equal(r.bodies(r.jian)[0].work.conversationId, work.conversationId)
  assert.deepEqual(r.bodies(r.doyun)[0].work, { agentProfileId: r.doyun, projectId: quote.projectId })
  assert.match(await (await r.memory.candidates({ agentId: r.jian, message: '' }))[0].loadText(), /그때 이 Agent가 이 폴더에서 일하고 있었습니다/)
  assert.match(await (await r.memory.candidates({ agentId: r.doyun, message: '' }))[0].loadText(), /누가 바꿨는지는 기록에 없습니다/)

  await r.withdraw(r.doyun, quote.projectId)
  assert.deepEqual(await r.memory.candidates({ agentId: r.doyun, message: '' }), [])
  assert.equal((await r.memory.candidates({ agentId: r.jian, message: '' })).length, 1, '한쪽에서 거두어도 다른 쪽은 그대로다')
})

test('장면 4: 기본 Codex 대화는 Agent의 기억을 읽지도 쓰지도 않는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  const work = await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '견적서를 고쳐 줘.' })
  await r.changed(r.dirs.quote, '견적서_3차.xlsx')
  await r.finish(work)
  r.advance(60_000)

  r.picks.word = '견적서_3차'
  const plain = await r.say({ clientThreadId: 'thread-plain', message: '견적서_3차 어디까지 했지?' })
  assert.doesNotMatch(plain.given, /견적서_3차\.xlsx/)
  assert.equal(r.collected.at(-1).sources.agentMemory, 0)
  await r.item(plain, { id: 'cmd-p', type: 'commandExecution', status: 'completed', command: 'npm test', cwd: r.dirs.quote, exitCode: 0 })
  r.chat.threads.get(plain.conversationId).cwd = r.dirs.quote // it works in that folder
  await r.changed(r.dirs.quote, '기본대화가_고친_파일.txt')
  assert.deepEqual(r.titles(r.jian), ['파일 변경: 견적서_3차.xlsx'])
  assert.deepEqual(r.titles('agent-main'), ['파일 변경: 기본대화가_고친_파일.txt'], '지금처럼 공용에 남는다')
  await r.finish(plain)

  // Nobody at work: the folder's Agent has it, without saying who did it.
  r.advance(60_000)
  await r.changed(r.dirs.quote, '사람이_고친_파일.txt')
  assert.ok(r.titles(r.jian).includes('파일 변경: 사람이_고친_파일.txt'))
  assert.equal(r.bodies(r.jian).at(-1).work.conversationId, undefined)
})

test('장면 5: 스위치가 꺼져 있으면 모으는 후보, 저장되는 글자, 물어보는 글이 모두 지금과 같다', async t => {
  assert.equal(wikiAgentReadOn({}), false)
  assert.equal(wikiAgentReadOn({ EGDESK_WIKI_AGENT_READ: '1' }), false)
  assert.equal(wikiAgentReadOn({ EGDESK_WIKI_AGENT_READ: 'on' }), true)
  const r = await rig(t, { on: false })
  const quote = await r.entrust(r.jian, 'quote', '견적')
  const work = await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '견적서를 고쳐 줘.' })
  await r.changed(r.dirs.quote, '견적서_3차.xlsx')
  await r.item(work, { id: 'cmd-1', type: 'commandExecution', status: 'completed', command: 'npm test', cwd: r.dirs.quote, exitCode: 0 })
  await r.finish(work)
  assert.deepEqual(r.titles('agent-main'), ['파일 변경: 견적서_3차.xlsx'])
  assert.deepEqual(r.titles(r.jian), [])
  assert.deepEqual(Object.keys(r.bodies('agent-main')[0]), ['topic', 'source', 'at', 'payload'])
  r.picks.word = '견적서_3차'
  const later = await r.say({ clientThreadId: 'thread-jian', profileId: r.jian, message: '견적서_3차 어디까지 했지?' })
  assert.doesNotMatch(later.given, /견적서_3차\.xlsx/)
  assert.deepEqual(r.collected.at(-1), { candidates: [], sources: { selected: 0, messages: 0, board: 0, ontology: 0 } })
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /const wikiAgentMemory = wikiAgentReadOn\(\) \? createWikiAgentMemory\(/, '꺼져 있으면 아예 만들지 않는다')
  assert.match(bridge, /\.\.\.\(wikiAgentMemory \? \{ agentMemory: /)
  assert.match(bridge, /runtime: wikiAgentMemory && agentWikiRuntime \? wikiOfEveryAgent\(agentWikiRuntime\) : agentWikiRuntime,/)
  assert.match(bridge, /if \(wikiAgentMemory\) \{\s+const emitEvent = chat\.emitEvent/)
  assert.match(bridge, /if \(wikiAgentMemory\) wikiAgentMemory\.attach\(workflow\.bus, \{ owner: 'egdesk-local' \}\)\s+else agentWikiRuntime\.attachWorkflowEventBus\(workflow\.bus, \{ owner: 'egdesk-local' \}\)/)
})

test('명령은 프로그램 이름과 끝난 값만 남고, 명령줄에 적힌 다른 글자는 남지 않는다', async t => {
  for (const [line, name] of [['npm test', 'npm'], ['/bin/zsh -lc \'git commit -m "x"\'', 'git'], ['cd /work/a && npm run build', 'npm'], ['/usr/local/bin/node x.mjs', 'node'],
    ['PASSWORD=hunter2 npm test', null], ['bash -c "TOKEN=\\"a b\\" run"', null], ['"my tool" x', null], ['cd "a secret b" && ls', 'cd'], ['', null], [null, null]]) assert.equal(programOf(line), name, String(line))
  const r = await rig(t)
  const work = await r.say({ clientThreadId: 'thread-jian', profileId: r.jian, message: '확인해 줘.' })
  await r.item(work, { id: 'cmd-1', type: 'commandExecution', status: 'completed', command: 'mysql --password=Sup3rS3cretWord -e "select 1"', cwd: r.base, exitCode: 1 })
  await r.item(work, { id: 'cmd-1', type: 'commandExecution', status: 'completed', command: 'mysql --password=Sup3rS3cretWord -e "select 1"', cwd: r.base, exitCode: 1 })
  await r.settle()
  assert.deepEqual(r.titles(r.jian), ['명령 끝남: mysql (code=1)'], '같은 명령이 두 번 알려져도 하나다')
  r.wiki.close()
  for (const name of await fs.readdir(path.join(r.base, 'agent-wiki'))) assert.equal(readFileSync(path.join(r.base, 'agent-wiki', name)).includes('Sup3rS3cretWord'), false, name)
})

test('Agent가 움직인 웹 카드의 이동만 그 Agent의 기억이 되고, 사람이 옮긴 이동은 공용에 남는다', async t => {
  const r = await rig(t)
  const work = await r.say({ clientThreadId: 'thread-jian', profileId: r.jian, message: '납기를 찾아 줘.' })
  const go = async (cardId, where, extra = {}) => { r.bus.publish({ topic: 'browser.navigated', owner: OWNER, payload: { cardId, origin: 'https://shop.example.com', path: where, ...extra } }); await r.settle() }
  const ask = { runId: work.runId, clientThreadId: work.clientThreadId, cardId: 'card-1' }
  await go('card-1', '/by-person')
  r.memory.noteMove({ ...ask, kind: 'observe' }, Promise.resolve({}))
  await go('card-1', '/still-person')
  r.memory.noteMove({ ...ask, kind: 'act' }, Promise.resolve({ status: 'ok' }))
  await tick()
  await go('card-1', '/by-agent')
  await go('card-2', '/popup', { openerCardId: 'card-1' })
  await go('card-9', '/other-card')
  r.memory.noteMove({ ...ask, kind: 'open-card', url: 'https://shop.example.com/opened?q=1' }, new Promise(() => {}))
  await go('card-3', '/opened')
  assert.deepEqual(r.titles(r.jian), ['/by-agent', '/popup', '/opened'].map(where => `웹 이동: https://shop.example.com${where}`))
  assert.equal(r.bodies(r.jian)[0].work.conversationId, work.conversationId)
  r.advance(60_000)
  await go('card-1', '/person-later')
  assert.deepEqual(r.titles('agent-main'), ['/by-person', '/still-person', '/other-card', '/person-later'].map(where => `웹 이동: https://shop.example.com${where}`))
  r.memory.noteMove({ ...ask, kind: 'act' }, Promise.reject(new Error('UI gone'))) // the caller hears of it, not this
  await r.finish(work)
})

test('비밀번호나 키가 든 이름은 Agent의 기억에도 남지 않고, 기록 없이 시작한 대화의 일은 Agent의 기억이 되지 않는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  const work = await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '견적서를 고쳐 줘.' })
  const key = `sk-proj-${'A1b2C3d4'.repeat(6)}`
  await r.changed(r.dirs.quote, `${key}.txt`)
  assert.deepEqual([...r.titles(r.jian), ...r.titles('agent-main')], [])
  await r.finish(work)
  const run = { type: 'chat.event', answerId: 'a-1', runId: 'r-1', clientThreadId: 'c-1', conversationId: 'n-1' }
  r.memory.onChatEvent({ ...run, event: 'run.started', details: { stateless: true, profileBinding: { profileId: r.jian } } })
  r.memory.onChatEvent({ ...run, event: 'activity.completed', details: { id: 'x', kind: 'commandExecution', status: 'completed', detail: { command: 'npm test', exitCode: 0 } } })
  await r.settle()
  assert.deepEqual(r.titles(r.jian), [])
})

test('보드의 대화와 기록 없는 대화는 Agent의 기억을 읽지 않는다', () => {
  const binding = { channelKind: 'direct', profileRun: { binding: { profileId: 'prof-1' } } }
  assert.equal(directAgentOf({ body: {}, context: binding }), 'prof-1')
  for (const input of [{ body: {}, context: { ...binding, channelKind: 'unverified' } }, { body: {}, context: { channelKind: 'direct' } }, { body: {}, context: {} }, { body: {}, context: null }, { body: { boardId: 'b' }, context: binding }, { body: {}, context: { ...binding, board: { profileId: 'prof-1' } } },
    { body: {}, context: { ...binding, boardActor: null } }, { body: {}, context: { ...binding, stateless: true } }, { body: {}, context: binding, boardRoom: true }]) assert.equal(directAgentOf(input), null)
})

test('기록이 아주 많아도 하루치에 묻히지 않고, 말에 나온 이름과 요일의 것이 먼저 오며, 스물네 개를 넘지 않는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  await r.finish(await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '시작하자.' }))
  await r.changed(r.dirs.quote, '금요일_도면.dwg')
  await r.changed(r.dirs.quote, '금요일_도면.dwg')
  r.advance(3 * 86400_000)
  for (let i = 0; i < 60; i++) await r.changed(r.dirs.quote, `월요일/문서-${i}.txt`)
  const plain = await r.memory.candidates({ agentId: r.jian, message: '어디까지 했지?' })
  assert.ok(plain.length <= 24)
  assert.equal(plain.filter(row => row.title.includes('도면')).length, 1, '같은 날 같은 파일은 하나로')
  const named = await r.memory.candidates({ agentId: r.jian, message: '도면 어디까지 했지?' })
  assert.equal(named[0].title, '파일 변경: 금요일_도면.dwg')
  assert.equal((await r.memory.candidates({ agentId: r.jian, message: '도면은 다 됐나?' }))[0].title, '파일 변경: 금요일_도면.dwg', '조사가 붙어도 찾는다')
  assert.deepEqual((await r.memory.candidates({ agentId: r.jian, message: '파일 변경 어디까지 했지?' })).map(row => row.title), plain.map(row => row.title), '모든 기록에 붙는 말은 이름이 아니다')
  const flood = await r.memory.candidates({ agentId: r.jian, message: '문서 어디까지 했지?' })
  assert.equal(flood.length, 17)
  assert.ok(flood.some(row => row.title.includes('도면')), '한 낱말에 걸린 것이 아주 많아도 다른 날의 것이 남는다')
  assert.equal((await r.memory.candidates({ agentId: r.jian, message: '금요일에 뭐 했지?' }))[0].title, '파일 변경: 금요일_도면.dwg')
})

test("'기억' 탭은 스위치가 켜져 있어도 공용과 모든 Agent의 기록을 새것부터 보이고, 함께 맡은 파일은 한 번만 보이며, 지우면 어느 Agent에게도 남지 않는다", async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  await r.entrust(r.doyun, 'quote', null)
  await r.finish(await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '시작하자.' }))
  r.bus.publish({ topic: 'terminal.exit', owner: OWNER, payload: { sessionId: 'person', exitCode: 0 } })
  await r.settle()
  await r.changed(r.dirs.quote, '견적서_3차.xlsx')
  const page = r.wiki.putPage({ agentId: r.jian, title: '견적 규칙', body: '부가세는 따로 적는다.' }).page
  const tab = wikiOfEveryAgent(r.wiki)
  const index = tab.listIndex({ limit: 60 }), health = tab.getHealth()
  assert.deepEqual(index.items.map(row => row.title), ['견적 규칙', '파일 변경: 견적서_3차.xlsx', '터미널 종료 (code=0)'])
  assert.deepEqual([index.agentId, index.aclEpoch, index.stateEpoch], [health.agentId, health.aclEpoch, health.stateEpoch], '화면은 이 셋이 같을 때만 그린다')
  assert.deepEqual(tab.listIndex({ limit: 1 }).items.map(row => row.title), ['견적 규칙'])
  assert.deepEqual(tab.listIndex({ query: '3차' }).items.map(row => row.title), ['파일 변경: 견적서_3차.xlsx'])
  assert.deepEqual(tab.listIndex({ agentId: r.doyun }).items.map(row => row.title), ['파일 변경: 견적서_3차.xlsx'], 'Agent를 정해 물으면 그 Agent 것만')

  const file = index.items[1]
  assert.ok([r.jian, r.doyun].includes(tab.inspectEntry({ itemType: 'event', id: file.id }).agentId))
  assert.equal(tab.shareToOrg({ orgId: 'org-default', itemType: 'event', id: file.id }).ok, true)
  assert.equal(tab.listIndex({}).items[1].orgShared, true)
  assert.equal(tab.forgetEntry({ itemType: 'event', id: file.id }).ok, true)
  assert.deepEqual([...r.titles(r.jian), ...r.titles(r.doyun)], ['견적 규칙'])
  const corrected = tab.correctPage({ pageId: page.id, title: '견적 규칙', summary: '부가세', body: '부가세를 넣어 적는다.', reason: 'user-edit' })
  assert.equal(corrected.ok, true)
  assert.match(await (await r.memory.candidates({ agentId: r.jian, message: '' })).find(row => row.title === '견적 규칙').loadText(), /부가세를 넣어/)
  assert.throws(() => tab.forgetEntry({ itemType: 'event', id: 'event/none' }), error => error.code === 'AGENT_WIKI_NOT_FOUND')
})

test('대화를 지우면 그 대화가 일하던 것으로 남아 다음 기록을 막지 않고, 아직 쓰지 않은 명령은 쓰지 않는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  await r.finish(await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '시작하자.' }))
  const run = { type: 'chat.event', answerId: 'a-1', runId: 'r-1', clientThreadId: 'c-1', conversationId: 'n-1' }
  r.memory.onChatEvent({ ...run, event: 'run.started', details: {} }) // no Agent, and nobody knows where it works
  await r.changed(r.dirs.quote, 'a.txt')
  assert.deepEqual(r.titles(r.jian), [])
  r.memory.forgetConversation('c-1')
  r.advance(60_000)
  await r.changed(r.dirs.quote, 'b.txt')
  assert.deepEqual(r.titles(r.jian), ['파일 변경: b.txt'])
  r.memory.onChatEvent({ ...run, answerId: 'a-2', event: 'run.started', details: { profileBinding: { profileId: r.jian } } })
  r.memory.onChatEvent({ ...run, answerId: 'a-2', event: 'activity.completed', details: { id: 'x', kind: 'commandExecution', detail: { command: 'npm test', exitCode: 0 } } })
  r.memory.forgetConversation('c-1')
  await r.settle()
  assert.deepEqual(r.titles(r.jian), ['파일 변경: b.txt'])
})

// One run as the bridge tells of it, without an engine: in that folder, for that Agent (none: the plain engine).
const runIn = (r, { id, agentId = null, folder = null, board = null, clientThreadId = `c-${id}` }) => {
  const base = { type: 'chat.event', answerId: `a-${id}`, runId: `r-${id}`, clientThreadId, conversationId: `n-${id}` }
  if (folder) r.chat.ownFolders.set(base.conversationId, folder)
  r.memory.onChatEvent({ ...base, event: 'run.started', details: { ...(agentId && !board ? { profileBinding: { profileId: agentId } } : {}), ...(board ? { board } : {}) } })
  return {
    ...base,
    command: (name, extra = {}) => r.memory.onChatEvent({ ...base, event: 'activity.completed', details: { activity: { id: `${id}-${name}`, kind: 'commandExecution', status: 'completed', detail: { command: name, exitCode: 0 }, ...extra } } }),
    end: () => r.memory.onChatEvent({ ...base, event: 'run.completed', details: {} }),
  }
}
const went = async (r, cardId, where) => { r.bus.publish({ topic: 'browser.navigated', owner: OWNER, payload: { cardId, origin: 'https://site.example.com', path: where } }); await r.settle() }

test('보드에서 한 명령과 웹 이동은 1:1 대화가 읽는 기억에 들어가지 않고, 보드에서 바뀐 맡은 프로젝트의 파일은 보드와 대화 번호 없이 남는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  await r.finish(await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '시작하자.' }))
  r.advance(60_000)
  const onBoard = runIn(r, { id: 'b', agentId: r.jian, folder: r.dirs.quote, board: { profileId: r.jian, roomClientThreadId: 'room-1' } })
  const member = runIn(r, { id: 'm', agentId: r.jian, folder: r.dirs.quote, clientThreadId: 'board-member:room-1:jian' }) // told apart by its room, not by the event
  for (const run of [onBoard, member]) {
    run.command('curl')
    r.memory.noteMove({ kind: 'act', runId: run.runId, clientThreadId: run.clientThreadId, cardId: 'card-b' }, Promise.resolve({ status: 'acted' }))
    await tick()
    await went(r, 'card-b', `/confidential-${run.answerId}`)
  }
  await r.changed(r.dirs.quote, '보드에서_고친_견적.xlsx')
  assert.deepEqual(r.titles(r.jian), ['파일 변경: 보드에서_고친_견적.xlsx'])
  assert.deepEqual(r.bodies(r.jian)[0].work, { agentProfileId: r.jian, projectId: quote.projectId })
  assert.deepEqual(r.titles('agent-main'), ['웹 이동: https://site.example.com/confidential-a-b', '웹 이동: https://site.example.com/confidential-a-m'])
})

test('맡긴 폴더 자리에 다른 폴더가 들어서면 그 변경은 Agent의 기억이 되지 않고, 다시 골라 맡기면 다시 남는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  await r.finish(await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '시작하자.' }))
  r.advance(60_000)
  await fs.rename(r.dirs.quote, `${r.dirs.quote}-moved`)
  await fs.mkdir(r.dirs.quote)
  await r.changed(r.dirs.quote, 'private_tax.xlsx')
  assert.deepEqual(r.titles(r.jian), [])
  assert.deepEqual(r.titles('agent-main'), ['파일 변경: private_tax.xlsx'])
  await r.entrust(r.jian, 'quote', '견적')
  await r.changed(r.dirs.quote, 'quote.xlsx')
  assert.deepEqual(r.titles(r.jian), ['파일 변경: quote.xlsx'])
})

test('쓰기 직전에 프로젝트를 거두어도 그 폴더에서 한 명령에는 프로젝트가 남아 읽을 때 막힌다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  await fs.mkdir(path.join(r.dirs.quote, 'src'))
  const run = runIn(r, { id: 'dm', agentId: r.jian, folder: path.join(r.dirs.quote, 'src') }) // a conversation with no project of its own, in a folder of the project
  run.command('npm')
  await r.withdraw(r.jian, quote.projectId)
  await r.settle()
  assert.deepEqual(r.titles(r.jian), ['명령 끝남: npm (code=0)'])
  assert.equal(r.bodies(r.jian)[0].work.projectId, quote.projectId)
  assert.deepEqual(await r.memory.candidates({ agentId: r.jian, message: 'npm' }), [])
})

test('명령이 대화의 폴더가 아닌 맡은 프로젝트의 폴더에서 돌았으면 그 프로젝트의 일로 남고, 대화의 프로젝트를 거두어도 읽히지 않는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적'), wiring = await r.entrust(r.jian, 'wiring', '배선')
  const chatOnly = runIn(r, { id: 'dm', agentId: r.jian }) // where the conversation works is not known; the engine says where the command ran
  chatOnly.command('npm', { detail: { command: 'npm test', cwd: r.dirs.quote, exitCode: 0 } })
  const inWiring = await r.say({ clientThreadId: await r.room(r.jian, wiring.projectId), profileId: r.jian, message: '견적 폴더도 봐 줘.' })
  r.memory.onChatEvent({ ...inWiring, type: 'chat.event', event: 'activity.completed', details: { activity: { id: 'x-git', kind: 'commandExecution', status: 'completed', detail: { command: 'git status', cwd: r.dirs.quote, exitCode: 0 } } } })
  await r.settle()
  await r.finish(inWiring)
  const work = Object.fromEntries(r.bodies(r.jian).map((body, i) => [r.titles(r.jian)[i], body.work]))
  assert.equal(work['명령 끝남: npm (code=0)'].projectId, quote.projectId)
  assert.deepEqual([work['명령 끝남: git (code=0)'].projectId, work['명령 끝남: git (code=0)'].roomProjectId], [quote.projectId, wiring.projectId])
  const read = async () => (await r.memory.candidates({ agentId: r.jian, message: 'npm git' })).map(item => item.title).sort()
  assert.deepEqual(await read(), ['명령 끝남: git (code=0)', '명령 끝남: npm (code=0)'])
  await r.withdraw(r.jian, wiring.projectId)
  assert.deepEqual(await read(), ['명령 끝남: npm (code=0)'])
  await r.withdraw(r.jian, quote.projectId)
  assert.deepEqual(await read(), [])
})

test('프로젝트 기록을 잠깐 열지 못하면 쓰지 않고 기다렸다가 프로젝트와 함께 쓰고, 그대로 꺼지면 쓰지 않는다', async t => {
  for (const back of [true, false]) {
    let broken = true
    const r = await rig(t, { openProjects: open => { if (broken) throw new Error('database is locked'); return open() } })
    const quote = await r.entrust(r.jian, 'quote', '견적')
    const run = runIn(r, { id: 'dm', agentId: r.jian, folder: r.dirs.quote })
    run.command('npm')
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.deepEqual(r.titles(r.jian), [])
    if (back) {
      broken = false
      for (let i = 0; i < 300 && !r.titles(r.jian).length; i++) await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(r.bodies(r.jian)[0].work.projectId, quote.projectId)
      continue
    }
    r.wiki.close()
    assert.equal(existsSync(path.join(r.base, 'agent-wiki', `${r.jian}.sqlite`)), false)
  }
})

test("'기억' 탭에서 고른 줄은 화면에 보인 그 기록이다: 같은 번호의 볼 수 없는 기록이 다른 저장소에 있어도 그쪽을 열거나 고치거나 지우지 않는다", async t => {
  for (const hide of ['acl', 'archived', 'superseded', 'expired']) {
    const r = await rig(t)
    r.wiki.putPage({ agentId: 'agent-main', id: 'page/same', title: '공용의 옛 글', body: '옛 글', sourceRef: 'https://old.example.com/a', ...(hide === 'expired' ? { expiresAt: new Date(r.at() + 1000).toISOString() } : {}) })
    r.wiki.putPage({ agentId: r.jian, id: 'page/same', title: '지안의 글', body: '지금 글' })
    if (hide === 'acl') r.wiki.revokeSourceAcl({ sourcePattern: 'https://old.example.com/*' })
    if (hide === 'archived') r.wiki.getStore('agent-main').archivePage('page/same')
    if (hide === 'superseded') r.wiki.correctPage({ agentId: 'agent-main', pageId: 'page/same', title: '바뀐 공용', body: '바뀐 글' })
    if (hide === 'expired') r.advance(5000)
    const tab = wikiOfEveryAgent(r.wiki)
    assert.ok(tab.listIndex({}).items.some(row => row.id === 'page/same' && row.title === '지안의 글'), hide)
    const opened = tab.inspectEntry({ itemType: 'page', id: 'page/same' })
    assert.equal(opened.quarantined, false, hide)
    assert.equal(opened.agentId, r.jian, hide)
    assert.equal(tab.shareToOrg({ orgId: 'org-default', itemType: 'page', id: 'page/same' }).ok, true)
    const kept = r.wiki.getStore('agent-main').getPage('page/same')?.body
    assert.equal(tab.forgetEntry({ itemType: 'page', id: 'page/same' }).ok, true)
    assert.equal(r.wiki.getStore(r.jian).getPage('page/same'), null, `${hide}: 화면의 것이 지워진다`)
    assert.equal(r.wiki.getStore('agent-main').getPage('page/same')?.body, kept, hide)
  }
})

test("'기억' 탭은 글이 아주 많아도 새 일을 함께 보이고, 아주 오래된 기록도 찾으면 나오며, 만료된 기록 수는 모든 Agent의 것을 센다", async t => {
  const r = await rig(t)
  const tab = wikiOfEveryAgent(r.wiki)
  for (let i = 0; i < 70; i++) r.wiki.putPage({ agentId: i % 2 ? r.jian : 'agent-main', title: `글 ${i}`, body: '글', ...(i === 69 ? { expiresAt: new Date(r.at() + 60_000).toISOString() } : {}) })
  r.wiki.ingestWorkflowEvents([{ topic: 'file.changed', id: 'e-new', at: new Date(r.at()).toISOString(), payload: { rootId: 'r', relativePath: '새것.txt' } }], r.jian)
  const items = tab.listIndex({ limit: 60 }).items
  assert.equal(items.length, 60)
  assert.equal(items[0].title, '글 69', '글도 새것부터')
  assert.equal(items.at(-1).title, '파일 변경: 새것.txt')
  assert.equal(tab.getHealth().health.expired.count, 0)
  r.advance(120_000)
  const health = tab.getHealth(), index = tab.listIndex({ limit: 60 })
  assert.equal(health.health.expired.count, 1, '지안의 만료된 글도 센다')
  assert.equal(health.health.healthy, false)
  assert.equal(health.health.totals.pages, r.wiki.getHealth({ agentId: 'agent-main' }).health.totals.pages + r.wiki.getHealth({ agentId: r.jian }).health.totals.pages)
  assert.deepEqual([index.agentId, index.aclEpoch, index.stateEpoch], [health.agentId, health.aclEpoch, health.stateEpoch])
  assert.equal(tab.getHealth({ agentId: 'agent-main' }).health.expired.count, 0)
  assert.ok(tab.runSandboxLint().findings.some(found => found.kind === 'expired' && found.agentId === r.jian))

  const old = Array.from({ length: 5005 }, (_, i) => ({ topic: 'file.changed', id: `old-${i}`, at: new Date(Date.parse('2026-01-01T00:00:00Z') + i * 1000).toISOString(), payload: { rootId: 'r', relativePath: `old/${i}.txt` } }))
  r.wiki.ingestWorkflowEvents(old, r.jian)
  assert.deepEqual(tab.listIndex({ query: 'old/0.txt', limit: 60 }).items.map(row => row.title), ['파일 변경: old/0.txt'])
  assert.equal(tab.listIndex({ query: 'old/', limit: 60 }).items[0].title, '파일 변경: old/5004.txt', '찾은 것도 새것부터')
})

test("Agent가 열여섯을 넘어도 '기억' 탭이 저장소를 볼 때마다 다시 열지 않는다", async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-wiki-many-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  const given = /createAgentWikiRuntime\(\{ dataDir(?:, \.\.\.\(wikiAgentMemory \? \{ maxOpenStores: (\d+) \} : \{\}\))? \}\)/.exec(bridge)
  assert.ok(given, '꺼져 있으면 지금처럼 만든다')
  const wiki = createAgentWikiRuntime({ dataDir: base, ...(given[1] ? { maxOpenStores: Number(given[1]) } : {}) })
  t.after(() => wiki.close())
  const ids = Array.from({ length: 24 }, (_, i) => `prof-${i}`)
  for (const id of ids) wiki.putPage({ agentId: id, title: id, body: id })
  const tab = wikiOfEveryAgent(wiki)
  tab.listIndex({})
  const open = ids.map(id => wiki.getStore(id))
  tab.listIndex({}); tab.getHealth()
  assert.ok(ids.every((id, i) => wiki.getStore(id) === open[i]))
})

test('대화를 지운 바로 뒤에 온 웹 이동과 파일 변경에는 지운 대화가 붙지 않는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  await r.finish(await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '시작하자.' }))
  r.advance(60_000)
  const run = runIn(r, { id: 'gone', agentId: r.jian, folder: r.dirs.quote })
  r.memory.noteMove({ kind: 'act', runId: run.runId, clientThreadId: run.clientThreadId, cardId: 'card-1' }, Promise.resolve({ status: 'acted' }))
  await tick()
  r.memory.forgetConversation(run.clientThreadId)
  await went(r, 'card-1', '/after-forget')
  run.command('npm')
  await r.changed(r.dirs.quote, 'after.txt')
  assert.deepEqual(r.titles(r.jian), ['파일 변경: after.txt'])
  assert.deepEqual(r.bodies(r.jian)[0].work, { agentProfileId: r.jian, projectId: quote.projectId })
  assert.deepEqual(r.titles('agent-main'), ['웹 이동: https://site.example.com/after-forget'])

  // Forgetting the plain engine's conversation does not make what it was just doing an Agent's.
  r.advance(60_000)
  const plain = runIn(r, { id: 'plain', folder: r.dirs.quote })
  r.memory.forgetConversation(plain.clientThreadId)
  await r.changed(r.dirs.quote, 'by-plain.txt')
  assert.ok(!r.titles(r.jian).includes('파일 변경: by-plain.txt'))
})

test('카드가 거절한 조작 뒤에 사람이 옮긴 이동은 Agent의 것이 아니고, 뒤로 가기는 Agent의 것이다', async t => {
  const r = await rig(t)
  const run = runIn(r, { id: 'web', agentId: r.jian })
  const ask = { runId: run.runId, clientThreadId: run.clientThreadId, cardId: 'card-1' }
  r.memory.noteMove({ ...ask, kind: 'act' }, Promise.resolve({ status: 'rejected', dispatchPhase: 'not-dispatched', error: 'user-hold' }))
  await tick()
  await went(r, 'card-1', '/human-banking')
  assert.deepEqual(r.titles(r.jian), [])
  r.memory.noteMove({ ...ask, kind: 'history', historyAction: 'back' }, Promise.resolve({ status: 'acted' }))
  await tick()
  await went(r, 'card-1', '/back')
  assert.deepEqual(r.titles(r.jian), ['웹 이동: https://site.example.com/back'])
  assert.deepEqual(r.titles('agent-main'), ['웹 이동: https://site.example.com/human-banking'])
  r.advance(60_000)
  r.memory.noteMove({ ...ask, kind: 'act' }, Promise.resolve({ status: 'rejected', dispatchPhase: 'unknown', receipt: { dispatchReceipt: { eventDispatched: true } } }))
  await tick()
  await went(r, 'card-1', '/pressed-anyway')
  assert.ok(r.titles(r.jian).includes('웹 이동: https://site.example.com/pressed-anyway'), '눌린 증거가 있으면 Agent의 것이다')
})

test('허락받지 못해 돌지 않은 명령은 남지 않고, 지안이 그 폴더에서 일하는 동안에는 자리를 모르거나 위쪽 폴더에 있는 기본 Codex 대화가 지안의 기록을 막지 않는다', async t => {
  const r = await rig(t)
  const quote = await r.entrust(r.jian, 'quote', '견적')
  await r.finish(await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '시작하자.' }))
  r.advance(60_000)
  const run = runIn(r, { id: 'work', agentId: r.jian, folder: r.dirs.quote })
  run.command('rm', { status: 'declined', detail: { command: 'rm -rf x', exitCode: null } })
  const unknown = runIn(r, { id: 'unknown' }), above = runIn(r, { id: 'above', folder: r.base })
  await r.changed(r.dirs.quote, 'a.txt')
  assert.deepEqual(r.titles(r.jian), ['파일 변경: a.txt'])
  assert.equal(r.bodies(r.jian)[0].work.conversationId, run.conversationId)
  run.end(); r.advance(60_000)
  await r.changed(r.dirs.quote, 'b.txt') // only they are at work: it may well be theirs, so it is not an Agent's
  unknown.end(); await r.changed(r.dirs.quote, 'c.txt')
  above.end()
  runIn(r, { id: 'work2', agentId: r.jian, folder: r.dirs.quote }); runIn(r, { id: 'inside', folder: r.dirs.quote })
  await r.changed(r.dirs.quote, 'd.txt')
  assert.deepEqual(r.titles(r.jian), ['파일 변경: a.txt'])
  assert.deepEqual(r.titles('agent-main'), ['b.txt', 'c.txt', 'd.txt'].map(name => `파일 변경: ${name}`))
})

test('이름을 말한 글은 오래되어도 나오고, 거둔 프로젝트의 기록이 살아 있는 기록을 가리지 않으며, 요일과 이름을 함께 말하면 둘 다 맞는 것이 먼저다', async t => {
  const r = await rig(t)
  const pick = async message => (await r.memory.candidates({ agentId: r.jian, message })).map(row => row.title)
  for (let i = 0; i < 20; i++) r.wiki.putPage({ agentId: r.jian, title: i ? `글 ${i}` : '납기 규칙', body: '글' })
  assert.equal((await pick('납기 규칙이 뭐였지?'))[0], '납기 규칙')

  const quote = await r.entrust(r.jian, 'quote', '견적'), wiring = await r.entrust(r.jian, 'wiring', '배선')
  const event = (id, where, at, projectId) => ({ topic: 'browser.navigated', id, at, payload: { cardId: 'c', origin: 'https://shop.example.com', path: where }, projectId })
  const put = events => r.wiki.ingestWorkflowEvents(events.map(({ projectId, ...rest }) => rest), r.jian, busEvent => ({ agentProfileId: r.jian, projectId: events.find(item => item.id === busEvent.id).projectId }))
  put([event('living', '/납기표', '2026-12-24T01:00:00.000Z', quote.projectId), event('taken', '/납기표', '2026-12-24T02:00:00.000Z', wiring.projectId)])
  await r.withdraw(r.jian, wiring.projectId)
  assert.ok((await pick('납기표 어디 있었지?')).includes('웹 이동: https://shop.example.com/납기표'))

  const file = (id, name, at) => ({ topic: 'file.changed', id, at, payload: { rootId: 'r', relativePath: name }, projectId: quote.projectId })
  put([file('f-old', '견적서_최종.xlsx', '2026-12-18T01:00:00.000Z'), ...Array.from({ length: 20 }, (_, i) => file(`f-${i}`, `잡무/${i}.txt`, `2026-12-18T02:${String(i).padStart(2, '0')}:00.000Z`)), file('f-mon', '견적서_초안.xlsx', '2026-12-21T01:00:00.000Z')])
  const both = await pick('금요일에 견적서에서 어디까지 했지?')
  assert.equal(both[0], '파일 변경: 견적서_최종.xlsx')
  assert.equal(both[1], '파일 변경: 견적서_초안.xlsx')
  assert.ok(both.length <= 24)
  assert.equal((await pick('잡무에서는 뭐 했지?'))[0], '파일 변경: 잡무/19.txt')
})

test('답하기 전에 읽을 때 조직 공유 여부는 묻지 않고, 볼 권한은 한 번 읽어 쓴다. 보내기 직전에는 다시 읽는다', async t => {
  const r = await rig(t)
  r.wiki.ingestWorkflowEvents(Array.from({ length: 30 }, (_, i) => ({ topic: 'browser.navigated', id: `e-${i}`, at: new Date(r.at() - i * 86400_000).toISOString(), payload: { cardId: 'c', origin: 'https://site.example.com', path: `/${i}` } })), r.jian, () => ({ agentProfileId: r.jian }))
  const asked = { policy: 0, index: null, entries: [] }
  const watched = createWikiAgentMemory({ now: r.at, wiki: () => ({ ...r.wiki, aclPolicy: () => { asked.policy++; return r.wiki.aclPolicy() }, listIndex: args => (asked.index = r.wiki.listIndex(args)), readEntry: args => { asked.entries.push(args.policy); return r.wiki.readEntry(args) } }) })
  const [first] = await watched.candidates({ agentId: r.jian, message: '' })
  assert.equal(Object.hasOwn(asked.index.items[0], 'orgShared'), false)
  assert.equal(asked.policy, 1)
  assert.ok(asked.entries.length >= 20 && asked.entries.every(Boolean))
  assert.equal(first.mayRead(), true)
  r.wiki.revokeSourceAcl({ sourcePattern: 'https://site.example.com/*', agentId: r.jian })
  assert.equal(first.mayRead(), false)
  assert.equal(asked.entries.at(-1), null)
  assert.deepEqual(await r.memory.candidates({ agentId: r.jian, message: '' }), [])
})

test('Agent에게 프로젝트를 맡기는 기능이 꺼진 동안 한 명령도, 켠 뒤에 그 프로젝트를 거두면 안 보인다', async t => {
  let off = false
  const r = await rig(t, { openProjects: open => (off ? null : open()) })
  const quote = await r.entrust(r.jian, 'quote', '견적'), room = await r.room(r.jian, quote.projectId)
  off = true
  runIn(r, { id: 'room', agentId: r.jian, clientThreadId: room }).command('npm')
  await r.settle()
  const list = async () => (await r.memory.candidates({ agentId: r.jian, message: '' })).map(row => row.title)
  assert.deepEqual(await list(), ['명령 끝남: npm (code=0)'])
  off = false
  assert.deepEqual(await list(), ['명령 끝남: npm (code=0)'])
  await r.withdraw(r.jian, quote.projectId)
  assert.deepEqual(await list(), [])
})

test('앱이 꺼질 때 기다리던 명령은 프로젝트와 함께 쓰거나, 어느 프로젝트의 일인지 아직 물어보지 못했으면 쓰지 않는다', async t => {
  for (const asked of [false, true]) {
    const r = await rig(t)
    const quote = await r.entrust(r.jian, 'quote', '견적')
    const work = await r.say({ clientThreadId: await r.room(r.jian, quote.projectId), profileId: r.jian, message: '확인해 줘.' })
    if (asked) await r.changed(r.dirs.quote, 'a.txt')
    await r.item(work, { id: 'cmd-1', type: 'commandExecution', status: 'completed', command: 'npm test', cwd: r.dirs.quote, exitCode: 0 })
    r.wiki.close()
    const after = createAgentWikiRuntime({ dataDir: r.base })
    t.after(() => after.close())
    const works = after.listIndex({ agentId: r.jian }).items.filter(row => row.kind === 'command').map(row => JSON.parse(after.readEntry({ agentId: r.jian, itemType: 'event', id: row.id }).body).work.projectId)
    assert.deepEqual(works, asked ? [quote.projectId] : [])
  }
})

test('실제 bridge: 꺼져 있으면 기억 탭의 응답이 전과 같고, 켜면 Agent의 기록도 보이며, 맡긴 폴더에서 바뀐 파일이 그 Agent의 기억에 남는다', async t => {
  const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-wiki-agent-bridge-')))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  for (const sub of ['bin', 'home', 'data', 'tmp', 'quote']) mkdirSync(path.join(dir, sub))
  const stub = (name, body) => { const file = path.join(dir, 'bin', name); writeFileSync(file, `#!/bin/bash\n${body}\nexit 0\n`); chmodSync(file, 0o755); return file }
  const codex = stub('fake-codex', 'if [[ "${1:-}" == "--version" ]]; then echo "codex-cli 9.9.9-fake"; exit 0; fi\nif [[ "${1:-}" == "app-server" && " $* " == *" --listen "* ]]; then exec /bin/sleep 30; fi')
  const claude = stub('fake-claude', 'if [[ "${1:-}" == "--version" ]]; then echo "2.1.300 (Claude Code)"; fi')
  const before = createAgentWikiRuntime({ dataDir: path.join(dir, 'data') })
  before.ingestWorkflowEvent({ topic: 'terminal.exit', id: 'e-1', at: '2026-12-25T06:20:00.000Z', source: 'terminal', payload: { sessionId: 's', exitCode: 0, signal: null } })
  before.ingestWorkflowEvents([{ topic: 'command.completed', id: 'e-2', at: '2026-12-25T06:21:00.000Z', source: 'agent', payload: { program: 'npm', exitCode: 0 } }], 'prof-jian', () => ({ agentProfileId: 'prof-jian' }))
  const expected = JSON.parse(JSON.stringify(before.listIndex({ limit: 60 })))
  before.close()
  let fromBridge = null
  for (const flag of [null, 'on']) {
    const port = await freePort()
    const child = spawn(process.execPath, [new URL('./codex-bridge-server.mjs', import.meta.url).pathname], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp'), EGDESK_DATA_DIR: path.join(dir, 'data'),
      EGDESK_BRIDGE_PORT: String(port), EGDESK_APP_SERVER_PORT: String(await freePort()), EGDESK_CODEX_BIN: codex, EGDESK_CLAUDE_BIN: claude, EGDESK_SCREEN_RECORDER_BIN: stub('fake-recorder', ''), ...(flag ? { EGDESK_WIKI_AGENT_READ: flag, EGDESK_AGENT_PROJECTS: 'on', EGDESK_AGENT_CHAT_LIST: 'on' } : {}) } })
    let out = ''
    child.stdout.on('data', chunk => { out += chunk }); child.stderr.on('data', chunk => { out += chunk })
    const ended = new Promise(resolve => child.once('exit', resolve))
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
    for (let i = 0; i < 750 && !out.includes(`listening on http://127.0.0.1:${port}`); i++) await new Promise(resolve => setTimeout(resolve, 20))
    const index = await (await fetch(`http://127.0.0.1:${port}/v1/agent-wiki/index?limit=60`)).json()
    if (flag) {
      assert.deepEqual(index.items.map(row => row.title), ['명령 끝남: npm (code=0)', '터미널 종료 (code=0)'], out)
      let channel = null
      const post = async (pathname, body) => {
        const res = await fetch(`http://127.0.0.1:${port}${pathname}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(channel ? { 'x-egdesk-picker-channel': channel } : {}) }, body: JSON.stringify(body) })
        const answer = await res.json()
        assert.equal(res.status, 200, JSON.stringify(answer))
        return answer.result
      }
      channel = (await post(EGDESK_FILE_ENDPOINTS.openPickerChannel, {})).token
      const pick = async () => {
        const { requestId } = await post(EGDESK_FILE_ENDPOINTS.beginPicker, { purpose: 'folder' })
        return (await post(EGDESK_FILE_ENDPOINTS.completePicker, { requestId, absolutePath: path.join(dir, 'quote') })).selectionId
      }
      const project = await post(EGDESK_FILE_ENDPOINTS.entrustProject, { agentId: 'prof-jian', selectionId: await pick(), title: '견적' })
      await post(EGDESK_FILE_ENDPOINTS.registerRoot, { selectionId: await pick() }) // opened in a File Card: from here on the folder is watched
      let row = null
      for (let i = 0; i < 60 && !row; i++) { // the folder watcher can need a moment before it hears the first change
        writeFileSync(path.join(dir, 'quote', '견적서_3차.txt'), String(i))
        await new Promise(resolve => setTimeout(resolve, 100))
        row = (await (await fetch(`http://127.0.0.1:${port}/v1/agent-wiki/index?limit=60`)).json()).items.find(item => item.title === '파일 변경: 견적서_3차.txt')
      }
      assert.ok(row, out)
      const opened = await (await fetch(`http://127.0.0.1:${port}/v1/agent-wiki/index?limit=60&agentId=prof-jian`)).json()
      assert.ok(opened.items.some(item => item.id === row.id), '그 Agent의 저장소에 있다')
      fromBridge = { id: row.id, projectId: project.projectId }
    } else assert.deepEqual(index, expected, out)
    child.kill('SIGTERM')
    assert.equal(await ended, 0, out)
    assert.doesNotMatch(out, /did not close cleanly|agent wiki runtime unavailable/)
  }
  const after = createAgentWikiRuntime({ dataDir: path.join(dir, 'data') })
  t.after(() => after.close())
  assert.deepEqual(JSON.parse(after.readEntry({ agentId: 'prof-jian', itemType: 'event', id: fromBridge.id }).body).work, { agentProfileId: 'prof-jian', projectId: fromBridge.projectId })
  assert.deepEqual(after.listIndex({}).items.map(item => item.title), ['터미널 종료 (code=0)'], '공용에는 남지 않는다')
})
