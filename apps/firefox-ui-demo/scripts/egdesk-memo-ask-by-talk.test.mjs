import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as R from '../overlay/resources/EGDeskThreadRouting.sys.mjs'

const choices = [
  { id: 'conversational-coding', name: 'Conversational Coding Agent' },
  { id: 'rio', name: 'Rio' },
  { id: 'dup-a', name: '리뷰어' }, { id: 'dup-b', name: '리뷰어' },
]
const D = 'conversational-coding'

test('(1) @이름 -> that Agent', () => {
  const r = R.resolveMemoAskAgent('@Rio 원인이 뭘까?', choices, D)
  assert.deepEqual([r.agent.id, r.matched], ['rio', true])
  assert.equal(R.resolveMemoAskAgent('원인이 뭘까? @Rio', choices, D).agent.id, 'rio')
  assert.equal(R.resolveMemoAskAgent('[@Rio](agent://rio) 봐줘', choices, D).agent.id, 'rio')
})
test('(2) @ 없음 -> default Agent', () => {
  const r = R.resolveMemoAskAgent('원인이 뭘까?', choices, D)
  assert.deepEqual([r.agent.id, r.matched], [D, false])
  assert.equal(R.resolveMemoAskAgent('', choices, D).agent.id, D)
  assert.equal(R.resolveMemoAskAgent('mail me at a@Rio.com', choices, D).agent.id, D)
})
test('(3) 없는 이름 / 모호한 이름 / 둘 이상 -> default Agent, receipt names the real receiver', () => {
  for (const text of ['@Nobody 물어봐', '@리뷰어 물어봐', '@Rio @Conversational Coding Agent 물어봐']) {
    const r = R.resolveMemoAskAgent(text, choices, D)
    assert.deepEqual([r.agent.id, r.matched], [D, false], text)
  }
  const r = R.resolveMemoAskAgent('@Nobody 물어봐', choices, D)
  assert.equal(R.MEMO_ASK_TALK_TEXT(r.agent.name), 'Conversational Coding Agent에게 물었습니다')
  assert.equal(R.resolveMemoAskAgent('x', [{ id: 'rio', name: 'Rio' }], D).agent.id, 'rio', 'default missing -> first choice')
  assert.equal(R.resolveMemoAskAgent('x', [], D).agent, null)
})
test('(4) flag off: capability absent -> no talk mode; surface code is gated, picker path untouched', () => {
  assert.equal(R.memoAskTalkEnabled({}), false)
  assert.equal(R.memoAskTalkEnabled({ capabilities: {} }), false)
  assert.equal(R.memoAskTalkEnabled({ capabilities: { memoAskByTalk: true } }), true)
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(src, /state\.codex\?\.memoAskTalkUi === true && select\) \{/)
  assert.equal(src.split('egd-memo-ask-receipt').length - 1, 2, 'receipt element only created inside the talk branch')
  assert.match(src, /const agentId = talk \? [^:]+ : askButton\.dataset\.agentId;/)
  assert.match(readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8'), /EGDESK_MEMO_ASK_BY_TALK === 'on' && decisionUsable\(\) \? \{ memoAskByTalk: true \} : \{\}/)
})
