// Claude에 예약해 둔 말은 때가 되면 사람이 친 말과 똑같은 모양으로 훅에 온다. 그 대화가 예약해 둔 글이 때가 되어 온 것만 기계의 글로 보는지 살핀다.
// 답을 끝낼 때 오는 예약 목록과 기록에 남는 줄의 모양은 Claude Code 2.1.358을 가짜 응답 서버에 붙여 받은 그대로이고, 내용은 지어냈다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { answerReviewHistory, spokenHistory, wasHeard } from '../src/conversation.mjs'
import { FRESH } from '../src/fresh-eyes.mjs'
import { runHook } from '../src/hooks.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { decisionBridge, fixtureRepo, tempDir } from './helpers.mjs'

// 사람이 쳤으면 글을 고르고, 결정 모델에 묻고, 사용자의 결정으로 남기라고 안내할 말이다.
const TEXT = '앞으로 시험은 늘 하나씩 돌려줘. semantic zoom 문턱값도 알려줘'
const LONG = `semantic zoom 문턱값을 알려줘.\n${'지난 결과와 견줄 줄이에요. '.repeat(80)}`
const PAUSED = /^사용자가 작업을 중단했습니다\. [^\n]*$/
/** Claude Code가 주는 목록의 한 칸. 1,000자를 넘는 글은 잘리고 남은 글자 수가 붙는다. */
const cron = (prompt, inSeconds = -1, more = {}) => ({ id: '2ad5b67e', schedule: '*/5 * * * *', recurring: true,
  prompt: prompt.length > 1000 ? `${prompt.slice(0, 1000)}… [+${prompt.length - 1000} chars]` : prompt, next_fire_at: Date.now() + inSeconds * 1000 + 0.705, ...more })
const wakeUp = (prompt, inSeconds) => cron(prompt, inSeconds, { id: 'c8956f5a', schedule: '40 6 * * *', recurring: false, loop: { kind: 'dynamic' } })

function talk({ env, root }, session) {
  const call = async (event, fields, options) => {
    const raw = await runHook(event, JSON.stringify({ session_id: session, cwd: root, hook_event_name: event, ...fields }), { env: { ...env, CLAUDE_PROJECT_DIR: root }, ...options })
    return raw ? JSON.parse(raw).hookSpecificOutput?.additionalContext ?? '' : ''
  }
  return { open: () => call('SessionStart', { source: 'startup' }), say: (prompt, more, options) => call('UserPromptSubmit', { prompt, ...more }, options),
    stop: session_crons => call('Stop', { stop_hook_active: false, last_assistant_message: '끝냈습니다.', background_tasks: [], session_crons }) }
}

test('Claude에 예약해 둔 말이 때가 되어 들어오면 글을 고르거나 결정 모델에 묻지 않는다', async t => {
  const bridge = await decisionBridge(t)
  const repo = fixtureRepo()
  const env = { ...repo.env, ...bridge.env }
  const person = talk({ ...repo, env }, 'person')
  await person.say(TEXT)
  assert.ok(bridge.asked.length, '사람이 친 말이면 묻는다')
  const others = [cron('배포가 끝났는지 봐 줘', -1, { id: 'a1' }), cron('semantic zoom', 600, { id: 'a2' })]
  for (const [label, crons, prompt] of [
    ['되풀이하는 예약', [cron(TEXT)], TEXT],
    ['스스로 깨우는 예약', [wakeUp(TEXT)], TEXT],
    ['다른 예약과 함께 있는 예약', [...others, cron(TEXT)], TEXT],
    ['잘려서 온 긴 예약', [cron(LONG, -1, { recurring: false })], LONG],
    ['같은 때에 돌아 이어서 온 예약 둘', [cron(TEXT), cron(LONG, -30, { recurring: false })], `${TEXT}\n${LONG}`],
    ['목록과 다른 차례로 이어서 온 예약 셋', [...others, cron(TEXT), cron(LONG)], `${LONG}\n배포가 끝났는지 봐 줘\n${TEXT}`],
    ['글이 같은 예약 둘', [cron(TEXT), cron(TEXT, -2, { id: 'b2' })], `${TEXT}\n${TEXT}`],
  ]) {
    const { say, stop } = talk({ ...repo, env }, 'scheduled-' + label.length + crons.length)
    await stop(crons)
    bridge.asked.length = 0
    assert.equal(await say(prompt), '', label)
    assert.equal(bridge.asked.length, 0, label)
  }
})

test('때가 되기 전이나 예약을 지운 뒤에 사람이 똑같이 친 말, 예약 글에 덧붙인 말, 다른 대화의 말은 사람의 말이다', async () => {
  const repo = fixtureRepo()
  const reads = async (label, session, prompt = TEXT) => assert.match(await talk(repo, session).say(prompt), /protocol\/semantic-zoom/, label)
  await reads('예약이 없는 대화', 'none')
  for (const [label, crons] of [['때가 되기 전', [cron(TEXT, 60)]], ['다른 글의 예약', [cron('semantic zoom 문턱값')]], ['모양이 다른 목록', [null, 'x', {}, { prompt: 7, next_fire_at: 1 }]]]) {
    await talk(repo, label.length + 'crons').stop(crons)
    await reads(label, label.length + 'crons')
  }
  const deleted = talk(repo, 'deleted')
  await deleted.stop([cron(TEXT)])
  await deleted.stop([])
  await reads('지운 예약', 'deleted')
  for (const [i, more] of [`${TEXT}\n그리고 표도 고쳐 줘`, `먼저 이것부터 봐 줘\n${TEXT}`, `${TEXT} `].entries()) {
    await talk(repo, 'more-' + i).stop([cron(TEXT)])
    await reads('덧붙인 말 ' + i, 'more-' + i, more)
  }
  await reads('다른 대화', 'elsewhere')
  // 한 번 돈 예약은 다시 돌지 않는다. 그 뒤에 같은 말이 오면 사람이 친 것이다.
  const once = talk(repo, 'once')
  await once.stop([cron(TEXT, -1, { recurring: false })])
  assert.equal(await once.say(TEXT), '')
  await reads('이미 돈 한 번짜리 예약', 'once')
  // 남은 글을 나눠 보내는 둘째 훅도 같은 번호로 같은 말을 받는다. 어느 쪽이 먼저 읽어도 둘 다 예약으로 안다.
  const both = talk(repo, 'both')
  await both.stop([cron(TEXT, -1, { recurring: false })])
  await both.say(TEXT, { prompt_id: 'p1' }, { part: true })
  assert.equal(await both.say(TEXT, { prompt_id: 'p1' }), '')
  assert.match(await both.say(TEXT, { prompt_id: 'p2' }), /protocol\/semantic-zoom/, '다음 말은 사람이 친 것이다')
})

test('예약해 둔 말은 중단을 걸거나 풀지 않고, 글이 위키에 남지 않는다', async () => {
  const repo = fixtureRepo()
  const { open, say, stop } = talk(repo, 'paused')
  await open()
  await stop([cron('잠시 중단.')])
  assert.equal(await say('잠시 중단.'), '')
  assert.match(await say('잠시 중단.'), PAUSED, '예약이 돈 바로 뒤에 사람이 친 말은 듣는다')
  await stop([cron('재개'), cron(TEXT)])
  for (const text of ['재개', TEXT]) assert.match(await say(text), PAUSED)
  const { mainPath, indexPath } = storagePaths(repo.env)
  for (const file of [mainPath, indexPath].flatMap(file => [file, file + '-wal']).filter(file => fs.existsSync(file))) {
    assert.equal(fs.readFileSync(file).includes(TEXT), false, path.basename(file))
  }
})

test('위키를 읽지 않게 둔 대화에서도 예약해 둔 말은 중단을 걸거나 그 상태를 끝내지 않는다', async () => {
  const repo = fixtureRepo()
  const { open, say, stop } = talk(repo, 'fresh')
  await open()
  assert.equal(await say('처음 온 사람 눈으로 책상을 써 봐. 화면만 보고 어제 하던 일을 찾아 줘. 위키와 문서는 읽지 마'), '')
  for (const text of ['잠시 중단.', TEXT]) {
    await stop([cron(text)])
    assert.equal(await say(text), '', text)
  }
  const kept = () => { const store = openDevWikiStore({ env: repo.env }); try { return store.deliveries('fresh', FRESH + ':main').length } finally { store.close() } }
  assert.equal(kept(), 1, '예약이 돈 뒤에도 읽지 않는다')
  assert.match(await say(TEXT), /protocol\/semantic-zoom/, '사람이 다른 일을 시키면 다시 붙는다')
})

test('기록에 남은 예약 줄은 사람이 한 말로 되읽지 않아, 결정의 근거나 정리 담당의 자료가 되지 않는다', () => {
  const file = path.join(tempDir(), 'fired.jsonl')
  const at = seconds => new Date(Date.now() - 60_000 + seconds * 1000).toISOString()
  const user = (content, seconds, more) => ({ parentUuid: null, isSidechain: false, promptId: 'p' + seconds, type: 'user', message: { role: 'user', content }, uuid: 'u' + seconds, timestamp: at(seconds), ...more })
  const queued = (content, seconds) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: at(seconds), sessionId: 'fired', content })
  const typed = '표의 글자를 키워 줘'
  fs.writeFileSync(file, [queued(typed, 1), user(typed, 1, { promptSource: 'sdk' }), queued(TEXT, 9),
    user(TEXT, 9, { isMeta: true, promptSource: 'system', turnOrigin: 'scheduled' })].map(row => JSON.stringify(row) + '\n').join(''))
  assert.deepEqual([typed, TEXT].map(text => wasHeard(file, text)), [true, false])
  assert.deepEqual(spokenHistory(file, { whole: true }).map(({ text }) => text), [typed])
  assert.doesNotMatch(JSON.stringify(answerReviewHistory(file)), /semantic zoom/)
})
