import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import test from 'node:test'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { findRepo } from '../src/readers.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { nowFacts } from '../src/now-facts.mjs'
import { openT3DecisionHistory } from '../src/t3-decision-source.mjs'
import { editorScope } from '../src/wiki-editor-work.mjs'
import { updateWikiFromT3 } from '../src/wiki-editor.mjs'
import { bytesContain, fixtureRepo, git, hookRunner, mcpClient, WRAPPER } from './helpers.mjs'

function fixture() {
  const repo = fixtureRepo()
  const history = path.join(repo.dir, 'history.sqlite')
  const db = new DatabaseSync(history)
  db.exec(`
    CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY, workspace_root TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, project_id TEXT, updated_at TEXT, deleted_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs(run_id TEXT PRIMARY KEY, thread_id TEXT, provider_thread_id TEXT, status TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id TEXT PRIMARY KEY, driver TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT, type TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages(message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT, streaming INTEGER, created_at TEXT, payload_json TEXT);
  `)
  db.prepare("INSERT INTO projection_projects VALUES ('fixture', ?, NULL)").run(repo.root)
  const env = { ...repo.env, EGDESK_DEV_WIKI_T3_STATE: history }
  const now = Date.now()
  let next = now - 60_000
  function add(id, text, { driver = 'codex', session = 'session', thread = id, lineage, message, run, status = 'completed', role = 'user', at } = {}) {
    const time = new Date(at ?? ++next).toISOString()
    db.prepare("INSERT OR REPLACE INTO orchestration_v2_projection_threads VALUES (?, 'fixture', ?, NULL, ?)").run(thread, time, JSON.stringify({ lineage }))
    db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?)').run(id, driver, JSON.stringify({ nativeThreadRef: { nativeId: session } }))
    db.prepare('INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?, ?)').run(id, thread, id, status, JSON.stringify(run ?? {}))
    db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, 0, ?, ?)').run(id, thread, id, role, time,
      JSON.stringify({ createdBy: 'user', creationSource: 'web', attachments: [], text, ...message }))
  }
  return { ...repo, env, db, now, add, spec: findRepo(repo.root) }
}

const patch = {
  action: 'edit', title: '온톨로지를 펼치는 차례', quote: '안쪽 관계부터 보여 줘',
  note: '선택한 항목의 직속 구성부터 나타낸다.', summary: '선택 바로 아래의 구성을 먼저 나타낸다.',
}
const correction = '다음부터 온톨로지에서는 안쪽 관계부터 보여 줘.'
const updatedBody = body => body + '\n- 펼칠 때 직속 구성만 먼저 드러낸다.'
/** 사람이 전에 정해 둔 쪽. 원문 문서가 없어 새 판으로 고쳐진다. */
const decide = (store, now, fields = {}) => store.getPage(store.recordCorrection({ area: 'ontology', kind: 'decision',
  title: '온톨로지를 펼치는 차례', readWhen: '온톨로지의 관계를 펼쳐 보일 때', note: '이웃을 한꺼번에 나타낸다.', why: '전체를 한눈에 본다.',
  userMessage: '온톨로지 지도는 이웃까지 다 펼쳐 줘.', evidence: { kind: 'said', quote: '이웃까지 다 펼쳐 줘' },
  saidAt: new Date(now - 120_000).toISOString(), ...fields }).id)

test('이전 대화의 사람 글만 다시 읽고, 원래 발언과 새 본문의 판을 대조한다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  f.add('schedule', correction, { message: { scheduledTaskId: 'timer' } })
  f.add('unknown', correction, { message: { createdBy: undefined } })
  f.add('assistant', correction, { message: { createdBy: 'agent' } })
  f.add('notice', correction, { message: { notification: {} } })
  f.add('server', correction, { message: { creationSource: 'server' } })
  f.add('delegated', correction, { run: { delegatedTaskId: 'delegate' } })
  for (const status of ['rolled_back', 'cancelled', 'queued']) f.add(status, correction, { status })
  f.add('child', correction, { lineage: { parentThreadId: 'parent', relationshipToParent: 'subagent' } })
  f.add('quoted', '> ' + correction)
  f.add('card', correction.replace('.', '?\n답변'))
  f.add('card-head', '계속 지킬 방식을 정해 줘\n간단히 보기')
  f.db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES ('card-head', 'user_input_request', ?, ?)")
    .run(new Date(f.now).toISOString(), JSON.stringify({ questions: [{ header: '계속 지킬 방식을 정해 줘' }] }))
  const history = openT3DecisionHistory(f.env, f.spec, f.now)
  assert.deepEqual(history.scan(new Date(f.now - 120_000).toISOString()).map(row => row.id), ['owner'])
  history.close()
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const before = decide(store, f.now)
  const plan = async data => {
    assert.equal(data.text, correction)
    assert.equal(data.catalog.find(item => item.id === before.id).decided, before.summary)
    assert.ok(data.catalog.every(item => item.id === before.id || !item.decided))
    assert.equal(data.pages.find(page => page.id === before.id).source, false)
    return { ...patch, targetId: before.id, baseRev: before.rev, body: updatedBody(before.body) }
  }
  const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan })
  assert.equal(result.saved, 1)
  assert.equal(store.getPage(before.id).rev, before.rev + 1)
  assert.equal(store.getPage(before.id).authoredBy, 'ai')
  assert.deepEqual(store.pendingFor(before.id), [])
  assert.equal(store.correctionTimings().applied.count, 1)
  assert.ok(store.correctionTimings().applied.medianSeconds > 59)
  assert.equal(bytesContain(f.env.EGDESK_DATA_DIR, correction), false)
  await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: () => assert.fail('저장한 말은 다시 묻지 않는다') })
  assert.equal(store.getPage(before.id).rev, before.rev + 1)
})

test('말한 자리에서 적은 것과 나중에 한꺼번에 옮긴 것은 걸린 시간을 따로 센다', t => {
  const f = fixture()
  t.after(() => f.db.close())
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const kept = (requestId, quote, minutes) => store.recordCorrection({ area: 'canvas', kind: 'decision', title: '화면의 결정 ' + requestId, readWhen: '화면을 고칠 때',
    note: '정한 대로 만든다.', why: '사람이 정했다.', evidence: { kind: 'said', quote }, userMessage: quote,
    saidAt: new Date(f.now - minutes * 60_000).toISOString(), requestId, separate: true })
  kept('soon', '표의 첫 칸은 넓게 잡아 줘', 2)
  kept('late-a', '검색 창은 위에 붙여 줘', 60 * 24)
  kept('late-b', '빈 보드에는 안내를 두지 마', 60 * 48)
  const { count, soon, later } = store.correctionTimings().saved
  assert.deepEqual([count, soon.count, soon.medianSeconds, later.count, later.medianSeconds, later.maxSeconds], [3, 1, 120, 2, 36 * 3600, 48 * 3600])
})

test('앱의 안내와 함께 온 말은 안내를 떼고, 사람이 한 말만 정리 담당의 자료가 된다', t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('both', '<system-reminder>\n표는 항상 좁게 그려 주세요.\n</system-reminder>\n이 알림은 됐어.\n앞으로 표의 첫 칸은 넓게 잡아 줘')
  const history = openT3DecisionHistory(f.env, f.spec, f.now), since = new Date(f.now - 120_000).toISOString()
  t.after(() => history.close())
  assert.deepEqual(history.scan(since).map(row => row.text), ['이 알림은 됐어.\n앞으로 표의 첫 칸은 넓게 잡아 줘'])
  assert.deepEqual(history.tangled(since), [])
})

test('앱의 표가 섞여 사람의 말만 가려낼 수 없으면 묻지 않고, 그 대화의 AI가 풀어 남기도록 알릴 말로 한 번 적는다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  const mixed = '이 알림은 됐어.\n<system-reminder>\n표는 항상 좁게 그려 주세요.\n앞으로 표의 첫 칸은 넓게 잡아 줘' // 닫는 표가 없어 안내가 어디까지인지 모른다.
  f.add('mixed', mixed, { session: 'here' })
  f.add('plain', '이 알림이 뭐야\n</system-reminder>', { session: 'there' })
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const scan = () => updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: () => assert.fail('누구의 말인지 모르는 글은 정리 담당에게 보내지 않는다') })
  await scan()
  await scan()
  const left = store.feedback.takeUnkept('here')
  assert.deepEqual(left.map(item => [item.tangled, item.at]), [[true, new Date(f.now - 59_999).toISOString()]])
  assert.deepEqual(store.feedback.takeUnkept('there'), [])
  assert.equal(store.feedback.heard('표는 항상 좁게 그려 주세요.'), false, '사람에게서 들은 말로 치지 않는다')
  const said = { area: 'design', kind: 'decision', title: '표의 첫 칸', readWhen: '표를 그릴 때', note: '첫 칸의 폭을 여유 있게 둔다.', why: '그 대화의 AI가 풀었다.', evidence: { kind: 'said', quote: '첫 칸은 넓게' } }
  assert.throws(() => store.recordCorrection({ ...said, userMessage: mixed }), { code: 'NO_OWN_TEXT' })
  store.recordCorrection({ ...said, userMessage: '앞으로 표의 첫 칸은 넓게 잡아 줘' })
  assert.equal(store.feedback.summary().corrections.kept, 1, '사람이 쓴 부분만 남겨도 그 말이 남은 것이다')
  assert.equal(bytesContain(f.env.EGDESK_DATA_DIR, '첫 칸은 넓게 잡아'), false)
})

test('정리 담당이 읽고 적을 것이 없다고 본 말은 그 대화에 더 알리지 않는다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  store.feedback.recordTurn({ sessionId: 'session', result: null, cue: { again: false }, prompt: correction })
  await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: () => ({ action: 'skip' }) })
  assert.deepEqual(store.feedback.takeUnkept('session'), [])
  assert.equal(store.feedback.summary().corrections.none, 1)
})

test('원문이 바뀌면 새 글을 거절하고 까닭을 남긴다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const before = decide(store, f.now)
  const plan = () => {
    f.db.prepare("UPDATE orchestration_v2_projection_messages SET payload_json = json_set(payload_json, '$.text', '질문이 있습니다') WHERE message_id = 'owner'").run()
    return { ...patch, targetId: before.id, baseRev: before.rev, body: updatedBody(before.body) }
  }
  const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan })
  assert.equal(result.deferred, 1)
  assert.deepEqual(result.failures.map(item => item.code), ['EVIDENCE_REQUIRED'])
  assert.equal(store.getPage(before.id).rev, before.rev)
  assert.equal(bytesContain(f.env.EGDESK_DATA_DIR, correction), false)
})

test('정리 담당이 적은 까닭이 판의 이력에 남고, 쓸 수 없는 까닭은 그 칸만 비우고 고침은 한 번에 저장한다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const asked = []
  const say = (id, text, plan, at) => {
    f.add(id, text, { at })
    return updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => { if (data.refused) asked.push([id, data.refused.code]); return typeof plan === 'function' ? plan(data) : plan } })
  }
  const before = decide(store, f.now), why = '한꺼번에 펼치면 선택한 항목을 알아보기 어렵다.'
  await say('edit', correction + ' 전부 펼치면 고른 게 묻혀.', { ...patch, targetId: before.id, baseRev: before.rev, body: updatedBody(before.body), why })
  const history = () => store.editions(before.id).all.map(({ rev, about }) => [rev, about.why])
  assert.deepEqual(history(), [[1, undefined], [2, why]])

  // 인용이 한두 낱말이면 까닭에 같은 낱말이 들기 쉽다. 그 까닭으로 고침까지 물리면 사람이 정한 말이 위키에 남지 않는다.
  const open = store.recordCorrection({ targetId: before.id, baseRev: 2, area: 'ontology', kind: 'decision', title: before.title, readWhen: before.readWhen, note: '선의 굵기로 가까움을 나타낸다.', why: '구별이 안 됐다.',
    userMessage: '가까운 관계는 굵게 그려 줘.', evidence: { kind: 'said', quote: '굵게' }, saidAt: new Date(f.now - 30_000).toISOString() }, { staged: true })
  const now = store.getPage(before.id)
  await say('again', '다음부터 온톨로지에서 먼 관계는 흐리게 그려 줘.', { ...patch, targetId: now.id, baseRev: now.rev, quote: '흐리게', note: '먼 것은 옅은 색으로 둔다.', summary: '가까운 것은 선을 두껍게, 먼 것은 옅게 나타낸다.',
    body: now.body + '\n- 가까운 것은 선을 두껍게, 먼 것은 옅게 나타낸다.', why: '가까운 것만 굵게 그리니 먼 것이 묻혔다.' }, f.now - 10_000)
  assert.deepEqual([history().at(-1), store.pendingFor(before.id), store.getPage(open.id)], [[3, 'T3 대화에서 사람이 정한 말을 반영했다.'], [], null])

  const create = (title, quote, note, more) => ({ action: 'create', area: 'ontology', title, readWhen: `${title} 볼 때`, quote, note, ...more })
  const bodyOf = title => store.listPages().find(page => page.title === title && page.id.startsWith('note/')).body
  for (const [i, [title, quote, note, bad]] of [
    ['회의록 첫머리', '결론을 맨 위에', '정해진 것부터 쓴다.', '결론을 맨 위에 적어 달라고 했다.'],
    ['그림의 크기', '그림은 작게', '본문보다 튀지 않게 한다.', null],
    ['표의 너비', '표는 넓게', '칸이 좁아 줄이 바뀌지 않게 한다.', `${['who', 'example.com'].join('@')}의 부탁이다.`],
    ['글머리표', '점 대신 숫자로', '차례가 있는 것은 번호를 붙인다.', '차례를 세기 어려웠다. '.repeat(40)],
  ].entries()) {
    await say('bad-' + i, `앞으로 ${quote} 적어 줘. 매번 이렇게 하자.`, create(title, quote, note, { why: bad }))
    assert.match(bodyOf(title), /까닭: T3 대화에서 사람이 정한 말을 반영했다\.\n/, title)
  }
  assert.deepEqual(asked, [], '까닭 때문에 다시 묻지 않는다')

  // 문서의 요지에 단 정정과 새 결정은 본문에 까닭이 함께 적힌다.
  const document = store.listPages().find(page => page.sources.length && page.area !== 'team')
  await say('more', '앞으로 제목은 짧게 적어 줘. 그리고 이제부터 단추는 오른쪽에 놓아 줘.', data => (data.pages.some(page => page.id === document.id) ? { changes: [
    create('제목의 길이', '제목은 짧게', '한 줄에 들어오게 한다.', { why: '목록에서 뒤가 잘렸다.' }),
    { action: 'correct', targetId: document.id, baseRev: document.rev, quote: '단추는 오른쪽에', note: '누르는 것은 끝에 모은다.', why: '문서에는 왼쪽이라고 적혀 있다.' },
  ] } : { action: 'read', targetIds: [document.id] }))
  assert.match(bodyOf('제목의 길이'), /까닭: 목록에서 뒤가 잘렸다\.\n/)
  assert.match(store.pendingFor(document.id)[0].body, /까닭: 문서에는 왼쪽이라고 적혀 있다\.\n/)
})

test('앞서 정한 것을 거두기만 한 말이면 그 쪽을 닫고, 문서에서 온 쪽은 닫지 않고 바로잡게 한다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  const said = '아까 정한 이웃 펼치기는 취소할게.'
  f.add('owner', said)
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const page = decide(store, f.now), document = store.listPages().find(item => item.sources.length), refused = []
  const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
    if (data.refused) refused.push(data.refused.code)
    return { action: 'withdraw', targetId: data.refused ? page.id : document.id, quote: '펼치기는 취소할게', note: '관계를 모두 나타내지 않아도 된다.', why: '사람이 앞의 결정을 거두었다.' }
  } })
  assert.equal(result.saved, 1)
  assert.deepEqual([...new Set(refused)], ['INVALID_EDITOR_REPLY'])
  assert.equal(store.getPage(page.id), null)
  assert.deepEqual(store.withdrawnDecisions([page.id]), [{ id: page.id, title: page.title }])
  assert.deepEqual([store.getPage(document.id).rev, store.pendingFor(document.id)], [document.rev, []])
  assert.equal(store.feedback.hasKept(said), true)
  await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: () => assert.fail('거둔 말은 다시 묻지 않는다') })
})

test('적히기를 기다리던 말을 사람이 되감으면 묻지도 쓰지도 않는다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const waiting = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: null })
  assert.deepEqual([waiting.queued, waiting.ignored], [1, undefined])
  f.db.exec("UPDATE orchestration_v2_projection_runs SET status = 'rolled_back'")
  const gone = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: () => assert.fail('되감은 말은 묻지 않는다') })
  assert.deepEqual([gone.queued, gone.ignored], [undefined, 1])
})

test('본문 쓰기가 끊겨도 열려 있는 정정의 근거로 이어서 한 판만 올린다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  let now = f.now
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const before = decide(store, f.now)
  const answer = { ...patch, targetId: before.id, baseRev: before.rev, body: updatedBody(before.body) }
  const blocked = t.mock.method(store, 'applyCorrections', () => {
    throw Object.assign(new Error('본문 쓰기 지연'), { code: 'CONFLICT' })
  })
  const first = await updateWikiFromT3(store, f.env, f.spec, { now, force: true, plan: () => answer })
  assert.equal(first.deferred, 1)
  const [staged] = store.pendingFor(before.id)
  assert.ok(staged)
  assert.equal(store.getPage(before.id).rev, before.rev)
  blocked.mock.restore()

  now += 120_000
  const second = await updateWikiFromT3(store, f.env, f.spec, { now, force: true, plan: data => {
    assert.equal(data.staged, staged.id)
    assert.equal(data.originalQuote, answer.quote)
    return { ...answer, quote: '온톨로지에서는' }
  } })
  assert.equal(second.saved, 1)
  assert.equal(store.getPage(before.id).rev, before.rev + 1)
  assert.deepEqual(store.pendingFor(before.id), [])
  assert.equal(store.feedback.hasKept(correction), true)
})

test('저장소 문서의 요지는 그대로 두고 정정을 함께 보인다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const before = store.getPage('concept/ontology')
  const { action, title, summary, ...fields } = { ...patch, targetId: before.id, baseRev: before.rev }
  // 새 본문까지 써 온 답이어도 요지와 본문은 바뀌지 않는다.
  for (const answer of [{ action: 'correct', ...fields }, { action, title, summary, ...fields, quote: '위쪽 구성부터 보여 줘', body: '- 모두 지웠다.' }]) {
    f.add('owner-' + answer.action, answer.action === 'edit' ? correction.replace('안쪽 관계', '위쪽 구성') : correction)
    await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
      assert.equal(data.pages.find(page => page.id === before.id)?.source ?? true, true)
      return data.pages.some(page => page.id === before.id) ? answer : { action: 'read', targetId: before.id }
    } })
  }
  const after = store.getPage(before.id)
  assert.deepEqual([after.rev, after.summary, after.body], [before.rev, before.summary, before.body])
  const pending = store.pendingFor(before.id)
  assert.ok(pending.length >= 2)
  assert.ok(pending.every(page => page.summary === patch.note && page.decidedBy === 'user'))
  const again = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: () => assert.fail('달아 둔 정정은 다시 묻지 않는다') })
  assert.equal(again.deferred, undefined)
  assert.equal(store.pendingFor(before.id).length, pending.length)
})

test('바로 앞의 AI 답은 무엇을 두고 한 말인지 읽는 자료로만 준다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  const said = '앞으로 그건 이웃까지 다 펼쳐서 보여 줘.'
  f.add('answer', '온톨로지 지도는 고른 항목의 직속 구성만 펼칩니다.', { thread: 'talk', role: 'assistant' })
  f.add('owner', said, { thread: 'talk' })
  f.add('hidden', '열쇠는 sk-' + 'a1B2'.repeat(12) + ' 입니다.', { thread: 'secret', role: 'assistant' })
  f.add('other', said.replace('앞으로', '이제부터'), { thread: 'secret' })
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const seen = {}
  await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
    seen[data.text] = data.previousAnswer
    return { action: 'create', area: 'ontology', title: '온톨로지를 펼치는 차례', readWhen: '관계를 펼쳐 보일 때',
      // AI의 답에만 있는 구절은 사람이 한 말로 인정하지 않는다.
      quote: '직속 구성만', note: '이웃을 빠짐없이 나타낸다.' }
  } })
  assert.deepEqual(seen, { [said]: '온톨로지 지도는 고른 항목의 직속 구성만 펼칩니다.', [said.replace('앞으로', '이제부터')]: undefined })
  assert.equal(store.listPages().filter(page => page.id.startsWith('note/')).length, 0)
})

test('목차에서만 본 쪽을 고치겠다고 하면 본문을 읽힌 뒤 다시 묻는다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', '앞으로 보라색은 쓰지 마.')
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const page = decide(store, f.now, { area: 'design', title: '강조색', readWhen: '색을 고를 때', note: '강조는 초록 하나로 한다.',
    userMessage: '강조색은 초록으로 하나만 써.', evidence: { kind: 'said', quote: '초록으로 하나만 써' } })
  const read = []
  await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
    const seen = data.pages.find(item => item.id === page.id)
    read.push(Boolean(seen))
    return { action: 'edit', targetId: page.id, baseRev: page.rev, title: page.title, quote: '보라색은 쓰지 마', note: '강조에 자주 계열을 넣지 않는다.',
      summary: '강조는 초록 하나이고 자주 계열은 뺀다.', body: page.body + '\n- 자주 계열은 뺀다.' }
  } })
  assert.deepEqual(read, [false, true])
  assert.equal(store.getPage(page.id).rev, 2)
})

test('정리 담당은 모든 쪽의 목차와 그 말을 할 때 붙어 있던 쪽의 본문을 받고, 더 읽을 쪽을 한 번에 여럿 청한다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  const clock = { at: f.now - 300_000 }
  const store = openDevWikiStore({ env: f.env, now: () => clock.at })
  t.after(() => store.close())
  const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
  const name = i => `ref/shelf-${String(i).padStart(3, '0')}`
  indexRepo(store, f.root, { catalog: { version: 1, pages: Array.from({ length: 260 }, (_, i) => (
    { ...template, id: name(i), title: `서가 ${i}칸`, summary: `서가 ${i}칸의 요지`, body: `서가 ${i}칸의 본문`, aliases: [], links: [], sources: [] })) } })
  const attached = store.getPage(name(251)), page = decide(store, clock.at)
  store.deliver({ sessionId: 'session', items: [attached, page].map(item => ({ key: item.id, rev: item.rev, page: item })) })
  store.deliver({ sessionId: 'elsewhere', items: [{ key: name(7), rev: 1, page: store.getPage(name(7)) }] })
  clock.at = f.now
  f.add('owner', '아니, 앞으로 보라색은 쓰지 마.')
  const asked = []
  const run = plan => updateWikiFromT3(store, f.env, f.spec, { now: clock.at, force: true, plan: data => {
    asked.push(data)
    return plan(data)
  } })
  const result = await run(data => {
    const { pages, catalog, missing } = data
    if (!missing) {
      assert.equal(catalog.length, store.listPages().length)
      assert.deepEqual(new Map(pages.map(item => [item.id, [item.attached, item.body]])), new Map([attached, page].map(item => [item.id, [true, item.body]])))
      return { action: 'read', targetIds: [name(3), name(259), 'ref/nowhere'] }
    }
    assert.deepEqual(pages.slice(2).map(item => [item.id, item.attached]), [[name(3), undefined], [name(259), undefined]])
    return { ...patch, targetId: page.id, baseRev: page.rev, quote: '보라색은 쓰지 마', note: '강조에 자주 계열을 넣지 않는다.', body: page.body + '\n- 자주 계열은 뺀다.' }
  })
  assert.deepEqual([result.saved, asked.map(item => item.missing)], [1, [undefined, ['ref/nowhere']]])

  // 네 번까지 더 읽고, 읽을 수 없다고 알린 쪽을 또 청하면 다시 묻지 않는다.
  for (const [said, plan, expected] of [
    ['앞으로 회색은 쓰지 마.', () => ({ action: 'read', targetIds: [name(asked.length)] }), 5],
    ['앞으로 갈색은 쓰지 마.', () => ({ action: 'read', targetIds: ['ref/nowhere'] }), 2],
  ]) {
    clock.at += 60_000
    f.add(said, said, { at: clock.at - 1000 })
    const { failures } = await run(plan)
    assert.equal(asked.filter(item => item.text === said).length, expected)
    assert.deepEqual(failures.map(item => item.code), ['NEEDS_REVIEW'])
  }
})

test('적으려던 답이 거절된 뒤의 빈 답으로 끝내지 않고, 다음 차례의 첫 물음에 까닭을 이어 준다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  let at = f.now
  const store = openDevWikiStore({ env: f.env, now: () => at })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const page = decide(store, f.now)
  const edit = { ...patch, targetId: page.id, baseRev: page.rev, body: updatedBody(page.body) }
  const asked = []
  const run = plan => updateWikiFromT3(store, f.env, f.spec, { now: at, force: true, plan: data => { asked.push(data.refused); return plan(data) } })
  const first = await run(data => data.refused ? { action: 'skip' } : { ...edit, quote: '사람이 하지 않은 말' })
  assert.deepEqual([first.ignored, first.deferred, first.failures.map(item => item.code)], [undefined, 1, ['QUOTE_NOT_IN_OWN']])
  at += 5 * 60_000
  const next = await run(() => edit)
  assert.equal(next.saved, 1)
  assert.deepEqual(asked.map(refused => refused?.code), [undefined, 'QUOTE_NOT_IN_OWN', 'QUOTE_NOT_IN_OWN'])
  assert.equal(asked[2].reason, asked[1].reason)
  assert.equal(store.getPage(page.id).rev, page.rev + 1)
})

test('읽을 수 없던 답 뒤의 빈 답은 적으려던 것이 없었으므로 그대로 끝낸다', async t => {
  for (const [name, broken] of [
    ['JSON이 아닌 답', () => { throw Object.assign(new Error('정리 담당의 답을 읽지 못했어요'), { code: 'UNREADABLE_EDITOR_REPLY' }) }],
    ['군더더기가 붙은 빈 답', () => ({ action: 'skip', why: '질문이에요' })],
  ]) {
    await t.test(name, async t => {
      const f = fixture()
      t.after(() => f.db.close())
      f.add('owner', correction)
      const store = openDevWikiStore({ env: f.env, now: () => f.now })
      t.after(() => store.close())
      indexRepo(store, f.root)
      const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => data.refused ? { action: 'skip' } : broken() })
      assert.deepEqual([result.ignored, result.deferred], [1, undefined])
    })
  }
})

test('말 하나에 든 여러 결정을 저마다 적고, 하나가 거절되거나 끊기면 남은 것만 이어 적는다', async t => {
  const said = '다음부터 온톨로지에서는 안쪽 관계부터 보여 줘. 회의록은 앞으로 결론을 맨 위에 적어 줘.'
  const minutes = { action: 'create', area: 'ontology', title: '회의록 첫머리에 두는 것', readWhen: '회의록을 쓸 때', quote: '결론을 맨 위에 적어 줘', note: '회의에서 정해진 것부터 적는다.' }
  const setup = async t => {
    const f = fixture()
    t.after(() => f.db.close())
    f.add('owner', said)
    const clock = { at: f.now - 61_000 }
    const store = openDevWikiStore({ env: f.env, now: () => clock.at })
    t.after(() => store.close())
    indexRepo(store, f.root)
    const page = decide(store, f.now)
    // 이 대화에 이미 붙은 결정이다. 본문을 따로 청하는 횟수는 검색 순위에
    // 따라 달라지므로, 여기서는 저장이 거절된 뒤의 재시도만 센다.
    store.deliver({ sessionId: 'session', items: [{ key: page.id, rev: page.rev, page }] })
    clock.at = f.now
    const asked = []
    return { store, page, asked, clock, edit: { ...patch, targetId: page.id, baseRev: page.rev, body: updatedBody(page.body) },
      run: plan => updateWikiFromT3(store, f.env, f.spec, { now: clock.at, force: true, plan: data => { asked.push(data); return plan(data) } }),
      notes: () => store.listPages().filter(item => item.id.startsWith('note/') && item.id !== page.id) }
  }
  await t.test('모두 적은 뒤에는 다시 묻지 않고, 늘 지킬 것은 규칙으로 적는다', async t => {
    const f = await setup(t)
    const result = await f.run(() => ({ changes: [f.edit, { ...minutes, always: true }] }))
    assert.equal(result.saved, 1)
    assert.equal(f.store.getPage(f.page.id).rev, f.page.rev + 1)
    assert.deepEqual(f.notes().map(page => [page.title, page.kind]), [[minutes.title, 'rule']])
    assert.equal(f.store.feedback.hasKept(said), true)
    await f.run(() => assert.fail('다 적은 말은 다시 묻지 않는다'))
  })
  await t.test('거절된 것만 다시 묻는다', async t => {
    const f = await setup(t)
    const result = await f.run(data => data.refused ? f.edit : { changes: [minutes, { ...f.edit, quote: '사람이 하지 않은 말' }] })
    assert.equal(result.saved, 1)
    assert.equal(f.asked[0].pages.find(item => item.id === f.page.id)?.attached, true)
    assert.deepEqual(f.asked.map(data => data.refused?.code), [undefined, 'QUOTE_NOT_IN_OWN'])
    assert.deepEqual([f.asked[0].written, f.asked[1].written], [undefined, f.notes().map(page => page.id)])
    assert.equal(f.store.getPage(f.page.id).rev, f.page.rev + 1)
  })
  await t.test('일부만 적고 끊긴 말은 다음 차례에 남은 것을 적는다', async t => {
    const f = await setup(t)
    const first = await f.run(data => data.refused ? { action: 'skip' } : { changes: [minutes, { ...f.edit, quote: '사람이 하지 않은 말' }] })
    assert.deepEqual([first.saved, first.deferred], [undefined, 1])
    f.clock.at += 5 * 60_000
    const next = await f.run(() => f.edit)
    assert.equal(next.saved, 1)
    assert.deepEqual(f.asked.at(-1).written, f.notes().map(page => page.id))
    assert.equal(f.notes().length, 1)
    assert.equal(f.store.getPage(f.page.id).rev, f.page.rev + 1)
  })
  await t.test('남은 것이 없으면 적은 말로 끝낸다', async t => {
    const f = await setup(t)
    await f.run(data => data.refused ? { action: 'defer' } : { changes: [minutes, { ...f.edit, quote: '사람이 하지 않은 말' }] })
    f.clock.at += 5 * 60_000
    const next = await f.run(() => ({ action: 'skip' }))
    assert.deepEqual([next.saved, next.ignored], [1, undefined])
  })
  await t.test('한 말에서 나눠 적은 닮은 결정은 서로를 막지 않는다', async t => {
    const f = await setup(t)
    const result = await f.run(() => ({ changes: [minutes, { ...minutes, note: '정해지지 않은 것은 맨 끝에 모은다.', quote: '회의록은 앞으로 결론을' }] }))
    assert.deepEqual([result.saved, f.notes().length, f.asked.length], [1, 2, 1])
  })
  await t.test('정정만 달리고 본문에 옮기지 못한 쪽은 적은 것으로 치지 않는다', async t => {
    const f = await setup(t)
    const result = await f.run(data => ({ changes: [data.refused ? f.edit : { ...f.edit, body: f.page.body + '\n- 나머지는 위와 같음' }, minutes] }))
    assert.deepEqual(f.asked.map(data => data.refused?.code), [undefined, 'UNEXPLAINED_OMISSION'])
    assert.equal(f.asked[1].written, undefined)
    assert.equal(result.saved, 1)
    assert.deepEqual([f.store.getPage(f.page.id).rev, f.store.pendingFor(f.page.id).length, f.notes().length], [f.page.rev + 1, 0, 1])
  })
  await t.test('한 쪽을 두 번 고치는 답은 하나로 합쳐 달라고 한다', async t => {
    const f = await setup(t)
    await f.run(data => data.refused ? f.edit : { changes: [f.edit, { ...f.edit, quote: '결론을 맨 위에 적어 줘' }] })
    assert.deepEqual(f.asked.map(data => data.refused?.code), [undefined, 'INVALID_EDITOR_REPLY'])
    assert.equal(f.store.getPage(f.page.id).rev, f.page.rev + 1)
  })
})

test('비슷한 결정이 있다고 거절되면 그 쪽을 읽혀 다시 묻는다', async t => {
  const said = '앞으로 온톨로지는 이웃을 전부 펼쳐서 보여 줘.'
  const fresh = { action: 'create', area: 'ontology', title: '온톨로지를 펼치는 차례', readWhen: '온톨로지의 관계를 펼쳐 보일 때', quote: '전부 펼쳐서 보여 줘', note: '이웃을 빠짐없이 나타낸다.' }
  for (const [name, second, expected] of [
    ['같은 뜻이면 확인만 한다', page => ({ action: 'same', targetId: page.id, quote: fresh.quote, note: fresh.note }), { rev: 1, notes: 1 }],
    ['달라졌으면 그 쪽을 고친다', page => ({ ...patch, targetId: page.id, baseRev: page.rev, quote: fresh.quote, body: updatedBody(page.body) }), { rev: 2, notes: 1 }],
    ['다른 이야기면 따로 남긴다', () => ({ ...fresh, separate: true }), { rev: 1, notes: 2 }],
  ]) {
    await t.test(name, async t => {
      const f = fixture()
      t.after(() => f.db.close())
      f.add('owner', said)
      const store = openDevWikiStore({ env: f.env, now: () => f.now })
      t.after(() => store.close())
      indexRepo(store, f.root)
      const known = decide(store, f.now)
      const asked = []
      const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
        asked.push(data.refused?.code)
        if (!data.refused) return fresh
        const page = data.pages.find(item => item.id === known.id)
        assert.ok(data.refused.pages.includes(known.id))
        assert.equal(page.body, known.body)
        return second(page)
      } })
      assert.deepEqual(asked, [undefined, 'SIMILAR_EXISTS'])
      assert.equal(result.saved, 1)
      assert.equal(store.getPage(known.id).rev, expected.rev)
      assert.equal(store.listPages().filter(page => page.id.startsWith('note/')).length, expected.notes)
      assert.equal(store.feedback.hasKept(said), true)
      await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: () => assert.fail('남긴 말은 다시 묻지 않는다') })
    })
  }
})

test('새 커밋을 오래 읽는 사이에 사람이 한 말은 다음 차례를 기다리지 않고 바로 이어 듣는다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  let now = f.now
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const run = plan => updateWikiFromT3(store, f.env, f.spec, { now, force: true, plan })
  await run(() => assert.fail('처음에는 지금 자리만 적는다'))
  for (const [name, seconds, heard] of [['금방 끝난 검토', 5, 0], ['오래 걸린 검토', 40, 1]]) {
    await t.test(name, async t => {
      now += 61 * 60_000
      fs.writeFileSync(path.join(f.root, `export-${seconds}.mjs`), `export const exportPlace${seconds} = 'downloads'\n`)
      git(f.root, f.env, 'add', '-A')
      git(f.root, f.env, 'commit', '-qm', '내보내는 자리를 정한다')
      const real = performance.now.bind(performance)
      let ahead = 0
      t.mock.method(performance, 'now', () => real() + ahead)
      const asked = []
      const result = await run(data => {
        asked.push(data.commits ? '커밋' : '말')
        if (!data.commits) return { action: 'create', area: 'ontology', title: '관계를 보이는 차례 ' + seconds, readWhen: '관계를 보일 때', quote: patch.quote, note: '직속 구성만 먼저 나타낸다.' }
        ahead = seconds * 1000
        now += seconds * 1000
        f.add('during-' + seconds, correction, { at: now - 1000 })
        return { changes: [] }
      })
      assert.deepEqual(asked, heard ? ['커밋', '말'] : ['커밋'])
      assert.equal(result.saved ?? 0, heard)
      if (!heard) f.db.exec('DELETE FROM orchestration_v2_projection_messages')
    })
  }
})

test('T3 Code가 기록의 모양을 바꿔 말을 읽지 못하고 밀린 말이 남아 있어도 새 커밋은 이어서 본다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  let now = f.now
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const asked = []
  const run = () => updateWikiFromT3(store, f.env, f.spec, { now, force: true, plan: data => { asked.push(data.commits ? '커밋' : '말'); return data.commits ? { changes: [] } : { action: 'defer' } } })
  f.add('owner', correction)
  await run()
  await run() // 미룬 말이 쉬는 사이에 지금 커밋의 자리를 적는다.
  f.db.exec('ALTER TABLE orchestration_v2_projection_runs RENAME COLUMN status TO state')
  fs.writeFileSync(path.join(f.root, 'export.mjs'), "export const exportPlace = 'downloads'\n")
  git(f.root, f.env, 'add', '-A')
  git(f.root, f.env, 'commit', '-qm', '내보내는 자리를 정한다')
  now += 61 * 60_000
  await run()
  assert.deepEqual(asked, ['말', '커밋'])
})

test('작업자가 그 자리에서 이미 남긴 말은 다시 적지 않고, 전에 한 같은 말은 새로 읽는다', async t => {
  for (const [name, saidAt, asked] of [['그때 남긴 말', 30_000, 0], ['두 시간 전에 한 같은 말', -7_200_000, 1]]) {
    await t.test(name, async t => {
      const f = fixture()
      t.after(() => f.db.close())
      f.add('owner', correction)
      const store = openDevWikiStore({ env: f.env, now: () => f.now })
      t.after(() => store.close())
      indexRepo(store, f.root)
      decide(store, f.now, { userMessage: correction, evidence: { kind: 'said', quote: patch.quote }, saidAt: new Date(f.now - 60_000 + saidAt).toISOString() })
      // 들은 말의 표시는 며칠 뒤에 지워진다. 쪽에 남은 근거로 알아본다.
      const index = new DatabaseSync(path.join(f.env.EGDESK_DATA_DIR, 'agent-wiki', '.egdesk-dev-wiki.t3-index.sqlite'))
      index.exec('DELETE FROM turn_feedback')
      index.close()
      let count = 0
      const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: () => { count += 1; return { action: 'skip' } } })
      assert.equal(count, asked)
      assert.equal(result[asked ? 'ignored' : 'saved'], 1)
      assert.equal(store.listPages().filter(page => page.id.startsWith('note/')).length, 1)
    })
  }
})

test('이미 남긴 쪽의 짧은 구절이나 나중 말의 구절과 겹치는 다른 말은 저장된 것으로 넘기지 않는다', async t => {
  for (const [name, first, second, quote] of [
    ['두 낱말 인용', '앞으로 답변에 이모지는 쓰지 마', '앞으로 강조색에 보라색은 쓰지 마', '쓰지 마'],
    ['나중 말에서 온 긴 인용', '앞으로 답은 세 줄로 짧게 적어 줘', '앞으로 보고서도 세 줄로 짧게 적어 줘', '세 줄로 짧게 적어 줘'],
  ]) {
    await t.test(name, async t => {
      const f = fixture()
      t.after(() => f.db.close())
      f.add('first', first, { at: f.now - 3 * 3_600_000 })
      f.add('second', second, { at: f.now - 60_000 })
      const store = openDevWikiStore({ env: f.env, now: () => f.now })
      t.after(() => store.close())
      indexRepo(store, f.root)
      decide(store, f.now, { area: 'design', title: '뒤에 정한 것', note: '자주 계열과 긴 설명은 넣지 않는다.', userMessage: second, evidence: { kind: 'said', quote }, saidAt: new Date(f.now - 30_000).toISOString() })
      const asked = []
      await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => { asked.push(data.text); return { action: 'skip' } } })
      assert.deepEqual(asked, [first], '작업자가 그 자리에서 남긴 뒤의 말만 이미 다룬 것이다')
    })
  }
})

test('더 나중에 한 말이 있는 쪽은 옛말로 고치지 않고, 그 쪽을 읽혀 다시 묻는다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const page = decide(store, f.now, { saidAt: new Date(f.now).toISOString() })
  const asked = []
  const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
    asked.push(data.refused?.code)
    if (data.refused) return { action: 'skip' }
    return data.pages.some(item => item.id === page.id)
      ? { ...patch, targetId: page.id, baseRev: page.rev, body: updatedBody(page.body) } : { action: 'read', targetId: page.id }
  } })
  assert.equal(asked.at(-1), 'CONFLICT')
  assert.equal(result.ignored, 1)
  assert.equal(store.getPage(page.id).rev, 1)
  assert.equal(store.pendingFor(page.id).length, 0)
})

test('엔진을 바꾼 차례에 한 말도 읽고, 나중에 한 말이 앞서 정한 쪽을 고친다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  const [older, newer] = ['교정은 편집부로 하고, 인쇄는 제작팀으로 하자.', '이 팀이 순서를 맡고 교정은 외주로 해 줘']
  f.add('older', older, { thread: 'talk' })
  f.add('newer', newer, { thread: 'talk', driver: 'claudeAgent', run: { contextHandoffId: 'from-codex-to-claude' } })
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const page = decide(store, f.now, { title: '교정과 인쇄를 맡는 곳', readWhen: '교정이나 인쇄를 맡길 때', note: '교정은 안에서 본다.',
    userMessage: '교정은 안에서 보는 걸로 하자', evidence: { kind: 'said', quote: '안에서 보는 걸로' } })
  const seen = []
  const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
    const now = data.pages.find(item => item.id === page.id)
    if (!now) return { action: 'read', targetId: page.id }
    seen.push([data.text, now.saidAt < data.saidAt])
    return now.saidAt < data.saidAt ? { action: 'edit', targetId: page.id, baseRev: now.rev, title: '교정은 바깥, 인쇄는 제작팀', quote: '교정은 외주로 해 줘', note: '교정을 바깥에 맡긴다.',
      summary: '교정을 바깥에 맡긴다.', body: '교정을 바깥에 맡긴다. 순서는 이 팀이 정한다.' } : { action: 'skip' }
  } })
  assert.deepEqual(seen, [[newer, true], [older, false]])
  assert.deepEqual([result.saved, result.ignored], [1, 1])
  const { rev, title, summary } = store.getPage(page.id)
  assert.deepEqual({ rev, title, summary }, { rev: 2, title: '교정은 바깥, 인쇄는 제작팀', summary: '교정을 바깥에 맡긴다.' })
})

test('아직 위키에 못 적은 나중 말도 함께 보여, 옛말을 지금 정한 것처럼 적지 않는다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  const [older, newer] = ['교정은 편집부로 하고, 인쇄는 제작팀으로 하자.', '이 팀이 순서를 맡고 교정은 외주로 해 줘']
  f.add('older', older, { thread: 'talk' })
  f.add('newer', newer, { thread: 'other' })
  f.add('question', '편집부는 몇 명이야?', { thread: 'talk' })
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const seen = []
  const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
    seen.push([data.text, data.later.map(item => item.text)])
    return { action: data.later.length ? 'skip' : 'defer' }
  } })
  assert.deepEqual(seen, [[newer, []], [older, [newer]]])
  assert.deepEqual([result.deferred, result.ignored, result.saved], [1, 1, undefined])
  assert.equal(store.listPages().some(page => page.decidedBy === 'user'), false)
})

test('같은 대화에서 바로 앞에 한 말도 함께 보여, 이어서 바로잡은 말의 뜻을 읽는다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  const [first, fix, other] = ['앞으로 하위 작업자는 빠른 모델로 해 줘.', '그 모델의 추론 강도도 앞으로 높여야 해.', '앞으로 알림은 한 줄로 해 줘.']
  f.add('first', first, { thread: 'main' })
  f.add('fix', fix, { thread: 'main' })
  f.add('other', other)
  const store = openDevWikiStore({ env: f.env, now: () => f.now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const seen = {}
  const plan = data => {
    seen[data.text] = data.earlier.map(item => item.text)
    return { action: 'skip' }
  }
  for (let turn = 0; turn < 2; turn += 1) await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan })
  assert.deepEqual(seen, { [other]: [], [fix]: [first], [first]: [] })
})

const editor = (f, ...args) => {
  const result = spawnSync(WRAPPER, ['editor', ...args], { cwd: f.root, env: f.env, encoding: 'utf8' })
  return result.status === 0 ? JSON.parse(result.stdout) : result.stderr
}

test('정리 담당은 구독으로 로그인된 Claude Code일 때만 켜지고, 끄면 바로 꺼진다', t => {
  const f = fixture()
  t.after(() => f.db.close())
  const program = (name, auth) => {
    const file = path.join(f.dir, name)
    fs.writeFileSync(file, `#!/bin/sh\nprintf '%s' '${JSON.stringify(auth)}'\n`, { mode: 0o700 })
    return file
  }
  const signedIn = program('signed-in', { loggedIn: true, authMethod: 'claude.ai' })
  assert.deepEqual(editor(f, 'status'), { editor: 'off', program: null })
  for (const auth of [{ loggedIn: true, authMethod: 'api_key' }, { loggedIn: false }]) assert.match(editor(f, 'on', program('other', auth)), /구독으로 로그인된/)
  assert.match(editor(f, 'on', 'signed-in'), /구독으로 로그인된/)
  assert.deepEqual(editor(f, 'on', signedIn), { editor: 'on', program: signedIn })
  assert.deepEqual(editor(f, 'status'), { editor: 'on', program: signedIn })
  assert.deepEqual(editor(f, 'off'), { editor: 'off', program: null })
})

test('로그인이 풀려 미룬 말은 다시 로그인하면 쉬는 시간을 기다리지 않고 바로 옮긴다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  f.add('owner', correction)
  let at = f.now
  const store = openDevWikiStore({ env: f.env, now: () => at })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const file = path.join(f.dir, 'claude')
  const program = (loggedIn, answer) => fs.writeFileSync(file, `#!/bin/sh\nif [ "$1" = auth ]; then printf '%s' '${JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none' })}'; exit ${loggedIn ? 0 : 1}; fi\ncat >/dev/null\nprintf '%s' '${JSON.stringify({ result: answer })}'\n`, { mode: 0o700 })
  program(false)
  store.editorProgram(file)
  for (let turn = 0; turn < 4; turn += 1) {
    await updateWikiFromT3(store, f.env, f.spec, { now: at, force: true })
    at += 2 * 60 * 60_000
  }
  assert.equal(nowFacts(store, f.env).length, 1)
  at -= 119 * 60_000 // 마지막으로 실패하고 1분 뒤에 다시 로그인했다.
  program(true, '{"action":"skip"}')
  await updateWikiFromT3(store, f.env, f.spec, { now: at, force: true })
  const { deferred, failures } = store.editorQueue.summary(editorScope(f.spec))
  assert.deepEqual([deferred, failures, nowFacts(store, f.env)], [undefined, [], []])
})

test('세 제공자의 실제 훅과 MCP 표준 입출력에서 T3 정정을 이어 받는다', async t => {
  for (const driver of ['codex', 'claudeAgent', 'antigravity']) {
    await t.test(driver, async t => {
      const f = fixture()
      t.after(() => f.db.close())
      f.add('owner', correction, { driver })
      const store = openDevWikiStore({ env: f.env })
      indexRepo(store, f.root)
      const target = decide(store, f.now)
      store.close()
      const answer = JSON.stringify({ result: JSON.stringify({ ...patch, targetId: target.id, baseRev: target.rev, body: updatedBody(target.body) }) })
      const fake = path.join(f.dir, 'editor')
      fs.writeFileSync(fake, `#!/bin/sh\nif [ "$1" = auth ]; then printf '%s' '{"loggedIn":true,"authMethod":"claude.ai"}'; exit; fi\ncat >/dev/null\ncat <<'REPLY'\n${answer}\nREPLY\n`, { mode: 0o700 })
      const env = { ...f.env, ...(driver === 'claudeAgent' ? { CLAUDE_PROJECT_DIR: f.root } : {}) }
      const agy = driver === 'antigravity'
      // Claude Code는 훅 명령에 적은 경로로, 나머지는 위키에 켜 둔 설정으로 부른다.
      if (driver === 'claudeAgent') env.EGDESK_DEV_WIKI_CLAUDE_EDITOR = fake
      else assert.equal(editor(f, 'on', fake).editor, 'on')
      const run = agy ? (event, input) => {
        const result = spawnSync(WRAPPER, ['hook-agy', event], { cwd: f.root, env,
          input: JSON.stringify({ ...input, hookEventName: event }), encoding: 'utf8' })
        assert.equal(result.status, 0, result.stderr)
        return result.stdout
      } : hookRunner(env, f.root)
      const direct = agy
        ? { conversationId: 'session', cwd: f.root, workspacePaths: [f.root] }
        : { session_id: 'session', cwd: f.root }
      const submit = agy ? 'PreInvocation' : 'UserPromptSubmit'
      const ask = agy ? { invocationNum: 0, lastUserInput: correction } : { prompt: correction }
      await run(submit, { ...direct, ...ask })
      await run('Stop', direct)
      const client = mcpClient(t, { env, cwd: f.root })
      let got
      for (let attempt = 0; attempt < 20; attempt += 1) {
        got = await client.call('wiki_get', { ids: [target.id] })
        if (got.text.includes('직속 구성만 먼저')) break
        await pause(100)
      }
      assert.match(got.text, /직속 구성만 먼저/)
      assert.equal(bytesContain(f.env.EGDESK_DATA_DIR, correction), false)
    })
  }
})

test('위키가 시각으로 읽지 못하는 기한은 정리 담당에게 되묻고, 답이 없으면 계속 지킬 결정으로 적지 않는다', async t => {
  const until = new Date(Date.now() + 14 * 86_400_000).toISOString()
  for (const answer of [until, 'none', undefined]) {
    const f = fixture()
    t.after(() => f.db.close())
    const store = openDevWikiStore({ env: f.env })
    t.after(() => store.close())
    indexRepo(store, f.root)
    f.add('two-weeks', '앞으로 2주 동안은 온톨로지에서 안쪽 관계부터 보여 줘.')
    const asked = []
    const result = await updateWikiFromT3(store, f.env, f.spec, { now: f.now, force: true, plan: data => {
      asked.push(data.refused)
      return { action: 'create', area: 'ontology', title: '지도의 펼침 범위', readWhen: '온톨로지의 계층을 펼칠 때', quote: '안쪽 관계부터 보여 줘', note: '직속 노드를 먼저 보여 준다.',
        ...(data.refused && answer && { until: answer }) }
    } })
    assert.deepEqual(asked.map(refused => refused?.code), [undefined, 'UNTIL_REQUIRED'])
    assert.match(asked[1].reason, /2주 동안/)
    const page = store.listPages().find(item => item.title === '지도의 펼침 범위')
    assert.deepEqual([result.saved, result.deferred, page && (page.until?.at ?? null)],
      answer ? [1, undefined, answer === 'none' ? null : until] : [undefined, 1, undefined], answer)
  }
})

test('사람이 말한 이번 주까지만 쪽을 붙이고 새 기한을 직접 말하면 다시 적용한다', async t => {
  const f = fixture()
  t.after(() => f.db.close())
  let now = f.now
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  indexRepo(store, f.root)
  const first = '이번 주까지는 온톨로지에서 안쪽 관계부터 보여 줘.'
  f.add('temporary-choice', first)
  const created = { action: 'create', area: 'ontology', title: '지도의 펼침 범위',
    readWhen: '온톨로지의 계층을 펼칠 때', quote: '안쪽 관계부터 보여 줘', note: '직속 노드를 먼저 보여 준다.' }
  const result = await updateWikiFromT3(store, f.env, f.spec, { now, force: true, plan: data => {
    assert.equal(data.until.kind, 'date')
    return created
  } })
  assert.equal(result.saved, 1)
  const page = store.listPages().find(item => item.title === created.title)
  assert.equal(page.until.kind, 'date')
  now = Date.parse(page.until.at) + 1
  assert.equal(store.getPage(page.id), null)
  assert.equal(store.getTimedOwnerPage(page.id).id, page.id)
  const userMessage = '2027-12-31까지는 지도에 상하 한 단계만 표시해 줘.'
  const saved = store.recordCorrection({ area: created.area, title: created.title, kind: 'decision', readWhen: created.readWhen,
    targetId: page.id, baseRev: page.rev, userMessage, note: '지도는 바로 위와 아래를 포함한다.',
    evidence: { kind: 'said', quote: '상하 한 단계만' },
    why: '발언이 정한 새 조건을 반영했다.' }, { fromT3: false })
  assert.equal(saved.status, 'updated')
  assert.equal(store.getPage(page.id).until.at, '2027-12-31T15:00:00.000Z')
})

test('세 엔진의 훅은 이미 받은 쪽의 기한 종료를 한 번 알리고 MCP는 그 쪽을 붙이지 않는다', async t => {
  const f = fixtureRepo()
  const past = Date.now() - 120_000
  const until = new Date(past + 60_000).toISOString().replace(/\.\d+Z$/, 'Z')
  const store = openDevWikiStore({ env: f.env, now: () => past })
  indexRepo(store, f.root)
  const saved = store.recordCorrection({
    kind: 'decision', area: 'ontology', title: '임시 온톨로지 보기', readWhen: '온톨로지에서 보기 범위를 정할 때',
    note: '가까운 연결부터 확인한다.', why: '같은 기간에는 연결 범위를 좁힌다.',
    userMessage: `${until}까지는 가까운 항목부터 펼쳐 줘.`, evidence: { kind: 'said', quote: '가까운 항목부터 펼쳐 줘' },
  })
  const page = store.getPage(saved.id)
  assert.ok(page?.until)
  for (const sessionId of ['expiry-codex', 'expiry-claude', 'expiry-agy']) {
    store.deliver({ sessionId, items: [{ key: page.id, rev: page.rev, page }] })
  }
  store.close()
  const prompt = '온톨로지에서 카드의 연결은 어떻게 읽어요?'
  const codex = hookRunner(f.env, f.root)
  const claude = hookRunner({ ...f.env, CLAUDE_PROJECT_DIR: f.root, CLAUDE_PLUGIN_ROOT: path.dirname(path.dirname(WRAPPER)) }, f.root)
  const agy = () => {
    const args = ['hook-agy', 'PreInvocation']
    const input = { conversationId: 'expiry-agy', cwd: f.root, workspacePaths: [f.root], artifactDirectoryPath: f.dir,
      hookEventName: 'PreInvocation', lastUserInput: prompt, invocationNum: 1 }
    const run = spawnSync(WRAPPER, args, { cwd: f.root, env: f.env, input: JSON.stringify(input), encoding: 'utf8' })
    assert.deepEqual([run.status, run.stderr], [0, ''])
    return run.stdout ? JSON.parse(run.stdout).injectSteps[0].systemMessage.systemMessage : ''
  }
  for (const run of [
    () => codex('UserPromptSubmit', { session_id: 'expiry-codex', prompt }),
    () => claude('UserPromptSubmit', { session_id: 'expiry-claude', prompt }),
    agy,
  ]) {
    assert.match(run(), /임시 온톨로지 보기」은 적용 기간이 끝났어요/)
    assert.doesNotMatch(run(), /임시 온톨로지 보기/)
  }
  const mcp = mcpClient(t, { env: f.env, cwd: f.root })
  const found = await mcp.call('wiki_get', { ids: [page.id] })
  assert.deepEqual(found.data.notFound, [page.id])
  assert.equal(await mcp.close(), 0)
})
