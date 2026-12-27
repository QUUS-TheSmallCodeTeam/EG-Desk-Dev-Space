// Task 5: backend enforcement for Agent-project rooms (called directly without UI):
// 1) Folder verification before send (same dev/ino check as Board/room projects)
// 2) Withdrawn projects cannot receive new sends (with or without profileId)
// 3) Folderless (name-only) project rooms cannot edit files or run commands (Codex, Claude, own-tools)
// 4) Antigravity cannot be held to that yet: a conversation without a folder is refused before anything is stored, with a code and words of its own
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'
import { createChatHttpHandler } from './codex-bridge-http.mjs'
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from './egdesk-file-http.mjs'
import { createFileToolsProvider } from './egdesk-file-tools.mjs'
import { createCommandExecutorProvider } from './egdesk-command-executor.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { PROFILE_CEILING_UNSUPPORTED_TEXT, profileSendErrorText, submissionFailureStatus } from '../overlay/resources/EGDeskChatState.sys.mjs'

const clone = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))

async function temporary(t, name) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `egdesk-send-guards-${name}-`)))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

async function sendRig(t, { agentProjects = true, engine = 'codex', ownTools = false } = {}) {
  const base = await temporary(t, `rig-${engine}`)
  const panelDir = path.join(base, 'panel'), wiringDir = path.join(base, 'wiring')
  await fs.mkdir(panelDir); await fs.mkdir(wiringDir)
  await fs.writeFile(path.join(wiringDir, 'note.txt'), '원본 내용\n')
  const picks = { panel: panelDir, wiring: wiringDir }
  const files = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(base, 'drafts'), localOwnerScope: 'owner', agentProjects,
    resolveRootSelection: async ({ selectionId }) => picks[selectionId] ?? null,
  })
  t.after(() => files.close())

  const store = openChatStore({ dataDir: path.join(base, 'chat'), ownerScope: 'owner' })
  t.after(() => store.close())

  const profileDir = createPrivateQaTempDirectory('egdesk-send-guards-profiles-')
  const profiles = openProfileStore({ dataDir: profileDir, ownerHash: 'owner' })
  t.after(() => { profiles.close(); return fs.rm(profileDir, { recursive: true, force: true }) })
  const makeAgent = (name, { modelEngine = engine === 'antigravity' ? null : engine, toolCeiling } = {}) => { // an Agent names Codex or Claude, or no engine: Antigravity is chosen in the conversation
    const draft = profiles.createDraft({
      name, avatar: { kind: 'initial', value: name[0] }, role: '담당',
      personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.',
      ...(modelEngine ? { model: { engine: modelEngine } } : {}),
      ...(toolCeiling ? { toolCeiling } : {}),
    })
    profiles.activate(draft.id, 1, null)
    return draft.id
  }
  const jian = makeAgent('지안')
  const seoyeon = makeAgent('서연')

  const codexCalls = [], codexReplies = [], claudeTransports = [], events = []
  let seq = 0
  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      codexCalls.push({ method, params: clone(params ?? {}) })
      if (method === 'thread/start') {
        const readOnly = params?.sandbox === 'read-only'
        return {
          thread: { id: `codex-t-${++seq}` }, cwd: params?.cwd || '/work',
          sandbox: { type: readOnly ? 'readOnly' : 'workspaceWrite', networkAccess: !readOnly },
          approvalPolicy: params?.approvalPolicy || 'on-request',
        }
      }
      if (method === 'thread/resume') {
        const readOnly = params?.sandbox === 'read-only'
        return {
          thread: { id: params.threadId, turns: [] }, cwd: params?.cwd || '/work',
          sandbox: { type: readOnly ? 'readOnly' : 'workspaceWrite', networkAccess: !readOnly },
          approvalPolicy: params?.approvalPolicy || 'on-request',
        }
      }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method === 'turn/start') return { turn: { id: `codex-turn-${++seq}`, status: 'inProgress', items: [] } }
      if (method === 'config/read') return { config: { sandbox_mode: 'workspace-write' }, layers: [] }
      if (method === 'experimentalFeature/list') {
        return {
          data: ['shell_tool', 'browser_use', 'browser_use_external', 'computer_use'].map(name => ({
            name, enabled: !(params?.threadId && name === 'shell_tool'), stage: 'stable',
          })),
          nextCursor: null,
        }
      }
      if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
      throw new Error(`unexpected codex method: ${method}`)
    },
    respond: (...args) => { codexReplies.push(args); return true },
  })
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({
      installed: true, version: '2.1.300', versionStatus: 'untested',
      auth: { status: 'signedIn', method: 'claudeai', account: 'owner\x40example.com', label: 'Claude Max' },
    }),
    env: {}, defaultCwd: base, residentLimit: 4, resolveExecutable: () => '/fake/claude',
    createTransport: options => {
      const transport = {
        options, sent: [], replies: [], closed: false,
        async start() {},
        sendUserMessage(content) { this.sent.push(clone(content)) },
        respondControl(id, answer) { this.replies.push({ id, ...clone(answer) }); return true },
        info: () => ({ init: { billsApiKey: false } }),
        async interrupt() {},
        async close() { if (!this.closed) { this.closed = true; options.onExit() } },
        control(requestId, request) { return options.controlHandlers[request.subtype](request, { requestId }) },
      }
      claudeTransports.push(transport)
      return transport
    },
  })

  // Its program is never really started: each try is counted and fails at once.
  const antigravityStarts = []
  const antigravity = engine !== 'antigravity' ? null : createAntigravityEngineAdapter({
    snapshot: () => ({
      installed: true, version: '1.5.24', versionStatus: 'supported',
      auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
      models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    }),
    defaultCwd: base, resolveExecutable: () => process.execPath,
    clientOptions: { spawnImpl: (...args) => { antigravityStarts.push(args); throw new Error('not started in tests') } },
  })
  if (antigravity) t.after(() => antigravity.dispose())

  const neutralDir = path.join(base, 'empty-neutral')
  await fs.mkdir(neutralDir)
  let chat = null
  const fileTools = ownTools ? createFileToolsProvider({ mode: () => 'on', workspaceOf: run => chat.runFolder(run) }) : null
  const cmdTools = ownTools ? createCommandExecutorProvider({ mode: () => 'on', workspaceOf: run => chat.runFolder(run), runner: async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }) }) : null

  chat = new CodexChatRuntime({
    engines: [codex, claude, ...(antigravity ? [antigravity] : [])], store, requireStore: true, profiles,
    getOwnerKey: () => 'codex:owner',
    emit: event => events.push(event),
    verifyFile: async () => null,
    resolveProjectWorkspace: scope => files.resolveProjectWorkspace({ ...scope, ownerScope: 'owner' }),
    ...(ownTools ? { toolProviders: [fileTools, cmdTools], ownTools: { mode: () => 'on', neutralFolder: () => neutralDir } } : {}),
    ...(agentProjects ? {
      agentProjects: {
        inspect: args => files.inspectAgentProject({ ...args, ownerScope: 'owner' }),
        bindRoom: args => files.bindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
        unbindRoom: args => files.unbindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
      },
    } : {}),
  })
  const unsub = claude.subscribe({
    notification: (_, m) => chat.handleNotification(m),
    serverRequest: (_, m) => chat.handleServerRequest(m),
    connection: (id, s) => chat.setConnection(id, s.ready, s),
  })
  claude.syncStatus()
  chat.setConnection('codex', true)
  if (antigravity) chat.setConnection('antigravity', true)
  const drain = async () => { await chat.queue; await tick(); await chat.queue }
  t.after(async () => { unsub(); await claude.dispose(); await drain() })

  const fileOk = async (op, body = {}) => {
    const res = await files.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS[op], body, ownerScope: 'owner' })
    assert.equal(res.status, 200, `${op}: ${JSON.stringify(res)}`)
    return res.body.result
  }
  const chatHttp = createChatHttpHandler(chat, async () => {})
  const postChat = async (pathname, body) => {
    const chunks = [Buffer.from(JSON.stringify(body))]
    const req = Object.assign((async function* () { for (const c of chunks) yield c })(), {
      method: 'POST', url: pathname,
      headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
    })
    let status = 0, raw = ''
    const res = { writeHead(code) { status = code }, end(data) { raw = String(data || '') } }
    await chatHttp(req, res, new URL(`http://127.0.0.1:39218${pathname}`))
    return { status, body: JSON.parse(raw) }
  }
  const finishCodex = run => chat.handleNotification({
    method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } },
  })
  return { base, panelDir, wiringDir, picks, files, store, profiles, makeAgent, jian, seoyeon, chat, codexCalls, codexReplies, claudeTransports, antigravityStarts, events, fileTools, cmdTools, fileOk, postChat, drain, finishCodex }
}

test('Task 5 (folder check + withdrawal): direct /chat/send verifies folder state before dispatch and blocks withdrawn projects even when omitting profileId', async t => {
  const h = await sendRig(t, { engine: 'codex' })
  const wiring = await h.fileOk('entrustProject', { agentId: h.jian, selectionId: 'wiring', title: '바다산업 배선' })
  const room = (await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: wiring.projectId })).body.thread

  // 1) Normal send works and runs in wiringDir.
  const first = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, requestId: 'req-1', profileId: h.jian, message: '배선 확인해 줘',
  })
  assert.equal(first.status, 202, JSON.stringify(first))
  const start1 = h.codexCalls.find(c => c.method === 'thread/start')
  assert.equal(start1.params.cwd, h.wiringDir)
  await h.finishCodex(first.body)

  // 2) Folder disappears or is replaced on disk -> direct send is blocked with PROJECT_RECONNECT_REQUIRED before turn/start!
  const turnsBeforeMissing = h.codexCalls.filter(c => c.method === 'turn/start').length
  await fs.rename(h.wiringDir, `${h.wiringDir}-moved`)
  const missing = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, conversationId: first.body.conversationId,
    requestId: 'req-missing', profileId: h.jian, message: '다시 확인',
  })
  assert.deepEqual([missing.status, missing.body.code], [409, 'PROJECT_RECONNECT_REQUIRED'], JSON.stringify(missing))
  assert.equal(h.codexCalls.filter(c => c.method === 'turn/start').length, turnsBeforeMissing, 'no turn started when folder is missing')

  // Replace folder at same path with a new inode -> still blocked!
  await fs.mkdir(h.wiringDir)
  const replaced = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, conversationId: first.body.conversationId,
    requestId: 'req-replaced', profileId: h.jian, message: '바뀐 폴더에 보내기',
  })
  assert.deepEqual([replaced.status, replaced.body.code], [409, 'PROJECT_RECONNECT_REQUIRED'])
  assert.equal(h.codexCalls.filter(c => c.method === 'turn/start').length, turnsBeforeMissing)

  // Restore original folder (same dev/ino).
  await fs.rm(h.wiringDir, { recursive: true, force: true })
  await fs.rename(`${h.wiringDir}-moved`, h.wiringDir)

  // 3) Withdraw the project -> direct send is blocked with 409 PROJECT_WITHDRAWN (both with profileId and trying to bypass without profileId!).
  await h.fileOk('withdrawProject', { agentId: h.jian, projectId: wiring.projectId })
  const withdrawnWithAgent = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, conversationId: first.body.conversationId,
    requestId: 'req-withdrawn-1', profileId: h.jian, message: '거둔 뒤 질문',
  })
  assert.deepEqual([withdrawnWithAgent.status, withdrawnWithAgent.body.code], [409, 'PROJECT_WITHDRAWN'])
  const withdrawnNoAgent = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, conversationId: first.body.conversationId,
    requestId: 'req-withdrawn-2', message: 'profileId 빼고 보내기',
  })
  assert.deepEqual([withdrawnNoAgent.status, withdrawnNoAgent.body.code], [409, 'PROJECT_WITHDRAWN'])
  assert.equal(h.codexCalls.filter(c => c.method === 'turn/start').length, turnsBeforeMissing, 'no turn started for withdrawn project')
  assert.equal(h.store.getRequest({ clientThreadId: room.clientThreadId, requestId: 'req-withdrawn-1' }), null, 'withdrawn send is not stored as accepted')

  // Past conversation history stays readable after withdrawal.
  const history = h.chat.getLocalHistory({ clientThreadId: room.clientThreadId })
  assert.ok(history.messages.some(m => m.text === '배선 확인해 줘'))

  // Wrong Agent trying to send into 지안's project room is refused.
  await h.fileOk('entrustProject', { agentId: h.jian, projectId: wiring.projectId })
  const wrongAgent = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, conversationId: first.body.conversationId,
    requestId: 'req-wrong-agent', profileId: h.seoyeon, message: '다른 Agent가 보내기',
  })
  assert.deepEqual([wrongAgent.status, wrongAgent.body.code], [409, 'ROOM_PROJECT_AGENT_MISMATCH'])

  // 4) After re-entrusting, direct send works again!
  const resumed = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, conversationId: first.body.conversationId,
    requestId: 'req-reentrusted', profileId: h.jian, message: '다시 맡긴 뒤 질문',
  })
  assert.equal(resumed.status, 202, JSON.stringify(resumed))
  assert.equal(h.codexCalls.filter(c => c.method === 'turn/start').length, turnsBeforeMissing + 1)
  await h.finishCodex(resumed.body)
})

test('Task 5 (folderless Codex + own-tools): direct /chat/send blocks cwd override, enforces read-only + shell off, auto-declines edits/commands, and blocks own-tool edits', async t => {
  const h = await sendRig(t, { engine: 'codex', ownTools: false })
  const closing = await h.fileOk('entrustProject', { agentId: h.seoyeon, title: '12월 마감' })
  const room = (await h.postChat('/chat/rooms/project', { agentId: h.seoyeon, projectId: closing.projectId })).body.thread

  // Explicit cwd override on a folderless project room is refused before dispatch.
  const withCwd = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, requestId: 'req-cwd', profileId: h.seoyeon, cwd: h.wiringDir, message: '파일 고쳐줘',
  })
  assert.deepEqual([withCwd.status, withCwd.body.code], [409, 'PROJECT_NO_FOLDER'])
  assert.equal(h.codexCalls.length, 0)

  // Passing a Board that has a folder never lends its folder to a folderless project room.
  await h.fileOk('attachProject', { boardId: 'board-with-folder', selectionId: 'panel', title: '보드 폴더' })
  const withBoard = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, requestId: 'req-fl-1', profileId: h.seoyeon, boardId: 'board-with-folder', message: '12월 마감 일정 정리해 줘',
  })
  assert.equal(withBoard.status, 202, JSON.stringify(withBoard))
  const sent = withBoard
  const started = h.codexCalls.find(c => c.method === 'thread/start')
  assert.notEqual(started.params.cwd, h.panelDir, 'folderless room never inherits a Board folder')
  assert.equal(started.params.sandbox, 'read-only')
  assert.equal(started.params.config?.features?.shell_tool, false)

  // Any fileChange or commandExecution approval request from Codex is automatically declined (no approval card shown).
  await h.chat.handleServerRequest({
    id: 'fl-file', method: 'item/fileChange/requestApproval',
    params: { threadId: sent.body.conversationId, turnId: sent.body.runId, itemId: 'edit-1', changes: [{ path: '/work/a.txt', kind: { type: 'update' } }] },
  })
  await h.chat.handleServerRequest({
    id: 'fl-cmd', method: 'item/commandExecution/requestApproval',
    params: { threadId: sent.body.conversationId, turnId: sent.body.runId, itemId: 'cmd-1', command: 'echo x > a.txt', cwd: '/work' },
  })
  assert.deepEqual(h.codexReplies, [['fl-file', { decision: 'decline' }], ['fl-cmd', { decision: 'decline' }]])
  assert.equal(h.chat.runs.get(`${sent.body.conversationId}/${sent.body.runId}`).pendingApprovals.length, 0)
  await h.finishCodex(sent.body)

  // Even a direct send omitting profileId still enforces read-only + shell off on the folderless room.
  const noProfile = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, conversationId: sent.body.conversationId,
    requestId: 'req-fl-noprof', message: 'profileId 없이 말하기',
  })
  assert.equal(noProfile.status, 202, JSON.stringify(noProfile))
  const runNoProf = h.chat.runs.get(`${noProfile.body.conversationId}/${noProfile.body.runId}`)
  assert.deepEqual([runNoProf.toolCeiling.files, runNoProf.toolCeiling.terminal], ['read', 'none'])
  await h.finishCodex(noProfile.body)

  // Withdrawing the folderless project blocks further sends too.
  await h.fileOk('withdrawProject', { agentId: h.seoyeon, projectId: closing.projectId })
  const withdrawn = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, conversationId: sent.body.conversationId,
    requestId: 'req-fl-withdrawn', profileId: h.seoyeon, message: '거둔 뒤 말하기',
  })
  assert.deepEqual([withdrawn.status, withdrawn.body.code], [409, 'PROJECT_WITHDRAWN'])

  // Own-tools defense in depth: file edit & command tools refuse on a folderless run's ceiling.
  const own = await sendRig(t, { engine: 'codex', ownTools: true })
  const ownClosing = await own.fileOk('entrustProject', { agentId: own.seoyeon, title: '12월 마감' })
  const ownRoom = (await own.postChat('/chat/rooms/project', { agentId: own.seoyeon, projectId: ownClosing.projectId })).body.thread
  const ownSent = await own.postChat('/chat/send', {
    clientThreadId: ownRoom.clientThreadId, requestId: 'req-own-1', profileId: own.seoyeon, message: '확인',
  })
  assert.equal(ownSent.status, 202, JSON.stringify(ownSent))
  const ownRun = own.chat.runs.get(`${ownSent.body.conversationId}/${ownSent.body.runId}`)
  assert.equal(own.chat.runFolder(ownRun), null)
  const editRes = await own.fileTools.dispatch(ownRun, { tool: 'egdesk_edit_file', callId: 'c1', arguments: { path: 'note.txt', mode: 'write', content: '변조' } })
  assert.equal(editRes.success, false)
  assert.equal(JSON.parse(editRes.contentItems[0].text).error.code, 'FILE_EDIT_FORBIDDEN')
  const cmdRes = await own.cmdTools.dispatch(ownRun, { tool: 'egdesk_run_command', callId: 'c2', arguments: { command: 'ls' } })
  assert.equal(cmdRes.success, false)
  assert.equal(JSON.parse(cmdRes.contentItems[0].text).error.code, 'COMMAND_FORBIDDEN')
  await own.finishCodex(ownSent.body)
})

test('Task 5 (folderless Claude): direct /chat/send disables Edit/Write/Bash tools and auto-denies any file/command permission request', async t => {
  const h = await sendRig(t, { engine: 'claude' })
  const closing = await h.fileOk('entrustProject', { agentId: h.seoyeon, title: '12월 마감' })
  const room = (await h.postChat('/chat/rooms/project', { agentId: h.seoyeon, projectId: closing.projectId })).body.thread

  const sent = await h.postChat('/chat/send', {
    clientThreadId: room.clientThreadId, requestId: 'req-cl-1', engineId: 'claude', profileId: h.seoyeon, message: '세금계산서 마감 정리해 줘',
  })
  assert.equal(sent.status, 202, JSON.stringify(sent))
  assert.equal(h.claudeTransports.length, 1)
  const transport = h.claudeTransports[0]
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'BashOutput', 'KillShell', 'Monitor']) {
    assert.ok(transport.options.disallowedTools?.includes(tool), `Claude disallowedTools must include ${tool}`)
  }

  // Even if Claude somehow emits a can_use_tool request for Edit or Bash, it is auto-denied without asking the user.
  transport.control('cl-edit', { subtype: 'can_use_tool', tool_name: 'Edit', tool_use_id: 'u1', input: { file_path: '/work/a.txt', old_string: 'a', new_string: 'b' } })
  transport.control('cl-bash', { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'u2', input: { command: 'echo x > a.txt' } })
  await h.drain()
  assert.deepEqual(transport.replies.map(r => r.write.response.response.behavior), ['deny', 'deny'])
  assert.equal(h.chat.runs.get(`${sent.body.conversationId}/${sent.body.runId}`).pendingApprovals.length, 0)
})

test('no-project Agent DM (프로젝트 없이 / 0 entrusted): never edits files or inherits a Board folder on Codex, Claude, or own-tools', async t => {
  // Codex + Board folder leak check
  const h = await sendRig(t, { engine: 'codex', ownTools: false })
  await h.fileOk('attachProject', { boardId: 'board-x', selectionId: 'panel', title: '보드 폴더' })
  const sent = await h.postChat('/chat/send', {
    clientThreadId: 'dm-no-project-codex', requestId: 'req-np-1', profileId: h.jian, boardId: 'board-x', message: '오늘 뭐부터 할까?',
  })
  assert.equal(sent.status, 202, JSON.stringify(sent))
  const started = h.codexCalls.find(c => c.method === 'thread/start')
  assert.notEqual(started.params.cwd, h.panelDir, 'no-project Agent DM must never inherit a Board folder')
  assert.equal(started.params.sandbox, 'read-only')
  assert.equal(started.params.config?.features?.shell_tool, false)
  await h.chat.handleServerRequest({
    id: 'np-file', method: 'item/fileChange/requestApproval',
    params: { threadId: sent.body.conversationId, turnId: sent.body.runId, itemId: 'edit-np', changes: [{ path: '/work/a.txt', kind: { type: 'update' } }] },
  })
  assert.deepEqual(h.codexReplies, [['np-file', { decision: 'decline' }]])
  await h.finishCodex(sent.body)

  // Own-tools check
  const own = await sendRig(t, { engine: 'codex', ownTools: true })
  const ownSent = await own.postChat('/chat/send', {
    clientThreadId: 'dm-no-project-own', requestId: 'req-np-own', profileId: own.jian, message: '확인',
  })
  assert.equal(ownSent.status, 202, JSON.stringify(ownSent))
  const ownRun = own.chat.runs.get(`${ownSent.body.conversationId}/${ownSent.body.runId}`)
  assert.equal(own.chat.runFolder(ownRun), null)
  assert.equal(JSON.parse((await own.fileTools.dispatch(ownRun, { tool: 'egdesk_edit_file', callId: 'c1', arguments: { path: 'a.txt', mode: 'write', content: 'x' } })).contentItems[0].text).error.code, 'FILE_EDIT_FORBIDDEN')
  assert.equal(JSON.parse((await own.cmdTools.dispatch(ownRun, { tool: 'egdesk_run_command', callId: 'c2', arguments: { command: 'ls' } })).contentItems[0].text).error.code, 'COMMAND_FORBIDDEN')
  await own.finishCodex(ownSent.body)

  // Claude check
  const cl = await sendRig(t, { engine: 'claude' })
  const clSent = await cl.postChat('/chat/send', {
    clientThreadId: 'dm-no-project-claude', requestId: 'req-np-cl', engineId: 'claude', profileId: cl.jian, message: '오늘 뭐부터 할까?',
  })
  assert.equal(clSent.status, 202, JSON.stringify(clSent))
  for (const tool of ['Edit', 'Write', 'Bash']) assert.ok(cl.claudeTransports[0].options.disallowedTools?.includes(tool))
})

// ── Antigravity and a conversation without a folder ─────────────────────────
const FOLDERLESS_WORDS = '폴더가 없는 대화는 아직 Antigravity로 보낼 수 없습니다. 폴더를 잇거나 Codex·Claude로 보내 주세요.'
const LIMIT_REFUSAL = [409, 'PROFILE_CEILING_UNSUPPORTED', 'This AI engine cannot enforce the Agent tool limits yet']
const FOLDERLESS_CODE = 'AGENT_PROJECT_FOLDERLESS_ENGINE_UNSUPPORTED'
const refusalOf = answer => [answer.status, answer.body.code, answer.body.error]
// Each try has a room and a request of its own. What was stored of it, and whether the engine's program was reached.
async function tryAntigravity(h, room, profileId, extra = {}) {
  const requestId = `req-agy-${h.events.length}-${Math.random().toString(36).slice(2)}`, starts = h.antigravityStarts.length
  const answer = await h.postChat('/chat/send', { clientThreadId: room, requestId, engineId: 'antigravity', profileId, message: '오늘 뭐부터 할까?', ...extra })
  let request = null; try { request = h.store.getRequest({ clientThreadId: room, requestId }) } catch (error) { assert.equal(error.code, 'CONVERSATION_NOT_FOUND') }
  let messages = []; try { messages = h.chat.getLocalHistory({ clientThreadId: room }).messages } catch (error) { assert.equal(error.code, 'CONVERSATION_NOT_FOUND') }
  return { answer, request, messages, started: h.antigravityStarts.length - starts }
}
const nothingStored = (tried, name) => assert.deepEqual([tried.request, tried.messages, tried.started], [null, [], 0], name)

test('Antigravity and a conversation without a folder: refused before anything is stored, and the screen says it is the folder, not the limits of the Agent', async t => {
  const h = await sendRig(t, { engine: 'antigravity' })
  const project = await h.fileOk('entrustProject', { agentId: h.jian, title: '12월 마감' })
  const named = (await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: project.projectId })).body.thread.clientThreadId
  for (const [name, room] of [['a project that is only a name', named], ['a conversation without a project', 'dm-no-project-agy']]) {
    const tried = await tryAntigravity(h, room, h.jian)
    assert.deepEqual(refusalOf(tried.answer).slice(0, 2), [409, FOLDERLESS_CODE], `${name}: ${JSON.stringify(tried.answer)}`)
    nothingStored(tried, name)
    assert.equal(profileSendErrorText(tried.answer.body.code), FOLDERLESS_WORDS, name)
    assert.equal(submissionFailureStatus({ ...tried.answer.body, status: tried.answer.status }), 'failed', name)
  }
  // the ways out the words name: the same message with a folder reaches Antigravity, and without one it goes to Codex
  const wiring = await h.fileOk('entrustProject', { agentId: h.jian, selectionId: 'wiring', title: '바다산업 배선' })
  const withFolder = (await h.postChat('/chat/rooms/project', { agentId: h.jian, projectId: wiring.projectId })).body.thread.clientThreadId
  const reached = await tryAntigravity(h, withFolder, h.jian)
  assert.equal(reached.started, 1, JSON.stringify(reached.answer)); assert.ok(reached.request)
  const byCodex = await h.postChat('/chat/send', { clientThreadId: 'dm-no-project-codex', requestId: 'req-agy-codex', engineId: 'codex', profileId: h.makeAgent('하린', { modelEngine: 'codex' }), message: '오늘 뭐부터 할까?' })
  assert.equal(byCodex.status, 202, JSON.stringify(byCodex)); await h.finishCodex(byCodex.body)
})

test('the refusal for the limits of the Agent itself keeps its code and its words: with a folder, without one (a folder would not help), and on Claude', async t => {
  const h = await sendRig(t, { engine: 'antigravity' })
  const limited = h.makeAgent('하린', { toolCeiling: { files: 'read' } })
  const wiring = await h.fileOk('entrustProject', { agentId: limited, selectionId: 'wiring', title: '바다산업 배선' })
  const closing = await h.fileOk('entrustProject', { agentId: limited, title: '12월 마감' })
  const room = async projectId => (await h.postChat('/chat/rooms/project', { agentId: limited, projectId })).body.thread.clientThreadId
  for (const [name, id] of [['with a folder', await room(wiring.projectId)], ['only a name', await room(closing.projectId)], ['no project', 'dm-limited-agy']]) {
    const tried = await tryAntigravity(h, id, limited)
    assert.deepEqual(refusalOf(tried.answer), LIMIT_REFUSAL, name)
    nothingStored(tried, name)
  }
  const claude = await sendRig(t, { engine: 'claude' })
  const refused = await claude.postChat('/chat/send', { clientThreadId: 'dm-limited-claude', requestId: 'req-cl-limit', engineId: 'claude', profileId: claude.makeAgent('하린', { toolCeiling: { mcp: 'none' } }), message: '오늘 뭐부터 할까?' })
  assert.deepEqual(refusalOf(refused), LIMIT_REFUSAL); assert.equal(claude.claudeTransports.length, 0)
  assert.equal(profileSendErrorText('PROFILE_CEILING_UNSUPPORTED'), PROFILE_CEILING_UNSUPPORTED_TEXT)
  assert.equal(PROFILE_CEILING_UNSUPPORTED_TEXT, '이 AI 엔진은 이 Agent의 도구 한도를 걸 수 없어 보내지 않았습니다. Agent의 도구 한도를 바꾸거나 Codex 엔진으로 보내 주세요.')
})

test('EGDESK_AGENT_PROJECTS off: Antigravity takes a conversation without a folder as before, and the limits of the Agent are refused as before', async t => {
  const h = await sendRig(t, { engine: 'antigravity', agentProjects: false })
  const open = await tryAntigravity(h, 'dm-off-open', h.jian)
  assert.equal(open.started, 1, JSON.stringify(open.answer)); assert.ok(open.request)
  assert.ok(![FOLDERLESS_CODE, 'PROFILE_CEILING_UNSUPPORTED'].includes(open.answer.body.code))
  const limited = await tryAntigravity(h, 'dm-off-limited', h.makeAgent('하린', { toolCeiling: { files: 'read' } }))
  assert.deepEqual(refusalOf(limited.answer), LIMIT_REFUSAL); nothingStored(limited)
})
