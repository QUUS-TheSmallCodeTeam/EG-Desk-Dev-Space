// 파일 여럿을 한 번에 열면 글이 여럿 붙는다. 받는 AI가 글마다 어느 파일 때문인지 알아야 그 파일에 맞게 쓴다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { WRAPPER, fixtureRepo, hookRunner } from './helpers.mjs'
import { nameFiles } from '../src/selector.mjs'

const CSS = 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'
const TABLE = 'apps/firefox-ui-demo/docs/design/EGDESK_STATE_TABLE.md'
const PLAIN = 'docs/plain-note.txt' // 걸린 글이 없는 파일

/** 붙은 글에서 쪽 번호와 그 제목 바로 아래 적힌 파일. */
const labels = text => Object.fromEntries([...text.matchAll(/^## [^\n]+ \[([a-z0-9/-]+), \d+판\](?:\n걸린 파일: ([^\n]+))?/gmu)].map(([, id, files]) => [id, files]))

for (const [engine, extra] of [['claude', root => ({ CLAUDECODE: '1', CLAUDE_PROJECT_DIR: root })], ['codex', () => ({})]]) {
  test(`${engine}: 파일 여럿을 한 번에 열면 붙은 글마다 어느 파일 때문인지 적힌다`, () => {
    const { env, root } = fixtureRepo()
    const hook = hookRunner({ ...env, ...extra(root) }, root)
    const open = (session_id, command) => hook('PreToolUse', { session_id, tool_name: 'Bash', tool_input: { command } })
    const text = open('many', `sed -n 1,40p ${CSS}; cat ${TABLE} ${PLAIN}`)
    assert.match(text, /^EG-Desk 개발 위키에서 이 파일들에 걸린 글이에요\./)
    const found = labels(text)
    assert.equal(found['rule/surface-css'], 'eg-desk-surface.uc.css')
    assert.equal(found['protocol/state-table'], 'EGDESK_STATE_TABLE.md')
    assert.ok(Object.values(found).every(Boolean), JSON.stringify(found))
    // 글이 걸린 파일이 하나뿐이면 다른 파일을 함께 열어도 지금 글 그대로다.
    const one = open('one', `cat ${CSS}`)
    assert.match(one, /^EG-Desk 개발 위키에서 이 파일에 걸린 글이에요\./)
    assert.doesNotMatch(one, /걸린 파일:/)
    assert.equal(open('two', `cat ${PLAIN} ${CSS}`), one)
  })
}

test('codex: 편집 하나로 파일 여럿을 고쳐도 붙은 글마다 어느 파일 때문인지 적힌다', () => {
  const { env, root } = fixtureRepo()
  const patch = ['*** Begin Patch', ...[CSS, TABLE].flatMap(file => [`*** Update File: ${file}`, '@@', '-a', '+b']), '*** End Patch'].join('\n')
  const found = labels(hookRunner(env, root)('PreToolUse', { session_id: 'patch', tool_name: 'apply_patch', tool_input: { command: patch } }))
  assert.equal(found['rule/surface-css'], 'eg-desk-surface.uc.css')
  assert.equal(found['protocol/state-table'], 'EGDESK_STATE_TABLE.md')
})

test('antigravity: 한 차례에 파일 여럿을 열면 다음 호출에 붙는 글마다 어느 파일 때문인지 적힌다', () => {
  const { env, root } = fixtureRepo()
  const agy = (event, fields) => {
    const { stdout } = spawnSync(WRAPPER, ['hook-agy', event], { cwd: root, env, encoding: 'utf8', input: JSON.stringify({ workspacePaths: [root], ...fields }) })
    return (stdout ? JSON.parse(stdout) : {}).injectSteps?.map(step => step.systemMessage.systemMessage).join('\n\n') ?? ''
  }
  const read = (conversationId, file) => agy('PreToolUse', { conversationId, toolCall: { name: 'read_file', args: { Path: path.join(root, file) } } })
  const next = conversationId => agy('PreInvocation', { conversationId, invocationNum: 1 })
  for (const id of ['many', 'one', 'plain']) agy('SessionStart', { conversationId: id })
  for (const file of [CSS, TABLE, PLAIN]) read('many', file)
  const found = labels(next('many'))
  assert.equal(found['rule/surface-css'], 'eg-desk-surface.uc.css')
  assert.equal(found['protocol/state-table'], 'EGDESK_STATE_TABLE.md')
  read('one', CSS)
  const one = next('one')
  assert.match(one, /^EG-Desk 개발 위키에서 방금 한 작업에 걸린 글이에요\.[^]*\[rule\/surface-css, /)
  assert.doesNotMatch(one, /걸린 파일:/)
  read('plain', PLAIN)
  assert.equal(next('plain'), '')
})

test('이름이 같은 파일은 폴더까지, 대기 정정은 원래 글의 파일로 적고, 파일과 상관없이 온 글에는 적지 않는다', () => {
  const base = { id: 'rule/a' }, fix = { id: 'note/fix', corrects: 'rule/a' }, both = { id: 'rule/both' }, other = { id: 'rule/other' }
  const matches = [{ path: 'README.md', pages: [base, both] }, { path: 'apps/one/README.md', pages: [both] }, { path: 'apps/one/x.mjs', pages: [both] }, { path: 'apps/two/y.mjs', pages: [both] }]
  const named = pages => Object.fromEntries(nameFiles(pages, matches).map(page => [page.id, page.openedBy]))
  assert.deepEqual(named([fix, base, both, other]), {
    'note/fix': 'README.md', 'rule/a': 'README.md', 'rule/both': 'README.md, one/README.md, x.mjs 등 4개', 'rule/other': undefined,
  })
  assert.deepEqual(nameFiles([base], matches.slice(0, 1)), [base])
})
