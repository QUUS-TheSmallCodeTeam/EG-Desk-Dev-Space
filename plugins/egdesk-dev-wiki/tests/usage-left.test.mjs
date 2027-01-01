// Claude, Codex, Antigravity 구독이 얼마나 남았는지를 AI가 찾아다니지 않고 받는지. 세 엔진의 실제 훅 명령으로 부른다.
// 잔량은 모두 지어낸 수이고 시험마다 새로 만든 홈 폴더에 적는다. 이 맥에 적힌 실제 값은 열지 않는다.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { clock } from '../src/team-notice.mjs'
import { aboutUsage, usageLeft, usageLine, usageNote, usageRows } from '../src/usage-left.mjs'
import { installed, isolatedEnv } from './helpers.mjs'
import { talks } from './team-talks.mjs'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const WEEK = 7 * 24 * 60
const iso = at => new Date(at).toISOString()
const ENGINES = ['claude', 'codex', 'antigravity']
const each = (t, body) => t.test('세 엔진', { concurrency: 3 }, async t => { await Promise.all(ENGINES.map(engine => t.test(engine, t => body(t, engine)))) })
const say = (talk, text) => talk.engine === 'antigravity' ? talk.hook('PreInvocation', { invocationNum: 0, lastUserInput: text }) : talk.hook('UserPromptSubmit', { prompt: text })

/** 엔진과 T3가 적는 모양 그대로 홈 폴더에 적는다. used는 쓴 양(%)이다. */
function notes(env) {
  const write = (file, text) => {
    const target = path.join(env.HOME, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
    return target
  }
  return {
    write,
    t3: (name, at, ...windows) => write(`.t3/caches/${name}.json`, JSON.stringify({ instanceId: 'x', status: 'ready', usageLimits: { checkedAt: iso(at), resetCredits: { available: 7 },
      windows: windows.map(({ id, used, resetsAt, minutes = WEEK }) => ({ id, kind: 'weekly', label: 'Weekly', usedPercent: used, windowDurationMins: minutes, resetsAt: iso(resetsAt) })) } })),
    claude: (at, used, resetsAt) => write('.claude.json', JSON.stringify({ oauthAccount: { emailAddress: 'someone' }, cachedUsageUtilization: { accountUuid: 'account-1', fetchedAtMs: at,
      utilization: { five_hour: { utilization: 99, resets_at: iso(resetsAt) }, seven_day: { utilization: used, resets_at: iso(resetsAt) }, extra_usage: { utilization: 5 } } } })),
    /** 대화 하나의 기록. 줄마다 { at, used, resetsAt, limit }. settled는 T3나 Codex에서 정리해 보관 폴더로 옮겨진 대화다. */
    codex(rows, { opened = Date.now(), settled = false } = {}) {
      const day = new Date(opened)
      const [month, date] = [day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0'))
      const file = write(`.codex/${settled ? 'archived_sessions' : `sessions/${day.getFullYear()}/${month}/${date}`}/rollout-${day.getFullYear()}-${month}-${date}T00-00-00-${randomUUID()}.jsonl`, rows.map(({ at, used, resetsAt, limit = 'codex', minutes = WEEK }) =>
        JSON.stringify({ timestamp: iso(at), type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: { limit_id: limit, limit_name: null,
          primary: { used_percent: 88, window_minutes: 300, resets_at: Math.floor((at + HOUR) / 1000) }, secondary: { used_percent: used, window_minutes: minutes, resets_at: Math.floor(resetsAt / 1000) },
          credits: { has_credits: true, unlimited: false, balance: '1234' }, plan_type: 'pro' } } })).join('\n') + '\n')
      fs.utimesSync(file, new Date(rows.at(-1).at), new Date(rows.at(-1).at))
    },
  }
}
/** Claude 63%, Codex 41% 남음이 적히고 Antigravity는 잰 값이 없는 홈. */
function both(env, now = Date.now()) {
  const write = notes(env)
  write.t3('claudeAgent', now - 5 * MINUTE, { id: 'seven_day', used: 37, resetsAt: now + 3 * DAY }, { id: 'seven_day_fable', used: 2, resetsAt: now + 3 * DAY })
  write.t3('codex', now - 50 * MINUTE, { id: 'primary', used: 59, resetsAt: now + 2 * DAY })
  return write
}
const WHEN = String.raw`(?:\d{1,2}/\d{1,2} )?\d\d:\d\d`
const BOTH = String.raw`Claude 주간 63% 남음\(${WHEN}에 잼, ${WHEN}에 다시 참\), Codex 주간 41% 남음\(${WHEN}에 잼, ${WHEN}에 다시 참\), Antigravity 주간은 잰 값이 없음`
const UNKNOWN = 'Claude 주간은 잰 값이 없음, Codex 주간은 잰 값이 없음, Antigravity 주간은 잰 값이 없음'
const part = text => text.split('\n\n').find(block => block.startsWith('구독 잔량')) ?? ''

test('구독이 얼마나 남았는지 물으면 엔진마다 주간에 남은 양과 잰 때, 다시 차는 때가 한 줄로 붙는다', async t => {
  await each(t, async (t, engine) => {
    const { talk, repo } = talks(t)
    const main = talk(engine, '책상 다듬기')
    // 적힌 값이 없으면 조용히 빼지 않고 없다고 답한다.
    assert.equal(part(await say(main, '클로드 사용량 얼마나 남았어?')), `구독 잔량 (이 맥에 적혀 있는 값): ${UNKNOWN}`)
    const write = both(repo.env)
    // 엔진 이름을 대든 '한도'라고만 하든 같은 줄을 받는다.
    for (const asked of ['클로드 사용량 얼마나 남았어?', '남은 한도 보고 나눠서 시켜']) assert.match(part(await say(main, asked)), new RegExp(String.raw`^구독 잔량 \(이 맥에 적혀 있는 값\): ${BOTH}$`), asked)
    write.t3('antigravity', Date.now() - MINUTE, { id: 'gemini-weekly', used: 12.5, resetsAt: Date.now() + DAY })
    assert.match(part(await say(main, '안티그래비티 사용량 얼마나 남았어?')), new RegExp(String.raw`, Antigravity 주간 88% 남음\(${WHEN}에 잼, ${WHEN}에 다시 참\)$`))
    for (const other of ['카드 여백을 조금 넓혀 줘', '유료 크레딧은 얼마나 남았어?', '메모리 사용량을 줄여 줘', '글자 수 한도가 얼마나 남았는지 보여 줘']) assert.equal(part(await say(main, other)), '', other)
  })
})

test('잔량을 다 쓰라고 한 마감이 걸린 대화는 일을 맡기기 직전에 지금 남은 양을 받는다', async t => {
  await each(t, async (t, engine) => {
    const { talk, repo } = talks(t)
    const main = talk(engine, '책상 다듬기')
    await say(main, '모레 오전 8시까지 남은 35% 다 써서 안내문 완성해봐.')
    const task = { task: '폴더 카드가 넘어가게 고쳐 줘', clientRequestId: 'folder-1' }
    assert.match(await main.handing(task), /지시 당시 잔량 35%\. 현재 잔량과 초기화 시각은 별도로 확인하세요\./, '적힌 값이 없으면 지금처럼 확인하라고 한다')
    both(repo.env)
    const text = await main.handing({ ...task, clientRequestId: 'folder-2' })
    assert.match(text, new RegExp(String.raw`지시 당시 잔량 35%\. 지금 구독 잔량은 ${BOTH}\.`))
    assert.doesNotMatch(text, /별도로 확인하세요/)
  })
})

test('소진 뒤 속도를 바꾸라고 한 대화에도 실측하라는 말 대신 값을 준다', async t => {
  await each(t, async (t, engine) => {
    const { talk, repo } = talks(t)
    const main = talk(engine, '책상 다듬기')
    assert.match(await say(main, '남은 구독 Fast, 소진 뒤 보유 크레딧 Standard'), /구독 잔량을 실측하세요\. 구독분이 남으면 Fast/)
    both(repo.env)
    assert.match(await main.hook('SessionStart', { source: 'resume' }), new RegExp(String.raw`지금 구독 잔량은 ${BOTH}\. 구독분이 남으면 Fast, 소진이 확인된 뒤에만 보유 크레딧`))
  })
})

const STATE = `
export const refreshDevSpace = async () => ({ view: { parts: [] }, measured: false, recorded: false })
export const describeDevSpace = (view, { max, more = [] }) => ['이지데스크 지금 상태 (방금 잼)', '- 서버: 켜져 있음', ...more].join('\\n').slice(0, max)
`

test('이지데스크 지금 상태에 구독 잔량이 한 줄로 들어가고, 잔량을 함께 물어도 두 번 적지 않는다', async t => {
  const repo = installed()
  const helper = path.join(repo.root, 'apps', 'firefox-ui-demo', 'helper')
  fs.mkdirSync(helper, { recursive: true })
  fs.writeFileSync(path.join(helper, 'egdesk-ontology-dev-space.mjs'), STATE)
  for (const file of ['codex-account-usage.mjs', 'codex-auth-state.mjs']) fs.copyFileSync(path.join(import.meta.dirname, '..', '..', '..', 'apps', 'firefox-ui-demo', 'helper', file), path.join(helper, file))
  both(repo.env)
  const { talk } = talks(t, { repo })
  const wrapper = path.join(repo.plugin, 'bin', 'egdesk-dev-wiki')
  const line = new RegExp(String.raw`^이지데스크 지금 상태 \(방금 잼\)\n- 서버: 켜져 있음\n- 구독 잔량: ${BOTH}(?:\n|$)`)
  await Promise.all(ENGINES.flatMap(engine => ['이지데스크 지금 상태 알려 줘', '이지데스크 지금 상태 알려 줘. 클로드 사용량은 얼마나 남았어?'].map(async ask => {
    const text = await say(talk(engine, '책상 다듬기', { wrapper }), ask)
    assert.match(text.slice(Math.max(0, text.indexOf('이지데스크 지금 상태'))), line, `${engine}: ${ask}`)
    assert.equal(text.split('Claude 주간').length, 2, `${engine}: ${ask}`)
  })))
  assert.match(execFileSync(wrapper, ['now', '--no-record'], { cwd: repo.root, env: repo.env, encoding: 'utf8' }), line)
})

test('적힌 값 가운데 가장 나중에 잰 것을 쓰고, 모델 하나에만 걸린 한도와 크레딧은 섞지 않는다', () => {
  const env = isolatedEnv()
  const write = notes(env)
  const now = Date.now()
  const left = () => Object.fromEntries(Object.entries(usageLeft(env)).map(([engine, value]) => [engine, value && value.left]))
  assert.deepEqual(left(), { claude: null, codex: null, antigravity: null })
  // 한 모델의 한도만 적혔거나 다섯 시간 창뿐이면 주간에 남은 양은 모르는 것이다.
  write.t3('claudeAgent', now - HOUR, { id: 'seven_day_fable', used: 3, resetsAt: now + DAY })
  write.t3('codex', now - HOUR, { id: 'primary', used: 3, resetsAt: now + HOUR, minutes: 300 })
  write.codex([{ at: now - 2 * HOUR, used: 10, resetsAt: now + DAY, limit: 'codex_small' }])
  write.t3('antigravity', now - HOUR, { id: 'gemini-5h', used: 3, resetsAt: now + HOUR, minutes: 300 }, { id: '3p-weekly', used: 3, resetsAt: now + DAY })
  assert.deepEqual(left(), { claude: null, codex: null, antigravity: null })
  // Codex 기록은 뒤에서부터 읽되 다른 한도의 줄은 건너뛴다.
  write.codex([{ at: now - 3 * HOUR, used: 20.4, resetsAt: now + DAY }, { at: now - 90 * MINUTE, used: 1, resetsAt: now + DAY, limit: 'codex_small' }])
  write.claude(now - 30 * MINUTE, 71, now + DAY)
  assert.deepEqual(left(), { claude: 29, codex: 80, antigravity: null })
  assert.equal(usageLeft(env).codex.at, now - 3 * HOUR)
  // 뒤에 잰 쪽이 바뀌면 답도 바뀐다.
  write.t3('claudeAgent', now - 10 * MINUTE, { id: 'seven_day', used: 72, resetsAt: now + DAY })
  write.t3('codex', now - 4 * HOUR, { id: 'secondary', used: 15, resetsAt: now + DAY })
  assert.deepEqual(left(), { claude: 28, codex: 80, antigravity: null })
  write.t3('codex', now - 20 * MINUTE, { id: 'secondary', used: 33, resetsAt: now + DAY })
  assert.deepEqual(left(), { claude: 28, codex: 67, antigravity: null })
  // Antigravity는 제미나이의 주간 창만 본다. 쓴 양은 소수로 적힌다.
  write.t3('antigravity', now - 5 * MINUTE, { id: 'gemini-5h', used: 40, resetsAt: now + HOUR, minutes: 300 }, { id: 'gemini-weekly', used: 6.2, resetsAt: now + DAY }, { id: '3p-weekly', used: 95, resetsAt: now + DAY })
  // 맡긴 Codex 대화를 끝나는 대로 정리해도 그 대화가 마지막으로 잰 값을 쓴다.
  write.codex([{ at: now - 10 * MINUTE, used: 41, resetsAt: now + DAY }], { settled: true })
  assert.deepEqual(left(), { claude: 28, codex: 59, antigravity: 94 })
  assert.doesNotMatch(usageLine(env, now), /1234|크레딧|account-1|someone|88|99/)
})

test('다시 찬 뒤로 잰 값이 없으면 그렇게 말하고, 한 주가 지난 값과 읽지 못하는 자리는 잰 값이 없다고 적는다', () => {
  const env = isolatedEnv()
  const write = notes(env)
  const now = Date.now()
  write.t3('claudeAgent', now - 2 * DAY, { id: 'seven_day', used: 97, resetsAt: now - HOUR })
  write.codex([{ at: now - 8 * DAY, used: 50, resetsAt: now - DAY }], { opened: now - 8 * DAY })
  assert.equal(usageLine(env, now), `Claude 주간은 ${clock(now - HOUR, now)}에 다시 찼고 그 뒤로 잰 값이 없음, Codex 주간은 잰 값이 없음, Antigravity 주간은 잰 값이 없음`)
  write.t3('claudeAgent', now - 8 * DAY, { id: 'seven_day', used: 97, resetsAt: now - 2 * DAY })
  assert.deepEqual([usageLine(env, now), usageRows(env), usageNote(env, '클로드 사용량 얼마나 남았어?')], ['', [], `구독 잔량 (이 맥에 적혀 있는 값): ${UNKNOWN}`], '아는 값이 하나도 없으면 바로 물은 말에만 답한다')
  // 깨졌거나 모양이 달라진 파일은 다른 자리의 값을 가리지 않는다.
  for (const text of ['', '{', '[]', 'null', '{"usageLimits":null}', '{"usageLimits":{"checkedAt":"언젠가","windows":[{"id":"seven_day","usedPercent":3,"windowDurationMins":10080}]}}']) {
    write.write('.t3/caches/claudeAgent.json', text)
    write.write('.t3/caches/codex.json', text)
    write.write('.claude.json', text)
    assert.equal(usageLine(env, now), '', text)
  }
  write.claude(now - MINUTE, 40, now + DAY)
  assert.match(usageLine(env, now), /^Claude 주간 60% 남음\([^)]*\), Codex 주간은 잰 값이 없음, Antigravity 주간은 잰 값이 없음$/)
  assert.deepEqual([usageLeft({}), usageNote({}, '클로드 사용량 얼마나 남았어?')], [{ claude: null, codex: null, antigravity: null }, ''], '홈 폴더를 모르면 찾지 않고, 잰 값이 없다고도 하지 않는다')
})

test('구독 잔량이 걸린 말과 다른 사용량을 말하는 문장을 가른다', () => {
  for (const text of ['클로드 사용량 얼마나 남았어?', '구독 잔량 알려 줘', '코덱스 주간 한도 언제 다시 차?', '우리 리셋 전까지 얼마나 썼어?', '남은 사용량을 하위 작업에 다 써 줘', 'codex 남은 거 몇 퍼센트야?',
    '카드를 고치고 클로드 잔량도 알려 줘', '쿼터가 얼마나 있지?', '안티그래비티 얼마나 남았어?', '제미나이 한도 언제 리셋돼?', '남은 한도 보고 나눠서 시켜', '한도 많이 남은 쪽에 카드 고치는 일을 맡겨',
    '이번 주 한도 거의 다 썼어?', '한도 봐 가며 나눠 맡겨', '클로드 얼마나 더 쓸 수 있어?', '코덱스 언제 다시 차?', '여유 있는 모델한테 맡겨', '한도 얼마 안 남은 거 있어?', '구독 얼마나 썼지?', '남은 토큰 양 보고 배분해', '어느 AI가 제일 많이 남았어?', '한도 봐서 작업 나눠 줘',
    '안티그래비티 쪽은 아직 넉넉해?', '코덱스는 거의 다 썼나?', '클로드 다 쓰면 언제 다시 쓸 수 있어?', '남은 양 많은 쪽으로 작업 몰아줘', '셋 중에 제일 덜 쓴 게 뭐야?']) assert.equal(aboutUsage(text), true, text)
  for (const text of ['메모리 사용량이 너무 커', '서버 사용량을 그래프로 보여 줘', '유료 크레딧 잔량 알려 줘', '카드가 얼마나 남았어?', '클로드 작업 몇 개 남았어?', '줌을 처음으로 리셋해 줘', '코덱스에 시켜 줘', '글자를 30%만 줄여 줘', '글자 수 한도가 얼마나 남았는지 보여 줘', '파일 크기의 남은 한도를 표시해 줘',
    '업로드 한도에 맞춰 나눠서 올려 줘', '신용카드 한도 얼마나 남았어?', '한도를 200자로 늘려 줘', 'gemini-decision-2 호출 한도를 30%로 줄여 줘', '안티그래비티에 시켜 줘',
    '클로드가 다 쓴 글을 문서로 옮겨 줘', '카드 여백을 좀 더 넉넉하게 해 줘', '가장 많이 쓴 글꼴이 뭐야?', '디자인 토큰이 얼마나 남았어?', '남은 토큰 색을 정리해 줘', '구독 취소 화면을 만들어 줘', '한도를 넘으면 경고를 띄워 줘', '코덱스 카드에 아이콘을 넣어 줘', '']) {
    assert.equal(aboutUsage(text), false, text)
  }
})
