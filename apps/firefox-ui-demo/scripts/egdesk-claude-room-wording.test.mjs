// L79: wording that named Codex in a Claude room. Fork availability is decided by the room's engine capability (threadFork), never by the engine's name; a restored room without a stored title takes
// its own engine's label. Pure functions of the chat state module over synthetic state.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'

const CLAUDE_CAPS = ['stream', 'resume', 'interrupt', 'approvals.command', 'approvals.fileChange', 'userInput', 'subagents', 'dynamicTools', 'modelSelect.perTurn', 'effortSelect.perTurn', 'usage.rateLimits', 'boundedQa']
const rows = ({ claudeFork = false, codexCaps = ['stream', 'resume', 'threadFork', 'ephemeralThreads'] } = {}) => [
  { id: 'codex', label: 'Codex', status: 'ready', capabilities: codexCaps },
  { id: 'claude', label: 'Claude', status: 'ready', capabilities: claudeFork ? [...CLAUDE_CAPS, 'threadFork'] : CLAUDE_CAPS },
]
const AUTH = { isLoggedIn: true, authMode: 'chatgpt', accountEmail: 'known@example.test', identityStatus: 'known' }
const room = engineId => ({ id: `room-${engineId}`, type: 'dm', title: 'x', engineId, conversationId: `conv-${engineId}`, bindingState: 'verified', bindingAccountKey: ChatState.codexAccountKey(AUTH), participants: ['나', 'x'], messages: [] })
const ctx = (engines, over = {}) => ({ connected: true, auth: AUTH, capabilities: ['fork'], engines, ...over })
const SAYS = '이 AI 엔진은 대화 분기를 지원하지 않습니다.'

test('a Claude room without threadFork says the engine cannot branch, before any Codex sign-in sentence', () => {
  assert.deepEqual(ChatState.chatForkAvailability(room('claude'), ctx(rows())), { available: false, reason: SAYS })
  // signed out of Codex and bridge not connected: still the engine sentence, not "코덱스에 연결해 로그인하면"
  assert.deepEqual(ChatState.chatForkAvailability(room('claude'), ctx(rows(), { connected: false, auth: { isLoggedIn: false } })), { available: false, reason: SAYS })
  assert.equal(ChatState.FORK_ENGINE_UNSUPPORTED_NOTE, SAYS)
  assert.equal(ChatState.chatForkErrorText({ code: 'FORK_UNSUPPORTED' }), SAYS, 'the same words as the bridge refusal')
})

test('by capability, not by name: once the engine lists threadFork the Claude room is judged like any room; an unlisted or empty row is not judged', () => {
  // with threadFork listed the engine sentence is gone; what follows (account ownership of a Claude room) is the existing, separate check (L81's lane)
  assert.notEqual(ChatState.chatForkAvailability(room('claude'), ctx(rows({ claudeFork: true }))).reason, SAYS)
  assert.deepEqual(ChatState.chatForkAvailability(room('claude'), ctx(rows({ claudeFork: true }), { connected: false })), { available: false, reason: 'Codex에 연결해 로그인하면 분기할 수 있습니다.' }, 'the old sentence stays for what it was for')
  assert.notEqual(ChatState.chatForkAvailability(room('claude'), ctx([{ id: 'claude', label: 'Claude', status: 'ready', capabilities: [] }])).reason, SAYS, 'a row with no capability list is not judged')
  assert.notEqual(ChatState.chatForkAvailability(room('claude'), ctx(null)).reason, SAYS, 'no engine rows: as before')
  // any other engine id lacking threadFork gets the same answer
  assert.equal(ChatState.chatForkAvailability(room('codex'), ctx(rows({ codexCaps: ['stream', 'resume'] }))).reason, SAYS)
})

test('a Codex room is unchanged: available, and its sign-in sentences as before', () => {
  assert.deepEqual(ChatState.chatForkAvailability(room('codex'), ctx(rows())), { available: true, reason: null })
  assert.equal(ChatState.chatForkAvailability(room('codex'), ctx(rows(), { auth: { isLoggedIn: false } })).reason, 'Codex에 연결해 로그인하면 분기할 수 있습니다.')
  assert.equal(ChatState.chatForkAvailability(room('codex'), ctx(rows(), { capabilities: [] })).reason, '지금 연결된 EG-Desk 연결 프로그램은 대화 분기를 지원하지 않습니다.')
  assert.equal(ChatState.chatForkAvailability({ ...room('claude'), conversationId: null }, ctx(rows())).reason, '아직 시작하지 않은 대화는 분기할 수 없습니다.', 'earlier checks keep their order')
})

test('a restored room without a title is named by its engine label', () => {
  assert.equal(ChatState.defaultRoomEngineLabel('claude', rows()), 'Claude')
  assert.equal(ChatState.defaultRoomEngineLabel('codex', rows()), 'Codex')
  assert.equal(ChatState.defaultRoomEngineLabel('claude', null), 'Claude', 'no engine rows yet')
  assert.equal(ChatState.defaultRoomEngineLabel(undefined, rows()), 'Codex')
  assert.equal(ChatState.defaultRoomEngineLabel('nope', rows()), 'Codex')
  // the same words relabelDefaultRoom writes for a default-named room
  const placeholder = { id: 'r', type: 'dm', title: 'Codex 1', participants: ['나', 'Codex'] }
  assert.equal(ChatState.relabelDefaultRoom(placeholder, ChatState.defaultRoomEngineLabel('claude', rows()), '나').title, 'Claude 1')
})

test('the window restores a titleless room with the label helper (and keeps a stored title first)', () => {
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(surface, /const title = detail\.title \|\| summary\.title \|\| ChatState\.defaultRoomEngineLabel\(detail\.engineId \|\| summary\.engineId, state\.codex\.engines\);/)
})
