// What a person put on a message, words and pictures, stays theirs: put back, moved to another room, put on again while a message is on its way.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs'

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const part = (from, to) => { const start = surface.indexOf(from), end = surface.indexOf(to, start); assert.ok(start >= 0 && end > start, from); return surface.slice(start, end) }
const picture = (name, more = {}) => ({ pictureId: `pic-${name}`, name, mediaType: 'image/png', width: 6, height: 4, byteSize: 90, ...more })

test('다시 보내기: 그림이 돌아오며 입력칸이 새로 그려져도 적었던 글이 새 입력칸에 있다', () => {
  for (const draft of ['', '쓰던 글']) {
    const thread = { id: 'room', inputSources: [] }, drafts = { room: draft }
    let input = null
    const draw = () => { if (input) input.isConnected = false
      input = { isConnected: true, dataset: { threadId: 'room' }, value: drafts.room, caret: null, focused: false, focus() { this.focused = true }, setSelectionRange(...at) { this.caret = at },
        dispatchEvent() { if (this.isConnected) drafts.room = this.value } } }
    draw()
    const body = { querySelector: () => input }
    const state = { codexBridge: { setDraft: (value, id) => { drafts[id] = value }, updateChatRoom: (_id, update) => { Object.assign(thread, update(thread)); draw() } } }
    const restore = new Function('state', 'ChatHistoryView', 'ChatState', 'InputContext', 'Event', `${part('  function restoreCodexMessageToComposer(', '  function codexResultChipKind(')}
      ${part('  function returnSentPictures(', '  function buildPictureChip(')}\nreturn restoreCodexMessageToComposer`)(state, ChatHistoryView, ChatState, InputContext, class { constructor(type) { this.type = type } })
    const message = { content: '이 표를 읽어 줘', pictures: [picture('a.png')] }, whole = [draft, '이 표를 읽어 줘'].filter(Boolean).join('\n\n')
    for (let press = 0; press < 2; press++) {
      assert.equal(restore(body, message), true)
      assert.deepEqual([input.value, drafts.room, thread.inputSources.map(source => source.label)], [whole, whole, ['a.png']], `press ${press}`)
      assert.deepEqual([input.focused, input.caret], [true, [whole.length, whole.length]])
    }
  }
})

test('Agent 초대와 새 대화로 이어가기: 붙인 그림은 그 카드가 지금 무엇을 보이든 그대로 간다', () => {
  const thread = more => ({ id: 'a', type: 'dm', messages: [], inputSources: [], ...more }), shown = { card: { kind: 'file', id: 'now', label: '회의록.md', sourceRef: { viewId: 'card' } } }
  const bridge = new Function('document', 'chatInputSourceForView', 'chatRoomProjectState', `return { ${part('      cardsForNewThread(thread) {', '      canAskOthersIn(threadId)')} }`)(
    { getElementById: id => (shown[id] ? { id } : null) }, card => shown[card.id], () => null)
  const fromCard = ChatState.pictureInput(picture('현장.png'), { id: 'p1', viewId: 'card' }), pasted = ChatState.pictureInput(picture('붙여 넣은 그림'), { id: 'p2' })
  const file = { id: 'f1', kind: 'file', label: '견적.md', sourceRef: { viewId: 'card' } }
  assert.deepEqual(bridge.cardsForNewThread(thread({ inputSources: [fromCard, pasted, file] })), [fromCard, pasted, shown.card], 'the text file is read again from its card, as before')
  assert.deepEqual(bridge.cardsForNewThread(thread({ inputSources: [pasted] })), [pasted], 'a pasted picture does not take the invite button away')
  assert.equal(bridge.cardsForNewThread(thread({ inputSources: [pasted, { ...file, sourceRef: { viewId: 'closed' } }] })), null)
  assert.equal(bridge.cardsForNewThread(thread({ inputSources: [{ id: 'x', kind: 'file', sourceRef: { path: '/x' } }] })), null, 'a picked file stays with the room it was chosen in')
})

function composer({ inputSources = [], engine = 'codex', ...codex } = {}) {
  const thread = { id: 'room', inputSources, messages: [] }
  const state = { codex: { chatCapabilities: ['pictures'], ...codex }, codexBridge: { updateChatRoom: (_id, update) => { Object.assign(thread, update(thread)); state.seen?.(thread) } } }
  let n = 0
  const attach = new Function('state', 'ChromeUtils', 'document', 'InputContext', 'ChatState', 'ErrorText', 'chatBindingNonce', 'chatSendEngineId', 'getCodexThreadDraft', 'getCodexThreadById', 'chatInputsSentBy', 'window',
    `let detachedChatInputs = null; ${part('  // ---- pictures on a message ----', '  // Files picked in the native picker')}\nreturn attachChatPictures`)(
    state, { importESModule: () => ({ CHAT_PICTURE_LIMIT: 5, createEGDeskChatPictures: () => ({ prepare: async item => ({ row: picture(item.name), note: '' }) }) }) }, {}, InputContext, ChatState, {}, () => ++n, () => engine, () => '', () => thread, () => '', { setTimeout })
  return { thread, state, attach: (...items) => attach('room', items.map(item => (typeof item === 'string' ? { name: item } : item))), names: () => thread.inputSources.map(source => source.label) }
}
const later = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))

test('Enter 바로 뒤에 붙인 그림은 방금 보낸 말을 멈추지 않고 다음 말에 남는다', async () => {
  const sent = ChatState.pictureInput(picture('첫째.png'), { id: 's1' })
  for (const registered of ['gone from the composer', 'waiting for the reply']) {
    const h = composer({ inputSources: [sent], sendingDrafts: { room: { threadId: 'room', typed: '' } } }), busy = []
    h.state.seen = thread => busy.push(!!thread.preparingInput)
    const attaching = h.attach('다음.png')
    await later(120)
    assert.deepEqual([busy, h.names()], [[], ['첫째.png']], 'the send still finds the room as it left it')
    if (registered === 'waiting for the reply') h.state.codex.draftsBeingSent = { room: { requestId: 'r', draft: { inputSources: [sent] } } }
    else { delete h.state.codex.sendingDrafts.room; h.thread.inputSources = [] }
    await attaching
    assert.deepEqual([h.names().at(-1), h.thread.preparingInput, h.thread.sendError], ['다음.png', false, undefined], registered)
  }
})

test('접수를 기다리는 동안 붙인 그림은 다음 말의 것이다: 같은 그림도 남고, 이미 보낸 다섯 장은 세지 않는다', async () => {
  const names = ['1.png', '2.png', '3.png', '4.png', '5.png'], sent = names.map((name, at) => ChatState.pictureInput(picture(name), { id: `s${at}` }))
  const draft = () => ({ inputSources: structuredClone(sent), briefingInputs: [], requestProjectTarget: null })
  const h = composer({ inputSources: structuredClone(sent), sendingDrafts: { room: {} }, draftsBeingSent: { room: { requestId: 'r', draft: draft() } } })
  const accepted = () => { Object.assign(h.thread, ChatState.withoutSentInputs(h.thread, h.state.codex.draftsBeingSent.room.draft, () => [])); h.state.codex.draftsBeingSent = {}; h.state.codex.sendingDrafts = {} }
  await h.attach('6.png', '1.png')
  assert.equal(h.thread.sendError, undefined, 'nothing was refused')
  assert.deepEqual(h.names(), [...names, '6.png'], 'the same picture does not stand there twice')
  await h.attach('1.png'); await h.attach('7.png', '8.png', '9.png', '10.png')
  assert.match(h.thread.sendError, /5장까지/, 'the next message has its own five')
  accepted()
  assert.deepEqual(h.names().sort(), ['1.png', '6.png', '7.png', '8.png', '9.png'])
})

test('Finder에서 여러 장을 복사해 붙이면 첫 그림만 붙었다고 말하고, 한 장이면 아무 말도 없다', async () => {
  const h = composer()
  await h.attach({ name: '1.png', copied: 3 })
  assert.deepEqual(h.names(), ['1.png'])
  assert.deepEqual({ ...ChatState.chatOperationalNotice(h.thread.sendError) }, { text: "복사한 파일 3개 가운데 첫 그림만 붙였습니다. 여러 장은 '파일 선택…'으로 붙여 주세요.", detail: null })
  await h.attach('2.png')
  assert.deepEqual([h.names(), h.thread.sendError], [['1.png', '2.png'], null])
  await h.attach('3.png', '4.png', '5.png'); await h.attach({ name: '6.png', copied: 2 })
  assert.doesNotMatch(h.thread.sendError, /첫 그림만/, 'what was refused is not said to be put on')
})

test('그림을 받지 못하는 AI 엔진의 대화에서는 고르거나 끌어 온 사진을 붙이기 전에 까닭을 말한다', async () => {
  const h = composer({ engine: 'antigravity' })
  await h.attach('현장.png')
  assert.deepEqual([h.names(), h.thread.sendError], [[], '이 대화의 AI 엔진에는 그림을 보낼 수 없습니다. 그림은 Codex나 Claude 대화에서 보낼 수 있습니다.'])
  assert.match(part("        const addPicked = async files => {", '        picker.open('), /await picturesApart\(picked\)[^]*attachChatPictures\(threadId, pictures\)/, "'파일 선택…' tells them apart the same way")
})
