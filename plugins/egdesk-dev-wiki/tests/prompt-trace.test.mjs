import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { capabilityWorkspace, planCapabilityChange } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-capabilities.mjs'
import { currentPromptTrace, recoverCurrentConditions } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-prompt-trace.mjs'
import { openOntologyStore } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs'
import { rootKeyOf } from '../src/indexer.mjs'
import { promptDigest } from '../src/prompt-trace.mjs'
import { capabilityDeliveryScope, REPO_MARKERS } from '../src/readers.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { fakeSecrets, isolatedEnv, PLUGIN_ROOT, tempDir, WRAPPER } from './helpers.mjs'

// Only synthetic material lives in the temporary CODEX_HOME, including the
// checkout, pinned profile and private wiki store. The UTC day differs in KST.
const born = Date.parse('2026-12-01T18:27:41.003Z')
const day = 86_400_000
const iso = ms => new Date(ms).toISOString()
function uuid(ms, number) {
  const stamp = ms.toString(16).padStart(12, '0')
  return stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7111-8222-' + number.toString(16).padStart(12, '0')
}
const id = uuid(born, 1)
const question = '이 질문에 붙은 문서의 제목을 알려줘'
const title = '가상 작업의 비공개 시험 제목'
const context = 'EG-Desk 개발 위키에서 이 질문과 이어지는 글이에요.\n\n## 참고 자료: ' + title +
  ' [concept/fixture, 1판]\n- 시험용 첨부 본문'
const stages = { route: 'model', pick_s1: 'answered', pick_s2: 'answered', classify_turn: 'invalidReply', selected: 3, included: 1 }
const record = (ms, type, payload) => ({ timestamp: iso(ms), type, payload })
const jsonl = rows => rows.map(row => JSON.stringify(row) + '\n').join('')

function rollout(home, local = false, createdAt = born) {
  const time = createdAt - (local ? new Date(createdAt).getTimezoneOffset() * 60_000 : 0)
  const date = iso(time).slice(0, 19).replaceAll(':', '-')
  return path.join(home, 'sessions', ...date.slice(0, 10).split('-'), 'rollout-' + date + '-' + uuid(createdAt, 1) + '.jsonl')
}

// Each turn uses unique native IDs, even when the question and timestamps
// repeat. The custom tool's cancelled output proves only a return event.
function turn(root, id, number, start) {
  const turn_id = uuid(start, number)
  const identity = { turn_id, thread_id: id }
  const event = (i, type, fields) => record(start + i, 'event_msg', { type, ...identity, ...fields })
  const response = (i, type, fields) => record(start + i, 'response_item', { type, ...fields })
  const text = value => ({ type: 'input_text', text: value })
  const completed = (i, item) => event(i, 'item_completed', { item, started_at_ms: start + i, completed_at_ms: start + i })
  const message = uuid(start + 11, number)
  const call_id = 'call_fixture_' + number
  const rows = [
    event(0, 'task_started', { root_turn_id: turn_id, turn_attribution: {
      turn_id, root_turn_id: turn_id, turn_trigger: 'user', parent_turn_id: null, initiating_agent_path: null,
    } }),
    response(1, 'message', { role: 'developer', content: [text('기본 안내'), text('작업 폴더 설정')] }),
    record(start + 2, 'world_state', {}),
    record(start + 3, 'turn_context', { turn_id, cwd: root }),
    response(6, 'message', { role: 'user', id: 'msg_' + uuid(start + 6, number), content: [text(question)] }),
    completed(7, { type: 'UserMessage', id: uuid(start + 7, number), content: [{ type: 'text', text: question, text_elements: [] }] }),
    response(8, 'message', { role: 'developer', content: [text(context)] }),
    response(9, 'message', { role: 'developer', content: [text('시각 안내')] }),
    response(10, 'configuration_update', {}),
    completed(11, { type: 'AgentMessage', id: message, phase: 'commentary', content: [{ type: 'Text', text: title }] }),
    response(12, 'message', { role: 'assistant', id: message, phase: 'commentary', content: [{ type: 'output_text', text: title }] }),
    response(13, 'custom_tool_call', { name: 'exec', namespace: 'functions', call_id, input: 'fixture-private-input' }),
    completed(14, { type: 'CommandExecution', id: 'nested-' + number, source: 'unified_exec_startup', exit_code: 1 }),
    response(15, 'custom_tool_call_output', { call_id, output: 'fixture-private-cancelled' }),
  ]
  const finalId = uuid(start + 16, number)
  const closed = [...rows,
    completed(16, { type: 'AgentMessage', id: finalId, phase: 'final_answer', content: [{ type: 'Text', text: '종료' }] }),
    response(17, 'message', { role: 'assistant', id: finalId, phase: 'final_answer', content: [{ type: 'output_text', text: '종료' }] }),
    event(18, 'task_complete', { last_agent_message: '종료' }),
  ]
  const receipt = { submittedAt: iso(start + 7), receivedAt: iso(start + 8) }
  const activity = { ...receipt, citedAt: iso(start + 12), requestedAt: iso(start + 13), requestKind: 'other', returnedAt: iso(start + 15) }
  const prepared = { status: 'prepared', at: iso(start + 4), preparedAt: iso(start + 5), ...stages }
  return { start, turn_id, rows, closed, event, response, receipt, prepared,
    host: { status: 'host', ...activity, visiblePages: 1 }, matched: { ...prepared, status: 'matched', ...activity } }
}

function fixture(t, createdAt = born) {
  const id = uuid(createdAt, 1)
  const home = tempDir('prompt-trace')
  const root = path.join(home, 'checkout')
  const env = isolatedEnv(home, { CODEX_HOME: home, CODEX_THREAD_ID: id,
    EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(home, 'profiles'), EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) })
  fs.mkdirSync(root, { mode: 0o700 })
  fs.mkdirSync(path.join(env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE), { recursive: true, mode: 0o700 })
  const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
  assert.match(scope, /^[a-f0-9]{64}$/)
  let clock = createdAt + 100
  const store = openDevWikiStore({ env, now: () => clock })
  t.after(() => store.close())
  store.rootKey = rootKeyOf(root)
  const opt = (enabled, at) => {
    clock = at
    store.setCodexPromptOptIn(id, enabled)
  }
  opt(true, clock)
  const meta = record(createdAt, 'session_meta', { id, session_id: id, timestamp: iso(createdAt), cwd: root, cli_version: '0.180.0',
    source: 'vscode', thread_source: 'user' })
  const file = rollout(home, false, createdAt)
  const write = (rows, suffix = '', target = file) => {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
    fs.writeFileSync(target, jsonl([meta, ...rows]) + suffix, { mode: 0o600 })
  }
  const prepare = (part, changes = {}) => {
    clock = part.start + 4
    const serial = store.beginPrompt(id, 'common')
    clock += 1
    assert.equal(store.recordPromptTrace(id, scope, {
      serial, turnId: part.turn_id, promptHash: promptDigest(scope, id, 'prompt', question),
      textHash: promptDigest(scope, id, 'context', context), ...stages, ...changes,
    }), true)
  }
  const read = (extra = {}, now = createdAt + 60_000, cwd = root) => {
    clock = now
    const result = currentPromptTrace({ env: { ...env, ...extra }, root: cwd, store, now })
    const { status, entries, ...flags } = result
    assert.ok(Object.values(flags).every(value => typeof value === 'boolean'))
    assert.ok(['available', 'unavailable'].includes(status))
    assert.ok(Array.isArray(entries))
    return { status, entries }
  }
  return { home, root, env, store, scope, file, meta, write, read, opt, prepare,
    prompt: (n, start = createdAt + n * 1000) => turn(root, id, n, start) }
}

const available = (...entries) => ({ status: 'available', entries })
const unavailable = { status: 'unavailable', entries: [] }

test('한 대화의 직접 제출과 준비 기록이 모두 맞을 때만 제한된 시각과 단계가 남는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.prepare(part)
  f.write(part.rows)
  for (const extra of [{}, { CODEX_SESSION_ID: id }, { CODEX_SESSION_ID: id, CODEX_THREAD_ID: undefined }]) {
    assert.deepEqual(f.read(extra), available(part.matched))
  }
  const output = JSON.stringify(f.read())
  for (const value of [id, f.home, f.scope, f.store.rootKey, part.turn_id, title, question, 'concept/fixture', '첨부 본문',
    'call_fixture_', 'fixture-private-', promptDigest(f.scope, id, 'prompt', question), promptDigest(f.scope, id, 'context', context)]) {
    assert.ok(!output.includes(value))
  }
})

test('선별 기록이 없던 직접 전달은 보인 쪽 수를 남기고 선별 방식은 보충하지 않는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.write(part.rows, '', rollout(f.home, true))
  assert.deepEqual(f.read(), available(part.host))
  const bad = structuredClone(part.rows)
  bad[6].payload.content[0].text = context.split('\n-')[0]
  f.write(bad, '', rollout(f.home, true))
  assert.deepEqual(f.read().entries, [])
})

test('첫 준비 기록 전의 전달만 따로 보이고 세 종류가 최신순으로 함께 나온다', t => {
  const f = fixture(t)
  const past = f.prompt(1)
  const paired = f.prompt(2)
  const untracked = f.prompt(3)
  const waiting = f.prompt(4)
  f.prepare(paired)
  f.prepare(waiting, { textHash: null, included: 0 })
  f.write([...past.closed, ...paired.closed, ...untracked.closed])
  assert.deepEqual(f.read(), available({ ...waiting.prepared, included: 0 }, paired.matched, past.host))
  // A duplicated turn start is ambiguous even after its first call returned.
  f.write([...past.closed, ...paired.closed, ...paired.rows])
  assert.deepEqual(f.read(), available({ ...waiting.prepared, included: 0 }, paired.prepared, past.host))
})

test('한 단계라도 지문이 다르면 같은 시각의 본문으로 수신이나 별도의 과거 전달을 만들지 않는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.prepare(part)
  const other = f.prompt(2, part.start)
  const changed = structuredClone(part.rows)
  changed[4].payload.content[0].text = changed[5].payload.item.content[0].text = question + '!'
  const appended = structuredClone(part.rows)
  appended[6].payload.content[0].text += '\n- 다른 문장'
  const relayed = structuredClone(part.rows)
  relayed[0].payload.turn_attribution.turn_trigger = 'scheduled'
  const wrongOwner = structuredClone(part.rows)
  wrongOwner[5].payload.thread_id = uuid(born, 2)
  const mixed = structuredClone(part.rows)
  mixed.splice(6, 0, part.rows[4])
  for (const rows of [[], other.rows, changed, appended, relayed, wrongOwner, mixed]) {
    f.write(rows)
    assert.deepEqual(f.read(), available(part.prepared))
  }
  f.write(part.rows.slice(0, 6), '{broken}\n' + jsonl(part.rows.slice(6)))
  assert.deepEqual(f.read(), available(part.prepared))
})

test('턴을 식별하지 못하거나 한 턴에 준비 기록이 겹치면 선별 결과만 남는다', t => {
  const f = fixture(t)
  const first = f.prompt(1)
  const second = f.prompt(2)
  f.prepare(first, { turnId: null })
  f.prepare(second)
  f.prepare(second)
  f.write([...first.closed, ...second.closed])
  assert.deepEqual(f.read(), available(second.prepared, second.prepared, first.prepared))
})

test('같은 시각의 같은 질문도 서로 다른 두 턴의 선별 기록을 섞지 않는다', t => {
  const f = fixture(t)
  const a = f.prompt(1)
  const b = f.prompt(2, a.start)
  f.prepare(a, { selected: 7 })
  f.prepare(b)
  f.write(b.rows)
  const result = f.read()
  assert.equal(result.entries.length, 2)
  assert.deepEqual(result.entries.find(row => row.status === 'matched'), b.matched)
  assert.deepEqual(result.entries.find(row => row.status === 'prepared'), { ...a.prepared, selected: 7 })
})

test('작업 폴더와 고정 프로필, 대화별 동의가 일치해야 한다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.prepare(part)
  f.write(part.rows)
  assert.deepEqual(f.read(), available(part.matched))
  for (const extra of [
    { CODEX_THREAD_ID: undefined }, { CODEX_THREAD_ID: uuid(born, 2) }, { CODEX_SESSION_ID: uuid(born, 2) },
    { CODEX_THREAD_ID: id.replace('-7111-', '-4111-') }, { CODEX_THREAD_ID: '../' + id },
    { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: '' }, { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: undefined },
    { EGDESK_DEV_WIKI_DECISION: 'on' }, { EGDESK_DEV_WIKI_DECISION: 'off' },
    { EGDESK_DEV_WIKI_HOOKS: 'off' }, { CLAUDE_PROJECT_DIR: f.root },
  ]) assert.deepEqual(f.read(extra), unavailable)
  const other = path.join(f.home, 'another-checkout')
  fs.mkdirSync(other, { mode: 0o700 })
  assert.deepEqual(f.read({}, born + 60_000, other), unavailable)
  f.write([])
  const profile = 'd'.repeat(64)
  fs.mkdirSync(path.join(f.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, profile), { mode: 0o700 })
  assert.deepEqual(f.read({ EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile }).entries, [])
  assert.deepEqual(f.read(), available(part.prepared))
  f.write(part.rows)
  f.store.codexPromptSince = () => null
  assert.deepEqual(f.read(), unavailable)
})

test('동의를 철회한 뒤 다시 켜도 이전 준비와 호스트 전달을 되살리지 않는다', t => {
  const f = fixture(t)
  const old = f.prompt(1)
  f.prepare(old)
  f.write(old.rows)
  assert.deepEqual(f.read({}, born + 1500), available(old.matched))
  f.opt(false, born + 1600)
  assert.deepEqual(f.read({}, born + 1700), unavailable)
  f.opt(true, born + 1800)
  assert.deepEqual(f.read({}, born + 1900).entries, [])
  const fresh = f.prompt(2)
  f.prepare(fresh)
  f.write([...old.closed, ...fresh.rows])
  assert.deepEqual(f.read(), available(fresh.matched))
})

test('조회 도중 동의가 바뀌면 직전 동의로 수집한 결과도 돌려주지 않는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.prepare(part)
  f.write(part.rows)
  const traces = f.store.promptTraces.bind(f.store)
  f.store.promptTraces = (...args) => {
    const rows = traces(...args)
    f.opt(false, born + 2000)
    f.opt(true, born + 2001)
    return rows
  }
  assert.deepEqual(f.read({}, born + 2000), unavailable)
})

test('마지막 불완전한 줄은 전달도 도구 반환도 입증하지 않는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.prepare(part)
  const { rows, prepared, receipt, matched } = part
  const partial = row => JSON.stringify(row).slice(0, -3)
  f.write(rows.slice(0, 6), partial(rows[6]))
  assert.deepEqual(f.read(), available(prepared))
  f.write(rows.slice(0, 7), partial(rows[7]))
  assert.deepEqual(f.read(), available({ ...prepared, status: 'matched', ...receipt }))
  f.write(rows.slice(0, -1), partial(rows.at(-1)))
  const pending = { ...matched }
  delete pending.returnedAt
  assert.deepEqual(f.read(), available(pending))
  f.write(rows)
  assert.deepEqual(f.read(), available(matched))
})

test('먼저 끝난 다른 호출이나 첫 반환 뒤의 새 입력을 첫 요청과 묶지 않는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.prepare(part)
  const alternate = [
    part.response(13, 'function_call', { name: 'Read', call_id: 'parallel', arguments: '{}' }),
    part.response(14, 'function_call_output', { call_id: 'parallel', output: '다른 결과' }),
  ]
  const prefix = [...part.rows.slice(0, 12), ...alternate]
  const pending = { ...part.matched }
  delete pending.returnedAt
  f.write(prefix)
  assert.deepEqual(f.read(), available(pending))
  f.write([...prefix, part.rows.at(-1), part.event(16, 'user_message', { message: '추가 입력' })])
  assert.deepEqual(f.read(), available(part.matched))
})

test('첫 요청의 반환을 다른 턴이나 다른 세션에서 빌리지 않는다', t => {
  const f = fixture(t)
  const a = f.prompt(1)
  const b = f.prompt(2)
  f.prepare(a)
  const pending = { ...a.matched }
  delete pending.returnedAt
  const prefix = a.rows.slice(0, -1)
  const later = b.response(1, 'custom_tool_call_output', a.rows.at(-1).payload)
  f.write([...prefix, b.rows[0], later])
  assert.deepEqual(f.read(), available(pending))
  const foreign = { ...f.meta, timestamp: iso(b.start), payload: { ...f.meta.payload, id: uuid(born, 2), session_id: uuid(born, 2) } }
  f.write([...prefix, foreign, later])
  assert.deepEqual(f.read(), available(a.prepared))
})

test('한 대화의 정확한 파일만 읽고 다른 이름과 심볼릭 링크를 따라가지 않는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.write(part.rows)
  assert.deepEqual(f.read(), available(part.host))
  const neighbor = f.file.replace(id, uuid(born, 2))
  fs.renameSync(f.file, neighbor)
  assert.deepEqual(f.read().entries, [])
  fs.symlinkSync(neighbor, f.file)
  assert.deepEqual(f.read().entries, [])
  fs.unlinkSync(f.file)
  fs.renameSync(neighbor, f.file)
  fs.linkSync(f.file, neighbor)
  assert.deepEqual(f.read().entries, [])
  fs.unlinkSync(neighbor)
  assert.deepEqual(f.read(), available(part.host))
  const sessions = path.join(f.home, 'sessions')
  const alternate = path.join(f.home, 'archive')
  fs.renameSync(sessions, alternate)
  fs.symlinkSync(alternate, sessions, 'dir')
  assert.deepEqual(f.read().entries, [])
})

test('파일 이름이 맞아도 세션 소유자, 시작 폴더와 턴 폴더가 다르면 수신을 인정하지 않는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  const otherId = uuid(born, 2)
  const otherRoot = path.join(f.home, 'other')
  fs.mkdirSync(otherRoot, { mode: 0o700 })
  const meta = { ...f.meta.payload }
  for (const fields of [{ id: otherId, session_id: otherId }, { cwd: otherRoot }, { thread_source: 'worker' }]) {
    f.meta.payload = { ...meta, ...fields }
    f.write(part.rows)
    assert.deepEqual(f.read().entries, [])
  }
  f.meta.payload = meta
  part.rows[3].payload.cwd = otherRoot
  f.write(part.rows)
  assert.deepEqual(f.read().entries, [])
})

test('호스트 전달도 14일 범위와 최신 32건을 지킨다', t => {
  const f = fixture(t)
  const turns = Array.from({ length: 34 }, (_, i) => f.prompt(i + 1))
  f.write(turns.flatMap(part => part.closed))
  assert.deepEqual(f.read(), available(...turns.slice(-32).reverse().map(part => part.host)))
  const recent = f.prompt(35, born + 14 * day)
  f.write([...turns[0].closed, ...recent.closed])
  assert.deepEqual(f.read({}, recent.start + 2000), available(recent.host))
})

const KiB = 1024
const tailBytes = 16 * 1024 * KiB

// Leave a sparse gap between independent windows. Each starts on a real
// newline, with the only session_meta still at byte zero.
function appendWindow(file, rows, gap = 768 * KiB) {
  const end = fs.statSync(file).size + gap
  fs.truncateSync(file, end)
  fs.appendFileSync(file, '\n' + jsonl(rows))
  return end + 1
}

// A steer has its own native IDs but shares the first turn. Its three
// consecutive records do not supply a task_started or a turn_context.
function steer(f, n, prompt = question + ' ' + n, attachment = context) {
  const id = f.meta.payload.id
  const first = Date.parse(f.meta.timestamp) + 1000
  const { start, rows, receipt, prepared } = f.prompt(n, first + (n - 1) * 700)
  const turn_id = uuid(first, 1)
  const [user, done, wiki] = rows.slice(4, 7)
  user.payload.content[0].text = done.payload.item.content[0].text = prompt
  done.payload.turn_id = turn_id
  done.payload.item.client_id = uuid(start + 7, 100 + n)
  wiki.payload.id = 'msg_' + uuid(start + 8, n)
  wiki.payload.content[0].text = attachment
  const prepare = cursor => f.prepare({ start, turn_id }, {
    promptHash: promptDigest(f.scope, id, 'prompt', prompt),
    textHash: promptDigest(f.scope, id, 'context', attachment),
    ...(cursor === undefined ? {} : { cursor }),
  })
  return { rows: [user, done, wiki], prepare, prepared, matched: { ...prepared, status: 'matched', ...receipt } }
}

// Earlier versions could route a T3 completion through the decision model.
// Its own pair can identify the notification, never an attachment or answer.
function priorCompletion(f, n, prompt, client = 'message:thread:mcp%3A' + uuid(born, 11) + ':ordinal:' + n + ':' + uuid(born, n)) {
  const part = f.prompt(n)
  const [input, done] = part.rows.slice(4, 6)
  input.payload.content[0].text = done.payload.item.content[0].text = prompt
  done.payload.item.client_id = client
  return {
    rows:[input,done],
    prepare:(cursor,extra = {}) => f.prepare(part, { cursor, textHash:null, selected:0, included:0,
      promptHash:promptDigest(f.scope, id, 'prompt', prompt), ...extra }),
    prepared:{ ...part.prepared, selected:0, included:0 },
  }
}

const batchNotice = 'Delegated tasks finished. Call task_status once per taskId in ' +
  JSON.stringify(['node:delegated-task:first', 'node:delegated-task:second'])

test('과거 완료 알림은 정확한 위치와 두 원문, 턴, T3 메시지 형식이 일치할 때만 선별 기록과 구분해 남긴다', t => {
  const f = fixture(t)
  const single = priorCompletion(f, 1, 'Delegated task finished. Read the result with task_status {"taskId":"node:delegated-task:single"}')
  const batch = priorCompletion(f, 2, batchNotice)
  const regular = steer(f, 3), peer = steer(f, 4)
  f.write([])
  for (const part of [single, batch, regular, peer]) part.prepare(appendWindow(f.file, part.rows))
  appendWindow(f.file, [], tailBytes)
  const expected = available(peer.matched, regular.matched, ...[batch, single].map(part => ({
    ...part.prepared, origin:'t3Completion',
  })))
  const read = f.read()
  assert.deepEqual(read, expected)
  assert.doesNotMatch(JSON.stringify(read), /message:|cursor|promptHash|msg_|Delegated|delegated-task|ordinal/)
  // Repeated source IDs cannot be borrowed across records.
  fs.appendFileSync(f.file, jsonl([batch.rows[1]]))
  assert.deepEqual(f.read(), available(peer.matched, regular.matched, batch.prepared, expected.entries[3]))
  f.opt(false, born + 61_000)
  assert.deepEqual(f.read({}, born + 62_000), unavailable)
})

test('과거 완료 알림과 비슷한 질문·인용, 불완전하거나 다른 출처의 기록은 알림으로 단정하지 않는다', t => {
  const f = fixture(t)
  const variants = [
    p => { p.rows[0].payload.content[0].text += ' 확인해 줘' },
    p => { p.rows[1].payload.item.content[0].text = '다른 글' },
    p => { p.rows[1].payload.thread_id = uuid(born, 2) },
    p => { p.rows[1].payload.turn_id = uuid(born, 3) },
    p => { p.rows[1].payload.turn_trigger = 'subagent' },
    p => { p.rows[1].payload.item.client_id = uuid(born, 10) },
    p => { p.rows[1].payload.item.client_id += 'echo' },
    p => { p.rows.pop() },
    p => { p.rows[1].payload.item.clientId = uuid(born, 12) },
    p => { p.rows[0].payload.content.push({type:'input_text',text:'추가'}) },
    p => { p.rows[1].timestamp = iso(born + 30_000) },
  ]
  const phrases = [batchNotice + ' 이게 뭐야?', '> ' + batchNotice, batchNotice + '\n다시 확인해 줘',
    'Delegated tasks finished. Call task_status once per taskId in ["첫 번째","두 번째"]']
  const prepared = []
  f.write([])
  for (const edit of [...variants, ...phrases, 'shifted', 'mismatch']) {
    const i = prepared.length + 1
    const part = priorCompletion(f, i, phrases.includes(edit) ? edit : batchNotice)
    if (typeof edit === 'function') edit(part)
    part.prepare(appendWindow(f.file, part.rows) + Number(edit === 'shifted'), edit === 'mismatch'
      ? {promptHash:promptDigest(f.scope, id, 'prompt', '다른 글')} : {})
    prepared.unshift(part.prepared)
  }
  assert.deepEqual(f.read(), available(...prepared))
})

test('턴 시작이 보이지 않아도 서로 다른 두 입력에 같은 글이 붙으면 입력별 수신 시각까지만 남긴다', t => {
  const f = fixture(t)
  const a = steer(f, 1), b = steer(f, 2)
  // A title citation, call and return between these inputs must stay unassigned.
  const prefix = [...a.rows, ...f.prompt(1).rows.slice(9)]
  f.write([...prefix, ...b.rows])
  assert.deepEqual(f.read(), available())
  a.prepare(Buffer.byteLength(jsonl([f.meta])))
  assert.deepEqual(f.read(), available(a.prepared))
  b.prepare(Buffer.byteLength(jsonl([f.meta, ...prefix])))
  const result = f.read()
  assert.deepEqual(result, available(b.matched, a.matched))
  const output = JSON.stringify(result)
  const digests = f.store.promptTraces(id, f.scope).flatMap(r => [r.turnHash, r.promptHash, r.textHash])
  for (const value of [id, f.home, f.scope, title, question, '첨부 본문', 'fixture-private-', 'call_fixture_',
    'cursor', 'serial', 'client_id', 'msg_', ...digests]) {
    assert.ok(!output.includes(value))
  }
  f.opt(false, born + 61_000)
  assert.deepEqual(f.read({}, born + 62_000), unavailable)
  f.opt(true, born + 63_000)
  assert.deepEqual(f.read({}, born + 64_000), available())
})

test('연속 제출은 명시적으로 순서를 요청할 때만 수신 뒤의 첫 응답과 호출 또는 바로 뒤 제출을 연결한다', t => {
  const f = fixture(t)
  const a = steer(f,1), b = steer(f,2), c = steer(f,3)
  const after = f.prompt(1).rows.slice(9)
  const rows = [...a.rows,...after,...b.rows,...c.rows]
  const offset = n => Buffer.byteLength(jsonl([f.meta,...rows.slice(0,n)]))
  a.prepare(offset(0))
  b.prepare(offset(3+after.length))
  c.prepare(offset(6+after.length))
  f.write(rows)
  const trace = (includeSequence = true) => currentPromptTrace({
    env:f.env, root:f.root, store:f.store, now:born + 60_000, includeSequence,
  }).entries
  const first = { ...a.matched, following:{ replyAt:after[1].timestamp, requestedAt:after[2].timestamp,
    requestKind:'other', returnedAt:after[4].timestamp } }
  const middle = { ...b.matched, following:{nextSubmittedAt:c.matched.submittedAt} }
  const latest = c.matched
  assert.deepEqual(f.read(), available(latest,b.matched,a.matched))
  assert.deepEqual(trace('true'), [latest,b.matched,a.matched])
  assert.deepEqual(trace(), [latest,middle,first])
  // Replayed output, call and reply IDs invalidate only the sequence.
  for (const replay of after.filter((_,i) => i !== 3)) {
    f.write([...rows,{...replay,timestamp:iso(born+5000)}])
    assert.deepEqual(trace(),[latest,middle,a.matched])
  }
  // A different submission or a mismatched attachment cannot be used
  // to draw the last link, even though its preparation remains visible.
  for (const index of [0,1,2]) {
    const altered = structuredClone(rows)
    const payload = altered.at(-3+index).payload
    ;(payload.item ?? payload).content[0].text += '다른 입력'
    f.write(altered)
    assert.deepEqual(trace(),[c.prepared,b.matched,first])
  }
  f.write(rows)
  f.opt(false,born+30_000)
  assert.deepEqual(trace(),[])
})

test('최근 범위 밖에서도 한 턴의 서로 떨어진 두 위치에서 각각 일치한 첨부만 수신으로 확인한다', t => {
  const f = fixture(t)
  const a = steer(f, 1), b = steer(f, 2, '두 번째 입력을 확인해 줘', context + '\n- 두 번째 본문')
  f.write([])
  a.prepare(appendWindow(f.file, a.rows))
  b.prepare(appendWindow(f.file, b.rows))
  appendWindow(f.file, [], tailBytes)
  assert.deepEqual(f.read(), available(b.matched, a.matched))
})

test('입력 위치가 어긋나거나 같은 턴에서 질문이 반복되면 시각과 첨부가 달라도 추정하지 않는다', t => {
  const f = fixture(t)
  const a = steer(f, 1), b = steer(f, 2), shifted = steer(f, 3), missing = steer(f, 4)
  const first = steer(f, 5, question), repeat = steer(f, 6, question, context + '\n- 다시 붙인 글')
  const rows = []
  for (const part of [a, b, shifted, missing, first, repeat]) {
    const cursor = Buffer.byteLength(jsonl([f.meta, ...rows]))
    if (part === missing) part.prepare()
    else part.prepare(cursor + (part === shifted ? 1 : 0))
    rows.push(...part.rows)
  }
  f.write(rows)
  assert.deepEqual(f.read(), available(repeat.prepared, first.prepared, missing.prepared, shifted.prepared, b.matched, a.matched))
})

test('지문이 모두 맞아도 인용과 이력, 위임, 출처가 섞인 첨부는 직접 입력의 수신으로 세지 않는다', t => {
  const f = fixture(t)
  const a = steer(f, 1), b = steer(f, 2)
  const indirect = [
    steer(f, 3, '“' + question + '”'),
    steer(f, 4, '[Historical user; user_message; thread=fixture; previous]\n' + question),
    steer(f, 5, '위임: ' + question),
    steer(f, 6, '다음 안내를 확인해 줘', context + '\n<system-reminder>별도 안내</system-reminder>'),
  ]
  const rows = []
  for (const part of [a, b, ...indirect]) {
    part.prepare(Buffer.byteLength(jsonl([f.meta, ...rows])))
    rows.push(...part.rows)
  }
  f.write(rows)
  assert.deepEqual(f.read(), available(...indirect.reverse().map(part => part.prepared), b.matched, a.matched))
})

test('추가 입력의 연속 세 줄, 출처, 식별자, 시각, 원문 중 한 곳이라도 맞지 않으면 준비만 남긴다', t => {
  const f = fixture(t)
  const a = steer(f, 1), b = steer(f, 2), c = steer(f, 3)
  const prefix = [...a.rows, ...b.rows]
  a.prepare(Buffer.byteLength(jsonl([f.meta])))
  b.prepare(Buffer.byteLength(jsonl([f.meta, ...a.rows])))
  c.prepare(Buffer.byteLength(jsonl([f.meta, ...prefix])))
  f.write([...prefix, ...c.rows])
  assert.deepEqual(f.read(), available(c.matched, b.matched, a.matched))
  const reject = (rows, label, suffix = '') => {
    f.write([...prefix, ...rows], suffix)
    assert.deepEqual(f.read().entries[0], c.prepared, label)
  }
  for (const [label, change] of [
    ['다른 대화', ([, done]) => { done.payload.thread_id = uuid(born, 2) }],
    ['다른 턴', ([, done]) => { done.payload.turn_id = uuid(born, 3) }],
    ['예약', ([user]) => { user.payload.is_scheduled = true }],
    ['작업자', ([, done]) => { done.payload.item.agent_type = 'worker' }],
    ['위임', ([, done]) => { done.payload.item.content[0].delegated = true }],
    ['인용', ([user]) => { user.payload.assistant_citations = [] }],
    ['중복 ID', ([, done]) => { done.payload.item.client_id = done.payload.item.id }],
    ['빠진 ID', ([, done]) => { delete done.payload.item.client_id }],
    ['다른 입력과 같은 ID', ([, done]) => { done.payload.item.id = a.rows[1].payload.item.id }],
    ['메시지 ID 충돌', ([user, , wiki]) => { wiki.payload.id = user.payload.id }],
    ['준비 전 입력', ([user]) => { user.timestamp = iso(Date.parse(c.prepared.at)) }],
    ['시각 역전', ([user, , wiki]) => { wiki.timestamp = user.timestamp }],
    ['10ms 초과', ([user, , wiki]) => { wiki.timestamp = iso(Date.parse(user.timestamp) + 11) }],
    ['완료 시각 불일치', ([, done]) => { done.payload.started_at_ms-- }],
    ['입력 불일치', ([, done]) => { done.payload.item.content[0].text += ' ' }],
    ['질문 지문', ([user, done]) => { user.payload.content[0].text = done.payload.item.content[0].text = question }],
    ['첨부 지문', ([, , wiki]) => { wiki.payload.content[0].text += ' ' }],
    ['입력 요소 추가', ([, done]) => { done.payload.item.content[0].text_elements.push({}) }],
    ['문맥 혼합', ([, , wiki]) => { wiki.payload.content.push({ type: 'input_text', text: '다른 안내' }) }],
    ['중간 행 삽입', rows => { rows.splice(2, 0, record(Date.parse(rows[1].timestamp), 'world_state', {})) }],
  ]) {
    const rows = structuredClone(c.rows)
    change(rows)
    reject(rows, label)
  }
  reject([...c.rows, ...c.rows], '같은 입력 재생')
  reject(c.rows.slice(0, 2), '마지막 줄 미완성', JSON.stringify(c.rows[2]))
})

test('끝 16MiB 밖의 준비 위치에서 해당 턴의 수신과 첫 반환만 복원하고 읽기 범위를 제한한다', t => {
  const f = fixture(t)
  const untracked = f.prompt(1), old = f.prompt(2), legacy = f.prompt(3), recent = f.prompt(4)
  f.write([])
  // An earlier, unpaired host receipt in the same read would normally be eligible.
  // The cursor is the byte length through turn_context, including multibyte text.
  old.rows[2].payload.padding = '가'.repeat(32 * KiB)
  old.rows.at(-1).payload.output = 'x'.repeat(256 * KiB)
  const start = appendWindow(f.file, [...untracked.closed, ...old.closed])
  const cursor = start + Buffer.byteLength(jsonl([...untracked.closed, ...old.rows.slice(0, 4)]))
  f.prepare(old, { cursor })
  appendWindow(f.file, legacy.closed)
  f.prepare(legacy)
  appendWindow(f.file, recent.closed, tailBytes)
  f.prepare(recent)
  const rows = f.store.promptTraces(id, f.scope)
  assert.equal(rows.at(-1).cursor, cursor)
  assert.ok(rows.slice(0, 2).every(row => !Object.hasOwn(row, 'cursor')))

  const file = fs.statSync(f.file)
  const read = fs.readSync
  const spans = []
  const spy = t.mock.method(fs, 'readSync', function (fd, buffer, offset, length, position) {
    const bytes = read(fd, buffer, offset, length, position)
    const info = fs.fstatSync(fd)
    if (info.dev === file.dev && info.ino === file.ino) spans.push({ position, bytes })
    return bytes
  })
  let result
  try {
    result = currentPromptTrace({ env: f.env, root: f.root, store: f.store, now: born + 60_000 })
  } finally { spy.mock.restore() }
  assert.equal(result.status, 'available')
  assert.equal(result.trimmed, true)
  assert.deepEqual(result.entries, [recent.matched, legacy.prepared, old.matched])
  assert.doesNotMatch(JSON.stringify(result), /cursor|fixture-private|call_fixture_/)
  // Allow the LF immediately before a window for checking its first line.
  const near = spans.filter(({ position, bytes }) => position + bytes > 256 * KiB && position < file.size - tailBytes - 1)
  assert.ok(near.length > 0)
  assert.ok(near.every(({ position, bytes }) => position >= cursor - 128 * KiB - 1 && position + bytes <= cursor + 384 * KiB))
  assert.ok(near.reduce((sum, span) => sum + span.bytes, 0) <= 512 * KiB + 1)
  assert.ok(spans.reduce((sum, span) => sum + span.bytes, 0) <= 256 * KiB + tailBytes + 512 * KiB + 2)
})

test('이전 위치에 누락·혼합·예약·다른 턴이 있거나 최근 범위에 턴이 중복되면 준비만 남긴다', t => {
  const f = fixture(t)
  f.write([])
  const place = (part, rows) => f.prepare(part, { cursor: appendWindow(f.file, rows) })
  const missing = f.prompt(1), mixed = f.prompt(2), scheduled = f.prompt(3)
  const nested = f.prompt(4), wrong = f.prompt(5), replay = f.prompt(6)
  place(missing, missing.closed.filter((_, i) => i !== 6))
  mixed.closed.splice(6, 0, mixed.event(7, 'user_message', { message: question }))
  place(mixed, mixed.closed)
  scheduled.closed[0].payload.turn_attribution.turn_trigger = 'scheduled'
  place(scheduled, scheduled.closed)
  nested.closed[0].payload.turn_attribution.parent_turn_id = mixed.turn_id
  place(nested, nested.closed)
  // Same time, question and entire attachment, but a different native turn.
  place(wrong, f.prompt(99, wrong.start).closed)
  appendWindow(f.file, wrong.closed)
  place(replay, replay.closed)
  const recent = f.prompt(7)
  appendWindow(f.file, [...replay.closed, ...recent.closed], tailBytes)
  f.prepare(recent)
  assert.deepEqual(f.read(), available(recent.matched, replay.prepared, wrong.prepared, nested.prepared,
    scheduled.prepared, mixed.prepared, missing.prepared))
})

// The real CLI uses the system clock and a 14-day window. Only these fixtures
// need a recent session. The repository markers require no Git commands.
function readerFixture(t, { consent = true, withSteers = false, withFirstImage = false } = {}) {
  const createdAt = Date.now() - 60_000
  const f = fixture(t, createdAt)
  const { home, root, env, store } = f
  fs.mkdirSync(path.join(root, '.git'))
  for (const marker of REPO_MARKERS) {
    const file = path.join(root, marker)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '')
  }
  const profile = path.join(env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE)
  const workspace = capabilityWorkspace(root)
  const graph = { schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [],
    wikiWorkspaces: [workspace], originalPath: profile, privateText: 'fixture-private-envelope' }
  const plan = planCapabilityChange(graph, {
    provider: 'nodejs', target: 'node', feature: 'runtime', version: '24.7.3', environment: 'session',
    aspect: 'presence', kind: 'observation', source: 'runtime', layer: 'virtual', state: 'yes',
    timeSlice: 'present', sourceHash: 'd'.repeat(64), at: iso(createdAt),
  }, workspace)
  for (const { collection, record } of plan.added) graph[collection].push(record)
  const ontology = openOntologyStore({ dbPath: path.join(profile, 'ontology.sqlite') })
  try { ontology.importGraph(graph) } finally { ontology.close() }

  const part = f.prompt(1)
  if (withFirstImage) addFirstImageEvidence(part)
  const token = fakeSecrets().google
  part.rows.at(-1).payload.output += ' ' + token
  // Give the private offset a distinctive value even if a serializer renames the field.
  part.rows[2].payload.padding = ' '.repeat(73 * KiB)
  const cursor = Buffer.byteLength(jsonl([f.meta, ...part.rows.slice(0, 4)]))
  const inputs = withSteers ? [steer(f, 1, question), steer(f, 2), steer(f, 3)] : []
  if (withSteers) {
    // Keep the start, title citation and tool exchange of the original turn.
    // The two later submissions must not inherit that activity.
    part.rows.splice(4, 3, ...inputs[0].rows)
    inputs[0].prepare(cursor)
    for (const input of inputs.slice(1)) {
      input.prepare(Buffer.byteLength(jsonl([f.meta, ...part.rows])))
      part.rows.push(...input.rows)
    }
  } else f.prepare(part, { cursor })
  const cursors = store.promptTraces(env.CODEX_THREAD_ID, f.scope).map(row => row.cursor)
  assert.equal(cursors.at(-1), cursor)
  f.write(part.rows)
  if (!consent) f.opt(false, part.start + 100)
  assert.equal(store.codexPromptOptIn(env.CODEX_THREAD_ID), consent)
  assert.equal(store.codexPromptSince(env.CODEX_THREAD_ID), consent ? iso(createdAt + 100) : null)
  store.close()

  // Close the fixture writer before comparing committed bytes, including
  // the private index containing the consent timestamp and prompt traces.
  const folders = [storagePaths(env).rootDir, profile]
  const files = () => [f.file, ...folders.flatMap(dir => fs.readdirSync(dir).sort().map(name => path.join(dir, name)))]
  const before = new Map(files().map(file => [file, fs.readFileSync(file)]))
  function checkPublic(text) {
    assert.doesNotMatch(text, /"cursor"\s*:/)
    for (const offset of cursors) assert.doesNotMatch(text, new RegExp('(?<![0-9])' + offset + '(?![0-9])'))
    for (const marker of [question, title, '첨부 본문', 'concept/fixture', 'fixture-private-', 'call_fixture_', token,
      env.CODEX_THREAD_ID, part.turn_id, home, workspace, f.scope, store.rootKey, plan.id, 'private-reader-']) {
      assert.ok(!text.includes(marker), '개인 기록이나 경로가 출력에 포함됨')
    }
    assert.ok(!/[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|\.sqlite\b/i.test(text))
  }
  function cli(args, { command = [WRAPPER], cwd = root, extra } = {}) {
    const [bin, ...first] = command
    const result = spawnSync(bin, [...first, 'decision-session', ...args], {
      cwd, env: { ...env, TMPDIR: home, PATH: '/usr/bin:/bin', ...extra }, encoding: 'utf8', timeout: 15_000,
    })
    assert.ifError(result.error)
    checkPublic(result.stdout)
    checkPublic(result.stderr)
    assert.deepEqual(files(), [...before.keys()])
    for (const [file, bytes] of before) assert.ok(fs.readFileSync(file).equals(bytes), '원본 저장소 또는 대화가 변경됨')
    return result
  }
  const run = (...args) => cli(['reader', ...args])
  function refused(reason, result) {
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, reason)
  }
  const refuse = (reason, ...args) => refused(reason, run(...args))
  return { root, home, env, part, inputs, cli, run, refuse, refused, checkPublic, file: path.join(home, 'private-reader-copy.html') }
}

test('decision-session reader는 동의한 대화의 시각과 공개 구성만 소유자 전용 새 파일로 저장한다', t => {
  const { run, checkPublic, file, part } = readerFixture(t)
  const result = run(file)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.deepEqual(JSON.parse(result.stdout), { status: 'saved', count: 1 })
  const info = fs.lstatSync(file)
  assert.ok(info.isFile())
  assert.equal(info.uid, process.getuid())
  assert.equal(info.mode & 0o777, 0o600)
  const html = fs.readFileSync(file, 'utf8')
  checkPublic(html)
  assert.ok(html.startsWith('<!doctype html>') && html.includes('개인용 사본') && html.includes('Node.js 24.7.3'))
  assert.ok(html.includes('"status":"matched"') && html.includes('"received":' + Date.parse(part.matched.receivedAt)))
  assert.ok(html.includes('"output":' + Date.parse(part.matched.returnedAt)))
})

test('decision-session reader는 한 턴의 세 입력을 최신순으로 나누고 인용·요청·출력 없이 수신까지만 남긴다', t => {
  const { run, checkPublic, file, inputs } = readerFixture(t, { withSteers: true })
  const result = run(file)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.deepEqual(JSON.parse(result.stdout), { status: 'saved', count: 3 })
  const html = fs.readFileSync(file, 'utf8')
  checkPublic(html)
  // Compare the complete rows passed to the reader, including all four
  // clocks, so adding a citation, request, output or private field fails.
  const data = html.match(/,null,null,(?:true|false),(\{.*?\}),function mountConversationTrace\(/)
  assert.ok(data, '개인용 사본에 대화 기록이 없음')
  assert.deepEqual(JSON.parse(data[1]).entries, inputs.toReversed().map(({ matched }) => ({
    status: 'matched', at: Date.parse(matched.at), prepared: Date.parse(matched.preparedAt),
    submit: Date.parse(matched.submittedAt), received: Date.parse(matched.receivedAt),
    route: stages.route, selected: stages.selected, included: stages.included,
    steps: [stages.pick_s1, stages.pick_s2, stages.classify_turn],
  })))
})

test('decision-session reader --sequence는 개인 사본에서 첫 응답과 입력 경계를 별도 필드로만 표시한다', t => {
  const { run, checkPublic, file, inputs, part } = readerFixture(t, { withSteers:true })
  const result = run('--sequence',file)
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(JSON.parse(result.stdout),{status:'saved',count:3})
  const html = fs.readFileSync(file,'utf8')
  checkPublic(html)
  const data = html.match(/,null,null,(?:true|false),(\{.*?\}),function mountConversationTrace\(/)
  assert.ok(data)
  const {entries} = JSON.parse(data[1])
  assert.equal(entries.length,3)
  assert.deepEqual(entries.map(e => e.following),[
    undefined,
    {next:Date.parse(inputs[2].matched.submittedAt)},
    {reply:part.start+12,request:part.start+13,kind:'other',output:part.start+15},
  ])
  assert.ok(entries.every(e => !['cited','request','kind','output'].some(key => Object.hasOwn(e,key))))
  assert.equal(fs.statSync(file).mode & 0o777,0o600)
})

test('decision-session reader는 기존 파일을 덮지 않고 대상이 없는 링크도 따라가지 않는다', t => {
  const { refuse, file } = readerFixture(t)
  const reason = /새 파일/
  fs.writeFileSync(file, '기존 내용', { mode: 0o600 })
  refuse(reason, file)
  assert.equal(fs.readFileSync(file, 'utf8'), '기존 내용')
  const link = file + '.link.html'
  fs.symlinkSync(file, link)
  refuse(reason, link)
  assert.equal(fs.readlinkSync(link), file)
  assert.equal(fs.readFileSync(file, 'utf8'), '기존 내용')
  fs.unlinkSync(file)
  refuse(reason, link)
  assert.equal(fs.readlinkSync(link), file)
  assert.equal(fs.existsSync(file), false)
})

test('decision-session reader는 상대 경로, 잘못된 확장자와 인수, 없는 폴더에 사본을 쓰지 않는다', t => {
  const { root, refuse, file } = readerFixture(t)
  const usage = /decision-session reader/
  refuse(usage)
  refuse(usage, path.basename(file))
  refuse(usage, file + '.txt')
  refuse(usage, file, 'extra')
  const missing = path.join(root, 'absent', path.basename(file))
  refuse(/새 파일/, missing)
  for (const target of [file, path.join(root, path.basename(file)), file + '.txt', missing])
    assert.equal(fs.existsSync(target), false)
})

test('decision-session reader는 동의를 거둔 뒤에도 남아 있는 대화에서 사본을 만들지 않는다', t => {
  const { refuse, file } = readerFixture(t, { consent: false })
  refuse(/동의/, file)
  assert.equal(fs.existsSync(file), false)
})

test('decision-session reader는 상위 폴더 표시나 링크를 거친 폴더에 사본을 쓰지 않는다', t => {
  const { home, refuse, file } = readerFixture(t)
  const folder = path.join(home, 'real'), alias = path.join(home, 'alias'), name = path.basename(file)
  fs.mkdirSync(folder)
  fs.symlinkSync(folder, alias, 'dir')
  for (const target of [folder + '/../' + name, folder + '/./' + name, folder + '//' + name, alias + '/' + name, alias + '/../' + name]) {
    refuse(/실제 폴더/, target)
    refuse(/실제 폴더/, '--sequence', target)
  }
  assert.deepEqual(fs.readdirSync(folder), [])
  assert.equal(fs.existsSync(file), false)
})

test('decision-session reader는 그리는 사이 폴더가 링크로 바뀌면 저장 직전에 멈춘다', t => {
  const { home, cli, refused, file } = readerFixture(t)
  const folder = path.join(home, 'real'), elsewhere = path.join(home, 'elsewhere')
  fs.mkdirSync(folder)
  fs.mkdirSync(elsewhere)
  const preload = [
    "import { registerHooks } from 'node:module'",
    "import { rmdirSync, symlinkSync } from 'node:fs'",
    "registerHooks({ load(url, context, next) {",
    "  if (url.endsWith('/egdesk-ontology-reader-export.mjs')) {",
    "    rmdirSync(process.env.FIXTURE_FOLDER)",
    "    symlinkSync(process.env.FIXTURE_ELSEWHERE, process.env.FIXTURE_FOLDER, 'dir')",
    "  }",
    "  return next(url, context)",
    "} })",
  ].join('\n')
  refused(/실제 폴더/, cli(['reader', path.join(folder, path.basename(file))], {
    command: [process.execPath, '--no-warnings', '--import', 'data:text/javascript,' + encodeURIComponent(preload), path.join(PLUGIN_ROOT, 'bin/egdesk-dev-wiki.mjs')],
    extra: { FIXTURE_FOLDER: folder, FIXTURE_ELSEWHERE: elsewhere },
  }))
  assert.equal(fs.lstatSync(folder).isSymbolicLink(), true, '그리는 도중에 실제로 바뀌었다')
  assert.deepEqual(fs.readdirSync(elsewhere), [])
})

test('decision-session reader는 공개 구성을 그리지 못하면 경로와 스택 없이 까닭만 알린다', t => {
  const { cli, refused, file } = readerFixture(t)
  const preload = [
    "import { registerHooks } from 'node:module'",
    "registerHooks({ load(url, context, next) {",
    "  if (!url.endsWith('/egdesk-ontology-reader-export.mjs')) return next(url, context)",
    "  return { format: 'module', shortCircuit: true, source: 'export const renderWikiConversationSnapshot = ({ env }) => { throw new Error(env.EGDESK_DEV_WIKI_READER_ROOT + \"/private.sqlite\") }' }",
    "} })",
  ].join('\n')
  const result = cli(['reader', file], { command: [process.execPath, '--no-warnings', '--import', 'data:text/javascript,' + encodeURIComponent(preload), path.join(PLUGIN_ROOT, 'bin/egdesk-dev-wiki.mjs')] })
  refused(/^egdesk-dev-wiki: 사본에 넣을 공개 구성을 읽지 못했어요[^\n]*\n$/, result)
  assert.equal(fs.existsSync(file), false)
})

test('decision-session은 읽기 전용에서 조회만 허용하고 저장소와 대화 기록에 한 바이트도 쓰지 않는다', t => {
  const { cli, refused, file, env, root } = readerFixture(t)
  const extra = { EGDESK_DEV_WIKI_READONLY: 'on' }
  const read = (args, options) => {
    const result = cli(args, options)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  // cli가 부를 때마다 색인, 정본, 온톨로지와 대화 기록의 목록과 바이트를 앞뒤로 견준다.
  assert.deepEqual(read(['status'], { extra }), { optedIn: true, enabled: false, source: 'off' }, '저장된 동의는 보이고 결정 모델은 꺼져 있다')
  for (const args of [['trace'], ['trace', '--sequence']]) {
    const seen = read(args, { extra })
    assert.equal(seen.status, 'available')
    assert.deepEqual(seen, read(args), '쓰기가 되는 환경의 조회와 같다')
  }
  assert.deepEqual(read(['recover'], { extra }), read(['recover']))
  for (const args of [['on'], ['off'], ['recover', '--apply', 'a'.repeat(64)]]) refused(/읽기 전용에서는 대화 설정/, cli(args, { extra }))
  for (const args of [['reader', file], ['reader', '--sequence', file]]) refused(/읽기 전용에서는 개인용 사본/, cli(args, { extra }))
  assert.equal(fs.existsSync(file), false)
  // 다른 프로세스가 색인을 열어 두어 WAL이 남아 있어도 데이터베이스와 WAL은 그대로다.
  const { indexPath, mainPath } = storagePaths(env)
  const writer = openDevWikiStore({ env })
  try {
    writer.rootKey = rootKeyOf(root)
    writer.setCodexPromptOptIn('another-session', true)
    const bytes = () => [indexPath, indexPath + '-wal', mainPath].map(name => fs.readFileSync(name).toString('base64'))
    const before = bytes()
    assert.ok(before[1].length > 0)
    for (const action of ['status', 'trace', 'recover']) {
      const result = spawnSync(WRAPPER, ['decision-session', action], { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(bytes(), before, action)
    }
  } finally { writer.close() }
})

test('decision-session은 읽기 전용에서 색인이 없으면 만들지 않고 확인할 수 없다고 답한다', t => {
  const { cli, home, root } = readerFixture(t)
  const empty = path.join(home, 'empty-data')
  const extra = { EGDESK_DEV_WIKI_READONLY: 'on', EGDESK_DATA_DIR: empty }
  for (const [action, expected] of [['status', { status: 'unavailable' }], ['trace', { status: 'unavailable', entries: [] }], ['recover', { status: 'unavailable' }]]) {
    const result = cli([action], { extra })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), expected)
  }
  assert.equal(fs.existsSync(empty), false)
  // 저장소 밖에서 불러도 EGDESK_DEV_WIKI_ROOT의 작업 폴더를 본다. 지정이 없으면 거절한다.
  const outside = path.join(home, 'outside')
  fs.mkdirSync(outside)
  assert.match(cli(['status'], { cwd: outside }).stderr, /작업 폴더/)
  const status = cli(['status'], { cwd: outside, extra: { EGDESK_DEV_WIKI_READONLY: 'on', EGDESK_DEV_WIKI_ROOT: root } })
  assert.equal(JSON.parse(status.stdout).optedIn, true)
  assert.equal(JSON.parse(cli(['trace'], { cwd: outside, extra: { EGDESK_DEV_WIKI_ROOT: root } }).stdout).status, 'available')
})

// Both pins use the same temporary checkout, consent and host rollout.
// A second writer can commit between the reader's two boundary checks.
function otherTraceProfile(f) {
  const extra = { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'd'.repeat(64) }
  const env = { ...f.env, ...extra }
  fs.mkdirSync(path.join(env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE), { mode: 0o700 })
  const scope = capabilityDeliveryScope(env, f.root, { pinnedOnly: true })
  assert.match(scope, /^[a-f0-9]{64}$/)
  assert.notEqual(scope, f.scope)
  const prepare = part => {
    let clock = part.start + 4
    const writer = openDevWikiStore({ env, now: () => clock })
    try {
      writer.rootKey = rootKeyOf(f.root)
      const serial = writer.beginPrompt(id, 'common')
      clock++
      assert.equal(writer.recordPromptTrace(id, scope, {
        serial, turnId: part.turn_id, promptHash: promptDigest(scope, id, 'prompt', question),
        textHash: promptDigest(scope, id, 'context', context), ...stages,
      }), true)
    } finally { writer.close() }
  }
  return { extra, scope, prepare }
}

test('대화 원문이 남아 있어도 다른 고정 프로필의 준비를 독립 호스트 전달로 복원하지 않는다', t => {
  const f = fixture(t)
  const other = otherTraceProfile(f)
  const past = f.prompt(1), local = f.prompt(2), waiting = f.prompt(3), remote = f.prompt(4)
  f.prepare(local)
  f.prepare(waiting)
  f.write([...past.closed, ...local.closed])
  assert.deepEqual(f.read(), available(waiting.prepared, local.matched, past.host))
  const original = f.store.promptTraces(id, f.scope)
  assert.equal(original.length, 2)
  assert.deepEqual(f.store.promptTraceBoundary(id, f.scope), { count: 2, hasOtherScope: false, atLimit: false })
  assert.deepEqual(f.store.promptTraceBoundary(id, other.scope), { count: 0, hasOtherScope: true, atLimit: false })
  assert.deepEqual(f.store.promptTraces(id, other.scope), [])
  assert.deepEqual(f.read(other.extra).entries, [])

  other.prepare(remote)
  f.write([...past.closed, ...local.closed, ...remote.rows])
  assert.deepEqual(f.read(other.extra), available(remote.matched))
  assert.deepEqual(f.read(), available(waiting.prepared, local.matched))
  assert.deepEqual(f.store.promptTraceBoundary(id, f.scope), { count: 2, hasOtherScope: true, atLimit: false })
  assert.deepEqual(f.store.promptTraceBoundary(id, other.scope), { count: 1, hasOtherScope: true, atLimit: false })
  assert.deepEqual(f.store.promptTraces(id, f.scope), original)
})

test('한 대화의 전체 준비 32건에서 밀린 옛 턴은 호스트 기록이 남아도 되살리지 않는다', t => {
  const f = fixture(t)
  const other = otherTraceProfile(f)
  const old = f.prompt(1)
  const kept = Array.from({ length: 31 }, (_, i) => f.prompt(i + 2))
  const newest = f.prompt(33)
  f.prepare(old)
  for (const part of kept.slice(0, -1)) f.prepare(part)
  assert.deepEqual(f.store.promptTraceBoundary(id, f.scope), { count: 31, hasOtherScope: false, atLimit: false })
  f.prepare(kept.at(-1))
  f.write([...old.closed, ...kept.at(-1).closed])
  assert.deepEqual(f.store.promptTraceBoundary(id, f.scope), { count: 32, hasOtherScope: false, atLimit: true })
  assert.deepEqual(f.read().entries.at(-1), old.matched)

  // Keep one output slot free in this profile. The final display limit alone
  // must not be what removes the evicted turn from the assertion.
  other.prepare(newest)
  f.write([...old.closed, ...kept.at(-1).closed, ...newest.rows])
  const expected = [kept.at(-1).matched, ...kept.slice(0, -1).reverse().map(part => part.prepared)]
  assert.deepEqual(f.read(), available(...expected))
  assert.deepEqual(f.read(other.extra), available(newest.matched))
  assert.deepEqual(f.store.promptTraceBoundary(id, f.scope), { count: 31, hasOtherScope: true, atLimit: true })
  assert.deepEqual(f.store.promptTraceBoundary(id, other.scope), { count: 1, hasOtherScope: true, atLimit: true })
  assert.deepEqual(f.store.promptTraces(id, f.scope).map(row => row.at), expected.map(entry => entry.at))
})

test('준비 기록이 처음부터 없는 경우와 기록 표를 읽지 못한 경우를 구분한다', async t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.write(part.rows)
  assert.deepEqual(f.store.promptTraceBoundary(id, f.scope), { count: 0, hasOtherScope: false, atLimit: false })
  assert.equal(f.store.promptTraceBoundary(uuid(born, 2), f.scope), null)
  assert.equal(f.store.promptTraceBoundary(id, ''), null)
  assert.deepEqual(f.store.promptTraces(id, f.scope), [])
  assert.deepEqual(f.read(), available(part.host))

  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(storagePaths(f.env).indexPath)
  try { db.exec('ALTER TABLE session_prompt_traces RENAME TO missing_traces') } finally { db.close() }
  assert.equal(f.store.promptTraceBoundary(id, f.scope), null)
  assert.deepEqual(f.store.promptTraces(id, f.scope), [])
  assert.deepEqual(f.read(), unavailable)
})

test('준비 건수가 조회 행과 다르거나 경계 재확인에 실패하면 직전 전달과 준비도 반환하지 않는다', t => {
  const f = fixture(t)
  const past = f.prompt(1), local = f.prompt(2)
  f.prepare(local)
  f.write([...past.closed, ...local.rows])
  assert.deepEqual(f.read(), available(local.matched, past.host))
  const rows = f.store.promptTraces.bind(f.store)
  const boundary = f.store.promptTraceBoundary.bind(f.store)
  f.store.promptTraces = () => []
  assert.deepEqual(f.read(), unavailable)
  f.store.promptTraces = rows
  f.store.promptTraceBoundary = () => ({ count: 0, hasOtherScope: false, atLimit: false })
  assert.deepEqual(f.read(), unavailable)
  let seen = false
  f.store.promptTraceBoundary = (...args) => {
    if (seen) return null
    seen = true
    return boundary(...args)
  }
  assert.deepEqual(f.read(), unavailable)
  assert.ok(seen)
  f.store.promptTraceBoundary = () => { throw new Error('fixture-private-boundary') }
  assert.deepEqual(f.read(), unavailable)
})

test('조회 도중 다른 프로필이 추가되거나 전체 한도에 닿으면 현재 범위의 건수가 같아도 중단한다', t => {
  for (const nearLimit of [false, true]) {
    const f = fixture(t)
    const other = otherTraceProfile(f)
    const local = f.prompt(1)
    f.prepare(local)
    f.write(local.rows)
    if (nearLimit) {
      for (let n = 2; n <= 30; n++) f.prepare(f.prompt(n))
      other.prepare(f.prompt(31))
    }
    assert.deepEqual(f.read().entries.at(-1), local.matched)
    const count = nearLimit ? 30 : 1
    const boundary = f.store.promptTraceBoundary.bind(f.store)
    const rows = f.store.promptTraces(id, f.scope)
    assert.deepEqual(boundary(id, f.scope), { count, hasOtherScope: nearLimit, atLimit: false })
    let committed = false
    f.store.promptTraceBoundary = (...args) => {
      const prior = boundary(...args)
      if (!committed) {
        other.prepare(f.prompt(32))
        committed = true
      }
      return prior
    }
    assert.deepEqual(f.read(), unavailable)
    assert.ok(committed)
    assert.deepEqual(boundary(id, f.scope), { count, hasOtherScope: true, atLimit: nearLimit })
    assert.deepEqual(f.store.promptTraces(id, f.scope), rows)
    assert.deepEqual(f.read().entries.at(-1), local.matched)
  }
})

test('시작 시각 없는 구버전 동의에서는 선별과 연결된 턴만 남고 재동의 뒤에는 새 턴만 보인다', async t => {
  const f = fixture(t)
  const old = f.prompt(1), paired = f.prompt(2), fresh = f.prompt(3)
  f.prepare(paired)
  f.write([...old.closed, ...paired.closed])
  assert.deepEqual(f.read(), available(paired.matched, old.host))
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(storagePaths(f.env).indexPath)
  try {
    assert.equal(db.prepare("DELETE FROM dev_wiki_meta WHERE key GLOB 'codex-prompt-since:*'").run().changes, 1)
  } finally { db.close() }
  assert.equal(f.store.codexPromptSince(id), 'legacy')
  assert.deepEqual(f.read(), available(paired.matched))
  f.opt(false, born + 2400)
  assert.equal(f.store.promptTraceBoundary(id, f.scope), null)
  assert.deepEqual(f.read({}, born + 2500), unavailable)
  f.opt(true, born + 2600)
  f.write([...old.closed, ...paired.closed, ...fresh.rows])
  assert.deepEqual(f.store.promptTraceBoundary(id, f.scope), { count: 0, hasOtherScope: false, atLimit: false })
  assert.deepEqual(f.read(), available(fresh.host))
})

test('다른 프로필의 준비가 14일을 채우는 순간 그 뒤의 독립 전달까지 숨기지 않는다', t => {
  const f = fixture(t)
  const other = otherTraceProfile(f)
  const prior = f.prompt(1), recent = f.prompt(2, born + 14 * day)
  f.prepare(prior)
  f.write([...prior.closed, ...recent.rows])
  const expires = Date.parse(prior.prepared.at) + 14 * day
  assert.deepEqual(f.read(other.extra, expires - 1).entries, [])
  assert.deepEqual(f.store.promptTraceBoundary(id, other.scope), { count: 0, hasOtherScope: true, atLimit: false })
  assert.deepEqual(f.read(other.extra, expires), available(recent.host))
  for (const scope of [f.scope, other.scope]) {
    assert.deepEqual(f.store.promptTraceBoundary(id, scope), { count: 0, hasOtherScope: false, atLimit: false })
    assert.deepEqual(f.store.promptTraces(id, scope), [])
  }
})

test('추적 전용 조회는 없는 색인을 만들거나 손상된 색인을 복구하지 않는다', async () => {
  const { openPromptTraceStore } = await import('../src/store.mjs')
  const env = isolatedEnv(tempDir('trace-index'))
  const { rootDir, indexPath } = storagePaths(env)
  const open = () => openPromptTraceStore({ env })
  assert.throws(open, { code: 'WIKI_OPEN_FAILED' })
  assert.equal(fs.existsSync(rootDir), false)
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 })
  assert.throws(open, { code: 'WIKI_OPEN_FAILED' })
  assert.deepEqual(fs.readdirSync(rootDir), [])
  const broken = Buffer.from('fixture-invalid-sqlite-index')
  fs.writeFileSync(indexPath, broken, { mode: 0o600 })
  assert.throws(open, { code: 'WIKI_OPEN_FAILED' })
  assert.deepEqual(fs.readdirSync(rootDir), [path.basename(indexPath)])
  assert.deepEqual(fs.readFileSync(indexPath), broken)
})

async function traceForValidation(t, { liveWriter }) {
  const { openPromptTraceStore } = await import('../src/store.mjs')
  const f = fixture(t, Date.now() - 60_000)
  const part = f.prompt(1)
  f.prepare(part)
  f.write(part.rows)
  const { indexPath } = storagePaths(f.env)
  if (!liveWriter) f.store.close()
  const wal = fs.statSync(indexPath + '-wal', { throwIfNoEntry: false })
  assert.equal((wal?.size ?? 0) > 0, liveWriter)
  const open = () => {
    const reader = openPromptTraceStore({ env: f.env })
    t.after(() => reader.close())
    reader.rootKey = rootKeyOf(f.root)
    return reader
  }
  const reader = open()
  for (const name of ['putSeedPages', 'recordCorrection', 'applyCorrections', 'putSourceStates',
    'setCodexPromptOptIn', 'beginPrompt', 'recordPromptTrace']) assert.equal(name in reader, false, name)
  let validate
  const trace = currentPromptTrace({ env: f.env, root: f.root, store: reader, onValidate: fn => { validate = fn } })
  assert.equal(trace.status, 'available')
  assert.deepEqual(trace.entries, [part.matched])
  assert.equal(validate(), true)
  assert.equal(validate(open()), true)
  return { f, part, indexPath, reader, open, validate }
}

test('열린 색인의 WAL에서 준비 기록을 읽고 저장 전 동의 철회를 감지한다', async t => {
  const { f, part, open, validate } = await traceForValidation(t, { liveWriter: true })
  f.opt(false, part.start + 100)
  const fresh = open()
  assert.equal(fresh.codexPromptOptIn(f.env.CODEX_THREAD_ID), false)
  assert.equal(validate(fresh), false)
})

test('닫힌 색인을 읽은 뒤 같은 경로에 동의 시각과 건수가 같은 다른 기록이 놓이면 저장을 막는다', async t => {
  const { DatabaseSync } = await import('node:sqlite')
  const { f, indexPath, reader, open, validate } = await traceForValidation(t, { liveWriter: false })
  const session = f.env.CODEX_THREAD_ID
  const since = reader.codexPromptSince(session)
  const boundary = reader.promptTraceBoundary(session, f.scope)
  const next = indexPath + '.replacement'
  fs.copyFileSync(indexPath, next)
  const db = new DatabaseSync(next)
  try {
    assert.equal(db.prepare('UPDATE session_prompt_traces SET selected = selected + 1').run().changes, 1)
  } finally { db.close() }
  fs.renameSync(next, indexPath)
  const fresh = open()
  assert.equal(fresh.codexPromptSince(session), since)
  assert.deepEqual(fresh.promptTraceBoundary(session, f.scope), boundary)
  assert.equal(fresh.promptTraces(session, f.scope)[0].selected, stages.selected + 1)
  assert.equal(validate(fresh), false)
})


function conditionFixture(t, started = born) {
  const f = fixture(t, started)
  const part = f.prompt(1)
  const first = '내일 오전 10시까지 남은 23% 다 써서 문서 정리해.'
  part.rows[4].payload.content[0].text = part.rows[5].payload.item.content[0].text = first
  const later = steer(f, 2, '이제 Codex는 Standard로 돌려줘')
  const padding = part.response(16, 'function_call_output', { output: '가'.repeat(200 * KiB) })
  const rows = [...part.rows, padding]
  later.prepare(Buffer.byteLength(jsonl([f.meta, ...rows])))
  rows.push(...later.rows)
  f.write(rows)
  const now = started + 1_000_000
  f.read({}, now)
  const recover = (extra = {}) => recoverCurrentConditions({ ...f, now, ...extra })
  return { ...f, rows, now, part, first, later, recover }
}

test('현재 차례의 첫 마감과 도중 속도만 대조하고 새 질문이나 준비를 만들지 않는다', t => {
  const f = conditionFixture(t)
  const before = f.store.promptTraces(id,f.scope)
  const { proof, ...status } = f.recover()
  assert.match(proof, /^[a-f0-9]{64}$/)
  assert.deepEqual(status, {
    status:'candidate',
    deadline:{ at:f.part.receipt.submittedAt, until:'2026-12-03T01:00:00.000Z', remaining:23 },
    tier:{ at:f.later.matched.submittedAt, mode:'standard' },
  })
  assert.equal(f.store.resourceRules(id,'common'),null)
  assert.equal(f.store.deadlineRules(id,'common').current,null)
  assert.deepEqual(f.recover({ proof:'b'.repeat(64) }), {status:'unavailable'})
  // A post-upgrade submission has already fenced this conversation.
  assert.deepEqual(f.recover({proof}), {status:'unchanged'})
  assert.deepEqual(f.store.promptTraces(id,f.scope),before)
})

test('중복·누락·닫힌 차례·새 제출·원문 위조·다른 대화에서는 조건을 복구하지 않는다', t => {
  const f = conditionFixture(t)
  const { proof } = f.recover()
  assert.ok(proof)
  const denied = {status:'unavailable'}
  const more = steer(f,3,'마감은 철회해')
  const repeat = steer(f,4)
  repeat.rows[1].payload.item.client_id = f.later.rows[1].payload.item.client_id
  for (const rows of [
    f.rows.slice(1), f.rows.filter((_,i) => i !== 3), f.rows.filter((_,i) => i !== 5),
    f.rows.slice(0,-2), [...f.rows, ...more.rows], [...f.rows, ...repeat.rows],
    [...f.rows, f.part.event(2200,'task_complete',{})],
    [...f.rows, f.part.event(2200,'turn_aborted',{})],
    [...f.rows, f.prompt(5).rows[0]],
    [...f.rows, record(f.now-1,'turn_context',{turn_id:f.part.turn_id,cwd:f.home})],
  ]) {
    f.write(rows)
    assert.deepEqual(f.recover(),denied)
    assert.deepEqual(f.recover({proof}),denied)
  }
  const swapped = structuredClone(f.rows)
  swapped.at(-3).payload.content[0].text = swapped.at(-2).payload.item.content[0].text = question
  f.write(swapped)
  assert.deepEqual(f.recover(),denied)
  f.write(f.rows,'{"type":')
  assert.deepEqual(f.recover(),denied)
  f.write(f.rows)
  assert.deepEqual(f.recover({env:{...f.env,CODEX_SESSION_ID:uuid(born,3)}}),denied)
  assert.deepEqual(f.recover({env:{...f.env,EGDESK_DEV_WIKI_READONLY:'on'}}),denied)
  f.opt(false,f.now)
  assert.deepEqual(f.recover({proof}),denied)
})

test('decision-session recover는 검토한 조건만 원래 시각으로 한 번 복구하고, 질문과 비용은 그대로 둔다', async t => {
  const { DatabaseSync } = await import('node:sqlite')
  const f = conditionFixture(t, Date.now()-1_100_000)
  fs.mkdirSync(path.join(f.root, '.git'))
  for (const marker of REPO_MARKERS) {
    const file = path.join(f.root,marker)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,'')
  }
  const session = f.env.CODEX_THREAD_ID
  const before = f.store.promptTraces(session,f.scope)
  f.store.close()
  const db = new DatabaseSync(storagePaths(f.env).indexPath)
  // An upgrade from the previous store has no fence for the active task.
  db.exec('DELETE FROM session_condition_fences')
  db.close()
  const call = (args,extra) => spawnSync(WRAPPER,['decision-session','recover',...args],{
    cwd:f.root,env:{...f.env,TMPDIR:f.home,PATH:'/usr/bin:/bin',...extra},encoding:'utf8',timeout:15000,
  })
  function run(...args) {
    const r = call(args)
    assert.equal(r.status,0,r.stderr)
    for (const token of [session,f.home,f.root,f.first,f.scope,question,title,context,'fixture-private-']) {
      assert.ok(!r.stdout.includes(token))
    }
    return JSON.parse(r.stdout)
  }
  const candidate = run()
  assert.equal(candidate.status,'candidate')
  // 읽기 전용에서는 같은 후보를 보여 주지만 확인값이 맞아도 저장하지 않는다.
  const readonly = {EGDESK_DEV_WIKI_READONLY:'on'}
  const saved = () => fs.readdirSync(storagePaths(f.env).rootDir).sort().map(name =>
    [name,fs.readFileSync(path.join(storagePaths(f.env).rootDir,name)).toString('base64')])
  const bytes = saved()
  const preview = call([],readonly)
  assert.equal(preview.status,0,preview.stderr)
  assert.deepEqual(JSON.parse(preview.stdout),candidate)
  const blocked = call(['--apply',candidate.proof],readonly)
  assert.deepEqual([blocked.status,blocked.stdout],[1,''])
  assert.match(blocked.stderr,/읽기 전용/)
  assert.deepEqual(saved(),bytes)
  assert.deepEqual(run('--apply','a'.repeat(64)),{status:'unavailable'})
  assert.deepEqual(run('--apply',candidate.proof),{status:'restored',deadline:true,tier:true})
  assert.deepEqual(run('--apply',candidate.proof),{status:'unchanged'})
  const store = openDevWikiStore({env:f.env})
  try {
    store.rootKey = rootKeyOf(f.root)
    assert.deepEqual(store.promptTraces(session,f.scope),before)
    assert.deepEqual(store.deadlineRules(session,'common').current,{...candidate.deadline,serial:1})
    assert.deepEqual(store.resourceRules(session,'common'),{
      serialHeavy:null,entitlement:null,codexTier:{mode:'standard',serial:1},
    })
  } finally { store.close() }
})

// Only the four host events enter this check. No transcript or wiki store.
const { checkConditionInput } = await import('../../../apps/firefox-ui-demo/scripts/egdesk-ontology-hook-receipt.mjs')

function conditionInput(first, text = question, client = uuid(born + 2007, 102)) {
  const cwd = '/fixture/checkout'
  const header = record(born, 'session_meta', { id, session_id: id, timestamp: iso(born), cwd, cli_version: '0.180.0',
    source: 'vscode', thread_source: 'user' })
  const initial = turn(cwd, id, 1, born + 1000)
  const [user, completion] = (first ? initial : turn(cwd, id, 2, born + 2000)).rows.slice(4, 6)
  completion.payload.turn_id = initial.turn_id
  if (!first) completion.payload.item.client_id = client
  user.payload.content[0].text = completion.payload.item.content[0].text = text
  return { header, start: initial.rows[0], user, completion, first, sessionId: id, cwd, now: Date.parse(completion.timestamp) }
}

test('condition source 초기 입력과 추가 입력은 각자의 ID 형식을 지키고 완료 시각만 돌려준다', () => {
  for (const first of [true, false]) {
    const input = conditionInput(first)
    assert.deepEqual(checkConditionInput(input), { kind: 'direct', at: input.completion.timestamp })
    assert.equal(checkConditionInput({ ...input, first: !first }), null)
    for (const text of ['“' + question + '”', '위임: ' + question, '[Historical user; user_message; thread=fixture; previous]\n' + question,
      'Context handoff (full_thread_summary):\nProvider context handoff. Thread: fixture', batchNotice]) {
      assert.equal(checkConditionInput(conditionInput(first, text)), null)
    }
  }
  const initial = conditionInput(true)
  initial.completion.payload.item.client_id = null
  assert.equal(checkConditionInput(initial), null)
  const later = conditionInput(false)
  for (const client of [later.user.payload.id.slice(4), later.completion.payload.item.id, 'invalid', null]) {
    later.completion.payload.item.client_id = client
    assert.equal(checkConditionInput(later), null)
  }
})

test('condition source 대화·턴·폴더·직접 출처·원문·시각 중 하나라도 다르면 입력을 인정하지 않는다', () => {
  const other = uuid(born, 12)
  const variants = [
    ['세션', input => { input.sessionId = other }],
    ['헤더', ({ header }) => { header.payload.session_id = other }],
    ['폴더', ({ header }) => { header.payload.cwd += '/other' }],
    ['호스트', ({ header }) => { header.payload.source = 'cli' }],
    ['작업자', ({ header }) => { header.payload.thread_source = 'worker' }],
    ['발신 대화', ({ completion }) => { completion.payload.thread_id = other }],
    ['턴', ({ completion }) => { completion.payload.turn_id = other }],
    ['루트 턴', ({ start }) => { start.payload.root_turn_id = other }],
    ['상위 턴', ({ start }) => { start.payload.turn_attribution.parent_turn_id = other }],
    ['시작 원인', ({ start }) => { start.payload.turn_attribution.turn_trigger = 'scheduled' }],
    ['별칭 충돌', ({ user }) => { user.payload.turnId = other }],
    ['작성자', ({ user }) => { user.payload.role = 'assistant' }],
    ['인용', ({ user }) => { user.payload.assistant_citations = [] }],
    ['자동 입력', ({ user }) => { user.payload.content[0].isScheduled = true }],
    ['위임', ({ completion }) => { completion.payload.item.delegated = true }],
    ['완료 종류', ({ completion }) => { completion.payload.item.type = 'AgentMessage' }],
    ['클라이언트 ID 별칭', ({ completion }) => { completion.payload.item.clientId = other }],
    ['ID 충돌', ({ user, completion }) => { completion.payload.item.id = user.payload.id.slice(4) }],
    ['메시지 ID', ({ user }) => { user.payload.id = 'msg_bad' }],
    ['본문 차이', ({ completion }) => { completion.payload.item.content[0].text += ' ' }],
    ['여러 부분', ({ user }) => { user.payload.content.push({ type: 'input_text', text: question }) }],
    ['요소 누락', ({ completion }) => { delete completion.payload.item.content[0].text_elements }],
    ['요소 혼합', ({ completion }) => { completion.payload.item.content[0].text_elements.push({}) }],
    ['미래', input => { input.now-- }],
    ['시각 역전', input => { input.user.timestamp = iso(++input.now) }],
    ['완료 전 기록', ({ completion }) => { completion.payload.completed_at_ms++ }],
    ['비표준 시각', ({ completion }) => { completion.timestamp = completion.timestamp.replace('Z', '+00:00') }],
  ]
  for (const first of [true, false]) for (const [label, change] of variants) {
    const input = conditionInput(first)
    change(input)
    assert.equal(checkConditionInput(input), null, (first ? '초기 ' : '추가 ') + label)
  }
})

test('condition source 중계와 단일·일괄 완료 알림은 정확한 본문과 발신 ID가 함께 있을 때만 구분한다', () => {
  const sender = uuid(born, 11)
  const thread = 'thread:delegated-task:command%3Amcp%3A' + sender + '%3Adelegate-task%3Afixture'
  const line = '[T3 Code: the agent in T3 thread "' + thread + '" sent this message, not the user.]'
  const relay = line + '\n\n' + question
  const message = 'message:mcp:' + sender + ':thread-send:fixture-update'
  const notice = 'message:thread:mcp%3A' + sender + ':ordinal:2:' + uuid(born, 12)
  const single = 'Delegated task finished. Read the result with task_status {"taskId":"node:delegated-task:single"}'
  for (const [text, client] of [[relay, message], [single, notice], [batchNotice, notice]]) {
    const input = conditionInput(false, text, client)
    assert.deepEqual(checkConditionInput(input), { kind: 'relay', at: input.completion.timestamp })
    assert.equal(checkConditionInput(conditionInput(false, text)), null)
    assert.equal(checkConditionInput(conditionInput(false, text, client === message ? notice : message)), null)
    input.completion.payload.item.content[0].text += ' '
    assert.equal(checkConditionInput(input), null)
  }
  for (const [text, client] of [
    [question, message], [line, message], [line + '\n' + question, message], [line + '\n\n   ', message],
    [relay.replace('thread:delegated-task:', 'thread:other:'), message], [relay, message.replace(sender, 'bad')],
    [single + '\n' + question, notice], [batchNotice, notice + 'extra'], [batchNotice.replace('second', 'first'), notice],
  ]) assert.equal(checkConditionInput(conditionInput(false, text, client)), null)
})

const { measureFollowingEvents } = await import('../../../apps/firefox-ui-demo/scripts/egdesk-ontology-hook-receipt.mjs')

function followingFixture() {
  const { header, cwd, sessionId } = conditionInput(true)
  const { start, turn_id, rows, event, response } = turn(cwd, sessionId, 1, born + 1000)
  const [user, done, wiki, clock, , agent, reply, call, command, output] = rows.slice(4)
  done.payload.item.client_id = uuid(start + 7, 101)
  wiki.payload.id = 'msg_' + uuid(start + 8, 1)
  clock.payload.id = 'msg_' + uuid(start + 9, 1)
  const prefix = [header, user, done, wiki]
  const scope = 'a'.repeat(64)
  const digest = (kind, value) => promptDigest(scope, sessionId, kind, value)
  const row = { serial: 1, cursor: Buffer.byteLength(jsonl([header])), at: iso(start + 4), preparedAt: iso(start + 5),
    turnHash: digest('turn', turn_id), promptHash: digest('prompt', question), textHash: digest('context', context), ...stages }
  const peer = { ...row, serial: 2, cursor: Buffer.byteLength(jsonl([header, ...rows.slice(4)])),
    at: iso(start + 704), preparedAt: iso(start + 705), promptHash: digest('prompt', question + ' 2') }
  const options = { cwd, sessionId, scope, rows: [peer, row], serial: row.serial, now: born + 60_000 }
  const measure = (...events) => measureFollowingEvents([...prefix, ...events].map(e => JSON.stringify(e)), options)
  const nested = (type, fields) => event(14, 'item_completed', {
    started_at_ms: start + 13, completed_at_ms: start + 14, item: { type, id: uuid(start + 14, 4), ...fields },
  })
  return { measure, prefix, options, event, response, clock, agent, reply, call, command, output, nested }
}

test('후속 사건 안내 뒤 같은 본문의 응답과 첫 외부 요청·반환 시각만 남긴다', () => {
  const { measure, clock, event, agent, reply, call, command, output, nested } = followingFixture()
  const before = [clock, event(10, 'token_count', {})]
  const speech = [...before, agent, reply]
  const expected = { replyAt: reply.timestamp, requestedAt: call.timestamp, requestKind: 'other' }
  const mcp = nested('McpToolCall', { server: 'local', tool: 'read', status: 'completed', result: { content: [{ type: 'text', text: title }] } })
  assert.equal(measure(), null)
  assert.equal(measure(...before, agent), null)
  // The assistant repeats a wiki title. Even then this API reports only sequence.
  assert.deepEqual(measure(...speech), { replyAt: reply.timestamp })
  for (const inner of [mcp, command]) {
    assert.deepEqual(measure(...speech, call, inner), expected)
    assert.deepEqual(measure(...speech, call, inner, output), { ...expected, returnedAt: output.timestamp })
  }
  assert.deepEqual(measure(...speech, call, output, event(16, 'user_message', { message: question })),
    { ...expected, returnedAt: output.timestamp })
})

test('후속 사건 내부 명령의 파일 URL은 작업 폴더와 앱 저장소 루트에서만 외부 요청과 반환을 잇는다', () => {
  const { measure, options, call, output, nested } = followingFixture()
  const here = pathToFileURL(options.cwd).href
  const checkout = pathToFileURL(path.resolve(import.meta.dirname, '../../..')).href
  const request = { requestedAt: call.timestamp, requestKind: 'other' }
  const command = cwd => nested('CommandExecution', { source: 'unified_exec_startup', cwd })
  for (const cwd of [here, checkout]) {
    const inner = command(cwd)
    assert.deepEqual(measure(call, inner), request)
    assert.deepEqual(measure(call, inner, output), { ...request, returnedAt: output.timestamp })
  }
  for (const [label, change] of [
    ['작업 폴더 하위', p => { p.item.cwd = here + '/sub' }],
    ['저장소 하위', p => { p.item.cwd = checkout + '/apps' }],
    ['다른 루트', p => { p.item.cwd = pathToFileURL(options.cwd + '-other').href }],
    ['비정규 경로', p => { p.item.cwd = here + '/sub/..' }],
    ['외부 URL', p => { p.item.cwd = 'https://example.invalid/checkout' }],
    ['명령 출처 누락', p => { delete p.item.source }],
    ['다른 대화', p => { p.thread_id = uuid(born, 71) }],
    ['다른 턴', p => { p.turn_id = uuid(born, 72) }],
    ['외부 요청 ID 재사용', p => { p.item.id = call.payload.call_id }],
    ['요청 전 시작', p => { p.started_at_ms = Date.parse(call.timestamp) - 1 }],
    ['기록 뒤 완료', p => { p.completed_at_ms++ }],
  ]) {
    const inner = command(here)
    change(inner.payload)
    assert.equal(measure(call, inner, output), null, label)
  }
  const mcp = nested('McpToolCall', { server: 'local', tool: 'read', status: 'completed', cwd: here })
  assert.equal(measure(call, mcp, output), null)
  mcp.payload.item.source = 'unified_exec_startup'
  assert.equal(measure(call, mcp, output), null)
})

test('후속 사건 시간 안내 뒤의 진행 신호는 발화로 세지 않고 검증된 외부 요청과 반환만 남긴다', () => {
  const { measure, clock, event, call, output, prefix } = followingFixture()
  const start = Date.parse(clock.timestamp)
  const progress = event(10, 'item_completed', {
    started_at_ms: start, completed_at_ms: start + 1,
    item: { type: 'Reasoning', id: 'rs_fixture1', summary_text: [], raw_content: [] },
  })
  const request = { requestedAt: call.timestamp, requestKind: 'other' }
  assert.equal(measure(clock, progress), null)
  assert.deepEqual(measure(clock, progress, call), request)
  assert.deepEqual(measure(clock, progress, call, output), { ...request, returnedAt: output.timestamp })
  assert.equal(measure(clock, progress, progress, call, output), null)
  for (const [label, change] of [
    ['다른 대화', p => { p.thread_id = uuid(born, 73) }],
    ['다른 턴', p => { p.turn_id = uuid(born, 74) }],
    ['대화 누락', p => { delete p.thread_id }],
    ['완료 아님', p => { p.type = 'item_started' }],
    ['식별자 누락', p => { delete p.item.id }],
    ['수신 전 시작', p => { p.started_at_ms = Date.parse(prefix[3].timestamp) - 1 }],
    ['기록 뒤 완료', p => { p.completed_at_ms++ }],
  ]) {
    const invalid = structuredClone(progress)
    change(invalid.payload)
    assert.equal(measure(clock, invalid, call, output), null, label)
  }
})

test('후속 사건 함수 요청 뒤의 응답을 구분하고 내부 작업자 활동은 외부 반환으로 세지 않는다', () => {
  const { measure, response, agent, reply, nested } = followingFixture()
  const call_id = 'call_fixture_agent'
  const call = response(10, 'function_call', { name: 'spawn_agent', call_id, arguments: '{}' })
  const activity = nested('SubAgentActivity', { status: 'completed' })
  const output = response(15, 'function_call_output', { call_id, output: 'fixture-private-output' })
  const request = { requestedAt: call.timestamp, requestKind: 'delegation' }
  assert.deepEqual(measure(call, activity), request)
  assert.deepEqual(measure(call, activity, output), { ...request, returnedAt: output.timestamp })
  assert.deepEqual(measure(call, agent, reply, activity, output),
    { ...request, replyAt: reply.timestamp, returnedAt: output.timestamp })
})

test('후속 사건 앞의 네 줄과 준비 기록을 다시 대조하고 일치하지 않으면 뒤의 사건도 버린다', () => {
  const { measure, prefix, options, agent, reply, call, output } = followingFixture()
  const following = () => measure(agent, reply, call, output)
  for (const [i, change] of [
    [0, meta => { meta.cwd += '/other' }],
    [1, user => { user.content[0].text += ' ' }],
    [2, done => { done.item.client_id = done.item.id }],
    [3, wiki => { wiki.content[0].text += ' ' }],
  ]) {
    const saved = structuredClone(prefix[i])
    change(prefix[i].payload)
    assert.equal(following(), null)
    prefix[i] = saved
  }
  options.serial = 2
  assert.equal(following(), null)
  options.serial = 1
  options.rows.shift()
  assert.equal(following(), null)
})

test('후속 사건 수신 전에 시작했거나 소유자·시각·ID·단일 본문·단계가 다른 응답은 인정하지 않는다', () => {
  const { measure, agent, reply, prefix, options } = followingFixture()
  assert.equal(measure(reply), null)
  for (const [label, change] of [
    ['수신 전 시작', a => { a.payload.started_at_ms = Date.parse(prefix[3].timestamp) - 1 }],
    ['다른 대화', a => { a.payload.thread_id = uuid(born, 77) }],
    ['다른 턴', a => { a.payload.turn_id = uuid(born, 78) }],
    ['다른 폴더', (a, r) => { r.payload.cwd = options.cwd + '/other' }],
    ['예약', a => { a.payload.item.isScheduled = true }],
    ['작성자', (a, r) => { r.payload.role = 'user' }],
    ['ID 불일치', (a, r) => { r.payload.id = uuid(born, 79) }],
    ['입력 ID 재사용', (a, r) => { r.payload.id = a.payload.item.id = prefix[2].payload.item.id }],
    ['단계 불일치', (a, r) => { r.payload.phase = 'final_answer' }],
    ['원문 불일치', (a, r) => { r.payload.content[0].text += ' ' }],
    ['본문 혼합', a => { a.payload.item.content.push({ type: 'Text', text: question }) }],
    ['시각 역전', (a, r) => { r.timestamp = iso(Date.parse(a.timestamp) - 1) }],
    ['미래', (a, r) => { r.timestamp = iso(options.now + 1) }],
  ]) {
    const pair = structuredClone([agent, reply])
    change(...pair)
    assert.equal(measure(...pair), null, label)
  }
})

test('후속 사건 다음 입력과 압축 경계를 넘어 요청이나 출력을 가져오지 않는다', () => {
  const { measure, event, response, agent, reply, call, output } = followingFixture()
  const next = response(12, 'message', { role: 'user', id: 'msg_' + uuid(born, 81),
    content: [{ type: 'input_text', text: '다음 지시' }] })
  for (const stop of [next, event(12, 'context_compacted', {}), event(12, 'user_message', { message: question })]) {
    assert.equal(measure(stop, call, output), null)
    assert.deepEqual(measure(agent, reply, stop, call, output), { replyAt: reply.timestamp })
  }
  assert.deepEqual(measure(call, event(14, 'user_message', { message: question }), output),
    { requestedAt: call.timestamp, requestKind: 'other' })
  const previous = response(9, 'function_call_output', { call_id: 'prior', output: 'fixture-private-previous' })
  assert.equal(measure(previous, call, output), null)
})

test('후속 사건 호출 ID 충돌과 다른 종류의 반환, 다른 턴의 내부 결과를 거절한다', () => {
  const { measure, call, command, output, response } = followingFixture()
  const wrongType = response(14, 'function_call_output', { call_id: call.payload.call_id, output: '다른 종류' })
  assert.equal(measure(call, wrongType, output), null)
  assert.equal(measure(call, call, output), null)
  const other = response(14, 'custom_tool_call_output', { call_id: 'prior', output: '다른 요청의 결과' })
  assert.equal(measure(call, other, output)?.returnedAt, undefined)
  command.payload.turn_id = uuid(born, 80)
  assert.equal(measure(call, command, output)?.returnedAt, undefined)
})

test('후속 사건 수신 뒤 96줄까지 확인하고 손상된 줄을 건너뛰지 않는다', () => {
  const { measure, event, agent, reply, prefix, options } = followingFixture()
  const count = event(10, 'token_count', {})
  const leading = Array(94).fill(count)
  assert.deepEqual(measure(...leading, agent, reply), { replyAt: reply.timestamp })
  assert.equal(measure(...leading, count, agent, reply), null)
  const lines = [...prefix, agent, reply].map(row => JSON.stringify(row))
  lines.splice(4, 0, '{broken')
  assert.equal(measureFollowingEvents(lines, options), null)
})

test('후속 사건 호스트 followup_task와 ID가 같은 작업자 활동과 함수 반환을 구분한다', () => {
  const { measure, options, response, nested } = followingFixture()
  const call_id = 'call_fixture_followup'
  const call = response(12, 'function_call', { namespace: 'collaboration', name: 'followup_task', call_id,
    arguments: JSON.stringify({ target: '/root/abc', message: question }) })
  const activity = nested('SubAgentActivity', { id: call_id, agent_thread_id: uuid(born, 45), agent_path: '/root/abc',
    kind: 'interacted', model: 'fixture-model', reasoning_effort: 'xhigh' })
  const usage = record(Date.parse(activity.timestamp) + 1, 'token_usage_record', {})
  const output = response(16, 'function_call_output', { call_id, output: 'fixture-private-output' })
  const request = { requestedAt: call.timestamp, requestKind: 'delegation' }
  assert.deepEqual(measure(call, activity, usage), request)
  assert.deepEqual(measure(call, activity, usage, output), { ...request, returnedAt: output.timestamp })

  const inherited = structuredClone(activity)
  inherited.payload.item.model = inherited.payload.item.reasoning_effort = null
  assert.deepEqual(measure(call, inherited, usage, output), { ...request, returnedAt: output.timestamp })
  for (const [label, change] of [
    ['설정 일부 누락', (c, p) => { p.item.model = null }],
    ['모델 구분 없음', (c, p) => { delete p.item.model }],
    ['다른 도구', c => { c.name = 'spawn_agent' }],
    ['다른 이름 공간', c => { c.namespace = 'other' }],
    ['호출 ID', (c, p) => { p.item.id = 'call_fixture_other' }],
    ['활동 종류', (c, p) => { p.item.kind = 'spawned' }],
    ['본인 대화', (c, p) => { p.item.agent_thread_id = options.sessionId }],
    ['작업자 ID', (c, p) => { p.item.agent_thread_id = 'invalid' }],
    ['다른 대화', (c, p) => { p.thread_id = uuid(born, 46) }],
    ['다른 턴', (c, p) => { p.turn_id = uuid(born, 47) }],
    ['요청 전 시작', (c, p) => { p.started_at_ms = Date.parse(call.timestamp) - 1 }],
    ['완료 시각 없음', (c, p) => { delete p.completed_at_ms }],
  ]) {
    const [changed, host] = structuredClone([call, activity])
    change(changed.payload, host.payload)
    const result = measure(changed, host, usage, output)
    if (result !== null) assert.deepEqual(result, request, label)
  }
})

function commandExitPair({ response }, key = '12345') {
  const notice = response(10, 'message', { role: 'developer', id: 'msg_' + uuid(born + 1010, 51),
    content: [{ type: 'input_text', text: '<command_sessions>exited; poll to collect ' + key + '</command_sessions>' }] })
  const world = record(Date.parse(notice.timestamp), 'world_state', {
    full: false, state: { command_sessions: { sessions: { [key]: { status: 'Exited' } } } },
  })
  return [notice, world]
}

test('후속 사건 호스트 시간 안내 바로 뒤의 명령 종료 안내와 상태 한 쌍만 통과시킨다', () => {
  const f = followingFixture()
  const { measure, clock, agent, reply, call, output, event } = f
  const after = (...before) => measure(...before, agent, reply, call, output)
  for (const key of ['7', '12345', '123456789']) {
    const pair = commandExitPair(f, key)
    assert.equal(measure(clock, ...pair), null)
    assert.deepEqual(after(clock, ...pair), {
      replyAt: reply.timestamp, requestedAt: call.timestamp, requestKind: 'other', returnedAt: output.timestamp,
    })
  }
  const [notice, world] = commandExitPair(f)
  const gap = event(10, 'token_count', {})
  const second = commandExitPair(f, '12346')
  second[0].payload.id = 'msg_' + uuid(born + 1010, 52)
  for (const before of [
    [notice, world], [clock, notice], [clock, world], [clock, world, notice],
    [clock, gap, notice, world], [clock, notice, gap, world], [clock, notice, world, ...second],
    [clock, ...commandExitPair(f, '1234567890')], [clock, ...commandExitPair(f, '12a45')],
  ]) assert.equal(after(...before), null)
})

test('후속 사건 호스트 명령 종료 쌍의 출처·시각·세션이 다르거나 내용이 더 있으면 뒤를 잇지 않는다', () => {
  const f = followingFixture()
  const { measure, clock, agent, reply, prefix, options } = f
  for (const [label, change] of [
    ['일반 안내', n => { n.payload.content[0].text = '명령 세션 12345가 종료됐어요.' }],
    ['추가 안내', n => { n.payload.content[0].text += '\n' + question }],
    ['여러 본문', n => { n.payload.content.push({ type: 'input_text', text: question }) }],
    ['중복 메시지', n => { n.payload.id = clock.payload.id }],
    ['다른 대화', n => { n.payload.thread_id = uuid(born, 52) }],
    ['다른 턴', n => { n.payload.turn_id = uuid(born, 53) }],
    ['예약', n => { n.payload.content[0].scheduled = true }],
    ['시간 역전', (n, w) => { w.timestamp = clock.timestamp }],
    ['명령 번호', (n, w) => { w.payload.state.command_sessions.sessions = { '12346': { status: 'Exited' } } }],
    ['다른 상태', (n, w) => { w.payload.state.command_sessions.sessions['12345'].status = 'Running' }],
    ['두 세션', (n, w) => { w.payload.state.command_sessions.sessions['12346'] = { status: 'Exited' } }],
    ['전체 상태', (n, w) => { w.payload.full = true }],
    ['부가 내용', (n, w) => { w.payload.state.command_sessions.sessions['12345'].output = title }],
  ]) {
    const [notice, world] = commandExitPair(f)
    change(notice, world)
    assert.equal(measure(clock, notice, world, agent, reply), null, label)
  }
  // Construct duplicate members in the raw line. JSON.stringify on an
  // object would already have discarded the first occurrence.
  const [notice, world] = commandExitPair(f)
  const lines = [...prefix, clock, notice, world, agent, reply].map(row => JSON.stringify(row))
  for (const member of ['"12345":{"status":"Exited"}', '"status":"Exited"', '"full":false']) {
    const duplicate = lines.slice()
    duplicate[6] = lines[6].replace(member, member + ',' + member)
    assert.notEqual(duplicate[6], lines[6])
    assert.equal(measureFollowingEvents(duplicate, options), null, member)
  }
})

async function savedPromptFixture(t) {
  const { runHook } = await import('../src/hooks.mjs')
  const { openPromptTraceStore } = await import('../src/store.mjs')
  const f = fixture(t)
  fs.mkdirSync(path.join(f.root, '.git'))
  for (const marker of REPO_MARKERS) {
    const file = path.join(f.root, marker)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '')
  }
  const first = f.prompt(1)
  let clock = first.start + 7
  t.mock.method(Date, 'now', () => clock)
  const rows = []
  f.write(rows)
  const submit = async (prompt, env = f.env) => {
    const n = rows.length / 3 + 1
    const part = steer(f, n, prompt)
    const [user, done, wiki] = part.rows
    // The first two submissions share a turn and a millisecond. Only the
    // receipt times differ, so the public fields can identify each result.
    if (n <= 2) {
      user.timestamp = done.timestamp = iso(clock)
      done.payload.started_at_ms = done.payload.completed_at_ms = clock
      wiki.timestamp = iso(clock + n - 1)
    } else clock = Date.parse(part.prepared.at)
    const cursor = fs.statSync(f.file).size
    const output = await runHook('UserPromptSubmit', JSON.stringify({
      hook_event_name: 'UserPromptSubmit', cwd: f.root, session_id: id, turn_id: first.turn_id,
      transcript_path: f.file, prompt,
    }), { env })
    assert.ok(output)
    const text = JSON.parse(output).hookSpecificOutput.additionalContext
    assert.ok(text.trim())
    wiki.payload.content[0].text = text
    rows.push(...part.rows)
    fs.appendFileSync(f.file, jsonl(part.rows))
    return { at: iso(clock), receivedAt: wiki.timestamp, cursor, wiki }
  }
  const deadline = await submit('그럼 내일 오전 9시까지 남은 42% 다 써서 온톨로지 완성해봐.')
  const speed = await submit('코덱스 standard 속도로 이제 돌려줘')
  const open = () => {
    clock = born + 60_000
    const store = openPromptTraceStore({ env: f.env })
    t.after(() => store.close())
    store.rootKey = rootKeyOf(f.root)
    return store
  }
  return { ...f, rows, submit, deadline, speed, open }
}

test('지시 저장 근거는 같은 턴과 제출 시각에도 일치한 개인 이력의 해당 요청에만 붙는다', async t => {
  const f = await savedPromptFixture(t)
  const { deadline, speed } = f
  const off = await f.submit('코덱스 fast로 바꿔', { ...f.env, EGDESK_DEV_WIKI_DECISION: 'off' })
  const unrelated = await f.submit('크레딧 쓰지 마')
  const both = await f.submit('작업자 최소 4명으로 해. 마감을 내일 오전 7시로 바꿔. 코덱스 standard로 바꿔')
  const withdrawn = await f.submit('작업 마감은 철회해')
  const store = f.open()
  const ordinary = store.promptTraces(id, f.scope)
  assert.deepEqual(ordinary.map(row => row.cursor).sort((a, b) => a - b),
    [deadline, speed, unrelated, both, withdrawn].map(item => item.cursor))
  assert.equal(new Set(ordinary.map(row => row.serial)).size, 5)
  assert.ok(ordinary.every(row => !Object.hasOwn(row, 'saved')))
  const plain = currentPromptTrace({ ...f, store })
  assert.equal(plain.entries.length, 5)
  assert.ok(plain.entries.every(entry => !Object.hasOwn(entry, 'saved')))
  const read = () => currentPromptTrace({ ...f, store, includeSequence: true }).entries
  const entries = read()
  assert.equal(entries.length, 5)
  assert.ok(entries.every(entry => entry.status === 'matched'))
  const find = item => entries.find(entry => entry.receivedAt === item.receivedAt)
  assert.equal(find(deadline).submittedAt, find(speed).submittedAt)
  assert.deepEqual(find(deadline).saved, { at: deadline.at, deadline: '2026-12-03T00:00:00.000Z' })
  assert.deepEqual(find(speed).saved, { at: speed.at, tier: 'standard' })
  assert.equal(find(off), undefined)
  assert.equal(Object.hasOwn(find(unrelated), 'saved'), false)
  assert.deepEqual(find(both).saved, { at: both.at, deadline: '2026-12-02T22:00:00.000Z', tier: 'standard' })
  assert.deepEqual(find(withdrawn).saved, { at: withdrawn.at, deadline: 'withdraw' })

  // Change only the final receipt. The save still exists in the local store.
  withdrawn.wiki.payload.content[0].text += ' 변경'
  f.write(f.rows)
  const changed = read()
  assert.equal(changed.length, 5)
  assert.equal(changed.filter(entry => entry.status === 'matched').length, 4)
  assert.equal(Object.hasOwn(changed.find(entry => entry.status === 'prepared'), 'saved'), false)
  assert.deepEqual(changed.find(entry => entry.receivedAt === both.receivedAt).saved, find(both).saved)
})

test('지시 저장 근거만 사라져도 사본 생성 직전 새로 연 색인에서 불일치를 감지한다', async t => {
  const { DatabaseSync } = await import('node:sqlite')
  const f = await savedPromptFixture(t)
  const store = f.open()
  let validate
  const trace = currentPromptTrace({ ...f, store, includeSequence: true, onValidate: fn => { validate = fn } })
  assert.equal(trace.entries.filter(entry => entry.status === 'matched' && entry.saved).length, 2)
  assert.equal(validate(f.open()), true)
  const before = store.promptTraces(id, f.scope)
  const { serial } = before.find(row => row.cursor === f.speed.cursor)
  const db = new DatabaseSync(storagePaths(f.env).indexPath)
  try {
    assert.equal(db.prepare('DELETE FROM session_prompt_conditions WHERE serial = ?').run(serial).changes, 1)
  } finally { db.close() }
  const fresh = f.open()
  assert.deepEqual(fresh.promptTraces(id, f.scope), before)
  assert.equal(validate(fresh), false)
  const { entries } = currentPromptTrace({ ...f, store: fresh, includeSequence: true })
  assert.equal(entries.filter(entry => entry.status === 'matched').length, 2)
  assert.equal(Object.hasOwn(entries.find(entry => entry.receivedAt === f.speed.receivedAt), 'saved'), false)
  assert.deepEqual(entries.find(entry => entry.receivedAt === f.deadline.receivedAt).saved,
    { at: f.deadline.at, deadline: '2026-12-03T00:00:00.000Z' })
})

function requestBoundarySequence(f, rows, suffix = '') {
  f.write(rows, suffix)
  return currentPromptTrace({
    env:f.env, root:f.root, store:f.store, now:born + 60_000, includeSequence:true,
  }).entries
}

test('request boundary · 새 입력 뒤에 돌아온 결과는 앞선 발화와 요청에 붙이지 않는다', t => {
  const f = fixture(t)
  const first = steer(f, 1), next = steer(f, 2)
  const [agent, reply, call, , output] = f.prompt(1).rows.slice(9)
  const prefix = [...first.rows, agent, reply, call]
  first.prepare(Buffer.byteLength(jsonl([f.meta])))
  next.prepare(Buffer.byteLength(jsonl([f.meta, ...prefix])))
  const late = { ...output, timestamp:iso(born + 2100) }
  const read = (...tail) => requestBoundarySequence(f, [...prefix, ...next.rows, ...tail])
  const following = { replyAt:reply.timestamp, requestedAt:call.timestamp, requestKind:'other' }
  assert.deepEqual(read(late), [next.matched, { ...first.matched, following }])
  assert.deepEqual(f.read(), available(next.matched, first.matched))

  // A second use of the same ID invalidates the sequence across the boundary.
  assert.deepEqual(read(late, { ...late, timestamp:iso(born + 2200) }), [next.matched, first.matched])
  assert.deepEqual(read({ ...call, timestamp:iso(born + 2000) }, late), [next.matched, first.matched])
  assert.deepEqual(read({ ...late, payload:{ ...late.payload, thread_id:uuid(born, 2) } }), [next.matched, first.matched])
  assert.deepEqual(read({ ...late, payload:{ ...late.payload, type:'function_call_output' } }), [next.matched, first.matched])
  assert.deepEqual(read(output), [next.matched, first.matched])
  // A different attachment of the same byte length leaves the next cursor intact.
  next.rows[2].payload.content[0].text = context.replace('시험용', '검증용')
  assert.deepEqual(read(late), [next.prepared, first.matched])
  next.rows[2].payload.content[0].text = context
  first.rows[2].payload.content[0].text = context.replace('시험용', '검증용')
  assert.deepEqual(read(late), [next.matched, first.prepared])
})

test('request boundary · 위임 완료 알림 뒤의 결과는 제외하고 발화 없이 보낸 요청만 남긴다', t => {
  const f = fixture(t)
  const first = steer(f, 1), notice = priorCompletion(f, 2, batchNotice), peer = steer(f, 3)
  const { response } = f.prompt(1)
  const call_id = 'call_fixture_agent'
  const call = response(13, 'function_call', { name:'spawn_agent', call_id, arguments:'{}' })
  const late = response(1100, 'function_call_output', { call_id, output:'fixture-private-output' })
  const rows = [...first.rows, call]
  first.prepare(Buffer.byteLength(jsonl([f.meta])))
  const turnId = first.rows[1].payload.turn_id
  notice.rows[1].payload.turn_id = turnId
  notice.prepare(Buffer.byteLength(jsonl([f.meta, ...rows])), { turnId })
  rows.push(...notice.rows, late)
  peer.prepare(Buffer.byteLength(jsonl([f.meta, ...rows])))
  assert.deepEqual(requestBoundarySequence(f, [...rows, ...peer.rows]), [
    peer.matched, { ...notice.prepared, origin:'t3Completion' },
    { ...first.matched, following:{ requestedAt:call.timestamp, requestKind:'delegation' } },
  ])
})

test('request boundary · 요청보다 앞선 같은 결과가 있으면 수신만 남긴다', t => {
  const f = fixture(t)
  const first = steer(f, 1), next = steer(f, 2)
  const [agent, reply, call, , output] = f.prompt(1).rows.slice(9)
  // The prior result is outside the receipt prefix, but inside the bounded read.
  const early = { ...output, timestamp:iso(born + 900) }
  const rows = [early, ...first.rows, agent, reply, call]
  first.prepare(Buffer.byteLength(jsonl([f.meta, early])))
  next.prepare(Buffer.byteLength(jsonl([f.meta, ...rows])))
  assert.deepEqual(requestBoundarySequence(f, [...rows, ...next.rows]), [next.matched, first.matched])
})

test('request boundary · 정상 반환 뒤 다른 call_id와 기존 callId가 섞이면 유일한 반환으로 인정하지 않는다', t => {
  const f = fixture(t)
  const first = steer(f, 1), next = steer(f, 2)
  const [call, , output] = f.prompt(1).rows.slice(11)
  const prefix = [...first.rows, call, output]
  first.prepare(Buffer.byteLength(jsonl([f.meta])))
  next.prepare(Buffer.byteLength(jsonl([f.meta, ...prefix])))
  const other = f.prompt(2).response(16, 'custom_tool_call_output', { call_id:'other_call', output:'다른 결과' })
  const read = () => requestBoundarySequence(f, [...prefix, ...next.rows, other])
  const following = { requestedAt:call.timestamp, requestKind:'other', returnedAt:output.timestamp }
  assert.deepEqual(read(), [next.matched, { ...first.matched, following }])
  other.payload.callId = call.payload.call_id
  const [latest, { following: disputed, ...receipt }] = read()
  assert.deepEqual([latest, receipt], [next.matched, first.matched])
  assert.equal(disputed?.returnedAt, undefined)
})

test('request boundary · 일반 요청의 중복 timestamp가 역행을 가리면 수신만 남기고 요청과 반환은 제외한다', t => {
  const f = fixture(t)
  const first = steer(f, 1), next = steer(f, 2)
  first.prepare(Buffer.byteLength(jsonl([f.meta])))
  next.prepare(Buffer.byteLength(jsonl([f.meta, ...first.rows])))
  const { response } = f.prompt(2)
  const call_id = 'call_fixture_read'
  const call = response(13, 'function_call', { name:'Read', call_id, arguments:'{}' })
  const output = response(15, 'function_call_output', { call_id, output:'읽기 결과' })
  const read = suffix => requestBoundarySequence(f, [...first.rows, ...next.rows], suffix)
  const earlier = { ...first.matched, following:{ nextSubmittedAt:next.matched.submittedAt } }
  const following = { requestedAt:call.timestamp, requestKind:'read', returnedAt:output.timestamp }
  const valid = jsonl([call, output])
  assert.deepEqual(read(valid), [{ ...next.matched, following }, earlier])
  const duplicate = valid.replace(/^\{/, '{"timestamp":"' + first.matched.receivedAt + '",')
  assert.deepEqual(read(duplicate), [next.matched, earlier])
})

function attachTraceImage(part, image_url = 'data:image/png;base64,QUJD') {
  part.rows[0].payload.content.push({ type:'input_image', image_url, detail:'original' })
  part.rows[1].payload.item.content.push({ type:'image', image_url })
}

test('이미지 첨부 · 두 행이 합쳐서 384KiB를 넘어도 이미 읽은 범위 안에서 수신과 다음 발화를 확인한다', t => {
  const f = fixture(t)
  const first = steer(f, 1), next = steer(f, 2)
  attachTraceImage(next, 'data:image/png;base64,' + 'QUJD'.repeat(56 * KiB))
  const pair = next.rows.slice(0, 2)
  assert.ok(pair.every(row => Buffer.byteLength(jsonl([row])) < 512 * KiB))
  assert.ok(Buffer.byteLength(jsonl(pair)) > 384 * KiB)
  first.prepare(Buffer.byteLength(jsonl([f.meta])))
  next.prepare(Buffer.byteLength(jsonl([f.meta, ...first.rows])))
  const [agent, reply] = f.prompt(2).rows.slice(9, 11)
  agent.payload.turn_id = next.rows[1].payload.turn_id
  f.write([...first.rows, ...next.rows, agent, reply])
  assert.deepEqual(f.read(), available(next.matched, first.matched))
  const read = () => currentPromptTrace({ env:f.env, root:f.root, store:f.store, now:born + 60_000, includeSequence:true })
  const result = read()
  assert.deepEqual(result.entries, [
    { ...next.matched, following:{ replyAt:reply.timestamp } },
    { ...first.matched, following:{ nextSubmittedAt:next.matched.submittedAt } },
  ])
  const output = JSON.stringify(result)
  for (const value of ['image_url', 'data:image', 'QUJD', question, title, '첨부 본문']) assert.ok(!output.includes(value))

  // The same pair now straddles the end of the only earlier read span.
  appendWindow(f.file, [], tailBytes)
  assert.deepEqual(read().entries, [next.prepared, first.matched])
})

test('이미지 첨부 · 입력과 완료의 본문, 한 장의 인라인 이미지와 개발자 안내가 모두 맞아야 한다', t => {
  const f = fixture(t)
  const first = steer(f, 1), next = steer(f, 2)
  attachTraceImage(next)
  first.prepare(Buffer.byteLength(jsonl([f.meta])))
  next.prepare(Buffer.byteLength(jsonl([f.meta, ...first.rows])))
  const read = rows => requestBoundarySequence(f, [...first.rows, ...rows])
  assert.deepEqual(read(next.rows)[0], next.matched)
  for (const [label, change] of [
    ['이미지 불일치', (a, b) => { b[1].image_url = 'data:image/png;base64,QUJE' }],
    ['입력에서 생략', a => a.pop()],
    ['완료에서 생략', (a, b) => b.pop()],
    ['같은 외부 링크', (a, b) => { a[1].image_url = b[1].image_url = 'https://example.invalid/image.png' }],
    ['순서 뒤바뀜', (a, b) => { a.reverse(); b.reverse() }],
    ['두 장', (a, b) => { a.push(a[1]); b.push(b[1]) }],
    ['다른 상세 수준', a => { a[1].detail = 'auto' }],
    ['다른 완료 본문', (a, b) => { b[0].text += '다른 입력' }],
    ['다른 개발자 안내', (a, b, wiki) => { wiki[0].text += '다른 안내' }],
  ]) {
    const rows = structuredClone(next.rows)
    change(rows[0].payload.content, rows[1].payload.item.content, rows[2].payload.content)
    assert.deepEqual(read(rows), [next.prepared, first.matched], label)
  }
})

test('이미지 첨부 · 위임 완료 알림에 이미지를 덧붙이면 정상 알림이나 직접 수신으로 인정하지 않는다', t => {
  const f = fixture(t)
  const first = steer(f, 1), copy = steer(f, 2, batchNotice), notice = priorCompletion(f, 3, batchNotice)
  attachTraceImage(copy)
  const prefix = [...first.rows, ...copy.rows]
  first.prepare(Buffer.byteLength(jsonl([f.meta])))
  copy.prepare(Buffer.byteLength(jsonl([f.meta, ...first.rows])))
  notice.prepare(Buffer.byteLength(jsonl([f.meta, ...prefix])))
  f.write([...prefix, ...notice.rows])
  assert.deepEqual(f.read(), available({ ...notice.prepared, origin:'t3Completion' }, copy.prepared, first.matched))
  attachTraceImage(notice)
  f.write([...prefix, ...notice.rows])
  assert.deepEqual(f.read(), available(notice.prepared, copy.prepared, first.matched))
})

const traceMetadata = 'internal_chat_message_metadata_passthrough'

function setTraceOrigin(entry, turn_id, ...origins) {
  entry.metadata = { client_authored: false }
  entry.payload[traceMetadata] = { turn_id, content_item_metadata: origins.map(provenance => ({ provenance })) }
}

function hookOriginFixture(t) {
  const f = fixture(t)
  const first = steer(f, 1), next = steer(f, 2)
  first.prepare(Buffer.byteLength(jsonl([f.meta])))
  next.prepare(Buffer.byteLength(jsonl([f.meta, ...first.rows])))
  const [user, done, wiki] = next.rows
  const turnId = done.payload.turn_id
  setTraceOrigin(user, turnId, { type: 'user' })
  setTraceOrigin(wiki, turnId, { type: 'harness', hook: true })
  const read = (rows, ...events) => requestBoundarySequence(f, [...first.rows, ...rows, ...events])
  return { f, first, next, turnId, read }
}

test('훅 출처 · 같은 턴의 사용자 입력과 훅 안내가 확인되면 순서 조회에만 수신 근거를 붙인다', t => {
  const { f, first, next, turnId, read } = hookOriginFixture(t)
  const earlier = { ...first.matched, following: { nextSubmittedAt: next.matched.submittedAt } }
  const verified = { ...next.matched, hookReceipt: true }
  assert.deepEqual(read(next.rows), [verified, earlier])
  assert.deepEqual(f.read(), available(next.matched, first.matched))
  assert.deepEqual(currentPromptTrace({
    env: f.env, root: f.root, store: f.store, now: born + 60_000, includeSequence: 'true',
  }).entries, [next.matched, first.matched])
  const legacy = structuredClone(next.rows)
  for (const entry of [legacy[0], legacy[2]]) {
    delete entry.metadata
    delete entry.payload[traceMetadata]
  }
  assert.deepEqual(read(legacy), [next.matched, earlier])

  const reject = (rows, label) => {
    const entry = read(rows).find(item => item.at === next.prepared.at)
    assert.ok(entry, label)
    assert.equal(Object.hasOwn(entry, 'hookReceipt'), false, label)
  }
  for (const [label, change] of [
    ['안내만 출처 있음', u => { delete u.payload[traceMetadata] }],
    ['입력만 출처 있음', (u, d) => { delete d.payload[traceMetadata] }],
    ['작성 주체 생략', u => { delete u.metadata }],
    ['모델 입력', u => { u.payload[traceMetadata].content_item_metadata[0].provenance.type = 'model' }],
    ['도구 역할', (u, d) => { d.payload.role = 'tool' }],
    ['도구 출처', (u, d) => { d.payload[traceMetadata].content_item_metadata[0].provenance.type = 'tool' }],
    ['훅 아님', (u, d) => { d.payload[traceMetadata].content_item_metadata[0].provenance.hook = false }],
    ['클라이언트 작성', (u, d) => { d.metadata.client_authored = true }],
    ['사용자 턴 불일치', u => { u.payload[traceMetadata].turn_id = uuid(born, 81) }],
    ['안내 턴 불일치', (u, d) => { d.payload[traceMetadata].turn_id = uuid(born, 82) }],
    ['둘 다 다른 턴', (u, d) => { u.payload[traceMetadata].turn_id = d.payload[traceMetadata].turn_id = uuid(born, 83) }],
  ]) {
    const rows = structuredClone(next.rows)
    change(rows[0], rows[2])
    reject(rows, label)
  }
  attachTraceImage(next)
  setTraceOrigin(next.rows[0], turnId, { type: 'user' }, { type: 'user' })
  assert.deepEqual(read(next.rows), [verified, earlier])
  next.rows[0].payload[traceMetadata].content_item_metadata[1].provenance.type = 'model'
  reject(next.rows, '이미지 출처 불일치')
})

test('훅 출처 · 외부 함수 요청과 같은 호출의 반환 사이에서 확인된 온톨로지 근거 안내만 건너뛴다', t => {
  const { f, next, turnId, read } = hookOriginFixture(t)
  const { response } = f.prompt(2)
  const call_id = 'call_fixture_read'
  const call = response(13, 'function_call', { name: 'Read', call_id, arguments: '{}' })
  const proof = response(14, 'message', { role: 'developer', id: 'msg_' + uuid(born + 2014, 85),
    content: [{ type: 'input_text', text: 'EG-Desk 온톨로지 근거\n- 본문' }] })
  setTraceOrigin(proof, turnId, { type: 'harness', hook: true })
  const output = response(15, 'function_call_output', { call_id, output: 'fixture-private-output' })
  const request = { requestedAt: call.timestamp, requestKind: 'read' }
  const measure = (...events) => read(next.rows, call, ...events)[0]
  assert.deepEqual(measure(proof), { ...next.matched, hookReceipt: true, following: request })
  assert.deepEqual(measure(proof, output), { ...next.matched, hookReceipt: true,
    following: { ...request, returnedAt: output.timestamp } })
  assert.equal(measure(proof, response(15, 'function_call_output', { call_id: 'other', output: '' })).following?.returnedAt, undefined)
  for (const [label, change] of [
    ['출처 없음', e => { delete e.payload[traceMetadata] }],
    ['훅 아님', e => { e.payload[traceMetadata].content_item_metadata[0].provenance.hook = false }],
    ['클라이언트 작성', e => { e.metadata.client_authored = true }],
    ['다른 턴', e => { e.payload[traceMetadata].turn_id = uuid(born, 86) }],
    ['다른 대화', e => { e.payload.thread_id = uuid(born, 87) }],
    ['요청 전 안내', e => { e.timestamp = iso(Date.parse(call.timestamp) - 1) }],
    ['다른 제목', e => { e.payload.content[0].text = '기타 안내\n- 본문' }],
    ['목록 아님', e => { e.payload.content[0].text = 'EG-Desk 온톨로지 근거\n본문' }],
    ['추가 본문', e => { e.payload.content.push({ type: 'input_text', text: '추가' }) }],
  ]) {
    const invalid = structuredClone(proof)
    change(invalid)
    assert.equal(measure(invalid, output).following?.returnedAt, undefined, label)
  }
})

function addFirstImageEvidence(part) {
  const [user, done, wiki] = part.rows.slice(4, 7)
  attachTraceImage({ rows: [user, done] })
  setTraceOrigin(user, part.turn_id, { type: 'user' }, { type: 'user' })
  wiki.payload.id = 'msg_' + uuid(part.start + 8, 1)
  setTraceOrigin(wiki, part.turn_id, { type: 'harness', hook: true })
  part.rows.splice(8, 0, part.event(10, 'item_completed', {
    started_at_ms: part.start + 9, completed_at_ms: part.start + 10,
    item: { type: 'Reasoning', id: 'rs_fixture1', summary_text: [], raw_content: [] },
  }))
}

test('첫 질문 근거 · 이미지와 진행 신호 뒤의 인용과 호출은 유지하고 reader --sequence에만 훅 수신을 표시한다', t => {
  const { run, checkPublic, file, part } = readerFixture(t, { withFirstImage: true })
  const { matched } = part
  const expected = {
    status: 'matched', at: Date.parse(matched.at), prepared: Date.parse(matched.preparedAt),
    submit: Date.parse(matched.submittedAt), received: Date.parse(matched.receivedAt),
    route: stages.route, selected: stages.selected, included: stages.included,
    steps: [stages.pick_s1, stages.pick_s2, stages.classify_turn],
    cited: Date.parse(matched.citedAt), request: Date.parse(matched.requestedAt),
    kind: matched.requestKind, output: Date.parse(matched.returnedAt),
  }
  for (const sequence of [false, true]) {
    const target = sequence ? file + '.sequence.html' : file
    const result = sequence ? run('--sequence', target) : run(target)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { status: 'saved', count: 1 })
    const html = fs.readFileSync(target, 'utf8')
    checkPublic(html)
    assert.doesNotMatch(html, /data:image\/png;base64,QUJD|rs_fixture1/)
    const data = html.match(/,null,null,(?:true|false),(\{.*?\}),function mountConversationTrace\(/)
    assert.ok(data)
    assert.deepEqual(JSON.parse(data[1]).entries, [sequence ? { ...expected, hookReceipt: true } : expected])
  }
})

test('첫 질문 근거 · 준비가 없거나 이미지 쌍, 출처, 진행 신호의 대화·턴·시각이 어긋나면 수신을 인정하지 않는다', t => {
  const f = fixture(t)
  const part = f.prompt(1)
  f.write(part.rows)
  assert.deepEqual(f.read(), available(part.host))
  addFirstImageEvidence(part)
  // Stop at the delivery so that a later progress event cannot explain the rejection.
  assert.deepEqual(requestBoundarySequence(f, part.rows.slice(0, 7)), [])
  assert.deepEqual(f.read(), available())
  f.prepare(part)
  assert.deepEqual(requestBoundarySequence(f, part.rows), [{ ...part.matched, hookReceipt: true }])
  assert.deepEqual(f.read(), available(part.matched))
  for (const [label, change] of [
    ['입력과 같은 안내 ID', (u, d, w) => { w.payload.id = u.payload.id }],
    ['메시지 접두어가 달라도 같은 ID', (u, d, w) => { w.payload.id = 'msg_' + d.payload.item.id }],
    ['다른 루트의 훅 표시', (u, d, w) => { w.payload[traceMetadata].rootTurnId = uuid(born, 93) }],
    ['중계받은 입력 표시', u => { u.payload[traceMetadata].content_item_metadata[0].provenance.delegated = true }],
    ['완료에만 이미지', u => {
      u.payload.content.pop()
      u.payload[traceMetadata].content_item_metadata.pop()
    }],
    ['입력에만 이미지', (u, d) => d.payload.item.content.pop()],
    ['다른 이미지', (u, d) => { d.payload.item.content[1].image_url = 'data:image/png;base64,QUJE' }],
    ['같은 외부 이미지', (u, d) => {
      u.payload.content[1].image_url = d.payload.item.content[1].image_url = 'https://example.invalid/image.png'
    }],
    ['다른 턴의 완료', (u, d) => { d.payload.turn_id = uuid(born, 90) }],
    ['다른 완료 본문', (u, d) => { d.payload.item.content[0].text += '다른 입력' }],
    ['다른 개발자 안내', (u, d, w) => { w.payload.content[0].text += '다른 안내' }],
    ['이미지 출처', u => { u.payload[traceMetadata].content_item_metadata[1].provenance.type = 'model' }],
    ['안내 출처', (u, d, w) => { w.payload[traceMetadata].content_item_metadata[0].provenance.hook = false }],
    ['진행 신호 대화', (u, d, w, p) => { p.thread_id = uuid(born, 91) }],
    ['진행 신호 턴', (u, d, w, p) => { p.turn_id = uuid(born, 92) }],
    ['수신 전 시작', (u, d, w, p) => { p.started_at_ms = Date.parse(w.timestamp) - 1 }],
    ['기록 뒤 완료', (u, d, w, p) => { p.completed_at_ms++ }],
  ]) {
    const rows = structuredClone(part.rows)
    change(rows[4], rows[5], rows[6], rows[8].payload)
    assert.deepEqual(requestBoundarySequence(f, rows), [part.prepared], label)
  }
})

test('위키 판 연결 · 실제 훅이 반환한 글 순서가 같은 대화의 수신에서만 확인된다', async t => {
  const f = await savedPromptFixture(t)
  const { wiki } = await f.submit('semantic zoom 문턱값과 미니맵')
  const [user,done] = f.rows.slice(-3)
  const text = wiki.payload.content[0].text
  const headers = [...text.matchAll(/^## .*\[([^\],]+), (\d+)판\]$/gm)]
  assert.ok(headers.length)
  const store = f.open()
  const inspect = () => currentPromptTrace({ ...f, store, includeSequence:true }).entries[0]
  assert.equal(inspect().editions, undefined)
  // The host records the two origins independently. The preceding bytes,
  // the stored hook result and the original prompt remain unchanged.
  setTraceOrigin(user, done.payload.turn_id, {type:'user'})
  setTraceOrigin(wiki, done.payload.turn_id, {type:'harness',hook:true})
  f.write(f.rows)
  const received = inspect()
  assert.equal(received.hookReceipt, true)
  assert.deepEqual(received.editions?.map(entry => entry.rev), headers.map(match => Number(match[2])))
  assert.ok(received.editions.every(entry => Object.keys(entry).sort().join() === 'rev,stale'))
  for (const [,page] of headers) assert.ok(!JSON.stringify(received).includes(page))
  assert.equal(currentPromptTrace({ ...f, store }).entries[0].editions, undefined)
  wiki.payload.content[0].text += '\n추가된 글'
  f.write(f.rows)
  assert.equal(inspect().editions, undefined)
})

function editionFixture(t) {
  const f = fixture(t)
  const rows = []
  let number = 0
  function ask(pages, { start, hook = true, legacy = false, delivered = true } = {}) {
    const part = f.prompt(++number, start)
    const [user, , wiki] = part.rows.slice(4, 7)
    const blocks = []
    // Equal titles and bodies must not identify two different pages.
    const editions = pages.map(([key, rev, stale = false, digestRev = rev]) => {
      const page = 'concept/fixture-' + key
      const body = '시험용 첨부 본문'
      blocks.push('## 참고 자료: ' + title + ' [' + page + ', ' + rev + '판]\n- ' + body)
      return { pageHash: promptDigest(f.scope, id, 'page', page), rev,
        editionHash: promptDigest(f.scope, id, 'edition', [page, digestRev, title, body]), stale }
    })
    const text = 'EG-Desk 개발 위키에서 이 질문과 이어지는 글이에요.\n\n' + blocks.join('\n\n')
    wiki.payload.content[0].text = text
    if (hook) {
      setTraceOrigin(user, part.turn_id, { type: 'user' })
      wiki.payload.id = 'msg_' + uuid(part.start + 8, number)
      setTraceOrigin(wiki, part.turn_id, { type: 'harness', hook: true })
    }
    f.prepare(part, { included: pages.length, textHash: promptDigest(f.scope, id, 'context', text),
      ...(legacy ? {} : { editions }) })
    if (delivered) rows.push(...part.closed)
    return { ...part, editions }
  }
  function sequence(onValidate) {
    f.write(rows)
    return currentPromptTrace({ ...f, now: born + 60_000, includeSequence: true, onValidate })
  }
  return { ...f, ask, sequence }
}

test('위키 판 연결 · 같은 글을 받은 가장 가까운 질문의 원래 순번만 개인용 순서에 남긴다', t => {
  const f = editionFixture(t)
  const first = f.ask([['a', 1], ['b', 2, true]])
  const next = f.ask([['b', 3], ['c', 1]])
  const last = f.ask([['a', 1, true], ['b', 3]])
  const trace = f.sequence()
  assert.equal(trace.status, 'available')
  assert.deepEqual(trace.entries.map(row => row.editions), [
    [{ rev: 1, stale: true, prior: { ...first.receipt, slot: 1 } },
      { rev: 3, stale: false, prior: { ...next.receipt, slot: 1 } }],
    [{ rev: 3, stale: false, prior: { ...first.receipt, slot: 2 } }, { rev: 1, stale: false }],
    [{ rev: 1, stale: false }, { rev: 2, stale: true }],
  ])
  assert.ok(trace.entries.every(row => row.status === 'matched' && row.hookReceipt === true))
  assert.deepEqual(f.read(), available(...trace.entries.map(({ editions, hookReceipt, ...plain }) => plain)))
  const output = JSON.stringify(trace)
  assert.doesNotMatch(output, /pageHash|editionHash|[a-f0-9]{64}/)
  for (const value of [id, f.home, first.turn_id, next.turn_id, last.turn_id, question, title, 'concept/fixture', '첨부 본문']) {
    assert.ok(!output.includes(value))
  }
  for (const includeConditions of [false, true]) {
    const read = options => f.store.promptTraces(id, f.scope, { includeConditions, ...options })
    assert.ok(read().every(row => !Object.hasOwn(row, 'editions')))
    assert.deepEqual(read({ includeEditions: true }).map(row => row.editions), [last.editions, next.editions, first.editions])
  }
})

test('위키 판 연결 · 훅 표시가 없는 수신과 예전 기록, 준비만 한 질문에서는 앞선 판을 추정하지 않는다', t => {
  const f = editionFixture(t)
  f.ask([['a', 1]], { hook: false })
  f.ask([['b', 1]], { legacy: true })
  f.ask([['c', 1]], { delivered: false })
  f.ask([['a', 2], ['b', 2], ['c', 2]])
  const [last, waiting, legacy, unverified] = f.sequence().entries
  assert.equal(waiting.status, 'prepared')
  assert.equal(legacy.hookReceipt, true)
  assert.equal(unverified.status, 'matched')
  assert.equal(unverified.hookReceipt, undefined)
  for (const row of [waiting, legacy, unverified]) assert.equal(Object.hasOwn(row, 'editions'), false)
  assert.deepEqual(last.editions, Array(3).fill({ rev: 2, stale: false }))
})

test('위키 판 연결 · 제출 시각이 겹치거나 앞선 수신과 다음 제출이 동시에 일어나면 연결하지 않는다', t => {
  const f = editionFixture(t)
  f.ask([['a', 1]])
  const duplicate = f.ask([['a', 2], ['b', 1]])
  f.ask([['c', 1]], { start: duplicate.start })
  const previous = f.ask([['b', 2], ['d', 1]])
  f.ask([['d', 2]], { start: previous.start + 1 })
  const { entries } = f.sequence()
  assert.equal(entries.length, 5)
  assert.equal(entries.filter(row => row.submittedAt === duplicate.receipt.submittedAt).length, 2)
  assert.equal(entries[0].submittedAt, entries[1].receivedAt)
  for (const row of entries) {
    assert.equal(row.hookReceipt, true)
    assert.equal(row.editions.length, row.included)
    assert.ok(row.editions.every(mark => !Object.hasOwn(mark, 'prior')))
  }
})

test('위키 판 연결 · 판 번호와 지문이 엇갈리면 더 오래된 같은 글로 건너뛰지 않는다', t => {
  const f = editionFixture(t)
  const first = f.ask([['a', 1], ['b', 1]])
  f.ask([['a', 2], ['b', 2]])
  f.ask([['a', 2, false, 3], ['b', 3, false, 2]])
  const [last, previous] = f.sequence().entries
  assert.deepEqual(previous.editions.map(mark => mark.prior), [
    { ...first.receipt, slot: 1 }, { ...first.receipt, slot: 2 },
  ])
  assert.deepEqual(last.editions, [{ rev: 2, stale: false }, { rev: 3, stale: false }])
})

test('위키 판 연결 · 사본을 만들기 전에 앞선 판 기록만 사라져도 재검증에서 감지한다', async t => {
  const { DatabaseSync } = await import('node:sqlite')
  const f = editionFixture(t)
  const first = f.ask([['a', 1]])
  f.ask([['a', 2]])
  let validate
  const trace = f.sequence(fn => { validate = fn })
  assert.deepEqual(trace.entries[0].editions[0].prior, { ...first.receipt, slot: 1 })
  assert.equal(validate(), true)
  const before = f.store.promptTraces(id, f.scope)
  const db = new DatabaseSync(storagePaths(f.env).indexPath)
  try {
    assert.equal(db.prepare('DELETE FROM session_prompt_editions WHERE serial = ?').run(before[1].serial).changes, 1)
  } finally { db.close() }
  assert.deepEqual(f.store.promptTraces(id, f.scope), before)
  assert.equal(validate(), false)
  const [last, earlier] = f.sequence().entries
  assert.deepEqual(last.editions, [{ rev: 2, stale: false }])
  assert.equal(earlier.hookReceipt, true)
  assert.equal(Object.hasOwn(earlier, 'editions'), false)
})
