// 뒤에서 도는 정리 담당이 며칠 막혀도 대화 속에서 아는지 본다. 가짜 claude를 쓰고 실제 구독은 부르지 않는다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { nowFacts } from '../src/now-facts.mjs'
import { findRepo } from '../src/readers.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { editorScope } from '../src/wiki-editor-work.mjs'
import { claudePlanner, updateWikiFromT3, wikiUpdateStatus } from '../src/wiki-editor.mjs'
import { fixtureRepo, git, hookRunner, installed, mcpClient } from './helpers.mjs'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const SIGNED_IN = { loggedIn: true, authMethod: 'claude.ai' }
const NOTHING = { is_error: false, result: '{"changes":[]}' }
const failed = result => ({ is_error: true, result })

/** 로그인 상태(auth)와 답(reply)을 파일에서 읽어 말하는 가짜 claude. */
function fakeClaude(dir) {
  const file = path.join(dir, 'claude')
  const put = (name, value) => fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value))
  fs.writeFileSync(file, `#!/bin/sh
here=$(dirname "$0")
if [ "$1" = auth ]; then cat "$here/auth.json"; grep -q '"loggedIn":true' "$here/auth.json"; exit; fi
cat >/dev/null
cat "$here/reply.json"
grep -q '"is_error":false' "$here/reply.json"
`, { mode: 0o700 })
  return { file, say({ auth = SIGNED_IN, reply = NOTHING } = {}) { put('auth.json', auth); put('reply.json', reply) } }
}

/** 새 커밋을 넣고 정리 담당의 차례를 돌려 볼 저장소. at은 지금 시각이고 later로 앞으로 민다. */
function keeper(repo, t) {
  const env = { ...repo.env }
  const claude = fakeClaude(repo.dir)
  const spec = findRepo(repo.root)
  const clock = { at: new Date(2026, 11, 28, 10, 0).getTime() }
  const store = openDevWikiStore({ env, now: () => clock.at })
  t.after(() => store.close())
  // 문서를 모두 견주지 않게 쪽을 몇만 넣는다. 여기서는 새 커밋만 묻는다.
  const catalog = loadCatalog()
  indexRepo(store, repo.root, { catalog: { ...catalog, pages: catalog.pages.slice(0, 4) } })
  claude.say()
  store.editorProgram(claude.file)
  let made = 0
  return {
    env, claude, store, spec, clock, scope: editorScope(spec),
    commit() {
      made += 1
      fs.writeFileSync(path.join(repo.root, `export-${made}.mjs`), `export const exportPlace${made} = 'downloads'\n`)
      git(repo.root, repo.env, 'add', '-A')
      git(repo.root, repo.env, 'commit', '-qm', '내보내는 자리를 정한다 ' + made)
    },
    later(minutes) { clock.at += minutes * MINUTE },
    turn: () => updateWikiFromT3(store, env, spec, { now: clock.at, force: true }),
    lines: () => nowFacts(store, env),
  }
}

test('정리 담당이 이어서 막히면 언제부터 왜 못 도는지와 풀 방법을 한 줄로 적고, 다시 돌면 지운다', async t => {
  const k = keeper(fixtureRepo(), t)
  const db = new DatabaseSync(storagePaths(k.env).indexPath)
  t.after(() => db.close())
  db.exec(`INSERT INTO dev_wiki_meta VALUES ('editor-silence', '{"since":"2026-12-27T00:00:00.000Z","times":9,"signedOut":true}')`)
  await k.turn() // 처음에는 지금 커밋만 적는다.
  assert.equal(db.prepare("SELECT count(*) AS n FROM dev_wiki_meta WHERE key = 'editor-silence'").get().n, 0, '앞 판이 적은 것은 읽지 않고 지운다')
  k.commit()
  k.later(61)
  k.claude.say({ auth: { loggedIn: false } })
  assert.equal((await k.turn()).upkeep.status, 'EDITOR_UNAVAILABLE')
  assert.deepEqual(k.lines(), [], '한 번 막힌 것은 잠깐일 수 있다')
  k.later(20)
  await k.turn()
  const [line, ...more] = k.lines()
  assert.deepEqual(more, [])
  assert.match(line, /정리 담당\(Claude Code\)이 12\/28 11:01부터 못 돌고 있음: 구독 로그인이 풀림\. 터미널에서 claude를 열어 다시 로그인하면 밀린 것부터 저절로 이어짐\. 그동안은 대화의 AI가 직접 남긴 것만 위키에 적힘$/u)
  k.later(130)
  await k.turn()
  assert.deepEqual(k.lines(), [line], '거듭 막혀도 글이 같아 대화에 되풀이되지 않는다')
  assert.deepEqual(wikiUpdateStatus(k.store, k.env, k.spec).trouble, [line], 'doctor와 wiki_sync도 같은 줄을 쓴다')
  assert.deepEqual(nowFacts(k.store, { ...k.env, EGDESK_DEV_WIKI_AUTO_RECORD: 'off' }), [], '스스로 적기를 끈 곳에는 적지 않는다')
  k.claude.say()
  k.later(130)
  assert.equal((await k.turn()).upkeep.status, 'keep')
  assert.deepEqual(k.lines(), [])
  assert.equal(wikiUpdateStatus(k.store, k.env, k.spec).trouble, undefined)
})

test('답 대신 온 글로 로그인, 사용량, 모르는 까닭을 가린다', async t => {
  const k = keeper(fixtureRepo(), t)
  const [login, limit, silent] = [/: 구독 로그인이 풀림\. 터미널에서 claude를 열어/u, /: 구독 사용량을 다 씀\. 사용량이 다시 차면 밀린 것부터/u, /: 물어도 답이 오지 않음\. 터미널에서 claude를 열어/u]
  for (const [said, why] of [
    [{ auth: { loggedIn: false } }, login],
    [{ auth: { loggedIn: true, authMethod: 'api_key' } }, login],
    [{ reply: failed('Login expired · Please run /login') }, login],
    [{ reply: failed("You've hit your limit · resets 3am") }, limit],
    [{ reply: failed("You've hit your 5-hour limit") }, limit],
    [{ reply: failed('Claude AI usage limit reached|1734567890') }, limit],
    [{ reply: failed("You're out of extra usage") }, limit],
    [{ reply: failed('API Error: 529 overloaded') }, silent],
    [{ auth: '아직 아무 말도 못 함' }, silent],
    [{ reply: '' }, silent],
  ]) {
    k.claude.say(said)
    const error = await claudePlanner(k.env, k.store)({}).catch(error => error)
    assert.equal(error.code, 'EDITOR_UNAVAILABLE', JSON.stringify(said))
    k.store.editorProgram(k.claude.file)
    for (const minutes of [0, 61, 1]) { k.later(minutes); k.store.editorQueue.block('claude', error.details.why) }
    assert.match(k.lines()[0], why, JSON.stringify(said))
  }
})

test('까닭을 모르게 답이 오지 않으면 한 시간 넘게 이어질 때만 말하고, 읽을 수 없는 답은 못 도는 것으로 치지 않는다', async t => {
  const k = keeper(fixtureRepo(), t)
  await k.turn()
  k.commit()
  k.later(61)
  k.claude.say({ reply: failed('API Error: 529 overloaded') })
  for (const minutes of [0, 5, 11]) { k.later(minutes); await k.turn() }
  assert.deepEqual(k.lines(), [])
  k.later(125)
  await k.turn()
  assert.match(k.lines()[0], /정리 담당\(Claude Code\)이 12\/28 11:01부터 못 돌고 있음: 물어도 답이 오지 않음\. 터미널에서 claude를 열어 답하는지 볼 것/u)
  k.claude.say({ reply: { is_error: false, result: '고칠 것이 없습니다.' } })
  k.later(125)
  assert.equal((await k.turn()).upkeep.status, 'invalid_reply')
  assert.deepEqual(k.lines(), [], '답이 왔으면 도는 것이다')
})

test('로그인만 다시 하면 밀린 일이 쉬는 동안에도 고장이라고 말하지 않고, 기다리는 것이 없거나 사람이 끄면 말하지 않는다', async t => {
  const k = keeper(fixtureRepo(), t)
  await k.turn()
  const stick = async () => {
    k.commit()
    k.later(61)
    k.claude.say({ auth: { loggedIn: false } })
    for (const minutes of [0, 2, 11]) { k.later(minutes); await k.turn() }
    assert.equal(k.lines().length, 1)
  }
  await stick()
  k.claude.say()
  k.later(1)
  assert.equal((await k.turn()).upkeep, undefined, '밀린 커밋은 아직 쉰다')
  assert.deepEqual(k.lines(), [])

  k.later(125)
  await k.turn()
  await stick()
  k.store.editorProgram(null)
  assert.deepEqual(k.lines(), [], '사람이 껐다')
  k.store.editorProgram(k.claude.file)
  assert.deepEqual(k.lines(), [], '새로 켰으면 앞의 고장은 지난 일이다')

  for (const minutes of [125, 125]) { k.later(minutes); await k.turn() }
  assert.equal(k.lines().length, 1)
  // 밀린 커밋을 대화의 AI가 이미 옮겼거나 되감아, 물을 것이 남지 않았다.
  k.store.editorQueue.moveCommitCursor(k.scope, k.store.editorQueue.commitCursor(k.scope).revision, git(k.spec.root, k.env, 'rev-parse', 'HEAD').trim())
  k.later(30)
  await k.turn()
  assert.equal(k.lines().length, 1, '쉬는 중일 수 있어 두 시간은 기다린다')
  k.later(100)
  await k.turn()
  assert.deepEqual(k.lines(), [])
})

test('켜 둔 실행 파일이 없어지면 다시 켜는 명령을 알리고, 돌아오면 바로 지운다', async t => {
  const k = keeper(fixtureRepo(), t)
  await k.turn()
  fs.renameSync(k.claude.file, k.claude.file + '-moved')
  await k.turn()
  assert.deepEqual(k.lines(), [], '판을 바꾸는 잠깐일 수 있다')
  k.later(3)
  await k.turn()
  assert.match(k.lines()[0], /정리 담당\(Claude Code\)이 12\/28 10:00부터 못 돌고 있음: 켤 때 적어 둔 실행 파일이 그 자리에 없음\. ".+egdesk-dev-wiki" editor on으로 다시 켜면/u)
  fs.renameSync(k.claude.file + '-moved', k.claude.file)
  assert.deepEqual(k.lines(), [])
})

test('T3의 기록을 읽지 못해 정한 말을 찾지 못하는 것도 같은 자리에 알린다', async t => {
  const repo = fixtureRepo()
  const history = path.join(repo.dir, 'history.sqlite')
  const db = new DatabaseSync(history)
  t.after(() => db.isOpen && db.close())
  db.exec('CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY, workspace_root TEXT, deleted_at TEXT)')
  const k = keeper({ ...repo, env: { ...repo.env, EGDESK_DEV_WIKI_T3_STATE: history } }, t)
  await k.turn()
  assert.deepEqual(k.lines(), [], '잠깐 잠긴 것일 수 있다')
  k.later(2)
  await k.turn()
  assert.match(k.lines()[0], /T3 대화에서 정한 말을 찾아 개발 위키에 옮기는 일이 12\/28 10:00부터 멎어 있음: T3 Code의 기록을 읽을 수 없음/u)
  db.close()
  fs.rmSync(history)
  await k.turn()
  assert.deepEqual(k.lines(), [], 'T3를 쓰지 않는 컴퓨터에서는 말하지 않는다')
})

test('못 도는 까닭은 새로 연 대화, 도구, 명령에 같은 글로 보이고, 같은 대화에 되풀이하지 않는다', async t => {
  const repo = installed(), command = path.join(repo.plugin, 'bin/egdesk-dev-wiki')
  const app = path.join(repo.root, 'apps/firefox-ui-demo/helper')
  fs.mkdirSync(app, { recursive: true })
  fs.writeFileSync(path.join(app, 'egdesk-ontology-dev-space.mjs'), `export const refreshDevSpace = async () => ({ view: { measuredAt: '2026-12-30T00:00:00.000Z', parts: [], open: ['앞서 있던 문제'] } })
export const describeDevSpace = view => ['이지데스크 지금 상태', ...view.open.map(text => '- ' + text)].join('\\n')\n`)
  const k = keeper(repo, t)
  await k.turn()
  k.commit()
  k.later(61)
  k.claude.say({ auth: { loggedIn: false } })
  for (const minutes of [0, 2]) { k.later(minutes); await k.turn() }
  const [line] = k.lines()
  // 훅이 뒤에서 정리 담당을 다시 부르지 않게 하고 읽기만 한다.
  k.store.editorQueue.claim(k.scope, true)

  const run = (...args) => { const { status, stdout, stderr } = spawnSync(command, args, { cwd: repo.root, env: k.env, encoding: 'utf8' }); assert.equal(status, 0, stderr); return stdout }
  const hook = hookRunner(k.env, repo.root, command).async
  const mcp = mcpClient(t, { env: k.env, cwd: repo.root, command })
  const start = await hook('SessionStart', { session_id: 'new', source: 'startup' })
  const synced = (await mcp.call('wiki_sync', {})).data
  for (const text of [start, run('now', '--no-record'), synced.now, (await mcp.call('wiki_bootstrap', { topic: '미니맵' })).data.now]) assert.ok(text.includes('\n- ' + line + '\n'), text.slice(0, 600))
  assert.ok(start.indexOf(line) < start.indexOf('앞서 있던 문제'), '맨 앞에 보인다')
  assert.deepEqual(synced.wikiUpdates.trouble, [line])
  assert.ok(run('doctor').split('\n').includes(line))
  assert.deepEqual(JSON.parse(run('editor', 'status')), { editor: 'on', program: k.claude.file, trouble: [line] })
  assert.ok(!(await hook('UserPromptSubmit', { session_id: 'new', prompt: '온톨로지 서버 지금 돌아가고 있어?' })).includes(line))
})

test('앱을 켠 적 없는 컴퓨터에서도 세 엔진의 새 대화가 정리 담당의 고장을 알고, 없는 앱의 상태는 적지 않는다', async t => {
  const repo = installed(), command = path.join(repo.plugin, 'bin/egdesk-dev-wiki')
  const k = keeper(repo, t)
  await k.turn()
  k.commit()
  k.later(61)
  k.claude.say({ auth: { loggedIn: false } })
  for (const minutes of [0, 2]) { k.later(minutes); await k.turn() }
  const [line] = k.lines()
  k.store.editorQueue.claim(k.scope, true)
  const hook = hookRunner(k.env, repo.root, command).async
  const agy = id => JSON.parse(spawnSync(command, ['hook-agy', 'SessionStart'], { cwd: repo.root, env: k.env, encoding: 'utf8',
    input: JSON.stringify({ conversationId: id, hookEventName: 'SessionStart', cwd: repo.root, workspacePaths: [repo.root] }) }).stdout).injectSteps[0].systemMessage.systemMessage
  const mcp = mcpClient(t, { env: k.env, cwd: repo.root, command })
  const app = path.join(repo.root, 'apps/firefox-ui-demo/helper')
  // 플러그인만 복사해 둔 곳에는 앱의 모듈이 없고, 저장소를 받아만 둔 곳에는 앱의 온톨로지가 없다.
  for (const [at, prepare] of [['plugin', () => {}], ['repo', () => {
    fs.mkdirSync(app, { recursive: true })
    fs.writeFileSync(path.join(app, 'egdesk-ontology-dev-space.mjs'), `export const refreshDevSpace = async () => ({ view: null, measured: false, recorded: false })
export const describeDevSpace = () => { throw new Error('읽은 상태가 없다') }\n`)
  }]]) {
    prepare()
    const starts = { claude: await hook('SessionStart', { session_id: `claude-${at}`, source: 'startup', transcript_path: path.join(repo.dir, 'none.jsonl') }),
      codex: await hook('SessionStart', { session_id: `codex-${at}`, source: 'startup' }), agy: agy(`agy-${at}`), mcp: (await mcp.call('wiki_sync', {})).data.now ?? '' }
    for (const [engine, text] of Object.entries(starts)) {
      assert.ok(text.includes('\n- ' + line), `${at} ${engine}: ${text.slice(0, 300)}`)
      assert.match(text, /^개발 위키의 지금 상태 \(\d+\/\d+ \d\d:\d\d에 이 맥에서 봄\)$/mu)
      assert.doesNotMatch(text, /이지데스크 지금 상태|온톨로지를 읽고 있음|- (?:화면|서버):/u, `${at} ${engine}: 앱의 상태는 모른다`)
    }
    assert.ok(!(await hook('UserPromptSubmit', { session_id: `codex-${at}`, prompt: '온톨로지 서버 지금 돌아가고 있어?' })).includes(line), '같은 대화에는 되풀이하지 않는다')
  }
})
