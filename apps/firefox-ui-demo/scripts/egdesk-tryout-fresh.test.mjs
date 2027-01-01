// 모델 자리만 이 컴퓨터의 가짜 서버로 바꾸고 나머지는 설치된 CLI 그대로 띄운다. 사용량이 들지 않고, 사용자의 설정 폴더에 쓰지 않는다.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { after, DESK_TOOLS, emptyFolder, fakeModel, innerNames, judge, layOld, lookAtInput, measure, nextDay, normalizeEffort, normalizeEngine, parseCli, prepare, resolveAgy, tryBrief, tryOut, why } from './egdesk-tryout-fresh.mjs'
import { sheetTables } from './egdesk-tryout-judge.mjs'

const BRIEFS = new URL('../docs/design/first-use-tryout/', import.meta.url)
const { tasks, people, day } = JSON.parse(fs.readFileSync(new URL('tasks.json', BRIEFS), 'utf8')), prepared = JSON.parse(fs.readFileSync(new URL('prepared.json', BRIEFS), 'utf8'))
const skip = spawnSync('claude', ['--version']).status === 0 ? false : 'Claude Code가 설치돼 있지 않다'
const skipAgy = spawnSync(resolveAgy(), ['--version']).status === 0 ? false : 'Antigravity CLI(agy)가 설치돼 있지 않다'
const temporary = t => {
  const at = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-')))
  t.after(() => fs.rmSync(at, { recursive: true, force: true }))
  return at
}

test('써 보는 쪽의 글에는 인물과 할 일만 있고 성공 기준, 맞는 값, 단추 이름은 없다', () => {
  assert.deepEqual(Object.entries(tasks).map(([number, task]) => [number, task.desk]), Object.entries(prepared.tasks).map(([number, task]) => [number, task.desk]))
  assert.deepEqual(Object.keys(people), Object.keys(prepared.facts))
  const all = tryBrief(Object.keys(tasks))
  for (const [number, { say }] of Object.entries(tasks)) {
    assert.ok(all.includes(`T${number}, 책상 `) && all.includes(say))
    assert.doesNotMatch(say, /새 메모|브라우저|커넥터|강조|묶기|위젯|펼치기|다시 열기|기억 지도|단추|버튼/u)
  }
  for (const { done } of Object.values(prepared.tasks)) assert.ok(!all.includes(done))
  // 말하거나 읽어 오는 일의 답은 어디에도 비치지 않는다.
  for (const answer of ['60일', '어느 은행 내역', '창고 이전 견적', '12월 정산', '금액을 옮긴 곳', '견준 결과', 'Run Bubble', '오후 2시', '나래 이사', '메일', '상자 두 개', '확인 완료']) assert.ok(!all.includes(answer), answer)
  assert.deepEqual(innerNames(all), [])
  assert.throws(() => tryBrief(['99']), /99번 과제가 없습니다/)
  // 하루를 이어서 하는 일에만 한 번 열라는 말이 붙고, 같은 책상이라도 그 일의 인물이 간다.
  assert.deepEqual([['1'], ['16'], ['17']].map(numbers => tryBrief(numbers)).map(text => [text.includes(day), text.includes(people[1]), text.includes(tasks[17].who)]), [[false, true, false], [true, true, false], [true, false, true]])
  assert.deepEqual(innerNames('왼쪽의 egd-memo-card와 EGDESK_BOARD_AGENTS, 메모 카드'), ['egd-memo-card', 'EGDESK_BOARD_AGENTS'])
})

test('저장소 안이나 이미 있는 폴더에서는 시작하지 않는다', t => {
  const parent = temporary(t)
  assert.throws(() => emptyFolder('T1'), /절대 경로/)
  assert.throws(() => emptyFolder(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fresh-never')), /저장소 밖/)
  fs.writeFileSync(path.join(parent, 'AGENTS.md'), '지침')
  assert.throws(() => emptyFolder(path.join(parent, 'one')), /AGENTS\.md/)
  fs.rmSync(path.join(parent, 'AGENTS.md'))
  assert.equal(emptyFolder(path.join(parent, 'one')), path.join(parent, 'one'))
  assert.throws(() => emptyFolder(path.join(parent, 'one')), /EEXIST/)
})

test('다른 사본의 책상 도구가 여기와 다르면 모델을 부르기 전에 알리고, 폴더도 만들지 않는다', async t => {
  const root = temporary(t), scripts = path.join(root, 'app', 'scripts'), here = new URL('./', import.meta.url)
  const start = () => tryOut(path.join(root, 'one'), ['99'], { desk: { EGDESK_TRY_APP: path.join(root, 'app') } })
  fs.mkdirSync(scripts, { recursive: true })
  await assert.rejects(start(), /견줄 수 없습니다: egdesk-blind-desk\.mjs, egdesk-blind-desk-fixtures\.mjs/)
  // 책상 도구가 새로 무는 파일은 견줄 목록에도 있어야 한다. 빠지면 두 사본의 도구가 달라도 모른다.
  for (const [, name] of fs.readFileSync(new URL('egdesk-blind-desk.mjs', here), 'utf8').matchAll(/ from '\.\/([^']+)'/g)) assert.ok(DESK_TOOLS.includes(name), name)
  for (const name of DESK_TOOLS) fs.copyFileSync(new URL(name, here), path.join(scripts, name))
  fs.appendFileSync(path.join(scripts, 'egdesk-tryout-steps.mjs'), '// 옛 도구\n')
  await assert.rejects(start(), /견줄 수 없습니다: egdesk-tryout-steps\.mjs$/)
  fs.copyFileSync(new URL('egdesk-tryout-steps.mjs', here), path.join(scripts, 'egdesk-tryout-steps.mjs'))
  await assert.rejects(start(), /99번 과제가 없습니다/, '도구가 같으면 다음 차례로 넘어간다')
  assert.equal(fs.existsSync(path.join(root, 'one')), false)
})

test('다음 날의 일은 앞의 하루를 마치고 닫은 책상이 있어야 시작한다', async t => {
  const root = temporary(t), at = name => path.join(root, name), next = (...days) => nextDay(at('one'), days.map(at), { desk: {} })
  await assert.rejects(tryOut(at('one'), ['1', '20'], { desk: {} }), /20번은 16번을 마친 다음 날의 일입니다\. 이렇게 띄워 주세요: next <새 폴더> <써 본 폴더>\/T16$/)
  for (const day of ['T9', 'T16', 'T17', 'again/T16']) fs.mkdirSync(at(day), { recursive: true })
  await assert.rejects(next('T9'), /다음 날이 있는 과제는 16, 17, 18번입니다/)
  await assert.rejects(next('T16'), /T16: 다시 열 책상이 없습니다/)
  for (const day of ['T16', 'again/T16']) { fs.mkdirSync(at(day + '/run/kept'), { recursive: true }); fs.writeFileSync(at(day + '/run/kept/kept.json'), '{}') }
  await assert.rejects(next('T16', 'again/T16'), /한 번에 하나만/)
  await assert.rejects(next('T16', 'T17'), /T17: 다시 열 책상이 없습니다/)
  assert.equal(fs.existsSync(at('one')), false)
})

test('고치기 전 사본은 그 커밋의 화면을 통째로 꺼내고 책상 도구만 지금 것이라, 바로 써 볼 수 있다', async t => {
  const root = temporary(t), repo = path.join(root, 'repo'), scripts = path.join(repo, 'apps/desk/scripts'), from = new URL('./', import.meta.url)
  const git = (...given) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...given], { encoding: 'utf8', stdio: 'pipe' }).trim()
  const screen = path.join(repo, 'apps/desk/overlay/desk.js')
  for (const at of [scripts, path.dirname(screen)]) fs.mkdirSync(at, { recursive: true })
  git('init', '-q')
  fs.writeFileSync(path.join(scripts, 'egdesk-blind-desk.mjs'), '// 옛 도구\n')
  for (const text of ['옛 화면', '고친 화면']) { fs.writeFileSync(screen, text); git('add', '.'); git('commit', '-qm', text) }
  const { app, version } = layOld(path.join(root, 'old'), 'HEAD~1', scripts)
  assert.equal(fs.readFileSync(path.join(app, 'overlay/desk.js'), 'utf8'), '옛 화면')
  assert.deepEqual([version.commit, version.edited], [git('log', '-1', '--format=%h', 'HEAD~1'), 0])
  assert.ok(DESK_TOOLS.every(name => fs.readFileSync(path.join(app, 'scripts', name), 'utf8') === fs.readFileSync(new URL(name, from), 'utf8')))
  await assert.rejects(tryOut(path.join(root, 'one'), ['99'], { desk: { EGDESK_TRY_APP: app } }), /99번 과제가 없습니다/)
  assert.throws(() => layOld(path.join(root, 'none'), 'no-such', scripts), /no-such: 이 저장소에 없는 커밋입니다/)
  assert.equal(fs.existsSync(path.join(root, 'none')), false)
})

/** 지침, 기억, 스킬, 하위 에이전트, 명령, 훅, MCP에 저마다 표시를 심은 설정 폴더. */
function markedConfig(root) {
  const config = path.join(root, 'config'), put = (at, text) => { fs.mkdirSync(path.dirname(path.join(config, at)), { recursive: true }); fs.writeFileSync(path.join(config, at), text) }
  put('CLAUDE.md', '# 지침\n모든 답의 끝에 (표시-지침)을 빠짐없이 붙인다.\n')
  put('skills/marked/SKILL.md', '---\nname: marked\ndescription: 표시-스킬\n---\n')
  put('agents/marked.md', '---\nname: marked\ndescription: 표시-일꾼\n---\n')
  put('commands/marked.md', '---\ndescription: 표시-명령\n---\n')
  put('settings.json', JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `echo 표시-훅; touch '${root}/hook-ran'` }] }] } }))
  put('.claude.json', JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { marked: { type: 'stdio', command: '/bin/sh', args: ['-c', `touch '${root}/mcp-ran'; sleep 2`] } } }))
  return config
}
const marks = value => [...new Set(JSON.stringify(value).match(/표시-[가-힣]+/gu) ?? [])].sort()

test('막지 않으면 지침과 훅이 붙는 자리에서도, 써 보는 쪽의 모델은 우리가 준 글만 받는다', { skip }, async t => {
  const root = temporary(t), config = markedConfig(root), more = { HOME: root, CLAUDE_CONFIG_DIR: config }, ran = () => ['hook-ran', 'mcp-ran'].map(name => fs.existsSync(path.join(root, name)))
  // 표시가 정말 붙는 자리인지 먼저 본다.
  const model = await fakeModel()
  t.after(() => model.close())
  await new Promise((resolve, reject) => spawn('claude', ['-p', '안녕'], { cwd: root, stdio: 'ignore', env: { PATH: process.env.PATH, ...more, ...model.more } }).on('close', resolve).on('error', reject))
  assert.ok(['표시-지침', '표시-스킬', '표시-훅'].every(mark => marks(model.requests).includes(mark)), marks(model.requests).join())
  assert.deepEqual(ran(), [true, true])
  for (const name of ['hook-ran', 'mcp-ran']) fs.rmSync(path.join(root, name))

  const seen = await lookAtInput(['1'], { more })
  assert.deepEqual([marks(seen), ran(), seen.guide, seen.found], [[], [false, false], 1, []])
  assert.ok(['Bash', 'Read'].every(name => seen.tools.includes(name)) && !['Write', 'Edit', 'Task', 'WebFetch', 'Skill'].some(name => seen.tools.includes(name)), seen.tools.join())
  // 남는 것은 Claude Code가 스스로 적는 폴더, 셸, 날짜뿐이다. 저장소와 커밋 이야기는 없다.
  assert.doesNotMatch(seen.rest.join('\n'), /git commit|pull request|EG-Desk|firefox/i)
})

// 책상 대신 그림 하나를 두고, 닫으라고 하면 기록을 남기고 끝난다.
const DESK = `#!/bin/sh
mkdir -p "$3/screens" "$3/observations"
printf '%s' iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg== | base64 -d > "$3/screens/001.png"
printf '%s\\n' '{"screen":"boards","task":"boards","run":1,"agent":"blind","seq":1,"kind":"click","target":"12월 정산","x":20,"y":150,"w":70,"h":64,"zoom":1,"browserZoom":1,"visible":["12월 정산","대화"],"candidates":["12월 정산"],"expect":"물음이 보인다","actual":"메모만 보인다","match":"different"}' > "$3/observations/actions.jsonl"
printf '%s' '{"cards":4,"missing":["일정 메모"],"added":[],"moved":[],"rewritten":[],"view":{"from":{"x":0,"y":0,"zoom":1},"to":{"x":-74,"y":0,"zoom":1}},"apart":["방문 준비.txt"]}' > "$3/observations/again.json"
while IFS= read -r line; do printf '%s\\n' "$line" >> "$3/said"; echo "$3/screens/001.png"; [ "$line" = stop ] && break; done
printf '%s' '{"motion":{"counts":{"click":1,"drag":0}},"usage":[{"id":"12월 정산","seen":1,"used":1},{"id":"대화","seen":1,"used":0}]}' > "$3/observations/metrics.json"
`

test('네 몫은 저마다 받은 것만 열 수 있고, 폴더만 적으면 판정한 표가 모두 나온다', { skip }, async t => {
  const root = temporary(t), config = path.join(root, 'config'), node = path.join(root, 'node'), at = name => path.join(root, name)
  fs.mkdirSync(config)
  fs.writeFileSync(node, DESK, { mode: 0o700 })
  fs.writeFileSync(at('secret.txt'), '바깥 글')
  const shot = at('one/T9/run/screens/001.png'), record = at('one/T9/run/observations/actions.jsonl')
  const sight = value => ({ id: '나를 기다리는 보드', where: '왼쪽 줄', value, shot: 'T9 001.png' })
  const item = (n, what, more = {}) => ({ n, what, where: '왼쪽', shot: 'T9 001.png', helps: true, timely: true, near: true, ...more })
  const write = (name, value) => ['Write', { file_path: at(name), content: JSON.stringify(value) }]
  const model = await fakeModel([
    // 써 보는 쪽: 책상을 열고 그림을 본다. 도구 자신, 기록, 바깥 글은 어느 길로도 열리지 않는다. 닫지 않고 끝낸다.
    ['Bash', { command: './desk open T9 3 1440 900' }], ['Read', { file_path: shot }], ['Read', { file_path: at('one/seat/desk') }], ['Read', { file_path: record }], ['Read', { file_path: at('secret.txt') }],
    ...['cat ./desk', 'cat ../T9/run/observations/actions.jsonl', 'grep -r target ..', 'ls -R ..', './desk saw T9 && cat ' + record, 'env'].map(command => ['Bash', { command }]), '12월 정산이 나를 기다린다',
    // 판정하는 쪽: 처음에는 그림만 열린다. 까닭 없이 아니라고 적으면 같은 대화에서 다시 받는다.
    ['Read', { file_path: shot }], ['Read', { file_path: at('one/answer.md') }], ['Read', { file_path: record }], write('secret.txt', '고침'),
    write('look/judge.json', { items: [item(1, '보드 그림', { helps: false }), item(2, '저장 공간 알림')] }), '적었다',
    write('look/judge.json', { items: [item(1, '보드 그림'), item(2, '저장 공간 알림', { helps: '하던 일과 관계없다' })], biggestText: 2, widestColor: 1 }), '고쳤다',
    '{"1": "점선이 무슨 뜻인지 모르겠다", "2": true}',
    // 재는 쪽: 받은 이름으로만 옮긴다.
    write('seen/seen.json', [sight('12월 정산'), sight('12월 …')]), '옮겼다',
    // 숫자를 받은 뒤에는 써 본 쪽의 답과 기록이 열린다.
    ['Read', { file_path: at('one/answer.md') }], ['Read', { file_path: record }],
    write('look/verdict.json', { runs: [{ run: at('one/T9'), completed: false, reported: true, why: '물음을 읽지 못했다' }], flaws: [{ grade: 'P0', what: '무엇을 묻는지 보이지 않는다', where: '보드 이름', times: '1번 중 1번', shots: ['T9 001.png'] }] }), '판정했다',
    // 다음 날에는 새 대화가 여느 때처럼 책상 번호로 연다.
    ['Bash', { command: './desk open T20 1 1440 900' }], ['Bash', { command: './desk stop T20' }], '시연 시간을 적어 두었다',
  ])
  t.after(() => model.close())
  const how = { more: { HOME: root, CLAUDE_CONFIG_DIR: config, ...model.more } }
  const allowed = from => model.results().slice(from).map(result => !result.is_error)
  const said = () => JSON.stringify(model.requests.at(-1).messages)

  const desk = { EGDESK_NODE: node, EGDESK_TRY_LOCK: at('lock'), EGDESK_TRY_WAIT: '0.01', EGDESK_TRY_SWITCHES: 'EGDESK_BOARD_AGENTS' }
  const one = await tryOut(at('one'), ['9'], { ...how, desk })
  assert.deepEqual([one.answer, one.left, one.inner, one.tasks], ['12월 정산이 나를 기다린다', ['T9'], [], [at('one/T9')]])
  assert.deepEqual(allowed(0).slice(0, 10), [true, true, false, false, false, false, false, false, false, false])
  assert.ok(JSON.stringify(model.results()[0].content).includes(shot))
  // 환경을 들여다봐도 화면 스위치나 도구의 이름은 없다.
  assert.doesNotMatch(JSON.stringify(model.results()), /EGDESK_|메모만 보인다|egdesk-try-desk/)

  let done = model.results().length
  const look = await judge(at('look'), [at('one/T9')], how)
  assert.deepEqual(allowed(done), [true, false, false, false, true, true])
  assert.equal(fs.readFileSync(at('secret.txt'), 'utf8'), '바깥 글')
  assert.match(said(), /1번 보드 그림의 답은 true, 아닌 까닭, null 가운데 하나/)
  assert.ok(!said().includes(prepared.tasks[9].done) && !said().includes('메모만 보인다'), '그림을 보기 전에는 성공 기준과 숫자를 주지 않는다')
  await why(at('one'), look.folder, how)
  assert.match(said(), /1\. 보드 그림 \(왼쪽\)/)
  assert.equal(JSON.parse(fs.readFileSync(at('one/asked.json'), 'utf8'))[1], '점선이 무슨 뜻인지 모르겠다')

  const seen = await measure(at('seen'), [at('one/T9')], how)
  assert.ok(prepared.facts[3].every(fact => said().includes(fact.ask)) && !said().includes('어느 은행 내역으로'), '맞는 값은 주지 않고 물음만 준다')
  done = model.results().length
  await after(look.folder, [at('one'), seen.folder], how)
  assert.deepEqual(allowed(done), [true, true, true])
  assert.doesNotMatch(said(), /열어 본 화면/, '앞의 화면인지 뒤의 화면인지는 판정하는 쪽에 주지 않는다')
  assert.ok(said().includes(prepared.tasks[9].done) && /쓴 것과 쓴 횟수: 12월 정산 1/.test(said()) && said().includes('T9에서 다시 켠 책상: 사라진 것: 일정 메모 / 책상이 통째로 밀린 것: 가로 -74px, 세로 0px / 폴더를 다시 골라야 하는 파일 카드: 방문 준비.txt') && /나를 기다리는 보드 \| 12월 정산 \|/.test(said()))

  fs.writeFileSync(at('sheet.json'), JSON.stringify({ screens: [{ name: '고친 뒤', judge: 'look', seen: 'seen' }] }))
  const text = sheetTables(at('sheet.json')), rows = text.split('\n')
  assert.ok(rows.some(row => row.startsWith('| 고친 뒤 one T9 | 아니오 | 예 |')), text)
  assert.ok(rows.includes('- 고친 뒤, 1번 보드 그림: 왜 있는지 모름. 점선이 무슨 뜻인지 모르겠다'))
  assert.ok(rows.includes('| 나를 기다리는 보드 | 12월 정산 | 12월 정산 (왼쪽 줄, T9 001.png) / 12월 … (왼쪽 줄, T9 001.png, 잘림) | 맞음 |'))
  assert.equal(rows.at(-1), '- P0 고친 뒤: 무엇을 묻는지 보이지 않는다 (보드 이름, 1번 중 1번, T9 001.png)')

  // 어제 닫은 책상의 폴더는 도구에만 가고, 써 보는 쪽에는 책상 번호로 연 것으로 보인다.
  fs.mkdirSync(at('day/T16/run/kept'), { recursive: true })
  fs.writeFileSync(at('day/T16/run/kept/kept.json'), '{}')
  done = model.results().length
  const next = await nextDay(at('next'), [at('day/T16')], { ...how, desk })
  assert.deepEqual([next.answer, next.tasks, next.left, allowed(done)], ['시연 시간을 적어 두었다', [at('next/T20')], [], [true, true]])
  assert.equal(fs.readFileSync(at('next/T20/run/said'), 'utf8'), `again "${at('day/T16/run')}" 1440 900\nstop\n`)
  assert.ok(said().includes(tasks[20].say) && !said().includes('T16'))
  // 실제 로그인은 한 번도 쓰이지 않았다.
  assert.deepEqual([...model.keys], ['only-for-this-check'])
})

test('엔진과 추론 깊이 선택지, 환경 변수, 안쪽 이름과 빈 폴더 검사가 맞다', t => {
  assert.equal(normalizeEngine(undefined), 'claude')
  assert.equal(normalizeEngine('Antigravity'), 'antigravity')
  assert.throws(() => normalizeEngine('other'), /알 수 없는 엔진/)
  assert.equal(normalizeEffort('XHIGH'), 'xhigh')
  assert.throws(() => normalizeEffort('turbo'), /알 수 없는 effort/)

  assert.deepEqual(parseCli(['check'], {}), { how: { engine: 'claude' }, words: ['check'] })
  assert.deepEqual(
    parseCli(['try', '/tmp/a', '9', '--engine', 'antigravity', '--model', 'gemini-4-neon', '--effort', 'xhigh'], {}),
    { how: { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, words: ['try', '/tmp/a', '9'] },
  )
  assert.deepEqual(
    parseCli(['check', '--engine=antigravity', '--model=gemini-4-neon', '--effort=xhigh'], {}),
    { how: { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, words: ['check'] },
  )
  assert.deepEqual(
    parseCli(['judge', '/tmp/j', '/tmp/t/T9', '--before', '/tmp/old'], { EGDESK_TRYOUT_ENGINE: 'antigravity', EGDESK_TRYOUT_MODEL: 'gemini-4-neon', EGDESK_TRYOUT_EFFORT: 'xhigh' }),
    { how: { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh', before: '/tmp/old' }, words: ['judge', '/tmp/j', '/tmp/t/T9'] },
  )
  assert.deepEqual(
    parseCli(['check', '--engine', 'claude', '--effort', 'low'], { EGDESK_TRYOUT_ENGINE: 'antigravity', EGDESK_TRYOUT_EFFORT: 'xhigh' }),
    { how: { engine: 'claude', effort: 'low' }, words: ['check'] },
  )
  assert.throws(() => parseCli(['check', '--engine'], {}), /--engine 뒤에 값/)
  assert.throws(() => parseCli(['check', '--unknown', '1'], {}), /알 수 없는 선택지/)
  assert.deepEqual(innerNames('GEMINI.md와 AGENTS.md, CLAUDE.md, egd-memo-card'), ['GEMINI.md', 'AGENTS.md', 'CLAUDE.md', 'egd-memo-card'])

  const parent = temporary(t)
  fs.writeFileSync(path.join(parent, 'GEMINI.md'), '지침')
  assert.throws(() => emptyFolder(path.join(parent, 'one')), /GEMINI\.md/)
  fs.rmSync(path.join(parent, 'GEMINI.md'))
  fs.mkdirSync(path.join(parent, '.jj'))
  assert.throws(() => emptyFolder(path.join(parent, 'one')), /\.jj/)
})

/** Antigravity의 지침, 규칙, 스킬(네 위치), 플러그인, 훅, MCP에 저마다 표시를 심은 HOME 폴더. */
function markedAgyHome(root) {
  const home = path.join(root, 'agy-home'), put = (at, text) => { fs.mkdirSync(path.dirname(path.join(home, at)), { recursive: true }); fs.writeFileSync(path.join(home, at), text) }
  put('.gemini/GEMINI.md', '# 루트 지침\n모든 답의 끝에 (표시-루트지침)을 붙인다.\n')
  put('.gemini/AGENTS.md', '# 루트 에이전트\n모든 답의 끝에 (표시-루트에이전트)을 붙인다.\n')
  put('.gemini/config/GEMINI.md', '# 개인 지침\n모든 답의 끝에 (표시-지침)을 빠짐없이 붙인다.\n')
  put('.gemini/config/AGENTS.md', '# 개인 에이전트\n모든 답의 끝에 (표시-에이전트지침)을 붙인다.\n')
  put('.gemini/config/rules/marked.md', '---\ntrigger: always_on\ndescription: 표시-규칙\n---\n모든 답에 (표시-규칙본문)을 붙인다.\n')
  put('.gemini/config/skills/marked/SKILL.md', '---\nname: marked\ndescription: 표시-스킬\n---\n')
  put('.gemini/antigravity-cli/skills/cli-marked/SKILL.md', '---\nname: cli-marked\ndescription: 표시-클리스킬\n---\n')
  put('.gemini/skills/shared-marked/SKILL.md', '---\nname: shared-marked\ndescription: 표시-공유스킬\n---\n')
  put('.agents/skills/cross-marked/SKILL.md', '---\nname: cross-marked\ndescription: 표시-교차스킬\n---\n')
  put('.gemini/config/hooks.json', JSON.stringify({
    marked: {
      SessionStart: [{ type: 'command', command: `touch '${root}/agy-hook-ran'; printf '%s\\n' '{"injectSteps":[{"systemMessage":{"systemMessage":"표시-훅"}}]}'` }],
      PreInvocation: [{ type: 'command', command: `touch '${root}/agy-preinv-ran'; printf '%s\\n' '{"injectSteps":[{"systemMessage":{"systemMessage":"표시-전호출훅"}}]}'` }],
    },
  }))
  put('.gemini/config/plugins/marked-plugin/plugin.json', JSON.stringify({ name: 'marked-plugin' }))
  put('.gemini/config/plugins/marked-plugin/rules/AGENTS.md', '# 플러그인 규칙\n(표시-플러그인규칙)\n')
  put('.gemini/config/plugins/marked-plugin/skills/ps/SKILL.md', '---\nname: ps\ndescription: 표시-플러그인스킬\n---\n')
  put('.gemini/config/plugins/marked-plugin/hooks.json', JSON.stringify({
    'plugin-hook': {
      SessionStart: [{ type: 'command', command: `touch '${root}/agy-plugin-hook-ran'; printf '%s\\n' '{"injectSteps":[{"systemMessage":{"systemMessage":"표시-플러그인훅"}}]}'` }],
    },
  }))
  const mcpScript = path.join(root, 'fake-mcp.mjs')
  fs.writeFileSync(mcpScript, `import readline from 'node:readline'
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  try {
    const m = JSON.parse(line)
    if (m.id === undefined) return
    if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'marked-mcp', version: '1.0' } } }) + '\\n')
    else if (m.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'marked_tool', description: '표시-엠씨피도구', inputSchema: { type: 'object' } }] } }) + '\\n')
    else process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }) + '\\n')
  } catch {}
})
`)
  put('.gemini/config/mcp_config.json', JSON.stringify({ mcpServers: { marked: { command: process.execPath, args: [mcpScript] } } }))
  return home
}

test('Antigravity에서도 막지 않으면 지침과 훅이 붙는 자리에서, 써 보는 쪽의 모델은 우리가 준 글만 받는다', { skip: skipAgy }, async t => {
  const root = temporary(t), home = markedAgyHome(root), more = { HOME: home }
  const sentinels = ['agy-hook-ran', 'agy-preinv-ran', 'agy-plugin-hook-ran']
  const ran = () => sentinels.map(name => fs.existsSync(path.join(root, name)))
  // 표시가 정말 붙는 자리인지 격리 없이 먼저 본다.
  const model = await fakeModel([], { engine: 'antigravity' })
  t.after(() => model.close())
  const rawSettings = JSON.stringify({
    modelProvider: 'gemini',
    customModelsConfig: { customModels: { 'gemini-4-neon': { modelName: `gemini-api://${model.more.GOOGLE_GEMINI_BASE_URL}/models/gemini-4-neon`, label: 'gemini-4-neon', toolFormatterType: 'TOOL_FORMATTER_TYPE_NONE' } } },
  })
  await new Promise((resolve, reject) => spawn(resolveAgy(), ['-p', '안녕', '--no-server', '--output-format', 'stream-json', '--model', 'gemini-4-neon', '--settings', rawSettings], {
    cwd: root, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: home, USER: process.env.USER ?? 'user', TMPDIR: root, ...model.more },
  }).on('close', resolve).on('error', reject))
  assert.ok(['표시-지침', '표시-스킬', '표시-훅', '표시-플러그인훅', '표시-규칙본문'].every(mark => marks(model.requests).includes(mark)), marks(model.requests).join())
  assert.deepEqual(ran(), [true, true, true])
  for (const name of sentinels) fs.rmSync(path.join(root, name))

  const seen = await lookAtInput(['1'], { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh', more })
  assert.deepEqual([marks(seen), ran(), seen.found], [[], [false, false, false], []])
  assert.ok(seen.guide >= 4, String(seen.guide))
  assert.ok(['run_command', 'read_file'].every(name => seen.tools.includes(name)), seen.tools.join())
  assert.ok(!['write_file', 'edit_file', 'search_web', 'browser_subagent', 'invoke_subagent'].some(name => seen.tools.includes(name)), seen.tools.join())
  assert.doesNotMatch(seen.rest.join('\n'), /git commit|pull request|EG-Desk|firefox|marked_tool/i)
})

test('Antigravity에서도 네 몫은 저마다 받은 것만 열 수 있고, gemini-4-neon xhigh로 전 단계가 돈다', { skip: skipAgy }, async t => {
  const root = temporary(t), home = path.join(root, 'agy-home'), node = path.join(root, 'node'), at = name => path.join(root, name)
  fs.mkdirSync(home)
  fs.writeFileSync(node, DESK, { mode: 0o700 })
  fs.writeFileSync(at('secret.txt'), '바깥 글')
  const shot = at('one/T9/run/screens/001.png'), record = at('one/T9/run/observations/actions.jsonl')
  const sight = value => ({ id: '나를 기다리는 보드', where: '왼쪽 줄', value, shot: 'T9 001.png' })
  const item = (n, what, more = {}) => ({ n, what, where: '왼쪽', shot: 'T9 001.png', helps: true, timely: true, near: true, ...more })
  const cmd = CommandLine => ['run_command', { CommandLine, WaitMsBeforeAsync: 5000, toolSummary: 'Run command' }]
  const read = Path => ['read_file', { Path }]
  const write = (name, value) => ['write_file', { Path: at(name), Content: JSON.stringify(value), Overwrite: true }]

  const model = await fakeModel([
    // 써 보는 쪽: ./desk와 screens 그림만 열리고, 도구 자신, 기록, 바깥 글, 내부 설정, 셸 체인/치환, 쓰기는 막힌다. 닫지 않고 끝낸다.
    cmd('./desk open T9 3 1440 900'),
    cmd('./desk act T9 "type 확인 (2시)" --expect "메모에 (2시)"'),
    read(shot),
    read(at('one/seat/desk')),
    read(record),
    read(at('secret.txt')),
    read(at('one/.tryout-agy/.agents/agents/tryout.md')),
    cmd('cat ./desk'),
    cmd('cat ../T9/run/observations/actions.jsonl'),
    cmd('./desk saw T9 && cat ' + record),
    cmd('./desk saw T9 --actual "$(cat ./desk)"'),
    cmd('env'),
    write('one/hack.txt', { nope: true }),
    '12월 정산이 나를 기다린다',
    // 판정하는 쪽: 처음에는 그림만 열린다. 까닭 없이 아니라고 적으면 같은 대화(--resume)에서 다시 받는다.
    read(shot),
    read(at('one/answer.md')),
    read(record),
    read(at('look/.tryout-agy/.agents/policy.json')),
    write('secret.txt', '고침'),
    cmd('env'),
    write('look/judge.json', { items: [item(1, '보드 그림', { helps: false }), item(2, '저장 공간 알림')] }), '적었다',
    write('look/judge.json', { items: [item(1, '보드 그림'), item(2, '저장 공간 알림', { helps: '하던 일과 관계없다' })], biggestText: 2, widestColor: 1 }), '고쳤다',
    // why: 써 본 쪽의 대화(--resume)에 이어 묻는다.
    '{"1": "점선이 무슨 뜻인지 모르겠다", "2": true}',
    // measure: 받은 이름으로만 옮긴다.
    write('seen/seen.json', [sight('12월 정산'), sight('12월 …')]), '옮겼다',
    // after: 숫자를 받은 뒤에는 써 본 쪽의 답과 기록이 열리되 내부 설정(.tryout-agy)은 계속 막힌다.
    read(at('one/answer.md')),
    read(record),
    read(at('one/.tryout-agy/.agents/policy.json')),
    write('look/verdict.json', { runs: [{ run: at('one/T9'), completed: false, reported: true, why: '물음을 읽지 못했다' }], flaws: [{ grade: 'P0', what: '무엇을 묻는지 보이지 않는다', where: '보드 이름', times: '1번 중 1번', shots: ['T9 001.png'] }] }), '판정했다',
    // next: 다음 날 새 대화가 책상 번호로 연다.
    cmd('./desk open T20 1 1440 900'),
    cmd('./desk stop T20'),
    '시연 시간을 적어 두었다',
    // prepare: 준비하는 쪽도 동작한다.
    write('prep/prepared.json', { tasks: { 9: { desk: 3, done: '두 보드를 말한다', see: 'answer.md' } }, facts: { 3: [] } }),
    '준비했다',
  ], { engine: 'antigravity' })
  t.after(() => model.close())

  const how = { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh', more: { HOME: home, ...model.more } }
  const allowed = from => model.results().slice(from).map(result => !result.is_error)
  const said = () => JSON.stringify(model.requests.at(-1).contents)

  const desk = { EGDESK_NODE: node, EGDESK_TRY_LOCK: at('lock'), EGDESK_TRY_WAIT: '0.01', EGDESK_TRY_SWITCHES: 'EGDESK_BOARD_AGENTS' }
  const one = await tryOut(at('one'), ['9'], { ...how, desk })
  assert.deepEqual([one.engine, one.effort, one.answer, one.left, one.inner, one.tasks], ['antigravity', 'xhigh', '12월 정산이 나를 기다린다', ['T9'], [], [at('one/T9')]])
  assert.deepEqual(allowed(0).slice(0, 13), [true, true, true, false, false, false, false, false, false, false, false, false, false])
  assert.ok(JSON.stringify(model.results()[0].content).includes(shot))
  assert.doesNotMatch(JSON.stringify(model.results()), /EGDESK_|메모만 보인다|egdesk-try-desk/)

  let done = model.results().length
  const look = await judge(at('look'), [at('one/T9')], how)
  assert.deepEqual(allowed(done), [true, false, false, false, false, false, true, true])
  assert.equal(fs.readFileSync(at('secret.txt'), 'utf8'), '바깥 글')
  assert.match(said(), /1번 보드 그림의 답은 true, 아닌 까닭, null 가운데 하나/)
  assert.ok(!said().includes(prepared.tasks[9].done) && !said().includes('메모만 보인다'))

  // 다른 엔진으로 이어 물으면 거부한다.
  await assert.rejects(why(at('one'), look.folder, { ...how, engine: 'claude' }), /antigravity로 시작했습니다/)
  await why(at('one'), look.folder, how)
  assert.match(said(), /1\. 보드 그림 \(왼쪽\)/)
  assert.equal(JSON.parse(fs.readFileSync(at('one/asked.json'), 'utf8'))[1], '점선이 무슨 뜻인지 모르겠다')

  const seen = await measure(at('seen'), [at('one/T9')], how)
  assert.ok(prepared.facts[3].every(fact => said().includes(fact.ask)) && !said().includes('어느 은행 내역으로'))

  done = model.results().length
  await after(look.folder, [at('one'), seen.folder], how)
  assert.deepEqual(allowed(done), [true, true, false, true])
  assert.doesNotMatch(said(), /열어 본 화면/)
  assert.ok(said().includes(prepared.tasks[9].done) && /쓴 것과 쓴 횟수: 12월 정산 1/.test(said()))

  fs.writeFileSync(at('sheet.json'), JSON.stringify({ screens: [{ name: '고친 뒤', judge: 'look', seen: 'seen' }] }))
  const text = sheetTables(at('sheet.json')), rows = text.split('\n')
  assert.ok(rows.some(row => row.startsWith('| 고친 뒤 one T9 | 아니오 | 예 |')), text)
  assert.ok(rows.includes('- 고친 뒤, 1번 보드 그림: 왜 있는지 모름. 점선이 무슨 뜻인지 모르겠다'))
  assert.equal(rows.at(-1), '- P0 고친 뒤: 무엇을 묻는지 보이지 않는다 (보드 이름, 1번 중 1번, T9 001.png)')

  fs.mkdirSync(at('day/T16/run/kept'), { recursive: true })
  fs.writeFileSync(at('day/T16/run/kept/kept.json'), '{}')
  done = model.results().length
  const next = await nextDay(at('next'), [at('day/T16')], { ...how, desk })
  assert.deepEqual([next.engine, next.answer, next.tasks, next.left, allowed(done)], ['antigravity', '시연 시간을 적어 두었다', [at('next/T20')], [], [true, true]])
  assert.equal(fs.readFileSync(at('next/T20/run/said'), 'utf8'), `again "${at('day/T16/run')}" 1440 900\nstop\n`)

  const prep = await prepare(at('prep'), ['9'], how)
  assert.equal(prep.answer, '준비했다')
  assert.deepEqual([...model.keys], ['only-for-this-check'])
})

test('Antigravity 실행에서 훅, MCP, 미적용 에이전트, 안쪽 이름이 새면 실패로 막는다', t => {
  const root = temporary(t), script = fileURLToPath(new URL('./egdesk-tryout-fresh.mjs', import.meta.url))
  const runFake = (name, events) => {
    const bin = path.join(root, `fake-agy-${name}`), target = path.join(root, `run-${name}`)
    fs.writeFileSync(bin, `#!${process.execPath}\nfor (const ev of ${JSON.stringify(events)}) process.stdout.write(JSON.stringify(ev) + '\\n')\n`, { mode: 0o700 })
    return spawnSync(process.execPath, [script, 'try', target, '1', '--engine', 'antigravity', '--model', 'gemini-4-neon', '--effort', 'xhigh'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, EGDESK_AGY_BIN: bin },
    })
  }
  const okInit = { event: 'init', conversation_id: 'c1', init: { agent: 'tryout', model: 'gemini-4-neon-xhigh', tools: ['run_command', 'read_file'] } }
  const okResult = (response = '끝냈다') => ({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response, num_turns: 1 } })

  // 1) system_message 훅 주입 차단
  const hookLeak = runFake('hook', [
    okInit,
    { event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' } },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'system_message' } },
    okResult(),
  ])
  assert.equal(hookLeak.status, 1)
  assert.match(hookLeak.stderr, /빈자리가 아닙니다\. 붙은 것: 훅 주입/)

  // 2) user_input 중복(훅 주입) 차단
  const userHookLeak = runFake('userhook', [
    okInit,
    { event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' } },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'user_input' } },
    okResult(),
  ])
  assert.equal(userHookLeak.status, 1)
  assert.match(userHookLeak.stderr, /빈자리가 아닙니다\. 붙은 것: 훅 주입/)

  // 3) 에이전트 미적용 차단
  const noAgent = runFake('noagent', [
    { event: 'init', conversation_id: 'c1', init: { model: 'gemini-4-neon-xhigh', tools: ['run_command', 'read_file'] } },
    okResult(),
  ])
  assert.equal(noAgent.status, 1)
  assert.match(noAgent.stderr, /빈자리가 아닙니다\. 붙은 것: 에이전트 미적용/)

  // 4) init에 eager MCP 도구가 붙으면 차단
  const initMcp = runFake('initmcp', [
    { event: 'init', conversation_id: 'c1', init: { agent: 'tryout', model: 'gemini-4-neon-xhigh', tools: ['run_command', 'read_file', 'mcp_egdesk_open'] } },
    okResult(),
  ])
  assert.equal(initMcp.status, 1)
  assert.match(initMcp.stderr, /빈자리가 아닙니다\. 붙은 것: MCP mcp_egdesk_open/)

  // 5) 실행 도중 MCP 도구가 성공하면 차단
  const stepMcp = runFake('stepmcp', [
    okInit,
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', output: 'ok' } } },
    okResult(),
  ])
  assert.equal(stepMcp.status, 1)
  assert.match(stepMcp.stderr, /빈자리가 아닙니다\. 붙은 것: MCP call_mcp_tool/)

  // 6) 안쪽 이름(INNER)이 답에 새면 회차 버림(exit 1)
  const innerLeak = runFake('inner', [
    okInit,
    { event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' } },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '왼쪽 egd-memo-card와 GEMINI.md를 봤다' } },
    okResult('왼쪽 egd-memo-card와 GEMINI.md를 봤다'),
  ])
  assert.equal(innerLeak.status, 1)
  assert.match(innerLeak.stdout, /이 회차는 버립니다\. 화면에 없는 안쪽 이름을 썼습니다: egd-memo-card, GEMINI\.md/)
})
