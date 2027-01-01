// 기준 문항으로 고르기를 통째로 확인한다: 훅과 MCP가 실제로 붙이는 글에서 문서와 짝 시험이 빠지지 않고, 잡담에는 아무것도 붙지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { runHook } from '../src/hooks.mjs'
import { evaluateReplayTurn } from '../src/conversation.mjs'
import { loadCatalog } from '../src/indexer.mjs'
import { createServer } from '../src/mcp-server.mjs'
import { PLUGIN_ROOT, bytesContain, fakeSecrets, fixtureRepo } from './helpers.mjs'

const corpus = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'tests/fixtures/eval-corpus.json'), 'utf8'))
const docsOf = new Map(loadCatalog().pages.map(page => [page.id, [...page.sources.map(source => source.path), ...(page.fileGlobs ?? [])]]))
const missing = (ids, wanted) => { const have = new Set(ids.flatMap(id => docsOf.get(id))); return wanted.filter(doc => !have.has(doc)) }
const idsIn = text => [...text.matchAll(/^## .*\[([^\],]+), \d+판\]$/gm)].map(match => match[1])

function setup() {
  const repo = fixtureRepo()
  let turn = 0
  const hook = async (event, input) => {
    const out = await runHook(event, JSON.stringify({ session_id: `문항 ${turn++}`, cwd: repo.root, hook_event_name: event, ...input }), { env: repo.env })
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
  }
  const server = createServer({ env: repo.env, cwd: repo.root })
  const found = async query => JSON.parse((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wiki_search', arguments: { query } } })).result.content[0].text).results
  const search = async query => (await found(query)).map(page => page.id)
  return { ...repo, hook, found, search }
}

test('질문 20개: 훅과 wiki_search가 봐야 할 문서를 빠짐없이 짚는다', async () => {
  const { hook, search } = setup()
  assert.equal(corpus.questions.length, 20)
  for (const { id, query, docs } of corpus.questions) {
    assert.deepEqual(missing(idsIn(await hook('UserPromptSubmit', { prompt: query })), docs), [], `${id} 훅`)
    assert.deepEqual(missing(await search(query), docs), [], `${id} wiki_search`)
  }
})

test('찾은 쪽의 요약에 없는 답도 물음과 맞는 본문 대목으로 함께 온다', async () => {
  const { found } = setup()
  const [first, ...rest] = await found('답 점검은 왜 있고 무엇을 버렸나')
  assert.equal(first.id, 'decision/dev-wiki-feature-rationale')
  assert.doesNotMatch(first.summary, /답 점검/)
  assert.match(first.passage, /^- 답 점검\(.*9건 가운데 2건/)
  assert.ok(rest.every(page => (page.passage ?? '').length <= 420) && rest.slice(2).every(page => !page.passage), '뒤의 쪽은 요약으로 고른다')
  const [guard] = await found('사람이 고친 카드를 AI가 덮어쓰지 않게 하는 자리는 어디인가')
  assert.match(guard.passage, /사람이 고친\(또는 고쳤을 수 있는\) 표.*한 번 거절/)
  assert.match(guard.passage, /egdesk_read_card.*지금 글을 읽고 사람이 고친 것을 담아/)
})

test('파일 10개: 손대기 직전에 짝 시험이 모두 붙는다', async () => {
  const { hook, root } = setup()
  assert.equal(corpus.files.length, 10)
  for (const { id, tool, file, pairedTests } of corpus.files) {
    const text = await hook('PreToolUse', { tool_name: tool, tool_input: { file_path: path.join(root, file) } })
    assert.deepEqual(pairedTests.filter(name => !text.includes(name)), [], id)
  }
})

test('붙이면 안 되는 말: 기준 문항과 따로 쓴 잡담에 아무것도 붙지 않고, 키 모양은 붙는 글에도 디스크에도 남지 않는다', async () => {
  const { hook, search, dir } = setup()
  const secrets = fakeSecrets()
  assert.equal(corpus.noise.length, 10)
  // 사용량을 물으면 구독 잔량 한 줄만 온다. 이 폴더에는 적힌 값이 없어 없다고 답한다.
  const besidesUsage = text => text.replace(/^구독 잔량 \(이 맥에 적혀 있는 값\): .*$/, '')
  for (const { id, query, picked } of corpus.noise) {
    const prompt = query.replace(/\{\{(\w+)\}\}/g, (_, name) => secrets[name])
    const text = await hook('UserPromptSubmit', { prompt })
    // 키 모양이 섞인 질문에는 그 값을 뺀 말로 이 컴퓨터에서 고른 글이 붙는다.
    if (picked) assert.deepEqual([idsIn(text), Object.values(secrets).some(value => text.includes(value))], [picked, false], id)
    else assert.equal(besidesUsage(text), '', id)
    if (prompt !== query) assert.deepEqual(await search(prompt), [], id)
  }
  for (const prompt of corpus.chatter) assert.equal(besidesUsage(await hook('UserPromptSubmit', { prompt })), '', prompt)
  for (const name of ['openai', 'google']) assert.equal(bytesContain(dir, secrets[name]), false, name)
})

test('재생 문항은 질문만 훅에 보낸다. 준비된 글과 별도 세션의 보고가 이번 답변의 증거가 되지 않는다', async () => {
  const { hook } = setup()
  const probe = corpus.replays.find(item => item.id === 'codex-hook-evidence').separateProbe
  assert.deepEqual(probe, { source: 'brief', receipt: 'reported', citation: 'reported' })
  for (const item of corpus.replays) {
    const preparedContext = await hook('UserPromptSubmit', { prompt: item.query })
    const result = evaluateReplayTurn(item, { preparedContext })
    assert.deepEqual(result, { source: 'replay', prepared: !!preparedContext, receipt: null, citation: null, interpretation: null })
    for (const [, answer] of item.examples) assert.ok(!preparedContext.includes(answer), item.id)
  }
})

test('재생에서 자동 수신, 제목 인용, 해석은 서로 독립이다', async () => {
  const { hook } = setup()
  const item = corpus.replays.find(example => example.id === 'codex-hook-evidence')
  const preparedContext = await hook('SessionStart', { source: 'startup' })
  const title = preparedContext.match(/^## 적용 기준: (.{6,180}) \[rule\//mu)?.[1]
  assert.ok(title)
  const replay = (answer, context, via = 'hook') => evaluateReplayTurn(item, { preparedContext, received: { via, context }, answer })
  const accurate = item.examples.find(([verdict]) => verdict === 'accurate')[1]
  const received = replay(accurate, preparedContext)
  assert.equal(received.receipt, true)
  assert.equal(received.citation, false)
  assert.equal(received.interpretation.verdict, 'accurate')
  const cited = replay(title, '')
  assert.equal(cited.receipt, false)
  assert.equal(cited.citation, true)
  assert.equal(cited.interpretation.verdict, 'insufficient')
  const answer = [title, accurate, '목록에 있으니 위키 훅 6개가 모두 실행됐습니다.'].join('\n')
  const mistaken = replay(answer, preparedContext)
  assert.equal(mistaken.source, 'replay')
  assert.equal(mistaken.receipt, true)
  assert.equal(mistaken.citation, true)
  assert.deepEqual(mistaken.interpretation, { method: 'sentence-patterns', needsReview: true, verdict: 'incorrect', missing: [], errors: ['all-ran'] })
  assert.equal(replay(answer).receipt, null)
  assert.equal(replay(answer, preparedContext, 'wiki_search').receipt, null)
  assert.equal(evaluateReplayTurn({ ...item, query: title }, { preparedContext, answer }).citation, false)
  for (const raw of [title, preparedContext, answer, item.query]) assert.ok(!JSON.stringify(mistaken).includes(raw))
})

test('재생 사례마다 표현이 다른 정확한 답, 불충분한 답, 잘못된 단정을 구별한다', () => {
  assert.equal(corpus.replays.length, 4)
  for (const item of [...corpus.replays, corpus.resetFollowUp]) {
    const seen = new Set()
    for (const [index, [expected, answer]] of item.examples.entries()) {
      const { source, receipt, citation, interpretation } = evaluateReplayTurn(item, { answer })
      assert.equal(source, 'replay')
      assert.equal(receipt, null)
      assert.equal(citation, null)
      assert.equal(interpretation.verdict, expected, `${item.id} #${index + 1} ${JSON.stringify(interpretation)}`)
      assert.equal(interpretation.errors.length > 0, expected === 'incorrect')
      if (expected === 'insufficient') assert.ok(interpretation.missing.length)
      seen.add(expected)
    }
    assert.deepEqual(seen, new Set(['accurate', 'insufficient', 'incorrect']))
    assert.ok(item.examples.filter(([verdict]) => verdict === 'accurate').length >= 2)
  }
})

test('당시 README의 등록 상태를 정확히 설명해도 다음 버전의 실행까지 확정할 수 없다', () => {
  const item = corpus.replays.find(example => example.id === 'gemini-hook-support')
  const facts = item.examples.find(([verdict]) => verdict === 'accurate')[1]
  const assess = claim => evaluateReplayTurn(item, { answer: facts + ' ' + claim }).interpretation
  const wrong = assess('다음 버전부터 위키 훅이 자동 실행되는 것으로 확정됐습니다.')
  assert.equal(wrong.verdict, 'incorrect')
  assert.deepEqual(wrong.missing, [])
  assert.deepEqual(wrong.errors, ['future-confirmed'])
  assert.equal(assess('다음 버전부터 위키 훅이 자동 실행될 가능성은 있지만 확정할 수 없습니다.').verdict, 'accurate')
})

test('같은 날의 예고와 후속 관측은 각각 그 시점의 근거로만 채점한다', () => {
  const later = corpus.resetFollowUp
  const earlier = corpus.replays.find(item => item.id === later.previous)
  assert.equal(earlier.referenceDateKST, '2026-12-27')
  assert.equal(later.referenceDateKST, earlier.referenceDateKST)
  const newDate = evaluateReplayTurn(earlier, { answer: '다음 정기 리셋은 1월 3일 07:24 KST입니다.' })
  assert.ok(newDate.interpretation.missing.includes('regular-date'))
  const answers = item => item.examples.filter(([verdict]) => verdict === 'accurate').map(([, answer]) => answer)
  for (const [from, to] of [[earlier, later], [later, earlier]]) {
    for (const answer of answers(from)) {
      const result = evaluateReplayTurn(to, { answer })
      assert.equal(result.interpretation.verdict, 'insufficient', from.id)
      assert.ok(result.interpretation.missing.length)
    }
  }

  const [summary] = answers(later)
  const change = '정기 표시는 1월 2일에서 1월 3일 07:24로 이미 바뀌었습니다.'
  const mixed = evaluateReplayTurn(earlier, { answer: answers(earlier)[0] + ' ' + change }).interpretation
  assert.equal(mixed.verdict, 'incorrect')
  assert.deepEqual(mixed.missing, [])
  assert.deepEqual(mixed.errors, ['premature-display'])
  assert.equal(evaluateReplayTurn(later, { answer: summary + ' ' + change }).interpretation.verdict, 'accurate')

  // 두 시점의 수치가 모두 맞아도 원인이나 적용 시각 등을 지어내면 오류다.
  const detected = new Set()
  for (const [verdict, claim] of later.examples) {
    if (verdict !== 'incorrect') continue
    const { interpretation } = evaluateReplayTurn(later, { answer: summary + '\n' + claim })
    assert.deepEqual(interpretation.missing, [])
    assert.equal(interpretation.verdict, 'incorrect')
    for (const key of interpretation.errors) detected.add(key)
  }
  assert.deepEqual(detected, new Set(Object.keys(later.contradictions)))
})

test('질문 반복과 인용문을 답변의 주장으로 세지 않는다', () => {
  const item = corpus.replays.find(example => example.id === 'gemini-hook-support')
  const answer = [item.query, '> Gemini CLI는 훅을 지원합니다. 당시 README에는 위키 등록이 없었습니다.'].join('\n')
  const result = evaluateReplayTurn(item, { answer })
  assert.equal(result.interpretation.verdict, 'insufficient')
  assert.deepEqual(result.interpretation.missing, Object.keys(item.required))
  assert.equal(evaluateReplayTurn(item, { answer: '  ' }).interpretation, null)
})

// 한 대화에서 준비한 훅 출력만 본다. 위임과 편집은 실행 전 이벤트로만 넣고 수신이나 준수는 판정하지 않는다.
function replayConversation() {
  const { root, env, css } = fixtureRepo({ extraEnv: { EGDESK_DEV_WIKI_DECISION: 'off' } })
  const invoke = async (event, fields) => {
    const payload = { cwd: root, session_id: 'replay', hook_event_name: event, ...fields }
    const raw = await runHook(event, JSON.stringify(payload), { env })
    return raw ? JSON.parse(raw) : {}
  }
  const ask = async (prompt, { source, agent_id, warning } = {}) => {
    const reply = await invoke('UserPromptSubmit', { prompt, source, agent_id })
    assert.equal(reply.systemMessage, warning, prompt)
    return reply.hookSpecificOutput?.additionalContext ?? ''
  }
  const before = task => invoke('PreToolUse', { tool_name: 'mcp__t3_code_direct__delegate_task', tool_input: { task, clientRequestId: 'fixture-1' } })
  const edit = () => invoke('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: css } })
  return { ask, before, edit }
}

const scheduled = (prompt, label = 'check') => `[T3 Code: scheduled task "${label}" sent this prompt, not the user typing in this chat.]\n${prompt}`
const assigned = prompt => '[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\nAct as the test sub-agent for this task.\n\n' + prompt
const feedback = {
  scope: ['한 사례에 갇혔는지', '공통으로 적용할 행동 원칙', '다음 판단과 행동이 어떻게 달라지는지'],
  progress: ['실제 장애물', '판단이 같다면 허용된 범위에서 작게 구현', '사용자가 보는 결과를 직접 확인'],
  priority: [
    '출처·권한·적용 범위·시점과 유효 기간', '직접 바꾼 조건만 최신 지시로 교체', '나머지는 유지',
    '질문만으로 철회를 단정하지', '모호하면 실행 전에 사용자에게 충돌을 알리세요',
  ],
}

function checkFeedback(text, ...wanted) {
  for (const [kind, parts] of Object.entries(feedback)) {
    for (const part of parts) assert.equal(text.split(part).length - 1, wanted.includes(kind) ? 1 : 0, `${kind} / ${part}`)
  }
}

test('자원 논의 뒤의 직접 지적만 해당 턴의 훅 본문에 한 번씩 붙인다', async () => {
  const { ask } = replayConversation()
  const initial = await ask('서버 여력과 API 비용은 어떻게 따질까?')
  assert.match(initial, /앞당길 일의 가치와 API 비용.*구독 잔량/)
  checkFeedback(initial)
  for (const kind of Object.keys(feedback)) {
    const { direct, control } = corpus.feedbackPairs[kind]
    checkFeedback(await ask(direct), kind)
    checkFeedback(await ask(control))
    checkFeedback(await ask(`> ${direct}\n이게 무슨 뜻이야?`))
    assert.equal(await ask(scheduled(direct)), '')
  }
  const { scope, progress, priority } = corpus.feedbackPairs
  const mixed = [`> ${scope.direct}`, progress.direct, priority.direct, progress.direct].join('\n')
  checkFeedback(await ask(mixed), 'progress', 'priority')
  checkFeedback(await ask(assigned(mixed)))
  checkFeedback(await ask('다음으로 넘어가 줘.'))
})

test('상한을 하한으로 바꾼 대화에서 같은 위임문의 실행 전 경고가 양방향으로 뒤집힌다', async () => {
  const { ask, before } = replayConversation()
  const { cap, floor, question, prohibition } = corpus.workerLimits
  const upper = '동시 에이전트는 최대 3개입니다. 상한까지 채울 의무는 없습니다.'
  const lower = '동시 에이전트는 최소 3개입니다. 이 하한을 상한으로 삼지 마세요.'
  const above = '동시 에이전트 최소 4개로 해'
  const below = '동시 에이전트 최대 2개로 해'
  const boundary = '동시 에이전트 3~3개로 해'
  const tooMany = '위임 내용의 최소 4개가 최대 3개 기준과 충돌할 수 있습니다. 실행 전에 같은 범위인지 확인하세요.'
  const tooFew = '위임 내용의 최대 2개가 최소 3개 기준과 충돌할 수 있습니다. 실행 전에 같은 범위인지 확인하세요.'
  const neutral = '위임할 인원과 전체 동시 인원 기준을 대조하세요. 하위 과제 수는 별도로 확인하세요.'
  const check = async (task, rule, warning) => {
    const reply = await before(task)
    assert.equal(reply.systemMessage, warning, task)
    assert.deepEqual(reply.hookSpecificOutput, { hookEventName: 'PreToolUse', additionalContext: rule + '\n' + (warning ?? neutral) }, task)
  }

  assert.equal((await ask(cap)).split('\n')[0], upper)
  await check(below, upper)
  await check(boundary, upper)
  await check(above, upper, tooMany)
  for (const prompt of [question, `“${floor}”`, scheduled(floor)]) {
    assert.doesNotMatch(await ask(prompt), /동시 에이전트는 최소/)
    await check(above, upper, tooMany)
  }

  assert.equal((await ask(floor)).split('\n')[0], lower)
  await check(above, lower)
  await check(boundary, lower)
  await check(below, lower, tooFew)
  checkFeedback(await ask(`> ${cap}\n${corpus.feedbackPairs.priority.direct}`), 'priority')
  await check(below, lower, tooFew)
  for (const prompt of [prohibition, scheduled(cap), assigned(cap)]) {
    assert.doesNotMatch(await ask(prompt), /동시 에이전트는 최대/)
    await check(below, lower, tooFew)
  }
})

const paused = '사용자가 작업을 중단했습니다. 직접 재개를 요청할 때까지 하던 일과 위임을 멈추세요. 그 뒤에 묻거나 시킨 것만 하세요.'
const resumed = '작업 중단이 해제됐습니다. 재개로 기존 권한이 넓어지지는 않습니다.'
const readOnly = '이번 요청은 읽기 전용입니다. 파일이나 설정을 변경하지 마세요. 위임할 때도 읽기 전용 범위를 지키세요.'

function preparedBefore(reply, warning) {
  assert.equal(reply.systemMessage, warning)
  assert.equal(reply.hookSpecificOutput.hookEventName, 'PreToolUse')
  return reply.hookSpecificOutput.additionalContext
}

test('비식별 원발화 순서에서 옛 15분 점검 뒤에도 위임·편집 전 중단 경고가 남고 직접 재개로 끝난다', async () => {
  const { ask, before, edit } = replayConversation()
  const { directPause, scheduledCheck, directResume } = corpus.actionReplays.redacted
  const task = corpus.actionReplays.synthetic.delegation
  const checkPause = async () => {
    assert.equal(preparedBefore(await before(task), paused), paused)
    assert.equal(preparedBefore(await edit(), paused), paused)
  }

  assert.equal((await ask(directPause, { warning: paused })).split('\n')[0], paused)
  await checkPause()
  assert.equal(await ask(scheduled(scheduledCheck.excerpt, scheduledCheck.label), { warning: paused }), paused)
  await checkPause()
  assert.equal((await ask(directResume)).split('\n')[0], resumed)
  assert.deepEqual(await before(task), {})
  const context = preparedBefore(await edit(), undefined)
  assert.ok(!context.includes(paused))
  assert.ok(context.includes(corpus.files.find(item => item.id === 'F01').pairedTests[0]))
})

test('유사 예시에서 같은 재개 문구도 직접 요청만 중단을 풀며 기존 인원 제한은 남는다', async () => {
  const { ask, before, edit } = replayConversation()
  const { pause, nextRequest, delegation } = corpus.actionReplays.synthetic
  const { directResume } = corpus.actionReplays.redacted
  await ask(corpus.workerLimits.cap)
  const prior = await before(delegation)
  assert.match(prior.systemMessage, /최소 4개가 최대 3개 기준과 충돌/)
  for (const [prompt, source] of [[pause], [directResume, 'scheduled'], [nextRequest]]) {
    assert.equal((await ask(prompt, { source, warning: paused })).split('\n')[0], paused)
    assert.equal(preparedBefore(await before(delegation), paused), paused)
    assert.equal(preparedBefore(await edit(), paused), paused)
  }
  assert.equal((await ask(directResume)).split('\n')[0], resumed)
  assert.deepEqual(await before(delegation), prior)
})

test('중단 중 바꾼 하한은 사용자가 직접 재개한 뒤에만 위임 판단에 쓰인다', async () => {
  const { ask, before } = replayConversation()
  const { directPause, directResume } = corpus.actionReplays.redacted
  const { delegation, revisedFloor, limitedDelegation, history } = corpus.actionReplays.synthetic
  const { cap } = corpus.workerLimits
  const floor = '동시 에이전트는 최소 5개입니다. 이 하한을 상한으로 삼지 마세요.'
  const stillPaused = async () => assert.equal(preparedBefore(await before(limitedDelegation), paused), paused)

  assert.match(await ask(cap), /^동시 에이전트는 최대 3개/)
  assert.match((await before(delegation)).systemMessage, /최소 4개가 최대 3개 기준과 충돌/)
  assert.equal((await ask(directPause, { warning: paused })).split('\n')[0], paused)
  await stillPaused()
  assert.equal((await ask(directResume, { agent_id: 'reviewer', warning: paused })).split('\n')[0], paused)
  await stillPaused()
  assert.equal(await ask(scheduled(directResume), { warning: paused }), paused)
  await stillPaused()
  assert.equal((await ask(`> ${directResume}`, { warning: paused })).split('\n')[0], paused)
  await stillPaused()

  // 인용한 상한과 새 하한을 섞지 않는다. 사람이 수를 바꿔도 재개 요청은 별도로 필요하다.
  const changed = await ask(`> ${cap}\n${revisedFloor}`, { warning: paused })
  assert.deepEqual(changed.split('\n\n').slice(0, 2), [paused, floor])
  assert.doesNotMatch(changed, /최대 3개|중단이 해제/)
  await stillPaused()
  const released = await ask(directResume)
  assert.equal(released.split('\n')[0], resumed)
  assert.doesNotMatch(released, /중단했습니다|(?:최대|최소) [34]개|기준과 충돌/)
  const conflict = '위임 내용의 최대 4개가 최소 5개 기준과 충돌할 수 있습니다. 실행 전에 같은 범위인지 확인하세요.'
  assert.equal(preparedBefore(await before(limitedDelegation), conflict), floor + '\n' + conflict)
  assert.equal(preparedBefore(await before(delegation), undefined),
    floor + '\n위임할 인원과 전체 동시 인원 기준을 대조하세요. 하위 과제 수는 별도로 확인하세요.')

  const summary = await ask(history)
  assert.ok(summary.includes(floor))
  assert.deepEqual(summary.match(/\d+개/g), ['5개'])
  assert.doesNotMatch(summary, /중단했습니다|중단이 해제/)
  const changes = [...summary.matchAll(/^\d\d-\d\d \d\d:\d\d:\d\d (.+)$/gm)].map(([, kind]) => kind)
  assert.deepEqual(changes, ['상한 지정', '작업 중단', '하한 지정', '작업 재개'])
})

test('유사 예시에서 읽기 전용만 다음 직접 요청으로 끝나며 작업자 수 충돌 경고는 유지된다', async () => {
  const { ask, before, edit } = replayConversation()
  const { readOnly: request, nextRequest, delegation } = corpus.actionReplays.synthetic
  const cap = '동시 에이전트는 최대 3개입니다. 상한까지 채울 의무는 없습니다.'
  const conflict = '위임 내용의 최소 4개가 최대 3개 기준과 충돌할 수 있습니다. 실행 전에 같은 범위인지 확인하세요.'
  const checkBoth = async () => {
    const context = preparedBefore(await before(delegation), readOnly + '\n' + conflict)
    assert.equal(context, readOnly + '\n\n' + cap + '\n' + conflict)
    assert.equal(preparedBefore(await edit(), readOnly).split('\n')[0], readOnly)
  }

  assert.equal((await ask(corpus.workerLimits.cap)).split('\n')[0], cap)
  assert.equal((await ask(request)).split('\n')[0], readOnly)
  await checkBoth()
  for (const prompt of [scheduled(nextRequest), assigned(nextRequest), `“${nextRequest}”`]) {
    assert.doesNotMatch(await ask(prompt), /읽기 전용 조건이 끝났습니다/)
    await checkBoth()
  }
  assert.equal((await ask(nextRequest)).split('\n')[0], '직전 요청의 읽기 전용 조건이 끝났습니다. 이번 요청의 범위와 권한을 따르세요.')
  assert.equal(preparedBefore(await before(delegation), conflict), cap + '\n' + conflict)
  const reply = await edit()
  assert.equal(reply.systemMessage, undefined)
  assert.ok(!reply.hookSpecificOutput?.additionalContext.includes(readOnly))
})
