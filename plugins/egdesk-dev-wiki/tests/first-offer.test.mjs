// 개발 위키를 처음 받은 컴퓨터에, 꺼져 있는 정리 담당과 결정 모델을 사람이 직접 한 말 하나에만 한 번 알리는지 본다.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { firstOffer } from '../src/first-offer.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { installed, isolatedEnv } from './helpers.mjs'

const EDITOR = /^- 정리 담당: 켜면 T3 대화에서 사용자가 정한 말과 새 커밋을 .+구독 사용량을 쓴다\. 켜기: ".+egdesk-dev-wiki" editor on$/mu
const DECISION = /^- 결정 모델: 켜면 .+대화에서 주고받은 글과 AI에게 맡기는 글, 위키 글의 앞부분, 새로 쓴 문서와 화면 글이 이지데스크 앱을 거쳐 Google의 Gemini로 가고.+질문 하나에 약 0\.0015달러, 한 달에 많아야 5달러가 든다\..+켜기: ".+egdesk-dev-wiki" decision on$/mu
const ANY = /아직 켠 적 없는 것|editor on|decision on/u

test('처음 받은 컴퓨터에서는 어느 엔진이든 사람이 처음 직접 한 말 하나에만, 켜면 되는 일과 드는 것과 켜는 명령이 붙는다', async t => {
  const repo = installed(), command = path.join(repo.plugin, 'bin/egdesk-dev-wiki')
  const hook = async (env, engine, id, event, input = {}) => {
    const agy = engine === 'agy'
    const { prompt, ...rest } = input
    const body = agy ? { conversationId: id, hookEventName: event, cwd: repo.root, workspacePaths: [repo.root], ...(prompt && { lastUserInput: prompt, invocationNum: 0 }), ...rest }
      : { session_id: id, hook_event_name: event, cwd: repo.root, ...(engine === 'claude' && { transcript_path: path.join(repo.dir, id + '.jsonl') }), ...input }
    const child = spawn(command, [agy ? 'hook-agy' : 'hook', event], { cwd: repo.root, env })
    child.stdin.end(JSON.stringify(body))
    const closed = new Promise(resolve => child.on('close', resolve))
    const [stdout, stderr] = await Promise.all([child.stdout, child.stderr].map(async out => (await out.setEncoding('utf8').toArray()).join('')))
    assert.deepEqual([await closed, stderr], [0, ''])
    const reply = stdout ? JSON.parse(stdout) : {}
    return agy ? reply.injectSteps?.[0]?.systemMessage?.systemMessage ?? '' : reply.hookSpecificOutput?.additionalContext ?? ''
  }
  const say = (env, engine, id, prompt) => hook(env, engine, id, engine === 'agy' ? 'PreInvocation' : 'UserPromptSubmit', { prompt })
  const engines = ['claude', 'codex', 'agy'], asked = '미니맵이 카드를 가려. 고쳐 줘'
  await t.test('세 엔진', { concurrency: 3 }, t => Promise.all(engines.map((engine, at) => t.test(engine, async () => {
    const env = { ...repo.env, EGDESK_DEV_WIKI_FIRST_OFFER: undefined, EGDESK_DATA_DIR: path.join(repo.dir, 'fresh-' + engine) }
    // 대화를 여는 때와 다른 AI가 맡긴 일에는 사용자가 있는지 알 수 없다.
    const started = await hook(env, engine, 'worker', 'SessionStart', { source: 'startup' })
    assert.match(started, /## 적용 기준/u)
    assert.doesNotMatch(started, ANY, engine)
    assert.doesNotMatch(await say(env, engine, 'worker', '[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n미니맵이 카드를 가리지 않게 한다.'), ANY, engine + ': 맡긴 일')
    const text = await say(env, engine, 'person', asked)
    assert.match(text, /켤지는 사용자가 정하니, .+이 안내는 이번 한 번만 나와요\.$/mu, engine)
    assert.match(text, EDITOR, engine)
    assert.match(text, DECISION, engine)
    assert.match(text, /미니맵/u, '고른 글은 그대로 온다')
    assert.doesNotMatch(await say(env, engine, 'person', '그럼 색도 바꿔 줘'), ANY, engine + ': 같은 대화의 다음 말')
    assert.doesNotMatch(await say(env, engines[(at + 1) % 3], 'second', asked), ANY, engine + ' 다음에 연 대화')
    const store = openDevWikiStore({ env, readOnly: true })
    try { assert.deepEqual([store.editorProgram(), store.decisionRouting()], [null, null], '저절로 켜지 않는다') } finally { store.close() }
  }))))
})

test('이미 켰거나 끄기로 한 것은 말하지 않고, 말할 수 없는 때에는 한 번을 써 버리지 않는다', t => {
  const fresh = prepare => {
    const env = { ...isolatedEnv(), EGDESK_DEV_WIKI_FIRST_OFFER: undefined }
    const store = openDevWikiStore({ env })
    t.after(() => store.close())
    prepare?.(store, env)
    return { env, store, say: (extra = {}) => { const text = firstOffer(store, { ...env, ...extra }); return [EDITOR.test(text), DECISION.test(text)] } }
  }
  const [both, editorOnly, decisionOnly, none] = [[true, true], [true, false], [false, true], [false, false]]
  assert.deepEqual(fresh().say(), both)
  assert.deepEqual(fresh(store => store.editorProgram('/opt/claude')).say(), decisionOnly, '정리 담당은 켜 두었다')
  assert.deepEqual(fresh(store => store.editorProgram(null)).say(), decisionOnly, '정리 담당은 끄기로 했다')
  assert.deepEqual(fresh(store => { store.editorProgram('/opt/claude'); store.editorProgram(null) }).say(), decisionOnly, '켰다가 껐다')
  for (const chosen of ['on', 'off']) assert.deepEqual(fresh(store => store.decisionRouting(chosen)).say(), editorOnly, chosen)
  assert.deepEqual(fresh(store => { store.editorProgram('/opt/claude'); store.decisionRouting('on') }).say(), none, '둘 다 켜 둔 컴퓨터')
  assert.deepEqual(fresh((_, env) => {
    const db = new DatabaseSync(storagePaths(env).indexPath)
    db.exec("INSERT INTO editor_calls VALUES ('any', 'upkeep', 1, 10)")
    db.close()
  }).say(), decisionOnly, '이 안내가 생기기 전에 써 보고 껐다')

  const quiet = fresh()
  assert.deepEqual(quiet.say({ EGDESK_DEV_WIKI_FIRST_OFFER: 'off' }), none)
  assert.deepEqual(quiet.say({ EGDESK_DEV_WIKI_AUTO_RECORD: 'off', EGDESK_DEV_WIKI_DECISION: 'off' }), none, '훅 명령에 끄라고 적었다')
  assert.deepEqual(quiet.say({ EGDESK_DEV_WIKI_CLAUDE_EDITOR: '/opt/claude', EGDESK_DEV_WIKI_DECISION: 'on' }), none, '훅 명령에 적어 켰다')
  const reader = openDevWikiStore({ env: quiet.env, readOnly: true })
  try { assert.equal(firstOffer(reader, quiet.env), '', '적을 수 없으면 한 번만 말했는지 알 수 없다') } finally { reader.close() }
  assert.match(firstOffer(quiet.store, { ...quiet.env, EGDESK_DEV_WIKI_MONTHLY_USD_CAP: '2' }), /한 달에 많아야 2달러/u, '줄여 둔 한도를 말한다')
  assert.deepEqual(quiet.say(), none, '한 번만')
})
