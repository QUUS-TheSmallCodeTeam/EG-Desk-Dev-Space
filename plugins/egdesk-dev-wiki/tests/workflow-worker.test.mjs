// 워크플로 작업자가 시작하는 순간. Claude Code가 그때까지 적어 두는 것만 놓는다.
// 있는 것: 실행 폴더의 journal.jsonl에 적힌 작업자 번호, 스크립트를 글로 넘겼으면 실행 번호가 붙은 사본.
// 없는 것: 작업자의 기록과 meta.json(시작 훅이 끝난 뒤에 생긴다), 훅 입력의 부모 도구 번호.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fixtureRepo, git, hookRunner } from './helpers.mjs'

const ONTOLOGY = "export const meta = { name: 'ontology-layers' }\nawait agent('온톨로지의 가상층과 물리층을 견준다')\n"
const ZOOM = "export const meta = { name: 'zoom-frames' }\nawait agent('Semantic Zoom과 개념 프레임을 살핀다')\n"
const PLAIN = "export const meta = { name: 'plain' }\nawait agent('숫자 네 개를 더한다')\n"

function claude(session_id = 'workflow-worker', from = repo => repo.root) {
  const repo = fixtureRepo()
  const { env } = repo
  const root = from(repo)
  const hook = hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root)
  const project = path.join(env.HOME, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'))
  const transcript_path = path.join(project, session_id + '.jsonl')
  const session = path.join(project, session_id)
  fs.mkdirSync(session, { recursive: true })
  fs.writeFileSync(transcript_path, '')
  const base = { session_id, transcript_path }
  let calls = 0
  return {
    ...repo, hook, base,
    call: (tool, input) => hook.tool(tool, input, { ...base, tool_use_id: `toolu_${calls += 1}` }),
    run(id, script) {
      const folder = path.join(session, 'subagents', 'workflows', id)
      fs.mkdirSync(folder, { recursive: true })
      fs.writeFileSync(path.join(folder, 'journal.jsonl'), JSON.stringify({ type: 'launched', inputSha256: '0'.repeat(64) }) + '\n')
      if (script === undefined) return
      const scripts = path.join(session, 'workflows', 'scripts')
      fs.mkdirSync(scripts, { recursive: true })
      fs.writeFileSync(path.join(scripts, `named-${id}.js`), script)
    },
    start(id, agent, { agent_type = 'workflow-subagent', ...extra } = {}) {
      if (id) fs.appendFileSync(path.join(session, 'subagents', 'workflows', id, 'journal.jsonl'),
        JSON.stringify({ type: 'started', key: 'v2:' + agent, agentId: agent, label: agent, phase: '확인' }) + '\n')
      return hook('SubagentStart', { ...base, agent_id: agent, agent_type, ...extra })
    },
  }
}

test('나란히 부른 두 워크플로의 작업자가 자기 워크플로에 맞는 글을 받는다', () => {
  const { call, run, start } = claude()
  call('Workflow', { script: ONTOLOGY })
  call('Workflow', { script: ZOOM })
  run('wf_00000001-aaa', ONTOLOGY)
  run('wf_00000002-bbb', ZOOM)
  const first = start('wf_00000001-aaa', 'a0000000000000001')
  assert.match(first, /\[concept\/ontology,/)
  assert.doesNotMatch(first, /\[protocol\/semantic-zoom,/)
  const second = start('wf_00000002-bbb', 'a0000000000000002', { agent_type: 'general-purpose' })
  assert.match(second, /\[protocol\/semantic-zoom,/)
  assert.doesNotMatch(second, /\[concept\/ontology,/)
  assert.match(start('wf_00000001-aaa', 'a0000000000000003'), /\[concept\/ontology,/)
})

test('스크립트를 파일로 넘긴 워크플로도 그 글로 고르고, 본 대화가 요약된 뒤에 시작한 작업자까지 받는다', () => {
  const { call, run, start, hook, base, dir } = claude()
  const scriptPath = path.join(dir, 'layers.js')
  fs.writeFileSync(scriptPath, ONTOLOGY)
  call('Workflow', { scriptPath })
  run('wf_00000003-ccc')
  assert.match(start('wf_00000003-ccc', 'a0000000000000004'), /\[concept\/ontology,/)
  hook('SessionStart', { ...base, source: 'compact' })
  assert.match(start('wf_00000003-ccc', 'a0000000000000005'), /\[concept\/ontology,/)
})

test('맞는 글이 없는 워크플로의 작업자는 앞 워크플로의 글도, Agent 작업자에게 맡긴 글도 가져가지 않는다', () => {
  const { call, run, start } = claude()
  call('Workflow', { script: ONTOLOGY })
  run('wf_00000004-ddd', ONTOLOGY)
  call('Agent', { subagent_type: 'general-purpose', description: '개념 프레임', prompt: 'Semantic Zoom과 개념 프레임을 살핀다' })
  call('Workflow', { script: PLAIN })
  run('wf_00000005-eee', PLAIN)
  const worker = start('wf_00000005-eee', 'a0000000000000006', { agent_type: 'general-purpose' })
  assert.match(worker, /적용 기준/)
  assert.doesNotMatch(worker, /\[(?:concept\/ontology|protocol\/semantic-zoom),/)
  assert.match(start(null, 'a0000000000000007', { agent_type: 'general-purpose' }), /\[protocol\/semantic-zoom,/)
})

// 부른 대화가 본 저장소에서 돌 때와, T3처럼 연결된 작업 사본에서 돌 때. 새 사본은 어느 쪽이든 본 저장소 아래에 생긴다.
for (const [place, from] of [['본 저장소', undefined], ['연결된 작업 사본', repo => repo.addWorktree('t3-thread')]]) {
  test(`따로 만든 작업 사본에서 일하는 작업자도 맡은 일에 맞는 글을 받는다: 부른 대화는 ${place}`, () => {
    const { call, run, start, root, env } = claude('workflow-worker', from)
    const copy = name => {
      const cwd = path.join(root, '.claude', 'worktrees', name)
      git(root, env, 'worktree', 'add', '-q', '-b', name, cwd)
      return cwd
    }
    call('Workflow', { script: ONTOLOGY })
    run('wf_00000006-fff', ONTOLOGY)
    assert.match(start('wf_00000006-fff', 'a0000000000000008', { cwd: copy('wf_00000006-fff-1') }), /\[concept\/ontology,/)
    call('Agent', { subagent_type: 'general-purpose', isolation: 'worktree', description: '개념 프레임', prompt: 'Semantic Zoom과 개념 프레임을 살핀다' })
    assert.match(start(null, 'a0000000000000009', { agent_type: 'general-purpose', cwd: copy('agent-a0000009') }), /\[protocol\/semantic-zoom,/)
  })
}
