// "그거 어디까지 됐어?"라고 묻거나 대화가 요약된 바로 뒤에, 이 대화가 맡긴 일이 T3의 기록에서 붙는지.
// 세 엔진의 실제 훅 명령으로 부른다. 제목과 답은 모두 지어낸 것이고 실제 T3 기록은 열지 않는다.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { asksHandedWork, handedWork } from '../src/handed-work.mjs'
import { aboutUsage } from '../src/usage-left.mjs'
import { SELECT_LIMITS } from '../src/selector-decision.mjs'
import { decisionAnswers, decisionBridge, fakeSecrets, git, optionFor } from './helpers.mjs'
import { talks } from './team-talks.mjs'

const ENGINES = ['claude', 'codex', 'antigravity']
const HEAD = '이 대화가 맡긴 일'
const MINUTE = 60_000
const ago = minutes => new Date(Date.now() - minutes * MINUTE).toISOString()

/** 실제 T3 기록에 있는 칸과 색인을 더하고, 맡긴 일 하나를 적는 함수를 준다. */
function space(t) {
  const made = talks(t)
  made.db.exec(`
    ALTER TABLE orchestration_v2_projection_subagents ADD COLUMN run_id TEXT;
    ALTER TABLE orchestration_v2_projection_subagents ADD COLUMN completed_at TEXT;
    CREATE TABLE orchestration_v2_projection_runtime_requests(runtime_request_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT);
    CREATE UNIQUE INDEX subagents_id ON orchestration_v2_projection_subagents(subagent_id);
    CREATE INDEX subagents_thread_idx ON orchestration_v2_projection_subagents(thread_id, started_at, subagent_id);
    CREATE INDEX subagents_settled_idx ON orchestration_v2_projection_subagents(thread_id, status, run_id);
    CREATE INDEX runs_thread_status_idx ON orchestration_v2_projection_runs(thread_id, status);
    CREATE INDEX requests_thread_status_idx ON orchestration_v2_projection_runtime_requests(thread_id, status);`)
  let ordinal = 1000
  const run = (thread, status, id = 'run:' + randomUUID()) => {
    made.db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,'provider',?,'{}',?,NULL,?)").run(id, thread, status, ago(1), ++ordinal)
    return id
  }
  /** from이 맡긴 일. status는 T3가 적는 그대로이고, started가 null이면 아직 시작하지 않은 것이다. */
  const hand = (from, title, { status = 'running', started = 30, ended = 5, moved = 2, result = null, child = 'mcp:' + randomUUID(), by = from.run, driver = 'claudeAgent', model = 'claude-opus-5-6' } = {}) => {
    const live = ['pending', 'queued', 'preparing', 'starting', 'running', 'waiting'].includes(status)
    made.db.prepare("INSERT OR IGNORE INTO orchestration_v2_projection_threads VALUES (?,'p',?,?,NULL,'{}')").run(child, title, ago(live ? moved : ended))
    if (live && started !== null) run(child, 'running')
    made.db.prepare(`INSERT INTO orchestration_v2_projection_subagents(subagent_id,thread_id,child_thread_id,status,started_at,updated_at,payload_json,run_id,completed_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('node:' + randomUUID(), from.thread, child, status, started === null ? null : ago(started), ago(ended),
      JSON.stringify({ driver, model, title: null, result }), by, live ? null : ago(ended))
    return child
  }
  return { ...made, hand, run }
}

const say = (talk, text) => talk.engine === 'antigravity' ? talk.hook('PreInvocation', { invocationNum: 0, lastUserInput: text }) : talk.hook('UserPromptSubmit', { prompt: text })
/** 붙은 글에서 맡긴 일 대목만. 없으면 빈 글이다. */
const part = text => text.split('\n\n').find(block => block.startsWith(HEAD)) ?? ''
/** 세 엔진에서 나란히 돌린다. */
const each = (t, body) => t.test('세 엔진', { concurrency: 3 }, async t => { await Promise.all(ENGINES.map(engine => t.test(engine, t => body(t, engine)))) })

test('맡긴 일을 물으면 무엇이 도는 중이고 무엇이 끝났는지 제목과 답으로 알고, 관계없는 말에는 붙지 않는다', async t => {
  await each(t, async (t, engine) => {
    const at = space(t)
    const main = at.talk(engine, '책상 다듬기')
    const other = at.talk('claude', '다른 대화')
    at.hand(main, '미니맵 색 고르기', { driver: 'codex', model: 'gpt-6.2-sol' })
    at.hand(main, '폴더 카드 넘기기', { status: 'completed', result: '**폴더 카드가 다음 장으로 넘어간다.**\n\n시험 12개를 돌렸다.' })
    at.hand(main, '카드 그림자', { status: 'failed', ended: 12 })
    at.hand(main, '창 크기 바꾸기', { status: 'interrupted', ended: 20 })
    at.hand(main, '그만두게 한 일', { status: 'cancelled' })
    at.hand(main, '되감은 말에서 맡긴 일', { status: 'completed', by: at.run(main.thread, 'rolled_back'), result: '없던 일이 된 답' })
    at.hand(main, '되감은 말에서 맡겨 아직 도는 일', { by: at.run(main.thread, 'rolled_back') })
    at.hand(other, '남이 맡긴 일')
    const text = part(await say(main, '하위 작업들 지금 어떻게 돼가고 있어?'))
    const lines = text.split('\n')
    assert.match(lines[1], /^- 도는 중: 「미니맵 색 고르기」 \(Codex gpt-6\.2-sol\) .*\d\d:\d\d에 맡김, .*\d\d:\d\d까지 움직임$/)
    assert.match(lines[2], /^- 끝남: 「폴더 카드 넘기기」 \(Claude opus-5-6\) .*\d\d:\d\d\. 답: 폴더 카드가 다음 장으로 넘어간다\.$/)
    assert.match(lines[3], /^- 실패: 「카드 그림자」/)
    assert.match(lines[4], /^- 끊김: 「창 크기 바꾸기」/)
    assert.equal(lines.length, 6, text)
    assert.match(lines[5], /t3_thread_list에 includeSubagents/, '말 검색으로는 나오지 않으므로 찾는 길을 함께 준다')
    // 만드는 제품 이야기에 나온 작업자와, 남이 한 일을 묻는 말에는 붙이지 않는다.
    for (const unrelated of ['미니맵 색을 조금 더 진하게 해 줘', '작업자 카드에 상태를 보여 줄 수 있어?']) assert.equal(part(await say(main, unrelated)), '', unrelated)
    // 맡긴 것이 없는 대화는 없다고 말하지 않고 조용하다.
    assert.equal(part(await say(at.talk(engine, '혼자 하는 대화'), '작업자들 뭐 하고 있어?')), '')
  })
})

test('대화가 요약된 바로 뒤에는 묻지 않아도 맡긴 일이 붙는다', async t => {
  await each(t, async (t, engine) => {
    const at = space(t)
    const main = at.talk(engine, '책상 다듬기')
    at.hand(main, '미니맵 색 고르기')
    at.hand(main, '어제 끝난 일', { status: 'completed', started: 3000, ended: 2900, result: '어제 끝냈다.' })
    assert.equal(part(await main.hook('SessionStart', { source: 'startup' })), '', '여는 때에는 붙지 않는다')
    let text
    if (engine === 'antigravity') {
      main.log({ step_index: 1, status: 'DONE', created_at: new Date(Date.now() + 1000).toISOString(), type: 'CHECKPOINT', source: 'SYSTEM', content: '앞에서 한 일을 줄인 글' })
      text = await main.hook('PreInvocation', { invocationNum: 3, lastUserInput: '카드 여백을 넓혀 줘' })
    } else text = await main.hook('SessionStart', { source: 'compact' })
    assert.match(part(text), /도는 중: 「미니맵 색 고르기」/)
    assert.doesNotMatch(part(text), /어제 끝난 일」/, '며칠 전에 끝난 일은 지금 하는 일이 아니다')
    assert.equal(text.split(HEAD).length, 2, '한 번만 붙는다')
  })
})

test('도는 일은 많아도 하나도 빠짐없이 짧게 적고, 끝난 일은 방금 끝난 셋만 적고 나머지는 수로 둔다', async t => {
  const at = space(t)
  const main = at.talk('claude', '책상 다듬기')
  for (let i = 1; i <= 9; i++) at.hand(main, `도는 일 ${i}`, { started: i })
  for (let i = 1; i <= 300; i++) at.hand(main, `끝난 일 ${i}`, { status: 'completed', started: 100 + i, ended: 50 + i, result: `끝난 답 ${i}` })
  // 아주 오래전에 맡겨 아직 도는 일도 빠뜨리지 않는다.
  at.hand(main, '오래 도는 일', { started: 5000 })
  const lines = part(await say(main, '작업자들 뭐 하고 있어?')).split('\n')
  const live = lines.filter(line => line.startsWith('- 도는 중'))
  assert.deepEqual(live.map(line => line.match(/「(.+)」/)[1]), [...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => `도는 일 ${i}`), '오래 도는 일'])
  for (const line of live) assert.match(line, /^- 도는 중: 「[^」]+」 (?:\d+\/\d+ )?\d\d:\d\d에 맡김$/)
  assert.deepEqual(lines.filter(line => line.startsWith('- 끝남')).map(line => line.match(/「(.+)」/)[1]), [1, 2, 3].map(i => `끝난 일 ${i}`))
  assert.match(lines.at(-2), /^이 밖에 끝나거나 멈춘 일 297건이 더 있어요\.$/)
  // 맡겼다는 말이 없어도 몇 개가 도는지, 누가 무엇을 하는지, 다 끝났는지 물으면 같다.
  for (const asked of ['전체 진행 상황 정리해 줘', '누가 뭐 하고 있어?', '몇 개 돌고 있어?', '다 끝난 거야?']) {
    const text = await handedWork({ env: main.env, channel: 'claude', delivery: { sessionId: main.native, agentKey: 'main' } }, { asked })
    assert.equal(text.match(/^- 도는 중/gm)?.length, 10, asked)
  }
})

test('일의 이름을 대고 어디까지 됐는지나 누구에게 시켰는지 물으면 오래전에 맡긴 그 일이 맨 앞에 온다', async t => {
  await each(t, async (t, engine) => {
    const at = space(t)
    const main = at.talk(engine, '책상 다듬기')
    at.hand(main, '설명회 신청 페이지', { status: 'completed', started: 9000, ended: 8900, result: '신청 페이지 시안 두 개를 만들었다.' })
    at.hand(main, '요금 페이지 문구', { status: 'completed', started: 8000, ended: 7900 })
    for (let i = 1; i <= 70; i++) at.hand(main, `끝난 일 ${i}`, { status: 'completed', started: 100 + i, ended: 50 + i })
    at.hand(main, '미니맵 색 고르기')
    for (const asked of ['설명회 신청 페이지 어디까지 됐어?', '그 신청 페이지 작업 어떻게 됐어?', '누구한테 시켰더라 신청 페이지', '전에 설명회 신청 페이지는 누구한테 맡겼지?', '신청 페이지 누가 하고 있어?']) {
      const lines = part(await say(main, asked)).split('\n')
      assert.match(lines[1], /^- 끝남: 「설명회 신청 페이지」 \(Claude opus-5-6\) \d+\/\d+ \d\d:\d\d\. 답: 신청 페이지 시안 두 개를 만들었다\.$/, asked)
      assert.equal(lines.filter(line => line.startsWith('- ')).length, 1, asked)
      assert.match(lines[2], /^이 밖에 도는 일 1건, 끝나거나 멈춘 일 71건이 더 있어요\.$/)
    }
    // 이름이 제목에 없거나, 어디까지 됐는지를 묻는 말이 아니면 붙지 않는다.
    for (const unrelated of ['결제 화면은 어디까지 됐어?', '신청 페이지 글자를 키워 줘', '신청 페이지가 겹칠 때 어떻게 돼?', '신청 페이지가 끝나면 알려줘', '페이지 넘기는 단추를 누가 눌러도 되게 할 수 있어?']) {
      assert.doesNotMatch(await say(main, unrelated), /맡긴 일/, unrelated)
    }
  })
})

test('맡긴 일을 물었는데 이 대화가 맡긴 것 가운데 없으면 찾는 길만 한 줄로 준다', async t => {
  await each(t, async (t, engine) => {
    const at = space(t)
    const LINE = /^.*말 검색\(t3_thread_search\)은 맡긴 대화를 빼고 찾아요\. 다른 대화가 맡긴 일까지 찾으려면 t3_thread_list에 includeSubagents와 titleContains\(“설명회”처럼 제목에 들었을 낱말 하나\)를 넣으세요\.$/m
    const asked = '전에 설명회 신청 페이지 누구한테 맡겼지?'
    const alone = at.talk(engine, '혼자 하는 대화')
    const line = LINE.exec(await say(alone, asked))?.[0]
    assert.match(line ?? '', /^T3 기록에 이 대화가 맡긴 일은 없어요\./)
    for (const unrelated of ['설명회 신청 페이지 어디까지 됐어?', '작업자들 뭐 하고 있어?', '신청 페이지 색을 바꿔 줘']) assert.doesNotMatch(await say(alone, unrelated), /맡긴 일|맡긴 대화/, unrelated)
    const main = at.talk(engine, '책상 다듬기')
    at.hand(main, '미니맵 색 고르기')
    assert.match(LINE.exec(await say(main, asked))?.[0] ?? '', /^이 대화가 맡긴 일 1건의 제목에는 그 말이 없어요\./)
  })
})

test('끝난 일의 답이 나온 뒤 커밋이 더 들어왔으면 몇 개인지 함께 온다', async t => {
  await each(t, async (t, engine) => {
    const at = space(t)
    const { root, env } = at.repo
    const when = minutes => ({ ...env, GIT_AUTHOR_DATE: ago(minutes), GIT_COMMITTER_DATE: ago(minutes) })
    const commit = (cwd, note, minutes) => git(cwd, when(minutes), 'commit', '-q', '--allow-empty', '-m', note)
    commit(root, '맡길 때', 60)
    const side = path.join(at.repo.dir, 'side')
    git(root, when(50), 'worktree', 'add', '-q', '-b', 'side', side)
    const main = at.talk(engine, '책상 다듬기')
    const folder = (child, dir) => at.db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=? WHERE thread_id=?').run(JSON.stringify({ worktreePath: dir }), child)
    at.hand(main, '같은 폴더에서 한 일', { status: 'completed', ended: 40, result: '모서리를 둥글게 했다' })
    folder(at.hand(main, '사본에서 한 일', { status: 'completed', ended: 30, result: '색을 골랐다.' }), side)
    folder(at.hand(main, '사본에서 하고 더 고친 일', { status: 'completed', ended: 45, result: '글을 고쳤다.' }), side)
    folder(at.hand(main, '치운 사본에서 한 일', { status: 'completed', ended: 25, result: '치웠다.' }), path.join(at.repo.dir, 'gone'))
    commit(side, '사본에서 더 고친 것', 35)
    const read = async () => Object.fromEntries(part(await say(main, '맡긴 거 어디까지 됐어?')).split('\n').filter(line => line.startsWith('- ')).map(line => [/「(.+)」/.exec(line)[1], line]))
    const before = await read()
    for (const title of ['같은 폴더에서 한 일', '사본에서 한 일', '치운 사본에서 한 일']) assert.doesNotMatch(before[title], /커밋/, title)
    assert.match(before['사본에서 하고 더 고친 일'], /글을 고쳤다\. \(끝난 뒤 그 폴더에 커밋 1개가 더 들어옴\)$/)
    commit(root, '하나', 20); commit(root, '둘', 10)
    const after = await read()
    assert.match(after['같은 폴더에서 한 일'], /모서리를 둥글게 했다\. \(끝난 뒤 이 폴더에 커밋 2개가 더 들어옴\)$/)
    assert.match(after['치운 사본에서 한 일'], /치웠다\. \(끝난 뒤 이 폴더에 커밋 2개가 더 들어옴\)$/)
    assert.match(after['사본에서 한 일'], /색을 골랐다\. \(이 폴더에 이 답이 못 본 커밋 2개가 있음\)$/)
  })
})

test('한 하위 대화에 이어 시킨 일은 한 줄이고, 사람의 답을 기다리거나 아직 시작하지 않은 것을 가른다', async t => {
  const at = space(t)
  const main = at.talk('codex', '책상 다듬기')
  const child = at.hand(main, '폴더 카드 넘기기', { status: 'completed', started: 90, ended: 80, result: '첫 답' })
  at.hand(main, '폴더 카드 넘기기', { child, started: 10 })
  const waiting = at.hand(main, '창 크기 바꾸기', { started: 20 })
  at.db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('ask',?,'pending')").run(waiting)
  at.hand(main, '줄 서 있는 일', { status: 'pending', started: null })
  const gone = at.hand(main, '지운 대화', { status: 'completed', result: '지운 답' })
  at.db.prepare('UPDATE orchestration_v2_projection_threads SET deleted_at=? WHERE thread_id=?').run(ago(1), gone)
  const lines = part(await say(main, '맡긴 거 어디까지 됐어?')).split('\n').filter(line => line.startsWith('- '))
  assert.equal(lines.length, 3, lines.join('\n'))
  assert.match(lines[0], /^- 도는 중: 「폴더 카드 넘기기」/)
  assert.match(lines[1], /^- 사람의 답을 기다림: 「창 크기 바꾸기」/)
  assert.match(lines[2], /^- 시작 전: 「줄 서 있는 일」 \([^)]*\)$/)
})

test('마지막 답에서 무엇을 했는지 말하는 줄을 고르고 비밀값과 표로 받은 답은 옮기지 않는다', async t => {
  const at = space(t)
  const main = at.talk('claude', '책상 다듬기')
  const { openai } = fakeSecrets()
  at.hand(main, '칸으로 받은 답', { status: 'completed', ended: 1, result: '**understood**: 카드를 고친다.\n\n**done**: (브랜치 work/card)\n- 카드 모서리를 둥글게 했다.\n\n**status**: ok' })
  at.hand(main, '비밀값이 든 답', { status: 'completed', ended: 2, result: '열쇠는 ' + openai })
  at.hand(main, '표로 받은 답', { status: 'completed', ended: 3, result: '{"status":"ok"}' })
  at.hand(main, '말 없이 끝난 일', { status: 'completed', ended: 4, result: null })
  const text = await handedWork({ env: main.env, channel: 'claude', delivery: { sessionId: main.native, agentKey: 'main' } }, { asked: '맡긴 일 다 끝났어?' })
  assert.match(text, /「칸으로 받은 답」 .*답: 카드 모서리를 둥글게 했다\./)
  assert.ok(!text.includes(openai))
  for (const title of ['비밀값이 든 답', '표로 받은 답', '말 없이 끝난 일']) assert.match(text, new RegExp(`「${title}」 \\([^)]*\\) (?:\\d+/\\d+ )?\\d\\d:\\d\\d\\n`))
})

test('T3가 아닌 곳, 대화 안에서 따로 띄운 실행, 하위 작업자와 읽지 못하는 기록에서는 조용하다', async t => {
  const at = space(t)
  const asked = '하위 작업들 지금 어떻게 돼가고 있어?'
  const main = at.talk('claude', '책상 다듬기')
  at.hand(main, '미니맵 색 고르기')
  const call = (env, native, delivery = {}) => handedWork({ env, channel: 'claude', delivery: { sessionId: native, agentKey: 'main', ...delivery } }, { asked })
  assert.match(await call(main.env, main.native), /미니맵 색 고르기/)
  assert.equal(await call({ ...main.env, T3CODE_THREAD_ID: undefined, EGDESK_DEV_WIKI_T3_STATE: at.repo.dir + '/none.sqlite' }, main.native), '', '그냥 Claude Code')
  assert.equal(await call(main.env, randomUUID()), '', '대화 안에서 따로 띄운 claude -p는 그 대화가 아니다')
  assert.equal(await call(main.env, main.native, { agentKey: 'a1' }), '', '엔진 안 작업자')
  // 고장 난 기록이나 다른 모양의 표여도 나머지 글은 그대로 온다.
  const broken = at.repo.dir + '/broken.sqlite'
  fs.writeFileSync(broken, 'SQLite가 아닌 글')
  assert.equal(await call({ ...main.env, EGDESK_DEV_WIKI_T3_STATE: broken }, main.native), '')
  at.db.exec('DROP TABLE orchestration_v2_projection_subagents')
  assert.equal(await call(main.env, main.native), '')
  const rest = await say(main, 'semantic zoom 문턱값은 지금 어디까지 됐어? 맡긴 일은 끝났어?')
  assert.equal(part(rest), '')
  assert.match(rest, /protocol\/semantic-zoom/)
})

test('T3 기록에 묻는 말은 모두 색인을 타고 전체를 훑지 않는다', async t => {
  const at = space(t)
  const main = at.talk('claude', '책상 다듬기')
  at.hand(main, '미니맵 색 고르기')
  at.hand(main, '폴더 카드 넘기기', { status: 'completed', result: '넘어간다.' })
  const asked = new Set()
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) { asked.add(sql); return prepare.call(this, sql) })
  for (const text of ['맡긴 일 다 끝났어?', '미니맵 색은 어디까지 됐어?']) assert.ok(await handedWork({ env: main.env, channel: 'claude', delivery: { sessionId: main.native, agentKey: 'main' } }, { asked: text }), text)
  const about = [...asked].filter(sql => sql.includes('subagents') || sql.includes('runtime_requests') || sql.includes("'rolled_back'"))
  assert.ok(about.length >= 5, String(about.length))
  for (const sql of about) {
    const plan = prepare.call(at.db, 'EXPLAIN QUERY PLAN ' + sql).all(...Array(sql.split('?').length - 1).fill('x')).map(row => row.detail)
    assert.ok(plan.every(step => !step.startsWith('SCAN')), `${sql}\n${plan.join('\n')}`)
  }
})

test('낱말로는 알아듣지 못한 말에도, 말마다 이미 묻는 결정 모델이 고르면 맡긴 일과 구독에 남은 양이 붙는다', async t => {
  const HANDED = '이 대화가 맡긴 일이 지금 어디까지 왔는지', USAGE = 'Claude, Codex, Antigravity 구독에 지금 남은 양'
  const said = { '막힌 일 있으면 말해줘': HANDED, '지금 속도로 쓰면 주말까지 버틸까?': USAGE, '막힌 포트를 여는 명령을 말해줘': null }
  assert.deepEqual(Object.keys(said).map(text => [asksHandedWork(text), aboutUsage(text)]), [['', false], ['', false], ['', false]], '낱말로는 알아듣지 못하는 말이어야 한다')
  const bridge = await decisionBridge(t, { answer: body => {
    const title = said[Object.keys(said).find(text => body.input.includes(text))], option = title && optionFor(body, title)
    return decisionAnswers(body, { weights: option ? { [body.questions.ask_0 ? 'ask_0' : 'pick_0']: { [option]: 0.9 } } : {} })
  } })
  const s = space(t), caches = path.join(s.repo.env.HOME, '.t3', 'caches')
  fs.mkdirSync(caches, { recursive: true })
  fs.writeFileSync(path.join(caches, 'claudeAgent.json'), JSON.stringify({ instanceId: 'x', status: 'ready', usageLimits: { checkedAt: ago(5), windows: [{ id: 'seven_day', kind: 'weekly', label: 'Weekly', usedPercent: 37, windowDurationMins: 7 * 24 * 60, resetsAt: ago(-3 * 24 * 60) }] } }))
  await each(t, async (t, engine) => {
    const ask = async (text, works) => {
      const talk = s.talk(engine, '메인', { hookEnv: bridge.env })
      for (const title of works) s.hand(talk, title)
      return say(talk, text)
    }
    const [handed, usage, neither, empty] = await Promise.all([ask('막힌 일 있으면 말해줘', ['설명회 신청 페이지']), ask('지금 속도로 쓰면 주말까지 버틸까?', ['설명회 신청 페이지']), ask('막힌 포트를 여는 명령을 말해줘', ['설명회 신청 페이지']), ask('막힌 일 있으면 말해줘', [])])
    assert.match(part(handed), /도는 중: 「설명회 신청 페이지」/)
    assert.doesNotMatch(handed, /구독 잔량/)
    assert.match(usage, /구독 잔량 \(이 맥에 적혀 있는 값\): Claude 주간 63% 남음/)
    assert.equal(part(usage), '')
    assert.equal(part(neither) + part(empty), '')
    assert.doesNotMatch(neither, /구독 잔량/)
  })
  // 부르는 횟수는 그대로다: 말마다 목차 한 번, 본문은 많아야 한 번. 두 줄은 목차의 맨 끝이라 앞부분은 늘 같다.
  const catalogs = bridge.asked.filter(body => body.questions.ask_0), bodies = bridge.asked.filter(body => body.questions.pick_0)
  assert.equal(catalogs.length, ENGINES.length * 4)
  assert.ok(bodies.length <= catalogs.length)
  const lists = catalogs.map(body => Object.values(JSON.parse(body.input).pages)), own = line => [HANDED, USAGE].some(title => line.startsWith(title + ' - '))
  assert.deepEqual(lists.map(lines => lines.slice(-2).filter(own).length).sort(), [...Array(ENGINES.length).fill(1), ...Array(ENGINES.length * 3).fill(2)], '맡긴 일이 없는 대화에는 구독만 후보로 준다')
  assert.equal(new Set(lists.map(lines => JSON.stringify(lines.filter(line => !own(line))))).size, 1)
  // 골라진 글이 위키 쪽의 자리를 빼앗지 않는다. 버린 방법을 모은 쪽은 까닭을 묻지 않는 말에도 차례와 상관없이 함께 읽혀 하나를 더 센다.
  const read = bodies.find(body => optionFor(body, HANDED))
  assert.equal(Object.keys(read.questions.pick_0.criteria).filter(name => name !== 'none').length, SELECT_LIMITS.shortlist + 2)
})

test('인용마다 답을 단 말에 맡긴 일을 섞어 물어도, 한 번에 읽힐 수 있는 열여섯을 넘기지 않아 물음이 거절되지 않는다', async t => {
  const HANDED = '이 대화가 맡긴 일이 지금 어디까지 왔는지'
  const bridge = await decisionBridge(t, { answer: body => {
    const option = optionFor(body, HANDED)
    return decisionAnswers(body, { weights: option ? { [body.questions.ask_0 ? 'ask_0' : 'pick_1']: { [option]: 0.9 } } : {} })
  } })
  const s = space(t), talk = s.talk('claude', '메인', { hookEnv: bridge.env })
  s.hand(talk, '설명회 신청 페이지')
  const text = await say(talk, '> 문턱을 0.5로 할까요?\n그대로 둬요\n\n> 다음 일을 시작할까요?\n막힌 일 있으면 말해줘')
  const read = bridge.asked.find(body => body.questions.pick_1)
  assert.equal(Object.keys(read?.questions.pick_1.criteria ?? {}).filter(name => name !== 'none').length, SELECT_LIMITS.shortlistReplies)
  assert.match(part(text), /도는 중: 「설명회 신청 페이지」/)
})

test('맡긴 일을 묻는 말과 만드는 일에 대한 말을 가른다', () => {
  for (const text of ['그거 누구한테 맡겼지?', '맡긴 거 어디까지 됐어?', '작업자들 뭐 하고 있어?', '하위 작업들 지금 어떻게 돼가고 있어?', '에이전트 몇 개 돌고 있어?',
    '아까 시킨 거 끝났어?', '서브 에이전트들 아직 안 끝났나요?', '작업자가 하나도 안 보이는데', '위임한 일 결과 나왔어?', '시킨 것들 중에 아직 안 온 거 있어?', '애들 일 잘 하고 있나?', '다들 순조롭게 하고 있지?', 'are the agents still running?', '누구한테 시켰더라 신청 페이지']) assert.equal(asksHandedWork(text), 'handed', text)
  for (const text of ['어디까지 됐어?', '지금 뭐 하고 있어?', '다 끝났어?', '진행 상황 알려줘', '얼마나 남았어?', '전체 진행 상황 정리해 줘', '누가 뭐 하고 있어?', '몇 개 돌고 있어?', '다 끝난 거야?',
    '남은 일 뭐야?', '돌아가는 거 다 보여줘', '지금까지 된 거랑 안 된 거 알려줘', '진척도 어때?', '현재 작업 목록 보여줘', '작업 현황표 줘', '멈춰 있는 작업은 없어?', '현재까지 완료된 작업만 추려줘', '나 자는 동안 뭐 끝냈어?', '중간 보고 좀 해봐', '다 끝났을까요?']) assert.equal(asksHandedWork(text), 'progress', text)
  // 다른 이름을 대고 물으면 그 이름이 맡긴 일의 제목에 있을 때만 붙는다.
  for (const text of ['미니맵은 어디까지 됐어?', '배포는 끝났어?', '설명회 신청 페이지 어디까지 됐어?', '그 신청 페이지 작업 어떻게 됐어?', '위키 쪽 어디까지 됐어?', '위키 화면 누가 하고 있어?', '신청 페이지 건 마무리됐니?', '그 구독 잔량 일은 아직이야?', '신청 페이지 작업 진척 좀 알려줘']) assert.equal(asksHandedWork(text), 'named', text)
  // 어떤 모양으로 보여 달라는 대목("카드 한 장으로")은 일의 이름이 아니다. 그 모양을 만드는 일을 물으면 이름이다.
  for (const text of ['지금 진행 상황 카드 한 장으로 보여 줘', '이제 뭐 남았는지 표로 좀 정리해', '진행 상황 표로 보여 줘', '지금 상황 보고해']) assert.equal(asksHandedWork(text), 'progress', text)
  for (const text of ['맡긴 일들 상황을 카드로 정리해 줘', '작업자들 어디까지 했는지 보드에 올려 줘']) assert.equal(asksHandedWork(text), 'handed', text)
  for (const text of ['카드 색 고치는 건 어디까지 됐어?', '표 카드 정렬 어디까지 됐어?', '요금 안내는 누가 보고 있지?']) assert.equal(asksHandedWork(text), 'named', text)
  for (const text of ['카드로 정리해 줘', '보드에 올려 줘', '이 표로 보여 줘', '누가 봐도 알겠지?']) assert.equal(asksHandedWork(text), '', text)
  for (const text of ['작업자 카드에 상태를 보여 줄 수 있어?', '에이전트 이름을 바꿔 줘', '이 일은 다른 대화에 맡겨 줘', '작업자를 세 명 띄워서 진행해',
    '누가 봐도 신청 페이지가 이상해', '누구나 신청 페이지를 열게 해 줘', '미니맵 색이 너무 진하더라', '끝난 카드는 왜 회색이야?', '신청 페이지 진행 단계는 몇 칸이야?', '신청 페이지 단추가 왜 이렇게 됐어?', '신청 페이지에서 누가 신청했는지 보이게 해 줘',
    '위키 글은 어디까지 보여 줘야 해?', '작업자 상태는 어디까지 보여 줘야 해?', '이 작업은 누가 시작했는지 카드에 적어 줘', '막힌 포트를 여는 명령이 뭐야?', '실패한 시험을 고쳐 줘', '카드 정리해줘',
    '끝나면 알려줘', '카드가 겹칠 때 어떻게 돼?', '이거 에이전트한테 시켜도 돼?', '고마워', '']) assert.equal(asksHandedWork(text), '', text)
})

test('번호 없이 맡기면 다시 맡길 때 같은 일이 둘 생길 수 있다고 대화마다 한 번 알린다', async t => {
  await each(t, async (t, engine) => {
    const at = talks(t)
    const NOTE = /^clientRequestId 없이 맡겼어요\. .*다시 맡기기 전에 t3_thread_list\(includeSubagents\)로 이미 생겼는지 보세요\./m
    const main = at.talk(engine, '책상 다듬기')
    assert.doesNotMatch(await main.handing({ task: '폴더 카드가 넘어가게 고쳐 줘', clientRequestId: 'folder-1' }), /clientRequestId/)
    assert.match(await main.handing({ task: '미니맵 색을 골라 줘' }), NOTE)
    assert.doesNotMatch(await main.handing({ task: '창 크기를 바꿔 줘' }), /clientRequestId/, '한 대화에 되풀이하지 않는다')
    // 인원 조건이 걸린 대화에서는 그 안내와 함께 온다.
    const crew = at.talk(engine, '여럿이 다듬기')
    await say(crew, '작업자 최소 3명으로 해')
    const both = await crew.handing({ task: '미니맵 색을 골라 줘', clientRequestId: ' ' })
    assert.match(both, /최소 3개/)
    assert.match(both, NOTE)
    // 앞서 맡긴 대화에 이어 시킬 때도 같고, 엔진 안의 작업자에는 이 번호가 없다.
    const next = at.talk(engine, '이어 시키기')
    if (engine === 'claude') assert.doesNotMatch(await next.hook('PreToolUse', { tool_name: 'Agent', tool_input: { description: '색 고르기', prompt: '미니맵 색을 골라 줘', subagent_type: 'worker' } }), /clientRequestId/)
    assert.match(await next.handing({ threadId: 'thread:delegated-task:minimap', message: '이어서 색을 더 진하게 해 줘' }, 't3_thread_send'), NOTE)
    // 새 대화를 여는 두 도구에도 번호 칸이 있다.
    for (const [tool, args] of [['create_threads', { threads: [{ title: '미니맵', prompt: '미니맵 색을 골라 줘' }] }], ['t3_thread_launch', { title: '미니맵', message: '미니맵 색을 골라 줘' }]]) {
      const opened = at.talk(engine, '새 대화 열기 ' + tool)
      assert.doesNotMatch(await opened.handing({ ...args, clientRequestId: 'minimap-1' }, tool), /clientRequestId/, tool)
      assert.match(await opened.handing(args, tool), NOTE, tool)
    }
    // 도구를 묶어 부르는 길(tool_call)로 맡겨도 네 도구가 모두 같다. Codex의 T3 도구에는 이 길이 없다.
    if (engine !== 'codex') {
      const message = '미니맵 색을 골라 줘'
      for (const [name, args] of Object.entries({ delegate_task: { task: message }, t3_thread_send: { threadId: 'thread:delegated-task:minimap', message },
        create_threads: { threads: [{ title: '미니맵', prompt: message }] }, t3_thread_launch: { title: '미니맵', message } })) {
        const packed = at.talk(engine, '묶어 맡기기 ' + name)
        assert.doesNotMatch(await packed.handing({ name, arguments: { ...args, clientRequestId: 'minimap-2' } }, 'tool_call'), /clientRequestId/, name)
        assert.match(await packed.handing({ name, arguments: args }, 'tool_call'), NOTE, name)
      }
    }
    // 멈추라고 한 동안에는 맡기는 법을 말하지 않고, 다시 시킨 뒤 처음 맡길 때 알린다.
    const paused = at.talk(engine, '멈춘 대화')
    for (const [order, seen] of [['잠시 중단', false], ['이제 재개해', true]]) {
      await say(paused, order)
      assert.equal(NOTE.test(await paused.handing({ task: '미니맵 색을 골라 줘' })), seen, order)
    }
  })
})
