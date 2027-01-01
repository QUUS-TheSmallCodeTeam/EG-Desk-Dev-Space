import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { MEMO_CATALOG, fileMemos } from '../src/file-memos.mjs'
import { shellMemoPaths, wrappedMemoPaths } from '../src/file-memo-paths.mjs'
import { findRepo } from '../src/readers.mjs'
import { fakeSecrets, fixtureRepo, git, mcpClient, WRAPPER } from './helpers.mjs'

const CODE = 'src/a file.mjs'
const heading = '탭 순서를 복원하는 코드'
const save = (root, file, content) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), content)
}

function notesFixture(count = 1) {
  const fixture = fixtureRepo()
  const { root, env } = fixture
  save(root, CODE, 'export const order = [1, 2]\n')
  save(root, 'src/help.md', 'help\n')
  git(root, env, 'add', '-A')
  git(root, env, 'commit', '-qm', 'source')
  const commit = git(root, env, 'rev-parse', 'HEAD')
  const blob = git(root, env, 'rev-parse', `HEAD:${CODE}`)
  const notes = Array.from({ length: count }, (_, n) => ({
    id: `note-${n + 1}`, path: CODE, kind: n === 0 ? 'rule' : 'note', author: n === 0 ? 'person' : 'agent',
    time_state: 'present', created_at: n + 1, updated_at: n + 1, source: `git:${commit}`, anchor_blob: blob,
    text: `${heading} ${n + 1}\n작동 순서와 파일 관계 ${n + 1}`,
  }))
  save(root, MEMO_CATALOG, notes.map(note => JSON.stringify(note)).join('\n') + '\n')
  git(root, env, 'add', '--', MEMO_CATALOG)
  git(root, env, 'commit', '-qm', 'seed')
  return { ...fixture, notes }
}

function hook({ root, env }, provider, event, fields) {
  const common = { cwd: root, session_id: 'same-session', ...fields }
  const input = provider === 'antigravity'
    ? { cwd: root, workspacePaths: [root], hookEventName: event, conversationId: 'same-session', ...fields } : common
  const result = spawnSync(WRAPPER, [provider === 'antigravity' ? 'hook-agy' : 'hook', event], {
    cwd: root, env: { ...env, ...(provider === 'claude' ? { CLAUDE_PROJECT_DIR: root } : {}) }, input: JSON.stringify(input), encoding: 'utf8',
  })
  assert.deepEqual([result.status, result.stderr], [0, ''])
  if (!result.stdout) return ''
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.permissionDecision, undefined)
  return provider === 'antigravity' ? parsed.injectSteps[0].systemMessage.systemMessage : parsed.hookSpecificOutput.additionalContext
}

const commonFile = (file = CODE, tool_name = 'Read') => ({ tool_name, tool_input: { file_path: file } })

test('실제 Claude 훅은 작업자별로 여섯 메모를 보내고, 같은 파일에 남은 판을 이어 보내며, 요약 뒤에는 다시 붙인다', () => {
  const fixture = notesFixture(8)
  const send = fields => hook(fixture, 'claude', 'PreToolUse', { ...commonFile(), ...fields })
  const first = send()
  assert.ok(first.length <= 4000)
  assert.equal(first.match(/^### /gm).length, 6)
  assert.match(first, /### 참고 자료[\s\S]*탭 순서를 복원하는 코드 1\n/)
  assert.match(first, /- note-3 · 탭 순서를 복원하는 코드 3/)
  assert.doesNotMatch(send(commonFile('src/help.md')), /파일 메모예요/)
  assert.equal(send(commonFile(CODE, 'Edit')).match(/^### /gm).length, 2)
  assert.doesNotMatch(send(), /파일 메모예요/)
  assert.match(send({ agent_id: 'worker-1' }), /파일 메모예요/)
  hook(fixture, 'claude', 'SessionStart', { source: 'compact' })
  assert.match(send(), /파일 메모예요/)
})

test('기존 적용 기준이 있으면 먼저 보내고 파일 메모와 합쳐 여섯 쪽만 붙인다', () => {
  const fixture = notesFixture(8)
  const { root, env, notes, css } = fixture
  const file = path.relative(root, css)
  const blob = git(root, env, 'rev-parse', `HEAD:${file}`)
  save(root, MEMO_CATALOG, notes.map(note => JSON.stringify({ ...note, path: file, anchor_blob: blob })).join('\n') + '\n')
  const output = hook(fixture, 'claude', 'PreToolUse', commonFile(file))
  assert.ok(output.length <= 4000)
  const count = output.match(/^### /gm)?.length ?? 0
  assert.ok(count > 0 && count <= 5)
  assert.match(output, /적용 기준: eg-desk-surface/)
  assert.ok(output.indexOf('적용 기준: eg-desk-surface') < output.indexOf('파일 메모예요'))
})

test('실제 Codex 셸과 apply_patch는 연결 작업 사본의 동일한 파일을 알아본다', () => {
  const fixture = notesFixture()
  const tree = fixture.addWorktree('다른 작업 사본')
  const command = `cd "src"; f='a file.mjs'; cat -- "$f"`
  const shell = { tool_name: 'exec_command', tool_input: { cmd: command, workdir: tree } }
  const send = fields => hook(fixture, 'codex', 'PreToolUse', fields)
  assert.match(send(shell), /탭 순서를 복원하는 코드/)
  const patch = { tool_name: 'apply_patch', tool_input: { input: `*** Update File: ${path.join(tree, CODE)}\n` } }
  assert.doesNotMatch(send(patch), /파일 메모예요/)
  assert.match(send({ ...patch, agent_id: 'patch-worker' }), /파일 메모예요/)
  const input = `await tools.exec_command({cmd: ${JSON.stringify(command)}, workdir: ${JSON.stringify(tree)}})`
  const wrapped = { tool_name: 'functions.exec', tool_input: { input }, agent_id: 'code-mode-worker' }
  assert.match(send(wrapped), /파일 메모예요/)
  assert.doesNotMatch(send(wrapped), /파일 메모예요/)
})

test('실제 Antigravity 훅은 도구 응답을 비우고 다음 모델 호출에 한 번만 붙인다', () => {
  const fixture = notesFixture()
  const send = (event, fields = {}) => hook(fixture, 'antigravity', event, fields)
  assert.equal(send('PreToolUse', { toolCall: { name: 'read_file', args: { Path: CODE } } }), '')
  assert.match(send('PreInvocation', { invocationNum: 1 }), /파일 메모예요/)
  assert.equal(send('PreToolUse', { toolCall: { name: 'edit_file', args: { Path: CODE } } }), '')
  assert.doesNotMatch(send('PreInvocation', { invocationNum: 2 }), /파일 메모예요/)
})

test('파일 지문은 작업 사본별로 비교한다. 옮긴 메모는 새 경로에서, 지운 파일은 결과에서 빠진다', () => {
  const { root, env, addWorktree } = notesFixture()
  const tree = addWorktree('변경 작업 사본')
  const read = (cwd, file) => fileMemos({ files: [file], cwd, repo: findRepo(cwd), env })
  save(tree, CODE, 'export const order = [2, 1]\n')
  assert.equal(read(tree, CODE)[0].stale, true)
  assert.equal(read(root, CODE)[0].stale, false)
  git(root, env, 'mv', CODE, 'src/tabs.mjs')
  assert.equal(read(root, 'src/tabs.mjs')[0].path, 'src/tabs.mjs')
  assert.equal(read(root, CODE).length, 0)
  fs.unlinkSync(path.join(root, 'src/tabs.mjs'))
  assert.equal(read(root, 'src/tabs.mjs').length, 0)
})

test('메모를 쓴 뒤 파일이 바뀌었으면 낡았다고 하지 않고 얼마나 바뀌었는지 적으며, 같은 글을 다시 붙이지 않는다', () => {
  const fixture = notesFixture()
  const { root, env, notes: [note] } = fixture
  const lines = Array.from({ length: 200 }, (_, n) => `export const order_${n} = ${n}`)
  const commit = (title, ...more) => {
    save(root, CODE, [...lines, ...more].join('\n') + '\n')
    git(root, env, 'commit', '-qm', title, '--', CODE)
  }
  let rev = note.updated_at
  const seed = fields => save(root, MEMO_CATALOG, JSON.stringify({ ...note, updated_at: rev += 1, source: 'git:' + git(root, env, 'rev-parse', 'HEAD'),
    anchor_blob: git(root, env, 'rev-parse', `HEAD:${CODE}`), ...fields }) + '\n')
  const send = agent_id => hook(fixture, 'claude', 'PreToolUse', { ...commonFile(), agent_id })
  commit('줄을 늘린다')
  seed()
  assert.match(send('first'), new RegExp(`· ${CODE}\n${note.text}$`), '코드가 그대로면 메모만 붙는다')
  save(root, CODE, 'export const order = []\n')
  assert.match(send('editing'), new RegExp(`${note.text}$`), '커밋하지 않은 고침은 파일을 연 쪽이 안다')
  commit('fix(app): 끝에 한 줄을 더한다', 'export const last = 1')
  assert.match(send('second'), /\n이 메모를 쓴 뒤 커밋 1개가 이 파일의 1% 미만을 고쳤다\. \d+\/\d+ 「끝에 한 줄을 더한다」$/)
  commit('뒤쪽을 새로 쓴다', ...lines.slice(100).map(line => line + '0'))
  assert.match(send('third'), /\n이 메모를 쓴 뒤 커밋 2개가 이 파일의 33%를 고쳤다\. 마지막은 \d+\/\d+ 「뒤쪽을 새로 쓴다」$/)
  assert.doesNotMatch(send('first'), /파일 메모예요/, '이미 읽은 글은 파일이 바뀌었다고 다시 붙지 않는다')
  seed()
  assert.doesNotMatch(send('first'), /파일 메모예요/, '근거만 새로 적은 판도 다시 붙지 않는다')
  seed({ text: note.text + '\n빈 목록도 연다.' })
  assert.match(send('first'), /빈 목록도 연다\.$/)
})

test('옛 커밋을 연 폴더에는 그 코드를 보고 쓴 판을 주고, 거기서 새 메모를 옛 코드에 맞춰 되돌리지 못한다', async t => {
  const fixture = notesFixture()
  const { root, env } = fixture
  const note = { ...fixture.notes[0], id: 'n-0123456789ab', kind: 'note', author: 'agent' }
  save(root, MEMO_CATALOG, JSON.stringify(note) + '\n')
  git(root, env, 'commit', '-qm', 'memo', '--', MEMO_CATALOG)
  const old = fixture.addWorktree('옛 커밋을 연 폴더')
  save(root, CODE, 'export const order = [3, 2, 1]\n')
  git(root, env, 'commit', '-qm', '거꾸로 연다', '--', CODE)
  const [mcp, before] = [root, old].map(cwd => mcpClient(t, { env, cwd }))
  const memo = async client => (await client.call('wiki_get_file_memo', { id: note.id })).data.memo
  const record = async (client, baseRev) => (await client.call('wiki_record_file_memo', { path: CODE, title: heading, text: '마지막 탭부터 연다.', id: note.id, baseRev })).data
  assert.match((await memo(mcp)).since, /^이 메모를 쓴 뒤 커밋 1개가/)
  assert.equal((await record(mcp, note.updated_at)).ok, true)
  assert.deepEqual([(await memo(mcp)).text, (await memo(mcp)).stale], [heading + '\n마지막 탭부터 연다.', false])

  const shown = await memo(before)
  assert.deepEqual([shown.text, shown.stale], [note.text, false])
  assert.equal((await record(before, shown.rev)).code, 'OLDER_CODE')
  assert.match((await memo(mcp)).text, /마지막 탭부터/)
  // 그 폴더에서 파일을 새로 고치면 옛 코드가 아니다. 고친 것을 메모에 적을 수 있다.
  save(old, CODE, 'export const order = [1]\n')
  const newest = await memo(before)
  assert.equal(newest.since, '이 작업 폴더에 아직 없는 커밋 1개까지 보고 쓴 메모다.')
  assert.equal((await record(before, newest.rev)).ok, true)
})

test('Git이 이름 바꾸기로 보지 않은 파일 분할은 기존 코드가 옮겨간 새 파일에만 붙인다', () => {
  const { root, env, notes } = notesFixture()
  const lines = Array.from({ length: 20 }, (_, n) => `export const old_${n} = 'line that moved ${n}'`)
  save(root, CODE, lines.join('\n') + '\n')
  git(root, env, 'add', '--', CODE)
  git(root, env, 'commit', '-qm', 'before split')
  save(root, MEMO_CATALOG, JSON.stringify({ ...notes[0], source: 'git:' + git(root, env, 'rev-parse', 'HEAD'),
    anchor_blob: git(root, env, 'rev-parse', `HEAD:${CODE}`) }) + '\n')
  fs.unlinkSync(path.join(root, CODE))
  for (const [index, name] of ['first', 'second', 'other'].entries()) {
    const extra = Array.from({ length: 24 }, (_, n) => `export const ${name}_extra_${n} = ${n}`)
    save(root, `src/${name}.mjs`, [...lines.slice(index * 7, (index + 1) * 7), ...extra].join('\n') + '\n')
  }
  save(root, 'src/new.mjs', 'export const unrelated = true\n')
  git(root, env, 'add', '-A')
  assert.doesNotMatch(git(root, env, 'diff', '--cached', '--name-status', '-M'), /^R/m)
  const found = fileMemos({ files: ['src/first.mjs', 'src/new.mjs'], cwd: root, repo: findRepo(root), env })
  assert.deepEqual(found.map(note => [note.path, note.stale]), [['src/first.mjs', true]])
  const memo = name => hook({ root, env }, 'codex', 'PreToolUse', commonFile(`src/${name}.mjs`))
  assert.match(memo('first'), /파일 메모예요/)
  assert.doesNotMatch(memo('second'), /파일 메모예요/, '같은 메모가 양쪽에 걸려도 작업자에게 한 번만 준다')
})

test('셸의 인용과 변수, 하위 셸의 cd를 풀지만 출력용 문자열과 문서에는 메모를 찾지 않는다', () => {
  const cwd = path.resolve('example')
  assert.deepEqual(shellMemoPaths("f='a file.mjs'; (cd src; cat \"$f\"); echo a.mjs; cat b.css # c.mjs\ncat help.md", cwd), [
    path.join(cwd, 'src/a file.mjs'), path.join(cwd, 'b.css'),
  ])
  assert.deepEqual(wrappedMemoPaths('text("tools.exec_command({cmd: \'cat a.js\'})")', cwd), [])
  assert.deepEqual(shellMemoPaths("cat ${UNKNOWN}/a.js; cat 'manual.svg'", cwd), [])
})

test('등록된 위키 MCP에서 메모를 만들고 다른 작업 사본에서 확인하고 충돌 없이 새 판으로 바꾼다', async t => {
  const fixture = notesFixture()
  const { root, env } = fixture
  const tree = fixture.addWorktree('공유 작업 사본')
  const mcp = mcpClient(t, { env, cwd: root })
  const other = mcpClient(t, { env, cwd: tree })
  const message = { path: CODE, title: '탭 목록 다시 불러오기', text: '정렬을 다시 계산한다.\n빈 목록의 회귀 시험을 확인한다.' }
  const record = input => mcp.call('wiki_record_file_memo', input)
  const created = await record(message)
  assert.equal(created.isError, false, created.text)
  const { id, rev } = created.data
  assert.match(id, /^n-[a-f0-9]{12}$/)
  const get = () => other.call('wiki_get_file_memo', { id })
  assert.equal((await get()).data.memo.label, 'AI 작성 참고 자료')
  assert.match((await other.call('wiki_for_files', { paths: [CODE] })).data.files[0].codeMap.find(note => note.id === id).text, /빈 목록/)
  save(tree, CODE, 'export const order = []\n')
  assert.equal((await get()).data.memo.stale, true)
  assert.match(hook({ ...fixture, root: tree }, 'antigravity', 'PreToolUse', {
    toolCall: { name: 'run_command', args: { CommandLine: "cd src; f='a file.mjs'; cat \"$f\"" } },
  }), /^$/)
  const [left, right] = await Promise.all([
    record({ ...message, id, baseRev: rev, text: '정렬을 세로로 바꾼다.' }),
    other.call('wiki_record_file_memo', { ...message, id, baseRev: rev, text: '빈 목록을 먼저 그린다.' }),
  ])
  assert.equal([left, right].filter(item => !item.isError).length, 1)
  assert.equal([left, right].find(item => item.isError).data.code, 'CONFLICT')
  assert.equal((await record({ ...message, id: fixture.notes[0].id, baseRev: 1 })).data.code, 'PROTECTED')
  assert.equal((await record({ ...message, path: 'src/help.md' })).data.code, 'INVALID_INPUT')
  assert.equal((await record({ ...message, text: fakeSecrets().openai })).data.code, 'SECRET_BLOCKED')
})

test('말로 찾아도 체크아웃의 파일 메모가 나오고, 바뀐 파일은 낡음으로 적히며, 같은 메모를 두 번 싣거나 지운 파일의 메모를 주지 않는다', async t => {
  const fixture = notesFixture()
  const { root, env, notes: [seed] } = fixture
  const mcp = mcpClient(t, { env, cwd: root })
  const found = async () => (await mcp.call('wiki_search', { query: '탭 순서를 복원하는 곳' })).data.codeMap
  const listed = async () => (await mcp.call('wiki_for_files', { paths: [CODE] })).data.files[0].codeMap
  const brief = notes => notes?.map(note => [note.id, note.path, note.stale])
  // 로컬 코드 지도가 없어도 저장소에 든 메모를 찾는다.
  assert.equal(fs.existsSync(env.EGDESK_DEV_WIKI_CODE_MAP_DB), false)
  assert.deepEqual(brief(await found()), [[seed.id, CODE, false]])
  // 로컬에 적은 메모도 파일을 고치면 낡는다.
  const { data: made } = await mcp.call('wiki_record_file_memo', { path: CODE, title: '탭을 복원하는 차례', text: '첫 값부터 연다.' })
  save(root, CODE, 'export const order = [2, 1]\n')
  assert.deepEqual(brief(await found()).toSorted(), [[made.id, CODE, true], [seed.id, CODE, true]].toSorted())
  assert.deepEqual(brief(await listed()).toSorted(), [[made.id, CODE, true], [seed.id, CODE, true]].toSorted())
  // 저장소의 메모가 로컬보다 새 판이면 새 판 하나만 준다.
  save(root, MEMO_CATALOG, JSON.stringify({ ...seed, id: made.id, author: 'agent', kind: 'note', text: '탭을 복원하는 차례\n마지막 값부터 연다.', updated_at: made.rev + 1,
    anchor_blob: git(root, env, 'hash-object', CODE) }) + '\n')
  for (const notes of [await found(), await listed()]) {
    assert.deepEqual(brief(notes), [[made.id, CODE, false]])
    assert.match(notes[0].text, /마지막 값부터/)
  }
  fs.rmSync(path.join(root, CODE))
  assert.deepEqual([await found(), await listed()], [undefined, undefined])
})
