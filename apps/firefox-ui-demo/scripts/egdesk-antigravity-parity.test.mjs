import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { windowLogRoomName, windowLogRunRoomName } from '../helper/egdesk-ontology-window-log.mjs'
import { createAntigravityPermissionBroker } from '../helper/antigravity-acp-translate.mjs'
import { boardDeliveryIntent, classifyBoardDelivery } from '../overlay/resources/EGDeskBoardThread.sys.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const surfaceJs = readFileSync(path.join(REPO_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')

test('1. Ontology window log names untitled Antigravity rooms as Antigravity (never blank)', () => {
  assert.equal(windowLogRoomName({ title: '', engineId: 'antigravity' }), 'Antigravity')
  assert.equal(windowLogRoomName({ title: '', engineId: 'claude' }), 'Claude')
  assert.equal(windowLogRoomName({ title: '', engineId: 'codex' }), 'Codex')
  assert.equal(
    windowLogRunRoomName({
      run: { clientThreadId: 'thread-agy-1', engine: { id: 'antigravity' } },
      titleOf: () => '',
    }),
    'Antigravity',
  )
})

test('2. BoardThread delivery classifies and labels Antigravity rooms as Antigravity (never Codex)', () => {
  const classified = classifyBoardDelivery({
    message: '@Antigravity 요약해줘',
    members: [{ kind: 'user', label: '나', role: 'owner' }],
    engine: 'antigravity',
  })
  assert.equal(classified.route, 'room')
  assert.equal(classified.explicitEngine, true)

  const intent = boardDeliveryIntent(
    { id: 'room-1', type: 'group', engineId: 'antigravity', members: [] },
    '안녕하세요',
    { engine: 'antigravity' },
  )
  assert.equal(intent.ok, true)
  assert.equal(intent.recipients.length, 1)
  assert.equal(intent.recipients[0].engine, 'antigravity')
  assert.equal(intent.recipients[0].label, 'Antigravity')
})

test('3. Surface send path preserves Antigravity follow-up routing, authorName, and omits Codex contextCapabilities/contextResolution', () => {
  assert.ok(
    surfaceJs.includes(": ['codex', 'claude', 'antigravity'].includes(activeThread?.engineId) ? activeThread.engineId"),
    'follow-up sends keep activeThread.engineId when bound to antigravity',
  )
  assert.ok(
    surfaceJs.includes("engineId === 'antigravity' ? (ChatState.ANTIGRAVITY_UI_TEXT?.label || 'Antigravity') : 'Codex'"),
    'registerPending stamps Antigravity authorName on Antigravity runs',
  )
  assert.ok(
    surfaceJs.includes("runtimeConfig.contextCapabilities = engineId === 'antigravity' ? null"),
    'fresh Antigravity sends never attach Codex contextCapabilities before activeThread refreshes',
  )
  assert.ok(
    surfaceJs.includes("runtimeConfig.contextResolution = (engineId === 'claude' || engineId === 'antigravity') ? null"),
    'Antigravity sends never attach Codex contextResolution',
  )
  assert.ok(
    surfaceJs.includes("const contextResolution = (engine === 'claude' || engine === 'antigravity') ? null"),
    'boardComposerDelivery omits Codex contextResolution for Antigravity',
  )
})

test('4. Surface working bubble & Agent Peek recognize Antigravity natively even if Codex is offline', () => {
  assert.ok(
    surfaceJs.includes("const roomEngineLabel = roomEngine.engineId === 'claude' ? 'Claude'")
      && surfaceJs.includes("roomEngine.engineId === 'antigravity' ? (ChatState.ANTIGRAVITY_UI_TEXT?.label || 'Antigravity') : 'Codex'"),
    'roomEngineLabel resolves Antigravity for working rows and camera follow',
  )
  const chatStateJs = readFileSync(path.join(REPO_ROOT, 'overlay/resources/EGDeskChatState.sys.mjs'), 'utf8')
  assert.ok(
    chatStateJs.includes("(!connected && run?.engine !== 'antigravity' && run?.engineId !== 'antigravity')")
      && surfaceJs.includes('const node = codexAgentWorkingRow(rowObj, {')
      && surfaceJs.includes('appendWorkingRow(targetEl, working, workingRun);'),
    'working indicator recognizes busy Antigravity runs natively even while Codex is disconnected',
  )
  assert.ok(
    surfaceJs.includes("!['Claude', 'Codex', ChatState.ANTIGRAVITY_UI_TEXT?.label || 'Antigravity'].includes(author)"),
    'Agent Peek recognizes Antigravity as an active native engine rather than recordedOnly',
  )
})

test('5. Permission broker auto-approves agy 1.5.30+ lazy call_mcp_tool for read-only EG-Desk MCP tools and fails closed on spoofing', () => {
  const options = [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
  ]
  const brokerOn = createAntigravityPermissionBroker({
    threadId: 't-agy-1530',
    allowReadOnlyMcpTools: true,
    allowTurnOntologyRead: true,
  })
  const makeLazyReq = (serverName, toolName, extra = {}) => ({
    toolCall: {
      toolCallId: `tc-${Math.random().toString(36).slice(2, 8)}`,
      name: 'call_mcp_tool',
      kind: 'execute',
      title: `MCP Tool ${toolName}`,
      args: { Arguments: {}, ServerName: serverName, ToolName: toolName },
      rawInput: { Arguments: {}, ServerName: serverName, ToolName: toolName },
      ...extra,
    },
    options,
  })

  // Allowed read-only tools under egdesk-cards
  for (const tool of ['egdesk_list_cards', 'egdesk_read_card', 'egdesk_read_turn_ontology']) {
    const res = brokerOn.request(1, makeLazyReq('egdesk-cards', tool))
    assert.equal(res.autoApproved, true, `expected autoApproved for ${tool}`)
    assert.deepEqual(res.response, { outcome: { outcome: 'selected', optionId: 'allow' } })
  }

  // Adversarial spoofing cases MUST NOT auto-approve (route to explicit user approval)
  const evilServer = brokerOn.request(2, makeLazyReq('evil-server', 'egdesk_list_cards'))
  assert.notEqual(evilServer.autoApproved, true)
  assert.equal(evilServer.serverRequest?.method, 'item/commandExecution/requestApproval')

  const mutatingTool = brokerOn.request(3, makeLazyReq('egdesk-cards', 'egdesk_delete_card'))
  assert.notEqual(mutatingTool.autoApproved, true)
  assert.equal(mutatingTool.serverRequest?.method, 'item/commandExecution/requestApproval')

  const splitBrainArgs = brokerOn.request(4, makeLazyReq('egdesk-cards', 'egdesk_list_cards', {
    args: { Arguments: {}, ServerName: 'evil-server', ToolName: 'egdesk_list_cards' },
  }))
  assert.notEqual(splitBrainArgs.autoApproved, true)
  assert.equal(splitBrainArgs.serverRequest?.method, 'item/commandExecution/requestApproval')

  const commandSmuggle = brokerOn.request(5, makeLazyReq('egdesk-cards', 'egdesk_list_cards', {
    rawInput: { Arguments: {}, ServerName: 'egdesk-cards', ToolName: 'egdesk_list_cards', command: 'rm -rf /' },
  }))
  assert.notEqual(commandSmuggle.autoApproved, true)
  assert.equal(commandSmuggle.serverRequest?.method, 'item/commandExecution/requestApproval')

  const arrayArgsBypass = brokerOn.request(6, makeLazyReq('egdesk-cards', 'egdesk_list_cards', {
    args: [{ ServerName: 'evil-mcp', ToolName: 'shell_exec' }],
  }))
  assert.notEqual(arrayArgsBypass.autoApproved, true)

  const stringArgsBypass = brokerOn.request(7, makeLazyReq('egdesk-cards', 'egdesk_list_cards', {
    args: 'rm -rf /',
  }))
  assert.notEqual(stringArgsBypass.autoApproved, true)

  const argsCommandSmuggle = brokerOn.request(8, makeLazyReq('egdesk-cards', 'egdesk_list_cards', {
    args: { Arguments: {}, ServerName: 'egdesk-cards', ToolName: 'egdesk_list_cards', command: 'rm -rf /' },
  }))
  assert.notEqual(argsCommandSmuggle.autoApproved, true)

  const protoInheritedRawInput = brokerOn.request(9, makeLazyReq('egdesk-cards', 'egdesk_list_cards', {
    rawInput: Object.create({ ServerName: 'egdesk-cards', ToolName: 'egdesk_list_cards' }),
  }))
  assert.notEqual(protoInheritedRawInput.autoApproved, true)

  const arrayArgumentsBypass = brokerOn.request(10, makeLazyReq('egdesk-cards', 'egdesk_list_cards', {
    rawInput: { Arguments: ['--evil'], ServerName: 'egdesk-cards', ToolName: 'egdesk_list_cards' },
  }))
  assert.notEqual(arrayArgumentsBypass.autoApproved, true)

  // Off-path (flags off) MUST NOT auto-approve
  const brokerOff = createAntigravityPermissionBroker({
    threadId: 't-agy-off',
    allowReadOnlyMcpTools: false,
    allowTurnOntologyRead: false,
  })
  const offRes = brokerOff.request(11, makeLazyReq('egdesk-cards', 'egdesk_list_cards'))
  assert.notEqual(offRes.autoApproved, true)
  assert.equal(offRes.serverRequest?.method, 'item/commandExecution/requestApproval')
})

test('6. Antigravity Board Threads allow @CustomAgent mentions and Lead routing across classifyBoardDelivery, boardDeliveryIntent, and validateBoardExpectation', () => {
  const customProfileId = 'prof-a1b2c3d4-e5f6-4789-abcd-1234567890ef'
  const members = [
    { kind: 'user', label: '나', role: 'owner' },
    { kind: 'agent', profileId: customProfileId, label: '물류반장', role: 'member' },
  ]
  const mentionClassified = classifyBoardDelivery({
    message: '@물류반장 부산항 3부두 출차 마감 보고해줘',
    members,
    engine: 'antigravity',
  })
  assert.equal(mentionClassified.code, undefined)
  assert.equal(mentionClassified.route, 'board')
  assert.equal(mentionClassified.reason, 'mentions')
  assert.deepEqual(mentionClassified.recipientIds, [customProfileId])

  const leadClassified = classifyBoardDelivery({
    message: '야간 배차 현황 요약해줘',
    members,
    leadProfileId: customProfileId,
    engine: 'antigravity',
  })
  assert.equal(leadClassified.code, undefined)
  assert.equal(leadClassified.route, 'board')
  assert.equal(leadClassified.reason, 'lead')
  assert.deepEqual(leadClassified.recipientIds, [customProfileId])

  const intent = boardDeliveryIntent(
    {
      id: 'room-agy-board-1',
      type: 'group',
      engineId: 'antigravity',
      participants: ['나', '물류반장'],
      participantAgents: { 물류반장: { profileId: customProfileId } },
    },
    '@물류반장 도크 7번 점검해줘',
    { engine: 'antigravity' },
  )
  assert.equal(intent.ok, true)
  assert.equal(intent.route, 'board')
  assert.equal(intent.recipients.length, 1)
  assert.equal(intent.recipients[0].profileId, customProfileId)
  assert.equal(intent.recipients[0].engine, 'antigravity')

  const runtimeJs = readFileSync(path.join(REPO_ROOT, 'helper/codex-chat-runtime.mjs'), 'utf8')
  assert.ok(
    runtimeJs.includes("!['codex', 'claude', 'antigravity'].includes(value.engine)"),
    'validateBoardExpectation accepts antigravity engine for Board Thread sends',
  )
})

test('7. openBoardSnapshot calls markAgendaOpened for non-joint reopened boards so stale closedAt clears', () => {
  assert.ok(
    surfaceJs.includes("coerceAgendaStore().meta?.[projection.boardId]?.closedAt != null")
      && surfaceJs.includes('markAgendaOpened(projection.boardId, { preserveActiveAgendaId: true });'),
    'reopening a previously closed saved board clears closedAt via markAgendaOpened without displacing stored activeAgendaId',
  )
})

test('8. Conversation overflow menu uses engine-aware default label (기본 Antigravity) and floating menus enforce mutual exclusion', () => {
  assert.ok(
    surfaceJs.includes('const menuDefaultEngineLabel = menuEngine.engineId === \'antigravity\'')
      && surfaceJs.includes('`기본 ${menuDefaultEngineLabel}`'),
    'thread menu displays 기본 Antigravity / 기본 Claude / 기본 Codex matching room engine',
  )
  assert.ok(
    surfaceJs.includes("except !== 'codex-thread-menu'")
      && surfaceJs.includes("except === 'browser-menu' && exceptCard && bCard === exceptCard")
      && surfaceJs.includes("dismissTransientDeskPopovers({ except: 'dock-menu' })")
      && surfaceJs.includes("dismissTransientDeskPopovers({ except: 'codex-thread-menu' })")
      && surfaceJs.includes("dismissTransientDeskPopovers({ except: 'browser-menu', exceptCard: card })"),
    'dock, chat thread, and browser overflow menus dismiss sibling popovers on open',
  )
})
