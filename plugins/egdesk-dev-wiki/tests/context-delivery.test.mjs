import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { renderPriorityContext } from '../src/formatter.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { runAntigravityHook } from '../src/hooks.mjs'
import { storagePaths } from '../src/schema.mjs'
import { rememberTopic, topicFrame, topicNotice, topicPages } from '../src/routing-events.mjs'
import { fixtureRepo, hookRunner, WRAPPER } from './helpers.mjs'

const page = (id, body, extra = {}) => ({ id, rev: 1, title: id, body, sources: [], ...extra })

test('분할한 정정의 전문을 두 글에 넣고 자리 부족으로 남은 참고 자료는 이유와 읽을 곳을 남긴다', () => {
  const text = Array.from({ length: 55 }, (_, i) => `정정 항목 ${i}에서는 가장 최근 판을 함께 확인합니다.\n`).join('')
  const rule = page('rule/first', '전체 작업에 적용할 기준', { pinned: true })
  const fix = page('fix/first', text, { corrects: rule.id, correctionState: 'pending' })
  const ref = page('ref/next', '이번 주제에서만 더 살필 사례다.'.repeat(1100))
  const options = { max: 1300, extra: 1300, header: '위키', follow: true }
  const rendered = renderPriorityContext([ref, fix, rule], options)
  assert.ok(rendered.text.length <= options.max && rendered.extra.length <= options.extra)
  assert.match(rendered.text, /전체 작업에 적용할 기준/)
  const start = rendered.text.split('(1/2)\n')[1]?.split('\n\n같은 주제')[0]
  const end = rendered.extra.split('(2/2)\n')[1]?.split('\n\n같은 주제')[0]
  assert.equal(start + end, text)
  assert.deepEqual(rendered.included.map(item => item.id), [rule.id, fix.id])
  assert.deepEqual(rendered.omitted.map(item => item.id), [ref.id])
  assert.match(rendered.text + rendered.extra, /같은 주제의 다음 말.*wiki_get.*\n- ref\/next/s)
})

test('주제 안내의 효력은 돌아오며 적용 기준과 사람의 결정은 주제를 옮겨도 남는다', () => {
  const a = page('ref/graph', '그래프')
  const fix = page('fix/graph', '그래프 정정', { corrects: a.id, correctionState: 'pending' })
  const b = page('ref/camera', '카메라')
  const rule = page('rule/global', '규칙', { pinned: true })
  const decision = page('note/global', '결정', { decidedBy: 'user', provenance: { verified: 'said' } })
  const catalogue = [a, fix, b, rule, decision]
  assert.deepEqual(topicPages(catalogue, catalogue), [a, fix, b])
  const first = rememberTopic(topicFrame(null, '그래프', [], 'new', [a.id, fix.id]), [a.id, fix.id], [fix.id], [a.id])
  const next = rememberTopic(topicFrame(first, '카메라', ['그래프'], 'new', [b.id]), [b.id], [], [b.id])
  assert.match(topicNotice(first, next, catalogue), /적용을 마칩니다.*계속 효력이 있습니다/)
  const back = topicFrame(next, '그래프로 돌아갑니다', ['그래프', '카메라'], 'n0', [])
  assert.deepEqual(back.topics.find(item => item.topic === back.topic).pending, [fix.id])
  assert.match(topicNotice(next, back, catalogue), /적용을 마칩니다.*\n.*다시 적용합니다/)
  assert.equal(topicNotice(next, next, catalogue), '')
  const overlapping = topicFrame(first, '카메라에서 그래프를 비춰 줘', ['그래프'], 'new', [b.id, a.id])
  assert.notEqual(overlapping.topic, first.topic)
  const rulesOnly = topicFrame(first, '전역 규칙을 확인하자', ['그래프'], 'new', [], rule.id)
  assert.match(topicNotice(first, rulesOnly, catalogue), /적용을 마칩니다/)
  // 이미 받은 판은 다시 싣지 않으므로 제목을 적는다. 늘 적용되는 규칙과 결정, 새 판이라 전문이 다시 붙는 글은 적지 않는다.
  const held = [a, rule, decision].map(({ id, rev }) => ({ key: id, rev })), goesOn = '앞에서 받은 글 가운데 이번 말에도 적용되는 것: 그래프 [ref/graph]'
  a.title = '그래프'
  assert.equal(topicNotice(first, overlapping, catalogue, [a, rule, decision], held), goesOn, '그 쪽뿐이면 끝난 글이 없다')
  assert.match(topicNotice(first, overlapping, catalogue, [a], [{ key: a.id, rev: a.rev + 1 }]), /^앞 주제에만 걸렸던 위키 글은 여기서 적용을 마칩니다[^\n]*$/)
  const both = rememberTopic(topicFrame(null, '그래프', [], 'new', [a.id, fix.id]), [a.id, fix.id], [], [a.id, fix.id])
  const moved = topicNotice(both, topicFrame(both, '카메라에서 그래프를 비춰 줘', ['그래프'], 'new', [b.id, a.id]), catalogue, [a], held).split('\n')
  assert.match(moved[0], /^앞 주제에만 걸렸던 위키 글은 여기서 적용을 마칩니다/)
  assert.deepEqual(moved.slice(1), [goesOn])
  assert.match(topicNotice(next, back, catalogue, [a], held), /앞서 다루던 주제로 돌아왔습니다\. 앞에서 받은 글을 다시 적용합니다: 그래프 \[ref\/graph\]$/)
  // 주제를 옮기지 않아도, 끝났다고 알린 글이 다시 걸리면 알린다. 이 주제에서 쓰던 글은 적지 않는다.
  const same = topicFrame(next, '카메라에 그래프도 함께', ['카메라'], 'n0', [b.id, a.id])
  assert.equal(same.topic, next.topic)
  assert.equal(topicNotice(next, same, catalogue, [b, a, decision], [...held, { key: b.id, rev: b.rev }]), goesOn)
  assert.equal(topicNotice(next, same, catalogue, [b], [{ key: b.id, rev: b.rev }]), '')
})

test('맞장구를 되풀이해도 하던 일의 위키 글이 끝났다고 알리지 않는다', async () => {
  const { env, root } = fixtureRepo()
  const agy = async (prompt, step) => {
    const raw = await runAntigravityHook('PreInvocation', JSON.stringify({ conversationId: 'onward-agy', workspacePaths: [root], invocationNum: 0, initialNumSteps: step * 10, lastUserInput: prompt }), { env })
    return raw ? JSON.parse(raw).injectSteps?.[0].systemMessage.systemMessage ?? '' : ''
  }
  for (const [name, ask] of [
    ['codex', prompt => hookRunner(env, root)('UserPromptSubmit', { session_id: 'onward-codex', prompt })],
    ['claude', prompt => hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root)('UserPromptSubmit', { session_id: 'onward-claude', prompt })],
    ['antigravity', agy],
  ]) {
    await ask('좋아, 그대로 가자', 0)
    assert.match(await ask('책상에서 카드를 옮기면 자동으로 정렬해도 돼?', 1), /^## .*\[protocol\/desk-restore-generation, \d+판\]/m, name)
    assert.equal(await ask('좋아, 그대로 가자', 2), '', name)
  }
})

test('맡긴 결과를 아직 기다리는지 물으면 확인할 것만 알리고 "기다린다"는 낱말이 겹친 위키 글은 붙이지 않는다', async () => {
  const { env, root } = fixtureRepo()
  const prompt = '에이전트의 답변을 계속 기다리는 중인가요?'
  const agy = JSON.parse(await runAntigravityHook('PreInvocation', JSON.stringify({ conversationId: 'wait-agy', workspacePaths: [root], invocationNum: 0, initialNumSteps: 0, lastUserInput: prompt }), { env }))
  for (const [name, text] of [
    ['codex', await hookRunner(env, root)('UserPromptSubmit', { session_id: 'wait-codex', prompt })],
    ['claude', await hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root)('UserPromptSubmit', { session_id: 'wait-claude', prompt })],
    ['antigravity', agy.injectSteps[0].systemMessage.systemMessage],
  ]) {
    assert.match(text, /^맡긴 일이 실제로 진행 중인지 확인하세요/m, name)
    assert.doesNotMatch(text, /^## /m, name)
  }
  assert.match(await hookRunner(env, root)('UserPromptSubmit', { session_id: 'wait-page', prompt: '앞 작업을 기다리는 카드는 목록에서 어떻게 보여?' }), /^## /m, '기다림을 다루는 화면을 물으면 쪽이 온다')
})

test('셸 앞에 전문이 들어가지 않는 쪽은 처음 한 번 요지와 짝 시험으로 알리고 파일을 열 때 전문을 준다', () => {
  const { env, root } = fixtureRepo()
  const hook = hookRunner(env, root)
  const file = 'apps/firefox-ui-demo/helper/egdesk-ontology-capabilities.mjs'
  const shell = command => hook.tool('Bash', { command }, { session_id: 'narrow' })
  const first = shell('sed -n 1,20p ' + file)
  assert.match(first, /\[concept\/ontology, 1판\]\n요지 · .+\n전문은 wiki_get으로 확인할 수 있어요\./)
  assert.match(first, /짝 시험: node --test .*egdesk-ontology-store\.test\.mjs/)
  assert.doesNotMatch(first, /생략 \d+쪽|한 번 만들어진 뒤의 정본/)
  assert.ok(first.length <= 2000)
  for (const command of ['grep -n scope ' + file, 'git log -3 -- ' + file]) assert.equal(shell(command), '')
  const open = hook.tool('Read', { file_path: path.join(root, file) }, { session_id: 'narrow' })
  assert.match(open, /한 번 만들어진 뒤의 정본/)
  assert.equal(shell('tail -5 ' + file), '')
})

function claudeCommand(repo, input, part) {
  return new Promise((resolve, reject) => {
    const event = input.hook_event_name
    const child = spawn(WRAPPER, ['hook', event, ...(part ? ['context-part'] : [])],
      { cwd: repo.root, env: { ...repo.env, CLAUDE_PROJECT_DIR: repo.root } })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', data => { output += data })
    child.once('error', reject)
    child.once('close', status => {
      try {
        assert.equal(status, 0)
        resolve(output ? JSON.parse(output).hookSpecificOutput.additionalContext : '')
      } catch (error) { reject(error) }
    })
    child.stdin.end(JSON.stringify(input))
  })
}

test('병렬 Claude 시작 훅은 같은 판을 한 번만 싣고 빈 뒷글은 출력하지 않는다', async () => {
  const repo = fixtureRepo()
  const input = { hook_event_name: 'SessionStart', source: 'startup', session_id: 'claude-packets', cwd: repo.root }
  const plain = await Promise.all([claudeCommand(repo, input, true), claudeCommand(repo, input, false)])
  assert.equal(plain[0], '')
  assert.match(plain[1], /적용 기준/)
  const store = openDevWikiStore({ env: repo.env })
  const fixes = []
  try {
    for (let i = 0; i < 7; i += 1) {
      const note = `기준 ${i + 1}은 화면에 놓인 기존 카드의 좌표부터 확인합니다. `.repeat(28)
      const fix = store.recordCorrection({ area: 'desk', kind: 'rule', targetId: 'rule/active-path', title: `추가 정정 ${i}`,
        note, readWhen: '좌표를 확인할 때', why: '기존 동작을 확인하기 위해', evidence: { kind: 'said', quote: '카드 위치를 확인하자' } })
      fixes.push({ ...fix, note: note.trim() })
    }
  } finally { store.close() }
  const [extra, main] = await Promise.all([
    claudeCommand(repo, { ...input, source: 'compact' }, true),
    claudeCommand(repo, { ...input, source: 'compact' }, false),
  ])
  assert.match(main, /^\[위키 1\/2\]/)
  assert.match(extra, /^\[위키 2\/2\]/)
  assert.ok(main.length < 10000 && extra.length < 10000)
  for (const fix of fixes) {
    assert.equal(main.includes(fix.note) + extra.includes(fix.note), 1, fix.id)
    assert.equal(main.includes(fix.id) + extra.includes(fix.id), 1, fix.id)
  }
})

test('Workflow의 같은 부모 호출에 속한 자식 둘이 같은 위키 글을 받고 다른 작업자는 받지 않는다', () => {
  const { env, root } = fixtureRepo()
  const hook = hookRunner({ ...env, CLAUDE_PROJECT_DIR: root }, root)
  const session_id = 'workflow-fixture'
  const dir = path.join(env.HOME, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'))
  const transcript_path = path.join(dir, session_id + '.jsonl')
  const subagents = path.join(dir, session_id, 'subagents')
  fs.mkdirSync(subagents, { recursive: true })
  fs.writeFileSync(transcript_path, '')
  hook.tool('Workflow', { description: '온톨로지의 가상층과 물리층', script: '검증할 온톨로지 구조' },
    { tool_use_id: 'toolu_workflow', session_id, transcript_path })
  const start = (agent_id, parent_tool_use_id) =>
    hook('SubagentStart', { session_id, transcript_path, agent_id, parent_tool_use_id, agent_type: 'general-purpose' })
  fs.writeFileSync(path.join(subagents, 'agent-two.meta.json'), JSON.stringify({ toolUseId: 'toolu_workflow' }))
  assert.match(start('one', 'toolu_workflow'), /concept\/ontology/)
  assert.match(start('agent-two'), /concept\/ontology/)
  assert.doesNotMatch(start('other', 'toolu_other'), /concept\/ontology/)

  const run = path.join(subagents, 'workflows', 'run-three')
  fs.mkdirSync(run, { recursive: true })
  fs.writeFileSync(path.join(run, 'agent-three.meta.json'), JSON.stringify({ inWorkflowRun: true, spawnDepth: 1 }))
  const childTranscript = path.join(run, 'agent-three.jsonl')
  fs.writeFileSync(childTranscript, JSON.stringify({ agentId: 'three', type: 'user', rowSource: 'recorded',
    isSidechain: true, cwd: root, sessionId: session_id, message: { role: 'user', content: '온톨로지의 가상층과 물리층' } }) + '\n')
  assert.match(hook('SubagentStart', { session_id, transcript_path: childTranscript,
    agent_id: 'three', agent_type: 'general-purpose' }), /concept\/ontology/)
})

test('Codex와 Claude의 대화가 시작될 때도 뒤에서 최근 말을 다시 확인한다', async () => {
  await Promise.all([true, false].map(async claude => {
    const { dir, env, root } = fixtureRepo()
    const editor = path.join(dir, 'editor')
    fs.writeFileSync(editor, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const local = { ...env, EGDESK_DEV_WIKI_CLAUDE_EDITOR: editor, ...(claude && { CLAUDE_PROJECT_DIR: root }) }
    await hookRunner(local, root).async('SessionStart', { session_id: 'opened', source: 'startup' })
    const db = new DatabaseSync(storagePaths(local).indexPath, { readOnly: true })
    try {
      const looked = () => db.prepare('SELECT count(*) AS n FROM editor_leases').get().n
      for (const until = Date.now() + 8000; !looked() && Date.now() < until;) await sleep(50)
      assert.equal(looked(), 1, claude ? 'Claude' : 'Codex')
    } finally { db.close() }
  }))
})
