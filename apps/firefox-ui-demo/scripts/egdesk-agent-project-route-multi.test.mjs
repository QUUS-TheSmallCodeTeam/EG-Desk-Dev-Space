// One message for several projects (flag EGDESK_AGENT_MULTI_SEARCH, provisional name; design 3.6): when the names of two projects stand in the words, it goes to both, unless the person takes one out or says so in the words.
// multiEnabled is what the screen passes while that flag is on; without it every answer is the one of before.
import test from 'node:test'
import assert from 'node:assert/strict'
import { AGENT_PROJECT_ROUTE_TEXT as text, resolveAgentMessageProject } from '../overlay/resources/EGDeskAgentProjectRoute.sys.mjs'

const panel = { projectId: 'p-panel', title: '하늘테크 제어반' }, wiring = { projectId: 'p-wiring', title: '하늘테크 배선' }, sea = { projectId: 'p-sea', title: '바다산업' }, duct = { projectId: 'p-duct', title: '구름상사 덕트' }
const entrusted = [panel, wiring, sea, duct]
const on = (words, more = {}) => resolveAgentMessageProject({ entrusted, text: words, multiEnabled: true, ...more })
const off = (words, more = {}) => resolveAgentMessageProject({ entrusted, text: words, ...more })
const ids = list => list.map(project => project.projectId)

test('two or more names: the same words go to each of them, and the line above the composer says so before anything is sent', () => {
  const two = on('구름상사랑 바다산업 둘 다 납기 정리해 줘')
  assert.deepEqual(two, { status: 'multi', project: null, projects: [sea, duct], excludedProjects: [], source: 'text', showLine: true, lineText: '바다산업, 구름상사 덕트 일로 각각 보내요', candidates: [sea, duct], reason: 'multiple', reask: null })
  assert.equal(two.lineText, text.sendingToEach(['바다산업', '구름상사 덕트']))
  assert.deepEqual(ids(on('하늘테크 제어반, 바다산업, 구름상사 덕트 납기 알려 줘').projects), ['p-panel', 'p-sea', 'p-duct'])
  assert.deepEqual(ids(on('바다산업 바다산업 그리고 구름상사').projects), ['p-sea', 'p-duct'], 'a name said twice is one project')
})

test('a project taken out of the line does not get the message; one that is left is an ordinary message to it', () => {
  const words = '하늘테크 제어반, 바다산업, 구름상사 납기 알려 줘'
  const two = on(words, { excludedProjectIds: ['p-sea'] })
  assert.deepEqual([two.status, ids(two.projects), ids(two.excludedProjects), ids(two.candidates)], ['multi', ['p-panel', 'p-duct'], ['p-sea'], ['p-panel', 'p-sea', 'p-duct']])
  const one = on(words, { excludedProjectIds: ['p-sea', 'p-panel'] })
  assert.deepEqual(one, { status: 'resolved', project: duct, source: 'text', showLine: true, lineText: text.sendingTo('구름상사 덕트'), candidates: [duct], reason: null, reask: null, excludedProjects: [panel, sea] })
  const none = on(words, { excludedProjectIds: ['p-sea', 'p-panel', 'p-duct'] })
  assert.deepEqual([none.status, none.project, ids(none.candidates)], ['choose', null, ['p-panel', 'p-sea', 'p-duct']], 'nobody is left: ask, never guess')
  assert.deepEqual(ids(on(words, { excludedProjectIds: ['p-wiring', 'nobody', null] }).projects), ['p-panel', 'p-sea', 'p-duct'], 'taking out what was not named changes nothing')
  for (const excludedProjectIds of [null, undefined, 'p-sea', {}]) assert.equal(on(words, { excludedProjectIds }).projects.length, 3)
})

test('one name is one project, also when it was taken out of an earlier line', () => {
  assert.deepEqual(on('바다산업 납기 알려 줘', { excludedProjectIds: ['p-sea'] }), off('바다산업 납기 알려 줘'))
})

test('a word two projects share, beside a name of its own: the one said in full, the one that was talked about, or a question', () => {
  assert.deepEqual(ids(on('하늘테크 제어반이랑 바다산업, 하늘테크 납기부터').projects), ['p-panel', 'p-sea'])
  assert.deepEqual(ids(on('하늘테크랑 바다산업 납기 알려 줘', { previousProjectId: 'p-wiring' }).projects), ['p-wiring', 'p-sea'])
  for (const more of [{}, { previousProjectId: 'p-duct' }]) assert.deepEqual(on('하늘테크랑 바다산업 납기 알려 줘', more), off('하늘테크랑 바다산업 납기 알려 줘', more), 'which 하늘테크? ask')
  assert.deepEqual(on('하늘테크 납기 알려 줘'), off('하늘테크 납기 알려 줘'))
})

test('taking a project out never brings in one the line did not name, and never settles which one was meant', () => {
  const words = '하늘테크랑 바다산업 납기 알려 줘', talked = { previousProjectId: 'p-wiring' }
  assert.deepEqual(ids(on(words, talked).projects), ['p-wiring', 'p-sea'])
  const left = on(words, { ...talked, excludedProjectIds: ['p-wiring'] })
  assert.deepEqual([left.status, left.project, ids(left.excludedProjects)], ['resolved', sea, ['p-wiring']])
  assert.deepEqual([on(words, { ...talked, excludedProjectIds: ['p-sea'] }).project, on(words, { ...talked, excludedProjectIds: ['p-sea', 'p-wiring'] }).status], [wiring, 'choose'])
  const third = { projectId: 'p-third', title: '하늘테크 도장' }
  assert.deepEqual(on(words, { ...talked, entrusted: [...entrusted, third], excludedProjectIds: ['p-wiring'] }).project, sea)
  assert.deepEqual(ids(on('하늘테크 제어반이랑 바다산업, 구름상사, 하늘테크 납기부터', { excludedProjectIds: ['p-panel'] }).projects), ['p-sea', 'p-duct'])
  for (const excludedProjectIds of [['p-wiring'], ['p-panel']]) assert.deepEqual(on(words, { excludedProjectIds }), off(words), 'which 하늘테크? still a question')
})

test('a name the person sets aside in the words is never sent to by itself: ask', () => {
  for (const words of ['구름상사 말고 바다산업 납기 알려 줘', '구름상사는 빼고 바다산업만 해 줘', '구름상사 덕트 건은 제외하고 바다산업 정리해 줘', '구름상사가 아니라 바다산업이야', '구름상사 대신 바다산업', '구름상사는 두고 바다산업 먼저', '바다산업 해 줘 구름상사는 그만하고',
    '구름상사는 멈추고 바다산업 해 줘', '구름상사 일 중지하고 바다산업', '구름상사처럼 바다산업도 그려 줘', '구름상사 도면 참고해서 바다산업 그려 줘', 'do 바다산업, not 구름상사', '바다산업 except 구름상사',
    '구름상사 덕트 이번 달 전체 견적서 작업은 말고 바다산업만 해 줘', '바다산업 해 줘, 구름상사 덕트 이번 달 전체 견적서 작업은 빼고', '구름상사 견적처럼 바다산업도 그려 줘', '구름상사 주문은 취소하고 바다산업 진행해 줘', '구름상사는 보류하고 바다산업부터', '구름상사는 나중에 하고 바다산업 먼저', '구름상사는 안 해도 되고 바다산업만',
    '구름상사는 됐고 바다산업 봐 줘', '구름상사는 필요 없고 바다산업만', '구름상사는 하지 말고 바다산업', '구름상사는 건너뛰고 바다산업', "don't touch 구름상사, do 바다산업", '바다산업 except for 구름상사', "바다산업, not the 구름상사 one", '바다산업 without the 구름상사', 'ignore 구름상사 and do 바다산업']) {
    const route = on(words)
    assert.deepEqual([route.status, route.reason], ['choose', 'multiple'], words)
    assert.deepEqual(route, off(words), words)
  }
  for (const words of ['구름상사랑 바다산업 둘 다 그만큼 줄여 줘', '구름상사와 바다산업 견적을 염두에 넣어 줘', '구름상사, 바다산업 모두 고쳐 줘', '구름상사랑 바다산업 나중에 볼 수 있게 정리해 줘', '구름상사랑 바다산업 지난번처럼 해 줘', '구름상사랑 바다산업 견적을 지난번에 보낸 양식 참고해서 정리해 줘', '구름상사와 바다산업 견적을 이번 주에 정리해 줘. 급한 건 말고 천천히', 'do both 구름상사 and 바다산업', '구름상사와 바다산업을 비교해 줘']) assert.equal(on(words).status, 'multi', words)
})

test('what the person picked, a reply, a correction, a project taken back and attached cards come first, as before', () => {
  const words = '구름상사랑 바다산업 둘 다 납기 정리해 줘'
  for (const more of [{ manualChoice: { kind: 'project', projectId: 'p-sea' } }, { manualChoice: { kind: 'none' } }, { replyProjectId: 'p-duct' }, { entrusted: [panel, duct], withdrawn: [sea] },
    { text: '이건 구름상사 바다산업 건이야', lastUserMessage: { text: '납기 알려 줘', projectId: 'p-panel', threadId: 't', messageId: 'm' } },
    { text: '이거 봐 줘', attachedCards: [{ projectId: 'p-sea' }, { projectId: 'p-duct' }] }]) assert.deepEqual(on(words, more), off(words, more), JSON.stringify(more))
})

test('without the switch two names are a question, whatever else is passed, and no answer has a new field', () => {
  const words = '구름상사랑 바다산업 둘 다 납기 정리해 줘'
  const before = { status: 'choose', project: null, source: 'text', showLine: false, lineText: '', candidates: [sea, duct], reason: 'multiple', reask: null }
  for (const more of [{}, { multiEnabled: false }, { multiEnabled: undefined }, { multiEnabled: 'on' }, { multiEnabled: 1 }, { excludedProjectIds: ['p-sea'] }]) assert.deepEqual(off(words, more), before, JSON.stringify(more))
})
