// Agent-project room storage and older-build (9c81e91ab) round-trip checks
// (docs/design/EGDESK_SIDE_AGENT_CHAT.md 6.2, 6.3).
// Throwaway SQLite stores only: no engine, no user data.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { localModuleReferences } from './egdesk-bridge-build.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from './egdesk-file-http.mjs'
import { CodexChatRuntime, agentProjectRoomTitle } from './codex-chat-runtime.mjs'
import { createChatHttpHandler } from './codex-bridge-http.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const helperDir = path.dirname(fileURLToPath(import.meta.url))
const OLD = '9c81e91ab'

async function temporary(t, name) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `egdesk-room-project-${name}-`)))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

async function loadOldModule(t, entryFile) {
  const git = (...args) => execFileSync('git', args, {
    cwd: helperDir, encoding: 'utf8',
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  try { git('cat-file', '-e', `${OLD}^{commit}`) } catch {
    t.skip(`옛 판(${OLD})이 이 사본의 git 이력에 없어 번갈아 열어 보지 못합니다.`)
    return null
  }
  const dir = await temporary(t, `old-${entryFile.replace(/[^\w-]/g, '_')}`)
  const waiting = [entryFile]
  const taken = new Set()
  while (waiting.length) {
    const name = waiting.pop()
    if (taken.has(name)) continue
    taken.add(name)
    const source = git('show', `${OLD}:./${name}`)
    await fs.writeFile(path.join(dir, name), source)
    waiting.push(...localModuleReferences(source).map(ref => path.posix.normalize(ref)))
  }
  return import(pathToFileURL(path.join(dir, entryFile)))
}

async function chatDbPath(dir) {
  const name = (await fs.readdir(dir)).find(file => /^chat-[a-f0-9]{64}\.sqlite$/.test(file))
  assert.ok(name, 'chat sqlite file should exist')
  return path.join(dir, name)
}

test('old EG-Desk (9c81e91ab) and this one take turns on chat store: room project is kept, immutable, and absent on older rooms', async t => {
  const oldMod = await loadOldModule(t, 'egdesk-chat-store.mjs')
  if (!oldMod) return
  const openOld = oldMod.openChatStore
  const dataDir = await temporary(t, 'chat-turns')
  const at = { dataDir, ownerScope: 'owner-room-turns' }

  // 1) Old EG-Desk creates a legacy room and messages.
  let old = openOld(at)
  old.createConversation({ clientThreadId: 'legacy-room', title: '예전 대화', createdAt: 1000 })
  old.setRoomAgent({ clientThreadId: 'legacy-room', profileId: 'jian', revision: 1, ts: 1001 })
  old.acceptRequest({
    clientThreadId: 'legacy-room', requestId: 'req-old-1', fingerprint: 'fp-old-1', ts: 1002,
    localMessageId: 'lm-old-1', message: { role: 'user', text: '예전 질문', status: 'accepted' },
  })
  old.appendMessage({
    clientThreadId: 'legacy-room', eventKey: 'ans-old-1', ts: 1003,
    localMessageId: 'lm-old-2', localRunId: 'lr-old-1', requestId: 'req-old-1',
    message: { role: 'assistant', text: '예전 답변', status: 'complete' },
  })
  old.close()

  // 2) New EG-Desk opens the file: legacy room has NO project field; no room_projects table yet.
  let cur = openChatStore(at)
  const legacyBefore = cur.getConversation('legacy-room')
  assert.equal(Object.hasOwn(legacyBefore, 'project'), false, 'older room carries no project field')
  assert.equal(cur.getRoomProject('legacy-room'), null)

  // New creates two project rooms for jian (one will be deleted by the old build to prove no FK breakage).
  cur.createConversation({ clientThreadId: 'room-wiring', title: '지안 · 바다산업 배선', createdAt: 2000 })
  cur.setRoomAgent({ clientThreadId: 'room-wiring', profileId: 'jian', revision: 1, ts: 2000 })
  const bound = cur.setRoomProject({ clientThreadId: 'room-wiring', projectId: 'proj-wiring', title: ' 바다산업 배선 ', ts: 2001 })
  assert.deepEqual(bound, { clientThreadId: 'room-wiring', project: { projectId: 'proj-wiring', title: '바다산업 배선', setAt: 2001 }, created: true })
  // Idempotent repeat succeeds; changing projectId or title is rejected.
  assert.deepEqual(cur.setRoomProject({ clientThreadId: 'room-wiring', projectId: 'proj-wiring', title: '바다산업 배선', ts: 2500 }),
    { clientThreadId: 'room-wiring', project: { projectId: 'proj-wiring', title: '바다산업 배선', setAt: 2001 }, created: false })
  assert.throws(() => cur.setRoomProject({ clientThreadId: 'room-wiring', projectId: 'proj-other', title: '바다산업 배선', ts: 2501 }), { code: 'ROOM_PROJECT_IMMUTABLE' })
  assert.throws(() => cur.setRoomProject({ clientThreadId: 'room-wiring', projectId: 'proj-wiring', title: '바다산업 배선 2차', ts: 2502 }), { code: 'ROOM_PROJECT_IMMUTABLE' })

  cur.createConversation({ clientThreadId: 'room-temp', title: '지안 · 임시 건', createdAt: 2010 })
  cur.setRoomAgent({ clientThreadId: 'room-temp', profileId: 'jian', revision: 1, ts: 2010 })
  cur.setRoomProject({ clientThreadId: 'room-temp', projectId: 'proj-temp', title: '임시 건', ts: 2011 })
  cur.close()

  // PRAGMA user_version stays 5 so the old build opens it cleanly.
  const inspect = new DatabaseSync(await chatDbPath(dataDir), { readOnly: true })
  assert.equal(inspect.prepare('PRAGMA user_version').get().user_version, 5)
  inspect.close()

  // 3) Old EG-Desk opens the file, reads all rooms, writes new messages to both, and deletes room-temp cleanly.
  old = openOld(at)
  assert.equal(old.getConversation('room-wiring').title, '지안 · 바다산업 배선')
  assert.equal(old.listConversations({ limit: 10 }).threads.length, 3)
  old.acceptRequest({
    clientThreadId: 'room-wiring', requestId: 'req-old-on-new', fingerprint: 'fp-on-new', ts: 3000,
    localMessageId: 'lm-on-new-1', message: { role: 'user', text: '옛 판에서 이어 쓴 말', status: 'accepted' },
  })
  old.acceptRequest({
    clientThreadId: 'legacy-room', requestId: 'req-old-2', fingerprint: 'fp-old-2', ts: 3001,
    localMessageId: 'lm-old-3', message: { role: 'user', text: '옛 방에 이어 쓴 말', status: 'accepted' },
  })
  assert.equal(old.deleteConversation('room-temp').deleted, true, 'old build deletes a room without FK failure')
  old.close()

  // 4) New EG-Desk reopens: legacy room still has no project; room-wiring still has its exact immutable project.
  cur = openChatStore(at)
  const legacyAfter = cur.getConversation('legacy-room')
  assert.equal(Object.hasOwn(legacyAfter, 'project'), false)
  assert.deepEqual(cur.getConversation('room-wiring').project, { projectId: 'proj-wiring', title: '바다산업 배선', setAt: 2001 })
  assert.equal(cur.getMessage('room-wiring', 'lm-on-new-1').text, '옛 판에서 이어 쓴 말')
  assert.equal(cur.getMessage('legacy-room', 'lm-old-3').text, '옛 방에 이어 쓴 말')
  // Deleting room-wiring in the new build cleans up room_projects too.
  assert.equal(cur.deleteConversation('room-wiring').deleted, true)
  cur.close()

  const inspectAfter = new DatabaseSync(await chatDbPath(dataDir), { readOnly: true })
  assert.equal(inspectAfter.prepare('SELECT COUNT(*) AS n FROM room_projects WHERE project_id=?').get('proj-wiring').n, 0)
  inspectAfter.close()
})

test('old EG-Desk (9c81e91ab) and this one take turns on desk store: unknown room project field on chat.threads is kept verbatim', async t => {
  const oldMod = await loadOldModule(t, 'egdesk-desk-store.mjs')
  if (!oldMod) return
  const openOldDesk = oldMod.openDeskStore
  const dataDir = await temporary(t, 'desk-turns')
  const at = { dataDir, ownerScope: 'owner-desk-turns' }

  const initialState = {
    version: 1,
    chat: {
      activeThreadId: 'room-wiring',
      threads: [
        { id: 'legacy-room', title: '예전 대화', messages: [{ id: 'm1', role: 'user', content: '예전 말' }] },
        {
          id: 'room-wiring', title: '지안 · 바다산업 배선',
          project: { projectId: 'proj-wiring', title: '바다산업 배선', setAt: 2001 },
          messages: [{ id: 'm2', role: 'user', content: '배선 확인해 줘' }],
        },
      ],
    },
  }

  let cur = openDeskStore(at)
  const gen1 = cur.saveCurrent({ state: initialState, parentGeneration: null, reason: 'explicit' })
  cur.close()

  // Old build reads the saved Desk state, appends a message as the overlay does (spreading the thread object), and writes a new generation.
  let old = openOldDesk(at)
  const loadedByOld = old.current()
  assert.deepEqual(loadedByOld.state.chat.threads[1].project, { projectId: 'proj-wiring', title: '바다산업 배선', setAt: 2001 })
  assert.equal(Object.hasOwn(loadedByOld.state.chat.threads[0], 'project'), false)
  const updatedByOld = {
    ...loadedByOld.state,
    chat: {
      ...loadedByOld.state.chat,
      threads: loadedByOld.state.chat.threads.map(thread => ({
        ...thread,
        messages: [...thread.messages, { id: `old-${thread.id}`, role: 'assistant', content: '옛 판 답' }],
      })),
    },
  }
  old.saveCurrent({ state: updatedByOld, parentGeneration: gen1.generation, reason: 'explicit' })
  old.close()

  // New build reopens and verifies the old build wrote the unknown field back untouched.
  cur = openDeskStore(at)
  const loadedByNew = cur.current()
  assert.deepEqual(loadedByNew.state.chat.threads[1].project, { projectId: 'proj-wiring', title: '바다산업 배선', setAt: 2001 })
  assert.equal(Object.hasOwn(loadedByNew.state.chat.threads[0], 'project'), false)
  assert.equal(loadedByNew.state.chat.threads[1].messages.at(-1).content, '옛 판 답')
  cur.close()
})

test('chat store without room project writes creates no room_projects table, and room lookup skips stateless, forked and Board rooms', async t => {
  const dataDir = await temporary(t, 'chat-lookup')
  const store = openChatStore({ dataDir, ownerScope: 'owner-lookup' })
  t.after(() => store.close())

  store.createConversation({ clientThreadId: 'plain-room', createdAt: 100 })
  assert.equal(store.getRoomProject('plain-room'), null)
  assert.equal(store.findAgentProjectRoom({ agentId: 'jian', projectId: 'p1' }), null)
  const beforeDb = new DatabaseSync(await chatDbPath(dataDir), { readOnly: true })
  assert.equal(beforeDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='room_projects'").get(), undefined)
  beforeDb.close()

  // Normal 1:1 project room, stateless room, forked room, Board room.
  for (const id of ['room-ok', 'room-stateless', 'room-forked', 'room-board']) {
    store.createConversation({ clientThreadId: id, title: `지안 · ${id}`, createdAt: 200 })
    store.setRoomAgent({ clientThreadId: id, profileId: 'jian', revision: 1, ts: 200 })
    store.setRoomProject({ clientThreadId: id, projectId: 'p-panel', title: '하늘테크 제어반', ts: 201 })
  }
  store.bindNative({ clientThreadId: 'room-stateless', conversationId: 'nat-stateless', engineId: 'codex' })
  store.appendEvent({ clientThreadId: 'room-stateless', eventKey: 'bind-s', ts: 202, event: 'native.thread.bound', details: { conversationId: 'nat-stateless', stateless: true } })
  store.bindNative({ clientThreadId: 'room-forked', conversationId: 'nat-forked', engineId: 'codex' })
  store.appendEvent({ clientThreadId: 'room-forked', eventKey: 'bind-f', ts: 203, event: 'native.thread.bound', details: { conversationId: 'nat-forked', forkedFrom: { conversationId: 'nat-src', turnId: 't1', clientThreadId: 'room-ok' } } })
  store.setRoomBoard({ clientThreadId: 'room-board', boardId: 'b-panel', ts: 204 })

  const found = store.findAgentProjectRoom({ agentId: 'jian', projectId: 'p-panel' })
  assert.equal(found?.clientThreadId, 'room-ok')
  assert.deepEqual(store.listAgentProjectRooms('jian').map(item => item.clientThreadId), ['room-ok'])
})

// ---- Task 2: one room per (Agent, project), folder verified before attachToRoom, readable title ----

async function roomRig(t, { agentProjects = true } = {}) {
  const base = await temporary(t, 'room-rig')
  const panelDir = path.join(base, 'panel'), wiringDir = path.join(base, 'wiring')
  await fs.mkdir(panelDir); await fs.mkdir(wiringDir)
  const picks = { panel: panelDir, wiring: wiringDir }
  const files = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(base, 'drafts'), localOwnerScope: 'owner', agentProjects,
    resolveRootSelection: async ({ selectionId }) => picks[selectionId] ?? null,
  })
  t.after(() => files.close())
  const store = openChatStore({ dataDir: path.join(base, 'chat'), ownerScope: 'owner' })
  t.after(() => store.close())
  const profileDir = createPrivateQaTempDirectory('egdesk-room-rig-profiles-')
  const profiles = openProfileStore({ dataDir: profileDir, ownerHash: 'owner' })
  t.after(() => { profiles.close(); return fs.rm(profileDir, { recursive: true, force: true }) })
  const makeAgent = name => {
    const draft = profiles.createDraft({
      name, avatar: { kind: 'initial', value: name[0] }, role: '담당',
      personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.',
    })
    profiles.activate(draft.id, 1, null)
    return draft.id
  }
  const jian = makeAgent('지안')
  const seoyeon = makeAgent('서연')
  const chat = new CodexChatRuntime({
    request: async () => { throw new Error('no engine call expected in room setup') },
    respond: () => false,
    store, requireStore: true, profiles,
    resolveProjectWorkspace: scope => files.resolveProjectWorkspace({ ...scope, ownerScope: 'owner' }),
    ...(agentProjects ? {
      agentProjects: {
        inspect: args => files.inspectAgentProject({ ...args, ownerScope: 'owner' }),
        bindRoom: args => files.bindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
        unbindRoom: args => files.unbindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
      },
    } : {}),
  })
  const fileCall = (op, body = {}) => files.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS[op], body, ownerScope: 'owner' })
  const fileOk = async (op, body = {}) => {
    const res = await fileCall(op, body)
    assert.equal(res.status, 200, `${op}: ${JSON.stringify(res)}`)
    return res.body.result
  }
  const chatHttp = createChatHttpHandler(chat, async () => { throw new Error('local room route must not require engine auth') })
  const postChat = async (pathname, body) => {
    const chunks = [Buffer.from(JSON.stringify(body))]
    const req = Object.assign((async function* () { for (const c of chunks) yield c })(), {
      method: 'POST', url: pathname,
      headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
    })
    let status = 0, raw = ''
    const res = {
      writeHead(code) { status = code },
      end(data) { raw = String(data || '') },
    }
    const handled = await chatHttp(req, res, new URL(`http://127.0.0.1:39218${pathname}`))
    assert.equal(handled, true)
    return { status, body: JSON.parse(raw) }
  }
  return { base, panelDir, wiringDir, picks, files, store, profiles, jian, seoyeon, chat, fileCall, fileOk, postChat }
}

test('Task 2: one room per (Agent, project) named "지안 · 바다산업 배선", binds folder after checking state, and keeps name-only projects out of folder table', async t => {
  const h = await roomRig(t)
  assert.equal(agentProjectRoomTitle('지안', '바다산업 배선'), '지안 · 바다산업 배선')

  const panel = await h.fileOk('entrustProject', { agentId: h.jian, selectionId: 'panel', title: '하늘테크 제어반' })
  const wiring = await h.fileOk('entrustProject', { agentId: h.jian, selectionId: 'wiring', title: '바다산업 배선' })
  const closing = await h.fileOk('entrustProject', { agentId: h.seoyeon, title: '12월 마감' })

  // Foldered project: creates one room with readable title and attaches room to project folder via attachToRoom.
  const first = await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: wiring.projectId })
  assert.equal(first.status, 200, JSON.stringify(first))
  assert.equal(first.body.created, true)
  assert.equal(first.body.thread.title, '지안 · 바다산업 배선')
  assert.equal(first.body.thread.agent.profileId, h.jian)
  assert.deepEqual(first.body.thread.project, { projectId: wiring.projectId, title: '바다산업 배선', setAt: first.body.thread.project.setAt })
  assert.equal(first.body.folder.status, 'connected')

  // Resolving workspace for this room uses the existing attachToRoom binding and verifies the exact folder.
  const ws = await h.files.resolveProjectWorkspace({ ownerScope: 'owner', roomId: first.body.thread.clientThreadId })
  assert.equal(ws.status, 'connected')
  assert.equal(ws.source, 'room')
  assert.equal(ws.projectId, wiring.projectId)
  assert.equal(ws.absolutePath, h.wiringDir)

  // Calling again returns the SAME room; renaming the project later does NOT rewrite the room's original title or project.title.
  await h.fileOk('renameProject', { projectId: wiring.projectId, title: '바다산업 배선 2차' })
  const again = await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: wiring.projectId })
  assert.equal(again.status, 200)
  assert.equal(again.body.created, false)
  assert.equal(again.body.thread.clientThreadId, first.body.thread.clientThreadId)
  assert.equal(again.body.thread.project.title, '바다산업 배선', 'room keeps the project name recorded at creation')

  // A second project for the same Agent gets its own distinct room.
  const second = await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: panel.projectId })
  assert.equal(second.status, 200)
  assert.equal(second.body.created, true)
  assert.notEqual(second.body.thread.clientThreadId, first.body.thread.clientThreadId)
  assert.equal(second.body.thread.title, '지안 · 하늘테크 제어반')

  // Name-only (folderless) project: creates a folderless room and NEVER puts a row into projects/bindings.
  const nameOnly = await h.postChat('/chat/rooms/project', { agentId: h.seoyeon, projectId: closing.projectId })
  assert.equal(nameOnly.status, 200, JSON.stringify(nameOnly))
  assert.equal(nameOnly.body.created, true)
  assert.equal(nameOnly.body.thread.title, '서연 · 12월 마감')
  assert.equal(nameOnly.body.folder.status, 'no-folder')
  assert.equal(await h.files.resolveProjectWorkspace({ ownerScope: 'owner', roomId: nameOnly.body.thread.clientThreadId }), null)
  const listed = await h.fileOk('listProjects')
  assert.deepEqual(listed.projects.find(p => p.projectId === closing.projectId).roomIds, [])

  // Direct bind-room route refuses when the folder was moved/deleted/replaced BEFORE attachToRoom!
  const missingDir = path.join(h.base, 'gone')
  await fs.mkdir(missingDir)
  h.picks.gone = missingDir
  const gone = await h.fileOk('entrustProject', { agentId: h.jian, selectionId: 'gone', title: '사라진 현장' })
  await fs.rm(missingDir, { recursive: true, force: true })
  const directBind = await h.fileCall('bindAgentProjectRoom', { agentId: h.jian, projectId: gone.projectId, roomId: 'room-gone' })
  assert.deepEqual([directBind.status, directBind.body.code, directBind.body.details?.reason], [409, 'PROJECT_RECONNECT_REQUIRED', 'missing'])
  assert.equal(await h.files.resolveProjectWorkspace({ ownerScope: 'owner', roomId: 'room-gone' }), null, 'nothing was attached on missing folder')

  const roomEnsureGone = await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: gone.projectId, clientThreadId: 'room-gone-2' })
  assert.deepEqual([roomEnsureGone.status, roomEnsureGone.body.code], [409, 'PROJECT_RECONNECT_REQUIRED'])
  assert.equal(h.store.getConversation('room-gone-2'), null, 'no orphan room created when folder verification fails')

  // Withdrawn project is refused on both bind-room and room ensure.
  await h.fileOk('withdrawProject', { agentId: h.jian, projectId: panel.projectId })
  const withdrawnBind = await h.fileCall('bindAgentProjectRoom', { agentId: h.jian, projectId: panel.projectId, roomId: 'room-withdrawn' })
  assert.deepEqual([withdrawnBind.status, withdrawnBind.body.code], [409, 'PROJECT_WITHDRAWN'])
  const withdrawnRoom = await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: panel.projectId })
  assert.deepEqual([withdrawnRoom.status, withdrawnRoom.body.code], [409, 'PROJECT_WITHDRAWN'])
})

test('Task 2 switch off: bind-room and /chat/rooms/project both return 404 NOT_FOUND', async t => {
  const h = await roomRig(t, { agentProjects: false })
  const bindOff = await h.fileCall('bindAgentProjectRoom', { agentId: h.jian, projectId: 'p1', roomId: 'r1' })
  assert.deepEqual([bindOff.status, bindOff.body.code], [404, 'NOT_FOUND'])
  const roomOff = await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: 'p1' })
  assert.deepEqual([roomOff.status, roomOff.body.code], [404, 'NOT_FOUND'])
})
