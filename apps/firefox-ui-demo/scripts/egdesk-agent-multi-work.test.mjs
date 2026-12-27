// Two tasks of one Agent at the same time (flag EGDESK_AGENT_MULTI_SEARCH, provisional name; design 3.6 and 4.4): the line that names every project a message goes to, and "stop that" while more than one is at work.
// What must never happen: a task stopped that was not meant, and a line above the composer that differs from the one before while a message goes to one project.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AGENT_PROJECT_ROUTE_TEXT as text, detectRunningStopIntent, resolveAgentMessageProject } from '../overlay/resources/EGDeskAgentProjectRoute.sys.mjs'
import { projectRouteBar, runningStopChooser } from '../overlay/resources/EGDeskAgentProjectRouteView.sys.mjs'
import { all, assertPressable, BROWSER_GLOBALS, buttons, byTestId, classes, codeOnly, el, icon, key, press, spoken, withClass, words } from './egdesk-agent-view.support.mjs'

const panel = { projectId: 'p-panel', title: '하늘테크 제어반' }, wiring = { projectId: 'p-wiring', title: '하늘테크 배선' }, sea = { projectId: 'p-sea', title: '바다산업' }, duct = { projectId: 'p-duct', title: '구름상사 덕트' }
const entrusted = [panel, wiring, sea, duct]
const room = (project, id = `t-${project?.projectId ?? 'plain'}`, more = {}) => ({ id, title: '대화', project, ...more })
const stop = (words, running, more) => detectRunningStopIntent(words, running.map(one => Object.hasOwn(one, 'id') ? one : room(one)), entrusted, more)
const target = project => ({ kind: 'target', threadId: `t-${project.projectId}`, projectId: project.projectId, title: project.title, roomTitle: '대화' })
const ids = found => found.candidates.map(one => one.threadId)

// ---- "stop that"

test('one task at work: a plain word to stop is meant for it', () => {
  for (const said of ['그만', '그만!', '그만해', '그만해 줘', '그만해주세요', '그만 하자', '이제 그만', '그만둬', '그만 둬', '그만 좀 해', '그건 그만하고', '그거 그만', '그만해도 돼', '멈춰', '멈춰 줘', '멈춰줘요', '잠깐 멈춰', '지금 하는 거 멈춰', '하던 일 멈춰 주세요', '멈추세요', '멈춰 줄래?', '멈춰 줄 수 있어?',
    '중단', '중단해', '중단해 줘', '작업 중단해 주세요', '중지', '중지해 줘', '그 작업 중지', '취소', '취소해 줘', '그거 취소해 주세요', '정지', '일시정지', '일시 정지해 줘', '작업 중지 시켜 줘', '그만 그거', '그만해 그 작업', '스톱', 'stop', 'Stop it.', 'STOP', 'please stop', 'cancel', '아니 그만', '그만 그만', '그만 🙏', '다 멈춰', '모두 중지', '멈춰'.normalize('NFD'), '  그만  \n']) {
    assert.deepEqual(stop(said, [sea]), target(sea), said)
  }
})

test('nothing at work, or no word to stop: an ordinary message', () => {
  for (const running of [[], null, undefined, 'x', [null, {}, { id: '' }]]) assert.equal(detectRunningStopIntent('그만', running, entrusted), null)
  for (const said of ['', '  ', null, undefined, 3, '납기 알려 줘', '바다산업 납기 알려 줘', '계속해', '좋아', '됐어', '잠깐', '그거', '바다산업', '줘']) assert.equal(stop(said, [sea]), null, String(said))
})

test('words that only hold a word to stop are work, not a stop: nothing is stopped by them', () => {
  for (const said of [
    '그만두고 새로 시작', '그만두고 새로 시작해 줘', '멈추고 다시 해 줘', '중단하고 처음부터 다시', '취소하고 다시 보내 줘', // something else is to follow
    '그건 그만하고 바다산업 납기 알려 줘', '그만하고 구름상사 견적부터 봐 줘', '바다산업은 그만하고 하늘테크 제어반 납기 알려 줘', '멈춰. 그리고 납기 알려 줘', '그만, 이제 메일 써 줘',
    '이 일은 그만하고 저 일 해', '그만하고 바다산업', '그건 그만하고 바다산업 해 줘', '그만 하고 그거 해 줘', '멈추고 바다산업부터', '그만. 이거 해 줘', '그만, 바다산업 해 줘', '중지하고 이 작업 부탁해', // the same, said in small words only
    '발주 취소해 줘', '바다산업 발주 취소해 줘', '바다산업 계약 중단', '바다산업에 취소해 줘', '바다산업 공사 중지 공문 써 줘', '중지 버튼 만들어 줘', '취소선 그어 줘', '취소 수수료 알려 줘', '중단된 작업 이어서 해 줘', '정지 화면 넣어 줘', '회의 취소', '3번 취소', '예약 취소해 줘', // the word belongs to the work
    '그만하지 마', '멈추지 마', '멈추지 말고 계속해', '중단하지 말아 줘', '취소 말고', '그만두지 말아 줘', '안 멈춰', '왜 멈춰', '못 멈춰', // the opposite, or a complaint
    '멈췄어', '중단됐어?', '취소됐어', '그만?', '취소?', '멈출까?', '그만해도 돼?', '취소할까', '그만한 게 없네', '그만큼 줄여 줘', '이만큼 그만큼', '"그만"이라고 써 줘', '그만이라는 말 빼 줘', // told, or asked
    'do not stop', "don't stop", 'stop the 바다산업 invoice', 'non-stop', 'stopwatch', 'cancel the order', 'unstoppable']) {
    for (const running of [[sea], [sea, panel]]) assert.equal(stop(said, running), null, said)
  }
})

test('what is said after the word to stop turns it into something else: told that it is done, denied, or on to the next thing', () => {
  for (const said of [
    '취소 됐어', '취소 됐어요', '중단 됐어', '중단 됐어요', '중지 됐어', '그만 됐어', '바다산업 작업 취소 됐어', '취소 아냐', '그만 아냐', '중지 아냐', '취소 아니', '그만 아니', '중지 취소', '중단 취소해 줘', '바다산업 취소 됐어, 이제 그만', '취소 말고 이거 멈춰', // done, or no
    '그건 그만. 바다산업부터', '그건 그만해. 바다산업부터', '그만 됐고 바다산업', '그만, 이제 바다산업', '그건 그만하자 이제 바다산업', '그건 그만. 바다산업', '그건 그만\n바다산업', '그만해, 이거부터', '그만 빨리 바다산업', '그만 일단 바다산업', '멈춰 지금 바다산업', '그만 그거 바다산업', '그만 바다산업 이제', '그만 바다산업 지금', '그만. 해 줘', '그만, 빨리 해 줘', '그만 빨리 해 줘', '그만. 바다산업 부탁해', // the next thing
    '취소 건', '바다산업 취소 건', '바다산업 작업 취소 건', '바다산업 취소 작업', '중지 작업', '취소 부탁한 거', '중단 시킨 작업']) { // a thing that is called so
    for (const running of [[sea], [sea, panel]]) assert.equal(stop(said, running), null, said)
  }
})

test('first this, then stop: what is at work is to be finished, so it goes on', () => {
  for (const said of ['이것만 하고 그만', '이거 하고 멈춰', '하던 거 하고 그만해', '하던 일만 하고 중지', '다 하고 멈춰', '빨리 하고 그만', '바다산업만 하고 그만', '바다산업부터 하고 그건 그만', '바다산업 하고 그건 그만', '바다산업하고 그건 그만', '바다산업 하자, 그건 그만', '바다산업 해 줘 그건 그만', '바다산업 부탁해, 그건 그만', '바다산업부터, 그건 그만', '이거부터, 그건 그만']) {
    for (const running of [[sea], [sea, panel]]) assert.equal(stop(said, running), null, said)
  }
  for (const said of ['하고 있는 거 멈춰', '지금 하고 있는 일 그만', '여기까지만 하고 그만', '여기까지 하고 멈춰', '바다산업부터 멈춰', '그거부터 그만해 줘', '취소 빨리 해 줘', '중단 바로 해 줘', '그만해 지금 하는 거', '취소 방금 보낸 거', '취소 이 작업', '중지 부탁드려요', '그만, 부탁해요', '그만, 여기까지', '멈춰 지금 당장', '취소 취소', 'stop the work now please']) assert.deepEqual(stop(said, [sea]), target(sea), said)
})

test('a name that can be the one to stop or the next to do: ask, whichever is at work', () => {
  for (const said of ['그만. 바다산업', '그만해, 바다산업', '그만해\n바다산업', '그만 바다산업', '그만해 바다산업, 구름상사', '이제 바다산업, 그건 그만', '바다산업 빨리 그건 그만', '바다산업 아니 구름상사 멈춰', '바다산업은 됐고 구름상사 그만', '바다산업 하고 구름상사 멈춰', '그건 그만, 바다산업도 그만']) {
    for (const running of [[sea], [panel], [sea, panel]]) assert.deepEqual([stop(said, running)?.kind, stop(said, running)?.candidates?.length], ['choose', running.length], said)
  }
  assert.deepEqual(stop('바다산업 그만, 구름상사도 그만', [sea, panel]), target(sea), 'said to stop twice: both are meant')
  assert.deepEqual(ids(stop('바다산업 그만, 구름상사도 그만', [sea, duct, panel])), ['t-p-sea', 't-p-duct'])
  assert.deepEqual(ids(stop('바다산업하고 구름상사 멈춰', [sea, duct, panel])), ['t-p-sea', 't-p-duct'])
  assert.deepEqual(stop('바다산업, 그만!', [sea, panel]), target(sea))
})

test('two at work and no name: nothing is stopped, it is asked which', () => {
  for (const said of ['그만', '그건 그만하고', '멈춰 줘', '취소', '둘 다 멈춰', '둘다 그만', '모두 중지해 줘', '하던 거 그만', 'stop']) {
    const found = stop(said, [panel, sea])
    assert.deepEqual(found, { kind: 'choose', candidates: [panel, sea].map(project => { const { kind, ...rest } = target(project); return rest }) }, said)
  }
  assert.deepEqual(ids(stop('그만', [panel, sea, duct])), ['t-p-panel', 't-p-sea', 't-p-duct'])
})

test('a name in the words: that task and no other', () => {
  for (const said of ['바다산업 그만', '바다산업은 그만해 줘', '바다산업 건 멈춰', '바다산업 쪽은 중지', '바다산업 작업 중단해 주세요', '그만해 바다산업', '바다산업 그만 하고', '바다산업에서 하던 거 멈춰', '바다산업만 멈춰', '바다산업 프로젝트 중지', '바다산업 취소해 줘', 'stop 바다산업', '바다산업'.normalize('NFD') + ' 그만']) {
    for (const running of [[sea], [panel, sea], [panel, sea, duct]]) assert.deepEqual(stop(said, running), target(sea), said)
  }
  assert.deepEqual(stop('제어반 멈춰', [panel, wiring]), target(panel), 'the part of the name that is its own')
  assert.deepEqual(stop('하늘테크 배선 그만', [panel, wiring]), target(wiring))
})

test('a name whose task is not at work stops nothing, above all not the one that is', () => {
  assert.deepEqual(stop('구름상사 그만', [sea]), { kind: 'idle', projects: [duct] })
  assert.deepEqual(stop('구름상사 그만', [sea, panel]), { kind: 'idle', projects: [duct] })
  assert.deepEqual(stop('하늘테크 멈춰', [sea]), { kind: 'idle', projects: [panel, wiring] })
  assert.equal(stop('대한정밀 그만', [sea]), null, 'a name nobody knows')
  assert.match(text.stopIdle(['구름상사 덕트']), /구름상사 덕트/)
})

test('a word two projects share: the one at work, or a question when both are', () => {
  assert.deepEqual(stop('하늘테크 그만', [panel, sea]), target(panel))
  assert.deepEqual(ids(stop('하늘테크 그만', [panel, wiring, sea])), ['t-p-panel', 't-p-wiring'])
})

test('several names: a question about those named, and never one that was not', () => {
  assert.deepEqual(ids(stop('하늘테크 제어반이랑 바다산업 둘 다 멈춰', [panel, sea, duct])), ['t-p-panel', 't-p-sea'])
  assert.deepEqual(ids(stop('하늘테크 제어반 그만, 바다산업도 그만해 줘', [panel, sea, duct])), ['t-p-panel', 't-p-sea'])
  assert.deepEqual(stop('하늘테크 제어반이랑 바다산업 멈춰', [sea, duct]), target(sea))
})

test('a name set aside is never the one that is stopped: ask', () => {
  for (const said of ['바다산업 말고 구름상사 멈춰', '바다산업은 빼고 멈춰', '바다산업 빼고 다 그만', '그거 말고 이거 멈춰']) {
    for (const running of [[sea], [sea, duct]]) assert.deepEqual([stop(said, running).kind, stop(said, running).candidates.length], ['choose', running.length], said)
  }
})

test('talks at work without a project, two in one project, and one whose project was taken back meanwhile', () => {
  const plain = room(null, 't-plain'), second = room(sea, 't-second', { title: '두 번째 대화' }), gone = room({ projectId: 'p-gone', title: '거둔 일' }, 't-gone')
  assert.deepEqual(stop('그만', [plain]), { kind: 'target', threadId: 't-plain', projectId: null, title: text.withoutProject, roomTitle: '대화' })
  assert.deepEqual(ids(stop('그만', [plain, sea])), ['t-plain', 't-p-sea'])
  assert.deepEqual(stop('바다산업 그만', [plain, sea]), target(sea))
  assert.deepEqual(ids(stop('바다산업 그만', [sea, second, plain])), ['t-p-sea', 't-second'], 'which of the two? ask')
  assert.equal(stop('거둔 일 그만', [gone, sea]).threadId, 't-gone')
  assert.deepEqual(stop('그만', [sea, room(sea)]), target(sea), 'the same talk named twice is one')
  assert.equal(stop('그만', [room({ projectId: 'p-sea', title: '옛 이름' }, 't-p-sea')]).title, '바다산업', 'as the project is called now')
  assert.equal(detectRunningStopIntent('그만', [room(sea)], null).kind, 'target')
})

test('called by name first: the Agent is spoken to, not another task', () => {
  for (const said of ['지안아 그만', '지안아, 그만해 줘', '지안 멈춰', '그만해 지안아', '지안 씨 바다산업 그만']) {
    assert.deepEqual(stop(said, [sea], { agentName: '지안' }), target(sea), said)
    assert.equal(stop(said, [sea]), null, said)
  }
  assert.equal(stop('지안이한테 취소하라고 해', [sea], { agentName: '지안' }), null)
  assert.deepEqual(stop('코덱스 (1) 멈춰', [sea], { agentName: '코덱스 (1)' }), target(sea))
})

test('a long or endlessly repeated message is answered at once, and is no wish to stop', () => {
  for (const unit of ['그만 좀 이제 ', '그만 ', '취소 빨리 이제 ', '바다산업 이제 그거 ', '바다산업 그 작업 ', '그만, , ', '지안아 ', ' ']) for (const [lead, end] of [['', '이거부터'], ['그만해 ', '바다산업부터'], ['', '그만 됐어']]) {
    for (const times of [Math.floor(270 / unit.length), 20_000]) assert.equal(stop(lead + unit.repeat(times) + end, [sea], { agentName: '지안' }), null, `${lead}${unit}${end} ${times}`) // a rule that can be read in two ways at each word would never come back from this
  }
  assert.deepEqual(stop(`\n${' '.repeat(5000)}바다산업 그만${'\n'.repeat(5000)}`, [sea, panel]), target(sea), 'what stands around it does not count')
})

test('an Agent and a project that share a name: who is called is not what is stopped', () => {
  for (const [agentName, call] of [['지우', '지우야'], ['지안', '지안아']]) {
    const own = { projectId: 'p-own', title: `${agentName} 제어반` }, known = [own, sea]
    const heard = (said, ...running) => detectRunningStopIntent(said, running.map(project => room(project)), known, { agentName })
    for (const said of [`${call} 그만`, `${call}, 그만해 줘`, `${agentName} 씨 그만`, `${agentName}씨 그만`, `${agentName}님 멈춰`, `그만해 ${call}`, `${call} ${call} 그만`, `${call} 그만해 ${call}`]) {
      assert.deepEqual(ids(heard(said, own, sea)), ['t-p-own', 't-p-sea'], said)
      for (const only of [own, sea]) assert.deepEqual(heard(said, only), target(only), said)
    }
    for (const said of [`${call} 바다산업 그만`, `${agentName} 씨 바다산업 그만`, `바다산업 그만해 ${call}`]) {
      assert.deepEqual(heard(said, own, sea), target(sea), said)
      assert.deepEqual(heard(said, own), { kind: 'idle', projects: [sea] }, said)
    }
    for (const said of [`${agentName} 그만`, `${agentName}이 그만`, `${call} ${agentName} 그만`]) { // the Agent, or its project?
      assert.deepEqual(ids(heard(said, own, sea)), ['t-p-own', 't-p-sea'], said)
      assert.deepEqual(ids(heard(said, sea)), ['t-p-sea'], said)
      assert.deepEqual(heard(said, own), target(own), `${said}: the same task either way`)
    }
    assert.deepEqual(ids(heard(`${agentName} 바다산업 그만`, own, sea)), ['t-p-own', 't-p-sea'])
    for (const said of [`${agentName} 제어반 그만`, `${call} ${agentName} 제어반 그만`]) {
      assert.deepEqual(heard(said, own, sea), target(own), said)
      assert.deepEqual(heard(said, sea), { kind: 'idle', projects: [own] }, said)
    }
  }
  for (const title of ['지안 씨 댁 공사', '지안 씨 작업', '지안 작업']) {
    const house = { projectId: 'p-house', title }
    assert.deepEqual(detectRunningStopIntent(`${title} 그만`, [room(house), room(sea)], [house, sea], { agentName: '지안' }), target(house), 'the whole name of a project is no call')
  }
  for (const said of ['지안아 지안아 그만', '지안아 그만해 지안아']) assert.deepEqual(stop(said, [sea], { agentName: '지안' }), target(sea), said)
})

test('a project called after a word to stop does not stop anything by being named', () => {
  const odd = { projectId: 'p-odd', title: '취소 접수' }
  assert.equal(detectRunningStopIntent('취소 접수', [room(odd)], [odd, sea]), null)
  assert.equal(detectRunningStopIntent('취소 접수 정리해 줘', [room(odd)], [odd, sea]), null)
  assert.equal(detectRunningStopIntent('취소 접수 멈춰', [room(odd), room(sea)], [odd, sea]).threadId, 't-p-odd')
})

// ---- the line above the composer

const route = (words, more = {}) => resolveAgentMessageProject({ entrusted, text: words, multiEnabled: true, ...more })
const before = ({ route, open = false, onChange }) => route?.showLine === true && route.lineText ? el('div', { class: 'egd-codex-projects-send', role: 'status', data: { testid: 'chat-agent-project-route', source: route.source || '', status: route.status || '' } },
  el('span', { class: 'egd-codex-projects-send-text', title: route.blockText || null }, route.lineText),
  el('button', { type: 'button', class: 'egd-codex-projects-send-change', 'aria-haspopup': 'menu', 'aria-expanded': String(Boolean(open)), data: { testid: 'chat-agent-project-change', focusKey: 'agent-project-change' }, onclick: onChange }, text.change)) : null
const plain = node => node && JSON.parse(JSON.stringify(node)) // without the functions

test('a message for one project, or none: the line is drawn exactly as before', () => {
  const one = { projectId: 'p-sea', title: '바다산업' }
  for (const [made, open] of [[route('바다산업 납기 알려 줘'), false], [route('바다산업 납기 알려 줘'), true], [route('구름상사랑 바다산업 납기', { excludedProjectIds: ['p-duct'] }), false], [route('안녕', { manualChoice: { kind: 'none' } }), false],
    [route('바다산업 봐 줘', { entrusted: [panel], withdrawn: [one] }), false], [route('하늘테크 봐 줘'), false], [route('안녕', { previousProjectId: 'p-sea' }), false], [null, false], [{ status: 'multi', projects: [sea], showLine: true, lineText: 'x' }, false], [{ status: 'multi', showLine: true, lineText: 'x' }, false]]) {
    const options = { route: made, open, onChange() {}, onExclude() {} }
    assert.deepEqual(plain(projectRouteBar({ el, icon }, options)), plain(before(options)), made?.status)
  }
  let changed = 0
  press(buttons(projectRouteBar({ el }, { route: route('바다산업 봐 줘'), onChange: () => changed++ }))[0])
  assert.equal(changed, 1)
})

test('a message for several projects: each stands there by name with its own way out, and the line says what happens', () => {
  const out = [], bar = projectRouteBar({ el }, { route: route('구름상사랑 바다산업, 하늘테크 제어반 납기 알려 줘'), onChange() {}, onExclude: id => out.push(id) })
  assert.deepEqual([bar.props.data.testid, bar.props.data.status, bar.props.role], ['chat-agent-project-route', 'multi', 'status'])
  assert.deepEqual(byTestId(bar, 'chat-agent-project-target').map(chip => [chip.props.data.projectId, words(withClass(chip, 'egd-codex-multi-target-name')[0])]), [['p-panel', '하늘테크 제어반'], ['p-sea', '바다산업'], ['p-duct', '구름상사 덕트']])
  assert.match(words(bar), /일로 각각 보내요/)
  const removes = byTestId(bar, 'chat-agent-project-exclude')
  assert.deepEqual(removes.map(spoken), ['하늘테크 제어반에는 보내지 않기', '바다산업에는 보내지 않기', '구름상사 덕트에는 보내지 않기'])
  assert.equal(new Set(buttons(bar).map(button => button.props.data.focusKey)).size, 4, 'each keeps the keyboard through a redraw')
  const ev = press(removes[1])
  assert.deepEqual([out, ev.done.stopped], [['p-sea'], true])
  assert.deepEqual(byTestId(bar, 'chat-agent-project-change').map(words), [text.change], 'one project for all of it can still be picked')
  assertPressable(bar, button => classes(button).includes('egd-codex-projects-send-change')) // 44 by 24 in the style sheet since step 2
  for (const node of all(bar)) for (const name of classes(node)) assert.match(name, /^egd-codex-(?:multi-|projects-send)/, name)
})

test('a project that was taken out can be put back, and only then does the line have one thing more', () => {
  const back = [], options = made => ({ route: made, onChange() {}, onExclude() {}, onInclude: ids => back.push(ids) })
  for (const made of [route('바다산업 납기 알려 줘'), route('안녕', { manualChoice: { kind: 'none' } }), route('구름상사랑 바다산업 납기'), route('구름상사랑 바다산업 납기', { multiEnabled: false, excludedProjectIds: ['p-duct'] }), { ...route('바다산업 봐 줘'), excludedProjects: [] }, { ...route('바다산업 봐 줘'), excludedProjects: null }]) {
    const { onInclude, ...without } = options(made)
    assert.deepEqual(plain(projectRouteBar({ el }, options(made))), plain(projectRouteBar({ el }, without)), made.status)
    if (made.status !== 'multi') assert.deepEqual(plain(projectRouteBar({ el }, options(made))), plain(before(without)), made.status)
  }
  for (const [said, out, names] of [['구름상사랑 바다산업 납기', ['p-duct'], '구름상사 덕트'], ['구름상사랑 바다산업, 하늘테크 제어반 납기', ['p-duct', 'p-sea'], '바다산업, 구름상사 덕트'], ['구름상사랑 바다산업, 하늘테크 제어반 납기', ['p-duct'], '구름상사 덕트']]) {
    const made = route(said, { excludedProjectIds: out }), bar = projectRouteBar({ el }, options(made)), [button, ...more] = byTestId(bar, 'chat-agent-project-include')
    assert.deepEqual([words(button), spoken(button), more.length], ['다시 넣기', `다시 넣기: ${names}`, 0])
    assert.equal(press(button).done.stopped, true)
    assert.deepEqual(new Set(back.at(-1)), new Set(out))
    assert.equal(route(said, { excludedProjectIds: out.filter(id => !back.at(-1).includes(id)) }).projects.length, out.length + (made.projects?.length ?? 1), 'all of them again')
    assertPressable(bar, one => classes(one).includes('egd-codex-projects-send-change'))
    assert.equal(new Set(buttons(bar).map(one => one.props.data.focusKey)).size, buttons(bar).length)
    for (const node of all(bar)) for (const name of classes(node)) assert.match(name, /^egd-codex-(?:multi-|projects-send)/, name)
  }
  assert.equal(byTestId(projectRouteBar({ el }, { route: route('구름상사랑 바다산업 납기', { excludedProjectIds: ['p-duct'] }), onChange() {} }), 'chat-agent-project-include').length, 0, 'no button that does nothing')
})

// ---- which one is to be stopped

const chooser = (projects, more = {}) => {
  const log = [], node = runningStopChooser({ el, icon }, { candidates: stop('그만', projects)?.candidates ?? projects, onStop: threads => log.push(threads), onClose: () => log.push('closed'), ...more })
  return { node, log }
}

test('which one: every task by its name, both at once, and a way to stop none', () => {
  const { node, log } = chooser([panel, sea])
  assert.deepEqual([node.props.role, node.props['aria-label'], words(withClass(node, 'egd-codex-projects-pick-head')[0])], ['dialog', '어느 일을 멈출까요?', '어느 일을 멈출까요?'])
  assert.deepEqual(buttons(node).map(words), ['하늘테크 제어반', '바다산업', '둘 다', '닫기'])
  assert.deepEqual(buttons(node).map(spoken), ['하늘테크 제어반 멈추기', '바다산업 멈추기', '둘 다 멈추기', '닫기'])
  assert.deepEqual(log, [], 'drawing it stops nothing')
  for (const button of buttons(node)) assert.equal(press(button).done.stopped, true)
  assert.deepEqual(log, [['t-p-panel'], ['t-p-sea'], ['t-p-panel', 't-p-sea'], 'closed'])
  assertPressable(node)
  assert.equal(new Set(buttons(node).map(button => button.props.data.focusKey)).size, 4)
})

test('three or more: 모두 멈추기; one: only itself; none: nothing to ask', () => {
  const { node, log } = chooser([panel, sea, duct])
  assert.deepEqual(buttons(node).map(words), ['하늘테크 제어반', '바다산업', '구름상사 덕트', '모두 멈추기', '닫기'])
  press(byTestId(node, 'chat-agent-stop-all')[0])
  assert.deepEqual(log, [['t-p-panel', 't-p-sea', 't-p-duct']])
  const alone = stop('그거 말고 이거 멈춰', [sea]).candidates
  assert.deepEqual(buttons(runningStopChooser({ el }, { candidates: alone, onStop() {}, onClose() {} })).map(words), ['바다산업', '닫기'])
  for (const candidates of [[], undefined, null]) assert.equal(runningStopChooser({ el }, { candidates, onStop() {}, onClose() {} }), null)
})

test('two talks of one project are told apart by their own names', () => {
  const candidates = stop('그만', [room(sea, 'a', { title: '납기 문의' }), room(sea, 'b', { title: '견적 정리' }), room(panel, 'c', { title: '도면' })]).candidates
  const node = runningStopChooser({ el }, { candidates, onStop() {}, onClose() {} })
  assert.deepEqual(buttons(node).slice(0, 3).map(spoken), ['바다산업 납기 문의 멈추기', '바다산업 견적 정리 멈추기', '하늘테크 제어반 멈추기'])
  assert.deepEqual(withClass(node, 'egd-codex-projects-pick-meta').map(words), ['납기 문의', '견적 정리'])
})

test('keyboard: Esc stops nothing, Tab stays inside, arrows go round, and a syllable on its way keeps its keys', () => {
  const { node, log } = chooser([panel, sea]), [first, second, both, close] = buttons(node)
  const esc = key(node, 'Escape', { at: first })
  assert.deepEqual([log, esc.prevented, esc.stopped], [['closed'], true, true])
  assert.equal(key(node, 'Tab', { at: close }).focused, first)
  assert.equal(key(node, 'Tab', { at: first, shiftKey: true }).focused, close)
  assert.equal(key(node, 'Tab', { shiftKey: true }).focused, close, 'from the box itself')
  for (const [at, more] of [[first, {}], [both, {}], [close, { shiftKey: true }]]) assert.deepEqual(key(node, 'Tab', { at, ...more }), { focused: null, prevented: false, stopped: false }, 'the browser goes on by itself')
  assert.deepEqual([key(node, 'ArrowDown', { at: first }).focused, key(node, 'ArrowUp', { at: first }).focused, key(node, 'ArrowDown').focused, key(node, 'Home', { at: both }).focused, key(node, 'End', { at: second }).focused], [second, close, first, first, close])
  for (const held of [{ isComposing: true }, { keyCode: 229 }]) for (const name of ['Escape', 'Tab', 'ArrowDown']) assert.deepEqual(key(node, name, { at: close, ...held }), { focused: null, prevented: false, stopped: false })
  assert.equal(log.length, 1)
  assert.equal(node.props.tabindex, '-1')
})

test('the modules touch no browser globals and say what the design says', () => {
  for (const file of ['EGDeskAgentProjectRoute.sys.mjs', 'EGDeskAgentProjectRouteView.sys.mjs']) assert.doesNotMatch(codeOnly(fs.readFileSync(new URL(`../overlay/resources/${file}`, import.meta.url), 'utf8')), BROWSER_GLOBALS, file)
  assert.deepEqual([text.stopTitle, text.stopBoth, text.stopAll], ['어느 일을 멈출까요?', '둘 다', '모두 멈추기'])
})
