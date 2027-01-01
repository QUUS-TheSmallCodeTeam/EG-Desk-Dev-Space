// 명령줄이 세 제공자를 같은 기준으로 다루는지 본다. doctor의 대화 동의와 훅 선언, 모르는 옵션, 볼 저장소 폴더.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { workspaceHookDeclarations } from '../src/capability-evidence.mjs'
import { rootKeyOf, stampCatalog } from '../src/indexer.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore, openIntactStore, openPromptTraceStore } from '../src/store.mjs'
import { WRAPPER, fixtureRepo, installed, withoutBridge } from './helpers.mjs'

const IDS = { codex: 'codex-canary-1', claude: 'claude-canary-2', antigravity: 'agy-canary-3' }
const SESSIONS = { CODEX_THREAD_ID: IDS.codex, CLAUDE_CODE_SESSION_ID: IDS.claude, EGDESK_DEV_WIKI_AGY_SESSION: IDS.antigravity }
/** 앱의 실제 자리처럼 데이터 폴더를 홈 안에 둔다. doctor는 홈을 ~로 줄여 보인다. */
const homeRepo = () => {
  const repo = fixtureRepo()
  return { ...repo, env: { ...repo.env, EGDESK_DATA_DIR: path.join(repo.env.HOME, 'data') } }
}
const runner = (env, root) => (args, extra = {}, cwd = root) => spawnSync(WRAPPER, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' })
const put = (root, name, value) => {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const command = (event, agy) => ({ type: 'command', command: `"/outside-name/bin/egdesk-dev-wiki" ${agy ? 'hook-agy' : 'hook'} ${event}` })
const hooks = { SessionStart: [{ hooks: [command('SessionStart')] }] }
const agyHooks = { PreInvocation: [command('PreInvocation', true)] }

test('doctor는 세 제공자의 대화 감지와 동의를 구분하고 대화 번호와 홈 경로를 내지 않는다', () => {
  const { dir, env, root } = homeRepo()
  const run = runner(env, root)
  const doctor = (extra, ...args) => {
    const result = run(['doctor', ...args], extra)
    assert.equal(result.status, 0, result.stderr)
    for (const value of [...Object.values(IDS), dir, 'claude-other']) assert.ok(!result.stdout.includes(value), value)
    return result.stdout
  }
  const report = extra => {
    const value = JSON.parse(doctor(extra, '--json'))
    return { codex: value.codexTrace, claude: value.claudeTrace, antigravity: value.antigravityTrace, decisionSession: value.decisionSession }
  }
  const all = (consent, sessionDetected) => ({ codex: { sessionDetected, consent }, claude: { sessionDetected, consent }, antigravity: { sessionDetected, consent } })
  assert.deepEqual(report({}), { ...all('unspecified', false), decisionSession: undefined })
  assert.deepEqual(report(SESSIONS), { ...all('off', true), decisionSession: { optedIn: false, enabled: false, source: 'off' } })
  const store = openDevWikiStore({ env })
  try {
    store.rootKey = rootKeyOf(root)
    store.setClaudePromptOptIn(IDS.claude, true)
    assert.deepEqual(report(SESSIONS), { ...all('off', true), claude: { sessionDetected: true, consent: 'on' }, decisionSession: { optedIn: false, enabled: false, source: 'off' } }, '한 제공자의 동의를 다른 제공자가 빌리지 않는다')
    store.setCodexPromptOptIn(IDS.codex, true)
    store.setAntigravityPromptOptIn(IDS.antigravity, true)
  } finally { store.close() }
  assert.deepEqual(report({ CODEX_THREAD_ID: IDS.codex }).decisionSession, { optedIn: true, enabled: true, source: 'session' })
  const text = doctor(SESSIONS)
  for (const name of ['Codex', 'Claude Code', 'Antigravity']) assert.ok(text.includes(`  ${name} · 대화 감지, 동의 on\n`), name)
  assert.match(doctor({}), / {2}Codex · 세션 미지정\n {2}Claude Code · 세션 미지정\n {2}Antigravity · 세션 미지정\n/)
  // 직접 지정한 번호, 최신 변수, 예전 변수의 차례는 claude-trace와 같다.
  assert.equal(report({ CLAUDE_SESSION_ID: IDS.claude }).claude.consent, 'on')
  assert.equal(report({ EGDESK_DEV_WIKI_CLAUDE_SESSION: IDS.claude }).claude.consent, 'on')
  assert.equal(report({ CLAUDE_CODE_SESSION_ID: IDS.claude, CLAUDE_SESSION_ID: 'claude-other' }).claude.consent, 'on')
  const invalid = { sessionDetected: false, consent: 'invalid' }
  assert.deepEqual(report({ EGDESK_DEV_WIKI_CLAUDE_SESSION: 'claude-other', CLAUDE_CODE_SESSION_ID: IDS.claude }).claude, invalid)
  assert.deepEqual(report({ EGDESK_DEV_WIKI_AGY_SESSION: '../outside' }).antigravity, invalid)
  assert.deepEqual(report({ CODEX_THREAD_ID: IDS.codex, CODEX_SESSION_ID: 'codex-other' }).codex, invalid)
  // 읽기 전용에서도 저장된 동의를 그대로 보고, 데이터 폴더에는 아무것도 쓰지 않는다.
  const { rootDir } = storagePaths(env)
  const bytes = () => fs.readdirSync(rootDir).sort().map(name => [name, fs.readFileSync(path.join(rootDir, name)).toString('base64')])
  const before = bytes()
  assert.deepEqual(report({ ...SESSIONS, EGDESK_DEV_WIKI_READONLY: 'on' }), { ...all('on', true), decisionSession: { optedIn: true, enabled: false, source: 'off' } })
  assert.deepEqual(bytes(), before)
  const empty = path.join(env.HOME, 'empty-data')
  assert.deepEqual(report({ ...SESSIONS, EGDESK_DEV_WIKI_READONLY: 'on', EGDESK_DATA_DIR: empty }), { ...all('unknown', true), decisionSession: undefined }, '읽지 못한 것을 꺼짐이라고 하지 않는다')
  assert.equal(fs.existsSync(empty), false)
})

test('동의를 적은 표가 깨져도 doctor는 나머지를 끝까지 알리고 decision-session status는 확인할 수 없다고 답한다', () => {
  const { dir, env, root } = homeRepo()
  const run = runner(env, root)
  const store = openDevWikiStore({ env })
  try {
    store.rootKey = rootKeyOf(root)
    store.setCodexPromptOptIn(IDS.codex, true)
  } finally { store.close() }
  const extra = { CODEX_THREAD_ID: IDS.codex, EGDESK_DEV_WIKI_READONLY: 'on' }
  const read = (...args) => {
    const result = run(args, extra)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stderr, '')
    for (const value of [IDS.codex, dir, 'no such column', 'dev_wiki_meta']) assert.ok(!result.stdout.includes(value), value)
    return result.stdout
  }
  const healthy = JSON.parse(read('doctor', '--json'))
  assert.deepEqual([healthy.codexTrace.consent, healthy.decisionSession.optedIn], ['on', true])
  assert.equal(JSON.parse(read('decision-session', 'status')).optedIn, true)

  const { rootDir, indexPath } = storagePaths(env)
  const db = new DatabaseSync(indexPath)
  try { db.exec('ALTER TABLE dev_wiki_meta RENAME COLUMN value TO broken') } finally { db.close() }
  const bytes = () => fs.readdirSync(rootDir).sort().map(name => [name, fs.readFileSync(path.join(rootDir, name)).toString('base64')])
  const before = bytes()
  const { decisionSession, ...rest } = healthy
  assert.deepEqual(JSON.parse(read('doctor', '--json')), { ...rest, codexTrace: { sessionDetected: true, consent: 'unknown' } }, '읽지 못한 대화 설정만 빠지고 나머지 진단은 그대로다')
  const text = read('doctor')
  assert.match(text, / {2}Codex · 대화 감지, 동의 확인 못 함\n/)
  assert.doesNotMatch(text, /현재 Codex 대화의 직접 질문 설정/)
  assert.deepEqual(JSON.parse(read('decision-session', 'status')), { status: 'unavailable' })
  assert.deepEqual(bytes(), before)
})

/** 세 제공자가 모두 동의한 저장소. 한 번만 만들고, 부를 때마다 데이터 폴더를 처음 상태로 되돌린다. 조회 명령은 오류 글과 폴더, 대화 번호를 내지 않고 데이터 폴더를 한 바이트도 바꾸지 않아야 한다. */
let consented
const consentedRepo = () => {
  if (consented) return consented.restore()
  const { dir, env, root } = homeRepo()
  const run = runner(env, root)
  assert.equal(run(['index']).status, 0)
  const store = openDevWikiStore({ env })
  try {
    store.rootKey = rootKeyOf(root)
    store.setCodexPromptOptIn(IDS.codex, true)
    store.setClaudePromptOptIn(IDS.claude, true)
    store.setAntigravityPromptOptIn(IDS.antigravity, true)
  } finally { store.close() }
  const { rootDir, mainPath, indexPath, oldIndexPath } = storagePaths(env)
  const bytes = () => fs.readdirSync(rootDir).sort().map(name => [name, fs.readFileSync(path.join(rootDir, name)).toString('base64')])
  const read = (readOnly, ...args) => {
    const before = bytes()
    const result = run(args, { ...SESSIONS, EGDESK_DEV_WIKI_READONLY: readOnly })
    const label = `${args.join(' ')} (읽기 전용 ${readOnly})`
    assert.deepEqual([result.status, result.stderr], [0, ''], label)
    for (const value of [...Object.values(IDS), dir, 'column', 'dev_wiki_', 'database', 'SQLITE']) assert.ok(!result.stdout.includes(value), `${label}: ${value}`)
    assert.deepEqual(bytes(), before, `${label}: 데이터 폴더가 그대로다`)
    return result.stdout
  }
  const statuses = readOnly => ['decision-session', 'claude-trace', 'antigravity-trace'].map(name => JSON.parse(read(readOnly, name, 'status')))
  const damage = sql => {
    const db = new DatabaseSync(indexPath)
    try { db.exec(sql) } finally { db.close() }
  }
  const data = env.EGDESK_DATA_DIR, saved = path.join(dir, 'saved'), outside = path.join(env.HOME, 'outside')
  fs.cpSync(data, saved, { recursive: true })
  const restore = () => {
    for (const made of [data, outside]) fs.rmSync(made, { recursive: true, force: true })
    fs.cpSync(saved, data, { recursive: true })
    fs.chmodSync(rootDir, 0o700)
    return consented
  }
  consented = { env, root, run, read, statuses, damage, restore, outside, rootDir, mainPath, indexPath, oldIndexPath }
  const { decisionSession, ...healthy } = JSON.parse(read('on', 'doctor', '--json'))
  assert.deepEqual([decisionSession.optedIn, healthy.codexTrace, healthy.claudeTrace, healthy.antigravityTrace], [true, ...Object.values(everyTrace('on'))])
  assert.deepEqual(statuses('on').map(status => status.optedIn), [true, true, true])
  return Object.assign(consented, { healthy })
}
const everyTrace = consent => Object.fromEntries(['codexTrace', 'claudeTrace', 'antigravityTrace'].map(name => [name, { sessionDetected: true, consent }]))
const BROKEN_VALUE = 'ALTER TABLE dev_wiki_meta RENAME COLUMN value TO broken'
const BROKEN_ID = 'ALTER TABLE dev_wiki_pages RENAME COLUMN id TO broken'
/** 여는 때 전체를 점검하지 않는 2 MiB 넘는 색인에서 한 표의 나무(표 또는 자동 색인)만 깨뜨린다. */
const spoilLarge = (table, ...types) => ({ damage, indexPath }) => {
  damage("INSERT INTO dev_wiki_revisions (page_id, rev, title, body, written_by, at) VALUES ('large', 1, '', hex(zeroblob(2097152)), 'ai', '')")
  const db = new DatabaseSync(indexPath, { readOnly: true })
  let size, roots
  try {
    size = db.prepare('PRAGMA page_size').get().page_size
    roots = db.prepare('SELECT type, rootpage FROM sqlite_master WHERE tbl_name = ?').all(table).filter(row => types.includes(row.type)).map(row => row.rootpage)
  } finally { db.close() }
  assert.equal(roots.length, types.length)
  const bytes = fs.readFileSync(indexPath)
  for (const root of roots) bytes.fill(0x5a, (root - 1) * size, root * size)
  fs.writeFileSync(indexPath, bytes)
}
/** 쓰던 프로세스가 죽고 -shm만 사라진 모양. 마지막에 쓴 것은 -wal에만 있다. */
const strandWal = sql => ({ indexPath }) => {
  const db = new DatabaseSync(indexPath)
  let files
  try {
    db.exec(sql)
    files = ['', '-wal'].map(suffix => [indexPath + suffix, fs.readFileSync(indexPath + suffix)])
  } finally { db.close() }
  for (const [file, bytes] of files) fs.writeFileSync(file, bytes, { mode: 0o600 })
  assert.ok(files[1][1].length)
  assert.equal(fs.existsSync(`${indexPath}-shm`), false)
}
const renameToOld = ({ indexPath, oldIndexPath }) => {
  for (const suffix of ['', '-wal']) if (fs.existsSync(indexPath + suffix)) fs.renameSync(indexPath + suffix, oldIndexPath + suffix)
}

test('훅 상태 확인 시각이 잘못된 엔진만 미확인으로 두고 나머지 진단을 유지한다', () => {
  const repo = consentedRepo()
  const good = '2026-10-01T12:00:00.000Z'
  repo.damage(`INSERT INTO session_deliveries (session_id, item_key, at) VALUES
    ('secret-test-id', 'now:engine:codex', 'not-a-time'),
    ('secret-test-id', 'now:engine:claude', '${good}')`)
  for (const readOnly of ['on', 'off']) {
    const inspect = (...args) => {
      if (readOnly === 'on') return repo.read('on', 'doctor', ...args)
      const result = repo.run(['doctor', ...args], { ...SESSIONS, EGDESK_DEV_WIKI_READONLY: 'off' })
      assert.deepEqual([result.status, result.stderr], [0, ''])
      return result.stdout
    }
    const json = inspect('--json'), text = inspect()
    assert.doesNotMatch(json + text, /not-a-time|secret-test-id/)
    const report = JSON.parse(json)
    assert.deepEqual(report.hookReceipts, { claude: good })
    assert.deepEqual(report.hookReceiptEvidence.unavailableProviders, ['codex'])
    assert.equal(report.hookReceiptEvidence.currentSessionDelivery, 'unknown')
    assert.match(text, /Codex 확인 불가, Claude Code 2026-10-01 21:00 KST, Antigravity 기록 없음/)
  }
})

test('동의 표가 없어도 읽기 전용 진단은 훅 상태 확인 시각을 읽는다', () => {
  const repo = consentedRepo()
  const at = '2026-10-01T12:00:00.000Z'
  repo.damage(`INSERT INTO session_deliveries (session_id, item_key, at) VALUES ('s', 'now:engine:codex', '${at}'); DROP TABLE dev_wiki_meta`)
  const report = JSON.parse(repo.read('on', 'doctor', '--json'))
  assert.equal(report.codexTrace.consent, 'unknown')
  assert.equal(report.hookReceiptEvidence.available, true)
  assert.deepEqual(report.hookReceipts, { codex: at })
})

// 동의 표만 손상된 경우 훅 확인 기록은 여전히 읽을 수 있다.
for (const [name, spoil, checksAvailable = true] of [
  ['동의를 적은 표의 값 칸이 없는', repo => repo.damage(BROKEN_VALUE)],
  ['동의가 한 줄도 없고 값 칸도 없는', repo => repo.damage(`DELETE FROM dev_wiki_meta; ${BROKEN_VALUE}`)],
  ['동의를 적은 표의 이름 칸이 없는', repo => repo.damage('ALTER TABLE dev_wiki_meta RENAME COLUMN key TO broken')],
  ['데이터베이스가 아닌 글로 덮인', repo => fs.writeFileSync(repo.indexPath, '깨진 파일'.repeat(500)), false],
  ['속이 깨진', repo => {
    const bytes = fs.readFileSync(repo.indexPath)
    fs.writeFileSync(repo.indexPath, Buffer.concat([bytes.subarray(0, 4096), Buffer.alloc(bytes.length - 4096, 0x5a)]))
  }, false],
  ['옛 이름으로 남아 있고 깨진', repo => { repo.damage(BROKEN_VALUE); renameToOld(repo) }],
  ['크고 동의를 적은 표가 깨진', spoilLarge('dev_wiki_meta', 'table')],
  ['크고 동의를 찾는 자동 색인이 깨진', spoilLarge('dev_wiki_meta', 'index')],
  ['깨지고 -wal만 남은', strandWal(BROKEN_VALUE), false],
  ['글로 덮이고 -wal만 남은', repo => { strandWal(BROKEN_VALUE)(repo); fs.writeFileSync(repo.indexPath, '깨진 파일'.repeat(500)) }, false],
  ['멀쩡해 보여도 -wal만 남아 살필 수 없는', strandWal("INSERT INTO dev_wiki_forgotten (id, at) VALUES ('x', '')"), false],
  ['옛 이름으로 남아 있고 -wal만 남은', repo => { strandWal(BROKEN_VALUE)(repo); renameToOld(repo) }, false],
  ['깨지고 되돌리다 만 -journal이 남은', repo => { repo.damage(BROKEN_VALUE); fs.writeFileSync(`${repo.indexPath}-journal`, '남은 기록', { mode: 0o600 }) }, false],
  ['옛 이름이고 WAL이 아니며 쪽 표의 번호 칸이 없는', repo => { repo.damage(`PRAGMA journal_mode = DELETE; ${BROKEN_ID}`); renameToOld(repo) }],
]) {
  test(`${name} 색인에서 doctor와 세 제공자의 status는 읽기 전용이든 아니든 똑같이 모른다고 답하고 파일을 건드리지 않는다`, () => {
    const repo = consentedRepo()
    spoil(repo)
    for (const readOnly of ['on', 'off']) {
      const fallback = readOnly === 'off' ? { indexFallback: true } : {}
      const hookReceiptEvidence = { ...repo.healthy.hookReceiptEvidence, available: checksAvailable }
      assert.deepEqual(JSON.parse(repo.read(readOnly, 'doctor', '--json')), { ...repo.healthy, ...everyTrace('unknown'), ...fallback, hookReceiptEvidence }, '대화 설정과 훅 기록의 확인 가능 여부를 각각 판정한다')
      assert.deepEqual(repo.statuses(readOnly), Array(3).fill({ status: 'unavailable' }))
    }
  })
}

for (const [name, spoil] of [
  ['쪽 표의 번호 칸이 없어', repo => repo.damage(BROKEN_ID)],
  ['WAL이 아니고 쪽 표의 번호 칸이 없으며 정본도 없어', repo => { repo.damage(`PRAGMA journal_mode = DELETE; ${BROKEN_ID}`); fs.rmSync(repo.mainPath) }],
  ['잊은 쪽 표의 번호 칸이 없어', repo => repo.damage('ALTER TABLE dev_wiki_forgotten RENAME COLUMN id TO broken')],
  ['WAL이 아니고 정본도 없으며 빈 요청 순서 표에 하나뿐이어야 할 칸이 없어', repo => { repo.damage('PRAGMA journal_mode = DELETE; ALTER TABLE session_prompt_heads RENAME COLUMN context_key TO broken'); fs.rmSync(repo.mainPath) }],
  ['장부에 적은 것이 있는데 꼭 있어야 할 칸이 없어', repo => repo.damage("INSERT INTO dev_wiki_requests (request_id, payload_hash, status, at) VALUES ('r', 'h', 's', ''); ALTER TABLE dev_wiki_requests RENAME COLUMN status TO broken; ALTER TABLE dev_wiki_requests DROP COLUMN page_id")],
  ['큰 색인의 쪽 표가 깨져', spoilLarge('dev_wiki_pages', 'table', 'index')],
]) {
  test(`${name} 색인을 열지 못해도 동의를 읽을 수 있으면 조회 명령은 읽기 전용 때와 같은 답을 낸다`, () => {
    const repo = consentedRepo()
    spoil(repo)
    const report = JSON.parse(repo.read('on', 'doctor', '--json'))
    assert.deepEqual(report, { ...report, ...everyTrace('on'), decisionSession: { optedIn: true, enabled: false, source: 'off' } })
    assert.equal(Object.hasOwn(report, 'indexFallback'), false)
    assert.deepEqual(JSON.parse(repo.read('off', 'doctor', '--json')), { ...report, indexFallback: true })
    const answers = [{ optedIn: true, enabled: false, source: 'off' }, { optedIn: true }, { optedIn: true }]
    for (const readOnly of ['on', 'off']) assert.deepEqual(repo.statuses(readOnly), answers)
    // 이 색인으로는 훅도 돌지 못한다. 저장된 동의는 보이되 켜져 있다고 하지 않는다.
    const codexOnly = repo.run(['decision-session', 'status'], { CODEX_THREAD_ID: IDS.codex })
    assert.deepEqual([codexOnly.status, codexOnly.stderr, JSON.parse(codexOnly.stdout)], [0, '', answers[0]])
  })
}

test('빈 표에 UNIQUE나 색인에 든 칸이 없으면 쓰기용 열기가 되살리지 못하므로 조회용 열기는 이름, 정본, 저널 방식을 그대로 둔다', () => {
  const missing = {
    session_action_rules: ['context_key'], session_credit_holds: ['context_key'], session_feedback_cues: ['context_key'], session_prompt_heads: ['context_key'],
    session_codex_tiers: ['context_key'], session_resource_rules: ['context_key', 'kind'],
    session_worker_rules: ['context_key'], session_deadline_rules: ['context_key'], session_rule_changes: ['context_key'],
    decision_ledger: ['month', 'status'], turn_feedback: ['recorded_at'],
  }
  for (const [table, names] of Object.entries(missing)) for (const name of names) {
    const repo = consentedRepo()
    const db = new DatabaseSync(repo.indexPath)
    try {
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table)
      const columns = db.prepare('SELECT name, type FROM pragma_table_info(?)').all(table).filter(column => column.name !== name)
      db.exec(`PRAGMA journal_mode = DELETE; DROP TABLE ${table}; CREATE TABLE ${table} (${columns.map(column => `${column.name} ${column.type}`).join(', ')})`)
    } finally { db.close() }
    renameToOld(repo)
    fs.rmSync(repo.mainPath)
    const files = () => fs.readdirSync(repo.rootDir).sort().map(file => [file, fs.readFileSync(path.join(repo.rootDir, file)).toString('base64')])
    const before = files()
    const store = openIntactStore({ env: repo.env })
    store?.close()
    assert.equal(store, null, `${table}.${name}`)
    assert.deepEqual(files(), before, `${table}.${name}`)
  }
})

test('색인이나 폴더가 링크이거나 남이 읽을 수 있으면 조회 명령은 깨진 색인도 읽지 않고 거절하며 링크 너머까지 그대로 둔다', () => {
  const linkTo = ({ outside }, file) => { fs.renameSync(file, outside); fs.symlinkSync(outside, file) }
  const garbage = repo => fs.writeFileSync(repo.indexPath, '깨진 파일'.repeat(500))
  const cases = {
    '링크인 폴더와 -wal만 남은 색인': repo => { strandWal(BROKEN_VALUE)(repo); linkTo(repo, repo.rootDir) },
    '링크인 상위 폴더': repo => { strandWal(BROKEN_VALUE)(repo); linkTo(repo, repo.env.EGDESK_DATA_DIR) },
    '남이 읽을 수 있는 폴더': repo => { garbage(repo); fs.chmodSync(repo.rootDir, 0o755) },
    '남이 읽을 수 있는 깨진 색인': repo => { garbage(repo); fs.chmodSync(repo.indexPath, 0o644) },
    '남이 읽을 수 있는 멀쩡한 색인': repo => fs.chmodSync(repo.indexPath, 0o644),
    '링크 뒤의 깨진 색인': repo => { garbage(repo); linkTo(repo, repo.indexPath) },
    '끊긴 링크인 색인': repo => { fs.rmSync(repo.indexPath); fs.symlinkSync(repo.outside, repo.indexPath) },
    '이름이 둘인 색인': repo => { garbage(repo); fs.linkSync(repo.indexPath, repo.outside) },
    '폴더인 색인': repo => { fs.rmSync(repo.indexPath); fs.mkdirSync(repo.indexPath, { mode: 0o700 }) },
    ...Object.fromEntries(['-wal', '-shm', '-journal'].flatMap(suffix => [
      [`링크인 ${suffix}`, repo => { garbage(repo); fs.writeFileSync(repo.outside, '바깥 글', { mode: 0o600 }); fs.symlinkSync(repo.outside, repo.indexPath + suffix) }],
      [`남이 읽을 수 있는 ${suffix}`, repo => {
        garbage(repo)
        const sidecar = repo.indexPath + suffix
        fs.writeFileSync(sidecar, '옆 파일', { mode: 0o600 })
        fs.chmodSync(sidecar, 0o644) // umask 077에서도 이 시험의 공개 권한을 재현한다.
      }],
    ])),
  }
  for (const [name, spoil] of Object.entries(cases)) {
    const repo = consentedRepo()
    spoil(repo)
    // 링크를 따라가지 않고 홈 아래 모든 이름, 종류, 권한과 내용을 견준다.
    const snapshot = () => fs.readdirSync(repo.env.HOME, { recursive: true }).sort().map(file => {
      const info = fs.lstatSync(path.join(repo.env.HOME, file))
      return [file, info.mode, info.isFile() ? fs.readFileSync(path.join(repo.env.HOME, file)).toString('base64') : null]
    })
    const before = snapshot()
    for (const args of [['doctor', '--json'], ['decision-session', 'status']]) {
      const result = repo.run(args, SESSIONS)
      assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', 'egdesk-dev-wiki: 위키 폴더와 파일은 심볼릭 링크가 아닌, 본인만 읽을 수 있는 실제 폴더와 파일이어야 해요\n'], `${name}: ${args[0]}`)
      assert.deepEqual(snapshot(), before, `${name}: ${args[0]}`)
    }
    assert.throws(() => openIntactStore({ env: repo.env }), { code: 'UNSAFE_PATH' }, name)
  }
})

test('doctor의 글은 읽지 못한 동의와 메모리 사본으로 진단한 것을 알리고, 결정 모델이 멈춘 까닭을 읽기 전용과 나눈다', () => {
  const repo = consentedRepo()
  const line = extra => {
    const result = repo.run(['doctor'], { EGDESK_DEV_WIKI_DECISION: 'on', ...extra })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.match(/공용 결정 모델 설정 ([^.]*)\./)[1]
  }
  assert.equal(line({}), '켜짐')
  assert.equal(line({ EGDESK_DEV_WIKI_READONLY: 'on' }), '켜짐 (읽기 전용)')
  repo.damage(BROKEN_VALUE)
  assert.equal(line({}), '켜짐 (색인을 열 수 없음)')
  assert.equal(line({ EGDESK_DEV_WIKI_READONLY: 'on' }), '켜짐 (읽기 전용)')
  for (const readOnly of ['on', 'off']) {
    const text = repo.read(readOnly, 'doctor')
    for (const provider of ['Codex', 'Claude Code', 'Antigravity']) assert.ok(text.includes(`  ${provider} · 대화 감지, 동의 확인 못 함\n`), provider)
    assert.doesNotMatch(text, /현재 Codex 대화의 직접 질문 설정/)
    assert.equal(text.includes('보조 색인을 열 수 없어'), readOnly === 'off', '메모리 사본의 상태를 깨진 색인의 상태로 읽지 않게 알린다')
  }
})

test('깨진 색인에서도 대화 설정을 바꾸는 명령과 위키를 쓰는 명령은 하던 대로 한다', () => {
  const repo = consentedRepo()
  const codex = { CODEX_THREAD_ID: IDS.codex }
  const env = { ...SESSIONS, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) }
  repo.damage(BROKEN_VALUE)
  for (const name of ['decision-session', 'claude-trace', 'antigravity-trace']) for (const action of ['on', 'off']) {
    const result = repo.run([name, action], env)
    assert.deepEqual([result.status, result.stdout], [1, ''], `${name} ${action}`)
  }
  // 형식이 깨진 색인은 조회 명령이 그대로 두고, 위키를 쓰는 명령이 전처럼 새로 만든다.
  fs.writeFileSync(repo.indexPath, '깨진 파일'.repeat(500))
  assert.deepEqual(repo.statuses('off'), Array(3).fill({ status: 'unavailable' }))
  assert.equal(repo.run(['index']).status, 0)
  assert.deepEqual(JSON.parse(repo.run(['decision-session', 'status'], codex).stdout), { optedIn: false, enabled: false, source: 'off' })
  assert.deepEqual(JSON.parse(repo.run(['decision-session', 'on'], codex).stdout), { optedIn: true, enabled: true, source: 'session' })
  for (const name of ['claude-trace', 'antigravity-trace']) for (const [action, optedIn] of [['on', true], ['status', true], ['off', false], ['status', false]])
    assert.deepEqual(JSON.parse(repo.run([name, action], env).stdout), { optedIn }, `${name} ${action}`)
})

test('정상 색인과 빈 폴더에서 조회 명령은 읽기 전용이 아닐 때 전처럼 색인을 만들고 읽는다', () => {
  const { env, root } = homeRepo()
  const run = runner(env, root)
  const { rootDir, indexPath } = storagePaths(env)
  const status = (name, extra = SESSIONS) => {
    const result = run([name, 'status'], extra)
    assert.deepEqual([result.status, result.stderr], [0, ''], name)
    return JSON.parse(result.stdout)
  }
  assert.deepEqual(status('claude-trace'), { status: 'unavailable' })
  assert.equal(fs.existsSync(rootDir), false)
  assert.deepEqual(status('decision-session'), { optedIn: false, enabled: false, source: 'off' })
  assert.ok(fs.statSync(indexPath).size)
  for (const name of ['claude-trace', 'antigravity-trace']) assert.deepEqual(status(name), { optedIn: false })
  // 예전 판이 만든 색인에 표가 통째로 없는 것은 손상이 아니다. 열면서 채운다.
  const db = new DatabaseSync(indexPath)
  try { db.exec('DROP TABLE dev_wiki_meta') } finally { db.close() }
  assert.deepEqual(status('decision-session'), { optedIn: false, enabled: false, source: 'off' })
  // 나중에 생긴 칸이 없거나 전달 기록의 모양이 옛것인 색인도 손상이 아니다. 전처럼 옮긴다.
  const older = new DatabaseSync(indexPath)
  try {
    older.exec(`ALTER TABLE dev_wiki_pages DROP COLUMN paired_tests_json; DROP TABLE session_deliveries;
      ALTER TABLE session_worker_rules DROP COLUMN lifetime; ALTER TABLE decision_route_daily DROP COLUMN invalid_reply_count;
      CREATE TABLE session_deliveries (session_id TEXT NOT NULL, page_id TEXT NOT NULL, rev INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (session_id, page_id));
      INSERT INTO session_deliveries VALUES ('s', 'p', 1, '')`)
  } finally { older.close() }
  const report = JSON.parse(run(['doctor', '--json'], SESSIONS).stdout)
  assert.equal(Object.hasOwn(report, 'indexFallback'), false)
  const moved = new DatabaseSync(indexPath, { readOnly: true })
  try { assert.equal(moved.prepare('SELECT item_key FROM session_deliveries').get().item_key, 'p') } finally { moved.close() }
  assert.deepEqual([report.codexTrace, report.claudeTrace, report.antigravityTrace], Object.values(everyTrace('off')))
  assert.ok(fs.existsSync(path.join(rootDir, 'egdesk-dev-wiki.node')), '정상으로 열었으면 Node 자리도 전처럼 적는다')
})

test('훅이 쓰는 동의 조회는 색인이 깨지면 여전히 null이고, 조회 명령이 쓰는 엄격한 조회만 오류를 알린다', () => {
  const { env, root, damage } = consentedRepo()
  const channels = { codexPromptSince: ['common', IDS.codex], claudePromptSince: ['claude', IDS.claude], antigravityPromptSince: ['antigravity', IDS.antigravity] }
  const live = openDevWikiStore({ env })
  try {
    const reader = openPromptTraceStore({ env })
    try {
      for (const store of [live, reader]) {
        store.rootKey = rootKeyOf(root)
        for (const [since, [channel, id]] of Object.entries(channels)) {
          assert.equal(typeof store[since](id), 'string', since)
          assert.equal(store.readPromptConsent(id, channel), true)
          assert.equal(store.readPromptConsent('other-session', channel), false)
        }
      }
    } finally { reader.close() }
    damage(BROKEN_VALUE)
    const broken = openPromptTraceStore({ env })
    try {
      broken.rootKey = rootKeyOf(root)
      for (const store of [live, broken]) for (const [since, [channel, id]] of Object.entries(channels)) {
        assert.equal(store[since](id), null, since)
        assert.throws(() => store.readPromptConsent(id, channel), /no such column/, channel)
      }
    } finally { broken.close() }
  } finally { live.close() }
})

test('doctor는 세 제공자의 작업 폴더 훅 선언을 상태와 까닭으로 알리고 기존 JSON 항목을 그대로 둔다', () => {
  const { dir, env, root, addWorktree } = homeRepo()
  const run = runner(env, root)
  const doctor = (args = [], cwd = root) => {
    const result = run(['doctor', ...args], {}, cwd)
    assert.equal(result.status, 0, result.stderr)
    assert.ok(!result.stdout.includes(dir) && !result.stdout.includes('outside-name'))
    return result.stdout
  }
  const files = { codex: ['.codex/hooks.json'], claude: ['.claude/settings.json', '.claude/settings.local.json'], antigravity: ['.agents/hooks.json'] }
  const missing = { state: 'no', reason: 'missing_file' }, declared = { state: 'yes', reason: 'declared' }
  const report = JSON.parse(doctor(['--json']))
  for (const key of ['node', 'sqlite', 'data', 'wiki', 'sources', 'ontology', 'ontologyStructure', 'codeMap', 'decision', 'feedback', 'proposals', 'hookCoverage', 'localDecision', 'decisionRoute', 'preToolEntry']) assert.ok(Object.hasOwn(report, key), key)
  assert.deepEqual(report.workspaceHooks, Object.fromEntries(Object.entries(files).map(([name, list]) => [name, { files: list, ...missing }])))
  put(root, '.codex/hooks.json', { hooks })
  put(root, '.claude/settings.json', { hooks, disableAllHooks: true })
  put(root, '.agents/hooks.json', '{')
  assert.deepEqual(JSON.parse(doctor(['--json'])).workspaceHooks, {
    codex: { files: files.codex, ...declared },
    claude: { files: files.claude, state: 'no', reason: 'disabled' },
    antigravity: { files: files.antigravity, state: 'unknown', reason: 'invalid_format' },
  })
  const text = doctor()
  assert.match(text, /위키 훅 선언[^\n]*설치, 승인, 실행은 별도 확인/)
  assert.match(text, / {2}Codex · \.codex\/hooks\.json · yes \(declared: [^\n]+\)\n {2}Claude Code · \.claude\/settings\.json \+ \.claude\/settings\.local\.json · no \(disabled: [^\n]+\)\n {2}Antigravity · \.agents\/hooks\.json · unknown \(invalid_format: [^\n]+\)\n/)
  // 연결된 작업 폴더의 Codex는 본 저장소의 설정을 쓸 수 있어 두 자리를 나누어 알린다.
  const tree = addWorktree('linked')
  assert.deepEqual(JSON.parse(doctor(['--json'], tree)).workspaceHooks, {
    codex: { files: files.codex, ...missing, mainCheckout: declared },
    claude: { files: files.claude, ...missing }, antigravity: { files: files.antigravity, ...missing },
  })
  assert.match(doctor([], tree), / {2}Codex · 본 저장소의 \.codex\/hooks\.json · yes \(declared/)
})

test('훅 선언 점검은 끈 것, 없는 것과 판단할 수 없는 것을 나눈다', () => {
  const { root } = fixtureRepo()
  const cases = {
    codex: [
      [{ hooks }, 'yes', 'declared'], [{ hooks: {} }, 'no', 'not_declared'], [{}, 'no', 'not_declared'],
      [{ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hello' }] }] } }, 'no', 'not_declared'],
      [{ hooks: { UserPromptSubmit: hooks.SessionStart } }, 'no', 'not_declared'],
      [{ hooks: { SessionStart: [{ hooks: [{ ...command('SessionStart'), enabled: false }] }] } }, 'no', 'disabled'],
      ['{"hooks":', 'unknown', 'invalid_format'], ['[]', 'unknown', 'invalid_format'], [{ hooks: [] }, 'unknown', 'invalid_format'],
      [' '.repeat(65537), 'unknown', 'unreadable'],
    ],
    antigravity: [
      [{ 'egdesk-dev-wiki': agyHooks }, 'yes', 'declared'], [{ 'egdesk-dev-wiki': { ...agyHooks, enabled: false } }, 'no', 'disabled'],
      [{ other: agyHooks }, 'no', 'not_declared'], [{ 'egdesk-dev-wiki': null }, 'unknown', 'invalid_format'],
    ],
  }
  for (const [provider, name] of [['codex', '.codex/hooks.json'], ['antigravity', '.agents/hooks.json']]) {
    for (const [value, state, reason] of cases[provider]) {
      put(root, name, value)
      assert.deepEqual(workspaceHookDeclarations(root)[provider], { files: [name], state, reason }, JSON.stringify(value).slice(0, 120))
    }
  }
  const shared = '.claude/settings.json', local = '.claude/settings.local.json'
  for (const [first, second, state, reason] of [
    [{ permissions: {} }, null, 'no', 'not_declared'], [{ hooks }, null, 'yes', 'declared'], [null, { hooks }, 'yes', 'declared'],
    [{ hooks }, { disableAllHooks: true }, 'no', 'disabled'], [{ hooks, disableAllHooks: true }, { disableAllHooks: false }, 'yes', 'declared'],
    [{ disableAllHooks: true }, null, 'no', 'not_declared'], [{ hooks }, { disableAllHooks: 'true' }, 'unknown', 'invalid_format'],
    [{ hooks }, '{', 'unknown', 'invalid_format'],
  ]) {
    for (const [name, value] of [[shared, first], [local, second]]) if (value === null) fs.rmSync(path.join(root, name), { force: true }); else put(root, name, value)
    assert.deepEqual(workspaceHookDeclarations(root).claude, { files: [shared, local], state, reason }, JSON.stringify([first, second]))
  }
  fs.rmSync(path.join(root, local))
  put(root, shared, { hooks })
  fs.symlinkSync(path.join(root, shared), path.join(root, local))
  assert.deepEqual(workspaceHookDeclarations(root).claude, { files: [shared, local], state: 'unknown', reason: 'unreadable' }, '링크인 파일은 따라가지 않는다')
})

test('설정 출력과 doctor는 모르는 옵션, 두 번 쓴 옵션, 잘못된 값에 아무것도 내지 않고 멈추며 유효한 옵션은 그대로 받는다', () => {
  const { dir, env, root } = fixtureRepo()
  const run = runner(env, root)
  const refused = [
    ...['t3-mcp-config', 'codex-config', 'claude-config', 'antigravity-config', 'doctor'].flatMap(name =>
      [['--with-ontolgy'], ['--read-only'], ['--JSON'], ['--json=true'], ['extra'], ['']].map(bad => [name, ...bad])),
    ['t3-mcp-config', '--readonly', '--with-dsek'], ['codex-config', '--readonly'], ['claude-config', '--with-desk'], ['antigravity-config', '--json', '--days', '7'],
    ['doctor', '--with-ontology'], ['doctor', '--days=7'], ['doctor', '--days', '7', '30'],
    ...['--stmap', '--Stamp', '--stamp=on', '--json', 'stamp', ''].map(bad => ['index', bad]), ['index', '--stamp', '--readonly'], ['index', '--force', 'extra'],
  ]
  for (const args of refused) {
    const result = run(args)
    assert.deepEqual([result.status, result.stdout], [1, ''], args.join(' '))
    const allowed = args[0] === 'index' ? '--force, --stamp' : '--json'
    assert.match(result.stderr, new RegExp(`^egdesk-dev-wiki: 알 수 없는 옵션이에요: "[^\\n]*쓸 수 있는 옵션: ${allowed}[^\\n]*\\n$`), args.join(' '))
  }
  const stops = (args, message) => {
    const result = run(args)
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', `egdesk-dev-wiki: ${message}\n`], args.join(' '))
  }
  // 두 번 쓴 옵션은 한쪽을 조용히 버리지 않는다. 두 번째 --days가 뒤의 모르는 옵션을 값으로 삼켜 넘기지도 않는다.
  for (const name of ['t3-mcp-config', 'codex-config', 'claude-config', 'antigravity-config', 'doctor']) stops([name, '--json', '--json'], '중복된 옵션이에요: "--json"')
  stops(['t3-mcp-config', '--readonly', '--with-desk', '--readonly'], '중복된 옵션이에요: "--readonly"')
  for (const option of ['--force', '--stamp']) stops(['index', option, option], `중복된 옵션이에요: ${JSON.stringify(option)}`)
  stops(['index', '--stamp', '--force', '--stamp'], '중복된 옵션이에요: "--stamp"')
  for (const again of [['30'], ['7'], [], ['banana'], ['999'], ['--with-ontology'], ['--json']]) stops(['doctor', '--json', '--days', '7', '--days', ...again], '중복된 옵션이에요: "--days"')
  for (const args of [['--days'], ['--json', '--days']]) stops(['doctor', ...args], '값이 필요한 옵션이에요: "--days"')
  for (const days of ['0', '181', '999', '-7', '+7', '07', '7.0', '0x7', '0b111', '1e1', ' 7', '7\n', '', 'banana', '--json', '--with-ontology']) stops(['doctor', '--days', days], '--days는 1에서 180까지의 정수여야 해요')
  assert.equal(fs.existsSync(env.EGDESK_DATA_DIR), false, '옵션을 살피기 전에 데이터 폴더를 만들지 않는다')
  const ontology = { EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(dir, 'world'), EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) }
  const output = (...args) => {
    const result = run(args, args[0] === 'doctor' ? ontology : withoutBridge(ontology))
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  for (const name of ['t3-mcp-config', 'claude-config', 'antigravity-config']) {
    assert.equal(output(name, '--json'), output(name), `${name}의 출력은 늘 JSON이다`)
    assert.ok(JSON.parse(output(name, '--with-ontology', '--json')))
  }
  assert.throws(() => JSON.parse(output('codex-config')))
  assert.ok(JSON.parse(output('codex-config', '--json', '--with-ontology')).hooks)
  const [wiki, desk] = JSON.parse(output('t3-mcp-config', '--with-desk', '--readonly', '--with-ontology'))
  assert.deepEqual([wiki.server.env.EGDESK_DEV_WIKI_READONLY, wiki.server.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE, desk.name], ['on', 'c'.repeat(64), 'egdesk'])
  for (const days of ['1', '30', '180']) assert.ok(JSON.parse(output('doctor', '--json', '--days', days)).wiki, days)
})

test('EGDESK_DEV_WIKI_ROOT는 대화 명령에도 doctor와 똑같이 적용된다', () => {
  const { dir, env, root } = fixtureRepo()
  const other = fixtureRepo({ name: 'other' }).root
  const run = runner({ ...env, ...SESSIONS, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) }, root)
  const outside = path.join(dir, 'outside')
  fs.mkdirSync(outside)
  const pinned = { EGDESK_DEV_WIKI_ROOT: root }
  for (const [name, reads] of [['decision-session', ['status', 'trace']], ['claude-trace', ['status', 'show']], ['antigravity-trace', ['status', 'show']]]) {
    assert.match(run([name, 'status'], {}, outside).stderr, /작업 폴더/)
    assert.equal(run([name, 'on'], pinned, outside).status, 0)
    for (const action of reads) assert.equal(run([name, action], pinned, outside).status, 0, `${name} ${action}`)
    const optedIn = (extra, cwd) => JSON.parse(run([name, 'status'], extra, cwd).stdout).optedIn
    assert.equal(optedIn({}, root), true, `${name}: 저장소 안에서 부른 것과 같은 동의다`)
    assert.equal(optedIn(pinned, other), true, `${name}: 다른 저장소 안에서도 지정한 폴더가 먼저다`)
    assert.equal(optedIn({}, other), false)
  }
})

test('EGDESK_DEV_WIKI_ROOT가 공백이거나 없는 폴더이면 어느 명령도 현재 저장소로 넘어가지 않고 멈춘다', () => {
  const { dir, env, root } = fixtureRepo()
  const run = runner({ ...env, ...SESSIONS, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) }, root)
  const commands = [['index'], ['index', '--stamp'], ['search', '온톨로지'], ['files', 'AGENTS.md'], ['corrections'], ['resolve', 'fix/000000000000', 'applied'], ['doctor', '--json'],
    ['decision-session', 'on'], ['decision-session', 'status'], ['claude-trace', 'on'], ['claude-trace', 'show'], ['antigravity-trace', 'on'], ['antigravity-trace', 'show']]
  const bad = ['does-not-exist', '   ', '\t\n', './docs/없는 폴더', path.join(root, 'docs/none'), path.join(dir, 'none'), 'docs/codex/project-context.md', ' ' + root]
  for (const value of bad) {
    for (const args of value === bad[0] || value === bad[1] ? commands : [['search', '온톨로지']]) {
      const result = run(args, { EGDESK_DEV_WIKI_ROOT: value })
      const label = JSON.stringify([value, args])
      assert.deepEqual([result.status, result.stdout], [1, ''], label)
      assert.match(result.stderr, /^egdesk-dev-wiki: EGDESK_DEV_WIKI_ROOT[^\n]*폴더[^\n]*\n$/, label)
      assert.ok(!result.stderr.includes(dir), '오류 글에 폴더 경로를 싣지 않는다')
    }
  }
  assert.equal(fs.existsSync(env.EGDESK_DATA_DIR), false, '거절한 명령은 데이터 폴더를 만들지 않는다')
  // 비운 값은 지정하지 않은 것과 같고, 있는 폴더는 상대 경로와 링크까지 받는다.
  const outside = path.join(dir, 'outside')
  fs.mkdirSync(outside)
  fs.symlinkSync(root, path.join(dir, 'link'))
  const answers = (value, cwd = root) => run(['claude-trace', 'status'], { EGDESK_DEV_WIKI_ROOT: value }, cwd).status
  for (const value of ['', '.', 'docs', 'docs/codex', root, path.join(root, 'docs')]) assert.equal(answers(value), 0, value)
  assert.equal(answers(path.relative(outside, root), outside), 0)
  assert.equal(answers(path.join(dir, 'link', 'docs'), outside), 0)
  assert.equal(answers('', outside), 1)
  assert.match(run(['search', '온톨로지'], { EGDESK_DEV_WIKI_ROOT: outside }).stderr, /개발 저장소가 아니에요/, '있지만 저장소가 아닌 폴더도 현재 저장소로 넘어가지 않는다')
})

test('index --stamp도 EGDESK_DEV_WIKI_ROOT의 원문으로 지문을 적는다', () => {
  const { dir, env, root, plugin, addWorktree } = installed()
  const tree = addWorktree('pinned')
  const outside = path.join(dir, 'outside')
  fs.mkdirSync(outside)
  const doc = path.join(tree, 'ontology/index.md')
  fs.writeFileSync(doc, fs.readFileSync(doc, 'utf8').replace('## Boundary\n', '## Boundary\n\n바뀐 줄\n'))
  const stamp = (cwd, extra) => spawnSync(path.join(plugin, 'bin/egdesk-dev-wiki'), ['index', '--stamp'], { cwd, env: { ...env, ...extra }, encoding: 'utf8' })
  assert.match(stamp(outside).stderr, /개발 저장소가 아니에요/)
  const result = stamp(outside, { EGDESK_DEV_WIKI_ROOT: tree })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /지문 1곳[\s\S]*바뀐 원문 0/)
  assert.match(result.stdout, /이 씨앗이 든 폴더가 아니라 .*pinned의 원문을 읽었어요/)
  assert.match(stamp(tree).stdout, /지문 0곳/, '지정한 폴더 안에서 부른 것과 같은 지문이다')
  assert.doesNotMatch(stamp(root).stdout, /씨앗이 든 폴더/)
})

test('읽기 전용이면 index --stamp는 씨앗 목록에 한 글자도 쓰지 않고 오류로 끝나며 조회만 하는 index는 그대로 된다', () => {
  const { env, root, plugin } = installed()
  const catalog = path.join(plugin, 'catalog/egdesk-seed.json')
  const doc = path.join(root, 'ontology/index.md')
  fs.writeFileSync(doc, fs.readFileSync(doc, 'utf8').replace('## Boundary\n', '## Boundary\n\n바뀐 줄\n'))
  const snapshot = () => ({ bytes: fs.readFileSync(catalog, 'utf8'), mtime: fs.statSync(catalog).mtimeMs, folder: fs.readdirSync(path.dirname(catalog)) })
  const before = snapshot()
  const readOnly = { EGDESK_DEV_WIKI_READONLY: 'on' }
  const index = (args, extra) => spawnSync(path.join(plugin, 'bin/egdesk-dev-wiki'), ['index', ...args], { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' })
  for (const args of [['--stamp'], ['--stamp', '--force'], ['--force', '--stamp']]) {
    const result = index(args, readOnly)
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', 'egdesk-dev-wiki: 읽기 전용에서는 씨앗 목록에 원문 지문을 적지 않아요.\n'], args.join(' '))
    assert.deepEqual(snapshot(), before, args.join(' '))
  }
  // 명령줄을 거치지 않고 불러도 파일을 쓰는 함수가 스스로 거절한다. 적을 지문이 없을 때도 같다.
  assert.throws(() => stampCatalog(catalog, root, { env: readOnly }), /읽기 전용/)
  assert.throws(() => stampCatalog(catalog, path.join(root, '없는 폴더'), { env: readOnly }), /읽기 전용/)
  assert.deepEqual(snapshot(), before)
  for (const args of [[], ['--force']]) {
    const result = index(args, readOnly)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /바뀐 원문 1[\s\S]*concept\/ontology/)
  }
  assert.deepEqual(snapshot(), before)
  assert.equal(fs.existsSync(env.EGDESK_DATA_DIR), false, '읽기 전용이면 데이터 폴더도 만들지 않는다')
  assert.match(index(['--stamp'], { EGDESK_DEV_WIKI_READONLY: 'off' }).stdout, /지문 1곳[\s\S]*바뀐 원문 0/)
  assert.notEqual(snapshot().bytes, before.bytes)
})
