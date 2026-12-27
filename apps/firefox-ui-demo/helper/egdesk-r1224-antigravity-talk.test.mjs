// r1224: an Antigravity conversation as the person uses it, message after message, with a stand-in for `agy acp` (never the real one):
//   - another Board for the conversation: the next message goes, and its card tool reads that Board (none: the Board that is open on the Desk)
//   - no project chosen: the file made with one message is there for the next, and never there for another conversation
//   - the Agent's own instructions reach Antigravity
//   - what EG-Desk refused by itself is said
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import { EngineRegistry } from './engine-registry.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { talkRequestsNote, TALK_NOTE_KEY, TALK_NOTE_MEMORY, TALK_NOTE_SETTINGS } from './egdesk-talk-note.mjs'
import { chatEngineChoices } from '../overlay/resources/EGDeskChatState.sys.mjs'

const TMP_ROOT = process.env.TMPDIR || os.tmpdir()
const READING = { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }
const until = async (read, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { const value = read(); if (value) return value; await new Promise(done => setTimeout(done, 10)) }
  throw new Error('waited too long')
}

/** A stand-in for `agy acp`: it works in the folder it is started in, keeps what it is told, and calls the EG-Desk tool it was given over HTTP. */
function standInAgy({ loads = true } = {}) {
  const agy = { opened: [], prompts: [], answers: [], failLoad: false, loads }
  let sessions = 0, asked = 0
  agy.createClient = ({ cwd, onNotification, onRequest }) => {
    let state = 'ready', servers = []
    const waiting = new Map()
    const say = (sessionId, text) => onNotification({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
    const callTool = async args => {
      const server = servers[0]
      if (!server) return null
      const headers = Object.fromEntries((server.headers || []).map(row => [row.name, row.value]))
      const rpc = async (id, method, params) => (await (await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })).json())
      const listed = await rpc(1, 'tools/list', {})
      const call = async input => { const answer = await rpc(2, 'tools/call', { name: 'egdesk', arguments: input }); return answer.result?.content?.[0]?.text ?? JSON.stringify(answer.error) }
      const first = await call({}) // the tool says how to use it before anything else
      const sessionToken = /"?sessionToken"?\W+([A-Za-z0-9_-]{12,})/.exec(first)?.[1]
      return { tools: listed.result.tools.map(tool => tool.name), text: await call({ ...args, ...(sessionToken ? { sessionToken } : {}) }) }
    }
    return {
      start: async () => {}, state: () => state, info: () => ({ supportsLoadSession: agy.loads, mcpCapabilities: { http: true } }),
      newSession: async ({ mcpServers }) => { servers = mcpServers; const sessionId = `agy-${process.pid}-${Date.now().toString(36)}-${++sessions}`; agy.opened.push({ how: 'new', sessionId, cwd, mcpServers }); return { sessionId } },
      loadSession: async ({ sessionId, mcpServers }) => {
        agy.opened.push({ how: 'load', sessionId, cwd, mcpServers })
        if (agy.failLoad) throw Object.assign(new Error('Session not found'), { code: -32001 })
        servers = mcpServers; return { sessionId }
      },
      setModel: async () => {}, cancel: () => {},
      respond: (id, result) => { waiting.get(id)?.(result) },
      close: async () => { state = 'closed' },
      prompt: async ({ sessionId, prompt }) => {
        const texts = prompt.map(block => block.text), asks = texts.at(-1)
        agy.prompts.push(texts)
        if (agy.failPrompt === true) throw Object.assign(new Error('Internal error'), { code: -32603 })
        const [, file] = /^make (\S+)$/.exec(asks) || []
        if (file) fs.writeFileSync(path.join(cwd, file), 'made by the stand-in\n')
        if (asks === 'read the desk') { const result = await callTool({ action: 'egdesk_list_cards', args: {} }); agy.answers.push(result); say(sessionId, result ? 'read' : 'no tool'); return { stopReason: 'end_turn' } }
        const [, kind, titles, quiet] = /^try (\S+) (.+?)( without a word)?$/.exec(asks) || []
        if (kind) {
          if (!quiet) say(sessionId, 'Let me look.')
          for (const title of titles.split(' + ')) {
            const id = `perm-${++asked}`
            const answer = new Promise(done => waiting.set(id, done))
            onRequest({ id, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: `call-${asked}`, kind, ...(title === '-' ? {} : { title }) }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } })
            agy.answers.push(await answer)
          }
          if (agy.failPrompt === 'later') throw Object.assign(new Error('Internal error'), { code: -32603 })
          return { stopReason: 'end_turn' }
        }
        say(sessionId, `ok: ${asks}`)
        return { stopReason: 'end_turn' }
      },
    }
  }
  return agy
}

const BOARDS = { a: 'agenda-first', b: 'agenda-second', open: 'agenda-open' }
const card = (id, title, boardId) => ({ id, type: 'memo', title, boardId, sourceRef: null, runtimeState: { title, text: `${title} text` } })
const OPEN_CARD = { [BOARDS.a]: 'card-first', [BOARDS.b]: 'card-second', [BOARDS.open]: 'card-open' }
const deskState = (open = BOARDS.open) => ({ version: 1, desk: { activeAgendaId: open, activeCardId: OPEN_CARD[open] }, agenda: { id: open, title: 'Open', memberCardIds: [OPEN_CARD[open]] }, activeBoardId: open,
  cards: [card('card-first', 'First memo', BOARDS.a), card('card-second', 'Second memo', BOARDS.b), card('card-open', 'Open memo', BOARDS.open)] })

/** EG-Desk's bridge parts for one conversation; `restart` closes them and opens them again over the same saved data. */
async function desk(t, { env = {}, agy = standInAgy(), chatOptions = {} } = {}) {
  const dataDir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-agy-talk-'))
  const d = { agy, dataDir, timers: [], env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', ...env } }
  const open = async () => {
    d.store = openChatStore({ dataDir, ownerScope: 'agy-talk' })
    d.deskStore = openDeskStore({ dataDir, ownerScope: 'agy-talk' })
    if (!d.deskStore.current()?.state) d.deskStore.saveCurrent({ parentGeneration: null, reason: 'explicit', state: deskState() })
    const engines = new EngineRegistry({ defaultEngineId: 'codex' })
    engines.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => false, describe: () => ({ id: 'codex', label: 'Codex', status: 'unavailable', capabilities: [], profiles: [] }) }))
    d.wiring = createAntigravityBridgeWiring({ env: d.env, engineRegistry: engines, publicEngines: () => engines.publicEngines(), sendJson: () => {}, dataDir, log: () => {}, singleToolMcp: true, bridgePort: 1,
      getChatStore: () => d.store, getDeskStore: () => d.deskStore, getScreenSnapshot: () => null,
      probe: async () => ({ installed: true, version: '1.5.24', versionStatus: 'supported', auth: { status: 'signedIn', method: 'oauth', label: 'someone\x40example.test', account: null, planType: null }, models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon', isDefault: true, supportedEfforts: [], defaultEffort: null }], checkedAt: Date.now() }),
      adapterOptions: { resolveExecutable: () => process.execPath, createClient: agy.createClient, setTimer: fn => { d.timers.push(fn); return fn }, clearTimer: fn => { d.timers = d.timers.filter(row => row !== fn) } } })
    d.chat = new CodexChatRuntime({ engines, store: d.store, ...chatOptions })
    d.wiring.attachChat(d.chat)
    await d.wiring.refresh({ force: true })
    d.engine = d.wiring.engine
    d.runtime = () => engines.publicEngines().find(row => row.id === 'antigravity').runtime
    d.said = () => chatEngineChoices(engines.publicEngines()).find(row => row.id === 'antigravity').deskReach
  }
  const close = async () => { await d.wiring.dispose(); d.chat.dispose?.(); d.deskStore.close(); d.store.close() }
  t.after(async () => { await close(); fs.rmSync(dataDir, { recursive: true, force: true }) })
  await open()
  d.restart = async () => { await close(); await open() }
  d.rooms = {}
  /** What the screen does with a message: it always names whether an Agent is chosen. */
  d.say = async (message, { room = 'room-1', ...extra } = {}) => {
    const sent = await d.chat.send({ clientThreadId: room, ...(d.rooms[room] ? { conversationId: d.rooms[room] } : {}), message, engineId: 'antigravity', profileEnabled: false, ...extra })
    d.rooms[room] = sent.conversationId
    return until(() => d.chat.snapshot(sent.conversationId).runs.find(run => run.runId === sent.runId && ['completed', 'failed', 'interrupted'].includes(run.status)))
  }
  /** What the screen does when the person chooses the conversation again. */
  d.look = (room = 'room-1') => d.chat.resume({ conversationId: d.rooms[room], clientThreadId: room, engineId: 'antigravity' })
  /** Antigravity closes itself once nothing has been said for a while. */
  d.idle = async () => { await until(() => d.engine.stats().activeTurns === 0); for (const timer of d.timers.splice(0)) timer(); await until(() => d.engine.stats().residentProcesses === 0) }
  d.folder = () => d.agy.opened.at(-1).cwd
  /** The person opens another Board on the Desk. */
  d.open = boardId => d.deskStore.saveCurrent({ parentGeneration: d.deskStore.current().generation, reason: 'explicit', state: deskState(boardId) })
  d.board = (boardId, room = 'room-1') => d.store.setRoomBoard({ clientThreadId: room, boardId, ts: Date.now() })
  d.cards = async options => { await d.say('read the desk', options); const read = d.agy.answers.at(-1); assert.ok(read && /"cards"/.test(read.text), `the card tool answered: ${JSON.stringify(read)}`); return ['First memo', 'Second memo', 'Open memo'].filter(title => read.text.includes(title)) }
  return d
}

test('the Board of an Antigravity conversation: with another Board the next message goes and reads that Board only, with none the one that is open', async t => {
  const d = await desk(t, { env: READING })
  await d.say('hello')
  d.board(BOARDS.a)
  assert.deepEqual(await d.cards(), ['First memo'], d.agy.answers.at(-1).text)
  d.board(BOARDS.b)
  assert.deepEqual(await d.cards(), ['Second memo'], 'the message after the change goes, and reads the new Board')
  // On no Board: the Board that is open on the Desk at that moment, and no other. It is what the Desk tool of the other engines reads (desk_inspect: 'the current Board').
  d.board(null)
  assert.deepEqual(await d.cards(), ['Open memo'], 'taken off its Board: the open Board, not the one it was on')
  d.open(BOARDS.a)
  assert.deepEqual(await d.cards(), ['First memo'], 'another Board is opened: that one')
  assert.equal(new Set(d.agy.opened.map(row => row.sessionId)).size, 1, 'the same Antigravity conversation all along')
})

test('choosing the conversation again after its Board changed: the screen is answered, and the next message reads the new Board', async t => {
  const d = await desk(t, { env: READING })
  await d.say('hello')
  d.board(BOARDS.a)
  assert.deepEqual(await d.cards(), ['First memo'], d.agy.answers.at(-1).text)
  d.board(BOARDS.b)
  const seen = await d.look()
  assert.equal(seen.conversationId, d.rooms['room-1'])
  assert.deepEqual(await d.cards(), ['Second memo'])
  const before = d.agy.opened.length
  await d.look()
  assert.equal(d.agy.opened.length, before, 'the Board is the same: nothing is opened again')
})

test('Antigravity closed itself while idle: the next message opens it for the Board it names, and a message that cannot be opened changes nothing', async t => {
  const d = await desk(t, { env: READING })
  const { thread } = await d.engine.startThread({ clientThreadId: 'room-9', boardId: BOARDS.a })
  const turn = (boardId, text = 'read the desk') => d.engine.startTurn({ threadId: thread.id, clientThreadId: 'room-9', ...(boardId ? { boardId } : {}), input: [{ type: 'text', text }] })
  // A process that is already open keeps its Board: the same refusal as before.
  await assert.rejects(turn(BOARDS.b), { code: 'BOARD_SCOPE_MISMATCH' })
  await assert.rejects(d.engine.resumeThread({ threadId: thread.id, boardId: BOARDS.b }), { code: 'BOARD_SCOPE_MISMATCH' })
  const read = async boardId => { const had = d.agy.answers.length; await turn(boardId); await until(() => d.agy.answers.length > had); return d.agy.answers.at(-1).text }
  await d.idle()
  d.agy.failLoad = true
  await assert.rejects(turn(BOARDS.b), { code: 'THREAD_RESUME_UNAVAILABLE' })
  d.agy.failLoad = false
  assert.match(await read(BOARDS.a), /First memo/, 'what failed left the conversation as it was')
  await d.idle()
  const text = await read(BOARDS.b)
  assert.ok(text.includes('Second memo') && !text.includes('First memo'))
})

test('no project chosen: the file made with one message is there for the next message, also after EG-Desk was closed and opened again', async t => {
  const d = await desk(t)
  await d.say('make report.md')
  const folder = d.folder()
  assert.deepEqual(fs.readdirSync(folder), ['report.md'])
  await d.say('now correct it')
  assert.equal(d.folder(), folder, 'the next message works in the same folder')
  await d.look()
  await d.idle()
  await d.say('and once more')
  assert.equal(d.folder(), folder)
  await d.restart()
  await d.say('back again')
  assert.equal(d.folder(), folder, 'also after a restart')
  assert.deepEqual(fs.readdirSync(folder), ['report.md'])
  await d.say('hello', { room: 'room-2' })
  assert.deepEqual(fs.readdirSync(d.folder()), [], 'a new conversation begins in an empty folder')
})

test('two conversations that began in the same empty folder one after the other: the file of one is never in the folder of the other', async t => {
  const d = await desk(t)
  await d.say('hello')
  const shared = d.folder()
  await d.idle()
  await d.say('make private.md', { room: 'room-2' })
  assert.equal(d.folder(), shared, 'the folder was free and empty')
  await d.idle()
  await d.say('what is here?')
  assert.notEqual(d.folder(), shared)
  assert.deepEqual(fs.readdirSync(d.folder()), [])
  await d.restart()
  await d.say('and now?')
  assert.notEqual(d.folder(), shared)
  assert.deepEqual(fs.readdirSync(d.folder()), [])
  await d.idle()
  await d.say('mine', { room: 'room-2' })
  assert.equal(d.folder(), shared, 'the conversation that made the file still works there')
  // The note of who works where is a file of EG-Desk's own: without it, or with anything else in it, a folder with files is opened for nobody.
  const note = path.join(path.dirname(shared), 'antigravity-folders.json')
  assert.ok(fs.existsSync(note) && (fs.statSync(note).mode & 0o077) === 0)
  await d.idle()
  fs.writeFileSync(note, 'not what EG-Desk wrote')
  await d.restart()
  await d.say('mine?', { room: 'room-2' })
  assert.notEqual(d.folder(), shared)
  assert.deepEqual(fs.readdirSync(shared), ['private.md'], 'and the file stays where it was')
})

test('the Agent\'s own instructions reach Antigravity: once, again when they change, taken back when no Agent is chosen, and again in a conversation that had to begin anew', async t => {
  const written = { 'agent-1': 'You are Mina. Answer in one short sentence.', 'agent-2': 'You are Joon. Answer as a list.' }
  const profiles = { runProfile: profileId => ({ binding: { profileId, revision: 1, hash: `hash-${written[profileId].length}` }, developerInstructions: written[profileId], model: null }) }
  const d = await desk(t, { env: { EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }, chatOptions: { profiles } })
  const agent = profileId => ({ profileEnabled: true, profileId })
  const heard = async (message, options) => { await d.say(message, options); return d.agy.prompts.at(-1) }
  const label = '[EG-Desk context: agent_instructions]'

  let texts = await heard('hello', agent('agent-1'))
  assert.equal(texts.at(-1), 'hello')
  assert.ok(texts[0].startsWith(label) && texts[0].includes('You are Mina.'), 'before anything else, with the first message')
  assert.ok(!(await heard('go on', agent('agent-1'))).some(text => text.includes(label)), 'not repeated: the conversation has it')
  written['agent-1'] = 'You are Mina. Answer in two sentences.'
  assert.match((await heard('and now', agent('agent-1')))[0], /two sentences/, 'the person changed the Agent')
  assert.match((await heard('another one', agent('agent-2')))[0], /You are Joon/, 'the person chose another Agent')
  await d.idle()
  assert.ok(!(await heard('still there?', agent('agent-2'))).some(text => text.includes(label)), 'Antigravity closed itself: the same conversation is loaded again and has it')

  texts = await heard('no Agent now')
  assert.ok(texts[0].startsWith(label) && /no longer apply/.test(texts[0]) && !texts[0].includes('Joon'))
  assert.deepEqual(await heard('plain'), ['plain'], 'said once')

  await heard('Mina again', agent('agent-1'))
  await d.restart()
  assert.match((await heard('after a restart', agent('agent-1')))[0], /You are Mina/, 'EG-Desk no longer knows what it said: it says it again')
  await d.restart()
  assert.match((await heard('no Agent after a restart'))[0], /no longer apply/)

  await heard('Mina once more', agent('agent-1'))
  await d.idle()
  d.agy.failLoad = true // Antigravity cannot load it: EG-Desk begins a new one for the same conversation, with a summary
  texts = await heard('begin anew', agent('agent-1'))
  assert.equal(d.agy.opened.at(-1).how, 'new')
  assert.ok(texts[0].includes('You are Mina') && /previous conversation summary/.test(texts[1]) && texts.at(-1) === 'begin anew')
})

test('an ordinary Antigravity conversation says nothing about Agents, also after a restart; instructions a failed message carried are said again', async t => {
  const profiles = { runProfile: profileId => ({ binding: { profileId, revision: 1, hash: 'hash-1' }, developerInstructions: 'You are Mina.', model: null }) }
  const d = await desk(t, { chatOptions: { profiles } })
  await d.say('hello')
  await d.restart()
  await d.say('hello again')
  assert.deepEqual(d.agy.prompts, [['hello'], ['hello again']])
  d.agy.failPrompt = true
  const failed = await d.say('with an Agent', { profileEnabled: true, profileId: 'agent-1' })
  assert.equal(failed.status, 'failed')
  d.agy.failPrompt = false
  await d.say('once more', { profileEnabled: true, profileId: 'agent-1' })
  assert.match(d.agy.prompts.at(-1)[0], /You are Mina/)
})

test('what the screen says about the cards of the Desk is what the conversation was given: nothing, reading, or reading with the web cards sent along', async t => {
  const none = await desk(t)
  await none.say('read the desk')
  assert.deepEqual([none.agy.opened.map(row => row.mcpServers.length), none.agy.answers], [[0], [null]], 'no tool was given')
  assert.equal(none.runtime().mcp.enabled, false)
  assert.equal(none.said(), '책상의 카드를 읽거나 조작할 수 없습니다')

  const reading = await desk(t, { env: READING })
  await reading.say('hello')
  reading.board(BOARDS.a)
  assert.deepEqual(await reading.cards(), ['First memo'])
  await reading.idle()
  assert.deepEqual(await reading.cards(), ['First memo'], 'also after Antigravity was closed and opened again')
  assert.deepEqual(reading.agy.opened.map(row => [row.how, row.mcpServers.length]), [['new', 1], ['load', 1], ['load', 1]], 'begun, opened for the Board, opened again after idling')
  assert.deepEqual(reading.agy.answers.at(-1).tools, ['egdesk'], 'one tool, which lists and reads')
  assert.equal(reading.runtime().mcp.enabled, true)
  assert.equal(reading.said(), '책상의 카드를 읽을 수 있지만 조작할 수는 없습니다. 웹 카드는 제목과 주소만 읽습니다')

  const live = await desk(t, { env: { ...READING, EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' } })
  assert.equal(live.runtime().mcp.live?.enabled, true)
  assert.equal(live.said(), '책상의 카드를 읽을 수 있지만 조작할 수는 없습니다. 웹 카드의 글은 함께 보낸 카드만 읽습니다')
})

test('work EG-Desk refused by itself is noted on the answer it belongs to, with what it was, and stays refused', async t => {
  const d = await desk(t)
  const refused = run => run.activities.filter(row => row.id === 'host:engine-refused').map(row => [row.kind, row.status, row.title, row.detail.text])
  assert.deepEqual(refused(await d.say('hello')), [], 'nothing was refused')
  assert.deepEqual(refused(await d.say('try fetch Fetch https://example.test/notes')), [['hostNotice', 'completed', 'Antigravity가 하려던 작업 1개를 EG-Desk가 저절로 거절했습니다', 'Fetch https://example.test/notes']])
  assert.deepEqual(d.agy.answers.map(row => row.outcome), [{ outcome: 'selected', optionId: 'no' }], 'nothing more is allowed than before')
  assert.deepEqual(refused(await d.say('try read Read a.md + Read b.md + Read c.md + Read d.md + Read e.md')).map(row => row.slice(2)), [['Antigravity가 하려던 작업 5개를 EG-Desk가 저절로 거절했습니다', 'Read a.md, Read b.md, Read c.md 외 2개']])
  assert.deepEqual(refused(await d.say('try search -')).map(row => row.slice(2)), [['Antigravity가 하려던 작업 1개를 EG-Desk가 저절로 거절했습니다', '이름을 알려 주지 않은 작업']])
  // Nothing but the refusal came of it: the answer itself says so, as before, and it is not said twice.
  const silent = await d.say('try fetch Fetch https://example.test without a word')
  assert.deepEqual([silent.messages.filter(row => row.role === 'assistant').map(row => row.text), refused(silent)], [['허용되지 않은 도구 권한 요청이 자동으로 거부되어 작업을 실행하지 않았습니다.'], []])
  // Failed after the refusal: no such answer, so the note stands.
  d.agy.failPrompt = 'later'
  const failed = await d.say('try fetch Fetch https://example.test without a word')
  assert.deepEqual([failed.status, refused(failed).length], ['failed', 1])
})

test('Antigravity has no answer strength to choose, so it is not told that EG-Desk changes it; what is said about memory stays', async t => {
  const FLAGS = { EGDESK_CHAT_SETTINGS_BY_TALK: 'on', EGDESK_MEMBRAIN_AUTO: 'on', EGDESK_MEMBRAIN_ONTOLOGY: 'on' }
  const saved = Object.fromEntries(Object.keys(FLAGS).map(name => [name, process.env[name]]))
  t.after(() => { for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value } })
  Object.assign(process.env, FLAGS)
  const d = await desk(t, { chatOptions: { decisionContext: { mode: () => 'on', configured: () => true } } })
  await d.say('answer more carefully')
  const told = d.agy.prompts.at(-1).find(text => text.includes(TALK_NOTE_KEY))
  assert.ok(told?.includes(TALK_NOTE_MEMORY) && !told.includes(TALK_NOTE_SETTINGS), told)
  assert.ok(talkRequestsNote({ env: FLAGS }).includes(TALK_NOTE_SETTINGS), 'other engines are told as before')
})
