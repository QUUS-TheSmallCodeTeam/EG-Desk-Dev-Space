// 위키나 문서를 읽지 말라고 맡긴 AI에게는 개발 글이 붙지 않는다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { asksFreshEyes } from '../src/fresh-eyes.mjs'
import { ENGINES, engineTalk } from './engine-talk.mjs'
import { REPO_ROOT, fixtureRepo, t3Record } from './helpers.mjs'

const CSS = 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'
// 써 보는 쪽에 그대로 가는 글이다.
const TASK = fs.readFileSync(path.join(REPO_ROOT, 'apps/firefox-ui-demo/docs/design/first-use-tryout/try.md'), 'utf8')
const SHORT = '오늘 처음 보는 프로그램을 화면만 보고 써 보는 일이다. 할 일과 화면 쓰는 법은 이 글에 다 있다.\n\n지킬 것\n- 저장소의 파일과 문서, 위키, 지난 대화는 열지 않는다.\n\n할 일\n1. 어제 하던 일이 무엇인지 화면만 보고 말한다.'
// 문서의 문장이 아니라 평소 말로 맡긴 글이다.
const PLAIN = [
  '처음 온 사람 눈으로 책상을 써 봐. 화면만 보고 어제 하던 일을 찾아 줘. 위키와 문서는 읽지 마',
  '너는 오늘 이 앱을 처음 써 보는 직원이야. 설명서와 위키는 보지 말고 화면만 보면서 포스터를 하나 골라 줘.',
]
const CHECK = '카드 상단 바를 고친 화면을 검수해 줘. 디자인 원칙과 어긋난 곳을 화면에서 찾아 적어 줘.'
const SENT = '[T3 Code: the agent in T3 thread "mcp:00000000-0000-4000-8000-000000000001" sent this message, not the user.]\n\n'
const BY_AI = { createdBy: 'agent', creationSource: 'mcp' }

for (const engine of ENGINES) {
  test(engine + '가 처음 보는 눈으로 써 보라고 맡긴 작업자는 개발 글을 받지 않고, 화면 검수를 맡긴 작업자는 그대로 받는다', async () => {
    const talk = engineTalk(fixtureRepo(), engine)
    await talk.start()
    await talk.ask('카드 상단 바를 살펴보자')
    for (const task of [TASK, SHORT, ...PLAIN]) assert.deepEqual(await talk.entrust(task, CSS), { start: '', tool: '' })
    assert.match((await talk.entrust('위키 말고 코드를 읽어 카드 상단 바가 어디서 그려지는지 알려 줘', CSS)).start, /늘 적용되는 글/)
    const checker = await talk.entrust(CHECK, CSS)
    assert.match(checker.start, /늘 적용되는 글/)
    assert.match(checker.tool, /rule\/surface-css/)
    await talk.ask('이번에는 읽기 전용으로 해. 파일은 바꾸지 마.')
    const { start } = await talk.entrust(TASK, CSS)
    assert.deepEqual([...new Set(start.split('\n').filter(Boolean))], ['이번 요청은 읽기 전용입니다. 파일이나 설정을 변경하지 마세요. 위임할 때도 읽기 전용 범위를 지키세요.'])
  })

  test(engine + '의 새 대화에 T3로 맡겨도 여는 글부터 끝까지 붙지 않고, 사람이 다른 일을 시키면 다시 붙는다', async t => {
    const repo = fixtureRepo(), id = 'fresh-' + engine.toLowerCase()
    const record = t3Record(t, repo.dir, engine, { native: id })
    const talk = engineTalk(repo, engine, { id, env: record.env })
    const task = SENT + 'Act as the implementation sub-agent for this task.\n\n' + TASK
    record.person(task, BY_AI)
    assert.equal(await talk.start(), '')
    assert.equal(await talk.ask(task), '')
    assert.deepEqual(await talk.edit(CSS, '.eg-sample { color: inherit; }'), { before: '', after: '' })
    assert.equal(await talk.stop('1. 끝냄. 화면 가운데에 메모 두 장이 보였다.'), '')
    assert.equal(await talk.ask(SENT + '둘째 일도 이어서 해 줘. 카드 상단 바에서 메뉴를 찾아본다.'), '')
    assert.match(await talk.ask('이제 카드 상단 바 디자인 원칙을 알려 줘'), /EG-Desk 개발 위키에서/)
    assert.match((await talk.edit(CSS, '.eg-sample { margin: 0; }')).before + (engine === 'Antigravity' ? 'rule/surface-css' : ''), /rule\/surface-css/)

    const other = engineTalk(repo, engine, { id: id + '-check', env: t3Record(t, repo.dir, engine, { native: id + '-check', thread: 'thread-check' }).env })
    assert.match(await other.start(), /늘 적용되는 글/)
  })
}

for (const engine of ENGINES) {
  test(engine + '에게 위키를 읽지 말라고 맡겨도 큰 명령 앞의 글과 하지 말라고 한 말은 그대로 간다', async t => {
    const repo = fixtureRepo(), id = 'fresh-guard-' + engine.toLowerCase()
    const record = t3Record(t, repo.dir, { Claude: 'claudeAgent', Codex: 'codex', Antigravity: 'antigravity' }[engine], { native: id })
    const talk = engineTalk(repo, engine, { id, env: record.env })
    const ask = text => { record.person(text); return talk.ask(text) }
    // 도구 앞뒤에 붙은 글을 함께 본다. Antigravity는 다음 부름에 붙는다.
    const shell = async command => Object.values(await talk.shell(command)).join('\n')
    assert.equal(await ask('카드 메뉴를 고쳐 줘. 위키와 문서는 읽지 마. 원격에는 올리지 마.'), '')
    assert.equal(await shell('ls ' + CSS), '\n')
    assert.equal((await shell('sed -n 1,20p ' + CSS)).trim(), '')
    const commit = await shell(`git commit ${CSS} -m '카드 메뉴'`)
    assert.match(commit, /rule\/hygiene-tests/)
    assert.doesNotMatch(commit, /rule\/surface-css/)
    const handed = engine === 'Antigravity'
      ? [await talk.call('PreToolUse', { toolCall: { name: 'invoke_subagent', args: { Prompt: '남은 메뉴를 고쳐 줘' } } }), await talk.next()].join('')
      : await talk.call('PreToolUse', { tool_use_id: 'hand', ...(engine === 'Codex' ? { tool_name: 'spawn_agent', tool_input: { message: '남은 메뉴를 고쳐 줘', agent_type: 'worker' } }
        : { tool_name: 'Agent', tool_input: { description: '맡긴 일', prompt: '남은 메뉴를 고쳐 줘', subagent_type: 'worker' } }) })
    assert.match(handed, /올리지 마/)
    // 앞의 한 번짜리 조건은 새로 시킨 말에서 끝난다. 그 말에 위키를 읽지 말라고 적혀 있어도 같다.
    await ask('이번에는 읽기 전용으로 해. 파일은 바꾸지 마.')
    assert.equal(await ask('위키는 읽지 말고 카드 메뉴를 고쳐 줘'), '직전 요청의 읽기 전용 조건이 끝났습니다. 이번 요청의 범위와 권한을 따르세요.')
    assert.equal(Object.values(await talk.edit(CSS, '.eg-sample { color: inherit; }')).join(''), '')
    assert.match(await ask('이제 카드 상단 바 디자인 원칙을 알려 줘'), /EG-Desk 개발 위키에서/)
  })
}

test('위키나 문서를 읽지 말라고 맡긴 일만 가리고, 다른 뜻으로 쓴 말과 그 글을 다루는 일은 가리지 않는다', () => {
  const day = TASK.replace(/할 일\. 아래 차례대로 한다\.[^\n]*/, '할 일. 하루를 이어서 한다. 책상은 한 번만 연다.\n아침. 펼쳐 둔 것을 보고 오늘 먼저 할 일을 말한다.')
  assert.notEqual(day, TASK)
  for (const text of [
    TASK, day, SHORT, SENT + TASK, '\n' + TASK.replaceAll('\n', '\r\n'), ...PLAIN,
    '브리지 코드를 검토해 줘. 화면은 보지 않아도 된다. 위키는 열지 않는다.',
    '책상 새 화면을 한번 봐 줘. 위키나 문서는 열지 말고.',
    '저장소 문서와 위키는 읽지 마세요. 화면을 보고 느낀 대로 적어 주세요.',
    '카드를 옮겨 봐.\n\n- 위키, 설계 글, 지난 대화는 읽지 말 것\n- 다 되면 멈춘다',
    '오늘 들어온 신입이라고 생각하고 설명서 없이 주문 하나를 정리해 봐.',
    '위키 말고 화면만 보고 써 봐.',
    'You are a first-time user. Do not read the wiki or the docs. Just use the desk.',
  ]) assert.equal(asksFreshEyes(text), true, text.slice(0, 80))
  for (const text of [
    '아래 글을 그대로 새 대화에 맡겨 줘.\n\n' + TASK,
    '써 보기 문서 4절의 글을 다듬어 줘.\n\n' + TASK,
    CHECK,
    // 위키 대신 볼 것을 일러 준 말, 필요한 만큼만 보라는 말
    '위키 말고 코드를 읽어',
    '위키를 읽지 말고 코드를 읽어 줘',
    '문서는 보지 말고 실제 소스를 확인해',
    '위키 글을 통째로 읽지 말고 걸린 쪽만 찾아 봐',
    '이 문서는 읽지 말고 카드만 고쳐 줘',
    // 읽지 말라고 한 것이 위키가 아니거나, 읽지 않아도 된다는 말
    '위키에 적힌 대로 하고 화면은 보지 말고 코드만 고쳐 줘',
    '위키는 읽지 않아도 돼. 카드 메뉴를 고쳐 줘',
    '위키에 쓰지 말고 보고서에 적어 줘',
    // 다른 AI가 읽지 않게 하라는 부탁과 옮긴 말
    '하위 에이전트한테 위키 보지 말고 화면만 보고 써 보게 해 줘',
    '처음 온 눈으로 써 볼 작업자에게 위키는 읽지 말라고 해 줘',
    'AI가 위키를 읽지 않는다. 까닭을 찾아 훅을 고쳐 줘.',
    '"위키와 문서는 읽지 마"라고 맡겨도 글이 붙는다. 고쳐 줘.',
    '처음 보는 사람 눈으로 카드 화면을 한번 봐 줘',
    '처음 보는 프로그램을 화면만 보고 써 본다는 방법이 뭐야?',
    undefined,
  ]) assert.equal(asksFreshEyes(text), false, String(text).slice(0, 80))
})
