import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
const mod = await import(pathToFileURL(path.resolve('overlay/resources/EGDeskChatState.sys.mjs')).href)
const { chatStatelessStartView, chatForkErrorText, STATELESS_ENGINE_UNSUPPORTED_NOTE, CLAUDE_FORK_EPHEMERAL_TEXTS } = mod
const claudeRow = capabilities => ({ id: 'claude', label: 'Claude', status: 'ready', capabilities })
const thread = { id: 't', engineId: 'claude', messages: [], startStateless: true }
const caps = ['stateless', 'fork']
test('Claude row without ephemeralThreads (flag off): the old note and not available', () => {
  const view = chatStatelessStartView(thread, caps, { engines: [claudeRow(['stream', 'resume'])] })
  assert.equal(view.note, STATELESS_ENGINE_UNSUPPORTED_NOTE)
  assert.equal(view.available, false)
})
test('Claude row with ephemeralThreads (flag on): selectable, Claude wording, no Codex wording', () => {
  const view = chatStatelessStartView(thread, caps, { engines: [claudeRow(['stream', 'resume', 'ephemeralThreads', 'threadFork'])] })
  assert.equal(view.available, true)
  assert.equal(view.on, true)
  assert.equal(view.note, CLAUDE_FORK_EPHEMERAL_TEXTS.statelessOn)
  assert.equal(/코덱스/.test(view.note), false)
  const off = chatStatelessStartView({ ...thread, startStateless: false }, caps, { engines: [claudeRow(['ephemeralThreads'])] })
  assert.equal(off.note, CLAUDE_FORK_EPHEMERAL_TEXTS.statelessOff)
})
test('Codex wording is unchanged', () => {
  const view = chatStatelessStartView({ id: 't', engineId: 'codex', messages: [], startStateless: true }, caps, { engines: [{ id: 'codex', label: 'Codex', capabilities: ['ephemeralThreads'] }] })
  assert.match(view.note, /^Codex에 대화 기록을 남기지 않습니다/)
})
test('fork error texts: the old ones stay, the two new codes have their own', () => {
  assert.equal(chatForkErrorText({ code: 'FORK_UNSUPPORTED', status: 409 }), '이 AI 엔진은 대화 분기를 지원하지 않습니다.')
  assert.equal(chatForkErrorText({ code: 'FORK_POINT_UNSUPPORTED', status: 409 }), CLAUDE_FORK_EPHEMERAL_TEXTS.forkPoint)
  assert.equal(chatForkErrorText({ code: 'FORK_SOURCE_MOVED', status: 409 }), CLAUDE_FORK_EPHEMERAL_TEXTS.forkMoved)
})
test('L93: ended one-time Claude room says why in Korean; other rooms and codes are untouched', () => {
  const { chatStatelessEndedText } = mod
  const text = chatStatelessEndedText('THREAD_NOT_FOUND', { stateless: true })
  assert.equal(text, CLAUDE_FORK_EPHEMERAL_TEXTS.ended)
  assert.match(text, /프로세스가 끝나/)
  assert.equal(/—/.test(text), false)
  assert.equal(chatStatelessEndedText('THREAD_NOT_FOUND', { stateless: false }), null)
  assert.equal(chatStatelessEndedText('THREAD_NOT_FOUND', null), null)
  assert.equal(chatStatelessEndedText('OTHER', { stateless: true }), null)
})
