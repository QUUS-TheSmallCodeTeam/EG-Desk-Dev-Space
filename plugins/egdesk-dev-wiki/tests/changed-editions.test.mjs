// 대화를 열어 둔 사이 다른 대화에서 사람이 결정을 바꾸거나 거둔 일. 열린 대화의 바로 다음 말에 와야 한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { loadCatalog } from '../src/indexer.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { WRITING_GUIDE } from '../src/writing-request.mjs'
import { WRAPPER, fixtureRepo, hookRunner } from './helpers.mjs'

const NEXT = '그 부분은 이어서 해 줘'

function antigravity({ env, root, dir }) {
  const run = (event, fields) => {
    const { stdout } = spawnSync(WRAPPER, ['hook-agy', event], { cwd: dir, env, encoding: 'utf8', input: JSON.stringify({
      conversationId: 'open', hookEventName: event, cwd: root, workspacePaths: [root], artifactDirectoryPath: dir,
      transcriptPath: path.join(dir, 'transcript.jsonl'), modelName: 'auto', lastUserInput: '', ...fields }) })
    return stdout ? JSON.parse(stdout).injectSteps[0].systemMessage.systemMessage : ''
  }
  return { start: () => run('SessionStart', { source: 'startup' }), ask: prompt => run('PreInvocation', { invocationNum: 0, lastUserInput: prompt }) }
}
const hooks = extra => ({ env, root }) => {
  const run = hookRunner({ ...env, ...extra(root) }, root)
  return { start: () => run('SessionStart', { session_id: 'open', source: 'startup' }), ask: prompt => run('UserPromptSubmit', { session_id: 'open', prompt }) }
}
const ENGINES = { Claude: hooks(root => ({ CLAUDE_PROJECT_DIR: root })), Codex: hooks(() => ({})), Antigravity: antigravity }

function inStore({ env }, action) {
  const store = openDevWikiStore({ env })
  try { return action(store) } finally { store.close() }
}
const decide = (store, title, note, said, more = {}) => store.recordCorrection({ area: 'desk', kind: 'decision', title, note, readWhen: `${title} 볼 때`,
  why: '사람이 정했다', evidence: { kind: 'said', quote: said }, userMessage: said, separate: true, ...more })

for (const [engine, connect] of Object.entries(ENGINES)) {
  test(`${engine}: 열어 둔 대화가 받은 결정이 다른 대화에서 바뀌거나 거둬지면 다음 말에 한 번 알린다`, () => {
    const repo = fixtureRepo()
    const { start, ask } = connect(repo)
    const [color, sound, aside] = inStore(repo, store => [
      decide(store, '카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자'),
      decide(store, '알림 소리', '알림 소리를 켠다.', '알림 소리는 켜 두자'),
      decide(store, '손질만 하는 쪽', '글은 그대로다.', '이 글은 그대로 두자'),
    ])
    const first = start()
    for (const { id } of [color, sound, aside]) assert.ok(first.includes(id), id)
    assert.doesNotMatch(ask(NEXT), /앞서 받은/)

    const fix = inStore(repo, store => {
      decide(store, '카드 바탕색', '카드 바탕은 파란색으로 둔다.', '카드는 파란색으로 바꾸자', { targetId: color.id, baseRev: 1 })
      decide(store, '알림 소리를 거둠', '알림 소리 결정을 거둔다.', '알림 소리 얘기는 없던 걸로 하자',
        { directive: { source: 'user', action: 'withdraw', previousId: sound.id } })
      return decide(store, '배치', '사람이 둔 자리는 그대로 둔다.', '내가 둔 자리는 건드리지 말자', { kind: 'rule', targetId: 'rule/desk-experience' })
    })
    const next = ask(NEXT)
    assert.match(next, /앞서 받은 「카드 바탕색」 글은 그 뒤에 바뀌었어요\. 지금은 2판이에요\./)
    assert.match(next, /카드 바탕은 파란색으로 둔다/)
    assert.match(next, /앞서 받은 「알림 소리」 글은 그 뒤에 사람이 거뒀어요\. 더는 따르지 않아요\./)
    assert.ok(next.includes(fix.id) && next.includes('사람이 둔 자리는 그대로 둔다.'), '늘 붙는 규칙에 새로 걸린 정정도 온다')
    assert.equal(next.includes(aside.id), false)
    assert.doesNotMatch(ask(NEXT), /앞서 받은|파란색|그대로 둔다/)
  })

  test(`${engine}: 글쓰기 안내의 요지만 받은 대화에는 그 쪽이 새 판이 되어도 전문을 붙이지 않고, 글을 부탁할 때 새 판을 준다`, () => {
    const repo = fixtureRepo()
    const { start, ask } = connect(repo)
    assert.match(start(), /사람이 읽을 글을 쓸 때: /)
    const { pages, version } = loadCatalog()
    inStore(repo, store => store.putSeedPages(pages.map(page => page.id === WRITING_GUIDE ? { ...page, body: page.body + '\n- 새로 더한 줄.' } : page), { catalogVersion: version + 1 }))
    assert.doesNotMatch(ask(NEXT), /앞서 받은|새로 더한 줄/)
    assert.match(ask('공지사항 하나 써 줘'), /새로 더한 줄/)
  })

  test(`${engine}: 늘 지키라고 새로 정한 규칙은 이미 열어 둔 대화에도 다음 말에 한 번 전문으로 온다`, () => {
    const repo = fixtureRepo()
    const { start, ask } = connect(repo)
    start()
    const [rule, aside] = inStore(repo, store => [
      decide(store, '답의 길이', '답은 3줄 안에 쓴다.', '앞으로 답은 무조건 세 줄로 써', { kind: 'rule', body: '- 표는 넣지 않는다.' }),
      decide(store, '알림 소리', '알림 소리를 켠다.', '알림 소리는 켜 두자'),
    ])
    const next = ask(NEXT)
    assert.match(next, new RegExp(`사람이 정한 것 \\(\\d+/\\d+\\): 답의 길이 \\[${rule.id}, 1판\\]\\n답은 3줄 안에 쓴다\\.[^#]*표는 넣지 않는다`))
    assert.equal(next.includes(aside.id), false, '한 가지 일에 걸린 결정은 그 일을 물을 때 온다')
    assert.equal(ask(NEXT).includes(rule.id), false, '한 번 받은 글은 되풀이하지 않는다')
    inStore(repo, store => decide(store, '답의 길이', '답은 5줄 안에 쓴다.', '세 줄은 짧아. 다섯 줄로 해', { targetId: rule.id, baseRev: 1, body: '- 표는 넣지 않는다.' }))
    assert.match(ask(NEXT), /앞서 받은 「답의 길이」 글은 그 뒤에 바뀌었어요[^]*답은 5줄 안에 쓴다/)
  })
}
