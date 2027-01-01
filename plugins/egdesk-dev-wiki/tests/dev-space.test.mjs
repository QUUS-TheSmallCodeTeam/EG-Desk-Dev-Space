// 어느 엔진이 어느 작업 폴더에서 시작해도 지금 상태를 같은 자리에서 받는지 본다.
// 재고 적는 앱 모듈은 약속한 두 함수만 가진 가짜로 바꾼다. 진짜 기기를 재거나 실제 온톨로지에 쓰지 않는다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { asksAhead, asksState } from '../src/dev-space.mjs'
import { loadCatalog } from '../src/indexer.mjs'
import { storagePaths } from '../src/schema.mjs'
import { decisionAnswers, decisionBridge, hookRunner, installed, mcpClient, optionFor, PLUGIN_ROOT, t3Citation } from './helpers.mjs'

const MODULE = 'apps/firefox-ui-demo/helper/egdesk-ontology-dev-space.mjs'
const FAKE = `
import fs from 'node:fs'
import path from 'node:path'
export async function refreshDevSpace({ env, root, now, maxAgeMs, budgetMs }) {
  const file = name => path.join(env.EGDESK_DATA_DIR, name)
  if (!fs.existsSync(file('view.json'))) return { view: null, measured: false, recorded: false }
  const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'))
  const bound = Object.keys(env).filter(key => key.startsWith('EGDESK_DEV_WIKI_ONTOLOGY'))
  fs.appendFileSync(file('calls.jsonl'), JSON.stringify({ root, maxAgeMs, budgetMs, bound }) + '\\n')
  const view = read('view.json')
  if (now - Date.parse(view.measuredAt) <= maxAgeMs) return { view, measured: false, recorded: false }
  const plan = read('plan.json')
  if (plan.fail) throw new Error('재지 못함')
  if (plan.hang) await new Promise(resolve => setTimeout(resolve, 60_000))
  const next = { ...view, ...plan.next, measuredAt: new Date(now).toISOString() }
  if (env.EGDESK_DEV_WIKI_READONLY !== 'on') fs.writeFileSync(file('view.json'), JSON.stringify(next))
  return { view: next, measured: true, recorded: true }
}
export function describeDevSpace(view, { now, max, query, more = [] }) {
  return ['이지데스크 지금 상태 (' + view.measuredAt + '에 잼)', .../어제/.test(query) ? ['- 어제 커밋 3개: 종이를 접는다'] : [],
    ...view.parts.map(part => '- ' + part.label + ': ' + [part.version, part.state].filter(Boolean).join(', ')), ...more].join('\\n').slice(0, max)
}
`
const part = (key, label, version, state = '켜져 있음') => ({ key, label, layer: 'virtual', state, version, since: null, note: '' })
const minutesAgo = n => new Date(Date.now() - n * 60_000).toISOString()

/** 플러그인이 든 저장소에 가짜 모듈과 앱의 자료 폴더를 둔다. set은 다음에 잴 값을 정한다. */
function space(options) {
  const repo = installed(options)
  const command = path.join(repo.plugin, 'bin', 'egdesk-dev-wiki')
  const data = name => path.join(repo.env.EGDESK_DATA_DIR, name)
  fs.mkdirSync(path.dirname(path.join(repo.root, MODULE)), { recursive: true })
  fs.writeFileSync(path.join(repo.root, MODULE), FAKE)
  fs.mkdirSync(repo.env.EGDESK_DATA_DIR, { recursive: true, mode: 0o700 })
  const parts = [part('app', '설치된 앱', '2.4.0'), part('server', '온톨로지 서버', '1.1.0')]
  const put = (name, value) => fs.writeFileSync(data(name), JSON.stringify(value))
  put('view.json', { subject: 'dev-space', measuredAt: minutesAgo(30), parts, changes: [], plans: [], open: [] })
  put('plan.json', {})
  const agy = (event, input = {}, { env = repo.env, cwd = repo.root } = {}) => {
    const { status, stdout, stderr } = spawnSync(command, ['hook-agy', event], { cwd, env, encoding: 'utf8',
      input: JSON.stringify({ conversationId: 'agy-1', hookEventName: event, cwd, workspacePaths: [cwd], ...input }) })
    assert.deepEqual([status, stderr], [0, ''])
    return stdout ? JSON.parse(stdout).injectSteps[0].systemMessage.systemMessage : ''
  }
  return {
    ...repo, command, agy, hook: hookRunner(repo.env, repo.root, command),
    view: () => JSON.parse(fs.readFileSync(data('view.json'), 'utf8')),
    calls: () => fs.readFileSync(data('calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    set: next => put('plan.json', next),
    /** 다른 작업자가 방금 재어 적은 값. */
    move(key, next) {
      const view = JSON.parse(fs.readFileSync(data('view.json'), 'utf8'))
      put('view.json', { ...view, measuredAt: new Date().toISOString(), parts: view.parts.map(item => item.key === key ? { ...item, ...next } : item) })
    },
    age: minutes => put('view.json', { ...JSON.parse(fs.readFileSync(data('view.json'), 'utf8')), measuredAt: minutesAgo(minutes) }),
  }
}
const HEAD = /^이지데스크 지금 상태 \([-\dT:.]+Z에 잼\)\n- 설치된 앱: 2\.4\.0, 켜져 있음\n- 온톨로지 서버: 1\.1\.0, 켜져 있음/
const ANY = /이지데스크 지금 상태|이지데스크 개발 공간|이지데스크 상태/
const STATE_QUESTION = '온톨로지 서버 지금 돌아가고 있어?'
const OTHER = '카드 모서리를 조금 더 둥글게 바꿔 줘.'

const pageQuestions = () => {
  const folder = path.join(PLUGIN_ROOT, 'tests', 'fixtures', 'page-questions')
  return fs.readdirSync(folder).filter(name => name.endsWith('.json')).flatMap(name => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')))
}

test('state questions name what runs, ask whether a fix landed, or ask nothing else', () => {
  for (const text of [STATE_QUESTION, '온톨로지 지금 됨? 몇 퍼센트??', '온톨로지 되고 있냐', '온톨로지가 구동되고 있어?', '온톨로지 열려 있나', '온톨로지에 뭐가 적혀 있어?', '온톨로지 어때?', '이제 온톨로지 쓸 수 있어?', '플러그인 설치는 t3에?',
    '훅은?', '훅 붙었냐', '훅은 잘 걸려 있어?', '훅은 언제 만들었어?', '제미나이가 훅이 없어?', '클로드랑 코덱스 훅 둘 다 붙어 있어?', '아까 켠 훅의 판단 모델이 안 돌아가냐고', '플러그인이 창마다 따로 동작 안 하고 있잖아 그치?', '온톨로지는 약속한 기능을 다 구현했어?',
    '서버 죽었냐', '서버 죽었어', '서버 왜 자꾸 죽어?', '앱이 왜 안 열려?', '이지데스크가 안 켜져', '이지데스크 켜졌냐', '플러그인 최신이야?', '온톨로지 서버 좀 켜 줘', '이지데스크 현황 보고', '지금 이지데스크 설명해 줘',
    '새 거로 깔렸어?', '카드 모서리 고친 거 설치됐어?', '카드 고친 거 main에 들어갔어?', '업데이트 됐어?', '설치된 버전이 뭐야?', '현재 어떤 판이 깔려 있나요?', '판이 언제 바뀌었어?', '화면이 왜 그대로야', '왜 화면이 예전 거야?', 'which version is installed?', 'is the server up?',
    '지금 어디까지 됐어?', '어디까지 했어?', '현황 알려 줘', '지금 상태 정리해 줘', '예전에는 어떤 상태였어?', '앞으로 뭐 할 계획이야?', '다음 뭐 하면 돼?', '지금 뭐가 켜져 있어?', '지금 이 맥에 뭐가 돌고 있어?', '어제부터 뭐가 달라졌어?', '고친 거 이제 되나?', '이제 뭐 남았어?', '다 됐어?']) assert.equal(asksState(text), true, text)
  // 임자가 없거나, 그래도 되는지와 하는 법을 묻거나, 만들 것을 말한다.
  for (const text of [OTHER, '상태 표시줄 글자를 키워 줘.', '버전 비교 함수를 만들어 줘.', '판단 기준이 뭐야?', '이 함수 이름을 뭐로 할까?', '서버 코드를 정리해.', '설치 문서를 고쳐 줘.', '서버 이름을 뭐로 할까?', '로딩 상태를 막대로 보여 줘', '화면 문구 봐 줘',
    '게시판은 어디에 있어?', '열려 있는 카드를 닫아 줘.', '구동 방식 문서를 써 줘.', '이 문단은 뭐가 달라 보여?', '고마워', '', '왜 안 돼?', '계속 해', '이대로 하면 돼?', '설정 화면을 열어 줘', '사용량 얼마나 남았어?',
    '메뉴가 왜 안 열려?', '채팅 입력창에서 한글 입력이 왜 안 돼?', '메모를 다른 보드로 옮기는 게 왜 안 돼?', '녹화 중에 마이크가 켜져?', '집중 보기에서 Esc가 왜 안 돼?', '초대를 수락했는데 보드가 왜 안 열려?',
    ':has() 쓰면 안 돼?', 'CSS에서 has를 그대로 써도 돼?', '훅에서 비밀값을 지워도 돼?', '서버에 파일을 올려도 돼?', '훅에 마감 중단을 넣어도 돼?', '서버가 꺼지면 카드가 어떻게 보여야 해?', '창을 새로 열면 최신 서버가 붙어?',
    '훅이 뭐야?', '훅 어디 있어?', '서버 로그 어디 있어?', '온톨로지 지도에서 점을 누르면 뭐가 보여?', '위키에 그 결정이 적혀 있어?', '위키 쪽은 어떤 순서로 골라?', '온톨로지 카드 화면을 열어 봐',
    '위키를 왜 만들었는데?', '온톨로지는 뭐 때문에 만들었어?', '앱을 왜 파이어폭스로 만들었어?', '플러그인은 무엇 하러 만들었나']) assert.equal(asksState(text), false, text)
  assert.equal(asksState(`${OTHER} ${STATE_QUESTION}`), true, '여러 가지를 함께 말해도 상태를 묻는 문장이 있으면 상태를 준다')
  assert.deepEqual([asksAhead('다음 뭐 하면 돼?'), asksAhead('서버 죽었냐')], [true, false])
})

test('none of the questions the wiki pages answer is taken for a state question', () => {
  const questions = pageQuestions()
  assert.ok(questions.length > 200)
  assert.deepEqual(questions.filter(({ query }) => asksState(query)).map(({ query }) => query), [])
})

test('the state is only added in front of the chosen pages, whoever chose them', async t => {
  const { hook, env, root, command } = space()
  let n = 0
  const ask = (prompt, run = hook) => run('UserPromptSubmit', { prompt, session_id: `added-${++n}` })
  // 화면 버그를 물으면 그 화면의 쪽이 온다. 켜짐 상태가 그 자리를 차지하지 않는다.
  const bug = ask('채팅 입력창에서 한글 입력이 왜 안 돼?')
  assert.match(bug, /\[rule\/native-chat-composer, \d+판\]/)
  assert.doesNotMatch(bug, ANY)
  const both = ask('온톨로지 서버 켜져 있어? 채팅 입력창에서 한글 입력이 왜 안 돼?')
  assert.match(both, HEAD)
  assert.match(both, /\[rule\/native-chat-composer, \d+판\]/)
  // 결정 모델이 고른 쪽도 그대로 남는다. 이 물음의 낱말로는 로컬이 고르지 못하는 쪽이다.
  assert.doesNotMatch(ask('서버 죽었냐'), /semantic-zoom/)
  const { title } = loadCatalog().pages.find(page => page.id === 'protocol/semantic-zoom')
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { [body.questions.ask_0 ? 'ask_0' : 'pick_0']: { [optionFor(body, title)]: 0.9 } } }) })
  const modelled = await ask('서버 죽었냐', hookRunner({ ...env, ...bridge.env }, root, command).async)
  assert.ok(bridge.hits.length > 0)
  assert.match(modelled, HEAD)
  assert.match(modelled, /\[protocol\/semantic-zoom, \d+판\]/)
})

test('every start puts the measured state first, inside the engine limits', () => {
  const { hook, agy, calls } = space()
  for (const source of ['startup', 'resume', 'compact', 'clear']) {
    const text = hook('SessionStart', { source })
    assert.match(text, HEAD, source)
    assert.ok(text.length <= 5000, source)
    if (source === 'startup') assert.match(text, /\n\nEG-Desk 개발 위키에서 이 저장소에 늘 적용되는 글이에요/)
  }
  assert.match(agy('SessionStart'), HEAD)
  assert.match(hook('SubagentStart', { agent_id: 'a1', agent_type: 'worker' }), HEAD)
  assert.deepEqual(calls().map(call => call.maxAgeMs), Array(6).fill(0), '시작할 때는 앞 대화가 잰 것을 물려받지 않는다')
})

test('a state question gets the state before the pages chosen for it, and nothing twice', async t => {
  const { hook, agy, calls, env, root, command } = space()
  const wiki = mcpClient(t, { env, cwd: root, command })
  const { data } = await wiki.call('wiki_record_correction', { targetId: 'concept/ontology', area: 'ontology', kind: 'rule', title: '온톨로지 판의 기울기', readWhen: '온톨로지 판을 그릴 때',
    note: '온톨로지의 앞판에는 기울기를 준다.', why: '깊이가 보인다', evidence: { kind: 'said', quote: '앞쪽 판을 살짝 눕혀' }, userMessage: '아니요, 앞쪽 판을 살짝 눕혀 주세요' })
  assert.equal(data.status, 'pending')
  const text = hook('UserPromptSubmit', { prompt: STATE_QUESTION })
  assert.match(text, HEAD)
  assert.match(text, /concept\/ontology/)
  // 방금 준 상태가 그대로면 되풀이하지 않는다. 다시 재기는 한다.
  assert.equal(hook('UserPromptSubmit', { prompt: STATE_QUESTION }), '')
  assert.equal(calls().at(-1).maxAgeMs, 0)
  assert.match(agy('PreInvocation', { invocationNum: 0, lastUserInput: STATE_QUESTION }), HEAD)
  const design = hook('UserPromptSubmit', { session_id: 'design', prompt: '온톨로지의 계층 구조는 어떻고 지금 어디까지 됐어?' })
  assert.match(design, HEAD)
  assert.match(design, /concept\/ontology/)
  assert.match(design, /기울기/)
  assert.ok(design.indexOf('이지데스크 지금 상태') < design.indexOf('concept/ontology'))
})

test('the first message of a conversation does not bring the state of its start again, only what the question adds, in every engine', () => {
  const { hook, agy, env, root, command, set } = space()
  const claude = hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root, command)
  const engines = {
    codex: { start: () => hook('SessionStart', { source: 'startup', session_id: 'codex-1' }), say: prompt => hook('UserPromptSubmit', { prompt, session_id: 'codex-1' }) },
    claude: { start: () => claude('SessionStart', { source: 'startup', session_id: 'claude-1' }), say: prompt => claude('UserPromptSubmit', { prompt, session_id: 'claude-1' }) },
    antigravity: { start: () => agy('SessionStart'), say: lastUserInput => agy('PreInvocation', { invocationNum: 0, lastUserInput }) },
  }
  for (const [engine, { start, say }] of Object.entries(engines)) {
    assert.match(start(), HEAD, engine)
    const text = say(STATE_QUESTION)
    assert.doesNotMatch(text, ANY, engine)
    assert.match(text, /concept\/ontology/, `${engine}: 고른 쪽은 그대로 온다`)
    // 더 물은 것이 있으면 그 줄만 온다.
    assert.match(say('어제랑 뭐가 달라졌어?'), /^앞에 준 이지데스크 상태는 그대로이고, 이 질문에 더 볼 것 \([-\d]+ [\d:]+ KST에 잼\)\n- 어제 커밋 3개: 종이를 접는다(?:\n\n|$)/, engine)
    assert.doesNotMatch(say('어제랑 뭐가 달라졌어?'), /어제 커밋|이지데스크 상태/, engine)
  }
  // 값이 달라졌으면 처음부터 다시 준다.
  set({ next: { parts: [part('app', '설치된 앱', '2.5.0'), part('server', '온톨로지 서버', '1.1.0')] } })
  for (const [engine, { say }] of Object.entries(engines)) assert.match(say(STATE_QUESTION), /^이지데스크 지금 상태.*\n- 설치된 앱: 2\.5\.0, 켜져 있음\n- 온톨로지 서버: 1\.1\.0/, engine)
})

test('세 엔진에서 답의 한 대목을 인용해 상태를 물어도 지금 상태가 오고, 인용한 글에 든 낱말로는 오지 않는다', () => {
  const { hook, agy, env, root, command, set } = space()
  const claude = hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root, command)
  const engines = {
    codex: (event, fields) => hook(event, { session_id: 'codex-1', ...fields }),
    claude: (event, fields) => claude(event, { session_id: 'claude-1', ...fields }),
    antigravity: (event, { prompt }) => (prompt ? agy('PreInvocation', { invocationNum: 0, lastUserInput: prompt }) : agy('SessionStart')),
  }
  const cited = comment => t3Citation([{ text: '서버가 죽었는지 아직 못 봤어요.', comment }])
  for (const [engine, run] of Object.entries(engines)) {
    assert.match(run('SessionStart', { source: 'startup' }), HEAD, engine)
    assert.doesNotMatch(run('UserPromptSubmit', { prompt: cited('이 문장을 짧게 고쳐 줘') }), ANY, engine)
  }
  set({ next: { parts: [part('app', '설치된 앱', '2.4.0'), part('server', '온톨로지 서버', '1.1.0', '꺼져 있음')] } })
  for (const [engine, run] of Object.entries(engines)) {
    assert.match(run('UserPromptSubmit', { prompt: cited('그래서 지금 서버 죽었냐') }), /이지데스크 지금 상태.*\n.*\n- 온톨로지 서버: 1\.1\.0, 꺼져 있음/, engine)
  }
})

test('a state asked again long after says in one line that it is still so', () => {
  const { hook, set, age } = space()
  // 한참 전에 잰 상태를 받은 대화다. 그 사이 값은 그대로다.
  set({ hang: true })
  age(40)
  assert.match(hook('SessionStart', { source: 'startup' }), HEAD)
  set({})
  assert.match(hook('UserPromptSubmit', { prompt: '서버 죽었냐' }), /^앞에 준 이지데스크 상태는 다시 재도 그대로예요 \([-\d]+ [\d:]+ KST에 잼\)\.(?:\n\n|$)/)
  assert.doesNotMatch(hook('UserPromptSubmit', { prompt: '서버 죽었냐' }), ANY)
})

test('a question about right after a change hears the change, however soon it comes', () => {
  const { hook, set } = space()
  assert.match(hook('SessionStart', { source: 'startup' }), HEAD)
  set({ next: { parts: [part('app', '설치된 앱', '2.4.0'), part('server', '온톨로지 서버', '1.1.0', '꺼져 있음')] } })
  assert.match(hook('UserPromptSubmit', { prompt: '서버 죽었냐' }), /^이지데스크 지금 상태.*\n.*\n- 온톨로지 서버: 1\.1\.0, 꺼져 있음/)
  assert.match(hook('SessionStart', { source: 'startup', session_id: 'next' }), /온톨로지 서버: 1\.1\.0, 꺼져 있음/)
})

test('a question about what comes next gets what the person decided with the state, and the other pages only when other work is asked', async t => {
  const { hook, env, root, command } = space()
  const wiki = mcpClient(t, { env, cwd: root, command })
  const say = (title, quote) => wiki.call('wiki_record_correction', { area: 'development', kind: 'rule', title, readWhen: '다음 일을 정할 때', note: `${title}. 그다음 풀을 말린다.`, why: '차례를 정했다', evidence: { kind: 'said', quote }, userMessage: `아니요, ${quote} 해 주세요` })
  const { data } = await say('다음 목표는 종이접기', '다음 목표는 종이접기부터')
  assert.match(data.id, /^note\//)
  const text = hook('UserPromptSubmit', { prompt: '다음 뭐 하면 돼?' })
  assert.match(text, HEAD)
  assert.match(text, new RegExp(`\\n- 사람이 정한 것 \\(\\d+/\\d+\\) 다음 목표는 종이접기: .*\\[${data.id}\\]`))
  // 이 대화에 전문을 이미 받았으면 한 줄로 또 붙이지 않는다.
  assert.match(hook('UserPromptSubmit', { session_id: 'told', prompt: '종이접기 다음 목표가 뭐였지?' }), new RegExp(data.id))
  assert.doesNotMatch(hook('UserPromptSubmit', { session_id: 'told', prompt: '다음 뭐 하면 돼?' }), new RegExp(data.id))
  // 대화를 열 때 목록의 한 줄로 받은 것도 마찬가지다.
  assert.match(hook('SessionStart', { session_id: 'opened', source: 'startup' }), new RegExp(`\\[${data.id}[\\],]`))
  assert.doesNotMatch(hook('UserPromptSubmit', { session_id: 'opened', prompt: '다음 뭐 하면 돼?' }), new RegExp(`- 사람이 정한 것 .*${data.id}`))
  assert.doesNotMatch(text, /적용 기준|참고 자료/)
  // 늘 지킬 규칙은 받은 적 없는 대화의 다음 말에 한 번 온다. 시작할 때 받은 대화에서 상태만 물으면 다시 붙지 않는다.
  hook('SessionStart', { session_id: 'only', source: 'startup' })
  assert.doesNotMatch(hook('UserPromptSubmit', { session_id: 'only', prompt: '서버 죽었냐' }), /종이접기/)
  assert.match(hook('UserPromptSubmit', { session_id: 'with', prompt: `서버 죽었냐? 그리고 카드 모서리 색과 여백을 고쳐 줘.` }), /이지데스크 지금 상태[^]*## /)
})

test('다른 대화의 훅 상태 확인 시각을 이 대화의 자동 수신으로 표시하지 않는다', () => {
  const { hook, agy, env, root, command } = space(), ask = () => hook('UserPromptSubmit', { session_id: `q-${Math.random()}`, prompt: '클로드랑 코덱스 훅 둘 다 붙어 있어?' })
  assert.doesNotMatch(ask(), /claude 훅의 최근 상태 확인/)
  agy('SessionStart')
  hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root, command)('SessionStart', { source: 'startup' })
  const text = ask()
  for (const engine of ['claude', 'codex']) assert.match(text, new RegExp(`${engine} 훅의 최근 상태 확인.*\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d KST.*이 대화의 자동 수신은 미확인`))
  assert.doesNotMatch(text, /마지막으로 글을 붙인/)
  const doctor = (...args) => spawnSync(command, ['doctor', ...args], { cwd: root, env, encoding: 'utf8' }).stdout
  const at = '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d KST'
  assert.match(doctor(), new RegExp(`\\n훅의 최근 상태 확인.*이 기기의 모든 대화.*Codex ${at}, Claude Code ${at}, Antigravity ${at}\\n.*이 대화의 자동 수신은 미확인`))
  const report = JSON.parse(doctor('--json'))
  assert.deepEqual(Object.keys(report.hookReceipts).sort(), ['antigravity', 'claude', 'codex'])
  assert.deepEqual(report.hookReceiptEvidence, { available: true, event: 'state-check', scope: 'all-sessions', currentSessionDelivery: 'unknown' })
})

test('상태가 그대로라 글을 내지 않은 훅도 확인 시각만 남긴다. 읽기 전용 진단은 시각만 읽고 색인이 없으면 구분한다', () => {
  const { hook, move, env, root, command } = space()
  const inspect = (readOnly = false, args = ['--json']) => {
    const result = spawnSync(command, ['doctor', ...args], {
      cwd: root, env: readOnly ? { ...env, EGDESK_DEV_WIKI_READONLY: 'on' } : env, encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    return args.length ? JSON.parse(result.stdout) : result.stdout
  }
  hook('SessionStart', { source: 'startup' })
  hook('UserPromptSubmit', { prompt: OTHER })
  const previous = inspect().hookReceipts.codex
  move('app', { version: '2.4.0' })
  assert.equal(hook('UserPromptSubmit', { prompt: OTHER }), '')
  const current = inspect()
  assert.ok(current.hookReceipts.codex > previous)
  const { indexPath } = storagePaths(env)
  const original = fs.readFileSync(indexPath)
  const read = inspect(true)
  assert.equal(read.hookReceiptEvidence.available, true)
  assert.equal(read.hookReceiptEvidence.currentSessionDelivery, 'unknown')
  assert.deepEqual(read.hookReceipts, current.hookReceipts)
  assert.deepEqual(fs.readFileSync(indexPath), original)
  fs.renameSync(indexPath, indexPath + '.away')
  const unavailable = inspect(true)
  assert.equal(unavailable.hookReceiptEvidence.available, false)
  assert.deepEqual(unavailable.hookReceipts, {})
  assert.match(inspect(true, []), /훅의 최근 상태 확인.*확인 불가/)
  assert.equal(fs.existsSync(indexPath), false)
})

test('other work hears nothing until a value it was given changes, then one line', () => {
  const { hook, move, calls } = space()
  assert.doesNotMatch(hook('UserPromptSubmit', { session_id: 'never-told', prompt: OTHER }), ANY)
  hook('SessionStart', { source: 'startup' })
  assert.doesNotMatch(hook('UserPromptSubmit', { prompt: OTHER }), ANY)
  assert.equal(calls().at(-1).maxAgeMs, 2 * 60_000)
  move('app', { version: '2.5.0' })
  const text = hook('UserPromptSubmit', { prompt: OTHER })
  assert.match(text, /^이지데스크 개발 공간에서 달라진 것 \(.+ KST\) · 설치된 앱 2\.4\.0 켜져 있음 → 2\.5\.0 켜져 있음(?:\n|$)/)
  assert.doesNotMatch(text, /이지데스크 지금 상태|온톨로지 서버/)
  assert.doesNotMatch(hook('UserPromptSubmit', { prompt: OTHER }), ANY)
  // 꺼졌다고 알린 뒤 다시 켜졌으면 그것도 알린다.
  move('server', { state: '꺼져 있음', note: '연결 거절' })
  assert.match(hook('UserPromptSubmit', { prompt: OTHER }), /온톨로지 서버 1\.1\.0 켜져 있음 → 1\.1\.0 꺼져 있음 \(연결 거절\)/)
  move('server', { state: '켜져 있음', note: '' })
  assert.match(hook('UserPromptSubmit', { prompt: OTHER }), /꺼져 있음 \(연결 거절\) → 1\.1\.0 켜져 있음/)
  // 읽지 못한 값은 달라진 것이 아니다. 다시 읽었을 때 앞에 준 값과 견준다.
  move('server', { state: '확인 못 함', version: null })
  assert.doesNotMatch(hook('UserPromptSubmit', { prompt: OTHER }), ANY)
  move('server', { state: '켜져 있음', version: null })
  assert.doesNotMatch(hook('UserPromptSubmit', { prompt: OTHER }), ANY)
  move('server', { version: '1.2.0' })
  assert.match(hook('UserPromptSubmit', { prompt: OTHER }), /온톨로지 서버 1\.1\.0 켜져 있음 → 1\.2\.0 켜져 있음/)
  // 물으면 달라진 상태 전부를 다시 준다.
  assert.match(hook('UserPromptSubmit', { prompt: STATE_QUESTION }), /이지데스크 지금 상태.*\n- 설치된 앱: 2\.5\.0/)
})

test('a notice the app inserted brings only what changed since the state it was given, in every engine', () => {
  const { hook, agy, env, root, command, move } = space()
  const claude = hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root, command)
  const done = 'Delegated task node:delegated-task:one (화면 글자) in child thread thread:delegated-task:one [completed]:\ndone: 온톨로지 서버 지금 돌아가고 있어? semantic zoom 문턱값도 고쳤다.'
  const engines = {
    codex: { start: () => hook('SessionStart', { source: 'startup', session_id: 'codex-1' }), say: prompt => hook('UserPromptSubmit', { prompt, session_id: 'codex-1' }) },
    claude: { start: () => claude('SessionStart', { source: 'startup', session_id: 'claude-1' }), say: prompt => claude('UserPromptSubmit', { prompt, session_id: 'claude-1' }) },
    antigravity: { start: () => agy('SessionStart'), say: lastUserInput => agy('PreInvocation', { invocationNum: 0, lastUserInput }) },
  }
  for (const [engine, { start, say }] of Object.entries(engines)) {
    assert.match(start(), HEAD, engine)
    assert.equal(say(done), '', engine)
  }
  move('app', { version: '2.5.0' })
  for (const [engine, { say }] of Object.entries(engines)) {
    assert.match(say(done), /^이지데스크 개발 공간에서 달라진 것 \([^\n]+\) · 설치된 앱 2\.4\.0 켜져 있음 → 2\.5\.0 켜져 있음$/, engine)
    assert.equal(say(done), '', engine)
  }
})

test('right after main or production changes every engine hears what this Mac still runs, measured then', () => {
  const { hook, agy, env, root, command, set, calls } = space()
  const claude = hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root, command)
  const ran = (command, tool_response) => ({ tool_use_id: 'call-1', tool_name: 'Bash', tool_input: { command }, tool_response })
  let turn = 0
  const next = () => agy('PreInvocation', { invocationNum: ++turn })
  const engines = {
    codex: { start: session_id => hook('SessionStart', { source: 'startup', session_id }),
      run: (session_id, command, code = 0) => hook('PostToolUse', { session_id, ...ran(command, `Chunk ID: a1\nWall time: 1.0 seconds\nProcess exited with code ${code}\nOutput:\n끝`) }) },
    claude: { start: session_id => claude('SessionStart', { source: 'startup', session_id }),
      run: (session_id, command, code = 0) => claude('PostToolUse', { session_id, ...ran(command, { stdout: '끝', stderr: '', interrupted: code !== 0 }) }) },
    antigravity: { start: conversationId => { const text = agy('SessionStart', { conversationId }); next(); return text },
      run: (conversationId, CommandLine, code = 0) => {
        agy('PostToolUse', { conversationId, stepIdx: turn, toolCall: { id: 'call-' + turn, name: 'run_command', args: { CommandLine, WaitMsBeforeAsync: 5000 } }, ...code && { error: `exit status ${code}` } })
        return agy('PreInvocation', { conversationId, invocationNum: ++turn })
      } },
  }
  const parts = version => [part('app', '설치된 앱', version), part('server', '온톨로지 서버', '1.1.0')]
  const STATE = /이지데스크 지금 상태 \([^\n]+에 잼\)\n- 설치된 앱: 2\.5\.0, 켜져 있음/
  const NOW = new RegExp('대조하[^]*\\n\\n' + STATE.source)
  for (const [engine, { start, run }] of Object.entries(engines)) {
    set({ next: { parts: parts('2.4.0') } })
    const session = engine === 'antigravity' ? 'agy-1' : engine + '-1'
    assert.match(start(session), HEAD, engine)
    // 다시 재어 방금 준 상태 그대로면 아무 말도 하지 않는다.
    const measured = calls().length
    const merged = run(session, 'gh pr merge 12 --squash')
    assert.doesNotMatch(merged, ANY, engine)
    assert.deepEqual(calls().slice(measured).map(call => call.maxAgeMs), [0], engine)
    // 달라졌으면 그 자리에서 잰 것이 온다. 실패한 명령에는 붙지 않는다.
    set({ next: { parts: parts('2.5.0') } })
    assert.doesNotMatch(run(session, 'vercel deploy --prod', 1), ANY, engine)
    assert.match(run(session, 'vercel deploy --prod'), NOW, engine)
    assert.doesNotMatch(run(session, 'vercel deploy --prod'), ANY, engine)
  }
  // 상태를 받은 적이 없는 대화에도 온다.
  for (const engine of ['codex', 'claude']) assert.match(engines[engine].run(engine + '-late', 'git push origin HEAD:main'), STATE, engine)
})

test('Antigravity called again without a new message hears only what changed, not the answer to the same message again', () => {
  const { agy, move, root, env } = space()
  const logs = path.join(env.HOME, '.gemini', 'antigravity-cli', 'brain', 'agy-1', '.system_generated', 'logs')
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 })
  const rows = []
  const log = (source, type, content) => { rows.push({ step_index: rows.length, source, type, status: 'DONE', created_at: '2026-12-29T14:00:00Z', content }); fs.writeFileSync(path.join(logs, 'transcript.jsonl'), rows.map(row => JSON.stringify(row) + '\n').join('')) }
  const say = text => log('USER_EXPLICIT', 'USER_INPUT', `<USER_REQUEST>\n${text}\n</USER_REQUEST>`)
  const call = (lastUserInput, invocationNum = 0) => { const text = agy('PreInvocation', { invocationNum, initialNumSteps: rows.length, lastUserInput }); if (text) log('SYSTEM_SDK', 'SYSTEM_MESSAGE', text); return text }
  const work = () => { log('MODEL', 'PLANNER_RESPONSE', '뒤에서 돌리고 기다립니다.'); log('SYSTEM', 'SYSTEM_MESSAGE', '뒤에서 돈 명령이 끝났습니다.') }
  const question = `${STATE_QUESTION} semantic zoom 문턱값은 얼마야?`
  agy('SessionStart')
  say(question)
  const first = call(question)
  assert.match(first, /\[protocol\/semantic-zoom, \d+판\]/)
  assert.doesNotMatch(first, ANY)
  assert.equal(call(question, 1), '')
  for (let round = 0; round < 3; round++) { work(); assert.equal(call(question), '', `다시 불린 ${round + 1}번째`) }
  // 그사이 달라진 값과 방금 만진 파일의 글은 온다.
  move('server', { state: '꺼져 있음' })
  work()
  assert.match(call(question), /^이지데스크 개발 공간에서 달라진 것 \([^\n]+\) · 온톨로지 서버 1\.1\.0 켜져 있음 → 1\.1\.0 꺼져 있음$/)
  agy('PreToolUse', { toolCall: { name: 'read_file', args: { Path: path.join(root, 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css') } } })
  work()
  assert.match(call(question), /^EG-Desk 개발 위키에서 방금 한 작업에 걸린 글이에요[^]*rule\/surface-css/)
  // 같은 말이라도 사람이 다시 하면 새 질문이고, 다른 말이면 그 말에 맞는 글을 고른다.
  say(question)
  assert.match(call(question), /^이지데스크 지금 상태.*\n.*\n- 온톨로지 서버: 1\.1\.0, 꺼져 있음/)
  work()
  say('온톨로지 구조를 알려줘')
  assert.match(call('온톨로지 구조를 알려줘'), /concept\/ontology/)
})

test('a new worktree, a hook bound to another ontology and a delegated T3 thread read the same place', () => {
  const { env, root, addWorktree, command, calls, hook } = space()
  const bound = { ...env, EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(path.dirname(root), 'dev-only'), EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'a'.repeat(64) }
  const tree = addWorktree('fresh-tree')
  assert.match(hookRunner(bound, tree, command)('SessionStart', { source: 'startup', session_id: 'tree' }), HEAD)
  assert.match(hookRunner(bound, tree, command)('UserPromptSubmit', { session_id: 'tree-2', prompt: STATE_QUESTION }), HEAD)
  const assigned = hook('UserPromptSubmit', { session_id: 'assigned', prompt: '[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n온톨로지 화면의 글자 크기를 확인한다.' })
  assert.match(assigned, HEAD)
  assert.ok(assigned.length <= 4000)
  assert.ok(calls().every(call => call.bound.length === 0))
  assert.equal(calls()[0].root, tree)
})

test('a slow or failing measurement still answers in time from the last record', () => {
  const { hook, set, agy, view } = space()
  const calls = [({ hook }) => hook('SessionStart', { source: 'startup' }), ({ hook }) => hook('UserPromptSubmit', { session_id: 's2', prompt: STATE_QUESTION }), ({ agy }) => agy('SessionStart')]
  const timed = (run, at) => { const start = Date.now(); const text = run(at); return [text, Date.now() - start] }
  // 맥이 바쁘면 훅을 띄우는 데부터 오래 걸린다. 바로 재지는 곳에서 걸린 시간에 기다리는 몫만 더해 견준다.
  const quick = space(), usual = calls.map(run => timed(run, quick)[1])
  set({ hang: true })
  const last = `이지데스크 지금 상태 (${view().measuredAt}에 잼)`
  const old = text => text.startsWith(last)
  calls.forEach((run, i) => {
    const [text, took] = timed(run, { hook, agy })
    assert.ok(old(text) && took < usual[i] * 2 + 2000, `${took} / ${usual[i]}`)
  })
  set({ fail: true })
  assert.ok(old(hook('UserPromptSubmit', { session_id: 's3', prompt: STATE_QUESTION })))
})

test('without the app, its data or a readable value the hooks behave as before', () => {
  const { env, root, hook, set, view, age } = space()
  const readOnly = hookRunner({ ...env, EGDESK_DEV_WIKI_READONLY: 'on' }, root, path.join(root, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki'))
  hook('SessionStart', { source: 'startup' })
  age(30)
  const before = view()
  assert.match(readOnly('SessionStart', { source: 'startup' }), HEAD)
  assert.deepEqual(view(), before)
  set({ next: { parts: [part('app', '설치된 앱', ['AI', 'za', 'Q7x'.repeat(12)].join(''))] } })
  assert.doesNotMatch(hook('UserPromptSubmit', { session_id: 'secret', prompt: STATE_QUESTION }), /Q7x/)
  fs.rmSync(path.join(env.EGDESK_DATA_DIR, 'view.json'))
  for (const missing of [false, true]) {
    if (missing) fs.rmSync(path.join(root, MODULE))
    const session_id = 'none-' + missing
    assert.match(hook('SessionStart', { session_id, source: 'startup' }), /^EG-Desk 개발 위키에서 이 저장소에 늘 적용되는 글이에요/)
    assert.match(hook('UserPromptSubmit', { session_id, prompt: STATE_QUESTION }), /concept\/ontology/)
  }
})

test('the wiki tools answer with the same state without using up what the hooks deliver', async t => {
  const { env, root, command, hook } = space()
  const client = mcpClient(t, { env, cwd: root, command })
  const { result } = await client.request('initialize', { protocolVersion: '2025-11-25' })
  assert.match(result.instructions, /인계 문서가 아니라 .*now/)
  for (const [name, args] of [['wiki_bootstrap', {}], ['wiki_search', { query: STATE_QUESTION }], ['wiki_sync', {}]]) {
    const { data, text } = await client.call(name, args)
    assert.match(data.now, HEAD, name)
    assert.ok(text.length <= 12_000)
  }
  assert.equal((await client.call('wiki_search', { query: '카드 색' })).data.now, undefined, '상태를 묻지 않은 찾기에는 시작할 때 붙은 글을 되풀이하지 않는다')
  assert.equal((await client.call('wiki_search', { query: STATE_QUESTION, directiveAsOf: '2026-01-01T00:00:00Z' })).data.now, undefined)
  assert.equal((await client.call('wiki_catalog')).data.now, undefined)
  assert.match(hook('UserPromptSubmit', { prompt: STATE_QUESTION }), HEAD)
  assert.equal(await client.close(), 0)
})
