// 잘못 적힌 글을 모든 판에서 지우는 일. 지운 뒤에는 두 데이터베이스 어디에도 글이 없고, 같은 글이 다시 적히지 않아야 한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { loadCatalog } from '../src/indexer.mjs'
import { DEFAULT_AGENT_ID, storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { summaryKey } from '../src/wiki-editor-work.mjs'
import { HELPER_DIR, WRAPPER, bytesContain, fixtureRepo, hookRunner } from './helpers.mjs'

const run = ({ env, root }, ...args) => spawnSync(WRAPPER, args, { cwd: root, env, encoding: 'utf8' })
const confirmIn = output => /--apply (\w+)/.exec(output)?.[1]
function inStore({ env }, action) {
  const store = openDevWikiStore({ env })
  try { return action(store) } finally { store.close() }
}
const decide = (store, title, note, said, more = {}) => store.recordCorrection({ area: 'desk', kind: 'decision', title, note, readWhen: `${title} 볼 때`,
  why: '사람이 정했다', evidence: { kind: 'said', quote: said }, userMessage: said, separate: true, ...more })
const WRONG = '창고 열쇠는 화분 밑에 둔다.', AGAIN = '창고 열쇠는 신발장 위에 둔다.', EXTRA = '문 여는 차례는 왼쪽부터다.'

test('두 번 고친 쪽과 달린 글을 지우면 어느 파일에도 남지 않고, 같은 글은 다시 적히지 않는다', () => {
  const repo = fixtureRepo()
  assert.equal(run(repo, 'index').status, 0)
  const ask = hookRunner({ ...repo.env, CLAUDE_PROJECT_DIR: repo.root }, repo.root)
  const { wrong, other } = inStore(repo, store => {
    const wrong = decide(store, '창고 열쇠', WRONG, '열쇠는 화분 밑에 두자', { body: EXTRA, requestId: 'key-1' })
    const other = decide(store, '알림 소리', '알림 소리를 켠다.', '알림 소리는 켜 두자')
    return { wrong, other }
  })
  assert.match(ask('SessionStart', { session_id: 'open', source: 'startup' }), /화분 밑에 둔다/)
  inStore(repo, store => decide(store, '창고 열쇠', AGAIN, '열쇠는 신발장 위로 옮기자', { targetId: wrong.id, baseRev: 1, body: AGAIN }))
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, '화분 밑에 둔다'), true)

  const shown = run(repo, 'hide', wrong.id)
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, new RegExp(`${wrong.id}: 창고 열쇠 \\(2판\\)`))
  assert.equal(shown.stdout.includes(other.id), false)
  const confirm = confirmIn(shown.stdout)
  assert.match(run(repo, 'hide', wrong.id, '--apply', '00000000').stderr, /그 쪽이 바뀌었어요/)
  assert.ok(inStore(repo, store => store.getPage(wrong.id)), '보여 주기와 틀린 확인값은 아무것도 지우지 않는다')

  // 화면에 나온 명령을 그대로 셸에 넣는다. 이름만 적으면 Claude 플러그인의 셸 밖에서는 찾지 못한다.
  const done = spawnSync('/bin/sh', ['-c', /지우려면: (.+)/.exec(shown.stdout)[1]], { cwd: repo.root, env: { ...repo.env, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
  assert.equal(done.status, 0, done.stderr)
  for (const text of [WRONG, AGAIN, EXTRA, '화분', '신발장', '창고 열쇠']) assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, text), false, text)
  const index = new DatabaseSync(storagePaths(repo.env).indexPath, { readOnly: true })
  assert.equal(index.prepare("SELECT count(*) AS n FROM dev_wiki_fts WHERE dev_wiki_fts MATCH '\"화분 밑\"'").get().n, 0)
  index.close()

  inStore(repo, store => {
    assert.equal(store.getPage(wrong.id), null)
    assert.ok(store.getPage(other.id), '다른 쪽은 그대로다')
    for (const note of [WRONG, AGAIN, '창고 열쇠는, 화분 밑에 둔다']) assert.throws(() => decide(store, '열쇠 자리', note, '열쇠 자리를 다시 적어 줘'), { code: 'HIDDEN_TEXT' }, note)
    assert.throws(() => decide(store, '열쇠 자리', '열쇠는 관리실에 맡긴다.', '열쇠 자리를 다시 적어 줘', { body: EXTRA }), { code: 'HIDDEN_TEXT' })
    assert.throws(() => decide(store, '창고 열쇠', WRONG, '열쇠는 화분 밑에 두자', { body: EXTRA, requestId: 'key-1' }), { code: 'HIDDEN_TEXT' }, '늦게 다시 온 같은 요청도 글을 되살리지 않는다')
    assert.ok(decide(store, '열쇠 자리', '열쇠는 관리실에 맡긴다.', '열쇠는 관리실에 맡기자').id, '맞는 글은 새로 적힌다')
  })
  assert.match(run(repo, 'hide', wrong.id).stderr, /이미 가린 쪽이에요/)

  const next = ask('UserPromptSubmit', { session_id: 'open', prompt: '그 부분은 이어서 해 줘' })
  assert.match(next, new RegExp(`앞서 받은 \\[${wrong.id}\\] 글은 잘못 적혀 사람이 위키에서 가렸어요\\. 더는 따르지 않아요\\.`))
  assert.doesNotMatch(ask('UserPromptSubmit', { session_id: 'open', prompt: '그 부분은 이어서 해 줘' }), /가렸어요/)
})

test('저장소에서 온 쪽은 이 컴퓨터에서 고친 판만 지워지고 저장소의 글로 돌아온다', () => {
  const repo = fixtureRepo(), id = 'rule/surface-css', wrong = '색은 매번 새로 정해서 쓴다.'
  run(repo, 'index')
  const before = inStore(repo, store => store.getPage(id))
  assert.match(run(repo, 'hide', id).stderr, /저장소의 원문과 씨앗을 고쳐 주세요/)
  inStore(repo, store => {
    const fix = decide(store, '색 고르기', '색은 그때 정한다.', '색은 그때그때 정하자', { kind: 'rule', targetId: id })
    store.applyCorrections({ targetId: id, baseRev: before.rev, applies: [fix.id], note: wrong, body: `${wrong}\n\n${before.body}`, why: '정정을 옮겨 적었다' })
    assert.ok(store.getPage(id).body.includes(wrong))
  })
  const shown = run(repo, 'hide', id)
  assert.match(shown.stdout, /저장소의 글로 돌아온다/)
  const done = run(repo, 'hide', id, '--apply', confirmIn(shown.stdout))
  assert.equal(done.status, 0, done.stderr)
  const after = inStore(repo, store => store.getPage(id))
  assert.deepEqual([after.body, after.summary, after.pending ?? []], [before.body, before.summary, before.pending ?? []])
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, wrong), false)
})

test('정리 담당이 단 정정을 지우려 하면 떼는 명령을 알려 주고, 그대로 하면 글이 남지 않는다', () => {
  const repo = fixtureRepo(), id = 'commit-fix/wrong', page = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned).id
  run(repo, 'index')
  inStore(repo, store => store.saveEditorPageWork(store.getPage(page), { kind: 'commit', id, note: WRONG, summaryKey: summaryKey(store.getPage(page)), revision: 'a'.repeat(40), files: [{ commit: 'a'.repeat(40), path: 'src/key.mjs' }] }))
  assert.equal(inStore(repo, store => store.getPage(id)).corrects, page)
  const [, command] = /(resolve \S+ rejected)/.exec(run(repo, 'hide', id).stderr) ?? []
  assert.equal(command, `resolve ${id} rejected`)
  assert.equal(run(repo, ...command.split(' ')).status, 0)
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, WRONG), false)
})

test('앱에서 바로잡은 쪽을 지우면 앞 쪽까지 사라지고, 앱의 점검도 그대로 통과한다', async () => {
  const { createAgentWikiRuntime } = await import(pathToFileURL(path.join(HELPER_DIR, 'agent-wiki-runtime.mjs')).href)
  const repo = fixtureRepo(), agentId = DEFAULT_AGENT_ID
  run(repo, 'index')
  const inApp = action => { const app = createAgentWikiRuntime({ dataDir: repo.env.EGDESK_DATA_DIR }); try { return action(app) } finally { app.close?.() } }
  const first = inStore(repo, store => decide(store, '창고 열쇠', WRONG, '열쇠는 화분 밑에 두자')).id
  inApp(app => app.correctPage({ agentId, pageId: first, body: AGAIN, reason: '자리를 옮겼다' }))
  const now = inStore(repo, store => store.listPages().find(page => page.body.includes(AGAIN))).id
  assert.notEqual(now, first)
  const shown = run(repo, 'hide', now)
  assert.ok(shown.stdout.includes(first) && shown.stdout.includes(now), shown.stdout + shown.stderr)
  assert.equal(run(repo, 'hide', now, '--apply', confirmIn(shown.stdout)).status, 0)
  for (const text of [WRONG, AGAIN]) assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, text), false, text)
  inApp(app => { const audit = app.getStore(agentId).auditWikiHealth(); assert.equal(audit.healthy, true, JSON.stringify([audit.orphans, audit.superseded])) })

  // 저장소의 쪽을 앱에서 바꿨으면, 바꾼 쪽을 지울 때 저장소의 글로 돌아온다.
  const seed = 'rule/surface-css', original = inStore(repo, store => store.getPage(seed)).body
  inApp(app => app.correctPage({ agentId, pageId: seed, body: AGAIN, reason: '잘못 고쳤다' }))
  const replaced = inStore(repo, store => store.listPages().find(page => page.body.includes(AGAIN))).id
  assert.match(run(repo, 'hide', seed).stderr, /이미 다른 쪽으로 바뀐 글이에요/)
  const again = run(repo, 'hide', replaced)
  assert.equal(run(repo, 'hide', replaced, '--apply', confirmIn(again.stdout)).status, 0)
  assert.equal(inStore(repo, store => store.getPage(seed)).body, original)
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, AGAIN), false)
})
