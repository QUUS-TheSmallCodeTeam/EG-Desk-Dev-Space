// 여는 훅 없이 요약된 대화가 늘 붙는 글을 되찾는지 본다. Codex가 스스로 띄운 작업자에는 그 훅이 아예 오지 않고, 본 대화에서는 훅이 끊길 수 있다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { runHook } from '../src/hooks.mjs'
import { fixtureRepo, hookRunner } from './helpers.mjs'

// 글쓰기 안내의 요지 한 줄도 늘 붙는 쪽과 함께 오가고, 함께 사라지고, 함께 다시 온다.
const WRITING = '사람이 읽을 글을 쓸 때: '
const ALWAYS = ['rule/active-path', 'rule/anti-slop-briefing', 'rule/desk-experience', 'rule/doc-precedence', 'rule/hygiene-tests', WRITING]
const mark = id => (id === WRITING ? id : `[${id}, `)
const given = text => ALWAYS.filter(id => text.includes(mark(id)))

/** 설치된 Codex 0.180이 남기는 것만 놓는다: 부모의 session_id와 작업자의 agent_id, 작업자 자신의 기록, 기록의 요약 줄(type: compacted). */
function worker(agent_id = 'codex-worker') {
  const repo = fixtureRepo()
  const hook = hookRunner(repo.env, repo.root)
  const sessions = path.join(repo.env.HOME, '.codex', 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  const transcript_path = path.join(sessions, `rollout-fixture-${agent_id}.jsonl`)
  const put = row => fs.appendFileSync(transcript_path, JSON.stringify({ timestamp: new Date().toISOString(), ...row }) + '\n')
  // 요약 줄은 남긴 대화를 통째로 담아 1MB를 넘기도 한다.
  const compacted = timestamp => put({ ...(timestamp && { timestamp }), type: 'compacted', payload: { message: '', replacement_history: [{ type: 'compaction', encrypted_content: 'x'.repeat(1_600_000) }] } })
  const base = { session_id: 'codex-parent', agent_id, agent_type: 'default', transcript_path }
  put({ type: 'session_meta', payload: { id: agent_id } })
  return { ...repo, hook, compacted,
    start: () => hook('SubagentStart', base),
    shell: (cmd, extra) => hook.tool('exec_command', { cmd }, { ...base, ...extra }) }
}

test('Codex가 스스로 띄운 작업자가 요약되면 늘 붙는 글을 다음 도구 앞에서 한 번 다시 붙인다', () => {
  const { start, shell, compacted, root } = worker()
  compacted(new Date(Date.now() - 5000).toISOString()) // 부모의 대화를 물려받은 작업자의 기록에는 부모가 겪은 요약도 있다.
  assert.deepEqual(given(start()), ALWAYS)
  assert.equal(shell('ls'), '', '요약되지 않았으면 다시 붙이지 않는다')
  for (const round of ['첫째 요약', '둘째 요약']) {
    compacted()
    const again = shell('ls')
    assert.deepEqual(given(again), ALWAYS, round)
    assert.ok(again.length <= 4000, 'Codex가 도구 앞 훅에서 받는 길이')
    assert.equal(shell('ls'), '', round)
  }
  assert.ok(!given(shell('ls', { agent_id: undefined, transcript_path: path.join(root, 'none.jsonl') })).length, '작업자의 요약으로 본 대화에 붙이지 않는다')
})

test('작업자가 요약된 뒤에 받은 글은 다시 붙이지 않고, 요약 앞에 받은 글은 파일을 만지면 다시 붙는다', () => {
  const { start, shell, compacted } = worker()
  const css = 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'
  start()
  const before = shell(`cat ${css}`)
  const rule = /\[(rule\/[\w-]+), /.exec(before)?.[1]
  assert.ok(rule, '파일에 걸린 글을 받는다')
  compacted()
  const after = shell(`cat ${css}`)
  assert.ok(given(after).length === ALWAYS.length || after.includes(`[${rule}, `), '사라진 글이 다시 온다')
  const next = shell('ls')
  assert.deepEqual([...new Set([...given(after), ...given(next)])].sort(), ALWAYS)
  assert.equal(after.split(`[${rule}, `).length + next.split(`[${rule}, `).length - 2, 1, '요약 뒤에는 한 번만')
})

/** 여는 훅이 있는 두 엔진의 본 대화. 시계를 함께 옮기려고 훅을 이 프로세스에서 돌린다. */
function conversation(t, engine) {
  let now = Date.parse('2026-12-29T08:00:00.000Z')
  t.mock.timers.enable({ apis: ['Date'], now })
  const { env, root } = fixtureRepo()
  const claude = engine === 'claude', session_id = 'missed-' + engine
  const folder = path.join(env.HOME, ...(claude ? ['.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-')] : ['.codex', 'sessions']))
  fs.mkdirSync(folder, { recursive: true })
  const transcript_path = path.join(folder, claude ? `${session_id}.jsonl` : `rollout-fixture-${session_id}.jsonl`)
  const compact = () => fs.appendFileSync(transcript_path, JSON.stringify({ timestamp: new Date(now).toISOString(),
    ...(claude ? { type: 'system', subtype: 'compact_boundary' } : { type: 'compacted', payload: {} }) }) + '\n')
  fs.writeFileSync(transcript_path, '')
  return { compact, pass(ms) { now += ms; t.mock.timers.tick(ms) },
    async hook(event, input) {
      const out = await runHook(event, JSON.stringify({ session_id, transcript_path, cwd: root, hook_event_name: event, ...input }), { env: { ...env, ...(claude && { CLAUDE_PROJECT_DIR: root }) } })
      return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
    } }
}

for (const [engine, most] of [['claude', 9400], ['codex', 8000]]) {
  test(`요약 직후의 여는 훅이 글을 내지 못했으면 다음 차례가 한 번 낸다: ${engine}`, async t => {
    const talk = conversation(t, engine)
    const say = prompt => talk.hook('UserPromptSubmit', { prompt })
    const turns = {
      알림: '<task-notification>\n<task-id>fixture</task-id>\n<status>completed</status>\n<summary>시험이 끝났습니다.</summary>\n</task-notification>',
      예약: '[T3 Code: scheduled task "아침 확인" sent this prompt, not the user typing in this chat.]\n\n어제 한 일을 살펴 주세요.',
      말: '온톨로지에서 물리층과 가상층의 관계를 확인해 줘',
    }
    assert.deepEqual(given(await talk.hook('SessionStart', { source: 'startup' })), ALWAYS)
    for (const [kind, prompt] of Object.entries(turns)) {
      talk.pass(20 * 60_000)
      assert.deepEqual(given(await say(prompt)), [], kind + ': 요약되지 않았으면 내지 않는다')
      talk.compact()
      talk.pass(5000)
      const text = await say(prompt)
      assert.deepEqual(given(text), ALWAYS, kind)
      assert.ok(text.length <= most, `${kind}: ${text.length}자`)
      if (kind === '말') assert.match(text, /\[concept\/ontology, /, '질문에 맞는 글도 함께 온다')
      assert.deepEqual(given(await say(prompt)), [], kind + ': 한 번만')
    }
    talk.pass(20 * 60_000)
    assert.deepEqual(given(await talk.hook('SessionStart', { source: 'compact' })), ALWAYS)
    talk.pass(2000)
    talk.compact()
    talk.pass(5000)
    assert.deepEqual(given(await say(turns.말)), [], '요약 줄이 여는 훅보다 조금 늦게 적혀도 또 내지 않는다')
  })
}
