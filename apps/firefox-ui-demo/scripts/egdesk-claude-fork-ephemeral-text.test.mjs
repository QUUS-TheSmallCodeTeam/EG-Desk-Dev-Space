import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
const mod = await import(new URL('../overlay/resources/EGDeskChatState.sys.mjs', import.meta.url).href)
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
test('끝난 Claude 일회성 대화가 말하는 까닭은 실제로 끝나는 까닭뿐이다: 다른 대화를 많이 열어도 끝나지 않는다(L108)', () => {
  assert.match(CLAUDE_FORK_EPHEMERAL_TEXTS.ended, /앱을 닫거나 모델·추론 강도를 바꾸면/)
  assert.doesNotMatch(CLAUDE_FORK_EPHEMERAL_TEXTS.ended, /동시에 열 수 있는/)
})
test('일회성 대화를 분기하지 못하는 까닭은 그 대화의 AI 이름으로 말한다', () => {
  const engines = [{ id: 'codex', label: 'Codex', capabilities: ['ephemeralThreads', 'threadFork'] }, claudeRow(['ephemeralThreads', 'threadFork'])]
  for (const [engineId, name] of [['claude', 'Claude'], ['codex', 'Codex']]) {
    assert.deepEqual(mod.chatForkAvailability({ id: 't', engineId, stateless: true, conversationId: 'c', messages: [] }, { connected: true, auth: { isLoggedIn: true }, capabilities: caps, engines }),
      { available: false, reason: `일회성 대화는 ${name}에 기록이 남지 않아 분기할 수 없습니다.` })
  }
})
test('분기를 거절하거나 결과를 확인하지 못했을 때의 글도 그 대화의 AI 이름으로 말한다', () => {
  const engines = [{ id: 'codex', label: 'Codex' }, claudeRow(['ephemeralThreads', 'threadFork'])]
  for (const [engineId, name] of [['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity']]) {
    const room = { id: 't', engineId, conversationId: 'c', messages: [] }
    assert.equal(chatForkErrorText({ code: 'FORK_STATELESS_FORBIDDEN', status: 409 }, room, engines), `일회성 대화는 ${name}에 기록이 남지 않아 분기할 수 없습니다.`)
    for (const code of ['INVALID_THREAD_RESPONSE', 'THREAD_MISMATCH']) assert.equal(chatForkErrorText({ code, status: 502 }, room, engines), `${name}의 분기 결과를 확인하지 못했습니다. 원본 대화는 그대로입니다.`)
  }
})
