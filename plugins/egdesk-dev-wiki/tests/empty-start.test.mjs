// 여는 훅이 글을 내지 못한 대화와 작업자. 판을 바꾸는 사이에 열렸거나 훅이 시한에 끊기면 늘 붙는 글을 받지 못한 채 시작한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { WRAPPER, fixtureRepo, hookRunner } from './helpers.mjs'

// 글쓰기 안내의 요지 한 줄도 늘 붙는 쪽과 함께 오가고, 함께 사라지고, 함께 다시 온다.
const WRITING = '사람이 읽을 글을 쓸 때: '
const ALWAYS = ['rule/active-path', 'rule/anti-slop-briefing', 'rule/desk-experience', 'rule/doc-precedence', 'rule/hygiene-tests', WRITING]
const mark = id => (id === WRITING ? id : `[${id}, `)
const given = text => ALWAYS.filter(id => text.includes(mark(id)))
const ZOOM = 'semantic zoom 문턱값 알려줘'
const TASK = '[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n' + ZOOM

/** 엔진이 부르는 그대로 훅을 부른다. 붙은 글만 돌려준다. */
function engine(name) {
  const { env, root } = fixtureRepo()
  const on = { ...env, EGDESK_DEV_WIKI_START_FILL: undefined, ...(name === 'claude' && { CLAUDECODE: '1', CLAUDE_PROJECT_DIR: root }) }
  const agy = name === 'antigravity'
  const call = (event, fields) => new Promise((resolve, reject) => {
    const child = spawn(WRAPPER, [agy ? 'hook-agy' : 'hook', event], { cwd: root, env: on })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
    child.on('error', reject).on('close', () => {
      const reply = out ? JSON.parse(out) : {}
      resolve(reply.hookSpecificOutput?.additionalContext ?? reply.injectSteps?.map(step => step.systemMessage.systemMessage).join('\n\n') ?? '')
    })
    child.stdin.end(JSON.stringify({ hook_event_name: event, cwd: root, ...fields }))
  })
  let steps = 0
  return {
    env: on, root,
    start: id => call('SessionStart', agy ? { conversationId: id, workspacePaths: [root] } : { session_id: id, source: 'startup' }),
    say: (id, prompt) => (agy ? call('PreInvocation', { conversationId: id, workspacePaths: [root], invocationNum: 0, initialNumSteps: steps += 2, lastUserInput: prompt })
      : call('UserPromptSubmit', { session_id: id, prompt })),
    tool: (id, agent_id, command) => call('PreToolUse', { session_id: id, agent_id, agent_type: 'default', tool_name: 'Bash', tool_input: { command } }),
  }
}

for (const name of ['claude', 'codex', 'antigravity']) {
  test(`${name}: 여는 훅이 글을 내지 못한 대화는 첫 말에서 시작 글을 함께 받고, 그다음 말에는 다시 받지 않는다`, async () => {
    const { start, say } = engine(name)
    const first = await say('empty', ZOOM)
    assert.deepEqual(given(first), ALWAYS)
    assert.ok(first.indexOf('[rule/active-path, ') < first.indexOf('[protocol/semantic-zoom, '), '늘 붙는 글이 먼저, 이 말에 걸린 글이 그다음')
    assert.ok(first.length <= 9400, `${first.length}자`)
    assert.deepEqual(given(await say('empty', '보드 전환기 자리를 알려줘')), [])
    assert.deepEqual(given(await say('handed', TASK)), ALWAYS, '맡긴 대화의 첫 말도 같다')
    assert.deepEqual(given(await start('normal')), ALWAYS)
    const usual = await say('normal', ZOOM)
    assert.deepEqual(given(usual), [], '시작 글을 받은 대화에는 지금처럼 이 말에 걸린 글만 간다')
    assert.match(usual, /\[protocol\/semantic-zoom, /)
  })

  test(`${name}: 여는 훅과 첫 말의 훅이 거의 함께 돌아도 시작 글은 한 번만 붙는다`, async () => {
    const { start, say } = engine(name)
    await start('warm') // 처음 쓰는 위키를 채우는 시간이 겹침을 가리지 않게 한다.
    for (const [i, gap] of [0, 60, 200, -60, -200].entries()) {
      const wait = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)))
      const both = (await Promise.all([wait(gap).then(() => start('pair-' + i)), wait(-gap).then(() => say('pair-' + i, ZOOM))])).join('\n')
      for (const id of [...ALWAYS, 'protocol/semantic-zoom']) assert.equal(both.split(mark(id)).length - 1, 1, `${id}, 여는 훅이 ${gap}ms 늦게`)
    }
  })
}

test('시작 훅이 글을 내지 못한 작업자는 첫 도구 앞에서 시작 글을 한 번 받는다', async () => {
  for (const name of ['claude', 'codex']) {
    const { start, tool } = engine(name)
    await start('lead')
    const first = await tool('lead', 'worker-1', 'ls apps')
    assert.deepEqual(given(first), ALWAYS, name)
    assert.ok(first.length <= (name === 'claude' ? 6200 : 4000), `${name} ${first.length}자`)
    assert.equal(await tool('lead', 'worker-1', 'ls docs'), '', name)
  }
})

test('기록을 남기지 않는 때와 끈 때에는 첫 말마다 시작 글을 되풀이하지 않는다', async () => {
  const { env, root } = engine('codex')
  for (const extra of [{ EGDESK_DEV_WIKI_READONLY: 'on' }, { EGDESK_DEV_WIKI_START_FILL: 'off' }]) {
    const hook = hookRunner({ ...env, ...extra }, root)
    assert.deepEqual(given(hook('UserPromptSubmit', { prompt: ZOOM })), [], path.basename(JSON.stringify(extra)))
  }
})
