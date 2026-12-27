// What a person asked an Agent to say again at a time they named (flag EGDESK_AGENT_REMINDERS, default off): the state behind the card, the chip and the list, and how they are drawn.
// What may be kept and when it is said is the helper's to decide (helper/egdesk-agent-reminders*.test.mjs). Here it is held that the screen asks it the way it wants to be asked, reads its answers and events as they really are, and keeps nothing nobody pressed for.
// No browser: the document below is as small as the views need, and refuses every way to put words in as markup. Every name and sentence is invented.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { proposeReminder, REMINDER_NOTICES } from '../helper/egdesk-agent-reminder-parser.mjs'
import { hydrateLocalChatThread, normalizeLocalHistoryPage } from '../overlay/resources/EGDeskChatState.sys.mjs'
import {
  AGENT_REMINDER_TEXT as text, agentPendingReminders, agentRemindersEnabled, applyAgentReminderList, applyReminderList, applyReminderSseEvent, buildQuietReminderNotice, clearReminderUnread, createReminderRequestBody,
  createReminderState, firedReminderMessage, forgetReminderRoom, pendingReminders, reminderDueLabel, reminderFailure, reminderFieldTime, reminderFieldValue, reminderIsOver, reminderNeedsOtherTime, reminderRoomForgotten, reminderUnread, reminderWaits,
  shouldAppendFiredMessage, shouldProposeReminder,
} from '../overlay/resources/EGDeskAgentReminderState.sys.mjs'
import { renderReminderChip, renderReminderListPanel, renderReminderProposalCard, renderReminderTimeForm } from '../overlay/resources/EGDeskAgentReminderView.sys.mjs'
import { openReminderBridge } from './egdesk-agent-reminders.support.mjs'
import { BROWSER_GLOBALS, codeOnly } from './egdesk-agent-view.support.mjs'

const NOW = Date.UTC(2026, 11, 26, 1, 0) // 2026-12-26 10:00 in Seoul
const HOUR = 3_600_000, DAY = 86_400_000, SEOUL = -540
const ON = { agentReminders: true, agentProjects: true }
const source = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8')

// ---- a document, as small as it can be

const escaped = words => words.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
class Element {
  #words = null
  constructor(tag, owner) { Object.assign(this, { tag, owner, kids: [], attributes: {}, style: {}, listeners: {} }) }
  set innerHTML(_) { assert.fail('words are put in as text') }
  set outerHTML(_) { assert.fail('words are put in as text') }
  insertAdjacentHTML() { assert.fail('words are put in as text') }
  set textContent(words) { assert.equal(typeof words, 'string'); this.kids = []; this.#words = words }
  get textContent() { return this.#words ?? this.kids.map(kid => kid.textContent).join('') }
  append(...kids) { for (const kid of kids) { assert.ok(kid instanceof Element, `${this.tag} was given ${String(kid)}`); assert.equal(this.#words, null, 'words and elements side by side'); this.kids.push(kid) } }
  setAttribute(name, value) { assert.equal(typeof value, 'string', name); assert.doesNotMatch(name, /^on/i, 'no code in an attribute'); this.attributes[name] = value }
  getAttribute(name) { return this.attributes[name] ?? null }
  addEventListener(type, run) { (this.listeners[type] ||= []).push(run) }
  focus() { this.owner.focused.push(this) }
  scrollIntoView() { assert.fail('nothing here moves the page') }
  get html() { return `<${this.tag}${Object.entries(this.attributes).map(([name, value]) => ` ${name}="${escaped(value)}"`).join('')}>${this.#words === null ? this.kids.map(kid => kid.html).join('') : escaped(this.#words)}</${this.tag}>` }
}
const paper = () => { const document = { made: 0, focused: [], createElement(tag) { document.made += 1; return new Element(tag, document) } }; return document }

const all = node => node ? [node, ...node.kids.flatMap(all)] : []
const byTestId = (root, id) => all(root).filter(node => node.getAttribute('data-testid') === id)
const buttons = root => all(root).filter(node => node.tag === 'button')
const action = (root, name) => buttons(root).find(node => node.getAttribute('data-action') === name) ?? null
const words = node => node.textContent
/** An event as the page hands it on; a disabled button gets no press. */
function send(node, type, more = {}) {
  const done = { prevented: false, stopped: false }
  if (type === 'click' && node.getAttribute('disabled') !== null) return done
  for (const run of node.listeners[type] ?? []) run({ type, isComposing: false, keyCode: 0, currentTarget: node, target: node, preventDefault() { done.prevented = true }, stopPropagation() { done.stopped = true }, ...more })
  return done
}
/** Everything to press is a button of its own, big enough for a finger, with a name that holds what stands on it. */
function assertPressable(root) {
  for (const button of buttons(root)) {
    const name = button.getAttribute('aria-label') ?? words(button)
    assert.equal(button.getAttribute('type'), 'button', name)
    assert.ok(name.includes(words(button)) && /[가-힣]/.test(name), name)
    assert.ok(parseInt(button.style.minWidth, 10) >= 24 && parseInt(button.style.minHeight, 10) >= 24, `${name}: smaller than 24px`)
    assert.ok(button.getAttribute('data-focus-key'), name)
  }
}

// ---- what the helper gives, made without it where only the shape counts

const room = (more = {}) => ({ id: 'thread-dm-1', type: 'dm', profileEnabled: true, agentProfileId: 'prof-jian', conversationId: null, messages: [], ...more })
const proposal = (more = {}) => ({ ...proposeReminder({ text: '30일에 계약서 확인 다시 말해 줘', now: NOW, tzOffsetMin: SEOUL }).proposal, ...more })
let made = 0
const reminder = (more = {}) => { const reminderId = more.reminderId ?? `rem-${String(++made).padStart(4, '0')}`; return { reminderId, agentId: 'prof-jian', projectId: null, clientThreadId: 'room-1', conversationId: null, dueAt: NOW + HOUR, tzOffsetMin: SEOUL, summary: '계약서 확인',
  sourceMessageId: null, status: 'pending', deliveryKey: `reminder:${reminderId}`, attempts: 0, nextTryAt: null, cancelReason: null, createdAt: NOW, updatedAt: NOW, firedAt: null, ...more } }
const created = given => ({ type: 'agent.reminder.created', reminder: given })
const cancelled = given => ({ type: 'agent.reminder.cancelled', reminder: { ...given, status: 'cancelled', cancelReason: 'user_cancelled' } })
const fired = (given, more = {}) => ({ type: 'agent.reminder.fired', reminder: { ...given, status: 'fired', firedAt: given.dueAt }, message: { clientThreadId: given.clientThreadId, localMessageId: given.deliveryKey, text: `약속하신 시간이 되었어요. ${given.summary}`, missed: false, ...more } })
const ids = rows => rows.map(row => row.reminderId)
const apply = (state, ...events) => events.reduce((now, event) => applyReminderSseEvent(now, event), state)

// ---- when to ask, and what is sent

test('묻는 때: 스위치가 켜져 있고, Agent와 일대일로 나누는 방에서 글을 보냈을 때만 약속인지 묻는다', () => {
  const ask = (more = {}) => shouldProposeReminder({ capabilities: ON, room: room(), text: '30일에 다시 말해 줘', ...more })
  assert.equal(ask(), true)
  assert.equal(ask({ room: { agentId: 'prof-jian', clientThreadId: 'room-1' } }), true)
  for (const capabilities of [undefined, null, {}, { agentReminders: false }, { agentReminders: 'on' }, { agentReminders: 1 }, { agentChatList: true }]) assert.equal(ask({ capabilities }), false, JSON.stringify(capabilities))
  for (const [why, other] of Object.entries({
    '보드 방': room({ type: 'group' }), '이름표가 있는 보드 방': { type: 'group', agentId: 'prof-jian', clientThreadId: 'room-1' }, '바로 묻기': room({ profileEnabled: false, agentProfileId: null }), '꺼 둔 프로필': room({ profileEnabled: false }),
    'Agent 아님': room({ agentProfileId: 'direct:' }), '저장소가 모르는 이름': room({ agentProfileId: 'agent:general' }), '방 이름 없음': room({ id: '' }), '방 없음': null,
  })) assert.equal(ask({ room: other }), false, why)
  for (const said of ['', '  \n ', null, undefined, 5, ['알려 줘'], 'ㄱ'.repeat(16_001)]) assert.equal(ask({ text: said }), false, String(said).slice(0, 20))
  assert.equal(shouldProposeReminder(), false)
  assert.deepEqual([agentRemindersEnabled({ capabilities: ON }), agentRemindersEnabled({ capabilities: {} }), agentRemindersEnabled(null)], [true, false, false])
})

test('보내는 것: 브리지가 받는 칸만 있고, 방과 후보에 다른 것이 있어도 따라가지 않는다', () => {
  const allowed = JSON.parse(/const CREATE = (\[.*\])/.exec(source('../helper/egdesk-agent-reminder-http.mjs'))[1].replaceAll("'", '"'))
  const full = createReminderRequestBody({ proposal: proposal(), room: room({ clientBindingId: 'thread-dm-1-binding-2', conversationId: 'conv-1', project: { projectId: 'p-1', title: '견적' }, title: '비밀 방', participants: ['나'] }), sourceMessageId: 'lm-1' })
  assert.deepEqual(full, { agentId: 'prof-jian', projectId: 'p-1', clientThreadId: 'thread-dm-1-binding-2', conversationId: 'conv-1', dueAt: Date.UTC(2026, 11, 30), tzOffsetMin: SEOUL, summary: '계약서 확인', sourceMessageId: 'lm-1' })
  assert.deepEqual(Object.keys(full).sort(), [...allowed].sort())
  assert.deepEqual(createReminderRequestBody({ proposal: proposal(), room: { agentId: 'prof-jian', clientThreadId: 'room-1', projectId: null } }), { agentId: 'prof-jian', clientThreadId: 'room-1', dueAt: Date.UTC(2026, 11, 30), tzOffsetMin: SEOUL, summary: '계약서 확인' }, '없는 것은 빈칸으로도 보내지 않는다')
  assert.equal(createReminderRequestBody({ proposal: proposal(), room: room(), tzOffsetMin: 0 }).tzOffsetMin, SEOUL, '카드에 적힌 때를 셈한 시계')
  assert.equal(createReminderRequestBody({ proposal: proposal({ tzOffsetMin: null }), room: room(), tzOffsetMin: 0 }).tzOffsetMin, 0)
  assert.equal(Object.hasOwn(createReminderRequestBody({ proposal: proposal({ tzOffsetMin: null }), room: room(), tzOffsetMin: 1.5 }), 'tzOffsetMin'), false)
  for (const sourceMessageId of ['', ' ', 'x'.repeat(257), 3, null]) assert.equal(Object.hasOwn(createReminderRequestBody({ proposal: proposal(), room: room(), sourceMessageId }), 'sourceMessageId'), false, String(sourceMessageId).slice(0, 9))
  const project = room({ project: { projectId: 'p-1' } })
  assert.equal(createReminderRequestBody({ proposal: proposal(), room: project, capabilities: ON }).projectId, 'p-1')
  assert.equal(Object.hasOwn(createReminderRequestBody({ proposal: proposal(), room: project, capabilities: { agentReminders: true } }), 'projectId'), false, '프로젝트가 꺼져 있으면 브리지는 방의 프로젝트를 모른다고 한다')
  for (const given of [undefined, {}, { proposal: null, room: room() }, { proposal: proposal(), room: room({ type: 'group' }) }, { proposal: proposal(), room: room({ profileEnabled: false }) }, { proposal: proposal({ dueAt: '내일' }), room: room() }, { proposal: proposal({ summary: ' ' }), room: room() }]) assert.equal(createReminderRequestBody(given), null)
})

// ---- the card

const card = (more = {}) => {
  const log = [], document = paper()
  const node = renderReminderProposalCard({ document }, { capabilities: ON, proposal: proposal(), agentLabel: '지안', onConfirm: () => log.push('confirm'), onDismiss: () => log.push('dismiss'), ...more })
  return { node, log, document }
}
const line = (node, part) => byTestId(node, `chat-agent-reminder-${part}`).map(words).join('|')

test('확인 카드: 아직 잡지 않았다고 묻고, 언제 무엇인지와 두 단추를 보이며, 그리는 것만으로는 아무것도 잡지 않는다', () => {
  const { node, log, document } = card()
  assert.deepEqual([line(node, 'ask'), line(node, 'detail')], ['아직 잡지는 않았어요. 그날로 잡을까요?', '12월 30일 오전 9:00 · 계약서 확인'])
  assert.deepEqual(buttons(node).map(button => [words(button), button.getAttribute('data-action'), button.getAttribute('disabled')]), [['그날로 잡기', 'confirm', null], ['안 잡기', 'dismiss', null]])
  assert.equal(node.getAttribute('data-state'), 'asking')
  assert.deepEqual([log, document.focused], [[], []], '방을 떠나거나 닫으면 아무 일도 없었던 것이고, 글 쓰던 자리도 그대로다')
  assert.equal(line(card({ proposal: proposal({ promptText: '그때로 할까요?' }) }).node, 'ask'), '그때로 할까요?')
  for (const promptText of [undefined, '', 5]) assert.equal(line(card({ proposal: proposal({ promptText }) }).node, 'ask'), text.prompt)
  assertPressable(node)
  assert.deepEqual(send(action(node, 'dismiss'), 'click'), { prevented: false, stopped: true })
  assert.deepEqual(log, ['dismiss'], '안 잡기는 닫기만 한다')
})

test('확인 카드: 두 번 눌러도 한 번만 잡고, 잡는 동안에는 어느 단추도 눌리지 않는다', () => {
  const { node, log } = card(), confirm = action(node, 'confirm')
  for (const run of [...confirm.listeners.click, ...confirm.listeners.click]) run({ stopPropagation() {} }) // both came before the card was drawn again
  send(confirm, 'click'); send(action(node, 'dismiss'), 'click')
  assert.deepEqual(log, ['confirm'])
  const busy = card({ busy: true })
  assert.deepEqual([busy.node.getAttribute('data-state'), busy.node.getAttribute('aria-busy'), ...buttons(busy.node).map(button => button.getAttribute('disabled'))], ['saving', 'true', '', ''])
  for (const button of buttons(busy.node)) for (const run of button.listeners.click) run({ stopPropagation() {} })
  assert.deepEqual(busy.log, [])
})

test('확인 카드: 잡히면 언제 누가 다시 말할지 한 줄로 알리고, 이름의 받침에 맞게 읽힌다', () => {
  const saved = more => card({ reminder: reminder({ dueAt: Date.UTC(2026, 11, 30) }), ...more }).node
  for (const [agentLabel, who] of [['지안', '지안이'], ['민서', '민서가'], ['견적 담당(서울)', '견적 담당(서울)이'], ['Agent', 'Agent가'], ['지안'.normalize('NFD'), '지안이'], ['', 'Agent가'], [undefined, 'Agent가']]) {
    assert.equal(line(saved({ agentLabel }), 'saved'), `12월 30일 오전 9:00에 ${who} 다시 말씀드릴게요.`)
  }
  const node = saved()
  assert.deepEqual([node.getAttribute('data-state'), action(node, 'confirm'), buttons(node).map(words)], ['saved', null, ['닫기']])
  assert.equal(line(saved({ proposal: null, now: NOW }), 'saved'), '12월 30일 오전 9:00에 지안이 다시 말씀드릴게요.', '후보가 없어도 잡힌 약속의 때로 말한다')
  assertPressable(node)
})

test('확인 카드: 잡지 못하면 쉬운 말로 알리고 다시 누를 수 있으며, 다시 눌러도 안 될 일에는 닫기만 둔다', () => {
  const failed = card({ error: Object.assign(new Error('Reminders cannot be kept just now'), { code: 'REMINDER_STORE_UNAVAILABLE', status: 503 }) })
  assert.deepEqual([failed.node.getAttribute('data-state'), line(failed.node, 'error'), line(failed.node, 'detail')], ['failed', '약속을 잡지 못했어요. 잠시 뒤 다시 눌러 주세요.', '12월 30일 오전 9:00 · 계약서 확인'])
  assert.deepEqual(buttons(failed.node).map(words), ['그날로 잡기', '안 잡기'])
  send(action(failed.node, 'confirm'), 'click')
  assert.deepEqual(failed.log, ['confirm'])
  assert.equal(card({ busy: true, error: new Error('x') }).node.getAttribute('data-state'), 'saving', '다시 잡는 동안에는 지난 실패를 말하지 않는다')
  const gone = card({ error: { code: 'REMINDER_DUE_IN_PAST' } })
  assert.deepEqual([line(gone.node, 'error'), buttons(gone.node).map(words)], [text.failed.REMINDER_DUE_IN_PAST, ['닫기']])
  for (const { node } of [failed, gone]) { assertPressable(node); assert.equal(byTestId(node, 'chat-agent-reminder-error')[0].getAttribute('role'), 'alert') }
})

test('실패를 말하는 글: 브리지가 내는 까닭마다 쉬운 한국어가 있고, 영어 원문은 보이지 않는다', () => {
  const refused = [...source('../helper/egdesk-agent-reminders.mjs').matchAll(/refuse\('([A-Z_]+)'/g), ...source('../helper/egdesk-workflow-store.mjs').matchAll(/fail\('((?:REMINDER|PRIVATE|INVALID_REMINDER)[A-Z_]*)'/g)].map(match => match[1])
  assert.ok(refused.length > 12)
  const cancelling = ['REMINDER_NOT_PENDING', 'REMINDER_NOT_FOUND'], anyTime = 'REMINDER_STORE_UNAVAILABLE'
  for (const code of new Set(refused)) {
    if (code === anyTime) continue
    assert.notEqual(cancelling.includes(code) ? reminderFailure({ code }, 'cancel').text : reminderFailure({ code }).text, cancelling.includes(code) ? text.cancelFailed.other : text.failed.other, code)
  }
  for (const failure of [reminderFailure(new TypeError('NetworkError when attempting to fetch resource.')), reminderFailure({ code: 'REMINDER_ERROR' }), reminderFailure({ code: 'constructor' }), reminderFailure(null)]) assert.deepEqual(failure, { text: text.failed.other, retry: true })
  assert.deepEqual(['REMINDER_LIMIT_REACHED', 'CONVERSATION_NOT_FOUND', 'REMINDER_AGENT_UNAVAILABLE', 'REMINDER_DUE_TOO_SOON', 'PRIVATE_WORKFLOW_DATA', 'REMINDER_AGENT_MISMATCH', 'PROJECT_WITHDRAWN'].map(code => reminderFailure({ code }).retry), [true, true, true, false, false, false, false])
  for (const said of [...Object.values(text.failed), ...Object.values(text.cancelFailed)]) assert.match(said.replaceAll('Agent', ''), /^[^A-Za-z_]+요\.$/, said)
})

test('다시 눌러도 안 될 때: 잡을지 묻는 줄이 없고, 때를 적은 글이 비어 와도 때를 말한다', () => {
  for (const code of ['REMINDER_DUE_IN_PAST', 'PROJECT_WITHDRAWN', 'PRIVATE_WORKFLOW_DATA']) assert.deepEqual([line(card({ error: { code } }).node, 'ask'), line(card({ error: { code } }).node, 'detail')], ['', '12월 30일 오전 9:00 · 계약서 확인'], code)
  assert.equal(line(card({ error: new Error('x') }).node, 'ask'), text.prompt, '다시 누를 수 있으면 다시 묻는다')
  for (const dueLabel of [undefined, null, '']) assert.equal(line(card({ proposal: proposal({ dueLabel }), now: NOW }).node, 'detail'), '12월 30일 오전 9:00 · 계약서 확인', String(dueLabel))
  assert.equal(line(card({ proposal: proposal({ dueLabel: '' }), reminder: reminder({ dueAt: Date.UTC(2026, 11, 30) }), now: NOW }).node, 'saved'), '12월 30일 오전 9:00에 지안이 다시 말씀드릴게요.')
  // Nothing is left to call off: the same press would only be refused again.
  assert.deepEqual(['REMINDER_NOT_PENDING', 'REMINDER_NOT_FOUND'].map(code => [reminderFailure({ code }, 'cancel').retry, reminderIsOver({ code })]), [[false, true], [false, true]])
  assert.deepEqual([reminderFailure(new Error('x'), 'cancel').retry, reminderIsOver(new Error('x')), reminderIsOver(null)], [true, false, false])
  // A clock further from UTC than any on earth is left out: the store would refuse the whole reminder for it.
  for (const [tzOffsetMin, sent] of [[840, 840], [-840, -840], [0, 0], [841, undefined], [-841, undefined], [1e9, undefined], [NaN, undefined]]) assert.equal(createReminderRequestBody({ proposal: proposal({ tzOffsetMin: null }), room: room(), tzOffsetMin }).tzOffsetMin, sent, String(tzOffsetMin))
  assert.equal(createReminderRequestBody({ proposal: proposal({ tzOffsetMin: 9000 }), room: room(), tzOffsetMin: SEOUL }).tzOffsetMin, SEOUL)
})

// ---- another time

const form = (more = {}) => {
  const log = [], node = renderReminderTimeForm({ document: paper() }, { capabilities: ON, value: '2026-12-30T09:00', min: '2026-12-26T10:00', onSubmit: value => log.push(value), onLeave: () => log.push('leave'), ...more })
  return { node, log, field: byTestId(node, 'chat-agent-reminder-field')[0] }
}
test('다른 때로: 날짜와 시각 한 칸에서 Enter나 단추로 한 번 보내고, Esc로 물러난다', () => {
  let { node, log, field } = form()
  const label = all(node).find(one => one.tag === 'label')
  assert.deepEqual([field.getAttribute('type'), field.value, field.getAttribute('min'), label.getAttribute('for') === field.getAttribute('id'), words(label)], ['datetime-local', '2026-12-30T09:00', '2026-12-26T10:00', true, text.when])
  assertPressable(node)
  field.value = '2026-12-31T14:30'
  for (const writing of [{ isComposing: true }, { keyCode: 229 }]) { send(field, 'keydown', { key: 'Enter', ...writing }); send(node, 'keydown', { key: 'Escape', ...writing }) }
  send(field, 'keydown', { key: 'a' })
  assert.deepEqual(log, [])
  assert.deepEqual(send(field, 'keydown', { key: 'Enter' }), { prevented: true, stopped: true })
  send(field, 'keydown', { key: 'Enter' }); send(action(node, 'submit'), 'click'); send(node, 'keydown', { key: 'Escape' })
  assert.deepEqual(log, ['2026-12-31T14:30'], '한 번 보냈으면 답이 올 때까지 다른 일은 없다');
  ({ node, log } = form())
  send(node, 'keydown', { key: 'Escape' }); send(action(node, 'leave'), 'click')
  assert.deepEqual(log, ['leave', 'leave']);
  ({ node, log, field } = form({ busy: true }))
  send(node, 'keydown', { key: 'Escape' })
  assert.deepEqual([field.getAttribute('disabled'), buttons(node).map(button => button.getAttribute('disabled')), log], ['', ['', ''], []])
  const wrong = form({ error: text.whenPassed }), error = byTestId(wrong.node, 'chat-agent-reminder-error')[0]
  assert.deepEqual([words(error), error.getAttribute('role'), wrong.field.getAttribute('aria-invalid'), wrong.field.getAttribute('aria-describedby') === error.getAttribute('id')], [text.whenPassed, 'alert', 'true', true])
  assert.notEqual(form({ name: 'a' }).field.getAttribute('id'), form({ name: 'b' }).field.getAttribute('id'))
  for (const capabilities of [undefined, {}, { agentReminders: false }]) assert.equal(form({ capabilities }).node, null)
})

test('다른 때로: 물을 때와 때가 문제인 거절에만 있고, 고르는 칸은 단추 자리에 선다', () => {
  const log = [], more = { onOther: () => log.push('other') }, names = node => buttons(node).map(words)
  assert.deepEqual(names(card(more).node), ['그날로 잡기', '다른 때로', '안 잡기'])
  assert.deepEqual(names(card().node), ['그날로 잡기', '안 잡기'], '물을 줄 모르는 화면에는 없다')
  for (const [code, there] of [['REMINDER_DUE_IN_PAST', true], ['REMINDER_DUE_TOO_SOON', true], ['REMINDER_DUE_TOO_FAR', true], ['PROJECT_WITHDRAWN', false], ['PRIVATE_WORKFLOW_DATA', false]]) assert.deepEqual([names(card({ ...more, error: { code } }).node), reminderNeedsOtherTime({ code })], [there ? ['다른 때로', '닫기'] : ['닫기'], there], code)
  assert.deepEqual([names(card({ ...more, reminder: reminder() }).node), names(card({ ...more, proposal: null, notice: { text: '지난 때' } }).node)], [['닫기'], ['닫기']])
  const pressed = card(more)
  send(action(pressed.node, 'other'), 'click'); send(action(pressed.node, 'confirm'), 'click')
  assert.deepEqual([log, pressed.log], [['other'], []])
  const asks = card({ ...more, form: form().node })
  assert.deepEqual([asks.node.getAttribute('data-state'), line(asks.node, 'ask'), line(asks.node, 'detail'), names(asks.node)], ['other', '', '12월 30일 오전 9:00 · 계약서 확인', ['이때로 잡기', '그대로 두기']])
})

test('고른 때: 이 컴퓨터의 시계로 읽고 쓰며, 비었거나 없는 날이거나 지난 때면 까닭을 말한다', () => {
  for (const at of [NOW, NOW + DAY, new Date(2027, 0, 1, 0, 0).getTime(), new Date(2028, 1, 29, 23, 59).getTime()]) assert.deepEqual(reminderFieldTime(reminderFieldValue(at), { now: at - 1 }), { dueAt: at, tzOffsetMin: new Date(at).getTimezoneOffset() })
  assert.equal(reminderFieldValue(new Date(2027, 0, 2, 3, 4).getTime()), '2027-01-02T03:04')
  for (const value of ['', null, undefined, '2026-12-30', '09:00', '2027-02-30T09:00', '2027-13-01T09:00']) assert.deepEqual(reminderFieldTime(value, { now: 0 }), { error: text.whenMissing }, String(value))
  assert.deepEqual([reminderFieldTime(reminderFieldValue(NOW), { now: NOW }), reminderFieldTime(reminderFieldValue(NOW), { now: NOW - 1 }).dueAt], [{ error: text.whenPassed }, NOW])
})

test('확인 카드: 잡지 않은 까닭이 오면 그 한 줄과 닫기만 있고, 아무것도 오지 않으면 카드도 없다', () => {
  for (const [code, said] of Object.entries(REMINDER_NOTICES)) {
    const { node, log } = card({ proposal: null, notice: { code, text: said } })
    assert.deepEqual([node.getAttribute('data-state'), line(node, 'notice'), buttons(node).map(words), action(node, 'confirm')], ['notice', said, ['닫기'], null], code)
    assertPressable(node); send(action(node, 'dismiss'), 'click')
    assert.deepEqual(log, ['dismiss'])
  }
  assert.equal(line(card({ proposal: null, notice: { code: 'NEW_ONE' } }).node, 'notice'), text.notKept)
  for (const nothing of [{ proposal: null }, { proposal: null, notice: null }, { proposal: undefined, notice: undefined }]) assert.equal(card(nothing).node, null)
})

// ---- the chip and the list

const chip = (reminders, more = {}) => renderReminderChip({ document: paper() }, { capabilities: ON, reminders, panelId: 'panel-1', ...more })
test('약속 칩: 기다리는 약속이 있을 때만 몇 건인지 보이고, 목록이 열렸는지와 어느 목록인지를 말한다', () => {
  for (const none of [[], null, undefined, [reminder({ status: 'fired' }), reminder({ status: 'cancelled' })]]) assert.equal(chip(none), null)
  let pressed = 0
  const node = chip([reminder(), reminder(), reminder({ status: 'missed_delivered' })], { onToggle: () => { pressed += 1 } })
  assert.deepEqual([words(node), node.getAttribute('aria-label'), node.getAttribute('aria-expanded'), node.getAttribute('aria-controls')], ['약속 2', '잡아 둔 약속 2개', 'false', 'panel-1'])
  assert.equal(chip([reminder()], { open: true }).getAttribute('aria-expanded'), 'true')
  assert.deepEqual([send(node, 'click').stopped, pressed], [true, 1])
  assertPressable(node)
  assert.equal(chip([reminder()], { panelId: undefined }).getAttribute('aria-controls'), panel([reminder()], { panelId: undefined }).node.getAttribute('id'), '따로 정하지 않아도 서로 맞는다')
})

function panel(reminders, more = {}) {
  const log = [], document = paper()
  return { log, document, node: renderReminderListPanel({ document }, { capabilities: ON, reminders, now: NOW, panelId: 'panel-1', onCancel: id => log.push(['cancel', id]), onClose: () => log.push('close'), ...more }) }
}
test('약속 목록: 이른 약속부터 언제 무엇인지와 취소가 있고, 취소는 한 번만 보낸다', () => {
  const later = reminder({ dueAt: Date.UTC(2027, 0, 5, 6), summary: '도면 보기' }), sooner = reminder({ dueAt: Date.UTC(2026, 11, 30) }), given = [later, reminder({ status: 'cancelled' }), sooner]
  const { node, log, document } = panel(given), rows = byTestId(node, 'chat-agent-reminder-row')
  assert.deepEqual(rows.map(row => [line(row, 'when'), line(row, 'summary'), row.getAttribute('data-reminder-id')]), [['12월 30일 오전 9:00', '계약서 확인', sooner.reminderId], ['2027년 1월 5일 오후 3:00', '도면 보기', later.reminderId]])
  assert.deepEqual(given.map(row => row.reminderId)[0], later.reminderId, '받은 목록의 차례는 건드리지 않는다')
  assert.deepEqual([node.getAttribute('id'), node.getAttribute('role'), node.getAttribute('aria-label'), node.getAttribute('tabindex'), document.focused], ['panel-1', 'dialog', '잡아 둔 약속', '-1', []])
  const [first, second] = rows.map(row => action(row, 'cancel'))
  assert.deepEqual([words(first), first.getAttribute('aria-label')], ['취소', '취소: 12월 30일 오전 9:00 계약서 확인'])
  for (const run of [...first.listeners.click, ...first.listeners.click]) run({ stopPropagation() {} })
  send(first, 'click'); send(second, 'click')
  assert.deepEqual(log, [['cancel', sooner.reminderId], ['cancel', later.reminderId]])
  assertPressable(node)

  for (const cancelling of [[sooner.reminderId], new Set([sooner.reminderId])]) {
    const busy = panel(given, { cancelling }), [held, free] = byTestId(busy.node, 'chat-agent-reminder-row')
    assert.deepEqual([action(held, 'cancel').getAttribute('disabled'), held.getAttribute('aria-busy'), action(free, 'cancel').getAttribute('disabled')], ['', 'true', null])
    for (const run of action(held, 'cancel').listeners.click) run({ stopPropagation() {} })
    assert.deepEqual(busy.log, [])
  }
  assert.equal(line(panel(given, { error: { code: 'REMINDER_NOT_PENDING' } }).node, 'error'), text.cancelFailed.REMINDER_NOT_PENDING)
  assert.equal(line(panel(given, { error: new Error('offline') }).node, 'error'), '취소하지 못했어요. 잠시 뒤 다시 눌러 주세요.')
})

test('약속 목록: Esc와 닫기로 닫고, 글자를 만드는 중의 Esc는 두며, 비면 비었다고 말한다', () => {
  const { node, log } = panel([])
  assert.deepEqual([line(node, 'empty'), byTestId(node, 'chat-agent-reminder-row').length, buttons(node).map(words)], ['잡아 둔 약속이 없어요.', 0, ['닫기']])
  assert.deepEqual(send(node, 'keydown', { key: 'Escape', isComposing: true }), { prevented: false, stopped: false })
  assert.deepEqual(send(node, 'keydown', { key: 'Escape', keyCode: 229 }), { prevented: false, stopped: false })
  assert.deepEqual(send(node, 'keydown', { key: 'Enter' }), { prevented: false, stopped: false })
  assert.deepEqual(log, [])
  assert.deepEqual(send(node, 'keydown', { key: 'Escape' }), { prevented: true, stopped: true })
  send(action(node, 'close'), 'click')
  assert.deepEqual(log, ['close', 'close'])
  for (const type of ['click', 'pointerdown']) assert.equal(send(node, type).stopped, true, '안을 누른 것은 바깥을 누른 것이 아니다')
  assertPressable(node)
})

test('약속 목록: 시간 변경과 그 대화로는 그럴 수 있는 화면에만 있고, 때를 고르는 동안 그 줄에는 고르는 칸만 있다', () => {
  const log = [], here = reminder(), there = reminder({ clientThreadId: 'room-2', dueAt: NOW + DAY, summary: '도면 보기' })
  const more = { onChange: id => log.push(['change', id]), onOpen: id => log.push(['open', id]), place: row => (row.clientThreadId === 'room-2' ? '하늘테크 제어반' : null) }
  const { node } = panel([there, here], more), [first, second] = byTestId(node, 'chat-agent-reminder-row')
  assert.deepEqual([buttons(first).map(words), buttons(second).map(words), line(first, 'place'), line(second, 'place')], [['시간 변경', '취소'], ['그 대화로', '시간 변경', '취소'], '', '하늘테크 제어반'])
  assertPressable(node)
  send(action(second, 'change'), 'click'); send(action(second, 'open'), 'click')
  assert.deepEqual(log, [['change', there.reminderId], ['open', there.reminderId]])
  const moving = panel([there, here], { ...more, edit: { reminderId: there.reminderId, form: form({ submitText: text.moveTo }).node }, told: text.bothStand }).node, rows = byTestId(moving, 'chat-agent-reminder-row')
  assert.deepEqual([buttons(rows[0]).map(words), buttons(rows[1]).map(words), line(moving, 'told')], [['시간 변경', '취소'], ['이때로 바꾸기', '그대로 두기'], text.bothStand])
  const going = byTestId(panel([here], { ...more, cancelling: [here.reminderId] }).node, 'chat-agent-reminder-row')[0]
  assert.deepEqual(buttons(going).map(button => button.getAttribute('disabled')), ['', ''], '취소하는 약속의 때는 바꾸지 않는다')
})

test('꺼져 있을 때: 무엇을 주어도 요소 하나 만들지 않는다', () => {
  for (const capabilities of [undefined, null, {}, { agentReminders: false }, { agentReminders: 'on' }]) {
    const document = paper(), given = { capabilities, proposal: proposal(), notice: { code: 'TIME_PASSED', text: '지난 때' }, reminder: reminder(), reminders: [reminder()], error: new Error('x') }
    for (const render of [renderReminderProposalCard, renderReminderChip, renderReminderListPanel]) assert.equal(render({ document }, given), null, render.name)
    assert.equal(document.made, 0)
  }
})

test('때를 적는 글: 약속 목록의 때는 카드에 보였던 때와 글자까지 같다', () => {
  for (const tzOffsetMin of [SEOUL, 0, 300, null]) for (const now of [NOW, Date.UTC(2026, 11, 31, 20), Date.UTC(2027, 5, 1)]) for (const asked of ['내일 오전 9시', '모레 오후 3시 5분', '2시간 뒤', '30일 정오', '3일 뒤 새벽 1시', '1월 5일 오후 12시 30분']) {
    const { proposal: read } = proposeReminder({ text: `${asked}에 다시 말해 줘`, now, tzOffsetMin })
    if (read) assert.equal(reminderDueLabel(read.dueAt, { tzOffsetMin: tzOffsetMin === null ? null : read.tzOffsetMin, now }), read.dueLabel, `${asked} ${tzOffsetMin}`)
  }
  assert.equal(reminderDueLabel(Date.UTC(2026, 11, 29, 15), { tzOffsetMin: SEOUL, now: NOW }), '12월 30일 오전 12:00')
})

// ---- what the bridge tells

const frozen = state => { Object.freeze(state); for (const rows of state.pending.values()) Object.freeze(rows); Object.freeze(state.ended); Object.freeze(state.forgotten); return state }
test('알림: 잡힌 약속은 그 방의 목록에 이른 차례로 들고, 취소되거나 말한 약속은 빠지며, 앞의 상태는 바뀌지 않는다', () => {
  const empty = frozen(createReminderState()), a = reminder({ dueAt: NOW + 2 * HOUR }), b = reminder({ dueAt: NOW + HOUR }), c = reminder({ clientThreadId: 'room-2' })
  const three = frozen(apply(empty, created(a), created(b), created(c)))
  assert.deepEqual([ids(pendingReminders(three, 'room-1')), ids(pendingReminders(three, 'room-2')), pendingReminders(three, 'room-3')], [[b.reminderId, a.reminderId], [c.reminderId], []])
  assert.deepEqual([pendingReminders(empty, 'room-1'), empty.pending.size], [[], 0])
  const two = frozen(apply(three, cancelled({ ...a, summary: '', sourceMessageId: null }))) // of a forgotten talk the words are gone
  assert.deepEqual([ids(pendingReminders(two, 'room-1')), ids(pendingReminders(three, 'room-1')).length], [[b.reminderId], 2])
  assert.equal(pendingReminders(two, 'room-2'), pendingReminders(three, 'room-2'), '다른 방의 목록은 그대로다')
  const one = apply(two, fired(b))
  assert.deepEqual([pendingReminders(one, 'room-1'), one.pending.has('room-1')], [[], false])
})

test('알림: 같은 알림이 두 번 오거나 늦게 와도 되살아나거나 두 번 세지 않는다', () => {
  const a = reminder(), kept = apply(createReminderState(), created(a))
  assert.equal(apply(kept, created({ ...a })), kept, '누른 답과 알림이 같은 약속을 말한다')
  for (const end of [cancelled(a), fired(a), { ...fired(a, { missed: true }), reminder: { ...a, status: 'missed_delivered' } }]) {
    const over = apply(kept, end)
    assert.deepEqual([pendingReminders(over, 'room-1'), apply(over, created(a)), apply(over, end)], [[], over, over])
  }
  assert.equal(reminderUnread(apply(kept, fired(a), fired(a)), 'room-1'), 1)
  assert.equal(reminderUnread(apply(createReminderState(), fired(a)), 'room-1'), 1, '목록을 아직 읽지 못했어도 말한 것은 말한 것이다')
  for (const other of [null, {}, { type: 'chat.event', reminder: a }, { type: 'agent.reminder.moved', reminder: a }, { type: 'agent.reminder.created' }, { type: 'agent.reminder.created', reminder: { ...a, reminderId: null } }, { type: 'agent.reminder.created', reminder: { ...a, clientThreadId: '' } }, created({ ...reminder(), status: 'fired' })]) assert.equal(applyReminderSseEvent(kept, other), kept, JSON.stringify(other))
  let long = createReminderState()
  for (let i = 0; i < 1200; i += 1) long = apply(long, cancelled(reminder({ reminderId: `rem-long-${i}` })))
  assert.ok(long.ended.length <= 500)
})

test('알림: 다른 방에서 한 말만 그 방에 한 건씩 쌓이고, 열어 보면 없어진다', () => {
  const isOpen = id => id === 'room-1', hear = (state, event) => applyReminderSseEvent(state, event, { isOpen })
  const heard = [reminder(), reminder({ clientThreadId: 'room-2' }), reminder({ clientThreadId: 'room-2' }), reminder({ clientThreadId: '__proto__' })].map(given => fired(given)).reduce(hear, createReminderState())
  assert.deepEqual(['room-1', 'room-2', '__proto__', 'constructor'].map(id => reminderUnread(heard, id)), [0, 2, 1, 0])
  const seen = clearReminderUnread(heard, 'room-2')
  assert.deepEqual([reminderUnread(seen, 'room-2'), reminderUnread(heard, 'room-2'), clearReminderUnread(seen, 'room-2')], [0, 2, seen])
})

test('목록을 읽을 때: 읽는 사이 온 알림이 이기고, 연결이 끊긴 사이 없어진 약속은 빠진다', () => {
  const a = reminder({ dueAt: NOW + HOUR }), b = reminder({ dueAt: NOW + 2 * HOUR }), c = reminder({ dueAt: NOW + 3 * HOUR }), other = reminder({ clientThreadId: 'room-2' })
  const list = (state, reminders, asked) => applyReminderList(state, { clientThreadId: 'room-1', reminders, asked })
  assert.deepEqual(ids(pendingReminders(list(createReminderState(), [b, a, other, reminder({ status: 'fired' })]), 'room-1')), [a.reminderId, b.reminderId])
  const asked = apply(createReminderState(), created(a), created(b), created(other)), meanwhile = apply(asked, cancelled(a), created(c))
  const read = list(meanwhile, [a], asked) // the answer was written before the two events, and b had gone while nobody listened
  assert.deepEqual([ids(pendingReminders(read, 'room-1')), ids(pendingReminders(read, 'room-2'))], [[c.reminderId], [other.reminderId]])
  assert.deepEqual(ids(pendingReminders(list(meanwhile, [c, a], asked), 'room-1')), [c.reminderId], '둘 다 아는 약속은 하나다')
  for (const nothing of [undefined, null, {}]) assert.equal(applyReminderList(asked, { clientThreadId: 'room-1', reminders: nothing }), asked, '읽지 못한 것은 비었다는 뜻이 아니다')
})

test('Agent의 약속: 어느 방에서 부탁했든 이른 차례로 모으고, 한 번에 읽은 목록도 방마다 읽은 것과 같다', () => {
  const [a, b, other] = [reminder({ clientThreadId: 'room-1', dueAt: NOW + DAY }), reminder({ clientThreadId: 'room-2' }), reminder({ agentId: 'prof-seoyeon', clientThreadId: 'room-3' })]
  const asked = apply(createReminderState(), created(a), created(b), created(other))
  assert.deepEqual([ids(agentPendingReminders(asked, 'prof-jian')), ids(agentPendingReminders(asked, 'prof-seoyeon')), agentPendingReminders(asked, 'prof-none'), agentPendingReminders(null, 'prof-jian')], [ids([b, a]), ids([other]), [], []])
  // While it is read one more is kept and one is called off; the one in room-1 ended while nobody listened.
  const since = reminder({ clientThreadId: 'room-4' }), told = reminder({ clientThreadId: 'room-5' }), now = apply(asked, created(since), cancelled(b))
  const read = applyAgentReminderList(now, { agentId: 'prof-jian', reminders: [b, told, { ...other }, null], asked })
  assert.deepEqual([ids(agentPendingReminders(read, 'prof-jian')).toSorted(), ids(agentPendingReminders(read, 'prof-seoyeon'))], [ids([since, told]).toSorted(), ids([other])], '다른 Agent의 것은 이 답으로 바뀌지 않는다')
  assert.deepEqual([applyAgentReminderList(now, { agentId: 'prof-jian', reminders: null, asked }), ids(agentPendingReminders(now, 'prof-jian'))], [now, ids([since, a])], '읽지 못했으면 그대로다')
})

test('지운 방: 기다리던 것과 안 읽은 것이 함께 없어지고, 다른 방은 그대로다', () => {
  const [a, b, c] = [reminder(), reminder({ clientThreadId: 'room-2' }), reminder()], state = apply(createReminderState(), created(a), created(b), created(c), fired(c)), left = forgetReminderRoom(state, 'room-1')
  assert.deepEqual([reminderUnread(state, 'room-1'), pendingReminders(left, 'room-1'), reminderUnread(left, 'room-1'), ids(pendingReminders(left, 'room-2')), ids(pendingReminders(state, 'room-1'))], [1, [], 0, [b.reminderId], [a.reminderId]])
  assert.equal(forgetReminderRoom(left, 'room-1'), left)
  assert.deepEqual([a, b, c, null].map(row => reminderWaits(state, row)), [true, true, false, false])
  assert.deepEqual([reminderWaits(left, a), reminderWaits(left, b), reminderRoomForgotten(left, 'room-1'), reminderRoomForgotten(left, 'room-2'), reminderRoomForgotten(state, 'room-1')], [false, true, true, false, false])
  // What was on its way when the room was deleted brings nothing of it back: an answer, an event, or a list read before the bridge forgot it.
  const late = reminder()
  for (const event of [created(late), fired(late), cancelled(a)]) assert.equal(apply(left, event), left)
  assert.equal(applyReminderList(left, { clientThreadId: 'room-1', reminders: [a, late] }), left)
  assert.deepEqual(ids(agentPendingReminders(applyAgentReminderList(left, { agentId: 'prof-jian', reminders: [a, b, late] }), 'prof-jian')), [b.reminderId])
  let long = left
  for (let i = 0; i < 600; i += 1) long = forgetReminderRoom(long, `gone-${i}`)
  assert.ok(long.forgotten.length <= 500)
})

test('말한 약속: 열린 방의 말에만, 아직 없을 때만 한 번 넣는다', () => {
  const given = reminder(), event = fired(given), can = (messages, clientThreadId = 'room-1', what = event) => shouldAppendFiredMessage({ event: what, clientThreadId, messages })
  assert.equal(can([]), true)
  assert.equal(can([{ id: 'm-1', role: 'user', content: '안녕' }, { localMessageId: 'reminder:rem-other', reminderId: 'rem-other' }, null, {}]), true)
  for (const same of [{ localMessageId: given.deliveryKey }, { messageId: given.deliveryKey }, { id: given.deliveryKey }, { deliveryKey: given.deliveryKey }, { reminderId: given.reminderId }, firedReminderMessage(event)]) assert.equal(can([same]), false, JSON.stringify(same))
  assert.equal(can([], 'room-2'), false)
  assert.equal(can([], null), false)
  for (const other of [null, created(given), cancelled(given), { ...event, message: null }, fired(given, { localMessageId: '' }), fired(given, { clientThreadId: null }), fired(given, { text: 5 })]) assert.deepEqual([can([], 'room-1', other), firedReminderMessage(other)], [false, null])
})

test('조용한 안내: 다른 방의 약속만 한 줄로, 받침에 맞게 알리고, 보고 있는 방이면 아무 말도 하지 않는다', () => {
  const given = reminder(), quiet = (more = {}) => buildQuietReminderNotice({ event: fired(given), agentLabel: '지안', isOpen: () => false, ...more })
  assert.deepEqual(quiet(), { text: '지안이 약속하신 이야기를 남겼어요.', clientThreadId: 'room-1', agentId: 'prof-jian', reminderId: given.reminderId })
  assert.deepEqual([quiet({ agentLabel: '민서' }).text, quiet({ agentLabel: ' ' }).text], ['민서가 약속하신 이야기를 남겼어요.', 'Agent가 약속하신 이야기를 남겼어요.'])
  assert.equal(quiet({ isOpen: id => id === 'room-1' }), null)
  for (const event of [null, created(given), cancelled(given)]) assert.equal(quiet({ event }), null)
})

// ---- safety

test('글자는 글자로만: 어디에 태그를 넣어도 요소가 되지 않고 그대로 보인다', () => {
  const evil = '<script>alert(1)</script><img src=x onerror="alert(2)">', bad = reminder({ summary: evil }), document = paper()
  const drawn = [
    renderReminderProposalCard({ document }, { capabilities: ON, proposal: proposal({ summary: evil, dueLabel: evil, promptText: evil }), error: new Error(evil) }),
    renderReminderProposalCard({ document }, { capabilities: ON, proposal: proposal({ dueLabel: evil }), reminder: bad, agentLabel: '<b>지안</b>' }),
    renderReminderProposalCard({ document }, { capabilities: ON, proposal: null, notice: { code: evil, text: evil } }),
    renderReminderChip({ document }, { capabilities: ON, reminders: [bad], panelId: evil }), renderReminderListPanel({ document }, { capabilities: ON, reminders: [bad], now: NOW, error: { code: evil } }),
  ]
  for (const node of drawn) {
    assert.deepEqual(all(node).map(({ tag }) => tag).filter(tag => !['div', 'p', 'ul', 'li', 'span', 'button'].includes(tag)), [])
    assert.doesNotMatch(node.html, /<(?:script|img|b)\b/)
  }
  assert.equal(line(drawn[0], 'ask'), evil)
  assert.equal(line(drawn[0], 'detail'), `${evil} · ${evil}`)
  assert.ok(line(drawn[1], 'saved').includes('<b>지안</b>'))
  assert.deepEqual([line(drawn[2], 'notice'), line(drawn[4], 'summary')], [evil, evil])
  assert.ok(drawn[4].html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
})

test('두 모듈은 브라우저 전역도, 글을 태그로 넣는 길도 쓰지 않고, 모든 class는 이 걸음의 것이다', () => {
  for (const file of ['EGDeskAgentReminderState.sys.mjs', 'EGDeskAgentReminderView.sys.mjs']) {
    const written = source(`../overlay/resources/${file}`), code = codeOnly(written)
    assert.doesNotMatch(code.replace(/\{ document \}|\bdocument\.createElement|\(document,/g, ''), BROWSER_GLOBALS, file)
    assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|document\.write|\beval\b/, file)
    assert.doesNotMatch(code, /\.focus\(|scrollTo|scrollIntoView/, `${file}: nothing takes the place where the person writes`)
    assert.doesNotMatch(written, /[\u2013\u2014]|\/Users\/|[\w.]+@[\w-]+\.\w+/, file)
  }
  for (const root of [card().node, card({ busy: true }).node, card({ error: new Error('x') }).node, card({ reminder: reminder() }).node, card({ proposal: null, notice: { text: '지난 때' } }).node, chip([reminder()]), panel([reminder()], { error: {} }).node, panel([]).node]) {
    for (const node of all(root)) for (const name of (node.getAttribute('class') ?? '').split(' ').filter(Boolean)) assert.match(name, /^egd-codex-reminder(?:-|$)/)
  }
})

// ---- with the real helper: its routes, its store, its timer and its events

const bridge = t => openReminderBridge(t, { now: NOW })

test('실제 브리지와: 읽고, 눌러서 잡고, 칩과 목록에서 보고, 취소하고, 때가 되면 한 번만 넣는다', async t => {
  const b = await bridge(t), clientThreadId = b.rig.plainRoom('room-1'), open = room({ id: clientThreadId, agentProfileId: b.rig.jian }), saying = '30일에 계약서 확인 다시 말해 줘'
  let state = createReminderState(), at = 0
  const listen = () => { for (; at < b.heard.length; at += 1) state = applyReminderSseEvent(state, b.heard[at], { isOpen: id => id === clientThreadId }) }

  assert.equal(shouldProposeReminder({ capabilities: ON, room: open, text: saying }), true)
  const answer = await b.ask('POST', '/chat/reminders/propose', { text: saying, now: NOW, tzOffsetMin: SEOUL })
  const pressed = []
  const asked = card({ ...answer, onConfirm: () => pressed.push(createReminderRequestBody({ proposal: answer.proposal, room: open, sourceMessageId: 'lm-1', tzOffsetMin: SEOUL, capabilities: ON })) })
  assert.equal(line(asked.node, 'detail'), '12월 30일 오전 9:00 · 계약서 확인')
  assert.deepEqual([b.calls, (await b.ask('GET', '/chat/reminders')).reminders, b.heard], [['POST /chat/reminders/propose', 'GET /chat/reminders'], [], []], '카드를 그린 것만으로는 잡히지 않는다')

  send(action(asked.node, 'confirm'), 'click'); send(action(asked.node, 'confirm'), 'click')
  assert.equal(pressed.length, 1)
  const kept = (await b.ask('POST', '/chat/reminders', pressed[0])).reminder
  assert.equal(line(card({ ...answer, reminder: kept }).node, 'saved'), '12월 30일 오전 9:00에 지안이 다시 말씀드릴게요.')
  state = applyReminderSseEvent(state, { type: 'agent.reminder.created', reminder: kept }); const answered = state; listen()
  assert.equal(state, answered, '누른 답과 알림이 같은 약속이다')
  assert.deepEqual(pendingReminders(state, clientThreadId), [kept])

  const second = (await b.ask('POST', '/chat/reminders', { ...pressed[0], dueAt: NOW + HOUR, summary: '도면 보기' })).reminder; listen()
  const reminders = pendingReminders(state, clientThreadId)
  assert.equal(words(chip(reminders)), '약속 2')
  const listed = panel(reminders)
  assert.deepEqual(byTestId(listed.node, 'chat-agent-reminder-summary').map(words), ['도면 보기', '계약서 확인'])
  assert.deepEqual((await b.ask('GET', `/chat/reminders?agentId=${b.rig.jian}&clientThreadId=${clientThreadId}&status=pending`)).reminders, reminders, '알림으로 모은 것과 브리지의 목록이 같다')
  send(action(listed.node, 'cancel'), 'click')
  assert.deepEqual(listed.log, [['cancel', second.reminderId]])
  await b.ask('POST', `/chat/reminders/${second.reminderId}/cancel`, {}); listen()
  assert.deepEqual(ids(pendingReminders(state, clientThreadId)), [kept.reminderId])
  await assert.rejects(b.ask('POST', `/chat/reminders/${second.reminderId}/cancel`, {}), error => reminderFailure(error, 'cancel').text === text.cancelFailed.REMINDER_NOT_PENDING)

  await b.until(kept.dueAt); listen()
  const event = b.heard.at(-1)
  assert.deepEqual([event.type, pendingReminders(state, clientThreadId), chip(pendingReminders(state, clientThreadId)), reminderUnread(state, clientThreadId)], ['agent.reminder.fired', [], null, 0])
  assert.equal(shouldAppendFiredMessage({ event, clientThreadId, messages: open.messages }), true)
  const live = { ...open, messages: [{ ...firedReminderMessage(event), liveRevision: 1 }] }
  assert.equal(shouldAppendFiredMessage({ event, clientThreadId, messages: live.messages }), false)
  // The talk is read again from the store: the words stand there once, and as they were put in.
  const page = normalizeLocalHistoryPage(b.rig.chat.getLocalHistory({ clientThreadId }), clientThreadId), read = hydrateLocalChatThread(live, page)
  assert.deepEqual(read.messages.map(message => message.content), ['약속하신 시간이 되었어요. 계약서 확인'])
  for (const [name, value] of Object.entries(firedReminderMessage(event))) if (name !== 'createdAt') assert.deepEqual(page.messages[0][name], value, name)
  assert.equal(shouldAppendFiredMessage({ event, clientThreadId, messages: page.messages }), false, '먼저 읽은 대화에도 두 번 넣지 않는다')
  assert.deepEqual(b.rig.calls, [], 'AI는 부르지 않는다')
})

test('실제 브리지와: 지난 때와 모호한 말은 까닭만 보이고, 보드 방과 다른 Agent의 방은 거절되며, 다른 방의 약속은 조용히 알린다', async t => {
  const b = await bridge(t), said = async text => b.ask('POST', '/chat/reminders/propose', { text, now: NOW, tzOffsetMin: SEOUL })
  for (const [words, code] of [['오늘 오전 9시에 다시 말해 줘', 'TIME_PASSED'], ['나중에 알려 줘', 'TIME_UNCLEAR'], ['매일 9시에 알려 줘', 'REPEATING'], ['내일 오전 9시에 비밀번호: 1q2w3e4r 다시 말해 줘', 'PRIVATE']]) {
    const answer = await said(words), { node } = card(answer)
    assert.deepEqual([answer.notice.code, line(node, 'notice'), buttons(node).map(button => button.getAttribute('data-action'))], [code, REMINDER_NOTICES[code], ['dismiss']], words)
  }
  assert.equal(card(await said('30일이 마감이에요')).node, null)

  const { proposal: read } = await said('내일 오전 9시에 알려 줘'), project = await b.rig.projectRoom('panel', '하늘테크 제어반')
  const wrong = room({ id: b.rig.plainRoom('room-seoyeon', { agentId: b.rig.seoyeon }), agentProfileId: b.rig.jian })
  await assert.rejects(b.ask('POST', '/chat/reminders', createReminderRequestBody({ proposal: read, room: wrong })), error => error.code === 'REMINDER_AGENT_MISMATCH' && reminderFailure(error).retry === false)
  b.rig.boardRoom('room-board')
  assert.equal(createReminderRequestBody({ proposal: read, room: room({ id: 'room-board', type: 'group', agentProfileId: b.rig.jian }) }), null)
  await assert.rejects(b.ask('POST', '/chat/reminders', { agentId: b.rig.jian, clientThreadId: 'room-board', dueAt: read.dueAt, summary: '견적' }), { code: 'REMINDER_ROOM_UNSUPPORTED' })
  await assert.rejects(b.ask('POST', '/chat/reminders', createReminderRequestBody({ proposal: read, room: room({ agentProfileId: b.rig.jian }) })), error => error.code === 'CONVERSATION_NOT_FOUND' && reminderFailure(error).retry)

  const kept = (await b.ask('POST', '/chat/reminders', createReminderRequestBody({ proposal: read, room: room({ id: project.room, agentProfileId: b.rig.jian, project: { projectId: project.projectId } }), capabilities: ON }))).reminder
  assert.equal(kept.projectId, project.projectId)
  await b.until(kept.dueAt + DAY)
  const isOpen = id => id === 'room-1', state = b.heard.reduce((now, event) => applyReminderSseEvent(now, event, { isOpen }), createReminderState()), event = b.heard.at(-1)
  assert.deepEqual([reminderUnread(state, project.room), shouldAppendFiredMessage({ event, clientThreadId: 'room-1', messages: [] })], [1, false])
  assert.deepEqual(buildQuietReminderNotice({ event, agentLabel: '지안', isOpen }), { text: '지안이 약속하신 이야기를 남겼어요.', clientThreadId: project.room, agentId: b.rig.jian, reminderId: kept.reminderId })
})
