// Attachments of a chat message: taking one off can be taken back in the composer, and a sent message opens on what it carried.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs'

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const part = (from, to) => { const start = surface.indexOf(from), end = surface.indexOf(to, start); assert.ok(start >= 0 && end > start); return surface.slice(start, end) }

function desk() {
  const page = { id: 'p1', kind: 'browser', label: '견적', browserToolPermission: 'interact', browserToolSelection: { token: 'spent' }, sourceRef: { viewId: 'card-1', uri: 'http://a.test/' } }
  const mark = { id: 'h1', kind: 'board-element', label: '강조', sourceRef: { viewId: 'egd-shape-5' } }
  const thread = { id: 'room', inputSources: [page, mark], messages: [{ role: 'user' }] }
  const input = { dataset: { threadId: 'room' }, value: '이거', focused: 0, focus() { this.focused++ }, matches: selector => selector === '.egd-codex-input' }
  const tray = { closest: () => ({ querySelector: () => input }) }
  let onKey = null
  const added = []
  const api = runInNewContext(`${part('  let detachedChatInputs = null;', '  function buildChatInputTray(')}\n({ noteChatInputDetach })`, {
    state: { codex: {}, codexBridge: { addInputSources: (id, sources) => { added.push(...sources); thread.inputSources = [...thread.inputSources, ...sources] } } },
    getCodexThreadById: (_codex, id) => id === 'room' ? thread : null,
    userSelectedChatSources: (_id, sources) => sources, window: { addEventListener: (_type, fn) => { onKey = fn } } })
  return { thread, input, added,
    detach(id) { api.noteChatInputDetach({ target: { closest: () => ({}) }, currentTarget: tray }, 'room'); thread.inputSources = thread.inputSources.filter(source => source.id !== id) },
    press(key, more = {}) { let taken = false; onKey?.({ key, target: input, preventDefault() { taken = true }, stopImmediatePropagation() {}, ...more }); return taken },
    ids: () => thread.inputSources.map(source => source.id).sort().join() }
}

test('Cmd+Z after taking attachments off puts them back one by one and never reaches the desk', () => {
  const d = desk()
  d.detach('h1'); d.detach('p1')
  assert.equal(d.input.focused, 2, 'the focus stays in the composer, not on the desk')
  assert.equal(d.press('Meta'), false)
  assert.equal(d.press('z', { metaKey: true }), true); assert.equal(d.ids(), 'p1')
  assert.equal(d.press('z', { metaKey: true }), true); assert.equal(d.ids(), 'h1,p1')
  assert.equal(d.press('z', { metaKey: true }), false, 'nothing left: the composer keeps its own undo')
  assert.equal(d.added[0].browserToolSelection, undefined, 'a spent page selection is not used again')
})

test('typing, sending or leaving the composer ends the way back', () => {
  for (const change of [d => { d.press('a') }, d => { d.input.value = '이거 봐' }, d => { d.thread.messages.push({ role: 'user' }) }]) {
    const d = desk(); d.detach('h1'); change(d)
    assert.equal(d.press('z', { metaKey: true }), false); assert.equal(d.ids(), 'p1')
  }
  const d = desk(); d.detach('h1')
  assert.equal(d.press('z', { metaKey: true, target: { matches: () => false } }), false); assert.equal(d.ids(), 'p1')
})

test('a sent message opens the record on its own inputs, and the desk number of a mark is not shown', () => {
  assert.match(surface, /openCodexActivityPanel\(thread\.id, message\.requestId \? \{ requestId: message\.requestId \} : null\)/)
  assert.equal(InputContext.inputSourceLocation({ kind: 'board-element', sourceRef: { viewId: 'egd-shape-5' } }), '')
  assert.equal(InputContext.inputSourceLocation({ kind: 'browser', sourceRef: { viewId: 'card-1', uri: 'http://a.test/' } }), 'http://a.test/')
})

test('pressing the composer while a chat menu is open closes the menu and lands in the redrawn composer', () => {
  const source = part('    const onDocumentMouseDown = (ev) => {', '    const onViewportMutate = (ev) => {')
  class Element { constructor() { this.dataset = { threadId: 'room' }; this.value = '쓰던 글'; this.isConnected = true; this.focused = 0 } closest(selector) { return selector === '.egd-codex-input' ? this : null } focus() { this.focused++ } setSelectionRange(...range) { this.range = range } }
  for (const replaced of [true, false]) {
    const old = new Element(), next = new Element()
    let prevented = 0
    const press = runInNewContext(`${source}\nonDocumentMouseDown`, { Element, onMessageScrollGesture() {}, body: { querySelector: () => next }, closeFloatingMenus: () => { if (replaced) old.isConnected = false } })
    press({ target: old, button: 0, preventDefault() { prevented++ } })
    assert.deepEqual([next.focused, prevented], replaced ? [1, 1] : [0, 0])
    if (replaced) assert.deepEqual(next.range, [4, 4])
  }
})

test('Cmd+V attaches a copied picture also while the last Korean letter is still being put together; Cmd+Z then belongs to the letter', async () => {
  const source = part('  function chatPictureKey(', '\n  }\n') + '\n  }', attached = [], removed = []
  const thread = { id: 'room', inputSources: [{ id: 'one' }] }
  const run = runInNewContext(`let lastPictureAttach = { threadId: 'room', ids: ['one'], value: '봐줘', sent: '' };\n${source}\nchatPictureKey`, {
    ChromeUtils: { importESModule: () => ({ clipboardPictures: () => clipboard }) }, Cc: {}, Ci: {}, servicesRef: () => ({}), File: class {}, Blob: class {},
    attachChatPictures: (id, items) => { attached.push([id, items.length]) }, state: { codex: {}, codexBridge: { removeInputSource: (_id, id) => removed.push(id) } }, getCodexThreadById: () => thread, chatInputsSentBy: () => '' })
  let clipboard = [{ name: '캡처.png' }]
  const press = extra => { let taken = false; const ev = { metaKey: true, target: { value: '봐줘' }, preventDefault() { taken = true }, ...extra }; return [run(ev, 'room'), taken] }
  const composing = { key: 'Process', keyCode: 229, isComposing: true }
  assert.deepEqual([press({ code: 'KeyV', ...composing }), attached], [[true, true], [['room', 1]]])
  assert.deepEqual([press({ code: 'KeyZ', ...composing }), press({ code: 'KeyZ', key: 'z', keyCode: 229 }), removed], [[false, false], [false, false], []])
  clipboard = null
  assert.deepEqual([press({ code: 'KeyV', ...composing }), attached.length], [[false, false], 1], 'copied words are pasted as always')
  assert.deepEqual([press({ code: 'KeyZ', key: 'z', keyCode: 90 }), removed], [[true, true], ['one']])
})

test('a picture put on before the first connection is told to wait, not to start EG-Desk again', () => {
  const again = '지금은 그림을 보낼 수 없습니다. EG-Desk를 다시 켠 뒤 보내 주세요.', wait = '아직 연결되지 않았습니다. 잠시 뒤 다시 붙여 주세요.'
  const block = (engine, codex) => runInNewContext(`${part('  const chatPictureBlock = threadId => {', '  // Files a person picked')}\nchatPictureBlock('room')`, { state: { codex }, ChatState, getCodexThreadById: () => ({ id: 'room' }), chatSendEngineId: () => engine })
  for (const engine of ['codex', 'claude']) {
    assert.equal(block(engine, { connected: false, chatCapabilities: null }), wait)
    assert.equal(block(engine, { connected: true, chatCapabilities: null }), again, 'an older helper answered')
    assert.equal(block(engine, { connected: false, chatCapabilities: ['stream'] }), again)
    assert.equal(block(engine, { connected: false, chatCapabilities: ['pictures'] }), null)
  }
  assert.match(block('antigravity', { connected: false, chatCapabilities: null }), /^이 대화의 AI 엔진에는/)
})

test('a picture just put on goes off with Cmd+Z, and one taken off with its button comes back with Cmd+Z, also the first time', async () => {
  const thread = { id: 'room', inputSources: [], messages: [] }, input = { dataset: { threadId: 'room' }, value: '', focus() {}, matches: () => true }
  let keys = [], n = 0
  const api = runInNewContext(`${part('  // ---- pictures on a message ----', '  // Files picked in the native picker')}${part('  let detachedChatInputs = null;', '  function buildChatInputTray(')}\n({ attachChatPictures, chatPictureKey, noteChatInputDetach })`, {
    state: { codex: { chatCapabilities: ['pictures'] }, codexBridge: { updateChatRoom: (_id, update) => Object.assign(thread, update(thread)),
      addInputSources: (_id, sources) => { thread.inputSources = [...thread.inputSources, ...sources] }, removeInputSource: (_id, id) => { thread.inputSources = thread.inputSources.filter(source => source.id !== id) } } },
    ChromeUtils: { importESModule: () => ({ CHAT_PICTURE_LIMIT: 5, createEGDeskChatPictures: () => ({ prepare: async item => { if (item.refuse) throw item.refuse; return { row: { pictureId: `pic-${item.name}`, name: item.name }, note: '' } } }) }) },
    document: {}, InputContext, ChatState: { ...ChatState }, ErrorText: {}, chatBindingNonce: () => ++n, chatSendEngineId: () => 'codex', getCodexThreadDraft: () => input.value,
    getCodexThreadById: () => thread, userSelectedChatSources: (_id, sources) => sources, window: { addEventListener: (_type, fn) => keys.push(fn), setTimeout } })
  const names = () => thread.inputSources.map(source => source.label).join()
  const undo = () => { let taken = false; const ev = { key: 'z', metaKey: true, target: input, preventDefault() { taken = true }, stopImmediatePropagation() { this.stopped = true } }
    for (const fn of keys) fn(ev)
    if (!ev.stopped) api.chatPictureKey(ev, 'room')
    return taken }
  const takeOff = name => { api.noteChatInputDetach({ target: { closest: () => ({}) }, currentTarget: { closest: () => ({ querySelector: () => input }) } }, 'room'); thread.inputSources = thread.inputSources.filter(source => source.label !== name) }
  await api.attachChatPictures('room', [{ name: 'a.png' }])
  assert.equal(names(), 'a.png'); assert.equal(undo(), true); assert.equal(names(), '')
  await api.attachChatPictures('room', [{ name: 'a.png' }, { name: 'b.png' }])
  takeOff('a.png'); assert.equal(names(), 'b.png')
  assert.equal(undo(), true); assert.equal(names(), 'b.png,a.png')
  await api.attachChatPictures('room', [{ name: 'c.png' }])
  assert.equal(undo(), true); assert.equal(names(), 'b.png,a.png', 'only what was put on last goes off')
  // A refusal is said in the person's words, whichever side refused, and the others are attached.
  const long = `${'가'.repeat(60)}.png`
  await api.attachChatPictures('room', [{ name: 'id_rsa.png', refuse: Object.assign(new Error('A file with this name is protected and is not sent'), { code: 'CHAT_PICTURE_PROTECTED', status: 403 }) }, { name: 'd.png' }])
  assert.equal(names(), 'b.png,a.png,d.png')
  assert.deepEqual({ ...ChatState.chatOperationalNotice(thread.sendError) }, { text: 'id_rsa.png: 비밀번호나 로그인 정보가 들어 있을 수 있는 파일이라 붙이지 않았습니다.', detail: null })
  await api.attachChatPictures('room', [{ name: long, refuse: Object.assign(new Error('파일이 깨져 있어 그림을 붙이지 않았습니다.'), { said: true }) }])
  assert.match(ChatState.chatOperationalNotice(thread.sendError).text, /^가+…가+\.png: 파일이 깨져 있어 그림을 붙이지 않았습니다\.$/)
})
