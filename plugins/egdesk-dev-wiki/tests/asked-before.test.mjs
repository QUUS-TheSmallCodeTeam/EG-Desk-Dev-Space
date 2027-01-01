// AI가 묻는 것에 이미 받은 답이 있는지 견주는 자리. 허락을 묻는 말을 가리고, 결정 모델에 보낼 말을 추리고, 돌아온 확률로 답을 정한다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { askedBefore, asksLeave, candidates, excerpt } from '../src/asked-before.mjs'
import { checkCompletion } from '../src/completion-review.mjs'

const COLOR = { question: '카드 색은 어느 쪽으로 할까요?', options: ['파란색', '회색'] }
const at = minute => new Date(Date.UTC(2026, 11, 30, 1, minute)).toISOString()

test('설치, 병합, 배포, 삭제, 결제, 바깥으로 보내기를 해도 되는지 묻는 말만 허락으로 본다', () => {
  for (const question of ['이 가지를 main에 합칠까요?', '새 판을 설치해도 될까요?', '지금 배포할까요?', '지난 백업을 지워도 괜찮나요?', '이 보고서를 거래처에 보낼까요?',
    '며칠 지난 로그 파일을 지울까요?', '며칠 동안 안 쓴 작업 폴더를 삭제할까요?', '며칠 전에 만든 판을 설치할까요?', '보드 카드가 며칠째 그대로인데 지워도 될까요?',
    '며칠간 안 쓴 캐시를 지울까요?', '며칠 안에 만든 임시 파일을 삭제할까요?', '몇 달 지난 로그 파일을 지울까요?', '몇 개 남은 임시 파일을 지울까요?',
    'Should I merge this into main?', '유료 호출을 쓰려고 합니다. 승인해 주세요']) assert.ok(asksLeave({ question }), question)
  for (const question of ['배포를 언제 할까요?', '주간 보고를 보내는 요일을 정해 주세요', '올린 사진은 어디에 둘까요?', '휴지통에 버린 카드는 며칠 뒤에 완전히 지울까요?',
    '며칠 뒤에 지울까요?', '몇 개를 삭제할까요?', '몇 시 전에 배포할까요?', '몇 시간 간격으로 보낼까요?', COLOR.question]) assert.ok(!asksLeave({ question }), question)
})

test('긴 말은 물음과 걸리는 문장만 원래 차례로 남긴다', () => {
  const long = Array.from({ length: 40 }, (_, i) => (i === 25 ? '카드 색은 파란색으로 고쳐 줘.' : `${i + 1}번째 일은 목록대로 하면 돼.`)).join(' ')
  const kept = excerpt(long, COLOR.question, 120)
  assert.ok(kept.length <= 120 && kept.includes('카드 색은 파란색으로 고쳐 줘.'), kept)
  assert.equal(excerpt(' 짧은 말 ', COLOR.question, 120), '짧은 말')
})

test('결정 모델에는 요즘 한 말과 물음에 가까운 말만 오래된 것부터 보낸다', () => {
  const said = Array.from({ length: 40 }, (_, i) => ({ at: at(59 - i), text: i === 30 ? '카드 색은 파란색으로 고쳐 줘' : `${i}번째 일을 이어서 해 줘`, from: 'here' }))
  const { entries } = candidates([COLOR], { said, decisions: [{ at: at(0), text: '카드 색. 카드 색은 옅게 한다', from: 'decision' }, { at: at(1), text: '커밋 제목. 한 문장으로 쓴다', from: 'decision' }, { at: at(2), text: '바탕. 옅은 톤을 쓴다', readWhen: '카드를 파란색이나 회색으로 칠할 때', from: 'decision' }] })
  assert.deepEqual(entries.map(entry => entry.at), entries.map(entry => entry.at).toSorted())
  assert.ok(said.slice(0, 8).every(one => entries.includes(one)))
  assert.ok(entries.includes(said[30]) && entries.length <= 24)
  assert.deepEqual(entries.filter(({ from }) => from === 'decision').map(({ text }) => text), ['카드 색. 카드 색은 옅게 한다', '바탕. 옅은 톤을 쓴다'])
})

test('이름과 값을 적어 둔 말은 모델 없이 답으로 치되, 그 뒤에 같은 것을 다시 말하거나 카드로 답하거나 정했으면 옛 값을 쓰지 않는다', async () => {
  const PORT = { question: '검증 포트는 무엇인가요?', options: [] }, old = { at: at(1), text: '검증 포트: 7777', from: 'here' }
  const answer = async known => (await askedBefore({ cards: [PORT], ...known }))[0].answer
  assert.equal(await answer({ said: [{ at: at(2), text: '목록도 손봐 줘', from: 'here' }, old] }), old)
  assert.equal(await answer({ decisions: [{ ...old, from: 'decision', id: 'note/port' }] }).then(found => found?.id), 'note/port')
  const card = { at: at(3), text: '8899', asked: '검증 포트는 몇 번으로 할까요?' }
  assert.notEqual(await answer({ said: [{ ...card, from: 'here' }, old] }), old)
  assert.notEqual(await answer({ said: [old], elsewhere: [{ ...card, from: 'card' }] }), old)
  assert.equal(await answer({ said: [{ at: at(3), text: '검증 포트는 다시 정하자', from: 'here' }], decisions: [{ ...old, from: 'decision', id: 'note/port' }] }), undefined)
  assert.notEqual(await answer({ said: [old], decisions: [{ at: at(4), text: '포트. 검증 포트는 8899로 바꾼다', from: 'decision', id: 'note/port' }] }), old)
})

test('답이 있고 그 답으로 정해졌다고 볼 때만 답으로 치고, 결정 모델이 답하지 못하면 글자로 찾은 것만 쓴다', async () => {
  const said = [{ at: at(5), text: '카드는 튀지 않는 톤이 좋아', from: 'here' }], waiting = [{ at: at(4), question: '카드 색을 골라 주세요', options: [] }]
  const sent = []
  const read = async (row, more = {}) => (await askedBefore({ cards: [COLOR], said, waiting, decider: { askedBefore: async body => { sent.push(body); return row && [{ permission: 0, ...row }] } }, ...more }))[0]
  const sure = { said: 0, probability: 0.9, settled: 0.9 }
  assert.equal((await read(sure)).answer, said[0])
  for (const row of [{ ...sure, probability: 0.5 }, { ...sure, settled: 0.7 }, { ...sure, said: 7 }, {}]) assert.equal((await read(row)).answer, undefined)
  assert.equal((await read({ ...sure, permission: 0.5 })).leave, true)
  assert.equal((await read({ waiting: 0, same: 0.9 })).waiting, waiting[0])
  assert.equal((await read({ waiting: 0, same: 0.5 })).waiting, undefined)
  assert.equal((await read(null)).answer, undefined)
  const plain = { at: at(6), text: '카드 색은 회색으로 해 줘', from: 'here' }
  assert.equal((await read(null, { said: [plain, ...said] })).answer, plain)
  await read(null, { cards: [{ ...COLOR, before: '', lead: '카드를 고칠 자리를 찾았습니다.' }] })
  assert.equal(sent.at(-1).cards[0].question, '카드를 고칠 자리를 찾았습니다. ' + COLOR.question)
})

test('다른 대화가 요즘 받은 답은 물음과 겹치는 낱말이 없어도 결정 모델에 보내고, 모두 합쳐도 앱이 받는 32개를 넘지 않는다', () => {
  const card = { question: '작은 지도는 어디 두는 게 편하세요?', options: [] }, many = (n, make) => Array.from({ length: n }, (_, i) => ({ at: at(n - i), ...make(i) }))
  const elsewhere = [...many(6, i => ({ asked: `알림 소리는 몇 번째로 할까요? ${i}`, text: `${i}번째`, from: 'card' })), { at: at(0), asked: '미니맵은 어디에 둘까요?', text: '왼쪽 아래', from: 'card' }]
  assert.ok(candidates([card], { elsewhere }).entries.some(({ text }) => text === '왼쪽 아래'))
  const full = candidates([card], { said: many(60, i => ({ text: `작은 지도 이야기 ${i}` })), elsewhere: many(60, i => ({ asked: `작은 지도는 몇 개로 할까요? ${i}`, text: `${i}개`, from: 'card' })), decisions: many(60, i => ({ text: `작은 지도 결정 ${i}`, from: 'decision' })) })
  assert.ok(full.entries.length <= 32, String(full.entries.length))
})

test('카드를 막는 것은 이 대화에서 같은 것을 물어 이번 보기 가운데 하나로 답했거나 위키에 정해 둔 때뿐이다', async () => {
  const settled = async (question, options, text, { asked = question, from = 'here', model = true } = {}) => (await askedBefore({ cards: [{ question, options }], said: [{ at: at(1), ...(asked && { asked }), text, from }],
    ...(model && { decider: { askedBefore: async () => [{ permission: 0, said: 0, probability: 0.95, settled: 0.95 }] } }) }))[0].settled === true
  const PORT = ['로컬 서버 포트는 몇 번으로 열까요?', ['7788', '8899']], ABC = ['A안', 'B안']
  for (const model of [true, false]) {
    for (const [question, options, text] of [[...PORT, '7788'], ['카드 색은 무엇으로 할까요?', ['파란색 (추천)', '회색'], '파란색'], ['목록은 몇 줄로 보일까요?', ['3', '5'], '3'], ['회의록 파일 이름은 무엇으로 할까요?', [], '주간 회의']]) assert.ok(await settled(question, options, text, { model }), question)
    for (const from of ['card', 'assigner']) assert.ok(!await settled(...PORT, '7788', { from, model }), from)
    assert.ok(await settled(...PORT, '7788', { from: 'decision' }))
    for (const [question, options, text] of [['어느 쪽으로 할까요?', ['왼쪽 정렬', '오른쪽 정렬'], '왼쪽 정렬'], ['시안은 어느 쪽으로 할까요?', ['둥근 것', '각진 것'], '둥근 것'], [PORT[0], ['3000', '4000'], '7788'],
      // 차례만 가리키는 답과 그때의 상태를 두고 물은 것은 카드마다 뜻이 다르다.
      ['상단 바 시안은 어느 쪽으로 할까요?', ABC, 'A안'], ['상단 바 시안을 골라 주세요', ['1안', '2안'], '1안'], ['상단 바는 어느 시안으로 할까요?', ['첫 번째 안', '두 번째 안'], '첫 번째 안'],
      ['상단 바를 이대로 둘까요?', ['네', '아니요'], '네'], ['이번 카드 묶음은 몇 개로 할까요?', ['3개', '5개'], '3개'], ['지금 상단 바를 고칠까요?', ['네', '나중에'], '네']]) assert.ok(!await settled(question, options, text, { model }), question)
  }
})

test('답을 끝낼 때는 되물은 것이 있을 때만 견주고, 다른 점검보다 오래 기다리지 않는다', async () => {
  const seen = []
  const end = answer => checkCompletion({ answer, prompt: '카드 색을 고쳐 줘', earlier: [], background: {}, rules: [], until: Date.now() + 60_000,
    again: async (asks, until) => { seen.push({ asks: asks.map(({ question }) => question), wait: until - Date.now() }); return [] } })
  await end('카드 색을 고쳤습니다.')
  assert.equal(seen.length, 0)
  await end('자리를 찾았습니다.\n\n' + COLOR.question)
  assert.deepEqual(seen[0].asks, [COLOR.question])
  assert.ok(seen[0].wait > 0 && seen[0].wait <= 5100, String(seen[0].wait))
})
