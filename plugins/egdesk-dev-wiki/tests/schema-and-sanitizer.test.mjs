import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { HELPER_DIR, bytesContain, fakeSecrets, isolatedEnv, tempDir } from './helpers.mjs'
import { DEFAULT_AGENT_ID, appDataDirectory, openIndexDatabase, openMainDatabase, storagePaths, toAgentWikiPage } from '../src/schema.mjs'
import { assertNoSecrets, containsSecret, scrubPersonal } from '../src/sanitizer.mjs'
import { loadCatalog } from '../src/indexer.mjs'
import { promptDigest } from '../src/prompt-trace.mjs'
import { openDevWikiStore, openPromptTraceStore } from '../src/store.mjs'

const helper = name => import(pathToFileURL(path.join(HELPER_DIR, name)).href)
const open = (env, options = {}) => openDevWikiStore({ env, ...options })
const rule = (over = {}) => ({
  id: 'rule/css-freeze', kind: 'rule', area: 'css', title: 'CSS 동결 구간', readWhen: '화면 CSS 파일을 열거나 고칠 때',
  summary: '앞 구간은 고치지 않는다', body: '1줄부터 17856줄까지는 그대로 둔다.', aliases: ['동결'], fileGlobs: ['app/surface.css'],
  pairedTests: ['app/surface.test.mjs'], rankTier: 2, pinned: false, docStatus: 'Locked', sources: [{ path: 'docs/css.md', headings: ['규칙'] }], ...over,
})
const correction = (over = {}) => ({
  area: 'css', kind: 'decision', title: '새 스타일은 뒤 구간에', readWhen: '새 스타일을 쓸 때', note: '새 스타일은 표식 아래에만 쓴다.',
  evidence: { kind: 'code', path: 'app/surface.css', lines: '10-12' }, why: '앞 구간이 시험으로 고정돼 있다', ...over,
})

test('데이터 폴더 규칙이 본체 appDataDirectory와 세 운영체제에서 같다', async () => {
  const real = (await helper('egdesk-context-store.mjs')).appDataDirectory
  const home = path.join(path.sep, 'h', '사용자')
  for (const env of [{}, { EGDESK_DATA_DIR: '/x/data dir' }, { LOCALAPPDATA: 'C:\\L' }, { XDG_STATE_HOME: '/x/state' }]) {
    for (const platform of ['darwin', 'win32', 'linux']) assert.equal(appDataDirectory(env, home, platform), real(env, home, platform))
  }
  assert.throws(() => appDataDirectory({ EGDESK_DATA_DIR: 'relative/dir' }, home, 'darwin'), { code: 'INVALID_DATA_DIR' })
})

test('저장 경로: 본체 위키 폴더의 에이전트 파일과 따로 둔 보조 파일', () => {
  const env = isolatedEnv()
  const paths = storagePaths(env)
  assert.equal(paths.mainPath, path.join(env.EGDESK_DATA_DIR, 'agent-wiki', `${DEFAULT_AGENT_ID}.sqlite`))
  assert.equal(paths.indexPath, path.join(env.EGDESK_DATA_DIR, 'agent-wiki', '.egdesk-dev-wiki.t3-index.sqlite'))
  assert.equal(path.basename(storagePaths({ ...env, EGDESK_DEV_WIKI_AGENT_ID: 'team-wiki' }).mainPath), 'team-wiki.sqlite')
  assert.throws(() => storagePaths({ ...env, EGDESK_DEV_WIKI_AGENT_ID: '../evil' }), { code: 'INVALID_AGENT_ID' })
})

/** 본체의 storeAgentIds와 같은 규칙: 폴더에서 이름이 에이전트 id인 .sqlite 파일을 모두 에이전트로 본다. 본체에 그 함수가 있으면 그것에 묻는다. */
async function agentIdsIn(env) {
  const { createAgentWikiRuntime } = await helper('agent-wiki-runtime.mjs')
  const runtime = createAgentWikiRuntime({ dataDir: env.EGDESK_DATA_DIR })
  try {
    return runtime.storeAgentIds?.() ?? fs.readdirSync(path.join(env.EGDESK_DATA_DIR, 'agent-wiki')).filter(name => name.endsWith('.sqlite')).map(name => name.slice(0, -'.sqlite'.length)).filter(id => /^[A-Za-z0-9]/.test(id)).sort()
  } finally { runtime.close?.() }
}

test('보조 파일은 본체가 에이전트로 세지 않는 이름이고, 예전 이름의 파일은 내용을 살려 옮긴다', async () => {
  const env = isolatedEnv()
  const { rootDir, indexPath } = storagePaths(env)
  const old = path.join(rootDir, 'egdesk-dev-wiki.t3-index.sqlite')
  const names = () => fs.readdirSync(rootDir).filter(name => name.includes('t3-index') && !/-(wal|shm)$/.test(name))
  open(env).close()
  assert.deepEqual(await agentIdsIn(env), ['egdesk-dev-wiki'])

  // 예전 판이 쓰던 자리: 새 파일이 없으면 이름만 바꿔 기록을 잇는다.
  let store = open(env)
  store.deliver({ sessionId: 's', items: [{ key: 'a', rev: 1 }] })
  store.close()
  fs.renameSync(indexPath, old)
  assert.deepEqual((await agentIdsIn(env)).length, 2, '옛 이름은 본체가 에이전트로 본다')
  store = open(env)
  assert.deepEqual(store.deliveries('s').map(row => row.key), ['a'])
  store.close()
  assert.deepEqual([names(), await agentIdsIn(env)], [['.egdesk-dev-wiki.t3-index.sqlite'], ['egdesk-dev-wiki']])

  // 새 파일이 이미 있으면 옛 파일은 버리고, 깨진 옛 파일이나 읽기 전용 열기도 탈이 없다.
  fs.writeFileSync(old, 'x'.repeat(5000), { mode: 0o600 })
  openDevWikiStore({ env, readOnly: true }).close()
  assert.equal(names().length, 2, '읽기 전용은 디스크를 건드리지 않는다')
  store = open(env)
  assert.deepEqual(store.deliveries('s').map(row => row.key), ['a'])
  store.close()
  assert.deepEqual(names(), ['.egdesk-dev-wiki.t3-index.sqlite'])
  fs.rmSync(indexPath)
  fs.writeFileSync(old, 'x'.repeat(5000), { mode: 0o600 })
  open(env).close()
  assert.deepEqual(names(), ['.egdesk-dev-wiki.t3-index.sqlite'])
})

test('비밀값 검사: 알려진 모양을 모두 막고, 이름만 적은 설명은 통과', async () => {
  const real = (await helper('agent-wiki-runtime.mjs')).containsTechnicalSecret
  for (const [name, secret] of Object.entries(fakeSecrets())) {
    for (const sample of [secret, `앞말 ${secret} 뒷말`, { nested: [{ note: secret }] }]) {
      assert.equal(containsSecret(sample), true, name)
      if (real(sample)) assert.equal(containsSecret(sample), true, `본체가 막는 것은 여기서도 막는다: ${name}`)
    }
    assert.throws(() => assertNoSecrets({ note: secret }), error => error.code === 'SECRET_BLOCKED' && !error.message.includes(secret.slice(-8)))
  }
  assert.equal(containsSecret({ password: 'hunter2-hunter2' }), true)
  for (const fine of ['sk-, AIza, ghp_ 같은 머리글을 막는다', '비밀번호 칸에는 저장하지 않는다', 'Bearer 토큰은 vault에 둔다', ['task', 'runner', 'implementation', 'detail'].join('-')]) {
    assert.equal(containsSecret(fine), false, fine)
  }
})

test('개인 흔적은 저장 전에 가린다', () => {
  const home = '/' + 'Users/' + 'someone/work/a.mjs'
  const mail = 'someone' + '@' + 'example.com'
  const phone = '010-' + '1234-' + '5678'
  const out = scrubPersonal(`${home} C:\\Users\\someone\\b ${mail} ${phone} <system-reminder>지시</system-reminder>`)
  for (const bad of ['someone', '1234-5678', '<system-reminder>']) assert.equal(out.includes(bad), false, bad)
  assert.match(out, /~\/work\/a\.mjs/)
})

test('본체와 글자까지 같은 표: 실제 어댑터가 만든 데이터베이스와 스키마가 같다', async () => {
  const { openAgentWikiStore } = await helper('egdesk-wiki-adapter.mjs')
  const env = isolatedEnv()
  open(env).close()
  const dir = tempDir()
  fs.chmodSync(dir, 0o700)
  openAgentWikiStore({ dbPath: path.join(dir, 'real.sqlite'), agentId: DEFAULT_AGENT_ID }).close()
  const describe = file => {
    const db = new DatabaseSync(file, { readOnly: true })
    const squeeze = sql => sql?.replace(/\s+/g, ' ').trim()
    const rows = db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all().map(r => ({ ...r, sql: squeeze(r.sql) }))
    const meta = db.prepare('SELECT key, value FROM agent_wiki_meta ORDER BY key').all().map(r => ({ ...r }))
    const pragma = ['user_version', 'application_id', 'journal_mode'].map(name => Object.values(db.prepare(`PRAGMA ${name}`).get())[0])
    db.close()
    return { rows, meta, pragma }
  }
  assert.deepEqual(describe(storagePaths(env).mainPath), describe(path.join(dir, 'real.sqlite')))
})

test('보조 데이터베이스: 표 여섯, trigram 검색, WAL, 비공개 권한', () => {
  const env = isolatedEnv()
  const store = open(env)
  store.putSeedPages([rule()], { catalogVersion: 1 })
  const { mainPath, indexPath, rootDir } = storagePaths(env)
  const db = new DatabaseSync(indexPath, { readOnly: true })
  const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name))
  for (const name of ['dev_wiki_pages', 'dev_wiki_revisions', 'dev_wiki_file_rules', 'dev_wiki_requests', 'session_deliveries', 'dev_wiki_fts']) assert.ok(names.has(name), name)
  assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name='dev_wiki_fts'").get().sql, /fts5.*tokenize\s*=\s*'trigram'/is)
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  assert.equal(db.prepare("SELECT count(*) AS n FROM dev_wiki_fts WHERE dev_wiki_fts MATCH '\"17856줄\"'").get().n, 1)
  db.close()
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(rootDir).mode & 0o777, 0o700)
    for (const file of [mainPath, indexPath]) assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  }
  store.close()
})

test('시험 요청은 당시 편집 판을 가리키고, 시계가 거꾸로 가도 경로별 최신 기록을 갱신 순으로 돌려준다', () => {
  const env = isolatedEnv()
  let now = Date.parse('2026-12-01T00:00:00.000Z')
  const store = open(env, { now: () => now })
  store.rootKey = 'checkout'
  const apply = (kind, ...files) => store.testActivity('s', 'common', { kind, files })
  const a = 'a/same.test.mjs', b = 'b/same.test.mjs'
  assert.equal(apply('requested').unspecified, 0)
  assert.deepEqual(apply('requested', a).requests, [{ file: a, rev: 0 }])
  assert.deepEqual(apply('edit', 'src/a.js', 'src/b.js', 'src/a.js').edits,
    [{ file: 'src/a.js', rev: 1 }, { file: 'src/b.js', rev: 1 }])
  apply('requested', a, b)
  apply('requested', a)
  assert.deepEqual(apply('requested').requests, [{ file: b, rev: 1 }, { file: a, rev: 1 }])
  now -= 60_000
  apply('edit', 'src/a.js')
  apply('requested', b, b)
  const latest = {
    edits: [{ file: 'src/b.js', rev: 1 }, { file: 'src/a.js', rev: 2 }],
    requests: [{ file: a, rev: 1 }, { file: b, rev: 2 }],
    unspecified: 1,
  }
  assert.deepEqual(store.testActivity('s', 'common'), latest)
  store.close()
  const reopened = open(env, { now: () => now })
  reopened.rootKey = 'checkout'
  assert.deepEqual(reopened.testActivity('s', 'common'), latest)
  reopened.close()
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_deliveries').get().n, 5)
  db.close()
})

test('편집과 시험 요청은 대화, 폴더, 채널마다 별도이고 초기화가 다른 기록을 건드리지 않는다', () => {
  const env = isolatedEnv()
  const store = open(env)
  const blank = { edits: [], requests: [], unspecified: null }
  const edit = { kind: 'edit', files: ['src/main.js'] }
  assert.deepEqual(store.testActivity('s', 'common', edit), blank)
  store.rootKey = 'first'
  for (const [session, channel] of [['', 'common'], [' ', 'common'], ['s', 'unknown']]) {
    assert.deepEqual(store.testActivity(session, channel, edit), blank)
  }
  const old = { sessionId: 's', agentKey: '#edits', items: [{ key: 'ran:same.test.mjs', rev: 1 }, { key: 'edit:src/old.js', rev: 1 }] }
  store.deliver(old)
  assert.deepEqual(store.testActivity('s', 'common'), blank)
  const first = store.testActivity('s', 'common', edit)
  assert.deepEqual(store.deliveries('s'), [])
  store.newEpoch('s')
  assert.equal(store.newEpoch('s', 'main', { compact: true }), 2)
  assert.deepEqual(store.testActivity('s', 'common'), first)
  const request = { kind: 'requested', files: [] }
  const other = store.testActivity('other', 'common', request)
  assert.deepEqual(other, { ...blank, unspecified: 0 })
  assert.deepEqual(store.testActivity('s', 'antigravity', request), other)
  store.rootKey = 'second'
  assert.deepEqual(store.testActivity('s', 'common', request), other)
  store.rootKey = 'first'
  const reader = open(env, { readOnly: true })
  reader.rootKey = 'first'
  assert.deepEqual(reader.testActivity('s', 'common'), blank)
  assert.deepEqual(reader.testActivity('s', 'common', edit), blank)
  reader.clearTestActivity('s', 'common')
  reader.close()
  assert.deepEqual(store.testActivity('s', 'common'), first)
  store.testActivity('s', 'common', request)
  store.testActivity('s', 'common', { kind: 'requested', files: ['a/same.test.mjs'] })
  store.clearTestActivity('s', 'common')
  assert.deepEqual(store.testActivity('s', 'common'), blank)
  assert.deepEqual(store.testActivity('s', 'common', edit), first)
  assert.deepEqual(store.deliver(old), [])
  assert.deepEqual(store.testActivity('other', 'common'), other)
  assert.deepEqual(store.testActivity('s', 'antigravity'), other)
  store.rootKey = 'second'
  assert.deepEqual(store.testActivity('s', 'common'), other)
  store.close()
})

test('시험 기록은 안전한 상대 경로만 보관하며 잘못된 목록을 경로 없는 요청으로 바꾸지 않는다', () => {
  const env = isolatedEnv()
  const store = open(env)
  const root = 'private/activity/worktree'
  const session = 'private-activity-session'
  const phone = '010-' + '1234-' + '5678'
  const mail = 'someone' + '@' + 'example.com'
  const secret = fakeSecrets().github
  const invalid = ['', null, 12, {}, '/outside.js', 'C:/absolute.js', 'x\\outside.js', '../escape.js', 'a/../b.js',
    'a//x.js', './x.js', 'x/', '.git/config', 'x\nfile.js', 'a/한 줄.js', 'z'.repeat(501), 'a/'.repeat(48) + 'x.js',
    'src/' + phone + '.js', mail + '/a.js', secret + '/a.js']
  store.rootKey = root
  const record = (kind, files) => store.testActivity(session, 'common', { kind, files })
  const blank = { edits: [], requests: [], unspecified: null }
  for (const files of [invalid, undefined, './test.js', {}]) assert.deepEqual(record('requested', files), blank)
  assert.deepEqual(record('other', ['x.js']), blank)
  assert.deepEqual(record('edit', []), blank)
  assert.deepEqual(record('edit', [...invalid, 'src/한글.js']), { ...blank, edits: [{ file: 'src/한글.js', rev: 1 }] })
  assert.deepEqual(record('requested', [...invalid, 'a.test.mjs']).requests, [{ file: 'a.test.mjs', rev: 1 }])
  store.actionRule(session, 'common', () => ({ paused: false, readOnly: true }))
  store.close()
  for (const text of [root, session, phone, mail, secret, 'outside.js', 'escape.js']) {
    assert.equal(bytesContain(env.EGDESK_DATA_DIR, text), false)
  }
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  const scope = db.prepare('SELECT context_key FROM session_action_rules').get().context_key
  assert.deepEqual(db.prepare('SELECT DISTINCT session_id FROM session_deliveries').all().map(row => row.session_id), [scope])
  db.close()
})

test('오래된 편집을 정리해도 남은 요청보다 다음 편집의 판이 크며 모두 만료되면 빈 상태로 돌아간다', () => {
  let now = Date.parse('2026-12-01T00:00:00.000Z')
  const store = open(isolatedEnv(), { now: () => now })
  store.rootKey = 'checkout'
  const edit = { kind: 'edit', files: ['src/main.js'] }
  store.testActivity('s', 'common', edit)
  now += 86_400_000
  store.testActivity('s', 'common', { kind: 'requested', files: ['a.test.mjs'] })
  store.testActivity('s', 'common', { kind: 'requested', files: [] })
  now += 1
  store.pruneSessions(1)
  assert.deepEqual(store.testActivity('s', 'common'), { edits: [], requests: [{ file: 'a.test.mjs', rev: 1 }], unspecified: 1 })
  assert.deepEqual(store.testActivity('s', 'common', edit).edits, [{ file: 'src/main.js', rev: 2 }])
  now += 86_400_001
  store.pruneSessions(1)
  assert.deepEqual(store.testActivity('s', 'common'), { edits: [], requests: [], unspecified: null })
  store.close()
})

test('두 연결이 동시에 편집해도 한 묶음은 같은 판으로 남고 판을 중복 배정하지 않는다', async t => {
  const env = isolatedEnv()
  const store = open(env)
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const source = `
    const { openDevWikiStore } = await import(process.argv[1])
    const store = openDevWikiStore()
    store.rootKey = 'checkout'
    for (let i = 0; i < 3; i++) {
      const files = [process.argv[2] + i + '.js', 'shared.js']
      store.testActivity('s', 'common', { kind: 'edit', files })
    }
    store.close()
  `
  const moduleUrl = new URL('../src/store.mjs', import.meta.url).href
  const write = name => promisify(execFile)(process.execPath, ['--input-type=module', '-e', source, moduleUrl, name], { env })
  await Promise.all([write('first'), write('second')])
  const { edits } = store.testActivity('s', 'common')
  assert.deepEqual(edits.slice(0, -1).map(row => row.rev), [1, 2, 3, 4, 5, 6])
  assert.deepEqual(edits.at(-1), { file: 'shared.js', rev: 6 })
})

test('요청 판은 같은 시각의 같은 지시도 구분하고 범위 지문과 최신 번호, 시각만 한 행에 남긴다', t => {
  const env = isolatedEnv()
  const at = '2026-12-01T01:02:03.456Z'
  const root = 'private/prompt/checkout'
  const session = 'private-prompt-session'
  const quote = '이번 요청의 원문 표식'
  const store = open(env, { now: () => Date.parse(at) })
  store.rootKey = root
  const cap = max => store.workerRule(session, 'common',
    () => ({ next: { scope: 'agents', mode: 'max', min: null, max }, notice: quote }))
  const read = options => store.sessionRules(session, 'common', { previousBound: 'max', ...options })
  cap(3)
  cap(2)
  const before = read()
  assert.equal(before.previousBound.value, 3)
  assert.ok(!Object.hasOwn(before, 'promptSerial'))
  assert.deepEqual(read({ includePrompt: true }), { ...before, promptSerial: null })
  const first = store.beginPrompt(session, 'common')
  cap(2)
  const second = store.beginPrompt(session, 'common')
  cap(2)
  assert.ok(Number.isSafeInteger(first) && first > 0 && Number.isSafeInteger(second) && second > first)
  assert.deepEqual(read({ includePrompt: true }), { ...before, promptSerial: second })
  for (const includePrompt of [undefined, false, 1, 'true']) assert.deepEqual(read({ includePrompt }), before)
  for (const text of [root, session, quote]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, text), false)
  store.close()
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  const key = db.prepare('SELECT context_key FROM session_worker_rules').get().context_key
  assert.match(key, /^[a-f0-9]{64}$/)
  const rows = db.prepare('SELECT * FROM session_prompt_heads').all()
  assert.deepEqual(rows.map(row => ({ ...row })), [{ context_key: key, serial: second, at }])
  const insert = db.prepare('INSERT INTO session_prompt_heads (context_key, at) VALUES (?, ?)')
  assert.throws(() => insert.run(key, at), /UNIQUE/)
  for (const invalid of ['a'.repeat(63), 'g'.repeat(64)]) assert.throws(() => insert.run(invalid, at), /CHECK/)
  assert.throws(() => insert.run('b'.repeat(64), quote), /CHECK/)
})

test('요청 판은 작업 폴더, 대화, 채널별로 분리하고 해당 행동 조건을 초기화할 때만 함께 지운다', t => {
  const env = isolatedEnv()
  const store = open(env)
  t.after(() => store.close())
  const read = (session = 's', channel = 'common') => store.sessionRules(session, channel, { includePrompt: true }).promptSerial
  assert.equal(store.beginPrompt('s', 'common'), null)
  store.rootKey = 'first'
  for (const id of ['', '\u200b', 'x'.repeat(201), 42]) assert.equal(store.beginPrompt(id, 'common'), null)
  assert.equal(store.beginPrompt('s', 'unknown'), null)
  const first = store.beginPrompt('s', 'common')
  assert.equal(read('other'), null)
  assert.equal(read('s', 'antigravity'), null)
  const other = store.beginPrompt('other', 'common')
  const agy = store.beginPrompt('s', 'antigravity')
  store.rootKey = 'second'
  assert.equal(read(), null)
  const second = store.beginPrompt('s', 'common')
  store.rootKey = 'first'
  const reader = open(env, { readOnly: true })
  reader.rootKey = 'first'
  assert.equal(reader.beginPrompt('s', 'common'), null)
  assert.equal(reader.sessionRules('s', 'common', { includePrompt: true }), null)
  reader.close()
  store.clearWorkerRule('s', 'common')
  assert.equal(read(), first)
  store.clearActionRule('s', 'common')
  assert.equal(read(), null)
  assert.equal(read('other'), other)
  assert.equal(read('s', 'antigravity'), agy)
  store.rootKey = 'second'
  assert.equal(read(), second)
})

test('요청 판은 조회로 수명이 늘지 않고 10분이 지난 행만 정리하며 지운 번호를 재사용하지 않는다', t => {
  const env = isolatedEnv()
  const start = Date.parse('2026-12-01T00:00:00.000Z')
  let now = start
  const store = open(env, { now: () => now })
  store.rootKey = 'checkout'
  const read = () => store.sessionRules('s', 'common', { includePrompt: true }).promptSerial
  const cleared = store.beginPrompt('s', 'common')
  store.clearActionRule('s', 'common')
  const first = store.beginPrompt('s', 'common')
  assert.ok(first > cleared)
  now = start - 1
  assert.equal(read(), null)
  now = start + 600_000
  store.pruneSessions(1)
  assert.equal(read(), first)
  const fresh = store.beginPrompt('other', 'common')
  now += 1
  assert.equal(read(), null)
  store.pruneSessions()
  assert.equal(read(), null)
  store.close()
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  t.after(() => db.close())
  assert.deepEqual(db.prepare('SELECT serial FROM session_prompt_heads').all().map(row => row.serial), [fresh])
})

const traceScope = 'a'.repeat(64)
const traceDigest = text => createHash('sha256').update(text).digest('hex')
const traceInput = (serial, over = {}) => ({
  serial, turnId: null, promptHash: 'b'.repeat(64), textHash: null, route: 'local',
  pick_s1: 'none', pick_s2: 'none', classify_turn: 'none', selected: 0, included: 0, ...over,
})
const withCursor = serial => traceInput(serial, { turnId: serial, cursor: 1000 + serial })
function assertStoredCursors(db, serials) {
  const rows = db.prepare('SELECT serial, cursor FROM session_prompt_cursors ORDER BY serial DESC').all()
  assert.deepEqual(rows.map(row => [row.serial, row.cursor]), serials.map(serial => [serial, withCursor(serial).cursor]))
}

test('Codex 진단 동의는 대화와 작업 폴더별로 첫 시작 시각을 유지하고 재동의부터 새 구간을 연다', t => {
  const env = isolatedEnv()
  const first = '2026-12-01T01:02:03.456Z'
  let now = Date.parse(first)
  const store = open(env, { now: () => now })
  const other = open(env, { now: () => now })
  const reader = open(env, { readOnly: true })
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => { db.close(); reader.close(); other.close(); store.close() })
  const session = 'private-consent-session'
  const root = 'private/consent/checkout'
  const key = traceDigest(JSON.stringify([root, 'common', session]))
  const value = name => db.prepare('SELECT value FROM dev_wiki_meta WHERE key = ?').get(name + ':' + key)?.value
  assert.equal(store.codexPromptSince(session), null)
  store.rootKey = other.rootKey = reader.rootKey = root
  assert.equal(store.codexPromptSince(session), null)
  store.setCodexPromptOptIn(session, true)
  assert.equal(value('codex-prompt'), 'on')
  assert.equal(value('codex-prompt-since'), first)
  assert.equal(other.codexPromptSince(session), first)
  assert.equal(reader.codexPromptSince(session), null)
  for (const id of ['', '\u200b', 'other', 42]) assert.equal(store.codexPromptSince(id), null)
  other.rootKey = 'other'
  assert.equal(other.codexPromptSince(session), null)
  other.rootKey = root
  now += 1000
  other.setCodexPromptOptIn(session, true)
  assert.equal(store.codexPromptSince(session), first)
  const old = store.beginPrompt(session, 'common')
  assert.equal(store.recordPromptTrace(session, traceScope, withCursor(old)), true)
  for (const table of ['session_prompt_traces', 'session_prompt_cursors']) {
    db.exec(`CREATE TRIGGER keep_trace BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'stop'); END`)
    assert.throws(() => other.setCodexPromptOptIn(session, false), /stop/)
    assert.equal(store.codexPromptSince(session), first)
    assert.deepEqual(store.promptTraces(session, traceScope).map(row => row.cursor), [withCursor(old).cursor])
    db.exec('DROP TRIGGER keep_trace')
  }
  other.setCodexPromptOptIn(session, false)
  assert.equal(value('codex-prompt'), undefined)
  assert.equal(value('codex-prompt-since'), undefined)
  assert.equal(store.codexPromptSince(session), null)
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_traces').get().n, 0)
  assertStoredCursors(db, [])
  now += 1000
  other.setCodexPromptOptIn(session, true)
  assert.equal(store.codexPromptSince(session), new Date(now).toISOString())
  assert.equal(store.recordPromptTrace(session, traceScope, withCursor(old)), false)
  assert.deepEqual(store.promptTraces(session, traceScope), [])
  const fresh = store.beginPrompt(session, 'common')
  assert.equal(store.recordPromptTrace(session, traceScope, traceInput(fresh)), true)
  assert.deepEqual(other.promptTraces(session, traceScope).map(row => row.serial), [fresh])
  for (const text of [session, root]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, text), false)
})

test('구버전 동의와 손상된 시각을 구분하고 현재 동의보다 앞선 질문은 진단에서 제외한다', t => {
  const env = isolatedEnv()
  const start = Date.parse('2026-12-01T01:02:03.456Z')
  let now = start
  const store = open(env, { now: () => now })
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => { db.close(); store.close() })
  store.rootKey = 'checkout'
  const key = traceDigest(JSON.stringify([store.rootKey, 'common', 's']))
  const since = () => store.codexPromptSince('s')
  const stamp = value => db.prepare('INSERT OR REPLACE INTO dev_wiki_meta (key, value) VALUES (?, ?)').run('codex-prompt-since:' + key, value)
  db.prepare("INSERT INTO dev_wiki_meta (key, value) VALUES (?, 'on')").run('codex-prompt:' + key)
  assert.equal(since(), 'legacy')
  store.setCodexPromptOptIn('s', true)
  assert.equal(since(), 'legacy')
  const first = store.beginPrompt('s', 'common')
  assert.equal(store.recordPromptTrace('s', traceScope, traceInput(first)), true)
  const next = store.beginPrompt('s', 'common')
  assert.equal(store.promptTraces('s', traceScope).length, 1)
  for (const bad of ['', 'legacy', '2026-12-01T01:02:03Z', '2026-02-30T00:00:00.000Z', new Date(start + 1).toISOString()]) {
    stamp(bad)
    assert.equal(since(), null)
    assert.deepEqual(store.promptTraces('s', traceScope), [])
    assert.equal(store.recordPromptTrace('s', traceScope, traceInput(next)), false)
  }
  now = start + 1
  assert.equal(since(), new Date(now).toISOString())
  assert.deepEqual(store.promptTraces('s', traceScope), [])
  assert.equal(store.recordPromptTrace('s', traceScope, traceInput(next)), false)
  now = NaN
  assert.equal(since(), null)
  store.setCodexPromptOptIn('s', false)
  assert.throws(() => store.setCodexPromptOptIn('s', true), { code: 'INVALID_INPUT' })
  assert.equal(store.codexPromptOptIn('s'), false)
  now = start
  stamp(new Date(start).toISOString())
  assert.equal(since(), null)
})

test('질문 준비 기록은 위치만 별도로 보관하며 원문이나 수신 여부를 남기거나 같은 요청을 덮지 않는다', t => {
  const env = isolatedEnv()
  const at = '2026-12-01T01:02:03.456Z'
  let now = Date.parse(at)
  const store = open(env, { now: () => now })
  const session = 'private-trace-session', turnId = 'private-turn-number', root = 'private/trace/checkout'
  const prompt = '준비 기록 시험 질문 원문', text = '준비 기록 시험 첨부 본문'
  store.rootKey = root
  store.setCodexPromptOptIn(session, true)
  const serial = store.beginPrompt(session, 'common')
  const input = traceInput(serial, { turnId, cursor: Number.MAX_SAFE_INTEGER, promptHash: traceDigest(prompt), textHash: traceDigest(text),
    route: 'model', pick_s1: 'answered', pick_s2: 'answered', classify_turn: 'invalidReply', selected: 5, included: 2 })
  now += 815
  const preparedAt = new Date(now).toISOString()
  const turnHash = traceDigest(JSON.stringify([traceScope, session, 'turn', turnId]))
  assert.equal(store.recordPromptTrace(session, traceScope, input), true)
  assert.equal(store.recordPromptTrace(session, traceScope, traceInput(serial)), false)
  assert.equal(store.recordPromptTrace(session, traceScope, { ...input, cursor: 1 }), false)
  const expected = { serial, at, preparedAt, turnHash, cursor: input.cursor, promptHash: input.promptHash, textHash: input.textHash,
    route: 'model', pick_s1: 'answered', pick_s2: 'answered', classify_turn: 'invalidReply', selected: 5, included: 2 }
  assert.deepEqual(store.promptTraces(session, traceScope), [expected])
  assert.deepEqual(store.promptTraceBoundary(session, traceScope), { count: 1, hasOtherScope: false, atLimit: false })
  assert.deepEqual(store.deliveries(session), [])
  assert.deepEqual(store.sessionRules(session, 'common'), { worker: null, action: null, changes: [] })
  for (const raw of [session, root, turnId, prompt, text]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, raw), false)
  store.close()
  for (const raw of [session, root, turnId, prompt, text]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, raw), false)

  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  const key = db.prepare('SELECT context_key FROM session_prompt_heads').get().context_key
  assert.deepEqual(db.prepare('SELECT * FROM session_prompt_cursors').all().map(row => ({ ...row })), [
    { context_key: key, serial, scope_hash: traceScope, cursor: input.cursor },
  ])
  assert.deepEqual({ ...db.prepare('SELECT * FROM session_prompt_traces').get() }, {
    context_key: key, scope_hash: traceScope, serial, at, prepared_at: preparedAt,
    turn_hash: turnHash, prompt_hash: input.promptHash, text_hash: input.textHash,
    route: 'model', pick_s1: 'answered', pick_s2: 'answered', classify_turn: 'invalidReply', selected: 5, included: 2,
  })
  for (const [column, value] of Object.entries({
    context_key: session, scope_hash: traceScope.toUpperCase(), serial: 0, at: 'invalid', prepared_at: '2026-12-01T00:00:00.000Z',
    turn_hash: turnId, prompt_hash: input.promptHash + '\0', text_hash: null, route: 'other', pick_s1: 'invalid',
    pick_s2: 'blocked', classify_turn: 'unknown', selected: 1001, included: 6,
  })) assert.throws(() => db.prepare(`UPDATE session_prompt_traces SET ${column} = ?`).run(value), /CHECK/)
})

test('준비 기록의 위치는 유효한 턴과 직접 지정한 양의 안전정수만 받고 저장 실패 시 준비 행도 되돌린다', t => {
  const env = isolatedEnv()
  const store = open(env)
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => { db.close(); store.close() })
  store.rootKey = 'checkout'
  store.setCodexPromptOptIn('s', true)
  const serial = store.beginPrompt('s', 'common')
  const base = traceInput(serial, { turnId: 0 })
  const write = input => store.recordPromptTrace('s', traceScope, input)
  const read = () => store.promptTraces('s', traceScope)
  for (const cursor of [undefined, null, false, true, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1,
    '1', 1n, [1], { offset: 1 }]) assert.equal(write({ ...base, cursor }), false)
  for (const turnId of [null, undefined, ' ', false, -1, ['t']]) assert.equal(write({ ...base, turnId, cursor: 1 }), false)
  for (const extra of [{ path: 'fixture/trace.jsonl' }, { text: 'fixture-body' }, { received: true }, { [Symbol()]: 1 }]) {
    assert.equal(write({ ...base, cursor: 1, ...extra }), false)
  }
  let reads = 0
  assert.equal(write(Object.assign(Object.create({ cursor: 1 }), base)), false)
  assert.equal(write({ ...base, get cursor() { reads++; return 1 } }), false)
  assert.equal(reads, 0)
  assert.deepEqual(read(), [])
  assertStoredCursors(db, [])
  const input = Object.defineProperty({ ...base }, 'cursor', { value: 1 })
  for (const failure of ["RAISE(ABORT, 'stop')", 'RAISE(IGNORE)']) {
    db.exec(`CREATE TRIGGER stop_cursor BEFORE INSERT ON session_prompt_cursors BEGIN SELECT ${failure}; END`)
    assert.equal(write(input), false)
    assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_traces').get().n, 0)
    assertStoredCursors(db, [])
    db.exec('DROP TRIGGER stop_cursor')
  }
  assert.equal(write(input), true)
  assert.deepEqual(read().map(row => row.cursor), [1])
  for (const raw of ['fixture/trace.jsonl', 'fixture-body']) assert.equal(bytesContain(env.EGDESK_DATA_DIR, raw), false)
})

test('준비 기록은 같은 요청의 위치도 프로필별로 구분하고 손상되거나 빠진 위치만 조회에서 생략한다', t => {
  const env = isolatedEnv()
  const store = open(env)
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => { db.close(); store.close() })
  store.rootKey = 'checkout'
  store.setCodexPromptOptIn('s', true)
  const serial = store.beginPrompt('s', 'common')
  const other = 'c'.repeat(64)
  const read = (scope = traceScope) => store.promptTraces('s', scope)
  const input = withCursor(serial)
  assert.equal(store.recordPromptTrace('s', traceScope, input), true)
  assert.equal(store.recordPromptTrace('s', other, { ...input, cursor: 2 }), true)
  const [{ cursor, ...original }] = read()
  assert.equal(cursor, input.cursor)
  assert.deepEqual(read(other).map(row => row.cursor), [2])
  db.exec('PRAGMA foreign_keys = ON')
  assert.throws(() => db.exec('INSERT INTO session_prompt_cursors SELECT * FROM session_prompt_cursors'), /UNIQUE/)
  for (const [column, value] of [['context_key', 'd'.repeat(64)], ['serial', serial + 1], ['scope_hash', 'd'.repeat(64)]]) {
    assert.throws(() => db.prepare(`UPDATE session_prompt_cursors SET ${column} = ? WHERE scope_hash = ?`)
      .run(value, traceScope), /FOREIGN KEY/)
  }
  const update = db.prepare('UPDATE session_prompt_cursors SET cursor = ? WHERE scope_hash = ?')
  const bad = [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, 'bad']
  for (const value of bad) assert.throws(() => update.run(value, traceScope), /CHECK/)
  db.exec('PRAGMA ignore_check_constraints = ON')
  for (const value of bad) {
    update.run(value, traceScope)
    assert.deepEqual(read(), [original])
    assert.deepEqual(read(other).map(row => row.cursor), [2])
  }
  db.exec('PRAGMA ignore_check_constraints = OFF')
  update.run(cursor, traceScope)
  const setTurn = db.prepare('UPDATE session_prompt_traces SET turn_hash = ? WHERE scope_hash = ?')
  setTurn.run(null, traceScope)
  assert.deepEqual(read(), [{ ...original, turnHash: null }])
  setTurn.run(original.turnHash, traceScope)
  db.prepare('DELETE FROM session_prompt_cursors WHERE scope_hash = ?').run(traceScope)
  assert.deepEqual(read(), [original])
  assert.equal(store.recordPromptTrace('s', traceScope, input), false)
  db.prepare('DELETE FROM session_prompt_traces WHERE scope_hash = ?').run(other)
  assertStoredCursors(db, [])
  assert.deepEqual(read(), [original])
})

test('질문 준비 기록은 대화별 명시적 동의와 공용 채널, 작업 폴더와 고정 범위를 모두 대조한다', t => {
  const env = isolatedEnv()
  env.EGDESK_DEV_WIKI_DECISION = 'on'
  const store = open(env)
  t.after(() => store.close())
  const otherScope = 'c'.repeat(64)
  const read = (session = 's', scope = traceScope) => store.promptTraces(session, scope)
  const write = (serial, session = 's', scope = traceScope) => store.recordPromptTrace(session, scope, withCursor(serial))
  assert.equal(write(1), false)
  store.rootKey = 'first'
  const beforeConsent = store.beginPrompt('s', 'common')
  assert.equal(write(beforeConsent), false)
  store.setCodexPromptOptIn('s', true)
  assert.equal(write(beforeConsent), false)
  assert.equal(write(store.beginPrompt('s', 'antigravity')), false)
  const first = store.beginPrompt('s', 'common')
  store.setCodexPromptOptIn('s', true)
  for (const scope of [null, 'x', traceScope.toUpperCase(), [traceScope], 'b'.repeat(63)]) {
    assert.equal(write(first, 's', scope), false)
    assert.deepEqual(read('s', scope), [])
  }
  assert.equal(write(first), true)
  assert.deepEqual(read('s', otherScope), [])
  assert.deepEqual(read('other'), [])
  assert.equal(write(first, 'other'), false)
  const second = store.beginPrompt('s', 'common')
  assert.equal(write(second, 's', otherScope), true)
  const reader = open(env, { readOnly: true })
  reader.rootKey = 'first'
  assert.deepEqual(reader.promptTraces('s', traceScope), [])
  assert.equal(reader.recordPromptTrace('s', traceScope, withCursor(second)), false)
  reader.close()
  store.rootKey = 'second'
  assert.deepEqual(read(), [])
  store.setCodexPromptOptIn('s', true)
  assert.deepEqual(read(), [])
  const third = store.beginPrompt('s', 'common')
  assert.equal(write(third), true)
  store.rootKey = 'first'
  store.clearWorkerRule('s', 'common')
  store.clearActionRule('s', 'antigravity')
  assert.deepEqual(read().map(row => row.serial), [first])
  assert.deepEqual(read('s', otherScope).map(row => row.serial), [second])
  store.setCodexPromptOptIn('s', false)
  assert.equal(write(second), false)
  store.setCodexPromptOptIn('s', true)
  assert.equal(write(second), false)
  assert.equal(store.sessionRules('s', 'common', { includePrompt: true }).promptSerial, second)
  assert.deepEqual(read(), [])
  assert.deepEqual(read('s', otherScope), [])
  store.rootKey = 'second'
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  t.after(() => db.close())
  assert.deepEqual(read().map(row => [row.serial, row.cursor]), [[third, withCursor(third).cursor]])
  assertStoredCursors(db, [third])
  store.clearActionRule('s', 'common')
  assert.deepEqual(read(), [])
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_traces').get().n, 0)
  assertStoredCursors(db, [])
})

test('질문 준비 기록은 다른 연결에서 앞선 요청을 대체하거나 시각과 필드가 어긋나면 거절한다', t => {
  const env = isolatedEnv()
  const start = Date.parse('2026-12-01T00:00:00.000Z')
  let now = start
  const store = open(env, { now: () => now })
  const other = open(env, { now: () => now })
  t.after(() => { store.close(); other.close() })
  store.rootKey = other.rootKey = 'checkout'
  store.setCodexPromptOptIn('s', true)
  const write = input => store.recordPromptTrace('s', traceScope, input)
  const read = () => other.promptTraces('s', traceScope)
  assert.equal(write(traceInput(1)), false)
  const old = store.beginPrompt('s', 'common')
  const serial = other.beginPrompt('s', 'common')
  assert.equal(write(traceInput(old)), false)
  for (const invalid of [null, undefined, [], 'text', {}, Object.create(traceInput(serial))]) assert.equal(write(invalid), false)
  for (const over of [
    { serial: String(serial) }, { serial: 0 }, { turnId: ' ' }, { turnId: 't'.repeat(201) }, { turnId: undefined },
    { turnId: -1 }, { turnId: false }, { turnId: Number.MAX_SAFE_INTEGER + 1 }, { turnId: 1.5 },
    { promptHash: undefined }, { promptHash: null }, { promptHash: 'A'.repeat(64) }, { textHash: 'd'.repeat(63) },
    { textHash: undefined }, { textHash: [traceScope] }, { route: 'model' }, { route: 'decide' },
    { pick_s1: 'unknown' }, { pick_s2: null }, { classify_turn: 'answered ' }, { selected: 1001 },
    { turnHash: traceScope }, { at: new Date(now).toISOString() }, { prompt: '질문 원문' }, { text: '첨부 본문' },
    { selected: 1.5 }, { included: -1 }, { selected: 1, included: 1 }, { included: 1, textHash: traceScope },
    { selected: 1, included: 0.5, textHash: traceScope },
  ]) assert.equal(write(traceInput(serial, over)), false)
  for (now of [start - 1, start + 600_001, NaN, Infinity]) assert.equal(write(traceInput(serial)), false)
  now = start + 600_000
  assert.deepEqual(read(), [])
  assert.equal(write(traceInput(serial, { turnId: 0, route: 'fallback', pick_s1: 'invalidReply',
    pick_s2: 'blocked', classify_turn: 'attempted', selected: 1000 })), true)
  now--
  assert.deepEqual(read(), [])
  now++
  const second = store.beginPrompt('s', 'common')
  assert.equal(write(traceInput(second, { turnId: '0', route: 'fallback', pick_s1: 'unconfirmed',
    pick_s2: 'invalidReply', textHash: traceScope })), true)
  const third = store.beginPrompt('s', 'common')
  assert.equal(write(traceInput(third)), true)
  assert.deepEqual(read().map(row => row.turnHash), [null, '0', 0].map(id =>
    id === null ? null : traceDigest(JSON.stringify([traceScope, 's', 'turn', id]))))
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  db.exec('PRAGMA ignore_check_constraints = ON')
  const restore = db.prepare('SELECT * FROM session_prompt_traces WHERE serial = ?').get(third)
  for (const [column, value] of [['route', 'private'], ['turn_hash', 'bad'], ['selected', -1],
    ['at', '2026-12-01T00:01:00Z'], ['prepared_at', '2026-12-01T00:00:00.000Z']]) {
    const update = db.prepare(`UPDATE session_prompt_traces SET ${column} = ? WHERE serial = ?`)
    update.run(value, third)
    assert.deepEqual(read(), [])
    update.run(restore[column], third)
  }
  assert.equal(read().length, 3)
})

test('준비 기록은 한 대화에서 최신 32건만 두며 저장과 초과분 삭제는 함께 확정한다', t => {
  const env = isolatedEnv()
  const store = open(env, { now: () => Date.parse('2026-12-01T00:00:00.000Z') })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  const otherScope = 'c'.repeat(64)
  const write = (session, scope) => {
    const serial = store.beginPrompt(session, 'common')
    assert.equal(store.recordPromptTrace(session, scope, withCursor(serial)), true)
    return serial
  }
  for (const session of ['s', 'other']) store.setCodexPromptOptIn(session, true)
  const kept = write('other', traceScope)
  const first = write('s', otherScope)
  const serials = Array.from({ length: 31 }, () => write('s', traceScope)).reverse()
  db.exec("CREATE TRIGGER stop_trim BEFORE DELETE ON session_prompt_traces BEGIN SELECT RAISE(ABORT, 'stop'); END")
  const latest = store.beginPrompt('s', 'common')
  assert.equal(store.recordPromptTrace('s', traceScope, withCursor(latest)), false)
  assertStoredCursors(db, [...serials, first, kept])
  assert.deepEqual(store.promptTraces('s', traceScope).map(row => row.serial), serials)
  assert.equal(store.promptTraces('s', otherScope)[0].serial, first)
  db.exec('DROP TRIGGER stop_trim')
  assert.equal(store.recordPromptTrace('s', traceScope, withCursor(latest)), true)
  assertStoredCursors(db, [latest, ...serials, kept])
  assert.deepEqual(store.promptTraces('s', traceScope).map(row => row.serial), [latest, ...serials])
  assert.deepEqual(store.promptTraces('s', otherScope), [])
  assert.equal(store.promptTraces('other', traceScope)[0].serial, kept)
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_traces').get().n, 33)
})

test('준비 기록은 시작 14일 뒤 조회에서 빠지고 저장과 세션 정리 때 만료분을 삭제한다', t => {
  const env = isolatedEnv()
  const day = 86_400_000
  let now = Date.parse('2026-12-01T00:00:00.000Z')
  const store = open(env, { now: () => now })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  t.after(() => db.close())
  const count = () => db.prepare('SELECT count(*) AS n FROM session_prompt_traces').get().n
  const write = session => {
    const serial = store.beginPrompt(session, 'common')
    assert.equal(store.recordPromptTrace(session, traceScope, withCursor(serial)), true)
    return serial
  }
  for (const session of ['s', 'other']) store.setCodexPromptOptIn(session, true)
  const first = write('s')
  const other = write('other')
  now += 14 * day - 1
  store.pruneSessions()
  assert.deepEqual(store.promptTraces('s', traceScope).map(row => row.cursor), [withCursor(first).cursor])
  now++
  assert.deepEqual(store.promptTraces('s', traceScope), [])
  assert.equal(count(), 2)
  assertStoredCursors(db, [other, first])
  const latest = write('s')
  assert.equal(count(), 2)
  assertStoredCursors(db, [latest, other])
  store.pruneSessions()
  assert.equal(count(), 1)
  assertStoredCursors(db, [latest])
  now += day
  store.pruneSessions(1)
  assert.equal(count(), 0)
  assertStoredCursors(db, [])
})

test('위치 표가 없는 색인은 읽기 전용 조회와 표 보충 뒤에도 기존 준비 기록의 형태를 지킨다', t => {
  const env = isolatedEnv()
  const old = open(env)
  old.rootKey = 'checkout'
  old.setCodexPromptOptIn('s', true)
  const first = old.beginPrompt('s', 'common')
  const input = traceInput(first, { turnId: 'old-turn' })
  assert.equal(old.recordPromptTrace('s', traceScope, input), true)
  const [original] = old.promptTraces('s', traceScope)
  assert.equal(Object.hasOwn(original, 'cursor'), false)
  old.close()
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  db.exec('DROP TABLE session_prompt_cursors')
  const reader = openPromptTraceStore({ env })
  reader.rootKey = 'checkout'
  assert.deepEqual(reader.promptTraces('s', traceScope), [original])
  reader.close()
  assert.equal(db.prepare("PRAGMA table_list('session_prompt_cursors')").get(), undefined)

  const store = open(env)
  t.after(() => store.close())
  store.rootKey = 'checkout'
  assert.deepEqual(store.promptTraces('s', traceScope), [original])
  assert.equal(store.recordPromptTrace('s', traceScope, { ...input, cursor: 1 }), false)
  assertStoredCursors(db, [])
  const next = store.beginPrompt('s', 'common')
  assert.equal(store.recordPromptTrace('s', traceScope, withCursor(next)), true)
  const [fresh, previous] = store.promptTraces('s', traceScope)
  assert.equal(fresh.cursor, withCursor(next).cursor)
  assert.deepEqual(previous, original)
  assertStoredCursors(db, [next])
})

test('기존 색인에 준비 기록 표를 보충해도 대화별 동의, 최신 요청과 버전이 유지된다', t => {
  const env = isolatedEnv()
  const old = open(env)
  old.rootKey = 'checkout'
  old.setCodexPromptOptIn('s', true)
  const serial = old.beginPrompt('s', 'common')
  old.close()
  const db = new DatabaseSync(storagePaths(env).indexPath)
  const version = db.prepare('PRAGMA user_version').get().user_version
  db.exec('DROP TABLE session_prompt_cursors; DROP TABLE session_prompt_traces; DROP TABLE session_prompt_exclusions')
  db.close()

  const store = open(env)
  t.after(() => store.close())
  store.rootKey = 'checkout'
  assert.equal(store.codexPromptOptIn('s'), true)
  assert.deepEqual(store.promptTraces('s', traceScope), [])
  assert.equal(store.recordPromptTrace('s', traceScope, traceInput(serial)), true)
  const reader = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  t.after(() => reader.close())
  assert.equal(reader.prepare('PRAGMA user_version').get().user_version, version)
  store.setCodexPromptOptIn('s', false)
  store.setCodexPromptOptIn('s', true)
  const excluded = () => reader.prepare('SELECT serial FROM session_prompt_exclusions').all().map(row => row.serial)
  assert.deepEqual(excluded(), [serial])
  store.beginPrompt('s', 'common')
  assert.deepEqual(excluded(), [])
})

test('교정 신호는 범위와 턴의 지문, 종류, 시각, 순서만 보조 색인에 남긴다', () => {
  const env = isolatedEnv()
  const root = 'private/feedback/checkout'
  const session = 'private-feedback-session'
  const turn = 'private-feedback-turn'
  const quote = '이번 교정의 원문 표식'
  const at = '2026-12-01T01:02:03.456Z'
  const store = open(env, { now: () => Date.parse(at) })
  store.rootKey = root
  store.actionRule(session, 'common', () => ({ paused: false, readOnly: true }))
  const saved = store.setFeedbackCue(session, 'common', 'refocus', turn)
  assert.ok(Number.isSafeInteger(saved.serial) && saved.serial > 0)
  for (const invalid of [quote, { cue: 'broaden', quote }, 'refocus ']) {
    assert.equal(store.setFeedbackCue(session, 'common', invalid, turn), null)
  }
  assert.deepEqual(store.feedbackCue(session, 'common', turn), { cue: 'refocus', serial: saved.serial })
  for (const text of [root, session, turn, quote]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, text), false)
  store.close()
  for (const text of [root, session, turn, quote]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, text), false)

  const db = new DatabaseSync(storagePaths(env).indexPath)
  const row = db.prepare('SELECT * FROM session_feedback_cues').get()
  assert.match(row.context_key, /^[a-f0-9]{64}$/)
  assert.match(row.turn_hash, /^[a-f0-9]{64}$/)
  const key = db.prepare('SELECT context_key FROM session_action_rules').get().context_key
  assert.deepEqual({ ...row }, { context_key: key, turn_hash: row.turn_hash, cue: 'refocus', at, serial: saved.serial })
  assert.throws(() => db.prepare('UPDATE session_feedback_cues SET context_key = ?').run(root), /CHECK/)
  assert.throws(() => db.prepare('UPDATE session_feedback_cues SET turn_hash = ?').run(turn), /CHECK/)
  assert.throws(() => db.prepare('UPDATE session_feedback_cues SET cue = ?').run(quote), /CHECK/)
  assert.throws(() => db.prepare('UPDATE session_feedback_cues SET at = ?').run(quote), /CHECK/)
  db.close()
})

test('교정 신호는 폴더, 채널, 세션을 구분하고 읽기 전용에서는 읽거나 바꾸지 않는다', () => {
  const env = isolatedEnv()
  const store = open(env)
  assert.equal(store.setFeedbackCue('s', 'common', 'refocus'), null)
  store.rootKey = 'first'
  assert.equal(store.setFeedbackCue('', 'common', 'refocus'), null)
  assert.equal(store.setFeedbackCue('s', 'unknown', 'refocus'), null)
  const first = store.setFeedbackCue('s', 'common', 'reconsider')
  assert.equal(store.feedbackCue('other', 'common'), null)
  assert.equal(store.feedbackCue('s', 'antigravity'), null)
  const other = store.setFeedbackCue('s', 'antigravity', 'precedence')
  store.rootKey = 'second'
  assert.equal(store.feedbackCue('s', 'common'), null)
  store.setFeedbackCue('s', 'common', null)
  store.rootKey = 'first'
  const reader = open(env, { readOnly: true })
  reader.rootKey = 'first'
  assert.equal(reader.feedbackCue('s', 'common'), null)
  assert.equal(reader.setFeedbackCue('s', 'common', 'broaden'), null)
  reader.clearFeedbackCue('s', 'common')
  reader.setFeedbackCue('s', 'common', null)
  reader.close()
  assert.deepEqual(store.feedbackCue('s', 'common'), first)
  store.setFeedbackCue('s', 'common', null)
  assert.equal(store.feedbackCue('s', 'common'), null)
  assert.deepEqual(store.feedbackCue('s', 'antigravity'), other)
  store.close()
})

test('교정 신호는 같은 시각에도 최신 한 건만 두고 조회와 종료에 턴 번호가 정확히 맞아야 한다', () => {
  const env = isolatedEnv()
  const now = () => Date.parse('2026-12-01T00:00:00.000Z')
  const store = open(env, { now })
  store.rootKey = 'checkout'
  const set = (cue, turn) => store.setFeedbackCue('s', 'common', cue, turn)
  const read = turn => store.feedbackCue('s', 'common', turn)
  const clear = turn => store.clearFeedbackCue('s', 'common', turn)
  const first = set('refocus', 'first')
  const repeated = set('refocus', 'first')
  const next = set('broaden', 0)
  assert.ok(first.serial < repeated.serial && repeated.serial < next.serial)
  for (const turn of ['first', '0', 1, null]) {
    assert.equal(read(turn), null)
    clear(turn)
  }
  assert.deepEqual(read(0), { cue: 'broaden', serial: next.serial })
  assert.deepEqual(read(0), next)
  clear(0)
  assert.equal(read(0), null)
  assert.equal(read('first'), null)
  const withoutTurn = set('reconsider')
  assert.ok(withoutTurn.serial > next.serial)
  assert.equal(read('first'), null)
  clear('first')
  for (const turn of ['', ' ', false, {}, -1, 1.5]) {
    assert.equal(set('refocus', turn), null)
    assert.equal(read(turn), null)
    clear(turn)
  }
  assert.deepEqual(read(), withoutTurn)
  clear()
  assert.equal(read(), null)
  set('precedence', 'second')
  set(null, 'different')
  assert.equal(read('second'), null)
  set('refocus', 'third')
  set(null)
  assert.equal(read('third'), null)
  store.close()
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_feedback_cues').get().n, 0)
  db.close()
})

test('교정 신호는 설정 시각부터 10분까지 유효하고 조회해도 연장되지 않는다', () => {
  const env = isolatedEnv()
  const start = Date.parse('2026-12-01T00:00:00.000Z')
  let now = start
  const store = open(env, { now: () => now })
  store.rootKey = 'checkout'
  const first = store.setFeedbackCue('s', 'common', 'refocus')
  now = start - 1
  assert.equal(store.feedbackCue('s', 'common'), null)
  now = start + 600_000
  store.pruneSessions(1)
  assert.deepEqual(store.feedbackCue('s', 'common'), first)
  const fresh = store.setFeedbackCue('other', 'common', 'broaden')
  now += 1
  assert.equal(store.feedbackCue('s', 'common'), null)
  store.pruneSessions()
  assert.deepEqual(store.feedbackCue('other', 'common'), fresh)
  store.close()
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  assert.deepEqual(db.prepare('SELECT serial FROM session_feedback_cues').all().map(row => row.serial), [fresh.serial])
  db.close()
})

test('행동 조건은 두 값만 복원하고 요청의 읽기 전용 종료를 콜백에 맡긴다', () => {
  const env = isolatedEnv()
  const root = 'private/project/checkout'
  const session = 'private-action-session'
  const quote = '이번 요청의 원문 표식'
  let store = open(env)
  store.rootKey = root
  const action = update => store.actionRule(session, 'common', update)
  assert.equal(action(), null)
  const both = action(previous => {
    assert.equal(previous, null)
    return { paused: true, readOnly: true, quote, path: root }
  })
  assert.ok(Number.isSafeInteger(both.serial))
  assert.deepEqual(both, { paused: true, readOnly: true, serial: both.serial })
  store.close()
  for (const text of [root, session, quote]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, text), false)

  store = open(env)
  store.rootKey = root
  assert.deepEqual(action(), both)
  assert.deepEqual(action(previous => {
    assert.deepEqual(previous, { paused: true, readOnly: true })
    previous.readOnly = false
    return null
  }), both)
  const paused = action(previous => {
    assert.deepEqual(previous, { paused: true, readOnly: true })
    return { ...previous, readOnly: false }
  })
  assert.ok(paused.serial > both.serial)
  assert.deepEqual(action(), { paused: true, readOnly: false, serial: paused.serial })
  assert.equal(action(() => ({ paused: false, readOnly: false })), null)
  assert.equal(action(), null)
  const request = action(() => ({ paused: false, readOnly: true }))
  assert.ok(request.serial > paused.serial)
  action(previous => previous)
  assert.deepEqual(store.ruleChanges(session, 'common').map(row => row.kind),
    ['paused', 'readOnlyStarted', 'readOnlyEnded', 'resumed', 'readOnlyStarted'])
  store.clearActionRule(session, 'common')
  assert.equal(action(), null)
  assert.deepEqual(store.ruleChanges(session, 'common'), [])
  store.close()
})

test('행동 조건은 저장소, 채널, 세션별로 나뉘며 읽기 전용이거나 범위가 빠지면 건드리지 않는다', () => {
  const env = isolatedEnv()
  const store = open(env)
  const skip = () => assert.fail('범위가 없는 호출이나 읽기 전용은 콜백도 실행하지 않는다')
  assert.equal(store.actionRule('s', 'common', skip), null)
  store.rootKey = 'first'
  assert.equal(store.actionRule('', 'common', skip), null)
  assert.equal(store.actionRule('s', 'unknown', skip), null)
  const pause = () => ({ paused: true, readOnly: false })
  const first = store.actionRule('s', 'common', pause)
  assert.equal(store.actionRule('other', 'common'), null)
  assert.equal(store.actionRule('s', 'antigravity'), null)
  assert.deepEqual(store.ruleChanges('other', 'common'), [])
  assert.deepEqual(store.ruleChanges('s', 'antigravity'), [])
  const other = store.actionRule('s', 'antigravity', () => ({ paused: false, readOnly: true }))
  store.rootKey = 'second'
  assert.equal(store.actionRule('s', 'common'), null)
  assert.deepEqual(store.ruleChanges('s', 'common'), [])
  store.clearActionRule('s', 'common')
  store.rootKey = 'first'
  const reader = open(env, { readOnly: true })
  reader.rootKey = 'first'
  assert.equal(reader.actionRule('s', 'common'), null)
  assert.equal(reader.actionRule('s', 'common', skip), null)
  assert.deepEqual(reader.ruleChanges('s', 'common'), [])
  reader.clearActionRule('s', 'common')
  reader.close()
  assert.deepEqual(store.actionRule('s', 'common'), first)
  assert.deepEqual(store.ruleChanges('s', 'common').map(row => row.kind), ['paused'])
  store.clearActionRule('s', 'common')
  assert.deepEqual(store.actionRule('s', 'antigravity'), other)
  assert.deepEqual(store.ruleChanges('s', 'antigravity').map(row => row.kind), ['readOnlyStarted'])
  store.close()
})

test('행동 조건 변경에 실패하면 같은 거래의 변경을 되돌리고 직전 판을 지킨다', () => {
  const store = open(isolatedEnv())
  store.rootKey = 'checkout'
  const action = update => store.actionRule('s', 'common', update)
  const first = action(() => ({ paused: true, readOnly: false }))
  store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max: 2 } }))
  const workers = store.workerRule('s', 'common')
  const history = store.ruleChanges('s', 'common')
  assert.deepEqual(history.map(row => row.kind), ['paused', 'workerMax'])
  assert.throws(() => action(() => {
    store.clearWorkerRule('s', 'common')
    throw new Error('판정 중단')
  }), /판정 중단/)
  assert.deepEqual(store.workerRule('s', 'common'), workers)
  for (const value of [{ paused: 1, readOnly: false }, { paused: false }, Promise.resolve(null)]) {
    assert.throws(() => action(() => value), { code: 'INVALID_INPUT' })
  }
  assert.deepEqual(action(), first)
  assert.deepEqual(store.ruleChanges('s', 'common'), history)
  store.clearActionRule('s', 'common')
  assert.deepEqual(store.workerRule('s', 'common'), workers)
  assert.deepEqual(store.ruleChanges('s', 'common'), history.slice(1))
  action(() => ({ paused: true, readOnly: false }))
  store.clearWorkerRule('s', 'common')
  assert.deepEqual(store.ruleChanges('s', 'common').map(row => row.kind), ['paused'])
  store.close()
})

test('행동 조건은 미래 시각에 적용되지 않고 유지해도 기록 후 30일에 만료된다', () => {
  const env = isolatedEnv()
  const start = Date.parse('2026-10-01T00:00:00.000Z')
  let now = start
  const store = open(env, { now: () => now })
  store.rootKey = 'checkout'
  const action = update => store.actionRule('s', 'common', update)
  const first = action(() => ({ paused: false, readOnly: true }))
  now = start - 1
  assert.equal(action(), null)
  assert.deepEqual(store.ruleChanges('s', 'common'), [])
  now = start + 30 * 86_400_000 - 1
  store.pruneSessions(1)
  assert.deepEqual(action(() => null), first)
  assert.deepEqual(store.ruleChanges('s', 'common').map(row => row.kind), ['readOnlyStarted'])
  now += 1
  assert.equal(action(), null)
  assert.deepEqual(store.ruleChanges('s', 'common'), [])
  assert.equal(action(previous => { assert.equal(previous, null); return null }), null)
  store.pruneSessions()
  store.close()
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_action_rules').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_rule_changes').get().n, 0)
  db.close()
})

test('자원 지시는 명시한 종류만 철회하고 요청한 조회에만 보이며 일반 조건과 변동 이력을 바꾸지 않는다', t => {
  const store = open(isolatedEnv())
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const resource = patch => store.resourceRules('s', 'common', patch)
  const read = options => store.sessionRules('s', 'common', options)
  const options = { previousBound: 'max', includePrompt: true }
  for (const max of [4, 2]) store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max } }))
  store.actionRule('s', 'common', () => ({ paused: false, readOnly: true }))
  store.beginPrompt('s', 'common')
  const before = read()
  const extended = read(options)
  assert.ok(!Object.hasOwn(before, 'resources'))
  assert.equal(resource(), null)
  assert.deepEqual(read({ includeResources: true }), { ...before, resources: null })
  const both = resource({ serialHeavy: true, entitlement: true })
  for (const serial of [both.serialHeavy, both.entitlement]) assert.ok(Number.isSafeInteger(serial) && serial > 0)
  assert.deepEqual(read({ ...options, includeResources: true }), { ...extended, resources: both })
  assert.deepEqual(read(), before)
  for (const includeResources of [undefined, false, 1, 'true']) assert.deepEqual(read({ includeResources }), before)
  assert.deepEqual(read(Object.create({ includeResources: true })), before)
  const repeated = resource({ serialHeavy: true })
  assert.ok(repeated.serialHeavy > both.serialHeavy)
  assert.equal(repeated.entitlement, both.entitlement)
  const remaining = { serialHeavy: null, entitlement: both.entitlement }
  assert.deepEqual(resource({ serialHeavy: false }), remaining)
  assert.deepEqual(read({ includeResources: true }), { ...before, resources: remaining })
  const renewed = resource({ serialHeavy: true })
  assert.ok(renewed.serialHeavy > repeated.serialHeavy)
  assert.deepEqual(resource({ entitlement: false }), { serialHeavy: renewed.serialHeavy, entitlement: null })
  assert.equal(resource({ serialHeavy: false }), null)
  assert.deepEqual(read(options), extended)
  assert.deepEqual(store.ruleChanges('s', 'common'), before.changes)
})

test('자원 지시는 잘못된 입력 전체를 거부하고 원문, 경로, 계정, 수치를 보관하지 않는다', t => {
  const env = isolatedEnv()
  const root = 'private/resource/checkout'
  const session = 'private-resource-session'
  const prompt = '저장하지 않을 자원 조건 원문'
  const account = 'private-resource-account'
  const quota = 718_426_953_075_619
  const store = open(env)
  t.after(() => store.close())
  store.rootKey = root
  const resource = patch => store.resourceRules(session, 'common', patch)
  const first = resource({ serialHeavy: true })
  assert.ok(Number.isSafeInteger(first.serialHeavy) && first.serialHeavy > 0)
  assert.deepEqual(first, { serialHeavy: first.serialHeavy, entitlement: null })
  for (const invalid of [
    true, [], prompt, { serialHeavy: 1 }, { entitlement: 'true' }, { entitlement: null },
    { serialHeavy: false, unknown: true }, Object.create({ entitlement: true }),
    { serialHeavy: false, entitlement: quota }, { entitlement: true, prompt, path: root, account, quota },
  ]) {
    assert.throws(() => resource(invalid), { code: 'INVALID_INPUT' })
    assert.deepEqual(resource(), first)
  }
  const reopened = open(env)
  t.after(() => reopened.close())
  reopened.rootKey = root
  assert.deepEqual(reopened.resourceRules(session, 'common'), first)
  const integer = Buffer.alloc(8)
  integer.writeBigInt64BE(BigInt(quota))
  for (const value of [root, session, prompt, account, String(quota), integer]) {
    assert.equal(bytesContain(env.EGDESK_DATA_DIR, value), false)
  }
})

test('자원 지시는 폴더, 세션, 채널로 구분하고 해당 행동 조건을 초기화할 때만 함께 지운다', t => {
  const env = isolatedEnv()
  const store = open(env)
  t.after(() => store.close())
  const set = { serialHeavy: true, entitlement: true }
  const read = (id = 's', channel = 'common') => store.resourceRules(id, channel)
  assert.equal(store.resourceRules('s', 'common', set), null)
  store.rootKey = ' '
  assert.equal(store.resourceRules('s', 'common', set), null)
  store.rootKey = 'first'
  for (const id of ['', '\u200b', 'x'.repeat(201), 42]) assert.equal(store.resourceRules(id, 'common', set), null)
  assert.equal(store.resourceRules('s', 'unknown', set), null)
  const first = store.resourceRules('s', 'common', set)
  assert.equal(read('other'), null)
  assert.equal(read('s', 'antigravity'), null)
  const other = store.resourceRules('other', 'common', set)
  const agy = store.resourceRules('s', 'antigravity', set)
  store.rootKey = 'second'
  assert.equal(read(), null)
  const second = store.resourceRules('s', 'common', set)
  assert.ok(first && other && agy && second)
  store.rootKey = 'first'
  const reader = open(env, { readOnly: true })
  t.after(() => reader.close())
  reader.rootKey = 'first'
  assert.equal(reader.resourceRules('s', 'common'), null)
  assert.equal(reader.resourceRules('s', 'common', { serialHeavy: false }), null)
  assert.equal(reader.sessionRules('s', 'common', { includeResources: true }), null)
  reader.clearActionRule('s', 'common')
  store.clearWorkerRule('s', 'common')
  assert.deepEqual(read(), first)
  store.clearActionRule('s', 'common')
  assert.equal(read(), null)
  assert.deepEqual(read('other'), other)
  assert.deepEqual(read('s', 'antigravity'), agy)
  store.rootKey = 'second'
  assert.deepEqual(read(), second)
})

test('자원 지시는 다시 설정한 종류만 갱신하며 조회로 연장되지 않고 각각 30일에 만료되고 정리된다', t => {
  const day = 86_400_000
  const start = Date.parse('2026-10-01T00:00:00.000Z')
  let now = start
  const store = open(isolatedEnv(), { now: () => now })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const resource = patch => store.resourceRules('s', 'common', patch)
  const first = resource({ serialHeavy: true, entitlement: true })
  now = start - 1
  assert.equal(resource(), null)
  now = start + day
  const renewed = resource({ entitlement: true })
  assert.ok(renewed.entitlement > first.entitlement)
  assert.equal(renewed.serialHeavy, first.serialHeavy)
  now = start + 30 * day - 1
  store.pruneSessions(1)
  assert.deepEqual(resource(null), renewed)
  assert.deepEqual(resource({}), renewed)
  const remaining = { serialHeavy: null, entitlement: renewed.entitlement }
  now += 1
  assert.deepEqual(resource(), remaining)
  store.pruneSessions()
  // 정리 전에는 유효했던 시각으로 돌아가도 삭제한 판은 다시 나타나지 않는다.
  now -= 1
  assert.deepEqual(resource(), remaining)
  now = start + 31 * day - 1
  assert.deepEqual(resource(), remaining)
  now += 1
  assert.equal(resource(), null)
  store.pruneSessions()
  now -= 1
  assert.equal(resource(), null)
})

test('자원 지시에서 크레딧 금지와 전환은 서로 교체하고 둘을 함께 켜는 변경은 통째로 거부한다', t => {
  const store = open(isolatedEnv())
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const resource = patch => store.resourceRules('s', 'common', patch)
  const plan = resource({ serialHeavy: true, entitlement: true })
  const { serialHeavy } = plan
  assert.ok(serialHeavy && plan.entitlement)
  assert.deepEqual(resource({ creditHold: false }), plan)
  assert.throws(() => resource({ serialHeavy: false, entitlement: true, creditHold: true }), { code: 'INVALID_INPUT' })
  assert.deepEqual(resource(), plan)
  const held = resource({ creditHold: true })
  assert.ok(Number.isSafeInteger(held.creditHold) && held.creditHold > 0)
  assert.deepEqual(held, { serialHeavy, entitlement: null, creditHold: held.creditHold })
  for (const invalid of [{ serialHeavy: false, creditHold: true, entitlement: true }, { creditHold: 0 }, { creditHold: 'false' }]) {
    assert.throws(() => resource(invalid), { code: 'INVALID_INPUT' })
    assert.deepEqual(resource(), held)
  }
  assert.deepEqual(resource({ entitlement: false }), held)
  const switched = resource({ entitlement: true })
  assert.ok(Number.isSafeInteger(switched.entitlement) && switched.entitlement > 0)
  assert.deepEqual(switched, { serialHeavy, entitlement: switched.entitlement })
  assert.deepEqual(resource({ entitlement: false }), { serialHeavy, entitlement: null })
  resource({ entitlement: true })
  assert.ok(resource({ entitlement: false, creditHold: true }).creditHold)
  assert.deepEqual(resource({ creditHold: false }), { serialHeavy, entitlement: null })
  assert.deepEqual(store.ruleChanges('s', 'common'), [])
})

test('자원 지시의 크레딧 금지는 작업 재개 후에도 남고 철회해도 이전 전환 조건이 되살아나지 않는다', t => {
  const env = isolatedEnv()
  const first = open(env)
  first.rootKey = 'checkout'
  let held
  try {
    first.resourceRules('s', 'common', { entitlement: true })
    first.actionRule('s', 'common', () => ({ paused: true, readOnly: false }))
    held = first.resourceRules('s', 'common', { creditHold: true })
    assert.ok(Number.isSafeInteger(held.creditHold) && held.creditHold > 0)
    assert.deepEqual(held, { serialHeavy: null, entitlement: null, creditHold: held.creditHold })
  } finally { first.close() }
  const store = open(env)
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const read = () => store.sessionRules('s', 'common', { includeResources: true })
  assert.equal(read().action.paused, true)
  assert.deepEqual(read().resources, held)
  store.beginPrompt('s', 'common')
  store.actionRule('s', 'common', () => ({ paused: false, readOnly: false }))
  const ordinary = store.sessionRules('s', 'common')
  assert.equal(ordinary.action, null)
  assert.deepEqual(ordinary.changes.map(row => row.kind), ['paused', 'resumed'])
  assert.ok(!Object.hasOwn(ordinary, 'resources'))
  assert.deepEqual(read(), { ...ordinary, resources: held })
  assert.equal(store.resourceRules('s', 'common', { creditHold: false }), null)
  assert.deepEqual(read(), { ...ordinary, resources: null })
})

test('자원 지시의 크레딧 금지와 초기화는 같은 폴더·세션·채널에만 적용한다', t => {
  const store = open(isolatedEnv())
  t.after(() => store.close())
  const resource = (patch, id = 's', channel = 'common') => store.resourceRules(id, channel, patch)
  const forbid = { creditHold: true }
  store.rootKey = 'first'
  const held = resource(forbid)
  assert.ok(held.creditHold)
  assert.equal(resource(null, 'other'), null)
  assert.equal(resource(null, 's', 'antigravity'), null)
  assert.ok(resource({ entitlement: true }, 'other').entitlement)
  assert.deepEqual(resource(), held)
  const other = resource(forbid, 'other')
  assert.ok(resource({ entitlement: true }, 's', 'antigravity').entitlement)
  assert.deepEqual(resource(), held)
  const agy = resource(forbid, 's', 'antigravity')
  store.rootKey = 'second'
  assert.equal(resource(), null)
  assert.ok(resource({ entitlement: true }).entitlement)
  const second = resource(forbid)
  assert.ok(other.creditHold && agy.creditHold && second.creditHold)
  store.rootKey = 'first'
  store.clearWorkerRule('s', 'common')
  assert.deepEqual(resource(), held)
  store.clearActionRule('s', 'common')
  assert.equal(resource(), null)
  assert.deepEqual(resource(null, 'other'), other)
  assert.deepEqual(resource(null, 's', 'antigravity'), agy)
  store.rootKey = 'second'
  assert.deepEqual(resource(), second)
})

test('자원 지시의 크레딧 금지는 마지막 금지 시점부터 30일이 지나면 직렬 조건과 별도로 만료되고 정리된다', t => {
  const day = 86_400_000
  const start = Date.parse('2026-10-01T00:00:00.000Z')
  let now = start
  const store = open(isolatedEnv(), { now: () => now })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const resource = patch => store.resourceRules('s', 'common', patch)
  const first = resource({ creditHold: true })
  now = start - 1
  assert.equal(resource(), null)
  now = start + day
  const renewed = resource({ creditHold: true })
  assert.ok(renewed.creditHold > first.creditHold)
  now += day
  const { serialHeavy } = resource({ serialHeavy: true })
  assert.ok(serialHeavy)
  now = start + 31 * day - 1
  store.pruneSessions(1)
  assert.deepEqual(resource({ entitlement: false }), { ...renewed, serialHeavy })
  now += 1
  const remaining = { serialHeavy, entitlement: null }
  assert.deepEqual(resource(), remaining)
  store.pruneSessions()
  now -= 1
  assert.deepEqual(resource(), remaining, '정리한 금지는 만료 직전 시각으로 되돌려도 다시 나타나지 않는다')
})

test('Codex 속도만 바꾸면 직렬·크레딧 조건이 유지되고 새 구독 전환 지시는 앞선 속도를 대체한다', t => {
  const store = open(isolatedEnv())
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const resource = patch => store.resourceRules('s', 'common', patch)
  const speed = codexTier => resource({ codexTier })
  const plan = resource({ serialHeavy: true, entitlement: true })
  const standard = speed('standard')
  const serial = standard.codexTier.serial
  assert.ok(Number.isSafeInteger(serial) && serial > 0)
  assert.deepEqual(standard, { ...plan, codexTier: { mode: 'standard', serial } })
  assert.deepEqual(store.sessionRules('s', 'common', { includeResources: true }).resources, standard)
  assert.deepEqual(speed(null), plan)
  const held = resource({ creditHold: true })
  const fast = speed('fast')
  assert.ok(fast.codexTier.serial > serial)
  assert.deepEqual(fast, { ...held, codexTier: { mode: 'fast', serial: fast.codexTier.serial } })
  const replaced = speed('standard')
  assert.ok(replaced.codexTier.serial > fast.codexTier.serial)
  assert.deepEqual(replaced, { ...held, codexTier: { mode: 'standard', serial: replaced.codexTier.serial } })
  assert.throws(() => resource({ entitlement: true, codexTier: 'fast' }), { code: 'INVALID_INPUT' })
  assert.deepEqual(resource(), replaced)
  assert.deepEqual(speed(null), held)
  speed('fast')
  const next = resource({ entitlement: true })
  assert.ok(next.entitlement > plan.entitlement)
  assert.deepEqual(next, { serialHeavy: plan.serialHeavy, entitlement: next.entitlement })
  assert.deepEqual(resource(), next)
  assert.deepEqual(store.sessionRules('s', 'common'), { worker: null, action: null, changes: [] })
})

test('Codex 속도는 별도 표에서 같은 범위에만 복원하고 잘못된 변경과 원문을 남기지 않는다', t => {
  const env = isolatedEnv()
  const root = 'private/tier/checkout'
  const id = 'private-tier-session'
  const prompt = '저장하지 않을 속도 변경 원문'
  const first = open(env)
  first.rootKey = root
  const saved = first.resourceRules(id, 'common', { codexTier: 'fast' })
  first.close()
  assert.deepEqual(saved, { serialHeavy: null, entitlement: null, codexTier: { mode: 'fast', serial: saved.codexTier.serial } })
  const store = open(env)
  t.after(() => store.close())
  store.rootKey = root
  const resource = patch => store.resourceRules(id, 'common', patch)
  assert.deepEqual(resource(), saved)
  for (const codexTier of [true, false, undefined, 'Standard', 'other', { mode: 'fast' }]) {
    assert.throws(() => resource({ creditHold: true, codexTier }), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => resource({ codexTier: 'standard', prompt }), { code: 'INVALID_INPUT' })
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  t.after(() => db.close())
  const rows = db.prepare('SELECT * FROM session_codex_tiers').all()
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0]).sort(), ['at', 'context_key', 'mode', 'serial'])
  assert.match(rows[0].context_key, /^[a-f0-9]{64}$/)
  assert.deepEqual({ mode: rows[0].mode, serial: rows[0].serial }, saved.codexTier)
  for (const value of [root, id, prompt]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, value), false)
  assert.equal(store.resourceRules(id, 'antigravity'), null)
  assert.equal(store.resourceRules('other', 'common'), null)
  store.rootKey = 'second'
  assert.equal(resource(), null)
  const other = resource({ codexTier: 'standard' })
  store.rootKey = root
  store.clearWorkerRule(id, 'common')
  assert.deepEqual(resource(), saved)
  store.clearActionRule(id, 'common')
  assert.equal(resource(), null)
  store.rootKey = 'second'
  assert.deepEqual(resource(), other)
  assert.equal(resource({ codexTier: null }), null)
})

test('Codex 속도는 마지막 지정부터 30일 뒤 만료되고 별도 크레딧 금지를 지우지 않는다', t => {
  const day = 86_400_000
  const start = Date.parse('2026-10-01T00:00:00.000Z')
  let now = start
  const store = open(isolatedEnv(), { now: () => now })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const resource = patch => store.resourceRules('s', 'common', patch)
  resource({ codexTier: 'fast' })
  now += day
  const standard = resource({ codexTier: 'standard' })
  now -= 1
  assert.equal(resource(), null)
  now = start + 2 * day
  const both = resource({ creditHold: true })
  assert.deepEqual(both.codexTier, standard.codexTier)
  now = start + 31 * day - 1
  store.pruneSessions(1)
  assert.deepEqual(resource(), both)
  now += 1
  const held = { serialHeavy: null, entitlement: null, creditHold: both.creditHold }
  assert.deepEqual(resource(), held)
  store.pruneSessions()
  now -= 1
  assert.deepEqual(resource(), held)
})

const deadlineStart = Date.parse('2026-12-01T01:02:03.456Z')
const deadlineTime = (offset = 0) => new Date(deadlineStart + offset).toISOString()
const deadlineTtl = 30 * 86_400_000

const recoveryNow = 3_600_000
const recoverySource = { scope: traceScope, proof: traceDigest('보관하지 않을 복구 근거 원문') }
const recoveryDeadline = { at: deadlineTime(), until: deadlineTime(86_400_000), remaining: 0 }
const recoveryTier = { at: deadlineTime(1000), mode: 'standard' }
const recoveryInput = () => ({ ...recoverySource, deadline: { ...recoveryDeadline }, tier: { ...recoveryTier } })

function recoveryFixture(t) {
  const env = isolatedEnv()
  const root = 'private/recovery/checkout'
  let offset = 0
  const clock = ms => { offset = ms }
  const connect = (readOnly = false) => {
    const store = open(env, { readOnly, now: () => deadlineStart + offset })
    store.rootKey = root
    t.after(() => store.close())
    return store
  }
  const store = connect()
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  const key = id => traceDigest(JSON.stringify([root, 'common', id]))
  const fence = id => db.prepare('SELECT * FROM session_condition_fences WHERE context_key = ?').get(key(id))
  // 구버전에서 준비한 두 질문을 재현한다. 나머지 이력은 그대로 두고 새 표의 해당 대화 행만 비운다.
  const seed = (id, { legacy = false, latestScope = traceScope, beforeUpgrade } = {}) => {
    clock(0)
    store.setCodexPromptOptIn(id, true)
    if (legacy) db.prepare('DELETE FROM dev_wiki_meta WHERE key = ?').run('codex-prompt-since:' + key(id))
    const prepare = scope => {
      const serial = store.beginPrompt(id, 'common')
      assert.equal(store.recordPromptTrace(id, scope, withCursor(serial)), true)
      return serial
    }
    prepare(traceScope)
    clock(1000)
    const serial = prepare(latestScope)
    beforeUpgrade?.(serial)
    db.prepare('DELETE FROM session_condition_fences WHERE context_key = ?').run(key(id))
    clock(recoveryNow)
    assert.equal(store.sessionRules(id, 'common', { includePrompt: true }).promptSerial, null)
    return serial
  }
  const recover = (id, input = recoveryInput()) => store.recoverSessionConditions(id, input)
  return { env, root, store, db, key, fence, clock, connect, seed, recover }
}

test('대화 조건 복구는 원래 두 발화 시각과 잔량을 지키고 질문, 권한, 비용, 위키를 건드리지 않는다', t => {
  const { env, root, store, db, key, fence, seed, recover, connect } = recoveryFixture(t)
  const id = 'private-recovery-session'
  store.putSeedPages([rule()], { catalogVersion: 1 })
  seed(id, { beforeUpgrade() {
    store.workerRule(id, 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max: 2 } }))
    store.resourceRules(id, 'common', { serialHeavy: true, creditHold: true })
  } })
  const foreign = store.resourceRules(id, 'antigravity', { entitlement: true })
  const other = store.resourceRules('other', 'common', { codexTier: 'fast' })
  const protectedRows = () => [
    'session_prompt_heads', 'session_prompt_traces', 'session_prompt_cursors', 'session_prompt_exclusions',
    'session_worker_rules', 'session_action_rules', 'session_rule_changes', 'session_resource_rules', 'session_credit_holds',
    'dev_wiki_meta', 'session_deliveries', 'decision_ledger', 'turn_feedback',
  ].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
  const pages = store.listPages()
  const before = protectedRows()
  const resources = store.resourceRules(id, 'common')
  assert.ok(resources.serialHeavy && resources.creditHold)
  assert.equal(fence(id), undefined)
  assert.deepEqual(recover(id), { deadline: true, tier: true })
  const peer = connect()
  const { current, previous } = peer.deadlineRules(id, 'common')
  assert.ok(current.serial > 0)
  assert.deepEqual(current, { serial: current.serial, ...recoveryDeadline })
  assert.equal(previous, null)
  const { codexTier } = peer.resourceRules(id, 'common')
  assert.ok(codexTier.serial > 0)
  assert.deepEqual(peer.resourceRules(id, 'common'), { ...resources, codexTier: { mode: 'standard', serial: codexTier.serial } })
  assert.equal(db.prepare('SELECT at FROM session_codex_tiers WHERE context_key = ?').get(key(id)).at, recoveryTier.at)
  assert.deepEqual({ ...fence(id) }, { context_key: key(id), at: deadlineTime(recoveryNow),
    scope_hash: recoverySource.scope, proof_hash: recoverySource.proof })
  assert.deepEqual(peer.resourceRules(id, 'antigravity'), foreign)
  assert.deepEqual(peer.resourceRules('other', 'common'), other)
  assert.deepEqual(protectedRows(), before)
  assert.deepEqual(peer.listPages(), pages)
  for (const raw of [id, root, '보관하지 않을 복구 근거 원문']) assert.equal(bytesContain(env.EGDESK_DATA_DIR, raw), false)
})

test('대화 조건 복구는 명시한 한 종류만 저장하고 다른 종류나 새 근거로 다시 복구하지 않는다', t => {
  const { store, seed, recover, fence } = recoveryFixture(t)
  for (const remaining of [null, 100]) {
    const id = 'deadline-' + remaining
    seed(id, { legacy: true })
    assert.equal(store.codexPromptSince(id), 'legacy')
    const deadline = { ...recoveryDeadline, until: deadlineTime(deadlineTtl), remaining }
    assert.deepEqual(recover(id, { ...recoverySource, deadline }), { deadline: true, tier: false })
    const { current } = store.deadlineRules(id, 'common')
    assert.deepEqual(current, { serial: current.serial, ...deadline })
    assert.equal(store.resourceRules(id, 'common'), null)
    assert.equal(recover(id, { ...recoverySource, tier: recoveryTier }), null)
  }
  seed('tier')
  assert.deepEqual(recover('tier', { ...recoverySource, tier: recoveryTier }), { deadline: false, tier: true })
  assert.equal(store.deadlineRules('tier', 'common').current, null)
  assert.equal(store.resourceRules('tier', 'common').codexTier.mode, 'standard')
  const first = fence('tier')
  assert.equal(recover('tier', { ...recoveryInput(), proof: 'f'.repeat(64) }), null)
  assert.deepEqual(fence('tier'), first)
  assert.equal(store.resourceRules('tier', 'common', { codexTier: null }), null)
  assert.equal(recover('tier'), null)
  assert.equal(store.resourceRules('tier', 'common'), null)
})

test('조건 복구는 상속 필드와 접근자를 거부하고 잘못된 구조, 지문, 기간은 한 건도 남기지 않는다', t => {
  const { store, seed, fence } = recoveryFixture(t)
  seed('s')
  const input = recoveryInput()
  const { deadline, tier } = input
  let reads = 0
  const accessor = (target, key) => Object.defineProperty({ ...target }, key, {
    get() { reads++; return target[key] },
  })
  const noncanonical = ['2026-12-01T01:02:03Z', '2026-12-01T01:02:03.456+00:00',
    '2026-02-30T01:02:03.456Z', '2026-12-01T24:00:00.000Z', 'bad', deadlineStart]
  const badHashes = [undefined, null, [traceScope], 'a'.repeat(63), 'F'.repeat(64), 'g'.repeat(64), traceScope + '\0']
  const invalid = [
    null, undefined, true, [], {}, Object.create(input), recoverySource, { deadline, tier },
    { ...input, channel: 'antigravity' }, { ...input, [Symbol('extra')]: true }, accessor(input, 'proof'),
    Object.defineProperty({ ...input }, 'extra', { value: true }),
    ...badHashes.flatMap(hash => [{ ...input, scope: hash }, { ...input, proof: hash }]),
    ...[null, undefined, [], Object.create(deadline), accessor(deadline, 'at'), { ...deadline, serial: 1 },
      { at: deadline.at, until: deadline.until }, { ...deadline, until: deadline.at }, { ...deadline, until: null },
      { ...deadline, until: deadlineTime(deadlineTtl + 1) },
      ...[undefined, -1, 101, 1.5, '1', false, NaN].map(remaining => ({ ...deadline, remaining })),
      ...noncanonical.flatMap(value => [{ ...deadline, at: value }, { ...deadline, until: value }]),
    ].map(deadline => ({ ...input, deadline })),
    ...[null, undefined, [], Object.create(tier), accessor(tier, 'mode'), { ...tier, creditHold: false },
      { mode: 'standard' }, { at: tier.at }, { ...tier, mode: 'fast' }, { ...tier, mode: 'Standard' },
      ...noncanonical.map(at => ({ ...tier, at })),
    ].map(tier => ({ ...input, tier })),
  ]
  for (const [index, value] of invalid.entries()) {
    assert.throws(() => store.recoverSessionConditions('s', value), { code: 'INVALID_INPUT' }, 'invalid input ' + index)
  }
  assert.equal(reads, 0)
  assert.equal(fence('s'), undefined)
  assert.equal(store.deadlineRules('s', 'common').current, null)
  assert.equal(store.resourceRules('s', 'common'), null)
})

test('조건 복구는 같은 폴더와 대화의 동의, 해당 프로필의 최신 준비 기록이 모두 있어야 한다', t => {
  const { store, key, db, root, seed, recover, fence, connect } = recoveryFixture(t)
  seed('valid')
  assert.equal(connect(true).recoverSessionConditions('valid', recoveryInput()), null)
  for (const id of [null, '', ' ', '\u200b', 'unknown']) assert.equal(recover(id), null)
  for (const folder of ['', 'other']) {
    store.rootKey = folder
    assert.equal(recover('valid'), null)
  }
  store.rootKey = root
  assert.equal(recover('valid', { ...recoveryInput(), scope: 'c'.repeat(64) }), null)
  store.setCodexPromptOptIn('empty', true)
  assert.equal(recover('empty'), null)
  seed('switched', { latestScope: 'c'.repeat(64) })
  assert.equal(store.promptTraces('switched', traceScope).length, 1)
  assert.equal(recover('switched'), null)
  const latest = seed('gap')
  db.prepare('DELETE FROM session_prompt_traces WHERE context_key = ? AND serial = ?').run(key('gap'), latest)
  assert.equal(store.promptTraces('gap', traceScope).length, 1)
  assert.equal(recover('gap'), null)
  seed('off')
  db.prepare('DELETE FROM dev_wiki_meta WHERE key = ?').run('codex-prompt:' + key('off'))
  assert.equal(recover('off'), null)
  seed('bad-stamp')
  for (const stamp of ['invalid', deadlineTime(recoveryNow + 1)]) {
    db.prepare('UPDATE dev_wiki_meta SET value = ? WHERE key = ?').run(stamp, 'codex-prompt-since:' + key('bad-stamp'))
    assert.equal(recover('bad-stamp'), null)
  }
  for (const id of ['valid', 'empty', 'switched', 'gap', 'off', 'bad-stamp']) assert.equal(fence(id), undefined)
  assert.deepEqual(recover('valid'), { deadline: true, tier: true })
})

test('정규 시각이어도 동의 전, 미래, 만료, 30일 지난 조건이 하나라도 있으면 함께 복구하지 않는다', t => {
  const { store, seed, recover, fence } = recoveryFixture(t)
  seed('s')
  seed('legacy', { legacy: true })
  const input = recoveryInput()
  for (const at of [deadlineTime(-1), deadlineTime(recoveryNow + 1)]) {
    assert.equal(recover('s', { ...input, deadline: { ...input.deadline, at } }), null)
    assert.equal(recover('s', { ...input, tier: { ...input.tier, at } }), null)
  }
  for (const until of [deadlineTime(recoveryNow - 1), deadlineTime(recoveryNow)]) {
    assert.equal(recover('s', { ...input, deadline: { ...input.deadline, until } }), null)
  }
  const old = deadlineTime(recoveryNow - deadlineTtl - 1)
  assert.equal(recover('legacy', { ...input, tier: { ...input.tier, at: old } }), null)
  for (const id of ['s', 'legacy']) {
    assert.equal(fence(id), undefined)
    assert.equal(store.deadlineRules(id, 'common').current, null)
    assert.equal(store.resourceRules(id, 'common'), null)
  }
})

test('기존 마감과 철회, Codex 속도, 전환, 중단 및 읽기 전용 중 하나만 있어도 전체 복구를 거절한다', t => {
  const { store, seed, fence, recover } = recoveryFixture(t)
  const cases = {
    deadline: promptSerial => store.deadlineRules('deadline', 'common', { promptSerial, until: deadlineTime(9000), remaining: 20 }),
    withdrawn: promptSerial => store.deadlineRules('withdrawn', 'common', { promptSerial, until: null, remaining: null }),
    tier: () => store.resourceRules('tier', 'common', { codexTier: 'fast' }),
    plan: () => store.resourceRules('plan', 'common', { entitlement: true }),
    paused: () => store.actionRule('paused', 'common', () => ({ paused: true, readOnly: false })),
    readOnly: () => store.actionRule('readOnly', 'common', () => ({ paused: false, readOnly: true })),
  }
  for (const [id, beforeUpgrade] of Object.entries(cases)) {
    seed(id, { beforeUpgrade })
    const read = () => store.sessionRules(id, 'common', { includeResources: true, includeDeadline: true })
    const before = read()
    assert.ok(before.action || before.resources || before.deadline.current, id)
    assert.equal(recover(id), null, id)
    const missing = before.deadline.current ? { tier: recoveryTier } : { deadline: recoveryDeadline }
    assert.equal(recover(id, { ...recoverySource, ...missing }), null, id)
    assert.deepEqual(read(), before, id)
    assert.equal(fence(id), undefined, id)
  }
})

test('구버전 요청 판은 10분까지 복구를 막고 다른 연결의 새 질문은 판이 사라져도 30일간 우선한다', t => {
  const { store, seed, clock, recover, fence, connect } = recoveryFixture(t)
  const peer = connect()
  seed('old')
  seed('race')
  clock(1000 + 600_000)
  assert.equal(recover('old'), null)
  assert.equal(fence('old'), undefined)
  clock(1000 + 600_001)
  assert.deepEqual(recover('old'), { deadline: true, tier: true })
  clock(recoveryNow)
  const traces = store.promptTraces('race', traceScope)
  const latest = peer.beginPrompt('race', 'common')
  assert.ok(latest > traces[0].serial)
  assert.equal(fence('race').at, deadlineTime(recoveryNow))
  assert.equal(recover('race'), null)
  assert.equal(store.sessionRules('race', 'common', { includePrompt: true }).promptSerial, latest)
  clock(recoveryNow + 600_001)
  store.pruneSessions(1)
  assert.equal(store.sessionRules('race', 'common', { includePrompt: true }).promptSerial, null)
  assert.deepEqual(store.promptTraces('race', traceScope), traces)
  assert.equal(recover('race'), null)
  assert.equal(store.deadlineRules('race', 'common').current, null)
  assert.equal(store.resourceRules('race', 'common'), null)
  clock(recoveryNow + deadlineTtl - 1)
  store.pruneSessions(1)
  assert.equal(fence('race').at, deadlineTime(recoveryNow))
  clock(recoveryNow + deadlineTtl)
  store.pruneSessions()
  assert.equal(fence('race'), undefined)
})

test('도입 후 직접 변경과 철회, 행동 조건 초기화와 동의 철회는 이전 조건을 되살리지 않는다', t => {
  const { store, seed, fence, recover, connect, clock } = recoveryFixture(t)
  const peer = connect()
  const change = {
    speed: active => peer.resourceRules('speed', 'common', { codexTier: active ? 'fast' : null }),
    plan: active => peer.resourceRules('plan', 'common', { entitlement: active }),
    pause: active => peer.actionRule('pause', 'common', () => ({ paused: active, readOnly: false })),
  }
  for (const [id, apply] of Object.entries(change)) {
    seed(id)
    apply(true)
    assert.equal(fence(id).at, deadlineTime(recoveryNow))
    clock(recoveryNow + 1)
    apply(false)
    assert.equal(fence(id).at, deadlineTime(recoveryNow + 1))
    assert.equal(store.actionRule(id, 'common'), null)
    assert.equal(store.resourceRules(id, 'common'), null)
    assert.equal(recover(id), null)
  }
  const promptSerial = seed('deadline')
  clock(1000)
  peer.deadlineRules('deadline', 'common', { promptSerial, until: null, remaining: null })
  assert.ok(fence('deadline'))
  seed('clear')
  seed('consent')
  peer.clearActionRule('clear', 'common')
  peer.setCodexPromptOptIn('consent', false)
  assert.equal(store.codexPromptSince('consent'), null)
  peer.setCodexPromptOptIn('consent', true)
  for (const id of ['clear', 'consent']) {
    assert.equal(fence(id).at, deadlineTime(recoveryNow))
    assert.deepEqual(store.promptTraces(id, traceScope), [])
    assert.equal(recover(id), null)
  }
})

test('복구 차단 기록을 남길 수 없으면 새 요청과 직접 변경, 초기화, 동의 철회를 부분 적용하지 않는다', t => {
  const { store, db, seed, clock, fence } = recoveryFixture(t)
  const promptSerial = seed('s')
  clock(1000)
  const snapshot = () => ({
    rules: store.sessionRules('s', 'common', { includePrompt: true, includeResources: true, includeDeadline: true }),
    consent: store.codexPromptSince('s'), traces: store.promptTraces('s', traceScope),
  })
  const before = snapshot()
  db.exec("CREATE TRIGGER stop_fence BEFORE INSERT ON session_condition_fences BEGIN SELECT RAISE(ABORT, 'stop_fence'); END")
  for (const write of [
    () => store.beginPrompt('s', 'common'),
    () => store.deadlineRules('s', 'common', { promptSerial, until: recoveryDeadline.until, remaining: 100 }),
    () => store.resourceRules('s', 'common', { codexTier: 'fast' }),
    () => store.actionRule('s', 'common', () => ({ paused: true, readOnly: false })),
    () => store.clearActionRule('s', 'common'),
    () => store.setCodexPromptOptIn('s', false),
  ]) {
    try { write() } catch (error) { assert.match(error.message, /stop_fence/) }
    assert.equal(fence('s'), undefined)
    assert.deepEqual(snapshot(), before)
  }
})

test('조건 복구 중 마감, 속도, 복구 기록 중 하나라도 저장에 실패하면 함께 되돌린다', t => {
  const { store, db, seed, recover, fence } = recoveryFixture(t)
  seed('s')
  const traces = store.promptTraces('s', traceScope)
  for (const table of ['session_deadline_rules', 'session_codex_tiers', 'session_condition_fences']) {
    db.exec(`CREATE TRIGGER stop_recovery BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'stop'); END`)
    assert.equal(recover('s'), null, table)
    db.exec('DROP TRIGGER stop_recovery')
    assert.equal(fence('s'), undefined, table)
    assert.equal(store.deadlineRules('s', 'common').current, null, table)
    assert.equal(store.resourceRules('s', 'common'), null, table)
    assert.deepEqual(store.promptTraces('s', traceScope), traces)
  }
  assert.deepEqual(recover('s'), { deadline: true, tier: true })
})

test('마감은 지시 시각과 잔량을 보존하고 재개 후 질문, 교체, 철회와 이전 지정을 구별한다', t => {
  const env = isolatedEnv()
  let now = deadlineStart
  const options = { now: () => now }
  const initial = open(env, options)
  initial.rootKey = 'checkout'
  const empty = { now: deadlineTime(), current: null, previous: null }
  assert.deepEqual(initial.deadlineRules('s', 'common'), empty)
  assert.deepEqual(initial.sessionRules('s', 'common', { includeDeadline: true }).deadline, empty)
  const promptSerial = initial.beginPrompt('s', 'common')
  now += 500
  const until = deadlineTime(60_000)
  const saved = initial.deadlineRules('s', 'common', { promptSerial, until, remaining: 0 })
  const serial = saved.current.serial
  assert.ok(Number.isSafeInteger(serial) && serial > 0)
  const first = { serial, at: deadlineTime(), until, remaining: 0 }
  assert.deepEqual(saved, { now: deadlineTime(500), current: first, previous: null })
  initial.close()

  now = deadlineStart + 90_000
  const store = open(env, options)
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const read = () => store.deadlineRules('s', 'common')
  const write = (until, remaining) => store.deadlineRules('s', 'common',
    { promptSerial: store.beginPrompt('s', 'common'), until, remaining })
  const at = deadlineTime(90_000)
  const expired = { now: at, current: first, previous: null }
  assert.deepEqual(read(), expired)
  store.beginPrompt('s', 'common')
  assert.deepEqual(store.sessionRules('s', 'common', { includeDeadline: true }).deadline, expired)
  const second = write(deadlineTime(120_000), 100)
  assert.ok(second.current.serial > first.serial)
  assert.deepEqual(second, { now: at, previous: first,
    current: { serial: second.current.serial, at, until: deadlineTime(120_000), remaining: 100 } })
  const withdrawn = write(null, null)
  assert.ok(withdrawn.current.serial > second.current.serial)
  assert.deepEqual(withdrawn, { now: at, previous: second.current,
    current: { serial: withdrawn.current.serial, at, until: null, remaining: null } })
  assert.deepEqual(read(), withdrawn)
  const renewed = write(deadlineTime(180_000), null)
  assert.ok(renewed.current.serial > withdrawn.current.serial)
  assert.deepEqual(renewed, { now: at, previous: second.current,
    current: { serial: renewed.current.serial, at, until: deadlineTime(180_000), remaining: null } })
  assert.deepEqual(read(), renewed)
})

test('마감은 최신 요청의 시작을 기준으로 30일 이내만 받고 잘못된 값과 추가 필드를 통째로 거부한다', t => {
  const env = isolatedEnv()
  const session = 'private-deadline-session'
  const root = 'private/deadline/checkout'
  const prompt = '보관하지 않을 마감 지시 원문'
  let now = deadlineStart
  const store = open(env, { now: () => now })
  t.after(() => store.close())
  store.rootKey = root
  const write = patch => store.deadlineRules(session, 'common', patch)
  const until = deadlineTime(deadlineTtl)
  const first = write({ promptSerial: store.beginPrompt(session, 'common'), until, remaining: null })
  assert.equal(first.current.until, until)
  const promptSerial = store.beginPrompt(session, 'common')
  const valid = { promptSerial, until, remaining: 50 }
  now += 1000
  for (const invalid of [
    true, [], prompt, {}, { until, remaining: 50 }, { promptSerial, until }, { promptSerial, remaining: 50 },
    Object.create(valid), { ...valid, prompt }, { ...valid, [Symbol('extra')]: true },
    { ...valid, until: null }, { ...valid, until: null, remaining: 0 },
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, String(promptSerial), null].map(promptSerial => ({ ...valid, promptSerial })),
    ...[-1, 101, 0.5, NaN, '50', false, undefined].map(remaining => ({ ...valid, remaining })),
    ...[deadlineTime(-1), deadlineTime(), deadlineTime(deadlineTtl + 1), '2026-12-02T00:00:00Z',
      '2026-12-02T00:00:00.000+00:00', '2026-12-01T24:00:00.000Z', 'invalid', now + 1000].map(until => ({ ...valid, until })),
  ]) {
    assert.throws(() => write(invalid), { code: 'INVALID_INPUT' })
  }
  assert.deepEqual(store.deadlineRules(session, 'common'), { ...first, now: deadlineTime(1000) })
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  const key = db.prepare('SELECT context_key FROM session_prompt_heads').get().context_key
  assert.match(key, /^[a-f0-9]{64}$/)
  const insert = db.prepare('INSERT INTO session_deadline_rules (context_key, at, until, remaining) VALUES (?, ?, ?, ?)')
  for (const [end, remaining] of [[null, 0], [until, -1], [until, 101], [until, 0.5], [deadlineTime(), null],
    [deadlineTime(deadlineTtl + 1), null], ['2026-12-02T00:00:00Z', null]]) {
    assert.throws(() => insert.run(key, deadlineTime(), end, remaining), /CHECK/)
  }
  assert.throws(() => insert.run('g'.repeat(64), deadlineTime(), until, null), /CHECK/)
  const rows = db.prepare('SELECT * FROM session_deadline_rules').all()
  assert.deepEqual(rows.map(row => ({ ...row })), [{ context_key: key, ...first.current }])
  for (const value of [root, session, prompt]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, value), false)
  // 저장 직전 지나간 마감도 지시한 시각보다 뒤면 유효하다.
  assert.equal(write({ ...valid, until: deadlineTime(1) }).current.at, deadlineTime())
})

test('다른 연결의 새 질문이 앞선 마감 변경과 철회를 막고 유효하지 않은 요청 판은 쓸 수 없다', t => {
  const env = isolatedEnv()
  let now = deadlineStart
  const store = open(env, { now: () => now })
  const other = open(env, { now: () => now })
  t.after(() => store.close())
  t.after(() => other.close())
  store.rootKey = other.rootKey = 'checkout'
  const write = (promptSerial, until) => store.deadlineRules('s', 'common', { promptSerial, until, remaining: null })
  const first = write(store.beginPrompt('s', 'common'), deadlineTime(86_400_000))
  const stale = store.beginPrompt('s', 'common')
  const current = other.beginPrompt('s', 'common')
  assert.equal(write(stale, deadlineTime(2000)), null)
  assert.equal(write(stale, null), null)
  assert.deepEqual(other.sessionRules('s', 'common', { includePrompt: true, includeDeadline: true }),
    { worker: null, action: null, changes: [], promptSerial: current, deadline: first })
  now -= 1
  assert.equal(write(current, null), null)
  now = deadlineStart + 600_001
  assert.equal(write(current, null), null)
  assert.deepEqual(other.deadlineRules('s', 'common'), { ...first, now: deadlineTime(600_001) })
})

test('마감은 작업 폴더, 채널, 대화마다 나뉘고 해당 행동 조건을 초기화하면 이전 지정까지 지운다', t => {
  const env = isolatedEnv()
  const now = () => deadlineStart
  const store = open(env, { now })
  t.after(() => store.close())
  const read = (id = 's', channel = 'common') => store.deadlineRules(id, channel)
  const write = (id, channel, remaining) => store.deadlineRules(id, channel,
    { promptSerial: store.beginPrompt(id, channel), until: deadlineTime(1000), remaining })
  const invalid = (id, channel) => {
    assert.equal(read(id, channel), null)
    assert.equal(store.deadlineRules(id, channel, { promptSerial: 1, until: null, remaining: null }), null)
  }
  invalid('s', 'common')
  store.rootKey = ' '
  invalid('s', 'common')
  store.rootKey = 'first'
  for (const id of ['', '\u200b', 'x'.repeat(201), 42]) invalid(id, 'common')
  invalid('s', 'unknown')
  const empty = read()
  const other = write('other', 'common', 10)
  const agy = write('s', 'antigravity', 20)
  store.rootKey = 'second'
  const second = write('s', 'common', 30)
  const foreign = store.beginPrompt('s', 'common')
  store.rootKey = 'first'
  assert.deepEqual(read(), empty)
  write('s', 'common', 40)
  const first = write('s', 'common', 50)
  assert.equal(first.previous.remaining, 40)
  assert.equal(store.deadlineRules('s', 'common', { promptSerial: foreign, until: null, remaining: null }), null)
  const reader = open(env, { readOnly: true, now })
  t.after(() => reader.close())
  reader.rootKey = 'first'
  const promptSerial = store.beginPrompt('s', 'common')
  assert.equal(reader.deadlineRules('s', 'common'), null)
  assert.equal(reader.deadlineRules('s', 'common', { promptSerial, until: null, remaining: null }), null)
  store.clearWorkerRule('s', 'common')
  assert.deepEqual(read(), first)
  store.clearActionRule('s', 'common')
  assert.deepEqual(read(), empty)
  assert.equal(store.deadlineRules('s', 'common', { promptSerial, until: null, remaining: null }), null)
  assert.deepEqual(read('other'), other)
  assert.deepEqual(read('s', 'antigravity'), agy)
  store.rootKey = 'second'
  assert.deepEqual(read(), second)
})

test('마감은 현재를 포함해 대화마다 32건만 남기고 초과분 삭제에 실패하면 새 지정도 되돌린다', t => {
  const env = isolatedEnv()
  const store = open(env, { now: () => deadlineStart })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  const serials = () => db.prepare('SELECT serial FROM session_deadline_rules ORDER BY serial').all().map(row => row.serial)
  const write = (id, remaining) => store.deadlineRules(id, 'common',
    { promptSerial: store.beginPrompt(id, 'common'), until: deadlineTime(1000), remaining })
  const other = write('other', 99)
  const records = Array.from({ length: 32 }, (_, i) => write('s', i).current)
  const kept = records.map(row => row.serial)
  const before = { now: deadlineTime(), current: records[31], previous: records[30] }
  assert.deepEqual(store.deadlineRules('s', 'common'), before)
  db.exec("CREATE TRIGGER stop_deadline_trim BEFORE DELETE ON session_deadline_rules BEGIN SELECT RAISE(ABORT, 'stop'); END")
  const withdrawal = { promptSerial: store.beginPrompt('s', 'common'), until: null, remaining: null }
  assert.throws(() => store.deadlineRules('s', 'common', withdrawal), /stop/)
  assert.deepEqual(serials(), [other.current.serial, ...kept])
  assert.deepEqual(store.deadlineRules('s', 'common'), before)
  db.exec('DROP TRIGGER stop_deadline_trim')
  const latest = store.deadlineRules('s', 'common', withdrawal)
  assert.deepEqual(latest.previous, before.current)
  assert.equal(latest.current.until, null)
  assert.deepEqual(serials(), [other.current.serial, ...kept.slice(1), latest.current.serial])
  assert.deepEqual(store.deadlineRules('other', 'common'), other)
})

test('지나간 마감과 철회는 각각 지시한 때부터 30일간 남고 조회와 짧은 정리 주기가 수명을 바꾸지 않는다', t => {
  const env = isolatedEnv()
  let now = deadlineStart
  const store = open(env, { now: () => now })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  t.after(() => db.close())
  const count = () => db.prepare('SELECT count(*) AS n FROM session_deadline_rules').get().n
  const read = () => store.deadlineRules('s', 'common')
  const write = until => store.deadlineRules('s', 'common',
    { promptSerial: store.beginPrompt('s', 'common'), until, remaining: null })
  const first = write(deadlineTime(1))
  now -= 1
  assert.deepEqual(read(), { now: deadlineTime(-1), current: null, previous: null })
  now = deadlineStart + 1000
  const withdrawn = write(null)
  assert.deepEqual(withdrawn.previous, first.current)
  now = deadlineStart + deadlineTtl - 1
  store.pruneSessions(1)
  assert.deepEqual(read(), { ...withdrawn, now: deadlineTime(deadlineTtl - 1) })
  now += 1
  assert.deepEqual(read(), { now: deadlineTime(deadlineTtl), current: withdrawn.current, previous: null })
  store.pruneSessions()
  assert.equal(count(), 1)
  now += 1000
  assert.deepEqual(read(), { now: deadlineTime(deadlineTtl + 1000), current: null, previous: null })
  store.pruneSessions()
  assert.equal(count(), 0)
})

test('시계가 뒤로 가서 철회가 먼저 만료돼도 30일 정리 뒤 이전 마감이 되살아나지 않는다', t => {
  let now = deadlineStart + 1000
  const store = open(isolatedEnv(), { now: () => now })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const write = until => store.deadlineRules('s', 'common',
    { promptSerial: store.beginPrompt('s', 'common'), until, remaining: null })
  const first = write(deadlineTime(deadlineTtl + 1000))
  now = deadlineStart
  const withdrawn = write(null)
  now += deadlineTtl - 1
  const read = () => store.deadlineRules('s', 'common')
  assert.deepEqual(read(), { now: deadlineTime(deadlineTtl - 1), current: withdrawn.current, previous: first.current })
  now += 1
  const empty = { now: deadlineTime(deadlineTtl), current: null, previous: null }
  assert.deepEqual(read(), empty)
  store.pruneSessions()
  assert.deepEqual(read(), empty)
})

test('기존 색인에 마감 이력을 추가하고 변경해도 일반 조건, 자원, 요청 판과 변동 표는 보존한다', t => {
  const env = isolatedEnv()
  const now = () => deadlineStart
  const old = open(env, { now })
  old.rootKey = 'checkout'
  for (const max of [4, 2]) old.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max } }))
  old.actionRule('s', 'common', () => ({ paused: false, readOnly: true }))
  old.resourceRules('s', 'common', { serialHeavy: true, creditHold: true })
  const promptSerial = old.beginPrompt('s', 'common')
  const options = { includeResources: true, includePrompt: true, previousBound: 'max' }
  const ordinary = old.sessionRules('s', 'common')
  const extended = old.sessionRules('s', 'common', options)
  old.close()
  const db = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => db.close())
  const changeTable = () => db.prepare("SELECT sql FROM sqlite_master WHERE name = 'session_rule_changes'").get().sql
  const schema = changeTable()
  assert.doesNotMatch(schema, /deadline/i)
  db.exec('DROP TABLE session_deadline_rules')
  const store = open(env, { now })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const read = options => store.sessionRules('s', 'common', options)
  assert.deepEqual(read(options), extended)
  const deadline = store.deadlineRules('s', 'common', { promptSerial, until: deadlineTime(60_000), remaining: 25 })
  assert.equal(deadline.current.remaining, 25)
  assert.deepEqual(read({ ...options, includeDeadline: true }), { ...extended, deadline })
  assert.ok(!Object.hasOwn(ordinary, 'deadline'))
  for (const includeDeadline of [undefined, false, 1, 'true']) assert.deepEqual(read({ includeDeadline }), ordinary)
  assert.deepEqual(read(Object.create({ includeDeadline: true })), ordinary)
  const next = store.beginPrompt('s', 'common')
  store.deadlineRules('s', 'common', { promptSerial: next, until: null, remaining: null })
  assert.deepEqual(read(), ordinary)
  assert.deepEqual(read(options), { ...extended, promptSerial: next })
  assert.equal(changeTable(), schema)
})

test('작업자 수 조건의 단순 반복, 한시 조건 종료 후 복귀, 새 지시, 명시 철회를 구별한다', () => {
  const store = open(isolatedEnv())
  store.rootKey = 'checkout'
  const apply = (mode, min = null, max = null, temporary = false) => store.workerRule('s', 'common',
    () => ({ next: { scope: 'agents', mode, min, max }, temporary }))
  const kinds = () => store.ruleChanges('s', 'common', 32).map(row => row.kind)
  const end = () => store.workerRule('s', 'common', () => null)
  apply('max', null, 3)
  apply('max', null, 3)
  apply('min', 2)
  apply('range', 1, 4, true)
  apply('range', 1, 4, true)
  assert.deepEqual(kinds(), ['workerMax', 'workerMin', 'workerRequestStarted', 'workerRange'])
  assert.throws(() => apply('max', null, -1), { code: 'INVALID_INPUT' })
  assert.equal(store.workerRule('s', 'common').temporary, true)
  const restored = store.workerRule('s', 'common', previous => {
    assert.deepEqual(previous, { scope: 'agents', mode: 'min', min: 2, max: null })
    return null
  })
  assert.equal(restored.mode, 'min')
  assert.deepEqual(kinds().slice(4), ['workerRequestEnded', 'workerSessionRestored'])
  apply('max', null, 1, true)
  apply('clarify')
  apply('withdrawn')
  apply('withdrawn')
  assert.deepEqual(kinds().slice(6), ['workerRequestStarted', 'workerMax', 'workerRequestEnded', 'workerClarify', 'workerWithdrawn'])
  apply('min', 2, null, true)
  end()
  assert.deepEqual(kinds().slice(11), ['workerRequestStarted', 'workerMin', 'workerRequestEnded'])
  store.clearWorkerRule('s', 'common')
  apply('min', 1, null, true)
  end()
  assert.deepEqual(kinds(), ['workerRequestStarted', 'workerMin', 'workerRequestEnded'])
  store.close()
})

test('보이지 않는 세션 번호로는 조건을 쓰거나 다른 대화의 이력을 읽지 않는다', t => {
  const store = open(isolatedEnv())
  t.after(() => store.close())
  store.rootKey = 'checkout'
  for (const invalid of [' ', '\t', '\u200b', ' \u2060\n', '\0', 'x'.repeat(201), 42]) {
    assert.equal(store.workerRule(invalid, 'common', () => assert.fail('invalid session')), null)
    assert.equal(store.actionRule(invalid, 'common', () => assert.fail('invalid session')), null)
    assert.equal(store.sessionRules(invalid, 'common', { previousBound: 'max' }), null)
  }
})

test('이전 상한과 하한은 요청한 경우에만 현재 판을 빼고 같은 시각의 범위와 종료된 한시 조건까지 찾는다', t => {
  const at = '2026-12-01T01:02:03.456Z'
  const store = open(isolatedEnv(), { now: () => Date.parse(at) })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const set = (scope, mode, min, max, temporary = false) => store.workerRule('s', 'common',
    () => ({ next: { scope, mode, min, max }, temporary }))
  const read = options => store.sessionRules('s', 'common', options)
  const cap = { previousBound: 'max' }
  set('agents', 'max', null, 0)
  assert.equal(read(cap).previousBound, null)
  set('codex', 'range', 2, 5)
  set('agents', 'max', null, 7)
  const current = store.sessionRules('s', 'common')
  assert.deepEqual(Object.keys(current).sort(), ['action', 'changes', 'worker'])
  for (const options of [{ scope: 'agents' }, { previousBound: 'range' }, { ...cap, scope: 'other' }]) {
    assert.deepEqual(read(options), current)
  }
  const range = { scope: 'codex', value: 5, at, temporary: false }
  assert.deepEqual(read(cap), { ...current, previousBound: range })
  assert.deepEqual(read({ previousBound: 'min', scope: 'codex' }).previousBound, { ...range, value: 2 })
  set('codex', 'max', null, 3, true)
  assert.equal(read(cap).previousBound.value, 7)
  store.workerRule('s', 'common', () => null)
  const ended = { scope: 'codex', value: 3, at, temporary: true }
  const restored = read(cap)
  assert.equal(restored.worker.max, 7)
  assert.deepEqual(restored.previousBound, ended)
  assert.deepEqual(read({ ...cap, scope: 'agents' }).previousBound, { scope: 'agents', value: 0, at, temporary: false })
  set('agents', 'clarify', null, 9)
  set('agents', 'withdrawn', null, null)
  set('codex', 'max', null, 3)
  assert.deepEqual(read(cap).previousBound, ended, '현재와 수치가 같은 이전 판도 찾는다')
})

test('이전 상한에서 다른 대화, 채널, 작업 폴더와 만료된 판, 미래 판을 제외하고 초기화하면 지운다', t => {
  let now = Date.parse('2026-12-01T00:00:00.000Z')
  const store = open(isolatedEnv(), { now: () => now })
  t.after(() => store.close())
  store.rootKey = 'first'
  const cap = (max, session = 's', channel = 'common') => store.workerRule(session, channel,
    () => ({ next: { scope: 'agents', mode: 'max', min: null, max } }))
  const previous = () => store.sessionRules('s', 'common', { previousBound: 'max' }).previousBound
  const first = cap(2)
  now += 30 * 86_400_000 + 1
  cap(9)
  now -= 2
  cap(4)
  cap(5, 'other')
  cap(6, 's', 'antigravity')
  store.rootKey = 'second'
  cap(8)
  store.rootKey = 'first'
  assert.deepEqual(previous(), { scope: 'agents', value: 2, at: first.at, temporary: false })
  now += 1
  assert.equal(previous(), null)
  now += 1
  assert.equal(previous().value, 9)
  store.clearWorkerRule('s', 'common')
  assert.equal(previous(), null)
})

test('이전 경계는 작업자 조건 최근 32판 안에서만 고른다', t => {
  const store = open(isolatedEnv())
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const minimum = min => store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'min', min, max: null } }))
  const previous = () => store.sessionRules('s', 'common', { previousBound: 'max' }).previousBound
  store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max: 4 } }))
  for (let i = 1; i <= 31; i++) minimum(i)
  assert.equal(previous().value, 4)
  minimum(32)
  assert.equal(previous(), null)
})

test('변동은 같은 시각에도 순서를 지키며 범위별 최근 32건만 저장하고 기본 8건을 돌려준다', () => {
  const env = isolatedEnv()
  const at = '2026-12-01T01:02:03.456Z'
  const store = open(env, { now: () => Date.parse(at) })
  store.rootKey = 'checkout'
  store.actionRule('other', 'common', () => ({ paused: true, readOnly: false }))
  for (let i = 0; i < 35; i++) {
    store.actionRule('s', 'common', previous => ({ paused: !previous?.paused, readOnly: false }))
  }
  const rows = store.ruleChanges('s', 'common', 100)
  assert.equal(rows.length, 32)
  for (const [i, row] of rows.entries()) {
    assert.ok(Number.isSafeInteger(row.serial) && row.serial > (rows[i - 1]?.serial ?? 0))
    assert.deepEqual(row, { kind: i % 2 ? 'paused' : 'resumed', at, serial: row.serial })
  }
  assert.deepEqual(store.ruleChanges('s', 'common'), rows.slice(-8))
  assert.deepEqual(store.ruleChanges('s', 'common', 1), rows.slice(-1))
  for (const limit of [0, -1, 1.5, '8']) assert.deepEqual(store.ruleChanges('s', 'common', limit), [])
  assert.deepEqual(store.ruleChanges('other', 'common').map(row => row.kind), ['paused'])
  store.close()

  const db = new DatabaseSync(storagePaths(env).indexPath)
  const saved = db.prepare('SELECT * FROM session_rule_changes').all()
  assert.equal(saved.length, 33)
  assert.deepEqual(Object.keys(saved[0]).sort(), ['at', 'context_key', 'kind', 'serial'])
  for (const row of saved) assert.match(row.context_key, /^[a-f0-9]{64}$/)
  const insert = db.prepare('INSERT INTO session_rule_changes (context_key, at, kind) VALUES (?, ?, ?)')
  assert.throws(() => insert.run(saved[0].context_key, at, 'workerMax:3'), /CHECK/)
  assert.throws(() => insert.run('checkout', at, 'paused'), /CHECK/)
  assert.throws(() => insert.run(saved[0].context_key, 'invalid', 'paused'), /CHECK/)
  db.close()
})

test('왕복 호환: 우리가 쓴 쪽을 실제 본체 런타임이 읽고, 본체가 고치고 잊은 것을 우리가 따른다', async () => {
  const { createAgentWikiRuntime } = await helper('agent-wiki-runtime.mjs')
  const env = isolatedEnv()
  let store = open(env)
  store.putSeedPages([rule(), rule({ id: 'ref/other', kind: 'ref', title: '다른 문서', rankTier: 4 })], { catalogVersion: 1 })
  const added = store.recordCorrection(correction({ requestId: 'round-1' }))
  assert.equal(added.status, 'saved')
  store.close()

  const runtime = createAgentWikiRuntime({ dataDir: env.EGDESK_DATA_DIR })
  try {
    const index = JSON.stringify(runtime.listIndex({ agentId: DEFAULT_AGENT_ID }))
    for (const id of ['rule/css-freeze', 'ref/other', added.id]) assert.ok(index.includes(id), id)
    const real = runtime.getStore(DEFAULT_AGENT_ID)
    const page = real.getPage('rule/css-freeze')
    assert.equal(page.kind, 'decision')
    assert.equal(page.sourceRef, 'repo:docs/css.md')
    assert.match(page.body, /17856줄/)
    assert.equal(real.auditWikiHealth().healthy, true, JSON.stringify(real.auditWikiHealth().orphans))
    // 매퍼가 만든 입력은 본체 putPage가 그대로 받는다.
    real.putPage(toAgentWikiPage(rule({ id: 'rule/mapped' })))
    assert.equal(real.getPage('rule/mapped').title, 'CSS 동결 구간')
    runtime.correctPage({ agentId: DEFAULT_AGENT_ID, pageId: 'rule/css-freeze', body: '1줄부터 200줄까지만 그대로 둔다.', reason: '구간이 바뀜' })
    const forgotten = runtime.forgetEntry({ agentId: DEFAULT_AGENT_ID, itemType: 'page', id: added.id })
    assert.equal(forgotten.ok, true)
  } finally { runtime.close?.() }

  store = open(env)
  const live = store.listPages()
  const successor = live.find(page => page.body.includes('200줄까지만'))
  assert.ok(successor, '본체에서 고친 새 쪽이 보인다')
  assert.equal(successor.kind, 'rule', '고친 쪽은 앞 쪽의 갈래와 파일 규칙을 물려받는다')
  assert.equal(successor.authoredBy, 'user')
  assert.deepEqual(successor.fileGlobs, ['app/surface.css'])
  assert.equal(live.some(page => page.id === 'rule/css-freeze'), false, '바뀐 옛 쪽은 목록에 없다')
  assert.equal(live.some(page => page.id === added.id), false, '잊은 쪽은 목록에 없다')
  // 다시 색인해도 사람이 고친 것과 잊은 것을 되돌리지 않는다.
  store.putSeedPages([rule()], { catalogVersion: 1 })
  assert.equal(store.listPages().some(page => page.id === 'rule/css-freeze'), false)
  assert.equal(store.recordCorrection(correction({ requestId: 'round-1' })).status, 'forgotten')
  store.close()
  assert.equal(bytesContain(env.EGDESK_DATA_DIR, '표식 아래에만'), false, '잊은 글은 보조 파일에도 남지 않는다')
})

test('본체에서 잊은 씨앗 쪽은 다시 색인해도 되살아나지 않고, 통째로 새로 만든 데이터베이스에는 다시 들어간다', async () => {
  const { createAgentWikiRuntime } = await helper('agent-wiki-runtime.mjs')
  const env = isolatedEnv()
  const seeds = [rule(), rule({ id: 'ref/other', kind: 'ref', title: '다른 문서' })]
  let store = open(env)
  store.putSeedPages(seeds, { catalogVersion: 1 })
  store.close()
  const runtime = createAgentWikiRuntime({ dataDir: env.EGDESK_DATA_DIR })
  runtime.forgetEntry({ agentId: DEFAULT_AGENT_ID, itemType: 'page', id: 'ref/other' })
  runtime.close?.()
  store = open(env)
  store.putSeedPages(seeds, { catalogVersion: 2 })
  assert.deepEqual(store.listPages().map(page => page.id), ['rule/css-freeze'])
  store.close()
  const { mainPath } = storagePaths(env)
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(mainPath + suffix, { force: true })
  store = open(env)
  store.putSeedPages(seeds, { catalogVersion: 2 })
  assert.equal(store.listPages().length, 2)
  store.close()
})

test('같은 씨앗은 다시 견주지 않고, 본체가 쪽을 고치거나 씨앗이 바뀌면 다시 견준다', t => {
  const env = isolatedEnv()
  const store = open(env)
  t.after(() => store.close())
  const seeds = ['a', 'b', 'c'].map(id => rule({ id: `rule/${id}`, title: `규칙 ${id}` }))
  const put = (pages = seeds, catalogVersion = 1) => { const { added, updated, kept, skipped, retired } = store.putSeedPages(pages, { catalogVersion }); return [added, updated, kept, skipped, retired] }
  const { mainPath, indexPath } = storagePaths(env)
  const main = new DatabaseSync(mainPath), index = new DatabaseSync(indexPath)
  t.after(() => { main.close(); index.close() })
  const seen = () => index.prepare("SELECT value FROM dev_wiki_meta WHERE key = 'seed-seen'").get()?.value
  assert.deepEqual(put(), [3, 0, 0, 0, 0])
  assert.equal(seen(), undefined, '넣은 바로 뒤에는 한 번 더 견준다')
  assert.deepEqual(put(), [0, 0, 3, 0, 0])
  const kept = seen()
  assert.ok(kept)
  assert.deepEqual(put(), [0, 0, 3, 0, 0])
  assert.equal(seen(), kept, '그대로면 적어 둔 것도 다시 쓰지 않는다')
  main.prepare("UPDATE agent_wiki_pages SET revision = revision + 1, body = '본체에서 고친 글' WHERE id = 'rule/a'").run()
  assert.deepEqual(put(), [0, 0, 2, 1, 0], '본체가 고친 쪽은 되돌리지 않고 다시 견준다')
  assert.deepEqual(put(seeds.map(page => (page.id === 'rule/b' ? { ...page, body: '새 판의 글' } : page)), 2), [0, 2, 1, 0, 0])
  assert.equal(store.getPage('rule/b').body, '새 판의 글')
  assert.deepEqual(put(seeds.slice(0, 2), 3).at(-1), 1, '목록에서 빠진 쪽은 거둔다')
})

test('깨진 색인을 다시 만들 때는 옛 찾기 글을 한 쪽씩이 아니라 모아서 흔적 없이 지운다', () => {
  // 한 쪽씩 지우면 수백 쪽에 바쁜 맥에서 10초가 넘는다. 시작 훅이 끊기고 적던 것도 사라져 다음 대화가 처음부터 되풀이한다.
  const env = isolatedEnv()
  const seeds = Array.from({ length: 60 }, (_, at) => rule({ id: `rule/many-${at}`, title: `규칙 ${at}`, readWhen: `${at}번 단추를 고칠 때`, aliases: [`별명 ${at}`] }))
  const put = () => { const store = open(env); try { store.putSeedPages(seeds, { catalogVersion: 1 }) } finally { store.close() } }
  put()
  const { indexPath } = storagePaths(env)
  fs.writeFileSync(indexPath, '깨진 색인', { mode: 0o600 })
  put()
  const db = new DatabaseSync(indexPath)
  const one = sql => Object.values(db.prepare(sql).get())[0]
  assert.equal(one('SELECT count(DISTINCT segid) FROM dev_wiki_fts_idx'), 1, '지운 글의 조각까지 한 번에 합쳤다')
  assert.equal(one("SELECT v FROM dev_wiki_fts_config WHERE k = 'secure-delete'"), 1, '그 뒤에 지우는 글은 다시 하나씩 흔적 없이 지운다')
  assert.equal(one("SELECT count(*) FROM dev_wiki_fts WHERE dev_wiki_fts MATCH '\"번 단추\"'"), 60)
  db.exec("INSERT INTO dev_wiki_fts(dev_wiki_fts, rank) VALUES ('integrity-check', 1)")
  db.close()
})

test('본체에서 쪽을 잊은 뒤 새 씨앗으로 색인해도 연결이 끊기지 않아 본체 점검이 건강하다', async () => {
  const { createAgentWikiRuntime } = await helper('agent-wiki-runtime.mjs')
  const env = isolatedEnv()
  const seeds = (over = {}) => [
    rule({ links: ['ref/other', 'ref/third', 'rule/css-freeze', 'ref/없는-쪽'], ...over }), rule({ id: 'ref/other', kind: 'ref', title: '다른 문서', links: ['rule/css-freeze'] }), rule({ id: 'ref/third', kind: 'ref', title: '셋째 문서', links: ['ref/other'] }),
  ]
  const index = (pages, catalogVersion) => { const store = open(env); try { store.putSeedPages(pages, { catalogVersion }); return new Map(store.listPages().map(page => [page.id, page])) } finally { store.close() } }
  const inApp = async action => { const runtime = createAgentWikiRuntime({ dataDir: env.EGDESK_DATA_DIR }); try { return await action(runtime.getStore(DEFAULT_AGENT_ID), runtime) } finally { runtime.close?.() } }
  const audit = () => inApp(real => real.auditWikiHealth())

  assert.deepEqual(index(seeds(), 1).get('rule/css-freeze').links, ['ref/other', 'ref/third'], '자기 자신과 없는 쪽은 가리키지 않는다')
  let store = open(env)
  // 사람의 말로 단 정정은 원래 쪽을 잊어도 홀로 선 결정으로 남고, AI의 메모는 함께 보이지 않는다(orphan-corrections).
  const fix = store.recordCorrection(correction({ targetId: 'ref/other', userMessage: '앞으로 스타일은 맨 뒤에 적어 줘', evidence: { kind: 'said', quote: '맨 뒤에 적어' } }))
  store.close()
  assert.equal((await audit()).healthy, true)
  await inApp((real, runtime) => runtime.forgetEntry({ agentId: DEFAULT_AGENT_ID, itemType: 'page', id: 'ref/other' }))

  // 글이 바뀐 새 씨앗, 같은 씨앗을 다시, 잊은 쪽을 바로잡던 대기 정정을 고칠 때 모두 잊은 쪽을 다시 가리키지 않는다.
  const after = index(seeds({ body: '새 판의 글' }), 2)
  assert.equal(after.get('rule/css-freeze').body, '새 판의 글')
  assert.deepEqual([after.get('rule/css-freeze').links, after.get('ref/third').links, after.has('ref/other')], [['ref/third'], [], false])
  store = open(env)
  store.recordCorrection(correction({ targetId: fix.id, baseRev: store.getPage(fix.id).rev, note: '고친 정정' }))
  store.close()
  const report = await audit()
  assert.deepEqual([report.healthy, report.orphans.danglingLinks, report.superseded.count], [true, [], 0])

  // 예전 판이 남긴 끊긴 연결도 글이 같으면 연결만 고치고 판 번호는 그대로 둔다. 더 옛 씨앗은 새 연결을 되돌리지 않는다.
  const { mainPath } = storagePaths(env)
  const db = new DatabaseSync(mainPath)
  const row = () => db.prepare("SELECT revision, links_json FROM agent_wiki_pages WHERE id = 'rule/css-freeze'").get()
  const clean = row()
  db.exec(`UPDATE agent_wiki_pages SET links_json = '[{"type":"refers_to","to":"ref/other"},{"type":"refers_to","to":"rule/css-freeze"}]' WHERE id = 'rule/css-freeze'`)
  assert.equal((await audit()).healthy, false)
  index(seeds({ body: '새 판의 글' }), 2)
  assert.deepEqual({ ...row() }, { ...clean })
  assert.equal((await audit()).healthy, true)
  index(seeds({ body: '새 판의 글', links: [] }), 1)
  assert.deepEqual({ ...row() }, { ...clean })
  db.close()
})

test('실제 씨앗 전부와 정정을 넣은 정본도 본체 점검이 건강하고, 어느 쪽을 잊어도 다시 색인한 뒤 건강하다', async () => {
  const { createAgentWikiRuntime } = await helper('agent-wiki-runtime.mjs')
  const env = isolatedEnv()
  const seed = loadCatalog()
  let store = open(env)
  store.putSeedPages(seed.pages, { catalogVersion: seed.version })
  store.recordCorrection(correction({ targetId: 'rule/surface-css' }))
  store.recordCorrection(correction())
  store.close()
  const linked = [...new Set(seed.pages.flatMap(page => page.links ?? []))]
  assert.ok(linked.length > 5)
  let runtime = createAgentWikiRuntime({ dataDir: env.EGDESK_DATA_DIR })
  const { healthy, totals } = runtime.getStore(DEFAULT_AGENT_ID).auditWikiHealth()
  assert.deepEqual([healthy, totals.pages], [true, seed.pages.length + 2])
  for (const id of linked) runtime.forgetEntry({ agentId: DEFAULT_AGENT_ID, itemType: 'page', id })
  runtime.close?.()
  store = open(env)
  store.putSeedPages(seed.pages.map(page => ({ ...page, body: `${page.body}\n- 새 줄` })), { catalogVersion: seed.version + 1 })
  store.close()
  runtime = createAgentWikiRuntime({ dataDir: env.EGDESK_DATA_DIR })
  const again = runtime.getStore(DEFAULT_AGENT_ID).auditWikiHealth()
  runtime.close?.()
  assert.deepEqual([again.healthy, again.orphans.danglingLinks, again.totals.pages], [true, [], seed.pages.length + 2 - linked.length])
})

test('requestId 멱등: 같은 요청은 한 번만, 내용이 다르면 거절, 두 연결에서도 한 쪽', () => {
  const env = isolatedEnv()
  const a = open(env)
  const b = open(env)
  const first = a.recordCorrection(correction({ requestId: 'r-1' }))
  const again = b.recordCorrection(correction({ requestId: 'r-1' }))
  assert.equal(again.id, first.id)
  assert.equal(again.duplicate, true)
  assert.throws(() => b.recordCorrection(correction({ requestId: 'r-1', note: '다른 글' })), { code: 'REQUEST_ID_REUSED' })
  assert.equal(a.listPages().length, 1)
  // requestId가 없어도 똑같은 글을 두 번 보내면 한 쪽이다.
  const x = a.recordCorrection(correction({ title: '이름 없는 요청' }))
  assert.equal(b.recordCorrection(correction({ title: '이름 없는 요청' })).id, x.id)
  a.close(); b.close()
})

test('적용 기준은 바로 고치지 않고 대기 정정으로, 직접 쓴 쪽은 판 번호가 맞을 때만 고친다', () => {
  const env = isolatedEnv()
  const store = open(env)
  store.putSeedPages([rule()], { catalogVersion: 1 })
  const before = store.getPage('rule/css-freeze')
  const pending = store.recordCorrection(correction({ targetId: 'rule/css-freeze', baseRev: before.rev, kind: 'rule' }))
  assert.equal(pending.status, 'pending')
  assert.deepEqual(store.getPage('rule/css-freeze').body, before.body)
  const row = store.getPage(pending.id)
  assert.equal(row.corrects, 'rule/css-freeze')
  assert.equal(row.correctionState, 'pending')
  assert.deepEqual(store.pendingFor('rule/css-freeze').map(page => page.id), [pending.id])

  const made = store.recordCorrection(correction({ title: '내가 쓴 결정' }))
  assert.throws(() => store.recordCorrection(correction({ targetId: made.id, title: '내가 쓴 결정', note: '둘째 판' })), { code: 'BASE_REV_REQUIRED' })
  const second = store.recordCorrection(correction({ targetId: made.id, baseRev: made.rev, title: '내가 쓴 결정', note: '둘째 판' }))
  assert.deepEqual([second.status, second.id, second.rev], ['updated', made.id, made.rev + 1])
  assert.throws(() => store.recordCorrection(correction({ targetId: made.id, baseRev: made.rev, note: '늦은 판' })),
    error => error.code === 'CONFLICT' && error.details.currentRev === made.rev + 1)
  assert.throws(() => store.recordCorrection(correction({ targetId: 'rule/css-freeze', baseRev: 99 })), { code: 'CONFLICT' })
  assert.throws(() => store.recordCorrection(correction({ targetId: 'rule/none' })), { code: 'NOT_FOUND' })
  assert.deepEqual(store.revisions(made.id).map(r => r.rev), [made.rev, made.rev + 1])
  // 사람이 확인한 뒤 닫으면 목록에서 빠진다.
  store.resolveCorrection(pending.id, 'applied')
  assert.deepEqual(store.pendingFor('rule/css-freeze'), [])
  store.close()
})

test('비밀값이 든 정정은 저장 전에 거절되고 디스크에 0바이트 남는다', () => {
  const env = isolatedEnv()
  const store = open(env)
  for (const secret of Object.values(fakeSecrets())) {
    for (const field of ['title', 'note', 'why', 'readWhen', 'body']) {
      assert.throws(() => store.recordCorrection(correction({ [field]: `글 ${secret}` })), { code: 'SECRET_BLOCKED' })
    }
    assert.throws(() => store.recordCorrection(correction({ evidence: { kind: 'said', quote: secret } })), { code: 'SECRET_BLOCKED' })
  }
  assert.equal(store.listPages().length, 0)
  store.close()
  for (const secret of Object.values(fakeSecrets())) assert.equal(bytesContain(env.EGDESK_DATA_DIR, secret.slice(0, 24)), false)
})

test('입력 검사: 빠진 칸과 모르는 갈래를 알기 쉬운 오류로 돌려준다', () => {
  const store = open(isolatedEnv())
  for (const bad of [{ title: '' }, { note: ' ' }, { why: undefined }, { kind: 'vision' }, { evidence: null }, { evidence: { kind: 'rumor' } }, { requestId: 'a b' }, { fileGlobs: ['../../etc'] }]) {
    assert.throws(() => store.recordCorrection(correction(bad)), { code: 'INVALID_INPUT' }, JSON.stringify(bad))
  }
  store.close()
})

test('보조 데이터베이스는 지우거나 깨져도 다시 만들어지고, 정정과 기준이 그대로다', () => {
  const env = isolatedEnv()
  let store = open(env)
  store.putSeedPages([rule()], { catalogVersion: 1 })
  const pending = store.recordCorrection(correction({ targetId: 'rule/css-freeze', requestId: 'keep', fileGlobs: ['app/new.css'], userMessage: '앞으로 표식 밑으로만 더해 줘', evidence: { kind: 'said', quote: '밑으로만 더해 줘' } }))
  const rev = store.getPage('rule/css-freeze').rev
  store.close()
  const { indexPath } = storagePaths(env)
  for (const damage of [() => fs.rmSync(indexPath), () => fs.writeFileSync(indexPath, '이것은 데이터베이스가 아니다'.repeat(200))]) {
    for (const suffix of ['-wal', '-shm']) fs.rmSync(indexPath + suffix, { force: true })
    damage()
    store = open(env)
    store.putSeedPages([rule()], { catalogVersion: 1 })
    const page = store.getPage(pending.id)
    assert.equal(page.corrects, 'rule/css-freeze')
    assert.equal(page.correctionState, 'pending')
    assert.equal(page.decidedBy, 'user')
    assert.equal(page.readWhen, '새 스타일을 쓸 때')
    assert.deepEqual(page.fileGlobs, ['app/new.css'])
    assert.equal(store.getPage('rule/css-freeze').rev, rev, '내용이 같으면 본체 판 번호를 올리지 않는다')
    assert.equal(store.recordCorrection(correction({ targetId: 'rule/css-freeze', requestId: 'keep', fileGlobs: ['app/new.css'], userMessage: '앞으로 표식 밑으로만 더해 줘', evidence: { kind: 'said', quote: '밑으로만 더해 줘' } })).duplicate, true)
    store.close()
  }
})

test('보조 데이터베이스가 사라지거나 깨져도 결정 모델과 정리 담당을 켜고 끈 설정은 남는다', () => {
  const env = isolatedEnv()
  const { indexPath } = storagePaths(env)
  const using = (fn, options) => { const store = open(env, options); try { return fn(store) } finally { store.close() } }
  const settings = store => [store.decisionRouting(), store.editorProgram()]
  const lose = how => { for (const suffix of ['-wal', '-shm']) fs.rmSync(indexPath + suffix, { force: true }); how() }
  const gone = () => fs.rmSync(indexPath), broken = () => fs.writeFileSync(indexPath, '이것은 데이터베이스가 아니다'.repeat(200))
  const program = path.join(env.HOME, 'claude')
  assert.deepEqual(using(settings), [null, null])
  using(store => { store.decisionRouting('on'); store.editorProgram(program) })
  for (const how of [gone, broken]) {
    lose(how)
    if (how === gone) assert.deepEqual(using(settings, { readOnly: true }), ['on', program], '읽기만 할 때도 켜져 있는 것으로 보인다')
    assert.deepEqual(using(settings), ['on', program])
    assert.equal(Boolean(using(store => store.health().indexRebuiltAt)), how === broken, '깨져서 새로 만든 때를 점검에서 알 수 있다')
  }
  using(store => { store.decisionRouting('off'); store.editorProgram(null) })
  lose(broken)
  assert.deepEqual(using(settings), ['off', null], '끈 것도 끈 채로 남는다')
  // 보조 기록이 멀쩡하면 그 값이 맞다. 정본에 남은 옛값이 끈 설정을 되살리지 않는다.
  using(store => store.editorProgram(program))
  const db = new DatabaseSync(indexPath)
  db.prepare("DELETE FROM dev_wiki_meta WHERE key = 'editor-program'").run()
  db.close()
  assert.deepEqual(using(settings), ['off', null])
})

test('본체 데이터베이스가 깨졌으면 지우거나 새로 만들지 않고 오류로 멈춘다', () => {
  const env = isolatedEnv()
  open(env).close()
  const { mainPath } = storagePaths(env)
  for (const suffix of ['-wal', '-shm']) fs.rmSync(mainPath + suffix, { force: true })
  const junk = Buffer.from('깨진 파일'.repeat(500))
  fs.writeFileSync(mainPath, junk)
  assert.throws(() => open(env), { code: 'WIKI_CORRUPT' })
  assert.deepEqual(fs.readFileSync(mainPath), junk)
})

test('WAL이나 디스크 보장 설정이 먹지 않으면 쓰지 않고 멈추고, 열 때 점검에서 속이 깨진 것을 찾는다', t => {
  const env = isolatedEnv()
  let store = open(env)
  store.putSeedPages(Array.from({ length: 40 }, (_, i) => rule({ id: `ref/p${i}`, body: `쪽 ${i} `.repeat(400) })), { catalogVersion: 1 })
  store.close()
  const { mainPath, indexPath } = storagePaths(env)
  const real = DatabaseSync.prototype.prepare
  for (const [name, answer] of [['journal_mode', { journal_mode: 'delete' }], ['synchronous', { synchronous: 1 }]]) {
    const mock = t.mock.method(DatabaseSync.prototype, 'prepare', function prepare(sql) { return sql.startsWith(`PRAGMA ${name}`) ? { get: () => answer } : real.call(this, sql) })
    assert.throws(() => openMainDatabase(mainPath), { code: 'WIKI_OPEN_FAILED' }, name)
    assert.throws(() => openIndexDatabase(indexPath), { code: 'WIKI_OPEN_FAILED' }, name)
    mock.mock.restore()
  }
  // 머리는 멀쩡하고 가운데 쪽만 망가진 파일. 표를 읽어 보기 전에는 모른다.
  const damage = file => {
    for (const suffix of ['-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
    const bytes = fs.readFileSync(file)
    bytes.fill(0xff, 4096 * 12, 4096 * 14)
    fs.writeFileSync(file, bytes)
    return bytes
  }
  const broken = damage(mainPath)
  assert.throws(() => open(env), { code: 'WIKI_CORRUPT' })
  assert.ok(fs.readFileSync(mainPath).equals(broken), '정본은 그대로 둔다')
  fs.rmSync(mainPath)
  damage(indexPath)
  store = open(env)
  store.putSeedPages([rule()], { catalogVersion: 1 })
  assert.deepEqual([store.listPages().length, store.health().index], [1, 'ok'], '보조 파일은 새로 만든다')
  store.close()
})

test('심볼릭 링크나 남이 읽는 폴더에는 열지 않는다', { skip: process.platform === 'win32' }, () => {
  const env = isolatedEnv()
  const elsewhere = tempDir()
  fs.mkdirSync(env.EGDESK_DATA_DIR, { recursive: true, mode: 0o700 })
  fs.symlinkSync(elsewhere, path.join(env.EGDESK_DATA_DIR, 'agent-wiki'))
  assert.throws(() => open(env), { code: 'UNSAFE_PATH' })
  fs.unlinkSync(path.join(env.EGDESK_DATA_DIR, 'agent-wiki'))
  fs.mkdirSync(path.join(env.EGDESK_DATA_DIR, 'agent-wiki'), { mode: 0o755 })
  fs.chmodSync(path.join(env.EGDESK_DATA_DIR, 'agent-wiki'), 0o755)
  assert.throws(() => open(env), { code: 'UNSAFE_PATH' })

  // 읽기 전용도 링크를 따라가지 않는다: 파일이 링크일 때, 폴더가 링크일 때.
  const other = isolatedEnv()
  open(other).close()
  const linked = isolatedEnv()
  const { rootDir, mainPath } = storagePaths(linked)
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 })
  fs.symlinkSync(storagePaths(other).mainPath, mainPath)
  assert.throws(() => open(linked, { readOnly: true }), { code: 'UNSAFE_PATH' })
  fs.rmSync(rootDir, { recursive: true })
  fs.symlinkSync(storagePaths(other).rootDir, rootDir)
  assert.throws(() => open(linked, { readOnly: true }), { code: 'UNSAFE_PATH' })
})

test('읽기 전용으로 열면 아무 파일도 만들지 않고, 있는 쪽은 읽는다', () => {
  const env = isolatedEnv()
  const empty = open(env, { readOnly: true })
  empty.putSeedPages([rule()], { catalogVersion: 1 })
  assert.equal(empty.listPages().length, 1, '저장된 것이 없으면 메모리에서만 채운다')
  assert.throws(() => empty.recordCorrection(correction()), { code: 'READ_ONLY' })
  empty.close()
  assert.equal(fs.existsSync(env.EGDESK_DATA_DIR), false)

  const writer = open(env)
  writer.putSeedPages([rule()], { catalogVersion: 1 })
  const made = writer.recordCorrection(correction())
  writer.close()
  const listing = () => fs.readdirSync(storagePaths(env).rootDir).sort().map(name => [name, fs.statSync(path.join(storagePaths(env).rootDir, name)).mtimeMs])
  const before = listing()
  const reader = open(env, { readOnly: true })
  reader.putSeedPages([rule()], { catalogVersion: 1 })
  assert.ok(reader.getPage(made.id))
  reader.close()
  assert.deepEqual(listing(), before)
})

test('본체 권한 회수(acl-policy.json)를 읽을 때마다 따른다', () => {
  const env = isolatedEnv()
  const store = open(env)
  store.putSeedPages([rule(), rule({ id: 'ref/open', kind: 'ref', sources: [{ path: 'docs/open.md', headings: [] }] })], { catalogVersion: 1 })
  const { aclPath } = storagePaths(env)
  const policy = revokedSources => fs.writeFileSync(aclPath, JSON.stringify({ epoch: 2, revokedSources, auditLog: [] }), { mode: 0o600 })
  policy([{ sourcePattern: 'repo:docs/css.md', agentId: '*' }])
  assert.deepEqual(store.listPages().map(page => page.id), ['ref/open'])
  assert.equal(store.getPage('rule/css-freeze'), null)
  policy([{ sourcePattern: 'repo:docs/*', agentId: 'someone-else' }])
  assert.equal(store.listPages().length, 2)
  policy([{ sourcePattern: 'repo:docs/*', agentId: DEFAULT_AGENT_ID }])
  assert.equal(store.listPages().length, 0)
  fs.writeFileSync(aclPath, '{깨짐', { mode: 0o600 })
  assert.throws(() => store.listPages(), { code: 'ACL_UNAVAILABLE' })
  store.close()
})

test('요청 판 표가 없던 색인을 열고 요청을 반복해도 기존 조건과 교정 신호, 집계는 유지된다', t => {
  const env = isolatedEnv()
  const scope = 'a'.repeat(64)
  const now = () => Date.parse('2026-12-01T00:00:00.000Z')
  const old = open(env, { now })
  old.rootKey = 'checkout'
  old.actionRule('s', 'common', () => ({ paused: true, readOnly: false }))
  const rules = old.sessionRules('s', 'common')
  const cue = old.setFeedbackCue('s', 'common', 'precedence', 'turn')
  assert.equal(old.recordLocalDecision(scope, 'common', ['rulePrepared']), true)
  const counts = old.localDecisionSummary(scope)
  old.close()
  const db = new DatabaseSync(storagePaths(env).indexPath)
  db.exec('DROP TABLE session_prompt_heads')
  db.close()

  const store = open(env, { now })
  t.after(() => store.close())
  store.rootKey = 'checkout'
  const read = () => store.sessionRules('s', 'common', { includePrompt: true })
  assert.deepEqual(read(), { ...rules, promptSerial: null })
  const first = store.beginPrompt('s', 'common')
  const second = store.beginPrompt('s', 'common')
  assert.ok(second > first)
  assert.deepEqual(read(), { ...rules, promptSerial: second })
  assert.deepEqual(store.sessionRules('s', 'common'), rules)
  assert.deepEqual(store.feedbackCue('s', 'common', 'turn'), cue)
  assert.deepEqual(store.localDecisionSummary(scope), counts)
})

test('기존 색인에 교정 신호 표를 추가해도 조건, 변동, 구간별 전달과 앞 답의 반응 기록은 그대로 남는다', () => {
  const env = isolatedEnv()
  let store = open(env)
  store.rootKey = 'checkout'
  store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max: 2 } }))
  store.actionRule('s', 'common', () => ({ paused: true, readOnly: false }))
  const rules = store.sessionRules('s', 'common')
  const packet = { sessionId: 's', items: [{ key: 'rule/css-freeze', rev: 1 }] }
  store.newEpoch('s')
  store.newEpoch('s')
  assert.deepEqual(store.deliver(packet), packet.items)
  store.close()
  const db = new DatabaseSync(storagePaths(env).indexPath)
  db.exec('DROP TABLE session_feedback_cues')
  db.prepare('INSERT INTO turn_feedback (session_hash, turn_no, recorded_at, reaction_pct) VALUES (?, 1, ?, 40)')
    .run('a'.repeat(64), '2026-12-01T00:00:00.000Z')
  const reactions = db.prepare('SELECT * FROM turn_feedback').all()
  db.close()

  store = open(env)
  store.rootKey = 'checkout'
  assert.equal(store.feedbackCue('s', 'common'), null)
  const saved = store.setFeedbackCue('s', 'common', 'precedence', 'turn')
  store.close()
  store = open(env)
  store.rootKey = 'checkout'
  assert.deepEqual(store.feedbackCue('s', 'common', 'turn'), { cue: 'precedence', serial: saved.serial })
  store.clearFeedbackCue('s', 'common', 'turn')
  assert.deepEqual(store.sessionRules('s', 'common'), rules)
  assert.deepEqual(store.deliver(packet), [])
  store.close()
  const migrated = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  assert.deepEqual(migrated.prepare('SELECT * FROM turn_feedback').all(), reactions)
  migrated.close()
})

test('변동 표만 없던 색인은 두 조건을 그대로 복원하고 이후 실제로 달라진 부분만 남긴다', () => {
  const env = isolatedEnv()
  let store = open(env)
  store.rootKey = 'checkout'
  const cap = max => store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max } }))
  cap(2)
  const workers = store.workerRule('s', 'common')
  const paused = store.actionRule('s', 'common', () => ({ paused: true, readOnly: false }))
  store.close()
  const db = new DatabaseSync(storagePaths(env).indexPath)
  db.exec('DROP TABLE session_rule_changes')
  db.close()

  store = open(env)
  store.rootKey = 'checkout'
  assert.deepEqual(store.workerRule('s', 'common'), workers)
  assert.deepEqual(store.actionRule('s', 'common'), paused)
  cap(2)
  store.actionRule('s', 'common', previous => previous)
  assert.deepEqual(store.ruleChanges('s', 'common'), [])
  cap(3)
  store.actionRule('s', 'common', () => ({ paused: false, readOnly: true }))
  assert.deepEqual(store.ruleChanges('s', 'common').map(row => row.kind), ['workerMax', 'resumed', 'readOnlyStarted'])
  store.close()
})

test('예전 모양의 보조 표가 남아 있어도 전달 기록과 쪽을 빠뜨리지 않고 이어 읽는다', () => {
  const env = isolatedEnv()
  let store = open(env)
  store.putSeedPages([rule()], { catalogVersion: 1 })
  store.rootKey = 'checkout'
  store.workerRule('old-session', 'common', () => ({ next: { scope: 'codex', mode: 'min', min: 1, max: null } }))
  const workers = store.workerRule('old-session', 'common')
  store.close()
  const { indexPath } = storagePaths(env)
  const db = new DatabaseSync(indexPath)
  db.exec(`DROP TABLE session_rule_changes;
    DROP TABLE session_action_rules;
    DROP TABLE session_deliveries;
    CREATE TABLE session_deliveries (session_id TEXT NOT NULL, page_id TEXT NOT NULL, rev INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (session_id, page_id));
    INSERT INTO session_deliveries VALUES ('old-session', 'rule/css-freeze', 1, '2026-12-01T00:00:00.000Z');
    ALTER TABLE dev_wiki_pages DROP COLUMN paired_tests_json;`)
  db.close()
  store = open(env)
  store.rootKey = 'checkout'
  assert.deepEqual(store.ruleChanges('old-session', 'common'), [], '기존 기록에서 변동을 추측하지 않는다')
  assert.equal(store.actionRule('old-session', 'common'), null)
  assert.equal(store.actionRule('old-session', 'common', () => ({ paused: true, readOnly: false })).paused, true)
  assert.deepEqual(store.ruleChanges('old-session', 'common').map(row => row.kind), ['paused'])
  assert.deepEqual(store.workerRule('old-session', 'common'), workers)
  assert.deepEqual(store.deliver({ sessionId: 'old-session', items: [{ key: 'rule/css-freeze', rev: 1 }] }).map(item => item.key), [], '이미 전달한 판은 다시 내지 않는다')
  assert.deepEqual(store.deliver({ sessionId: 'old-session', items: [{ key: 'rule/css-freeze', rev: 2 }] }).map(item => item.key), ['rule/css-freeze'])
  store.putSeedPages([rule()], { catalogVersion: 1 })
  assert.deepEqual(store.getPage('rule/css-freeze').pairedTests, ['app/surface.test.mjs'], '빠진 열은 채워진다')
  store.close()
})

const mixedDeadline = () => ({ until: deadlineTime(86_400_000), remaining: 0 })
const mixedPatch = promptSerial => ({
  promptSerial, deadline: mixedDeadline(),
  resources: { codexTier: 'standard', serialHeavy: true, creditHold: true, entitlement: false },
  restriction: { paused: false, readOnly: true },
  worker: () => ({ next: { scope: 'agents', mode: 'range', min: 1, max: 3 }, temporary: true }),
})
// 현재값이 같아 보여도 이전 판, 한시 조건의 종료, 변동 이력에 일부 쓰기가 남을 수 있다.
const mixedRows = db => Object.fromEntries([
  'session_prompt_heads', 'session_prompt_traces', 'session_worker_rules', 'session_action_rules',
  'session_deadline_rules', 'session_codex_tiers', 'session_resource_rules', 'session_credit_holds',
  'session_rule_changes', 'session_condition_fences', 'dev_wiki_meta', 'sqlite_sequence',
].map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]))

test('복합 조건은 같은 요청의 인원, 제한, 마감과 비용 조건을 함께 적용하고 기존 단독 API와 같은 값을 돌려준다', t => {
  const { store, env, root, db, clock, connect } = recoveryFixture(t)
  const reference = recoveryFixture(t)
  const id = 'private-mixed-session'
  const notice = '저장하지 않을 복합 지시 원문 표식'
  const initial = { scope: 'agents', mode: 'max', min: null, max: 4 }
  for (const target of [store, reference.store]) target.workerRule(id, 'common', () => ({ next: initial }))
  store.actionRule(id, 'common', () => ({ paused: true, readOnly: false }))
  store.resourceRules(id, 'common', { entitlement: true })
  const prior = store.deadlineRules(id, 'common', {
    promptSerial: store.beginPrompt(id, 'common'), until: deadlineTime(60_000), remaining: 65,
  })
  clock(1000)
  const patch = mixedPatch(store.beginPrompt(id, 'common'))
  const update = previous => {
    assert.deepEqual(previous, initial)
    return { next: { scope: 'agents', mode: 'range', min: 1, max: previous.max - 1 }, temporary: true, notice }
  }
  clock(1500)
  reference.clock(1500)
  const expectedWorker = reference.store.workerRule(id, 'common', update)
  const metadata = () => ({
    keys: db.prepare('SELECT * FROM dev_wiki_meta ORDER BY key').all(),
    tables: db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all(),
  })
  const before = metadata()
  let calls = 0
  const result = store.applyWorkingRules(id, 'common', { ...patch, worker(previous) { calls++; return update(previous) } })
  assert.equal(calls, 1)
  const peer = connect()
  const view = peer.sessionRules(id, 'common', { includeDeadline: true, includePrompt: true, includeResources: true })
  assert.deepEqual(result, { worker: expectedWorker, action: view.action, deadline: view.deadline, resources: view.resources })
  assert.equal(view.promptSerial, patch.promptSerial)
  assert.deepEqual(view.worker, reference.store.workerRule(id, 'common'))
  assert.deepEqual(view.action, { paused: true, readOnly: true, serial: view.action.serial })
  assert.deepEqual(view.deadline, {
    now: deadlineTime(1500), previous: prior.current,
    current: { serial: view.deadline.current.serial, at: deadlineTime(1000), ...patch.deadline },
  })
  assert.ok(view.deadline.current.serial > prior.current.serial)
  const { serialHeavy, creditHold, codexTier } = view.resources
  for (const serial of [serialHeavy, creditHold, codexTier.serial]) assert.ok(Number.isSafeInteger(serial) && serial > 0)
  assert.deepEqual(view.resources, { serialHeavy, creditHold, entitlement: null, codexTier: { mode: 'standard', serial: codexTier.serial } })
  assert.deepEqual(view.changes.map(row => row.kind).sort(),
    ['paused', 'readOnlyStarted', 'workerMax', 'workerRange', 'workerRequestStarted'])
  assert.deepEqual(metadata(), before)
  for (const raw of [root, id, notice]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, raw), false)
})

test('복합 조건에 인원 지시가 없으면 한시 인원을 유지하고 속도만으로 비용 권한과 행동 제한을 바꾸지 않는다', t => {
  const { store } = recoveryFixture(t)
  const apply = patch => store.applyWorkingRules('s', 'common', { promptSerial: store.beginPrompt('s', 'common'), ...patch })
  store.workerRule('s', 'common', () => ({ next: { scope: 'codex', mode: 'min', min: 2, max: null } }))
  store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max: 1 }, temporary: true }))
  const worker = store.workerRule('s', 'common')
  const action = store.actionRule('s', 'common', () => ({ paused: false, readOnly: true }))
  const history = store.ruleChanges('s', 'common')
  const plan = store.resourceRules('s', 'common', { entitlement: true, serialHeavy: true })
  const first = apply({ deadline: { ...mixedDeadline(), remaining: null }, resources: { codexTier: 'standard' } })
  assert.deepEqual(first, {
    worker: null, action, deadline: store.deadlineRules('s', 'common'),
    resources: { ...plan, codexTier: { mode: 'standard', serial: first.resources.codexTier.serial } },
  })
  const second = apply({ resources: { codexTier: 'fast', creditHold: true, entitlement: false } })
  assert.deepEqual(second, { worker: null, action, deadline: first.deadline, resources: store.resourceRules('s', 'common') })
  assert.equal(second.resources.codexTier.mode, 'fast')
  assert.equal(second.resources.serialHeavy, plan.serialHeavy)
  assert.ok(second.resources.creditHold > 0)
  assert.equal(second.resources.entitlement, null)
  assert.deepEqual(store.ruleChanges('s', 'common'), history)
  const third = apply({ deadline: { ...mixedDeadline(), remaining: 100 }, restriction: { paused: true, readOnly: false } })
  assert.deepEqual(third.action, { paused: true, readOnly: true, serial: third.action.serial })
  assert.equal(third.deadline.current.remaining, 100)
  assert.deepEqual(third.resources, second.resources)
  assert.deepEqual(store.workerRule('s', 'common'), worker)
  assert.equal(store.workerRule('s', 'common', () => null).min, 2)
})

test('복합 조건은 같은 시각에도 해당 폴더, 세션, 채널의 최신 요청에서만 인원 콜백을 실행한다', t => {
  const { store, db, clock, connect, root } = recoveryFixture(t)
  const peer = connect()
  const reader = connect(true)
  const old = store.beginPrompt('s', 'common')
  store.beginPrompt('other', 'common')
  store.beginPrompt('s', 'antigravity')
  store.rootKey = 'other'
  store.beginPrompt('s', 'common')
  const promptSerial = peer.beginPrompt('s', 'common')
  const before = mixedRows(db)
  const skip = (target, id, channel, serial = promptSerial) => {
    const patch = { ...mixedPatch(serial), worker: () => assert.fail('일치하지 않는 요청의 인원을 바꿀 수 없다') }
    assert.equal(target.applyWorkingRules(id, channel, patch), null)
  }
  skip(store, 's', 'common')
  store.rootKey = root
  skip(reader, 's', 'common')
  skip(store, 's', 'common', old)
  skip(store, 's', 'antigravity')
  skip(store, 'other', 'common')
  skip(store, 'missing', 'common')
  clock(-1)
  skip(store, 's', 'common')
  clock(600_001)
  skip(store, 's', 'common')
  assert.deepEqual(mixedRows(db), before)
  clock(600_000)
  const next = { scope: 'codex', mode: 'min', min: 2, max: null }
  const result = store.applyWorkingRules('s', 'common', { promptSerial, deadline: mixedDeadline(),
    worker(previous) { assert.equal(previous, null); return { next } } })
  assert.equal(result.worker.min, 2)
  assert.equal(result.action, null)
  assert.equal(result.resources, null)
  assert.equal(result.deadline.current.at, deadlineTime())
  assert.equal(peer.workerRule('s', 'common').min, 2)
  assert.equal(peer.workerRule('s', 'antigravity'), null)
  assert.equal(peer.deadlineRules('other', 'common').current, null)
})

test('복합 조건은 마감이나 속도를 포함한 두 조건 이상만 받고 완화, 비용 허용, 잘못된 콜백을 거부한다', t => {
  const { store, db, clock } = recoveryFixture(t)
  store.actionRule('s', 'common', () => ({ paused: true, readOnly: true }))
  store.resourceRules('s', 'common', { creditHold: true })
  const promptSerial = store.beginPrompt('s', 'common')
  clock(1000)
  const valid = mixedPatch(promptSerial)
  const { deadline, worker, restriction } = valid
  const before = mixedRows(db)
  const invalid = [
    null, [], {}, Object.create(valid), { ...valid, prompt: '원문' }, { ...valid, [Symbol('extra')]: 1 },
    { promptSerial }, { promptSerial, deadline }, { promptSerial, resources: { codexTier: 'fast' } },
    { promptSerial, worker, restriction }, { promptSerial, restriction, resources: { serialHeavy: true, creditHold: true, entitlement: false } },
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, String(promptSerial), null].map(promptSerial => ({ ...valid, promptSerial })),
    ...[null, {}, { until: deadline.until }, { until: null, remaining: null }, { ...deadline, at: deadlineTime() },
      ...[deadlineTime(), deadlineTime(999), deadlineTime(deadlineTtl + 1), '2026-12-02T00:00:00Z'].map(until => ({ ...deadline, until })),
      ...[-1, 101, 0.5, '1', undefined].map(remaining => ({ ...deadline, remaining })),
    ].map(deadline => ({ ...valid, deadline })),
    ...[null, {}, { codexTier: 'Fast' }, { codexTier: null }, { serialHeavy: false }, { serialHeavy: 1 },
      { entitlement: true }, { entitlement: false }, { creditHold: true }, { creditHold: false, entitlement: false },
      { codexTier: 'fast', entitlement: true }, { codexTier: 'standard', creditHold: false },
      { creditHold: true, entitlement: true }, { serialHeavy: true, quota: 10 },
    ].map(resources => ({ ...valid, resources })),
    ...[null, { paused: true }, { paused: 1, readOnly: true }, { paused: false, readOnly: false },
      { ...restriction, note: '원문' }].map(restriction => ({ ...valid, restriction })),
    ...[null, {}, () => null, () => ({}), () => ({ next: { scope: 'agents', mode: 'max', min: null, max: -1 } }),
      ...['withdrawn', 'clarify'].map(mode => () => ({ next: { scope: 'agents', mode, min: null, max: null } })),
    ].map(worker => ({ ...valid, worker })),
  ]
  for (const [index, patch] of invalid.entries()) {
    assert.throws(() => store.applyWorkingRules('s', 'common', patch), { code: 'INVALID_INPUT' }, '잘못된 조합 ' + index)
  }
  assert.deepEqual(mixedRows(db), before)
})

test('복합 조건의 인원 콜백에서 일어난 동작도 예외가 나면 같은 거래에서 되돌린다', t => {
  const { store, db } = recoveryFixture(t)
  const prior = { scope: 'agents', mode: 'min', min: 1, max: null }
  store.workerRule('s', 'common', () => ({ next: prior }))
  const promptSerial = store.beginPrompt('s', 'common')
  const before = mixedRows(db)
  assert.throws(() => store.applyWorkingRules('s', 'common', {
    ...mixedPatch(promptSerial),
    worker(previous) {
      assert.deepEqual(previous, prior)
      store.clearWorkerRule('s', 'common')
      throw new Error('인원 판정 중단')
    },
  }), /인원 판정 중단/)
  assert.deepEqual(mixedRows(db), before)
  const result = store.applyWorkingRules('s', 'common', {
    promptSerial, resources: { codexTier: 'fast' },
    worker: previous => ({ next: { scope: 'agents', mode: 'max', min: null, max: previous.min + 1 } }),
  })
  assert.equal(result.worker.max, 2)
  assert.deepEqual(result.deadline, { now: deadlineTime(), current: null, previous: null })
  assert.deepEqual(result.resources, { serialHeavy: null, entitlement: null,
    codexTier: { mode: 'fast', serial: result.resources.codexTier.serial } })
})

test('복합 조건은 SQLite가 쓰기를 중단하거나 조용히 무시해도 일부 변경과 성공 응답을 남기지 않는다', t => {
  const { store, db, clock } = recoveryFixture(t)
  store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max: 4 } }))
  store.workerRule('s', 'common', () => ({ next: { scope: 'agents', mode: 'max', min: null, max: 1 }, temporary: true }))
  store.actionRule('s', 'common', () => ({ paused: true, readOnly: false }))
  store.resourceRules('s', 'common', { entitlement: true })
  // 마감 삽입뿐 아니라 한도를 넘은 옛 판 삭제도 같은 거래다.
  for (let remaining = 0; remaining < 32; remaining++) {
    store.deadlineRules('s', 'common', { promptSerial: store.beginPrompt('s', 'common'), until: deadlineTime(60_000), remaining })
  }
  clock(1000)
  const promptSerial = store.beginPrompt('s', 'common')
  const apply = () => store.applyWorkingRules('s', 'common', mixedPatch(promptSerial))
  clock(1500)
  const before = mixedRows(db)
  assert.equal(before.session_deadline_rules.length, 32)
  const failures = [
    ['session_worker_rules', 'UPDATE', "OLD.lifetime = 'request'"],
    ['session_worker_rules', 'INSERT'],
    ['session_action_rules', 'INSERT'],
    ['session_rule_changes', 'INSERT', "NEW.kind = 'workerRange'"],
    ['session_rule_changes', 'INSERT', "NEW.kind = 'readOnlyStarted'"],
    ['session_deadline_rules', 'INSERT'],
    ['session_deadline_rules', 'DELETE'],
    ['session_resource_rules', 'INSERT', "NEW.kind = 'serialHeavy'"],
    ['session_resource_rules', 'DELETE', "OLD.kind = 'entitlement'"],
    ['session_credit_holds', 'INSERT'],
    ['session_codex_tiers', 'INSERT'],
    ['session_condition_fences', 'INSERT UPDATE'],
  ]
  for (const failure of ["ABORT, 'stop_mixed'", 'IGNORE']) {
    for (const [table, operation, when = '1'] of failures) {
      const label = [failure, table, operation, when].join(' ')
      const operations = operation.split(' ')
      for (const op of operations) db.exec(`CREATE TRIGGER stop_mixed_${op} BEFORE ${op} ON ${table}
        WHEN ${when} BEGIN SELECT RAISE(${failure}); END`)
      try {
        assert.throws(apply, label)
        assert.deepEqual(mixedRows(db), before, label)
      } finally {
        for (const op of operations) db.exec(`DROP TRIGGER stop_mixed_${op}`)
      }
    }
  }
  const result = apply()
  assert.equal(result.deadline.previous.remaining, 31)
  assert.equal(result.deadline.current.remaining, 0)
  assert.equal(result.resources.entitlement, null)
  assert.ok(result.resources.creditHold)
  assert.equal(store.workerRule('s', 'common').mode, 'range')
  assert.equal(mixedRows(db).session_deadline_rules.length, 32)
})

function savedConditionFixture(t, offset = 0) {
  const { store, db, clock, ...fixture } = recoveryFixture(t)
  const id = 'private-saved-session', turnId = 'private-saved-turn'
  const prompt = '지시 저장 시험의 질문 원문', text = '지시 저장 시험의 첨부 원문'
  const digest = (kind, value) => traceDigest(JSON.stringify([traceScope, id, kind, value]))
  const proof = { scope: traceScope, turnId, promptHash: digest('prompt', prompt) }
  clock(offset)
  store.setCodexPromptOptIn(id, true)
  const begin = () => store.beginPrompt(id, 'common', proof)
  const tier = (serial, codexTier = 'standard') => store.resourceRules(id, 'common', { codexTier }, serial)
  const finish = (serial, { target = store, scope = traceScope, cursor = 1000 + serial, ...patch } = {}) =>
    target.recordPromptTrace(id, scope, traceInput(serial, { turnId, promptHash: proof.promptHash,
      textHash: digest('context', text), ...(cursor === null ? {} : { cursor }), ...patch }))
  const read = (target = store) => target.promptTraces(id, traceScope, { includeConditions: true })
  const count = () => db.prepare('SELECT count(*) AS n FROM session_prompt_conditions').get().n
  return { ...fixture, store, db, clock, id, begin, tier, finish, read, count, raw: [id, turnId, prompt, text] }
}

test('지시 저장 근거는 원문 없이 입력, 저장, 준비 시각을 구분하고 요청한 개인 이력에만 붙는다', t => {
  const { env, store, id, db, key, clock, connect, begin, finish, read, count, raw } = savedConditionFixture(t)
  const serial = begin()
  clock(125)
  const until = deadlineTime(1000)
  assert.ok(store.applyWorkingRules(id, 'common', { promptSerial: serial, deadline: { until, remaining: 25 }, resources: { codexTier: 'standard' } }))
  assert.equal(count(), 0)
  clock(350)
  assert.equal(finish(serial), true)
  const [plain] = store.promptTraces(id, traceScope)
  assert.equal(plain.at, deadlineTime())
  assert.equal(plain.preparedAt, deadlineTime(350))
  assert.equal(Object.hasOwn(plain, 'saved'), false)
  for (const options of [{}, { includeConditions: 1 }, Object.create({ includeConditions: true })])
    assert.deepEqual(store.promptTraces(id, traceScope, options), [plain])
  const saved = { at: deadlineTime(125), deadline: until, tier: 'standard' }
  assert.deepEqual(read(connect()), [{ ...plain, saved }])
  assert.deepEqual({ ...db.prepare('SELECT * FROM session_prompt_conditions').get() }, {
    context_key: key(id), scope_hash: traceScope, serial, saved_at: saved.at, deadline: until, tier: 'standard',
  })
  for (const value of raw) assert.equal(bytesContain(env.EGDESK_DATA_DIR, value), false)
  clock(1001)
  assert.deepEqual(read()[0].saved, saved)
  clock(14 * 86_400_000)
  store.pruneSessions()
  assert.equal(count(), 0)
})

test('지시 저장 근거는 같은 시각에도 요청 번호로 연결하고 직접 철회와 권한 전환에 따른 자동 삭제를 구별한다', t => {
  const { store, id, clock, begin, tier, finish, read, count } = savedConditionFixture(t)
  const at = deadlineTime(), until = deadlineTime(60_000)
  const deadline = (promptSerial, until) => store.deadlineRules(id, 'common', { promptSerial, until, remaining: null })
  const first = begin()
  deadline(first, until)
  assert.equal(finish(first), true)
  const second = begin()
  const fast = tier(second, 'fast')
  assert.equal(finish(second), true)
  assert.equal(tier(first), null)
  assert.deepEqual(store.resourceRules(id, 'common'), fast)
  const third = begin()
  tier(third, null)
  assert.equal(finish(third), true)
  const fourth = begin()
  deadline(fourth, null)
  assert.equal(finish(fourth), true)
  const implicit = begin()
  store.resourceRules(id, 'common', { codexTier: 'standard' })
  assert.equal(finish(implicit), true)
  const switched = begin()
  assert.ok(store.resourceRules(id, 'common', { entitlement: true }, switched).entitlement)
  assert.equal(finish(switched), true)
  assert.deepEqual(read().map(row => [row.serial, row.saved]), [
    [switched, undefined], [implicit, undefined], [fourth, { at, deadline: 'withdraw' }],
    [third, { at, tier: 'withdraw' }], [second, { at, tier: 'fast' }], [first, { at, deadline: until }],
  ])
  const stale = begin()
  clock(600_001)
  assert.equal(tier(stale), null)
  assert.ok(store.resourceRules(id, 'common').entitlement)
  store.setCodexPromptOptIn(id, false)
  assert.equal(count(), 0)
})

test('지시 저장 근거는 사본, 범위, 턴, 질문 지문, 위치와 본문이 맞는 요청에서만 한 번 쓴다', t => {
  const { store, id, begin, tier, finish, count, connect } = savedConditionFixture(t)
  const peer = connect()
  for (const patch of [{ scope: 'c'.repeat(64) }, { turnId: 'other' }, { promptHash: 'd'.repeat(64) },
    { cursor: null }, { textHash: null }, { target: peer }]) {
    const serial = begin()
    assert.ok(tier(serial))
    finish(serial, patch)
    if (patch.scope) finish(serial)
    assert.equal(count(), 0)
  }
  const unbound = store.beginPrompt(id, 'common')
  tier(unbound)
  assert.equal(finish(unbound), true)
  const foreign = begin()
  assert.equal(store.resourceRules(id, 'antigravity', { codexTier: 'fast' }, foreign), null)
  peer.resourceRules(id, 'common', { codexTier: 'fast' }, foreign)
  assert.equal(finish(foreign), true)
  const incomplete = begin()
  assert.equal(finish(incomplete), true)
  tier(incomplete)
  assert.equal(finish(incomplete), false)
  assert.equal(count(), 0)
  const revoked = begin()
  tier(revoked)
  store.setCodexPromptOptIn(id, false)
  store.setCodexPromptOptIn(id, true)
  assert.equal(finish(revoked), false)
})

test('지시 저장 근거의 거래가 무시되면 준비와 위치도 함께 거부하고 이미 저장한 조건은 유지한다', t => {
  const { store, db, id, begin, tier, finish, count, read } = savedConditionFixture(t)
  const serial = begin()
  const saved = tier(serial)
  db.exec('CREATE TRIGGER ignore_saved BEFORE INSERT ON session_prompt_conditions BEGIN SELECT RAISE(IGNORE); END')
  assert.equal(finish(serial), false)
  assert.deepEqual(read(), [])
  assertStoredCursors(db, [])
  assert.equal(count(), 0)
  assert.deepEqual(store.resourceRules(id, 'common'), saved)
  db.exec('DROP TRIGGER ignore_saved')
  const failed = begin()
  db.exec('CREATE TRIGGER ignore_tier BEFORE INSERT ON session_codex_tiers BEGIN SELECT RAISE(IGNORE); END')
  assert.throws(() => tier(failed, 'fast'))
  assert.equal(finish(failed), true)
  assert.equal(count(), 0)
  assert.deepEqual(store.resourceRules(id, 'common'), saved)
})

test('지시 저장 근거 시각이 범위 밖이거나 구버전에 표가 없으면 원래 준비 행만 읽는다', t => {
  const offset = Date.now() - deadlineStart - 5000
  const { env, root, store, db, id, begin, tier, finish, read } = savedConditionFixture(t, offset)
  const serial = begin()
  tier(serial)
  assert.equal(finish(serial), true)
  const original = store.promptTraces(id, traceScope)
  assert.equal(read()[0].saved.tier, 'standard')
  for (const delta of [-1, 1]) {
    db.prepare('UPDATE session_prompt_conditions SET saved_at = ?').run(deadlineTime(offset + delta))
    assert.deepEqual(read(), original)
  }
  db.exec('DROP TABLE session_prompt_conditions')
  const reader = openPromptTraceStore({ env })
  reader.rootKey = root
  try { assert.deepEqual(read(reader), original) } finally { reader.close() }
  assert.equal(db.prepare("PRAGMA table_list('session_prompt_conditions')").get(), undefined)
})

function editionFields(id, included = 2, firstRev = included) {
  const editions = Array.from({ length: included }, (_, i) => {
    const page = 'rule/private-edition-' + i, rev = firstRev - i
    return {
      pageHash: promptDigest(traceScope, id, 'page', page), rev,
      editionHash: promptDigest(traceScope, id, 'edition', [page, rev, '비공개 시험 제목', '전달 시험의 비공개 본문 ' + i]),
      stale: i % 2 === 1,
    }
  })
  return { selected: included + 1, included, editions }
}

test('전달한 판은 첫 질문에 위치가 없어도 순서대로 저장하고 지시 저장 근거와 독립적으로 조회한다', t => {
  const { env, store, db, id, key, begin, tier, finish, connect, read } = savedConditionFixture(t)
  const fields = editionFields(id)
  const first = begin()
  assert.equal(finish(first, { ...fields, cursor: null }), true)
  const second = begin()
  tier(second)
  const reversed = fields.editions.toReversed()
  assert.equal(finish(second, { ...fields, editions: reversed }), true)
  const without = begin()
  assert.equal(finish(without, { selected: fields.selected, included: fields.included }), true)
  const peer = connect()
  const query = options => peer.promptTraces(id, traceScope, options)
  const plain = store.promptTraces(id, traceScope)
  const [legacy, current, initial] = plain
  assert.deepEqual(plain.map(row => row.serial), [without, second, first])
  assert.equal(Object.hasOwn(initial, 'cursor'), false)
  assert.ok(plain.every(row => !Object.hasOwn(row, 'editions') && !Object.hasOwn(row, 'saved')))
  for (const options of [undefined, { includeEditions: 1 }, Object.create({ includeEditions: true })])
    assert.deepEqual(query(options), plain)
  const saved = { at: deadlineTime(), tier: 'standard' }
  assert.deepEqual(read(peer), [legacy, { ...current, saved }, initial])
  const expected = [legacy, { ...current, editions: reversed }, { ...initial, editions: fields.editions }]
  assert.deepEqual(query({ includeEditions: true }), expected)
  assert.deepEqual(query({ includeEditions: true, includeConditions: true }), [legacy, { ...expected[1], saved }, expected[2]])
  assert.deepEqual(peer.promptTraces(id, 'd'.repeat(64), { includeEditions: true }), [])
  const { editions_json, binding_hash, ...identity } = db.prepare('SELECT * FROM session_prompt_editions WHERE serial = ?').get(first)
  assert.deepEqual(identity, { context_key: key(id), serial: first, scope_hash: traceScope })
  assert.deepEqual(JSON.parse(editions_json), fields.editions)
  assert.match(binding_hash, /^[a-f0-9]{64}$/)
  for (const hash of [binding_hash, fields.editions[0].pageHash, fields.editions[0].editionHash])
    assert.equal(JSON.stringify(plain).includes(hash), false)
  for (const raw of ['rule/private-edition-', '비공개 시험 제목', '전달 시험의 비공개 본문'])
    assert.equal(bytesContain(env.EGDESK_DATA_DIR, raw), false)
})

test('전달한 판은 턴과 본문, 포함한 글 수, 서로 다른 글 지문과 네 필드가 모두 유효해야 저장한다', t => {
  const { store, db, id, begin, finish } = savedConditionFixture(t)
  const serial = begin()
  const fields = editionFields(id)
  const [first, second] = fields.editions
  const write = patch => finish(serial, { ...fields, cursor: null, ...patch })
  for (const patch of [{ turnId: null }, { textHash: null }, { included: 1 }, { editions: null },
    { editions: JSON.stringify(fields.editions) }, editionFields(id, 0), editionFields(id, 33)])
    assert.equal(write(patch), false)
  for (const bad of [null, { ...second, title: '보관 금지 제목' }, { ...second, pageHash: first.pageHash },
    { ...second, pageHash: 'A'.repeat(64) }, { ...second, editionHash: 'f'.repeat(63) },
    { ...second, rev: 0 }, { ...second, rev: 1.5 }, { ...second, rev: Number.MAX_SAFE_INTEGER + 1 },
    { ...second, stale: 1 }, { pageHash: second.pageHash, rev: 1, editionHash: second.editionHash }])
    assert.equal(write({ editions: [first, bad] }), false)
  assert.deepEqual(store.promptTraces(id, traceScope), [])
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_editions').get().n, 0)
  const limit = editionFields(id, 32, Number.MAX_SAFE_INTEGER)
  assert.equal(write(limit), true)
  assert.deepEqual(store.promptTraces(id, traceScope, { includeEditions: true })[0].editions, limit.editions)
})

test('전달한 판은 동의한 대화의 준비 기록을 따라 32건 제한, 동의 철회와 14일 만료 때 함께 지운다', t => {
  const { store, db, id, begin, finish, clock } = savedConditionFixture(t)
  const other = 'other-edition-session'
  const writeOther = serial => store.recordPromptTrace(other, traceScope, traceInput(serial, {
    turnId: 'other-turn', textHash: promptDigest(traceScope, other, 'context', '다른 안내'), ...editionFields(other, 1),
  }))
  const stored = () => db.prepare('SELECT serial FROM session_prompt_editions ORDER BY serial').all().map(row => row.serial)
  assert.equal(writeOther(store.beginPrompt(other, 'common')), false)
  store.setCodexPromptOptIn(other, true)
  const kept = store.beginPrompt(other, 'common')
  assert.equal(writeOther(kept), true)
  const serials = Array.from({ length: 33 }, () => {
    const serial = begin()
    assert.equal(finish(serial, editionFields(id, 1)), true)
    return serial
  })
  assert.deepEqual(stored(), [kept, ...serials.slice(1)])
  store.setCodexPromptOptIn(id, false)
  assert.deepEqual(store.promptTraces(id, traceScope, { includeEditions: true }), [])
  assert.deepEqual(stored(), [kept])
  assert.deepEqual(store.promptTraces(other, traceScope, { includeEditions: true })[0].editions, editionFields(other, 1).editions)
  clock(14 * 86_400_000)
  store.pruneSessions()
  assert.deepEqual(stored(), [])
})

test('전달한 판의 순서나 연결된 준비 행이 바뀌거나 옛 색인에 표가 없으면 그 근거만 뺀다', t => {
  const { env, root, db, id, store, begin, tier, finish, read, connect } = savedConditionFixture(t, Date.now() - deadlineStart - 5000)
  const fields = editionFields(id)
  const first = begin()
  tier(first)
  assert.equal(finish(first, fields), true)
  const second = begin()
  const reversed = fields.editions.toReversed()
  assert.equal(finish(second, { ...fields, editions: reversed }), true)
  const query = (target = store) => target.promptTraces(id, traceScope, { includeEditions: true, includeConditions: true })
  const [current, initial] = read()
  assert.equal(initial.saved.tier, 'standard')
  const intact = { ...current, editions: reversed }
  assert.deepEqual(query(), [intact, { ...initial, editions: fields.editions }])
  const copy = db.prepare('SELECT editions_json, binding_hash FROM session_prompt_editions WHERE serial = ?').get(second)
  db.prepare('UPDATE session_prompt_editions SET editions_json = ? WHERE serial = ?').run(copy.editions_json, first)
  assert.deepEqual(query(), [intact, initial])
  db.prepare('UPDATE session_prompt_editions SET binding_hash = ? WHERE serial = ?').run(copy.binding_hash, first)
  assert.deepEqual(query(), [intact, initial])
  const textHash = traceDigest('교체한 안내')
  db.prepare('UPDATE session_prompt_traces SET text_hash = ? WHERE serial = ?').run(textHash, second)
  const original = [{ ...current, textHash }, initial]
  assert.deepEqual(query(), original)
  db.exec('DROP TABLE session_prompt_editions')
  const reader = openPromptTraceStore({ env })
  reader.rootKey = root
  try { assert.deepEqual(query(reader), original) } finally { reader.close() }
  assert.equal(db.prepare("PRAGMA table_list('session_prompt_editions')").get(), undefined)
  assert.deepEqual(query(connect()), original)
})

test('전달한 판 쓰기가 무시되면 준비, 위치와 지시 저장 근거를 함께 되돌리고 적용한 지시는 유지한다', t => {
  const { store, db, id, begin, tier, finish, read, count } = savedConditionFixture(t)
  const serial = begin()
  const saved = tier(serial)
  db.exec('CREATE TRIGGER ignore_editions BEFORE INSERT ON session_prompt_editions BEGIN SELECT RAISE(IGNORE); END')
  assert.equal(finish(serial, editionFields(id)), false)
  assert.deepEqual(read(), [])
  assertStoredCursors(db, [])
  assert.equal(count(), 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_editions').get().n, 0)
  assert.deepEqual(store.resourceRules(id, 'common'), saved)
})

function assertResourceDeleteRollback(db, kind, write) {
  const [table, when] = {
    codexTier: ['session_codex_tiers', '1'],
    creditHold: ['session_credit_holds', '1'],
    entitlement: ['session_resource_rules', "OLD.kind = 'entitlement'"],
    serialHeavy: ['session_resource_rules', "OLD.kind = 'serialHeavy'"],
  }[kind]
  const before = mixedRows(db)
  db.exec(`CREATE TRIGGER ignore_resource_delete BEFORE DELETE ON ${table}
    WHEN ${when} BEGIN SELECT RAISE(IGNORE); END`)
  try {
    assert.throws(write, { code: 'WIKI_WRITE_FAILED' }, kind)
    assert.deepEqual(mixedRows(db), before, kind)
  } finally { db.exec('DROP TRIGGER ignore_resource_delete') }
}

test('자원 철회 실패 시 기존 Standard 판을 유지하고 실패한 요청에 철회 근거를 붙이지 않는다', t => {
  const { store, db, id, clock, connect, begin, tier, finish, read } = savedConditionFixture(t)
  const first = begin()
  const previous = tier(first, 'standard')
  assert.equal(previous.codexTier.mode, 'standard')
  assert.equal(finish(first), true)
  clock(1000)
  const failed = begin()
  clock(1100)
  assertResourceDeleteRollback(db, 'codexTier', () => tier(failed, null))
  assert.deepEqual(store.resourceRules(id, 'common'), previous)
  assert.equal(finish(failed), true)
  const peer = connect()
  assert.deepEqual(peer.sessionRules(id, 'common', { includeResources: true }).resources, previous)
  assert.deepEqual(read(peer).map(row => [row.serial, row.saved]), [
    [failed, undefined], [first, { at: deadlineTime(), tier: 'standard' }],
  ])
  const retry = begin()
  assert.equal(tier(retry, null), null)
  assert.equal(finish(retry), true)
  assert.equal(peer.resourceRules(id, 'common'), null)
  assert.deepEqual(read(peer)[0].saved, { at: deadlineTime(1100), tier: 'withdraw' })
})

test('자원 철회 실패 시 전환에서 금지로 바꾸는 거래를 되돌리고 재시도 후 금지를 거둬도 옛 전환이 되살아나지 않는다', t => {
  const { store, db, clock, connect } = recoveryFixture(t)
  const change = patch => store.resourceRules('s', 'common', patch)
  const prior = change({ serialHeavy: true, entitlement: true })
  assert.ok(prior.entitlement)
  clock(1000)
  const peer = connect()
  for (const patch of [{ creditHold: true }, { creditHold: true, entitlement: false }]) {
    assertResourceDeleteRollback(db, 'entitlement', () => change(patch))
    assert.deepEqual(peer.resourceRules('s', 'common'), prior)
  }
  const held = change({ creditHold: true })
  assert.ok(held.creditHold)
  assert.equal(db.prepare("SELECT count(*) AS n FROM session_resource_rules WHERE kind = 'entitlement'").get().n, 0)
  const remaining = { serialHeavy: prior.serialHeavy, entitlement: null }
  assert.deepEqual(change({ creditHold: false }), remaining)
  assert.deepEqual(peer.resourceRules('s', 'common'), remaining)
})

test('자원 철회 실패 시 금지와 속도 중 하나라도 남으면 전환으로 교체하지 않는다', t => {
  const { store, db, clock, connect } = recoveryFixture(t)
  const change = patch => store.resourceRules('s', 'common', patch)
  const prior = change({ creditHold: true, codexTier: 'standard' })
  assert.ok(prior.creditHold && prior.codexTier)
  clock(1000)
  const peer = connect()
  for (const kind of ['creditHold', 'codexTier']) {
    assertResourceDeleteRollback(db, kind, () => change({ entitlement: true }))
    assert.deepEqual(peer.resourceRules('s', 'common'), prior)
  }
  const plan = change({ entitlement: true })
  assert.ok(plan.entitlement)
  assert.deepEqual(peer.resourceRules('s', 'common'), { serialHeavy: null, entitlement: plan.entitlement })
  assert.equal(change({ entitlement: false }), null)
  assert.equal(peer.resourceRules('s', 'common'), null)
})

test('자원 철회 실패는 네 종류의 단독 해제에서도 감지하고 이미 없는 조건의 해제는 허용한다', t => {
  const { store, db, clock, connect } = recoveryFixture(t)
  const peer = connect()
  for (const kind of ['serialHeavy', 'entitlement', 'creditHold', 'codexTier']) {
    const change = value => store.resourceRules(kind, 'common', { [kind]: value })
    const clear = () => change(kind === 'codexTier' ? null : false)
    clock(0)
    const prior = change(kind === 'codexTier' ? 'fast' : true)
    assert.ok(prior[kind])
    clock(1000)
    assertResourceDeleteRollback(db, kind, clear)
    assert.deepEqual(peer.resourceRules(kind, 'common'), prior)
    assert.equal(clear(), null)
    assert.equal(clear(), null)
    assert.equal(peer.resourceRules(kind, 'common'), null)
  }
})
