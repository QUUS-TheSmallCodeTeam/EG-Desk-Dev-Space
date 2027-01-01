import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { capabilityWorkspace, planCapabilityChange } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-capabilities.mjs'
import { openOntologyStore } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs'
import { antigravityContinues, antigravityPromptTrace, antigravityTranscriptPath, matchAntigravityReceipts } from '../src/antigravity-trace.mjs'
import { rootKeyOf } from '../src/indexer.mjs'
import { promptDigest } from '../src/prompt-trace.mjs'
import { capabilityDeliveryScope } from '../src/readers.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { PLUGIN_ROOT, WRAPPER, bytesContain, fakeSecrets, fixtureRepo, t3Envelope, tempDir } from './helpers.mjs'

const question = 'semantic zoom 문턱값을 알려줘'
const jsonl = rows => rows.map(row => JSON.stringify(row) + '\n').join('')
const user = (at, extra) => ({ type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', step_index: 0,
  created_at: at, content: '<USER_REQUEST>\n' + question + '\n</USER_REQUEST>\n<ADDITIONAL_METADATA>fixture</ADDITIONAL_METADATA>', ...extra })
const system = (at, text, extra) => ({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', status: 'DONE', step_index: 1,
  created_at: at, content: '<SYSTEM_MESSAGE>\n[Hook: PreInvocation]\n' + text + '\n</SYSTEM_MESSAGE>', ...extra })
const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: 2, content: '가상 답변' }

// Host framing with synthetic payloads only. The banner itself mentions
// SYSTEM_MESSAGE and the event name is carried inside the envelope.
const banner = 'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n'
const sdkStep = (index, at, event, text) => system(at, '', {
  source: 'SYSTEM_SDK', step_index: index,
  content: banner + '<SYSTEM_MESSAGE>\nThe following system message was injected by a ' + event +
    ' hook:\n' + text + '\n</SYSTEM_MESSAGE>',
})
const seconds = time => time.slice(0, 19) + 'Z'
const acpLogs = (f, profile) => path.join(f.env.HOME, '.t3', 'userdata', 'providers', 'antigravity', profile,
  'antigravity-acp', 'brain', f.sessionId, '.system_generated', 'logs')

// No transcript was written unless a test says so.
const shown = (entries, { hostAvailable = false, trimmed = false } = {}) =>
  ({ status: 'available', provider: 'antigravity', hostAvailable, trimmed, entries })

function fixture({ dir: base = tempDir(), extraEnv } = {}) {
  const sessionId = 'fixture-agy-owner'
  const { env, root, css, dir } = fixtureRepo({ dir: base, extraEnv: {
    EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64), EGDESK_DEV_WIKI_AGY_SESSION: sessionId, ...extraEnv,
  } })
  const file = path.join(env.HOME, '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
  const db = fn => {
    const store = openDevWikiStore({ env })
    try { store.rootKey = rootKeyOf(root); return fn(store) } finally { store.close() }
  }
  const traces = (options = {}) => db(store => store.promptTraces(sessionId, scope,
    { channel: 'antigravity', includeEditions: true, ...options }))
  const run = (args, input = '', extra = {}) => execFileSync(WRAPPER, args, { input, env: { ...env, ...extra }, cwd: root, encoding: 'utf8' })
  const cli = action => JSON.parse(run(['antigravity-trace', action]))
  const hook = (event, fields = {}, extra) => {
    const output = run(['hook-agy', event], JSON.stringify({ conversationId: sessionId, cwd: root, transcriptPath: file,
      hookEventName: event, ...fields }), extra)
    if (!output) return ''
    const value = JSON.parse(output)
    const text = value.injectSteps[0].systemMessage.systemMessage
    assert.deepEqual(value, { injectSteps: [{ systemMessage: { systemMessage: text } }] })
    return text
  }
  const ask = (fields, extra) => hook('PreInvocation', { lastUserInput: question, invocationNum: 0, ...fields }, extra)
  const digest = (kind, value) => promptDigest(scope, sessionId, kind, value)
  return { sessionId, env, root, scope, dir, css, file, db, traces, cli, hook, ask, digest }
}

test('Antigravity 동의는 같은 번호의 Codex와 독립이고 첫 직접 질문만 고정 프로필에 기록한다', () => {
  const f = fixture()
  const index = storagePaths(f.env).indexPath
  assert.deepEqual(f.cli('show'), { status: 'unavailable', entries: [] })
  assert.equal(fs.existsSync(index), false)
  f.db(store => store.setCodexPromptOptIn(f.sessionId, true))
  assert.deepEqual(f.cli('status'), { optedIn: false })
  f.ask({ turnId: 'before' })
  assert.deepEqual(f.traces(), [])
  assert.deepEqual(f.cli('on'), { optedIn: true })
  for (const fields of [{ invocationNum: 1 }, { rootConversationId: 'parent' }, { isScheduled: true },
    { senderThreadId: 'sender' }, { source: 'MODEL' }, { lastUserInput: fakeSecrets().openai },
    { lastUserInput: '자동 이벤트: ' + question }, { turn_id: 'one', turnId: 'two' }]) f.ask(fields)
  f.ask({}, { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: '' })
  assert.deepEqual(f.traces(), [])
  f.ask({ turnId: 'direct' })
  const [only] = f.traces()
  assert.equal(only.turnHash, f.digest('turn', 'direct'))
  assert.equal(only.route, 'local')
  assert.equal(f.traces().length, 1)
  assert.deepEqual(f.traces({ channel: 'common' }), [])
  assert.deepEqual(f.cli('off'), { optedIn: false })
  assert.equal(f.db(store => store.codexPromptOptIn(f.sessionId)), true)
  assert.deepEqual(f.traces(), [])
})

test('첫 질문과 예약한 파일의 실제 판을 출력 순서로 묶고 다음 질문에 같은 판을 다시 세지 않는다', () => {
  const f = fixture()
  f.cli('on')
  f.hook('PreToolUse', { toolCall: { name: 'read_file', args: { Path: f.css } } })
  const text = f.ask()
  const ids = [...text.matchAll(/^## .+ \[([^,\]]+), \d+판\]$/gm)].map(match => match[1])
  assert.ok(ids.includes('protocol/semantic-zoom') && ids.includes('rule/surface-css'))
  const expected = f.db(store => {
    const pages = store.listPages()
    return ids.map(id => {
      const { rev, title, body, stale } = pages.find(page => page.id === id)
      return { pageHash: f.digest('page', id), rev, editionHash: f.digest('edition', [id, rev, title, body]), stale }
    })
  })
  const [first] = f.traces()
  assert.equal(first.promptHash, f.digest('prompt', question))
  assert.equal(first.textHash, f.digest('context', text))
  assert.deepEqual(first.editions, expected)
  assert.equal(first.included, ids.length)
  assert.equal(f.traces({ includeEditions: false })[0].editions, undefined)
  const next = f.ask()
  const [second, earlier] = f.traces()
  assert.deepEqual(earlier, first)
  assert.notEqual(second.turnHash, first.turnHash)
  assert.ok(second.selected > 0)
  assert.equal(second.included, 0)
  assert.equal(second.editions, undefined)
  assert.equal(second.textHash, next ? f.digest('context', next) : null)
  assert.equal(bytesContain(f.env.EGDESK_DATA_DIR, question), false)
  f.cli('off')
  f.cli('on')
  assert.deepEqual(f.cli('show'), shown([]))
  const db = new DatabaseSync(storagePaths(f.env).indexPath, { readOnly: true })
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_editions').get().n, 0) } finally { db.close() }
})

test('턴 번호 없는 실제 훅 응답은 같은 대화의 입력 위치와 주입 본문까지 맞을 때만 판을 공개한다', () => {
  const f = fixture()
  f.cli('on')
  const secret = fakeSecrets().github
  const image = 'data:image/png;base64,' + Buffer.from('private-image-fixture').toString('base64')
  const input = user(new Date().toISOString(), { images: [image] })
  fs.writeFileSync(f.file, jsonl([input]))
  const text = f.ask()
  const [trace] = f.traces()
  assert.equal(trace.cursor, Buffer.byteLength(jsonl([input])))
  const [prepared] = f.cli('show').entries
  assert.equal(prepared.status, 'prepared')
  assert.equal(prepared.editions, undefined)
  const block = system(new Date().toISOString(), text)
  const rows = [input, block, { ...planner, content: secret, thinking: image }]
  fs.writeFileSync(f.file, jsonl(rows))
  const result = f.cli('show')
  assert.deepEqual(result, shown([{ ...prepared, status: 'matched', hookReceipt: true,
    submittedAt: input.created_at, receivedAt: block.created_at, editions: trace.editions.map(({ rev, stale }) => ({ rev, stale })) }],
  { hostAvailable: true }))
  assert.equal(fs.readFileSync(f.file, 'utf8'), jsonl(rows))
  assert.deepEqual(f.traces(), [trace])
  for (const value of [image, secret, f.sessionId, f.file, question, f.scope, trace.promptHash, trace.textHash, 'protocol/semantic-zoom']) {
    assert.equal(JSON.stringify(result).includes(value), false)
  }
  for (const value of [image, secret, question]) assert.equal(bytesContain(f.env.EGDESK_DATA_DIR, value), false)
  const inspect = () => antigravityPromptTrace(f).entries
  for (const invalid of [[input, system(block.created_at, text + '!')], [input, planner, block],
    [{ ...input, images: [] }, block], [input, { ...block, source: 'MODEL' }]]) {
    fs.writeFileSync(f.file, jsonl(invalid))
    assert.deepEqual(inspect(), [prepared])
  }
  const alternate = path.join(f.dir, 'other.jsonl')
  fs.writeFileSync(alternate, jsonl(rows))
  fs.unlinkSync(f.file)
  fs.symlinkSync(alternate, f.file)
  assert.deepEqual(inspect(), [prepared])
  fs.unlinkSync(f.file)
  fs.linkSync(alternate, f.file)
  assert.deepEqual(inspect(), [prepared])
  fs.unlinkSync(alternate)
  assert.deepEqual(inspect(), result.entries)
  const db = new DatabaseSync(storagePaths(f.env).indexPath)
  try { db.prepare('UPDATE session_prompt_editions SET binding_hash = ?').run('0'.repeat(64)) } finally { db.close() }
  const [changed] = inspect()
  assert.equal(changed.hookReceipt, true)
  assert.equal(changed.editions, undefined)
})

test('PreInvocation 직전 단계 수와 기록의 위치가 일치해야 별도 턴 번호가 없는 주입을 식별한다', () => {
  const f = fixture()
  f.cli('on')
  const input = user(new Date().toISOString())
  const start = system(input.created_at, '시작 안내', { hookEventName: 'SessionStart', content: '<SYSTEM_MESSAGE>시작 안내</SYSTEM_MESSAGE>' })
  const prefix = jsonl([input, start])
  fs.writeFileSync(f.file, prefix)
  const text = f.ask({ initialNumSteps: 2 })
  const [trace] = f.traces()
  assert.equal(trace.turnHash, f.digest('turn', 'PreInvocation:2'))
  const block = system(new Date().toISOString(), text, { step_index: 2, content: '<SYSTEM_MESSAGE>\n' + text + '\n</SYSTEM_MESSAGE>' })
  const read = (first, last = block) => {
    fs.writeFileSync(f.file, first + jsonl([last]))
    return antigravityPromptTrace(f).entries[0]
  }
  const received = read(prefix)
  assert.equal(received.hookReceipt, true)
  assert.equal(received.editions.length, trace.included)
  assert.equal(read(prefix, { ...block, step_index: 3 }).status, 'prepared')
  assert.equal(read(jsonl([input]), { ...block, step_index: 1 }).status, 'prepared')
  assert.equal(read(jsonl([input, { ...start, hookEventName: 'PostInvocation' }])).status, 'prepared')
  assert.equal(read(jsonl([input, { ...start, source: 'MODEL' }])).status, 'prepared')
  assert.equal(read(jsonl([input, { ...start, type: 'PLANNER_RESPONSE' }])).status, 'prepared')
  assert.equal(read(prefix, { ...block, invocation_num: 1 }).status, 'prepared')
  const wrong = { ...f.env, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'b'.repeat(64) }
  assert.deepEqual(antigravityPromptTrace({ ...f, env: wrong }).entries, [])
  assert.deepEqual(antigravityPromptTrace({ ...f, sessionId: 'other' }).entries, [])
  assert.deepEqual(antigravityPromptTrace({ ...f, root: f.dir }).entries, [])
})

test('대조는 타인·중계·잘린 입력과 답변 속 복사본, 다른 시점과 겹친 턴을 수신으로 인정하지 않는다', () => {
  const f = fixture()
  f.cli('on')
  const turn_id = 'private-turn'
  const input = user(new Date().toISOString(), { turn_id })
  const text = f.ask({ turn_id })
  const block = system(new Date().toISOString(), text, { turn_id })
  const traces = f.traces()
  const read = (rows, extra) => matchAntigravityReceipts({ sessionId: f.sessionId, scope: f.scope,
    traces, transcript: jsonl(rows), now: Date.now(), ...extra })
  const [prepared] = read([])
  assert.equal(read([input, block])[0].hookReceipt, true)
  const plain = { ...block, content: '<SYSTEM_MESSAGE>' + text + '</SYSTEM_MESSAGE>' }
  const [unmarked] = read([input, plain])
  assert.equal(unmarked.status, 'matched')
  assert.equal(unmarked.hookReceipt, undefined)
  assert.equal(unmarked.editions, undefined)
  assert.equal(read([input, { ...plain, hook_event_name: 'PreInvocation' }])[0].hookReceipt, true)
  for (const fields of [{ isScheduled: true }, { source: 'SYSTEM' }, { status: 'RUNNING' }, { senderThreadId: 'agent' },
    { content: input.content.replace(question, question + '!') }, { content: input.content + block.content },
    { rootConversationId: 'other' }, { conversationId: 'other' }, { turn_id: 'another' }]) {
    assert.deepEqual(read([{ ...input, ...fields }, block]), [prepared])
  }
  for (const fields of [{ source: 'MODEL' }, { type: 'PLANNER_RESPONSE' }, { status: 'RUNNING' }, { invocationNum: 1 },
    { role: 'assistant' }, { agent_id: 'child' }, { isDelegated: true }, { payload: { is_subagent: true } }, { sessionId: 'other' },
    { turn_id: 'another' }, { step_index: 3 }, { conversation_id: 'other' }, { created_at: '1999-01-01T00:00:00Z' },
    { hookEventName: 'SessionStart' }, { tool_calls: [{}] }, { content: block.content.slice(0, -1) }]) {
    assert.deepEqual(read([input, { ...block, ...fields }]), [prepared])
  }
  for (const rows of [[input, planner, block], [input, { ...planner, tool_calls: [{}] }, block],
    [input, block, input, block], [input, user(input.created_at), block], [block, input]]) assert.deepEqual(read(rows), [prepared])
  assert.deepEqual(read([], { transcript: jsonl([input]) + '{bad}\n' + jsonl([block]) }), [prepared])
  assert.deepEqual(read([input, block], { traces: [...traces, ...traces] }), [prepared, prepared])
})

test('SDK 첫 질문에서 고정 배너와 두 훅 머리말을 해석하고 설정 변경은 질문에서 제외한다', () => {
  const f = fixture()
  f.cli('on')
  const text = f.ask({ initialNumSteps: 2 })
  const traces = f.traces()
  const at = traces[0].at
  const input = user(at)
  input.content += '\n<USER_SETTINGS_CHANGE>\nfixture settings\n</USER_SETTINGS_CHANGE>'
  const start = sdkStep(1, at, 'SessionStart', '시작 안내')
  const injected = sdkStep(2, traces[0].preparedAt, 'PreInvocation', text)
  const inspect = (a = input, b = start, c = injected) => matchAntigravityReceipts({
    ...f, traces, transcript: jsonl([a, b, c, { ...planner, step_index: 3 }]), now: Date.now(),
  })[0]
  const received = inspect()
  assert.equal(received.hookReceipt, true)
  assert.deepEqual(received.editions, traces[0].editions.map(({ rev, stale }) => ({ rev, stale })))
  assert.equal(inspect(input, start, { ...injected, source: 'SYSTEM', content: injected.content.slice(banner.length) }).hookReceipt, true)
  for (const content of [input.content.replaceAll('USER_SETTINGS_CHANGE', 'OTHER'), input.content + '\n<OTHER/>',
    input.content + '\n<USER_SETTINGS_CHANGE>extra</USER_SETTINGS_CHANGE>', input.content.slice(0, -1)]) {
    assert.equal(inspect({ ...input, content }).status, 'prepared')
  }
  for (const change of [{ source: 'MODEL' }, { hookEventName: 'PreInvocation' },
    { content: start.content.replace('SessionStart', 'PostInvocation') }]) {
    assert.equal(inspect(input, { ...start, ...change }).status, 'prepared')
  }
  for (const change of [{ source: 'USER_EXPLICIT' }, { hook_event_name: 'SessionStart' },
    { content: injected.content.replace('attention', 'notice') }, { content: banner + injected.content },
    { content: injected.content.replace('PreInvocation', 'PostInvocation') },
    { content: injected.content.replace(text, '<SYSTEM_MESSAGE>' + text + '</SYSTEM_MESSAGE>') },
    { content: injected.content.replace(text, text + '!') }]) {
    assert.equal(inspect(input, start, { ...injected, ...change }).status, 'prepared')
  }
})

test('T3 봉투로 온 직접 질문은 원문 지문으로 대조하고 봉투 속 예약, 중계, 인용은 준비와 대조에서 모두 뺀다', () => {
  const f = fixture()
  f.cli('on')
  const framed = (at, text) => user(at, { content: user(at).content.replace(question, () => text) })
  const relayed = ['[T3 Code: scheduled task "점검" sent this prompt, not the user typing in this chat.]\n' + question,
    '[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\n' + question,
    'Delegated task fixture [completed]:\n' + question,
    '[assistant-quote-1]\n<assistant_citations>' + question + '</assistant_citations>', '',
    '"' + question + '"', '“' + question + '”', '> ' + question, '\x60\x60\x60\n' + question + '\n\x60\x60\x60', '<system-reminder>' + question,
    ...['[T3 Code: custom]', '［T3 Code: custom］', '[T3  Code: custom]', '[T3\tCode: custom]', '[T3\u200b Code: custom]'].map(label => label + '\n' + question)]
  const raw = t3Envelope(question)
  const input = framed(new Date().toISOString(), raw)
  fs.writeFileSync(f.file, jsonl([input]))
  const text = f.ask({ lastUserInput: raw, initialNumSteps: 1 })
  assert.match(text, /protocol\/semantic-zoom/)
  const [trace] = f.traces()
  assert.equal(trace.promptHash, f.digest('prompt', raw))
  assert.notEqual(trace.promptHash, f.digest('prompt', question))
  for (const body of relayed) f.ask({ lastUserInput: t3Envelope(body), initialNumSteps: 1 })
  assert.deepEqual(f.traces(), [trace])
  const block = sdkStep(1, new Date().toISOString(), 'PreInvocation', text)
  fs.writeFileSync(f.file, jsonl([input, block]))
  const shownNow = f.cli('show')
  assert.equal(shownNow.entries[0].status, 'matched')
  assert.equal(shownNow.entries[0].hookReceipt, true)
  assert.equal(shownNow.entries[0].editions.length, trace.included)
  assert.equal(JSON.stringify(shownNow).includes('t3_code_instructions'), false)
  // Contents of another length move the file position. Leave the step count
  // to bind the turn, so that only the judgement of the text can refuse it.
  const match = (content, promptHash) => matchAntigravityReceipts({ ...f, traces: [{ ...trace, promptHash, cursor: null }],
    transcript: jsonl([framed(input.created_at, content), block]), now: Date.now() })[0].status
  assert.equal(match(raw, f.digest('prompt', raw)), 'matched')
  assert.equal(match(question, f.digest('prompt', raw)), 'prepared')
  assert.equal(match(raw, f.digest('prompt', question)), 'prepared')
  // Even an index row that agrees byte for byte cannot promote a relay.
  for (const body of relayed) {
    for (const content of [body, t3Envelope(body)]) assert.equal(match(content, f.digest('prompt', content)), 'prepared', content)
  }
  // A person's own reply below a quotation is still a direct question.
  const reply = '> 앞선 답\n\n' + question
  for (const content of [reply, t3Envelope(reply)]) assert.equal(match(content, f.digest('prompt', content)), 'matched')
})

test('초 단위 주입 시각만 그 초의 마지막 밀리초까지 인정하고 정밀한 시각과 다음 초를 구별한다', () => {
  const f = fixture()
  f.cli('on')
  const text = f.ask({ initialNumSteps: 1 })
  const [trace] = f.traces()
  const at = '2026-12-20T01:02:03.000Z'
  const last = '2026-12-20T01:02:03.999Z'
  const next = '2026-12-20T01:02:04.000Z'
  const inspect = (received, preparedAt = last) => matchAntigravityReceipts({
    ...f, traces: [{ ...trace, at, preparedAt }], now: Date.parse(next),
    transcript: jsonl([user(seconds(at)), sdkStep(1, received, 'PreInvocation', text)]),
  })[0]
  assert.equal(inspect(seconds(at)).hookReceipt, true)
  assert.equal(inspect(seconds(at), next).status, 'prepared')
  assert.equal(inspect(at).status, 'prepared')
  assert.equal(inspect(last).hookReceipt, true)
  // Keep '03Z' and '03.000Z' apart for the reader.
  assert.equal(inspect(seconds(at)).receivedAt, seconds(at))
  assert.equal(inspect(seconds(at)).submittedAt, seconds(at))
  assert.equal(inspect(at, at).receivedAt, at)
  assert.equal(inspect(last).receivedAt, last)
})

test('ACP 전체본을 훅과 조회가 함께 사용하고 축약본의 잘린 질문과 안내는 대조하지 않는다', () => {
  const f = fixture()
  f.cli('on')
  const dir = acpLogs(f, 'a1'.repeat(32))
  fs.mkdirSync(dir, { recursive: true })
  const compact = path.join(dir, 'transcript.jsonl')
  const full = path.join(dir, 'transcript_full.jsonl')
  const at = seconds(new Date().toISOString())
  const input = user(at, { truncated_fields: ['thought'] })
  input.content += '\n<USER_SETTINGS_CHANGE>' + '긴 설정 '.repeat(1100) + '</USER_SETTINGS_CHANGE>'
  const start = sdkStep(1, at, 'SessionStart', '시작 안내')
  const cut = row => ({ ...row, content: row.content.slice(0, 100), truncated_fields: ['content'] })
  const prefix = jsonl([input, start])
  fs.writeFileSync(compact, jsonl([cut(input), start]))
  fs.writeFileSync(full, prefix)
  const text = f.ask({ transcriptPath: compact, initialNumSteps: 2 })
  const [trace] = f.traces()
  assert.equal(trace.cursor, Buffer.byteLength(prefix))
  assert.notEqual(trace.cursor, fs.statSync(compact).size)
  const injected = sdkStep(2, seconds(trace.preparedAt), 'PreInvocation', text)
  fs.appendFileSync(compact, jsonl([cut(injected)]))
  const complete = prefix + jsonl([injected])
  fs.appendFileSync(full, jsonl([injected]))
  const [matched] = f.cli('show').entries
  assert.equal(matched.hookReceipt, true)
  assert.equal(matched.editions.length, trace.included)
  assert.equal(fs.readFileSync(full, 'utf8'), complete)
  assert.equal(bytesContain(f.env.EGDESK_DATA_DIR, '긴 설정 '), false)
  fs.unlinkSync(full)
  const inspect = () => antigravityPromptTrace(f).entries[0]
  assert.equal(inspect().status, 'prepared')
  // Keep the offsets and hashes unchanged, including for the user row.
  const flagged = row => ({ ...row, truncated_fields: ['content'] })
  assert.equal(Buffer.byteLength(jsonl([flagged(input), start])), trace.cursor)
  for (const rows of [[flagged(input), start, injected], [input, start, flagged(injected)]]) {
    fs.writeFileSync(compact, jsonl(rows))
    assert.equal(inspect().status, 'prepared')
  }
  fs.writeFileSync(compact, complete)
  assert.deepEqual(inspect(), matched)
})

test('ACP 로그는 소문자 64자리 프로필 하나의 실제 경로만 인정하고 링크와 중복 위치를 거절한다', () => {
  const f = fixture()
  const find = () => antigravityTranscriptPath(f.env, f.sessionId)
  const make = profile => {
    const dir = acpLogs(f, profile)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'transcript.jsonl')
    fs.writeFileSync(file, '')
    return file
  }
  for (const profile of ['a'.repeat(63), 'b'.repeat(65), 'C'.repeat(64), 'g'.repeat(64)]) make(profile)
  assert.equal(find(), undefined)
  const profile = 'd'.repeat(64)
  const file = make(profile)
  assert.equal(find(), file)
  const client = path.resolve(acpLogs(f, profile), '../../../..')
  const outside = path.join(f.dir, 'outside')
  fs.renameSync(client, outside)
  fs.symlinkSync(outside, client, 'dir')
  assert.equal(find(), undefined)
  fs.unlinkSync(client)
  fs.renameSync(outside, client)
  const full = path.join(path.dirname(file), 'transcript_full.jsonl')
  fs.symlinkSync(file, full)
  assert.equal(find(), undefined)
  fs.unlinkSync(full)
  assert.equal(find(), file)
  make('e'.repeat(64))
  assert.equal(find(), undefined)
})

test('끝의 JSON이 문법상 완전해도 개행 전에는 수신으로 세지 않는다', () => {
  const f = fixture()
  f.cli('on')
  const input = user(new Date().toISOString())
  fs.writeFileSync(f.file, jsonl([input]))
  const text = f.ask()
  const block = system(new Date().toISOString(), text)
  fs.appendFileSync(f.file, JSON.stringify(block))
  const read = () => antigravityPromptTrace(f).entries[0]
  const parse = transcript => matchAntigravityReceipts({ ...f, traces: f.traces(), transcript, now: Date.now() })[0]
  const pending = fs.readFileSync(f.file, 'utf8')
  assert.equal(parse(pending).status, 'prepared')
  assert.equal(read().status, 'prepared')
  fs.appendFileSync(f.file, '\n')
  assert.equal(parse(pending + '\n').hookReceipt, true)
  assert.equal(read().hookReceipt, true)
  fs.appendFileSync(f.file, Buffer.from('{"content":"다').subarray(0, -1))
  assert.equal(read().hookReceipt, true)
})

test('직접 호출도 대화 번호가 유효하지 않으면 기존 동의가 있어도 조회하지 않는다', () => {
  const f = fixture()
  for (const sessionId of ['../outside', 'a/b', 'other.session', 'some session']) {
    f.db(store => store.setAntigravityPromptOptIn(sessionId, true))
    assert.deepEqual(antigravityPromptTrace({ ...f, sessionId }), { status: 'unavailable', entries: [] })
  }
})

const iso = ms => new Date(ms).toISOString()
const minute = 60_000

// Record real preparations at chosen instants and write the matching host
// steps. The host truncates its clock while the index keeps milliseconds.
// A test can also report a precise input or message.
function deliveries(f, start = Math.floor(Date.now() / 1000) * 1000 - 90 * minute) {
  const rows = []
  let clock = start
  const store = openDevWikiStore({ env: f.env, now: () => clock })
  store.rootKey = rootKeyOf(f.root)
  store.setAntigravityPromptOptIn(f.sessionId, true)
  let last = start
  function ask(pages, { at = last + minute, received = true, input = seconds(iso(at)), message = seconds(iso(at)),
    begin = at + 300, prepared = begin + 400 } = {}) {
    last = at
    clock = begin
    const serial = store.beginPrompt(f.sessionId, 'antigravity')
    const step = rows.length + 1
    const text = '시험용 안내 ' + serial
    const editions = pages.map(([id, rev, stale = false, printed = rev]) => ({ pageHash: f.digest('page', id), rev,
      editionHash: f.digest('edition', [id, printed, '제목', '본문']), stale }))
    clock = prepared
    assert.equal(store.recordPromptTrace(f.sessionId, f.scope, { serial, turnId: 'PreInvocation:' + step,
      promptHash: f.digest('prompt', question), textHash: f.digest('context', text), route: 'local',
      pick_s1: 'none', pick_s2: 'none', classify_turn: 'none', selected: pages.length, included: pages.length,
      ...(pages.length ? { editions } : {}) }, 'antigravity'), true)
    rows.push(user(input, { step_index: step - 1 }))
    if (received) rows.push(system(message, text, { step_index: step }))
    return { submittedAt: input, receivedAt: message, at: iso(begin), preparedAt: iso(prepared) }
  }
  function read() {
    store.close()
    fs.writeFileSync(f.file, jsonl(rows))
    return antigravityPromptTrace(f)
  }
  return { ask, read, rows, close: () => store.close() }
}

const priorOf = ({ submittedAt, receivedAt }, slot) => ({ submittedAt, receivedAt, slot })

test('같은 글의 직전 수신을 판이 그대로이거나 바뀌었거나 한참 뒤 다시 와도 정확한 순번으로 잇는다', () => {
  const f = fixture()
  const talk = deliveries(f)
  const first = talk.ask([['a', 1], ['b', 2, true]])
  const second = talk.ask([['b', 3]])
  const third = talk.ask([['c', 1], ['b', 3]])
  talk.ask([])
  talk.ask([['a', 2], ['c', 1], ['d', 1]])
  const result = talk.read()
  assert.deepEqual({ ...result, entries: result.entries.length }, shown(5, { hostAvailable: true }))
  assert.ok(result.entries.every(row => row.status === 'matched' && row.hookReceipt === true))
  assert.deepEqual(result.entries.map(row => row.editions), [
    // The page returns after three questions. Nothing is claimed for a new one.
    [{ rev: 2, stale: false, prior: priorOf(first, 1) }, { rev: 1, stale: false, prior: priorOf(third, 1) }, { rev: 1, stale: false }],
    undefined,
    [{ rev: 1, stale: false }, { rev: 3, stale: false, prior: priorOf(second, 1) }],
    [{ rev: 3, stale: false, prior: priorOf(first, 2) }],
    [{ rev: 1, stale: false }, { rev: 2, stale: true }],
  ])
  // Only observed facts. The comparison never reads a reply or a tool.
  const allowed = ['status', 'at', 'preparedAt', 'route', 'pick_s1', 'pick_s2', 'classify_turn', 'selected', 'included',
    'submittedAt', 'receivedAt', 'hookReceipt', 'editions']
  for (const row of result.entries) assert.ok(Object.keys(row).every(key => allowed.includes(key)))
  assert.doesNotMatch(JSON.stringify(result), /[a-f0-9]{32}|pageHash|editionHash|serial|cursor/)
})

test('수신을 확인하지 못한 판은 건너뛰고 같은 초의 질문이나 지문이 엇갈린 판을 넘어 더 옛 판에 잇지 않는다', () => {
  const f = fixture()
  const talk = deliveries(f)
  const first = talk.ask([['a', 1], ['b', 1], ['c', 1]])
  talk.ask([['a', 2]], { received: false })
  const start = Date.parse(first.submittedAt) + 5 * minute
  talk.ask([['b', 2]], { at: start })
  talk.ask([['d', 1]], { at: start })
  // A new number for the old text, then the same number for another text.
  talk.ask([['c', 2, false, 1]])
  talk.ask([['a', 3], ['b', 3], ['c', 2]])
  const { entries } = talk.read()
  const [last, odd, , , waiting] = entries
  assert.equal(waiting.status, 'prepared')
  assert.equal(waiting.editions, undefined)
  assert.equal(entries.filter(row => row.submittedAt === seconds(iso(start))).length, 2)
  assert.deepEqual(odd.editions, [{ rev: 2, stale: false }])
  assert.deepEqual(last.editions, [{ rev: 3, stale: false, prior: priorOf(first, 1) }, { rev: 3, stale: false }, { rev: 2, stale: false }])
})

test('앞선 수신은 준비와 적힌 초가 모두 끝난 뒤의 질문에만 직전 판으로 잇는다', () => {
  const second = Math.floor(Date.now() / 1000) * 1000 - 60 * minute
  const at = ms => iso(second + ms)
  const linked = (message, input) => {
    const f = fixture()
    const talk = deliveries(f)
    const first = talk.ask([['a', 1]], { at: second - 1000, begin: second - 600, prepared: second - 100, message })
    talk.ask([['a', 1]], { at: second + 450, begin: second + 1100, prepared: second + 1200, input, message: at(1300) })
    const { entries } = talk.read()
    assert.deepEqual(entries.map(row => row.status), ['matched', 'matched'])
    const [{ prior }] = entries[0].editions
    if (prior) assert.deepEqual(prior, priorOf(first, 1))
    return !!prior
  }
  // Only the text without a fraction covers its whole second.
  assert.equal(linked(seconds(at(0)), at(450)), false)
  assert.equal(linked(at(0), at(450)), true)
  assert.equal(linked(seconds(at(0)), seconds(at(1000))), true)
  assert.equal(linked(at(0), at(0)), false)
  assert.equal(linked(at(449), at(450)), true)
  assert.equal(linked(at(450), at(450)), false)

  // Both receipts report one second, and the earlier one was still being
  // prepared when the next question was submitted.
  const f = fixture()
  const talk = deliveries(f)
  talk.ask([['a', 1]], { at: second, begin: second + 100, prepared: second + 700 })
  talk.ask([['a', 1]], { at: second + 450, begin: second + 800, prepared: second + 900, input: at(450), message: at(950) })
  assert.deepEqual(talk.read().entries.map(row => [row.status, row.editions]),
    [['matched', [{ rev: 1, stale: false }]], ['matched', [{ rev: 1, stale: false }]]])
})

test('준비 기록을 어떤 순서로 받아도 최근 질문부터 정렬해 같은 직전 판을 찾는다', () => {
  const f = fixture()
  const talk = deliveries(f)
  const first = talk.ask([['a', 1]])
  const second = talk.ask([['a', 2]])
  talk.ask([['a', 2]])
  const { entries } = talk.read()
  assert.deepEqual(entries.map(row => row.editions[0].prior), [priorOf(second, 1), priorOf(first, 1), undefined])
  const [c, b, a] = f.traces()
  const transcript = jsonl(talk.rows)
  for (const traces of [[a, b, c], [b, c, a], [c, a, b]]) {
    const given = [...traces]
    assert.deepEqual(matchAntigravityReceipts({ ...f, traces, transcript, now: Date.now() }), entries)
    assert.deepEqual(traces, given)
  }
})

test('준비 번호와 시각의 순서가 어긋난 질문에는 직전 판을 잇지 않는다', () => {
  const f = fixture()
  const talk = deliveries(f)
  const start = Math.floor(Date.now() / 1000) * 1000 - 60 * minute
  const first = talk.ask([['a', 1], ['b', 1]], { at: start })
  // The clock moved back between the second and the third preparation.
  const second = talk.ask([['a', 2]], { at: start + 3 * minute })
  const third = talk.ask([['a', 3]], { at: start + 2 * minute })
  const fourth = talk.ask([['a', 3], ['b', 1]], { at: start + 4 * minute })
  const { entries } = talk.read()
  assert.deepEqual(f.traces().map(trace => trace.at), [fourth, third, second, first].map(row => row.at))
  assert.deepEqual(entries.map(row => row.at), [fourth, second, third, first].map(row => row.at))
  assert.ok(entries.every(row => row.status === 'matched'))
  assert.deepEqual(entries.map(row => row.editions), [
    // The conflict hides only the copy it touches. The other page still
    // has one certain earlier receipt.
    [{ rev: 3, stale: false }, { rev: 1, stale: false, prior: priorOf(first, 2) }],
    [{ rev: 2, stale: false }], [{ rev: 3, stale: false }], [{ rev: 1, stale: false }, { rev: 1, stale: false }],
  ])
})

test('기록의 단계 번호가 겹치거나 되돌아가면 대화 기록을 확인하지 못했다고 알린다', () => {
  const f = fixture()
  const talk = deliveries(f)
  talk.ask([['a', 1]])
  const received = talk.read()
  assert.deepEqual([received.hostAvailable, received.entries[0].status], [true, 'matched'])
  const [input, block] = talk.rows
  const inspect = rows => {
    fs.writeFileSync(f.file, jsonl(rows))
    const { hostAvailable, trimmed, entries } = antigravityPromptTrace(f)
    return [hostAvailable, trimmed, entries.map(row => row.status)]
  }
  for (const step_index of [0, 1]) {
    for (const row of [input, block]) assert.deepEqual(inspect([input, block, { ...row, step_index }]), [false, false, ['prepared']])
  }
  for (const step_index of [2, 7]) assert.deepEqual(inspect([input, block, { ...input, step_index }]), [true, false, ['matched']])
})

test('대화 기록을 읽었는지와 읽기 범위에서 잘렸는지를 보관한 준비의 수와 따로 알린다', () => {
  const f = fixture()
  const talk = deliveries(f)
  for (let i = 0; i < 31; i++) talk.ask([], { received: false })
  const flags = () => {
    const { hostAvailable, trimmed, entries } = antigravityPromptTrace(f)
    return [hostAvailable, trimmed, entries.length]
  }
  assert.deepEqual(flags(), [false, false, 31])
  fs.writeFileSync(f.file, '')
  assert.deepEqual(flags(), [true, false, 31])
  const other = path.join(f.dir, 'elsewhere.jsonl')
  fs.renameSync(f.file, other)
  fs.symlinkSync(other, f.file)
  assert.deepEqual(flags(), [false, false, 31])
  fs.unlinkSync(f.file)
  const line = JSON.stringify({ ...planner, content: 'x'.repeat(1024 * 1024) }) + '\n'
  fs.writeFileSync(f.file, line.repeat(17))
  assert.deepEqual(flags(), [true, true, 31])
  fs.writeFileSync(f.file, line)
  assert.deepEqual(flags(), [true, false, 31])
  talk.ask([], { received: false })
  talk.ask([], { received: false })
  talk.close()
  // The index keeps at most 32 preparations. The host file is still whole.
  assert.deepEqual(flags(), [true, false, 32])
})

test('조회 뒤 동의를 거두거나 준비 기록이 늘면 앞서 읽은 결과가 더는 유효하지 않다', () => {
  const f = fixture()
  f.cli('on')
  const inspect = () => {
    let validate
    assert.equal(antigravityPromptTrace({ ...f, onValidate: fn => { validate = fn } }).status, 'available')
    assert.equal(validate(), true)
    return validate
  }
  const beforeAsk = inspect()
  f.ask({ turnId: 'later' })
  assert.equal(beforeAsk(), false)
  const beforeOff = inspect()
  f.cli('off')
  assert.equal(beforeOff(), false)
})

test('재검사 때 훅 설정, 기록 파일의 자리나 내용이 달라지면 앞서 읽은 결과가 더는 유효하지 않다', () => {
  const f = fixture()
  f.cli('on')
  const rows = jsonl([user(iso(Date.now()))])
  fs.writeFileSync(f.file, rows)
  const inspect = () => {
    let validate
    assert.equal(antigravityPromptTrace({ ...f, onValidate: fn => { validate = fn } }).status, 'available')
    assert.equal(validate(), true)
    return validate
  }
  const hooks = inspect()
  f.env.EGDESK_DEV_WIKI_HOOKS = 'off'
  assert.equal(hooks(), false)
  delete f.env.EGDESK_DEV_WIKI_HOOKS
  assert.equal(hooks(), true)
  const profile = inspect()
  f.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE = 'd'.repeat(64)
  assert.equal(profile(), false)
  f.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE = 'c'.repeat(64)
  const appended = inspect()
  fs.appendFileSync(f.file, jsonl([planner]))
  assert.equal(appended(), false)
  // 크기와 내용이 같아도 다른 파일로 바뀌었거나 제자리에서 다시 쓰였으면 앞서 견준 기록이 아니다.
  const replaced = inspect()
  const copy = f.file + '.next'
  fs.copyFileSync(f.file, copy)
  fs.renameSync(copy, f.file)
  assert.equal(replaced(), false)
  const touched = inspect()
  fs.utimesSync(f.file, new Date(0), new Date(0))
  assert.equal(touched(), false)
  const preferred = inspect()
  const full = path.join(path.dirname(f.file), 'transcript_full.jsonl')
  fs.copyFileSync(f.file, full)
  assert.equal(preferred(), false, '전체본이 생기면 읽을 파일이 달라진다')
  fs.unlinkSync(full)
  const ambiguous = inspect()
  const second = f.file.replace('antigravity-cli', 'antigravity-ide')
  fs.mkdirSync(path.dirname(second), { recursive: true })
  fs.copyFileSync(f.file, second)
  assert.equal(ambiguous(), false, '두 자리에 있으면 어느 기록인지 알 수 없다')
  fs.unlinkSync(second)
  const removed = inspect()
  fs.unlinkSync(f.file)
  assert.equal(removed(), false)
  const absent = inspect()
  fs.writeFileSync(f.file, rows)
  assert.equal(absent(), false, '없던 기록이 생긴 것도 달라진 것이다')
})

// The saved copy also needs a public composition for this exact checkout.
function readerFixture() {
  const dir = tempDir('agy-reader')
  const profiles = path.join(dir, 'profiles')
  const f = fixture({ dir, extraEnv: { EGDESK_DEV_WIKI_ONTOLOGY_DIR: profiles } })
  const profile = path.join(profiles, f.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE)
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
  const workspace = capabilityWorkspace(f.root)
  const graph = { schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [],
    wikiWorkspaces: [workspace], privateText: 'fixture-private-envelope' }
  const plan = planCapabilityChange(graph, { provider: 'nodejs', target: 'node', feature: 'runtime', version: '24.7.3',
    environment: 'session', aspect: 'presence', kind: 'observation', source: 'runtime', layer: 'virtual', state: 'yes',
    timeSlice: 'present', sourceHash: 'd'.repeat(64), at: iso(Date.now() - 120 * minute) }, workspace)
  for (const { collection, record } of plan.added) graph[collection].push(record)
  const ontology = openOntologyStore({ dbPath: path.join(profile, 'ontology.sqlite') })
  try { ontology.importGraph(graph) } finally { ontology.close() }
  const talk = deliveries(f)
  const first = talk.ask([['a', 1]])
  const last = talk.ask([['a', 2, true]])
  const token = fakeSecrets().google
  talk.rows.push({ ...planner, step_index: talk.rows.length, content: '비공개 답변 ' + token })
  assert.equal(talk.read().entries[0].editions[0].prior.slot, 1)
  // Another conversation in the same home and index stays out of the copy.
  const other = path.join(f.env.HOME, '.gemini', 'antigravity-cli', 'brain', 'fixture-agy-other', '.system_generated', 'logs')
  fs.mkdirSync(other, { recursive: true })
  fs.writeFileSync(path.join(other, 'transcript.jsonl'), jsonl([user(iso(Date.now()), { content: 'other-session-canary' })]))
  f.db(store => store.setAntigravityPromptOptIn('fixture-agy-other', true))
  const watched = () => [f.env.EGDESK_DATA_DIR, profiles, path.join(f.env.HOME, '.gemini')].flatMap(folder =>
    fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => path.join(entry.parentPath, entry.name))).sort().map(file => [file, fs.readFileSync(file).toString('base64')])
  const checkPrivate = text => {
    for (const value of [question, token, '비공개 답변', '시험용 안내', 'fixture-agy', 'other-session-canary', 'fixture-private-envelope',
      f.dir, f.scope, workspace, plan.id, 'pageHash', '.sqlite']) assert.ok(!text.includes(value), '비공개 값이 출력에 포함됨')
    assert.doesNotMatch(text, /[a-f0-9]{32}/)
  }
  function run(args, extra = {}) {
    const before = watched()
    const result = spawnSync(WRAPPER, ['antigravity-trace', 'reader', ...args],
      { cwd: f.root, env: { ...f.env, ...extra }, encoding: 'utf8', timeout: 20_000 })
    assert.ifError(result.error)
    assert.deepEqual(watched(), before)
    checkPrivate(result.stdout + result.stderr)
    return result
  }
  function refuse(reason, args, extra) {
    const result = run(args, extra)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, reason)
  }
  return { ...f, first, last, run, refuse, checkPrivate, copy: path.join(dir, 'antigravity-copy.html') }
}

test('antigravity-trace reader는 동의한 대화의 시각과 판 연결만 본인 전용 새 파일로 저장한다', () => {
  const f = readerFixture()
  const result = f.run([f.copy])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.deepEqual(JSON.parse(result.stdout), { status: 'saved', count: 2 })
  const info = fs.lstatSync(f.copy)
  assert.ok(info.isFile())
  assert.equal(info.uid, process.getuid())
  assert.equal(info.mode & 0o777, 0o600)
  const html = fs.readFileSync(f.copy, 'utf8')
  f.checkPrivate(html)
  assert.ok(html.startsWith('<!doctype html>') && html.includes('이 대화 · 개인용 사본') && html.includes('Node.js 24.7.3'))
  const data = html.match(/,null,null,(?:true|false),(\{.*?\}),function mountConversationTrace\(/)
  assert.ok(data, '개인용 사본에 대화 기록이 없음')
  const entry = ({ at, preparedAt, submittedAt, receivedAt }, edition) => ({ status: 'matched', at: Date.parse(at),
    prepared: Date.parse(preparedAt), route: 'local', selected: 1, included: 1, steps: ['none', 'none', 'none'],
    submit: Date.parse(submittedAt), received: Date.parse(receivedAt), hookReceipt: true, editions: [edition] })
  assert.deepEqual(JSON.parse(data[1]), { provider: 'antigravity', trimmed: false, hostAvailable: true, unpairedHidden: false, entries: [
    entry(f.last, { rev: 2, stale: true, prior: { index: 1, slot: 0 } }), entry(f.first, { rev: 1, stale: false }),
  ] })
  f.refuse(/새 파일/, [f.copy])
  assert.equal(fs.readFileSync(f.copy, 'utf8'), html)
})

test('antigravity-trace reader는 상대 경로, 링크, 상위 폴더 표시와 잘못된 인수에 사본을 쓰지 않는다', () => {
  const f = readerFixture()
  const usage = /antigravity-trace reader <절대경로\.html>/
  for (const args of [[], [path.basename(f.copy)], ['./' + path.basename(f.copy)], [f.copy + '.txt'], [f.copy, 'extra']]) f.refuse(usage, args)
  const folder = path.join(f.dir, 'real'), alias = path.join(f.dir, 'alias')
  fs.mkdirSync(folder)
  fs.symlinkSync(folder, alias, 'dir')
  const name = path.basename(f.copy)
  f.refuse(/실제 폴더/, [path.join(alias, name)])
  f.refuse(/실제 폴더/, [folder + '/../' + name])
  f.refuse(/실제 폴더/, [alias + '/../' + name])
  f.refuse(/새 파일/, [path.join(f.dir, 'absent', name)])
  const link = path.join(folder, 'link.html')
  fs.symlinkSync(f.copy, link)
  f.refuse(/새 파일/, [link])
  assert.equal(fs.readlinkSync(link), f.copy)
  assert.deepEqual(fs.readdirSync(folder), ['link.html'])
  for (const file of [f.copy, f.copy + '.txt', path.join(f.root, name)]) assert.equal(fs.existsSync(file), false)
})

test('antigravity-trace reader는 동의, 대화 번호, 프로필과 공개 구성이 없거나 읽기 전용이면 사본을 만들지 않는다', () => {
  const f = readerFixture()
  f.refuse(/동의/, [f.copy], { EGDESK_DEV_WIKI_AGY_SESSION: 'fixture-unknown' })
  f.refuse(/대화 번호/, [f.copy], { EGDESK_DEV_WIKI_AGY_SESSION: '../outside' })
  f.refuse(/동의/, [f.copy], { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: '' })
  f.refuse(/읽기 전용/, [f.copy], { EGDESK_DEV_WIKI_READONLY: 'on' })
  f.cli('off')
  f.refuse(/동의/, [f.copy])
  f.cli('on')
  fs.renameSync(path.join(f.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, 'c'.repeat(64)), path.join(f.dir, 'moved-profile'))
  f.refuse(/공개 구성/, [f.copy])
  assert.equal(fs.existsSync(f.copy), false)
})

test('antigravity-trace reader는 그리는 도중 기록이 바뀌면 이미 만든 사본을 저장하지 않는다', () => {
  const f = readerFixture()
  const preload = [
    "import { registerHooks } from 'node:module'",
    "import { appendFileSync } from 'node:fs'",
    "registerHooks({ load(url, context, next) {",
    "  if (url.endsWith('/egdesk-ontology-reader-export.mjs')) appendFileSync(process.env.FIXTURE_LOG, '{}\\n')",
    "  return next(url, context)",
    "} })",
  ].join('\n')
  const before = fs.statSync(f.file).size
  const result = spawnSync(process.execPath, ['--no-warnings', '--import', 'data:text/javascript,' + encodeURIComponent(preload),
    path.join(PLUGIN_ROOT, 'bin/egdesk-dev-wiki.mjs'), 'antigravity-trace', 'reader', f.copy],
  { cwd: f.root, env: { ...f.env, FIXTURE_LOG: f.file }, encoding: 'utf8' })
  assert.equal(fs.statSync(f.file).size, before + 3)
  assert.deepEqual([result.status, result.stdout], [1, ''])
  assert.match(result.stderr, /저장 전에/)
  assert.equal(fs.existsSync(f.copy), false)
})

test('도움말은 antigravity-trace reader의 절대 경로 사본을 안내한다', () => {
  const result = spawnSync(WRAPPER, [], { env: fixture().env, encoding: 'utf8' })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /antigravity-trace on\|off\|status\|show/)
  assert.match(result.stderr, /antigravity-trace reader <절대경로\.html>/)
})

test('뒤에서 돈 명령이 끝나 다시 불린 호출은 같은 말 뒤에 모델이 일한 기록이 있을 때만 알아본다', () => {
  const { env, sessionId, file } = fixture()
  const at = '2026-12-29T14:00:00Z'
  const asked = user(at), hook = sdkStep(1, at, 'PreInvocation', '붙인 글'), done = { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', status: 'DONE', step_index: 3, created_at: at, content: '뒤에서 돈 명령이 끝났다' }
  const put = rows => fs.writeFileSync(file, typeof rows === 'string' ? rows : jsonl(rows))
  const continues = (steps, prompt = question) => antigravityContinues(env, sessionId, steps, prompt)
  fs.rmSync(file, { force: true })
  assert.equal(continues(1), false, '기록이 없음')
  put([asked])
  assert.equal(continues(1), false, '첫 말')
  put([asked, hook, planner, done])
  assert.equal(continues(4), true)
  assert.equal(continues(4, `${question}\n`), true)
  assert.equal(continues(3), true, '훅이 넣는 줄까지 센 기록')
  // 새 말이면 앞에서 답한 말이 아니다. 기록이 늦게 적혀도 새 말로 다룬다.
  assert.equal(continues(4, '미니맵은 왜 있어?'), false, '말이 다름')
  assert.equal(continues(5), false, '덜 적힌 기록')
  const next = user(at, { step_index: 4 })
  put([asked, hook, planner, done, next])
  assert.equal(continues(5), false, '같은 말을 다시 함')
  put([asked, hook, planner, done, next, { ...done, step_index: 5 }])
  assert.equal(continues(6), false, '모델이 아직 일하지 않음')
  put([asked, hook, planner, done, next, { ...done, step_index: 5 }, { ...planner, step_index: 6 }])
  assert.equal(continues(7), true)
  // 도구 결과가 커서 앞선 말이 끝의 1MB보다 앞에 있어도 찾는다.
  put([asked, { ...planner, content: 'x'.repeat(1200 * 1024) }, { ...planner, step_index: 3 }, { ...done, step_index: 4 }])
  assert.equal(continues(5), true)
  for (const broken of ['{"source":"MODEL"', jsonl([asked, planner]).trimEnd(), jsonl([asked]) + '{깨진 줄}\n', jsonl([planner])]) {
    put(broken)
    assert.equal(continues(1), false, broken.slice(-20))
  }
  for (const steps of [undefined, null, '4', 1.5]) assert.equal(continues(steps), false)
})
