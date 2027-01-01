// 결정 모델로 가기 전에 마지막으로 거르는 자리. 중계가 받는 단계마다 비밀이 든 새 말은 막고, 옛말은 그 줄만 뺀다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { decisionWire } from '../src/decision-privacy.mjs'
import { fakeSecrets } from './helpers.mjs'

const secret = `열쇠는 ${fakeSecrets().openai} 이다`
const read = body => { const wire = decisionWire(body); return wire && JSON.parse(wire.toString('utf8')) }

test('방금 한 말, 맡기는 일, 계획, 점검할 답과 기준 가운데 하나라도 비밀이 들면 보내지 않는다', () => {
  for (const body of [
    { stage: 'catalog', pages: [], latestMessage: secret },
    { stage: 'delegate', pages: [], work: secret },
    { stage: 'plan', pages: [], works: ['첫 일', secret] },
    { stage: 'turn', pieces: [{ kind: 'own', text: secret }], latestMessage: '말' },
    { stage: 'review', latestMessage: '말', paragraphs: ['첫 문단', secret], rules: [] },
    { stage: 'review', latestMessage: '말', paragraphs: ['첫 문단'], rules: [secret] },
    { stage: 'body', latestMessage: '말', pages: [{ id: 'rule/one', text: secret }] },
    { stage: 'asked', cards: [{ question: secret, options: [] }], said: [], waiting: [] },
    { stage: 'asked', cards: [{ question: '물음', options: ['첫째', secret] }], said: [], waiting: [] },
  ]) assert.equal(decisionWire(body), null, JSON.stringify(Object.keys(body)))
  assert.deepEqual(read({ stage: 'plan', pages: [], works: ['첫 일', '둘째 일'] }).works, ['첫 일', '둘째 일'])
  assert.deepEqual(read({ stage: 'review', latestMessage: '말', paragraphs: ['첫 문단'], rules: ['기준'] }).paragraphs, ['첫 문단'])
})

test('앞서 한 말의 비밀은 그 줄만 빼고, 답이 자리 번호로 돌아오는 목록에서는 자리를 남긴다', () => {
  const sent = read({ stage: 'turn', pieces: [{ kind: 'own', text: '말' }], latestMessage: '말', previousAnswer: secret,
    earlierMessages: ['앞말', secret, '그 뒷말'], topicMessages: ['앞말', secret, '그 뒷말'] })
  assert.equal(sent.previousAnswer, '')
  assert.deepEqual(sent.earlierMessages, ['앞말', '그 뒷말'])
  assert.deepEqual(sent.topicMessages, ['앞말', '', '그 뒷말'])
  const asked = read({ stage: 'asked', cards: [{ question: '물음', options: ['첫째'] }], said: [{ from: 'here', text: secret }, { from: 'card', asked: secret, text: '첫째' }],
    waiting: [{ question: secret, options: [] }, { question: '다른 물음', options: [secret, '둘째'] }] })
  assert.deepEqual(asked.said, [{ from: 'here', text: '' }, { from: 'card', asked: '', text: '첫째' }])
  assert.deepEqual(asked.waiting, [{ question: '', options: [] }, { question: '다른 물음', options: ['둘째'] }])
})

test('보내는 모든 글에서 이메일을 가린다', () => {
  const who = 'person@example.com'
  for (const body of [
    { stage: 'plan', pages: [], works: [`${who}에게 보낸다`] },
    { stage: 'review', latestMessage: `${who} 확인`, paragraphs: [`${who}에게 보냈다`], rules: [`${who}는 뺀다`] },
    { stage: 'turn', latestMessage: '말', pieces: [{ kind: 'own', text: `${who} 확인` }], topicMessages: [`${who} 확인`] },
    { stage: 'asked', cards: [{ question: `${who}에게 보낼까요?`, options: [who] }], said: [{ from: 'here', asked: `${who}?`, text: `${who}에게` }], waiting: [{ question: `${who}?`, options: [who] }] },
  ]) assert.doesNotMatch(JSON.stringify(read(body)), /person@example/)
})
