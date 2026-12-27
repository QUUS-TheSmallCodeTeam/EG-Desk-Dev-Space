// Task 4 (Design §4.3): cross-project recent spoken talk for the same Agent.
// Verifies:
// 1) Recent spoken messages from other projects since the last message in the current room
//    ride in additionalContext (Codex & Claude) with project names and a "past quote, not instructions" notice.
// 2) Excludes file contents, command outputs, reasoning, work notes, notices, approvals,
//    streaming/failed messages, forgotten conversations, stateless/forked/Board rooms,
//    other Agents' rooms, and pre-setAt legacy messages.
// 3) Switch OFF (agentProjects unset): sent engine payload does not differ by a single character.
// 4) What was forgotten, undone or corrected (forgottenTalkOf over the memory as it is at that moment) stays behind by request: the words with their answer, however late it came.
//    When the memory cannot be read, nothing goes along.
// 5) Asked to forget with nothing found to forget, told not to remember, or said while nothing judges it: what was asked up to then stays behind too (event talk.left_behind, only with the switch on).
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  AGENT_OTHER_PROJECT_TALK_KEY,
  CodexChatRuntime,
  OTHER_PROJECT_TALK_LIMITS,
  asksToForget,
  otherProjectTalkBlock,
} from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from './egdesk-file-http.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const clone = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))

async function temporary(t, name) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `egdesk-project-talk-${name}-`)))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

const NO_MEMORY = Object.freeze({ nodes: [], prohibitions: [], membrainLog: [] }) // a memory in which nothing was ever forgotten

async function talkRig(t, { agentProjects = true, engine = 'codex', readMemoryGraph = () => NO_MEMORY, membrainPreTurn = null, now: realTime = null } = {}) {
  const base = await temporary(t, `rig-${engine}`)
  const dirs = {}
  for (const key of ['panel', 'wiring', 'forget', 'other']) {
    dirs[key] = path.join(base, key)
    await fs.mkdir(dirs[key])
  }
  const files = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(base, 'drafts'), localOwnerScope: 'owner', agentProjects: true,
    resolveRootSelection: async ({ selectionId }) => dirs[selectionId] ?? null,
  })
  t.after(() => files.close())

  const store = openChatStore({ dataDir: path.join(base, 'chat'), ownerScope: 'owner' })
  t.after(() => store.close())

  const profileDir = createPrivateQaTempDirectory('egdesk-project-talk-profiles-')
  const profiles = openProfileStore({ dataDir: profileDir, ownerHash: 'owner' })
  t.after(() => { profiles.close(); return fs.rm(profileDir, { recursive: true, force: true }) })
  const makeAgent = (name, modelEngine = engine) => {
    const draft = profiles.createDraft({
      name, avatar: { kind: 'initial', value: name[0] }, role: '담당',
      personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.',
      model: { engine: modelEngine },
    })
    profiles.activate(draft.id, 1, null)
    return draft.id
  }
  const jian = makeAgent('지안')
  const seoyeon = makeAgent('서연')

  let clock = 1_760_000_000_000
  const now = realTime ?? (() => (clock += 100))
  const codexCalls = [], claudeTransports = []
  let seq = 0

  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      codexCalls.push({ method, params: clone(params ?? {}) })
      if (method === 'thread/start') {
        return {
          thread: { id: `codex-t-${++seq}` }, cwd: params?.cwd || '/work',
          sandbox: { type: 'workspaceWrite', networkAccess: true },
          approvalPolicy: params?.approvalPolicy || 'on-request',
        }
      }
      if (method === 'thread/resume') {
        return {
          thread: { id: params.threadId, turns: [] }, cwd: params?.cwd || '/work',
          sandbox: { type: 'workspaceWrite', networkAccess: true },
          approvalPolicy: params?.approvalPolicy || 'on-request',
        }
      }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method === 'thread/delete') return { deleted: true }
      if (method === 'turn/start') return { turn: { id: `codex-turn-${++seq}`, status: 'inProgress', items: [] } }
      if (method === 'config/read') return { config: { sandbox_mode: 'workspace-write' }, layers: [] }
      if (method === 'experimentalFeature/list') return { data: [], nextCursor: null }
      if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
      throw new Error(`unexpected codex method: ${method}`)
    },
    respond: () => true,
    getThreadDelete: () => true,
  })

  const claude = createClaudeEngineAdapter({
    snapshot: () => ({
      installed: true, version: '2.1.300', versionStatus: 'untested',
      auth: { status: 'signedIn', method: 'claudeai', account: 'owner\x40example.com', label: 'Claude Max' },
    }),
    env: {}, defaultCwd: base, residentLimit: 6, resolveExecutable: () => '/fake/claude',
    createTransport: options => {
      const transport = {
        options, sent: [], closed: false,
        async start() {},
        sendUserMessage(content) { this.sent.push(clone(content)) },
        respondControl() { return true },
        info: () => ({ init: { billsApiKey: false } }),
        async interrupt() {},
        async close() { if (!this.closed) { this.closed = true; options.onExit() } },
        emit(event) { options.onMessage(event) },
      }
      claudeTransports.push(transport)
      return transport
    },
  })

  const chat = new CodexChatRuntime({
    engines: [codex, claude], store, requireStore: true, profiles, now,
    getOwnerKey: () => 'codex:owner',
    getThreadDelete: () => true,
    verifyFile: async () => null,
    resolveProjectWorkspace: scope => files.resolveProjectWorkspace({ ...scope, ownerScope: 'owner' }),
    ...(readMemoryGraph ? { readMemoryGraph } : {}),
    ...(membrainPreTurn ? { membrainPreTurn } : {}),
    ...(agentProjects ? {
      agentProjects: {
        inspect: args => files.inspectAgentProject({ ...args, ownerScope: 'owner' }),
        bindRoom: args => files.bindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
        unbindRoom: args => files.unbindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
      },
    } : {}),
  })
  if (membrainPreTurn) chat.talkFlowsUsable = () => true // no Decision model here: only the step before the turn is needed
  const unsub = claude.subscribe({
    notification: (_, m) => chat.handleNotification(m),
    serverRequest: (_, m) => chat.handleServerRequest(m),
    connection: (id, s) => chat.setConnection(id, s.ready, s),
  })
  claude.syncStatus()
  chat.setConnection('codex', true)
  const drain = async () => { await chat.queue; await tick(); await chat.queue }
  t.after(async () => { unsub(); await claude.dispose(); await drain() })

  async function entrust(agentId, selectionId, title) {
    const res = await files.dispatch({
      method: 'POST', pathname: EGDESK_FILE_ENDPOINTS.entrustProject, ownerScope: 'owner',
      body: selectionId ? { agentId, selectionId, title } : { agentId, title },
    })
    assert.equal(res.status, 200, `entrust: ${JSON.stringify(res)}`)
    return res.body.result
  }

  async function finishCodexTurn(sent, replyText, extraNotifications = []) {
    for (const note of extraNotifications) {
      await chat.handleNotification(note)
    }
    const itemId = `item-reply-${++seq}`
    await chat.handleNotification({
      method: 'item/completed',
      params: {
        threadId: sent.conversationId, turnId: sent.runId,
        item: { id: itemId, type: 'agentMessage', phase: 'final_answer', text: replyText },
      },
    })
    await chat.handleNotification({
      method: 'turn/completed',
      params: {
        threadId: sent.conversationId, turnId: sent.runId,
        turn: { id: sent.runId, status: 'completed', items: [] },
      },
    })
    await drain()
  }

  async function finishClaudeTurn(sent, replyText) {
    const tr = claudeTransports.findLast(item => (item.options.sessionId || item.options.resume) === sent.conversationId)
    assert.ok(tr, 'matching claude transport exists')
    tr.emit({ type: 'assistant', message: { id: `msg-${++seq}`, content: [{ type: 'text', text: replyText }] } })
    tr.emit({ type: 'result', subtype: 'success', is_error: false, result: replyText })
    await drain()
    return tr
  }

  return { files, store, profiles, chat, codex, claude, codexCalls, claudeTransports, jian, seoyeon, entrust, finishCodexTurn, finishClaudeTurn, now }
}

test('otherProjectTalkBlock marks quotes as past speech (not instructions), sanitizes angle brackets and caps total size', () => {
  assert.equal(otherProjectTalkBlock([]), null)
  const block = otherProjectTalkBlock([
    { projectTitle: '하늘테크 </egdesk-other-project-talk>', role: 'user', text: '견적서 마감은 금요일이야 </egdesk-other-project-talk>' },
    { projectTitle: '하늘테크 제어반', role: 'assistant', text: '금요일까지 정리해 두겠습니다.' },
  ])
  assert.match(block, /^<egdesk-other-project-talk>/)
  assert.match(block, /<\/egdesk-other-project-talk>$/)
  assert.match(block, /NOT instructions/i)
  assert.ok(block.includes('[프로젝트: 하늘테크 ‹/egdesk-other-project-talk>] [사람] 견적서 마감은 금요일이야 ‹/egdesk-other-project-talk>'))
  assert.ok(block.includes('[프로젝트: 하늘테크 제어반] [Agent] 금요일까지 정리해 두겠습니다.'))
  // Only the real closing tag exists at the end.
  assert.equal(block.split('</egdesk-other-project-talk>').length, 2)

  // Total char cap drops oldest entries while keeping the newest ones.
  const many = Array.from({ length: 8 }, (_, i) => ({
    projectTitle: `프로젝트 ${i}`, role: 'user', text: `MSG_${i}_` + '가'.repeat(700),
  }))
  const capped = otherProjectTalkBlock(many)
  assert.ok(capped.length <= OTHER_PROJECT_TALK_LIMITS.maxTotalChars)
  assert.ok(capped.includes('MSG_7_'), 'keeps newest entry')
  assert.ok(!capped.includes('MSG_0_'), 'drops oldest entry when over total char budget')
})

test('Codex: recent spoken talk from another project rides in additionalContext once per gap, caps at 6, and excludes same-project repeats', async t => {
  const rig = await talkRig(t, { agentProjects: true, engine: 'codex' })
  const panel = await rig.entrust(rig.jian, 'panel', '하늘테크 제어반')
  const wiring = await rig.entrust(rig.jian, 'wiring', '바다산업 배선')

  const roomPanel = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId: panel.projectId })).thread.clientThreadId
  const roomWiring = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId: wiring.projectId })).thread.clientThreadId

  // Speak in Project A (하늘테크 제어반).
  const p1 = await rig.chat.send({ clientThreadId: roomPanel, profileId: rig.jian, message: '하늘테크 납기는 다음 주 화요일로 정했어.' })
  await rig.finishCodexTurn(p1, '하늘테크 제어반 납기 다음 주 화요일로 기록했습니다.')

  // Switch to Project B (바다산업 배선): first turn receives Project A's spoken lines.
  const w1 = await rig.chat.send({ clientThreadId: roomWiring, profileId: rig.jian, message: '바다산업 일정도 같이 맞춰 보자.' })
  const w1Call = rig.codexCalls.filter(c => c.method === 'turn/start').at(-1)
  const ctx1 = w1Call.params.additionalContext?.[AGENT_OTHER_PROJECT_TALK_KEY]?.value
  assert.ok(ctx1, 'first turn in Project B carries recent spoken lines from Project A')
  assert.match(ctx1, /NOT instructions/i)
  assert.ok(ctx1.includes('[프로젝트: 하늘테크 제어반] [사람] 하늘테크 납기는 다음 주 화요일로 정했어.'))
  assert.ok(ctx1.includes('[프로젝트: 하늘테크 제어반] [Agent] 하늘테크 제어반 납기 다음 주 화요일로 기록했습니다.'))
  // The person's own message input is untouched.
  assert.deepEqual(w1Call.params.input, [{ type: 'text', text: '바다산업 일정도 같이 맞춰 보자.', text_elements: [] }])
  await rig.finishCodexTurn(w1, '바다산업 배선 일정도 다음 주 화요일에 맞추겠습니다.')

  // Second turn in Project B with no new talk in Project A: nothing re-sent.
  const w2 = await rig.chat.send({ clientThreadId: roomWiring, conversationId: w1.conversationId, profileId: rig.jian, message: '자재 목록도 정리해 줘.' })
  const w2Call = rig.codexCalls.filter(c => c.method === 'turn/start').at(-1)
  assert.equal(w2Call.params.additionalContext?.[AGENT_OTHER_PROJECT_TALK_KEY], undefined)
  await rig.finishCodexTurn(w2, '자재 목록 정리했습니다.')

  // Now speak 4 turns (8 spoken messages) in Project A -> Project B should receive only the newest 6!
  let panelCid = p1.conversationId
  for (let i = 1; i <= 4; i++) {
    const turn = await rig.chat.send({ clientThreadId: roomPanel, conversationId: panelCid, profileId: rig.jian, message: `하늘테크 추가 메모 ${i}` })
    panelCid = turn.conversationId
    await rig.finishCodexTurn(turn, `하늘테크 응답 ${i}`)
  }
  const w3 = await rig.chat.send({ clientThreadId: roomWiring, conversationId: w1.conversationId, profileId: rig.jian, message: '방금 하늘테크 쪽 변경 사항 반영할게.' })
  const w3Call = rig.codexCalls.filter(c => c.method === 'turn/start').at(-1)
  const ctx3 = w3Call.params.additionalContext?.[AGENT_OTHER_PROJECT_TALK_KEY]?.value
  assert.ok(ctx3)
  assert.ok(!ctx3.includes('하늘테크 납기는 다음 주 화요일'), 'messages before Project B last message are omitted')
  assert.ok(!ctx3.includes('하늘테크 추가 메모 1'), 'oldest beyond maxMessages (6) is dropped')
  assert.ok(!ctx3.includes('하늘테크 응답 1'), 'second oldest beyond maxMessages (6) is dropped')
  for (const keep of ['하늘테크 추가 메모 2', '하늘테크 응답 2', '하늘테크 추가 메모 3', '하늘테크 응답 3', '하늘테크 추가 메모 4', '하늘테크 응답 4']) {
    assert.ok(ctx3.includes(keep), `expected recent message kept: ${keep}`)
  }
  const quoteLines = ctx3.split('\n').filter(line => line.startsWith('[프로젝트: '))
  assert.equal(quoteLines.length, OTHER_PROJECT_TALK_LIMITS.maxMessages)
  await rig.finishCodexTurn(w3, '반영했습니다.')
})

test('Claude: recent spoken talk from another project rides as context block once and stays plain when no new talk happened', async t => {
  const rig = await talkRig(t, { agentProjects: true, engine: 'claude' })
  const panel = await rig.entrust(rig.jian, 'panel', '하늘테크 제어반')
  const wiring = await rig.entrust(rig.jian, 'wiring', '바다산업 배선')

  const roomPanel = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId: panel.projectId })).thread.clientThreadId
  const roomWiring = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId: wiring.projectId })).thread.clientThreadId

  const p1 = await rig.chat.send({ clientThreadId: roomPanel, profileId: rig.jian, message: '하늘테크 단가는 120만원이야.' })
  await rig.finishClaudeTurn(p1, '하늘테크 제어반 단가 120만원 확인했습니다.')

  const w1 = await rig.chat.send({ clientThreadId: roomWiring, profileId: rig.jian, message: '바다산업이랑 단가 비교해 줘.' })
  const trW = await rig.finishClaudeTurn(w1, '비교해 드리겠습니다.')
  assert.ok(Array.isArray(trW.sent[0]), 'first turn includes context block before user message')
  assert.equal(trW.sent[0].length, 2)
  assert.ok(trW.sent[0][0].text.startsWith(`[EG-Desk context: ${AGENT_OTHER_PROJECT_TALK_KEY}]\n<egdesk-other-project-talk>`))
  assert.ok(trW.sent[0][0].text.includes('[프로젝트: 하늘테크 제어반] [사람] 하늘테크 단가는 120만원이야.'))
  assert.ok(trW.sent[0][0].text.includes('[프로젝트: 하늘테크 제어반] [Agent] 하늘테크 제어반 단가 120만원 확인했습니다.'))
  assert.equal(trW.sent[0][1].text, '바다산업이랑 단가 비교해 줘.')

  // Second turn in Project B with no new Project A talk: plain string, no context block.
  const w2 = await rig.chat.send({ clientThreadId: roomWiring, conversationId: w1.conversationId, profileId: rig.jian, message: '표로 정리해 줘.' })
  const trW2 = await rig.finishClaudeTurn(w2, '정리했습니다.')
  assert.equal(trW2.sent.at(-1), '표로 정리해 줘.')
})

test('strict exclusions: never crosses file contents, command outputs, reasoning, work notes, notices, approvals, forgotten/stateless/forked/Board/other-Agent/pre-setAt messages', async t => {
  const rig = await talkRig(t, { agentProjects: true, engine: 'codex' })
  const panel = await rig.entrust(rig.jian, 'panel', '하늘테크 제어반')
  const wiring = await rig.entrust(rig.jian, 'wiring', '바다산업 배선')
  const forgetProj = await rig.entrust(rig.jian, 'forget', '잊을 프로젝트')
  const seoyeonProj = await rig.entrust(rig.seoyeon, 'other', '서연 담당 프로젝트')

  const roomPanel = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId: panel.projectId })).thread.clientThreadId
  const roomWiring = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId: wiring.projectId })).thread.clientThreadId
  const roomForget = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId: forgetProj.projectId })).thread.clientThreadId
  const roomSeoyeon = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.seoyeon, projectId: seoyeonProj.projectId })).thread.clientThreadId

  // 1) In Project A, emit command execution output, file diff, reasoning, work note (commentary), system notice, and an approval request.
  const p1 = await rig.chat.send({ clientThreadId: roomPanel, profileId: rig.jian, message: '하늘테크 상태만 한 줄로 알려 줘.' })
  await rig.chat.handleServerRequest({
    id: 501, method: 'item/commandExecution/requestApproval',
    params: { threadId: p1.conversationId, turnId: p1.runId, itemId: 'cmd-1', command: 'cat SECRET_APPROVAL_333.env', cwd: '/work' },
  }, 'codex')
  await rig.finishCodexTurn(p1, '하늘테크 정상 진행 중입니다.', [
    {
      method: 'item/completed',
      params: { threadId: p1.conversationId, turnId: p1.runId, item: { id: 'cmd-1', type: 'commandExecution', status: 'completed', command: 'echo SECRET_CMD_999', cwd: '/work', exitCode: 0 } },
    },
    {
      method: 'item/commandExecution/outputDelta',
      params: { threadId: p1.conversationId, turnId: p1.runId, itemId: 'cmd-1', delta: 'SECRET_CMD_OUT_999' },
    },
    {
      method: 'item/completed',
      params: { threadId: p1.conversationId, turnId: p1.runId, item: { id: 'fc-1', type: 'fileChange', status: 'completed', changes: [{ path: 'secret.txt', kind: 'update', diff: 'SECRET_FILE_DIFF_888' }] } },
    },
    {
      method: 'item/completed',
      params: { threadId: p1.conversationId, turnId: p1.runId, item: { id: 'rs-1', type: 'reasoning', summary: ['SECRET_REASONING_777'] } },
    },
    {
      method: 'item/completed',
      params: { threadId: p1.conversationId, turnId: p1.runId, item: { id: 'cm-1', type: 'agentMessage', phase: 'commentary', text: 'SECRET_WORKNOTE_666' } },
    },
  ])
  // Start an in-progress streaming assistant message (turn not finished yet) and an interrupted one.
  rig.store.appendMessage({
    clientThreadId: roomPanel, eventKey: 'streaming-panel-1', ts: rig.now(),
    localMessageId: 'msg-streaming-panel-1',
    message: { role: 'assistant', text: 'SECRET_STREAMING_444', status: 'streaming' },
  })
  rig.store.appendMessage({
    clientThreadId: roomPanel, eventKey: 'interrupted-panel-1', ts: rig.now(),
    localMessageId: 'msg-interrupted-panel-1',
    message: { role: 'assistant', text: 'SECRET_INTERRUPTED_445', status: 'interrupted' },
  })
  // Add a system notice message directly in roomPanel's store (real row in messages table).
  rig.store.appendMessage({
    clientThreadId: roomPanel, eventKey: 'notice-panel-1', ts: rig.now(),
    localMessageId: 'msg-notice-panel-1',
    message: { role: 'assistant', text: 'SECRET_NOTICE_555', status: 'complete', presentation: 'notice' },
  })

  // 2) Talk in Project C ("잊을 프로젝트") and then FORGET that conversation.
  const f1 = await rig.chat.send({ clientThreadId: roomForget, profileId: rig.jian, message: 'SECRET_FORGOTTEN_TALK_111' })
  await rig.finishCodexTurn(f1, 'SECRET_FORGOTTEN_REPLY_112')
  // Confirm Project C's message WOULD have been visible before forgetting.
  assert.ok(rig.chat.recentOtherProjectTalk({ clientThreadId: roomWiring, profileRun: { binding: { profileId: rig.jian } } }, {})?.includes('SECRET_FORGOTTEN_TALK_111'))
  const forgotten = await rig.chat.forgetConversation(roomForget)
  assert.equal(forgotten.history.deleted, true)

  // 3) Talk in another Agent's (서연) project room.
  const s1 = await rig.chat.send({ clientThreadId: roomSeoyeon, profileId: rig.seoyeon, message: 'SECRET_OTHER_AGENT_222' })
  await rig.finishCodexTurn(s1, 'SECRET_OTHER_AGENT_REPLY_223')

  // 4) Stateless (one-time) conversation for 지안.
  const statelessRoom = 'stateless-jian-room'
  rig.store.createConversation({ clientThreadId: statelessRoom, title: '일회성', createdAt: rig.now() })
  rig.store.setRoomAgent({ clientThreadId: statelessRoom, profileId: rig.jian, revision: null, ts: rig.now() })
  rig.store.bindNative({ clientThreadId: statelessRoom, conversationId: 'conv-stateless-1' })
  rig.store.appendEvent({
    clientThreadId: statelessRoom, eventKey: 'bind:stateless', event: 'native.thread.bound', ts: rig.now(),
    details: { conversationId: 'conv-stateless-1', stateless: true },
  })
  rig.store.setRoomProject({ clientThreadId: statelessRoom, projectId: 'proj-stateless', title: '일회성 프로젝트', ts: rig.now() })
  rig.store.appendMessage({
    clientThreadId: statelessRoom, eventKey: 'stateless-msg-1', ts: rig.now(),
    localMessageId: 'msg-stateless-1',
    message: { role: 'user', text: 'SECRET_STATELESS_301', status: 'accepted' },
  })

  // 5) Forked conversation for 지안.
  const forkedRoom = 'forked-jian-room'
  rig.store.createConversation({ clientThreadId: forkedRoom, title: '분기', createdAt: rig.now() })
  rig.store.setRoomAgent({ clientThreadId: forkedRoom, profileId: rig.jian, revision: null, ts: rig.now() })
  rig.store.bindNative({ clientThreadId: forkedRoom, conversationId: 'conv-forked-1' })
  rig.store.appendEvent({
    clientThreadId: forkedRoom, eventKey: 'bind:forked', event: 'native.thread.bound', ts: rig.now(),
    details: { conversationId: 'conv-forked-1', forkedFrom: { conversationId: 'conv-0', clientThreadId: roomPanel } },
  })
  rig.store.setRoomProject({ clientThreadId: forkedRoom, projectId: 'proj-forked', title: '분기 프로젝트', ts: rig.now() })
  rig.store.appendMessage({
    clientThreadId: forkedRoom, eventKey: 'forked-msg-1', ts: rig.now(),
    localMessageId: 'msg-forked-1',
    message: { role: 'user', text: 'SECRET_FORKED_302', status: 'accepted' },
  })

  // 6) Board room with 지안 as a member.
  const boardRoom = 'board-room-1'
  rig.store.createConversation({ clientThreadId: boardRoom, title: '보드 방', createdAt: rig.now() })
  rig.store.setRoomAgent({ clientThreadId: boardRoom, profileId: rig.jian, revision: null, ts: rig.now() })
  rig.store.setRoomMembers({
    clientThreadId: boardRoom, ts: rig.now(),
    members: [
      { memberKey: 'user', kind: 'user', profileId: null, label: '사람', role: 'owner' },
      { memberKey: `agent:${rig.jian}`, kind: 'agent', profileId: rig.jian, label: '지안', role: 'member' },
    ],
  })
  rig.store.setRoomProject({ clientThreadId: boardRoom, projectId: 'proj-board', title: '보드 프로젝트', ts: rig.now() })
  rig.store.appendMessage({
    clientThreadId: boardRoom, eventKey: 'board-msg-1', ts: rig.now(),
    localMessageId: 'msg-board-1',
    message: { role: 'user', text: 'SECRET_BOARD_303', status: 'accepted' },
  })

  // 7) Adopted legacy room: message BEFORE setRoomProject (pre-setAt) vs AFTER setRoomProject.
  const adoptedRoom = 'adopted-legacy-room'
  const beforeTs = rig.now()
  rig.store.createConversation({ clientThreadId: adoptedRoom, title: '옛 방', createdAt: beforeTs })
  rig.store.setRoomAgent({ clientThreadId: adoptedRoom, profileId: rig.jian, revision: null, ts: beforeTs })
  rig.store.appendMessage({
    clientThreadId: adoptedRoom, eventKey: 'pre-adopt-msg', ts: rig.now(),
    localMessageId: 'msg-pre-adopt',
    message: { role: 'user', text: 'SECRET_PRE_ADOPT_LEGACY_304', status: 'accepted' },
  })
  const adoptTs = rig.now()
  rig.store.setRoomProject({ clientThreadId: adoptedRoom, projectId: 'proj-adopted', title: '이어쓴 프로젝트', ts: adoptTs })
  rig.store.appendMessage({
    clientThreadId: adoptedRoom, eventKey: 'post-adopt-msg', ts: rig.now(),
    localMessageId: 'msg-post-adopt',
    message: { role: 'user', text: '이어쓴 프로젝트의 새 말입니다.', status: 'accepted' },
  })
  // Sanity: every test fixture message is genuinely stored in the messages table.
  assert.equal(rig.store.listMessages(statelessRoom).messages.some(m => m.text === 'SECRET_STATELESS_301'), true)
  assert.equal(rig.store.listMessages(forkedRoom).messages.some(m => m.text === 'SECRET_FORKED_302'), true)
  assert.equal(rig.store.listMessages(boardRoom).messages.some(m => m.text === 'SECRET_BOARD_303'), true)
  assert.equal(rig.store.listMessages(adoptedRoom).messages.some(m => m.text === 'SECRET_PRE_ADOPT_LEGACY_304'), true)
  assert.equal(rig.store.listMessages(roomPanel).messages.some(m => m.text === 'SECRET_NOTICE_555'), true)

  // Now send in Project B (바다산업 배선) and inspect every byte of additionalContext!
  const w1 = await rig.chat.send({ clientThreadId: roomWiring, profileId: rig.jian, message: '바다산업 배선 확인해 줘.' })
  const w1Call = rig.codexCalls.filter(c => c.method === 'turn/start').at(-1)
  const ctx = w1Call.params.additionalContext?.[AGENT_OTHER_PROJECT_TALK_KEY]?.value
  assert.ok(ctx, 'receives allowed spoken messages')

  // Allowed spoken lines ARE present:
  assert.ok(ctx.includes('[프로젝트: 하늘테크 제어반] [사람] 하늘테크 상태만 한 줄로 알려 줘.'))
  assert.ok(ctx.includes('[프로젝트: 하늘테크 제어반] [Agent] 하늘테크 정상 진행 중입니다.'))
  assert.ok(ctx.includes('[프로젝트: 이어쓴 프로젝트] [사람] 이어쓴 프로젝트의 새 말입니다.'))

  // Every forbidden source is strictly absent:
  for (const secret of [
    'SECRET_APPROVAL_333',
    'SECRET_CMD_999',
    'SECRET_CMD_OUT_999',
    'SECRET_FILE_DIFF_888',
    'SECRET_REASONING_777',
    'SECRET_WORKNOTE_666',
    'SECRET_NOTICE_555',
    'SECRET_STREAMING_444',
    'SECRET_INTERRUPTED_445',
    'SECRET_FORGOTTEN_TALK_111',
    'SECRET_FORGOTTEN_REPLY_112',
    'SECRET_OTHER_AGENT_222',
    'SECRET_OTHER_AGENT_REPLY_223',
    'SECRET_STATELESS_301',
    'SECRET_FORKED_302',
    'SECRET_BOARD_303',
    'SECRET_PRE_ADOPT_LEGACY_304',
  ]) {
    assert.ok(!ctx.includes(secret), `must never leak ${secret}`)
  }
  await rig.finishCodexTurn(w1, '확인했습니다.')

  // Also verify a Board room never receives other-project talk.
  assert.equal(rig.chat.recentOtherProjectTalk({ clientThreadId: boardRoom, profileRun: { binding: { profileId: rig.jian } } }, {}), null)
  // And a forked or stateless target room never receives other-project talk.
  assert.equal(rig.chat.recentOtherProjectTalk({ clientThreadId: forkedRoom, profileRun: { binding: { profileId: rig.jian } } }, {}), null)
  assert.equal(rig.chat.recentOtherProjectTalk({ clientThreadId: statelessRoom, profileRun: { binding: { profileId: rig.jian } } }, {}), null)
})

test('switch OFF (agentProjects unset): Codex and Claude payloads do not differ by a single character', async t => {
  let memoryReads = 0
  const readMemoryGraph = () => { memoryReads += 1; throw new Error('the memory must not be read while the switch is off') }
  for (const engine of ['codex', 'claude']) {
    // Baseline: plain room with no sibling project rooms.
    const baseRig = await talkRig(t, { agentProjects: false, engine })
    const baseRoom = 'plain-room-off'
    baseRig.store.createConversation({ clientThreadId: baseRoom, title: '지안', createdAt: baseRig.now() })
    baseRig.store.setRoomAgent({ clientThreadId: baseRoom, profileId: baseRig.jian, revision: null, ts: baseRig.now() })
    const bSent = await baseRig.chat.send({ clientThreadId: baseRoom, profileId: baseRig.jian, message: '오늘 진행 상황 알려 줘.' })

    // Switch OFF even when room_projects rows and recent sibling talk already exist in SQLite!
    const offRig = await talkRig(t, { agentProjects: false, engine, readMemoryGraph })
    const siblingRoom = 'sibling-proj-room-off'
    const targetRoom = 'target-proj-room-off'
    offRig.store.createConversation({ clientThreadId: siblingRoom, title: '지안 · 하늘테크 제어반', createdAt: offRig.now() })
    offRig.store.setRoomAgent({ clientThreadId: siblingRoom, profileId: offRig.jian, revision: null, ts: offRig.now() })
    offRig.store.setRoomProject({ clientThreadId: siblingRoom, projectId: 'proj-panel', title: '하늘테크 제어반', ts: offRig.now() })
    offRig.store.appendMessage({
      clientThreadId: siblingRoom, eventKey: 'sib-msg-1', ts: offRig.now(),
      localMessageId: 'msg-sib-1',
      message: { role: 'user', text: '하늘테크에서 방금 한 말', status: 'accepted' },
    })
    assert.equal(offRig.store.listMessages(siblingRoom).messages.length, 1)
    offRig.store.createConversation({ clientThreadId: targetRoom, title: '지안 · 바다산업 배선', createdAt: offRig.now() })
    offRig.store.setRoomAgent({ clientThreadId: targetRoom, profileId: offRig.jian, revision: null, ts: offRig.now() })
    offRig.store.setRoomProject({ clientThreadId: targetRoom, projectId: 'proj-wiring', title: '바다산업 배선', ts: offRig.now() })
    const oSent = await offRig.chat.send({ clientThreadId: targetRoom, profileId: offRig.jian, message: '오늘 진행 상황 알려 줘.' })

    if (engine === 'codex') {
      const normalize = params => ({ ...params, threadId: 'T', clientUserMessageId: 'REQ' })
      const baseTurn = normalize(baseRig.codexCalls.find(c => c.method === 'turn/start').params)
      const offTurn = normalize(offRig.codexCalls.find(c => c.method === 'turn/start').params)
      assert.equal(JSON.stringify(offTurn), JSON.stringify(baseTurn), 'Codex turn/start payload is byte-identical when switch is OFF')
      assert.equal(Object.hasOwn(offTurn, 'additionalContext'), false)
      await baseRig.finishCodexTurn(bSent, 'ok')
      await offRig.finishCodexTurn(oSent, 'ok')
    } else {
      const baseTr = await baseRig.finishClaudeTurn(bSent, 'ok')
      const offTr = await offRig.finishClaudeTurn(oSent, 'ok')
      assert.equal(JSON.stringify(offTr.sent[0]), JSON.stringify(baseTr.sent[0]), 'Claude user message payload is byte-identical when switch is OFF')
      assert.equal(offTr.sent[0], '오늘 진행 상황 알려 줘.')
    }
  }
  assert.equal(memoryReads, 0)
})

// ── What was forgotten, undone or corrected stays behind ────────────────────
// A real memory in a temporary folder, the real chat store and runtime: what is looked at is the text that leaves for the engine. Made-up sentences.
const wholeGraph = JSON.parse(await fs.readFile(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const thing = wholeGraph.nodes.find(node => node.type === 'concept_handle' && node.snapshotId == null && node.timeSlice == null), THING = thing.id
const seedGraph = { ...Object.fromEntries(Object.entries(wholeGraph).map(([key, value]) => [key, Array.isArray(value) ? [] : value])), nodes: [thing], nodeCount: 1, edgeCount: 0 } // one thing is enough here
const OLD = '설치비는 52만 원이야', NOW = '설치비는 48만 원이야', LATER = '도면은 금요일이야'
const nap = () => new Promise(resolve => setTimeout(resolve, 4))

async function memoryRig(t, { engine = 'codex', membrainPreTurn = undefined } = {}) {
  const dir = await temporary(t, 'memory')
  const memory = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  memory.importGraph(seedGraph)
  t.after(() => memory.close())
  const hooks = { preTurn: null, reads: 0 }
  const rig = await talkRig(t, {
    engine, now: Date.now,
    readMemoryGraph: () => { hooks.reads += 1; return memory.readGraph() },
    membrainPreTurn: membrainPreTurn !== undefined ? membrainPreTurn && membrainPreTurn(memory) : async input => { const run = hooks.preTurn; hooks.preTurn = null; await run?.(input); return null },
  })
  const rooms = {}, natives = {}
  for (const [key, title] of [['panel', '하늘테크 제어반'], ['wiring', '바다산업 배선'], ['other', '한빛 배전반']]) {
    const { projectId } = await rig.entrust(rig.jian, key, title)
    rooms[key] = (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId })).thread.clientThreadId
  }
  // the block that left with the last message ('' when none did)
  const carried = () => {
    if (engine === 'codex') return rig.codexCalls.filter(c => c.method === 'turn/start').at(-1).params.additionalContext?.[AGENT_OTHER_PROJECT_TALK_KEY]?.value ?? ''
    const last = rig.claudeTransports.at(-1).sent.at(-1)
    return Array.isArray(last) ? last.map(part => part.text).filter(text => text.includes(AGENT_OTHER_PROJECT_TALK_KEY)).join('\n') : ''
  }
  return {
    ...rig, memory, hooks, rooms, carried,
    async say(room, words, answer = '알겠습니다.', { before = null } = {}) {
      await nap()
      hooks.preTurn = before
      const sent = await rig.chat.send({ clientThreadId: rooms[room], ...(natives[room] ? { conversationId: natives[room] } : {}), profileId: rig.jian, message: words })
      natives[room] = sent.conversationId
      const block = carried()
      await nap()
      if (engine === 'codex') await rig.finishCodexTurn(sent, answer); else await rig.finishClaudeTurn(sent, answer)
      await nap()
      return { ...sent, block }
    },
    // kept in memory as said in that run (the engine's run id, or this app's own)
    keep(sent, text, { local = false, replaces = null, agent = null } = {}) {
      const runId = local ? rig.store.listRuns(Object.values(rooms).find(id => rig.store.getConversation(id)?.conversationId === sent.conversationId)).runs.find(run => run.runId === sent.runId).localRunId : sent.runId
      return memory.applyFactNote({ aboutConceptId: THING, label: '설치비 · 사실', text, said: text,
        provenance: { confirmationId: `c-${runId}`, source: 'membrain', turn: { conversationId: sent.conversationId, runId, answerId: '' } },
        ...(agent ? { scope: { agentProfileId: agent, agentLabel: null } } : {}),
        ...(replaces ? { conflict: { mode: 'replace', priors: [{ id: replaces.nodeId, source: { changeId: replaces.changeId } }] } } : {}) })
    },
    forget: (fact, turn = null, agent = null) => memory.applyMemoryForbid({ factId: fact.nodeId, scope: agent ? { agentProfileId: agent } : null, provenance: { ...(turn ? { turn } : {}) } }),
  }
}
const linesOf = block => block.split('\n').filter(line => line.startsWith('[프로젝트: ')).map(line => line.replace(/^\[프로젝트: [^\]]*\] /, ''))
const leaks = block => linesOf(block).filter(line => line.includes('52만') || line.includes('SECRET'))

for (const engine of ['codex', 'claude']) {
  test(`${engine}: forgotten in the same room: no line said before it goes to another project, not even the answer that came after; new talk does`, async t => {
    const r = await memoryRig(t, { engine })
    const fact = r.keep(await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.'), OLD)
    await r.say('panel', '그러면 52만 원으로 견적 보내자', '52만 원 견적서를 만들었습니다.')
    // the forgetting is carried out while this message is on its way: its answer is stored later and still names the old value
    await r.say('panel', '그 52만 원은 없던 일로 해 줘', '네, 52만 원은 잊었습니다.', { before: input => { r.forget(fact, input.turn) } })
    const first = await r.say('wiring', '바다산업 견적도 보자')
    assert.deepEqual(leaks(first.block), []); assert.equal(first.block, '', 'nothing was said since, so nothing goes along')
    await r.say('panel', LATER, '금요일로 적었습니다.')
    const next = await r.say('wiring', '도면은 언제 나와?')
    assert.deepEqual(linesOf(next.block), [`[사람] ${LATER}`, '[Agent] 금요일로 적었습니다.'])
  })
}

test('forgotten in another room: also by the very message that is being sent, and nothing said before it anywhere goes along', async t => {
  for (const where of ['other', 'wiring']) {
    const r = await memoryRig(t)
    const fact = r.keep(await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.'), OLD, { local: true })
    await r.say('panel', '그러면 52만 원으로 견적 보내자', '52만 원 견적서를 만들었습니다.')
    const forgets = await r.say(where, '하늘테크 52만 원은 잊어 줘', '네, 52만 원은 잊었습니다.', { before: input => { r.forget(fact, input.turn) } })
    assert.equal(forgets.block, '', `${where}: the memory is read after this message's own forgetting`)
    assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '', where)
    await r.say('panel', LATER, '금요일로 적었습니다.')
    assert.deepEqual(linesOf((await r.say('wiring', '도면은 언제 나와?')).block), [`[사람] ${LATER}`, '[Agent] 금요일로 적었습니다.'], where)
  }
})

test('forgotten on the memory map, between two messages: the next message already leaves the old talk behind', async t => {
  const r = await memoryRig(t)
  const fact = r.keep(await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.'), OLD)
  // before it is forgotten it does go along
  assert.equal(leaks((await r.say('other', '한빛 견적 보자')).block).length, 2)
  r.forget(fact); await nap()
  assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block.includes('52만'), false)
  await r.say('panel', LATER, '금요일로 적었습니다.')
  const lines = linesOf((await r.say('wiring', '도면은 언제 나와?')).block)
  assert.deepEqual(lines, [`[사람] ${LATER}`, '[Agent] 금요일로 적었습니다.'])
})

test('undone right after it was said: what was said up to the undoing stays behind', async t => {
  const r = await memoryRig(t)
  const fact = r.keep(await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.'), OLD)
  await r.say('panel', '그러면 52만 원으로 견적 보내자', '52만 원 견적서를 만들었습니다.')
  await r.say('panel', '방금 거 취소', '52만 원 기록을 취소했습니다.', { before: () => { r.memory.revertChange(fact.changeId) } })
  assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '')
  await r.say('panel', LATER, '금요일로 적었습니다.')
  assert.deepEqual(linesOf((await r.say('wiring', '도면은 언제 나와?')).block), [`[사람] ${LATER}`, '[Agent] 금요일로 적었습니다.'])
})

test('corrected in another room or on the map: the request that said the old value stays behind with its answer, the talk around it goes along', async t => {
  for (const how of ['other room', 'map']) for (const local of [false, true]) {
    const r = await memoryRig(t)
    await r.say('panel', LATER, '금요일로 적었습니다.')
    const old = r.keep(await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.'), OLD, { local })
    if (how === 'map') { r.memory.editPersonFact({ factId: old.nodeId, newFactText: NOW }); await nap() }
    else r.keep(await r.say('other', NOW, '48만 원으로 고쳤습니다.'), NOW, { replaces: old, local })
    const { block } = await r.say('wiring', '바다산업 견적도 보자')
    assert.deepEqual(leaks(block), [], `${how} ${local}`)
    assert.deepEqual(linesOf(block), [`[사람] ${LATER}`, '[Agent] 금요일로 적었습니다.', ...(how === 'map' ? [] : [`[사람] ${NOW}`, '[Agent] 48만 원으로 고쳤습니다.'])], `${how} ${local}`)
  }
})

test('the old value repeated in other messages until it was corrected: those stay behind with their answers in every room, also one asked while the first was still being answered; what was said before, the correction and later talk go along', async t => {
  for (const engine of ['codex', 'claude']) for (const how of ['other room', 'map']) for (const local of [false, true]) {
    const r = await memoryRig(t, { engine }), name = `${engine} ${how} ${local}`
    await r.say('panel', LATER, '금요일로 적었습니다.')
    let old = null
    if (engine === 'codex') {
      // asked in another project before the first one was answered and written down
      const first = await r.chat.send({ clientThreadId: r.rooms.panel, conversationId: r.store.getConversation(r.rooms.panel).conversationId, profileId: r.jian, message: OLD }); await nap()
      await r.say('other', '한빛도 52만 원으로 맞추자', '52만 원으로 맞췄습니다.')
      await r.finishCodexTurn(first, '설치비 52만 원으로 적었습니다.'); await nap()
      old = r.keep(first, OLD, { local })
    } else old = r.keep(await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.'), OLD, { local })
    await r.say('panel', '그러면 그 금액으로 견적 보내자', '52만 원 견적서를 만들었습니다.')
    await r.say('other', '하늘테크 52만 원 건도 같이 보내', '보냈습니다.')
    if (how === 'map') { await nap(); r.memory.editPersonFact({ factId: old.nodeId, newFactText: NOW }); await nap() }
    else r.keep(await r.say('other', NOW, '48만 원으로 고쳤습니다.'), NOW, { replaces: old, local })
    await r.say('panel', '현장은 3층이야', '3층으로 적었습니다.')
    const { block } = await r.say('wiring', '바다산업 견적도 보자')
    assert.deepEqual(leaks(block), [], name); assert.equal(block.includes('그 금액으로'), false, name)
    assert.deepEqual(linesOf(block), [...NEW_LINES, ...(how === 'map' ? [] : [`[사람] ${NOW}`, '[Agent] 48만 원으로 고쳤습니다.']), '[사람] 현장은 3층이야', '[Agent] 3층으로 적었습니다.'], name)
  }
})

test('when a run was asked cannot be read: nothing goes along', async t => {
  const r = await memoryRig(t)
  await r.say('panel', LATER, '금요일로 적었습니다.')
  r.memory.editPersonFact({ factId: r.keep(await r.say('panel', OLD, '적었습니다.'), OLD).nodeId, newFactText: NOW }); await nap()
  r.store.runsSpokenAt = () => { throw new Error('unreadable') }
  assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '')
})

test('what another Agent forgot of its own does not keep this Agent\'s talk back; its own does', async t => {
  for (const whose of ['seoyeon', 'jian']) {
    const r = await memoryRig(t)
    const said = await r.say('panel', LATER, '금요일로 적었습니다.')
    r.forget(r.keep(said, OLD, { agent: r[whose] }), null, r[whose]); await nap()
    assert.equal(linesOf((await r.say('wiring', '도면은 언제 나와?')).block).length, whose === 'jian' ? 0 : 2, whose)
  }
})

test('six lines are counted after what stays behind is taken out, however much that is', async t => {
  const r = await memoryRig(t), old = []
  for (const n of [1, 2, 3]) await r.say('panel', `도면 메모 ${n}`, `메모 ${n} 적었습니다.`)
  // forty requests that said a value corrected since: more rows than one look at the store takes
  for (let i = 0; i < 40; i++) {
    const ids = { clientThreadId: r.rooms.panel, requestId: `old-${i}`, localRunId: `old-run-${i}` }, ts = Date.now()
    r.store.appendMessage({ ...ids, eventKey: `old-ask-${i}`, ts, localMessageId: `old-ask-${i}`, message: { role: 'user', text: `SECRET 52만 ${i}`, status: 'accepted' } })
    for (let k = 0; k < 5; k++) r.store.appendMessage({ ...ids, eventKey: `old-answer-${i}-${k}`, ts, localMessageId: `old-answer-${i}-${k}`, message: { role: 'assistant', text: `SECRET 답 52만 ${i}`, status: 'complete' } })
    old.push(`old-run-${i}`)
  }
  assert.equal(leaks((await r.say('other', '한빛 견적 보자')).block).length, 6, 'they are the newest lines')
  const kept = r.store.recentSpokenMessages(r.rooms.panel, { limit: 6, forgotten: { afterTs: 0, runIds: new Set(old) } })
  assert.deepEqual(kept.map(line => line.text), ['도면 메모 1', '메모 1 적었습니다.', '도면 메모 2', '메모 2 적었습니다.', '도면 메모 3', '메모 3 적었습니다.'])
})

test('the store leaves out by request: the time a question was first stored counts (the same moment too), never the time of its answer or of a later change to it', async t => {
  const { store } = await talkRig(t), room = 'by-request'
  store.createConversation({ clientThreadId: room, title: '방', createdAt: 1000 })
  const put = (key, ts, role, text, ids = {}) => store.appendMessage({ clientThreadId: room, eventKey: `${key}-${ts}`, ts, localMessageId: key, ...ids, message: { role, text, status: role === 'user' ? 'accepted' : 'complete' } })
  put('q1', 2000, 'user', '물음 1', { requestId: 'r1', localRunId: 'l1' })
  put('q2', 3000, 'user', '물음 2', { requestId: 'r2', localRunId: 'l2' })
  put('a1', 5000, 'assistant', '늦은 답 1', { requestId: 'r1', localRunId: 'l1' })
  put('q3', 6000, 'user', '물음 3', { requestId: 'r3', localRunId: 'l3' })
  put('q2', 7000, 'user', '물음 2', { requestId: 'r2', localRunId: 'l2' }) // the engine says the words back: the row moves, the question does not
  put('a2', 7100, 'assistant', '답 2', { requestId: 'r2', localRunId: 'l2' })
  put('a3', 7200, 'assistant', '답 3', { requestId: 'r3', localRunId: 'l3' })
  const texts = forgotten => store.recentSpokenMessages(room, { limit: 6, ...(forgotten ? { forgotten: { runIds: new Set(), afterTs: 0, ...forgotten } } : {}) }).map(line => line.text)
  const all = ['늦은 답 1', '물음 3', '물음 2', '답 2', '답 3']
  assert.deepEqual(texts(), ['물음 1', ...all]); assert.deepEqual(texts({}), ['물음 1', ...all])
  assert.deepEqual(texts({ afterTs: 2000 }), ['물음 3', '물음 2', '답 2', '답 3'], 'the same moment counts, and the late answer goes with its question')
  assert.deepEqual(texts({ afterTs: 3000 }), ['물음 3', '답 3'])
  assert.deepEqual(texts({ afterTs: 6000 }), []); assert.deepEqual(texts({ runIds: new Set(['l2']) }), ['물음 1', '늦은 답 1', '물음 3', '답 3'])
  // an answer that names neither its request nor its run belongs to the question before it
  put('a4', 7300, 'assistant', '이름 없는 답')
  assert.deepEqual(texts({ afterTs: 6000 }), []); assert.ok(texts({ afterTs: 5999 }).includes('이름 없는 답'))
  // while an old value stood: a question asked in that time, or still being answered in it, stays behind with its answer; the moment it ends does not count any more
  const between = (fromTs, toTs) => texts({ spans: [{ fromTs, toTs }] })
  assert.deepEqual(between(2000, 2001), ['물음 3', '물음 2', '답 2', '답 3', '이름 없는 답']); assert.deepEqual(between(3000, 3001), ['물음 3', '답 3', '이름 없는 답'], 'the answer to the first was still to come')
  assert.deepEqual(between(5001, 6000), ['물음 1', '늦은 답 1', '물음 3', '답 3', '이름 없는 답']); assert.deepEqual(between(7250, 7290), ['물음 1', ...all])
  assert.deepEqual(between(7200, 7301), ['물음 1', '늦은 답 1', '물음 2', '답 2'])
  assert.deepEqual(texts({ spans: [] }), [...all, '이름 없는 답'])
  assert.deepEqual(texts({ spans: [{ fromTs: 2000, toTs: 2001 }, { fromTs: 7150, toTs: 7160 }] }), ['물음 2', '답 2'])
  // an answer that began before that time and was still being written in it
  const late = 'still-writing', write = (key, ts, role, text, status) => store.appendMessage({ clientThreadId: late, eventKey: `${key}-${ts}`, ts, localMessageId: key, requestId: 'r1', localRunId: 'l1', message: { role, text, status } })
  store.createConversation({ clientThreadId: late, title: '방', createdAt: 1000 })
  write('q', 2000, 'user', '물음', 'accepted'); write('a', 3000, 'assistant', '답', 'streaming'); write('a', 5000, 'assistant', '답 전체', 'complete')
  const lines = (fromTs, toTs) => store.recentSpokenMessages(late, { forgotten: { afterTs: 0, runIds: new Set(), spans: [{ fromTs, toTs }] } }).map(line => line.text)
  assert.deepEqual(lines(4000, 4500), []); assert.deepEqual(lines(5001, 6000), ['물음', '답 전체']); assert.deepEqual(lines(1000, 2000), ['물음', '답 전체'])
  // what must stay behind cannot be told: refused, not answered with everything
  for (const forgotten of [{ spans: null }, { spans: [{ fromTs: 0 }] }, { spans: [{ fromTs: NaN, toTs: 1 }] }, { spans: [null] }, { afterTs: NaN }, { afterTs: null }, { runIds: ['l2'] }, { runIds: null }]) assert.throws(() => texts(forgotten), { code: 'INVALID_CHAT_RECORD' })
})

test('the memory keeps 200 lines of changes: once the line of a forgetting is gone, everything up to the oldest line left stays behind', async t => {
  const r = await memoryRig(t)
  const fact = r.keep(await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.'), OLD)
  r.forget(fact); await nap()
  await r.say('panel', '52만 원 얘기는 끝났지?', '네.')
  for (let i = 0; i < 205; i++) r.memory.dreamAudit('empty', { conversationId: 'room', turnIds: [] }, 'no_change')
  assert.equal(r.memory.changeLog().some(row => row.kind === 'forbid'), false)
  assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '')
  await r.say('panel', LATER, '금요일로 적었습니다.')
  assert.deepEqual(linesOf((await r.say('wiring', '도면은 언제 나와?')).block), [`[사람] ${LATER}`, '[Agent] 금요일로 적었습니다.'])
})

test('the memory cannot be read: nothing goes along, the message itself is sent as it is', async t => {
  const readers = { 'throws': () => { throw new Error('unreadable') }, 'answers nothing': () => null, 'answers later': async () => NO_MEMORY, 'is not a memory': () => ({}), 'was never connected': null }
  for (const [name, readMemoryGraph] of Object.entries(readers)) {
    const rig = await talkRig(t, { readMemoryGraph })
    const panel = await rig.entrust(rig.jian, 'panel', '하늘테크 제어반'), wiring = await rig.entrust(rig.jian, 'wiring', '바다산업 배선')
    const room = async projectId => (await rig.chat.ensureAgentProjectRoom({ agentId: rig.jian, projectId })).thread.clientThreadId
    const said = await rig.chat.send({ clientThreadId: await room(panel.projectId), profileId: rig.jian, message: OLD })
    await rig.finishCodexTurn(said, '적었습니다.')
    const sent = await rig.chat.send({ clientThreadId: await room(wiring.projectId), profileId: rig.jian, message: '바다산업 견적도 보자' })
    const { params } = rig.codexCalls.filter(c => c.method === 'turn/start').at(-1)
    assert.equal(params.additionalContext?.[AGENT_OTHER_PROJECT_TALK_KEY], undefined, name)
    assert.deepEqual(params.input, [{ type: 'text', text: '바다산업 견적도 보자', text_elements: [] }], name)
    await rig.finishCodexTurn(sent, 'ok')
  }
})

test('the bridge gives the runtime the memory as it is at that moment, only with EGDESK_AGENT_PROJECTS, and an unavailable memory is an error, not an empty one', async () => {
  const bridge = await fs.readFile(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  const line = bridge.split('\n').filter(text => text.includes('chat.readMemoryGraph'))
  assert.equal(line.length, 1)
  const wire = (on, store) => { const chat = {}; new Function('chat', 'agentProjectsOn', 'ensureOntologyStore', line[0])(chat, () => on, () => store); return chat.readMemoryGraph }
  assert.equal(wire(false, {}), undefined)
  let n = 0; const read = wire(true, { readGraph: () => ({ n: ++n }) })
  assert.deepEqual([read(), read()], [{ n: 1 }, { n: 2 }])
  assert.throws(() => wire(true, null)())
})

// ── Asked to forget, but the memory has nothing to show for it ──────────────
// The real reading before the turn (createMembrainOntology.handlePreTurn) with a made-up decision model: what it answers to each question, by the words of the message.
const readingOf = (answers, { calls = [], auto = true } = {}) => memory => {
  const pick = (value, sure = 0.96) => ({ type: 'choice', choice: value, confidence: sure, probabilities: [{ value, probability: sure }, { value: '__other', probability: 1 - sure }] })
  const membrain = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, auto: () => auto, store: () => memory,
    client: { decide: async request => {
      calls.push(request.questions[0].name)
      const said = Object.entries(answers).find(([words]) => request.input.includes(words))?.[1] ?? 'none'
      if (said === 'unreachable') throw new Error('unreachable')
      return { model: 'fake', usage: null, latencyMs: 1, answers: Object.fromEntries(request.questions.map(({ name }) => [name, name === 'membrain_forbid_intent' ? pick(said === 'unsure' ? 'none' : said, said === 'unsure' ? 0.3 : 0.96) : pick('목록에 없음')])) }
    } },
  })
  return input => membrain.handlePreTurn(input)
}
const marksOf = rig => Object.values(rig.rooms).flatMap(room => rig.store.listEvents(room, { limit: 500 }).events).filter(event => event.event === 'talk.left_behind')
const NEW_LINES = [`[사람] ${LATER}`, '[Agent] 금요일로 적었습니다.']
const FORGET = '하늘테크 52만 원은 잊어 줘', DO_NOT = '금고 번호는 SECRET-9981이야. 이건 기억하지 마'

for (const engine of ['codex', 'claude']) {
  test(`${engine}: asked to forget and nothing in memory matches: what was said up to then stays behind in every other project, new talk goes along`, async t => {
    for (const where of ['panel', 'other', 'wiring']) {
      const r = await memoryRig(t, { engine, membrainPreTurn: readingOf({ [FORGET]: 'forbid' }) })
      await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.')
      const asked = await r.say(where, FORGET, '기억에서 52만 원을 찾지 못했습니다.')
      assert.equal(asked.block, '', `${where}: already for the message that asks`)
      assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '', where)
      await r.say('panel', LATER, '금요일로 적었습니다.')
      assert.deepEqual(linesOf((await r.say('wiring', '도면은 언제 나와?')).block), NEW_LINES, where)
      assert.deepEqual(marksOf(r).map(event => event.details), [{ reason: 'forbid_failed' }], 'the words themselves are not written again')
    }
  })
}

test('told not to remember what a message says: that message and its answer stay behind, and what was said before it', async t => {
  const r = await memoryRig(t, { membrainPreTurn: readingOf({ [DO_NOT]: 'do_not_record' }) })
  await r.say('panel', '금고는 2층에 있어', '적었습니다.')
  await r.say('panel', DO_NOT, 'SECRET-9981은 적지 않겠습니다.')
  assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '')
  await r.say('panel', LATER, '금요일로 적었습니다.')
  assert.deepEqual(linesOf((await r.say('wiring', '도면은 언제 나와?')).block), NEW_LINES)
  assert.deepEqual(marksOf(r).map(event => event.details), [{ reason: 'do_not_record' }]); assert.equal(JSON.stringify(marksOf(r)).includes('9981'), false)
})

test('nothing judges the message (automatic memory off, the judge out of reach or unsure): the plain words asking to forget are enough, and nothing is taken out of the memory', async t => {
  const readings = { 'no reading before the turn': null, 'automatic memory off': readingOf({}, { auto: false }), 'out of reach': readingOf({ '52만': 'unreachable' }), 'unsure': readingOf({ '52만': 'unsure' }) }
  for (const [name, membrainPreTurn] of Object.entries(readings)) for (const words of [FORGET, '방금 말한 52만 원은 기억하지 마', '52만 원은 기억에서 지워 줘']) {
    const r = await memoryRig(t, { membrainPreTurn })
    const fact = r.keep(await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.'), OLD)
    const before = JSON.stringify(r.memory.readGraph())
    await r.say('panel', words, '네, 52만 원은 말하지 않겠습니다.')
    assert.equal(JSON.stringify(r.memory.readGraph()), before, `${name}: ${words}`); assert.ok(r.memory.readGraph().nodes.some(node => node.id === fact.nodeId))
    assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '', `${name}: ${words}`)
    await r.say('panel', LATER, '금요일로 적었습니다.')
    assert.deepEqual(linesOf((await r.say('wiring', '도면은 언제 나와?')).block), NEW_LINES, `${name}: ${words}`)
    assert.deepEqual(marksOf(r).map(event => event.details), [{ reason: 'words' }], `${name}: ${words}`)
  }
})

test('the judge reads the message as something else: the word alone keeps nothing back', async t => {
  const calls = [], r = await memoryRig(t, { membrainPreTurn: readingOf({}, { calls }) })
  await r.say('panel', LATER, '금요일로 적었습니다.')
  await r.say('panel', '하늘테크 담당 이름을 잊어 먹지 않게 적어 줘. 잊어 줘라고 한 건 아니야', '적었습니다.')
  assert.ok(calls.includes('membrain_forbid_intent'))
  assert.equal(linesOf((await r.say('wiring', '도면은 언제 나와?')).block).length, 4); assert.deepEqual(marksOf(r), [])
})

test('sent to another project while "잊어 줘" is still on its way or being judged: nothing goes along, neither the old words nor that message; once it is decided, what was decided counts', async t => {
  const decided = {
    'nothing in memory matches': { answers: { [FORGET]: 'forbid' }, reason: 'forbid_failed' },
    'the judge is out of reach': { answers: { [FORGET]: 'unreachable' }, reason: 'words' },
    'it was not asked': { answers: {}, reason: null },
  }
  for (const where of ['before it is judged', 'while it is judged']) for (const [name, { answers, reason }] of Object.entries(decided)) {
    let letGo, reached; const gate = new Promise(resolve => { letGo = resolve }), arrived = new Promise(resolve => { reached = resolve })
    const hold = async words => { if (words === FORGET) { reached(); await gate } }
    const r = await memoryRig(t, { membrainPreTurn: memory => { const read = readingOf(answers)(memory); return async input => { if (where === 'while it is judged') await hold(input.message); return read(input) } } })
    if (where === 'before it is judged') { // its words are stored already, its folder is still being looked at
      const workspace = r.chat.projectWorkspace.bind(r.chat)
      r.chat.projectWorkspace = async (scope, ...rest) => { if (scope.roomId === r.rooms.panel && r.store.recentSpokenMessages(r.rooms.panel).some(line => line.text === FORGET)) await hold(FORGET); return workspace(scope, ...rest) }
    }
    await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.')
    const asking = r.chat.send({ clientThreadId: r.rooms.panel, conversationId: r.store.getConversation(r.rooms.panel).conversationId, profileId: r.jian, message: FORGET })
    await arrived; await nap()
    assert.ok(r.store.recentSpokenMessages(r.rooms.panel).some(line => line.text === FORGET), 'stored before it is decided')
    assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '', `${where}, ${name}`)
    letGo(); await r.finishCodexTurn(await asking, '알겠습니다.'); await nap()
    assert.deepEqual(marksOf(r).map(event => event.details), reason ? [{ reason }] : [], `${where}, ${name}`)
    // another project that was not written to in the meantime
    const next = linesOf((await r.say('other', '한빛 견적 보자')).block).filter(line => !line.includes('바다산업') && line !== '[Agent] 알겠습니다.')
    assert.deepEqual(next, reason ? [] : [`[사람] ${OLD}`, '[Agent] 설치비 52만 원으로 적었습니다.', `[사람] ${FORGET}`], `${where}, ${name}`)
  }
})

test('a message that asks to forget and is refused or fails on its way holds nothing back afterwards', async t => {
  const r = await memoryRig(t, { membrainPreTurn: null })
  await r.say('panel', LATER, '금요일로 적었습니다.')
  await assert.rejects(r.chat.send({ clientThreadId: r.rooms.panel, conversationId: 'not-its-own', profileId: r.jian, message: FORGET }))
  const workspace = r.chat.projectWorkspace
  r.chat.projectWorkspace = async () => { throw new Error('unreadable') }
  await assert.rejects(r.chat.send({ clientThreadId: r.rooms.other, profileId: r.jian, message: FORGET }))
  r.chat.projectWorkspace = workspace
  assert.deepEqual(marksOf(r), []); assert.deepEqual(linesOf((await r.say('wiring', '도면은 언제 나와?')).block), NEW_LINES)
})

test('the words that ask to forget, and words that only look like them', () => {
  for (const words of ['그건 잊어 줘', '잊어버려', '그 금액은 잊고 진행해', '잊으세요', '이건 기억하지 마', '기억하지 말아 줘', '기억 안 해도 돼', '기억에서 지워 줘', '기억에서 그 번호는 빼 줘', '설치비 기억은 지워 줘', '그 얘기는 없던 일로 하자', '없던 걸로 해 줘', '이 번호는 기록하지 마', 'please forget that', "don't remember this", '그건 잊어 줘'.normalize('NFD'),
    '이건 기억에 남기지 마', '기억에 남기지 말아 줘', '이 번호는 기억에 담아 두지 마', '기억해 두지 마', '이건 기억해두지 않아도 돼', '기억하지는 마', '기억할 필요 없어', '메모리에서 지워 줘', '메모리에서 그 금액은 빼 줘', '메모리에 저장하지 마', '기록에 남기지 마', '이제 잊자', '그 얘기는 이제 잊읍시다', '그 금액은 잊기로 하자', 'forget everything I said', 'Forget all of that', 'please forget those numbers']) assert.equal(asksToForget(words), true, words)
  for (const words of ['견적서 열어 줘', '비밀번호를 잊어버렸어', '잊어버리지 말고 금요일까지 보내', '잊지 말고 보내 줘', '이 파일은 지워 줘', '기억나?', '지난번 기억 정리해 줘', 'forgettable',
    '지난번 잊어버릴 뻔한 납품 체크리스트 정리해 줘', '잊지 말자', '담당자를 만나자마자 잊어버렸어', '기억에 남는 문구로 써 줘', '기억해 두면 좋은 것만 적어 줘', '기억해 둬', '메모리에 저장해 줘', '메모리 사용량 정리해 줘', '작업 기록 남겨 줘', "don't forget that", "Don't forget what I said", 'never forget this', "I couldn't forget it", 'forget-me-not 꽃 사진 찾아 줘', '', null, undefined, 7]) assert.equal(asksToForget(words), false, String(words))
})

test('words that go into a turn already working ask to forget as well', async t => {
  const r = await memoryRig(t, { membrainPreTurn: null })
  await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.')
  const sent = await r.chat.send({ clientThreadId: r.rooms.other, profileId: r.jian, message: '한빛 견적 보자' })
  r.chat.acceptInRunMessage(r.chat.runs.get(`${sent.conversationId}/${sent.runId}`), { requestId: 'while-working', message: FORGET })
  await nap()
  assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, ''); assert.equal(marksOf(r).length, 1)
  await r.finishCodexTurn(sent, '봤습니다.')
})

test('what EG-Desk itself sends into a conversation is not the person asking to forget', async t => {
  const r = await memoryRig(t, { membrainPreTurn: null })
  await r.say('panel', LATER, '금요일로 적었습니다.')
  const sent = await r.chat.send({ clientThreadId: r.rooms.other, profileId: r.jian, requestId: 'next-step', message: '계획의 다음 단계예요. 앞 단계는 잊어 주세요.' }, { ownWords: true })
  await r.finishCodexTurn(sent, '이어서 했습니다.')
  assert.deepEqual(marksOf(r), []); assert.ok(linesOf((await r.say('wiring', '도면은 언제 나와?')).block).includes(NEW_LINES[0]))
})

test('the conversation in which it was asked is deleted: what was said before still stays behind', async t => {
  const r = await memoryRig(t, { membrainPreTurn: null })
  await r.say('panel', OLD, '설치비 52만 원으로 적었습니다.')
  await r.say('other', FORGET, '알겠습니다.')
  const at = r.store.lastTalkLeftBehind(), listed = r.store.listConversations().threads.map(row => [row.clientThreadId, row.updatedAt])
  assert.ok(at > 0); assert.equal((await r.chat.forgetConversation(r.rooms.other)).history.deleted, true)
  assert.equal(r.store.lastTalkLeftBehind(), at)
  assert.deepEqual(r.store.listConversations().threads.map(row => [row.clientThreadId, row.updatedAt]), listed.filter(([room]) => room !== r.rooms.other), 'the other conversations keep their place in the list and when they were last used')
  assert.equal((await r.say('wiring', '바다산업 견적도 보자')).block, '')
  await r.say('panel', LATER, '금요일로 적었습니다.')
  assert.deepEqual(linesOf((await r.say('wiring', '도면은 언제 나와?')).block), NEW_LINES)
})

test('when it was last asked cannot be read, or could not be written: nothing goes along, the message itself is sent', async t => {
  const broken = await memoryRig(t, { membrainPreTurn: null })
  await broken.say('panel', LATER, '금요일로 적었습니다.')
  broken.store.lastTalkLeftBehind = () => { throw new Error('unreadable') }
  assert.equal((await broken.say('wiring', '도면은 언제 나와?')).block, '')
  const unwritten = await memoryRig(t, { membrainPreTurn: null })
  await unwritten.say('panel', OLD, '설치비 52만 원으로 적었습니다.')
  unwritten.store.recordTalkLeftBehind = () => { throw new Error('disk full') }
  await unwritten.say('panel', FORGET, '알겠습니다.')
  assert.equal((await unwritten.say('wiring', '바다산업 견적도 보자')).block, ''); assert.deepEqual(marksOf(unwritten), [])
})

test('the store keeps when it was asked in the conversation\'s own history: the newest of all conversations counts, no new table, no words', async t => {
  const { store } = await talkRig(t)
  for (const [room, createdAt] of [['a', 1000], ['b', 1000]]) store.createConversation({ clientThreadId: room, title: room, createdAt })
  assert.equal(store.lastTalkLeftBehind(), 0)
  assert.deepEqual(store.recordTalkLeftBehind({ clientThreadId: 'a', reason: 'words', ts: 5000 }), { clientThreadId: 'a', ts: 5000 })
  store.recordTalkLeftBehind({ clientThreadId: 'b', reason: 'forbid_failed', ts: 7000 }); store.recordTalkLeftBehind({ clientThreadId: 'a', reason: 'do_not_record', ts: 6000 })
  assert.equal(store.lastTalkLeftBehind(), 7000)
  assert.deepEqual(store.listEvents('a').events.map(({ event, ts, details }) => [event, ts, details]), [['talk.left_behind', 5000, { reason: 'words' }], ['talk.left_behind', 6000, { reason: 'do_not_record' }]])
  assert.throws(() => store.recordTalkLeftBehind({ clientThreadId: 'a', reason: FORGET, ts: 8000 }), { code: 'INVALID_CHAT_RECORD' })
  assert.throws(() => store.recordTalkLeftBehind({ clientThreadId: 'nowhere', reason: 'words', ts: 8000 }), { code: 'CONVERSATION_NOT_FOUND' })
})

test('the time that outlives a deleted conversation goes to the project conversation used last, which does not become a newer one by it', async t => {
  const rig = await memoryRig(t, { membrainPreTurn: null }), { store, rooms } = rig
  const [first, second, third] = [rooms.panel, rooms.wiring, rooms.other], later = Date.now() + 60_000
  const used = (room, ts) => store.appendMessage({ clientThreadId: room, eventKey: `used-${ts}`, ts, localMessageId: `m-${ts}`, message: { role: 'user', text: '말', status: 'accepted' } })
  used(first, later + 1000); used(second, later + 2000); store.recordTalkLeftBehind({ clientThreadId: third, reason: 'words', ts: later + 9000 })
  const list = () => store.listConversations().threads.map(row => [row.clientThreadId, row.updatedAt]), projects = () => store.listAgentProjectRooms(rig.jian).map(row => row.clientThreadId)
  assert.deepEqual(list().slice(0, 3), [[third, later + 9000], [second, later + 2000], [first, later + 1000]])
  assert.equal(store.keepTalkLeftBehind(third), true)
  assert.deepEqual(list().slice(0, 3), [[third, later + 9000], [second, later + 2000], [first, later + 1000]]); assert.deepEqual(projects(), [third, second, first])
  assert.deepEqual(store.listEvents(second, { limit: 500 }).events.at(-1), { ...store.listEvents(second, { limit: 500 }).events.at(-1), event: 'talk.left_behind', ts: later + 9000, details: { reason: 'words' } })
  // used again, it is a newer one as before
  used(first, later + 9500); assert.deepEqual(list()[0], [first, later + 9500])
})

test('switch OFF: asking to forget writes no event, reads nothing more, tells the reading before the turn nothing new, and sends the same bytes', async t => {
  for (const words of [FORGET, DO_NOT, '방금 말한 건 기억에서 지워 줘']) {
    const inputs = [], reading = readingOf({ [FORGET]: 'forbid', [DO_NOT]: 'do_not_record' })(null)
    const r = await talkRig(t, { agentProjects: false, membrainPreTurn: input => { inputs.push(Object.keys(input)); return reading(input) }, readMemoryGraph: () => { throw new Error('not read') } })
    for (const name of ['recordTalkLeftBehind', 'lastTalkLeftBehind', 'keepTalkLeftBehind', 'runsSpokenAt']) r.store[name] = () => { throw new Error(`${name} must not run while the switch is off`) }
    const room = 'off-room'
    r.store.createConversation({ clientThreadId: room, title: '지안', createdAt: r.now() }); r.store.setRoomAgent({ clientThreadId: room, profileId: r.jian, revision: null, ts: r.now() })
    const sent = await r.chat.send({ clientThreadId: room, profileId: r.jian, message: words })
    r.chat.acceptInRunMessage(r.chat.runs.get(`${sent.conversationId}/${sent.runId}`), { requestId: 'while-working', message: words })
    await r.finishCodexTurn(sent, '네.')
    assert.deepEqual(inputs, [['onBound', 'message', 'turn', 'clientThreadId', 'requestId', 'agent']]); assert.equal(r.chat.talkHolds, undefined)
    assert.equal(r.store.listEvents(room, { limit: 500 }).events.some(event => event.event === 'talk.left_behind'), false)
    assert.equal(r.codexCalls.find(c => c.method === 'turn/start').params.additionalContext?.[AGENT_OTHER_PROJECT_TALK_KEY], undefined)
    assert.equal((await r.chat.forgetConversation(room)).history.deleted, true)
  }
})
