import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { loadCatalog } from '../src/indexer.mjs'
import { promptReceipt, receiptOutcome, rememberTopic, topicFrame } from '../src/routing-events.mjs'
import { storagePaths } from '../src/schema.mjs'
import { decisionAnswers, decisionBridge, fixtureRepo, hookRunner, NATIVE, optionFor, t3Record, tempDir, WRAPPER } from './helpers.mjs'

const id = 'concept/ontology'
const title = loadCatalog().pages.find(page => page.id === id).title
const topic = '온톨로지에서 물리층과 가상층의 관계를 확인해 줘'
const option = body => optionFor(body, title)
const choose = body => decisionAnswers(body, { weights: Object.fromEntries(Object.keys(body.questions).flatMap(key =>
  /^(ask|pick)_/.test(key) ? [[key, { [option(body)]: 0.8 }]] : [])) })

function harness(repo, bridge) {
  const env = { ...repo.env, EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL }
  const argv = (args, extra = {}, cwd = repo.root) => spawnSync(WRAPPER, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' })
  function hook(event, input, { provider = 'codex', cwd = repo.root, extra = {} } = {}) {
    const agy = provider === 'antigravity'
    const payload = agy ? { cwd, conversationId: 'fixture-agy', hookEventName: event, ...input }
      : { cwd, session_id: 'fixture-codex', hook_event_name: event, ...input }
    return new Promise((resolve, reject) => {
      const child = spawn(WRAPPER, [agy ? 'hook-agy' : 'hook', event], { cwd,
        env: { ...env, ...(provider === 'claude' && { CLAUDE_PROJECT_DIR: cwd }), ...extra } })
      let out = ''
      child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
      child.on('error', reject)
      child.on('close', status => {
        try {
          assert.equal(status, 0)
          const reply = out ? JSON.parse(out) : null
          assert.ok(!reply?.decision && !reply?.hookSpecificOutput?.permissionDecision)
          resolve(reply?.hookSpecificOutput?.additionalContext ?? reply?.injectSteps?.[0]?.systemMessage.systemMessage ?? '')
        } catch (error) { reject(error) }
      })
      child.stdin.end(JSON.stringify(payload))
    })
  }
  return { argv, hook }
}

test('공용 스위치는 CLI를 닫거나 worktree, 대화, 제공자를 바꿔도 유지되고 환경변수가 우선한다', async t => {
  const repo = fixtureRepo()
  const tree = repo.addWorktree('second')
  const bridge = await decisionBridge(t, { answer: choose })
  const { argv, hook } = harness(repo, bridge)
  const settings = (verb, env, cwd) => {
    const child = argv(['decision', verb], env, cwd)
    assert.equal(child.status, 0, child.stderr)
    return JSON.parse(child.stdout)
  }
  assert.equal(settings('status').enabled, false)
  assert.equal(settings('on').source, 'wiki')
  assert.equal(settings('status', {}, tree).enabled, true)
  for (const [i, provider] of ['codex', 'claude', 'antigravity'].entries()) {
    const agy = provider === 'antigravity'
    const result = await hook(agy ? 'PreInvocation' : 'UserPromptSubmit', agy
      ? { invocationNum: 0, lastUserInput: topic }
      : { session_id: 'fresh-' + provider, prompt: topic }, { provider, cwd: i === 1 ? tree : repo.root })
    assert.ok(result.includes(id), provider)
    assert.equal(bridge.asked.length, (i + 1) * 3, provider)
  }
  const assigned = '[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\nAct as the test sub-agent for this task.\n\n' + topic
  assert.match(await hook('UserPromptSubmit', { session_id: 'fresh-worker', prompt: assigned }), /맡은 일과 이어지는 공개 자료/)
  assert.equal(bridge.asked.length, 10)
  const foreign = tempDir()
  assert.equal(await hook('UserPromptSubmit', { prompt: topic }, { cwd: foreign }), '')
  await hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git push', workdir: repo.root } }, { cwd: foreign })
  await hook('UserPromptSubmit', { prompt: topic }, { extra: { EGDESK_DEV_WIKI_DECISION: 'off' } })
  assert.equal(bridge.asked.length, 10)
  assert.equal(settings('off', { EGDESK_DEV_WIKI_DECISION: 'on' }).enabled, true)
  assert.equal(settings('status').enabled, false)
  const report = JSON.parse(argv(['doctor', '--json']).stdout)
  assert.ok(report.decision.lastResponse.at)
  assert.equal(report.decision.usableResponses, 10)
})

test('계획은 항목마다 한 배치로 준비하고 큰 행동은 셸 원문 없이 종류만 한 턴에 한 번 보낸다', async t => {
  const repo = fixtureRepo()
  const lease = 'protocol/dev-wiki-team-edition-and-lease'
  const leaseTitle = loadCatalog().pages.find(page => page.id === lease).title
  const bridge = await decisionBridge(t, { answer: body => /원격에 올리기/.test(JSON.stringify(body))
    ? decisionAnswers(body, { weights: { ask_0: { [optionFor(body, leaseTitle)]: 0.8 } } }) : choose(body) })
  const { argv, hook } = harness(repo, bridge)
  assert.equal(argv(['decision', 'on']).status, 0)
  const plan = (todos, provider = 'claude') => hook('PostToolUse',
    provider === 'antigravity' ? { toolCall: { name: 'todo_write', args: { todos } } } : { tool_name: 'TodoWrite', tool_input: { todos } },
    { provider })
  const todos = [{ content: topic, status: 'pending' }, { content: '미니맵을 눌러 카메라를 옮긴다', status: 'in_progress' }]
  assert.equal(await plan(todos), '')
  assert.deepEqual(Object.keys(bridge.asked[0].questions), ['ask_0', 'ask_1'])
  await plan([todos[1], { ...todos[0], status: 'completed' }])
  assert.equal(bridge.asked.length, 1)
  // The actual tool command is never sent. An instruction in a quoted argument is not a second action.
  const command = 'git push origin review-fixture'
  const shell = (provider, invocation = 'one') => hook('PreToolUse', provider === 'antigravity'
    ? { turnId: invocation, toolCall: { name: 'run_command', args: { CommandLine: command } } }
    : { turnId: invocation, tool_name: 'exec_command', tool_input: { cmd: command } }, { provider })
  assert.ok((await shell('codex')).includes(lease))
  await shell('codex')
  assert.equal(bridge.asked.length, 2)
  assert.match(bridge.asked[1].questions.ask_0.instructions, /원격에 올리기/)
  assert.doesNotMatch(JSON.stringify(bridge.asked), /review-fixture|git push origin/)
  assert.equal(await shell('antigravity'), '')
  assert.ok((await hook('PreInvocation', { invocationNum: 1 }, { provider: 'antigravity' })).includes(lease))
  assert.equal(bridge.asked.length, 3)
})

test('요약 뒤에 남은 판을 건너뛰고 현재 주제에서 사라진 판을 즉시 다시 붙인다', async t => {
  const repo = fixtureRepo()
  const bridge = await decisionBridge(t, { answer: choose })
  const { argv, hook } = harness(repo, bridge)
  assert.equal(argv(['decision', 'on']).status, 0)
  const session_id = 'compact-fixture'
  const sessions = path.join(repo.env.HOME, '.codex', 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  const transcript_path = path.join(sessions, 'rollout-fixture-' + session_id + '.jsonl')
  fs.writeFileSync(transcript_path, '')
  const input = { session_id, transcript_path }
  const pre = await hook('UserPromptSubmit', { ...input, prompt: topic })
  assert.ok(pre.includes(id))
  assert.ok(!(await hook('UserPromptSubmit', { ...input, prompt: topic })).includes(id))
  const compact = text => fs.appendFileSync(transcript_path, JSON.stringify({ type: 'compacted', payload: { replacement_history: text ?
    [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }] : [] } }) + '\n')
  compact(pre)
  await hook('SessionStart', { ...input, source: 'compact' })
  assert.ok(!(await hook('UserPromptSubmit', { ...input, prompt: topic })).includes(id))
  compact()
  assert.match(await hook('SessionStart', { ...input, source: 'compact' },
    { extra: { EGDESK_DEV_WIKI_CODEX_CONTEXT: 'expanded' } }), /## 참고 자료: .*\[concept\/ontology, 1판\]/)
  assert.doesNotMatch(await hook('UserPromptSubmit', { ...input, prompt: topic }), /concept\/ontology/)
})

test('끝났다고 알린 글이 다른 주제에서 다시 걸리면 전문 대신 다시 적용한다는 한 줄만 붙인다', async t => {
  const pages = ['concept/ontology', 'protocol/briefing', 'protocol/managed-data-erasure'].map(id => loadCatalog().pages.find(page => page.id === id))
  const [graph, brief, erase] = pages
  let wanted = {}, heard
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { topic: { [heard]: 1 }, ...Object.fromEntries(Object.keys(body.questions).filter(key => /^(ask|pick)_/.test(key))
    .map(key => [key, Object.fromEntries(Object.entries(wanted).map(([title, weight]) => [optionFor(body, title), weight]).filter(([option]) => option))])) } }) })
  const repo = fixtureRepo()
  const t3 = t3Record(t, repo.dir, 'codex')
  const { argv, hook } = harness(repo, bridge)
  assert.equal(argv(['decision', 'on']).status, 0)
  const say = (prompt, weights, linked = 'new') => {
    wanted = weights
    heard = linked
    t3.person(prompt, { status: 'running' })
    return hook('UserPromptSubmit', { session_id: NATIVE, prompt }, { extra: t3.env })
  }
  assert.match(await say(topic, { [graph.title]: 0.8 }), /\[concept\/ontology, 1판\]/)
  assert.match(await say('책상 브리핑은 어떤 카드로 보여 주는지 확인해 줘', { [brief.title]: 0.8 }), /적용을 마칩니다/)
  const back = await say('지운 기록이 복구 사본에서 다시 나오는지, 온톨로지 개념도 같은지 확인해 줘', { [erase.title]: 0.5, [graph.title]: 0.3 })
  assert.match(back, /\[protocol\/managed-data-erasure, 1판\]/)
  assert.ok(back.includes(`앞에서 받은 글 가운데 이번 말에도 적용되는 것: ${graph.title} [${graph.id}]`), back.slice(0, 400))
  assert.doesNotMatch(back, /\[concept\/ontology, 1판\]/)
  // 같은 주제를 이어 말하면 이미 적용 중이라 또 알리지 않는다.
  assert.doesNotMatch(await say('지운 기록이 복구 사본에 남는 자리도 이어서 봐 줘', { [erase.title]: 0.5, [graph.title]: 0.3 }, 'n2'), /적용되는 것|다시 적용합니다/)
})

test('적어 둔 주제의 모양이 어긋나도 그 대화의 다음 말에 위키 글이 붙는다', async () => {
  const repo = fixtureRepo()
  const { hook } = harness(repo, { env: repo.env })
  const say = (provider, prompt) => provider === 'antigravity' ? hook('PreInvocation', { invocationNum: 0, lastUserInput: prompt }, { provider })
    : hook('UserPromptSubmit', { session_id: 'uneven-' + provider, prompt }, { provider })
  const uneven = { codex: {}, claude: [1], antigravity: { topic: 'a', selected: [], history: [['x', 'a']], topics: [{ topic: 'a' }] } }
  for (const [provider, state] of Object.entries(uneven)) {
    assert.match(await say(provider, topic), /\[concept\/ontology, 1판\]/, provider)
    const index = new DatabaseSync(storagePaths(repo.env).indexPath)
    assert.ok(index.prepare("UPDATE wiki_routing_state SET value_json = ? WHERE slot = 'prompt'").run(JSON.stringify(state)).changes)
    index.close()
    assert.match(await say(provider, '책상 브리핑은 어떤 카드로 보여 주는지 확인해 줘'), /\[protocol\/briefing, 1판\]/, provider)
  }
})

test('Claude 대화를 가까이 두 번 요약해도 늘 붙는 글이 다시 온다', () => {
  const { env, root } = fixtureRepo()
  const session_id = 'claude-compact-twice'
  const dir = path.join(env.HOME, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'))
  const transcript_path = path.join(dir, session_id + '.jsonl')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(transcript_path, '')
  const hook = hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root)
  const put = row => fs.appendFileSync(transcript_path, JSON.stringify({ sessionId: session_id, cwd: root, ...row }) + '\n')
  const start = source => hook('SessionStart', { session_id, transcript_path, source })
  const reply = () => put({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '했어요.' }] } })
  assert.match(start('startup'), /\[rule\/desk-experience, /)
  reply()
  for (const round of ['첫째', '둘째', '셋째']) {
    // 실제 차례대로 훅이 먼저 돌고, 그다음에 경계 줄과 훅이 붙인 글이 적힌다.
    const text = start('compact')
    assert.match(text, /\[rule\/desk-experience, /, round)
    put({ type: 'system', subtype: 'compact_boundary' })
    put({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [text] } })
    reply()
  }
})

test('훅이 낸 글이 끝난 턴의 Codex 기록에 빠졌으면 다음 질문에 다시 붙인다', async t => {
  const repo = fixtureRepo()
  const bridge = await decisionBridge(t, { answer: choose })
  const { argv, hook } = harness(repo, bridge)
  assert.equal(argv(['decision', 'on']).status, 0)
  const session_id = 'lost-fixture'
  const sessions = path.join(repo.env.HOME, '.codex', 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  const transcript_path = path.join(sessions, 'rollout-fixture-' + session_id + '.jsonl')
  fs.writeFileSync(transcript_path, '')
  const input = { session_id, transcript_path, prompt: topic }
  assert.match(await hook('UserPromptSubmit', input), /concept\/ontology/)
  const finish = () => fs.appendFileSync(transcript_path, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n')
  finish()
  const received = await hook('UserPromptSubmit', input)
  assert.match(received, /concept\/ontology/)
  fs.appendFileSync(transcript_path, JSON.stringify({ type: 'response_item',
    payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: received }] } }) + '\n')
  finish()
  assert.doesNotMatch(await hook('UserPromptSubmit', input), /concept\/ontology/)
})

test('도구를 많이 쓴 긴 차례에서도 붙인 글이 기록에 들어갔는지 가린다', () => {
  const file = path.join(tempDir('long-turn-'), 'record.jsonl')
  const notice = '<SYSTEM_MESSAGE>\nThe following system message was injected by a PreInvocation hook:\n'
  const engines = {
    codex: {
      given: text => ({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text }] } }),
      work: output => [{ type: 'response_item', payload: { type: 'function_call', name: 'exec_command' } }, { type: 'response_item', payload: { type: 'function_call_output', output } }],
      done: { type: 'event_msg', payload: { type: 'task_complete' } },
    },
    claude: {
      given: text => ({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'UserPromptSubmit', content: [text] } }),
      work: output => [{ type: 'assistant', message: { content: [{ type: 'tool_use' }] } }, { type: 'user', message: { content: [{ type: 'tool_result', content: output }] } }],
      done: { type: 'assistant', message: { stop_reason: 'end_turn' } },
    },
    antigravity: {
      given: text => ({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: notice + text + '\n</SYSTEM_MESSAGE>' }),
      work: output => [{ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', tool_calls: [{}] }, { type: 'RUN_COMMAND', content: output }],
      done: { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE' },
    },
  }
  const text = '이번 말에 붙인 위키 글이에요.'
  const long = '가나다라'.repeat(40_000)
  for (const [provider, { given, work, done }] of Object.entries(engines)) {
    const outcome = (...rows) => {
      fs.writeFileSync(file, '{"type":"앞 차례"}\n')
      const receipt = promptReceipt(file, text, [{ id, rev: 1 }])
      fs.appendFileSync(file, rows.flat().map(row => JSON.stringify(row) + '\n').join(''))
      assert.ok(fs.statSync(file).size > 3 * 1024 * 1024, '기록의 끝 1MB만 보아서는 붙인 자리가 안 보이는 길이')
      return receiptOutcome(file, provider, receipt)
    }
    const turn = Array.from({ length: 8 }, () => work(long)).flat()
    assert.equal(outcome(given(text), turn, done), 'received', provider)
    assert.equal(outcome(given('다른 글'), turn, done), 'missing', provider)
    assert.equal(outcome(given('다른 글'), turn), null, provider + ': 아직 끝나지 않은 차례')
    assert.equal(outcome({ type: '모르는 줄', long: long.repeat(4) }, turn, done), null, provider + ': 답이 시작된 데까지 못 봤으면 없다고 하지 않는다')
  }
})

test('같은 주제는 미뤄 둔 쪽을 이어 받고 새 주제는 따로 연다', () => {
  const first = topicFrame(null, '가상층 그래프', [], null, ['concept/ontology'])
  const next = topicFrame(first, '시점도 표시해 줘', ['가상층 그래프'], 'n0', [])
  assert.equal(next.topic, first.topic)
  const change = topicFrame(next, '리소스 사용량은?', ['가상층 그래프', '시점도 표시해 줘'], 'new', ['protocol/resource-use'])
  assert.notEqual(change.topic, first.topic)
  assert.equal(topicFrame(change, '그래프를 다시 보자', ['가상층 그래프'], 'n0', []).topic, first.topic)
})

test('맞장구와 이어 하라는 말은 전에 같은 말을 했어도 하던 주제를 잇는다', () => {
  const graph = topicFrame(topicFrame(null, '가상층 그래프', [], null, ['concept/ontology']), '좋아, 그대로 가자', [], null, [])
  const map = topicFrame(graph, '미니맵을 정리해 줘', ['가상층 그래프'], 'new', ['ref/map'])
  const camera = topicFrame(rememberTopic(map, ['ref/map'], [], []), '카메라를 옮겨도 돼?', ['가상층 그래프'], 'new', ['ref/camera'])
  assert.notEqual(camera.topic, graph.topic)
  const next = (text, pages) => topicFrame(camera, text, [], null, pages).topic
  assert.equal(next('좋아, 그대로 가자', []), camera.topic)
  for (const text of ['왜 벌써 끝내? 계속 해', '아니, 마저 진행해 줘.', '계속']) assert.equal(next(text, ['vision/product-frame']), camera.topic, text)
  // 무엇을 이어 할지 든 말은 그 주제로 읽는다.
  assert.equal(next('가상층 그래프', ['concept/ontology']), graph.topic)
  assert.equal(next('미니맵 정리를 마저 해 줘', ['ref/map']), map.topic)
})

test('모델이 답하지 않은 차례에 앞과 다른 쪽이 걸려도 하던 주제를 잇고, 다시 부를 쪽은 이번 말의 것부터 열두 개다', () => {
  const kept = (frame, pages) => rememberTopic(frame, pages, [], pages, pages)
  const bar = kept(topicFrame(null, '상단 바에 버튼을 새로 넣어도 돼?', [], null, ['ref/bar']), ['ref/bar'])
  const cards = topicFrame(bar, '보드에 놓인 다른 카드도 그렇게 보이게 해 줘', [], null, ['ref/card'])
  assert.equal(cards.topic, bar.topic)
  assert.notEqual(topicFrame(bar, '보드에 놓인 다른 카드도 그렇게 보이게 해 줘', ['상단 바에 버튼을 새로 넣어도 돼?'], 'new', ['ref/card']).topic, bar.topic, '모델이 새 이야기라고 하면 나눈다')
  assert.deepEqual(kept(cards, ['ref/bar', 'ref/card']).selected, ['ref/card', 'ref/bar'])
  const long = Array.from({ length: 20 }, (_, i) => 'ref/' + i)
  assert.deepEqual(kept(cards, [...long, 'ref/card']).selected, ['ref/card', ...long.slice(0, 11)])
})
