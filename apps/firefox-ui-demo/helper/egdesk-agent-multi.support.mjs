// The rig of the step 4 tests (flag EGDESK_AGENT_MULTI_SEARCH): the real project store, chat store, profile store and chat runtime in a temporary folder,
// with a made-up Codex engine. Nothing leaves the machine and no model is called. Every name and sentence is invented.
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AGENT_OTHER_PROJECT_TALK_KEY, CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from './egdesk-file-http.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

export const NO_MEMORY = Object.freeze({ nodes: [], prohibitions: [], membrainLog: [] }) // a memory in which nothing was ever forgotten
const tick = () => new Promise(resolve => setImmediate(resolve))
const clone = value => JSON.parse(JSON.stringify(value))

export async function temporary(t, name) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `egd-multi-${name}-`)))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

/** multi: the switch of step 4. projects: the switch of step 2, without which step 4 does nothing. */
export async function multiRig(t, { multi = true, projects = true, readMemoryGraph = () => NO_MEMORY, decisionContext = null } = {}) {
  const base = await temporary(t, 'rig')
  const folders = {}
  for (const key of ['panel', 'wiring', 'other']) {
    folders[key] = path.join(base, key)
    await fs.mkdir(folders[key])
  }
  const files = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(base, 'drafts'), localOwnerScope: 'owner', agentProjects: true,
    resolveRootSelection: async ({ selectionId }) => folders[selectionId] ?? null,
  })
  t.after(() => files.close())
  const store = openChatStore({ dataDir: path.join(base, 'chat'), ownerScope: 'owner' })
  t.after(() => store.close())
  const profileDir = createPrivateQaTempDirectory('egdesk-multi-profiles-')
  const profiles = openProfileStore({ dataDir: profileDir, ownerHash: 'owner' })
  t.after(() => { profiles.close(); return fs.rm(profileDir, { recursive: true, force: true }) })
  const makeAgent = name => {
    const draft = profiles.createDraft({ name, avatar: { kind: 'initial', value: name[0] }, role: '담당', personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.', model: { engine: 'codex' } })
    profiles.activate(draft.id, 1, null)
    return draft.id
  }
  const jian = makeAgent('지안'), seoyeon = makeAgent('서연')

  let clock = 1_760_000_000_000, seq = 0
  const now = () => (clock += 100)
  const calls = [], hooks = { beforeTurn: null }
  const thread = (id, params) => ({ thread: { id, turns: [] }, cwd: params?.cwd || '/work', sandbox: params?.sandbox === 'read-only' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite', networkAccess: true }, approvalPolicy: params?.approvalPolicy || 'on-request' })
  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      calls.push({ method, params: clone(params ?? {}) })
      switch (method) {
        case 'thread/start': return thread(`codex-t-${++seq}`, params)
        case 'thread/resume': return thread(params.threadId, params)
        case 'thread/unsubscribe': return { status: 'unsubscribed' }
        case 'thread/delete': return { deleted: true }
        case 'turn/start': await hooks.beforeTurn?.(params); return { turn: { id: `codex-turn-${++seq}`, status: 'inProgress', items: [] } }
        case 'turn/interrupt': return {}
        case 'config/read': return { config: { sandbox_mode: 'workspace-write' }, layers: [] }
        // A room without a folder runs no command: the thread has to say so itself, or the runtime starts nothing.
        case 'experimentalFeature/list': return { data: ['shell_tool', 'browser_use', 'browser_use_external', 'computer_use'].map(name => ({ name, enabled: !(params?.threadId && name === 'shell_tool'), stage: 'stable' })), nextCursor: null }
        case 'mcpServerStatus/list': return { data: [], nextCursor: null }
        default: throw new Error(`unexpected codex method: ${method}`)
      }
    },
    respond: () => true, getThreadDelete: () => true,
  })
  const chat = new CodexChatRuntime({
    engines: [codex], store, requireStore: true, profiles, now,
    getOwnerKey: () => 'codex:owner', getThreadDelete: () => true, verifyFile: async () => null,
    resolveProjectWorkspace: scope => files.resolveProjectWorkspace({ ...scope, ownerScope: 'owner' }),
    readMemoryGraph, decisionContext,
    ...(projects ? { agentProjects: {
      inspect: args => files.inspectAgentProject({ ...args, ownerScope: 'owner' }),
      bindRoom: args => files.bindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
      unbindRoom: args => files.unbindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
    } } : {}),
    ...(multi ? { agentMultiSearch: true } : {}),
  })
  chat.setConnection('codex', true)
  const drain = async () => { await chat.queue; await tick(); await chat.queue }
  t.after(drain)

  const natives = new Map() // room -> its native conversation, as the screen keeps it
  const file = async (pathname, body) => {
    const res = await files.dispatch({ method: 'POST', pathname, ownerScope: 'owner', body })
    assert.equal(res.status, 200, JSON.stringify(res))
    return res.body.result
  }
  const rig = {
    base, files, store, profiles, chat, codex, calls, hooks, jian, seoyeon, now, drain,
    async entrust(agentId, selectionId, title) { return file(EGDESK_FILE_ENDPOINTS.entrustProject, selectionId ? { agentId, selectionId, title } : { agentId, title }) },
    async withdraw(agentId, projectId) { return file(EGDESK_FILE_ENDPOINTS.withdrawProject, { agentId, projectId }) },
    /** An Agent's room for a project given to it. */
    async projectRoom(selectionId, title, agentId = jian) {
      const { projectId } = await rig.entrust(agentId, selectionId, title)
      return { projectId, room: (await chat.ensureAgentProjectRoom({ agentId, projectId })).thread.clientThreadId }
    },
    /** A room written to the store without the runtime. */
    plainRoom(clientThreadId, { agentId = jian, title = '일반 대화' } = {}) {
      store.createConversation({ clientThreadId, title, createdAt: now() })
      if (agentId) store.setRoomAgent({ clientThreadId, profileId: agentId, revision: null, ts: now() })
      return clientThreadId
    },
    /** A room whose engine conversation was started without saved history ({ stateless: true }) or branched ({ forkedFrom }). */
    boundRoom(clientThreadId, details, options = {}) {
      rig.plainRoom(clientThreadId, options)
      const conversationId = `conv-${clientThreadId}`
      store.bindNative({ clientThreadId, conversationId })
      store.appendEvent({ clientThreadId, eventKey: `bind:${clientThreadId}`, event: 'native.thread.bound', ts: now(), details: { conversationId, ...details } })
      return clientThreadId
    },
    /** A Board room, with this Agent as a member or with nobody in it. */
    boardRoom(clientThreadId, { agentId = jian, empty = false } = {}) {
      rig.plainRoom(clientThreadId, { agentId, title: '보드 방' })
      if (empty) store.appendEvent({ clientThreadId, eventKey: `empty:${clientThreadId}`, event: 'board.roster_empty', ts: now(), details: {} })
      else store.setRoomMembers({ clientThreadId, ts: now(), members: [{ memberKey: 'user', kind: 'user', profileId: null, label: '사람', role: 'owner' }, { memberKey: `agent:${agentId}`, kind: 'agent', profileId: agentId, label: '지안', role: 'member' }] })
      return clientThreadId
    },
    find(query, more = {}, options) { return chat.searchAgentTalk({ agentId: jian, query, ...more }, options) },
    write(clientThreadId, localMessageId, role, text, more = {}) {
      const ts = now()
      store.appendMessage({ clientThreadId, eventKey: `write:${localMessageId}:${ts}`, ts, localMessageId, message: { role, text, status: role === 'user' ? 'accepted' : 'complete', ...more } })
      return { clientThreadId, localMessageId }
    },
    async send(room, message, more = {}, agentId = jian) {
      const sent = await chat.send({ clientThreadId: room, ...(natives.has(room) ? { conversationId: natives.get(room) } : {}), ...(agentId ? { profileId: agentId } : {}), message, ...more })
      if (sent.conversationId) natives.set(room, sent.conversationId)
      return sent
    },
    async finish(sent, text, status = 'completed') {
      if (text) await chat.handleNotification({ method: 'item/completed', params: { threadId: sent.conversationId, turnId: sent.runId, item: { id: `item-${++seq}`, type: 'agentMessage', phase: 'final_answer', text } } })
      await chat.handleNotification({ method: 'turn/completed', params: { threadId: sent.conversationId, turnId: sent.runId, turn: { id: sent.runId, status, items: [] } } })
      await drain()
    },
    async say(room, message, answer = '알겠습니다.', more = {}, agentId = jian) {
      const sent = await rig.send(room, message, more, agentId)
      await rig.finish(sent, answer)
      return sent
    },
    /** What left with the turn of this message (null: nothing under that key). */
    turnOf(message) { return calls.filter(call => call.method === 'turn/start' && call.params.input?.at(-1)?.text === message) },
    contextOf(message, key = AGENT_OTHER_PROJECT_TALK_KEY, at = -1) { return rig.turnOf(message).at(at)?.params.additionalContext?.[key]?.value ?? null },
    runOf(sent) { return chat.runs.get(`${sent.conversationId}/${sent.runId}`) },
    said(room) { return store.listMessages(room, { limit: 500 }).messages.map(message => message.text) },
  }
  return rig
}

/** The quoted lines of a block, without its tags and its explanation. */
export const quoted = block => (block ?? '').split('\n').filter(line => line.startsWith('['))
