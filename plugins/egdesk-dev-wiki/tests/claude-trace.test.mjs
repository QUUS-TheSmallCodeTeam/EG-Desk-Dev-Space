import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { capabilityWorkspace, planCapabilityChange } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-capabilities.mjs'
import { openOntologyStore } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs'
import { claudePromptTrace, claudeTranscriptPath, isClaudeHook, matchClaudeReceipts } from '../src/claude-trace.mjs'
import { rootKeyOf } from '../src/indexer.mjs'
import { promptDigest } from '../src/prompt-trace.mjs'
import { capabilityDeliveryScope } from '../src/readers.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { PLUGIN_ROOT, WRAPPER, bytesContain, fakeSecrets, fixtureRepo, installed, t3Envelope, tempDir } from './helpers.mjs'

const question = 'semantic zoom 문턱값과 온톨로지 기준을 알려줘'
const iso = time => new Date(time).toISOString()
const jsonl = rows => rows.map(row => JSON.stringify(row) + '\n').join('')
const unavailable = { status: 'unavailable', entries: [] }
const stages = { route: 'local', pick_s1: 'none', pick_s2: 'none', classify_turn: 'none' }

function fixture() {
  const dir = tempDir('claude-trace')
  const sessionId = 'fixture-claude'
  const { env, root, addWorktree } = fixtureRepo({ dir, extraEnv: {
    EGDESK_DEV_WIKI_CLAUDE_SESSION: sessionId, EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(dir, 'profiles'),
    EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64),
  } })
  const file = path.join(env.HOME, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'), sessionId + '.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
  const digest = (kind, value) => promptDigest(scope, sessionId, kind, value)
  const db = (fn, now) => {
    const store = openDevWikiStore({ env, now })
    try { store.rootKey = rootKeyOf(root); return fn(store) } finally { store.close() }
  }
  const traces = (options = {}) => db(store => store.promptTraces(sessionId, scope, { channel: 'claude', includeEditions: true, ...options }))
  const run = (args, input = '', extra) => execFileSync(WRAPPER, args, { cwd: root, env: { ...env, ...extra }, input, encoding: 'utf8' })
  const cli = (action, extra) => JSON.parse(run(['claude-trace', action], '', extra))
  const hook = (fields, extra, event = 'UserPromptSubmit') => {
    const input = { session_id: sessionId, cwd: root, transcript_path: file, hook_event_name: event, prompt: question, ...fields }
    const result = run(['hook', event], JSON.stringify(input), { CLAUDE_PROJECT_DIR: root, ...extra })
    return result && JSON.parse(result).hookSpecificOutput.additionalContext
  }
  const common = { sessionId, cwd: root, userType: 'external', isSidechain: false }
  const user = (timestamp, id = 'input') => ({ ...common, timestamp, uuid: id, parentUuid: null, type: 'user',
    promptId: 'prompt-' + id, turnPromptId: 'prompt-' + id, promptSource: 'sdk', turnOrigin: 'sdk', rowSource: 'local',
    message: { role: 'user', content: question } })
  const attachment = (timestamp, parentUuid, text) => ({ ...common, type: 'attachment', timestamp, parentUuid, uuid: 'hook-' + parentUuid,
    attachment: { type: 'hook_additional_context', hookName: 'UserPromptSubmit', hookEvent: 'UserPromptSubmit', content: [text] },
    renderedRole: 'system', rendered: [{ content: '<system-reminder>\nUserPromptSubmit hook additional context: ' + text + '\n</system-reminder>' }] })
  return { env, root, file, dir, sessionId, scope, digest, db, traces, cli, hook, user, attachment, addWorktree }
}

test('Claude 동의, 해제와 초기화는 같은 번호의 Codex 및 Antigravity 기록을 보존한다', () => {
  const f = fixture()
  assert.deepEqual(f.cli('show'), unavailable)
  assert.equal(fs.existsSync(storagePaths(f.env).indexPath), false)
  f.db(store => {
    store.setCodexPromptOptIn(f.sessionId, true)
    store.setAntigravityPromptOptIn(f.sessionId, true)
    for (const channel of ['common', 'antigravity']) {
      const serial = store.beginPrompt(f.sessionId, channel)
      assert.ok(store.recordPromptTrace(f.sessionId, f.scope, { ...stages, serial, turnId: 'turn',
        promptHash: f.digest('prompt', question), textHash: f.digest('context', channel), selected: 1, included: 1,
        editions: [{ pageHash: f.digest('page', 'a'), editionHash: f.digest('edition', channel), rev: 1, stale: false }] }, channel))
    }
  })
  const common = f.traces({ channel: 'common' }), agy = f.traces({ channel: 'antigravity' })
  assert.equal(common.length, 1)
  assert.equal(agy.length, 1)
  assert.deepEqual(f.cli('status'), { optedIn: false })
  f.hook({ prompt: '세션의 상태를 확인해 줘' })
  assert.deepEqual(f.traces(), [])
  assert.deepEqual(f.cli('on'), { optedIn: true })
  assert.deepEqual(f.cli('status', { CLAUDE_SESSION_ID: f.sessionId, EGDESK_DEV_WIKI_CLAUDE_SESSION: undefined }), { optedIn: true })
  f.hook()
  assert.equal(f.traces().length, 1)
  assert.equal(f.traces()[0].route, 'local')
  assert.ok(f.traces()[0].editions.length)
  assert.deepEqual(f.cli('show', { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'd'.repeat(64) }).entries, [])
  assert.deepEqual(f.cli('show', { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: '' }), unavailable)
  assert.deepEqual(f.cli('off'), { optedIn: false })
  f.cli('on')
  assert.deepEqual(f.traces(), [])
  f.hook({ source: 'clear' }, {}, 'SessionStart')
  assert.deepEqual(f.cli('status'), { optedIn: false })
  assert.deepEqual(f.traces({ channel: 'common' }), common)
  assert.deepEqual(f.traces({ channel: 'antigravity' }), agy)
  const db = new DatabaseSync(storagePaths(f.env).indexPath, { readOnly: true })
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_editions').get().n, 2) } finally { db.close() }
})

test('직접 질문과 일치하는 프로필과 세션만 준비한다. 중계와 인용은 판을 남기지 않는다', () => {
  const f = fixture()
  f.cli('on')
  for (const fields of [{ senderThreadId: 'sender' }, { agent_id: 'worker' }, { isScheduled: true }, { isMeta: true },
    { source: 'MODEL' }, { truncated_fields: ['prompt'] }, { isCompactSummary: true }, { assistant_citations: [] },
    { prompt: '> ' + question }, { prompt: '예약: ' + question }, { prompt: '자동 이벤트: ' + question },
    { prompt: '[T3 Code: the agent in T3 thread "fixture" sent this message, not the user.]\n' + question },
    { prompt: fakeSecrets().openai }, { turnId: 'a', turn_id: 'b' }, { sessionId: 'other' },
    { transcript_path: path.join(f.dir, 'other.jsonl') }, { hook_event_name: 'SessionStart' }]) f.hook(fields)
  for (const extra of [{ EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: '' }, { CLAUDE_SESSION_ID: 'another' },
    { CLAUDE_PROJECT_DIR: f.dir }, { EGDESK_DEV_WIKI_HOOKS: 'off' }]) f.hook({}, extra)
  assert.deepEqual(f.traces(), [])
  assert.deepEqual(f.traces({ channel: 'common' }), [])
  f.hook({}, { CLAUDE_PROJECT_DIR: undefined })
  const [trace] = f.traces()
  assert.equal(f.traces().length, 1)
  assert.equal(trace.turnHash, f.digest('turn', 'unbound:' + trace.serial))
})

test('실제 형식의 첨부에서 지문, 쪽과 판을 출력 순서로 확인하며 비공개 문구를 남기지 않는다', () => {
  const f = fixture()
  f.cli('on')
  const input = f.user(iso(Date.now() - 100))
  const rows = [input]
  for (const type of ['environment', 'model', 'language', 'deferred_tools_delta', 'agent_listing_delta',
    'mcp_instructions_delta', 'skill_listing', 'auto_mode']) {
    rows.push({ type: 'attachment', timestamp: iso(Date.parse(input.timestamp) - 1), uuid: type, parentUuid: rows.at(-1).uuid,
      cwd: f.root, sessionId: f.sessionId, isSidechain: false, userType: 'external', attachment: { type } })
  }
  fs.writeFileSync(f.file, jsonl(rows))
  const text = f.hook()
  const [trace] = f.traces()
  const ids = [...text.matchAll(/^## .+ \[([^,\]]+), \d+판\]$/gm)].map(match => match[1])
  assert.ok(ids.length > 1)
  assert.deepEqual(trace.editions, f.db(store => {
    const pages = store.listPages()
    return ids.map(id => {
      const { title, body, rev, stale } = pages.find(page => page.id === id)
      return { pageHash: f.digest('page', id), editionHash: f.digest('edition', [id, rev, title, body]), rev, stale }
    })
  }))
  assert.equal(trace.included, ids.length)
  assert.equal(trace.cursor, Buffer.byteLength(jsonl(rows)))
  assert.equal(trace.promptHash, f.digest('prompt', question))
  assert.equal(trace.textHash, f.digest('context', text))
  assert.equal(f.traces({ includeEditions: false })[0].editions, undefined)
  const [prepared] = f.cli('show').entries
  assert.equal(prepared.status, 'prepared')
  assert.equal(prepared.editions, undefined)
  const block = f.attachment(iso(Date.now()), rows.at(-1).uuid, text)
  const secret = fakeSecrets().github
  rows.push(block, { type: 'assistant', message: { role: 'assistant', content: secret + text } })
  fs.writeFileSync(f.file, jsonl(rows))
  const shown = f.cli('show')
  assert.deepEqual(shown, { status: 'available', hostAvailable: true, trimmed: false, provider: 'claude',
    entries: [{ ...prepared, status: 'matched', submittedAt: input.timestamp, receivedAt: block.timestamp,
      hookReceipt: true, editions: trace.editions.map(({ rev, stale }) => ({ rev, stale })) }] })
  assert.equal(fs.readFileSync(f.file, 'utf8'), jsonl(rows))
  for (const value of [secret, question, text, f.file, f.scope, f.sessionId, trace.promptHash, trace.textHash, ...ids])
    assert.ok(!JSON.stringify(shown).includes(value))
  for (const value of [question, secret]) assert.equal(bytesContain(f.env.EGDESK_DATA_DIR, value), false)
  f.hook()
  assert.equal(f.traces()[0].included, 0)
  assert.equal(f.traces()[0].editions, undefined)
  const db = new DatabaseSync(storagePaths(f.env).indexPath)
  try { db.prepare('UPDATE session_prompt_editions SET binding_hash = ?').run('0'.repeat(64)) } finally { db.close() }
  const changed = claudePromptTrace(f).entries.at(-1)
  assert.equal(changed.hookReceipt, true)
  assert.equal(changed.editions, undefined)
})

test('표시용 래퍼, 시작 훅, 중계, 도구, 시각과 출처가 다른 첨부를 수신으로 오인하지 않는다', () => {
  const f = fixture()
  f.cli('on')
  const text = f.hook({ prompt_id: 'prompt-input' })
  const traces = f.traces()
  const [trace] = traces
  const input = f.user(trace.at)
  const block = f.attachment(iso(Date.now()), input.uuid, text)
  const match = (rows, extra) => matchClaudeReceipts({ ...f, traces, transcript: jsonl(rows), now: Date.now(), ...extra })
  const [prepared] = match([])
  assert.equal(match([input, block])[0].hookReceipt, true)
  const change = fields => ({ ...block, attachment: { ...block.attachment, ...fields } })
  assert.equal(match([input, change({ content: ['다른 훅', text] })])[0].hookReceipt, true)
  for (const fields of [{ role: 'assistant' }, { sessionId: 'other' }, { cwd: f.dir }, { isSidechain: true }, { isMeta: true },
    { source: 'MODEL' }, { senderThreadId: 'forwarder' }, { agentId: 'worker' }, { isScheduled: true }, { promptSource: 'agent' },
    { userType: 'other' }, { rootConversationId: 'other' }, { isCompactSummary: true }, { rowSource: 'other' },
    { turnPromptId: 'another' }, { promptId: 'another', turnPromptId: 'another' }, { truncated_fields: ['content'] },
    { promptId: 'unbound:1', turnPromptId: 'unbound:1' },
    { message: { role: 'user', content: question, truncated: true } }, { message: { role: 'assistant', content: question } },
    { message: { role: 'user', content: [{ type: 'tool_result', text: question }] } }, { timestamp: iso(Date.now() + 5000) },
    { timestamp: iso(Date.parse(trace.at) + 1) }, { timestamp: trace.at.slice(0, 19) + 'Z' }, { timestamp: iso(Date.now() - 700_000) }])
    assert.deepEqual(match([{ ...input, ...fields }, block]), [prepared])
  for (const fields of [{ sessionId: 'other' }, { cwd: f.dir }, { parentUuid: 'other' }, { uuid: input.uuid },
    { renderedRole: 'assistant' }, { source: 'MODEL' }, { promptId: 'other' }, { hookEventName: 'SessionStart' },
    { role: 'assistant' }, { agent_id: 'worker' }, { isSidechain: true }, { truncated: true }, { attachment: undefined },
    { type: 'assistant' }, { type: 'system', hookAdditionalContext: text }, { timestamp: iso(Date.parse(input.timestamp) - 1) },
    { timestamp: iso(Date.now() + 5000) }, { timestamp: trace.at.slice(0, 19) + 'Z' }])
    assert.deepEqual(match([input, { ...block, ...fields }]), [prepared])
  for (const fields of [{ type: 'hook_success', stdout: text }, { hookEvent: 'SessionStart' }, { hookName: 'PreToolUse' },
    { sessionId: 'other' }, { cwd: f.dir }, { role: 'assistant' }, { content: [text, text] }, { content: [text + '!'] }, { content: [block.rendered[0].content] },
    { content: text }, { isStartup: true }, { truncatedFields: ['content'] }, { isDelegated: true }])
    assert.deepEqual(match([input, change(fields)]), [prepared])
  const assistant = { type: 'assistant', message: { role: 'assistant', content: text } }
  for (const rows of [[input, assistant, block], [input, f.user(input.timestamp, 'other'), block],
    [input, block, input, block], [block, input], [input, { ...block, attachment: { type: 'hook_success' } }, block]])
    assert.deepEqual(match(rows), [prepared])
  assert.deepEqual(match([], { transcript: jsonl([input]) + '{bad}\n' + jsonl([block]) }), [prepared])
  assert.deepEqual(match([input, block], { traces: [trace, trace] }), [prepared, prepared])
  // An old cursor is only a hint when the hook supplied a native prompt ID.
  const moved = { ...trace, cursor: 1 }
  assert.equal(match([input, block], { traces: [moved] })[0].hookReceipt, true)
  const local = { ...moved, turnHash: f.digest('turn', 'local:' + trace.serial) }
  assert.deepEqual(match([input, block], { traces: [local] }), [prepared])
  const position = Buffer.byteLength(jsonl([input]))
  assert.equal(match([input, block], { traces: [{ ...local, cursor: position }] })[0].hookReceipt, true)
  assert.deepEqual(match([input, block], { traces: [{ ...trace, cursor: position, turnHash: f.digest('turn', 'other') }] }), [prepared])
  for (const prompt of ['[T3 Code: agent forwarded this message, not the user.]\n' + question, '> ' + question,
    '인용: ' + question, '<system-reminder>' + question, '<teammate-message>' + question, '예약: ' + question]) {
    const changed = { ...input, message: { role: 'user', content: prompt } }
    assert.deepEqual(match([changed, block], { traces: [{ ...trace, promptHash: f.digest('prompt', prompt) }] }), [prepared])
  }
})

test('T3 봉투로 온 직접 질문은 원문 지문으로 대조하고 봉투 속 예약, 중계, 인용은 준비와 대조에서 모두 뺀다', () => {
  const f = fixture()
  f.cli('on')
  const relayed = ['[T3 Code: scheduled task "점검" sent this prompt, not the user typing in this chat.]\n' + question,
    '[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\n' + question,
    'Delegated task fixture [completed]:\n' + question,
    '[assistant-quote-1]\n<assistant_citations>' + question + '</assistant_citations>',
    '"' + question + '"', '> ' + question, '<teammate-message>' + question, '',
    ...['[T3 Code: custom]', '［T3 Code: custom］', '[T3  Code: custom]', '[T3\tCode: custom]', '[T3\u200b Code: custom]'].map(label => label + '\n' + question)]
  const raw = t3Envelope(question)
  const text = f.hook({ prompt: raw, prompt_id: 'prompt-input' })
  const [trace] = f.traces()
  for (const body of relayed) f.hook({ prompt: t3Envelope(body), prompt_id: 'prompt-relayed' })
  assert.deepEqual(f.traces(), [trace])
  assert.equal(trace.promptHash, f.digest('prompt', raw))
  assert.ok(trace.editions.length)
  const framed = content => ({ ...f.user(trace.at), message: { role: 'user', content } })
  const block = f.attachment(iso(Date.now()), 'input', text)
  fs.writeFileSync(f.file, jsonl([framed(raw), block]))
  const [matched] = f.cli('show').entries
  assert.equal(matched.status, 'matched')
  assert.equal(matched.hookReceipt, true)
  assert.equal(matched.editions.length, trace.included)
  const match = (content, promptHash) => matchClaudeReceipts({ ...f, traces: [{ ...trace, promptHash }],
    transcript: jsonl([framed(content), block]), now: Date.now() })[0].status
  assert.equal(match(raw, f.digest('prompt', raw)), 'matched')
  assert.equal(match(question, f.digest('prompt', raw)), 'prepared')
  assert.equal(match(raw, f.digest('prompt', question)), 'prepared')
  for (const body of relayed) {
    for (const content of [body, t3Envelope(body)]) assert.equal(match(content, f.digest('prompt', content)), 'prepared', content)
  }
  // A person's own reply below a quotation is still a direct question.
  const reply = '> 앞선 답\n\n' + question
  for (const content of [reply, t3Envelope(reply)]) assert.equal(match(content, f.digest('prompt', content)), 'matched')
})

test('세션 번호와 단일 소유 파일을 확인하고 다른 위치와 심볼릭 링크, 하드 링크를 거절한다', () => {
  const f = fixture()
  f.cli('on')
  for (const sessionId of ['../outside', 'a/b', 'other.session', 'some session', fakeSecrets().github]) {
    f.db(store => store.setClaudePromptOptIn(sessionId, true))
    assert.deepEqual(claudePromptTrace({ ...f, sessionId }), unavailable)
    assert.equal(claudeTranscriptPath(f.env, sessionId, f.root), undefined)
  }
  const available = () => claudePromptTrace(f).hostAvailable
  assert.equal(available(), false)
  const other = path.join(f.dir, 'another.jsonl')
  fs.writeFileSync(other, '')
  fs.symlinkSync(other, f.file)
  assert.equal(available(), false)
  fs.unlinkSync(f.file)
  fs.linkSync(other, f.file)
  assert.equal(available(), false)
  fs.unlinkSync(other)
  assert.equal(available(), true)
  const folder = path.dirname(f.file), alternate = path.join(f.dir, 'moved')
  fs.renameSync(folder, alternate)
  fs.symlinkSync(alternate, folder, 'dir')
  assert.equal(available(), false)
  assert.deepEqual(claudePromptTrace({ ...f, root: f.dir }), unavailable)
})

test('개행 없는 마지막 JSON은 보류하고 앞의 수신은 손상된 UTF-8 꼬리와 분리한다', () => {
  const f = fixture()
  f.cli('on')
  fs.writeFileSync(f.file, '')
  const text = f.hook()
  const input = f.user(f.traces()[0].at)
  const block = f.attachment(iso(Date.now()), input.uuid, text)
  const rows = jsonl([input, block])
  fs.writeFileSync(f.file, rows.slice(0, -1))
  assert.equal(claudePromptTrace(f).entries[0].status, 'prepared')
  fs.appendFileSync(f.file, Buffer.from([10, 0xe3]))
  assert.equal(claudePromptTrace(f).entries[0].status, 'matched')
  fs.appendFileSync(f.file, '\n')
  assert.equal(claudePromptTrace(f).hostAvailable, false)
})

// The clock is under test control. Only synthetic prompts and editions
// enter the fixture index. File order follows request serials.
function deliveries(f, scenario) {
  const start = Date.now() - 3_600_000
  const rows = []
  let now = start
  f.db(store => {
    store.setClaudePromptOptIn(f.sessionId, true)
    scenario((pages, { at = rows.length * 1000 + 100, received = at + 30, submit = at - 10, duration = 10, deliver = true } = {}) => {
      now = start + at
      const serial = store.beginPrompt(f.sessionId, 'claude')
      const text = '시험 문구 ' + serial
      const input = f.user(iso(start + submit), 'input-' + serial)
      const editions = pages.map(([id, rev, stale = false, printed = rev]) => ({ pageHash: f.digest('page', id), rev,
        editionHash: f.digest('edition', [id, printed, '제목', '본문']), stale }))
      now += duration
      assert.ok(store.recordPromptTrace(f.sessionId, f.scope, { ...stages, serial, turnId: input.promptId,
        promptHash: f.digest('prompt', question), textHash: f.digest('context', text),
        selected: pages.length, included: pages.length, ...(pages.length ? { editions } : {}) }, 'claude'))
      rows.push(input)
      if (deliver) rows.push(f.attachment(iso(start + received), input.uuid, text))
      return { submittedAt: input.timestamp, receivedAt: iso(start + received) }
    })
  }, () => now)
  fs.writeFileSync(f.file, jsonl(rows))
  return rows
}

test('질문 순서와 출력 순번으로 같은 쪽의 직전 수신을 연결하고 입력 배열은 그대로 둔다', () => {
  const f = fixture()
  let first, second
  const rows = deliveries(f, ask => {
    first = ask([['a', 1], ['b', 2, true]])
    ask([['b', 3]], { deliver: false })
    second = ask([['b', 3]])
    ask([['b', 3], ['a', 2], ['c', 1]])
  })
  const { entries } = claudePromptTrace(f)
  assert.deepEqual(entries.map(row => row.editions), [
    [{ rev: 3, stale: false, prior: { ...second, slot: 1 } }, { rev: 2, stale: false, prior: { ...first, slot: 1 } },
      { rev: 1, stale: false }],
    [{ rev: 3, stale: false, prior: { ...first, slot: 2 } }], undefined, [{ rev: 1, stale: false }, { rev: 2, stale: true }],
  ])
  const [d, c, b, a] = f.traces()
  for (const traces of [[a, b, c, d], [c, a, d, b], [b, d, c, a]]) {
    const original = structuredClone(traces)
    assert.deepEqual(matchClaudeReceipts({ ...f, traces, transcript: jsonl(rows), now: Date.now() }), entries)
    assert.deepEqual(traces, original)
  }
})

test('4,2,3,1 시계 역전과 겹치는 제출은 충돌한 판만 보류하며 자기 자신이나 뒤로 연결하지 않는다', () => {
  const f = fixture()
  let first
  deliveries(f, ask => {
    first = ask([['a', 1], ['b', 1]], { at: 100 })
    ask([['a', 2]], { at: 300 })
    ask([['a', 3]], { at: 200 })
    ask([['a', 4], ['b', 2]], { at: 400 })
  })
  const { entries } = claudePromptTrace(f)
  assert.ok(entries.every(row => row.hookReceipt))
  assert.deepEqual(entries.map(row => row.editions[0].rev), [4, 2, 3, 1])
  assert.ok(entries.every(row => !row.editions[0].prior))
  assert.deepEqual(entries[0].editions[1].prior, { ...first, slot: 2 })
  for (const [received, submit, linked] of [[219, 220, true], [220, 220, false], [221, 220, false], [225, 225, false]]) {
    const current = fixture()
    deliveries(current, ask => {
      ask([['a', 1]], { at: 100, received })
      ask([['a', 2]], { at: 230, submit })
    })
    const [latest, older] = claudePromptTrace(current).entries
    assert.equal(!!latest.editions[0].prior, linked)
    assert.equal(older.editions[0].prior, undefined)
  }
})

test('같은 제출 시각이나 판과 지문의 불일치를 넘어 더 옛 판을 연결하지 않는다', () => {
  const f = fixture()
  deliveries(f, ask => {
    ask([['a', 1]])
    ask([['a', 2]])
    ask([['a', 2, false, 3]])
    ask([['b', 1]], { at: 7000, submit: 6990, received: 7060 })
    ask([['b', 2]], { at: 7020, submit: 6990, received: 7060 })
  })
  assert.deepEqual(claudePromptTrace(f).entries.map(row => !!row.editions[0].prior), [false, false, false, true, false])
})

test('기록의 단계 역전, 중복 식별자와 끊긴 부모 연결은 앞선 수신도 확정하지 않는다', () => {
  const f = fixture()
  const [user, hook, next, last] = deliveries(f, ask => { ask([['a', 1]]); ask([['b', 2]]) })
  const inspect = rows => {
    fs.writeFileSync(f.file, jsonl(rows))
    const { hostAvailable, entries } = claudePromptTrace(f)
    return [hostAvailable, ...entries.map(row => row.status)]
  }
  assert.deepEqual(inspect([user, hook, next, last]), [true, 'matched', 'matched'])
  for (const rows of [[user, hook, next, { ...last, parentUuid: user.uuid }], [user, hook, next, { ...last, uuid: hook.uuid }],
    [user, hook, { ...next, step_index: 3 }, { ...last, step_index: 3 }], [user, hook, { ...next, step: 2 }, { ...last, step: 1 }],
    [user, hook, { ...next, turnPosition: { turnIndex: 2, promptIndex: 0 } }, last, { ...user, uuid: 'back',
      turnPosition: { turnIndex: 1, promptIndex: 0 } }]])
    assert.deepEqual(inspect(rows), [false, 'prepared', 'prepared'])
})

test('색인의 32건 보관 한도와 호스트의 16 MiB 읽기 창은 독립이다', () => {
  const f = fixture()
  const rows = deliveries(f, ask => { for (let i = 0; i < 33; ++i) ask([['a', i + 1]]) })
  const flags = () => {
    const { hostAvailable, trimmed, entries } = claudePromptTrace(f)
    return [hostAvailable, trimmed, entries.length, entries.filter(row => row.hookReceipt).length]
  }
  assert.deepEqual(flags(), [true, false, 32, 32])
  fs.writeFileSync(f.file, Buffer.alloc(16 * 1024 * 1024, 0x20))
  fs.appendFileSync(f.file, '\n' + jsonl(rows))
  assert.deepEqual(flags(), [true, true, 32, 32])
  fs.writeFileSync(f.file, '')
  assert.deepEqual(flags(), [true, false, 32, 0])
  fs.unlinkSync(f.file)
  assert.deepEqual(flags(), [false, false, 32, 0])
})

test('재검사 때 대화의 준비, 기록 파일, 동의 또는 프로필이 달라지면 내보내지 않는다', () => {
  const f = fixture()
  deliveries(f, ask => ask([['a', 1]]))
  const snapshot = () => {
    let validate
    const trace = claudePromptTrace({ ...f, onValidate: fn => { validate = fn } })
    assert.equal(trace.status, 'available')
    assert.equal(validate(), true)
    return validate
  }
  const file = snapshot()
  fs.appendFileSync(f.file, jsonl([{ type: 'assistant' }]))
  assert.equal(file(), false)
  const added = snapshot()
  f.hook()
  assert.equal(added(), false)
  const profile = snapshot()
  f.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE = 'd'.repeat(64)
  assert.equal(profile(), false)
  f.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE = 'c'.repeat(64)
  const revoked = snapshot()
  f.cli('off')
  assert.equal(revoked(), false)
})

function readerFixture() {
  const f = fixture()
  const profiles = f.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR
  const folder = path.join(profiles, f.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const workspace = capabilityWorkspace(f.root)
  const graph = { schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [],
    wikiWorkspaces: [workspace], privateText: 'private-envelope' }
  const plan = planCapabilityChange(graph, { provider: 'nodejs', target: 'node', feature: 'runtime', version: '24.7.3',
    environment: 'session', aspect: 'presence', kind: 'observation', source: 'runtime', layer: 'virtual', state: 'yes',
    timeSlice: 'present', sourceHash: 'd'.repeat(64), at: iso(Date.now() - 7_200_000) }, workspace)
  for (const { collection, record } of plan.added) graph[collection].push(record)
  const ontology = openOntologyStore({ dbPath: path.join(folder, 'ontology.sqlite') })
  try { ontology.importGraph(graph) } finally { ontology.close() }
  // A single millisecond can contain both submission and preparation.
  // This boundary also works in an older reader with Codex clock rules.
  deliveries(f, ask => {
    ask([['a', 1], ['b', 2]], { at: 100, submit: 100, duration: 0 })
    ask([['b', 3, true]], { at: 200, submit: 200, duration: 0 })
  })
  const secret = fakeSecrets().google
  fs.appendFileSync(f.file, jsonl([{ type: 'assistant', message: { role: 'assistant', content: '비공개 답변 ' + secret } }]))
  const watched = () => [f.env.EGDESK_DATA_DIR, profiles, f.env.HOME].flatMap(base =>
    fs.readdirSync(base, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
      .map(e => path.join(e.parentPath, e.name))).sort().map(file => [file, fs.readFileSync(file)])
  const privateCheck = text => {
    for (const canary of [f.dir, workspace, plan.id, secret, f.sessionId, f.scope, question, '비공개 답변', '시험 문구',
      'private-envelope', 'editionHash', 'pageHash', '.sqlite']) assert.ok(!text.includes(canary))
    assert.doesNotMatch(text, /[a-f0-9]{32}/)
  }
  const run = (args, extra) => {
    const before = watched()
    const result = spawnSync(WRAPPER, ['claude-trace', ...args], { cwd: f.root, env: { ...f.env, ...extra }, encoding: 'utf8' })
    assert.ifError(result.error)
    assert.deepEqual(watched(), before)
    privateCheck(result.stdout + result.stderr)
    return result
  }
  const refuse = (reason, args, extra) => {
    const result = run(['reader', ...args], extra)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, reason)
  }
  return { ...f, folder, run, refuse, privateCheck, copy: path.join(f.dir, 'copy.html') }
}

test('claude-trace status, show, reader는 DB와 기록을 변경하지 않고 본인 전용 사본에 확인한 판만 담는다', () => {
  const f = readerFixture()
  assert.equal(JSON.parse(f.run(['status']).stdout).optedIn, true)
  const trace = JSON.parse(f.run(['show']).stdout)
  const result = f.run(['reader', f.copy])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { status: 'saved', count: 2 })
  const stat = fs.lstatSync(f.copy)
  assert.ok(stat.isFile())
  assert.equal(stat.mode & 0o777, 0o600)
  assert.equal(stat.uid, process.getuid())
  const html = fs.readFileSync(f.copy, 'utf8')
  f.privateCheck(html)
  assert.ok(html.startsWith('<!doctype html>') && html.includes('이 대화 · 개인용 사본') && html.includes('Node.js 24.7.3'))
  const data = JSON.parse(html.match(/,null,null,(?:true|false),(\{.*?\}),function mountConversationTrace\(/)[1])
  assert.equal(data.provider, 'claude')
  assert.equal(data.hostAvailable, true)
  assert.deepEqual(data.entries.map(row => row.editions), [[{ rev: 3, stale: true, prior: { index: 1, slot: 1 } }],
    [{ rev: 1, stale: false }, { rev: 2, stale: false }]])
  assert.deepEqual(data.entries.map(row => [row.submit, row.received]), trace.entries.map(row =>
    [Date.parse(row.submittedAt), Date.parse(row.receivedAt)]))
  assert.ok(data.entries.every(row => row.hookReceipt && !row.following && !row.output && !row.cited))
  f.refuse(/새 파일/, [f.copy])
  assert.equal(fs.readFileSync(f.copy, 'utf8'), html)
})

test('claude-trace reader는 경로 우회, 링크, 읽기 전용, 동의나 공개 구성이 없는 요청을 거절한다', () => {
  const f = readerFixture()
  const real = path.join(f.dir, 'real'), alias = path.join(f.dir, 'alias'), link = path.join(real, 'link.html')
  fs.mkdirSync(real)
  fs.symlinkSync(real, alias, 'dir')
  fs.symlinkSync(f.copy, link)
  for (const args of [[], ['local.html'], [f.copy + '.txt'], [f.copy, 'extra']]) f.refuse(/reader <절대경로\.html>/, args)
  for (const dest of [path.join(alias, 'file.html'), real + '/../copy.html', alias + '/../copy.html']) f.refuse(/실제 폴더/, [dest])
  f.refuse(/새 파일/, [link])
  assert.equal(fs.readlinkSync(link), f.copy)
  assert.deepEqual(fs.readdirSync(real), ['link.html'])
  f.refuse(/읽기 전용/, [f.copy], { EGDESK_DEV_WIKI_READONLY: 'on' })
  f.refuse(/대화 번호/, [f.copy], { EGDESK_DEV_WIKI_CLAUDE_SESSION: '../other' })
  f.refuse(/대화 번호/, [f.copy], { CLAUDE_SESSION_ID: 'other' })
  f.refuse(/대화 번호/, [f.copy], { CLAUDE_CODE_SESSION_ID: 'other', CLAUDE_SESSION_ID: f.sessionId })
  f.refuse(/동의/, [f.copy], { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: '' })
  f.refuse(/동의/, [f.copy], { EGDESK_DEV_WIKI_CLAUDE_SESSION: 'other' })
  f.cli('off')
  f.refuse(/동의/, [f.copy])
  f.cli('on')
  fs.renameSync(f.folder, path.join(f.dir, 'moved'))
  f.refuse(/공개 구성/, [f.copy])
  assert.equal(fs.existsSync(f.copy), false)
})

test('claude-config는 작업 사본에서 본 저장소 래퍼와 고정 프로필을 지정하고 fork 및 T3 위임을 포함한다', () => {
  const { dir, env, root, plugin, addWorktree } = installed()
  const tree = addWorktree('linked')
  const wrapper = path.join(tree, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki')
  const folder = path.join(dir, 'profiles with spaces'), profile = 'd'.repeat(64)
  const options = { cwd: tree, env: { ...env, EGDESK_DEV_WIKI_ONTOLOGY_DIR: folder,
    EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile }, encoding: 'utf8' }
  const template = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks/hooks.json'), 'utf8'))
  const { hooks } = JSON.parse(execFileSync(wrapper, ['claude-config', '--with-ontology'], options))
  assert.deepEqual(Object.keys(hooks), Object.keys(template.hooks))
  for (const [event, groups] of Object.entries(hooks)) {
    assert.equal(groups[0].matcher, template.hooks[event][0].matcher)
    assert.equal(groups[0].hooks[0].command, '/usr/bin/env EGDESK_DEV_WIKI_ONTOLOGY_DIR="' + folder +
      '" EGDESK_DEV_WIKI_ONTOLOGY_PROFILE=' + profile + ' "' + path.join(plugin, 'bin/egdesk-dev-wiki') + '" hook ' + event)
  }
  assert.match('fork', new RegExp('^(' + hooks.SessionStart[0].matcher + ')$'))
  // Use the expression exactly as the host receives it, without adding anchors.
  const matcher = new RegExp(hooks.PreToolUse[0].matcher)
  for (const tool of ['Read', 'Agent', 'Task', 'mcp__t3_code_direct__delegate_task', 'mcp__t3_code__t3_thread_send',
    'mcp__t3_code_direct.delegate_task', 'mcp__t3_code.t3_thread_send', 'mcp__t3-code__delegate_task',
    'mcp__t3-code__t3_thread_send', 'mcp__t3-code__create_threads', 'mcp__t3-code__t3_thread_launch', 'mcp__t3-code__tool_call']) assert.match(tool, matcher)
  for (const tool of ['ListAgents', 'TaskCreate', 'ReadNotifications', 'mcp__t3_code_directXdelegate_task',
    'mcp__t3-code__t3_thread_send_extra', 'mcp__t3-code__create_threads_extra', 'other_mcp__t3-code__delegate_task', 'mcp__t3-code__tool_call_extra', 'mcp__t3-code__tool_search', 'mcp__other__tool_call']) assert.doesNotMatch(tool, matcher)
  assert.doesNotMatch(execFileSync(wrapper, ['claude-config'], options), /CLAUDE_PLUGIN_ROOT|ONTOLOGY_PROFILE/)
  assert.equal(spawnSync(wrapper, ['claude-config', '--with-ontology'], { cwd: root, env }).status, 1)
  const standalone = { ...options, env: { ...options.env, EGDESK_DEV_WIKI_CLAUDE_SESSION: 'standalone' } }
  execFileSync(wrapper, ['claude-trace', 'on'], standalone)
  const missing = spawnSync(wrapper, ['claude-trace', 'reader', path.join(dir, 'standalone.html')], standalone)
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /개인용 대화 리더/)
  assert.ok(!missing.stderr.includes(dir))
  const usage = spawnSync(wrapper, [], options)
  assert.equal(usage.status, 2)
  for (const token of ['claude-config', 'CLAUDE_CODE_SESSION_ID', 'claude-trace on|off|status|show', 'claude-trace reader <절대경로.html>'])
    assert.ok(usage.stderr.includes(token))
})

test('reader는 그리는 도중 기록이 바뀌면 이미 만든 HTML도 저장하지 않는다', () => {
  const f = readerFixture()
  // The fixture host appends one record between comparison and export.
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
    path.join(PLUGIN_ROOT, 'bin/egdesk-dev-wiki.mjs'), 'claude-trace', 'reader', f.copy],
  { cwd: f.root, env: { ...f.env, FIXTURE_LOG: f.file }, encoding: 'utf8' })
  assert.equal(fs.statSync(f.file).size, before + 3)
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /저장 전에/)
  assert.equal(fs.existsSync(f.copy), false)
})

test('준비 전 제출을 누락한 사본을 저장 성공으로 알리지 않는다', () => {
  const f = readerFixture()
  const rows = fs.readFileSync(f.file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  for (const row of rows) if (row.type === 'user') row.timestamp = iso(Date.parse(row.timestamp) - 10)
  fs.writeFileSync(f.file, jsonl(rows))
  const { entries } = claudePromptTrace(f)
  assert.ok(entries.length === 2 && entries.every(row => row.submittedAt < row.preparedAt && row.hookReceipt))
  const result = f.run(['reader', f.copy])
  // A checkout with the older renderer must refuse, never adjust the clock.
  if (result.status === 1) {
    assert.match(result.stderr, /제출 시각/)
    assert.equal(fs.existsSync(f.copy), false)
    return
  }
  assert.equal(result.status, 0)
  const html = fs.readFileSync(f.copy, 'utf8')
  const data = JSON.parse(html.match(/,null,null,(?:true|false),(\{.*?\}),function mountConversationTrace\(/)[1])
  assert.deepEqual(data.entries.map(row => [row.submit, row.prepared]), entries.map(row =>
    [Date.parse(row.submittedAt), Date.parse(row.preparedAt)]))
  assert.deepEqual(data.entries[0].editions[0].prior, { index: 1, slot: 1 })
})

test('두 번째 질문과 재개 뒤에 늦게 기록된 큐와 경로 행이 있어도 호스트 요청 번호로 대조한다', () => {
  const f = fixture()
  f.cli('on')
  fs.writeFileSync(f.file, '')
  const prompts = [question, '사이드 독에 카드를 고정하면 크기가 이상해', '브리핑 원칙과 캔버스 설계 도구를 알려줘']
  for (const [i, prompt] of prompts.entries()) {
    if (i === 2) f.hook({ source: 'resume' }, {}, 'SessionStart')
    const input = f.user(iso(Date.now() - 10), 'input-' + i)
    input.message.content = prompt
    const cursor = fs.statSync(f.file).size
    const text = f.hook({ prompt, prompt_id: input.promptId })
    assert.ok(text, '대조할 실제 출력이 필요함')
    const prefix = i === 0 ? '' : jsonl([{ type: 'queue-operation', operation: 'dequeue' },
      { type: 'api-request-route', detail: 'x'.repeat(125 * i) }])
    const block = f.attachment(iso(Date.now()), input.uuid, text)
    fs.appendFileSync(f.file, prefix + jsonl([input, block]))
    const [latest] = f.traces()
    assert.equal(latest.turnHash, f.digest('turn', input.promptId))
    if (i) {
      // Older preparations may have saved the exact file size at hook time.
      const traces = [{ ...latest, cursor }]
      const transcript = fs.readFileSync(f.file, 'utf8')
      assert.equal(matchClaudeReceipts({ ...f, traces, transcript, now: Date.now() })[0].status, 'matched')
    }
  }
  const { entries } = f.cli('show')
  assert.equal(entries.length, 3)
  assert.ok(entries.every(entry => entry.hookReceipt))
})

test('파일 참조와 다음 턴 메타데이터는 외부 사용자 본선의 연속된 첨부만 통과한다', () => {
  const f = fixture()
  const [first, firstHook, next, nextHook] = deliveries(f, ask => { ask([['a', 1]]); ask([['b', 1]]) })
  first.message.content = '@AGENTS.md ' + question
  const chain = (input, hook, types) => {
    const rows = [input]
    for (const type of types) rows.push({ type: 'attachment', timestamp: input.timestamp, sessionId: f.sessionId, cwd: f.root,
      uuid: input.uuid + '-' + type, parentUuid: rows.at(-1).uuid, userType: 'external', isSidechain: false, attachment: { type } })
    return [...rows, { ...hook, parentUuid: rows.at(-1).uuid }]
  }
  const firstRows = chain(first, firstHook, ['file', 'ultra_effort_enter', 'workflow_keyword_request'])
  const nextRows = chain(next, nextHook, ['total_tokens_reminder', 'task_reminder', 'date_change', 'edited_text_file'])
  const traces = f.traces()
  traces[1].promptHash = f.digest('prompt', first.message.content)
  const match = rows => matchClaudeReceipts({ ...f, traces, transcript: jsonl(rows), now: Date.now() }).map(e => e.status)
  assert.deepEqual(match([...firstRows, ...nextRows]), ['matched', 'matched'])
  assert.deepEqual(match([{ ...first, message: { role: 'user', content: question } }, ...firstRows.slice(1)]), ['prepared', 'prepared'])
  const [input, file, ...rest] = firstRows
  for (const type of ['hook_success', 'hook_additional_context', 'hook_error', 'queued_command', 'command_queue', 'queue-operation', '', null]) {
    assert.deepEqual(match([input, { ...file, attachment: { type } }, ...rest]), ['prepared', 'prepared'])
  }
  for (const fields of [{ userType: undefined }, { isSidechain: undefined }, { userType: 'internal' }, { isSidechain: true }, { hookEventName: 'SessionStart' },
    { parentUuid: 'broken' }, { cwd: f.dir }, { sessionId: 'other' }, { isMeta: true }, { senderThreadId: 'worker' },
    { attachment: { type: 'file', truncated: true } }, { attachment: { type: 'file', hookEvent: 'SessionStart' } }])
    assert.deepEqual(match([input, { ...file, ...fields }, ...rest]), ['prepared', 'prepared'])
})

test('CLI의 typed 직접 입력만 추가로 인정하고 기록 재생과 시스템 입력은 제외한다', () => {
  const f = fixture()
  const [user, hook] = deliveries(f, ask => ask([['a', 1]]))
  const input = { ...user, entrypoint: 'cli', promptSource: 'typed', turnOrigin: 'human' }
  const traces = f.traces()
  const match = fields => matchClaudeReceipts({ ...f, traces, transcript: jsonl([{ ...input, ...fields }, hook]), now: Date.now() })[0]
  assert.equal(match({}).hookReceipt, true)
  for (const fields of [{ promptSource: 'system' }, { rowSource: 'recorded' }, { rowSource: 'harness' }, { turnOrigin: 'typed' }])
    assert.equal(match(fields).status, 'prepared')
})

test('압축 경계가 같은 대화와 폴더에 속할 때만 턴 순번을 다시 센다', () => {
  const f = fixture()
  const [first, firstHook, next, nextHook] = deliveries(f, ask => { ask([['a', 1]]); ask([['a', 2]]) })
  first.turnPosition = { turnIndex: 4, promptIndex: 0 }
  const boundary = { type: 'system', subtype: 'compact_boundary', sessionId: f.sessionId, cwd: f.root, timestamp: firstHook.timestamp }
  const inspect = (middle, turnIndex) => {
    const second = { ...next, turnPosition: { turnIndex, promptIndex: 0 } }
    fs.writeFileSync(f.file, jsonl([first, firstHook, ...middle, second, nextHook]))
    const trace = claudePromptTrace(f)
    return [trace.hostAvailable, ...trace.entries.map(entry => entry.status)]
  }
  for (const turn of [0, 4]) {
    assert.deepEqual(inspect([boundary], turn), [true, 'matched', 'matched'])
    assert.deepEqual(inspect([], turn), [false, 'prepared', 'prepared'])
    for (const fields of [{ sessionId: 'other' }, { cwd: f.dir }, { timestamp: 'invalid' }, { subtype: 'other' }, { isSidechain: true }])
      assert.deepEqual(inspect([{ ...boundary, ...fields }], turn), [false, 'prepared', 'prepared'])
  }
})

test('밀리초 단위의 제출, 시작, 준비, 수신 순서와 10분 상한을 모두 지킨다', () => {
  const f = fixture()
  const [user, hook] = deliveries(f, ask => ask([['a', 1]]))
  const [trace] = f.traces()
  const base = Date.now() - 900_000
  const clock = offset => iso(base + offset)
  const match = ([submit, start, prepared, received]) => matchClaudeReceipts({ ...f, now: Date.now(),
    traces: [{ ...trace, at: clock(start), preparedAt: clock(prepared) }],
    transcript: jsonl([{ ...user, timestamp: clock(submit) }, { ...hook, timestamp: clock(received) }]) })[0].status
  for (const clocks of [[0, 0, 0, 0], [0, 1, 2, 3], [0, 0, 600_000, 600_000]]) assert.equal(match(clocks), 'matched')
  for (const clocks of [[3, 1, 2, 4], [2, 1, 3, 4], [0, 2, 1, 3], [0, 1, 3, 2], [0, 1, 2, 600_001]])
    assert.equal(match(clocks), 'prepared')
})

test('Claude의 하이픈 T3 도구 이름으로 위임과 위임 대상 후속 요청만 기록한다', () => {
  const f = fixture()
  const before = (tool_name, tool_input) => f.hook({ tool_name, tool_input }, {}, 'PreToolUse')
  const send = threadId => before('mcp__t3-code__t3_thread_send', { threadId, message: '설계 검토' })
  before('mcp__t3-code__delegate_task', { task: '설계 검토' })
  send('thread:delegated-task:fixture')
  send('thread:ordinary')
  const summary = () => f.db(store => store.preToolEntrySummary(f.scope)?.channels)
  assert.deepEqual(summary(), { common: { t3Delegate: 1, t3Followup: 1 } })
  f.hook({ prompt: '잠시 중단' })
  assert.match(send('thread:ordinary'), /중단했습니다/)
  assert.match(send('thread:delegated-task:fixture'), /중단했습니다/)
  assert.deepEqual(summary(), { common: { t3Delegate: 1, t3Followup: 2 } })
})

test('Claude의 T3 tool_call은 감싼 위임만 직접 부른 것과 똑같이 다루고 다른 도구는 위키를 열기 전에 지나친다', () => {
  const f = fixture()
  const before = (tool_name, tool_input) => f.hook({ tool_name, tool_input }, {}, 'PreToolUse')
  const call = (name, args) => before('mcp__t3-code__tool_call', { name, arguments: args })
  const task = 'Codex 에이전트 1명만 해', threadId = 'thread:delegated-task:fixture', clientRequestId = 'fixture-1'
  const ignored = [
    ['t3_thread_list', { limit: 5 }], ['task_cancel', { taskId: 'node:delegated-task:fixture', threadId, message: task }], ['orchestrator_capabilities', {}],
    ['t3_thread_send', undefined], ['t3_thread_send', null], ['t3_thread_send', [task]], ['create_threads', [{ prompt: task }]], ['t3_thread_launch', null], ['delegate_task', task], [undefined, { task }], [['delegate_task'], { task }],
    ['constructor', { task }], ['tool_call', { name: 'delegate_task', arguments: { task } }], ['Read', { file_path: 'AGENTS.md' }], ['Bash', { command: 'git commit' }],
  ]
  for (const [name, args] of ignored) assert.equal(call(name, args), '', JSON.stringify([name, args]))
  for (const input of [undefined, null, [], 'delegate_task']) assert.equal(before('mcp__t3-code__tool_call', input), '')
  assert.equal(fs.existsSync(f.env.EGDESK_DATA_DIR), false, '관련 없는 호출로 데이터 폴더를 만들지 않는다')
  const entries = () => f.db(store => store.preToolEntrySummary(f.scope)?.channels.common)
  const decisions = () => f.db(store => store.localDecisionSummary(f.scope)?.channels.common)
  f.hook({ prompt: 'Codex 에이전트 최소 3명으로 해' })
  const pairs = [['delegate_task', { task, clientRequestId }], ['t3_thread_send', { threadId, message: task, clientRequestId }],
    ['create_threads', { threads: [{ title: '점검', prompt: task }], clientRequestId }], ['t3_thread_launch', { title: '점검', message: task, clientRequestId }]] // 번호가 없으면 대화마다 한 번 붙는 안내는 handed-work.test.mjs가 따로 본다.
  for (const [i, [name, args]] of pairs.entries()) {
    const direct = before('mcp__t3-code__' + name, args)
    assert.match(direct, /최대 1개가 최소 3개 기준과 충돌/)
    assert.equal(call(name, args), direct, name + ': 감싸도 같은 안내다')
    const count = 2 * (i + 1)
    assert.deepEqual([decisions().delegationChecked, decisions().delegationConflict], [count, count], name)
  }
  const counted = { t3Delegate: 6, t3Followup: 2 }
  assert.deepEqual(entries(), counted)
  const conflicts = decisions()
  for (const [name, args] of [...ignored, ['t3_thread_send', { threadId: 'thread:ordinary', message: task }]]) assert.equal(call(name, args), '', name)
  assert.deepEqual([entries(), decisions()], [counted, conflicts], '위임이 아닌 호출은 세지 않는다')
  f.hook({ prompt: '잠시 중단' })
  for (const [name, args] of pairs) assert.match(call(name, args), /중단했습니다/)
  assert.equal(call('t3_thread_list', {}), '')
  assert.equal(f.db(() => bytesContain(f.env.EGDESK_DATA_DIR, task)), false)
})

test('Claude 환경을 물려받은 Codex의 초기화는 Codex 동의만 해제한다', () => {
  const f = fixture()
  const env = { CLAUDECODE: '1', CLAUDE_SESSION_ID: f.sessionId, CLAUDE_PROJECT_DIR: f.root }
  const rollout = path.join(f.env.HOME, '.codex', 'sessions', 'rollout-' + f.sessionId + '.jsonl')
  f.cli('on')
  for (const [extra, transcript_path] of [[{ CODEX_THREAD_ID: f.sessionId }, undefined],
    [{ CODEX_SESSION_ID: f.sessionId }, f.file], [{}, rollout]]) {
    f.db(store => store.setCodexPromptOptIn(f.sessionId, true))
    f.hook({ source: 'clear', transcript_path }, { ...env, ...extra }, 'SessionStart')
    assert.equal(f.db(store => store.codexPromptOptIn(f.sessionId)), false)
    assert.deepEqual(f.cli('status'), { optedIn: true })
  }
  f.hook({ source: 'clear' }, env, 'SessionStart')
  assert.deepEqual(f.cli('status'), { optedIn: false })
})

test('다른 작업 사본을 읽고 편집해도 Claude의 채널은 질문을 받은 작업 사본에서 찾는다', () => {
  const f = fixture()
  const tree = f.addWorktree('second')
  const file_path = path.join(tree, 'AGENTS.md')
  const env = { CLAUDE_PROJECT_DIR: undefined }
  assert.match(f.hook({ prompt: '잠시 중단' }, env), /중단했습니다/)
  for (const tool_name of ['Read', 'Edit']) {
    const fields = { tool_name, tool_input: { file_path } }
    assert.match(f.hook(fields, env, 'PreToolUse'), /중단했습니다/)
    assert.doesNotMatch(f.hook({ ...fields, transcript_path: undefined }, env, 'PreToolUse'), /중단했습니다/)
  }
  f.hook({ prompt: '재개' }, env)
  f.hook({ tool_name: 'Edit', tool_input: { file_path } }, env, 'PostToolUse')
  f.db(store => {
    store.rootKey = rootKeyOf(tree)
    assert.ok(store.testActivity(f.sessionId, 'claude').edits.some(item => item.file === 'AGENTS.md'))
    assert.deepEqual(store.testActivity(f.sessionId, 'common').edits, [])
  })
})

test('Claude Code 세션 환경변수를 기존 별칭보다 먼저 쓰며 명시한 세션이 다르면 기록하지 않는다', () => {
  const f = fixture()
  const native = { CLAUDE_CODE_SESSION_ID: f.sessionId, EGDESK_DEV_WIKI_CLAUDE_SESSION: undefined }
  const both = { ...native, CLAUDE_SESSION_ID: 'old-session' }
  assert.equal(isClaudeHook(native, { session_id: f.sessionId }, f.root), true)
  assert.deepEqual(f.cli('on', native), { optedIn: true })
  assert.deepEqual(f.cli('status', both), { optedIn: true })
  assert.deepEqual(f.cli('status', { ...native, CLAUDE_CODE_SESSION_ID: '', CLAUDE_SESSION_ID: f.sessionId }), { optedIn: true })
  f.hook({ prompt_id: 'wrong' }, { CLAUDE_CODE_SESSION_ID: 'other' })
  assert.deepEqual(f.traces(), [])
  f.hook({ prompt_id: 'native' }, both)
  assert.equal(f.traces()[0].turnHash, f.digest('turn', 'native'))
  assert.equal(f.cli('show', native).entries.length, 1)
  assert.deepEqual(f.cli('off', both), { optedIn: false })
  assert.deepEqual(f.cli('status'), { optedIn: false })
})
