// Round p, lane TALKQA: EGDESK_TALK_JUDGMENT_LOG=on, the developer-only closed stderr line per talk judgment. Fake decision client, no real model.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { QA_TALK_LOG_FLAG, QA_TALK_LOG_KEYS, QA_TALK_LOG_PREFIX, createQaTalkLog, qaTalkLogLine, qaTalkLogOn, qaTimedClient } from './egdesk-qa-talk-log.mjs'
import { createShowByTalk } from './egdesk-show-by-talk.mjs'
import { createBoardOpenTalk } from './egdesk-board-open-talk.mjs'
import { createSettingsTalk } from './egdesk-chat-settings-talk.mjs'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASE = '23538942'
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = (name, value) => ({ decide: async () => ({ answers: { [name]: choice(value) }, usage: { inputTokens: 5 } }) })
const SECRET = '비밀 이름 카드 메모'
const CARDS = [{ id: 'c1', kind: 'chat', focused: false, self: true, title: SECRET }, { id: 'c2', kind: 'memo', focused: false, self: false, title: SECRET }]
const BOARDS = [{ id: 'b1', title: SECRET }, { id: 'b2', title: '다른 Board' }]
const showBody = r => ({ message: SECRET, clientThreadId: 'room', cards: CARDS, turn: { runId: r, answerId: 'a' } })
const openBody = r => ({ message: SECRET, clientThreadId: 'room', boards: BOARDS, currentBoardId: 'b2', turn: { runId: r } })
const settingsBody = { message: SECRET, engine: 'codex', effort: 'medium', levels: ['low', 'medium', 'high'], turn: { conversationId: 'c1', runId: 'r1' } }

test('the flag: only the exact value on', () => {
  assert.equal(QA_TALK_LOG_FLAG, 'EGDESK_TALK_JUDGMENT_LOG')
  assert.equal(qaTalkLogOn({}), false); assert.equal(qaTalkLogOn({ [QA_TALK_LOG_FLAG]: '1' }), false); assert.equal(qaTalkLogOn({ [QA_TALK_LOG_FLAG]: 'on' }), true)
})

test('the line: the five closed fields only, free text and other receipt fields are dropped', () => {
  const line = qaTalkLogLine({ useCase: 'chat.show_card', value: 'card_2', confidence: 0.9, state: 'accepted', usage: { ms: 123, inputTokens: 9 }, message: SECRET, title: SECRET, step: 'x' })
  assert.ok(line.startsWith(QA_TALK_LOG_PREFIX)); assert.equal(line.includes('\n'), false)
  const row = JSON.parse(line.slice(QA_TALK_LOG_PREFIX.length))
  assert.deepEqual(Object.keys(row), [...QA_TALK_LOG_KEYS]); assert.deepEqual(row, { useCase: 'chat.show_card', value: 'card_2', confidence: 0.9, state: 'accepted', ms: 123 })
  const free = JSON.parse(qaTalkLogLine({ useCase: 'chat.show_card', value: SECRET, confidence: 'x', state: 'a b', usage: { ms: -1 } }).slice(QA_TALK_LOG_PREFIX.length))
  assert.deepEqual(free, { useCase: 'chat.show_card', value: null, confidence: null, state: null, ms: -1 })
  assert.equal(qaTalkLogLine(null), null); assert.equal(qaTalkLogLine('text'), null)
})

test('on: one line per judgment with only those keys and no message, Board or card text; the answer is unchanged', async () => {
  const lines = []
  const log = createQaTalkLog({ write: line => lines.push(line) })
  let tick = 1000
  const timed = name => value => qaTimedClient(fake(name, value), { now: () => (tick += 40) })
  const show = createShowByTalk({ enabled: () => true, client: timed('show_card_pick')('card_2'), log })
  const open = createBoardOpenTalk({ enabled: () => true, client: timed('board_open_pick')('open_1'), log })
  const settings = createSettingsTalk({ enabled: () => true, client: timed('chat_settings_intent')('more_careful'), log })
  assert.deepEqual(await show.intent(showBody('r1')), { status: 'show', cardId: 'c2', apply: true })
  assert.deepEqual(await open.intent(openBody('r1')), { status: 'open', boardId: 'b1', apply: true })
  assert.equal((await settings.intent(settingsBody)).status, 'raise')
  assert.equal(lines.length, 3)
  const rows = lines.map(line => { assert.ok(line.startsWith(QA_TALK_LOG_PREFIX)); return JSON.parse(line.slice(QA_TALK_LOG_PREFIX.length)) })
  assert.deepEqual(rows.map(r => r.useCase), ['chat.show_card', 'chat.board_open', 'chat.settings_intent'])
  for (const row of rows) { assert.deepEqual(Object.keys(row), [...QA_TALK_LOG_KEYS]); assert.equal(row.state, 'accepted'); assert.equal(row.ms, 40); assert.equal(row.confidence, 0.95) }
  assert.deepEqual(rows.map(r => r.value), ['card_2', 'open_1', 'more_careful'])
  for (const hidden of [SECRET, '다른 Board', 'c1', 'b1', 'room']) assert.equal(lines.join('\n').includes(hidden), false, hidden)
})

test('the timing wrapper leaves the request and the answer as they were, only usage.ms is added', async () => {
  const seen = []
  const inner = { model: 'm', decide: async req => { seen.push(req); return { answers: { q: choice('a') }, usage: { inputTokens: 3 }, model: 'x' } } }
  const wrapped = qaTimedClient(inner, { now: (() => { let t = 0; return () => (t += 7) })() })
  const req = { input: 'i', questions: [] }
  const out = await wrapped.decide(req)
  assert.equal(seen[0], req); assert.equal(wrapped.model, 'm')
  assert.deepEqual(out, { answers: { q: choice('a') }, usage: { inputTokens: 3, ms: 7 }, model: 'x' })
  assert.equal(await qaTimedClient({ decide: async () => null }).decide({}), null)
})

test('off: no log function means nothing is written and the answers are the same; a throwing log changes nothing', async () => {
  const plain = createShowByTalk({ enabled: () => true, client: fake('show_card_pick', 'card_2') })
  const throwing = createShowByTalk({ enabled: () => true, client: fake('show_card_pick', 'card_2'), log: () => { throw new Error('boom') } })
  assert.deepEqual(await throwing.intent(showBody('r1')), await plain.intent(showBody('r1')))
  const o1 = createBoardOpenTalk({ enabled: () => true, client: fake('board_open_pick', 'open_1'), log: () => { throw new Error('boom') } })
  const o2 = createBoardOpenTalk({ enabled: () => true, client: fake('board_open_pick', 'open_1') })
  assert.deepEqual(await o1.intent(openBody('r1')), await o2.intent(openBody('r1')))
  const s1 = createSettingsTalk({ enabled: () => true, client: fake('chat_settings_intent', 'faster'), log: () => { throw new Error('boom') } })
  const s2 = createSettingsTalk({ enabled: () => true, client: fake('chat_settings_intent', 'faster') })
  assert.deepEqual(await s1.intent(settingsBody), await s2.intent(settingsBody))
  const write = createQaTalkLog({ write: () => { throw new Error('stderr gone') } })
  assert.doesNotThrow(() => write({ useCase: 'x.y', value: 'a', confidence: 1, state: 'accepted' }))
})

test('every talk flow calls its optional log inside a try (static); memo ask has no bridge helper', () => {
  for (const file of ['board-membership', 'board-bind', 'show-by', 'memo-by', 'board-open', 'procedure', 'chat-settings', 'run-project']) {
    const name = file === 'show-by' ? 'egdesk-show-by-talk.mjs' : file === 'memo-by' ? 'egdesk-memo-by-talk.mjs' : `egdesk-${file}-talk.mjs`
    const src = readFileSync(path.join(appDir, 'helper', name), 'utf8')
    assert.match(src, /typeof log === 'function'\) \{ try \{ log\((receipt|r)\) \} catch \{ \/\* log only \*\/ \} \}/, name)
  }
})

test('wiring (static): the bridge reads the flag, passes log to the eight flows only while it is on, and it is no capability', t => {
  const server = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8')
  assert.match(server, /const qaTalkOpt = qaTalkLogOn\(\) \? \{ log: createQaTalkLog\(\) \} : \{\}/)
  for (const n of ['createSettingsTalk', 'createBoardBindTalk', 'createRunProjectTalk', 'createProcedureTalk', 'createBoardMembershipTalk', 'createShowByTalk', 'createBoardOpenTalk', 'createMemoByTalk']) assert.ok(server.includes(`${n}({ ...qaTalkOpt, enabled`), n)
  assert.doesNotMatch(server, /talkJudgmentLog|qaTalkLog: true/)
  assert.equal(readFileSync(path.join(appDir, 'helper/egdesk-real-engine-check.mjs'), 'utf8').includes('EGDESK_TALK_JUDGMENT_LOG'), false)
  assert.equal(readFileSync(path.join(appDir, 'helper/egdesk-upper-bundle.mjs'), 'utf8').includes('EGDESK_TALK_JUDGMENT_LOG'), false)
  try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: appDir, stdio: 'ignore' }) } catch { t.skip('base commit not in this checkout'); return }
  const base = execGitSyncCached(['show', `${BASE}:apps/firefox-ui-demo/helper/codex-bridge-server.mjs`], { cwd: appDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  // outside the lines this lane added (import, qaTalkOpt, the gate alias, the option spread, the memo-results shown flag) the bridge is the base
  const strip = text => text.split('\n').filter(l => !/^const qaTalkOpt|^\/\/ Developer-only flag EGDESK_TALK_JUDGMENT_LOG|^import \{ createQaTalkLog|^const modeGatedClient = /.test(l))
    .map(l => l.replace('...qaTalkOpt, ', '').replace(' memo: memoByTalk !== null,', '').replace('hudRoutingCapability, modeGatedClient as modeGatedClientBase }', 'hudRoutingCapability, modeGatedClient }'))
  // the import line holds modeGatedClientBase and is filtered above, so compare the rest without it
  const without = lines => lines.filter(l => !l.includes("from './egdesk-upper-bundle.mjs'"))
  // After the merge the working tree also carries other lanes: this lane's own commit is compared with the base (git show, never the working tree).
  let laneServer = null
  try { laneServer = execGitSyncCached(['show', 'cf39ac7d:apps/firefox-ui-demo/helper/codex-bridge-server.mjs'], { cwd: appDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { t.skip('lane commit not in this checkout'); return }
  assert.deepEqual(without(strip(laneServer)), without(strip(base)))
})
