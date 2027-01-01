// 다른 대화가 맡긴 일을 받은 T3 대화에도 그 일에 걸린 사람의 결정과 사람이 고친 글이 붙는지 본다.
// 결정과 말은 모두 지어냈고, 결정 모델은 실제 중계 처리기 뒤에서 흉내 낸 답만 쓴다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { isDoneAlone, tasksIn } from '../src/assigned-work.mjs'
import { runAntigravityHook, runHook } from '../src/hooks.mjs'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { decisionAnswers, decisionBridge, fixtureRepo, optionFor, WRAPPER } from './helpers.mjs'

const ENGINES = [['Codex', undefined], ['Claude Code', 'claude'], ['Antigravity', 'antigravity']]
const DOCS = 'EG-Desk 개발 위키에서 맡은 일과 이어지는 공개 자료예요.'
const DECIDED = 'EG-Desk 개발 위키에서 맡은 일과 이어지는, 사람이 정한 글이에요.'
const ZOOM = loadCatalog().pages.find(page => page.id === 'protocol/semantic-zoom').title
const RECEIPT = '영수증 사진은 원본도 둔다', ONTOLOGY = '온톨로지의 층은 이어서 읽는다', MEMO = '영수증 사진의 크기를 잰 기록'
const assigned = work => `[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n${work}`

/** 사람이 정한 결정 하나, 사람이 고친 문서 요지 하나, 확인되지 않은 AI 메모 하나가 있는 위키. */
function wikiWithDecisions(repo) {
  const store = openDevWikiStore({ env: repo.env })
  try {
    indexRepo(store, repo.root)
    const said = { area: 'design', kind: 'decision', why: '직접 정했다' }
    const { id } = store.recordCorrection({ ...said, title: RECEIPT, readWhen: '영수증 사진을 다루는 화면을 만들 때', note: '줄인 사진만 남기지 않고 원본도 함께 보관한다.',
      userMessage: '영수증 사진은 앞으로 원본도 함께 보관해 줘', evidence: { kind: 'said', quote: '원본도 함께 보관해 줘' } })
    const memo = store.recordCorrection({ ...said, title: MEMO, readWhen: '영수증 사진을 다루는 화면을 만들 때', note: '사진 한 장은 2MB쯤이다.', evidence: { kind: 'code', path: 'AGENTS.md' } })
    const fix = store.recordCorrection({ ...said, area: 'ontology', targetId: 'concept/ontology', title: ONTOLOGY, readWhen: '온톨로지의 층을 다룰 때', note: '물리층부터 용도층까지 이어서 읽는다.',
      userMessage: '온톨로지는 물리층부터 용도층까지 이어서 읽어야지', evidence: { kind: 'said', quote: '이어서 읽어야지' } })
    store.applyCorrections({ targetId: 'concept/ontology', baseRev: store.getPage('concept/ontology').rev, applies: [fix.id], title: ONTOLOGY, note: '층을 이어서 읽는다.', body: '- 물리층부터 용도층까지 이어서 읽는다.', why: '정정을 옮김' })
    return { decision: id, memo: memo.id }
  } finally { store.close() }
}

function worker(repo, channel, env, id) {
  const cwd = repo.root
  return async prompt => {
    if (channel === 'antigravity') {
      const out = await runAntigravityHook('PreInvocation', JSON.stringify({ cwd, conversationId: id, hookEventName: 'PreInvocation', invocationNum: 0, lastUserInput: prompt }), { env })
      return out ? JSON.parse(out).injectSteps[0].systemMessage.systemMessage : ''
    }
    const out = await runHook('UserPromptSubmit', JSON.stringify({ cwd, session_id: id, hook_event_name: 'UserPromptSubmit', prompt }), { env: { ...env, ...(channel && { CLAUDE_PROJECT_DIR: cwd }) } })
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
  }
}

test('세 엔진에서 맡은 일을 받은 대화에도 그 일에 걸린 사람의 결정과 사람이 고친 글이 붙는다', async t => {
  const repo = fixtureRepo()
  const { decision, memo } = wikiWithDecisions(repo)
  const offered = body => Object.values(JSON.parse(body.input).pages).map(line => line.split(' - ')[0])
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { ask_0: {
    [optionFor(body, RECEIPT)]: 0.4, [optionFor(body, ZOOM)]: 0.3, [optionFor(body, ONTOLOGY)]: 0.2 } } }) })
  const env = { ...repo.env, EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL }
  assert.equal(spawnSync(WRAPPER, ['decision', 'on'], { cwd: repo.root, env, encoding: 'utf8' }).status, 0)
  for (const [engine, channel] of ENGINES) {
    const ask = worker(repo, channel, env, 'assigned-' + engine.split(' ')[0].toLowerCase())
    const before = bridge.asked.length
    const text = await ask(assigned('영수증 사진을 붙이는 화면을 semantic zoom에 맞춰 만든다.'))
    assert.equal(bridge.asked.length, before + 1, engine)
    const titles = offered(bridge.asked.at(-1))
    for (const title of [RECEIPT, ONTOLOGY]) assert.ok(titles.includes(title), `${engine}: ${title}`)
    assert.ok(!titles.includes(MEMO), '확인되지 않은 AI 메모는 고를 글에 넣지 않는다')
    // 저장소 글은 전과 같은 자리에 붙고, 사람이 정한 글은 그 뒤에 이름표와 함께 붙는다.
    const [docs, own, ...rest] = text.slice(text.indexOf(DOCS)).split('\n\n' + DECIDED)
    assert.deepEqual(rest, [], engine)
    assert.match(docs, /^.+\n\n## 참고 자료: .+ \[protocol\/semantic-zoom, \d+판\]/, engine)
    assert.ok(own.includes(`: ${RECEIPT} [${decision}, 1판]\n줄인 사진만 남기지 않고 원본도 함께 보관한다.`), engine)
    assert.match(own, /^\n\n## 사람이 정한 것 \(\d+\/\d+\): |\n\n## 사람이 정한 것 \(\d+\/\d+\): /, engine)
    assert.match(own, new RegExp(`\\(사람이 정함, \\d+/\\d+\\): ${ONTOLOGY} \\[concept/ontology, 2판\\]`), engine)
    assert.ok(!text.includes(memo) && text.length <= 4000, engine)
    // 맡은 일은 사람의 말이 아니다. 남기라는 안내를 붙이지 않고, 같은 판을 되풀이하지도 않는다.
    assert.doesNotMatch(text, /wiki_record_correction|최신 직접 지시/, engine)
    const again = await ask(assigned('영수증 사진을 붙이는 화면을 semantic zoom에 맞춰 만든다.'))
    assert.ok(![decision, 'concept/ontology', 'protocol/semantic-zoom'].some(id => again.includes(`[${id}, `)), engine)
  }
})

test('결정 모델이 꺼져 있으면 사람이 고친 문서 요지까지 낱말로 고르고, 짧은 결정은 흔한 말로 붙이지 않는다', async () => {
  const repo = fixtureRepo()
  const { decision } = wikiWithDecisions(repo)
  for (const [engine, channel] of ENGINES) {
    const text = await worker(repo, channel, { ...repo.env, EGDESK_DEV_WIKI_DECISION: 'off' }, 'local-' + engine.split(' ')[0].toLowerCase())(
      assigned('ontology/index.md를 읽고 온톨로지의 층을 다루는 화면에 영수증 사진을 붙인다.'))
    assert.ok(text.includes(`${ONTOLOGY} [concept/ontology, 2판]`), engine)
    assert.ok(!text.includes(decision), engine)
  }
})

test('결정 모델이 꺼져 있으면 맡은 일에 맞는 쪽은 남고, 흔한 말로만 걸린 다른 일의 쪽은 붙지 않는다', async () => {
  const repo = fixtureRepo()
  for (const [engine, channel] of ENGINES) {
    const ask = (id, work) => worker(repo, channel, { ...repo.env, EGDESK_DEV_WIKI_DECISION: 'off' }, id + engine.split(' ')[0].toLowerCase())(assigned(work))
    const erase = await ask('erase-', '지운 기록이 복구 사본에서 다시 나오지 않는지 본다. 사용자의 자료는 읽기만 하고 화면 확인은 임시 창에서 한다.')
    assert.ok(erase.includes('[protocol/managed-data-erasure, '), engine)
    for (const id of ['protocol/canvas-selection-context', 'concept/source-ref-identity-boundary']) assert.ok(!erase.includes(`[${id}, `), `${engine}: ${id}`)
    // 뒤에 붙은 흔한 당부가 길어도, 제목과 읽을 때가 가장 잘 맞는 쪽은 밀려나지 않는다.
    const brief = await ask('brief-', '책상 브리핑 카드의 글을 짧게 줄인다. 시험은 고친 줄에 걸리는 것만 돌리고, 결과와 확인하지 못한 것을 나누어 알린다.')
    assert.ok(brief.includes('[protocol/briefing, '), engine)
  }
})

const [ERASE, BRIEF, BAR] = ['protocol/managed-data-erasure', 'protocol/briefing', 'protocol/topbar-ia'].map(id => loadCatalog().pages.find(page => page.id === id))
const SEVERAL = `세 가지를 한다. 차례는 바꿔도 된다.

1. 지운 기록이 복구 사본에서 다시 나오지 않는지 본다.
2. 책상 브리핑 카드가 무엇을 보여 주는지 적는다.
3. 상단 바에 단추를 더하는 차례를 정한다.
   정한 차례는 표로 남긴다.

끝나면 다섯 줄로 알린다.`

test('세 엔진에서 일이 여럿인 부탁에는 일마다 맞는 글이 하나씩 온다', async t => {
  const repo = fixtureRepo()
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: {
    ask_0: { [optionFor(body, ERASE.title)]: 0.2, [optionFor(body, BRIEF.title)]: 0.05, [optionFor(body, BAR.title)]: 0.005 },
    ask_1: { [optionFor(body, ERASE.title)]: 0.6 }, ask_2: { [optionFor(body, BRIEF.title)]: 0.3 }, ask_3: { [optionFor(body, BAR.title)]: 0.6 } } }) })
  const env = { ...repo.env, EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL }
  const set = mode => assert.equal(spawnSync(WRAPPER, ['decision', mode], { cwd: repo.root, env, encoding: 'utf8' }).status, 0)
  for (const [engine, channel] of ENGINES) {
    set('on')
    const before = bridge.asked.length
    const text = await worker(repo, channel, env, 'several-' + engine.split(' ')[0].toLowerCase())(assigned(SEVERAL))
    assert.equal(bridge.asked.length, before + 1, engine + ': 한 번에 묻는다')
    assert.match(bridge.asked.at(-1).questions.ask_2.instructions, /Work: 책상 브리핑 카드가 무엇을 보여 주는지 적는다\.$/, engine)
    for (const page of [ERASE, BRIEF]) assert.ok(text.includes(`[${page.id}, `), `${engine}: ${page.id}`)
    assert.equal(text.includes(`[${BAR.id}, `), false, engine + ': 글 전체에는 거의 걸리지 않은 쪽은 붙이지 않는다')
    // 결정 모델이 꺼져 있으면 일마다 낱말로 고른다.
    set('off')
    const local = await worker(repo, channel, env, 'several-off-' + engine.split(' ')[0].toLowerCase())(assigned(SEVERAL))
    for (const page of [ERASE, BRIEF, BAR]) assert.ok(local.includes(`[${page.id}, `), `${engine}, 꺼짐: ${page.id}`)
  }
})

test('일이 여럿인 부탁의 한 가지가 화면 일이면, 그 일에 매긴 낮은 값으로도 디자인 스킬을 쓰라는 글이 온다', async t => {
  const repo = fixtureRepo(), SKILL = loadCatalog().pages.find(page => page.id === 'protocol/design-skill')
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { ask_0: { [optionFor(body, ERASE.title)]: 0.6 }, ask_1: { [optionFor(body, ERASE.title)]: 0.6 }, ask_2: { [optionFor(body, SKILL.title)]: 0.03 } } }) })
  const env = { ...repo.env, EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL }
  assert.equal(spawnSync(WRAPPER, ['decision', 'on'], { cwd: repo.root, env, encoding: 'utf8' }).status, 0)
  const text = await worker(repo, 'claude', env, 'screen-among')(assigned('1. 지운 기록이 복구 사본에서 다시 나오지 않는지 본다.\n2. 밤에는 테두리가 묻힌다. 구분되게 고친다.'))
  for (const page of [ERASE, SKILL]) assert.ok(text.includes(`[${page.id}, `), page.id)
})

test('번호를 매겨 적은 일을 하나씩 나누고, 다시 맡기지 말라는 말을 알아본다', () => {
  assert.deepEqual(tasksIn('할 일\n1. 하나를 본다\n   자세히 적는다\n2) 둘을 고친다\n\n끝나면 알린다'), ['하나를 본다\n   자세히 적는다', '둘을 고친다'])
  assert.deepEqual(tasksIn('1. 하나뿐이다'), [])
  assert.deepEqual(tasksIn('3. 셋부터 적은 목록\n4. 넷'), [])
  for (const text of ['하위 작업자를 만들지 않는다.', '하위 에이전트, 새 대화, 위임은 만들지 않고 혼자 한다', '위임 금지', 'Do not spawn subagents.', 'No sub-agents.']) assert.ok(isDoneAlone(text), text)
  for (const text of ['하위 작업자에게 나눠 맡긴다.', '작업자가 파일을 지우지 않게 한다.', '에이전트 화면에 빈칸을 만들지 않는다.']) assert.equal(isDoneAlone(text), false, text)
})
