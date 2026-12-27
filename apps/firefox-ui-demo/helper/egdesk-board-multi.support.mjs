// Shared rig of the EGDESK_BOARD_MULTI_COLLAB tests. Real: CodexChatRuntime.sendBoard, the chat SQLite store.
// Synthetic: the three engine transports, the Agent profiles, the decision model. No network, no CLI, no account.
import os from 'node:os'
import path from 'node:path'
import * as fs from 'node:fs/promises'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { ContextRuntime } from './egdesk-context-runtime.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from './egdesk-file-http.mjs'

export const ROOM = 'room-multi'
export const FLAG = 'EGDESK_BOARD_MULTI_COLLAB'
export const OFF_VALUES = [undefined, '', 'off', '0', '1', 'true', 'ON']
const PEER_PROOF = 'c'.repeat(64)

/** A private folder of this test, gone when the test ends. */
export async function privateFolder(t, name) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `egdesk-${name}-`)))
  await fs.chmod(dir, 0o700)
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 })) // a store may still be finishing a write
  return dir
}

/** Runs fn with these environment values (undefined = unset) and puts the old ones back. */
export async function withEnv(values, fn) {
  const old = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
  const set = ([key, value]) => { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  Object.entries(values).forEach(set)
  try { return await fn() } finally { Object.entries(old).forEach(set) }
}
export const multiOn = fn => withEnv({ [FLAG]: 'on', EGDESK_CLAUDE_BOARD: undefined, EGDESK_CLAUDE_BOARD_PEERS: undefined }, fn)

export const settle = async (rounds = 40) => { for (let i = 0; i < rounds; i++) await new Promise(resolve => setImmediate(resolve)) }
/** Waits for something that needs the disk: the first value of look() that is not null or false. */
async function until(look, what) {
  for (let i = 0; i < 1000; i++) { const found = look(); if (found) return found; await new Promise(resolve => setTimeout(resolve, 2)) }
  throw new Error(`Did not happen: ${what}`)
}

export const TEAM = {
  'p-jian': { label: '지안', engine: 'codex' },
  'p-doyun': { label: '도윤', engine: 'claude' },
  'p-seoyeon': { label: '서연', engine: 'antigravity' },
}

function fakeEngine(id, world, slot) {
  let threads = 0, turns = 0
  return {
    id,
    describe: () => ({ id, profiles: [{ id: slot, active: true }] }),
    refresh: async () => ({}),
    capabilities: () => new Set(['stream', 'resume', ...(id === 'claude' ? ['dynamicTools'] : [])]),
    ownerKey: () => `${id}:synthetic:${slot}`, isReady: () => true, models: () => null,
    ...(id === 'antigravity' ? { neutralFolder: () => world.dir } : {}), // where a conversation without a project runs
    async startThread(params) {
      await world.beforeThread?.(id, params)
      const thread = { id: `${id}-thread-${++threads}` }
      world.threadParams.push({ engineId: id, params, threadId: thread.id })
      return { thread, cwd: params.cwd || '/work' }
    },
    async resumeThread(params) { return { thread: { id: params.threadId, turns: [] }, cwd: params.cwd || '/work' } },
    async releaseThread() { return { status: 'unsubscribed' } },
    async startTurn(params) {
      await world.beforeTurn?.(id, params)
      world.turns.push({ engineId: id, params })
      return { turn: { id: `${id}-turn-${++turns}`, status: 'inProgress', items: [] } }
    },
    interruptTurn: async () => {}, respond: (rpcId, result) => { world.replies.set(rpcId, result) }, subscribe: () => () => {}, dispose: async () => {},
  }
}

/** One Board room with its Agents on up to three engines. codexSlots: more Codex accounts, each with an app-server of its own. `runtime` adds or replaces options of the chat runtime (a function gets the world). */
export async function boardWorld(t, { team = TEAM, savedRoster = true, codexSlots = [], room = ROOM, runtime = {} } = {}) {
  const dir = await privateFolder(t, 'board-multi')
  const world = { dir, room, team: structuredClone(team), turns: [], threadParams: [], steers: [], events: [], replies: new Map(), auth: null, beforeThread: null, beforeTurn: null, sent: 0, clock: 1_000_000 }
  const store = world.store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'synthetic-board-multi' })
  t.after(() => { try { store.close() } catch { /* closed by the test */ } })
  let threads = 0, turns = 0
  const request = slot => async (method, params) => {
    if (method === 'thread/start') {
      await world.beforeThread?.('codex', params)
      const id = `codex-thread-${++threads}`
      world.threadParams.push({ engineId: 'codex', slot, params, threadId: id })
      return { thread: { id }, cwd: '/work', model: 'synthetic-codex' }
    }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
    if (method === 'config/read') return { config: { developer_instructions: null } }
    if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
    if (method === 'turn/interrupt') return {}
    if (method === 'turn/steer') { world.steers.push(params); return { turnId: params.expectedTurnId } }
    if (method !== 'turn/start') throw new Error(`Unexpected method: ${method}`)
    await world.beforeTurn?.('codex', params)
    world.turns.push({ engineId: 'codex', slot, params })
    return { turn: { id: `codex-turn-${++turns}`, status: 'inProgress', items: [] } }
  }
  const engines = [
    createCodexEngineAdapter({ request: request(null), respond: (rpcId, result) => { world.replies.set(rpcId, result) }, getOwnerKey: () => 'codex:synthetic:default', isReady: () => true, getBoardPeerContract: () => PEER_PROOF, ...(codexSlots.length ? {
      describe: () => ({ id: 'codex', profiles: [{ id: 'codex-default', active: true }, ...codexSlots.map(id => ({ id, active: false, status: 'available' }))] }),
      profiles: { ensureReady: async () => {}, snapshot: id => (codexSlots.includes(id) ? { auth: { isLoggedIn: true, authMode: 'chatgpt', accountEmail: `${id}@example.com` } } : null), capabilities: () => null, dispose: async () => {},
        request: (id, method, params) => request(id)(method, params), respond: (id, rpcId, result) => { world.replies.set(rpcId, result) } },
    } : {}) }),
    fakeEngine('claude', world, 'claude-default'), fakeEngine('antigravity', world, 'antigravity-default'),
  ]
  world.profiles = { runProfile(profileId, revision) {
    const agent = world.team[profileId]
    if (!agent) throw Object.assign(new Error('No such Agent'), { code: 'PROFILE_NOT_FOUND', httpStatus: 404 })
    return {
      binding: { profileId, revision: revision ?? agent.revision ?? 1, hash: `hash-${profileId}-${agent.revision ?? 1}` }, developerInstructions: `You are ${profileId}`, toolCeiling: agent.toolCeiling ?? null,
      model: agent.engine ? { engine: agent.engine, modelId: agent.modelId ?? null, effort: null, ...(agent.engineProfileId ? { engineProfileId: agent.engineProfileId } : {}) } : null,
    }
  } }
  const chat = world.chat = new CodexChatRuntime({
    engines, store, requireStore: true, profiles: world.profiles, now: () => ++world.clock, getOwnerKey: () => 'codex:synthetic:default', getBoardPeerContract: () => PEER_PROOF,
    resolveProjectWorkspace: async () => null, emit: event => world.events.push(event), emitLegacy: () => {}, verifyFile: async () => null, ...(typeof runtime === 'function' ? runtime(world) : runtime),
  })
  for (const args of [[true], ['claude', true], ['antigravity', true]]) chat.setConnection(...args)
  world.members = () => [{ kind: 'user', role: 'owner' }, ...Object.entries(world.team).map(([profileId, agent]) => ({ kind: 'agent', profileId, label: agent.label, role: 'member' }))]
  world.idOf = label => Object.entries(world.team).find(([, agent]) => agent.label === label)?.[0]
  if (savedRoster) { store.createConversation({ clientThreadId: room }); store.setRoomMembers({ clientThreadId: room, members: world.members(), ts: 1 }) }

  /** What the screen showed the person before sending: v2 also names each recipient's engine and the shared cards. */
  world.expectation = (message, { version = 2, engine = 'codex', lead = null, engines: said = {}, cards = [] } = {}) => {
    const mentioned = [...new Set([...message.matchAll(/@([\p{L}\p{N}]+)/gu)].map(match => world.idOf(match[1])).filter(Boolean))]
    const ids = mentioned.length ? mentioned : lead ? [lead] : []
    return {
      version, clientThreadId: room, engine, route: 'board', reason: mentioned.length ? 'mentions' : 'lead', leadProfileId: lead, recipientIds: ids,
      roster: world.members().map(member => [member.kind, member.profileId ?? null, member.label ?? null, member.role]),
      ...(version === 2 ? { recipientEngines: ids.map(id => [id, said[id] ?? world.team[id].engine ?? engine]), sharedCardIds: cards } : {}),
    }
  }
  world.body = (message, { version = 2, engine = 'codex', lead = null, engines: said, expect = true, requestId = `req-${++world.sent}`, ...extra } = {}) => ({
    clientThreadId: room, engineId: engine, members: world.members(), message, requestId, ...(lead ? { profileId: lead } : {}), leadProfileId: lead,
    ...(expect ? { expectedBoardDelivery: world.expectation(message, { version, engine, lead, engines: said, cards: extra.boardCards?.map(card => card.cardId) }) } : {}), ...extra,
  })
  world.send = (message, options) => chat.sendBoard(world.body(message, options), { authenticateRecipient: (body, run) => world.auth?.(body, run) })

  /** The member's turn ends the way its own engine ends it: Claude's one text item carries no phase. */
  world.answer = async (row, text, status = 'completed') => {
    const engineId = row.conversationId.split('-')[0], at = { threadId: row.conversationId, turnId: row.runId }
    const slot = world.turns.find(turn => turn.params.threadId === row.conversationId)?.slot ?? undefined
    if (text) await chat.handleNotification({ method: 'item/completed', params: { ...at, item: { id: `say-${row.runId}`, type: 'agentMessage', ...(engineId === 'claude' ? {} : { phase: 'final_answer' }), text } } }, engineId, slot)
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: row.conversationId, turn: { id: row.runId, status, items: [] } } }, engineId, slot)
    await settle()
  }
  /** The latest started run of a member, also one that began after the send answered. */
  world.started = (profileId, from = 0) => world.events.slice(from).filter(event => event.event === 'run.started' && event.details?.board?.profileId === profileId).at(-1) ?? null
  /** The same of a member that waited for an earlier one, once it runs and its send is over. from: how many events there were before (for a member that answered earlier too). */
  world.next = async (profileId, from = 0) => {
    await until(() => world.started(profileId, from) && world.turnOf(profileId) && !chat.locks.size, `${profileId} starts`)
    await settle(5)
    return { ...world.started(profileId, from), engineId: world.turnOf(profileId).engineId }
  }
  world.turnOf = profileId => { const run = world.started(profileId); return run ? world.turns.filter(turn => turn.params.threadId === run.conversationId).at(-1) : null }
  world.updates = () => world.events.filter(event => event.event === 'board.route.updated')
  world.quotes = turn => { const value = turn?.params.additionalContext?.egdesk_board_peer?.value; return value ? JSON.parse(value.slice(value.indexOf('\n') + 1)) : null }
  return world
}

const OWNER = 'owner', PORT = 39218
const NATIVE = Object.freeze({ method: 'POST', url: '/v1/files', headers: { host: `127.0.0.1:${PORT}` }, socket: { remoteAddress: '127.0.0.1' } }) // the desktop app itself, no web page

/** The same room over the real file adapter, project records and context store: what a person can put on a message there. */
export async function sourcesWorld(t, { runtime = {}, projects = true, ...options } = {}) {
  const base = await privateFolder(t, 'board-sources'), folders = new Map(), channel = {}
  const openFiles = () => createEGDeskFileHttpAdapter({ draftDirectory: path.join(base, 'drafts'), localOwnerScope: OWNER, port: PORT, agentProjects: projects, resolveRootSelection: async ({ selectionId }) => folders.get(selectionId) ?? null })
  const files = openFiles()
  t.after(() => files.close())
  const mine = fn => args => fn({ ...args, ownerScope: OWNER })
  const managedFileView = { ownerScope: OWNER, resolveCaptureSource: mine(files.resolveCaptureSource), resolvePickedFile: mine(files.resolvePickedFile) }
  const open = path.join(base, 'open')
  await fs.mkdir(open)
  const contextDir = path.join(base, 'context-data')
  const contextStore = new ImmutableContextStore({ dataDir: contextDir, allowedRoots: [open], managedFileView })
  let world
  const contexts = new ContextRuntime({ store: contextStore, reader: null, getOwnerKey: () => 'codex:synthetic:default', getAuthority: hints => world.chat.contextAuthority(hints), schemaReady: () => world.toolsReady })
  world = await boardWorld(t, { ...options, runtime: made => {
    world = made
    made.toolsReady = true
    return {
      contexts, boardCollab: { inspectFile: args => files.inspectFileProjectAccess({ ...args, ownerScope: OWNER, roots: [open] }), openProjects: () => files.openAgentProjectReader({ ownerScope: OWNER }) },
      ...(projects ? { agentProjects: { inspect: mine(files.inspectAgentProject), bindRoom: mine(files.bindAgentProjectRoom), unbindRoom: mine(files.unbindAgentProjectRoom) } } : {}),
      ...(typeof runtime === 'function' ? runtime(made) : runtime),
    }
  } })
  const call = async (operation, body, request = NATIVE) => {
    const answer = await files.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS[operation], ownerScope: OWNER, body, request })
    if (answer.status !== 200) throw Object.assign(new Error(JSON.stringify(answer.body)), { code: answer.body.code })
    return answer.body.result
  }
  return Object.assign(world, {
    base, files, contexts, contextStore, call,
    /** The file owner as after a restart of the app: same records, no folder open. */
    async restartedFiles() { await files.close(); const again = openFiles(); t.after(() => again.close()); return again },
    /** A file of this test; its folder is made when needed. */
    async file(name, text) { const file = path.join(base, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); return file },
    async entrust(agentId, folder, title = folder) { folders.set(folder, path.join(base, folder)); await fs.mkdir(path.join(base, folder), { recursive: true }); return (await call('entrustProject', { agentId, selectionId: folder, title })).projectId },
    withdraw: (agentId, projectId) => call('withdrawProject', { agentId, projectId }),
    /** The person picks one file for this room, as the native picker tells it. */
    async pick(file, id = `in-${path.basename(file)}`) {
      channel.token ??= (await call('openPickerChannel', {})).token
      const request = { ...NATIVE, headers: { ...NATIVE.headers, 'x-egdesk-picker-channel': channel.token } }
      const { requestId } = await call('beginPicker', { purpose: 'chat-file' }, request)
      const { selectionId } = await call('completePicker', { requestId, absolutePath: file, clientThreadId: world.room, attachmentId: id }, request)
      return { ...world.byPath(file, id), pickedFileId: selectionId }
    },
    byPath: (file, id = `in-${path.basename(file)}`) => ({ id, kind: 'file', label: path.basename(file), capturedAt: 1, sourceRef: { kind: 'file', resourceId: file, path: file }, captureScope: { type: 'file' } }),
    /** The open working copy of a File Card in a folder of this test. */
    async draft(folder, name) {
      folders.set(folder, path.join(base, folder))
      const { directoryId } = await call('registerRoot', { selectionId: folder })
      const row = (await call('listDirectory', { directoryId })).entries.find(entry => entry.name === name)
      const draft = await call('createDraft', { fileId: row.id })
      return { draft, attachment: { id: `card-${name}`, kind: 'file', label: name, capturedAt: 1, sourceRef: { kind: 'file', resourceId: draft.fileId, viewId: `view-${name}` }, captureScope: { type: 'file' },
        managedFileView: { fileId: draft.fileId, draftId: draft.id, head: draft.head, revision: draft.bufferRevision } } }
    },
    page: (url, text, { id = `page-${url}`, truncated = false, ...sourceRef } = {}) => ({ id, kind: 'browser', label: '열어 둔 웹 페이지', capturedAt: 1, sourceRef: { kind: 'browser', resourceId: url, url, viewId: 'card-1', ...sourceRef },
      captureScope: { type: 'document-text', locator: 'body' }, content: { text, mime: 'text/plain', truncated } }),
    card: (text, sourceRef = {}) => ({ id: `card-${text.slice(0, 8)}`, kind: 'board', label: '보드에서 고른 메모', capturedAt: 1, sourceRef: { kind: 'board', resourceId: 'card-9', viewId: 'card-9', ...sourceRef },
      captureScope: { type: 'board-selection', locator: 'memo' }, content: { text, mime: 'text/plain', truncated: false } }),
    /** The sources a turn was told of ([] when none). */
    captured: turn => JSON.parse(turn?.params.additionalContext?.egdesk_context?.value ?? '{"captures":[]}').captures,
    /** What the member's own tool answers for one source. */
    async read(row, sourceId) {
      const id = `read-${++world.sent}`, turn = world.turns.find(entry => entry.params.threadId === row.conversationId)
      await world.chat.handleServerRequest({ id, method: 'item/tool/call', params: { threadId: row.conversationId, turnId: row.runId, callId: id, tool: 'egdesk_read_source', arguments: { snapshotId: sourceId, intent: 'Read the selected source' } } }, row.engineId, turn.slot ?? undefined)
      return JSON.stringify(await until(() => world.replies.get(id), 'an answer to egdesk_read_source'))
    },
    /** Copies kept on this computer for one account. */
    async kept(ownerKey) { return (await fs.readdir(path.join(contextDir, 'context', contextStore.ownerScope(ownerKey), 'sources')).catch(() => [])).length },
  })
}
