// 정한 말이 위키에 남지 않았을 때 그 대화에 다시 알리는지 본다. 문장은 모두 지어냈다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { openDevWikiStore } from '../src/store.mjs'
import { unkeptNote } from '../src/unkept-speech.mjs'
import { bytesContain, fixtureRepo, mcpClient, t3Envelope, t3Record } from './helpers.mjs'

const HOUR = 3_600_000
const WIDE = '앞으로 표의 첫 칸은 넓게 잡아 줘', ONCE = '이 그림은 항상 맨 위에 둬 줘'
const turnIn = note => [...note.matchAll(/turn "([0-9a-f]{16}:\d+)"/g)].map(([, turn]) => turn)

function talk(t, driver = 'codex') {
  const repo = fixtureRepo(), start = Date.UTC(2026, 11, 20, 1), clock = { now: start + 2000 }
  const t3 = t3Record(t, repo.dir, driver, { native: 'here', start })
  const env = { ...repo.env, ...t3.env }
  const store = openDevWikiStore({ env, now: () => clock.now })
  t.after(() => store.close())
  return { ...repo, env, store, clock, t3,
    say(text, prompt = text) { t3.person(text); store.feedback.recordTurn({ sessionId: 'here', result: null, cue: { again: false }, prompt }) },
    next: (sessionId = 'here', over = {}) => unkeptNote({ store, env: { ...env, ...over }, delivery: { sessionId } }) }
}

test('남지 않은 말을 T3 기록에서 찾아 어느 말인지 보이고, 남길 때까지 하루에 한 번 다시 알린다', t => {
  const { env, store, clock, say, next } = talk(t)
  say(WIDE, t3Envelope(WIDE))
  const first = next()
  assert.match(first, /^앞서 바로잡아 주신 말이 아직 위키에 남지 않았어요\.\n- \d+\/\d+ \d\d:\d\d에 하신 말 \(turn "[^"]+"\): 앞으로 표의 첫 칸은 넓게 잡아 줘\n/)
  for (const need of ['wiki_record_correction', 'userMessage', 'wiki_record_feedback', 'once: true', '묻거나 알리지']) assert.ok(first.includes(need), need)
  assert.equal(next('elsewhere'), '', '다른 대화에는 알리지 않는다')
  clock.now += 23 * HOUR
  assert.equal(next(), '')
  clock.now += 2 * HOUR
  assert.equal(next(), first)
  assert.equal(next(), '')
  assert.equal(bytesContain(env.EGDESK_DATA_DIR, WIDE), false, '찾은 말은 남기지 않는다')
  store.feedback.keep(WIDE)
  clock.now += 25 * HOUR
  assert.equal(next(), '')
})

test('이번 한 번만의 부탁이었다고 적은 말은 더 알리지 않고, 나머지는 새로 남지 않은 말과 함께 알린다', async t => {
  const { env, root, store, clock, say, next } = talk(t)
  say(ONCE)
  say(WIDE)
  const [wide, once] = turnIn(next())
  const mcp = mcpClient(t, { env, cwd: root })
  assert.deepEqual((await mcp.call('wiki_record_feedback', { turn: once, once: true })).data, { ok: true, turn: once, kept: false })
  assert.equal((await mcp.call('wiki_record_feedback', { turn: '0123456789abcdef:7', once: true })).data.code, 'NOT_FOUND')
  assert.equal((await mcp.call('wiki_record_feedback', { turn: wide })).data.code, 'INVALID_INPUT', '까닭도 once도 없으면 받지 않는다')
  clock.now += 25 * HOUR
  assert.deepEqual(turnIn(next()), [wide])
  say('아니, 글자는 크게 해야지')
  const [later, ...rest] = turnIn(next())
  assert.deepEqual(rest, [wide])
  assert.notEqual(later, wide)
  const { said, kept, none } = store.feedback.summary().corrections
  assert.deepEqual([said, kept, none], [3, 0, 1])
  store.feedback.keep(ONCE)
  assert.deepEqual(store.feedback.summary().corrections.kept, 1, '나중에 남기면 남은 것으로 센다')
})

test('사람이 되감은 말은 알리지 않고, 되감은 뒤 다시 한 말은 알린다', t => {
  const { store, t3, say, next } = talk(t)
  say(WIDE)
  t3.db.exec("UPDATE orchestration_v2_projection_runs SET status = 'rolled_back'")
  assert.equal(next(), '')
  assert.equal(store.feedback.summary().corrections.none, 1)
  say(ONCE)
  say(WIDE)
  const note = next()
  assert.equal(turnIn(note).length, 2)
  assert.match(note, /넓게 잡아 줘\n.*맨 위에 둬 줘\n다음 대화에서도/)
})

test('T3 기록을 읽지 못하면 언제 한 말인지만 알리고, 비밀값이 든 말은 옮기지 않는다', t => {
  const { clock, say, next } = talk(t, 'antigravity')
  const secret = ['sk', 'ant', 'api03', 'a'.repeat(40)].join('-')
  say(`${WIDE}. 열쇠는 ${secret}`)
  assert.doesNotMatch(next(), new RegExp(`${secret}|넓게`))
  clock.now += 25 * HOUR
  assert.match(next('here', { EGDESK_DEV_WIKI_T3_STATE: '/nowhere/state.sqlite' }), /에 하신 말 \(turn "[^"]+"\)\n다음 대화에서도/)
})
